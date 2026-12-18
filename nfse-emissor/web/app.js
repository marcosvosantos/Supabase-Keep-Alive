// Interface do emissor NFS-e. Sem framework: rotas por hash, chamadas à API JSON.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const brl = (v) => (v == null ? '-' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const fmtDoc = (d) => !d ? '' : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
const fmtData = (s) => (s ? new Date(s.replace(' ', 'T') + (s.includes('T') ? '' : 'Z')).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

const OP_SIMPLES = { 1: 'Não optante pelo Simples Nacional', 2: 'MEI (Microempreendedor Individual)', 3: 'Simples Nacional (ME/EPP)' };
const REG_AP_SN = { 1: 'Tributos federais e municipal pelo Simples Nacional', 2: 'Federais pelo SN; ISSQN fora do SN (sublimite excedido)', 3: 'Federais e ISSQN fora do SN (limite excedido)' };
const REG_ESP = { 0: 'Nenhum', 1: 'Ato cooperado (cooperativa)', 2: 'Estimativa', 3: 'Microempresa municipal', 4: 'Notário ou registrador', 5: 'Profissional autônomo', 6: 'Sociedade de profissionais', 9: 'Outros' };
const TRIB_ISS = { 1: 'Operação tributável', 2: 'Imunidade', 3: 'Exportação de serviço', 4: 'Não incidência' };
const RET_ISS = { 1: 'Não retido', 2: 'Retido pelo tomador', 3: 'Retido pelo intermediário' };
const opts = (m, sel) => Object.entries(m).map(([k, v]) => `<option value="${k}" ${String(sel) === k ? 'selected' : ''}>${esc(v)}</option>`).join('');

let estado = { empresas: [], empresaId: Number(localStorage.getItem('empresa')) || null };
const empresaAtual = () => estado.empresas.find((e) => e.id === estado.empresaId);

async function api(caminho, o = {}) {
  const r = await fetch('/api' + caminho, {
    method: o.method || (o.body ? 'POST' : 'GET'),
    headers: o.body && !(o.body instanceof FormData) ? { 'content-type': 'application/json' } : {},
    body: o.body ? (o.body instanceof FormData ? o.body : JSON.stringify(o.body)) : undefined,
  });
  if (r.status === 401 && !caminho.startsWith('/auth')) { mostrarLogin(); throw new Error('Sessão expirada'); }
  const j = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (!r.ok) { const e = new Error(j?.erro || `Erro ${r.status}`); e.erros = j?.erros; throw e; }
  return j;
}

function toast(msg, erro = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : ''); t.hidden = false;
  clearTimeout(t._t); t._t = setTimeout(() => (t.hidden = true), erro ? 9000 : 4000);
}

async function ocupado(btn, fn) {
  const txt = btn.textContent; btn.disabled = true; btn.textContent = 'Aguarde...';
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; btn.textContent = txt; }
}

const dadosForm = (form) => {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type !== 'file') o[el.name] = el.value === '' ? null : el.value;
  }
  return o;
};

/** Autocomplete genérico: busca(texto) -> itens; rotulo(item) -> html; escolher(item). */
function autocomplete(input, busca, rotulo, escolher) {
  const caixa = document.createElement('div');
  input.parentElement.classList.add('ac');
  input.insertAdjacentElement('afterend', caixa);
  let itens = [], i = -1, t;
  const fechar = () => { caixa.className = ''; caixa.innerHTML = ''; itens = []; };
  const render = () => {
    caixa.className = itens.length ? 'ac-lista' : '';
    caixa.innerHTML = itens.map((it, k) => `<div data-k="${k}" class="${k === i ? 'sel' : ''}">${rotulo(it)}</div>`).join('');
  };
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => { itens = await busca(input.value); i = -1; render(); }, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (!itens.length) return;
    if (e.key === 'ArrowDown') { i = Math.min(i + 1, itens.length - 1); render(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { i = Math.max(i - 1, 0); render(); e.preventDefault(); }
    if (e.key === 'Enter' && i >= 0) { escolher(itens[i]); fechar(); e.preventDefault(); }
    if (e.key === 'Escape') fechar();
  });
  caixa.addEventListener('mousedown', (e) => {
    const d = e.target.closest('[data-k]');
    if (d) { escolher(itens[Number(d.dataset.k)]); fechar(); e.preventDefault(); }
  });
  input.addEventListener('blur', () => setTimeout(fechar, 150));
}

/** Campo de município: input visível + hidden com o código IBGE. */
function campoMunicipio(container, nomeCampo, codAtual, nomeAtual, onChange) {
  const vis = $(`[data-mun="${nomeCampo}"]`, container);
  const hid = $(`[name="${nomeCampo}"]`, container);
  hid.value = codAtual || '';
  vis.value = nomeAtual || '';
  autocomplete(vis, (q) => (q.length < 2 ? [] : api(`/catalogo/municipios?q=${encodeURIComponent(q)}`)),
    (m) => `${esc(m.n)} / ${esc(m.uf)} <small>IBGE ${m.c}</small>`,
    (m) => { hid.value = m.c; vis.value = `${m.n} / ${m.uf}`; onChange?.(m); });
  vis.addEventListener('change', () => { if (!vis.value) hid.value = ''; });
}
const htmlMunicipio = (nome, rotulo, ajuda = '') =>
  `<label>${rotulo} ${ajuda ? `<small>${ajuda}</small>` : ''}<input data-mun="${nome}" placeholder="Digite o nome da cidade" autocomplete="off"><input type="hidden" name="${nome}"></label>`;

