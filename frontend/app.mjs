import { esc, icon, routes, kinds, statuses, busyStages, sources, aiSources, stamp, duration, pct, action,
  pill, kindPill, blank, head, cardHead, jump, field, selector, articles, excerpts, graphRoot, graphMarkup,
  graphLegend, revisionChanged } from './ui.mjs';
import { deliveryLog, impactCandidates, deadlineExampleIndex, impactPage, notificationsPage } from './impact.mjs';
import { mountAssistant } from './assistant.mjs';

const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const state = {
  settings: {}, wizard: {}, step: 0, spaces: [], check: '', scenarios: [], scenario: 'deadline', graph: '',
  overview: { documents: [], edges: [], findings: [], audits: [] }, job: null, document: null, finding: null, evaluation: null,
  impactSource: null, draft: null, mail: null, evaluationTrack: 'local',
  filters: { query: '', kind: '', status: 'active', severity: '', category: '', owner: '', date: '' }, busy: false
};
const entries = Object.entries;
const pathFor = (page, id) => '#/' + page + (id ? '/' + encodeURIComponent(id) : '');
let csrf;
let route = 'overview';
let itemId = '';
let navigation = 0;
let navigationPending = false;
let camera = { x: 0, y: 0, zoom: 1 };
let stepData = { size: 48, seed: 42, seedDemo: true };
let lastJob = '';
let pollTimer;
const noCache = { cache: 'no-store' };
const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 });
const plurals = new Intl.PluralRules('ru');
const counted = (number, words) => `${number} ${words[plurals.select(number)] ?? words.many}`;

const post = data => ({ method: 'POST', headers: {
  'Content-Type': 'application/json', 'X-Guardian-Token': csrf }, body: JSON.stringify(data) });

async function api(url, data) {
  const options = data === undefined ? noCache : post(data);
  const response = await fetch('/api' + url, options);
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'Запрос не выполнен.');
  return json;
}

async function askAgent(data, onProgress) {
  const response = await fetch('/api/assistant', post({ ...data, stream: true }));
  if (!response.ok) throw new Error((await response.json()).error || 'Агент недоступен.');
  if (!response.headers.get('content-type')?.startsWith('application/x-ndjson')) return response.json();
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const row = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (row.error) throw new Error(row.error);
      if (row.result) return row.result;
      if (row.progress) onProgress(row.progress);
    }
  }
  throw new Error('Соединение с агентом прервалось. Повторите вопрос.');
}

function toast(text, error = false) {
  const alert = error && dialog.open ? dialog.querySelector('[data-dialog-alert]') : null;
  if (alert) {
    alert.hidden = false;
    alert.textContent = text;
    return;
  }
  const note = document.createElement('div');
  note.className = 'toast' + (error ? ' error' : '');
  note.textContent = text;
  document.querySelector('#toasts').append(note);
  setTimeout(() => note.remove(), error ? 8500 : 4200);
}

