import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { serve } from '../backend/server.mjs';

const directory = await mkdtemp(resolve(process.env.GUARDIAN_TEST_DIR || tmpdir(), 'rg-llm-'));
const service = await serve({ port: 0, data: directory });
try {
  const health = await (await fetch(service.url + '/api/health')).json();
  async function api(path, body) {
    const r = await fetch(service.url + '/api/' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'x-guardian-token': health.csrf, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await r.json();
    assert.ok(r.ok, JSON.stringify(data));
    return data;
  }
  const config = { provider: 'local', aiProvider: 'ollama',
    aiUrl: process.env.GUARDIAN_OLLAMA_URL || 'http://127.0.0.1:11434/v1',
    model: process.env.GUARDIAN_OLLAMA_MODEL || 'qwen2.5:7b', aiConsent: true };
  console.log('Подключение:', await api('check/ai', config));
  await api('settings', config);
  const source = await api('documents', { title: 'Согласование заявок',
    body: '<p>2.1. Стандартные заявки согласуются не позднее 3 рабочих дней.</p><p>2.2. Для нестандартных заявок срок согласования 5 рабочих дней является допустимым исключением.</p>' });
  const revision = await api('documents/' + source.id);
  await api('documents/' + source.id + '/normative', { enabled: true, revisionToken: revision.revisionToken });
  for (const [title, body] of [
    ['Срок для типовых заявок', '<p>1.1. На согласование типового запроса отводится пять рабочих дней.</p>'],
    ['Порядок нестандартных заявок', '<p>1.1. Нестандартные заявки согласуются в течение 5 рабочих дней.</p>']
  ]) await api('documents', { title, body: body + `<p><a data-page="${source.id}">Согласование заявок</a></p>` });
  const purchases = await api('documents', { title: 'Лимиты закупок',
    body: '<p>2.1. Лимит закупки оборудования — 60 000 рублей.</p>' });
  const purchasesRevision = await api('documents/' + purchases.id);
  await api('documents/' + purchases.id + '/normative', { enabled: true, revisionToken: purchasesRevision.revisionToken });
  const training = await api('documents', { title: 'Лимит закупки обучения',
    body: '<p>1.1. Лимит закупки на обучение — 100 000 рублей.</p>' +
      `<p><a data-page="${purchases.id}">Лимиты закупок</a></p>` });
  const equipment = await api('documents', { title: 'Лимит закупки оборудования',
    body: '<p>1.1. Лимит закупки оборудования — 100 000 рублей.</p>' +
      `<p><a data-page="${purchases.id}">Лимиты закупок</a></p>` });
  await api('audit', {});
  await service.guardian.running;
  const job = await api('job');
  console.log(JSON.stringify({ status: job.status, error: job.error, pairs: job.pairs, calls: job.llmCalls, tokens: job.tokens,
    rejected: job.rejected, ruleCorrections: job.ruleCorrections,
    results: job.results.map(row => [row.kind, row.docTitle, row.sourceQuote, row.quote, row.replacement]) }, null, 2));
  assert.equal(job.status, 'done');
  assert.ok(job.llmCalls > 0);
  assert.ok(job.results.some(row => row.docId === equipment.id && row.kind === 'CONFLICT' && row.verified));
  assert.ok(job.results.some(row => row.sourceId === source.id && row.kind === 'CONFLICT' && row.verified));
  assert.ok(job.results.some(row => row.kind === 'EXCEPTION' && row.verified));
  assert.ok(job.results.every(row => row.sourceId !== purchases.id || row.docId !== training.id));
} finally {
  await service.close();
  await rm(directory, { recursive: false }).catch(async () => {
    // The test owns this unique directory and its known SQLite files.
    for (const file of ['guardian.sqlite', 'guardian.sqlite-shm', 'guardian.sqlite-wal', 'secrets.key']) {
      await rm(resolve(directory, file), { force: true });
    }
    const { rmdir } = await import('node:fs/promises');
    await rmdir(directory);
  });
}
