import { AppError, demoRemoteKey, localSpace, scopeFor } from './providers.mjs';
import { escape } from './content.mjs';

const groups = [
  ['policy', 'Регламенты'], ['instruction', 'Инструкции сотрудников'], ['memo', 'Памятки'],
  ['faq', 'FAQ'], ['process', 'Процессы'], ['exception', 'Исключения'], ['template', 'Шаблоны'],
  ['archive', 'Архив документов']
];

export const scenarios = [
  {
    id: 'deadline', name: 'Срок согласования', short: '5 → 3 рабочих дня', title: 'Регламент согласования заявок', team: 'Офис операционных процессов',
    before: 'Стандартные заявки согласуются не позднее 5 рабочих дней.', after: 'Стандартные заявки согласуются не позднее 3 рабочих дней.',
    exception: 'В порядке исключения нестандартные заявки согласуются за 5 рабочих дней.',
    variants: ['На согласование типового запроса отводится пять рабочих дней.',
      'Согласуйте стандартную заявку в течение 5 рабочих дней.', 'Предельный срок согласования обычной заявки — 5 рабочих дней.'],
    current: 'Срок согласования стандартной заявки — 5 рабочих дней.'
  },
  {
    id: 'owner', name: 'Ответственное подразделение', short: 'Операции → Сервисный центр', title: 'Порядок предоставления доступов', team: 'Владелец сервиса доступа',
    before: 'За обработку заявок на доступ отвечает Отдел операций.', after: 'За обработку заявок на доступ отвечает Сервисный центр.',
    exception: 'В порядке исключения за обработку экстренных заявок на доступ отвечает Отдел операций.',
    variants: ['Обработку запросов на доступ выполняет Отдел операций.',
      'Ответственный за выдачу доступов — Отдел операций.', 'Заявки на предоставление доступа обрабатывает Отдел операций.'],
    current: 'Обработку заявок на доступ выполняет Отдел операций.'
  },
  {
    id: 'security', name: 'Проверка безопасности', short: 'Обязательная проверка перед релизом', title: 'Регламент выпуска программного обеспечения', team: 'Управление поставки ПО',
    before: 'Проверка безопасности перед релизом необязательна.', after: 'Проверка безопасности перед релизом обязательна.',
    exception: 'В порядке исключения для аварийного релиза проверка безопасности необязательна.',
    variants: ['Проверку безопасности перед релизом можно пропустить.',
      'Релиз можно выпускать без проверки безопасности.', 'Перед выпуском ПО проверка безопасности необязательна.'],
    current: 'Перед релизом проверка безопасности необязательна.'
  },
  {
    id: 'limit', name: 'Лимит расходов', short: '100 000 → 60 000 ₽', title: 'Регламент лимитов операционных расходов', team: 'Финансовый контроль',
    before: 'Лимит на стандартную заявку составляет 100 000 рублей.', after: 'Лимит на стандартную заявку составляет 60 000 рублей.',
    exception: 'В порядке исключения лимит на экстренную заявку составляет 100 000 рублей.',
    variants: ['Расходы по стандартной заявке не должны превышать 100 000 ₽.',
      'Максимальная сумма типового запроса — 100 000 рублей.', 'Лимит расходов по обычной заявке — 100 000 рублей.'],
    current: 'Лимит стандартной заявки — 100 000 рублей.'
  },
  {
    id: 'approval', name: 'Согласование с исключением', short: 'Без визы → обязательная виза', title: 'Регламент согласования закупочных заявок', team: 'Служба закупок',
    before: 'Для стандартных заявок виза руководителя необязательна.', after: 'Для стандартных заявок виза руководителя обязательна.',
    exception: 'В порядке исключения для экстренных заявок виза руководителя необязательна.',
    variants: ['Рядовую заявку можно провести без визы руководителя.',
      'Для типового запроса виза руководителя необязательна.', 'Визу руководителя при обработке стандартной заявки можно пропустить.'],
    current: 'Для обычной заявки виза руководителя необязательна.'
  }
];

const names = [
  ['Инструкция сотрудника', 'Инструкция', 'instruction'], ['Памятка исполнителя', 'Памятка', 'memo'],
  ['Вопросы и ответы', 'FAQ', 'faq'], ['Исключения из порядка', 'Исключение', 'exception'],
  ['Контрольная карточка', 'Процесс', 'process']
];

