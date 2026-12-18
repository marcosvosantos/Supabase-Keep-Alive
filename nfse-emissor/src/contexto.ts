import { join } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { lerPfx, verificarCertificado, type Certificado } from './certificado.js';
import { carregarConfig, urlSefin, type Config } from './config.js';
import { carregarChaveMestra, decifrar } from './cripto.js';
import { abrirBanco, type Banco, type Estabelecimento } from './db.js';
import { criarTransporte } from './email.js';
import { Emissor } from './emissor.js';
import { SefinClient } from './sefin.js';

export interface Contexto {
  config: Config;
  banco: Banco;
  chave: Buffer;
  certificado(estab: Estabelecimento): Certificado;
  sefin(estab: Estabelecimento): SefinClient;
  smtp(estab: Estabelecimento): Transporter | null;
  emissor(estabId: number): Emissor;
}

export interface Opcoes {
  config?: Config;
  banco?: Banco;
  chave?: Buffer;
  /** Para testes: substitui a URL da Sefin e a CA do servidor. */
  sefinUrl?: string;
  sefinCa?: string;
  sefinTimeoutMs?: number;
  smtpFake?: Transporter;
}

export function criarContexto(o: Opcoes = {}): Contexto {
  const config = o.config ?? carregarConfig();
  const banco = o.banco ?? abrirBanco(join(config.NFSE_DATA_DIR, 'nfse.db'));
  const chave = o.chave ?? carregarChaveMestra(config.NFSE_DATA_DIR);

  const ctx: Contexto = {
    config,
    banco,
    chave,
    certificado(estab) {
      if (!estab.cert_pfx || !estab.cert_senha) throw new Error('Certificado digital não cadastrado para esta empresa');
      return lerPfx(decifrar(chave, estab.cert_pfx), decifrar(chave, estab.cert_senha).toString('utf8'));
    },
    sefin(estab) {
      return new SefinClient(o.sefinUrl ?? urlSefin(config, estab.ambiente), ctx.certificado(estab), o.sefinTimeoutMs ?? 60_000, o.sefinCa);
    },
    smtp(estab) {
      if (o.smtpFake) return o.smtpFake;
      if (!estab.smtp_host || !estab.smtp_from) return null;
      return criarTransporte({
        host: estab.smtp_host,
        port: estab.smtp_port ?? 587,
        secure: !!estab.smtp_secure,
        user: estab.smtp_user,
        pass: estab.smtp_pass ? decifrar(chave, estab.smtp_pass).toString('utf8') : null,
      });
    },
    emissor(estabId) {
      const estab = banco.estabelecimentos.obter(estabId);
      if (!estab) throw new Error('Empresa não encontrada');
      const cert = ctx.certificado(estab);
      const probs = verificarCertificado(cert, estab.cnpj);
      if (probs.length) throw new Error(`Certificado com problema: ${probs.join('; ')}`);
      return new Emissor({ config, estab, cert, banco, sefin: ctx.sefin(estab), smtp: ctx.smtp(estab) });
    },
  };
  return ctx;
}

export { nodemailer };
