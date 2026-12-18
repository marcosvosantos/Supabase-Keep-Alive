import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type StatusNota = 'assinada' | 'pendente' | 'autorizada' | 'rejeitada' | 'cancelada';

export interface Estabelecimento {
  id: number;
  cnpj: string;
  im: string | null;
  razao_social: string;
  fone: string | null;
  email: string | null;
  cod_municipio: string;
  op_simples: '1' | '2' | '3';
  reg_ap_trib_sn: '1' | '2' | '3' | null;
  reg_esp_trib: '0' | '1' | '2' | '3' | '4' | '5' | '6' | '9';
  serie: string;
  ambiente: '1' | '2';
  cert_pfx: Buffer | null;
  cert_senha: Buffer | null;
  cert_titular: string | null;
  cert_cnpj: string | null;
  cert_validade: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number;
  smtp_user: string | null;
  smtp_pass: Buffer | null;
  smtp_from: string | null;
  email_bcc: string | null;
}

export interface Servico {
  id: number;
  estabelecimento_id: number;
  nome: string;
  cod_trib_nac: string;
  cod_trib_mun: string | null;
  cod_nbs: string | null;
  descricao_padrao: string;
  trib_issqn: '1' | '2' | '3' | '4';
  tipo_ret_issqn: '1' | '2' | '3';
  aliquota_iss: number | null;
  perc_simples: number | null;
  ibscbs_json: string | null;
}

export interface Cliente {
  id: number;
  documento: string;
  nome: string;
  email: string | null;
  im: string | null;
  fone: string | null;
  cep: string | null;
  logradouro: string | null;
  numero: string | null;
  complemento: string | null;
  bairro: string | null;
  cod_municipio: string | null;
}

