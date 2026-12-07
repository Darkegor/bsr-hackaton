import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Confluence } from '../backend/providers.mjs';
import { Analyzer } from '../backend/analysis.mjs';
import { setup } from './helpers.mjs';

async function fixture(t, routes) {
  const seen = [];
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
      const incoming = { method: req.method, path: url.pathname, params: Object.fromEntries(url.searchParams),
        auth: req.headers.authorization, body };
      seen.push(incoming);
      const reply = await routes(incoming) ?? { status: 404 };
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
      res.end(JSON.stringify(reply.data ?? {}));
    } catch (error) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

test('Data Center REST contract covers PAT, context path, paginate, space, create, update and stale version', async t => {
  let version = 3;
  const page = (id = '11', space = 'BSRDEMO') => ({ id, title: 'Регламент', space: { key: space },
    body: { storage: { value: '<p>Требование</p>' } }, metadata: { labels: { results: [{ name: 'normative' }] } },
    version: { number: version, when: '2026-03-04', by: { displayName: 'Владелец' } }, _links: { webui: '/pages/viewpage.action?pageId=' + id } });
  const mock = await fixture(t, ({ method, path, body, params }) => {
    if (path === '/confluence/rest/api/space') return method === 'POST'
      ? { status: 201, data: { key: 'BSRDEMO', name: 'BSR-DEMO' } }
      : { data: { results: [] } };
    if (path === '/confluence/rest/api/content') {
      if (method === 'POST') return { status: 201, data: { id: '12' } };
      return params.start ? { data: { results: [page('12')] } } :
        { data: { results: [page()], _links: { next: '/rest/api/content?start=1' } } };
    }
    if (path === '/confluence/rest/api/content/11/version') return { data: { results: [{ number: 3, message: 'Правка' }] } };
    if (path === '/confluence/rest/api/content/12') return { data: page('12') };
    if (path === '/confluence/rest/api/content/13') return { data: page('13','OTHER') };
    if (path === '/confluence/rest/api/content/11') {
      if (method === 'PUT') {
        version = body.version.number;
        return { data: page() };
      }
      return { data: page() };
    }
  });
  const config = { provider: 'dc', sourceUrl: mock.url + '/confluence', sourceAuth: 'pat', token: 'test-pat',
    space: 'BSRDEMO', write: true };
  const adapter = new Confluence(config);
  assert.equal((await adapter.demoSpace()).id, 'BSRDEMO');
  assert.deepEqual((await adapter.pages()).map(row => row.id), ['11','12']);
  const current = await adapter.get('11');
  assert.equal(current.url, mock.url + '/confluence/pages/viewpage.action?pageId=11');
  assert.equal(current.kind, 'Регламент');
  assert.equal((await adapter.history('11'))[0].note, 'Правка');
  assert.equal((await adapter.create({ title: 'Шаблон', parent: '11', body: '<p>Шаблон</p>' })).id, '12');
  assert.equal((await adapter.update('11', 3, '<p>Новая редакция</p>', 'Правка')).version, 4);
  await assert.rejects(adapter.update('11', 3, '<p>Старая</p>', ''), { status: 409 });
  await assert.rejects(adapter.get('13'), { status: 403 });
  await assert.rejects(new Confluence({ ...config, write: false }).update('11',4,'<p>Запись</p>',''), { status: 403 });
  assert.ok(mock.seen.every(row => row.auth === 'Bearer test-pat'));
  const write = mock.seen.find(row => row.method === 'PUT');
  assert.equal(write.body.version.number, 4);
  assert.equal(write.body.body.storage.representation, 'storage');
  assert.equal(mock.seen.find(row => row.method === 'POST' && row.path.endsWith('/content')).body.ancestors[0].id, '11');
});

test('Cloud v2 contract covers cursor pagination, spaces, page labels, history and versioned writes', async t => {
  let version = 1;
  const page = (id = '21', spaceId = '900') => ({ id, title: 'Регламент', spaceId, parentId: '20',
    body: { storage: { value: '<p>Содержание</p>' } }, version: { number: version, createdAt: '2026-03-04' },
    _links: { webui: '/spaces/BSRDEMO/pages/' + id } });
  const mock = await fixture(t, ({ method, path, params, body }) => {
    if (path === '/wiki/api/v2/spaces') {
      const results = params.cursor ? [{ id: '900', key: 'BSRDEMO', name: 'BSR-DEMO' }] : [{ id: '901', key: 'DEPT', name: 'Department' }];
      return { data: { results }, headers: params.cursor ? {} : { Link: '</wiki/api/v2/spaces?cursor=abc>; rel="next"' } };
    }
    if (path === '/wiki/api/v2/spaces/900/pages') return { data: { results: [page()] } };
    if (path === '/wiki/api/v2/pages/21/labels') return { data: { results: [{ name: 'normative' }] } };
    if (path === '/wiki/api/v2/pages/21/versions') return { data: { results: [{ number: 1 }] } };
    if (path === '/wiki/api/v2/pages' && method === 'POST') return { status: 201, data: page('22') };
    if (path === '/wiki/api/v2/pages/22') return { data: page('22') };
    if (path === '/wiki/api/v2/pages/21') {
      if (method === 'PUT') version = body.version.number;
      return { data: page() };
    }
  });
  const adapter = new Confluence({ provider: 'cloud', sourceUrl: mock.url, email: 'demo@example.invalid', token: 'demo-token', space: 'BSRDEMO', write: true });
  assert.deepEqual((await adapter.spaces()).map(row => row.id), ['901','900']);
  assert.equal((await adapter.demoSpace()).id, '900');
  assert.equal((await adapter.pages())[0].labels[0], 'normative');
  assert.equal((await adapter.history('21'))[0].version, 1);
  assert.equal((await adapter.create({ title: 'Шаблон', parent: '21', body: '<p>Шаблон</p>' })).id, '22');
  assert.equal((await adapter.update('21', 1, '<p>Обновлено</p>', 'Аудит')).version, 2);
  const write = mock.seen.find(row => row.method === 'PUT');
  assert.equal(write.body.version.number, 2);
  assert.equal(write.body.body.representation, 'storage');
  assert.ok(mock.seen.every(row => row.auth === 'Basic ' + Buffer.from('demo@example.invalid:demo-token').toString('base64')));
});

