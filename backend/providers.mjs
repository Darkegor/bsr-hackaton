import { randomUUID } from 'node:crypto';
import { documentRevision, hash, safeUrl } from './content.mjs';

export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export const localSpace = 'BSR-DEMO';
export const demoRemoteKey = 'BSRDEMO';
export const scopeFor = config => config.provider === 'local' ? localSpace :
  hash(`${config.provider}:${config.sourceUrl}:${config.space}`).slice(0, 24);

function assertVersion(page, expected) {
  if (page.version !== expected) throw new AppError('Версия страницы изменилась. Запустите повторный аудит.', 409);
}

export function assertDocumentRevision(page, revision) {
  if (documentRevision(page) !== revision) {
    throw new AppError('Страница изменилась или была создана заново. Обновите страницу перед сохранением.', 409);
  }
}

export class LocalWiki {
  constructor(store) { this.store = store; }
  async spaces() { return [{ id: localSpace, key: localSpace, name: 'Корпоративная база знаний' }]; }
  async demoSpace() { return (await this.spaces())[0]; }
  async pages() { return this.store.list(localSpace, 'wiki'); }
  async get(id) {
    const page = this.store.get(localSpace, 'wiki', id);
    if (!page) throw new AppError('Страница не найдена.', 404);
    return page;
  }
  async history(id) {
    await this.get(id);
    return this.store.list(localSpace, `version:${id}`).sort((a, b) => b.version - a.version);
  }
  async create(input) {
    return this.store.transaction(() => {
      const id = input.id || randomUUID();
      const existing = this.store.get(localSpace, 'wiki', id);
      if (existing) return existing;
      const { title, body, parent = null, labels = [], owner = '', kind = 'Документ', effective = null,
        generated = false } = input;
      return this.save({ id, title, body, parent, labels, owner, kind, effective, generated, generation: randomUUID(),
        space: localSpace, version: 1, updated: new Date().toISOString(), url: `#/documents/${id}` });
    });
  }
  async update(id, version, body, note) {
    return this.store.transaction(() => {
      const page = this.store.get(localSpace, 'wiki', id);
      if (!page) throw new AppError('Страница не найдена.', 404);
      assertVersion(page, version);
      return this.save({ ...page, body, version: version + 1, updated: new Date().toISOString(), note });
    });
  }
  save(page) {
    this.store.put(localSpace, `version:${page.id}`, String(page.version), page);
    return this.store.put(localSpace, 'wiki', page.id, page);
  }
}

export async function request(url, options = {}, { attempts = 2, timeout = 12000 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const deadline = AbortSignal.timeout(timeout);
      const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
      const response = await fetch(url, { ...options, signal, redirect: 'error' });
      if (attempt < attempts && (response.status === 429 || response.status >= 500)) {
        await response.body?.cancel();
        await new Promise(resolve => setTimeout(resolve, 300 * attempt));
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        const messages = { 401: 'Сервис отклонил учётные данные.', 403: 'Сервис запретил операцию.',
          404: 'Ресурс сервиса не найден. Проверьте URL и пространство.',
          409: 'Сервис отклонил обновление из-за конфликта версий.', 429: 'Достигнут лимит запросов сервиса.' };
        const error = new AppError(messages[response.status] || `Сервис вернул HTTP ${response.status}.`, response.status);
        if (response.status === 429) error.retryAfter = response.headers.get('retry-after');
        throw error;
      }
      return { data: await response.json(), link: response.headers.get('link') };
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof AppError) throw error;
      if (attempt === attempts) throw new AppError('Сервис недоступен или вернул некорректный JSON.', 502);
      await new Promise(resolve => setTimeout(resolve, 300 * attempt));
    }
  }
}

