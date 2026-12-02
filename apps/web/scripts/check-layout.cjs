/**
 * Pixel-perfect проверка в настоящем браузере (ревью декабря 2026).
 *
 * Не часть `pnpm test`: нужен Chromium с Playwright, которых нет в
 * зависимостях проекта. Запускать вручную на своей сборке, а не на общей
 * папке `dist`, которую могут пересобрать посреди прогона:
 *
 *   cd apps/web
 *   npx vite build --outDir /tmp/renovateam-layout
 *   npx vite preview --outDir /tmp/renovateam-layout --port 4181 &
 *   BASE_URL=http://localhost:4181 node scripts/check-layout.cjs
 *
 * Печатает «ALL OK» или список нарушений «путь ширина язык: что не так».
 *
 * Критерии заказчика: соседние блоки одного размера, текст виден целиком,
 * слово не рвётся по буквам (перенос между словами допустим), на трёх
 * языках и на любой ширине. Что проверяется:
 * - главная на 320-1440 px: подпись варианта не шире поля содержимого своей
 *   ячейки (мерится ширина текста, а не scrollWidth), ячейки группы одного
 *   размера, группы и поля в одном ряду одной высоты, «Объём работ» виден
 *   целиком при любом выборе, карточки пакетов и кнопки в ряду одного
 *   размера, зазор цена-описание 12 px в каждой карточке;
 * - первый экран 1440 × 900 и 1536 × 864: карточка калькулятора целиком;
 * - смена языка и ширины без перезагрузки: раскладка групп пересчитана;
 * - /estimate на 320-1440 px: кнопки одной высоты (и ширины до 640 px),
 *   подпись по центру, колонки с одной линии, значение строки данных у
 *   правого края;
 * - вход, регистрация, восстановление, 404: карточка не у края экрана;
 * - везде: нет прокрутки вбок, нет разрыва слова в заголовках, кнопках,
 *   ссылках, подписях, абзацах; элементы шапки одной высоты.
 */
/* eslint-disable no-undef, no-console, @typescript-eslint/no-require-imports --
   скрипт для Node (require) с функциями, которые исполняются в странице
   (document, window): ни то ни другое линтеру сайта не известно. */
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://localhost:4173';
const LOCALES = ['ru', 'hy', 'en'];
const LANDING_WIDTHS = [320, 360, 375, 390, 414, 768, 1024, 1280, 1440];
const OTHER_WIDTHS = [320, 360, 390, 768, 1024, 1440];
const estimate = (finishPackage) => ({
  input: {
    areaSqm: 80,
    objectType: 'HOUSE',
    workScope: 'TURNKEY',
    finishPackage,
    condition: 'SECONDARY_WITH_DEMOLITION',
    ceilingHeight: 'FROM_3M',
  },
  calculatedAt: new Date().toISOString(),
  token: 'layout-check',
});

