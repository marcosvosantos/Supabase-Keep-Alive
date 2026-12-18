/** Utilitários mínimos de XML: o leiaute proíbe espaços entre tags, comentários e prefixos de namespace. */
export function esc(v: string): string {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Normaliza texto livre: tira espaços nas pontas e colapsa quebras/tabs (proibidos fora de campos de texto). */
export function txt(v: string): string {
  return v.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

type Filho = string | undefined | null | false;

/** Monta um elemento; omite se não houver conteúdo. */
export function el(nome: string, conteudo: Filho | Filho[], attrs?: Record<string, string>): string {
  const corpo = Array.isArray(conteudo) ? conteudo.filter(Boolean).join('') : conteudo || '';
  if (!corpo && !attrs) return '';
  const a = attrs ? Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('') : '';
  return `<${nome}${a}>${corpo}</${nome}>`;
}

/** Elemento folha com texto escapado; omite quando valor é vazio/undefined. */
export function tag(nome: string, valor: string | number | undefined | null): string {
  if (valor === undefined || valor === null || valor === '') return '';
  return `<${nome}>${esc(String(valor))}</${nome}>`;
}

/** Decimal no formato do leiaute: sem zeros não significativos, 2 casas. 0 vira "0". */
export function dec2(v: number): string {
  if (!Number.isFinite(v) || v < 0) throw new Error(`Valor inválido: ${v}`);
  const r = Math.round(v * 100) / 100;
  return r === 0 ? '0' : r.toFixed(2);
}

/** Data/hora no fuso de Brasília com offset explícito, sem milissegundos (TSDateTimeUTC). */
export function dataHoraBrasilia(d: Date): string {
  const off = -3 * 60; // Brasil sem horário de verão desde 2019
  const local = new Date(d.getTime() + off * 60_000);
  return local.toISOString().replace(/\.\d{3}Z$/, '') + '-03:00';
}

export function dataBrasilia(d: Date): string {
  return dataHoraBrasilia(d).slice(0, 10);
}
