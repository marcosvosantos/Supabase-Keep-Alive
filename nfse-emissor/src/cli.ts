#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { carregarCertificado, diasParaVencer, verificarCertificado } from './certificado.js';
import { carregarConfig, urlSefin } from './config.js';
import { abrirBanco } from './db.js';
import { criarTransporte } from './email.js';
import { Emissor, type PedidoEmissao } from './emissor.js';
import { SefinClient } from './sefin.js';
import { gerarDanfse } from './danfse.js';
import { lerNfse } from './nfse.js';

function contexto() {
  const config = carregarConfig();
  const cert = carregarCertificado(config.NFSE_CERT_PFX_PATH, config.NFSE_CERT_SENHA);
  const problemas = verificarCertificado(cert, config.PRESTADOR_CNPJ);
  if (problemas.length) throw new Error(`Certificado com problema:\n- ${problemas.join('\n- ')}`);
  const dias = diasParaVencer(cert);
  if (dias <= 30) console.warn(`ATENÇÃO: certificado vence em ${dias} dia(s) (${cert.validoAte.toLocaleDateString('pt-BR')}).`);
  const banco = abrirBanco(config.NFSE_DB_PATH);
  const sefin = new SefinClient(urlSefin(config), cert);
  const emissor = new Emissor({ config, cert, banco, sefin, smtp: criarTransporte(config) });
  return { config, cert, banco, sefin, emissor };
}

const prog = new Command('nfse').description('Emissor próprio de NFS-e (Padrão Nacional)');

prog.command('certificado').description('Mostra dados e validade do certificado A1').action(() => {
  const config = carregarConfig();
  const cert = carregarCertificado(config.NFSE_CERT_PFX_PATH, config.NFSE_CERT_SENHA);
  console.log({ titular: cert.titular, cnpj: cert.cnpj, validoDe: cert.validoDe, validoAte: cert.validoAte, diasParaVencer: diasParaVencer(cert) });
  const p = verificarCertificado(cert, config.PRESTADOR_CNPJ);
  console.log(p.length ? `Problemas:\n- ${p.join('\n- ')}` : 'Certificado OK para o prestador configurado.');
});

prog.command('municipio').description('Consulta convênio e parâmetros do serviço no município')
  .argument('[codServico]', 'código de tributação nacional (6 dígitos)')
  .action(async (codServico?: string) => {
    const { config, sefin } = contexto();
    const m = config.PRESTADOR_COD_MUNICIPIO_IBGE;
    console.log(JSON.stringify(await sefin.convenioMunicipio(m), null, 2));
    if (codServico) console.log(JSON.stringify(await sefin.parametrosServico(m, codServico), null, 2));
  });

prog.command('emitir').description('Emite NFS-e a partir de um JSON (ver exemplos/nota.json)')
  .argument('<arquivo>')
  .option('--sem-email', 'não enviar ao tomador')
  .action(async (arquivo: string, o: { semEmail?: boolean }) => {
    const { emissor, config } = contexto();
    const pedido = JSON.parse(readFileSync(arquivo, 'utf8')) as PedidoEmissao;
    if (o.semEmail) pedido.enviarEmail = false;
    if (config.NFSE_AMBIENTE === '1') console.log('>>> AMBIENTE DE PRODUÇÃO: a nota terá validade fiscal.');
    const n = await emissor.emitir(pedido);
    console.log(`Status: ${n.status}${n.chave ? ` | chave ${n.chave}` : ''}`);
    process.exitCode = n.status === 'autorizada' ? 0 : 1;
  });

prog.command('reconciliar').description('Resolve notas pendentes (timeout) e reenvia e-mails que falharam').action(async () => {
  const { emissor } = contexto();
  const r = await emissor.reconciliar();
  console.log(`${r.length} nota(s) processada(s).`);
});

prog.command('cancelar').description('Cancela NFS-e (evento 101101)')
  .argument('<chave>')
  .requiredOption('-m, --motivo <1|2|9>', '1 Erro na emissão | 2 Serviço não prestado | 9 Outros')
  .requiredOption('-j, --justificativa <texto>', 'mínimo 15 caracteres')
  .action(async (chave: string, o: { motivo: '1' | '2' | '9'; justificativa: string }) => {
    const { emissor } = contexto();
    await emissor.cancelar(chave, o.motivo, o.justificativa);
  });

prog.command('reenviar').description('Reenvia XML+PDF por e-mail').argument('<chave>').option('--para <email>')
  .action(async (chave: string, o: { para?: string }) => {
    const { emissor, banco } = contexto();
    const n = banco.porChave(chave);
    if (!n) throw new Error('Chave não encontrada');
    await emissor.enviarEmail(n.id, undefined, o.para);
  });

prog.command('danfse').description('Gera o PDF do DANFSe a partir de um XML de NFS-e').argument('<xml>').argument('<saida.pdf>')
  .action(async (xml: string, saida: string) => {
    writeFileSync(saida, await gerarDanfse(lerNfse(readFileSync(xml, 'utf8'))));
    console.log(`Gerado ${saida}`);
  });

prog.command('listar').description('Últimas notas').option('-n <qtd>', 'quantidade', '20').action((o: { n: string }) => {
  const config = carregarConfig();
  const banco = abrirBanco(config.NFSE_DB_PATH);
  console.table(banco.listar(Number(o.n)).map((x) => ({ id: x.id, dps: `${x.serie}/${x.numero}`, amb: x.ambiente, status: x.status, nfse: x.numero_nfse, chave: x.chave, email: x.email_enviado_em ? 'enviado' : x.email_tomador ? 'pendente' : '-' })));
});

prog.parseAsync().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