/** Помощники, которые исполняются в странице. */
const HELPERS = `
window.__lines = function (el) {
  // Разрыв слова — только внутри одного текстового узла: соседние элементы
  // («от» и сумма, вопрос и ссылка) склеивать в одно слово нельзя.
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const chars = [];
  let node;
  let index = 0;
  while ((node = walker.nextNode())) {
    for (let i = 0; i < node.data.length; i++) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rects = range.getClientRects();
      if (rects.length) chars.push({ c: node.data[i], node: index, top: Math.round(rects[0].top), bottom: Math.round(rects[0].bottom) });
    }
    index++;
  }
  const lines = [];
  for (const ch of chars) {
    const last = lines[lines.length - 1];
    if (!last || (Math.abs(ch.top - last.top) > 3 && ch.top >= last.bottom - 3)) lines.push({ top: ch.top, bottom: ch.bottom, chars: [ch] });
    else last.chars.push(ch);
  }
  let midWord = false;
  for (let i = 1; i < lines.length; i++) {
    const end = lines[i - 1].chars[lines[i - 1].chars.length - 1];
    const start = lines[i].chars[0];
    if (end.node === start.node && !/\\s/.test(end.c) && !/\\s/.test(start.c) && !/[-\\u058A]/.test(end.c)) midWord = true;
  }
  return { lines: lines.map((l) => l.chars.map((c) => c.c).join('').trim()).filter(Boolean), midWord };
};
window.__textWidth = function (el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  return Math.max(0, ...Array.from(range.getClientRects(), (r) => r.width));
};
window.__contentWidth = function (el) {
  const s = getComputedStyle(el);
  return el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
};
window.__common = function () {
  const f = [];
  if (document.documentElement.scrollWidth > innerWidth) f.push('прокрутка вбок ' + document.documentElement.scrollWidth);
  const texts = 'main h1, main h2, main h3, main p, main button, main a, main label, main legend, main dt, main dd, header a, header button, footer a, .segmented-option > span';
  for (const el of document.querySelectorAll(texts)) {
    if (!el.getBoundingClientRect().width) continue;
    const l = window.__lines(el);
    if (l.midWord) f.push('слово рвётся ' + el.tagName + ' ' + JSON.stringify(l.lines));
  }
  const row = [...document.querySelectorAll('.site-header > div:first-child > div > *, .site-header > div:first-child > a')]
    .filter((e) => e.getBoundingClientRect().width && getComputedStyle(e).display !== 'none')
    .map((e) => Math.round(e.getBoundingClientRect().height));
  if (new Set(row).size > 1) f.push('шапка разной высоты ' + row);
  return f;
};
window.__calculator = function () {
  const f = [];
  for (const g of document.querySelectorAll('.segmented')) {
    const cells = [...g.querySelectorAll('.segmented-option > span')];
    for (const c of cells) {
      const over = window.__textWidth(c) - window.__contentWidth(c);
      if (over > 0.5) f.push('подпись шире ячейки на ' + over.toFixed(1) + ' px: ' + c.textContent);
    }
    const r = cells.map((c) => c.getBoundingClientRect());
    const ws = r.map((x) => x.width), hs = r.map((x) => x.height);
    if (Math.max(...ws) - Math.min(...ws) > 0.6 || Math.max(...hs) - Math.min(...hs) > 0.6) f.push('ячейки группы разные: ' + cells.map((c, i) => c.textContent + ' ' + Math.round(ws[i]) + 'x' + Math.round(hs[i])).join(', '));
  }
  // Видимые блоки формы (группы и поля), а не ячейки сетки: сетка тянет
  // ячейки по высоте ряда, и их рамки равны всегда.
  const blocks = [...document.querySelectorAll('.calculator-form .segmented, .calculator-form .field-control')].map((e) => e.getBoundingClientRect());
  for (let i = 0; i < blocks.length; i++) for (let j = i + 1; j < blocks.length; j++) {
    if (Math.abs(blocks[i].top - blocks[j].top) < 1 && Math.abs(blocks[i].height - blocks[j].height) > 0.6) f.push('блоки формы в одном ряду разной высоты ' + Math.round(blocks[i].height) + ' и ' + Math.round(blocks[j].height));
  }
  const select = document.getElementById('workScope');
  for (const option of [...select.options]) {
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const v = document.querySelector('.select-value');
    if (v && (window.__lines(v).midWord || window.__textWidth(v) > v.clientWidth + 0.5)) f.push('«Объём работ» не виден целиком: ' + option.textContent);
  }
  const cards = [...document.querySelectorAll('.package-card')].map((c) => ({
    box: c.getBoundingClientRect(),
    title: c.querySelector('h3').getBoundingClientRect(),
    cta: c.querySelector('.btn-fill'),
    body: [...c.querySelectorAll('.package-body > p')].map((p) => p.getBoundingClientRect()),
    designer: c.classList.contains('designer-card'),
  }));
  for (const c of cards) {
    if (window.__lines(c.cta).lines.length > 1) f.push('кнопка пакета в две строки');
    if (!c.designer && c.body.length >= 2) {
      const gap = c.body[1].top - c.body[0].bottom;
      if (Math.abs(gap - 12) > 1) f.push('зазор цена-описание ' + gap.toFixed(1) + ' px');
    }
  }
  for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
    const a = cards[i], b = cards[j];
    if (Math.abs(a.box.top - b.box.top) >= 1) continue;
    if (Math.abs(a.box.height - b.box.height) > 0.6 || Math.abs(a.box.width - b.box.width) > 0.6) f.push('карточки в ряду разного размера');
    if (Math.abs(a.title.top - b.title.top) > 0.6) f.push('названия карточек не на одной линии');
    const ca = a.cta.getBoundingClientRect(), cb = b.cta.getBoundingClientRect();
    if (Math.abs(ca.bottom - cb.bottom) > 0.6 || Math.abs(ca.height - cb.height) > 0.6 || Math.abs(ca.width - cb.width) > 0.6) f.push('кнопки пакетов в ряду разные');
  }
  return f;
};
window.__estimate = function () {
  const f = [];
  const buttons = [...document.querySelectorAll('.result-panel .btn-fill')];
  const r = buttons.map((b) => b.getBoundingClientRect());
  if (new Set(r.map((x) => Math.round(x.height))).size > 1) f.push('кнопки результата разной высоты ' + r.map((x) => Math.round(x.height)));
  if (new Set(r.map((x) => Math.round(x.width))).size > 1) f.push('кнопки результата разной ширины ' + r.map((x) => Math.round(x.width)));
  for (const b of buttons) if (getComputedStyle(b).textAlign !== 'center') f.push('подпись кнопки не по центру');
  if (innerWidth >= 1024) {
    const left = document.querySelector('aside').previousElementSibling.firstElementChild.getBoundingClientRect();
    const right = document.querySelector('aside .surface').getBoundingClientRect();
    if (Math.abs(left.top - right.top) > 0.6) f.push('колонки не с одной линии ' + Math.round(left.top) + ' и ' + Math.round(right.top));
  }
  for (const row of document.querySelectorAll('aside dl > div')) {
    const dd = row.querySelector('dd').getBoundingClientRect();
    if (Math.abs(dd.right - row.getBoundingClientRect().right) > 0.6) f.push('значение строки данных не у правого края');
  }
  return f;
};
`;

