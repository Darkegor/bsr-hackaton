import { impactCandidates } from './impact.mjs';

export const normalize = text => String(text ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е');
export const impactQuestion = /черновик|прогноз|затрон|замен|последств|новая редакц|если.{0,30}измен|что (?:будет|изменится)/u;
export const explicitChange = /^(?:новый текст )?пункт(?:а)?\s+\d|(?:^|\s)со?\s+\d.*\s(?:до|на)\s+\d/u;

export function proposedEdit(question, page) {
  const command = question.match(/^\s*(?:новый текст )?пункт(?:а)?\s+([0-9]+(?:\.[0-9]+)+)\s*[:—]\s*(.+)$/isu);
  const numbers = normalize(question).match(/(?:^|\s)со?\s+(\d+(?:[ \u00a0\u202f]\d{3})*)\s+(?:до|на)\s+(\d+(?:[ \u00a0\u202f]\d{3})*)(?![\d.,])(?:\b|\s|$)/u);
  const candidates = impactCandidates(page);
  if (command) {
    const [, clause, text] = command;
    const prefix = clause + '. ';
    const matches = candidates.filter(line => line.startsWith(prefix));
    if (matches.length === 1) return { clause, quote: matches[0],
      replacement: text.trim().startsWith(prefix) ? text.trim() : prefix + text.trim() };
  }
  if (numbers && !/исключен|нестандарт|экстренн|аварийн/u.test(normalize(question))) {
    const [, before, after] = numbers;
    const matches = candidates.flatMap(quote => {
      const clause = quote.match(/^(\d+\.\d+)\.\s/u);
      if (!clause || /исключен|нестандарт|экстренн|аварийн/u.test(normalize(quote))) return [];
      const offset = clause[0].length;
      return [...quote.slice(offset).matchAll(/\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?/gu)]
        .filter(match => match[0].replace(/\s/gu, '') === before.replace(/\s/gu, ''))
        .map(match => ({ clause: clause[1], quote, start: offset + match.index, length: match[0].length }));
    });
    if (matches.length === 1) {
      const { clause, quote, start, length } = matches[0];
      return { clause, quote, replacement: quote.slice(0, start) + after + quote.slice(start + length) };
    }
  }
  return null;
}
