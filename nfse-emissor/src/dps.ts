import { dataBrasilia, dataHoraBrasilia, dec2, el, tag, txt } from './xml.js';

export const NS_NFSE = 'http://www.sped.fazenda.gov.br/nfse';

export interface Endereco {
  /** Código IBGE do município (7 dígitos). */
  codMunicipio: string;
  cep: string;
  logradouro: string;
  numero: string;
  complemento?: string;
  bairro: string;
}

export interface Tomador {
  cnpj?: string;
  cpf?: string;
  inscricaoMunicipal?: string;
  nome: string;
  endereco?: Endereco;
  fone?: string;
  /** E-mail para onde a nota será enviada. */
  email?: string;
}

export interface Prestador {
  cnpj: string;
  inscricaoMunicipal?: string;
  fone?: string;
  email?: string;
  /** 1 Não optante | 2 MEI | 3 ME/EPP */
  opSimplesNacional: '1' | '2' | '3';
  regApTribSN?: '1' | '2' | '3';
  regEspTrib: '0' | '1' | '2' | '3' | '4' | '5' | '6' | '9';
}

export interface IbsCbs {
  /** 0 = não é consumo final, 1 = consumo final */
  indFinal: '0' | '1';
  /** Código indicador da operação (Anexo VII), 6 dígitos. */
  cIndOp: string;
  /** CST IBS/CBS (3 dígitos) */
  cst: string;
  /** Classificação tributária IBS/CBS (6 dígitos) */
  cClassTrib: string;
}

export interface Servico {
  /** Código de tributação nacional: item(2) + subitem(2) + desdobro(2). */
  codTributacaoNacional: string;
  codTributacaoMunicipal?: string;
  /** Código NBS (9 dígitos). Obrigatório quando houver grupo IBS/CBS. */
  codNbs?: string;
  descricao: string;
  /** Município onde o serviço foi prestado (IBGE). */
  codMunicipioPrestacao: string;
  informacoesComplementares?: string;
}

export interface Tributacao {
  /** 1 Tributável | 2 Imunidade | 3 Exportação | 4 Não incidência */
  tribIssqn: '1' | '2' | '3' | '4';
  /** 1 Não retido | 2 Retido pelo tomador | 3 Retido pelo intermediário */
  tipoRetencaoIssqn: '1' | '2' | '3';
  /** Alíquota ISSQN em % (ex.: 2.5). Omitir quando o município não exige. */
  aliquotaIss?: number;
  /**
   * Total aproximado de tributos.
   * ME/EPP: informar `percentualSimples` (pTotTribSN). Demais: deixe vazio (indTotTrib=0).
   */
  percentualSimples?: number;
}

export interface DadosDps {
  ambiente: '1' | '2';
  versao: string;
  verAplic: string;
  serie: string;
  numero: number;
  emissao: Date;
  competencia: Date;
  codMunicipioEmissor: string;
  prestador: Prestador;
  tomador?: Tomador;
  servico: Servico;
  valorServico: number;
  descontoIncondicionado?: number;
  descontoCondicionado?: number;
  tributacao: Tributacao;
  ibsCbs?: IbsCbs;
}

/** "DPS" + cMun(7) + tpInsc(1) + inscrição(14) + série(5) + nDPS(15) = 45 posições. */
export function idDps(codMun: string, cnpjOuCpf: string, serie: string, numero: number): string {
  const tpInsc = cnpjOuCpf.length === 14 ? '2' : '1';
  const insc = cnpjOuCpf.padStart(14, '0');
  return `DPS${codMun}${tpInsc}${insc}${serie.padStart(5, '0')}${String(numero).padStart(15, '0')}`;
}

function endereco(e: Endereco): string {
  return el('end', [
    el('endNac', [tag('cMun', e.codMunicipio), tag('CEP', e.cep.replace(/\D/g, ''))]),
    tag('xLgr', txt(e.logradouro)),
    tag('nro', txt(e.numero)),
    tag('xCpl', e.complemento && txt(e.complemento)),
    tag('xBairro', txt(e.bairro)),
  ]);
}

function documento(cnpj?: string, cpf?: string): string {
  if (cnpj) return tag('CNPJ', cnpj.replace(/\D/g, ''));
  if (cpf) return tag('CPF', cpf.replace(/\D/g, ''));
  throw new Error('Informe CNPJ ou CPF');
}

