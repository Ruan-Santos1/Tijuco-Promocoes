'use strict';

/* ==========================================================================
   Tijuco Promoções — painel do administrador

   Toda leitura e toda ação passam pelas funções admin_* do banco
   (database/migrations/005_admin.sql). Elas conferem se a conta é
   administradora e gravam o registro de ações; esconder a página não
   é o que protege os dados.
   ========================================================================== */

const $ = (seletor) => document.querySelector(seletor);
const $$ = (seletor) => Array.from(document.querySelectorAll(seletor));

const ABAS = {
  painel:    { sobre: 'Visão geral', titulo: 'Painel', descricao: 'Números da plataforma em tempo real.' },
  denuncias: { sobre: 'Moderação', titulo: 'Denúncias', descricao: 'Ofertas denunciadas pelos clientes do aplicativo.' },
  lojas:     { sobre: 'Cadastros', titulo: 'Lojas', descricao: 'Lojistas cadastrados, contatos e suspensões.' },
  ofertas:   { sobre: 'Conteúdo', titulo: 'Ofertas', descricao: 'Todas as ofertas publicadas, de todas as lojas.' },
  registro:  { sobre: 'Auditoria', titulo: 'Registro de ações', descricao: 'Tudo o que foi feito pelos administradores.' }
};

const estado = {
  aba: 'painel',
  painel: null,
  lojas: [],
  ofertas: [],
  denuncias: [],
  registro: [],
  filtroDenuncia: 'pendente',
  filtroLoja: 'todas',
  metricas: null,
  diasMetricas: 30
};

let temporizadorAviso = null;

/* UTILITÁRIOS */

