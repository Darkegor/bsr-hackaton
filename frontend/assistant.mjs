import { esc, icon, kinds, selector, stamp } from './ui.mjs';
import { normalize, impactQuestion, explicitChange, proposedEdit } from './assistant-edit.mjs';

const link = (page, id) => '#/' + page + (id ? '/' + encodeURIComponent(id) : '');
const activeProblem = row => ['CONFLICT', 'OUTDATED'].includes(row.kind) &&
  !['APPLIED', 'RESOLVED', 'REJECTED', 'WITHDRAWN'].includes(row.status);
const findingLink = row => ({ title: row.docTitle, href: link('findings', row.id), note: kinds[row.kind][0] });
const forecastLabels = {
  new: 'Новое расхождение', existing: 'Уже открыто', exception: 'Исключение сохраняется',
  resolved: 'Устранится', review: 'Требует проверки'
};

function forecastAnswer(draft) {
  return {
    text: `«${draft.title}». Проверено страниц: ${draft.checked} из ${draft.available}. Новых расхождений: ${new Set(draft.results.filter(row => row.outcome === 'new').map(row => row.docId)).size}.`,
    links: [...draft.results.slice(0, 5).map(row => ({ title: row.title, note: forecastLabels[row.outcome], href: link('documents', row.docId) })),
      { title: 'Открыть полный прогноз', href: link('impact/drafts', draft.id) }]
  };
}

function namedSource(question, docs, scenarios) {
  const mentioned = docs.filter(doc => normalize(question).includes(normalize(doc.title)));
  if (mentioned.length === 1) return mentioned[0];
  const terms = normalize(question).match(/[а-я]{4,}/gu) ?? [];
  const matches = scenarios.filter(scenario => {
    const words = normalize(scenario.name).match(/[а-я]{4,}/gu) ?? [];
    return words.length && words.every(word => terms.some(term => term.startsWith(word.slice(0, 5))));
  });
  return matches.length === 1 ? docs.find(doc => doc.title === matches[0].title) : undefined;
}

async function answer(question, source, draft, overview, api) {
  const normalized = normalize(question);
  const wantsForecast = impactQuestion.test(normalized);
  const wantsLinks = /связ|завис|ссыла/u.test(normalized);
  const wantsChange = explicitChange.test(normalized) && (wantsForecast || normalized.startsWith('пункт'));
  if (wantsChange) {
    if (!source) return { text: 'Какой регламент нужно проверить?', choose: true };
    const page = await api('/documents/' + encodeURIComponent(source.id));
    const edit = proposedEdit(question, page);
    if (!edit) return { text: 'Не удалось однозначно определить пункт и правку. Напишите номер и полный новый текст пункта или выберите его в предпросмотре.',
      links: [{ title: 'Выбрать пункт', href: link('impact', source.id) }] };
    const forecast = await api('/documents/' + encodeURIComponent(source.id) + '/impact', {
      version: page.version, revisionToken: page.revisionToken, ...edit
    });
    return { ...forecastAnswer(forecast), draft: forecast };
  }
  if (wantsForecast && draft && (!source || draft.sourceId === source.id)) return forecastAnswer(draft);
  if (wantsForecast || wantsLinks) {
    if (!source) return { text: 'Какой регламент нужно проверить?', choose: true };
    const docs = new Map(overview.documents.map(doc => [doc.id, doc]));
    const edges = overview.edges.filter(edge => edge.sourceId === source.id && docs.has(edge.docId));
    const links = edges.slice(0, 5).map(edge => ({
      title: docs.get(edge.docId).title, href: link('documents', edge.docId), note: edge.basis.join(' · ')
    }));
    if (wantsForecast) {
      return { text: `У «${source.title}» есть связанные страницы (${edges.length}). Что вы хотите поменять в регламенте? Напишите старое и новое значение или вставьте новую формулировку.`,
        waitingForEdit: true,
        links: [{ title: 'Открыть предпросмотр', href: link('impact', source.id) }, ...links] };
    }
    return { text: edges.length ? `«${source.title}». Связанных страниц по последнему аудиту: ${edges.length}.` :
      'Связи ещё не найдены. Проверьте этот регламент в аудите.',
    links: [...links, { title: edges.length ? 'Открыть карту связей' : 'Перейти к аудиту', href: edges.length ? link('graph', source.id) : link('agent') }] };
  }
  if (/расхожд|внимани|устар|противореч|ошиб|наш[её]л/u.test(normalized)) {
    const rows = overview.findings.filter(row => activeProblem(row) && (!source || row.sourceId === source.id));
    return { text: rows.length ? `Открытых расхождений: ${rows.length}. Откройте находку, чтобы увидеть цитаты и редакции.` :
      overview.lastAudit ? 'Открытых расхождений по этому запросу нет.' : 'Завершённых аудитов пока нет.',
    links: rows.slice(0, 5).map(findingLink) };
  }
  return { text: 'Какой документ или какую правку вы хотите проверить?', links: [{ title: 'Подключить модель для диалога', href: link('settings') }] };
}

