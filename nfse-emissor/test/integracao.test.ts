import https from 'node:https';
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import forge from 'node-forge';
import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lerPfx, type Certificado } from '../src/certificado.js';
import { carregarConfig } from '../src/config.js';
import { abrirBanco } from '../src/db.js';
import { Emissor, type PedidoEmissao } from '../src/emissor.js';
import { SefinClient } from '../src/sefin.js';
import { gzipB64, ungzipB64 } from '../src/compressao.js';
import { verificarAssinatura } from '../src/assinatura.js';
import { validarXsd } from '../src/xsd.js';
import { gerarPfxTeste } from './certTeste.js';

/** Servidor TLS do mock com certificado próprio; exige certificado de cliente (mTLS). */
function certServidor() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const c = forge.pki.createCertificate();
  c.publicKey = keys.publicKey;
  c.serialNumber = '02';
  c.validity.notBefore = new Date(Date.now() - 86_400_000);
  c.validity.notAfter = new Date(Date.now() + 86_400_000);
  const a = [{ name: 'commonName', value: 'localhost' }];
  c.setSubject(a); c.setIssuer(a);
  c.setExtensions([{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }]);
  c.sign(keys.privateKey, forge.md.sha256.create());
  return { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(c) };
}

const CHAVE = '355030822123456780001950000000000000042612345678'.padEnd(49, '0') + '9';

function nfseFalsa(dps: string, chave: string): string {
  const dpsSemDecl = dps.replace(/^<\?xml[^>]*\?>/, '');
  return `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02"><infNFSe Id="NFS${chave}"><xLocEmi>São Paulo</xLocEmi><xLocPrestacao>São Paulo</xLocPrestacao><nNFSe>42</nNFSe><xTribNac>Análise e desenvolvimento de sistemas</xTribNac><verAplic>SefinNac</verAplic><ambGer>2</ambGer><tpEmis>1</tpEmis><cStat>100</cStat><dhProc>2026-12-18T12:00:05-03:00</dhProc><nDFSe>1</nDFSe><emit><CNPJ>12345678000195</CNPJ><IM>1234567</IM><xNome>EMPRESA TESTE LTDA</xNome><enderNac><xLgr>Rua A</xLgr><nro>10</nro><xBairro>Centro</xBairro><cMun>3550308</cMun><UF>SP</UF><CEP>01001000</CEP></enderNac></emit><valores><vBC>1500.00</vBC><pAliqAplic>2.00</pAliqAplic><vISSQN>30.00</vISSQN><vLiq>1500.00</vLiq></valores>${dpsSemDecl}</infNFSe></NFSe>`;
}

let cert: Certificado;
let server: https.Server;
let base = '';
let modo: 'ok' | 'timeout' | 'rejeita' = 'ok';
const recebidas: string[] = [];
const processadas = new Map<string, string>(); // idDps -> chave
let clienteApresentouCert = false;

