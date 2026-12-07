import { esc, action, blank, cardHead, excerpts, field, head, icon, jump, kindPill, pill, selector, stamp } from './ui.mjs';

const byOutcome = {
  new: 'Новое расхождение', existing: 'Уже открыто', exception: 'Исключение сохраняется',
  resolved: 'Устранится', review: 'Проверить вручную'
};
const priorities = ['new', 'existing', 'exception', 'resolved', 'review'];
const documentLink = (id, label) => jump(label, '#/documents/' + encodeURIComponent(id));

export function impactCandidates(source) {
  return source?.text.filter(text => text.length > 10 && text.length <= 15000 &&
    !/^\d+\.\s/u.test(text)) ?? [];
}

export function deadlineExampleIndex(quotes) {
  return quotes.findIndex(text => /(?:^|\s)Стандартные заявки согласуются не позднее 5 рабочих дней\./u.test(text));
}

export function impactPage(source, draft, documents, progress, canWrite) {
  const norms = documents.filter(doc => doc.normative);
  if (!draft && !source) {
    return head('Предпросмотр последствий', 'Измените один пункт и проверьте, на какие документы повлияет новая редакция.') +
      `<section class="card">${blank('Выберите регламент', 'Для оценки нужен нормативный источник.',
        norms.length ? jump('Открыть регламент', '#/impact/' + encodeURIComponent(norms[0].id)) : jump('Синхронизировать документы', '#/documents'))}</section>`;
  }
  const controls = draft ? jump('Новый черновик', '#/impact/' + encodeURIComponent(draft.sourceId)) : documentLink(source.id, 'Открыть регламент');
  const title = draft?.title ?? source.title;
  const header = head('Предпросмотр последствий', title, controls) + `<div data-progress>${progress}</div>`;
  if (!draft) {
    const quotes = impactCandidates(source);
    const initial = Math.max(0, quotes.findIndex(text => /^\d+\.\d+\./u.test(text)));
    if (!quotes.length) return header + `<section class="card">${blank('Нет пункта для замены', 'Откройте текст документа.')}</section>`;
    const example = deadlineExampleIndex(quotes) >= 0;
    return header + `<section class="card">${cardHead('Черновик', 'Опубликована редакция ' + source.version)}
      <form class="card-body stack" id="impact-form">
        ${selector('Регламент', 'impactSource', norms.map(doc => [doc.id,doc.title]), source.id)}
        ${selector('Исходный пункт', 'quoteIndex', quotes.map((text,i) => [i,text.slice(0, 130)]), initial)}
        <blockquote class="document" id="impact-original">${esc(quotes[initial])}</blockquote>
        <label class="field"><span>Новый текст пункта</span><textarea rows="4" name="replacement" required maxlength="15000">${esc(quotes[initial])}</textarea></label>
        <div class="actions">
          <button type="submit" class="button primary">${icon('spark',16)}Рассчитать последствия</button>
          ${example ? action('Подставить 5 → 3 дня','impact-example','edit','sm') : ''}
          <span class="muted" id="impact-progress" role="status"></span>
        </div>
      </form></section>`;
  }
  const groups = priorities.flatMap(outcome => {
    const rows = draft.results.filter(row => row.outcome === outcome);
    if (!rows.length) return [];
    const label = byOutcome[outcome];
    return `<section class="card">${cardHead(label, 'Документов — ' + new Set(rows.map(row => row.docId)).size)}
      <ul class="link-list impact-results">${rows.map(row => `<li><div>
        <strong><a href="#/documents/${esc(row.docId)}">${esc(row.title)}</a></strong>
        <small>${esc(row.basis.join(' · '))}${row.owner ? ' · ' + esc(row.owner) : ''}</small>
        <p>${esc(row.reason)}</p><details><summary>Посмотреть пункты</summary>
        <blockquote>${esc(row.sourceQuote)}</blockquote><blockquote>${esc(row.quote)}</blockquote></details>
      </div>${kindPill(row.kind)}</li>`).join('')}</ul></section>`;
  }).join('');
  const [before, after] = excerpts(draft.quote, draft.replacement);
  const summary = [['new', 'Документов с новыми расхождениями'], ['existing', 'С открытыми расхождениями'], ['exception', 'С допустимыми исключениями']]
    .map(([key,label]) => `<div><strong>${new Set(draft.results.filter(row => row.outcome === key).map(row => row.docId)).size}</strong>${label}</div>`).join('');
  return header + `<div class="stack"><section class="card">${cardHead('Изменение',
    draft.status === 'published' ? 'Опубликована редакция ' + draft.publishedVersion : 'Прогноз для редакции ' + (draft.version + 1))}
    <div class="card-body"><div class="two-column"><div><h3>Действующий пункт</h3><div class="document">${before}</div></div>
      <div><h3>Новый пункт</h3><div class="document">${after}</div></div></div>
      <div class="mini-metrics">${summary}</div>
      <p class="notice">Проверено связанных страниц: ${draft.checked} из ${draft.available}.${draft.available > draft.checked ? ' Остальные страницы за пределами лимита анализа.' : ''}</p>
      <div class="form-actions">${draft.status === 'published' ? jump('Журнал уведомлений', '#/notifications') :
        canWrite ? action(draft.status === 'publishing' ? 'Проверить публикацию' : 'Опубликовать редакцию','impact-publish','check','primary') : ''}</div>
    </div></section>${groups || `<section class="card">${blank('Расхождений в проверенных страницах не найдено', 'Прогноз построен на текущих редакциях связанных документов.')}</section>`}</div>`;
}

