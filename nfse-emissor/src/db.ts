import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type StatusNota = 'assinada' | 'pendente' | 'autorizada' | 'rejeitada' | 'cancelada';

export interface Nota {
  id: number;
  id_dps: string;
  serie: string;
  numero: number;
  ambiente: string;
  status: StatusNota;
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

export interface Cliente {
  id: number;
  documento: string;
  nome: string;
  email: string | null;
  dados_json: string;
}

export function abrirBanco(caminho: string) {
  if (caminho !== ':memory:') mkdirSync(dirname(caminho), { recursive: true });
  const db = new Database(caminho);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY,
      documento TEXT NOT NULL UNIQUE,
      nome TEXT NOT NULL,
      email TEXT,
      dados_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notas (
      id INTEGER PRIMARY KEY,
      id_dps TEXT NOT NULL UNIQUE,
      serie TEXT NOT NULL,
      numero INTEGER NOT NULL,
      ambiente TEXT NOT NULL,
      status TEXT NOT NULL,
      dados_json TEXT NOT NULL,
      dps_xml TEXT NOT NULL,
      chave TEXT UNIQUE,
      numero_nfse TEXT,
      nfse_xml TEXT,
      erros TEXT,
      email_tomador TEXT,
      email_enviado_em TEXT,
      evento_cancelamento_xml TEXT,
      criado_em TEXT NOT NULL DEFAULT (datetime('now')),
      atualizado_em TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (ambiente, serie, numero)
    );
  `);

  return {
    db,
    /** Reserva o próximo nº de DPS da série, por ambiente. Números não são reaproveitados. */
    proximoNumero(ambiente: string, serie: string): number {
      const r = db.prepare('SELECT COALESCE(MAX(numero), 0) + 1 AS n FROM notas WHERE ambiente = ? AND serie = ?').get(ambiente, serie) as { n: number };
      return r.n;
    },
    inserir(n: Pick<Nota, 'id_dps' | 'serie' | 'numero' | 'ambiente' | 'dados_json' | 'dps_xml' | 'email_tomador'>): number {
      const r = db
        .prepare(`INSERT INTO notas (id_dps, serie, numero, ambiente, status, dados_json, dps_xml, email_tomador)
                  VALUES (@id_dps, @serie, @numero, @ambiente, 'assinada', @dados_json, @dps_xml, @email_tomador)`)
        .run(n);
      return Number(r.lastInsertRowid);
    },
    atualizar(id: number, campos: Partial<Omit<Nota, 'id'>>) {
      const ks = Object.keys(campos);
      if (!ks.length) return;
      const set = ks.map((k) => `${k} = @${k}`).join(', ');
      db.prepare(`UPDATE notas SET ${set}, atualizado_em = datetime('now') WHERE id = @id`).run({ ...campos, id });
    },
    porId: (id: number) => db.prepare('SELECT * FROM notas WHERE id = ?').get(id) as Nota | undefined,
    porChave: (chave: string) => db.prepare('SELECT * FROM notas WHERE chave = ?').get(chave) as Nota | undefined,
    porStatus: (...s: StatusNota[]) =>
      db.prepare(`SELECT * FROM notas WHERE status IN (${s.map(() => '?').join(',')}) ORDER BY id`).all(...s) as Nota[],
    listar: (limite = 50) => db.prepare('SELECT * FROM notas ORDER BY id DESC LIMIT ?').all(limite) as Nota[],
    salvarCliente(c: Omit<Cliente, 'id'>) {
      db.prepare(`INSERT INTO clientes (documento, nome, email, dados_json) VALUES (@documento, @nome, @email, @dados_json)
                  ON CONFLICT(documento) DO UPDATE SET nome = excluded.nome, email = excluded.email, dados_json = excluded.dados_json`).run(c);
    },
    cliente: (doc: string) => db.prepare('SELECT * FROM clientes WHERE documento = ?').get(doc) as Cliente | undefined,
    clientes: () => db.prepare('SELECT * FROM clientes ORDER BY nome').all() as Cliente[],
  };
}

export type Banco = ReturnType<typeof abrirBanco>;