function esc(valor) {
  return String(valor ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function icone(nome) {
  return `<svg class="icone" aria-hidden="true"><use href="#i-${nome}"></use></svg>`;
}

function real(valor) {
  return Number(valor ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function numero(valor) {
  return Number(valor ?? 0).toLocaleString('pt-BR');
}

function dataHora(valor) {
  if (!valor) return '—';
  return new Date(valor).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function dataCurta(valor) {
  if (!valor) return '—';
  const texto = String(valor);
  // Datas sem horário (validade) vêm como AAAA-MM-DD.
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto.split('-').reverse().join('/');
  return new Date(valor).toLocaleDateString('pt-BR');
}

function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function soDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function normalizar(texto) {
  return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function imagemSegura(endereco) {
  const url = String(endereco || '');
  return /^https:\/\//.test(url) || /^data:image\/(png|jpe?g|webp|gif);base64,/.test(url) ? url : '';
}

function fotoHTML(endereco) {
  const url = imagemSegura(endereco);
  return url
    ? `<img class="item-foto" src="${esc(url)}" alt="" loading="lazy">`
    : `<div class="item-foto vazia">${icone('image')}</div>`;
}

function aviso(mensagem) {
  const el = $('#aviso');
  el.textContent = mensagem;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => { el.hidden = true; }, 5000);
}

function mensagemErro(erro) {
  const texto = erro?.message || String(erro || '');
  if (/administrador/i.test(texto)) return 'Acesso restrito ao administrador.';
  if (/Failed to fetch|NetworkError/i.test(texto)) return 'Sem conexão com o servidor. Tente de novo.';
  return texto || 'Algo deu errado. Tente de novo.';
}

async function rpc(nome, parametros) {
  const { data, error } = await supabaseClient.rpc(nome, parametros);
  if (error) throw error;
  return data;
}

function estadoVazio(titulo, descricao) {
  return `<div class="estado-vazio">${icone('check')}<h3>${esc(titulo)}</h3><p>${esc(descricao)}</p></div>`;
}

/* TELAS */

function mostrarTela(id) {
  ['tela-carregando', 'tela-login', 'tela-negado', 'area-admin'].forEach((tela) => {
    $(`#${tela}`).hidden = tela !== id;
  });
  $('#menuAdmin').hidden = id !== 'area-admin';
}

function mostrarAba(aba) {
  estado.aba = aba;
  $$('.nav-btn[data-aba]').forEach((b) => b.classList.toggle('ativo', b.dataset.aba === aba));
  $$('.aba').forEach((s) => { s.hidden = s.id !== `aba-${aba}`; });
  $('#tituloSobre').textContent = ABAS[aba].sobre;
  $('#tituloAba').textContent = ABAS[aba].titulo;
  $('#descricaoAba').textContent = ABAS[aba].descricao;
  renderAba();
}

function renderAba() {
  const funcoes = {
    painel: renderPainel,
    denuncias: renderDenuncias,
    lojas: renderLojas,
    ofertas: renderOfertas,
    registro: renderRegistro
  };
  funcoes[estado.aba]();
}

/* CARREGAMENTO */

async function carregarTudo() {
  try {
    const [painel, lojas, ofertas, denuncias, registro, metricas] = await Promise.all([
      rpc('admin_painel'),
      rpc('admin_lojas'),
      rpc('admin_promocoes'),
      rpc('admin_denuncias'),
      rpc('admin_registro', { p_limite: 200 }),
      rpc('admin_metricas', { p_dias: estado.diasMetricas })
    ]);
    Object.assign(estado, { painel, lojas, ofertas, denuncias, registro, metricas });
    atualizarContador();
    montarFiltroLojas();
    renderAba();
  } catch (erro) {
    console.error('Erro ao carregar o painel:', erro);
    aviso(mensagemErro(erro));
  }
}

function atualizarContador() {
  const pendentes = Number(estado.painel?.denuncias_pendentes || 0);
  const el = $('#contadorDenuncias');
  el.hidden = pendentes === 0;
  el.textContent = pendentes;
}

function montarFiltroLojas() {
  const select = $('#filtroLojaOferta');
  const atual = select.value;
  const opcoes = [...estado.lojas]
    .sort((a, b) => String(a.nome_loja).localeCompare(String(b.nome_loja), 'pt-BR'))
    .map((l) => `<option value="${esc(l.id)}">${esc(l.nome_loja)}</option>`)
    .join('');
  select.innerHTML = `<option value="">Todas as lojas</option>${opcoes}`;
  select.value = estado.lojas.some((l) => l.id === atual) ? atual : '';
}

/* PAINEL */

function cartaoNumero({ icone: nome, valor, rotulo, extra = '', alerta = false, aba = '' }) {
  const tag = aba ? 'button' : 'div';
  const atributos = aba ? ` type="button" data-ir="${aba}"` : '';
  return `<${tag} class="numero${alerta ? ' alerta' : ''}"${atributos}>
    ${icone(nome)}
    <strong>${numero(valor)}</strong>
    <span>${esc(rotulo)}</span>
    ${extra ? `<small>${esc(extra)}</small>` : ''}
  </${tag}>`;
}

function renderPainel() {
  const p = estado.painel;
  if (!p) return;

  const novos = (qtd) => (Number(qtd) > 0 ? `+${numero(qtd)} nos últimos 7 dias` : '');

  $('#numeros').innerHTML = [
    cartaoNumero({ icone: 'tag', valor: p.ofertas_no_ar, rotulo: 'Ofertas no ar', extra: novos(p.ofertas_7d), aba: 'ofertas' }),
    cartaoNumero({ icone: 'store', valor: p.lojas, rotulo: 'Lojas cadastradas', extra: novos(p.lojas_7d), aba: 'lojas' }),
    cartaoNumero({ icone: 'users', valor: p.clientes, rotulo: 'Clientes no aplicativo', extra: novos(p.clientes_7d) }),
    cartaoNumero({ icone: 'flag', valor: p.denuncias_pendentes, rotulo: 'Denúncias pendentes', alerta: Number(p.denuncias_pendentes) > 0, aba: 'denuncias' }),
    cartaoNumero({ icone: 'list', valor: p.ofertas, rotulo: 'Ofertas no total' }),
    cartaoNumero({ icone: 'image', valor: p.ofertas_vencidas, rotulo: 'Ofertas vencidas' }),
    cartaoNumero({ icone: 'ban', valor: p.ofertas_bloqueadas, rotulo: 'Ofertas bloqueadas', alerta: Number(p.ofertas_bloqueadas) > 0 }),
    cartaoNumero({ icone: 'lock', valor: p.lojas_suspensas, rotulo: 'Lojas suspensas', alerta: Number(p.lojas_suspensas) > 0 })
  ].join('');

  const categorias = p.categorias || [];
  const maior = Math.max(1, ...categorias.map((c) => Number(c.total)));
  $('#categorias').innerHTML = categorias.length
    ? categorias.map((c) => `
        <div class="barra">
          <span title="${esc(c.categoria)}">${esc(c.categoria)}</span>
          <span class="barra-trilho"><i style="width:${(Number(c.total) / maior) * 100}%"></i></span>
          <b>${numero(c.total)}</b>
        </div>`).join('')
    : '<p class="texto-suave">Nenhuma oferta publicada ainda.</p>';

  $('#ultimasAcoes').innerHTML = registroHTML(estado.registro.slice(0, 6), true);
  renderEngajamento();
}

/* ENGAJAMENTO (métricas das ofertas) */

function variacao(atual, anterior) {
  atual = Number(atual || 0);
  anterior = Number(anterior || 0);
  if (!anterior) return atual ? '<small class="variacao sobe">novo no período</small>' : '';
  const pct = Math.round(((atual - anterior) / anterior) * 100);
  if (pct === 0) return '<small class="variacao">igual ao período anterior</small>';
  return `<small class="variacao ${pct > 0 ? 'sobe' : 'desce'}">${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs. período anterior</small>`;
}

function tabelaRanking(titulo, linhas, colunaNome) {
  if (!linhas.length) return '';
  return `
    <div class="tabela-rolagem">
      <table class="tabela-metricas">
        <caption>${esc(titulo)}</caption>
        <thead><tr><th>${esc(colunaNome)}</th><th>Visualizações</th><th>WhatsApp</th></tr></thead>
        <tbody>${linhas.join('')}</tbody>
      </table>
    </div>`;
}

function renderEngajamento() {
  const caixa = $('#engajamento');
  const m = estado.metricas;
  if (!caixa) return;
  if (!m) { caixa.innerHTML = '<p class="texto-suave">Não foi possível carregar as métricas.</p>'; return; }

  const t = m.totais || {};
  const ant = m.anterior || {};
  const dias = m.diario || [];
  const maior = Math.max(1, ...dias.map((d) => Number(d.visualizacoes)));
  const rotuloDia = (dia) => `${String(dia).slice(8, 10)}/${String(dia).slice(5, 7)}`;
  const taxa = t.visualizacoes ? Math.round((t.whatsapp / t.visualizacoes) * 100) : 0;

  const barras = dias.map((d) => {
    const texto = `${rotuloDia(d.dia)}: ${numero(d.visualizacoes)} visualizações, ${numero(d.whatsapp)} no WhatsApp`;
    return `<div class="grafico-coluna" tabindex="0" role="img" aria-label="${esc(texto)}" data-dica="${esc(texto)}"><i style="height:${(Number(d.visualizacoes) / maior) * 100}%"></i></div>`;
  }).join('');

  const topOfertas = (m.top_ofertas || []).map((o) => `
    <tr><td>${esc(o.titulo)}<small class="tabela-sub">${esc(o.nome_loja || '')}</small></td>
    <td>${numero(o.visualizacoes)}</td><td>${numero(o.whatsapp)}</td></tr>`);
  const topLojas = (m.top_lojas || []).map((l) => `
    <tr><td>${esc(l.nome_loja)}</td><td>${numero(l.visualizacoes)}</td><td>${numero(l.whatsapp)}</td></tr>`);

  caixa.innerHTML = `
    <div class="metricas-numeros">
      <div class="metrica">${icone('eye')}<strong>${numero(t.visualizacoes)}</strong><span>Visualizações</span>${variacao(t.visualizacoes, ant.visualizacoes)}</div>
      <div class="metrica">${icone('chat')}<strong>${numero(t.whatsapp)}</strong><span>Cliques no WhatsApp</span>${variacao(t.whatsapp, ant.whatsapp)}</div>
      <div class="metrica">${icone('users')}<strong>${numero(t.visitantes)}</strong><span>Pessoas diferentes</span>
        <small class="variacao">${numero(t.site)} eventos no site · ${numero(t.app)} no app</small></div>
      <div class="metrica">${icone('share')}<strong>${numero(t.compartilhamentos)}</strong><span>Compartilhamentos</span>
        <small class="variacao">${taxa}% das visualizações viraram contato</small></div>
    </div>

    <div class="grafico">
      <div class="grafico-cabecalho">
        <h3>Visualizações por dia</h3>
        <span class="texto-suave">Passe o mouse ou toque em uma barra</span>
      </div>
      <div class="grafico-barras">${barras}</div>
      <div class="grafico-eixo">
        <span>${dias.length ? rotuloDia(dias[0].dia) : ''}</span>
        <span>${dias.length ? rotuloDia(dias[dias.length - 1].dia) : ''}</span>
      </div>
      <p class="grafico-dica" id="graficoDica" aria-live="polite">&nbsp;</p>
    </div>

    <div class="admin-duas-colunas">
      ${tabelaRanking('Ofertas mais vistas', topOfertas, 'Oferta') || '<p class="texto-suave">Nenhuma visualização no período.</p>'}
      ${tabelaRanking('Lojas mais procuradas', topLojas, 'Loja')}
    </div>
  `;
}

/* DENÚNCIAS */

function nomeMotivo(motivo) {
  return motivo || 'Sem motivo';
}

function renderDenuncias() {
  const pendentes = estado.filtroDenuncia === 'pendente';
  const lista = estado.denuncias.filter((d) => (pendentes ? d.status === 'pendente' : d.status !== 'pendente'));

  // Agrupa por oferta: uma oferta pode ter várias denúncias.
  const grupos = new Map();
  lista.forEach((d) => {
    if (!grupos.has(d.promocao_id)) grupos.set(d.promocao_id, []);
    grupos.get(d.promocao_id).push(d);
  });

  if (!grupos.size) {
    $('#listaDenuncias').innerHTML = pendentes
      ? estadoVazio('Nenhuma denúncia pendente', 'Quando um cliente denunciar uma oferta pelo aplicativo, ela aparece aqui.')
      : estadoVazio('Nenhuma denúncia resolvida', 'As denúncias analisadas ficam guardadas aqui.');
    return;
  }

  $('#listaDenuncias').innerHTML = [...grupos.entries()].map(([promocaoId, itens]) => {
    const d = itens[0];
    const existe = Boolean(d.titulo);
    const etiquetas = [
      `<span class="etiqueta vermelha">${icone('flag')}${itens.length} denúncia(s)</span>`,
      !existe ? '<span class="etiqueta">Oferta excluída</span>' : '',
      d.oferta_bloqueada ? '<span class="etiqueta vermelha">Bloqueada</span>' : '',
      !pendentes ? `<span class="etiqueta ${d.status === 'procedente' ? 'vermelha' : 'verde'}">${d.status === 'procedente' ? 'Procedente' : 'Descartada'}</span>` : ''
    ].join('');

    const motivos = itens.map((x) => `
      <li><b>${esc(nomeMotivo(x.motivo))}</b>${x.detalhe ? ` — ${esc(x.detalhe)}` : ''}
        <small>${dataHora(x.created_at)}${x.resolvida_em ? ` · resolvida em ${dataHora(x.resolvida_em)}` : ''}</small></li>`).join('');

    const acoes = pendentes ? `
      <div class="item-acoes">
        <button type="button" class="botao botao-secundario" data-acao="descartar" data-id="${esc(promocaoId)}">${icone('check')}Descartar e liberar</button>
        ${existe ? `<button type="button" class="botao botao-perigo" data-acao="aceitar" data-id="${esc(promocaoId)}">${icone('ban')}Aceitar e bloquear</button>` : ''}
        ${existe ? `<button type="button" class="botao botao-perigo" data-acao="excluir-oferta" data-id="${esc(promocaoId)}">${icone('trash')}Excluir oferta</button>` : ''}
      </div>` : '';

    return `
      <article class="item-admin${pendentes ? ' destacado' : ''}${pendentes ? '' : ' sem-acoes'}">
        ${fotoHTML(d.imagem_url)}
        <div class="item-corpo">
          <h3>${esc(d.titulo || 'Oferta removida')}</h3>
          <p>${esc(d.nome_loja || 'Loja não encontrada')}</p>
          <div class="etiquetas">${etiquetas}</div>
          <ul class="motivos">${motivos}</ul>
        </div>
        ${acoes}
      </article>`;
  }).join('');
}

/* LOJAS */

function renderLojas() {
  const termo = normalizar($('#buscaLojas').value);
  const lista = estado.lojas.filter((l) => {
    if (estado.filtroLoja === 'ativas' && l.suspensa) return false;
    if (estado.filtroLoja === 'suspensas' && !l.suspensa) return false;
    if (!termo) return true;
    return normalizar([l.nome_loja, l.email, l.responsavel, l.telefone, l.categoria_loja, l.bairro].join(' ')).includes(termo)
      || (soDigitos(termo) && soDigitos(l.telefone).includes(soDigitos(termo)));
  });

  if (!lista.length) {
    $('#listaLojas').innerHTML = estadoVazio('Nenhuma loja encontrada', 'Mude a busca ou o filtro.');
    return;
  }

  $('#listaLojas').innerHTML = lista.map((l) => {
    const whatsapp = soDigitos(l.telefone);
    const endereco = [l.endereco, l.bairro, l.cidade].filter(Boolean).join(', ');
    return `
      <article class="item-admin sem-foto-col${l.suspensa ? ' destacado' : ''}">
        <div class="item-corpo">
          <h3>${esc(l.nome_loja)}</h3>
          <div class="etiquetas">
            ${l.suspensa ? '<span class="etiqueta vermelha">Suspensa</span>' : '<span class="etiqueta verde">Ativa</span>'}
            ${l.categoria_loja ? `<span class="etiqueta">${esc(l.categoria_loja)}</span>` : ''}
            <span class="etiqueta amarela">${numero(l.ofertas_ativas)} de ${numero(l.ofertas)} ofertas ativas</span>
          </div>
          ${l.suspensa && l.suspensa_motivo ? `<p><b>Motivo da suspensão:</b> ${esc(l.suspensa_motivo)}</p>` : ''}
          <div class="item-dados">
            ${l.email ? `<span>${icone('mail')}<a href="mailto:${esc(l.email)}">${esc(l.email)}</a></span>` : ''}
            ${whatsapp ? `<span>${icone('chat')}<a href="https://wa.me/55${esc(whatsapp.replace(/^55/, ''))}" target="_blank" rel="noopener">${esc(l.telefone)}</a></span>` : ''}
            ${l.responsavel ? `<span>${icone('users')}${esc(l.responsavel)}</span>` : ''}
            ${l.documento ? `<span>${icone('lock')}${esc(l.documento)}</span>` : ''}
          </div>
          ${endereco ? `<p>${esc(endereco)}</p>` : ''}
          <p>Cadastro em ${dataCurta(l.created_at)} · último acesso ${l.ultimo_acesso ? dataHora(l.ultimo_acesso) : 'nunca'}</p>
        </div>
        <div class="item-acoes">
          <button type="button" class="botao botao-secundario" data-acao="ver-ofertas" data-id="${esc(l.id)}">${icone('tag')}Ver ofertas</button>
          ${l.suspensa
            ? `<button type="button" class="botao botao-secundario" data-acao="reativar-loja" data-id="${esc(l.id)}">${icone('check')}Reativar loja</button>`
            : `<button type="button" class="botao botao-perigo" data-acao="suspender-loja" data-id="${esc(l.id)}">${icone('ban')}Suspender loja</button>`}
        </div>
      </article>`;
  }).join('');
}

/* OFERTAS */

function situacaoOferta(o) {
  if (o.bloqueada) return 'bloqueada';
  if (o.validade && o.validade < hojeISO()) return 'vencida';
  if (!o.ativa) return 'pausada';
  return 'no-ar';
}

function renderOfertas() {
  const termo = normalizar($('#buscaOfertas').value);
  const loja = $('#filtroLojaOferta').value;
  const situacao = $('#filtroSituacaoOferta').value;
  const suspensas = new Set(estado.lojas.filter((l) => l.suspensa).map((l) => l.id));

  const lista = estado.ofertas.filter((o) => {
    if (loja && o.loja_id !== loja) return false;
    const st = situacaoOferta(o);
    if (situacao === 'no-ar' && (st !== 'no-ar' || suspensas.has(o.loja_id))) return false;
    if (situacao === 'pausadas' && st !== 'pausada') return false;
    if (situacao === 'vencidas' && st !== 'vencida') return false;
    if (situacao === 'bloqueadas' && st !== 'bloqueada') return false;
    if (situacao === 'denunciadas' && !Number(o.denuncias_pendentes)) return false;
    return !termo || normalizar(`${o.titulo} ${o.nome_loja} ${o.categoria}`).includes(termo);
  });

  $('#resumoOfertas').textContent = `${numero(lista.length)} de ${numero(estado.ofertas.length)} ofertas`;

  if (!lista.length) {
    $('#listaOfertas').innerHTML = estadoVazio('Nenhuma oferta encontrada', 'Mude a busca ou os filtros.');
    return;
  }

  const rotulos = {
    'no-ar': '<span class="etiqueta verde">No ar</span>',
    pausada: '<span class="etiqueta amarela">Pausada</span>',
    vencida: '<span class="etiqueta amarela">Vencida</span>',
    bloqueada: '<span class="etiqueta vermelha">Bloqueada</span>'
  };

  $('#listaOfertas').innerHTML = lista.map((o) => {
    const st = situacaoOferta(o);
    const temDesconto = o.preco_original && Number(o.preco_original) > Number(o.preco);
    return `
      <article class="item-admin${o.bloqueada || Number(o.denuncias_pendentes) ? ' destacado' : ''}">
        ${fotoHTML(o.imagem_url)}
        <div class="item-corpo">
          <h3>${esc(o.titulo)}</h3>
          <p>${esc(o.nome_loja || 'Loja não encontrada')} · ${esc(o.categoria || 'Outros')}</p>
          <div class="etiquetas">
            ${suspensas.has(o.loja_id) ? '<span class="etiqueta vermelha">Loja suspensa</span>' : ''}
            ${st === 'no-ar' && suspensas.has(o.loja_id) ? '' : rotulos[st]}
            ${Number(o.denuncias_pendentes) ? `<span class="etiqueta vermelha">${icone('flag')}${o.denuncias_pendentes} denúncia(s)</span>` : ''}
          </div>
          <div class="item-dados">
            <span><b>${real(o.preco)}</b>${temDesconto ? `&nbsp;<s>${real(o.preco_original)}</s>` : ''}</span>
            <span>Validade: ${o.validade ? dataCurta(o.validade) : 'sem data'}</span>
            <span>Publicada em ${dataCurta(o.created_at)}</span>
          </div>
          ${o.bloqueada && o.bloqueio_motivo ? `<p><b>Motivo do bloqueio:</b> ${esc(o.bloqueio_motivo)}</p>` : ''}
        </div>
        <div class="item-acoes">
          ${o.bloqueada
            ? `<button type="button" class="botao botao-secundario" data-acao="liberar-oferta" data-id="${esc(o.id)}">${icone('check')}Liberar</button>`
            : `<button type="button" class="botao botao-perigo" data-acao="bloquear-oferta" data-id="${esc(o.id)}">${icone('ban')}Bloquear</button>`}
          <button type="button" class="botao botao-perigo" data-acao="excluir-oferta" data-id="${esc(o.id)}">${icone('trash')}Excluir</button>
        </div>
      </article>`;
  }).join('');
}

/* REGISTRO */

function registroHTML(lista, compacto = false) {
  if (!lista.length) return '<li><span class="vazio">Nenhuma ação registrada ainda.</span></li>';
  return lista.map((r) => `
    <li>
      <time datetime="${esc(r.created_at)}">${dataHora(r.created_at)}</time>
      <div>
        <b>${esc(r.acao)}</b>: ${esc(r.alvo_nome || '—')}
        ${r.detalhe ? `<small>${esc(r.detalhe)}</small>` : ''}
        ${compacto ? '' : `<small>por ${esc(r.admin_email || 'conta removida')}</small>`}
      </div>
    </li>`).join('');
}

function renderRegistro() {
  $('#listaRegistro').innerHTML = registroHTML(estado.registro);
}

/* JANELA DE CONFIRMAÇÃO */

/**
 * Abre a janela e devolve o motivo digitado, ou null se cancelar.
 */
function confirmar({ titulo, texto, botao, perigo = false, motivo = 'opcional' }) {
  return new Promise((resolver) => {
    const modal = $('#modal');
    const form = $('#formModal');
    const campo = $('#modalMotivo');

    $('#modalTitulo').textContent = titulo;
    $('#modalTexto').textContent = texto;
    $('#modalConfirmar').textContent = botao;
    $('#modalConfirmar').className = `botao ${perigo ? 'botao-perigo' : 'botao-principal'}`;
    $('#modalRotulo').hidden = motivo === 'nenhum';
    $('#modalRotulo').firstChild.textContent = motivo === 'obrigatorio' ? 'Motivo (obrigatório)' : 'Observação (opcional)';
    campo.value = '';
    campo.required = motivo === 'obrigatorio';

    modal.hidden = false;
    setTimeout(() => (motivo === 'nenhum' ? $('#modalConfirmar') : campo).focus(), 50);

    const fechar = (valor) => {
      modal.hidden = true;
      form.removeEventListener('submit', aoEnviar);
      modal.removeEventListener('click', aoClicar);
      document.removeEventListener('keydown', aoTeclar);
      resolver(valor);
    };
    const aoEnviar = (evento) => {
      evento.preventDefault();
      if (campo.required && !campo.value.trim()) { campo.focus(); return; }
      fechar(campo.value.trim());
    };
    const aoClicar = (evento) => {
      if (evento.target === modal || evento.target.closest('[data-acao="fechar-modal"]')) fechar(null);
    };
    const aoTeclar = (evento) => { if (evento.key === 'Escape') fechar(null); };

    form.addEventListener('submit', aoEnviar);
    modal.addEventListener('click', aoClicar);
    document.addEventListener('keydown', aoTeclar);
  });
}

/* AÇÕES */

async function executar(acao, mensagemSucesso) {
  try {
    await acao();
    aviso(mensagemSucesso);
    await carregarTudo();
  } catch (erro) {
    console.error('Erro na ação do administrador:', erro);
    aviso(mensagemErro(erro));
  }
}

/* Apaga a foto do Storage quando ela é um arquivo do bucket "promocoes". */
async function apagarFoto(endereco) {
  const marcador = '/storage/v1/object/public/promocoes/';
  const url = String(endereco || '');
  const posicao = url.indexOf(marcador);
  if (posicao < 0) return;
  const caminho = decodeURIComponent(url.slice(posicao + marcador.length).split('?')[0]);
  const { error } = await supabaseClient.storage.from('promocoes').remove([caminho]);
  if (error) console.warn('A oferta foi excluída, mas a foto não foi apagada:', error);
}

async function tratarAcao(botao) {
  const { acao, id } = botao.dataset;
  const oferta = estado.ofertas.find((o) => String(o.id) === String(id));
  const loja = estado.lojas.find((l) => l.id === id);

  if (acao === 'suspender-loja' && loja) {
    const motivo = await confirmar({
      titulo: `Suspender ${loja.nome_loja}?`,
      texto: 'As ofertas da loja somem do site e do aplicativo, e o lojista não consegue publicar novas. Ele verá o motivo no painel dele.',
      botao: 'Suspender loja', perigo: true, motivo: 'obrigatorio'
    });
    if (motivo === null) return;
    await executar(() => rpc('admin_suspender_loja', { p_loja: id, p_suspender: true, p_motivo: motivo }), 'Loja suspensa.');
  }

  if (acao === 'reativar-loja' && loja) {
    const obs = await confirmar({
      titulo: `Reativar ${loja.nome_loja}?`,
      texto: 'As ofertas ativas da loja voltam a aparecer para os clientes.',
      botao: 'Reativar loja'
    });
    if (obs === null) return;
    await executar(() => rpc('admin_suspender_loja', { p_loja: id, p_suspender: false, p_motivo: obs }), 'Loja reativada.');
  }

  if (acao === 'ver-ofertas') {
    $('#filtroLojaOferta').value = id;
    $('#filtroSituacaoOferta').value = 'todas';
    $('#buscaOfertas').value = '';
    mostrarAba('ofertas');
  }

  if (acao === 'bloquear-oferta' && oferta) {
    const motivo = await confirmar({
      titulo: `Bloquear "${oferta.titulo}"?`,
      texto: 'A oferta some do site e do aplicativo. O lojista vê o motivo e não consegue desbloquear.',
      botao: 'Bloquear oferta', perigo: true, motivo: 'obrigatorio'
    });
    if (motivo === null) return;
    await executar(() => rpc('admin_bloquear_promocao', { p_promocao: id, p_bloquear: true, p_motivo: motivo }), 'Oferta bloqueada.');
  }

  if (acao === 'liberar-oferta' && oferta) {
    const obs = await confirmar({
      titulo: `Liberar "${oferta.titulo}"?`,
      texto: 'A oferta volta a aparecer, se estiver ativa e dentro da validade.',
      botao: 'Liberar oferta'
    });
    if (obs === null) return;
    await executar(() => rpc('admin_bloquear_promocao', { p_promocao: id, p_bloquear: false, p_motivo: obs }), 'Oferta liberada.');
  }

  if (acao === 'excluir-oferta') {
    const titulo = oferta?.titulo || estado.denuncias.find((d) => d.promocao_id === id)?.titulo || 'esta oferta';
    const motivo = await confirmar({
      titulo: `Excluir "${titulo}"?`,
      texto: 'A oferta e a foto são apagadas de vez. Isso não pode ser desfeito.',
      botao: 'Excluir de vez', perigo: true, motivo: 'obrigatorio'
    });
    if (motivo === null) return;
    await executar(async () => {
      const foto = await rpc('admin_excluir_promocao', { p_promocao: id, p_motivo: motivo });
      await apagarFoto(foto);
    }, 'Oferta excluída.');
  }

  if (acao === 'descartar') {
    const obs = await confirmar({
      titulo: 'Descartar as denúncias?',
      texto: 'As denúncias são arquivadas e a oferta é liberada (volta a aparecer, se o lojista não a pausou).',
      botao: 'Descartar e liberar'
    });
    if (obs === null) return;
    await executar(() => rpc('admin_resolver_denuncias', { p_promocao: id, p_decisao: 'descartada', p_motivo: obs }), 'Denúncias descartadas.');
  }

  if (acao === 'aceitar') {
    const motivo = await confirmar({
      titulo: 'Aceitar as denúncias?',
      texto: 'A oferta fica bloqueada. O lojista vê o motivo e pode corrigir a oferta ou excluí-la.',
      botao: 'Aceitar e bloquear', perigo: true, motivo: 'obrigatorio'
    });
    if (motivo === null) return;
    await executar(() => rpc('admin_resolver_denuncias', { p_promocao: id, p_decisao: 'procedente', p_motivo: motivo }), 'Denúncia aceita e oferta bloqueada.');
  }
}

/* LOGIN */

async function verificarAcesso() {
  const { data } = await supabaseClient.auth.getSession();
  const usuario = data.session?.user;

  if (!usuario) {
    mostrarTela('tela-login');
    return;
  }

  try {
    const ehAdmin = await rpc('is_admin');
    if (!ehAdmin) {
      $('#emailNegado').textContent = usuario.email || '';
      mostrarTela('tela-negado');
      return;
    }
    mostrarTela('area-admin');
    mostrarAba(estado.aba);
    await carregarTudo();
  } catch (erro) {
    console.error('Erro ao verificar acesso:', erro);
    aviso(mensagemErro(erro));
    mostrarTela('tela-login');
  }
}

async function entrar(evento) {
  evento.preventDefault();
  const botao = evento.submitter || $('#formLoginAdmin button[type="submit"]');
  botao.disabled = true;
  try {
    const { error } = await supabaseClient.auth.signInWithPassword({
      email: $('#emailAdmin').value.trim(),
      password: $('#senhaAdmin').value
    });
    if (error) throw error;
    $('#formLoginAdmin').reset();
    await verificarAcesso();
  } catch (erro) {
    console.error('Erro no login do admin:', erro);
    aviso('Não foi possível entrar. Confira o e-mail e a senha.');
  } finally {
    botao.disabled = false;
  }
}

async function sair() {
  await supabaseClient.auth.signOut();
  estado.painel = null;
  mostrarTela('tela-login');
}

/* EVENTOS */

function eventos() {
  $('#formLoginAdmin').addEventListener('submit', entrar);

  $$('.nav-btn[data-aba]').forEach((b) => b.addEventListener('click', () => mostrarAba(b.dataset.aba)));

  document.addEventListener('click', (evento) => {
    const atalho = evento.target.closest('[data-ir]');
    if (atalho) { mostrarAba(atalho.dataset.ir); return; }

    const botao = evento.target.closest('[data-acao]');
    if (!botao || botao.closest('#modal')) return;

    if (botao.dataset.acao === 'sair') { sair(); return; }
    if (botao.dataset.acao === 'atualizar') { carregarTudo().then(() => aviso('Dados atualizados.')); return; }
    tratarAcao(botao);
  });

  $$('[data-filtro-denuncia]').forEach((b) => b.addEventListener('click', () => {
    estado.filtroDenuncia = b.dataset.filtroDenuncia;
    $$('[data-filtro-denuncia]').forEach((x) => x.classList.toggle('ativo', x === b));
    renderDenuncias();
  }));

  $$('[data-filtro-loja]').forEach((b) => b.addEventListener('click', () => {
    estado.filtroLoja = b.dataset.filtroLoja;
    $$('[data-filtro-loja]').forEach((x) => x.classList.toggle('ativo', x === b));
    renderLojas();
  }));

  $('#periodoAdmin').addEventListener('change', async (evento) => {
    estado.diasMetricas = Number(evento.target.value) || 30;
    try {
      estado.metricas = await rpc('admin_metricas', { p_dias: estado.diasMetricas });
    } catch (erro) {
      aviso(mensagemErro(erro));
    }
    renderEngajamento();
  });

  const mostrarDica = (evento) => {
    const coluna = evento.target.closest?.('.grafico-coluna');
    if (coluna && $('#graficoDica')) $('#graficoDica').textContent = coluna.dataset.dica;
  };
  document.addEventListener('mouseover', mostrarDica);
  document.addEventListener('focusin', mostrarDica);
  document.addEventListener('click', mostrarDica);

  $('#buscaLojas').addEventListener('input', renderLojas);
  $('#buscaOfertas').addEventListener('input', renderOfertas);
  $('#filtroLojaOferta').addEventListener('change', renderOfertas);
  $('#filtroSituacaoOferta').addEventListener('change', renderOfertas);
}

document.addEventListener('DOMContentLoaded', () => {
  if (typeof supabaseClient === 'undefined') {
    $('#tela-carregando').innerHTML = '<p class="texto-suave">Não foi possível carregar a conexão com o banco de dados.</p>';
    return;
  }
  eventos();
  verificarAcesso();
});