const selectedScenario = () => state.scenarios.find(scenario => scenario.id === state.scenario);
const local = () => state.settings.provider === 'local';
const ready = () => state.overview.documents.length > 0;
const problem = row => ['CONFLICT', 'OUTDATED'].includes(row.kind);
const open = row => !['APPLIED', 'RESOLVED', 'REJECTED', 'WITHDRAWN'].includes(row.status);
const activeNorm = () => state.overview.documents.find(doc => doc.title === selectedScenario()?.title)?.id;
const sourceLink = (url, label) => {
  if (typeof url !== 'string' || !/^(?:#\/documents\/[\w-]+|https?:\/\/)/i.test(url)) return '';
  return `<a class="button sm" href="${esc(url)}" ${url.startsWith('#') ? '' : 'target="_blank" rel="noopener noreferrer"'}>${icon('external', 14)}${esc(label)}</a>`;
};
const navLink = page => `<a href="#/${page}" ${page === route ? 'aria-current="page"' : ''}>
  ${icon(routes[page][1], 17)}${routes[page][0]}${page === 'findings' && state.overview.open ? '<small aria-hidden="true">' + state.overview.open + '</small>' : ''}</a>`;
const primaryNavigation = ['overview','documents','findings','graph','impact'];
const workNavigation = ['agent','history','evaluation','demo','notifications','settings'];
const navigationOrder = [...primaryNavigation, ...workNavigation];

function shell(content) {
  const settings = state.settings;
  const theme = document.documentElement.dataset.theme;
  const spaceLabel = settings.spaceLabel || settings.space;
  return `<div class="layout"><aside class="sidebar" id="nav-sidebar"><div class="sidebar-links">
    <span class="nav-selection" aria-hidden="true"></span>
    <a class="brand" href="#/overview"><span class="brand-mark">${icon('shield', 22)}</span><span><strong>Regulation Guardian</strong><small>Контроль документации</small></span></a>
    <div class="nav-caption">Рабочее пространство</div>
    <nav class="nav" aria-label="Документы">${primaryNavigation.map(navLink).join('')}</nav>
    <div class="nav-caption">Аудит и демонстрация</div>
    <nav class="nav" aria-label="Аудит и демонстрация">${workNavigation.map(navLink).join('')}</nav>
    </div><a class="source-side" href="#/settings">${icon('database', 17)}<div><strong>${esc(sources[settings.provider] || 'Источник документов')}</strong><span>${esc(spaceLabel || 'Настройка подключения')}</span></div>${icon('chevron', 12)}</a>
    </aside><div class="main"><header class="topbar"><div class="crumbs">
    <button class="theme-button menu-toggle" data-action="menu" aria-label="Меню" aria-controls="nav-sidebar" aria-expanded="false">${icon('menu', 17)}</button>
    <span class="top-label">Рабочая область</span>${icon('chevron', 12)}<strong>${esc(routes[route][0])}</strong>
    </div><div class="top-actions"><span class="workspace-pill"><i class="dot ${state.overview.synced ? 'green' : ''}"></i>${esc(spaceLabel || 'BSR-DEMO')}</span>
    <button class="theme-button" data-action="theme" aria-label="Переключить тему" title="Переключить тему">${icon(theme === 'dark' ? 'sun' : 'moon', 17)}</button></div></header>
    <main class="content" id="content"><div class="route-surface" data-section="${esc(route)}">${content}</div><footer class="foot"><span>Regulation Guardian</span>
    <span>${esc(sources[settings.provider] || '')} · ${esc(aiSources[settings.aiProvider] || '')}</span></footer></main></div></div>`;
}

function metric(title, value, note, glyph, color = '') {
  return `<div class="kpi"><div class="kpi-top">${esc(title)}<span class="tile-icon ${color}">${icon(glyph, 16)}</span></div>
    <strong class="${color}">${esc(value)}</strong><small>${esc(note)}</small></div>`;
}

function progressBanner(job) {
  if (job?.status !== 'running') return '';
  const percent = Math.max(2, Math.floor((job.stage + (job.total ? job.processed / job.total : 0)) * 100 / 8));
  return `<div class="card progress-panel" role="status"><div class="progress-line"><strong>${esc(job.stageName)}</strong>
    <small class="muted">${job.processed} / ${job.total}</small></div><progress max="100" value="${percent}"></progress></div>`;
}

function overviewPage() {
  const info = state.overview;
  const root = graphRoot(info, state.graph);
  const change = info.audits.flatMap(job => job.changes).find(row => row.normative && revisionChanged(row));
  const priority = { Критическая: 0, Высокая: 1, Средняя: 2, Низкая: 3 };
  const attention = info.findings.filter(row => problem(row) && open(row))
    .sort((a, b) => (priority[a.severity] ?? 4) - (priority[b.severity] ?? 4)).slice(0, 3);
  const subtitle = [sources[info.source], state.settings.spaceLabel || state.settings.space].filter(Boolean).join(' · ');
  return head('Состояние документации', subtitle, action('Синхронизация', 'sync', 'refresh') + action('Запустить аудит', 'audit', 'spark', 'primary')) +
    `<div data-progress>${progressBanner(state.job)}</div>
    <section class="overview-attention" aria-label="Требуют внимания">
    ${cardHead('Требуют внимания', '', jump('Все расхождения', '#/findings'))}
    ${attention.length ? `<ul class="attention-list">${attention.map(row => `<li>
      <a href="${pathFor('findings',row.id)}"><span class="attention-type">${kindPill(row.kind)}<span class="attention-arrow">${icon('arrow', 19)}</span></span>
      <strong>${esc(row.docTitle)}</strong>
      ${row.quote ? `<q>${esc(row.quote)}</q>` : ''}
      <small><span>${icon('link', 13)}</span>${esc(row.sourceTitle)}</small></a>
    </li>`).join('')}</ul>` : `<div class="card">${blank(info.lastAudit ? 'Открытых расхождений нет' : 'Ожидается первый аудит',
      info.lastAudit ? 'Следующие находки появятся после проверки документов.' : 'Запустите аудит, чтобы сравнить связанные документы.')}</div>`}
    </section>
    <section class="kpis overview-metrics" aria-label="Показатели документации">
    ${metric('Документы', info.docs ?? 0, counted(info.norms ?? 0,
      { one: 'нормативный источник', few: 'нормативных источника', many: 'нормативных источников' }), 'layer', 'blue')}
    ${metric('Расхождения', info.open ?? 0, 'Открытые противоречия и устаревшие пункты', 'alert', 'red')}
    ${metric('Исправлено', info.resolved ?? 0, 'Подтверждено повторной проверкой', 'shield', 'green')}
    ${metric('Согласованность', info.score != null ? info.score + '%' : '—', counted(info.exceptions ?? 0,
      { one: 'допустимое исключение', few: 'допустимых исключения', many: 'допустимых исключений' }), 'activity', 'blue')}
    </section><div class="overview-grid"><section class="card overview-map">
    ${cardHead('Карта влияния изменений', root?.title, jump('Открыть карту', '#/graph'))}
    ${graphMarkup(info, root?.id, true)}${graphLegend()}</section>
    <div class="stack"><section class="card monitor-panel">
    ${cardHead('Мониторинг', '', jump('История', '#/history'))}
    <dl><div><dt>Режим</dt><dd><i class="dot ${state.settings.monitor ? 'green' : ''}"></i>
    ${state.settings.monitor ? state.settings.provider === 'cloud' && state.settings.watchCloud ? 'Cloud · каждые 5 с' : `Каждые ${esc(state.settings.minutes)} мин` : 'Выключен'}</dd></div>
    <div><dt>Последний аудит</dt><dd>${info.lastAudit ? esc(stamp(info.lastAudit.created)) : 'Ещё не запускался'}</dd></div></dl>
    </section><section class="card monitor-panel">
    ${cardHead('Последнее изменение', '', jump('Открыть демо', '#/demo'))}
    <div class="change-summary">${change ? `<a href="${pathFor('documents',change.id)}">${esc(change.title)}</a>
      <small>Редакция ${esc(change.before)} → ${esc(change.after)}</small>` : '<p class="muted">Изменений регламентов пока нет.</p>'}
    </div><div class="monitor-actions">${action('Сгенерировать демодокументы','seed','layer','sm')}</div></section></div></div>`;
}

function documentPage() {
  const docs = state.overview.documents;
  const current = state.document;
  const parentById = new Map(docs.map(page => [page.id, page.parent]));
  const openPath = new Set();
  for (let id = itemId; id && !openPath.has(id); id = parentById.get(id)) openPath.add(id);
  const tree = (page, trail) => {
    const target = `<a href="${pathFor('documents', page.id)}" class="tree-link ${page.id === itemId ? 'active' : ''}">${icon(page.kind === 'Раздел' ? 'folder' : 'file', 14)}${esc(page.title)}</a>`;
    const children = docs.filter(row => row.parent === page.id && !trail.includes(row.id));
    if (!children.length) return `<li>${target}</li>`;
    return `<li><details ${openPath.has(page.id) || docs.length < 20 ? 'open' : ''}><summary>${icon('down', 12)}${target}</summary>
      <ul>${children.map(child => tree(child, [...trail, page.id])).join('')}</ul></details></li>`;
  };
  const forest = docs.filter(page => !docs.some(row => row.id === page.parent));
  const related = current ? state.overview.edges.filter(edge => edge.sourceId === current.id || edge.docId === current.id)
    .map(edge => ({ edge, page: docs.find(row => row.id === (edge.sourceId === current.id ? edge.docId : edge.sourceId)) })).filter(row => row.page) : [];
  return head('Документы', sources[state.settings.provider], action('Синхронизация', 'sync', 'refresh') +
    (local() ? action('Новая страница', 'new-page', 'plus', 'primary') : '')) +
    `<div data-progress>${progressBanner(state.job)}</div><div class="document-grid">
    <section class="card">${cardHead(state.settings.spaceLabel || state.settings.space, docs.length + ' страниц')}
    ${docs.length ? `<div class="tree"><ul>${(forest.length ? forest : docs).map(page => tree(page, [])).join('')}</ul></div>` :
      blank('Индекс пуст', 'Синхронизируйте источник или подготовьте демонстрационную базу.', action('Подготовить базу','seed','layer','sm'))}</section>
    <div class="stack"><section class="card">${current ? cardHead(current.title, `Редакция ${current.version} · ${stamp(current.updated)}`, current.normative ? pill('Нормативный источник', 'blue') : pill(current.kind)) +
      `<div class="card-body"><div class="document-meta"><span>${esc(current.owner || 'Владелец не указан')}</span>
       <span>${current.effective ? 'Действует с ' + esc(current.effective) : ''}</span></div><article class="document">${articles(current.text)}</article>
       <div class="actions">${local() || state.settings.write ? action('Редактировать', 'edit-page', 'edit', 'sm') : ''}
       ${current.normative ? jump('Предпросмотр последствий', pathFor('impact',current.id)) : ''}
       ${action('История версий', 'page-history', 'clock', 'sm')}${action(current.normative ? 'Снять статус источника' : 'Назначить источником','normative','shield','sm')}
       ${local() ? '' : sourceLink(current.url, 'Открыть в Confluence')}</div></div>` :
      blank('Выберите страницу', 'Дерево слева открывает документ, его метаданные и историю редакций.')}</section>
    ${related.length ? `<section class="card">${cardHead('Связанные страницы')}<ul class="link-list">${related.map(({edge,page}) => `<li><div>
      <a href="${pathFor('documents',page.id)}"><strong>${esc(page.title)}</strong></a><small>${esc(edge.basis.join(' · '))}</small></div>${kindPill(edge.kind)}</li>`).join('')}</ul></section>` : ''}
    </div></div>`;
}

function filteredFindings() {
  const f = state.filters;
  return state.overview.findings.filter(row => {
    const query = f.query.trim().toLowerCase();
    return (!query || [row.docTitle, row.sourceTitle, row.quote].some(s => s.toLowerCase().includes(query))) &&
      (!f.kind || row.kind === f.kind) && (!f.category || row.category === f.category) &&
      (!f.severity || row.severity === f.severity) && (!f.owner || row.owner === f.owner) && (!f.date || row.created.startsWith(f.date)) &&
      (!f.status || (f.status === 'active' ? open(row) : f.status === row.status));
  });
}

function findingsTable(rows) {
  if (!rows.length) return blank('Расхождений в этой выборке нет', 'Измените фильтры или запустите аудит.');
  return `<div class="table-wrap"><table><thead><tr><th>Связанный документ</th><th>Категория</th><th>Критичность</th><th>Решение</th><th>Обнаружено</th></tr></thead>
    <tbody>${rows.map(row => `<tr><td><a class="finding-link" href="${pathFor('findings',row.id)}">${esc(row.docTitle)}</a><br><small class="muted">${esc(row.owner || row.sourceTitle)}</small></td>
    <td>${kindPill(row.kind)}<br><small class="muted">${esc(row.category)}</small></td><td>${esc(row.severity)}</td>
    <td>${pill(statuses[row.status] || row.status, row.status === 'RESOLVED' || row.status === 'CONFIRMED' ? 'green' : 'gray')}</td>
    <td>${esc(stamp(row.created))}</td></tr>`).join('')}</tbody></table></div>`;
}

function findingDetail(row) {
  const withdrawn = row.status === 'WITHDRAWN';
  const [lhs, rhs] = problem(row) && !withdrawn ? excerpts(row.sourceQuote, row.quote) :
    [esc(row.sourceQuote), esc(row.quote)];
  const norm = (title, quote, version, date, effective, clause, url, tag) => `<section class="card">${cardHead(title, '', pill(tag, tag.startsWith('Норм') ? 'blue' : 'gray'))}
    <div class="card-body"><div class="document-meta"><span>Редакция ${esc(version)}</span><span>${esc(stamp(date))}</span>
    ${effective ? `<span>Действует с ${esc(effective)}</span>` : ''}${clause ? `<span>Пункт ${esc(clause)}</span>` : ''}</div>
    <blockquote>${quote}</blockquote><div class="form-actions">${sourceLink(url, 'Открыть источник')}</div></div></section>`;
  const available = !['APPLIED','RESOLVED','WITHDRAWN'].includes(row.status);
  return head('Сравнение документов', row.category, jump('К списку', '#/findings')) +
    `<div class="actions comparison-labels">${withdrawn ? '' : kindPill(row.kind)}${pill(statuses[row.status] || row.status)}
    ${row.verified ? pill('Текст цитат сверен', 'green') : ''}</div>
    <div class="two-column comparison">
    ${norm(row.sourceTitle, lhs, row.sourceVersion, row.sourceUpdated, row.sourceEffective, row.sourceClause, row.sourceUrl, 'Нормативный источник')}
    ${norm(row.docTitle, rhs, row.docVersion, row.docUpdated, row.docEffective, row.clause, row.docUrl, 'Связанный документ')}</div>
    <div class="stack detail-stack"><section class="card">${cardHead('Вывод анализа', row.scope)}
    <div class="card-body"><p>${esc(row.reviewReason || row.reason)}</p>
    ${withdrawn ? '' : `<p class="muted">${esc(row.uncertainty)} · ${esc(row.owner || 'Ответственный не указан')}</p>`}</div></section>
    ${problem(row) && !withdrawn ? `<section class="card">${cardHead('Предлагаемая правка')}
    <div class="card-body"><div class="document">${esc(row.replacement || 'Укажите точечную замену в редакторе.')}</div>
    <div class="actions">${available ? action('Редактировать', 'edit-finding', 'edit') +
      (row.replacement ? action('Предпросмотр', 'preview', 'file') : '') +
      (row.replacement && row.status !== 'APPROVED' ? action('Принять', 'accept', 'check', 'primary') : '') +
      (row.status === 'APPROVED' ? action(local() ? 'Применить в Local Demo Wiki' : 'Применить в Confluence', 'apply', 'check', 'primary') : '') : ''}
    ${row.applyId ? action('Отменить исправление', 'rollback', 'refresh', 'danger') : ''}
    ${row.status === 'APPLIED' ? action('Повторная проверка', 'recheck', 'spark', 'primary') : ''}</div></div></section>` : ''}
    ${available ? `<div class="actions">${row.kind === 'EXCEPTION' && row.status !== 'CONFIRMED' ? action('Подтвердить исключение', 'confirm', 'shield', 'primary') : ''}
    ${row.status !== 'REJECTED' ? action('Отклонить', 'reject', 'close', 'danger') : ''}
    ${row.status !== 'DEFERRED' ? action('Отложить', 'defer', 'clock') : ''}</div>` : ''}</div>`;
}

function findingsPage() {
  if (itemId) return state.finding ? findingDetail(state.finding) : blank('Расхождение недоступно', 'Откройте список расхождений.', jump('К списку','#/findings'));
  const f = state.filters;
  const distinct = key => [...new Set(state.overview.findings.map(row => row[key]).filter(Boolean))].sort().map(v => [v,v]);
  return head('Расхождения', 'Сопоставьте цитаты и согласуйте точечные правки.', action('Запустить аудит','audit','spark','primary')) +
    `<div data-progress>${progressBanner(state.job)}</div><section class="card"><form class="filters" id="finding-filters">
    ${field('Поиск', 'query', f.query, 'search', 'placeholder="Документ или цитата"')}
    ${selector('Решение','status',[['','Все'],['active','Активные'],...entries(statuses)],f.status)}
    ${selector('Класс','kind',[['','Все'],...entries(kinds).filter(([id]) => id).map(([id,k]) => [id,k[0]])],f.kind)}
    ${selector('Критичность','severity',[['','Все'],...distinct('severity')],f.severity)}
    ${selector('Категория','category',[['','Все'],...distinct('category')],f.category)}
    ${selector('Владелец','owner',[['','Все'],...distinct('owner')],f.owner)}
    ${field('Дата','date',f.date,'date')}
    </form><div id="findings-table">${findingsTable(filteredFindings())}</div></section>`;
}

function graphPage() {
  const info = state.overview;
  const norms = info.documents.filter(doc => doc.normative);
  const selected = graphRoot(info,state.graph)?.id;
  const related = info.edges.filter(edge => edge.sourceId === selected).map(edge => ({ ...edge, node: info.documents.find(doc => doc.id === edge.docId) })).filter(row => row.node);
  return head('Карта связей', 'Нормативные источники и документы, на которые они влияют.', action('Запустить аудит','audit','spark','primary')) +
    `<div data-progress>${progressBanner(state.job)}</div><div class="stack"><section class="card">
    ${cardHead('Граф зависимостей', related.length + ' связей', norms.length ? selector('Нормативный источник', 'graph', norms.map(row => [row.id,row.title]), selected) : '')}
    ${graphMarkup(info, selected)}${graphLegend()}</section>
    ${related.length ? `<section class="card">${cardHead('Основания связей')}<ul class="link-list">${related.map(edge => `<li><div><a href="${pathFor('documents',edge.docId)}"><strong>${esc(edge.node.title)}</strong></a>
    <small>${esc(edge.basis.join(' · '))}</small></div>${kindPill(edge.kind)}</li>`).join('')}</ul></section>` : ''}</div>`;
}

function agentDetails(job) {
  const success = job?.status === 'done';
  const visited = job?.operation === 'sync' && success ? 2 : job?.stage ?? -1;
  return `<div class="two-column"><section class="card">${cardHead('Этапы работы', job?.sourceTitle || job?.initiator || 'Ожидание запуска')}
    <ol class="step-list">${busyStages.map((label,index) => {
    const passed = index < visited || success && job.operation !== 'sync';
    const active = job?.status === 'running' && visited === index;
    return `<li class="${passed ? 'passed' : active ? 'active' : ''}"><span class="step-indicator">${passed ? icon('check', 13) : index + 1}</span>${label}</li>`;
  }).join('')}</ol></section><section class="card">${cardHead('Выполнение', job ? stamp(job.created) : '')}
    <div class="card-body stack">${progressBanner(job)}${job?.error ? `<p class="notice error">${esc(job.error)}</p>` : ''}
      <div class="mini-metrics"><div><strong>${job?.indexed ?? '—'}</strong>Страниц</div><div><strong>${job?.pairs ?? '—'}</strong>Пар проверено</div>
      <div><strong>${esc(duration(job?.durationMs))}</strong>Длительность</div><div><strong>${job?.llmCalls ?? '—'}</strong>Вызовов API модели</div>
      <div><strong>${job?.tokens ?? '—'}</strong>Токенов по API</div><div><strong>${job?.reused ?? '—'}</strong>Из кеша</div></div>
      ${job?.aiProvider ? `<p class="notice">Режим этого прогона — ${esc(aiSources[job.aiProvider] || job.aiProvider)}${job.model ? ' · ' + esc(job.model) : ''}</p>` : ''}
    ${success ? jump('История аудитов', '#/history') : ''}</div></section></div>`;
}

function agentPage() {
  return head('Центр агента', aiSources[state.settings.aiProvider], action('Синхронизация','sync','refresh') + action('Запустить аудит','audit','spark','primary')) +
    (state.settings.monitor ? `<p class="notice">${state.settings.provider === 'cloud' && state.settings.watchCloud
      ? 'Мониторинг Cloud включён. При доступном источнике версии проверяются каждые 5 секунд. На новую редакцию приходит сообщение в чат.'
      : `Мониторинг включён. Интервал проверки источника — ${esc(state.settings.minutes)} мин.`}</p>` : '') +
    `<div id="agent-state">${agentDetails(state.job)}</div>`;
}

function historyPage() {
  const audits = state.overview.audits;
  return head('История аудитов', 'Сохранённые запуски, версии документов и проверенные цитаты.') +
    `<section class="card">${audits.length ? `<div class="table-wrap"><table><thead><tr><th>Запуск</th><th>Инициатор</th><th>Документы</th>
      <th>Изменения</th><th>Расхождения</th><th>Исправлено</th><th>Время</th><th>Отчёт</th></tr></thead><tbody>${audits.map(job =>
      `<tr><td><strong>${esc(stamp(job.created))}</strong><br><small class="muted">${job.operation === 'sync' ? 'Синхронизация' : 'Аудит'}</small></td>
      <td>${esc(job.initiator)}</td><td>${job.indexed ?? job.total}</td><td>${job.changes.length}</td><td>${job.results.filter(problem).length}</td>
      <td>${job.resolved?.length ?? 0}</td><td>${esc(duration(job.durationMs))}</td><td><div class="actions">
      ${job.status === 'failed' ? pill('Ошибка','red') : ''}${action('Открыть', 'audit-detail', 'file','sm',`data-id="${esc(job.id)}"`)}
      ${['csv','json','html'].map(format => `<a class="button sm" href="/api/audits/${esc(job.id)}/${format}" ${format === 'html' ? 'target="_blank" rel="noopener"' : 'download'}>${format === 'html' ? 'HTML / PDF' : format.toUpperCase()}</a>`).join('')}</div></td></tr>`).join('')}</tbody></table></div>` :
      blank('Запусков пока нет', 'Результаты сохраняются после завершения аудита.', action('Запустить аудит','audit','spark','primary'))}</section>`;
}

function evalResult(result) {
  if (!result) return blank('Оценка ещё не запускалась', 'Набор включает 36 независимых кейсов с заранее размеченными ответами.');
  if (result.status === 'running') {
    const model = result.model || aiSources[result.mode] || result.mode;
    return `<div class="notice" role="status"><div class="progress-line"><strong>${esc(model)}</strong>
      <small>Проверено ${esc(result.processed ?? 0)} / ${esc(result.total)} · ${esc(duration(result.durationMs))}</small></div>
      <progress aria-label="Прогресс оценки" max="${esc(result.total)}" value="${esc(result.processed ?? 0)}"></progress></div>`;
  }
  if (result.status === 'failed') return `<p class="notice error">${esc(result.error)}</p>`;
  return `<div class="mini-metrics">
    ${[['Precision',pct(result.precision)],['Recall',pct(result.recall)],['F1-score',pct(result.f1)],
      ['Полнота исключений',pct(result.exceptionAccuracy)],['Цитаты из источника',result.citationPairs == null ? '—' : pct(result.citationAccuracy)],
      ['Среднее время',duration(result.meanMs)],
      ['Отмечено системой',result.found],['Пропущено',result.missed],['Ложные срабатывания',result.falsePositive],
      ['Вызовы модели',result.calls],['Токены по API',result.tokens],['Совпали все метки',result.cases.filter(row => row.correct).length + ' / ' + result.cases.length]]
      .map(([label,value]) => `<div><strong>${esc(value)}</strong>${esc(label)}</div>`).join('')}</div>
    <p class="notice evaluation-note">${esc(aiSources[result.mode] || result.mode)}${result.model ? ' · ' + esc(result.model) : ''} · ${esc(stamp(result.created))}</p>
    <details class="evaluation-note"><summary>Как считаются метрики</summary>
    <p>Precision — доля подтверждённых среди отмеченных расхождений. Recall — доля найденных среди расхождений из разметки. F1 — их гармоническое среднее.</p>
    <p>Для этих трёх метрик противоречия и устаревшие пункты входят в одну группу. «Совпали все метки» проверяет каждый класс отдельно. Доля цитат проверяет наличие обоих фрагментов в документах.</p>
    </details>
    <div class="table-wrap"><table><thead><tr><th>Кейс</th><th>Ожидалось</th><th>Найдено</th><th>Время</th></tr></thead>
    <tbody>${result.cases.map(row => `<tr><td>${esc(row.title)}</td><td>${esc(row.expected.map(kind => kinds[kind][0]).join(', ') || 'Нет требований')}</td>
    <td>${row.correct ? icon('check', 13) : ''} ${esc(row.observed.map(kind => kinds[kind][0]).join(', ') || 'Пусто')}</td>
    <td>${esc(duration(row.durationMs))}</td></tr>`).join('')}</tbody></table></div>`;
}

function evaluationPage() {
  const tracks = state.settings.aiProvider === 'local' ? '' : `<nav class="actions" id="eval-tracks" aria-label="Результаты по режимам">
    ${[['local', 'Локальные правила'], ['model', 'Модель']].map(([track, label]) =>
      `<a class="button sm" href="${pathFor('evaluation',track)}" ${state.evaluationTrack === track ? 'aria-current="page"' : ''}>${label}</a>`).join('')}
  </nav>`;
  return head('Оценка качества', 'Фактические измерения на независимых кейсах и сценарный расчёт пользы.',
    action('Проверить локальные правила', 'evaluate-local', 'terminal', 'primary') +
    (state.settings.aiProvider !== 'local' ? action('Проверить модель', 'evaluate', 'spark') : '')) +
    `<div class="two-column"><section class="card">${cardHead('Результаты тестирования')}
    <div class="card-body">${tracks}<div id="eval-result">${evalResult(state.evaluation)}</div></div></section>
    <section class="card">${cardHead('Потенциальный бизнес-эффект', 'Оценка на месяц по вашим вводным')}
    <div class="card-body"><form id="effect" class="form-grid">
      ${field('Документов на проверку','documents',state.overview.docs || 48,'number','min="0" step="1"')}
      ${field('Ручная проверка, мин / документ','manual',6,'number','min="0" step="0.1"')}
      ${field('Изменений регламентов / месяц','updates',4,'number','min="0" step="1"')}
      ${field('Работа агента, мин / аудит','agent',3,'number','min="0" step="0.1"')}
      ${field('Проверка человеком, мин / аудит','review',30,'number','min="0" step="0.1"')}
      ${field('Стоимость часа, ₽','cost',1500,'number','min="0" step="1"')}
    </form><div class="mini-metrics evaluation-note" id="effect-output"></div>
    <details class="evaluation-note"><summary>Формулы расчёта на месяц</summary>
    <p>Вручную — документы × минуты на документ × изменения в месяц ÷ 60. С агентом — (минуты агента + минуты проверки человеком) × изменения в месяц ÷ 60.</p>
    <p>Разница даёт экономию или дополнительные часы. Стоимость — эти часы × ставка. Расчёт использует ваши вводные.</p></details></div></section></div>`;
}

function demoPage() {
  const scenario = selectedScenario();
  const id = activeNorm();
  const info = state.overview;
  const initial = info.audits.some(job => job.operation === 'audit' && job.status === 'done' &&
    (!job.sourceId || job.sourceId === id) && job.documentIds.includes(id));
  const changed = info.audits.some(job => job.changes.some(change => change.id === id && revisionChanged(change)));
  const rows = info.findings.filter(row => row.sourceId === id);
  const active = rows.find(row => problem(row) && open(row));
  const applied = rows.find(row => row.status === 'APPLIED');
  const verified = rows.find(row => row.status === 'RESOLVED' && row.verifiedResolution && row.applyId);
  const alreadyChanged = changed || state.changedId === state.scenario;
  const gates = [
    ['Подготовьте демостенд', Boolean(id), action('Подготовить демостенд','prepare-demo','layer','sm')],
    ['Запустите проверку регламента', initial, id ? action(initial ? 'Повторить аудит регламента' : 'Первичный аудит','audit-selected','spark','sm') : ''],
    ['Измените регламент', alreadyChanged, initial && !alreadyChanged ? action('Изменить регламент','demo-change','edit','sm primary') +
      ' ' + jump('Сначала посмотреть последствия', pathFor('impact',id)) : ''],
    ['Сравните доказательства и примените правку', Boolean(applied || verified), active ? jump('Открыть расхождение', pathFor('findings',active.id)) : alreadyChanged && !changed ? action('Обнаружить изменение','audit-selected','spark','sm') : ''],
    ['Проверьте результат', Boolean(verified), applied ? action('Повторная проверка','recheck','refresh','sm primary') : ''],
    ['Откройте итоговый отчёт', false, info.lastAudit ? `<a class="button sm" target="_blank" rel="noopener" href="/api/audits/${esc(info.lastAudit.id)}/html">${icon('file',14)}Открыть отчёт</a>` : '']
  ];
  const next = gates.findIndex(([, done, control]) => !done && control);
  return head('Демонстрация', 'Измените регламент, разберите находки и проверьте исправление.', action('Подготовить демостенд','prepare-demo','layer','primary')) +
    `<div data-progress>${progressBanner(state.job)}</div><section class="card demo-banner">
    <div class="demo-intro"><div><h2>${esc(scenario?.name || 'Выберите сценарий')}</h2>
    <p>${esc(scenario?.title)}</p></div><strong>${esc(scenario?.short)}</strong></div>
    <div class="actions" role="group" aria-label="Сценарии демонстрации">${state.scenarios.map(row => action(row.name,'select-demo','', 'scenario-option',
      `data-id="${esc(row.id)}" aria-pressed="${row.id === state.scenario}"`)).join('')}</div></section>
    <div class="split-dashboard demo-dashboard"><section class="card">${cardHead('Карта влияния', scenario?.title)}
    ${graphMarkup(info,id,true)}${graphLegend()}</section>
    <section class="card">${cardHead('Ход демонстрации')}<ol class="step-list">${gates.map(([title,done,control],i) =>
    `<li class="${done ? 'passed' : ''}" ${i === next ? 'aria-current="step"' : ''}><span class="step-indicator">${done ? icon('check',13) : i + 1}</span><div><strong>${esc(title)}</strong>
      ${control ? `<div class="stage-action">${control}</div>` : ''}</div></li>`).join('')}</ol></section></div>
    ${rows.length ? `<section class="card detail-stack">${cardHead('Подтверждённые результаты','Из выбранного сценария')}${findingsTable(rows)}</section>` : ''}`;
}

function sourceFields(config) {
  const external = config.provider !== 'local';
  return `<div class="form-grid">${selector('Источник','provider',entries(sources),config.provider)}
    ${external ? field('URL экземпляра','sourceUrl',config.sourceUrl,'url','placeholder="https://wiki.example.org/confluence"') : ''}
    ${config.provider === 'dc' ? selector('Авторизация','sourceAuth',[['pat','Personal Access Token'],['basic','Имя и пароль']],config.sourceAuth) : ''}
    ${external && (config.provider === 'cloud' || config.sourceAuth === 'basic') ? field(config.provider === 'cloud' ? 'Email' : 'Имя пользователя','email',config.email,config.provider === 'cloud' ? 'email' : 'text') : ''}
    ${external ? field(config.sourceAuth === 'basic' && config.provider === 'dc' ? 'Пароль' : 'API-токен','token',config.token || '', 'password', config.hasToken ? 'placeholder="Секрет сохранён"' : '') : ''}
    ${external ? state.spaces.length ? selector('Пространство','space',state.spaces.map(row => [row.id,`${row.key} · ${row.name}`]),config.space) :
      field('Space ID или ключ','space',config.space === 'BSR-DEMO' ? '' : config.space) : ''}
    ${external ? `<label class="check wide"><input type="checkbox" name="write" ${config.write ? 'checked' : ''}>Разрешить запись в выбранное пространство</label>` : ''}</div>`;
}

function aiFields(config) {
  const external = config.aiProvider !== 'local';
  const hints = { openai: 'https://api.openai.com/v1', openrouter: 'https://openrouter.ai/api/v1', ollama: 'http://127.0.0.1:11434/v1', compatible: 'https://llm.example.org/v1' };
  return `<div class="form-grid">${selector('Провайдер анализа','aiProvider',entries(aiSources),config.aiProvider)}
    ${external ? field('Base URL','aiUrl',config.aiUrl,'url',`placeholder="${hints[config.aiProvider] || ''}"`) +
      field('Модель','model',config.model,'text','placeholder="Название модели в API"') +
      field('Модель embeddings','embedding',config.embedding,'text','placeholder="Необязательно"') +
      field('API-ключ','aiKey',config.aiKey || '', 'password', config.hasAiKey ? 'placeholder="Секрет сохранён"' : '') +
      `<label class="check wide"><input type="checkbox" name="aiConsent" ${config.aiConsent ? 'checked' : ''}>Разрешаю передачу анализируемого содержимого указанному LLM-сервису</label>` :
      '<p class="notice">Автономный анализ локальными правилами. Доступен без API-ключа.</p>'}</div>`;
}

const checkMessage = () => state.check ? `<p class="notice ${state.checkError ? 'error' : ''}" role="status">${esc(state.check)}</p>` : '';
const setupLabels = ['Источник', 'Подключение', 'Анализ', 'Демоданные', 'Готовность'];

function setupPage() {
  const config = state.wizard;
  const step = state.step;
  const entriesSource = entries(sources);
  const content = [
    () => `<div class="form-grid">${selector('Источник документов','provider',entriesSource,config.provider)}</div>
      <p class="notice evaluation-note">Local Demo Wiki содержит синтетические документы и работает без Confluence.</p>`,
    () => sourceFields(config) + '<div class="form-actions">' + action('Проверить подключение','check-source','refresh') +
      (config.provider !== 'local' ? action('Создать BSR-DEMO','demo-space','plus') : '') + '</div>',
    () => aiFields(config) + '<div class="form-actions">' + action('Проверить модель','check-ai','refresh') + '</div>',
    () => `${sizeFields(stepData.size, stepData.seed)}
      <label class="check"><input type="checkbox" name="seedDemo" ${stepData.seedDemo ? 'checked' : ''}>Подготовить синтетическую базу BSR-DEMO</label>`,
    () => `<ul class="link-list"><li>${icon('database',16)}${esc(sources[config.provider])} · ${esc(config.space || 'BSR-DEMO')}</li>
      <li>${icon('spark',16)}${esc(aiSources[config.aiProvider])}${config.model ? ' · ' + esc(config.model) : ''}</li>
      <li>${icon('shield',16)}SQLite · локальный стенд</li></ul>`
  ][step]();
  return head('Настройка Regulation Guardian', 'Выберите источник документов и способ анализа.') +
    `<section class="card setup-card"><div class="wizard-track">${setupLabels.map((label,i) =>
    `<span class="${i === step ? 'active' : i < step ? 'passed' : ''}"><i>${i < step ? icon('check',13) : i + 1}</i>${label}</span>`).join('')}</div>
    ${cardHead(setupLabels[step])}<form id="wizard" class="card-body">${content}
    ${checkMessage()}${state.busy ? '<p class="notice" role="status">Проверяем настройки…</p>' : ''}
    <div class="form-actions">${step > 0 ? action('Назад','wizard-back','') : ''}
      <button class="button primary" type="submit">${step === 4 ? 'Перейти к обзору' : 'Продолжить'} ${icon('arrow',15)}</button>
      ${step === 0 ? action('Быстрый старт демо','quick-start','play','') : ''}</div></form></section>`;
}

function settingsPage() {
  const config = state.wizard;
  return head('Настройки', 'Подключения, мониторинг и демонстрационные данные.', jump('Открыть мастер', '#/setup')) +
    `<form id="settings-form" class="stack"><div class="two-column"><section class="card">${cardHead('Источник документов')}
    <div class="card-body">${sourceFields(config)}<div class="form-actions">${action('Проверить источник','check-source','refresh')}
      ${config.provider !== 'local' ? action('Создать BSR-DEMO','demo-space','plus') : ''}</div></div></section>
    <section class="card">${cardHead('Модель и embeddings')}<div class="card-body">${aiFields(config)}
    <div class="form-actions">${action('Проверить модель','check-ai','refresh')}</div></div></section></div>
    <div class="two-column"><section class="card">${cardHead('Мониторинг и анализ')}<div class="card-body"><div class="form-grid">
    ${field('Интервал, минут','minutes',config.minutes,'number','min="1" max="1440"')}
    ${field('Связанных страниц на источник','relatedLimit',config.relatedLimit,'number','min="3" max="60"')}
    <label class="check wide"><input type="checkbox" name="monitor" ${config.monitor ? 'checked' : ''}>Проверять изменения автоматически</label>
    ${config.provider === 'cloud' ? `<label class="check wide"><input type="checkbox" name="watchCloud" ${config.watchCloud ? 'checked' : ''}>Ускоренный мониторинг Cloud · проверка версий каждые 5 секунд</label>` : ''}
    <p class="muted wide">Фоновый аудит работает, пока запущен Guardian. Браузер можно закрыть.</p></div></div></section>
    <section class="card">${cardHead('Демонстрационные данные')}<div class="card-body"><div class="actions">
    ${action('Сгенерировать документы','seed','layer')}${local() ? action('Сбросить демобазу','reset','refresh','danger') : ''}</div></div></section></div>
    ${checkMessage()}<div class="actions"><button type="submit" class="button primary">${icon('check',16)}Сохранить настройки</button>
    ${action('Сбросить настройки по умолчанию','reset-settings','refresh','danger')}</div></form>`;
}

const renderers = { overview: overviewPage, documents: documentPage, findings: findingsPage, graph: graphPage,
  agent: agentPage, history: historyPage, evaluation: evaluationPage, demo: demoPage, setup: setupPage, settings: settingsPage,
  impact: () => impactPage(state.impactSource, state.draft, state.overview.documents, progressBanner(state.job), local() || state.settings.write),
  notifications: () => notificationsPage(state.mail, state.overview.documents) };

function placeSelection(previous) {
  const marker = app.querySelector('.nav-selection');
  const active = app.querySelector('.nav a[aria-current="page"]');
  if (!marker || !active?.offsetHeight) return;
  const links = marker.parentElement;
  marker.style.top = `${active.offsetTop}px`;
  marker.style.height = `${active.offsetHeight}px`;
  links.classList.add('has-selection');
  if (previous == null || !marker.animate) return;
  const distance = previous - marker.getBoundingClientRect().top;
  if (Math.abs(distance) < 1) return;
  marker.animate([
    { transform: `translateY(${distance}px)`, opacity: .8 },
    { transform: 'translateY(0)', opacity: 1 }
  ], { id: 'section-selection', duration: 410, easing: 'cubic-bezier(.22, 1, .32, 1)' });
}

function render(previousSelection) {
  app.innerHTML = shell(renderers[route]());
  placeSelection(previousSelection);
  if (route === 'evaluation') calcEffect();
  if (route === 'graph') renderCamera();
  refreshAssistant();
}

function calcEffect() {
  const form = document.querySelector('#effect');
  if (!form) return;
  const output = document.querySelector('#effect-output');
  if (Array.from(form.elements).some(field => field.value === '' || !field.validity.valid)) {
    output.innerHTML = '<p class="notice error wide" role="status">Введите допустимые неотрицательные значения во все поля.</p>';
    return;
  }
  const input = new FormData(form);
  const n = key => Math.max(0, Number(input.get(key)) || 0);
  const manual = n('documents') * n('manual') * n('updates') / 60;
  const after = (n('agent') + n('review')) * n('updates') / 60;
  const savings = manual - after;
  const hrs = hours => hours.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' ч';
  output.innerHTML = [['Вручную',hrs(manual)],['С агентом',hrs(after)],
    [savings < 0 ? 'Доп. время' : 'Экономия времени',hrs(Math.abs(savings))],
    [savings < 0 ? 'Доп. затраты' : 'Экономия',currency.format(Math.abs(savings) * n('cost'))]]
    .map(([label,value]) => `<div><strong>${esc(value)}</strong>${label}</div>`).join('');
}

async function loadOverview() {
  state.overview = await api('/overview');
  refreshAssistant();
}

async function go() {
  const mine = ++navigation;
  const previous = app.querySelector('.route-surface')?.dataset.section;
  const [key, id, third] = location.hash.replace(/^#\/?/, '').split('/');
  route = Object.hasOwn(routes,key) ? key : state.settings.configured ? 'overview' : 'setup';
  itemId = id || '';
  navigationPending = true;
  const changedSection = previous && previous !== route;
  const animate = changedSection && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  app.classList.toggle('is-navigating', Boolean(animate));
  if (route === 'graph' && id) state.graph = id;
  if (route === 'settings' || route === 'setup') {
    state.wizard = { ...state.settings };
    state.spaces = [];
    state.check = '';
  }
  try {
    if (route === 'documents' && itemId) {
      state.document = null;
      const current = await api('/documents/' + itemId);
      if (mine !== navigation) return;
      state.document = current;
    }
    if (route === 'documents' && !itemId) state.document = null;
    if (route === 'findings' && itemId) {
      state.finding = null;
      const current = await api('/findings/' + itemId);
      if (mine !== navigation) return;
      state.finding = current;
    }
    if (route === 'evaluation') {
      if (id === 'local' || id === 'model') state.evaluationTrack = id;
      const current = await api('/evaluation?track=' + state.evaluationTrack);
      if (mine !== navigation) return;
      state.evaluation = current;
    }
    if (route === 'impact') {
      state.impactSource = null;
      state.draft = null;
      if (id === 'drafts' && third) {
        const draft = await api('/impact/' + third);
        if (mine !== navigation) return;
        state.draft = draft;
      } else {
        const sourceId = id || activeNorm() || state.overview.documents.find(doc => doc.normative)?.id;
        if (sourceId) {
          const source = await api('/documents/' + sourceId);
          if (mine !== navigation) return;
          if (source.normative) state.impactSource = source;
        }
      }
    }
    if (route === 'notifications') {
      const mail = await api('/notifications');
      if (mine !== navigation) return;
      state.mail = mail;
    }
  } catch (error) { toast(error.message, true); }
  if (mine === navigation) {
    const oldSelection = animate ? app.querySelector('.has-selection .nav-selection')?.getBoundingClientRect() : null;
    navigationPending = false;
    app.classList.remove('is-navigating');
    render(oldSelection?.height ? oldSelection.top : undefined);
    window.scrollTo(0, 0);
    if (animate) {
      const direction = navigationOrder.indexOf(route) < navigationOrder.indexOf(previous) ? -1 : 1;
      app.querySelector('.route-surface')?.animate?.([
        { opacity: .15, transform: `translate3d(8px, ${direction * 20}px, 0) scale(.994)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }
      ], { id: 'section-enter', duration: 390, easing: 'cubic-bezier(.2, .75, .3, 1)' });
    }
  }
}

async function refresh() {
  await loadOverview();
  if (route === 'documents' && itemId) state.document = await api('/documents/' + itemId);
  if (route === 'findings' && itemId) state.finding = await api('/findings/' + itemId);
  render();
}

async function poll() {
  try {
    const job = await api('/job');
    const signature = job ? [job.id,job.status,job.stage,job.processed,job.total].join(':') : '';
    if (signature !== lastJob) {
      const previous = state.job;
      lastJob = signature;
      state.job = job;
      if (job?.status === 'running') {
        const banner = document.querySelector('[data-progress]');
        if (banner) banner.innerHTML = progressBanner(job);
        const panel = document.querySelector('#agent-state');
        if (panel) panel.innerHTML = agentDetails(job);
      } else if (job) {
        if (previous?.id === job.id && previous.status === 'running') {
          toast(job.status === 'failed' ? job.error : job.operation === 'sync' ? 'Синхронизация завершена' : 'Аудит завершён', job.status === 'failed');
        }
        await loadOverview();
        if (!navigationPending && !['setup','settings','evaluation','notifications'].includes(route) && !dialog.open) await refresh();
      }
    }
    if (route === 'evaluation' && state.evaluation?.status === 'running') {
      const track = state.evaluationTrack;
      const current = await api('/evaluation?track=' + track);
      if (route === 'evaluation' && state.evaluationTrack === track) {
        state.evaluation = current;
        const target = document.querySelector('#eval-result');
        if (target) target.innerHTML = evalResult(current);
      }
    }
    if (route === 'notifications') {
      const mail = await api('/notifications');
      const log = document.querySelector('#delivery-log');
      if (route === 'notifications' && log && JSON.stringify(mail.history) !== JSON.stringify(state.mail?.history)) {
        log.innerHTML = deliveryLog(mail.history);
        state.mail.history = mail.history;
      }
    }
  } catch (error) {
    if (state.job?.status === 'running') console.info(error.message);
  } finally { pollTimer = setTimeout(poll, 1200); }
}

function modal(title, content, form = '') {
  dialog.innerHTML = cardHead(title, '', action('Закрыть','close-dialog','close','icon-only')) +
    `<${form ? 'form id="' + form + '"' : 'div'} class="card-body">
      <p class="notice error" data-dialog-alert role="alert" hidden></p>${content}</${form ? 'form' : 'div'}>`;
  if (!dialog.open) dialog.showModal();
}

const submit = label => `<div class="form-actions"><button type="submit" class="button primary">${esc(label)}</button></div>`;
const revisionFields = (id, token) => `<input type="hidden" name="recordId" value="${esc(id)}">
  <input type="hidden" name="revisionToken" value="${esc(token)}">`;
const sizeFields = (size = 48, seed = 42) => `<div class="form-grid">
  ${field('Страниц','size',size,'number','min="38" max="100" step="1" required')}
  ${field('Seed','seed',seed,'number','min="0" max="999999" step="1" required aria-describedby="seed-help"')}
  <small class="muted wide" id="seed-help">Seed выбирает дополнительные примеры для нового набора. В набор из 48 страниц входят все 10 примеров. Пять демосценариев одинаковы при любом Seed.</small>
  </div>`;
function saveForm(form) {
  if (!form || !['wizard','settings-form'].includes(form.id)) return;
  const values = {};
  for (const input of form.elements) {
    if (!input.name) continue;
    values[input.name] = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value;
  }
  if ('size' in values) {
    stepData = { size: values.size, seed: values.seed, seedDemo: values.seedDemo };
    return;
  }
  Object.assign(state.wizard, values);
}

async function startAudit(kind = 'audit', recheck = false, sourceId) {
  state.job = await api('/' + kind, { ...(recheck ? { recheck: true } : {}), ...(sourceId ? { sourceId } : {}) });
  const target = document.querySelector('[data-progress]');
  if (target) target.innerHTML = progressBanner(state.job);
  if (route === 'agent') document.querySelector('#agent-state').innerHTML = agentDetails(state.job);
}

function settingsPayload() {
  const { hasToken, hasAiKey, ...updated } = state.wizard;
  return updated;
}

async function bootDemo() {
  state.settings = await api('/settings', { provider: 'local', aiProvider: 'local' });
  const result = await api('/seed', { size: 48, seed: 42 });
  toast(`Демостенд подготовлен · ${result.total} страниц`);
  location.hash = '#/demo';
  await startAudit('sync');
}

function selectAvailableSpace(spaces) {
  state.spaces = spaces;
  const selected = spaces.find(space => [space.key, space.id].includes(state.wizard.space));
  state.wizard.space = selected?.id || spaces[0]?.id || '';
}

async function stepNext(form) {
  saveForm(form);
  state.check = '';
  if (state.step === 1 && state.wizard.provider !== 'local') {
    const result = await api('/check/source', settingsPayload());
    selectAvailableSpace(result.spaces);
  }
  if (state.step === 2 && state.wizard.aiProvider !== 'local' && !state.wizard.aiConsent) {
    throw new Error('Подтвердите передачу анализируемого содержимого.');
  }
  if (state.step < 4) {
    state.step++;
    render();
    return;
  }
  state.settings = await api('/settings', settingsPayload());
  if (stepData.seedDemo && (local() || state.settings.write)) await api('/seed', stepData);
  await startAudit('sync');
  state.step = 0;
  location.hash = '#/overview';
}

function renderCamera() {
  const group = document.querySelector('[data-camera]');
  if (group) group.setAttribute('transform', `translate(${camera.x} ${camera.y}) scale(${camera.zoom})`);
}

function zoom(factor, point = [318, 166]) {
  const next = Math.min(3, Math.max(.56, camera.zoom * factor));
  camera.x = point[0] - (point[0] - camera.x) * next / camera.zoom;
  camera.y = point[1] - (point[1] - camera.y) * next / camera.zoom;
  camera.zoom = next;
  renderCamera();
}

function drawAudit(job) {
  const changeList = job.changes.slice(0, 20).map(change => `<li><div><strong>${esc(change.title)} · ${esc(change.before ?? 'новая')} → ${esc(change.after ?? 'удалена')}</strong>
    ${change.requirementsChanged ? '<small>Изменились структурированные требования</small>' : ''}
    ${change.removed.slice(0,4).map(line => `<small>− ${esc(line)}</small>`).join('')}
    ${change.added.slice(0,4).map(line => `<small>+ ${esc(line)}</small>`).join('')}</div></li>`).join('');
  const decisions = { accept: 'Согласовано', reject: 'Отклонено', defer: 'Отложено', confirm: 'Исключение подтверждено',
    edit: 'Текст правки изменён', apply: 'Правка применена', rollback: 'Отменено' };
  const actions = (job.decisions ?? []).filter(entry => Object.hasOwn(decisions, entry.action));
  modal('Запуск · ' + stamp(job.created), `<div class="stack">${job.error ? `<p class="notice error">${esc(job.error)}</p>` : ''}
    <p>${esc(job.initiator)} · ${esc(duration(job.durationMs))} · ${job.results.length} результатов · ${job.resolved?.length ?? 0} перепроверено</p>
    ${actions.length ? `<ul class="link-list">${actions.map(entry => `<li><div><strong>${decisions[entry.action]}</strong><small>${esc(stamp(entry.created))}</small></div>
    <a class="text-link" href="${pathFor('findings',entry.findingId)}">Открыть</a></li>`).join('')}</ul>` : ''}
    <ul class="link-list">${changeList}</ul>${job.changes.length > 20 ? '<p class="notice">Полный список изменений доступен в JSON.</p>' : ''}
    ${job.results.length ? findingsTable(job.results) : ''}</div>`);
}

async function command(name, element) {
  const id = element.dataset.id;
  const form = element.closest('form');
  switch (name) {
    case 'menu': {
      const open = document.querySelector('.layout').classList.toggle('menu-open');
      element.setAttribute('aria-expanded', open);
      return;
    }
    case 'theme': {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = theme;
      localStorage.setItem('guardian-theme', theme);
      element.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', 17);
      return;
    }
    case 'zoom-in': zoom(1.2); return;
    case 'zoom-out': zoom(1 / 1.2); return;
    case 'zoom-fit': camera = { x: 0, y: 0, zoom: 1 }; renderCamera(); return;
    case 'close-dialog': dialog.close(); return;
    case 'impact-example': {
      const quotes = impactCandidates(state.impactSource);
      const index = deadlineExampleIndex(quotes);
      if (index < 0) return;
      form.elements.quoteIndex.value = String(index);
      document.querySelector('#impact-original').textContent = quotes[index];
      form.elements.replacement.value = quotes[index].replace('5 рабочих дней', '3 рабочих дней');
      return;
    }
    case 'impact-publish': {
      const draft = state.draft;
      modal('Опубликовать редакцию',
        `<p class="notice">${esc(draft.title)} · редакция ${draft.version + 1}. После публикации запустится аудит.</p>
        <div class="document">${esc(draft.replacement)}</div>` + submit('Подтвердить публикацию'), 'impact-publish-form');
      return;
    }
    case 'mail-test':
      modal('Тестовое письмо', `<p class="notice">Получатель — ${esc(state.mail.recipient)}</p>` +
        submit('Отправить тестовое письмо'), 'mail-test-form');
      return;
    case 'quick-start': await bootDemo(); return;
    case 'wizard-back':
      saveForm(form); state.step = Math.max(0,state.step - 1); state.check = ''; render(); return;
    case 'check-source':
    case 'check-ai': {
      saveForm(form);
      const isSource = name === 'check-source';
      try {
        const result = await api('/check/' + (isSource ? 'source' : 'ai'), settingsPayload());
        if (isSource) selectAvailableSpace(result.spaces);
        state.checkError = false;
        state.check = isSource ? `Источник доступен · пространств: ${result.spaces.length}` :
          `Анализ доступен · извлечено требований: ${result.requirements}` + (result.embeddings ? ` · embeddings: ${result.embeddings} измерений` : '');
      } catch (error) { state.checkError = true; state.check = error.message; }
      render();
      return;
    }
    case 'audit':
    case 'audit-selected':
    case 'recheck':
    case 'sync':
      await startAudit(name === 'sync' ? 'sync' : 'audit',name === 'recheck',
        name === 'audit-selected' ? activeNorm() : name === 'recheck' ? state.finding?.sourceId || (route === 'demo' ? activeNorm() : undefined) : undefined);
      return;
    case 'seed':
    case 'prepare-demo':
      modal('Подготовить демостенд', `<p class="notice">Генератор добавляет недостающие демостраницы в BSR-DEMO. Существующие редакции сохраняются.</p>
        ${sizeFields()}${submit('Сгенерировать документы')}<p class="muted" role="status" data-seed-status></p>`, 'seed-form');
      return;
    case 'demo-space':
      saveForm(form);
      if (!state.wizard.write) throw new Error('Включите разрешение записи для подключения.');
      modal('Создать BSR-DEMO в Confluence', '<p class="notice">В подключённом экземпляре будет создано выделенное пространство с ключом BSRDEMO. Для этой операции нужны права создания пространств.</p>' +
        submit('Подтвердить создание'), 'demo-space-form');
      return;
    case 'reset':
      modal('Сброс демонстрационных данных', '<p class="notice">Созданные генератором локальные страницы и их история будут восстановлены до начального состояния.</p>' +
        field('Подтверждение BSR-DEMO','confirm','','text','required') + sizeFields() + submit('Сбросить демобазу'), 'reset-form');
      return;
    case 'reset-settings':
      modal('Сбросить настройки по умолчанию',
        '<p class="notice">Guardian отключит Confluence, LLM и Gmail, очистит сохранённые ключи и правила рассылки и вернёт исходные параметры. Документы и история аудитов сохранятся.</p>' +
        submit('Подтвердить сброс настроек'), 'reset-settings-form');
      return;
    case 'select-demo':
      state.scenario = id; render(); return;
    case 'demo-change': {
      const result = await api('/demo/change', { scenario: state.scenario });
      state.changedId = state.scenario;
      toast(result.changed ? `Создана редакция ${result.page.version}` : 'Редакция уже создана');
      await startAudit('audit', false, result.page.id);
      render();
      return;
    }
    case 'new-page':
      modal('Новая страница', field('Название','title','','text','required maxlength="200"') +
        selector('Родительская страница','parent',[['','В корне'],...state.overview.documents.map(row => [row.id,row.title])],itemId) +
        '<label class="field"><span>Хранение HTML</span><textarea name="body" required></textarea></label>' + submit('Создать страницу'), 'create-page-form');
      return;
    case 'edit-page':
      modal('Редактирование страницы', revisionFields(state.document.id, state.document.revisionToken) +
        `<input type="hidden" name="version" value="${esc(state.document.version)}"><label class="field"><span>HTML · редакция ${state.document.version}</span>
        <textarea name="body" rows="12" required>${esc(state.document.body)}</textarea></label>` + submit('Сохранить редакцию'), 'edit-page-form');
      return;
    case 'page-history': {
      const rows = await api('/documents/' + itemId + '/history');
      modal('История версий', `<ul class="link-list">${rows.map(row => `<li><div><strong>Редакция ${esc(row.version)}</strong>
        <small>${esc(stamp(row.updated))} ${esc(row.note)}</small></div>${action('Просмотреть','version','file','sm',`data-id="${esc(row.version)}"`)}</li>`).join('')}</ul>`);
      return;
    }
    case 'version': {
      const entry = await api('/documents/' + itemId + '/history?version=' + encodeURIComponent(id));
      modal('Редакция ' + entry.version, `<article class="document">${articles(entry.text)}</article>` + action('К списку версий','page-history','clock','sm'));
      return;
    }
    case 'normative':
      await api('/documents/' + itemId + '/normative', { enabled: !state.document.normative, revisionToken: state.document.revisionToken });
      await refresh();
      return;
    case 'edit-finding':
      modal('Изменить предложенную правку', revisionFields(state.finding.id, state.finding.revisionToken) +
        `<label class="field"><span>Текст замены</span><textarea name="replacement" required>${esc(state.finding.replacement)}</textarea></label>` +
        submit('Сохранить текст'), 'edit-finding-form');
      return;
    case 'accept':
    case 'reject':
    case 'defer':
    case 'confirm':
      await api('/findings/' + itemId + '/decision', { action: name, revisionToken: state.finding.revisionToken });
      await refresh();
      toast('Решение сохранено');
      return;
    case 'preview':
    case 'apply': {
      const findingId = state.finding.id;
      const preview = await api('/findings/' + findingId + '/preview');
      const [old, next] = excerpts(preview.before,preview.after);
      const content = `<div class="two-column"><div><h3>Редакция ${preview.version}</h3><div class="document">${old}</div></div>
        <div><h3>Предлагаемая редакция</h3><div class="document">${next}</div></div></div>`;
      modal('Предпросмотр точечной правки', content +
        (name === 'apply' ? revisionFields(findingId, preview.revisionToken) + submit('Подтвердить и применить') : ''),
      name === 'apply' ? 'apply-form' : '');
      return;
    }
    case 'rollback':
      modal('Откат согласованной правки', revisionFields(state.finding.id, state.finding.revisionToken) +
        `<input type="hidden" name="sourceId" value="${esc(state.finding.sourceId)}">` +
        '<p class="notice">Предыдущая редакция будет сохранена как новая версия. Актуальная версия проверяется перед записью.</p>' +
        submit('Откатить правку'), 'rollback-form');
      return;
    case 'evaluate':
    case 'evaluate-local': {
      const current = await api('/evaluation', { useConfigured: name === 'evaluate' });
      state.evaluationTrack = current.track;
      state.evaluation = current;
      const target = document.querySelector('#eval-result');
      if (target) {
        const path = pathFor('evaluation', current.track);
        history.replaceState(null, '', path);
        for (const link of document.querySelectorAll('#eval-tracks a')) {
          if (link.hash === path) link.setAttribute('aria-current', 'page');
          else link.removeAttribute('aria-current');
        }
        target.innerHTML = evalResult(current);
      }
      return;
    }
    case 'audit-detail':
      drawAudit(state.overview.audits.find(job => job.id === id)); return;
    default: throw new Error('Действие недоступно.');
  }
}

document.addEventListener('click', async event => {
  if (dialog.open && event.target.closest('dialog a[href^="#"]')) dialog.close();
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  state.busy = true;
  try { await command(button.dataset.action, button); }
  catch (error) { toast(error.message, true); }
  finally { state.busy = false; }
});

document.addEventListener('change', event => {
  const input = event.target;
  if (input.name === 'impactSource') location.hash = pathFor('impact',input.value);
  if (input.name === 'quoteIndex' && input.form?.id === 'impact-form') {
    const original = impactCandidates(state.impactSource)[Number(input.value)];
    document.querySelector('#impact-original').textContent = original;
    input.form.elements.replacement.value = original;
  }
  if (input.name === 'graph') {
    state.graph = input.value;
    camera = { x: 0, y: 0, zoom: 1 };
    render();
  }
  if (['aiProvider', 'provider','sourceAuth'].includes(input.name) && input.closest('#wizard,#settings-form')) {
    saveForm(input.form);
    if (input.name === 'provider') {
      state.wizard.write = false; state.wizard.token = ''; state.wizard.hasToken = false;
      state.spaces = [];
    }
    if (input.name === 'sourceAuth') Object.assign(state.wizard, { token: '', hasToken: false });
    if (input.name === 'aiProvider') Object.assign(state.wizard, { aiUrl: '', model: '', embedding: '', aiConsent: false, aiKey: '', hasAiKey: false });
    state.check = '';
    render();
  }
});

document.addEventListener('input', event => {
  const input = event.target;
  if (input.closest('#finding-filters')) {
    state.filters[input.name] = input.value;
    document.querySelector('#findings-table').innerHTML = findingsTable(filteredFindings());
  }
  if (input.closest('#effect')) calcEffect();
});

document.addEventListener('submit', async event => {
  event.preventDefault();
  if (state.busy) return;
  const form = event.target;
  const input = Object.fromEntries(new FormData(form));
  const size = { size: Number(input.size), seed: Number(input.seed) };
  const alert = form.querySelector('[data-dialog-alert]');
  if (alert) { alert.textContent = ''; alert.hidden = true; }
  state.busy = true;
  try {
    switch (form.id) {
      case 'impact-form': {
        const source = state.impactSource;
        const status = form.querySelector('#impact-progress');
        const start = form.querySelector('button[type="submit"]');
        status.textContent = 'Сравниваем действующую редакцию и черновик…';
        start.disabled = true;
        try {
          const result = await api('/documents/' + source.id + '/impact', { version: source.version,
            revisionToken: source.revisionToken,
            quote: impactCandidates(source)[Number(input.quoteIndex)], replacement: input.replacement });
          if (route === 'impact' && form.isConnected) location.hash = '#/impact/drafts/' + result.id;
        } finally { start.disabled = false; status.textContent = ''; }
        break;
      }
      case 'impact-publish-form': {
        state.draft = await api('/impact/' + state.draft.id + '/publish', { confirm: true });
        dialog.close();
        state.job = await api('/job');
        render();
        toast('Редакция опубликована. Запущена проверка фактических последствий');
        break;
      }
      case 'mail-oauth-form': {
        const response = await api('/notifications/oauth', input);
        location.assign(response.url);
        break;
      }
      case 'mail-policy-form': {
        const routes = Object.fromEntries(Object.entries(input).flatMap(([key,value]) =>
          key.startsWith('owner-') && value.trim() ? [[key.slice(6), value]] : []));
        await api('/notifications', { recipient: input.recipient.trim(), dueHours: Number(input.dueHours),
          enabled: Boolean(input.enabled), routes });
        state.mail = await api('/notifications');
        render();
        toast('Настройки уведомлений сохранены');
        break;
      }
      case 'mail-test-form':
        await api('/notifications/test', { confirm: true });
        dialog.close();
        state.mail = await api('/notifications');
        render();
        toast('Тестовое письмо в очереди');
        break;
      case 'wizard': await stepNext(form); break;
      case 'settings-form':
        saveForm(form);
        state.settings = await api('/settings', settingsPayload());
        state.wizard = { ...state.settings };
        state.check = '';
        await refresh();
        toast('Настройки сохранены');
        break;
      case 'seed-form': {
        const status = form.querySelector('[data-seed-status]');
        const button = form.querySelector('button[type="submit"]');
        let summary = '';
        status.textContent = 'Проверяем состав демобазы…';
        button.disabled = true;
        try {
          const result = await api('/seed', size);
          summary = result.created ? `Seed ${result.seed}. Добавлено страниц: ${result.created}. Всего в пространстве: ${result.total}.` :
            `Seed ${result.seed}. Все страницы этого набора уже есть. Всего в пространстве: ${result.total}.`;
          status.textContent = summary;
          await startAudit('sync');
        } catch (error) {
          status.textContent = summary ? `${summary} Синхронизация: ${error.message}` : error.message;
        } finally { button.disabled = false; }
        break;
      }
      case 'reset-form': {
        const result = await api('/demo/reset', { ...size, confirm: input.confirm });
        dialog.close();
        state.changedId = '';
        await startAudit('sync');
        toast(`Создано: ${result.created} · Всего: ${result.total}`);
        break;
      }
      case 'reset-settings-form': {
        await api('/settings/reset', { confirm: true });
        localStorage.removeItem('guardian-theme');
        history.replaceState(null, '', '#/setup');
        location.reload();
        break;
      }
      case 'demo-space-form': {
        const space = await api('/demo/space', { ...settingsPayload(), confirm: true });
        state.spaces = [...state.spaces.filter(row => row.id !== space.id), space];
        state.wizard.space = space.id;
        state.check = 'Выбрано пространство ' + space.name;
        state.checkError = false;
        dialog.close();
        render();
        break;
      }
      case 'create-page-form': {
        const created = await api('/documents',{ ...input, parent: input.parent || null });
        dialog.close();
        await startAudit('sync');
        location.hash = pathFor('documents',created.id);
        break;
      }
      case 'edit-page-form':
        await api('/documents/' + encodeURIComponent(input.recordId), {
          version: Number(input.version), revisionToken: input.revisionToken, body: input.body
        });
        dialog.close(); await refresh(); toast('Новая редакция сохранена'); break;
      case 'edit-finding-form':
        await api('/findings/' + encodeURIComponent(input.recordId) + '/decision', {
          action: 'edit', revisionToken: input.revisionToken, replacement: input.replacement
        });
        dialog.close(); await refresh(); break;
      case 'apply-form':
        await api('/findings/' + encodeURIComponent(input.recordId) + '/apply', { confirm: true, revisionToken: input.revisionToken });
        dialog.close(); await refresh(); toast('Новая редакция сохранена'); break;
      case 'rollback-form': {
        await api('/findings/' + encodeURIComponent(input.recordId) + '/rollback', { confirm: true, revisionToken: input.revisionToken });
        dialog.close();
        await refresh();
        await startAudit('audit', true, input.sourceId);
        toast('Исправление отменено. Запущена повторная проверка');
        break;
      }
      default: break;
    }
  } catch (error) { toast(error.message, true); }
  finally { state.busy = false; }
});

let drag;
app.addEventListener('pointerdown', event => {
  const map = event.target.closest('svg[data-map]');
  if (route !== 'graph' || !map || event.target.closest('a')) return;
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, panX: camera.x, panY: camera.y };
  map.setPointerCapture(event.pointerId);
});
app.addEventListener('pointermove', event => {
  if (!drag || drag.id !== event.pointerId || route !== 'graph') return;
  const width = document.querySelector('svg[data-map]').getBoundingClientRect().width;
  camera.x = drag.panX + (event.clientX - drag.x) * 636 / width;
  camera.y = drag.panY + (event.clientY - drag.y) * 636 / width;
  renderCamera();
});
for (const name of ['pointerup','pointercancel']) app.addEventListener(name, () => { drag = null; });

const refreshAssistant = mountAssistant(document.querySelector('#assistant-host'), () => ({
  configured: state.settings.configured,
  overview: state.overview, scenarios: state.scenarios, draft: state.draft,
  model: state.settings.aiProvider === 'local' ? state.assistantOllamaModel : state.settings.model,
  live: state.settings.monitor && state.settings.watchCloud && state.settings.provider === 'cloud',
  origin: state.settings.sourceUrl,
  contextId: route === 'findings' && itemId ? state.finding?.docId : route === 'documents' ? state.document?.id : '',
  sourceId: ({
    demo: route === 'demo' ? activeNorm() : undefined,
    graph: state.graph,
    impact: state.draft?.sourceId || state.impactSource?.id,
    findings: itemId && state.finding?.sourceId,
    documents: state.document?.normative ? state.document.id : undefined
  })[route]
}), api, askAgent);

try {
  document.documentElement.dataset.theme = localStorage.getItem('guardian-theme') === 'dark' ? 'dark' : 'light';
  const [health, settings, overview, job, scenarios] = await Promise.all([
    api('/health'), api('/settings'), api('/overview'), api('/job'), api('/scenarios')
  ]);
  csrf = health.csrf;
  Object.assign(state,{ settings, overview, job, scenarios, assistantOllamaModel: health.assistantOllamaModel });
  window.addEventListener('hashchange', go);
  window.addEventListener('pagehide', () => clearTimeout(pollTimer));
  await go();
  const gmailResult = new URLSearchParams(location.search).get('gmail');
  if (gmailResult && route === 'notifications') {
    history.replaceState(null, '', location.pathname + location.hash);
    toast(gmailResult === 'connected' ? 'Gmail подключён' : 'Google не подтвердил подключение. Проверьте настройки OAuth.',
      gmailResult !== 'connected');
  }
  pollTimer = setTimeout(poll, 1200);
} catch (error) {
  app.innerHTML = `<div class="boot">${esc(error.message)}</div>`;
}