// ---------------------------------------------------------------- autenticação
async function iniciar() {
  const s = await api('/auth/estado');
  if (!s.autenticado) return mostrarLogin(s.configurado);
  $('#login').hidden = true; $('#app').hidden = false;
  await carregarEmpresas();
  if (!estado.empresas.length) location.hash = '#/empresa';
  rotear();
}

function mostrarLogin(configurado = true) {
  $('#app').hidden = true; $('#login').hidden = false;
  $('#login-confirma').hidden = configurado;
  $('#login-msg').textContent = configurado ? '' : 'Primeiro acesso: defina a senha de acesso ao sistema (mínimo 8 caracteres).';
  $('#form-login').onsubmit = async (e) => {
    e.preventDefault();
    const f = dadosForm(e.target);
    try {
      if (!configurado) {
        if (f.senha !== f.confirma) throw new Error('As senhas não conferem');
        await api('/auth/configurar', { body: { senha: f.senha } });
      } else await api('/auth/entrar', { body: { senha: f.senha } });
      e.target.reset(); iniciar();
    } catch (err) { $('#login-erro').textContent = err.message; }
  };
}
$('#btn-sair').onclick = async () => { await api('/auth/sair', { body: {} }); mostrarLogin(); };

async function carregarEmpresas() {
  estado.empresas = await api('/empresas');
  if (!empresaAtual()) estado.empresaId = estado.empresas[0]?.id ?? null;
  const sel = $('#sel-empresa');
  sel.innerHTML = estado.empresas.map((e) => `<option value="${e.id}" ${e.id === estado.empresaId ? 'selected' : ''}>${esc(e.razao_social)}</option>`).join('');
  sel.hidden = estado.empresas.length < 2;
  sel.onchange = () => { estado.empresaId = Number(sel.value); localStorage.setItem('empresa', sel.value); atualizarTopo(); rotear(); };
  atualizarTopo();
}

function atualizarTopo() {
  const e = empresaAtual();
  const b = $('#badge-amb');
  b.hidden = !e;
  if (e) { b.textContent = e.ambiente === '1' ? 'PRODUÇÃO' : 'HOMOLOGAÇÃO'; b.className = 'badge ' + (e.ambiente === '1' ? 'b-prod' : 'b-homolog'); }
  const avisos = [];
  if (e && !e.tem_certificado) avisos.push('Cadastre o certificado digital A1 em <a href="#/empresa">Empresa</a> para poder emitir.');
  if (e?.dias_para_vencer != null && e.dias_para_vencer <= 30) avisos.push(`O certificado digital vence em <b>${e.dias_para_vencer} dia(s)</b>. Renove e envie o novo em Empresa.`);
  if (e && !e.smtp_host) avisos.push('E-mail de envio não configurado: as notas não serão enviadas automaticamente aos clientes.');
  $('#aviso').innerHTML = avisos.join('<br>'); $('#aviso').hidden = !avisos.length;
}

// ---------------------------------------------------------------- rotas
const rotas = { '/notas': telaNotas, '/emitir': telaEmitir, '/clientes': telaClientes, '/servicos': telaServicos, '/empresa': telaEmpresa };
function rotear() {
  const r = location.hash.slice(1) || '/notas';
  document.querySelectorAll('.topo nav a').forEach((a) => a.classList.toggle('ativo', a.getAttribute('href') === '#' + r));
  (rotas[r] || telaNotas)($('#conteudo'));
}
window.addEventListener('hashchange', rotear);

