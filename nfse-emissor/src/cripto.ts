import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Certificado, senha do certificado e senha SMTP ficam cifrados no banco (AES-256-GCM).
 * A chave mestra fica em <data>/.chave-mestra, separada do banco. Sem ela, o banco não revela segredos.
 */
export function carregarChaveMestra(dataDir: string): Buffer {
  mkdirSync(dataDir, { recursive: true });
  const arq = join(dataDir, '.chave-mestra');
  if (!existsSync(arq)) {
    writeFileSync(arq, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  try { chmodSync(arq, 0o600); } catch { /* Windows */ }
  const k = Buffer.from(readFileSync(arq, 'utf8').trim(), 'hex');
  if (k.length !== 32) throw new Error(`Chave mestra inválida em ${arq}`);
  return k;
}

export function cifrar(chave: Buffer, dado: Buffer | string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', chave, iv);
  const enc = Buffer.concat([c.update(typeof dado === 'string' ? Buffer.from(dado, 'utf8') : dado), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}

export function decifrar(chave: Buffer, blob: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', chave, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

export function hashSenha(senha: string): string {
  const sal = randomBytes(16);
  return `${sal.toString('hex')}:${scryptSync(senha, sal, 64).toString('hex')}`;
}

export function conferirSenha(senha: string, hash: string): boolean {
  const [sal, h] = hash.split(':');
  const calc = scryptSync(senha, Buffer.from(sal, 'hex'), 64);
  return timingSafeEqual(calc, Buffer.from(h, 'hex'));
}
