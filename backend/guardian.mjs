import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Analyzer, actionable, differentRequirements, evidence, extractLocal, findRelated, today } from './analysis.mjs';
import { blocks, documentHash, hash, replaceQuote, textDiff } from './content.mjs';
import { AppError, makeProvider, scopeFor } from './providers.mjs';
import { trackRevision } from './notifications.mjs';

export const steps = ['Получение документов', 'Обнаружение изменений', 'Извлечение требований', 'Поиск связанных страниц',
  'Анализ расхождений', 'Проверка доказательств', 'Подготовка исправлений', 'Завершение'];

export const defaults = {
  provider: 'local', sourceAuth: 'pat', sourceUrl: '', email: '', token: '', space: 'BSR-DEMO', write: false,
  aiProvider: 'local', aiUrl: '', aiKey: '', model: '', embedding: '', monitor: false, watchCloud: false, minutes: 15, relatedLimit: 16,
  configured: false
};

const sourceNames = new Set(['local', 'cloud', 'dc']);
const aiNames = new Set(['local', 'openai', 'openrouter', 'ollama', 'compatible']);
const apiDefaults = { openai: 'https://api.openai.com/v1', openrouter: 'https://openrouter.ai/api/v1', ollama: 'http://127.0.0.1:11434/v1' };

function endpoint(value) {
  let url;
  try { url = new URL(value); } catch { throw new AppError('Укажите полный HTTP(S)-адрес сервиса.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new AppError('Адрес сервиса должен содержать HTTP(S), хост и необязательный путь.');
  }
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new AppError('Для удалённых подключений используйте HTTPS.');
  }
  return url.href.replace(/\/$/, '');
}

export function configFrom(input, existing, mode = 'save') {
  const config = { ...existing };
  for (const [field, defaultValue] of Object.entries(defaults)) {
    if (!(field in input)) continue;
    const value = input[field];
    if (typeof value !== typeof defaultValue || typeof value === 'string' && value.length > 3000) {
      throw new AppError(`Некорректное поле настроек: ${field}.`);
    }
    if (['token', 'aiKey'].includes(field) && value === '') continue;
    config[field] = typeof value === 'string' ? value.trim() : value;
  }
  if (input.clearToken === true) config.token = '';
  if (input.clearAiKey === true) config.aiKey = '';
  if (input.provider && input.provider !== existing.provider && !input.token) config.token = '';
  if (input.sourceAuth && input.sourceAuth !== existing.sourceAuth && !input.token) config.token = '';
  if (input.provider && input.provider !== existing.provider && input.write !== true) config.write = false;
  if (input.aiProvider && input.aiProvider !== existing.aiProvider && !input.aiKey) config.aiKey = '';
  if (!sourceNames.has(config.provider) || !aiNames.has(config.aiProvider) || !['pat', 'basic'].includes(config.sourceAuth)) {
    throw new AppError('Неизвестный тип подключения.');
  }
  if (input.sourceUrl && input.sourceUrl.replace(/\/$/, '') !== existing.sourceUrl && !input.token) config.token = '';
  if (input.aiUrl && input.aiUrl.replace(/\/$/, '') !== existing.aiUrl && !input.aiKey) config.aiKey = '';
  if (mode !== 'ai') {
    if (config.provider === 'local') {
      config.space = 'BSR-DEMO';
      config.write = true;
    } else {
      config.sourceUrl = endpoint(config.sourceUrl);
      if (mode === 'save' && !/^[\w.-]{1,200}$/.test(config.space)) throw new AppError('Выберите пространство документов.');
      if ((config.provider === 'cloud' || config.sourceAuth === 'basic') && (!config.email || !config.token)) {
        throw new AppError('Заполните имя пользователя и токен.');
      }
    }
  }
  if (config.aiProvider !== 'local' && mode !== 'source') {
    config.aiUrl = endpoint(config.aiUrl || apiDefaults[config.aiProvider]);
    if (!config.model) throw new AppError('Укажите название модели LLM.');
    if (mode === 'save' && input.aiConsent !== true && (existing.aiProvider !== config.aiProvider || existing.aiUrl !== config.aiUrl)) {
      throw new AppError('Подтвердите передачу анализируемого содержимого выбранному LLM-провайдеру.');
    }
  }
  if (!Number.isInteger(config.minutes) || config.minutes < 1 || config.minutes > 1440 ||
      !Number.isInteger(config.relatedLimit) || config.relatedLimit < 3 || config.relatedLimit > 60) {
    throw new AppError('Частота мониторинга — 1–1440 мин. Лимит связанных страниц — 3–60.');
  }
  return config;
}