// ---------------------------------------------------------------- notas
async function telaNotas(el) {
  el.innerHTML = `<div class="cab"><h1>Notas emitidas</h1><div class="acoes" style="margin:0">
    <button id="btn-rec" title="Consulta na Sefin as notas sem resposta e reenvia e-mails que falharam">Atualizar pendentes</button>
    <a href="#/emitir"><button class="primario">Emitir nota</button></a></div></div>
    <div class="filtros"><input id="filtro" placeholder="Filtrar por cliente, número ou descrição"></div><div id="tab"></div>`;
  const notas = estado.empresaId ? await api(`/notas?empresa=${estado.empresaId}`) : [];
  const desenhar = (f = '') => {
    const t = f.toLowerCase();
    const l = notas.filter((n) => !t || [n.tomador, n.numero_nfse, n.descricao, n.chave].some((x) => String(x ?? '').toLowerCase().includes(t)));
    $('#tab').innerHTML = !l.length ? '<div class="cartao vazio">Nenhuma nota ainda.</div>' : `<table><thead><tr>
      <th>NFS-e</th><th>Cliente / Serviço</th><th>Emitida</th><th class="num">Valor</th><th>Status</th><th>E-mail</th><th></th></tr></thead><tbody>
      ${l.map((n) => `<tr>
        <td><b>${esc(n.numero_nfse ?? '-')}</b><br><small class="muted">DPS ${esc(n.numero_dps)}${n.ambiente === '2' ? ' · homolog.' : ''}</small></td>
        <td>${esc(n.tomador ?? 'Sem tomador')}<br><small class="muted">${esc((n.descricao || '').slice(0, 90))}</small>
          ${n.erros && n.status !== 'autorizada' ? `<div class="erros-sefin">${n.erros.map((e) => `${esc(e.codigo)} ${esc(e.descricao)}${e.complemento ? ` (${esc(e.complemento)})` : ''}`).join('<br>')}</div>` : ''}</td>
        <td>${fmtData(n.criado_em)}</td>
        <td class="num">${brl(n.valor)}</td>
        <td><span class="badge b-${n.status}">${esc(n.status)}</span></td>
        <td>${n.email_enviado_em ? `<small>enviado<br>${esc(n.email_tomador)}</small>` : n.email_tomador ? '<small class="muted">não enviado</small>' : '<small class="muted">-</small>'}</td>
        <td><div class="mini">${n.status === 'autorizada' || n.status === 'cancelada' ? `
          <a href="/api/notas/${n.id}/pdf" target="_blank"><button>PDF</button></a>
          <a href="/api/notas/${n.id}/xml"><button>XML</button></a>` : ''}
          ${n.status === 'autorizada' ? `<button data-reenviar="${n.id}">Enviar</button><button class="perigo" data-cancelar="${n.id}">Cancelar</button>` : ''}
        </div></td></tr>`).join('')}</tbody></table>`;
  };
  desenhar();
  $('#filtro').oninput = (e) => desenhar(e.target.value);
  $('#btn-rec').onclick = (e) => ocupado(e.target, async () => { const r = await api('/notas/reconciliar', { body: {} }); toast(`${r.processadas} pendência(s) processada(s)`); telaNotas(el); });
  $('#tab').onclick = (e) => {
    const r = e.target.dataset.reenviar, c = e.target.dataset.cancelar;
    if (r) dialogoReenviar(notas.find((n) => n.id === Number(r)), () => telaNotas(el));
    if (c) dialogoCancelar(notas.find((n) => n.id === Number(c)), () => telaNotas(el));
  };
}

function abrirDialogo(html, aoEnviar) {
  const d = $('#dlg'), f = $('#dlg-form');
  f.innerHTML = html;
  f.onsubmit = async (e) => {
    if (e.submitter?.value === 'fechar') return;
    e.preventDefault();
    await ocupado(e.submitter, async () => { await aoEnviar(dadosForm(f)); d.close(); });
  };
  d.showModal();
}

function dialogoReenviar(n, depois) {
  abrirDialogo(`<h1>Enviar NFS-e ${esc(n.numero_nfse)} por e-mail</h1>
    <label>Destinatário <input type="email" name="para" value="${esc(n.email_tomador ?? '')}" required></label>
    <div class="acoes"><button value="fechar" formnovalidate>Fechar</button><button class="primario">Enviar</button></div>`,
  async (f) => { await api(`/notas/${n.id}/reenviar`, { body: { para: f.para } }); toast('E-mail enviado'); depois(); });
}

function dialogoCancelar(n, depois) {
  abrirDialogo(`<h1>Cancelar NFS-e ${esc(n.numero_nfse)}</h1>
    <p class="info">O cancelamento é registrado na Sefin e não pode ser desfeito. ${esc(n.tomador ?? '')} · ${brl(n.valor)}</p>
    <div class="grade"><label class="c12">Motivo <select name="motivo">${opts({ 1: 'Erro na emissão', 2: 'Serviço não prestado', 9: 'Outros' }, 1)}</select></label>
    <label class="c12">Justificativa <small>mínimo 15 caracteres</small><textarea name="justificativa" minlength="15" required></textarea></label></div>
    <div class="acoes"><button value="fechar" formnovalidate>Voltar</button><button class="primario perigo">Confirmar cancelamento</button></div>`,
  async (f) => { await api(`/notas/${n.id}/cancelar`, { body: f }); toast('Nota cancelada'); depois(); });
}

