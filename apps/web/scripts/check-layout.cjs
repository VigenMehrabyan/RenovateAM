/**
 * Pixel-perfect проверка в настоящем браузере (ревью декабря 2026).
 *
 * Не часть `pnpm test`: нужен Chromium с Playwright, которых нет в
 * зависимостях проекта. Запускать вручную на собранном сайте:
 *
 *   pnpm --filter @renovateam/web build
 *   (cd apps/web && npx vite preview --port 4173) &
 *   node apps/web/scripts/check-layout.cjs
 *
 * Адрес можно сменить переменной BASE_URL. Печатает «ALL OK» или список
 * нарушений: «ширина язык: что не так».
 *
 * Что проверяется, на ru/hy/en:
 * - главная на 320-1440 px: варианты калькулятора не рвутся внутри слова и
 *   не выпирают, ячейки группы одного размера, соседние блоки формы равны,
 *   подпись «Объём работ» видна целиком при любом выборе, карточки пакетов
 *   и их кнопки в ряду одного размера, кнопка в одну строку;
 * - /estimate, вход, регистрация, восстановление, 404 на 360, 390, 1440 px:
 *   кнопки результата одной ширины на телефоне, колонки с одной линии,
 *   карточка входа не прилипает к краю экрана;
 * - везде: нет прокрутки вбок, нет разрыва слова в заголовках, кнопках,
 *   ссылках, подписях; элементы шапки одной высоты.
 */
/* eslint-disable no-undef, no-console, @typescript-eslint/no-require-imports --
   скрипт для Node (require) с функциями, которые исполняются в странице
   (document, window): ни то ни другое линтеру сайта не известно. */
const { chromium } = require('playwright');
const BASE = process.env.BASE_URL || 'http://localhost:4173';

async function newPage(browser, width, locale, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: opts.height || 900 },
    deviceScaleFactor: 1,
  });
  await ctx.route('**/api/**', (r) => r.abort());
  await ctx.addInitScript(
    ([loc, est]) => {
      localStorage.setItem('renovateam.locale', loc);
      if (est) sessionStorage.setItem('renovateam.estimate', JSON.stringify(est));
    },
    [locale, opts.estimate || null],
  );
  const page = await ctx.newPage();
  return { ctx, page };
}

const HELPERS = `
window.__lines = function(el){
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const chars = [];
  let n;
  while ((n = walker.nextNode())) {
    for (let i = 0; i < n.data.length; i++) {
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i+1);
      const rects = r.getClientRects();
      if (!rects.length) continue;
      chars.push({ c: n.data[i], top: Math.round(rects[0].top), bottom: Math.round(rects[0].bottom) });
    }
  }
  const lines = [];
  for (const ch of chars) {
    const last = lines[lines.length-1];
    if (!last || Math.abs(ch.top - last.top) > 3 && ch.top >= last.bottom - 3) lines.push({ top: ch.top, bottom: ch.bottom, text: ch.c });
    else last.text += ch.c;
  }
  const texts = lines.map(l => l.text);
  let midWord = false;
  for (let i = 1; i < texts.length; i++) {
    const a = texts[i-1], b = texts[i];
    const endA = a[a.length-1], startB = b[0];
    if (endA && startB && !/\\s/.test(endA) && !/\\s/.test(startB) && !/[-\\u058A]/.test(endA)) midWord = true;
  }
  return { lines: texts.map(t=>t.trim()).filter(Boolean), midWord };
};
window.__box = function(el){ const r = el.getBoundingClientRect(); return { x: Math.round(r.left*10)/10, y: Math.round(r.top*10)/10, w: Math.round(r.width*10)/10, h: Math.round(r.height*10)/10 }; };
`;