export function publicConfig(config) {
  const { token, aiKey, ...visible } = config;
  return { ...visible, hasToken: Boolean(token), hasAiKey: Boolean(aiKey) };
}

export function describe(page) {
  const { body, generation, ...metadata } = page;
  return { ...metadata, text: blocks(body) };
}

export function findingRevision(row) {
  return hash(JSON.stringify([row.id, row.reviewId ?? row.auditId, row.kind, row.status, row.replacement,
    row.sourceHash, row.docHash, row.sourceVersion, row.docVersion, row.applyId]));
}

function assertFindingRevision(row, revision) {
  if (revision !== findingRevision(row)) {
    throw new AppError('Правка или решение изменились. Обновите страницу и проверьте актуальный вариант.', 409);
  }
}

const activeStatus = finding => !['APPLIED', 'RESOLVED', 'REJECTED', 'WITHDRAWN'].includes(finding.status);
const clock = () => new Date().toISOString();
const byRecent = (a, b) => b.created.localeCompare(a.created);

export class Guardian {
  constructor(store, onAudit) {
    this.store = store;
    this.onAudit = onAudit;
    this.busy = null;
    this.job = null;
    this.lastMonitor = Date.now();
    const interrupted = this.store.get('system', 'service', 'job');
    if (interrupted?.status === 'running') {
      Object.assign(interrupted, { status: 'failed', error: 'Стенд был остановлен до завершения задачи.', ended: clock() });
      this.store.put(interrupted.scope, 'audits', interrupted.id, interrupted);
      this.store.put('system', 'service', 'job', interrupted);
    }
  }

  config() { return this.store.settings() ?? { ...defaults }; }
  scope() { return scopeFor(this.config()); }
  provider() { return makeProvider(this.store, this.config()); }
  ifIdle() {
    if (this.busy) throw new AppError('Дождитесь завершения текущей операции.', 409);
  }
  async exclusive(action) {
    this.ifIdle();
    this.busy = 'write';
    try { return await action(); } finally { this.busy = null; }
  }

  getJob() { return this.job ?? this.store.get('system', 'service', 'job'); }

  start(audit = {}) {
    const operation = audit.syncOnly ? 'sync' : 'audit';
    const sourceId = audit.syncOnly ? null : audit.sourceId ?? null;
    if (sourceId !== null && (typeof sourceId !== 'string' || !/^[\w-]{1,120}$/.test(sourceId))) {
      throw new AppError('Некорректный идентификатор регламента.');
    }
    if (this.busy === 'audit' && this.job.operation === operation && (this.job.sourceId ?? null) === sourceId) return this.job;
    this.ifIdle();
    const config = this.config();
    const scope = scopeFor(config);
    this.busy = 'audit';
    const job = { id: randomUUID(), status: 'running', stage: 0, created: clock(), scope, initiator: audit.initiator ?? 'Пользователь',
      operation, sourceId, aiProvider: config.aiProvider, model: config.model, ...(audit.live ? { live: true } : {}),
      processed: 0, total: 0, results: [], changes: [], documentIds: [] };
    this.job = job;
    this.progress(job, 0);
    this.running = this.run(job, config, audit).catch(error => {
      job.error = error instanceof AppError ? error.message : 'Внутренняя ошибка аудита. Подробности в журнале приложения.';
      if (!(error instanceof AppError)) console.error('[audit]', error.name, error.code || '', error.message);
      this.finish(job, 'failed');
    }).finally(() => { this.busy = null; });
    return job;
  }

