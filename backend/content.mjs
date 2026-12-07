import { createHash } from 'node:crypto';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', bull: '•', middot: '·', thinsp: '\u2009', minus: '−' };
export const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function decodeEntity(entity, code) {
  if (!code.startsWith('#')) return entities[code.toLowerCase()] ?? entity;
  const number = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
  return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : entity;
}
const decode = value => value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, decodeEntity);

function visibleTextSpans(raw) {
  let text = '';
  const spans = [];
  for (const match of raw.matchAll(/&(#x[\da-f]+|#\d+|[a-z]+);|./gisu)) {
    const slice = match[1] ? decodeEntity(match[0], match[1]) : match[0];
    const encoded = slice !== match[0];
    for (let offset = 0; offset < slice.length; offset++) {
      const start = match.index + (encoded ? 0 : offset);
      const end = match.index + (encoded ? match[0].length : offset + 1);
      const char = /\s/u.test(slice[offset]) ? ' ' : slice[offset];
      if (char === ' ' && text.endsWith(' ')) spans.at(-1)[1] = end;
      else {
        text += char;
        spans.push([start, end]);
      }
    }
  }
  return { text, spans };
}

export function blocks(html, { evidenceOnly = false } = {}) {
  const paragraphs = [];
  let part = '';
  let outsideLink = '';
  let linkDepth = 0;
  let heading = false;
  const flush = () => {
    const text = part.replace(/\s+/gu, ' ').trim();
    if (text && (!evidenceOnly || !heading && /[\p{L}\p{N}]/u.test(outsideLink) &&
      !/^(?:см\.?\s*(?:также)?|ссылка)\s*[:.]?$/iu.test(outsideLink.trim()))) paragraphs.push(text);
    part = '';
    outsideLink = '';
  };
  const safe = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|iframe)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  for (const token of safe.match(/<[^<>]*>|[^<]+|</g) ?? []) {
    if (/^<\/?(?:p|li|h[1-6]|br|div|tr|blockquote|section|pre|hr|td|th)\b/i.test(token)) {
      flush();
      if (evidenceOnly && /^<\/?(?:h[1-6]|th)\b/i.test(token)) heading = !token.startsWith('</');
    } else if (evidenceOnly && /^<\/?(?:a|ac:link)(?=[\s/>])/i.test(token) && !token.endsWith('/>')) {
      linkDepth = Math.max(0, linkDepth + (token.startsWith('</') ? -1 : 1));
    } else if (!token.startsWith('<')) {
      const text = decode(token);
      part += text;
      if (evidenceOnly && !linkDepth) outsideLink += text;
    }
  }
  flush();
  return paragraphs;
}

export function links(html) {
  const ids = new Set();
  for (const match of html.matchAll(/(?:data-page|ri:content-id)\s*=\s*["']([\w-]+)["']|href\s*=\s*["'][^"'<>]*?(?:\/pages\/|[?&](?:amp;)?pageId=)([\w-]+)(?=[/?&#"'])/gi)) {
    ids.add(match[1] ?? match[2]);
  }
  return [...ids];
}

export function linkedTitles(html) {
  return [...html.matchAll(/<ri:page\b[^>]*\bri:content-title\s*=\s*["']([^"'<>]+)["']/gi)]
    .map(match => decode(match[1]));
}

export const hash = value => createHash('sha256').update(value).digest('hex');
export const documentRevision = page => hash(JSON.stringify([
  page.id, page.space, page.version, page.generation ?? page.updated, page.body
]));
export const words = text => new Set((text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter(word => word.length > 3).map(word => word.slice(0, 6)));

export function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : '';
  } catch {
    return '';
  }
}

export function replaceQuote(html, quote, replacement) {
  if (!quote || !blocks(html).some(text => text.includes(quote))) return null;
  const candidate = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|iframe)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)|<[^<>]*>|[^<]+|</gi;
  let matchRange;
  for (const match of html.matchAll(candidate)) {
    if (match[0].startsWith('<')) continue;
    if (!decode(match[0]).replace(/\s+/gu, ' ').includes(quote)) continue;
    const { text, spans } = visibleTextSpans(match[0]);
    const offset = text.indexOf(quote);
    if (offset === -1) continue;
    if (matchRange || text.indexOf(quote, offset + 1) !== -1) return null;
    matchRange = [match.index + spans[offset][0], match.index + spans[offset + quote.length - 1][1]];
  }
  if (!matchRange) return null;
  const [start, end] = matchRange;
  return html.slice(0, start) + escape(replacement) + html.slice(end);
}

export const documentHash = page => hash(JSON.stringify([
  page.body, page.title, page.parent, page.labels ?? [], page.kind, page.owner, page.effective
]));

export function textDiff(before, after) {
  const oldLines = blocks(before ?? '');
  const newLines = blocks(after ?? '');
  const removed = oldLines.filter(line => !newLines.includes(line));
  const added = newLines.filter(line => !oldLines.includes(line));
  return { removed, added };
}
