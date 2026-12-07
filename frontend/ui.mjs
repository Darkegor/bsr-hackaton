export const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const icons = {
  shield: 'M12 22c5-2 8-5.8 8-10V5l-8-3-8 3v7c0 4.2 3 8 8 10Z M9 12l2 2 4-4',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h6',
  alert: 'M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3z M12 9v4 M12 17h.01',
  graph: 'M3 3h6v6H3z M15 15h6v6h-6z M3 15h6v6H3z M15 3h6v6h-6z M9 6h6 M18 9v6 M9 18h6 M6 9v6',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2',
  chart: 'M3 3v18h18 M8 16v-3 M13 16V9 M18 16V5',
  play: 'm7 4 14 8-14 8z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2 M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  chevron: 'm9 18 6-6-6-6', down: 'm6 9 6 6 6-6', arrow: 'M4 12h15m-6-6 6 6-6 6',
  layer: 'm12 2 10 5-10 5L2 7l10-5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  check: 'm5 12 4 4L19 6', refresh: 'M20 11a8 8 0 0 0-13.6-5.7L4 8 M4 3v5h5 M4 13a8 8 0 0 0 13.6 5.7L20 16 M15 16h5v5',
  bulb: 'M8 16a6 6 0 1 1 8 0l-1 2H9z M9 22h6',
  moon: 'M20.9 13.3A9 9 0 0 1 10.7 3.1a9 9 0 1 0 10.2 10.2z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M5 19l1-1 M18 6l1-1',
  menu: 'M4 6h16M4 12h16M4 18h16', search: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M15 15l5 5',
  external: 'M13 5h6v6 M19 5l-9 9 M19 14v5H5V5h5', edit: 'M4 20l5-1L20 8l-4-4L5 15z M14 6l4 4',
  database: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0z M4 6v6c0 4 16 4 16 0V6 M4 12v6c0 4 16 4 16 0v-6',
  plus: 'M12 5v14 M5 12h14', minus: 'M5 12h14', maximize: 'M9 4H4v5 M15 4h5v5 M4 15v5h5 M20 15v5h-5',
  spark: 'M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2z',
  close: 'M6 6l12 12M18 6 6 18', folder: 'M3 7V5h7l2 2h9v12H3z',
  terminal: 'm5 7 5 5-5 5 M13 17h6', download: 'M12 3v12m-5-5 5 5 5-5 M4 16v5h16v-5',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 11v6 M12 7h.01',
  link: 'M10 14l4-4 M8 16l-2 2a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0 M16 8l2-2a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0'
};
export const icon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name] || icons.file}"/></svg>`;
export const routes = {
  overview: ['Обзор', 'grid'], documents: ['Документы', 'file'], findings: ['Расхождения', 'alert'],
  graph: ['Карта связей', 'graph'], agent: ['Центр агента', 'activity'], history: ['История аудитов', 'clock'],
  evaluation: ['Оценка качества', 'chart'], demo: ['Демонстрация', 'play'], settings: ['Настройки', 'settings'], setup: ['Мастер настройки', 'settings'],
  impact: ['Предпросмотр', 'edit'], notifications: ['Уведомления', 'activity']
};
export const kinds = {
  CONFLICT: ['Противоречие', 'red'], OUTDATED: ['Устарело', 'red'], EXCEPTION: ['Исключение', 'green'],
  CONSISTENT: ['Актуально', 'green'], AMBIGUOUS: ['Неоднозначность', 'amber'],
  INSUFFICIENT_DATA: ['Мало данных', 'amber'], '': ['Связанный документ', 'gray']
};
export const statuses = {
  OPEN: 'Открыто', APPROVED: 'Согласовано', REJECTED: 'Отклонено', APPLIED: 'Ожидает проверки',
  RESOLVED: 'Закрыто', REVIEW: 'Перепроверить', DEFERRED: 'Отложено', CONFIRMED: 'Исключение подтверждено',
  WITHDRAWN: 'Снято после проверки'
};
export const busyStages = ['Получение документов', 'Обнаружение изменений', 'Извлечение требований', 'Поиск связанных страниц',
  'Анализ расхождений', 'Проверка доказательств', 'Подготовка исправлений', 'Завершение'];