  progress(job, stage, properties = {}) {
    Object.assign(job, properties, { stage, stageName: steps[stage] });
    this.store.put('system', 'service', 'job', job);
  }

  finish(job, status) {
    const ended = clock();
    Object.assign(job, { status, ended, durationMs: Date.parse(ended) - Date.parse(job.created) });
    this.store.transaction(() => {
      this.store.put(job.scope, 'audits', job.id, job);
      this.store.put('system', 'service', 'job', job);
      if (status === 'done' && job.operation === 'audit') this.onAudit?.(job);
    });
  }

  async run(job, config, audit) {
    const { scope } = job;
    const provider = makeProvider(this.store, config);
    const analyzer = new Analyzer(config);
    const analysisKey = hash(JSON.stringify([9, config.aiProvider, config.aiUrl, config.model, config.embedding, today()]));
    const loaded = await provider.pages();
    const documents = loaded.map(page => ({ ...page, labels: page.labels ?? [], hash: documentHash(page) }));
    const currentPages = new Map(documents.map(page => [page.id, page]));
    const overrides = new Map(this.store.list(scope, 'normative').map(row => [row.id, row.enabled]));
    const existing = new Map(this.store.list(scope, 'snapshot').map(page => [page.id, page]));
    const allNorms = documents.filter(page => overrides.get(page.id) ??
      (page.labels.includes('normative') || page.kind === 'Регламент'));
    const norms = job.sourceId ? allNorms.filter(page => page.id === job.sourceId) : allNorms;
    if (job.sourceId && !norms.length) throw new AppError('Выбранный нормативный источник не найден.', 404);
    if (job.sourceId) job.sourceTitle = norms[0].title;
    this.progress(job, 1, { total: documents.length, documentIds: documents.map(page => page.id), indexed: documents.length });
    this.store.transaction(() => {
      for (const page of documents) {
        const previous = existing.get(page.id);
        const sameRevision = previous?.version === page.version && previous.hash === page.hash;
        if (!sameRevision) {
          const change = { id: page.id, title: page.title, before: previous?.version ?? null, after: page.version,
            normative: allNorms.includes(page), ...textDiff(previous?.body, page.body) };
          job.changes.push(change);
          trackRevision(this.store, scope, change);
          this.store.put(scope, `snapshot:${page.id}`, `${page.version}:${page.hash}`, page);
        }
        this.store.put(scope, 'snapshot', page.id, { ...page, normative: allNorms.includes(page) });
      }
      for (const page of existing.values()) {
        if (currentPages.has(page.id)) continue;
        this.store.remove(scope, 'snapshot', page.id);
        job.changes.push({ id: page.id, title: page.title, before: page.version, after: null,
          normative: page.normative, ...textDiff(page.body, '') });
      }
      for (const finding of this.store.list(scope, 'findings').filter(activeStatus)) {
        const source = currentPages.get(finding.sourceId);
        const target = currentPages.get(finding.docId);
        if (!source || !target || source.version !== finding.sourceVersion || target.version !== finding.docVersion) continue;
        if (!evidence([finding], source, target).length) {
          this.withdrawFinding(job, finding, 'В одной из цитат нет пункта требования, пригодного для сравнения.');
        } else if (differentRequirements(finding, extractLocal(source), extractLocal(target))) {
          this.withdrawFinding(job, finding, 'Пункты регулируют разные требования. Сравнение снято.');
        }
      }
      this.store.put(scope, 'sync', 'latest', { date: clock(), count: documents.length });
    });
    if (audit.syncOnly) {
      this.progress(job, 7, { processed: documents.length, results: [] });
      this.finish(job, 'done');
      return;
    }
    this.progress(job, 2, { total: norms.length, processed: 0 });
    const requirements = new Map();
    const oldRequirements = new Map();
    const oldPages = new Map();
    const extract = async page => {
      const signature = hash(analysisKey + page.hash);
      const cached = this.store.get(scope, 'requirements', signature);
      if (cached) return cached.rows;
      const rows = await analyzer.extract(page);
      this.store.put(scope, 'requirements', signature, { id: signature, pageId: page.id, rows });
      return rows;
    };
    for (const [index, page] of norms.entries()) {
      const older = this.store.list(scope, `snapshot:${page.id}`)
        .filter(row => row.version < page.version && row.hash !== page.hash).sort((a, b) => b.version - a.version)[0];
      const rows = await extract(page);
      const previous = older ? await extract(older) : [];
      requirements.set(page.id, rows);
      oldRequirements.set(page.id, previous);
      if (older) oldPages.set(page.id, older);
      const semantic = job.changes.find(change => change.id === page.id);
      if (semantic && older) {
        const signature = row => JSON.stringify([row.key, row.value, row.unit, row.scope, row.effective, row.exception]);
        semantic.requirementsChanged = rows.some(row => !previous.some(old => signature(old) === signature(row))) ||
          previous.some(row => !rows.some(current => signature(current) === signature(row)));
      }
      this.progress(job, 2, { processed: index + 1 });
    }
    this.progress(job, 3, { processed: 0 });
    const vectors = new Map();
    if (config.aiProvider !== 'local' && config.embedding) {
      const unknown = [];
      for (const page of documents) {
        const id = hash(analysisKey + page.hash);
        const cached = this.store.get(scope, 'vectors', id);
        if (cached) vectors.set(page.id, cached.vector);
        else unknown.push({ id, page });
      }
      const output = await analyzer.embeddings(unknown.map(({ page }) => (page.title + '\n' + blocks(page.body).join('\n')).slice(0, 9000)));
      unknown.forEach(({ id, page }, index) => {
        vectors.set(page.id, output[index]);
        this.store.put(scope, 'vectors', id, { id, pageId: page.id, vector: output[index] });
      });
    }
    const pairs = norms.flatMap(source => findRelated(source, documents, vectors, { preferLinked: Boolean(job.sourceId) })
      .slice(0, config.relatedLimit).map(row => ({ source, target: row.page, basis: row.basis, sameProcess: row.sameProcess })));
    if (job.sourceId) job.documentIds = [job.sourceId, ...new Set(pairs.map(pair => pair.target.id))];
    this.progress(job, 4, { total: pairs.length, processed: 0, reused: 0 });
    const analyzed = [];
    for (const [index, pair] of pairs.entries()) {
      const { source, target } = pair;
      const previous = oldRequirements.get(source.id);
      const previousPage = oldPages.get(source.id);
      const signature = hash(JSON.stringify([analysisKey, source.id, source.hash, target.id, target.hash, previousPage?.hash, pair.sameProcess]));
      let cache = this.store.get(scope, 'pairs', signature);
      if (!cache) {
        const rows = await analyzer.compare(source, target, requirements.get(source.id), previous,
          { previousPage, sameProcess: pair.sameProcess });
        cache = this.store.put(scope, 'pairs', signature, { id: signature, sourceId: source.id, docId: target.id, rows });
      } else job.reused++;
      analyzed.push({ ...pair, rows: cache.rows });
      this.progress(job, 4, { processed: index + 1 });
    }
    this.progress(job, 5, { processed: 0, total: analyzed.length });
    const edges = [];
    for (const [index, pair] of analyzed.entries()) {
      const { source, target } = pair;
      const rows = evidence(pair.rows, source, target);
      analyzer.rejected += pair.rows.length - rows.length;
      pair.rows = rows;
      const kind = rows.find(row => actionable.has(row.kind))?.kind || rows.find(row => row.kind === 'AMBIGUOUS')?.kind ||
        rows.find(row => row.kind === 'INSUFFICIENT_DATA')?.kind || rows[0]?.kind || '';
      edges.push({ id: hash(source.id + ':' + target.id), sourceId: source.id, docId: target.id, basis: pair.basis, kind });
      this.progress(job, 5, { processed: index + 1 });
    }
    this.progress(job, 6, { processed: 0, total: analyzed.length });
    const findings = analyzed.flatMap(({ source, target, rows }) => rows.filter(row => row.kind !== 'CONSISTENT').map(row => {
      const id = hash(JSON.stringify([source.id, target.id, row.category, row.sourceClause || row.sourceQuote, row.clause || row.quote])).slice(0, 28);
      const old = this.store.get(scope, 'findings', id);
      const same = old?.sourceHash === source.hash && old?.docHash === target.hash && old.kind === row.kind;
      const proposal = row.replacement.trim() && row.replacement !== row.quote && replaceQuote(target.body, row.quote, row.replacement) !== null
        ? row.replacement : '';
      const replacement = same && old.edited ? old.replacement : proposal;
      const preserveStatus = same && !['RESOLVED', 'APPLIED', 'WITHDRAWN'].includes(old.status) &&
        (old.status !== 'APPROVED' || replacement === old.replacement);
      return { ...row, id, sourceId: source.id, docId: target.id, sourceVersion: source.version, docVersion: target.version,
        sourceHash: source.hash, docHash: target.hash, sourceTitle: source.title, docTitle: target.title, owner: target.owner,
        sourceBodyHash: hash(source.body), docBodyHash: hash(target.body),
        sourceGeneration: source.generation, docGeneration: target.generation,
        reviewId: same ? old.reviewId ?? old.auditId : randomUUID(),
        sourceUrl: source.url, docUrl: target.url, sourceUpdated: source.updated, docUpdated: target.updated,
        auditId: job.id, sourceEffective: source.effective, docEffective: target.effective,
        replacement, verified: true, edited: same && old.edited,
        severity: actionable.has(row.kind) ? row.category === 'Проверка безопасности' ? 'Критическая' : 'Высокая' : 'Средняя',
        status: preserveStatus ? old.status : 'OPEN',
        created: same ? old.created : clock() };
    }));
    this.store.transaction(() => {
      const current = new Set(findings.map(row => row.id));
      const remaining = this.store.list(scope, 'findings').filter(row => !job.sourceId || row.sourceId === job.sourceId);
      job.resolved = [];
      for (const old of remaining) {
        if (current.has(old.id) || ['RESOLVED', 'REJECTED', 'WITHDRAWN'].includes(old.status)) continue;
        const pair = analyzed.find(row => row.source.id === old.sourceId && row.target.id === old.docId);
        if (pair && activeStatus(old) && actionable.has(old.kind) && old.uncertainty === 'Вывод LLM') {
          this.withdrawFinding(job, old, 'При повторном сравнении противоречие не подтвердилось.');
          continue;
        }
        const checked = Boolean(pair?.rows.some(row => row.kind === 'CONSISTENT' &&
          (row.category === old.category || row.sourceQuote === old.sourceQuote) &&
          (row.clause && row.clause === old.clause || row.quote === old.replacement)));
        const status = checked ? 'RESOLVED' : 'REVIEW';
        this.store.put(scope, 'findings', old.id, { ...old, status, verifiedResolution: checked, recheckAuditId: job.id });
        if (checked && actionable.has(old.kind)) job.resolved.push(old.id);
      }
      for (const finding of findings) {
        if (remaining.find(row => row.id === finding.id)?.status === 'APPLIED') job.regression = (job.regression ?? 0) + 1;
        this.store.put(scope, 'findings', finding.id, finding);
      }
      if (job.sourceId) {
        for (const edge of this.store.list(scope, 'edges')) {
          if (edge.sourceId === job.sourceId) this.store.remove(scope, 'edges', edge.id);
        }
      } else this.store.clear(scope, 'edges');
      for (const edge of edges) this.store.put(scope, 'edges', edge.id, edge);
      job.results = findings.map(row => ({ ...row }));
      job.newFindings = findings.filter(row => actionable.has(row.kind) && !remaining.some(old => old.id === row.id &&
        old.docHash === row.docHash && old.sourceHash === row.sourceHash)).length;
    });
    this.progress(job, 7, { processed: analyzed.length, pairs: pairs.length, llmCalls: analyzer.calls, tokens: analyzer.tokens,
      rejected: analyzer.rejected, ruleCorrections: analyzer.ruleCorrections });
    this.finish(job, 'done');
  }