export class Confluence {
  constructor(config) {
    this.config = config;
    this.cloud = config.provider === 'cloud';
    this.base = config.sourceUrl.replace(/\/$/, '');
    const root = new URL(this.base);
    if (this.cloud && !root.pathname.endsWith('/wiki')) this.base += '/wiki';
    this.root = new URL(this.base);
    this.api = this.cloud ? '/api/v2' : '/rest/api';
    this.headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    if (config.token) {
      this.headers.Authorization = this.cloud || config.sourceAuth === 'basic'
        ? 'Basic ' + Buffer.from(`${config.email}:${config.token}`).toString('base64')
        : 'Bearer ' + config.token;
    }
  }

  query(path, params = {}) {
    return this.base + this.api + path + '?' + new URLSearchParams(params);
  }

  async getJson(url, method = 'GET', body, options = {}) {
    return request(url, { method, headers: this.headers, body: body && JSON.stringify(body), signal: options.signal },
      { attempts: method === 'GET' ? 2 : 1, ...options });
  }

  async all(url, options) {
    const items = [];
    const visited = new Set();
    while (url) {
      if (visited.has(url) || visited.size >= 300) throw new AppError('Confluence вернул некорректную пагинацию.', 502);
      visited.add(url);
      const { data, link } = await this.getJson(url, 'GET', undefined, options);
      if (!Array.isArray(data.results)) throw new AppError('Confluence вернул неожиданный список.', 502);
      items.push(...data.results);
      const next = data._links?.next || link?.match(/<([^>]+)>\s*;\s*rel="?next"?/i)?.[1];
      if (!next) break;
      const target = new URL(next, url);
      if (!this.cloud && target.origin === this.root.origin && target.pathname.startsWith('/rest/api/')) {
        target.pathname = this.root.pathname.replace(/\/$/, '') + target.pathname;
      }
      if (this.cloud && target.origin === this.root.origin && target.pathname.startsWith('/api/v2/')) {
        target.pathname = this.root.pathname.replace(/\/$/, '') + target.pathname;
      }
      const prefix = this.root.pathname.replace(/\/$/, '') + this.api + '/';
      if (target.origin !== this.root.origin || !target.pathname.startsWith(prefix)) {
        throw new AppError('Confluence вернул ссылку пагинации за пределами API.', 502);
      }
      url = target.href;
    }
    return items;
  }

  async spaces() {
    const list = await this.all(this.query(this.cloud ? '/spaces' : '/space', { limit: '100' }));
    return list.map(space => ({ id: String(this.cloud ? space.id : space.key), key: space.key, name: space.name }));
  }

  async demoSpace() {
    this.checkWrite();
    const existing = (await this.spaces()).find(space => space.key === demoRemoteKey);
    if (existing) return existing;
    const path = this.cloud ? '/spaces' : '/space';
    const { data } = await this.getJson(this.query(path), 'POST', {
      key: demoRemoteKey, name: localSpace, ...(this.cloud ? { createPrivateSpace: true } : {})
    });
    const id = this.cloud ? data.id : data.key;
    if (!id) throw new AppError('Confluence не вернул идентификатор созданного пространства. Обновите список.', 502);
    return { id: String(id), key: data.key ?? demoRemoteKey, name: data.name ?? localSpace };
  }

  async spaceId() {
    if (!this.cloud) return this.config.space;
    if (/^\d+$/.test(this.config.space)) return this.config.space;
    const space = (await this.spaces()).find(row => row.key === this.config.space);
    if (!space) throw new AppError('Пространство Confluence не найдено.', 404);
    return space.id;
  }

  page(item) {
    const labelRows = this.cloud ? item.labels?.results : item.metadata?.labels?.results;
    const labels = (labelRows ?? []).map(label => label.name);
    const href = item._links?.webui;
    const url = href?.startsWith('/') && !href.startsWith(this.root.pathname + '/')
      ? this.base + href : href ? new URL(href, this.base + '/').href : '';
    const id = String(item.id);
    const parent = this.cloud ? item.parentId : item.ancestors?.at(-1)?.id;
    return { id, title: item.title, body: item.body?.storage?.value ?? '', labels,
      version: item.version?.number, updated: item.version?.createdAt || item.version?.when || item.createdAt,
      owner: item.version?.by?.displayName || item.owner?.displayName || '', ownerId: item.ownerId || undefined,
      parent: parent ? String(parent) : null,
      kind: labels.includes('normative') ? 'Регламент' : 'Страница', url: safeUrl(url) || this.base + '/pages/viewpage.action?pageId=' + encodeURIComponent(id),
      space: String(this.cloud ? item.spaceId : item.space?.key) };
  }