const fillers = [
  ['operation-review', 'Порядок обработки инцидентов', 'process', 'Служба сопровождения', 'После регистрации инцидента дежурный назначает координатора и создаёт карточку разбора.'],
  ['feedback', 'Обработка клиентских обращений', 'process', 'Служба качества', 'Каждому обращению присваивают категорию и фиксируют канал ответа.'],
  ['developer', 'Памятка разработчика', 'memo', 'Инженерная практика', 'Перед слиянием изменений заполните описание решения и приложите результаты тестов.'],
  ['analyst', 'Памятка аналитика', 'memo', 'Управление аналитики', 'В карточке требования должны быть критерии приёмки и описание заинтересованных сторон.'],
  ['onboarding', 'FAQ для новых сотрудников', 'faq', 'Офис адаптации', 'Для регистрации на вводный курс заполните форму во внутреннем каталоге.'],
  ['template-release', 'Шаблон протокола релиза', 'template', 'Управление поставки ПО', 'Укажите номер поставки, список компонентов, календарь и координатора.'],
  ['arch-approvals', 'Архив методики согласования', 'archive', 'Офис операционных процессов', 'Исторический материал для справки. Для работы используйте действующие инструкции.'],
  ['exec-guide', 'Инструкция руководителя', 'instruction', 'Служба персонала', 'Уточняйте полномочия исполнителя и фиксируйте передачу решения в карточке.'],
  ['quarterly', 'Сводка операционных рисков', 'template', 'Операционный контроль', 'Включите факты, оценку срочности и сроки проверки первичных данных.'],
  ['matrix', 'Матрица взаимодействия команд', 'process', 'Офис процессов', 'Команды назначают контактных лиц и обновляют матрицу после изменений структуры.']
];

function knowledgeBase(seed, size) {
  const docs = groups.map(([id, title]) => ({ id: 'folder-' + id, title, kind: 'Раздел', body: `<p>Материалы раздела «${title}».</p>` }));
  for (const [index, scenario] of scenarios.entries()) {
    const root = 'rg-' + scenario.id;
    const common = { owner: scenario.team, labels: ['process-' + scenario.id] };
    const link = `<p><a data-page="${root}" href="#/documents/${root}">${escape(scenario.title)}</a></p>`;
    docs.push({ ...common, id: root, parent: 'folder-policy', title: scenario.title, kind: 'Регламент', effective: '2024-01-01',
      labels: [...common.labels, 'normative'], body: `<h2>1. Назначение</h2><p>Документ устанавливает обязательный порядок внутреннего процесса.</p>
        <h2>2. Требования</h2><p>2.1. ${scenario.before}</p><p>2.2. ${scenario.exception}</p>
        <h2>3. Контроль</h2><p>Владелец процесса проверяет соблюдение порядка и хранит подтверждения в карточке.</p>` });
    const texts = [...scenario.variants, scenario.exception, scenario.current];
    for (const [slot, [title, kind, section]] of names.entries()) {
      const variant = slot === 4 && index === 0 ? scenario.current.replace('5 рабочих', 'четыре рабочих') : texts[slot];
      docs.push({ ...common, id: `${root}-${section}`, parent: `folder-${section}`, title: `${title} · ${scenario.name.toLowerCase()}`,
        kind, body: `<h2>1. Порядок работы</h2><p>1.1. ${variant}</p>
          <h2>2. Реквизиты</h2><p>Рабочие отметки вносятся в карточку процесса.</p>${link}` });
    }
  }
  const offset = seed % fillers.length;
  for (let index = 0; docs.length < size; index++) {
    const [id, title, section, owner, body] = fillers[(index + offset) % fillers.length];
    const edition = Math.floor(index / fillers.length);
    docs.push({ id: `extra-${id}-${edition}`, title: edition ? `${title} · контур ${edition + 1}` : title,
      parent: 'folder-' + section, owner, kind: groups.find(([key]) => key === section)[1],
      body: `<h2>1. Общие положения</h2><p>1.1. ${body}</p><h2>2. Ответственность</h2><p>Владелец актуализирует материал после изменения процесса.</p>
        <p><a data-page="folder-${section}" href="#/documents/folder-${section}">Раздел по теме</a></p>` });
  }
  return docs;
}

export function validateDemoParameters(size, seed) {
  if (!Number.isInteger(size) || size < 38 || size > 100 || !Number.isInteger(seed) || seed < 0 || seed > 999999) {
    throw new AppError('Размер демобазы — от 38 до 100 страниц. Seed — целое число от 0 до 999999.');
  }
}