  withdrawFinding(job, row, reviewReason) {
    this.store.put(job.scope, 'findings', row.id, { ...row, status: 'WITHDRAWN', verified: false, reviewReason,
      reviewId: randomUUID(), recheckAuditId: job.id });
  }

  async preview(id) {
    const scope = this.scope();
    const row = this.store.get(scope, 'findings', id);
    if (!row) throw new AppError('Расхождение не найдено.', 404);
    const provider = this.provider();
    const [page, source] = await Promise.all([provider.get(row.docId), provider.get(row.sourceId)]);
    if (row.status === 'WITHDRAWN' || row.uncertainty === 'Вывод LLM' || !evidence([row], source, page).length) {
      throw new AppError('Для этой правки недостаточно подтверждённых доказательств. Запустите повторный аудит.', 409);
    }
    if (page.version !== row.docVersion || source.version !== row.sourceVersion ||
      row.docGeneration && page.generation !== row.docGeneration ||
      row.sourceGeneration && source.generation !== row.sourceGeneration ||
      row.docBodyHash && hash(page.body) !== row.docBodyHash || row.sourceBodyHash && hash(source.body) !== row.sourceBodyHash ||
      !blocks(source.body).some(text => text.includes(row.sourceQuote))) {
      throw new AppError('Документы изменились после анализа. Запустите повторный аудит.', 409);
    }
    const html = row.replacement && replaceQuote(page.body, row.quote, row.replacement);
    if (!html) throw new AppError('Фрагмент нельзя заменить однозначно. Уточните правку или отредактируйте документ вручную.', 409);
    return { row, page, html };
  }

