import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setup } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.GUARDIAN_PLAYWRIGHT || 'playwright');
const system = await setup();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.GUARDIAN_CHROME || undefined, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  async function heading(name) { await page.getByRole('heading', { name, exact: true }).waitFor(); }
  const btn = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const visit = async (slug, title) => {
    await page.goto(system.service.url + '/#/' + slug);
    await heading(title);
  };
  await page.goto(system.service.url);
  await heading('Настройка Regulation Guardian');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await btn('Продолжить').click();
  await heading('Подключение');
  await btn('Проверить подключение').click();
  await page.getByText('Источник доступен · пространств: 1').waitFor();
  await btn('Продолжить').click();
  await heading('Анализ');
  await btn('Проверить модель').click();
  await page.getByText('Анализ доступен · извлечено требований: 1').waitFor();
  await btn('Продолжить').click();
  await heading('Демоданные');
  await btn('Продолжить').click();
  await heading('Готовность');
  await btn('Перейти к обзору').click();
  await heading('Состояние документации');
  await page.getByText('5 нормативных источников').waitFor();
  const sections = [
    ['documents', 'Документы', 'Документы'], ['findings', 'Расхождения', 'Расхождения'],
    ['graph', 'Карта связей', 'Карта связей'], ['impact', 'Предпросмотр', 'Предпросмотр последствий'],
    ['agent', 'Центр агента', 'Центр агента'], ['history', 'История аудитов', 'История аудитов'],
    ['evaluation', 'Оценка качества', 'Оценка качества'], ['demo', 'Демонстрация', 'Демонстрация'],
    ['notifications', 'Уведомления', 'Уведомления'], ['settings', 'Настройки', 'Настройки'],
    ['overview', 'Обзор', 'Состояние документации']
  ];
  for (const [section, label, title] of sections) {
    await page.locator('.sidebar .nav').getByRole('link', { name: label, exact: true }).click();
    await page.waitForFunction(id => {
      const surface = document.querySelector('.route-surface');
      const selection = document.querySelector('.nav-selection');
      return surface.dataset.section === id && surface.getAnimations().some(animation => animation.id === 'section-enter') &&
        selection.getAnimations().some(animation => animation.id === 'section-selection');
    }, section);
    await heading(title);
    await page.locator('.nav-selection').evaluate(marker => Promise.all(marker.getAnimations().map(animation => animation.finished)));
    const [markerTop, activeTop] = await page.evaluate(() => [
      document.querySelector('.nav-selection').getBoundingClientRect().top,
      document.querySelector('.nav a[aria-current="page"]').getBoundingClientRect().top
    ]);
    assert.ok(Math.abs(markerTop - activeTop) <= 1, 'Selection aligns after navigating to ' + section);
  }
  await link('Демонстрация').click();
  await heading('Демонстрация');
  await btn('Подготовить демостенд').first().click();
  const seedDialog = page.getByRole('dialog');
  await seedDialog.getByLabel('Seed', { exact: true }).fill('43');
  await seedDialog.getByText('В набор из 48 страниц входят все 10 примеров', { exact: false }).waitFor();
  const [seedSync] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/sync') && response.request().method() === 'POST'),
    seedDialog.getByRole('button', { name: 'Сгенерировать документы', exact: true }).click()
  ]);
  assert.ok(seedSync.ok());
  await seedDialog.getByRole('status').getByText('Seed 43. Все страницы этого набора уже есть. Всего в пространстве: 48.').waitFor();
  await system.service.guardian.running;
  assert.equal((await system.api('documents/rg-deadline')).version, 1);
  await seedDialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await btn('Первичный аудит').click();
  await link('Сначала посмотреть последствия').waitFor();
  await page.getByRole('button', { name: /Помощник Guardian/ }).click();
  const assistant = page.getByRole('complementary', { name: 'Помощник Guardian' });
  await assistant.getByText('Аудит завершён. Обратите внимание', { exact: false }).waitFor();
  await assistant.getByRole('button', { name: 'Открытые расхождения' }).click();
  await assistant.getByText('Открытых расхождений:', { exact: false }).first().waitFor();
  await assistant.getByRole('button', { name: 'Связанные страницы' }).click();
  await assistant.getByText('Связанных страниц по последнему аудиту', { exact: false }).waitFor();
  await assistant.getByRole('textbox', { name: 'Вопрос помощнику' })
    .fill('Что затронет изменение срока согласования с 5 до 3 дней?');
  await assistant.getByRole('button', { name: 'Отправить вопрос' }).click();
  await assistant.getByText('Новое расхождение', { exact: true }).first().waitFor();
  await assistant.getByText('Исключение сохраняется', { exact: true }).first().waitFor();
  assert.equal((await system.api('documents/rg-deadline')).version, 1);
  if (process.env.GUARDIAN_CHAT_SCREENSHOT) {
    await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0);
    await page.screenshot({ path: process.env.GUARDIAN_CHAT_SCREENSHOT, animations: 'disabled' });
  }
  await assistant.getByRole('button', { name: 'Закрыть помощника' }).click();
  await link('Сначала посмотреть последствия').click();
  await heading('Предпросмотр последствий');
  await page.getByRole('combobox', { name: 'Исходный пункт' }).selectOption({ label: '2.2. В порядке исключения нестандартные заявки согласуются за 5 рабочих дней.' });
  await btn('Подставить 5 → 3 дня').click();
  await btn('Рассчитать последствия').click();
  await heading('Новое расхождение');
  await heading('Исключение сохраняется');
  assert.equal((await system.api('documents/rg-deadline')).version, 1);
  await btn('Опубликовать редакцию').click();
  await btn('Подтвердить публикацию').click();
  await page.getByText('Опубликована редакция 2', { exact: true }).waitFor();
  await link('Демонстрация').click();
  await page.getByText('Устарело', { exact: true }).first().waitFor();
  assert.ok((await system.api('overview')).findings.some(row => row.sourceId === 'rg-deadline' && row.kind === 'EXCEPTION'));
  await link('Обзор').click();
  await heading('Состояние документации');
  const priorityFinding = page.getByRole('region', { name: 'Требуют внимания' }).getByRole('link').filter({ hasText: 'Устарело' }).first();
  await priorityFinding.waitFor();
  if (process.env.GUARDIAN_SCREENSHOT) {
    await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0);
    await page.screenshot({ path: process.env.GUARDIAN_SCREENSHOT, fullPage: true, animations: 'disabled' });
  }
  await priorityFinding.click();
  await heading('Сравнение документов');
  await link('Демонстрация').click();
  await link('Открыть расхождение').click();
  await heading('Сравнение документов');
  await btn('Предпросмотр').click();
  await page.getByRole('dialog').getByText('Предлагаемая редакция').waitFor();
  await btn('Закрыть').click();
  await btn('Принять').click();
  await btn('Применить в Local Demo Wiki').click();
  await btn('Подтвердить и применить').click();
  await btn('Повторная проверка').click();
  await page.getByText('Закрыто', { exact: true }).waitFor();
  await link('Открыть источник').last().click();
  await btn('История версий').click();
  await page.getByRole('dialog').getByText('Редакция 2', { exact: true }).waitFor();
  await btn('Закрыть').click();
  await visit('graph', 'Карта связей');
  await btn('Увеличить').click();
  await btn('Вписать граф').click();
  await visit('agent', 'Центр агента');
  await visit('history', 'История аудитов');
  assert.ok(await link('CSV').count());
  const report = await page.request.get(new URL(await link('CSV').first().getAttribute('href'), system.service.url).href);
  assert.ok(report.ok());
  await visit('evaluation', 'Оценка качества');
  await btn('Проверить локальные правила').click();
  await page.getByText('F1-score', { exact: false }).first().waitFor();
  await page.getByLabel('Стоимость часа, ₽').fill('2400');
  await visit('notifications', 'Уведомления');
  await page.getByText('Пропущено', { exact: true }).waitFor();
  await page.getByLabel('Получатель по умолчанию').fill('owner@example.test');
  await btn('Сохранить настройки отправки').click();
  await page.getByText('Настройки уведомлений сохранены').waitFor();
  await visit('settings', 'Настройки');
  await btn('Переключить тему').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.reload();
  await heading('Настройки');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await btn('Переключить тему').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await visit('overview', 'Состояние документации');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.getByRole('button', { name: /Помощник Guardian/ }).click();
  assert.ok(await assistant.isVisible());
  await page.waitForFunction(() => getComputedStyle(document.getElementById('assistant-panel')).opacity === '1');
  const panelBox = await assistant.boundingBox();
  assert.ok(panelBox.x >= 0 && panelBox.x + panelBox.width <= 390 && panelBox.y >= 0 && panelBox.y + panelBox.height <= 844);
  await assistant.getByRole('button', { name: 'Закрыть помощника' }).click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await btn('Меню').evaluate(button => getComputedStyle(button).transitionDuration), '0s');
  await btn('Меню').click();
  await link('Документы').click();
  await heading('Документы');
  assert.equal(await page.locator('.route-surface').evaluate(surface => surface.getAnimations().length), 0);
  await link('Регламенты').click();
  await link('Регламент согласования заявок').first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await visit('settings', 'Настройки');
  await btn('Сбросить настройки по умолчанию').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click();
  assert.equal((await system.api('settings')).configured, true);
  await btn('Сбросить настройки по умолчанию').click();
  await btn('Подтвердить сброс настроек').click();
  await heading('Настройка Regulation Guardian');
  assert.equal((await system.api('settings')).configured, false);
  assert.equal((await system.api('documents/rg-deadline')).version, 2);
  assert.deepEqual(errors, []);
  console.log('Playwright: помощник, предпросмотр и публикация регламента, уведомления, последовательность аудита, мобильная навигация.');
} finally {
  await browser?.close();
  await system.end();
}
