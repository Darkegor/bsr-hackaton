import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Analyzer } from './analysis.mjs';
import { escape, blocks, documentRevision } from './content.mjs';
import { defaults, Guardian, configFrom, describe, estimate, findingRevision, publicConfig, steps } from './guardian.mjs';
import { AppError, assertDocumentRevision, makeProvider } from './providers.mjs';
import { changeScenario, resetDemo, scenarios, seedDemo, validateDemoParameters } from './demo.mjs';
import { Store } from './store.mjs';
import { previewImpact, publishImpact, readImpact } from './impact.mjs';
import { converse } from './assistant.mjs';
import { cloudWatch } from './cloud-watch.mjs';
import { Notifications } from './notifications.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const frontend = resolve(root, 'frontend');
const dataset = JSON.parse(await readFile(resolve(root, 'datasets/evaluation.json'), 'utf8'));
const types = { html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const allowedAssets = new Set(['/index.html', '/style.css', '/app.mjs', '/ui.mjs', '/impact.mjs', '/assistant.mjs', '/assistant-edit.mjs']);
const encoding = 'application/json; charset=utf-8';
const parseCase = ([id, title, norm, target, expected, previous]) => {
  const html = text => text.split('|').map((part, i) => `<p>${i + 1}.1. ${escape(part)}</p>`).join('');
  return { id, title, norm: html(norm), target: html(target), expected, previous: previous ? html(previous) : null, date: '2026-01-01' };
};
const inputSizes = body => [body.size ?? 48, body.seed ?? 42];

function respond(res, status, value, type = encoding, options = {}) {
  const isJson = type === encoding;
  const output = isJson ? JSON.stringify(value) : value;
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...options });
  res.end(output);
}

async function payload(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new AppError('Ожидается JSON.', 415);
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 1_500_000) throw new AppError('Запрос превышает 1,5 МБ.', 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new AppError('Некорректный объект JSON.'); }
}