  async decision(id, action, replacement, revision) {
    const scope = this.scope();
    const row = this.store.get(scope, 'findings', id);
    if (!row) throw new AppError('Расхождение не найдено.', 404);
    assertFindingRevision(row, revision);
    const allowed = { accept: 'APPROVED', edit: 'OPEN', reject: 'REJECTED', defer: 'DEFERRED', confirm: 'CONFIRMED' };
    if (!(Object.hasOwn(allowed, action)) || ['APPLIED', 'RESOLVED', 'WITHDRAWN'].includes(row.status)) throw new AppError('Решение недоступно.');
    if (['accept', 'edit'].includes(action) && row.uncertainty === 'Вывод LLM') {
      throw new AppError('Сначала подтвердите расхождение повторным аудитом.', 409);
    }
    if (['accept', 'edit'].includes(action) && !actionable.has(row.kind) || action === 'confirm' && row.kind !== 'EXCEPTION') {
      throw new AppError('Это действие неприменимо к данной категории.');
    }
    if (action === 'edit' && (typeof replacement !== 'string' || !replacement.trim() || replacement.length > 16000 ||
        replacement.trim() === row.quote)) throw new AppError('Введите новый непустой текст фрагмента.');
    if (action === 'accept' && !row.replacement) throw new AppError('Сначала укажите точечную замену.');
    const next = { ...row, status: allowed[action], reviewId: randomUUID() };
    if (action === 'edit') Object.assign(next, { replacement: replacement.trim(), edited: true });
    this.store.transaction(() => {
      this.store.put(scope, 'findings', id, next);
      this.journal(scope, next, action);
    });
    return next;
  }

