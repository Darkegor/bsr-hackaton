import test from 'node:test';
import assert from 'node:assert/strict';
import { Analyzer, findRelated } from '../backend/analysis.mjs';
import { setup } from './helpers.mjs';

const page = (clauses, title = 'Документ') => ({
  title, body: clauses.map((clause, index) => '<p>1.' + (index + 1) + '. ' + clause + '</p>').join('')
});

const cases = [
  ['different requirements',
    ['Стандартные заявки согласуют за 5 рабочих дней.'],
    ['Виза руководителя для стандартных заявок обязательна.'], []],
  ['same wording without a process link',
    ['Стандартные заявки на закупку согласуют за 3 рабочих дня.'],
    ['Стандартные заявки на закупку согласуют за 5 рабочих дней.'], ['AMBIGUOUS'], { sameProcess: false }],
  ['contracts and purchases',
    ['Стандартные договоры согласуют за 3 рабочих дня.'],
    ['Стандартные закупки согласуют за 6 рабочих дней.'], []],
  ['before and after release',
    ['Проверка безопасности перед релизом обязательна.'],
    ['Проверка безопасности после релиза необязательна.'], []],
  ['two subjects in the same purchases process',
    ['Лимит закупки на обучение — 50 000 рублей.'],
    ['Лимит закупки оборудования — 100 000 рублей.'], []],
  ['different named systems',
    ['Доступ к системе «Омега» оформляет Отдел поддержки.'],
    ['Доступ к системе «Альфа» оформляет Отдел операций.'], []],
  ['correct clause is the second',
    ['Стандартные закупки согласуют за 2 рабочих дня.', 'Стандартные договоры согласуют за 5 рабочих дней.'],
    ['Типовые договоры согласуют за 5 рабочих дней.'], ['CONSISTENT'], { sourceClause: '1.2' }],
  ['two competing rules',
    ['Стандартные закупки согласуют за 2 рабочих дня.', 'Стандартные закупки согласуют за 7 рабочих дней.'],
    ['Типовые закупки согласуют за 5 рабочих дней.'], ['AMBIGUOUS']],
  ['different request scopes',
    ['Стандартные договоры согласуют за 3 рабочих дня.'],
    ['Экстренные договоры согласуют за 5 рабочих дней.'], ['AMBIGUOUS']],
  ['confirmed conflict',
    ['Стандартные договоры согласуют за 3 рабочих дня.'],
    ['Типовые договоры согласуют за 5 рабочих дней.'], ['CONFLICT']],
  ['explicit exception',
    ['Стандартные договоры согласуют за 3 рабочих дня.', 'В порядке исключения нестандартные договоры согласуют за 5 рабочих дней.'],
    ['Нетиповые договоры согласуют за 5 рабочих дней.'], ['EXCEPTION']],
  ['previous revision of a different subject',
    ['Стандартные договоры согласуют за 3 рабочих дня.'],
    ['Типовые договоры согласуют за 5 рабочих дней.'], ['CONFLICT'],
    { earlier: ['Стандартные закупки согласуют за 5 рабочих дней.'] }],
  ['outdated text retained from a previous revision',
    ['Стандартные договоры согласуют за 3 рабочих дня.'],
    ['Типовые договоры согласуют за 5 рабочих дней.'], ['OUTDATED'],
    { earlier: ['Стандартные договоры согласуют за 5 рабочих дней.'] }],
  ['a replacement must preserve an independent clause in the same block',
    ['Стандартные договоры согласуют за 3 рабочих дня.'],
    ['Типовые договоры согласуют за 5 рабочих дней. Копию направляют в архив.'], ['CONFLICT'], { noReplacement: true }]
];

test('only comparable terms can produce a confirmed discrepancy', async () => {
  const analyzer = new Analyzer({ aiProvider: 'local' });
  for (const [name, norm, target, expected, options = {}] of cases) {
    const source = page(norm, 'Регламент');
    const previousPage = page(options.earlier ?? [], 'Предыдущая редакция');
    const rows = await analyzer.compare(source, page(target), await analyzer.extract(source),
      await analyzer.extract(previousPage), { previousPage, sameProcess: options.sameProcess });
    assert.deepEqual(rows.map(row => row.kind), expected, name);
    if (options.sourceClause) assert.equal(rows[0].sourceClause, options.sourceClause, name);
    if (options.noReplacement || expected.includes('AMBIGUOUS')) assert.equal(rows[0].replacement, '', name);
  }
});

test('only a process label or direct link establishes the process for an audit', () => {
  const sample = page(['Стандартные закупки согласуют за 3 рабочих дня.'], 'Согласование закупок');
  const source = { ...sample, id: 'norm', labels: ['internal', 'process-purchase'] };
  const ordinary = { ...sample, id: 'misc', labels: ['internal'] };
  const scoped = { ...sample, id: 'process', labels: ['process-purchase'] };
  const linked = { ...sample, id: 'linked', labels: [], body: sample.body + '<p><a data-page="norm">Регламент</a></p>' };
  const relationships = new Map(findRelated(source, [source, ordinary, scoped, linked])
    .map(candidate => [candidate.page.id, candidate.sameProcess]));
  assert.deepEqual([relationships.get('misc'), relationships.get('process'), relationships.get('linked')], [false, true, true]);
});

test('the draft forecast excludes linked rules for a different purchase subject', async t => {
  const system = await setup();
  t.after(() => system.end());
  const { api } = system;
  const norm = await api('documents', page(['Лимит закупки оборудования — 100 000 рублей.'], 'Лимиты закупок'));
  const revision = await api('documents/' + norm.id);
  await api('documents/' + norm.id + '/normative', { enabled: true, revisionToken: revision.revisionToken });
  const createRelated = (quote, title) => api('documents', { title,
    body: page([quote]).body + '<p><a data-page="' + norm.id + '">Лимиты закупок</a></p>' });
  const equipment = await createRelated('Лимит расходов на покупку оборудования — 100 000 рублей.', 'Карточка оборудования');
  const training = await createRelated('Лимит закупки на обучение — 100 000 рублей.', 'Карточка обучения');
  const draft = await api('documents/' + norm.id + '/impact', { version: revision.version, revisionToken: revision.revisionToken,
    quote: revision.text[0], replacement: revision.text[0].replace('100 000', '60 000') }, 201);
  assert.equal(draft.checked, 2);
  assert.ok(draft.results.some(row => row.docId === equipment.id && row.kind === 'OUTDATED'));
  assert.ok(draft.results.every(row => row.docId !== training.id));
});