test('automatic monitoring picks up a Confluence edit and audits it without writing to Confluence', async t => {
  let version = 1;
  const mock = await fixture(t, ({ path }) => {
    if (path === '/wiki/api/v2/spaces') return { data: { results: [{ id: '900', key: 'BSRDEMO', name: 'BSR-DEMO' }] } };
    if (path === '/wiki/api/v2/spaces/900/pages') return { data: { results: [
      { id: '11', title: 'Порядок согласования договоров', spaceId: '900', version: { number: version },
        body: { storage: { value: '<p>2.1. Стандартные договоры согласуют за ' + (version === 1 ? '5' : '3') + ' рабочих дней.</p>' } } },
      { id: '12', title: 'Памятка по согласованию договоров', spaceId: '900', version: { number: 1 },
        body: { storage: { value: '<p>1.1. Типовые договоры согласуют за 5 рабочих дней.</p><p><a href="?pageId=11">Регламент</a></p>' } } }
    ] } };
    if (path === '/wiki/api/v2/pages/11/labels') return { data: { results: [{ name: 'normative' }] } };
    if (path === '/wiki/api/v2/pages/12/labels') return { data: { results: [] } };
  });
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  const { guardian } = system.service;
  await api('settings', { provider: 'cloud', sourceUrl: mock.url, email: 'demo@example.invalid', token: 'demo-token',
    space: '900', aiProvider: 'local', monitor: true, minutes: 1 });
  assert.equal(await api('job'), null);
  await guardian.monitor();
  await guardian.running;
  const first = await api('job');
  assert.equal(first.initiator, 'Мониторинг');
  assert.equal(first.status, 'done');
  assert.equal((await api('overview')).open, 0);
  version = 2;
  await guardian.monitor();
  assert.equal((await api('job')).id, first.id);
  guardian.lastMonitor -= 60000;
  await guardian.monitor();
  await guardian.running;
  const latest = await api('job');
  assert.equal(latest.initiator, 'Мониторинг');
  assert.equal(latest.status, 'done');
  assert.ok(latest.changes.some(change => change.id === '11' && change.before === 1 && change.after === 2));
  assert.deepEqual(latest.results.map(row => [row.docId, row.kind]), [['12', 'OUTDATED']]);
  assert.ok(mock.seen.every(row => row.method === 'GET'));
});

test('Confluence authorization errors and pagination stay within the configured origin', async t => {
  const denied = await fixture(t, () => ({ status: 401 }));
  const redirect = await fixture(t, () => ({ data: { results: [], _links: { next: denied.url + '/rest/api/space' } } }));
  const make = url => new Confluence({ provider: 'dc', sourceUrl: url, token: 'dummy' });
  await assert.rejects(make(denied.url).spaces(), { status: 401 });
  await assert.rejects(make(redirect.url).spaces(), { status: 502 });
  assert.equal(denied.seen.length, 1);
});

test('model evaluation reports case progress while rules and source audit run independently', { timeout: 8000 }, async t => {
  let requests = 0;
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const mock = await fixture(t, async ({ body }) => {
    if (++requests === 3) {
      entered.resolve();
      await resume.promise;
    }
    const extraction = body.response_format.json_schema.name === 'requirements';
    const message = extraction ? { requirements: [] } : { findings: [] };
    return { data: { choices: [{ message: { content: JSON.stringify(message) } }], usage: { total_tokens: 2 } } };
  });
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  await api('settings', { provider: 'local', aiProvider: 'ollama', model: 'test-model', aiUrl: mock.url + '/v1', aiConsent: true });
  const started = await api('evaluation', { useConfigured: true }, 202);
  assert.deepEqual([started.track, started.processed, started.total], ['model', 0, 36]);
  await entered.promise;
  const model = await api('evaluation?track=model');
  assert.deepEqual([model.status, model.processed, model.total], ['running', 1, 36]);

  await api('evaluation', { useConfigured: false }, 202);
  let local = await api('evaluation?track=local');
  while (local.status === 'running') {
    await new Promise(resolve => setTimeout(resolve, 10));
    local = await api('evaluation?track=local');
  }
  assert.deepEqual([local.status, local.cases.length, local.calls], ['done', 36, 0]);
  const audit = await system.audit();
  assert.equal(audit.status, 'done');
  assert.equal((await api('evaluation?track=model')).status, 'running');
  assert.equal((await api('evaluation')).track, 'local');
  resume.resolve();
});