  journal(scope, row, action, data = {}) {
    const id = randomUUID();
    return this.store.put(scope, 'journal', id, {
      id, action, created: clock(), findingId: row.id, docId: row.docId, sourceId: row.sourceId, auditId: row.auditId, ...data
    });
  }

  async apply(id, revision) {
    const scope = this.scope();
    const row = this.store.get(scope, 'findings', id);
    if (!row) throw new AppError('Расхождение не найдено.', 404);
    if (row.status === 'APPLIED' && typeof revision === 'string' && revision === row.appliedFrom) return row;
    assertFindingRevision(row, revision);
    if (row.status === 'APPLIED') return row;
    if (row.status !== 'APPROVED') throw new AppError('Сначала согласуйте правку.', 409);
    const provider = this.provider();
    const pending = this.store.list(scope, 'journal').filter(entry => entry.findingId === id && entry.action === 'apply-pending' &&
      (entry.revisionToken === revision || !entry.revisionToken && entry.beforeVersion === row.docVersion &&
        replaceQuote(entry.before, row.quote, row.replacement) === entry.after))
      .sort(byRecent)[0];
    if (pending) {
      const current = await provider.get(row.docId);
      if (current.version === pending.beforeVersion + 1 && current.body === pending.after) {
        return this.completeApply(scope, row, pending, current.version, revision);
      }
    }
    const { page, html } = await this.preview(id);
    // Keep the intended write in SQLite before calling the external API.
    const operation = pending?.beforeVersion === page.version && pending.after === html ? pending :
      this.journal(scope, row, 'apply-pending', { before: page.body, after: html, beforeVersion: page.version, revisionToken: revision });
    const updated = await provider.update(page.id, page.version, html, 'Regulation Guardian: согласованная правка');
    return this.completeApply(scope, row, operation, updated.version, revision);
  }

