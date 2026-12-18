import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import { z } from 'zod';
import { buscarMunicipios, buscarServicos, municipio, nomeMunicipio, servicoNacional } from './catalogo.js';
import { diasParaVencer, lerPfx, verificarCertificado } from './certificado.js';
import { conferirSenha, cifrar, hashSenha } from './cripto.js';
import type { Contexto } from './contexto.js';
import type { Cliente, Estabelecimento, Nota, Servico } from './db.js';
import { gerarDanfse } from './danfse.js';
import type { PedidoEmissao } from './emissor.js';
import { lerNfse } from './nfse.js';
import { SefinRejeicao } from './sefin.js';

const SESSAO_MS = 12 * 3600_000;
const raizWeb = () => resolve(dirname(fileURLToPath(import.meta.url)), '..', 'web');

const digitos = (s: string) => s.replace(/\D/g, '');
const opt = z.string().trim().optional().nullable().transform((v) => (v ? v : null));

const estabSchema = z.object({
  cnpj: z.string().transform(digitos).pipe(z.string().length(14, 'CNPJ deve ter 14 dígitos')),
  im: opt,
  razao_social: z.string().trim().min(2),
  fone: opt.transform((v) => (v ? digitos(v) : null)),
  email: opt,
  cod_municipio: z.string().regex(/^\d{7}$/, 'Selecione o município'),
  op_simples: z.enum(['1', '2', '3']),
  reg_ap_trib_sn: z.enum(['1', '2', '3']).optional().nullable().transform((v) => v ?? null),
  reg_esp_trib: z.enum(['0', '1', '2', '3', '4', '5', '6', '9']),
  serie: z.string().regex(/^\d{1,5}$/),
  ambiente: z.enum(['1', '2']),
  smtp_host: opt,
  smtp_port: z.coerce.number().int().optional().nullable(),
  smtp_secure: z.coerce.boolean().optional().nullable().transform((v) => (v ? 1 : 0)),
  smtp_user: opt,
  smtp_pass: z.string().optional().nullable(), // vazio = manter
  smtp_from: opt,
  email_bcc: opt,
});

const servicoSchema = z.object({
  estabelecimento_id: z.coerce.number().int(),
  nome: z.string().trim().min(2),
  cod_trib_nac: z.string().regex(/^\d{6}$/, 'Selecione o serviço da lista nacional'),
  cod_trib_mun: opt,
  cod_nbs: opt.transform((v) => (v ? digitos(v) : null)),
  descricao_padrao: z.string().trim().min(3),
  trib_issqn: z.enum(['1', '2', '3', '4']),
  tipo_ret_issqn: z.enum(['1', '2', '3']),
  aliquota_iss: z.coerce.number().min(0).max(5).optional().nullable(),
  perc_simples: z.coerce.number().min(0).max(100).optional().nullable(),
  ibscbs_json: opt,
});

const clienteSchema = z.object({
  documento: z.string().transform(digitos).pipe(z.string().refine((d) => d.length === 11 || d.length === 14, 'CPF (11) ou CNPJ (14 dígitos)')),
  nome: z.string().trim().min(2),
  email: opt,
  im: opt,
  fone: opt.transform((v) => (v ? digitos(v) : null)),
  cep: opt.transform((v) => (v ? digitos(v) : null)),
  logradouro: opt,
  numero: opt,
  complemento: opt,
  bairro: opt,
  cod_municipio: z.string().regex(/^\d{7}$/).optional().nullable(),
});

const emissaoSchema = z.object({
  estabelecimento_id: z.coerce.number().int(),
  servico_id: z.coerce.number().int(),
  cliente_id: z.coerce.number().int().optional().nullable(),
  descricao: z.string().trim().min(3),
  valor: z.coerce.number().positive(),
  desconto: z.coerce.number().min(0).optional().default(0),
  competencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cod_municipio_prestacao: z.string().regex(/^\d{7}$/),
  tipo_ret_issqn: z.enum(['1', '2', '3']).optional(),
  info_complementar: opt,
  enviar_email: z.coerce.boolean().default(true),
});

