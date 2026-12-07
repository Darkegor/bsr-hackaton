import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { blocks, replaceQuote } from '../backend/content.mjs';
import { evidence } from '../backend/analysis.mjs';
import { setup } from './helpers.mjs';

const isMismatch = row => ['CONFLICT','OUTDATED'].includes(row.kind);
const truth = JSON.parse(await readFile(new URL('../datasets/demo-truth.json', import.meta.url), 'utf8'));

test('sync withdraws legacy findings with unusable or unrelated citations while preserving valid findings', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  const { guardian } = system.service;
  await api('seed', {});
  const audit = await system.audit();
  const valid = audit.results.find(isMismatch);
  const badQuotes = ['1. Порядок работы', valid.sourceTitle];
  for (const [index, quote] of badQuotes.entries()) {
    const id = 'legacy-' + index;
    guardian.store.put(guardian.scope(), 'findings', id, { ...valid, id, quote, uncertainty: 'Вывод LLM' });
  }
  const approval = audit.results.find(row => row.sourceId === 'rg-approval' && row.kind === 'EXCEPTION');
  const owner = audit.results.find(row => row.sourceId === 'rg-owner' && row.kind === 'EXCEPTION');
  const different = [
    { source: valid, target: approval },
    { source: { ...approval, sourceQuote: '2.1. Для стандартных заявок виза руководителя необязательна.' }, target: owner }
  ];
  for (const [index, { source, target }] of different.entries()) {
    const id = 'legacy-unrelated-' + index;
    guardian.store.put(guardian.scope(), 'findings', id, { ...source, id, docId: target.docId, docVersion: target.docVersion,
      quote: target.quote, kind: 'AMBIGUOUS', status: 'REVIEW', uncertainty: 'Требуется проверка' });
  }
  guardian.store.put(guardian.scope(), 'findings', 'legacy-review', { ...valid, id: 'legacy-review', kind: 'AMBIGUOUS', status: 'REVIEW' });
  await api('sync', {}, 202);
  await guardian.running;
  for (const [index] of badQuotes.entries()) {
    const row = await api('findings/legacy-' + index);
    assert.equal(row.status, 'WITHDRAWN');
    assert.equal(row.verified, false);
    await api('findings/legacy-' + index + '/preview', undefined, 409);
  }
  for (const [index] of different.entries()) {
    const row = await api('findings/legacy-unrelated-' + index);
    assert.equal(row.status, 'WITHDRAWN');
    assert.match(row.reviewReason, /разные требования/u);
  }
  assert.equal((await api('findings/legacy-review')).status, 'REVIEW');
  assert.equal((await api('findings/' + valid.id)).status, 'OPEN');
  assert.equal((await api('overview')).open, 1);
});
async function findingAction(api, id, operation, input, status) {
  const { revisionToken } = await api(`findings/${id}`);
  return api(`findings/${id}/${operation}`, { ...input, revisionToken }, status);
}

test('stale approvals and open editors cannot write after a concurrent change or demo reset', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  await api('seed', {});
  const audit = await system.audit();
  const olderSource = await api('documents/rg-deadline');
  const { id, docId } = audit.results.find(isMismatch);
  const findingPath = 'findings/' + id;
  await findingAction(api, id, 'decision', { action: 'accept' });
  const previous = await api(findingPath + '/preview');
  const replacement = '1.1. Стандартную заявку согласуют за 6 рабочих дней.';
  await findingAction(api, id, 'decision', { action: 'edit', replacement });
  await api(findingPath + '/decision', { action: 'accept', revisionToken: previous.revisionToken }, 409);
  await findingAction(api, id, 'decision', { action: 'accept' });
  await api(findingPath + '/apply', { confirm: true, revisionToken: previous.revisionToken }, 409);
  assert.equal((await api('documents/' + docId)).version, 1);
  const current = await api(findingPath + '/preview');
  const applied = await api(findingPath + '/apply', { confirm: true, revisionToken: current.revisionToken });
  assert.equal(applied.appliedVersion, 2);
  assert.ok((await api('documents/' + docId)).body.includes(replacement));
  await api('demo/reset', { confirm: 'BSR-DEMO', seed: 43 });
  const regenerated = await api('documents/' + olderSource.id);
  assert.equal(regenerated.version, olderSource.version);
  assert.equal(regenerated.body, olderSource.body);
  assert.notEqual(regenerated.revisionToken, olderSource.revisionToken);
  await api('documents/' + olderSource.id, { version: olderSource.version, revisionToken: olderSource.revisionToken,
    body: '<p>Устаревшая редакция.</p>' }, 409);
  assert.equal((await api('documents/' + olderSource.id)).body, olderSource.body);
  await api('documents/' + regenerated.id, { version: regenerated.version, revisionToken: regenerated.revisionToken,
    body: regenerated.body + '<p>Новая редакция.</p>' });
  assert.equal((await api('documents/' + regenerated.id)).version, 2);
});