export const sources = { local: 'Local Demo Wiki', cloud: 'Confluence Cloud', dc: 'Confluence Data Center' };
export const aiSources = { local: 'Локальные правила', openai: 'OpenAI', openrouter: 'OpenRouter', ollama: 'Ollama', compatible: 'Совместимый API' };
export const stamp = date => date ? new Date(date).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '—';
export const duration = ms => ms == null ? '—' : ms < 1000 ? `${ms} мс` : `${(ms / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с`;
export const pct = value => value == null ? '—' : Math.round(value * 100) + '%';
export const revisionChanged = change => change.before != null && change.after != null && change.before !== change.after;
export const action = (label, cmd, glyph, style = '', data = '') =>
  `<button type="button" class="button ${style}" data-action="${cmd}" ${data}>${glyph ? icon(glyph, 16) : ''}${esc(label)}</button>`;
export const pill = (text, color = 'gray') => `<span class="pill ${color}">${esc(text)}</span>`;
export const kindPill = kind => pill(...(kinds[kind] ?? kinds['']));
export const blank = (title, text, controls = '') => `<div class="empty"><span class="empty-icon">${icon('layer', 23)}</span><strong>${esc(title)}</strong><p>${esc(text)}</p>${controls}</div>`;
export const head = (title, info, controls = '') => `<header class="page-head"><div><h1>${esc(title)}</h1>${info ? `<p>${esc(info)}</p>` : ''}</div><div class="actions">${controls}</div></header>`;
export const cardHead = (title, subtitle = '', controls = '') => `<div class="card-head"><div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>${controls}</div>`;
export const jump = (label, url) => `<a class="text-link" href="${esc(url)}">${esc(label)} ${icon('arrow', 15)}</a>`;
export const option = (value, label, selected) => `<option value="${esc(value)}"${String(value) === String(selected) ? ' selected' : ''}>${esc(label)}</option>`;
export const field = (label, name, value = '', type = 'text', attrs = '') =>
  `<label class="field"><span>${esc(label)}</span><input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
export const selector = (label, name, choices, selected, attrs = '') =>
  `<label class="field"><span>${esc(label)}</span><select name="${name}" ${attrs}>${choices.map(([value, name]) => option(value, name, selected)).join('')}</select></label>`;
export const articles = paragraphs => paragraphs.map(text => /^\d+\.\s/u.test(text) && text.length < 65
  ? `<h3>${esc(text)}</h3>` : `<p>${esc(text)}</p>`).join('');

export function excerpts(left, right) {
  const a = left.split(/(\s+)/), b = right.split(/(\s+)/);
  if (a.length * b.length > 20000) return [esc(left), esc(right)];
  const rows = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) rows[i][j] = a[i] === b[j] ? rows[i + 1][j + 1] + 1 :
      Math.max(rows[i + 1][j], rows[i][j + 1]);
  }
  const sameA = new Set(), sameB = new Set();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { sameA.add(i++); sameB.add(j++); }
    else if (rows[i + 1][j] >= rows[i][j + 1]) i++;
    else j++;
  }
  return [[a, sameA], [b, sameB]].map(([tokens, shared]) => tokens.map((token, i) =>
    shared.has(i) || !token.trim() ? esc(token) : `<mark>${esc(token)}</mark>`).join(''));
}

export function graphRoot(overview, selected) {
  const norms = overview.documents.filter(doc => doc.normative);
  const open = overview.findings.find(row => ['CONFLICT','OUTDATED'].includes(row.kind) &&
    !['APPLIED','RESOLVED','REJECTED','WITHDRAWN'].includes(row.status));
  return norms.find(row => row.id === selected) ?? norms.find(row => row.id === open?.sourceId) ??
    norms.find(row => row.id === 'rg-deadline') ?? norms[0];
}

export function graphMarkup(overview, selected, compact = false) {
  const root = graphRoot(overview, selected);
  if (!root) return blank('Карта пока пуста', 'Синхронизируйте документы и запустите аудит.');
  const order = new Map(overview.documents.map(row => [row.id, row]));
  const sorted = overview.edges.filter(edge => edge.sourceId === root.id)
    .map(edge => ({ ...edge, node: order.get(edge.docId) })).filter(edge => edge.node)
    .sort((a, b) => score(b) - score(a) || a.node.title.localeCompare(b.node.title, 'ru'));
  function score(edge) { return edge.basis.includes('Прямая ссылка') ? 10 : edge.basis.includes('Общая метка процесса') ? 5 : 0; }
  const edges = sorted.slice(0, compact ? 6 : 16);
  const positions = edges.map(({ node }, i) => {
    const side = i < Math.ceil(edges.length / 2);
    const j = side ? i : i - Math.ceil(edges.length / 2);
    const count = side ? Math.ceil(edges.length / 2) : Math.floor(edges.length / 2);
    return { id: node.id, x: side ? 12 : 474, y: (count === 1 ? 145 : 22 + j * 232 / (count - 1)) };
  });
  const viewHeight = edges.length > 6 ? 540 : 332;
  const factor = viewHeight / 332;
  const shorten = (text, max) => text.length > max ? text.slice(0, max - 1) + '…' : text;
  const connectors = edges.map((edge, i) => {
    const { x, y } = positions[i];
    const far = x > 300;
    const start = far ? 400 : 228;
    const end = far ? x : x + 150;
    const mid = (start + end) / 2;
    const endY = y * factor + 24;
    const centerY = viewHeight / 2;
    const color = (kinds[edge.kind] ?? kinds[''])[1];
    return `<path class="edge ${color}" d="M${start} ${centerY} C${mid} ${centerY} ${mid} ${endY} ${end} ${endY}"/><circle class="port ${color}" cx="${end}" cy="${endY}" r="2.8"/>`;
  }).join('');
  const nodes = edges.map((edge, i) => {
    const { x, y } = positions[i];
    const kind = kinds[edge.kind] ?? kinds[''];
    const directLink = edge.basis.includes('Прямая ссылка');
    const label = compact && (directLink || edge.node.kind !== 'Страница') ? edge.node.title.split(' · ')[0] : edge.node.title;
    return `<a href="#/documents/${esc(edge.node.id)}" tabindex="0" aria-label="${esc(edge.node.title)}"><g class="graph-node ${kind[1]}" transform="translate(${x} ${y * factor})">
      <title>${esc(edge.node.title + ' · ' + edge.basis.join(', '))}</title>
      <rect width="150" height="48" rx="8"/><text x="12" y="20">${esc(shorten(label, 22))}</text><text class="node-small" x="12" y="36">${esc(kind[0])}</text></g></a>`;
  }).join('');
  const latest = overview.audits.flatMap(job => job.changes).find(change => change.id === root.id && revisionChanged(change));
  const centerY = viewHeight / 2 - 39;
  return `<div class="graph-frame ${compact ? 'compact' : ''}" data-graph-frame>
    <svg data-map viewBox="0 0 636 ${viewHeight}" role="group" aria-label="Граф влияния изменений">
      <g data-camera>${connectors}${nodes}<a href="#/documents/${esc(root.id)}" aria-label="${esc(root.title)}">
      <g class="graph-root" transform="translate(228 ${centerY})"><rect width="172" height="78" rx="10"/>
      <text x="86" y="23" text-anchor="middle" class="root-caption">НОРМАТИВНЫЙ ИСТОЧНИК</text>
      <text x="86" y="44" text-anchor="middle">${esc(shorten(root.title, 24))}</text>
      <text x="86" y="62" text-anchor="middle" class="node-small">${latest ? 'Редакция ' + latest.before + ' → ' + latest.after : 'Редакция ' + esc(root.version)}</text>
      </g></a></g>
    </svg>
    ${!edges.length ? '<div class="graph-empty">После аудита здесь появятся связанные страницы</div>' : ''}
    ${compact ? '' : `<div class="zoom-box">${action('Увеличить', 'zoom-in', 'plus', 'icon-only')}${action('Уменьшить', 'zoom-out', 'minus', 'icon-only')}${action('Вписать граф', 'zoom-fit', 'maximize', 'icon-only')}</div>`}</div>`;
}

export const graphLegend = () => `<div class="legend">${[['red','Расхождение'], ['green','Согласовано или исключение'], ['amber','Требует проверки'], ['blue','Нормативный источник']]
  .map(([color,label]) => `<span><i class="dot ${color}"></i>${esc(label)}</span>`).join('')}</div>`;
