import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { actionable } from './analysis.mjs';
import { hash, safeUrl } from './content.mjs';
import { AppError, request } from './providers.mjs';

const clock = () => new Date().toISOString();
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,63}$/iu;
const checkedEmail = value => {
  if (typeof value !== 'string' || value.length > 254 || !emailPattern.test(value.trim())) {
    throw new AppError('Укажите один корректный адрес электронной почты.');
  }
  return value.trim();
};
const defaultPolicy = { enabled: false, recipient: '', dueHours: 24, routes: {} };
const googleScope = 'openid email https://www.googleapis.com/auth/gmail.send';
const oauthCallback = '/api/notifications/oauth/callback';
const clean = value => String(value ?? '').replace(/[\r\n\u0000]+/g, ' ').trim();

export function trackRevision(store, scope, change) {
  if (!change.normative || !Number.isInteger(change.before) || change.before >= change.after || !change.added.length) return;
  const id = `${change.id}:${change.after}`;
  if (!store.get(scope, 'reg-revision', id)) {
    store.put(scope, 'reg-revision', id, { ...change, id, sourceId: change.id, observed: clock(), status: 'pending' });
  }
}

export function mailDraft({ title, version, rows, url, localeUrl, dueAt, exceptions = 0, forecast = false }) {
  const subject = `Guardian · ${clean(title).slice(0, 100)} · ${forecast ? 'прогноз ' : ''}редакция ${version}`;
  const lines = [
    clean(title) + ` · редакция ${version}`,
    ...(safeUrl(url) ? [`Регламент в Confluence — ${safeUrl(url)}`] : []),
    '',
    forecast ? 'Прогноз до публикации' : 'Проверка опубликованной редакции',
    `Документов для проверки — ${new Set(rows.map(row => row.docId)).size}`,
    `Допустимых исключений — ${exceptions}`
  ];
  if (dueAt) lines.push('Срок реакции — ' + new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Europe/Moscow', dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(dueAt)) + ' МСК');
  for (const row of rows.slice(0, 25)) {
    lines.push('', clean(row.docTitle || row.title) + (row.clause ? ` · п. ${clean(row.clause)}` : ''),
      ...[row.sourceClause && `Пункт регламента — ${clean(row.sourceClause)}`,
        safeUrl(row.docUrl || row.url)].filter(Boolean));
  }
  if (rows.length > 25) lines.push('', `Ещё пунктов в отчёте — ${rows.length - 25}`);
  if (localeUrl) lines.push('', `Отчёт и сравнение в Guardian на ПК со стендом — ${localeUrl}`);
  return { subject, body: lines.join('\n') };
}

export class Gmail {
  constructor(http = request) {
    this.http = http;
    this.token = null;
  }

  authorization(clientId, origin, state, verifier) {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: origin + oauthCallback,
      response_type: 'code', access_type: 'offline', prompt: 'consent', scope: googleScope, state,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString();
    return url.href;
  }

  async exchange(values) {
    const { data } = await this.http('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values)
    }, { attempts: 1 });
    if (!data.access_token) throw new AppError('Google не вернул токен доступа.', 502);
    return data;
  }

  async connect(connection, code, origin, verifier) {
    const acquired = await this.exchange({ client_id: connection.clientId, client_secret: connection.clientSecret,
      grant_type: 'authorization_code', redirect_uri: origin + oauthCallback, code, code_verifier: verifier });
    if (!acquired.refresh_token || !acquired.scope?.split(' ').includes('https://www.googleapis.com/auth/gmail.send')) {
      throw new AppError('Для фоновых уведомлений требуется разрешить отправку писем Gmail.', 422);
    }
    const { data } = await this.http('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + acquired.access_token }
    });
    const sender = checkedEmail(data.email);
    if (data.email_verified !== true) throw new AppError('Подтвердите адрес отправителя в Google.', 422);
    return { ...connection, sender, refreshToken: acquired.refresh_token, id: randomUUID() };
  }

  async access(connection) {
    if (this.token?.id === connection.id && Date.now() < this.token.expires) return this.token.value;
    const reply = await this.exchange({ client_id: connection.clientId, client_secret: connection.clientSecret,
      grant_type: 'refresh_token', refresh_token: connection.refreshToken });
    this.token = { id: connection.id, value: reply.access_token, expires: Date.now() + Math.max(0, (Number(reply.expires_in) - 60) * 1000) };
    return this.token.value;
  }

  async send(connection, { id, recipient, subject, body }) {
    const token = await this.access(connection);
    const encodedSubject = (clean(subject).match(/.{1,10}/gu) ?? [])
      .map(chunk => '=?UTF-8?B?' + Buffer.from(chunk).toString('base64') + '?=').join('\r\n ');
    const encodedBody = Buffer.from(body.replace(/\r?\n/g, '\r\n')).toString('base64').match(/.{1,76}/g).join('\r\n');
    const mime = [
      'From: ' + checkedEmail(connection.sender), 'To: ' + checkedEmail(recipient), 'Subject: ' + encodedSubject,
      `Message-ID: <guardian.${id}@${connection.sender.split('@')[1]}>`, 'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', encodedBody
    ].join('\r\n');
    try {
      const { data } = await this.http('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ raw: Buffer.from(mime).toString('base64url') })
      }, { attempts: 1, timeout: 18000 });
      if (!data.id) throw new AppError('Gmail не вернул идентификатор письма.', 502);
      return data.id;
    } catch (error) {
      if (error.status === 401) this.token = null;
      throw error;
    }
  }
}