async function open(browser, path, width, locale, options = {}) {
  const context = await browser.newContext({
    viewport: { width, height: options.height || 900 },
    deviceScaleFactor: 1,
  });
  await context.route('**/api/**', (route) => route.abort());
  await context.addInitScript(
    ([lang, stored]) => {
      localStorage.setItem('renovateam.locale', lang);
      if (stored) sessionStorage.setItem('renovateam.estimate', JSON.stringify(stored));
    },
    [locale, options.estimate || null],
  );
  const page = await context.newPage();
  await page.goto(BASE + path);
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
  await page.evaluate(HELPERS);
  // Ставки при отказе API приходят примерно через секунду.
  await page.waitForTimeout(path === '/estimate' ? 1600 : 300);
  return { context, page };
}

(async () => {
  const browser = await chromium.launch();
  const failures = [];
  const report = (where, list) => list.forEach((item) => failures.push(`${where}: ${item}`));

  for (const locale of LOCALES) {
    for (const width of LANDING_WIDTHS) {
      const { context, page } = await open(browser, '/', width, locale);
      report(
        `/ ${width} ${locale}`,
        await page.evaluate(() => window.__common().concat(window.__calculator())),
      );
      await context.close();
    }
    for (const [width, height] of [
      [1440, 900],
      [1536, 864],
    ]) {
      const { context, page } = await open(browser, '/', width, locale, { height });
      const bottom = await page.evaluate(
        () => document.getElementById('calculator').getBoundingClientRect().bottom,
      );
      if (bottom > height)
        failures.push(
          `/ ${width}x${height} ${locale}: калькулятор не помещается в первый экран (${Math.round(bottom)})`,
        );
      await context.close();
    }
    for (const width of OTHER_WIDTHS) {
      for (const pkg of ['STANDARD', 'DESIGNER']) {
        const { context, page } = await open(browser, '/estimate', width, locale, {
          estimate: estimate(pkg),
        });
        report(
          `/estimate ${pkg} ${width} ${locale}`,
          await page.evaluate(() => window.__common().concat(window.__estimate())),
        );
        await context.close();
      }
      for (const path of ['/login', '/register', '/forgot', '/nowhere']) {
        const { context, page } = await open(browser, path, width, locale);
        report(
          `${path} ${width} ${locale}`,
          await page.evaluate(() => {
            const f = window.__common();
            const card = document.querySelector('.auth-page');
            if (card && innerWidth < 640) {
              const r = card.getBoundingClientRect();
              if (r.left < 15.5 || r.right > innerWidth - 15.5) f.push('карточка у края экрана');
            }
            return f;
          }),
        );
        await context.close();
      }
    }
  }

  // Смена языка и ширины без перезагрузки: раскладка групп обязана
  // пересчитаться (иначе подпись, посчитанная по прошлому языку или ширине,
  // выпирает из ячейки).
  const { context, page } = await open(browser, '/', 1440, 'ru');
  for (const [lang, width] of [
    ['HY', 1440],
    ['HY', 320],
    ['EN', 360],
    ['HY', 375],
    ['RU', 320],
    ['HY', 1024],
  ]) {
    await page.locator('footer .language-switcher button', { hasText: lang }).click();
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    report(`/ на месте ${lang} ${width}`, await page.evaluate(() => window.__calculator()));
  }
  // «ResizeObserver loop completed…» приходит событием error окна.
  await page.evaluate(() => {
    window.__errors = [];
    window.addEventListener('error', (event) => window.__errors.push(event.message));
  });
  for (const width of [1440, 320, 1440, 360, 1024, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(100);
  }
  report('/ ресайз', await page.evaluate(() => window.__errors));
  await context.close();

  await browser.close();
  console.log(failures.length ? failures.join('\n') : 'ALL OK');
  process.exitCode = failures.length ? 1 : 0;
})();