// ---------------------------------------------------------------- emitir
async function telaEmitir(el) {
  const e = empresaAtual();
  if (!e) { el.innerHTML = '<div class="cartao vazio">Cadastre a empresa primeiro em <a href="#/empresa">Empresa</a>.</div>'; return; }
  const [servicos, clientes] = await Promise.all([api(`/servicos?empresa=${e.id}`), api('/clientes')]);
  if (!servicos.length) { el.innerHTML = '<div class="cartao vazio">Cadastre ao menos um serviço em <a href="#/servicos">Serviços</a>.</div>'; return; }
  el.innerHTML = `<h1>Emitir NFS-e</h1>
  ${e.ambiente === '1' ? '<div class="aviso" style="margin:0 0 16px">Ambiente de <b>PRODUÇÃO</b>: a nota terá validade fiscal.</div>' : '<div class="info" style="margin-bottom:16px">Ambiente de <b>homologação</b>: notas de teste, sem validade jurídica.</div>'}
  <form class="cartao" id="f-emitir"><div class="grade">
    <label class="c6">Cliente (tomador) <input id="cli-busca" placeholder="Nome ou CPF/CNPJ" autocomplete="off"><input type="hidden" name="cliente_id"></label>
    <div class="c6" id="cli-info" style="align-self:end"><small class="muted">Sem tomador identificado. <a href="#/clientes">Cadastrar cliente</a></small></div>
    <label class="c6">Serviço <select name="servico_id">${servicos.map((s) => `<option value="${s.id}">${esc(s.nome)} (${s.cod_trib_nac})</option>`).join('')}</select></label>
    ${htmlMunicipio('cod_municipio_prestacao', 'Local da prestação', 'onde o serviço foi executado').replace('<label>', '<label class="c6">')}
    <label class="c12">Descrição do serviço <textarea name="descricao" required></textarea></label>
    <label class="c3">Valor do serviço (R$) <input name="valor" type="number" step="0.01" min="0.01" required></label>
    <label class="c3">Desconto incondicionado (R$) <input name="desconto" type="number" step="0.01" min="0" value="0"></label>
    <label class="c3">Competência <input name="competencia" type="date" value="${hoje()}" max="${hoje()}" required></label>
    <label class="c3">Retenção do ISS <select name="tipo_ret_issqn">${opts(RET_ISS)}</select></label>
    <label class="c12">Informações complementares <small>opcional: pedido, contrato, dados bancários</small><input name="info_complementar"></label>
    <label class="c12 check"><input type="checkbox" name="enviar_email" checked> Enviar XML e PDF para o e-mail do cliente após autorizar</label>
  </div>
  <div id="previa"></div>
  <div class="acoes"><button type="button" id="btn-previa">Calcular prévia</button><button class="primario" id="btn-emitir">Emitir nota</button></div></form>
  <div id="resultado"></div>`;
  const f = $('#f-emitir');
  const aplicarServico = () => {
    const s = servicos.find((x) => x.id === Number(f.servico_id.value));
    if (s) { if (!f.descricao.value || f.descricao.dataset.auto === '1') { f.descricao.value = s.descricao_padrao; f.descricao.dataset.auto = '1'; } f.tipo_ret_issqn.value = s.tipo_ret_issqn; }
  };
  f.descricao.oninput = () => (f.descricao.dataset.auto = '0');
  f.servico_id.onchange = aplicarServico; aplicarServico();
  campoMunicipio(f, 'cod_municipio_prestacao', e.cod_municipio, e.municipio_nome);
  const cliBusca = $('#cli-busca');
  autocomplete(cliBusca, async (q) => { const t = q.toLowerCase().replace(/[.\-/]/g, ''); return clientes.filter((c) => c.nome.toLowerCase().includes(t) || c.documento.includes(t)).slice(0, 15); },
    (c) => `${esc(c.nome)} <small>${fmtDoc(c.documento)} ${c.municipio_nome ? '· ' + esc(c.municipio_nome) : ''}</small>`,
    (c) => {
      f.cliente_id.value = c.id; cliBusca.value = c.nome;
      $('#cli-info').innerHTML = `<small>${fmtDoc(c.documento)} · ${c.email ? esc(c.email) : '<span class="erro">sem e-mail cadastrado</span>'}</small>`;
      if (c.cod_municipio) { f.cod_municipio_prestacao.value = c.cod_municipio; $('[data-mun="cod_municipio_prestacao"]', f).value = c.municipio_nome; }
    });
  cliBusca.addEventListener('change', () => { if (!cliBusca.value) { f.cliente_id.value = ''; $('#cli-info').innerHTML = '<small class="muted">Sem tomador identificado.</small>'; } });
  const corpo = () => ({ ...dadosForm(f), estabelecimento_id: e.id });
  const mostrarPrevia = (p) => {
    $('#previa').innerHTML = `<div class="previa">
      <div><span>Base de cálculo</span><b>${brl(p.base_calculo)}</b></div>
      <div><span>ISS ${p.aliquota_iss != null ? `(${String(p.aliquota_iss).replace('.', ',')}%)` : ''}</span><b>${p.valor_iss == null ? 'definido pelo município' : brl(p.valor_iss)}</b></div>
      <div><span>ISS retido?</span><b>${p.iss_retido ? 'Sim' : 'Não'}</b></div>
      <div><span>Valor líquido</span><b>${brl(p.valor_liquido)}</b></div></div>
      <p class="muted" style="font-size:12px">Estimativa. O cálculo oficial é feito pela Sefin e aparece na nota autorizada.</p>`;
  };
  $('#btn-previa').onclick = (ev) => ocupado(ev.target, async () => { if (f.reportValidity()) mostrarPrevia(await api('/notas/previa', { body: corpo() })); });
  f.onsubmit = (ev) => {
    ev.preventDefault();
    ocupado($('#btn-emitir'), async () => {
      const p = await api('/notas/previa', { body: corpo() });
      mostrarPrevia(p);
      if (!confirm(`Emitir NFS-e de ${brl(p.valor_servico)}${e.ambiente === '1' ? ' em PRODUÇÃO' : ' (homologação)'}?`)) return;
      const n = await api('/notas', { body: corpo() });
      const ok = n.status === 'autorizada';
      $('#resultado').innerHTML = `<div class="cartao" style="margin-top:16px">
        <h2 class="${ok ? '' : 'erro'}" style="margin-top:0">${ok ? `NFS-e nº ${esc(n.numero_nfse)} autorizada` : n.status === 'pendente' ? 'Sem resposta da Sefin: a nota ficou pendente e será conferida automaticamente' : 'Nota rejeitada pela Sefin'}</h2>
        ${n.erros && !ok ? `<div class="erros-sefin">${n.erros.map((x) => `${esc(x.codigo)} ${esc(x.descricao)}${x.complemento ? ` (${esc(x.complemento)})` : ''}`).join('<br>')}</div>` : ''}
        ${ok ? `<p>Chave: <code>${esc(n.chave)}</code><br>${n.email_enviado_em ? `Enviada para ${esc(n.email_tomador)}.` : n.email_tomador ? 'E-mail não enviado (verifique a configuração SMTP).' : 'Cliente sem e-mail: nada foi enviado.'}</p>
        <div class="acoes" style="justify-content:flex-start"><a href="/api/notas/${n.id}/pdf" target="_blank"><button>Abrir PDF</button></a><a href="#/notas"><button>Ver notas</button></a></div>` : ''}</div>`;
      if (ok) { f.reset(); f.competencia.value = hoje(); aplicarServico(); $('#previa').innerHTML = ''; }
    });
  };
}