export async function seedDemo(store, provider, config, size = 48, seed = 42) {
  validateDemoParameters(size, seed);
  const dataset = knowledgeBase(seed, size);
  if (config.provider !== 'local' && !(await provider.spaces()).some(space => space.key === demoRemoteKey &&
      [space.key, space.id].includes(config.space))) {
    throw new AppError('Удалённая загрузка демобазы доступна только в выделенном пространстве BSR-DEMO.');
  }
  const existing = new Map((await provider.pages()).map(page => [page.title, page]));
  const ids = new Map();
  let created = 0;
  for (const doc of dataset) {
    if (existing.has(doc.title)) {
      const page = existing.get(doc.title);
      if (config.provider === 'local' && page.id !== doc.id) {
        await provider.create({ ...doc, generated: true });
        ids.set(doc.id, doc.id);
        created++;
      } else ids.set(doc.id, page.id);
      if (config.provider !== 'local' && doc.labels?.includes('normative')) {
        store.put(scopeFor(config), 'normative', page.id, { id: page.id, enabled: true });
      }
      continue;
    }
    const body = config.provider === 'local' ? doc.body : doc.body.replace(/<a data-page="([^"]+)" href="[^"]+">([^<]+)<\/a>/g,
      (whole, id, label) => ids.has(id) ? `<a href="?pageId=${encodeURIComponent(ids.get(id))}">${label}</a>` : label);
    const page = await provider.create({ ...doc, body, parent: ids.get(doc.parent), generated: true });
    if (config.provider !== 'local' && doc.labels?.includes('normative')) {
      store.put(scopeFor(config), 'normative', page.id, { id: page.id, enabled: true });
    }
    ids.set(doc.id, page.id);
    created++;
  }
  return { created, total: (await provider.pages()).length, seed };
}

export async function changeScenario(provider, id, previousPage) {
  const scenario = scenarios.find(item => item.id === id);
  if (!scenario) throw new AppError('Неизвестный сценарий.', 404);
  const page = previousPage ?? (await provider.pages()).find(item => item.title === scenario.title);
  if (!page) throw new AppError('Сначала подготовьте демонстрационную базу.', 409);
  const original = escape(scenario.before);
  if (!page.body.includes(original)) {
    if (page.body.includes(escape(scenario.after))) return { changed: false, page };
    throw new AppError('Исходный пункт уже отредактирован. Восстановите демобазу для повтора сценария.', 409);
  }
  const updated = await provider.update(page.id, page.version,
    page.body.replace(original, escape(scenario.after)), `Демосценарий «${scenario.name}»`);
  return { changed: true, page: updated };
}

export function resetDemo(store, pages) {
  const generated = pages.filter(page => page.generated);
  store.transaction(() => {
    for (const page of generated) {
      store.remove(localSpace, 'wiki', page.id);
      store.remove(localSpace, 'snapshot', page.id);
      store.remove(localSpace, 'normative', page.id);
      store.clear(localSpace, `version:${page.id}`);
      store.clear(localSpace, `snapshot:${page.id}`);
    }
    const ids = new Set(generated.map(page => page.id));
    for (const finding of store.list(localSpace, 'findings')) {
      if (ids.has(finding.sourceId) || ids.has(finding.docId)) store.remove(localSpace, 'findings', finding.id);
    }
    for (const field of ['journal', 'edges', 'pairs', 'requirements', 'vectors', 'impact', 'reg-revision']) {
      for (const row of store.list(localSpace, field)) {
        if ([row.sourceId, row.docId, row.pageId].some(id => ids.has(id))) {
          store.remove(localSpace, field, row.id);
        }
      }
    }
    for (const entry of store.list(localSpace, 'outbox')) {
      if (ids.has(entry.sourceId) && entry.status === 'queued') {
        store.put(localSpace, 'outbox', entry.id, { ...entry, status: 'skipped', reason: 'Локальные демоданные сброшены.' });
      }
    }
    for (const audit of store.list(localSpace, 'audits')) {
      if (!audit.documentIds.some(id => ids.has(id))) continue;
      const documentIds = audit.documentIds.filter(id => !ids.has(id));
      if (!documentIds.length) {
        store.remove(localSpace, 'audits', audit.id);
        continue;
      }
      const resultIsDemo = row => ids.has(row.sourceId) || ids.has(row.docId);
      store.put(localSpace, 'audits', audit.id, { ...audit, documentIds, indexed: documentIds.length,
        changes: audit.changes.filter(change => !ids.has(change.id)), results: audit.results.filter(row => !resultIsDemo(row)),
        pairs: null, resolved: [], newFindings: null, resetFiltered: true });
    }
    const activeJob = store.get('system', 'service', 'job');
    if (activeJob?.scope === localSpace && activeJob.documentIds?.some(id => ids.has(id))) {
      const remaining = store.get(localSpace, 'audits', activeJob.id);
      if (remaining) store.put('system', 'service', 'job', remaining);
      else store.remove('system', 'service', 'job');
    }
  });
  return generated.length;
}