/** Visão pública do estabelecimento (nunca devolve certificado/senhas). */
function publico(e: Estabelecimento) {
  const { cert_pfx, cert_senha, smtp_pass, ...resto } = e;
  return {
    ...resto,
    municipio_nome: nomeMunicipio(e.cod_municipio),
    tem_certificado: !!cert_pfx,
    tem_senha_smtp: !!smtp_pass,
    dias_para_vencer: e.cert_validade ? Math.floor((new Date(e.cert_validade).getTime() - Date.now()) / 86_400_000) : null,
  };
}

function resumoNota(n: Nota, clientes: Map<number, Cliente>) {
  const d = JSON.parse(n.dados_json) as PedidoEmissao;
  return {
    id: n.id, estabelecimento_id: n.estabelecimento_id, numero_dps: `${n.serie}/${n.numero}`, ambiente: n.ambiente, status: n.status,
    numero_nfse: n.numero_nfse, chave: n.chave, valor: n.valor, criado_em: n.criado_em,
    tomador: n.cliente_id ? clientes.get(n.cliente_id)?.nome ?? d.tomador?.nome : d.tomador?.nome ?? null,
    descricao: d.servico.descricao, competencia: d.competencia ?? null,
    email_tomador: n.email_tomador, email_enviado_em: n.email_enviado_em,
    erros: n.erros ? JSON.parse(n.erros) : null,
  };
}

/** Converte a tela de emissão (cadastros + valores) no pedido do emissor. */
export function montarPedido(ctx: Contexto, body: z.infer<typeof emissaoSchema>): PedidoEmissao {
  const b = ctx.banco;
  const serv = b.servicos.obter(body.servico_id) as Servico | undefined;
  if (!serv || serv.estabelecimento_id !== body.estabelecimento_id) throw new Error('Serviço não encontrado para esta empresa');
  const cli = body.cliente_id ? b.clientes.obter(body.cliente_id) : undefined;
  if (body.cliente_id && !cli) throw new Error('Cliente não encontrado');
  if (!municipio(body.cod_municipio_prestacao)) throw new Error('Município da prestação inválido');

  const ibs = serv.ibscbs_json ? JSON.parse(serv.ibscbs_json) : undefined;
  return {
    clienteId: cli?.id,
    tomador: cli
      ? {
          cnpj: cli.documento.length === 14 ? cli.documento : undefined,
          cpf: cli.documento.length === 11 ? cli.documento : undefined,
          nome: cli.nome,
          email: cli.email ?? undefined,
          inscricaoMunicipal: cli.im ?? undefined,
          fone: cli.fone ?? undefined,
          endereco: cli.cep && cli.logradouro && cli.cod_municipio && cli.bairro && cli.numero
            ? { codMunicipio: cli.cod_municipio, cep: cli.cep, logradouro: cli.logradouro, numero: cli.numero, complemento: cli.complemento ?? undefined, bairro: cli.bairro }
            : undefined,
        }
      : undefined,
    servico: {
      codTributacaoNacional: serv.cod_trib_nac,
      codTributacaoMunicipal: serv.cod_trib_mun ?? undefined,
      codNbs: serv.cod_nbs ?? undefined,
      descricao: body.descricao,
      codMunicipioPrestacao: body.cod_municipio_prestacao,
      informacoesComplementares: body.info_complementar ?? undefined,
    },
    valorServico: body.valor,
    descontoIncondicionado: body.desconto || undefined,
    tributacao: {
      tribIssqn: serv.trib_issqn,
      tipoRetencaoIssqn: body.tipo_ret_issqn ?? serv.tipo_ret_issqn,
      aliquotaIss: serv.aliquota_iss ?? undefined,
      percentualSimples: serv.perc_simples ?? undefined,
    },
    ibsCbs: ibs,
    competencia: body.competencia,
    enviarEmail: body.enviar_email,
  };
}

