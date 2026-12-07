import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Gmail } from '../backend/notifications.mjs';
import { AppError } from '../backend/providers.mjs';
import { setup } from './helpers.mjs';

const sourceId = 'rg-deadline';
const sender = 'guardian@example.test';
const recipient = 'owner@example.test';
const clientSecret = 'GOCSPX-test-only';

async function preview(system) {
  const page = await system.api('documents/' + sourceId);
  const quote = page.text.find(line => line.includes('5 рабочих дней') && line.startsWith('2.1.'));
  return system.api('documents/' + sourceId + '/impact', { version: page.version, revisionToken: page.revisionToken, quote,
    replacement: quote.replace('5 рабочих дней', '3 рабочих дня') }, 201);
}

function fakeGmail({ fail = false } = {}) {
  const sent = [];
  const requests = [];
  const gmail = new Gmail(async (url, options, retry) => {
    requests.push({ url, options, retry });
    if (url === 'https://oauth2.googleapis.com/token') {
      if (options.body.get('grant_type') === 'authorization_code') {
        assert.ok(options.body.get('code_verifier'));
        assert.equal(options.body.get('code'), 'test-google-code');
        return { data: { access_token: 'oauth-test', refresh_token: 'refresh-test-only',
          scope: 'openid email https://www.googleapis.com/auth/gmail.send' } };
      }
      assert.equal(options.body.get('refresh_token'), 'refresh-test-only');
      return { data: { access_token: 'refreshed-test', expires_in: 3600 } };
    }
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      assert.equal(options.headers.Authorization, 'Bearer oauth-test');
      return { data: { email: sender, email_verified: true } };
    }
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    assert.equal(options.headers.Authorization, 'Bearer refreshed-test');
    assert.equal(retry.attempts, 1);
    const mime = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
    const [headers, body] = mime.split('\r\n\r\n');
    sent.push({ headers, text: Buffer.from(body, 'base64').toString() });
    if (fail) throw new AppError('Timeout', 502);
    return { data: { id: 'gmail-message-' + sent.length } };
  });
  return { gmail, sent, requests };
}

async function connectMail(system) {
  const { url } = await system.api('notifications/oauth', {
    clientId: '123-guardian.apps.googleusercontent.com', clientSecret
  });
  const flow = new URL(url);
  const valid = flow.searchParams.get('state');
  assert.equal(flow.origin, 'https://accounts.google.com');
  assert.equal(flow.searchParams.get('access_type'), 'offline');
  assert.equal(flow.searchParams.get('code_challenge_method'), 'S256');
  const callback = flow.searchParams.get('redirect_uri');
  const wrong = await fetch(callback + '?code=test-google-code&state=spoofed', { redirect: 'manual' });
  assert.equal(wrong.headers.get('location'), '/?gmail=error#/notifications');
  assert.equal((await system.api('notifications')).connected, false);
  const granted = await fetch(callback + '?code=test-google-code&state=' + valid, { redirect: 'manual' });
  assert.equal(granted.headers.get('location'), '/?gmail=connected#/notifications');
  const replay = await fetch(callback + '?code=test-google-code&state=' + valid, { redirect: 'manual' });
  assert.equal(replay.headers.get('location'), '/?gmail=error#/notifications');
  const settings = await system.api('notifications');
  assert.ok(settings.connected && settings.hasClientSecret);
  assert.equal(settings.sender, sender);
  assert.ok(!JSON.stringify(settings).includes(clientSecret) && !JSON.stringify(settings).includes('refresh-test-only'));
}

async function waitForMail(system, wanted) {
  const until = Date.now() + 12000;
  for (;;) {
    const result = await system.api('notifications');
    const match = result.history.find(row => row.status === wanted);
    if (match) return match;
    assert.ok(Date.now() < until, JSON.stringify(result.history));
    await delay(100);
  }
}