export class Notifications {
  constructor(store, gmail = new Gmail()) {
    this.store = store;
    this.gmail = gmail;
    this.auth = null;
    this.connecting = false;
    this.active = null;
  }

  policy(scope) { return this.store.get(scope, 'mail', 'policy') ?? defaultPolicy; }
  connection() {
    const data = this.store.get('system', 'mail', 'connection');
    return data ? this.store.openSecret(data) : null;
  }

  settings(scope, origin) {
    const { clientId = '', clientSecret = '', sender = '' } = this.connection() ?? {};
    return { ...this.policy(scope), clientId, hasClientSecret: Boolean(clientSecret), sender,
      connected: Boolean(sender), redirectUri: origin + oauthCallback };
  }

  savePolicy(scope, input) {
    const { enabled, dueHours, routes = {} } = input;
    if (typeof enabled !== 'boolean' || !Number.isInteger(dueHours) || dueHours < 1 || dueHours > 168 ||
        !routes || typeof routes !== 'object' || Array.isArray(routes) || Object.keys(routes).length > 500) {
      throw new AppError('Срок реакции должен быть от 1 до 168 часов.');
    }
    if (enabled && !this.connection()?.sender) throw new AppError('Сначала авторизуйте отправителя в Gmail.');
    const recipient = input.recipient === '' ? '' : checkedEmail(input.recipient);
    const normalized = {};
    for (const [id, email] of Object.entries(routes)) {
      if (!/^[\w-]{1,120}$/.test(id) || !this.store.get(scope, 'snapshot', id)?.normative) {
        throw new AppError('Маршрут должен указывать на проиндексированный регламент.');
      }
      normalized[id] = checkedEmail(email);
    }
    if (enabled && !recipient && !Object.keys(normalized).length) throw new AppError('Укажите получателя.');
    return this.store.put(scope, 'mail', 'policy', { enabled, dueHours, recipient, routes: normalized });
  }

  startOAuth(input, origin) {
    if (this.connecting) throw new AppError('Дождитесь завершения операции Gmail.', 409);
    const saved = this.connection();
    const clientId = (typeof input.clientId === 'string' && input.clientId.trim()) || saved?.clientId;
    const clientSecret = (typeof input.clientSecret === 'string' && input.clientSecret.trim()) ||
      (clientId === saved?.clientId ? saved?.clientSecret : '');
    if (!clientId || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
        !clientSecret || !/^[\w-]{8,500}$/.test(clientSecret)) throw new AppError('Укажите Client ID и Client Secret приложения Google.');
    if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new AppError('Откройте Guardian по локальному адресу.');
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    this.auth = { state, verifier, origin, clientId, clientSecret, expires: Date.now() + 600000 };
    return this.gmail.authorization(clientId, origin, state, verifier);
  }

  async finishOAuth(url) {
    const flow = this.auth;
    const code = url.searchParams.get('code');
    if (!flow || flow.expires < Date.now() || url.origin !== flow.origin || url.searchParams.get('state') !== flow.state) {
      throw new AppError('Сеанс Google OAuth истёк. Запустите подключение заново.', 403);
    }
    this.auth = null;
    if (!code || url.searchParams.has('error')) throw new AppError('Google не подтвердил подключение.', 422);
    this.connecting = true;
    try {
      const connected = await this.gmail.connect({ clientId: flow.clientId, clientSecret: flow.clientSecret },
        code, flow.origin, flow.verifier);
      this.store.put('system', 'mail', 'connection', this.store.sealSecret(connected));
    } finally { this.connecting = false; }
  }

  resetSettings() {
    if (this.active || this.connecting) throw new AppError('Дождитесь завершения операции Gmail.', 409);
    this.store.resetSettings();
    this.auth = null;
    this.gmail.token = null;
  }