const EST = (pkg) => ({
  input: {
    areaSqm: 80,
    objectType: 'HOUSE',
    workScope: 'TURNKEY',
    finishPackage: pkg,
    condition: 'SECONDARY_WITH_DEMOLITION',
    ceilingHeight: 'FROM_3M',
  },
  calculatedAt: new Date().toISOString(),
  token: 'x',
});
const fails = [];
(async () => {
  const browser = await chromium.launch();
  const run = async (path, width, loc, est, fn) => {
    const { ctx, page } = await newPage(browser, width, loc, { estimate: est });
    await page.goto(BASE + path);
    await page.evaluate(() => document.fonts.ready);
    await page.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
    await page.evaluate(HELPERS);
    await page.waitForTimeout(path === '/estimate' ? 1600 : 300);
    const out = await page.evaluate(fn);
    for (const f of out) fails.push(`${path} ${width} ${loc}: ${f}`);
    await ctx.close();
  };
  const common = () => {
    const f = [];
    if (document.documentElement.scrollWidth > innerWidth)
      f.push(`scroll ${document.documentElement.scrollWidth}`);
    for (const el of document.querySelectorAll(
      'main h1, main h2, main h3, main button, main a, main label, main legend, main dt, main dd, header a, header button, .segmented-option > span',
    )) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const l = window.__lines(el);
      if (l.midWord) f.push(`midWord ${el.tagName} ${JSON.stringify(l.lines)}`);
    }
    // header row: one height
    const hs = [
      ...document.querySelectorAll(
        '.site-header > div:first-child > div > *, .site-header > div:first-child > a',
      ),
    ]
      .filter((e) => e.getBoundingClientRect().width && getComputedStyle(e).display !== 'none')
      .map((e) => Math.round(e.getBoundingClientRect().height));
    if (new Set(hs).size > 1) f.push(`header heights ${hs}`);
    return f;
  };
  for (const loc of ['ru', 'hy', 'en']) {
    for (const w of [320, 360, 375, 390, 414, 768, 1024, 1280, 1440]) {
      await run(
        '/',
        w,
        loc,
        null,
        `(${common})().concat((() => {
        const f = [];
        for (const g of document.querySelectorAll('.segmented')) {
          const opts = [...g.querySelectorAll('.segmented-option > span')].map((s) => ({ r: s.getBoundingClientRect(), o: s.scrollWidth > s.clientWidth + 0.5, t: s.textContent }));
          for (const o of opts) if (o.o) f.push('overflow ' + o.t);
          const ws = opts.map((o) => o.r.width), hs = opts.map((o) => o.r.height);
          if (Math.max(...ws) - Math.min(...ws) > 0.6 || Math.max(...hs) - Math.min(...hs) > 0.6) f.push('unequal cells ' + opts.map((o) => o.t + ' ' + Math.round(o.r.width) + 'x' + Math.round(o.r.height)).join(', '));
        }
        const kids = [...document.querySelectorAll('.calculator-form > *')].map((e) => e.getBoundingClientRect());
        for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) if (Math.abs(kids[i].top - kids[j].top) < 1 && (Math.abs(kids[i].height - kids[j].height) > 0.6 || Math.abs(kids[i].width - kids[j].width) > 0.6)) f.push('form row unequal');
        const sel = document.getElementById('workScope');
        for (const o of [...sel.options]) { sel.value = o.value; sel.dispatchEvent(new Event('change', { bubbles: true })); const v = document.querySelector('.select-value'); if (v) { const l = window.__lines(v); if (l.midWord || v.scrollWidth > v.clientWidth + 0.5) f.push('select ' + o.textContent); } }
        // packages
        const cards = [...document.querySelectorAll('.package-card')].map((c) => ({ r: c.getBoundingClientRect(), btn: c.querySelector('.btn-fill').getBoundingClientRect(), btnL: window.__lines(c.querySelector('.btn-fill')).lines.length, h3: c.querySelector('h3').getBoundingClientRect() }));
        for (const c of cards) if (c.btnL > 1) f.push('cta lines ' + c.btnL);
        for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) { const a = cards[i], b = cards[j]; if (Math.abs(a.r.top - b.r.top) < 1) { if (Math.abs(a.r.height - b.r.height) > 0.6 || Math.abs(a.r.width - b.r.width) > 0.6) f.push('cards unequal'); if (Math.abs(a.btn.bottom - b.btn.bottom) > 0.6 || Math.abs(a.btn.height - b.btn.height) > 0.6 || Math.abs(a.btn.width - b.btn.width) > 0.6) f.push('cta unequal ' + [a.btn.width, b.btn.width, a.btn.bottom, b.btn.bottom].map(Math.round)); } }
        return f; })())`,
      );
    }
    for (const w of [360, 390, 1440]) {
      for (const pkg of ['STANDARD', 'DESIGNER'])
        await run(
          '/estimate',
          w,
          loc,
          EST(pkg),
          `(${common})().concat((() => { const f = []; const b = [...document.querySelectorAll('.result-panel .btn-fill')].map((e) => e.getBoundingClientRect()); if (innerWidth < 640 && new Set(b.map((r) => Math.round(r.width))).size > 1) f.push('btn widths ' + b.map((r) => Math.round(r.width))); if (innerWidth >= 640 && new Set(b.map((r) => Math.round(r.height))).size > 1) f.push('btn heights'); if (innerWidth >= 1024) { const left = document.querySelector('aside').previousElementSibling.firstElementChild; const right = document.querySelector('aside .surface'); if (Math.abs(left.getBoundingClientRect().top - right.getBoundingClientRect().top) > 0.6) f.push('columns top ' + Math.round(left.getBoundingClientRect().top) + ' ' + Math.round(right.getBoundingClientRect().top)); } return f; })())`,
        );
      for (const p of ['/login', '/register', '/forgot', '/nowhere'])
        await run(
          p,
          w,
          loc,
          null,
          `(${common})().concat((() => { const f = []; const a = document.querySelector('.auth-page'); if (a && innerWidth < 640) { const r = a.getBoundingClientRect(); if (r.left < 15.5 || r.right > innerWidth - 15.5) f.push('auth edge ' + Math.round(r.left)); } return f; })())`,
        );
    }
  }
  await browser.close();
  console.log(fails.length ? fails.join('\n') : 'ALL OK');
})();