// ---------------------------------------------------------------- clientes
async function telaClientes(el) {
  const clientes = await api('/clientes');
  el.innerHTML = `<div class="cab"><h1>Clientes</h1><button class="primario" id="novo">Novo cliente</button></div>
    ${!clientes.length ? '<div class="cartao vazio">Nenhum cliente cadastrado.</div>' : `<table><thead><tr><th>Nome</th><th>CPF/CNPJ</th><th>E-mail para NFS-e</th><th>Município</th><th></th></tr></thead><tbody>
    ${clientes.map((c) => `<tr><td>${esc(c.nome)}</td><td>${fmtDoc(c.documento)}</td><td>${esc(c.email ?? '')}</td><td>${esc(c.municipio_nome ?? '')}</td>
      <td><div class="mini"><button data-ed="${c.id}">Editar</button><button class="perigo" data-ex="${c.id}">Excluir</button></div></td></tr>`).join('')}</tbody></table>`}`;
  $('#novo').onclick = () => formCliente({}, () => telaClientes(el));
  el.onclick = async (e) => {
    const ed = e.target.dataset.ed, ex = e.target.dataset.ex;
    if (ed) formCliente(clientes.find((c) => c.id === Number(ed)), () => telaClientes(el));
    if (ex && confirm('Excluir este cliente?')) { try { await api(`/clientes/${ex}`, { method: 'DELETE' }); telaClientes(el); } catch (err) { toast(err.message, true); } }
  };
}

function formCliente(c, depois) {
  abrirDialogo(`<h1>${c.id ? 'Editar' : 'Novo'} cliente</h1><div class="grade">
    <label class="c4">CPF ou CNPJ <input name="documento" value="${esc(c.documento ?? '')}" required></label>
    <label class="c8">Nome / Razão social <input name="nome" value="${esc(c.nome ?? '')}" required></label>
    <label class="c6">E-mail para envio da NFS-e <input type="email" name="email" value="${esc(c.email ?? '')}"></label>
    <label class="c3">Telefone <input name="fone" value="${esc(c.fone ?? '')}"></label>
    <label class="c3">Inscrição municipal <input name="im" value="${esc(c.im ?? '')}"></label>
    <label class="c3">CEP <small>preenche o endereço</small><input name="cep" value="${esc(c.cep ?? '')}"></label>
    <label class="c6">Logradouro <input name="logradouro" value="${esc(c.logradouro ?? '')}"></label>
    <label class="c3">Número <input name="numero" value="${esc(c.numero ?? '')}"></label>
    <label class="c4">Complemento <input name="complemento" value="${esc(c.complemento ?? '')}"></label>
    <label class="c4">Bairro <input name="bairro" value="${esc(c.bairro ?? '')}"></label>
    <div class="c4">${htmlMunicipio('cod_municipio', 'Município')}</div>
  </div><div class="acoes"><button value="fechar" formnovalidate>Cancelar</button><button class="primario">Salvar</button></div>`,
  async (f) => { await api(c.id ? `/clientes/${c.id}` : '/clientes', { method: c.id ? 'PUT' : 'POST', body: f }); toast('Cliente salvo'); depois(); });
  const f = $('#dlg-form');
  campoMunicipio(f, 'cod_municipio', c.cod_municipio, c.municipio_nome);
  f.cep.addEventListener('change', async () => {
    const cep = f.cep.value.replace(/\D/g, '');
    if (cep.length !== 8) return;
    try {
      const r = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json();
      if (r.erro) return;
      f.logradouro.value ||= r.logradouro; f.bairro.value ||= r.bairro;
      if (r.ibge) { f.cod_municipio.value = r.ibge; $('[data-mun="cod_municipio"]', f).value = `${r.localidade} / ${r.uf}`; }
    } catch { /* sem internet: preenchimento manual */ }
  });
}