function report(audit, format) {
  const header = ['Категория', 'Статус', 'Нормативный источник', 'Редакция', 'Связанный документ', 'Редакция', 'Цитата источника', 'Цитата документа', 'Обоснование'];
  const data = audit.results.map(row => [row.category, row.kind, row.sourceTitle, row.sourceVersion, row.docTitle, row.docVersion, row.sourceQuote, row.quote, row.reason]);
  if (format === 'csv') {
    const quote = value => {
      const string = String(value ?? '');
      return '"' + (/^[\s]*[=@+\-\t\r]/.test(string) ? "'" : '') + string.replaceAll('"', '""') + '"';
    };
    return '\ufeff' + [header, ...data].map(line => line.map(quote).join(',')).join('\r\n');
  }
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><title>Отчёт Regulation Guardian</title>
    <body><h1>Regulation Guardian</h1><h2>Отчёт аудита</h2><p>${escape(audit.created)} · ${escape(audit.initiator)}</p>
    <p>Проверено пар: ${audit.pairs ?? 0}. Найдено записей: ${data.length}. Изменения: ${audit.changes.length}. Время: ${audit.durationMs ?? 0} мс.</p>
    <table border="1" cellspacing="0" cellpadding="5"><thead><tr>${header.map(s => `<th>${escape(s)}</th>`).join('')}</tr></thead>
    <tbody>${data.map(row => '<tr>' + row.map(s => `<td>${escape(s)}</td>`).join('') + '</tr>').join('')}</tbody></table>
    <p>Чтобы сохранить PDF, выберите «Печать» → «Сохранить как PDF» в браузере.</p></body></html>`;
}

export async function serve({ port = 8787, host = '127.0.0.1', data = resolve(root, '.data'), gmail,
  assistantOllamaModel = process.env.GUARDIAN_ASSISTANT_OLLAMA_MODEL || '', cloudWatchMs = 5000 } = {}) {
  const store = new Store(data);
  const notifications = new Notifications(store, gmail);
  let address;
  const origin = () => `http://127.0.0.1:${Number(process.env.GUARDIAN_PUBLIC_PORT) || address.port}`;
  const guardian = new Guardian(store, job => notifications.capture(job, origin()));
  const live = cloudWatch(guardian, cloudWatchMs);
  const csrf = randomBytes(24).toString('hex');
  const bootId = randomBytes(10).toString('hex');
  const evaluations = new Map();
  let lastEvaluationTrack;
  function getEvaluation(track) {
    const current = track && (evaluations.get(track)?.state ?? store.get('system', 'evaluation', track));
    if (current) return current;
    const stored = store.get('system', 'evaluation', 'latest');
    if (!track) return stored;
    const legacyTrack = stored?.mode === 'local' ? 'local' : 'model';
    return stored && legacyTrack === track ? stored : null;
  }
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const allowedPorts = [address.port, Number(process.env.GUARDIAN_PUBLIC_PORT)].filter(port => port > 0);
      const allowedHosts = allowedPorts.flatMap(port => [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
      if (!allowedHosts.includes(req.headers.host)) throw new AppError('Недопустимый хост.', 403);
      const url = new URL(req.url, 'http://' + req.headers.host);
      const path = url.pathname;
      const method = req.method;
      const post = method === 'POST';
      if (!['GET', 'POST'].includes(method)) throw new AppError('Метод не поддерживается.', 405);
      if (post) {
        if (req.headers.origin && req.headers.origin !== url.origin || req.headers['x-guardian-token'] !== csrf) {
          throw new AppError('Обновите страницу для подтверждения локального сеанса.', 403);
        }
      }
      if (method === 'GET' && (path === '/' || allowedAssets.has(path))) {
        const file = path === '/' ? 'index.html' : path.slice(1);
        return respond(res, 200, await readFile(resolve(frontend, file)), types[file.split('.').at(-1)]);
      }
      const config = guardian.config();
      const scope = guardian.scope();
      const provider = guardian.provider();
      const json = (value, status = 200) => respond(res, status, value);

      if (path === '/api/health' && !post) {
        store.db.prepare('SELECT 1').get();
        return json({ app: 'regulation-guardian', ok: true, bootId, database: 'SQLite', source: config.provider, model: config.aiProvider,
          csrf, assistantOllamaModel, cloudWatch: live.status(scope), setup: config.configured, job: guardian.getJob()?.status ?? 'idle' });
      }
      if (path === '/api/settings' && !post) return json(publicConfig(config));
      if (path === '/api/overview' && !post) return json(guardian.overview());
      if (path === '/api/activity' && !post) return live.subscribe(res, scope);
      if (path === '/api/job' && !post) return json(guardian.getJob());
      if (path === '/api/scenarios' && !post) return json(scenarios.map(({ id, name, short, title }) => ({ id, name, short, title })));
      if (path === '/api/evaluation' && !post) {
        const track = url.searchParams.get('track');
        if (track && !['local', 'model'].includes(track)) throw new AppError('Неизвестный режим оценки.');
        return json(getEvaluation(track || lastEvaluationTrack));
      }
      if (path === '/api/spaces' && !post) return json(await provider.spaces());
      if (path === '/api/notifications' && !post) {
        return json({ ...notifications.settings(scope, url.origin), history: notifications.list(scope) });
      }
      if (path === '/api/notifications/oauth/callback' && !post) {
        let result = 'connected';
        try { await notifications.finishOAuth(url); }
        catch (error) {
          result = 'error';
          if (!(error instanceof AppError)) console.error('[gmail-oauth]', error.name);
        }
        res.writeHead(303, { Location: `/?gmail=${result}#/notifications`, 'Cache-Control': 'no-store' }).end();
        return;
      }

      const findingPath = path.match(/^\/api\/findings\/([\w-]+)(?:\/(preview|decision|apply|rollback))?$/);
      const pagePath = path.match(/^\/api\/documents\/([\w-]+)(?:\/(history|normative|impact))?$/);
      const impactPath = path.match(/^\/api\/impact\/([\w-]+)(?:\/(publish))?$/);
      const auditPath = path.match(/^\/api\/audits\/([\w-]+)\/(json|csv|html)$/);
      if (impactPath && !post && !impactPath[2]) return json(readImpact(guardian, impactPath[1]));
      if (auditPath && !post) {
        const [, id, format] = auditPath;
        const saved = store.get(scope, 'audits', id);
        if (!saved) throw new AppError('Аудит не найден.', 404);
        const journal = store.list(scope, 'journal').filter(row => row.auditId === id)
          .map(({ before, after, ...entry }) => entry);
        const audit = { ...saved, journal };
        if (format === 'json') return respond(res, 200, audit, encoding, { 'Content-Disposition': 'attachment; filename="audit.json"' });
        return respond(res, 200, report(audit, format), format === 'csv' ? 'text/csv; charset=utf-8' : types.html,
          format === 'csv' ? { 'Content-Disposition': 'attachment; filename="audit.csv"' } : {});
      }
      if (findingPath && !post) {
        const [, id, action] = findingPath;
        const record = store.get(scope, 'findings', id);
        if (!record) throw new AppError('Расхождение не найдено.', 404);
        if (!action) return json({ ...record, revisionToken: findingRevision(record) });
        if (action === 'preview') {
          const { row, page, html } = await guardian.preview(id);
          return json({ before: row.quote, after: row.replacement, version: page.version,
            revisionToken: findingRevision(row), text: blocks(html) });
        }
      }
      if (pagePath && !post) {
        const [, id, action] = pagePath;
        if (action === 'history') {
          const version = Number(url.searchParams.get('version'));
          if (Number.isInteger(version) && version > 0) {
            if (config.provider === 'local') {
              const entry = (await provider.history(id)).find(item => item.version === version);
              if (!entry) throw new AppError('Редакция не найдена.', 404);
              return json(describe(entry));
            }
            return json(describe(await provider.get(id, version)));
          }
          return json((await provider.history(id)).map(({ version, updated, note }) => ({ version, updated, note })));
        }
        const page = await provider.get(id);
        const override = store.get(scope, 'normative', id)?.enabled;
        return json({ ...describe(page), body: page.body, revisionToken: documentRevision(page),
          normative: override ?? (page.kind === 'Регламент' || page.labels.includes('normative')) });
      }
      if (!post) throw new AppError('Маршрут не найден.', 404);
      const input = await payload(req);
      if (path === '/api/assistant') {
        const assistantConfig = config.aiProvider === 'local' && assistantOllamaModel
          ? { ...config, aiProvider: 'ollama', model: assistantOllamaModel, aiUrl: 'http://127.0.0.1:11434/v1', aiKey: '' }
          : config;
        const client = new AbortController();
        res.once('close', () => client.abort());
        const signal = AbortSignal.any([client.signal, AbortSignal.timeout(120000)]);
        const stream = input.stream === true;
        const write = row => { if (!res.destroyed) res.write(JSON.stringify(row) + '\n'); };
        if (stream) res.writeHead(200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'
        });
        try {
          const result = await converse(guardian, assistantConfig, input, signal,
            stream ? progress => write({ progress }) : undefined);
          if (!stream) return json(result);
          write({ result });
          return res.end();
        }
        catch (error) {
          if (error.name === 'TimeoutError') error = new AppError('Агент не завершил запрос за две минуты. Уточните вопрос и повторите.', 504);
          if (stream) {
            if (!client.signal.aborted) {
              if (!(error instanceof AppError)) console.error('[assistant]', error.name, error.message);
              write({ error: error instanceof AppError ? error.message : 'Не удалось получить ответ от агента.' });
            }
            return res.end();
          }
          throw error;
        }
      }
      if (path === '/api/notifications') return json(notifications.savePolicy(scope, input));
      if (path === '/api/notifications/oauth') return json({ url: notifications.startOAuth(input, url.origin) });
      if (path === '/api/notifications/test') {
        if (input.confirm !== true) throw new AppError('Подтвердите отправку тестового письма.');
        return json(notifications.test(scope, origin()), 202);
      }
      if (impactPath?.[2] === 'publish') {
        if (input.confirm !== true) throw new AppError('Подтвердите публикацию редакции.');
        const draft = await guardian.exclusive(() => publishImpact(guardian, impactPath[1]));
        if (draft.auditId) return json(draft);
        const job = guardian.start({ sourceId: draft.sourceId, initiator: 'Публикация из предпросмотра' });
        const saved = store.get(scope, 'impact', draft.id);
        store.put(scope, 'impact', draft.id, { ...saved, auditId: job.id });
        return json({ ...draft, auditId: job.id }, 202);
      }
      if (path === '/api/settings') {
        return json(await guardian.exclusive(async () => {
          const updated = configFrom(input, config);
          if (updated.provider !== 'local') {
            const remote = makeProvider(store, updated);
            const space = (await remote.spaces()).find(row => [row.id, row.key].includes(updated.space));
            if (!space) throw new AppError('Выбранное пространство недоступно.');
            updated.space = space.id;
            updated.spaceLabel = space.name || space.key;
          } else updated.spaceLabel = updated.space;
          store.saveSettings({ ...updated, configured: true });
          if (updated.monitor && (!config.monitor || guardian.scope() !== scope)) guardian.lastMonitor = 0;
          return publicConfig({ ...updated, configured: true });
        }));
      }
      if (path === '/api/settings/reset') {
        if (input.confirm !== true) throw new AppError('Подтвердите сброс настроек.');
        return json(await guardian.exclusive(() => {
          notifications.resetSettings();
          guardian.job = null;
          guardian.lastMonitor = Date.now();
          return publicConfig(guardian.config());
        }));
      }
      if (path === '/api/check/source') {
        const pending = configFrom(input, config, 'source');
        const spaces = await makeProvider(store, pending).spaces();
        return json({ ok: true, spaces, provider: pending.provider });
      }
      if (path === '/api/demo/space') {
        if (input.confirm !== true) throw new AppError('Подтвердите создание пространства BSR-DEMO.');
        return json(await guardian.exclusive(async () => {
          const pending = configFrom(input, config, 'source');
          return makeProvider(store, pending).demoSpace();
        }));
      }
      if (path === '/api/check/ai') {
        const pending = configFrom(input, config, 'ai');
        const analyzer = new Analyzer(pending);
        const test = await analyzer.extract({ title: 'Проверка подключения', body: '<p>Стандартные заявки согласуются за 3 рабочих дня.</p>' });
        if (!test.length) throw new AppError('Подключение доступно, но модель не извлекла проверяемое тестовое требование.', 422);
        const vectors = pending.aiProvider !== 'local' && pending.embedding ? await analyzer.embeddings(['тестовый вектор']) : [];
        return json({ ok: true, requirements: test.length, model: pending.model, embeddings: vectors[0]?.length ?? null });
      }
      if (path === '/api/seed') return json(await guardian.exclusive(() => seedDemo(store, provider, config, ...inputSizes(input))));
      if (path === '/api/demo/change') {
        return json(await guardian.exclusive(async () => {
          const template = scenarios.find(row => row.id === input.scenario);
          const snapshot = store.list(scope, 'snapshot').find(row => row.title === template?.title);
          if (!snapshot) throw new AppError('Сначала завершите первичный аудит или синхронизацию.', 409);
          return changeScenario(provider, input.scenario, await provider.get(snapshot.id));
        }));
      }
      if (path === '/api/demo/reset') {
        if (config.provider !== 'local' || input.confirm !== 'BSR-DEMO') {
          throw new AppError('Подтвердите сброс Local Demo Wiki фразой BSR-DEMO.');
        }
        const parameters = inputSizes(input);
        validateDemoParameters(...parameters);
        return json(await guardian.exclusive(async () => {
          const pages = await provider.pages();
          const removed = resetDemo(store, pages);
          guardian.job = null;
          const seeded = await seedDemo(store, provider, config, ...parameters);
          return { removed, ...seeded };
        }));
      }
      if (path === '/api/audit' || path === '/api/sync') return json(guardian.start({
        syncOnly: path.endsWith('sync'), sourceId: input.sourceId,
        initiator: input.recheck ? 'Повторная проверка' : 'Пользователь'
      }), 202);
      if (path === '/api/evaluation') {
        const selected = input.useConfigured === true ? config : defaults;
        const track = selected.aiProvider === 'local' ? 'local' : 'model';
        lastEvaluationTrack = track;
        const existing = evaluations.get(track);
        if (existing?.state.status === 'running') return json(existing.state, 202);
        const controller = new AbortController();
        const entry = { controller, state: { status: 'running', track, mode: selected.aiProvider, model: selected.model,
          processed: 0, total: dataset.length, durationMs: 0, calls: 0 } };
        evaluations.set(track, entry);
        entry.completion = (async () => {
          try {
            const result = await estimate(selected, dataset.map(parseCase), {
              signal: controller.signal, onProgress: progress => Object.assign(entry.state, progress)
            });
            entry.state = { ...result, track, status: 'done' };
            store.transaction(() => {
              store.put('system', 'evaluation', track, entry.state);
              store.put('system', 'evaluation', 'latest', entry.state);
            });
          } catch (error) {
            Object.assign(entry.state, { status: 'failed', error: error instanceof AppError ? error.message : 'Оценка прервалась.' });
          }
        })();
        return json(entry.state, 202);
      }
      if (pagePath) {
        const [, id, action] = pagePath;
        if (action === 'impact') return json(await guardian.exclusive(() => previewImpact(guardian, id, input)), 201);
        if (action === 'normative') {
          if (typeof input.enabled !== 'boolean') throw new AppError('Укажите статус нормативного источника.');
          return json(await guardian.exclusive(async () => {
            assertDocumentRevision(await provider.get(id), input.revisionToken);
            const snapshot = store.get(scope, 'snapshot', id);
            store.put(scope, 'normative', id, { id, enabled: input.enabled });
            if (snapshot) store.put(scope, 'snapshot', id, { ...snapshot, normative: input.enabled });
            return { id, normative: input.enabled };
          }));
        }
        if (!action) {
          if (!Number.isInteger(input.version) || typeof input.body !== 'string' || !input.body.trim()) throw new AppError('Укажите актуальную версию и непустое содержимое.');
          return json(await guardian.exclusive(async () => {
            assertDocumentRevision(await provider.get(id), input.revisionToken);
            const updated = await provider.update(id, input.version, input.body, 'Ручная правка в Regulation Guardian');
            return describe(updated);
          }));
        }
      }
      if (path === '/api/documents') {
        if (config.provider !== 'local') throw new AppError('Новые страницы этого пространства создаются в Confluence.', 403);
        if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200 ||
            typeof input.body !== 'string' || !input.body.trim()) throw new AppError('Введите название и содержимое страницы.');
        return json(await guardian.exclusive(async () => {
          if (input.parent) await provider.get(input.parent);
          return describe(await provider.create({ title: input.title.trim(), body: input.body, parent: input.parent }));
        }));
      }
      if (findingPath) {
        const [, id, action] = findingPath;
        if (action === 'decision') return json(await guardian.exclusive(() => guardian.decision(id, input.action, input.replacement, input.revisionToken)));
        if (action === 'apply' || action === 'rollback') {
          if (input.confirm !== true) throw new AppError('Подтвердите изменение документа.');
          return json(await guardian.exclusive(() => action === 'apply' ?
            guardian.apply(id, input.revisionToken) : guardian.rollback(id, input.revisionToken)));
        }
      }
      if (path === '/api/shutdown') {
        if (guardian.busy) throw new AppError('Дождитесь завершения активной задачи перед остановкой.', 409);
        setImmediate(() => close());
        return json({ ok: true });
      }
      throw new AppError('Маршрут не найден.', 404);
    } catch (error) {
      if (!(error instanceof AppError)) console.error('[server]', error.name, error.code || '', error.message);
      if (!res.headersSent && !res.destroyed) respond(res, error.status ?? 500,
        { error: error instanceof AppError ? error.message : 'Внутренняя ошибка. Проверьте журнал приложения.' });
    }
  });
  server.listen(port, host);
  try { await once(server, 'listening'); }
  catch (error) { store.close(); throw error; }
  address = server.address();
  const monitor = setInterval(() => guardian.monitor().catch(error => console.error('[monitor]', error.name)), 10000).unref();
  const watcher = setInterval(() => live.tick(), Math.min(1000, cloudWatchMs)).unref();
  const mailTimer = setInterval(() => {
    try { notifications.dispatch(guardian.scope()).catch(error => console.error('[mail]', error.name)); }
    catch (error) { console.error('[mail]', error.name); }
  }, 3000).unref();
  let closing;
  function close() {
    if (!closing) {
      clearInterval(monitor);
      clearInterval(watcher);
      clearInterval(mailTimer);
      const activity = live.stop();
      for (const entry of evaluations.values()) entry.controller.abort();
      closing = new Promise((resolve, reject) => server.close(async error => {
        await activity;
        await guardian.running;
        await Promise.all([...evaluations.values()].map(entry => entry.completion));
        await notifications.active;
        store.close();
        if (error) reject(error); else resolve();
      }));
      server.closeIdleConnections();
    }
    return closing;
  }
  return { url: `http://127.0.0.1:${address.port}`, close, guardian };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const running = await serve({ port: Number(process.env.GUARDIAN_PORT || 8787),
    host: process.env.GUARDIAN_BIND || '127.0.0.1', data: process.env.GUARDIAN_DATA || resolve(root, '.data') });
  console.log(`Regulation Guardian: ${running.url}`);
  process.once('SIGINT', () => running.close());
  process.once('SIGTERM', () => running.close());
}
