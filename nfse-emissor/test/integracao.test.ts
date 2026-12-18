import https from 'node:https';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import forge from 'node-forge';
import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { lerPfx, type Certificado } from '../src/certificado.js';
import { carregarConfig } from '../src/config.js';
import { abrirBanco } from '../src/db.js';
import { criarContexto } from '../src/contexto.js';
import { criarServidor } from '../src/servidor.js';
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
let pfxTeste: Buffer;
let server: https.Server;
let base = '';
let modo: 'ok' | 'timeout' | 'rejeita' = 'ok';
const recebidas: string[] = [];
const processadas = new Map<string, string>(); // idDps -> chave
let clienteApresentouCert = false;

beforeAll(async () => {
  pfxTeste = gerarPfxTeste();
  cert = lerPfx(pfxTeste, 'teste');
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

async function montar(timeoutMs = 5000) {
  const dir = mkdtempSync(join(tmpdir(), 'nfse-it-'));
  const config = carregarConfig({ NFSE_DATA_DIR: dir } as NodeJS.ProcessEnv);
  const smtp = nodemailer.createTransport({ jsonTransport: true });
  const enviados: { to: unknown; subject: string; attachments: { filename: string }[] }[] = [];
  const orig = smtp.sendMail.bind(smtp);
  smtp.sendMail = (async (m: never) => { const r = await orig(m); enviados.push(JSON.parse((r as { message: string }).message)); return r; }) as never;
  const ctx = criarContexto({ config, banco: abrirBanco(':memory:'), chave: randomBytes(32), sefinUrl: base, sefinCa: (globalThis as Record<string, unknown>).__ca as string, sefinTimeoutMs: timeoutMs, smtpFake: smtp });
  const app = await criarServidor(ctx);
  let cookie = '';
  const req = async (method: string, url: string, body?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url, payload: body as object, headers: cookie ? { cookie } : {} });
    const sc = r.headers['set-cookie'];
    if (sc) cookie = String(Array.isArray(sc) ? sc[0] : sc).split(';')[0];
    return { status: r.statusCode, json: r.headers['content-type']?.toString().includes('json') ? r.json() : undefined, raw: r };
  };
  // primeiro acesso + cadastros pela API, como a interface faz
  expect((await req('GET', '/api/notas')).status).toBe(401);
  expect((await req('POST', '/api/auth/configurar', { senha: 'senha-forte-123' })).status).toBe(200);
  const emp = await req('POST', '/api/empresas', {
    cnpj: '12.345.678/0001-95', razao_social: 'Empresa Teste Ltda', im: '1234567', cod_municipio: '3550308',
    op_simples: '3', reg_ap_trib_sn: '1', reg_esp_trib: '0', serie: '1', ambiente: '2',
    smtp_host: 'smtp.teste', smtp_from: 'nfse@empresa.com.br', smtp_pass: 'segredo',
  });
  expect(emp.status, JSON.stringify(emp.json)).toBe(200);
  expect(emp.json.smtp_pass).toBeUndefined();
  const boundary = 'XBOUND';
  const multipartBody = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="senha"\r\n\r\nteste\r\n--${boundary}\r\nContent-Disposition: form-data; name="pfx"; filename="e.pfx"\r\nContent-Type: application/x-pkcs12\r\n\r\n`),
    pfxTeste, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const up = await app.inject({ method: 'POST', url: `/api/empresas/${emp.json.id}/certificado`, payload: multipartBody, headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
  expect(up.statusCode, up.body).toBe(200);
  const serv = await req('POST', '/api/servicos', {
    estabelecimento_id: emp.json.id, nome: 'Desenvolvimento', cod_trib_nac: '010101', descricao_padrao: 'Desenvolvimento de software',
    trib_issqn: '1', tipo_ret_issqn: '1', perc_simples: 6,
  });
  expect(serv.status, JSON.stringify(serv.json)).toBe(200);
  const cli = await req('POST', '/api/clientes', { documento: '11.222.333/0001-81', nome: 'Cliente Exemplo S.A.', email: 'financeiro@cliente.com.br', cod_municipio: '3304557' });
  expect(cli.status, JSON.stringify(cli.json)).toBe(200);
  const emitir = (extra: object = {}) => req('POST', '/api/notas', {
    estabelecimento_id: emp.json.id, servico_id: serv.json.id, cliente_id: cli.json.id, descricao: 'Desenvolvimento de software',
    valor: 1500, competencia: '2026-12-18', cod_municipio_prestacao: '3550308', enviar_email: true, ...extra,
  });
  return { ctx, req, emitir, enviados, dir, empId: emp.json.id as number };
}

describe('fluxo completo pela API web contra Sefin simulada', () => {
  it('emite com mTLS, guarda XML/PDF e envia e-mail ao tomador', async () => {
    modo = 'ok';
    const { emitir, enviados, dir, req } = await montar();
    const r = await emitir();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(clienteApresentouCert).toBe(true);
    expect(r.json.status).toBe('autorizada');
    expect(r.json.chave).toBe(CHAVE);
    expect(verificarAssinatura(recebidas.at(-1)!, cert.certificadoPem)).toBe(true);
    const pasta = join(dir, 'notas', '12345678000195', '2026-12');
    expect(readdirSync(pasta).sort()).toEqual([`${CHAVE}.pdf`, `${CHAVE}.xml`]);
    expect(enviados).toHaveLength(1);
    expect(enviados[0].to).toEqual([{ address: 'financeiro@cliente.com.br', name: '' }]);
    expect(enviados[0].subject).toContain('[HOMOLOGAÇÃO] NFS-e nº 42');
    expect(enviados[0].attachments.map((a) => a.filename)).toEqual([`NFSe-42-${CHAVE}.xml`, 'DANFSe-42.pdf']);
    const pdf = await req('GET', `/api/notas/${r.json.id}/pdf`);
    expect(pdf.raw.headers['content-type']).toBe('application/pdf');
    expect(pdf.raw.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('prévia calcula ISS retido e valor líquido', async () => {
    const { req, empId, ctx } = await montar();
    const sid = ctx.banco.servicos.listar()[0].id;
    ctx.banco.servicos.atualizar(sid, { aliquota_iss: 2 });
    const p = await req('POST', '/api/notas/previa', { estabelecimento_id: empId, servico_id: sid, descricao: 'x x x', valor: 1000, desconto: 100, competencia: '2026-12-18', cod_municipio_prestacao: '3550308', tipo_ret_issqn: '2' });
    expect(p.json).toMatchObject({ base_calculo: 900, valor_iss: 18, iss_retido: true, valor_liquido: 882 });
  });

  it('timeout não duplica: fica pendente e reconcilia pela consulta da DPS', async () => {
    modo = 'timeout';
    const { emitir, req } = await montar(800);
    const antes = recebidas.length;
    const r = await emitir();
    expect(r.json.status).toBe('pendente');
    modo = 'ok';
    await req('POST', '/api/notas/reconciliar', {});
    const lista = await req('GET', '/api/notas');
    expect(lista.json[0].status).toBe('autorizada');
    expect(recebidas.length - antes).toBe(1);
  });

  it('rejeição fica registrada com os códigos da Sefin', async () => {
    modo = 'rejeita';
    const { emitir } = await montar();
    const r = await emitir();
    expect(r.json.status).toBe('rejeitada');
    expect(r.json.erros[0].codigo).toBe('E0595');
    modo = 'ok';
  });

  it('cancela com pedido de evento assinado e válido no XSD', async () => {
    modo = 'ok';
    const { emitir, req } = await montar();
    const n = await emitir();
    const c = await req('POST', `/api/notas/${n.json.id}/cancelar`, { motivo: '1', justificativa: 'Erro no valor do serviço informado' });
    expect(c.json.status).toBe('cancelada');
    const ped = recebidas.at(-1)!;
    expect(ped).toContain(`Id="PRE${CHAVE}101101"`);
    expect(await validarXsd(ped, '1.02', 'pedRegEvento')).toEqual([]);
    expect(verificarAssinatura(ped, cert.certificadoPem)).toBe(true);
  });

  it('bloqueia ir para produção sem nota autorizada em homologação', async () => {
    const { req, empId } = await montar();
    const e = (await req('GET', '/api/empresas')).json[0];
    const r = await req('PUT', `/api/empresas/${empId}`, { ...e, ambiente: '1' });
    expect(r.status).toBe(400);
    expect(r.json.erro).toMatch(/homologação/);
  });

  it('catálogos: município por nome e serviço por palavra', async () => {
    const { req } = await montar();
    expect((await req('GET', '/api/catalogo/municipios?q=sao%20paulo')).json[0]).toEqual({ c: '3550308', n: 'São Paulo', uf: 'SP' });
    const s = (await req('GET', '/api/catalogo/servicos?q=desenvolvimento%20sistemas')).json;
    expect(s[0].cod).toBe('010101');
    expect(s[0].nbs.length).toBeGreaterThan(0);
  });
});