export interface Nota {
  id: number;
  estabelecimento_id: number;
  cliente_id: number | null;
  id_dps: string;
  serie: string;
  numero: number;
  ambiente: string;
  status: StatusNota;
  valor: number;
  dados_json: string;
  dps_xml: string;
  chave: string | null;
  numero_nfse: string | null;
  nfse_xml: string | null;
  erros: string | null;
  email_tomador: string | null;
  email_enviado_em: string | null;
  evento_cancelamento_xml: string | null;
  criado_em: string;
  atualizado_em: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessoes (token TEXT PRIMARY KEY, expira_em INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS estabelecimentos (
  id INTEGER PRIMARY KEY,
  cnpj TEXT NOT NULL UNIQUE,
  im TEXT, razao_social TEXT NOT NULL, fone TEXT, email TEXT,
  cod_municipio TEXT NOT NULL,
  op_simples TEXT NOT NULL, reg_ap_trib_sn TEXT, reg_esp_trib TEXT NOT NULL DEFAULT '0',
  serie TEXT NOT NULL DEFAULT '1',
  ambiente TEXT NOT NULL DEFAULT '2',
  cert_pfx BLOB, cert_senha BLOB, cert_titular TEXT, cert_cnpj TEXT, cert_validade TEXT,
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER NOT NULL DEFAULT 0, smtp_user TEXT, smtp_pass BLOB, smtp_from TEXT,
  email_bcc TEXT
);
CREATE TABLE IF NOT EXISTS servicos (
  id INTEGER PRIMARY KEY,
  estabelecimento_id INTEGER NOT NULL REFERENCES estabelecimentos(id),
  nome TEXT NOT NULL,
  cod_trib_nac TEXT NOT NULL, cod_trib_mun TEXT, cod_nbs TEXT,
  descricao_padrao TEXT NOT NULL,
  trib_issqn TEXT NOT NULL DEFAULT '1', tipo_ret_issqn TEXT NOT NULL DEFAULT '1',
  aliquota_iss REAL, perc_simples REAL, ibscbs_json TEXT
);
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY,
  documento TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL, email TEXT, im TEXT, fone TEXT,
  cep TEXT, logradouro TEXT, numero TEXT, complemento TEXT, bairro TEXT, cod_municipio TEXT
);
CREATE TABLE IF NOT EXISTS notas (
  id INTEGER PRIMARY KEY,
  estabelecimento_id INTEGER NOT NULL REFERENCES estabelecimentos(id),
  cliente_id INTEGER REFERENCES clientes(id),
  id_dps TEXT NOT NULL UNIQUE,
  serie TEXT NOT NULL, numero INTEGER NOT NULL, ambiente TEXT NOT NULL,
  status TEXT NOT NULL,
  valor REAL NOT NULL DEFAULT 0,
  dados_json TEXT NOT NULL, dps_xml TEXT NOT NULL,
  chave TEXT UNIQUE, numero_nfse TEXT, nfse_xml TEXT, erros TEXT,
  email_tomador TEXT, email_enviado_em TEXT, evento_cancelamento_xml TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (estabelecimento_id, ambiente, serie, numero)
);
CREATE INDEX IF NOT EXISTS ix_notas_status ON notas(status);
`;

function crud<T extends { id: number }>(db: Database.Database, tabela: string, colunas: string[]) {
  return {
    listar: (where = '', ...args: unknown[]) => db.prepare(`SELECT * FROM ${tabela} ${where}`).all(...args) as T[],
    obter: (id: number) => db.prepare(`SELECT * FROM ${tabela} WHERE id = ?`).get(id) as T | undefined,
    criar(dados: Partial<T>): number {
      const cs = colunas.filter((c) => c in dados);
      const r = db.prepare(`INSERT INTO ${tabela} (${cs.join(',')}) VALUES (${cs.map((c) => '@' + c).join(',')})`).run(dados);
      return Number(r.lastInsertRowid);
    },
    atualizar(id: number, dados: Partial<T>) {
      const cs = colunas.filter((c) => c in dados);
      if (!cs.length) return;
      db.prepare(`UPDATE ${tabela} SET ${cs.map((c) => `${c} = @${c}`).join(',')} WHERE id = @id`).run({ ...dados, id });
    },
    excluir: (id: number) => db.prepare(`DELETE FROM ${tabela} WHERE id = ?`).run(id),
  };
}

export function abrirBanco(caminho: string) {
  if (caminho !== ':memory:') mkdirSync(dirname(caminho), { recursive: true });
  const db = new Database(caminho);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

  const notasCols = ['estabelecimento_id', 'cliente_id', 'id_dps', 'serie', 'numero', 'ambiente', 'status', 'valor', 'dados_json', 'dps_xml', 'chave', 'numero_nfse', 'nfse_xml', 'erros', 'email_tomador', 'email_enviado_em', 'evento_cancelamento_xml'];

  return {
    db,
    app: {
      get: (k: string) => (db.prepare('SELECT valor FROM app WHERE chave = ?').get(k) as { valor: string } | undefined)?.valor,
      set: (k: string, v: string) => db.prepare('INSERT INTO app (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor').run(k, v),
    },
    sessoes: {
      criar: (token: string, ttlMs: number) => db.prepare('INSERT INTO sessoes VALUES (?, ?)').run(token, Date.now() + ttlMs),
      valida: (token: string) => {
        db.prepare('DELETE FROM sessoes WHERE expira_em < ?').run(Date.now());
        return !!db.prepare('SELECT 1 FROM sessoes WHERE token = ?').get(token);
      },
      remover: (token: string) => db.prepare('DELETE FROM sessoes WHERE token = ?').run(token),
    },
    estabelecimentos: crud<Estabelecimento>(db, 'estabelecimentos', ['cnpj', 'im', 'razao_social', 'fone', 'email', 'cod_municipio', 'op_simples', 'reg_ap_trib_sn', 'reg_esp_trib', 'serie', 'ambiente', 'cert_pfx', 'cert_senha', 'cert_titular', 'cert_cnpj', 'cert_validade', 'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass', 'smtp_from', 'email_bcc']),
    servicos: crud<Servico>(db, 'servicos', ['estabelecimento_id', 'nome', 'cod_trib_nac', 'cod_trib_mun', 'cod_nbs', 'descricao_padrao', 'trib_issqn', 'tipo_ret_issqn', 'aliquota_iss', 'perc_simples', 'ibscbs_json']),
    clientes: crud<Cliente>(db, 'clientes', ['documento', 'nome', 'email', 'im', 'fone', 'cep', 'logradouro', 'numero', 'complemento', 'bairro', 'cod_municipio']),
    notas: {
      ...crud<Nota>(db, 'notas', notasCols),
      proximoNumero(estabId: number, ambiente: string, serie: string): number {
        const r = db.prepare('SELECT COALESCE(MAX(numero), 0) + 1 AS n FROM notas WHERE estabelecimento_id = ? AND ambiente = ? AND serie = ?').get(estabId, ambiente, serie) as { n: number };
        return r.n;
      },
      atualizarStatus(id: number, campos: Partial<Nota>) {
        const cs = notasCols.filter((c) => c in campos);
        db.prepare(`UPDATE notas SET ${cs.map((c) => `${c} = @${c}`).join(',')}${cs.length ? ',' : ''} atualizado_em = datetime('now') WHERE id = @id`).run({ ...campos, id });
      },
      porChave: (chave: string) => db.prepare('SELECT * FROM notas WHERE chave = ?').get(chave) as Nota | undefined,
      porStatus: (estabId: number, ...s: StatusNota[]) =>
        db.prepare(`SELECT * FROM notas WHERE estabelecimento_id = ? AND status IN (${s.map(() => '?').join(',')}) ORDER BY id`).all(estabId, ...s) as Nota[],
    },
  };
}

export type Banco = ReturnType<typeof abrirBanco>;
