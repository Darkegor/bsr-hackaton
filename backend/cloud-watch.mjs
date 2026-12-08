import { randomUUID } from 'node:crypto';
import { actionable } from './analysis.mjs';

const link = (page, id) => '#/' + page + '/' + encodeURIComponent(id);
const problem = row => actionable.has(row.kind) && !['APPLIED', 'RESOLVED', 'REJECTED', 'WITHDRAWN'].includes(row.status);
const enabled = config => config.configured && config.monitor && config.watchCloud && config.provider === 'cloud';

function retryDelay(value) {
  const ms = value && (Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - Date.now());
  return Math.max(15000, Number.isFinite(ms) ? ms : 0);
}

export function cloudWatch(guardian, intervalMs) {
  const controller = new AbortController();
  const subscribers = new Set();
  let events = [];
  let scope;
  const pending = new Map();
  let running;
  let next = 0;
  let retrying = false;
  let checkedAt;
  let lastError;
  let heartbeat = 0;

  function send(res, row) { res.write('data: ' + JSON.stringify(row) + '\n\n'); }
  function emit(type, payload) {
    const row = { id: randomUUID(), type, at: new Date().toISOString(), ...payload };
    events.push(row);
    if (events.length > 30) events.shift();
    for (const entry of subscribers) if (entry.scope === scope && !entry.res.destroyed) send(entry.res, row);
  }
  function subscribe(res, currentScope) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write(': guardian\n\n');
    const entry = { res, scope: currentScope };
    subscribers.add(entry);
    if (currentScope === scope) for (const row of events) send(res, row);
    res.once('close', () => subscribers.delete(entry));
  }

  async function check() {
    const config = guardian.config();
    if (!enabled(config)) return;
    if (scope !== guardian.scope()) {
      scope = guardian.scope();
      pending.clear();
      events = [];
      retrying = false;
      checkedAt = undefined;
      lastError = undefined;
    }
    const startedScope = scope;
    const pages = await guardian.provider().cloudVersions(controller.signal);
    if (controller.signal.aborted || startedScope !== guardian.scope() || !enabled(guardian.config())) return;
    checkedAt = new Date().toISOString();
    lastError = undefined;
    const indexed = new Map(guardian.store.list(scope, 'snapshot').map(page => [page.id, page]));
    const initialized = Boolean(guardian.store.get(scope, 'sync', 'latest'));
    for (const page of pages) {
      if (!initialized) break;
      const before = indexed.get(page.id)?.version;
      if (before === page.version || pending.get(page.id)?.after === page.version) continue;
      const change = { ...page, before, after: page.version };
      pending.set(page.id, change);
      emit('change', { text: before ? `В Confluence изменился документ «${page.title}». Редакция ${before} → ${page.version}. Проверяю связанные страницы.` :
        `В Confluence появилась страница «${page.title}». Проверяю, с какими регламентами она связана.`,
        links: [{ title: page.title, href: link('documents', page.id) }] });
    }
    if (guardian.busy || (!pending.size && initialized)) return;
    const changes = [...pending.values()];
    const job = guardian.start({ initiator: 'Мониторинг Cloud', live: true });
    await guardian.running;
    if (controller.signal.aborted || startedScope !== guardian.scope()) return;
    if (job.status !== 'done') {
      next = Date.now() + 15000;
      if (!retrying) emit('result', { text: `Проверка изменения не завершилась. ${job.error || 'Повторю автоматически.'}`, links: [] });
      retrying = true;
      return;
    }
    retrying = false;
    const ids = new Set(changes.map(row => row.id));
    const rows = job.results.filter(row => (!ids.size || ids.has(row.sourceId) || ids.has(row.docId)) && (problem(row) || row.kind === 'EXCEPTION'));
    const impacted = new Set(rows.filter(problem).map(row => row.docId)).size;
    const exceptions = new Set(rows.filter(row => row.kind === 'EXCEPTION').map(row => row.docId)).size;
    const links = rows.slice(0, 7).map(row => ({ title: row.docTitle, href: link('findings', row.id),
      note: row.kind === 'EXCEPTION' ? 'Допустимое исключение' : row.kind === 'OUTDATED' ? 'Устарело' : 'Противоречие' }));
    const title = changes.length === 1 ? `«${changes[0].title}»` : changes.length ? `${changes.length} документов` : 'текущее пространство';
    emit('result', { text: rows.length ? `Проверила ${title}. Документов с расхождениями: ${impacted}. Допустимых исключений: ${exceptions}.` :
      `Проверила ${title}. По сравнению с регламентами расхождений не обнаружила.`,
    links: [...links, { title: 'История аудитов', href: '#/history' }] });
    pending.clear();
  }

  function tick() {
    if (Date.now() >= heartbeat) {
      heartbeat = Date.now() + 20000;
      for (const { res } of subscribers) if (!res.destroyed) res.write(': heartbeat\n\n');
    }
    if (running || controller.signal.aborted || Date.now() < next) return;
    next = Date.now() + intervalMs;
    running = check().catch(error => {
      if (controller.signal.aborted) return;
      next = Date.now() + retryDelay(error.retryAfter);
      lastError = error.status ?? 'unavailable';
      if (!retrying && scope) emit('result', { text: 'Не удалось проверить версии в Confluence. Повторю автоматически.', links: [] });
      retrying = true;
    }).finally(() => { running = undefined; });
  }
  function stop() {
    controller.abort();
    for (const { res } of subscribers) res.end();
    subscribers.clear();
    return running;
  }
  return { tick, subscribe, stop, status: current => current === scope ? { checkedAt, error: lastError } : {} };
}