test('a focused audit finds a newly named department and preserves unrelated results', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  await api('seed', {});
  await system.audit();
  const initial = await api('overview');
  const defaultFinding = initial.findings.find(row => row.sourceId === 'rg-deadline' && row.kind === 'CONFLICT');
  const defaultEdges = initial.edges.filter(edge => edge.sourceId === 'rg-deadline').map(edge => edge.id).sort();
  const document = await api('documents/rg-owner');
  const body = document.body.replace('За обработку заявок на доступ отвечает Отдел операций.',
    'За обработку заявок на доступ отвечает Отдел разработки.');
  assert.notEqual(document.body, body);
  await api('documents/rg-owner', { version: document.version, revisionToken: document.revisionToken, body });
  const audit = await system.audit({ sourceId: 'rg-owner' });
  assert.equal(audit.status, 'done');
  assert.equal(audit.sourceTitle, 'Порядок предоставления доступов');
  assert.equal(audit.aiProvider, 'local');
  assert.equal(audit.pairs, 5);
  assert.equal(audit.results.filter(row => row.kind === 'OUTDATED' && row.sourceQuote.includes('Отдел разработки')).length, 4);
  assert.equal(audit.results.filter(row => row.kind === 'EXCEPTION').length, 1);
  const final = await api('overview');
  assert.deepEqual(final.findings.find(row => row.id === defaultFinding.id), defaultFinding);
  assert.deepEqual(final.edges.filter(edge => edge.sourceId === 'rg-deadline').map(edge => edge.id).sort(), defaultEdges);
});

test('projection strips active markup, patch preserves surrounding HTML and rejects non-unique fragments', () => {
  const source = '<p class="note">Значение &lt; 10 ₽</p><script>window.pwned=1</script><p><strong>Сохранить</strong></p>';
  assert.deepEqual(blocks(source), ['Значение < 10 ₽', 'Сохранить']);
  assert.equal(replaceQuote(source, 'Значение < 10 ₽', 'Значение < 5 ₽'),
    '<p class="note">Значение &lt; 5 ₽</p><script>window.pwned=1</script><p><strong>Сохранить</strong></p>');
  assert.equal(replaceQuote('<p>five</p><p>five</p>', 'five', 'three'), null);
  assert.equal(replaceQuote('<p>aaa</p>', 'aa', 'b'), null);
  const confluence = '<p class="note">Срок &mdash;&nbsp;  пять дней &hellip;</p><p>Порядок</p>';
  assert.deepEqual(blocks(confluence), ['Срок — пять дней …', 'Порядок']);
  assert.equal(replaceQuote(confluence, 'Срок — пять дней', 'Срок — три дня'),
    '<p class="note">Срок — три дня &hellip;</p><p>Порядок</p>');
  assert.equal(replaceQuote('<p>более <b>пяти</b> дней</p>', 'более пяти дней', 'три дня'), null);
  assert.deepEqual(evidence([{ sourceQuote: 'invalid', quote: 'Сохранить' }], { body: source }, { body: source }), []);
});