  async pages() {
    const space = await this.spaceId();
    const items = await this.all(this.cloud
      ? this.query(`/spaces/${encodeURIComponent(space)}/pages`, { 'body-format': 'storage', limit: '75' })
      : this.query('/content', { spaceKey: space, type: 'page', expand: 'body.storage,version,space,ancestors,metadata.labels', limit: '75' }));
    const pages = items.map(item => this.page(item));
    if (this.cloud) {
      for (let offset = 0; offset < pages.length; offset += 6) {
        await Promise.all(pages.slice(offset, offset + 6).map(async page => {
          const labels = await this.all(this.query(`/pages/${encodeURIComponent(page.id)}/labels`, { limit: '100' }));
          page.labels = labels.map(label => label.name);
          if (page.labels.includes('normative')) page.kind = 'Регламент';
        }));
      }
    }
    return pages;
  }

  async cloudVersions(signal) {
    const space = await this.spaceId();
    const items = await this.all(this.query(`/spaces/${encodeURIComponent(space)}/pages`, { status: 'current', limit: '100' }),
      { signal, attempts: 1, timeout: 8000 });
    return items.flatMap(item => Number.isSafeInteger(item.version?.number)
      ? [{ id: String(item.id), title: item.title, version: item.version.number }] : []);
  }

  async get(id, version) {
    const query = this.cloud ? { 'body-format': 'storage', ...(version ? { version } : {}) }
      : { expand: 'body.storage,version,space,ancestors,metadata.labels', ...(version ? { version, status: 'historical' } : {}) };
    const { data } = await this.getJson(this.query(this.path(id), query));
    const page = this.page(data);
    if (page.space !== await this.spaceId()) throw new AppError('Страница находится вне выбранного пространства.', 403);
    return page;
  }

  path(id) { return (this.cloud ? '/pages/' : '/content/') + encodeURIComponent(id); }

  async history(id) {
    await this.get(id);
    const rows = await this.all(this.query(this.path(id) + (this.cloud ? '/versions' : '/version'), { limit: '100' }));
    return rows.map(row => ({ version: row.number, updated: row.createdAt || row.when, note: row.message ?? '' }));
  }

  checkWrite() {
    if (!this.config.write) throw new AppError('Включите запись в выбранное пространство в настройках.', 403);
  }

  async create(input) {
    this.checkWrite();
    const space = await this.spaceId();
    const content = { representation: 'storage', value: input.body };
    const data = this.cloud
      ? { spaceId: space, status: 'current', title: input.title, parentId: input.parent || undefined, body: content }
      : { type: 'page', title: input.title, space: { key: space }, ancestors: input.parent ? [{ id: input.parent }] : undefined, body: { storage: content } };
    if (input.parent) await this.get(input.parent);
    const response = await this.getJson(this.query(this.cloud ? '/pages' : '/content'), 'POST', data);
    return this.get(String(response.data.id));
  }

  async update(id, version, body, note) {
    this.checkWrite();
    const page = await this.get(id);
    assertVersion(page, version);
    const content = { representation: 'storage', value: body };
    const edition = { number: version + 1, message: note };
    const data = this.cloud
      ? { id, title: page.title, status: 'current', body: content, version: edition }
      : { id, type: 'page', title: page.title, body: { storage: content }, version: edition };
    const result = await this.getJson(this.query(this.path(id)), 'PUT', data);
    return { ...page, body, version: result.data.version?.number || edition.number, updated: new Date().toISOString() };
  }
}

export const makeProvider = (store, config) => config.provider === 'local' ? new LocalWiki(store) : new Confluence(config);
