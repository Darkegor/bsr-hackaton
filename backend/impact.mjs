import { randomUUID } from 'node:crypto';
import { Analyzer, actionable, findRelated } from './analysis.mjs';
import { blocks, documentHash, hash, replaceQuote } from './content.mjs';
import { AppError, assertDocumentRevision } from './providers.mjs';
import { trackRevision } from './notifications.mjs';

const rowKey = row => JSON.stringify([row.category, row.clause || row.quote]);
const revision = page => hash(JSON.stringify([page.version, documentHash(page)]));
const corpusKey = pages => hash(JSON.stringify(pages.map(page => [page.id, revision(page)])
  .sort(([a], [b]) => a.localeCompare(b))));

function getDraft(store, scope, id) {
  const draft = store.get(scope, 'impact', id);
  if (!draft) throw new AppError('Предпросмотр не найден в выбранном пространстве.', 404);
  return draft;
}

export function visibleDraft(draft) {
  const { body, sourceFingerprint, corpus, ...visible } = draft;
  return visible;
}

export function readImpact(guardian, id) {
  return visibleDraft(getDraft(guardian.store, guardian.scope(), id));
}

const pageRecord = (page, basis) => ({
  docId: page.id, title: page.title, url: page.url, owner: page.owner || '', version: page.version, basis
});

export async function previewImpact(guardian, id, input, { signal } = {}) {
  const { version, quote, replacement } = input;
  if (!Number.isInteger(version) || typeof quote !== 'string' || typeof replacement !== 'string' ||
      !quote.trim() || !replacement.trim() || quote.length > 15000 || replacement.length > 15000 ||
      quote.trim() === replacement.trim()) throw new AppError('Укажите редакцию, исходный пункт и новый текст.');
  const scope = guardian.scope();
  const provider = guardian.provider();
  const config = guardian.config();
  const source = await provider.get(id);
  if (source.version !== version) throw new AppError('Регламент уже изменился. Откройте свежую редакцию.', 409);
  assertDocumentRevision(source, input.revisionToken);
  const override = guardian.store.get(scope, 'normative', id)?.enabled;
  if (!(override ?? (source.kind === 'Регламент' || source.labels?.includes('normative')))) {
    throw new AppError('Предпросмотр последствий доступен для нормативного источника.', 422);
  }
  const body = replaceQuote(source.body, quote.trim(), replacement.trim());
  if (body === null) throw new AppError('Исходный пункт нельзя однозначно заменить с сохранением разметки.', 422);
  const published = await provider.pages();
  const indexed = published.find(page => page.id === source.id);
  if (indexed?.version !== version || hash(indexed.body) !== hash(source.body)) {
    throw new AppError('Регламент изменился во время чтения. Повторите предпросмотр.', 409);
  }
  const changed = { ...source, body };
  signal?.throwIfAborted();
  const analyzer = new Analyzer(config, signal);
  const baseline = await analyzer.extract(source);
  const changedRules = await analyzer.extract(changed);
  const vectors = new Map();
  if (config.aiProvider !== 'local' && config.embedding) {
    const candidates = published.filter(page => page.id !== source.id);
    const vectorPages = [changed, ...candidates];
    const output = await analyzer.embeddings(vectorPages.map(page => (page.title + '\n' + blocks(page.body).join('\n')).slice(0, 9000)));
    vectorPages.forEach((page, index) => vectors.set(page.id, output[index]));
  }
  const related = findRelated(changed, published, vectors, { preferLinked: true });
  const selection = related.slice(0, config.relatedLimit);
  const results = [];
  for (const { page, basis, sameProcess } of selection) {
    signal?.throwIfAborted();
    const before = await analyzer.compare(source, page, baseline, [], { sameProcess });
    const after = await analyzer.compare(changed, page, changedRules, baseline, { previousPage: source, sameProcess });
    const prior = new Map(before.map(row => [rowKey(row), row]));
    const current = new Map(after.map(row => [rowKey(row), row]));
    for (const [key, row] of current) {
      const old = prior.get(key);
      let outcome;
      if (actionable.has(row.kind)) outcome = actionable.has(old?.kind) ? 'existing' : 'new';
      else if (row.kind === 'EXCEPTION') outcome = 'exception';
      else if (row.kind === 'CONSISTENT' && actionable.has(old?.kind)) outcome = 'resolved';
      else if (['AMBIGUOUS', 'INSUFFICIENT_DATA'].includes(row.kind)) outcome = 'review';
      if (outcome) results.push({ ...pageRecord(page, basis), ...row, outcome, beforeKind: old?.kind ?? null });
    }
    for (const [key, row] of prior) {
      if (actionable.has(row.kind) && !current.has(key)) {
        results.push({ ...pageRecord(page, basis), ...row, outcome: 'review', kind: 'INSUFFICIENT_DATA',
          beforeKind: row.kind, reason: 'В черновике не удалось подтвердить, что прежнее расхождение устранено.' });
      }
    }
  }
  const draft = { id: randomUUID(), sourceId: id, title: source.title, url: source.url, version, body,
    quote: quote.trim(), replacement: replacement.trim(), sourceFingerprint: revision(source), corpus: corpusKey(published),
    created: new Date().toISOString(), status: 'preview', checked: selection.length, available: related.length,
    results, modelCalls: analyzer.calls };
  guardian.store.put(scope, 'impact', draft.id, draft);
  return visibleDraft(draft);
}

export async function publishImpact(guardian, id) {
  const scope = guardian.scope();
  const { store } = guardian;
  const provider = guardian.provider();
  const config = guardian.config();
  const draft = getDraft(store, scope, id);
  if (draft.status === 'published') return visibleDraft(draft);
  if (config.provider !== 'local' && !config.write) throw new AppError('Включите запись в выбранное пространство.', 403);
  const source = await provider.get(draft.sourceId);
  const recovered = draft.status === 'publishing' && source.version === draft.version + 1 &&
    (source.body === draft.body || JSON.stringify(blocks(source.body)) === JSON.stringify(blocks(draft.body)));
  if (!recovered) {
    if (revision(source) !== draft.sourceFingerprint ||
        !(store.get(scope, 'normative', source.id)?.enabled ?? (source.kind === 'Регламент' || source.labels?.includes('normative')))) {
      throw new AppError('Регламент или его статус изменился. Постройте новый прогноз.', 409);
    }
    if (corpusKey(await provider.pages()) !== draft.corpus) {
      throw new AppError('Документы пространства изменились. Постройте новый прогноз.', 409);
    }
    // Persist the attempt before the remote write so a lost response can be reconciled.
    const pending = { ...draft, status: 'publishing' };
    store.put(scope, 'impact', draft.id, pending);
    await provider.update(source.id, draft.version, draft.body, 'Regulation Guardian: публикация после предпросмотра');
  }
  const published = { ...draft, status: 'published', publishedVersion: draft.version + 1, publishedAt: new Date().toISOString() };
  store.transaction(() => {
    store.put(scope, 'impact', draft.id, published);
    trackRevision(store, scope, { id: source.id, title: source.title, before: draft.version, after: draft.version + 1,
      added: [draft.replacement], removed: [draft.quote], normative: true });
  });
  return visibleDraft(published);
}
