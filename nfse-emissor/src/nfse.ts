import { DOMParser } from '@xmldom/xmldom';

/** Leitura dos campos da NFS-e autorizada (XML devolvido pela Sefin) usados no DANFSe, no e-mail e no banco. */
export interface ResumoNfse {
  chave: string;
  numero: string;
  dhProc: string;
  cStat: string;
  ambGer: string;
  municipioEmissor: string;
  descricaoTribNac: string;
  emitente: { doc: string; nome: string; im?: string; fone?: string; email?: string; endereco: string; uf: string };
  tomador?: { doc?: string; nome?: string; email?: string; endereco?: string };
  dps: { serie: string; numero: string; dhEmi: string; dCompet: string; tpAmb: string; tpEmit: string; finNFSe: string };
  servico: { codTribNac: string; codNbs?: string; descricao: string; localPrestacao: string; infoCompl?: string };
  valores: { vServ: string; vDescIncond?: string; vBC?: string; pAliq?: string; vISSQN?: string; vTotalRet?: string; vLiq: string; tribIssqn: string; tpRetIssqn: string };
}

type El = Element;

function filho(e: El | undefined, ...caminho: string[]): El | undefined {
  let cur: El | undefined = e;
  for (const nome of caminho) {
    if (!cur) return undefined;
    let achou: El | undefined;
    for (let n = cur.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1 && (n as El).localName === nome) { achou = n as El; break; }
    }
    cur = achou;
  }
  return cur;
}
const t = (e: El | undefined, ...c: string[]) => filho(e, ...c)?.textContent ?? undefined;

export function lerNfse(xml: string): ResumoNfse {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const raiz = doc.documentElement as unknown as El;
  const inf = filho(raiz, 'infNFSe');
  if (!inf) throw new Error('XML não é uma NFS-e (infNFSe ausente)');
  const infDps = filho(inf, 'DPS', 'infDPS');
  const emit = filho(inf, 'emit');
  const en = filho(emit, 'enderNac');
  const toma = filho(infDps, 'toma');
  const tEnd = filho(toma, 'end');
  const vals = filho(inf, 'valores');
  const dv = filho(infDps, 'valores');
  const id = inf.getAttribute('Id') ?? inf.getAttribute('id') ?? '';

  return {
    chave: id.replace(/^NFS/, ''),
    numero: t(inf, 'nNFSe') ?? '',
    dhProc: t(inf, 'dhProc') ?? '',
    cStat: t(inf, 'cStat') ?? '',
    ambGer: t(inf, 'ambGer') ?? '',
    municipioEmissor: t(inf, 'xLocEmi') ?? '',
    descricaoTribNac: t(inf, 'xTribNac') ?? '',
    emitente: {
      doc: t(emit, 'CNPJ') ?? t(emit, 'CPF') ?? '',
      nome: t(emit, 'xNome') ?? '',
      im: t(emit, 'IM'),
      fone: t(emit, 'fone'),
      email: t(emit, 'email'),
      endereco: [t(en, 'xLgr'), t(en, 'nro'), t(en, 'xCpl'), t(en, 'xBairro')].filter(Boolean).join(', ') + (t(en, 'CEP') ? ` - CEP ${t(en, 'CEP')}` : ''),
      uf: t(en, 'UF') ?? '',
    },
    tomador: toma
      ? {
          doc: t(toma, 'CNPJ') ?? t(toma, 'CPF'),
          nome: t(toma, 'xNome'),
          email: t(toma, 'email'),
          endereco: tEnd ? [t(tEnd, 'xLgr'), t(tEnd, 'nro'), t(tEnd, 'xCpl'), t(tEnd, 'xBairro')].filter(Boolean).join(', ') + (t(tEnd, 'endNac', 'CEP') ? ` - CEP ${t(tEnd, 'endNac', 'CEP')}` : '') : undefined,
        }
      : undefined,
    dps: {
      serie: t(infDps, 'serie') ?? '',
      numero: t(infDps, 'nDPS') ?? '',
      dhEmi: t(infDps, 'dhEmi') ?? '',
      dCompet: t(infDps, 'dCompet') ?? '',
      tpAmb: t(infDps, 'tpAmb') ?? '',
      tpEmit: t(infDps, 'tpEmit') ?? '',
      finNFSe: t(infDps, 'finNFSe') ?? '0',
    },
    servico: {
      codTribNac: t(infDps, 'serv', 'cServ', 'cTribNac') ?? '',
      codNbs: t(infDps, 'serv', 'cServ', 'cNBS'),
      descricao: t(infDps, 'serv', 'cServ', 'xDescServ') ?? '',
      localPrestacao: t(inf, 'xLocPrestacao') ?? '',
      infoCompl: t(infDps, 'serv', 'infoCompl', 'xInfComp') ?? t(inf, 'xOutInf'),
    },
    valores: {
      vServ: t(dv, 'vServPrest', 'vServ') ?? '0',
      vDescIncond: t(dv, 'vDescCondIncond', 'vDescIncond'),
      vBC: t(vals, 'vBC'),
      pAliq: t(vals, 'pAliqAplic'),
      vISSQN: t(vals, 'vISSQN'),
      vTotalRet: t(vals, 'vTotalRet'),
      vLiq: t(vals, 'vLiq') ?? '0',
      tribIssqn: t(dv, 'trib', 'tribMun', 'tribISSQN') ?? '',
      tpRetIssqn: t(dv, 'trib', 'tribMun', 'tpRetISSQN') ?? '',
    },
  };
}
