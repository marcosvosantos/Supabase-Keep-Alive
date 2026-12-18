import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NFSE_AMBIENTE: z.enum(['1', '2']).default('2'),
  NFSE_CERT_PFX_PATH: z.string().min(1),
  NFSE_CERT_SENHA: z.string().default(''),
  NFSE_VERSAO_LEIAUTE: z.string().default('1.02'),
  NFSE_URL_SEFIN_PRODUCAO: z.string().url().default('https://sefin.nfse.gov.br/SefinNacional'),
  NFSE_URL_SEFIN_HOMOLOGACAO: z.string().url().default('https://sefin.producaorestrita.nfse.gov.br/SefinNacional'),
  NFSE_URL_CONSULTA_PUBLICA: z.string().default('https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave='),

  PRESTADOR_CNPJ: z.string().regex(/^\d{14}$/, 'CNPJ com 14 dígitos, sem pontuação'),
  PRESTADOR_IM: z.string().optional().transform((v) => v || undefined),
  PRESTADOR_RAZAO_SOCIAL: z.string().min(1),
  PRESTADOR_COD_MUNICIPIO_IBGE: z.string().regex(/^\d{7}$/),
  PRESTADOR_FONE: z.string().optional().transform((v) => v || undefined),
  PRESTADOR_EMAIL: z.string().optional().transform((v) => v || undefined),
  PRESTADOR_OP_SIMPLES_NACIONAL: z.enum(['1', '2', '3']),
  PRESTADOR_REG_AP_TRIB_SN: z.enum(['1', '2', '3']).optional(),
  PRESTADOR_REG_ESP_TRIB: z.enum(['0', '1', '2', '3', '4', '5', '6', '9']).default('0'),
  PRESTADOR_SERIE_DPS: z.string().regex(/^\d{1,5}$/).default('1'),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  SMTP_BCC: z.string().optional().transform((v) => v || undefined),

  NFSE_DB_PATH: z.string().default('./data/nfse.db'),
  NFSE_STORAGE_DIR: z.string().default('./data/notas'),
});

export type Config = z.infer<typeof schema>;

export function carregarConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) {
    const msgs = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida (.env):\n${msgs}`);
  }
  return r.data;
}

export function urlSefin(c: Config): string {
  return c.NFSE_AMBIENTE === '1' ? c.NFSE_URL_SEFIN_PRODUCAO : c.NFSE_URL_SEFIN_HOMOLOGACAO;
}