// ---------------------------------------------------------------- serviços
async function telaServicos(el) {
  const e = empresaAtual();
  if (!e) { el.innerHTML = '<div class="cartao vazio">Cadastre a empresa primeiro em <a href="#/empresa">Empresa</a>.</div>'; return; }
  const servicos = await api(`/servicos?empresa=${e.id}`);
  el.innerHTML = `<div class="cab"><h1>Serviços prestados</h1><button class="primario" id="novo">Novo serviço</button></div>
    <p class="muted">Cadastre aqui cada tipo de serviço que a empresa presta. Na emissão, basta escolher.</p>
    ${!servicos.length ? '<div class="cartao vazio">Nenhum serviço cadastrado.</div>' : `<table><thead><tr><th>Nome</th><th>Código nacional</th><th>ISS</th><th>Retenção</th><th></th></tr></thead><tbody>
    ${servicos.map((s) => `<tr><td>${esc(s.nome)}<br><small class="muted">${esc(s.item?.desc ?? '')}</small></td><td>${esc(s.cod_trib_nac)}</td>
      <td>${s.aliquota_iss != null ? String(s.aliquota_iss).replace('.', ',') + '%' : '<small class="muted">pelo município</small>'}</td><td>${esc(RET_ISS[s.tipo_ret_issqn])}</td>
      <td><div class="mini"><button data-ed="${s.id}">Editar</button><button class="perigo" data-ex="${s.id}">Excluir</button></div></td></tr>`).join('')}</tbody></table>`}`;
  $('#novo').onclick = () => formServico({ estabelecimento_id: e.id }, e, () => telaServicos(el));
  el.onclick = async (ev) => {
    const ed = ev.target.dataset.ed, ex = ev.target.dataset.ex;
    if (ed) formServico(servicos.find((s) => s.id === Number(ed)), e, () => telaServicos(el));
    if (ex && confirm('Excluir este serviço?')) { await api(`/servicos/${ex}`, { method: 'DELETE' }); telaServicos(el); }
  };
}