  list(scope) {
    return this.store.list(scope, 'outbox').sort((a, b) => b.created.localeCompare(a.created))
      .map(({ body, ...visible }) => visible);
  }

  capture(job, origin) {
    const settings = this.policy(job.scope);
    const revisions = this.store.list(job.scope, 'reg-revision').filter(entry => entry.status === 'pending' &&
      (!job.sourceId || entry.sourceId === job.sourceId));
    for (const entry of revisions) {
      const current = this.store.get(job.scope, 'snapshot', entry.sourceId);
      if (!current || current.version > entry.after || !current.normative) {
        this.store.put(job.scope, 'reg-revision', entry.id, { ...entry, status: 'superseded' });
        continue;
      }
      if (current.version !== entry.after) continue;
      const relevant = job.results.filter(row => row.sourceId === entry.sourceId && row.sourceVersion === entry.after);
      const rows = relevant.filter(row => actionable.has(row.kind) && row.status !== 'REJECTED' &&
        entry.added.some(added => added.includes(row.sourceQuote) || row.sourceQuote.includes(added)));
      const recipient = settings.routes[entry.sourceId] || settings.recipient;
      const id = hash(job.scope + ':' + entry.id).slice(0, 28);
      if (rows.length && !this.store.get(job.scope, 'outbox', id)) {
        const dueAt = new Date(Date.parse(entry.observed) + settings.dueHours * 3600000).toISOString();
        const localeUrl = origin + '/#/findings/' + rows[0].id;
        const message = mailDraft({ title: current.title, version: entry.after, url: current.url, rows, localeUrl, dueAt,
          exceptions: relevant.filter(row => row.kind === 'EXCEPTION').length });
        const status = settings.enabled && recipient ? 'queued' : 'skipped';
        this.store.put(job.scope, 'outbox', id, { id, ...message, recipient, status, dueAt, sourceId: entry.sourceId,
          version: entry.after, auditId: job.id, docs: new Set(rows.map(row => row.docId)).size,
          created: clock(), reason: status === 'skipped' ? 'Для редакции не включена отправка или не задан адрес.' : '' });
      }
      this.store.put(job.scope, 'reg-revision', entry.id, { ...entry, status: 'audited' });
    }
  }

  test(scope, origin) {
    const settings = this.policy(scope);
    if (!settings.recipient || !this.connection()?.sender) throw new AppError('Подключите Gmail и сохраните адрес для теста.');
    const id = randomUUID();
    const row = { id, recipient: settings.recipient, status: 'queued', test: true, created: clock(),
      subject: 'Regulation Guardian · тестовое письмо', body: 'Пробная отправка уведомлений. Guardian — ' + origin };
    const { body, ...visible } = this.store.put(scope, 'outbox', id, row);
    return visible;
  }

  dispatch(scope) {
    if (this.active) return this.active;
    const connection = this.connection();
    if (!connection?.sender) return Promise.resolve();
    const settings = this.policy(scope);
    const entry = this.store.transaction(() => {
      for (const interrupted of this.store.list(scope, 'outbox').filter(row => row.status === 'sending')) {
        this.store.put(scope, 'outbox', interrupted.id, { ...interrupted, status: 'uncertain',
          reason: 'Приложение было остановлено во время отправки. Проверьте исходящие письма.' });
      }
      const next = this.store.list(scope, 'outbox').filter(row => row.status === 'queued')
        .sort((a, b) => a.created.localeCompare(b.created))[0];
      if (!next) return null;
      const currentRecipient = settings.routes[next.sourceId] || settings.recipient;
      if ((!next.test && !settings.enabled) || currentRecipient !== next.recipient) {
        this.store.put(scope, 'outbox', next.id, { ...next, status: 'skipped', reason: 'Настройка получателя изменилась.' });
        return null;
      }
      return this.store.put(scope, 'outbox', next.id, { ...next, status: 'sending' });
    });
    if (!entry) return Promise.resolve();
    this.active = this.gmail.send(connection, entry).then(messageId => {
      this.store.put(scope, 'outbox', entry.id, { ...entry, messageId, status: 'sent', sentAt: clock() });
    }).catch(error => {
      const certain = [400, 401, 403, 404, 429].includes(error.status);
      this.store.put(scope, 'outbox', entry.id, { ...entry, status: certain ? 'failed' : 'uncertain',
        reason: certain ? `Gmail вернул HTTP ${error.status}. Проверьте доступ и лимиты.` :
          'Ответ об отправке не подтверждён. Проверьте исходящие письма.' });
    }).finally(() => { this.active = null; });
    return this.active;
  }
}