/** Estimativa exibida antes de emitir. O cálculo oficial é o devolvido pela Sefin na NFS-e. */
export function previa(p: PedidoEmissao) {
  const base = Math.max(0, p.valorServico - (p.descontoIncondicionado ?? 0));
  const aliq = p.tributacao.tribIssqn === '1' ? p.tributacao.aliquotaIss ?? null : 0;
  const iss = aliq === null ? null : Math.round(base * aliq) / 100;
  const retido = p.tributacao.tipoRetencaoIssqn !== '1';
  return {
    valor_servico: p.valorServico,
    desconto: p.descontoIncondicionado ?? 0,
    base_calculo: base,
    aliquota_iss: aliq,
    valor_iss: iss,
    iss_retido: retido,
    valor_liquido: retido && iss !== null ? Math.round((base - iss) * 100) / 100 : base,
  };
}

export async function criarServidor(ctx: Contexto) {
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 64 * 1024, files: 1 } });
  await app.register(fstatic, { root: raizWeb(), prefix: '/' });
  const b = ctx.banco;

  app.setErrorHandler((err, _req, rep) => {
    if (err instanceof z.ZodError) return rep.code(400).send({ erro: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    if (err instanceof SefinRejeicao) return rep.code(422).send({ erro: err.message, erros: err.erros });
    const status = (err as { statusCode?: number }).statusCode;
    rep.code(status && status < 500 ? status : 400).send({ erro: (err as Error).message });
  });

  // ----- autenticação (um usuário administrador, senha definida no primeiro acesso)
  const autenticado = (req: FastifyRequest) => {
    const t = req.cookies.sessao;
    return !!t && b.sessoes.valida(t);
  };
  const abrirSessao = (rep: FastifyReply) => {
    const token = randomBytes(32).toString('hex');
    b.sessoes.criar(token, SESSAO_MS);
    rep.setCookie('sessao', token, { httpOnly: true, sameSite: 'strict', path: '/', maxAge: SESSAO_MS / 1000 });
  };
  app.addHook('onRequest', async (req, rep) => {
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/auth/')) return;
    if (!autenticado(req)) return rep.code(401).send({ erro: 'Não autenticado' });
  });

  app.get('/api/auth/estado', async (req) => ({ configurado: !!b.app.get('senha'), autenticado: autenticado(req) }));
  app.post('/api/auth/configurar', async (req, rep) => {
    if (b.app.get('senha')) return rep.code(409).send({ erro: 'Senha já definida' });
    const { senha } = z.object({ senha: z.string().min(8, 'mínimo 8 caracteres') }).parse(req.body);
    b.app.set('senha', hashSenha(senha));
    abrirSessao(rep);
    return { ok: true };
  });
  app.post('/api/auth/entrar', async (req, rep) => {
    const { senha } = z.object({ senha: z.string() }).parse(req.body);
    const h = b.app.get('senha');
    if (!h || !conferirSenha(senha, h)) {
      await new Promise((r) => setTimeout(r, 500));
      return rep.code(401).send({ erro: 'Senha incorreta' });
    }
    abrirSessao(rep);
    return { ok: true };
  });
  app.post('/api/auth/sair', async (req, rep) => {
    if (req.cookies.sessao) b.sessoes.remover(req.cookies.sessao);
    rep.clearCookie('sessao', { path: '/' });
    return { ok: true };
  });

  // ----- catálogos
  app.get('/api/catalogo/municipios', async (req) => {
    const q = z.object({ q: z.string().default(''), uf: z.string().optional() }).parse(req.query);
    return q.q.length < 2 ? [] : buscarMunicipios(q.q, q.uf);
  });
  app.get('/api/catalogo/servicos', async (req) => {
    const q = z.object({ q: z.string().default('') }).parse(req.query);
    return buscarServicos(q.q);
  });
  app.get('/api/catalogo/servicos/:cod', async (req) => servicoNacional((req.params as { cod: string }).cod) ?? null);

  // ----- empresas (estabelecimentos)
  app.get('/api/empresas', async () => b.estabelecimentos.listar('ORDER BY razao_social').map(publico));
  app.post('/api/empresas', async (req) => {
    const { smtp_pass, ...d } = estabSchema.parse(req.body);
    const id = b.estabelecimentos.criar({ ...d, smtp_pass: smtp_pass ? cifrar(ctx.chave, smtp_pass) : null } as Partial<Estabelecimento>);
    return publico(b.estabelecimentos.obter(id)!);
  });
  app.put('/api/empresas/:id', async (req) => {
    const id = Number((req.params as { id: string }).id);
    const { smtp_pass, ...d } = estabSchema.parse(req.body);
    const atual = b.estabelecimentos.obter(id);
    if (!atual) throw new Error('Empresa não encontrada');
    if (atual.ambiente === '2' && d.ambiente === '1' && !b.notas.listar('WHERE estabelecimento_id = ? AND ambiente = ? AND status = ?', id, '2', 'autorizada').length)
      throw new Error('Emita ao menos uma nota autorizada em homologação antes de mudar para produção');
    b.estabelecimentos.atualizar(id, { ...d, ...(smtp_pass ? { smtp_pass: cifrar(ctx.chave, smtp_pass) } : {}) } as Partial<Estabelecimento>);
    return publico(b.estabelecimentos.obter(id)!);
  });
  app.post('/api/empresas/:id/certificado', async (req) => {
    const id = Number((req.params as { id: string }).id);
    const estab = b.estabelecimentos.obter(id);
    if (!estab) throw new Error('Empresa não encontrada');
    let pfx: Buffer | undefined;
    let senha = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') pfx = await part.toBuffer();
      else if (part.fieldname === 'senha') senha = String(part.value);
    }
    if (!pfx) throw new Error('Envie o arquivo .pfx');
    let cert;
    try {
      cert = lerPfx(pfx, senha);
    } catch {
      throw new Error('Não foi possível abrir o certificado: senha incorreta ou arquivo inválido');
    }
    const probs = verificarCertificado(cert, estab.cnpj);
    if (probs.length) throw new Error(probs.join('; '));
    b.estabelecimentos.atualizar(id, {
      cert_pfx: cifrar(ctx.chave, pfx),
      cert_senha: cifrar(ctx.chave, senha),
      cert_titular: cert.titular,
      cert_cnpj: cert.cnpj ?? null,
      cert_validade: cert.validoAte.toISOString(),
    });
    return { titular: cert.titular, cnpj: cert.cnpj, validoAte: cert.validoAte, diasParaVencer: diasParaVencer(cert) };
  });
  app.post('/api/empresas/:id/testar-email', async (req) => {
    const id = Number((req.params as { id: string }).id);
    const estab = b.estabelecimentos.obter(id)!;
    const t = ctx.smtp(estab);
    if (!t || !estab.smtp_from) throw new Error('Preencha servidor SMTP e remetente');
    const { para } = z.object({ para: z.string().email() }).parse(req.body);
    await t.sendMail({ from: estab.smtp_from, to: para, subject: 'Teste do emissor de NFS-e', text: 'Configuração de e-mail funcionando.' });
    return { ok: true };
  });
  app.get('/api/empresas/:id/parametros/:cod', async (req) => {
    const { id, cod } = req.params as { id: string; cod: string };
    const estab = b.estabelecimentos.obter(Number(id))!;
    const s = ctx.sefin(estab);
    return { convenio: await s.convenioMunicipio(estab.cod_municipio).catch((e) => ({ erro: e.message })), servico: await s.parametrosServico(estab.cod_municipio, cod) };
  });

  // ----- serviços
  app.get('/api/servicos', async (req) => {
    const { empresa } = z.object({ empresa: z.coerce.number().optional() }).parse(req.query);
    return (empresa ? b.servicos.listar('WHERE estabelecimento_id = ? ORDER BY nome', empresa) : b.servicos.listar('ORDER BY nome')).map((s) => ({ ...s, item: servicoNacional(s.cod_trib_nac) }));
  });
  app.post('/api/servicos', async (req) => b.servicos.obter(b.servicos.criar(servicoSchema.parse(req.body) as Partial<Servico>)));
  app.put('/api/servicos/:id', async (req) => {
    const id = Number((req.params as { id: string }).id);
    b.servicos.atualizar(id, servicoSchema.parse(req.body) as Partial<Servico>);
    return b.servicos.obter(id);
  });
  app.delete('/api/servicos/:id', async (req) => {
    b.servicos.excluir(Number((req.params as { id: string }).id));
    return { ok: true };
  });

  // ----- clientes
  app.get('/api/clientes', async () => b.clientes.listar('ORDER BY nome').map((c) => ({ ...c, municipio_nome: c.cod_municipio ? nomeMunicipio(c.cod_municipio) : null })));
  app.post('/api/clientes', async (req) => b.clientes.obter(b.clientes.criar(clienteSchema.parse(req.body) as Partial<Cliente>)));
  app.put('/api/clientes/:id', async (req) => {
    const id = Number((req.params as { id: string }).id);
    b.clientes.atualizar(id, clienteSchema.parse(req.body) as Partial<Cliente>);
    return b.clientes.obter(id);
  });
  app.delete('/api/clientes/:id', async (req) => {
    const id = Number((req.params as { id: string }).id);
    if (b.notas.listar('WHERE cliente_id = ? LIMIT 1', id).length) throw new Error('Cliente possui notas emitidas e não pode ser excluído');
    b.clientes.excluir(id);
    return { ok: true };
  });

  // ----- notas
  app.get('/api/notas', async (req) => {
    const { empresa } = z.object({ empresa: z.coerce.number().optional() }).parse(req.query);
    const cls = new Map(b.clientes.listar().map((c) => [c.id, c]));
    const ns = empresa ? b.notas.listar('WHERE estabelecimento_id = ? ORDER BY id DESC LIMIT 500', empresa) : b.notas.listar('ORDER BY id DESC LIMIT 500');
    return ns.map((n) => resumoNota(n, cls));
  });
  app.post('/api/notas/previa', async (req) => previa(montarPedido(ctx, emissaoSchema.parse(req.body))));
  app.post('/api/notas', async (req) => {
    const body = emissaoSchema.parse(req.body);
    const nota = await ctx.emissor(body.estabelecimento_id).emitir(montarPedido(ctx, body));
    return resumoNota(nota, new Map(b.clientes.listar().map((c) => [c.id, c])));
  });
  const notaOu404 = (req: FastifyRequest) => {
    const n = b.notas.obter(Number((req.params as { id: string }).id));
    if (!n) throw Object.assign(new Error('Nota não encontrada'), { statusCode: 404 });
    return n;
  };
  app.get('/api/notas/:id/xml', async (req, rep) => {
    const n = notaOu404(req);
    if (!n.nfse_xml) throw new Error('Nota sem XML autorizado');
    rep.header('content-type', 'application/xml').header('content-disposition', `attachment; filename="NFSe-${n.numero_nfse}-${n.chave}.xml"`);
    return n.nfse_xml;
  });
  app.get('/api/notas/:id/pdf', async (req, rep) => {
    const n = notaOu404(req);
    if (!n.nfse_xml) throw new Error('Nota sem XML autorizado');
    const pdf = await gerarDanfse(lerNfse(n.nfse_xml), ctx.config.NFSE_URL_CONSULTA_PUBLICA);
    rep.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="DANFSe-${n.numero_nfse}.pdf"`);
    return pdf;
  });
  app.post('/api/notas/:id/reenviar', async (req) => {
    const n = notaOu404(req);
    const { para } = z.object({ para: z.string().email().optional() }).parse(req.body ?? {});
    await ctx.emissor(n.estabelecimento_id).enviarEmail(n.id, undefined, para);
    return { ok: true };
  });
  app.post('/api/notas/:id/cancelar', async (req) => {
    const n = notaOu404(req);
    const { motivo, justificativa } = z.object({ motivo: z.enum(['1', '2', '9']), justificativa: z.string().min(15, 'mínimo 15 caracteres') }).parse(req.body);
    const c = await ctx.emissor(n.estabelecimento_id).cancelar(n.id, motivo, justificativa);
    return resumoNota(c, new Map(b.clientes.listar().map((x) => [x.id, x])));
  });
  app.post('/api/notas/reconciliar', async () => {
    let total = 0;
    for (const e of b.estabelecimentos.listar()) if (e.cert_pfx) total += await ctx.emissor(e.id).reconciliar();
    return { processadas: total };
  });

  app.get('/api/versao', async () => JSON.parse(readFileSync(join(raizWeb(), '..', 'package.json'), 'utf8')).version);
  return app;
}