const deliveryStates = {
  queued: ['В очереди', 'blue'], sending: ['Отправляется', 'blue'], sent: ['Принято Gmail', 'green'],
  failed: ['Ошибка', 'red'], uncertain: ['Проверьте исходящие', 'amber'], skipped: ['Пропущено', 'gray']
};

export function deliveryLog(rows) {
  if (!rows.length) return blank('Журнал пуст', 'Здесь появятся тестовые письма и уведомления о новых редакциях.');
  return `<div class="table-wrap"><table><thead><tr><th>Тема</th><th>Получатель</th><th>Статус</th><th>Зарегистрировано</th></tr></thead>
    <tbody>${rows.map(row => `<tr><td>${esc(row.subject)}${row.docs ? '<br><small class="muted">Документов: ' + row.docs + '</small>' : ''}</td>
      <td>${esc(row.recipient || '—')}</td><td>${pill(...(deliveryStates[row.status] || [row.status]))}
      ${row.reason ? '<br><small class="muted">' + esc(row.reason) + '</small>' : ''}</td><td>${esc(stamp(row.created))}</td></tr>`).join('')}</tbody></table></div>`;
}

export function notificationsPage(mail, documents) {
  const header = head('Уведомления', 'Письма ответственным по результатам проверки опубликованных редакций.');
  if (!mail) return header + `<section class="card">${blank('Настройки недоступны', 'Обновите страницу.')}</section>`;
  const norms = documents.filter(doc => doc.normative);
  return header + `<div class="stack"><div class="two-column">
    <section class="card">${cardHead('Отправитель Gmail', mail.connected ? mail.sender : '', pill(mail.connected ? 'Подключён' : 'Не подключён', mail.connected ? 'green' : 'gray'))}
      <form class="card-body stack" id="mail-oauth-form">
        ${field('OAuth Client ID','clientId',mail.clientId,'text','required')}
        ${field('OAuth Client Secret','clientSecret','','password',mail.hasClientSecret ? 'placeholder="Секрет сохранён"' : 'required')}
        <p class="notice">Адрес перенаправления для веб-клиента Google<br><code>${esc(mail.redirectUri)}</code></p>
        <div class="actions"><button type="submit" class="button">${icon('external',16)}${mail.connected ? 'Подключить другой аккаунт' : 'Подключить Gmail'}</button></div>
      </form></section>
    <section class="card">${cardHead('Получатели и сроки')}
      <form class="card-body stack" id="mail-policy-form">
        ${field('Получатель по умолчанию','recipient',mail.recipient,'email','placeholder="owner@example.com"')}
        ${field('Срок реакции, часов','dueHours',mail.dueHours,'number','min="1" max="168" step="1" required')}
        ${norms.length ? `<details><summary>Отдельные получатели по регламентам</summary><div class="stack evaluation-note">
          ${norms.map(doc => field(doc.title, 'owner-' + doc.id, mail.routes[doc.id] || '', 'email')).join('')}</div></details>` : ''}
        <label class="check"><input type="checkbox" name="enabled" ${mail.enabled ? 'checked' : ''}
          ${mail.connected ? '' : 'disabled aria-describedby="mail-disabled-help"'}>Отправлять письма автоматически</label>
        ${mail.connected ? '' : '<small id="mail-disabled-help" class="muted">Подключите Gmail, чтобы включить автоматическую отправку.</small>'}
        <div class="actions"><button type="submit" class="button primary">${icon('check',16)}Сохранить настройки отправки</button>
          ${mail.connected && mail.recipient ? action('Проверить отправку','mail-test','spark','sm') : ''}</div>
      </form></section></div>
    <section class="card">${cardHead('Журнал отправки','Одна запись на изменённую редакцию.')}
      <div id="delivery-log">${deliveryLog(mail.history)}</div></section></div>`;
}
