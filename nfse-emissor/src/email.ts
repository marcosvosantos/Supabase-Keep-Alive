import nodemailer, { type Transporter } from 'nodemailer';
import type { Config } from './config.js';
import type { ResumoNfse } from './nfse.js';

export interface Envio {
  para: string;
  nfse: ResumoNfse;
  xml: string;
  pdf: Buffer;
  nomeEmpresa: string;
}

export function criarTransporte(c: Config): Transporter | null {
  if (!c.SMTP_HOST || !c.SMTP_FROM) return null;
  return nodemailer.createTransport({
    host: c.SMTP_HOST,
    port: c.SMTP_PORT,
    secure: c.SMTP_SECURE,
    auth: c.SMTP_USER ? { user: c.SMTP_USER, pass: c.SMTP_PASS } : undefined,
  });
}

const brl = (v: string) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const escHtml = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

export function montarMensagem(e: Envio, from: string, bcc?: string) {
  const n = e.nfse;
  const homolog = n.dps.tpAmb === '2';
  const assunto = `${homolog ? '[HOMOLOGAÇÃO] ' : ''}NFS-e nº ${n.numero} - ${e.nomeEmpresa}`;
  const consulta = `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${n.chave}`;
  const html = `<p>Olá${n.tomador?.nome ? `, ${escHtml(n.tomador.nome)}` : ''}.</p>
<p>Segue a Nota Fiscal de Serviço eletrônica emitida por <b>${escHtml(e.nomeEmpresa)}</b>.</p>
<table cellpadding="4" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px">
<tr><td><b>Número</b></td><td>${n.numero}</td></tr>
<tr><td><b>Competência</b></td><td>${n.dps.dCompet.split('-').reverse().join('/')}</td></tr>
<tr><td><b>Valor líquido</b></td><td>${brl(n.valores.vLiq)}</td></tr>
<tr><td><b>Chave de acesso</b></td><td style="font-family:monospace">${n.chave}</td></tr>
</table>
<p>A autenticidade pode ser conferida no <a href="${consulta}">portal nacional da NFS-e</a>.</p>
${homolog ? '<p style="color:#c00"><b>Documento emitido em ambiente de homologação, sem validade jurídica.</b></p>' : ''}
<p>Os arquivos XML e PDF (DANFSe) estão anexos.</p>`;
  return {
    from,
    to: e.para,
    bcc,
    subject: assunto,
    html,
    attachments: [
      { filename: `NFSe-${n.numero}-${n.chave}.xml`, content: e.xml, contentType: 'application/xml' },
      { filename: `DANFSe-${n.numero}.pdf`, content: e.pdf, contentType: 'application/pdf' },
    ],
  };
}

export async function enviarNota(t: Transporter, c: Config, e: Envio): Promise<string> {
  const info = await t.sendMail(montarMensagem(e, c.SMTP_FROM!, c.SMTP_BCC));
  return info.messageId;
}