test('complete local audit: edit, approve, preview, apply, verify, restart, roll back', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  await api('settings', { provider: 'local', aiProvider: 'local' });
  assert.deepEqual(await api('seed', { size: truth.size, seed: truth.seed }), { created: 48, total: 48, seed: 42 });
  assert.equal((await api('seed', {})).created, 0);
  const initial = await system.audit();
  assert.equal(initial.status, 'done');
  for (const [kind, ids] of Object.entries(truth.initial)) {
    assert.deepEqual(initial.results.filter(row => row.kind === kind).map(row => row.docId).sort(), [...ids].sort());
  }
  const repeated = await system.audit();
  assert.equal(repeated.reused, repeated.pairs);
  const change = await api('demo/change', { scenario: 'deadline' });
  assert.equal(change.page.version, 2);
  assert.equal((await api('demo/change', { scenario: 'deadline' })).changed, false);
  const audit = await system.audit();
  assert.equal(audit.status, 'done');
  assert.equal(audit.changes.find(row => row.id === 'rg-deadline').requirementsChanged, true);
  const rows = audit.results.filter(row => row.sourceId === 'rg-deadline');
  assert.deepEqual(rows.filter(isMismatch).map(row => row.docId).sort(), [...truth.changes.deadline].sort());
  const row = rows.find(row => row.docId === 'rg-deadline-instruction');
  const exception = rows.find(row => row.docId === 'rg-deadline-exception');
  assert.equal(exception.kind, 'EXCEPTION');
  await findingAction(api, exception.id, 'decision', { action: 'confirm' });
  await findingAction(api, exception.id, 'decision', { action: 'accept' }, 400);
  await findingAction(api, row.id, 'apply', { confirm: true }, 409);
  let replacement = row.replacement.replace('не позднее', 'в течение');
  await findingAction(api, row.id, 'decision', { action: 'edit', replacement });
  assert.equal((await api(`findings/${row.id}/preview`)).after, replacement);
  await findingAction(api, row.id, 'decision', { action: 'accept' });
  await api(`findings/${row.id}/apply`, {}, 400);
  const { revisionToken } = await api(`findings/${row.id}/preview`);
  assert.equal((await api(`findings/${row.id}/apply`, { confirm: true, revisionToken })).status, 'APPLIED');
  assert.equal((await api(`findings/${row.id}/apply`, { confirm: true, revisionToken })).appliedVersion, 2);
  assert.equal((await api(`documents/${row.docId}`)).version, 2);
  const verified = await system.audit({ recheck: true });
  assert.ok(verified.resolved.includes(row.id));
  assert.equal((await api(`findings/${row.id}`)).status, 'RESOLVED');
  assert.equal((await api('overview')).resolved, 1);
  await system.restart();
  assert.equal((await api(`findings/${row.id}`)).status, 'RESOLVED');
  assert.equal((await api(`documents/${row.docId}/history`)).length, 2);
  await findingAction(api, row.id, 'rollback', { confirm: true });
  assert.equal((await api(`documents/${row.docId}`)).version, 3);
  assert.equal((await api('overview')).edges.find(edge => edge.docId === row.docId && edge.sourceId === row.sourceId).kind, 'INSUFFICIENT_DATA');
  const rolledBack = await system.audit();
  assert.ok(rolledBack.results.some(candidate => candidate.id === row.id && isMismatch(candidate)));
});

test('all additional demo scenarios use real edits through the same pipeline', async t => {
  const system = await setup();
  t.after(() => system.end());
  await system.api('seed', {});
  await system.audit();
  for (const [scenario, ids] of Object.entries(truth.changes).slice(1)) {
    assert.equal((await system.api('demo/change', { scenario })).page.version, 2);
    const audit = await system.audit();
    assert.equal(audit.status, 'done');
    const rows = audit.results.filter(row => row.sourceId === 'rg-' + scenario);
    assert.deepEqual(rows.filter(isMismatch).map(row => row.docId).sort(), [...ids].sort());
    assert.equal(rows.filter(row => row.kind === 'EXCEPTION').length, 1);
  }
});

