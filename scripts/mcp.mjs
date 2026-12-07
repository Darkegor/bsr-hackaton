import { createInterface } from 'node:readline';
import { actionable } from '../backend/analysis.mjs';
import { mailDraft } from '../backend/notifications.mjs';

const origin = new URL(process.env.GUARDIAN_MCP_ORIGIN ?? 'http://127.0.0.1:8787');
if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) ||
    origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  process.stderr.write('GUARDIAN_MCP_ORIGIN должен быть локальным HTTP-адресом Guardian.\n');
  process.exit(1);
}
const key = { type: 'string', pattern: '^[\\w-]{1,120}$' };
const selection = {
  type: 'object', additionalProperties: false,
  properties: { sourceId: key, draftId: key },
  oneOf: [{ required: ['sourceId'] }, { required: ['draftId'] }]
};
const tools = [
  { name: 'list_regulations', description: 'Список нормативных источников текущего пространства Guardian с идентификаторами и ссылками.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'get_regulation_impact', description: 'Доказательства, связанные документы и ответственные по опубликованной редакции или сохранённому прогнозу.',
    inputSchema: selection },
  { name: 'draft_regulation_email', description: 'Подготовить текст уведомления и адресата по выбранной редакции или прогнозу. Письмо не отправляется.',
    inputSchema: selection }
].map(tool => ({ ...tool, annotations: { readOnlyHint: true, destructiveHint: false } }));
const allowedVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

async function local(path) {
  let response;
  try { response = await fetch(origin.origin + '/api/' + path, { signal: AbortSignal.timeout(6000), redirect: 'error' }); }
  catch { throw new Error('Guardian недоступен. Запустите локальное приложение.'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Запрос к Guardian не выполнен.');
  return result;
}

function isActive(row) {
  return !['APPLIED', 'RESOLVED', 'REJECTED'].includes(row.status);
}

const shortSource = ({ id, title, version, url, owner }) => ({
  id, title, version, url, owner: owner || null, guardianUrl: origin.origin + '/#/documents/' + id
});

async function collect(args) {
  const id = args.draftId ?? args.sourceId;
  if (Object.keys(args).length !== 1 || typeof id !== 'string' || !/^[\w-]{1,120}$/.test(id)) {
    throw new Error('Укажите один идентификатор sourceId или draftId.');
  }
  if (args.draftId) {
    const draft = await local('impact/' + id);
    return { sourceId: draft.sourceId, title: draft.title, url: draft.url,
      version: draft.publishedVersion ?? draft.version + 1, forecast: true, checked: draft.checked,
      quote: draft.quote, replacement: draft.replacement, rows: draft.results,
      guardianUrl: origin.origin + '/#/impact/drafts/' + draft.id };
  }
  if (!args.sourceId) throw new Error('Неизвестный параметр.');
  const overview = await local('overview');
  const source = overview.documents.find(doc => doc.id === id && doc.normative);
  if (!source) throw new Error('Нормативный источник не найден в выбранном пространстве.');
  const rows = overview.findings.filter(row => row.sourceId === id && row.sourceVersion === source.version && isActive(row))
    .map(({ docId, docTitle, docUrl, docVersion, owner, kind, sourceQuote, sourceClause, clause, quote, reason, id }) =>
      ({ docId, docTitle, docUrl, docVersion, owner, kind, sourceQuote, sourceClause, clause, quote, reason,
        guardianUrl: origin.origin + '/#/findings/' + id }));
  const targets = new Map(overview.documents.map(doc => [doc.id, doc]));
  const links = overview.edges.filter(edge => edge.sourceId === id && targets.has(edge.docId))
    .map(edge => ({ ...shortSource(targets.get(edge.docId)), basis: edge.basis }));
  return { ...shortSource(source), sourceId: id, forecast: false, lastAudit: overview.lastAudit?.ended ?? null, rows, links };
}

async function invoke(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Аргументы должны быть объектом.');
  if (name === 'list_regulations') {
    if (Object.keys(args).length) throw new Error('Этот инструмент не принимает аргументы.');
    const data = await local('overview');
    return { space: data.space, regulations: data.documents.filter(doc => doc.normative).map(shortSource) };
  }
  const impact = await collect(args);
  const config = await local('notifications');
  const recipient = config.routes[impact.sourceId] || config.recipient || null;
  if (name === 'get_regulation_impact') return { ...impact, notificationRecipient: recipient };
  const rows = impact.rows.filter(row => actionable.has(row.kind));
  const exceptions = impact.rows.filter(row => row.kind === 'EXCEPTION').length;
  const message = mailDraft({ ...impact, rows, exceptions, localeUrl: impact.guardianUrl,
    dueAt: new Date(Date.now() + config.dueHours * 3600000).toISOString() });
  return { recipient, ...message };
}

const stream = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = result => process.stdout.write(JSON.stringify(result) + '\n');
const error = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
let state = 'new';
for await (const line of stream) {
  let message;
  try { message = JSON.parse(line); } catch { error(null, -32700, 'Invalid JSON'); continue; }
  const { id, method, params } = message ?? {};
  if (message?.jsonrpc !== '2.0' || typeof method !== 'string') {
    error(id ?? null, -32600, 'Invalid request');
    continue;
  }
  if (id == null) {
    if (method === 'notifications/initialized' && state === 'starting') state = 'ready';
    continue;
  }
  const result = value => send({ jsonrpc: '2.0', id, result: value });
  if (method === 'ping') { result({}); continue; }
  if (method === 'initialize' && state === 'new') {
    state = 'starting';
    result({ protocolVersion: allowedVersions.includes(params?.protocolVersion) ? params.protocolVersion : allowedVersions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'regulation-guardian', version: '1.1.0' } });
  } else if (state !== 'ready') {
    error(id, -32002, 'Server not initialized');
  } else if (method === 'tools/list') {
    result({ tools });
  } else if (method === 'tools/call') {
    if (!tools.some(tool => params?.name === tool.name)) {
      error(id, -32602, 'Unknown tool');
      continue;
    }
    try {
      const data = await invoke(params.name, params.arguments ?? {});
      result({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data });
    } catch (failure) {
      result({ content: [{ type: 'text', text: failure.message }], isError: true });
    }
  } else {
    error(id, -32601, 'Method not found');
  }
}