  completeApply(scope, row, operation, version, revision) {
    return this.store.transaction(() => {
      this.store.put(scope, 'journal', operation.id, { ...operation, action: 'apply', version });
      return this.store.put(scope, 'findings', row.id, { ...row, status: 'APPLIED', applyId: operation.id, appliedVersion: version, appliedFrom: revision });
    });
  }

  async rollback(id, revision) {
    const scope = this.scope();
    const row = this.store.get(scope, 'findings', id);
    if (!row) throw new AppError('Расхождение не найдено.', 404);
    assertFindingRevision(row, revision);
    const record = this.store.list(scope, 'journal').filter(entry => entry.findingId === id && ['apply', 'apply-pending'].includes(entry.action))
      .sort(byRecent)[0];
    if (!record) throw new AppError('Сохранённое исправление не найдено.', 409);
    const provider = this.provider();
    const page = await provider.get(record.docId);
    if (page.version !== (record.version ?? record.beforeVersion + 1) || page.body !== record.after) {
      throw new AppError('Страница получила новую редакцию. Автоматический откат недоступен.', 409);
    }
    const updated = await provider.update(page.id, page.version, record.before, 'Regulation Guardian: откат правки');
    this.store.transaction(() => {
      this.journal(scope, row, 'rollback', { version: updated.version });
      this.store.put(scope, 'findings', row.id, { ...row, status: 'OPEN', verifiedResolution: false,
        applyId: null, appliedVersion: null, appliedFrom: null, reviewId: randomUUID() });
      for (const edge of this.store.list(scope, 'edges')) {
        if (edge.docId === page.id || edge.sourceId === page.id) {
          this.store.put(scope, 'edges', edge.id, { ...edge, kind: 'INSUFFICIENT_DATA' });
        }
      }
    });
    return updated;
  }

