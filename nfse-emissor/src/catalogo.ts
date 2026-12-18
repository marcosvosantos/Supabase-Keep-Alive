import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface Municipio { c: string; n: string; uf: string }
export interface ItemServico {
  item: string;
  cod: string;
  desc: string;
  nbs: { c: string; d: string }[];
  indOp: string | null;
  cClassTrib: { c: string; d: string }[];
}

/** Fonte: IBGE (5.570 municípios). */
export const MUNICIPIOS: Municipio[] = require('./dados/municipios.json');
/** Fonte: Anexo VIII oficial do SN NFS-e (correlação item LC 116 x NBS x IndOp x cClassTrib). */
export const SERVICOS_NACIONAIS: ItemServico[] = require('./dados/servicos-nacionais.json');

const porCodigo = new Map(MUNICIPIOS.map((m) => [m.c, m]));
export const municipio = (cod: string) => porCodigo.get(cod);
export const nomeMunicipio = (cod: string) => {
  const m = porCodigo.get(cod);
  return m ? `${m.n} / ${m.uf}` : cod;
};

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const MUN_NORM = MUNICIPIOS.map((m) => ({ m, k: norm(m.n) }));
const SERV_NORM = SERVICOS_NACIONAIS.map((s) => ({ s, d: norm(`${s.item} ${s.cod} ${s.desc}`), k: norm(`${s.item} ${s.cod} ${s.desc} ${s.nbs.map((n) => n.d).join(' ')}`) }));

export function buscarMunicipios(q: string, uf?: string, limite = 20): Municipio[] {
  const t = norm(q.trim());
  if (/^\d{7}$/.test(t)) return porCodigo.has(t) ? [porCodigo.get(t)!] : [];
  const base = MUN_NORM.filter((x) => (!uf || x.m.uf === uf) && x.k.includes(t));
  base.sort((a, b) => Number(!a.k.startsWith(t)) - Number(!b.k.startsWith(t)) || a.k.length - b.k.length);
  return base.slice(0, limite).map((x) => x.m);
}

/** A LC 116 usa linguagem de 2003: "programas de computador" em vez de "software", etc. */
const SINONIMOS: Record<string, string[]> = {
  software: ['software', 'programa', 'sistema'],
  sistemas: ['sistema'],
  app: ['aplicativo'],
  ti: ['informatica'],
  site: ['pagina', 'eletronic', 'site'],
  marketing: ['propaganda', 'publicidade', 'marketing'],
  contabilidade: ['contab'],
  treinamento: ['treinamento', 'ensino', 'instrucao'],
  manutencao: ['manutencao', 'conserto', 'reparo'],
};

export function buscarServicos(q: string, limite = 30): ItemServico[] {
  const termos = norm(q.trim()).split(/\s+/).filter(Boolean).map((t) => SINONIMOS[t] ?? [t]);
  if (!termos.length) return SERVICOS_NACIONAIS.slice(0, limite);
  // Primeiro o que casa na descrição do item da LC 116; depois o que só casa nas descrições NBS.
  const achados = SERV_NORM.filter((x) => termos.every((alts) => alts.some((a) => x.k.includes(a))));
  const peso = (x: (typeof SERV_NORM)[number]) => termos.filter((alts) => alts.some((a) => x.d.includes(a))).length;
  return achados.sort((a, b) => peso(b) - peso(a)).slice(0, limite).map((x) => x.s);
}

export const servicoNacional = (cod: string) => SERVICOS_NACIONAIS.find((s) => s.cod.slice(0, 4) === cod.slice(0, 4));