test('OpenAI-compatible contract validates schemas, citations, vectors and keeps credentials server-side', async t => {
  let extractCalls = 0;
  const valid = { key: 'Срок', subject: '', action: 'Согласовать', object: 'Заявка', value: '3', unit: 'рабочих дня',
    owner: '', scope: 'стандартные', effective: '', exception: false, block: 0 };
  const upstream = await fixture(t, ({ path, body }) => {
    if (path === '/v1/embeddings') return { data: { data: [{ embedding: [1, 0, 0], index: 0 }], usage: { total_tokens: 4 } } };
    if (path !== '/v1/chat/completions') return { status: 404 };
    const extraction = body.response_format.json_schema.name === 'requirements';
    const generated = extraction ? (++extractCalls === 1 ? { requirements: [false] } : { requirements: [valid] }) :
      { findings: [
        { source: 0, target: 0, kind: 'CONFLICT', reason: 'Срок различается.', replacement: '1.1. Согласовать за 3 рабочих дня.' },
        { source: 1, target: 0, kind: 'CONFLICT', reason: 'Вымышленный блок.', replacement: 'Убрать пункт.' }
      ] };
    return { data: { choices: [{ message: { content: JSON.stringify(generated) } }], usage: { total_tokens: 20 } } };
  });
  const config = { aiUrl: upstream.url + '/v1', aiProvider: 'ollama', aiKey: 'example-secret', model: 'test-model', embedding: 'test-embedding' };
  const system = await setup();
  t.after(() => system.end());
  const saved = await system.api('settings', { ...config, aiConsent: true });
  assert.equal(saved.hasAiKey, true);
  assert.ok(!JSON.stringify(await system.api('settings')).includes('example-secret'));
  const analyzer = new Analyzer(config);
  const source = { title: 'Норма', body: '<p>1.1. Согласовать за 3 рабочих дня.</p>' };
  const target = { title: 'Документ', body: '<p>1.1. Согласовать за 5 рабочих дней.</p>' };
  const extracted = await analyzer.extract(source);
  assert.equal(extracted[0].quote, '1.1. Согласовать за 3 рабочих дня.');
  const result = await analyzer.compare(source,target,extracted,[]);
  assert.deepEqual(result.map(row => row.kind), ['CONFLICT']);
  assert.equal(analyzer.rejected, 1);
  assert.deepEqual(await analyzer.embeddings(['пример']), [[1,0,0]]);
  assert.equal(analyzer.calls, 4);
  assert.equal(analyzer.tokens, 64);
  assert.ok(upstream.seen.every(row => row.auth === 'Bearer example-secret'));
  const withException = { title: 'Норма', body: '<p>1.1. Стандартную заявку согласуют за 3 рабочих дня.</p><p>1.2. В порядке исключения нестандартную заявку согласуют за 5 рабочих дней.</p>' };
  const explicit = await analyzer.compare(withException, { title: 'Инструкция', body: '<p>1.1. Нестандартную заявку согласуют за 5 рабочих дней.</p>' }, [valid], []);
  assert.deepEqual(explicit.map(row => row.kind), ['EXCEPTION']);
  assert.equal(explicit[0].replacement, '');
  const unlinked = await analyzer.compare(source, target, extracted, [], { sameProcess: false });
  assert.deepEqual(unlinked.map(row => row.kind), ['AMBIGUOUS']);
  assert.equal(unlinked[0].replacement, '');
  const decorated = { title: target.title, body: '<h2>1. Порядок работы</h2>' +
    '<p><a href="?pageId=42">Норма</a></p>' +
    '<p>Документ устанавливает обязательный порядок внутреннего процесса.</p>' + target.body };
  const cleaned = await analyzer.compare(source, decorated, extracted, []);
  assert.deepEqual(cleaned.map(({ kind, quote }) => [kind, quote]), [['CONFLICT', '1.1. Согласовать за 5 рабочих дней.']]);
  const modelInput = JSON.parse(upstream.seen.at(-1).body.messages[1].content);
  assert.deepEqual(modelInput.target.blocks.map(block => block.content), ['1.1. Согласовать за 5 рабочих дней.']);
  const differentRule = { ...target, body: '<p>1.1. Проверка безопасности обязательна.</p>' };
  assert.deepEqual(await analyzer.compare(source, differentRule, extracted, []), []);
  const semanticOnly = { ...target, body: '<p>1.1. Резолюция должна быть готова к началу четвёртого рабочего дня.</p>' };
  const review = await analyzer.compare(source, semanticOnly, extracted, []);
  assert.deepEqual(review.map(row => [row.kind, row.replacement]), [['AMBIGUOUS', '']]);
});