test('draft forecast, approved publication and Gmail outbox use the same verified results', async t => {
  const mock = fakeGmail();
  const system = await setup({ gmail: mock.gmail });
  t.after(() => system.end());
  const { api } = system;
  await api('seed', {});
  const baseline = await system.audit();
  assert.equal(baseline.status, 'done');
  assert.equal((await api('notifications')).history.length, 0);
  await connectMail(system);
  await api('notifications', { enabled: true, recipient: sender, dueHours: 24, routes: { [sourceId]: recipient } });
  const saved = await preview(system);
  assert.equal(saved.version, 1);
  assert.equal(saved.results.filter(row => row.outcome === 'new').length, 3);
  assert.equal(saved.results.filter(row => row.outcome === 'existing').length, 1);
  assert.equal(saved.results.filter(row => row.outcome === 'exception').length, 1);
  assert.ok(saved.results.every(row => row.quote && row.sourceQuote && row.basis.length));
  assert.equal((await api('documents/' + sourceId)).version, 1);
  assert.equal((await api('notifications')).history.length, 0);
  const decoded = await api('impact/' + saved.id);
  assert.equal(decoded.body, undefined);
  assert.equal(decoded.results.length, saved.results.length);
  await api('impact/' + saved.id + '/publish', {}, 400);
  const published = await api('impact/' + saved.id + '/publish', { confirm: true }, 202);
  await system.service.guardian.running;
  assert.equal(published.publishedVersion, 2);
  assert.equal((await api('documents/' + sourceId)).version, 2);
  const reminder = await waitForMail(system, 'sent');
  assert.equal(reminder.recipient, recipient);
  assert.equal(reminder.docs, 4);
  assert.equal(reminder.version, 2);
  assert.match(mock.sent[0].headers, /To: owner@example.test/);
  assert.match(mock.sent[0].text, /Документов для проверки — 4/);
  assert.match(mock.sent[0].text, /Допустимых исключений — 1/);
  assert.match(mock.sent[0].text, /Срок реакции/);
  assert.match(mock.sent[0].text, /#\/findings\//);
  const repeat = await api('impact/' + saved.id + '/publish', { confirm: true });
  assert.equal(repeat.auditId, published.auditId);
  await system.audit();
  assert.equal((await api('notifications')).history.length, 1);
  await system.restart();
  await system.audit();
  assert.equal((await api('notifications')).history.length, 1);
  assert.equal(mock.sent.length, 1);
  const mcp = fileURLToPath(new URL('../scripts/mcp.mjs', import.meta.url));
  const replies = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [mcp], { env: { ...process.env, GUARDIAN_MCP_ORIGIN: system.service.url } },
      (error, stdout) => error ? reject(error) : resolve(stdout.trim().split('\n').map(line => JSON.parse(line))));
    const messages = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'list_regulations' } },
      { id: 4, method: 'tools/call', params: { name: 'get_regulation_impact', arguments: { draftId: saved.id } } },
      { id: 5, method: 'tools/call', params: { name: 'draft_regulation_email', arguments: { sourceId } } }
    ];
    child.stdin.end(messages.map(message => JSON.stringify({ jsonrpc: '2.0', ...message })).join('\n') + '\n');
  });
  assert.equal(replies[0].result.protocolVersion, '2025-11-25');
  assert.equal(replies[1].result.tools.length, 3);
  assert.ok(replies[1].result.tools.every(tool => tool.annotations.readOnlyHint));
  assert.equal(replies[2].result.structuredContent.regulations.length, 5);
  assert.ok(replies[3].result.structuredContent.rows.some(row => row.outcome === 'exception'));
  assert.equal(replies[4].result.structuredContent.recipient, recipient);
  assert.match(replies[4].result.structuredContent.body, /Допустимых исключений — 1/);
  assert.equal(mock.sent.length, 1);
});

test('stale preview rejects publication; a sync-only revision is queued once and uncertain Gmail responses stay visible', async t => {
  const mock = fakeGmail({ fail: true });
  const system = await setup({ gmail: mock.gmail });
  t.after(() => system.end());
  const { api } = system;
  await api('seed', {});
  await system.audit();
  const draft = await preview(system);
  const changed = await api('documents/rg-deadline-faq');
  await api('documents/' + changed.id, { version: changed.version, revisionToken: changed.revisionToken,
    body: changed.body + '<p>Дополнительная информация.</p>' });
  await api('impact/' + draft.id + '/publish', { confirm: true }, 409);
  assert.equal((await api('documents/' + sourceId)).version, 1);
  await connectMail(system);
  await api('notifications', { enabled: true, recipient, dueHours: 36, routes: {} });
  await api('demo/change', { scenario: 'deadline' });
  await api('sync', {}, 202);
  await system.service.guardian.running;
  assert.equal((await api('notifications')).history.length, 0);
  const audit = await system.audit();
  assert.equal(audit.status, 'done');
  const attempted = await waitForMail(system, 'uncertain');
  assert.match(attempted.reason, /Проверьте исходящие/);
  await system.audit();
  assert.equal((await api('notifications')).history.length, 1);
  assert.equal(mock.sent.length, 1);
});