test('writes reject stale versions, reset preserves manually created pages, evaluation calculates metrics', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  await api('seed', {});
  await system.audit();
  const row = (await api('overview')).findings.find(isMismatch);
  await findingAction(api, row.id, 'decision', { action: 'accept' });
  const { version, revisionToken } = await api(`documents/${row.docId}`);
  await api(`documents/${row.docId}`, { version, revisionToken, body: '<p>Ручная редакция этого пункта.</p>' });
  await findingAction(api, row.id, 'apply', { confirm: true }, 409);
  await api(`documents/${row.docId}`, { version, revisionToken, body: '<p>Старая редакция.</p>' }, 409);
  const custom = await api('documents', { title: 'Пользовательская памятка', body: '<p>Важные сведения</p>' });
  const mixed = await system.audit();
  await api('demo/reset', { confirm: 'yes' }, 400);
  await api('demo/reset', { confirm: 'BSR-DEMO', size: 37 }, 400);
  assert.equal((await api('documents/rg-deadline')).version, 1);
  const reset = await api('demo/reset', { confirm: 'BSR-DEMO' });
  assert.deepEqual([reset.removed, reset.created, reset.total], [48, 48, 49]);
  assert.equal((await api(`documents/${custom.id}`)).title, custom.title);
  const preserved = (await api('overview')).audits.find(audit => audit.id === mixed.id);
  assert.deepEqual(preserved.documentIds, [custom.id]);
  await api('evaluation', {}, 202);
  let result;
  do {
    await new Promise(resolve => setTimeout(resolve, 20));
    result = await api('evaluation');
  } while (result?.status === 'running');
  assert.equal(result.status, 'done');
  assert.equal(result.cases.length, 36);
  assert.equal(result.calls, 0);
  assert.ok(result.f1 > .8 && result.f1 <= 1);
  assert.equal(result.citationAccuracy, 1);
  const blocked = await fetch(system.service.url + '/api/settings', { method: 'POST',
    headers: { Origin: 'https://other.invalid', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(blocked.status, 403);
});

test('factory settings reset clears local credentials and policies while preserving records', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  const { guardian } = system.service;
  await api('seed', {});
  const page = await api('documents', { title: 'Документ пользователя', body: '<p>Сохраняемый пример.</p>' });
  const audit = await system.audit();
  const saved = await api('settings', { provider: 'local', aiProvider: 'compatible', aiUrl: 'http://127.0.0.1:1234/v1',
    model: 'test-model', aiKey: 'fixture-key', aiConsent: true, monitor: true, minutes: 7, relatedLimit: 23 });
  assert.equal(saved.hasAiKey, true);
  const scope = guardian.scope();
  const mailSettings = { enabled: false, dueHours: 12, recipient: 'review@example.test', routes: {} };
  await api('notifications', mailSettings);
  guardian.store.put('system', 'mail', 'connection', guardian.store.sealSecret({
    clientId: 'fixture', clientSecret: 'fixture', sender: 'sender@example.test'
  }));
  guardian.store.put('another-workspace', 'mail', 'policy', mailSettings);
  guardian.store.put('another-workspace', 'outbox', 'queued-example', { status: 'queued' });
  await api('settings/reset', {}, 400);
  assert.equal((await api('settings')).minutes, 7);
  const reset = await api('settings/reset', { confirm: true });
  assert.deepEqual([reset.provider, reset.aiProvider, reset.minutes, reset.relatedLimit, reset.configured, reset.monitor, reset.hasAiKey],
    ['local', 'local', 15, 16, false, false, false]);
  const mail = await api('notifications');
  assert.deepEqual([mail.connected, mail.recipient, mail.dueHours], [false, '', 24]);
  assert.equal(guardian.store.get('another-workspace', 'mail', 'policy'), null);
  assert.equal(guardian.store.get('another-workspace', 'outbox', 'queued-example').status, 'skipped');
  assert.equal(await api('job'), null);
  assert.equal((await api('documents/' + page.id)).title, page.title);
  assert.equal((await api('overview')).lastAudit.id, audit.id);
  await system.restart();
  assert.equal((await api('settings')).configured, false);
  assert.equal((await api('documents/' + page.id)).version, page.version);
});