beforeAll(async () => {
  cert = lerPfx(gerarPfxTeste(), 'teste');
  const sc = certServidor();
  server = https.createServer({ key: sc.key, cert: sc.cert, requestCert: true, rejectUnauthorized: false }, (req, res) => {
    clienteApresentouCert = !!(req.socket as import('node:tls').TLSSocket).getPeerCertificate()?.subject;
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = (s: number, o: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.method === 'POST' && req.url === '/nfse') {
        const dps = ungzipB64(JSON.parse(body).dpsXmlGZipB64);
        recebidas.push(dps);
        const id = /Id="(DPS\d+)"/.exec(dps)![1];
        if (modo === 'rejeita') return json(400, { erros: [{ Codigo: 'E0595', Descricao: 'Não é permitido informar alíquota superior a 5%.' }] });
        processadas.set(id, CHAVE);
        if (modo === 'timeout') return; // processa, mas não responde (resposta perdida)
        return json(201, { chaveAcesso: CHAVE, idDps: id, nfseXmlGZipB64: gzipB64(nfseFalsa(dps, CHAVE)), alertas: [] });
      }
      const mDps = /^\/dps\/(DPS\d+)$/.exec(req.url ?? '');
      if (req.method === 'GET' && mDps) {
        const ch = processadas.get(mDps[1]);
        return ch ? json(200, { chaveAcesso: ch }) : json(404, { erros: [] });
      }
      if (req.method === 'GET' && req.url === `/nfse/${CHAVE}`) {
        return json(200, { chaveAcesso: CHAVE, nfseXmlGZipB64: gzipB64(nfseFalsa(recebidas.at(-1)!, CHAVE)) });
      }
      if (req.method === 'POST' && req.url === `/nfse/${CHAVE}/eventos`) {
        const ped = ungzipB64(JSON.parse(body).pedidoRegistroEventoXmlGZipB64);
        recebidas.push(ped);
        return json(201, { eventoXmlGZipB64: gzipB64(`<evento>${ped}</evento>`) });
      }
      json(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `https://localhost:${(server.address() as import('node:net').AddressInfo).port}`;
  (globalThis as Record<string, unknown>).__ca = sc.cert;
});
afterAll(() => server?.close());

function montar(timeoutMs = 5000) {
  const dir = mkdtempSync(join(tmpdir(), 'nfse-it-'));
  const config = carregarConfig({
    NFSE_AMBIENTE: '2', NFSE_CERT_PFX_PATH: 'x', PRESTADOR_CNPJ: '12345678000195', PRESTADOR_IM: '1234567',
    PRESTADOR_RAZAO_SOCIAL: 'Empresa Teste Ltda', PRESTADOR_COD_MUNICIPIO_IBGE: '3550308', PRESTADOR_OP_SIMPLES_NACIONAL: '3',
    PRESTADOR_REG_AP_TRIB_SN: '1', SMTP_FROM: 'nfse@empresa.com.br', NFSE_STORAGE_DIR: join(dir, 'notas'),
  } as NodeJS.ProcessEnv);
  const banco = abrirBanco(':memory:');
  const sefin = new SefinClient(base, cert, timeoutMs, (globalThis as Record<string, unknown>).__ca as string);
  const smtp = nodemailer.createTransport({ jsonTransport: true });
  const enviados: { to: unknown; subject: string; attachments: { filename: string }[] }[] = [];
  const orig = smtp.sendMail.bind(smtp);
  smtp.sendMail = (async (m: never) => { const r = await orig(m); enviados.push(JSON.parse((r as { message: string }).message)); return r; }) as never;
  const logs: string[] = [];
  const emissor = new Emissor({ config, cert, banco, sefin, smtp, log: (m) => logs.push(m) });
  return { emissor, banco, enviados, dir, config, logs };
}

const pedido: PedidoEmissao = {
  tomador: { cnpj: '11222333000181', nome: 'Cliente Exemplo S.A.', email: 'financeiro@cliente.com.br' },
  servico: { codTributacaoNacional: '010101', descricao: 'Desenvolvimento de software', codMunicipioPrestacao: '3550308' },
  valorServico: 1500,
  tributacao: { tribIssqn: '1', tipoRetencaoIssqn: '1', percentualSimples: 6 },
};

describe('fluxo completo contra Sefin simulada', () => {
  it('emite com mTLS, guarda XML/PDF e envia e-mail ao tomador', async () => {
    modo = 'ok';
    const { emissor, enviados, config } = montar();
    const n = await emissor.emitir(pedido);
    expect(clienteApresentouCert).toBe(true);
    expect(n.status).toBe('autorizada');
    expect(n.chave).toBe(CHAVE);
    expect(verificarAssinatura(recebidas.at(-1)!, cert.certificadoPem)).toBe(true);
    const pasta = join(config.NFSE_STORAGE_DIR, '2026-12');
    expect(existsSync(pasta)).toBe(true);
    expect(readdirSync(pasta).sort()).toEqual([`${CHAVE}.pdf`, `${CHAVE}.xml`]);
    expect(enviados).toHaveLength(1);
    expect(enviados[0].to).toEqual([{ address: 'financeiro@cliente.com.br', name: '' }]);
    expect(enviados[0].subject).toContain('[HOMOLOGAÇÃO] NFS-e nº 42');
    expect(enviados[0].attachments.map((a) => a.filename)).toEqual([`NFSe-42-${CHAVE}.xml`, 'DANFSe-42.pdf']);
    expect(n.email_enviado_em).toBeTruthy();
  });

  it('timeout não duplica: fica pendente e reconcilia pela consulta da DPS', async () => {
    modo = 'timeout';
    const { emissor, banco } = montar(800);
    const antes = recebidas.length;
    const n = await emissor.emitir(pedido);
    expect(n.status).toBe('pendente');
    modo = 'ok';
    await emissor.reconciliar();
    const depois = banco.porId(n.id)!;
    expect(depois.status).toBe('autorizada');
    expect(recebidas.length - antes).toBe(1); // não retransmitiu: recuperou pela chave
  });

  it('rejeição fica registrada com os códigos da Sefin', async () => {
    modo = 'rejeita';
    const { emissor } = montar();
    const n = await emissor.emitir(pedido);
    expect(n.status).toBe('rejeitada');
    expect(n.erros).toContain('E0595');
    modo = 'ok';
  });

  it('cancela com pedido de evento assinado e válido no XSD', async () => {
    modo = 'ok';
    const { emissor } = montar();
    const n = await emissor.emitir(pedido);
    const c = await emissor.cancelar(n.chave!, '1', 'Erro no valor do serviço informado');
    expect(c.status).toBe('cancelada');
    const ped = recebidas.at(-1)!;
    expect(ped).toContain(`Id="PRE${CHAVE}101101"`);
    expect(validarXsd(ped, '1.02', 'pedRegEvento')).toEqual([]);
    expect(verificarAssinatura(ped, cert.certificadoPem)).toBe(true);
  });
});
