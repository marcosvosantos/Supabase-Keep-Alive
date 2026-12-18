import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { ResumoNfse } from './nfse.js';

/**
 * DANFSe v2.1 conforme NT SE/CGNFS-e nº 008 (a API pública do DANFSe foi suspensa em 03/08/2026;
 * cabe ao emissor gerar o PDF). Medidas da NT em cm, convertidas para pontos.
 * Helvetica substitui Arial / MS Sans Serif (fontes padrão do PDF, sem embutir arquivo).
 */
const cm = (v: number) => v * 28.3465;
const ML = cm(0.3);
const W = cm(20.4);

const TP_EMIT: Record<string, string> = { '1': 'Prestador', '2': 'Tomador', '3': 'Intermediário' };
const FIN: Record<string, string> = { '0': 'NFS-e regular' };
const AMB_GER: Record<string, string> = { '1': 'Sistema Próprio do Município', '2': 'Sefin Nacional NFS-e' };
const TRIB: Record<string, string> = { '1': 'Operação Tributável', '2': 'Imunidade', '3': 'Exportação de Serviço', '4': 'Não Incidência' };
const RET: Record<string, string> = { '1': 'Não Retido', '2': 'Retido pelo Tomador', '3': 'Retido pelo Intermediário' };
const CSTAT: Record<string, string> = { '100': 'NFS-e Gerada', '101': 'NFS-e de Substituição Gerada', '102': 'NFS-e de Decisão Judicial', '103': 'NFS-e Avulsa' };

const fmtDoc = (d?: string) =>
  !d ? '-' : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.length === 11 ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : d;