function formServico(s, emp, depois) {
  const ibs = s.ibscbs_json ? JSON.parse(s.ibscbs_json) : null;
  abrirDialogo(`<h1>${s.id ? 'Editar' : 'Novo'} serviço</h1><div class="grade">
    <input type="hidden" name="estabelecimento_id" value="${s.estabelecimento_id}">
    <label class="c12">Buscar na Lista Nacional de Serviços <small>digite palavras como "software", "consultoria", "manutenção"</small>
      <input id="busca-serv" placeholder="Ex.: desenvolvimento de sistemas" autocomplete="off" value="${esc(s.item ? `${s.item.item} ${s.item.desc}` : '')}"></label>
    <label class="c3">Código de tributação nacional <small>item, subitem e desdobro</small><input name="cod_trib_nac" value="${esc(s.cod_trib_nac ?? '')}" pattern="\\d{6}" required></label>
    <label class="c3">Código municipal <small>opcional</small><input name="cod_trib_mun" value="${esc(s.cod_trib_mun ?? '')}"></label>
    <label class="c6">NBS <small>obrigatório se houver IBS/CBS</small><select name="cod_nbs"><option value="">-</option></select></label>
    <label class="c6">Nome interno <input name="nome" value="${esc(s.nome ?? '')}" placeholder="Ex.: Desenvolvimento mensal" required></label>
    <label class="c3">Tributação do ISS <select name="trib_issqn">${opts(TRIB_ISS, s.trib_issqn ?? 1)}</select></label>
    <label class="c3">Retenção padrão <select name="tipo_ret_issqn">${opts(RET_ISS, s.tipo_ret_issqn ?? 1)}</select></label>
    <label class="c12">Descrição padrão na nota <textarea name="descricao_padrao" required>${esc(s.descricao_padrao ?? '')}</textarea></label>
    <label class="c3">Alíquota ISS (%) <small>deixe vazio se o município define</small><input name="aliquota_iss" type="number" step="0.01" min="0" max="5" value="${s.aliquota_iss ?? ''}"></label>
    ${emp.op_simples === '3' ? `<label class="c3">% total de tributos SN <small>alíquota efetiva do DAS</small><input name="perc_simples" type="number" step="0.01" min="0" value="${s.perc_simples ?? ''}"></label>` : ''}
    <div class="c6" style="align-self:end"><button type="button" id="btn-param" ${emp.tem_certificado ? '' : 'disabled title="Cadastre o certificado"'}>Consultar alíquota no município</button></div>
    <div class="c12" id="param-res"></div>
    <div class="c12 secao"><label class="check"><input type="checkbox" id="usa-ibs" ${ibs ? 'checked' : ''}> Informar IBS/CBS (Reforma Tributária)</label></div>
    <div class="c12" id="ibs-campos" ${ibs ? '' : 'hidden'}><div class="grade">
      <label class="c3">Indicador da operação <input id="ibs-indop" value="${esc(ibs?.cIndOp ?? '')}"></label>
      <label class="c3">CST <input id="ibs-cst" value="${esc(ibs?.cst ?? '000')}"></label>
      <label class="c3">Classificação tributária <select id="ibs-cct"></select></label>
      <label class="c3">Consumo final? <select id="ibs-final">${opts({ 0: 'Não', 1: 'Sim' }, ibs?.indFinal ?? 0)}</select></label>
    </div></div>
  </div><div class="acoes"><button value="fechar" formnovalidate>Cancelar</button><button class="primario">Salvar</button></div>`,
  async (f) => {
    const usa = $('#usa-ibs').checked;
    f.ibscbs_json = usa ? JSON.stringify({ indFinal: $('#ibs-final').value, cIndOp: $('#ibs-indop').value, cst: $('#ibs-cst').value, cClassTrib: $('#ibs-cct').value }) : null;
    await api(s.id ? `/servicos/${s.id}` : '/servicos', { method: s.id ? 'PUT' : 'POST', body: f });
    toast('Serviço salvo'); depois();
  });
  const f = $('#dlg-form');
  const aplicarItem = (it, manterNbs) => {
    f.cod_nbs.innerHTML = '<option value="">-</option>' + it.nbs.map((n) => `<option value="${n.c}">${n.c} · ${esc(n.d.slice(0, 90))}</option>`).join('');
    if (manterNbs) f.cod_nbs.value = s.cod_nbs ?? ''; else if (it.nbs.length === 1) f.cod_nbs.value = it.nbs[0].c;
    $('#ibs-cct').innerHTML = it.cClassTrib.map((c) => `<option value="${c.c}">${c.c} · ${esc(c.d.slice(0, 70))}</option>`).join('');
    if (manterNbs && ibs) $('#ibs-cct').value = ibs.cClassTrib; else if (it.indOp) $('#ibs-indop').value = it.indOp;
  };
  if (s.item) aplicarItem(s.item, true);
  autocomplete($('#busca-serv'), (q) => (q.length < 2 ? [] : api(`/catalogo/servicos?q=${encodeURIComponent(q)}`)),
    (it) => `<b>${esc(it.item)}</b> ${esc(it.desc)} <small>código ${it.cod}</small>`,
    (it) => { $('#busca-serv').value = `${it.item} ${it.desc}`; f.cod_trib_nac.value = it.cod; if (!f.nome.value) f.nome.value = it.desc.replace(/\.$/, ''); aplicarItem(it, false); });
  $('#usa-ibs').onchange = (e) => ($('#ibs-campos').hidden = !e.target.checked);
  $('#btn-param').onclick = (e) => ocupado(e.target, async () => {
    if (!/^\d{6}$/.test(f.cod_trib_nac.value)) throw new Error('Selecione o serviço primeiro');
    const r = await api(`/empresas/${emp.id}/parametros/${f.cod_trib_nac.value}`);
    $('#param-res').innerHTML = `<details open class="info"><summary>Parâmetros de ${esc(emp.municipio_nome)} para ${esc(f.cod_trib_nac.value)}</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(r, null, 2))}</pre></details>`;
  });
}

