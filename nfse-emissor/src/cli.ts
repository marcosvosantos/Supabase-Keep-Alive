#!/usr/bin/env node
import { Command } from 'commander';
import { criarContexto } from './contexto.js';
import { criarServidor } from './servidor.js';

const prog = new Command('nfse').description('Emissor próprio de NFS-e (Padrão Nacional)');

prog.command('iniciar', { isDefault: true }).description('Inicia a interface web').action(async () => {
  const ctx = criarContexto();
  const app = await criarServidor(ctx);
  await app.listen({ port: ctx.config.PORT, host: ctx.config.HOST });
  console.log(`Emissor NFS-e rodando em http://${ctx.config.HOST === '0.0.0.0' ? 'localhost' : ctx.config.HOST}:${ctx.config.PORT}`);
  // Rotina automática: a cada 10 min resolve pendências (timeouts e e-mails que falharam).
  setInterval(async () => {
    for (const e of ctx.banco.estabelecimentos.listar()) {
      if (!e.cert_pfx) continue;
      try { await ctx.emissor(e.id).reconciliar(); } catch (err) { console.error(`[reconciliar ${e.cnpj}]`, (err as Error).message); }
    }
  }, 10 * 60_000).unref();
});

prog.command('redefinir-senha').description('Apaga a senha de acesso; a próxima abertura pede uma nova').action(() => {
  const ctx = criarContexto();
  ctx.banco.db.prepare("DELETE FROM app WHERE chave = 'senha'").run();
  ctx.banco.db.prepare('DELETE FROM sessoes').run();
  console.log('Senha removida. Abra a interface para definir uma nova.');
});

prog.parseAsync().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