/** Gera o XML da DPS (sem assinatura), compacto e na ordem exata do XSD. */
export function montarDps(d: DadosDps): { id: string; xml: string } {
  if (d.competencia > d.emissao) throw new Error('Competência não pode ser posterior à emissão (E0015)');
  if (d.tributacao.aliquotaIss !== undefined && d.tributacao.aliquotaIss > 5)
    throw new Error('Alíquota de ISSQN acima de 5% (E0595)');
  if (d.ibsCbs && !d.servico.codNbs) throw new Error('Código NBS obrigatório quando há grupo IBS/CBS (E0322)');

  const id = idDps(d.codMunicipioEmissor, d.prestador.cnpj, d.serie, d.numero);
  const p = d.prestador;
  const t = d.tomador;
  const tr = d.tributacao;

  const prest = el('prest', [
    tag('CNPJ', p.cnpj),
    tag('IM', p.inscricaoMunicipal),
    // tpEmit=1: xNome e end do prestador NÃO podem ser informados (E0121)
    tag('fone', p.fone?.replace(/\D/g, '')),
    tag('email', p.email),
    el('regTrib', [
      tag('opSimpNac', p.opSimplesNacional),
      p.opSimplesNacional === '3' ? tag('regApTribSN', p.regApTribSN) : '',
      tag('regEspTrib', p.regEspTrib),
    ]),
  ]);

  const toma = t
    ? el('toma', [
        documento(t.cnpj, t.cpf),
        tag('IM', t.inscricaoMunicipal),
        tag('xNome', txt(t.nome)),
        t.endereco ? endereco(t.endereco) : '',
        tag('fone', t.fone?.replace(/\D/g, '')),
        tag('email', t.email),
      ])
    : '';

  const serv = el('serv', [
    el('locPrest', tag('cLocPrestacao', d.servico.codMunicipioPrestacao)),
    el('cServ', [
      tag('cTribNac', d.servico.codTributacaoNacional),
      tag('cTribMun', d.servico.codTributacaoMunicipal),
      tag('cNBS', d.servico.codNbs),
      tag('xDescServ', txt(d.servico.descricao)),
    ]),
    d.servico.informacoesComplementares
      ? el('infoCompl', tag('xInfComp', txt(d.servico.informacoesComplementares)))
      : '',
  ]);

  const desconto =
    d.descontoIncondicionado || d.descontoCondicionado
      ? el('vDescCondIncond', [
          d.descontoIncondicionado ? tag('vDescIncond', dec2(d.descontoIncondicionado)) : '',
          d.descontoCondicionado ? tag('vDescCond', dec2(d.descontoCondicionado)) : '',
        ])
      : '';

  const totTrib =
    tr.percentualSimples !== undefined
      ? tag('pTotTribSN', dec2(tr.percentualSimples))
      : tag('indTotTrib', '0');

  const valores = el('valores', [
    el('vServPrest', tag('vServ', dec2(d.valorServico))),
    desconto,
    el('trib', [
      el('tribMun', [
        tag('tribISSQN', tr.tribIssqn),
        tag('tpRetISSQN', tr.tipoRetencaoIssqn),
        tr.aliquotaIss !== undefined ? tag('pAliq', dec2(tr.aliquotaIss)) : '',
      ]),
      el('totTrib', totTrib),
    ]),
  ]);

  const ibs = d.ibsCbs
    ? el('IBSCBS', [
        tag('indFinal', d.ibsCbs.indFinal),
        tag('cIndOp', d.ibsCbs.cIndOp),
        el('valores', el('trib', [tag('CST', d.ibsCbs.cst), tag('cClassTrib', d.ibsCbs.cClassTrib)])),
      ])
    : '';

  const inf = el(
    'infDPS',
    [
      tag('tpAmb', d.ambiente),
      tag('dhEmi', dataHoraBrasilia(d.emissao)),
      tag('verAplic', d.verAplic),
      tag('serie', String(Number(d.serie))),
      tag('nDPS', String(d.numero)),
      tag('dCompet', dataBrasilia(d.competencia)),
      tag('tpEmit', '1'),
      tag('finNFSe', '0'),
      tag('cLocEmi', d.codMunicipioEmissor),
      prest,
      toma,
      tag('indDest', '0'),
      serv,
      valores,
      ibs,
    ],
    { Id: id },
  );

  const xml = `<DPS xmlns="${NS_NFSE}" versao="${d.versao}">${inf}</DPS>`;
  return { id, xml };
}