export function mountAssistant(host, context, api, askAgent) {
  const messages = [];
  const seenFindings = new Set();
  const seenActivity = new Set();
  let scope;
  let lastAudit;
  let chatDraft;
  let selected;
  let open = false;
  let unread = 0;
  let pending = false;
  let pendingText = '';
  let waitingForEdit = false;
  let activityConnection;
  host.innerHTML = `<button type="button" class="assistant-launch" aria-expanded="false" aria-controls="assistant-panel">
    ${icon('spark', 19)}Помощник Guardian<span class="assistant-count" hidden></span></button>
    <aside class="assistant-panel" id="assistant-panel" aria-label="Помощник Guardian" hidden>
      <header><span class="assistant-mark">${icon('spark', 21)}</span><div><h2>Помощник Guardian</h2><p class="assistant-mode"></p></div>
      <button type="button" class="theme-button assistant-close" aria-label="Закрыть помощника">${icon('close',17)}</button></header>
      <div class="assistant-scope"></div>
      <div class="assistant-log" role="log" aria-label="Переписка с Guardian"></div>
      <div class="assistant-suggestions">
        <button type="button" data-ask="Покажи открытые расхождения.">Открытые расхождения</button>
        <button type="button" data-choose-edit>Проверить изменение</button>
        <button type="button" data-ask="Покажи связи открытого документа.">Связанные страницы</button>
      </div>
      <form class="assistant-form"><input name="question" aria-label="Вопрос помощнику" placeholder="Напишите вопрос…" maxlength="1200" autocomplete="off" required>
      <button class="button primary" type="submit" aria-label="Отправить вопрос">${icon('arrow',18)}</button></form>
    </aside>`;
  const launch = host.querySelector('.assistant-launch');
  const panel = host.querySelector('.assistant-panel');
  const field = host.querySelector('input');
  const log = host.querySelector('.assistant-log');
  const count = host.querySelector('.assistant-count');
  const scopeField = host.querySelector('.assistant-scope');
  const submit = host.querySelector('.assistant-form button');
  const mode = host.querySelector('.assistant-mode');

  function draw() {
    count.textContent = unread ? String(unread) : '';
    count.hidden = !unread;
    launch.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (!open) return;
    const { model, overview } = context();
    mode.textContent = model ? 'Агент · ' + model : 'Локальные команды · модель не подключена';
    const entries = messages.length ? messages : [{ text: 'Я покажу, что нашёл аудит, или помогу проверить правку до публикации.' }];
    log.innerHTML = entries.map(({ text, user, links, trace, choose, at }) => `<article class="assistant-message${user ? ' user' : ''}">
      ${at ? `<small class="assistant-event">Confluence · ${esc(stamp(at))}</small>` : ''}<p>${esc(text)}</p>${links?.length ? `<ul>${links.map(row => `<li><a href="${esc(row.href)}">
      <span>${esc(row.title)}${row.note ? `<small>${esc(row.note)}</small>` : ''}</span>${icon('arrow',14)}</a></li>`).join('')}</ul>` : ''}
      ${choose ? `<div class="assistant-choices" data-choice="${choose === 'related' ? 'related' : 'edit'}">${overview.documents.filter(doc => doc.normative).slice(0, 8)
        .map(doc => `<button type="button" data-select-regulation="${esc(doc.id)}">${esc(doc.title)}</button>`).join('') || '<span>Сначала синхронизируйте документы.</span>'}</div>` : ''}
      ${trace?.length ? `<small class="assistant-trace">Инструменты · ${esc(trace.join(' → '))}</small>` : ''}</article>`).join('') +
      (pending ? `<p class="assistant-pending" role="status">${esc(pendingText)}</p>` : '');
    submit.disabled = pending;
    const latest = log.lastElementChild;
    log.scrollTop = pending || !latest ? log.scrollHeight : Math.min(log.scrollHeight, latest.offsetTop - 7);
  }

  function controls() {
    const { overview, sourceId } = context();
    const norms = overview.documents.filter(doc => doc.normative);
    if (selected && !norms.some(doc => doc.id === selected)) selected = undefined;
    scopeField.innerHTML = selector('Регламент', 'assistant-source', [['', 'Все документы'], ...norms.map(doc => [doc.id, doc.title])], selected ?? sourceId ?? '');
  }

  function toggle() {
    open = !open;
    if (open) { unread = 0; controls(); }
    draw();
    if (open) field.focus();
    else launch.focus();
  }

  async function ask(input, quick = false) {
    const question = input.trim();
    if (!question || (pending && !quick)) return;
    const { overview, scenarios, draft, sourceId, model, contextId } = context();
    const askedScope = scope;
    const norms = overview.documents.filter(doc => doc.normative);
    const focused = norms.find(doc => doc.id === (selected ?? sourceId));
    const mentioned = namedSource(question, norms, scenarios);
    const source = mentioned ?? focused;
    if (mentioned && mentioned.id !== selected) { selected = mentioned.id; controls(); }
    if (quick) {
      const result = await answer(question, source, null, overview, api);
      if (scope !== askedScope) return;
      messages.push({ user: true, text: question }, result);
      if (messages.length > 40) messages.splice(0, messages.length - 40);
      draw();
      return;
    }
    messages.push({ user: true, text: question });
    if (messages.length > 40) messages.splice(0, messages.length - 40);
    pending = true;
    pendingText = model ? `${model} разбирает вопрос…` : 'Открываю результаты аудита…';
    draw();
    try {
      const requestDraft = [chatDraft, draft].filter(item => item && (!source || item.sourceId === source.id))
        .sort((a, b) => b.created.localeCompare(a.created))[0];
      const history = messages.slice(0, -1).filter(row => !row.alert).slice(-8)
        .map(row => ({ role: row.user ? 'user' : 'assistant', text: row.text }));
      const result = model ? await askAgent({ question, history, sourceId: source?.id, contextId, draftId: requestDraft?.id }, stage => {
        if (scope !== askedScope) return;
        pendingText = stage.phase === 'model' ? `${model} выбирает следующий шаг…` : `Агент выполняет · ${stage.label}`;
        const status = log.querySelector('.assistant-pending');
        if (status) status.textContent = pendingText;
      }) : await answer(waitingForEdit && /^со?\s+\d/u.test(normalize(question)) ? 'Что затронет изменение ' + question : question,
          source, requestDraft, overview, api);
      if (scope === askedScope) {
        if (result.draft) chatDraft = result.draft;
        if (!model) waitingForEdit = Boolean(result.waitingForEdit);
        messages.push(result);
      }
    } catch (error) {
      if (scope === askedScope) messages.push({ text: error.message || 'Не удалось получить ответ.' });
    } finally { pending = false; draw(); }
  }

  function chooseEdit(doc) {
    if (pending) return;
    messages.push(doc ? { text: `Что меняется в «${doc.title}»? Напишите старое и новое значение или вставьте новую формулировку пункта.` } :
      { text: 'В каком регламенте вы хотите проверить изменение?', choose: true });
    waitingForEdit = Boolean(doc);
    draw();
    if (doc) field.focus();
  }

  launch.addEventListener('click', toggle);
  panel.querySelector('.assistant-close').addEventListener('click', toggle);
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') toggle(); });
  panel.addEventListener('click', event => {
    const { overview, sourceId, contextId } = context();
    const quick = event.target.closest('[data-ask]');
    if (quick?.dataset.ask.startsWith('Покажи связи') && !(contextId || (selected ?? sourceId))) {
      messages.push({ text: 'Для какого регламента показать связанные страницы?', choose: 'related' });
      draw();
    } else if (quick) void ask(quick.dataset.ask, true);
    if (event.target.closest('[data-choose-edit]')) chooseEdit(overview.documents.find(doc => doc.id === (selected ?? sourceId)));
    const choice = event.target.closest('[data-select-regulation]');
    if (choice && !pending) {
      const doc = overview.documents.find(row => row.id === choice.dataset.selectRegulation);
      if (!doc) return;
      selected = doc.id;
      controls();
      if (choice.closest('[data-choice="related"]')) void ask('Покажи связанные страницы для «' + doc.title + '».', true);
      else chooseEdit(doc);
    }
    if (event.target.closest('.assistant-message a')) toggle();
  });
  scopeField.addEventListener('change', event => { selected = event.target.value; });
  panel.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    if (pending) return;
    void ask(field.value);
    field.value = '';
  });

  return function refresh() {
    const { overview, configured, live, origin } = context();
    host.hidden = !configured;
    const currentScope = JSON.stringify([origin, overview.source, overview.space]);
    if (currentScope !== scope) {
      scope = currentScope;
      messages.length = 0;
      seenFindings.clear();
      seenActivity.clear();
      activityConnection?.close();
      activityConnection = undefined;
      chatDraft = undefined;
      selected = undefined;
      lastAudit = undefined;
      unread = 0;
      waitingForEdit = false;
      if (!configured) open = false;
      if (open) controls();
      draw();
    }
    if (live && !activityConnection) {
      activityConnection = new EventSource('/api/activity');
      activityConnection.addEventListener('message', event => {
        const row = JSON.parse(event.data);
        if (seenActivity.has(row.id)) return;
        if (seenActivity.size >= 300) seenActivity.delete(seenActivity.values().next().value);
        seenActivity.add(row.id);
        messages.push({ ...row, alert: true });
        if (messages.length > 40) messages.shift();
        if (!open) unread++;
        draw();
      });
    } else if (!live && activityConnection) {
      activityConnection.close();
      activityConnection = undefined;
    }
    const job = overview.lastAudit;
    if (!configured || !job || job.id === lastAudit) return;
    lastAudit = job.id;
    const rows = overview.findings.filter(row => {
      if (row.auditId !== job.id || !activeProblem(row)) return false;
      const key = JSON.stringify([row.id, row.sourceVersion, row.docVersion, row.kind]);
      if (seenFindings.has(key)) return false;
      seenFindings.add(key);
      return true;
    });
    if (!rows.length || job.live) return;
    messages.push({ alert: true, text: `Аудит завершён. Обратите внимание на расхождения (${rows.length}).`,
      links: [...rows.slice(0, 3).map(findingLink), ...(rows.length > 3 ? [{ title: 'Все расхождения', href: link('findings') }] : [])] });
    if (messages.length > 40) messages.shift();
    if (!open) unread++;
    draw();
  };
}