// ---------------------------------------------------------------- empresa
async function telaEmpresa(el) {
  const e = empresaAtual() ?? { op_simples: '3', reg_esp_trib: '0', serie: '1', ambiente: '2', smtp_port: 587 };
  el.innerHTML = `<div class="cab"><h1>${e.id ? 'Dados da empresa' : 'Cadastrar empresa'}</h1>${e.id ? '<button id="nova">Adicionar outro estabelecimento</button>' : ''}</div>
  <form class="cartao" id="f-emp"><div class="grade">
    <label class="c4">CNPJ <input name="cnpj" value="${esc(fmtDoc(e.cnpj ?? ''))}" required ${e.id ? 'readonly' : ''}></label>
    <label class="c8">Razão social <input name="razao_social" value="${esc(e.razao_social ?? '')}" required></label>
    <div class="c4">${htmlMunicipio('cod_municipio', 'Município da sede', 'onde a empresa é inscrita')}</div>
    <label class="c4">Inscrição municipal <input name="im" value="${esc(e.im ?? '')}"></label>
    <label class="c4">Telefone <input name="fone" value="${esc(e.fone ?? '')}"></label>
    <label class="c6">E-mail da empresa <input type="email" name="email" value="${esc(e.email ?? '')}"></label>
    <label class="c3">Série da DPS <input name="serie" value="${esc(e.serie)}" pattern="\\d{1,5}" required></label>
    <label class="c3">Ambiente <select name="ambiente">${opts({ 2: 'Homologação (testes)', 1: 'Produção' }, e.ambiente)}</select></label>
    <h2 class="c12">Regime tributário</h2>
    <label class="c6">Situação no Simples Nacional <select name="op_simples">${opts(OP_SIMPLES, e.op_simples)}</select></label>
    <label class="c6" id="l-regap">Regime de apuração (Simples) <select name="reg_ap_trib_sn">${opts(REG_AP_SN, e.reg_ap_trib_sn ?? 1)}</select></label>
    <label class="c6">Regime especial de tributação <select name="reg_esp_trib">${opts(REG_ESP, e.reg_esp_trib)}</select></label>
    <h2 class="c12">E-mail de envio das notas (SMTP)</h2>
    <label class="c6">Servidor SMTP <small>ex.: smtp.office365.com, smtp.gmail.com</small><input name="smtp_host" value="${esc(e.smtp_host ?? '')}"></label>
    <label class="c3">Porta <input name="smtp_port" type="number" value="${esc(e.smtp_port ?? 587)}"></label>
    <label class="c3 check" style="align-self:end"><input type="checkbox" name="smtp_secure" ${e.smtp_secure ? 'checked' : ''}> SSL direto (porta 465)</label>
    <label class="c6">Usuário <input name="smtp_user" value="${esc(e.smtp_user ?? '')}" autocomplete="off"></label>
    <label class="c6">Senha ${e.tem_senha_smtp ? '<small>deixe vazio para manter a atual</small>' : ''}<input type="password" name="smtp_pass" autocomplete="new-password"></label>
    <label class="c6">Remetente <small>ex.: Minha Empresa &lt;nfse@minhaempresa.com.br&gt;</small><input name="smtp_from" value="${esc(e.smtp_from ?? '')}"></label>
    <label class="c6">Cópia oculta <small>opcional, ex.: contabilidade</small><input name="email_bcc" value="${esc(e.email_bcc ?? '')}"></label>
  </div><div class="acoes">${e.id && e.smtp_host ? '<button type="button" id="btn-teste">Enviar e-mail de teste</button>' : ''}<button class="primario">Salvar</button></div></form>
  ${e.id ? `<h2>Certificado digital A1</h2><form class="cartao" id="f-cert">
    ${e.tem_certificado ? `<p class="info">${esc(e.cert_titular)}<br>Válido até <b>${new Date(e.cert_validade).toLocaleDateString('pt-BR')}</b> (${e.dias_para_vencer} dias)</p>` : '<p class="muted">Nenhum certificado cadastrado.</p>'}
    <div class="grade"><label class="c6">Arquivo .pfx ou .p12 <input type="file" name="pfx" accept=".pfx,.p12" required></label>
    <label class="c6">Senha do certificado <input type="password" name="senha" required autocomplete="off"></label></div>
    <p class="muted" style="font-size:12px">O certificado e a senha são guardados criptografados neste computador e nunca saem dele, exceto na conexão segura com a Sefin.</p>
    <div class="acoes"><button class="primario">${e.tem_certificado ? 'Substituir certificado' : 'Enviar certificado'}</button></div></form>` : ''}`;
  const f = $('#f-emp');
  campoMunicipio(f, 'cod_municipio', e.cod_municipio, e.municipio_nome);
  const regap = () => ($('#l-regap').hidden = f.op_simples.value !== '3');
  f.op_simples.onchange = regap; regap();
  f.onsubmit = (ev) => {
    ev.preventDefault();
    ocupado(ev.submitter, async () => {
      const d = dadosForm(f);
      if (!d.cod_municipio) throw new Error('Selecione o município da sede na lista');
      if (d.op_simples !== '3') d.reg_ap_trib_sn = null;
      if (e.id && e.ambiente === '2' && d.ambiente === '1' && !confirm('Mudar para PRODUÇÃO? As próximas notas terão validade fiscal.')) return;
      const r = await api(e.id ? `/empresas/${e.id}` : '/empresas', { method: e.id ? 'PUT' : 'POST', body: d });
      estado.empresaId = r.id; localStorage.setItem('empresa', r.id);
      await carregarEmpresas(); toast('Empresa salva'); telaEmpresa(el);
    });
  };
  $('#btn-teste')?.addEventListener('click', (ev) => {
    const para = prompt('Enviar e-mail de teste para:', e.email ?? '');
    if (para) ocupado(ev.target, async () => { await api(`/empresas/${e.id}/testar-email`, { body: { para } }); toast('E-mail de teste enviado'); });
  });
  $('#nova')?.addEventListener('click', () => { estado.empresaId = null; atualizarTopo(); telaEmpresa(el); });
  $('#f-cert')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    ocupado(ev.submitter, async () => {
      const r = await api(`/empresas/${e.id}/certificado`, { body: new FormData(ev.target) });
      toast(`Certificado de ${r.titular} cadastrado`); await carregarEmpresas(); telaEmpresa(el);
    });
  });
}

iniciar();