const fmtData = (iso?: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '-');
const fmtDH = (iso?: string) => (iso ? `${fmtData(iso)} ${iso.slice(11, 19)}` : '-');
const fmtR$ = (v?: string) => (v === undefined ? '-' : 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const corta = (s: string, n: number) => (s.length > n ? s.slice(0, n - 3) + '...' : s);

export async function gerarDanfse(n: ResumoNfse, urlConsulta = 'https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave='): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `DANFSe ${n.numero}`, Subject: n.chave } });
  const chunks: Buffer[] = [];
  doc.on('data', (c) => chunks.push(c));
  const fim = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));

  const homolog = n.dps.tpAmb === '2';
  let y = cm(0.3);

  // Cabeçalho
  doc.rect(ML, y, W, cm(1.16)).stroke();
  doc.font('Helvetica-Bold').fontSize(12).text('NFS-e', ML + cm(0.3), y + cm(0.35));
  doc.font('Helvetica-Bold').fontSize(9).text('DANFSe v2.1', cm(5.41), y + cm(0.15), { width: cm(10.19), align: 'center' });
  doc.text('Documento Auxiliar da NFS-e', cm(5.41), y + cm(0.5), { width: cm(10.19), align: 'center' });
  if (homolog) doc.fillColor('red').text('NFS-e SEM VALIDADE JURÍDICA', cm(5.41), y + cm(0.85), { width: cm(10.19), align: 'center' }).fillColor('black');
  doc.font('Helvetica').fontSize(8).text(`Município: ${corta(`${n.municipioEmissor} / ${n.emitente.uf}`, 37)}`, cm(15.62), y + cm(0.1), { width: cm(5.0) });
  doc.fontSize(6).text(`Ambiente Gerador: ${AMB_GER[n.ambGer] ?? n.ambGer}`, cm(15.62), y + cm(0.67), { width: cm(5.0) });
  doc.text(`Tipo de Ambiente: ${homolog ? 'Homologação' : 'Produção'}`, cm(15.62), y + cm(0.92), { width: cm(5.0) });
  y = cm(1.48);

  // Dados da NFS-e
  const campo = (rotulo: string, valor: string, x: number, yy: number, w: number) => {
    doc.font('Helvetica-Bold').fontSize(6).text(rotulo, x + 2, yy + 2, { width: w - 4 });
    doc.font('Helvetica').fontSize(7).text(valor || '-', x + 2, yy + 10, { width: w - 4 });
  };
  doc.rect(ML, y, W, cm(2.84)).stroke();
  doc.font('Helvetica-Bold').fontSize(7).text('CHAVE DE ACESSO DA NFS-E', ML + 2, y + 2);
  doc.font('Helvetica').fontSize(8).text(n.chave, ML + 2, y + 11);
  const linha = (yy: number, itens: [string, string][]) => itens.forEach(([r, v], i) => campo(r, v, ML + i * cm(5.11), yy, cm(5.09)));
  linha(cm(2.27), [['NÚMERO DA NFS-E', n.numero], ['COMPETÊNCIA DA NFS-E', fmtData(n.dps.dCompet)], ['DATA E HORA DA EMISSÃO DA NFS-E', fmtDH(n.dhProc)]]);
  linha(cm(2.96), [['NÚMERO DA DPS', n.dps.numero], ['SÉRIE DA DPS', n.dps.serie], ['DATA E HORA DA EMISSÃO DA DPS', fmtDH(n.dps.dhEmi)]]);
  linha(cm(3.65), [['EMITENTE DA NFS-E', TP_EMIT[n.dps.tpEmit] ?? n.dps.tpEmit], ['SITUAÇÃO DA NFS-E', corta(CSTAT[n.cStat] ?? n.cStat, 40)], ['FINALIDADE', FIN[n.dps.finNFSe] ?? n.dps.finNFSe]]);

  const qr = await QRCode.toBuffer(urlConsulta + n.chave, { margin: 0, width: 200, errorCorrectionLevel: 'M' });
  doc.image(qr, cm(17.48), cm(1.67), { width: cm(1.6), height: cm(1.6) });
  doc.font('Helvetica').fontSize(6).text(
    'A autenticidade desta NFS-e pode ser verificada pela leitura deste código QR ou pela consulta da chave de acesso no portal nacional da NFS-e',
    cm(16.0), cm(3.36), { width: cm(4.6), align: 'center' },
  );
  y = cm(4.34);

  const bloco = (titulo: string, altura: number, conteudo: (y0: number) => void) => {
    doc.rect(ML, y, W, altura).stroke();
    doc.font('Helvetica-Bold').fontSize(7).text(titulo, ML + 2, y + 2);
    conteudo(y + 10);
    y += altura;
  };
  const col = (i: number) => ML + i * cm(5.11);

  bloco('PRESTADOR / FORNECEDOR', cm(2.0), (y0) => {
    campo('CNPJ / CPF / NIF', fmtDoc(n.emitente.doc), col(0), y0, cm(5.09));
    campo('Inscrição Municipal', n.emitente.im ?? '-', col(1), y0, cm(5.09));
    campo('Telefone', n.emitente.fone ?? '-', col(2), y0, cm(5.09));
    campo('E-mail', n.emitente.email ?? '-', col(3), y0, cm(5.09));
    campo('Nome / Nome Empresarial', corta(n.emitente.nome, 77), col(0), y0 + cm(0.65), cm(10.19));
    campo('Endereço', n.emitente.endereco, col(2), y0 + cm(0.65), cm(10.19));
  });

  bloco('TOMADOR / ADQUIRENTE', cm(2.0), (y0) => {
    const tm = n.tomador;
    campo('CNPJ / CPF / NIF', fmtDoc(tm?.doc), col(0), y0, cm(5.09));
    campo('E-mail', tm?.email ?? '-', col(1), y0, cm(10.19));
    campo('Nome / Nome Empresarial', corta(tm?.nome ?? 'Tomador não identificado', 77), col(0), y0 + cm(0.65), cm(10.19));
    campo('Endereço', tm?.endereco ?? '-', col(2), y0 + cm(0.65), cm(10.19));
  });

  bloco('SERVIÇO PRESTADO', cm(1.4), (y0) => {
    campo('Código de Tributação Nacional', `${n.servico.codTribNac} - ${corta(n.descricaoTribNac, 120)}`, col(0), y0, cm(15.3));
    campo('Local da Prestação', n.servico.localPrestacao, col(3), y0, cm(5.09));
  });

  const hDesc = Math.max(cm(2.2), doc.font('Helvetica').fontSize(7).heightOfString(n.servico.descricao, { width: W - 4 }) + 16);
  bloco('DESCRIÇÃO DO SERVIÇO', hDesc, (y0) => {
    doc.font('Helvetica').fontSize(7).text(n.servico.descricao, ML + 2, y0 + 2, { width: W - 4 });
  });

  bloco('TRIBUTAÇÃO MUNICIPAL (ISSQN)', cm(1.4), (y0) => {
    campo('Tributação do ISSQN', TRIB[n.valores.tribIssqn] ?? n.valores.tribIssqn, col(0), y0, cm(5.09));
    campo('Retenção do ISSQN', RET[n.valores.tpRetIssqn] ?? n.valores.tpRetIssqn, col(1), y0, cm(5.09));
    campo('Alíquota Aplicada', n.valores.pAliq ? `${n.valores.pAliq.replace('.', ',')}%` : '-', col(2), y0, cm(5.09));
    campo('Valor do ISSQN', fmtR$(n.valores.vISSQN), col(3), y0, cm(5.09));
  });

  bloco('VALOR TOTAL DA NFS-E', cm(1.4), (y0) => {
    campo('Valor do Serviço', fmtR$(n.valores.vServ), col(0), y0, cm(5.09));
    campo('Desconto Incondicionado', fmtR$(n.valores.vDescIncond ?? '0'), col(1), y0, cm(5.09));
    campo('Total das Retenções', fmtR$(n.valores.vTotalRet ?? '0'), col(2), y0, cm(5.09));
    campo('Valor Líquido da NFS-e', fmtR$(n.valores.vLiq), col(3), y0, cm(5.09));
  });

  if (n.servico.infoCompl) {
    bloco('INFORMAÇÕES COMPLEMENTARES', cm(1.6), (y0) => {
      doc.font('Helvetica').fontSize(7).text(n.servico.infoCompl!, ML + 2, y0 + 2, { width: W - 4 });
    });
  }

  doc.end();
  return fim;
}
