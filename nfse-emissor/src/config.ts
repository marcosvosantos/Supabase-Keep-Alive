import 'dotenv/config';
import { z } from 'zod';

/** Só infraestrutura fica no .env. Dados da empresa, certificado e SMTP são cadastrados na interface. */
const schema = z.object({
  PORT: z.coerce.number().default(3333),
  HOST: z.string().default('127.0.0.1'),
  NFSE_DATA_DIR: z.string().default('./data'),
  NFSE_VERSAO_LEIAUTE: z.string().default('1.02'),
  NFSE_URL_SEFIN_PRODUCAO: z.string().url().default('https://sefin.nfse.gov.br/SefinNacional'),
  NFSE_URL_SEFIN_HOMOLOGACAO: z.string().url().default('https://sefin.producaorestrita.nfse.gov.br/SefinNacional'),
  NFSE_URL_CONSULTA_PUBLICA: z.string().default('https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave='),
});

export type Config = z.infer<typeof schema>;

export function carregarConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) throw new Error('Configuração inválida (.env): ' + r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export const urlSefin = (c: Config, ambiente: string) => (ambiente === '1' ? c.NFSE_URL_SEFIN_PRODUCAO : c.NFSE_URL_SEFIN_HOMOLOGACAO);
