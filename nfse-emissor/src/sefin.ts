import https from 'node:https';
import type { Certificado } from './certificado.js';
import { gzipB64, ungzipB64 } from './compressao.js';

export interface ErroSefin {
  codigo: string;
  descricao: string;
  complemento?: string;
}

export interface RespostaEmissao {
  chaveAcesso: string;
  idDps?: string;
  nfseXml: string;
  dataHoraProcessamento?: string;
  alertas: ErroSefin[];
}

export class SefinRejeicao extends Error {
  constructor(public status: number, public erros: ErroSefin[], public bruto: unknown) {
    super(`Sefin rejeitou (HTTP ${status}): ${erros.map((e) => `${e.codigo} ${e.descricao}${e.complemento ? ` (${e.complemento})` : ''}`).join('; ') || JSON.stringify(bruto)}`);
  }
}

/** Falha de transporte (timeout, conexão). O resultado da emissão é desconhecido: consultar antes de reenviar. */
export class SefinIndisponivel extends Error {}

type Json = Record<string, unknown>;

/** Lê campo tolerando variação de caixa (a API já devolveu PascalCase e camelCase em versões diferentes). */
function campo<T = unknown>(o: Json | undefined, nome: string): T | undefined {
  if (!o) return undefined;
  const k = Object.keys(o).find((x) => x.toLowerCase() === nome.toLowerCase());
  return k ? (o[k] as T) : undefined;
}

function listaErros(o: Json | undefined, nome: string): ErroSefin[] {
  const l = campo<Json[]>(o, nome);
  if (!Array.isArray(l)) return [];
  return l.map((e) => ({
    codigo: String(campo(e, 'codigo') ?? ''),
    descricao: String(campo(e, 'descricao') ?? campo(e, 'mensagem') ?? ''),
    complemento: (campo(e, 'complemento') as string | undefined) ?? undefined,
  }));
}

export class SefinClient {
  private agent: https.Agent;

  constructor(private baseUrl: string, cert: Certificado, private timeoutMs = 60_000, ca?: string | Buffer) {
    // mTLS: o mesmo certificado A1 autentica a conexão (Manual Integrado 6.1.2).
    // `ca` só é usado em testes (servidor falso); em produção vale a cadeia pública do servidor.
    this.agent = new https.Agent({ pfx: cert.pfx, passphrase: cert.senha, keepAlive: true, minVersion: 'TLSv1.2', ca });
  }

  private req(method: string, path: string, body?: Json): Promise<{ status: number; json?: Json; raw: Buffer; headers: Record<string, unknown> }> {
    const url = new URL(this.baseUrl.replace(/\/$/, '') + path);
    const payload = body ? Buffer.from(JSON.stringify(body)) : undefined;
    return new Promise((resolve, reject) => {
      const r = https.request(
        url,
        {
          method,
          agent: this.agent,
          headers: {
            Accept: 'application/json',
            ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
          },
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks);
            let json: Json | undefined;
            if ((res.headers['content-type'] ?? '').includes('json') && raw.length) {
              try { json = JSON.parse(raw.toString('utf8')); } catch { /* corpo não-JSON */ }
            }
            resolve({ status: res.statusCode ?? 0, json, raw, headers: res.headers });
          });
        },
      );
      r.on('timeout', () => r.destroy(new SefinIndisponivel(`Timeout após ${this.timeoutMs} ms em ${method} ${path}`)));
      r.on('error', (e) => reject(e instanceof SefinIndisponivel ? e : new SefinIndisponivel(`${method} ${path}: ${e.message}`)));
      if (payload) r.write(payload);
      r.end();
    });
  }

  /** POST /nfse: envia a DPS assinada; síncrono, devolve a NFS-e autorizada ou rejeição. */
  async emitir(dpsAssinada: string): Promise<RespostaEmissao> {
    const r = await this.req('POST', '/nfse', { dpsXmlGZipB64: gzipB64(dpsAssinada) });
    if (r.status >= 500) throw new SefinIndisponivel(`Sefin HTTP ${r.status}`);
    const nfseB64 = campo<string>(r.json, 'nfseXmlGZipB64');
    if (r.status >= 300 || !nfseB64) throw new SefinRejeicao(r.status, listaErros(r.json, 'erros'), r.json ?? r.raw.toString('utf8'));
    return {
      chaveAcesso: String(campo(r.json, 'chaveAcesso')),
      idDps: campo<string>(r.json, 'idDps'),
      nfseXml: ungzipB64(nfseB64),
      dataHoraProcessamento: campo<string>(r.json, 'dataHoraProcessamento'),
      alertas: listaErros(r.json, 'alertas'),
    };
  }

  /** GET /nfse/{chave} */
  async consultarNfse(chave: string): Promise<string> {
    const r = await this.req('GET', `/nfse/${chave}`);
    const b64 = campo<string>(r.json, 'nfseXmlGZipB64');
    if (r.status !== 200 || !b64) throw new SefinRejeicao(r.status, listaErros(r.json, 'erros'), r.json);
    return ungzipB64(b64);
  }

  /** GET /dps/{id}: recupera a chave de uma DPS já processada (reconciliação após timeout). */
  async chavePorDps(idDps: string): Promise<string | null> {
    const r = await this.req('GET', `/dps/${idDps}`);
    if (r.status === 404) return null;
    if (r.status >= 500) throw new SefinIndisponivel(`Sefin HTTP ${r.status}`);
    const chave = campo<string>(r.json, 'chaveAcesso');
    if (r.status !== 200 || !chave) throw new SefinRejeicao(r.status, listaErros(r.json, 'erros'), r.json);
    return chave;
  }

  /** POST /nfse/{chave}/eventos */
  async registrarEvento(chave: string, pedidoAssinado: string): Promise<string> {
    const r = await this.req('POST', `/nfse/${chave}/eventos`, { pedidoRegistroEventoXmlGZipB64: gzipB64(pedidoAssinado) });
    if (r.status >= 500) throw new SefinIndisponivel(`Sefin HTTP ${r.status}`);
    const b64 = campo<string>(r.json, 'eventoXmlGZipB64');
    if (r.status >= 300 || !b64) throw new SefinRejeicao(r.status, listaErros(r.json, 'erros'), r.json);
    return ungzipB64(b64);
  }

  /** GET /parametros_municipais/{mun}/{codServico}: alíquota e regras do serviço no município. */
  async parametrosServico(codMunicipio: string, codServico: string): Promise<Json | undefined> {
    const r = await this.req('GET', `/parametros_municipais/${codMunicipio}/${codServico}`);
    if (r.status !== 200) throw new SefinRejeicao(r.status, listaErros(r.json, 'erros'), r.json ?? r.raw.toString('utf8'));
    return r.json;
  }

  async convenioMunicipio(codMunicipio: string): Promise<Json | undefined> {
    const r = await this.req('GET', `/parametros_municipais/${codMunicipio}/convenio`);
    if (r.status !== 200) throw new SefinRejeicao(r.status, listaErros(r.json, 'erros'), r.json ?? r.raw.toString('utf8'));
    return r.json;
  }
}