  overview() {
    const scope = this.scope();
    const docs = this.store.list(scope, 'snapshot');
    const findings = this.store.list(scope, 'findings').sort(byRecent);
    const journals = this.store.list(scope, 'journal');
    const audits = this.store.list(scope, 'audits').sort(byRecent).map(audit => ({ ...audit,
      decisions: journals.filter(entry => entry.auditId === audit.id).map(({ action, findingId, created }) => ({ action, findingId, created }))
    }));
    const lastAudit = audits.find(row => row.status === 'done' && row.operation === 'audit');
    const open = findings.filter(row => activeStatus(row) && actionable.has(row.kind));
    const exceptions = findings.filter(row => activeStatus(row) && row.kind === 'EXCEPTION');
    const unverified = findings.filter(row => actionable.has(row.kind) && !['RESOLVED', 'REJECTED', 'WITHDRAWN'].includes(row.status));
    const numerator = docs.filter(doc => doc.kind !== 'Раздел' && !unverified.some(row => row.docId === doc.id)).length;
    const denominator = docs.filter(doc => doc.kind !== 'Раздел').length;
    return {
      source: this.config().provider, space: this.config().space, synced: this.store.get(scope, 'sync', 'latest'),
      docs: docs.length, norms: docs.filter(page => page.normative).length, open: open.length, exceptions: exceptions.length,
      resolved: findings.filter(row => row.status === 'RESOLVED' && row.verifiedResolution && actionable.has(row.kind)).length,
      score: lastAudit && denominator ? Math.round(numerator / denominator * 100) : null,
      lastAudit: lastAudit ?? null, findings, documents: docs.map(describe), edges: this.store.list(scope, 'edges'), audits
    };
  }

  async monitor() {
    const config = this.config();
    if (!config.configured || !config.monitor || this.busy || (config.provider === 'cloud' && config.watchCloud) ||
      Date.now() - this.lastMonitor < config.minutes * 60000) return;
    this.lastMonitor = Date.now();
    this.start({ initiator: 'Мониторинг' });
  }
}

export async function estimate(config, cases, { signal, onProgress } = {}) {
  const analyzer = new Analyzer(config, signal);
  const begin = performance.now();
  const results = [];
  let truePositive = 0;
  let falsePositive = 0;
  let falseNegative = 0;
  let exceptionCount = 0;
  let correctlyRecognized = 0;
  let citations = 0;
  let verifiedCitations = 0;
  for (const item of cases) {
    signal?.throwIfAborted();
    const start = performance.now();
    const source = { title: item.title, body: item.norm, labels: ['normative'] };
    const target = { title: 'Связанный документ', body: item.target, labels: [] };
    const previousPage = item.previous ? { ...source, body: item.previous } : undefined;
    const previous = previousPage ? await analyzer.extract(previousPage) : [];
    const extracted = await analyzer.extract(source);
    const findings = await analyzer.compare(source, target, extracted, previous, { date: item.date, previousPage });
    const expected = [...item.expected].sort();
    const observed = findings.map(row => row.kind).sort();
    const positives = expected.filter(kind => actionable.has(kind)).length;
    const found = observed.filter(kind => actionable.has(kind)).length;
    truePositive += Math.min(positives, found);
    falseNegative += Math.max(0, positives - found);
    falsePositive += Math.max(0, found - positives);
    const exceptions = expected.filter(kind => kind === 'EXCEPTION').length;
    exceptionCount += exceptions;
    correctlyRecognized += Math.min(exceptions, observed.filter(kind => kind === 'EXCEPTION').length);
    citations += findings.length;
    verifiedCitations += evidence(findings, source, target).length;
    results.push({ id: item.id, title: item.title, expected, observed, correct: expected.join() === observed.join(),
      durationMs: Math.round(performance.now() - start), citations: findings.length });
    onProgress?.({ processed: results.length, durationMs: Math.round(performance.now() - begin), calls: analyzer.calls });
  }
  const precision = truePositive / (truePositive + falsePositive) || 0;
  const recall = truePositive / (truePositive + falseNegative) || 0;
  const durationMs = Math.round(performance.now() - begin);
  return { created: clock(), mode: config.aiProvider, model: config.model, cases: results, durationMs,
    meanMs: Math.round(durationMs * 100 / results.length) / 100, precision, recall, f1: 2 * precision * recall / (precision + recall) || 0,
    exceptionAccuracy: exceptionCount ? correctlyRecognized / exceptionCount : null,
    citationAccuracy: citations ? verifiedCitations / citations : null, citationPairs: citations,
    found: truePositive + falsePositive, missed: falseNegative, falsePositive, calls: analyzer.calls, tokens: analyzer.tokens };
}
