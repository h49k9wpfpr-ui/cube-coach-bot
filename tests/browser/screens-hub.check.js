// Проверка экранов «Главная» (/), «Настройки» (/settings) и «Тренировка» (/train)
// в настоящем headless Chrome, офлайн (Telegram подменяется scripts/fake-telegram.js).
//   node tests/browser/screens-hub.check.js
// Порт 8801. Скриншоты — в .tmp/screens-hub-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется: каждое нажатие ведёт куда нужно, настройки применяются сразу и сохраняются,
// сброс данных спрашивает подтверждение, экраны перерисовываются при изменении хранилища,
// уборка останавливает анимации и снимает слушатели, нет горизонтальной прокрутки и мелких
// кнопок на 390 и 320 px, светлая и тёмная тема, «меньше движения», обычный браузер.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { LESSONS, TIPS } from '../../webapp/js/content/lessons.js';
import { STAGES } from '../../webapp/js/cube/solver-beginner.js';
import { SOLVED } from '../../webapp/js/cube/model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8801;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MINE = new Set(['home', 'settings', 'train', '_hub-common']);
const TRAIN_STAGES = STAGES.filter((s) => s.id !== 'orient');

const failures = [];
const notes = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) {
    failures.push(msg);
    console.log('  ✗ ' + msg);
  }
}
const shots = [];

// Скрипт до загрузки любой страницы: считает анимации Web Animations (их делает только
// 3D-кубик) и «живые» слушатели window/document — чтобы ловить утечки после ухода с экрана.
const INIT = `(() => {
  if (typeof Element === 'undefined') return;
  window.__anim = 0;
  const animate = Element.prototype.animate;
  if (animate) Element.prototype.animate = function (...a) { window.__anim += 1; return animate.apply(this, a); };
  const live = new Map();
  const ids = new WeakMap(); let nid = 0;
  const id = (fn) => { if (!fn) return 0; if (!ids.has(fn)) ids.set(fn, ++nid); return ids.get(fn); };
  const key = (t, type, fn, o) => [t === window ? 'w' : 'd', type, typeof o === 'boolean' ? o : Boolean(o && o.capture), id(fn)].join('|');
  const add = EventTarget.prototype.addEventListener;
  const rem = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if ((this === window || this === document) && !(o && o.once)) live.set(key(this, type, fn, o), type);
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) {
    if (this === window || this === document) live.delete(key(this, type, fn, o));
    return rem.call(this, type, fn, o);
  };
  window.__listeners = () => live.size;
})();`;

/** Ошибка относится к чужому экрану (его ещё нет или он пишется параллельно)? */
function foreignError(text) {
  const m = [...String(text).matchAll(/\/js\/screens\/([\w-]+)\.js/g)].map((x) => x[1]);
  return m.length > 0 && m.every((name) => !MINE.has(name) && !name.startsWith('_hub-'));
}

function screenExists(name) {
  return existsSync(path.join(ROOT, 'webapp/js/screens', name + '.js'));
}

mkdirSync(TMP, { recursive: true });
const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);

try {
  await withBrowser(async (page) => {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    let dialogAccept = true;
    const dialogs = [];
    page.listeners.push((msg) => {
      if (msg.method !== 'Page.javascriptDialogOpening') return;
      dialogs.push(msg.params.message);
      page.send('Page.handleJavaScriptDialog', { accept: dialogAccept }).catch(() => {});
    });

    let errorsSeen = 0;
    function takeErrors(scenario) {
      const fresh = page.errors.slice(errorsSeen);
      errorsSeen = page.errors.length;
      for (const e of fresh) {
        if (foreignError(e)) notes.push(`${scenario}: ошибка чужого экрана (не этой проверки): ${String(e).split('\n')[0]}`);
        else check(false, `${scenario}: ошибка в странице: ${String(e).split('\n').slice(0, 3).join(' | ')}`);
      }
    }

    let n = 0;
    let current = { tg: 'light', width: 390, height: 844 };
    /** Открыть приложение с нуля: чистое хранилище (+ seed), нужная тема и размер. */
    async function boot(route, opts = {}) {
      const o = {
        tg: 'light', scheme: null, width: 390, height: 844, seed: null, reduced: false, firstName: undefined, ...opts,
      };
      current = o;
      const fake = o.tg ? fakeTelegramScript({
        colorScheme: o.tg, confirm: true, ...(o.firstName !== undefined ? { firstName: o.firstName } : {}),
      }) : '';
      await page.interceptTelegram(fake);
      await page.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-color-scheme', value: o.scheme || o.tg || 'light' },
          { name: 'prefers-reduced-motion', value: o.reduced ? 'reduce' : 'no-preference' },
        ],
      });
      await page.open(`${ORIGIN}/icon.svg`, { width: o.width, height: o.height, mobile: true });
      const seed = Object.entries(o.seed || {}).map(([k, v]) => `localStorage.setItem(${JSON.stringify('cubecoach.' + k)}, ${JSON.stringify(JSON.stringify({ v, t: Date.now() }))});`).join('');
      await page.eval(`localStorage.clear(); ${seed} true`);
      n += 1;
      await page.open(`${ORIGIN}/index.html?r=${n}#${route}`, { width: o.width, height: o.height, mobile: true });
      const cls = { '/': 'home', '/settings': 'settings', '/train': 'train' }[route];
      if (cls) await page.waitFor(`document.querySelector('#screen > .${cls}')`, 10000);
      // Дождаться конца анимации появления экрана (сдвиг на 6 px), чтобы мерить раскладку.
      await page.waitFor("getComputedStyle(document.getElementById('screen')).transform === 'none'", 3000).catch(() => {});
    }

    const hash = () => page.eval('location.hash');
    const storage = (code) => page.eval(`(async () => { const s = await import('/js/core/storage.js'); ${code} })()`);
    const settingsNow = () => storage('return s.getSettings();');
    const tgCalls = () => page.eval('window.__tg ? window.__tg.calls.map((c) => c.join(":")) : []');

    async function waitHash(want, ms = 5000) {
      try { await page.waitFor(`location.hash === ${JSON.stringify(want)}`, ms); } catch { /* проверим ниже */ }
      return hash();
    }

    /** Нажать и проверить, что открылся нужный маршрут; затем вернуться. */
    async function navCheck(selector, want, label, backTo) {
      await page.click(selector);
      const got = await waitHash(want);
      check(got === want, `${label}: ожидали ${want}, открылось ${got}`);
      await page.sleep(250);
      await goBack(backTo);
    }

    async function goBack(backTo) {
      const tabbarVisible = await page.eval("!document.getElementById('tabbar').hidden");
      const isRoot = await page.eval("['#/', '#/learn', '#/cube', '#/train'].includes(location.hash)");
      if (isRoot && tabbarVisible) {
        const idx = { '#/': 1, '#/learn': 2, '#/cube': 3, '#/train': 4 }[backTo];
        await page.click(`#tabbar .tab:nth-child(${idx})`);
      } else if (current.tg) {
        await page.eval('window.__tg.pressBack()');
      } else {
        await page.click('#topbar-back');
      }
      const got = await waitHash(backTo);
      check(got === backTo, `возврат: ожидали ${backTo}, получили ${got}`);
      const cls = { '#/': 'home', '#/settings': 'settings', '#/train': 'train' }[backTo];
      if (cls) {
        try { await page.waitFor(`document.querySelector('#screen > .${cls}')`, 6000); } catch { check(false, `после возврата нет экрана ${cls}`); }
      }
    }

    /** Общие проверки раскладки: нет прокрутки вбок, кнопки ≥ 44 px, у кнопок есть имя, нет английского. */
    async function layoutChecks(label) {
      const r = await page.eval(`(() => {
        const W = window.innerWidth;
        const out = { overflowX: document.documentElement.scrollWidth - W, offscreen: [], small: [], noname: [], clipped: [], latin: [] };
        const scr = document.getElementById('screen');
        for (const el of scr.querySelectorAll('*')) {
          if (el.closest('.c3d')) continue;
          const b = el.getBoundingClientRect();
          if (!b.width || !b.height) continue;
          if (b.right > W + 1 || b.left < -1) out.offscreen.push(el.className + ' ' + Math.round(b.left) + '…' + Math.round(b.right));
        }
        const targets = [...scr.querySelectorAll('button, a[href], label.list-item'), ...document.querySelectorAll('#topbar-actions button')];
        for (const el of targets) {
          if (el.offsetParent === null) continue;
          const b = el.getBoundingClientRect();
          const name = (el.getAttribute('aria-label') || el.textContent || '').trim();
          if (b.width < 43.5 || b.height < 43.5) out.small.push(name.slice(0, 30) + ' ' + Math.round(b.width) + '×' + Math.round(b.height));
          if (!name) out.noname.push(el.outerHTML.slice(0, 80));
        }
        for (const el of scr.querySelectorAll('.btn, .home-tile-title, .home-stat-value, .settings-row-value, .list-title, .segmented button, .train-stage-title, .h1, .h2')) {
          if (el.offsetParent === null) continue;
          if (el.scrollWidth > el.clientWidth + 1) out.clipped.push(el.textContent.trim().slice(0, 30));
        }
        const words = (scr.innerText + ' ' + document.getElementById('topbar-title').textContent).match(/[A-Za-z]{2,}/g) || [];
        out.latin = [...new Set(words.filter((w) => w !== 'Telegram'))];
        return out;
      })()`);
      check(r.overflowX <= 0, `${label}: горизонтальная прокрутка на ${r.overflowX}px`);
      check(r.offscreen.length === 0, `${label}: элементы за краем экрана: ${r.offscreen.slice(0, 4).join('; ')}`);
      check(r.small.length === 0, `${label}: кнопки меньше 44 px: ${r.small.slice(0, 5).join('; ')}`);
      check(r.noname.length === 0, `${label}: кнопки без подписи: ${r.noname.slice(0, 3).join('; ')}`);
      check(r.clipped.length === 0, `${label}: текст не помещается: ${r.clipped.slice(0, 4).join('; ')}`);
      check(r.latin.length === 0, `${label}: английские слова в интерфейсе: ${r.latin.join(', ')}`);
    }

    async function shot(name, { bottom = false } = {}) {
      if (bottom) await page.eval('window.scrollTo(0, document.documentElement.scrollHeight); true');
      else await page.eval('window.scrollTo(0, 0); true');
      await page.sleep(bottom ? 350 : 150);
      const file = path.join(TMP, `screens-hub-${name}.png`);
      await page.screenshot(file);
      shots.push(path.relative(ROOT, file));
      await page.eval('window.scrollTo(0, 0); true');
    }

    const heroState = () => page.eval("[...document.querySelectorAll('.home-hero-cube .c3d-sticker')].map((s) => s.dataset.c).join('')");

    const SEED_BACK = {
      progress: {
        lessons: { intro: { done: true, at: 1 }, notation: { done: true, at: 2 } },
        practice: { daisy: 3 }, solves: 2, guided: 1,
      },
      times: [
        { ms: 83456, scramble: "R U", at: 1, penalty: null },
        { ms: 60000, scramble: "R U", at: 2, penalty: 'DNF' },
        { ms: 79000, scramble: "R U", at: 3, penalty: '+2' },
      ],
      solveSession: { state: SOLVED, mode: 'learn', stepIndex: 3, moveIndex: 5, index: 36, total: 112, stage: 'corners', finished: false },
    };

    // =====================================================================
    console.log('▶ Главная: новый человек (Telegram, светлая тема, 390×844)');
    await boot('/');
    check(await page.eval("document.querySelector('#screen > .home').dataset.mode") === 'new', 'новый человек видит знакомство');
    check(await page.eval("document.querySelector('.home-hello .h1').textContent") === 'Привет, Аня!', 'приветствие по имени из Telegram');
    check(await page.eval("document.getElementById('topbar-title').textContent") === 'Главная', 'заголовок «Главная»');
    check(await page.eval("document.querySelectorAll('.home-benefits li').length") === 3, 'три преимущества');
    check(await page.eval("document.querySelectorAll('.home-hero .btn-primary').length") === 1, 'на знакомстве одна главная кнопка');
    check(await page.eval("document.querySelector('[data-act=first-lesson]').textContent.trim()") === 'Начать первый урок', 'кнопка «Начать первый урок»');
    check((await page.eval("document.querySelector('[data-act=solve-mine]').textContent.trim()")) === 'Сразу собрать мой кубик', 'кнопка «Сразу собрать мой кубик»');
    check(await page.eval("document.querySelectorAll('.home-hero-cube .c3d').length") === 1, 'на знакомстве есть 3D-кубик');
    check(await page.eval("!document.querySelector('.home-hero-cube .c3d').classList.contains('c3d-orbit')"), 'кубик-заставка не интерактивный (страница прокручивается)');
    const gear = await page.eval("(() => { const b = document.querySelector('#topbar-actions button'); return b ? b.getAttribute('aria-label') : null; })()");
    check(gear === 'Настройки', 'в шапке — шестерёнка с подписью «Настройки»');
    const btnBefore = await page.eval("JSON.stringify(document.querySelector('[data-act=first-lesson]').getBoundingClientRect())");
    const solvedState = await heroState();
    let moved = false;
    for (let i = 0; i < 40 && !moved; i++) {
      await page.sleep(150);
      if ((await heroState()) !== solvedState) moved = true;
    }
    check(moved, 'кубик-заставка медленно крутится');
    check(await page.eval('window.__anim') > 0, 'анимация хода идёт через Web Animations');
    const btnAfter = await page.eval("JSON.stringify(document.querySelector('[data-act=first-lesson]').getBoundingClientRect())");
    check(btnBefore === btnAfter, 'раскладка не прыгает, пока кубик крутится');
    await layoutChecks('главная/новый 390');
    await shot('home-new-390-light');
    // Петля «запутать → собрать» возвращает кубик к собранному.
    let backToSolved = false;
    for (let i = 0; i < 80 && !backToSolved; i++) {
      await page.sleep(150);
      if ((await heroState()) === solvedState) backToSolved = true;
    }
    check(backToSolved, 'кубик-заставка собирается обратно');

    const callsBefore = (await tgCalls()).length;
    await navCheck('[data-act=first-lesson]', '#/learn/intro', 'Начать первый урок', '#/');
    const calls = (await tgCalls()).slice(callsBefore);
    check(calls.includes('haptic.impact:light'), 'нажатие главной кнопки даёт вибрацию');
    check(calls.includes('BackButton.show'), 'на уроке показана кнопка «Назад» Telegram');
    await navCheck('[data-act=solve-mine]', '#/cube', 'Сразу собрать мой кубик', '#/');
    await navCheck('#topbar-actions button', '#/settings', 'Шестерёнка', '#/');
    check(await page.eval("document.querySelectorAll('.home-hero-cube .c3d').length") === 1, 'после возвращения кубик-заставка один');
    check(await page.eval("document.querySelectorAll('style#scr-hub').length") === 1, 'стиль экрана вставлен один раз');
    takeErrors('главная/новый');

    // Уборка: ушли с главной — анимация кубика остановилась.
    await page.click('#tabbar .tab:nth-child(4)');
    await waitHash('#/train');
    await page.waitFor("document.querySelector('#screen > .train')");
    const animAway = await page.eval('window.__anim');
    await page.sleep(2600);
    check(await page.eval('window.__anim') === animAway, 'после ухода с главной кубик больше не анимируется');
    check(await page.eval("document.querySelectorAll('.c3d').length") === 0, 'после ухода с главной кубик удалён из DOM');
    check(await page.eval("document.querySelectorAll('#topbar-actions button').length") === 0, 'шестерёнка не остаётся на других экранах');

    // Утечки: много раз туда-обратно между своими экранами.
    await page.click('#tabbar .tab:nth-child(1)');
    await page.waitFor("document.querySelector('#screen > .home')");
    await page.sleep(300);
    const baseListeners = await page.eval('window.__listeners()');
    for (let i = 0; i < 5; i++) {
      await page.click('#tabbar .tab:nth-child(4)');
      await page.waitFor("document.querySelector('#screen > .train')");
      await page.click('#tabbar .tab:nth-child(1)');
      await page.waitFor("document.querySelector('#screen > .home')");
      await page.click('#topbar-actions button');
      await page.waitFor("document.querySelector('#screen > .settings')");
      await page.sleep(120);
      await page.eval('window.__tg.pressBack()');
      await page.waitFor("document.querySelector('#screen > .home')");
    }
    await page.sleep(400);
    check(await page.eval('window.__listeners()') === baseListeners, `слушатели window/document не копятся (${baseListeners} → ${await page.eval('window.__listeners()')})`);
    check(await page.eval("document.querySelectorAll('.c3d').length") === 1, 'после 5 кругов на главной ровно один кубик');
    check(await page.eval("document.querySelectorAll('.sheet-backdrop, .toast').length") === 0, 'не остаётся листов и тостов');

    // Живая перерисовка: урок отмечен (как из облака) — главная становится «для вернувшегося».
    await storage("s.markLessonDone('intro'); return true;");
    await page.waitFor("document.querySelector('#screen > .home').dataset.mode === 'back'", 3000).catch(() => {});
    check(await page.eval("document.querySelector('#screen > .home').dataset.mode") === 'back', 'главная перерисовалась после изменения прогресса');
    check(await page.eval("document.querySelectorAll('.c3d').length") === 0, 'кубик-заставка убран вместе со знакомством');
    check((await page.eval("document.querySelector('[data-act=continue]').textContent")).includes('Продолжить: 🔤 Как читать формулы'), 'кнопка ведёт к следующему уроку');
    takeErrors('главная/утечки');

    // =====================================================================
    console.log('▶ Главная: вернувшийся человек');
    await boot('/', { seed: SEED_BACK });
    check(await page.eval("document.querySelector('#screen > .home').dataset.mode") === 'back', 'вернувшийся видит прогресс');
    check(await page.eval("document.querySelector('.home-hello p').textContent") === 'Рады снова вас видеть. Продолжим?', 'приветствие для вернувшегося');
    const count = await page.eval("document.querySelector('.home-progress-count').textContent");
    check(count === `2 из ${LESSONS.length} уроков`, `счётчик уроков: «${count}»`);
    check(await page.eval("document.querySelector('.home-progress [role=progressbar]').getAttribute('aria-valuenow')") === '2', 'полоса прогресса: 2');
    const width = await page.eval("document.querySelector('.home-progress .progress > i').style.width");
    check(width === `${Math.round((2 / LESSONS.length) * 100)}%`, `ширина полосы прогресса ${width}`);
    const cont = await page.eval("document.querySelector('[data-act=continue]').textContent");
    check(cont === 'Продолжить: 🌼 Ромашка', `«Продолжить: …» — следующий непройденный урок (${cont})`);
    check(await page.eval("document.querySelectorAll('[data-card=resume]').length") === 1, 'есть карточка «Продолжить сборку»');
    const resume = await page.eval("document.querySelector('[data-card=resume]').textContent");
    check(resume.includes('Сборка с обучением') && resume.includes('ход 37 из 112'), `карточка сборки: режим и прогресс (${resume})`);
    check(await page.eval("document.querySelectorAll('.home-tile').length") === 4, 'четыре плитки');
    const tiles = await page.eval("[...document.querySelectorAll('.home-tile .home-tile-title')].map((t) => t.textContent)");
    check(JSON.stringify(tiles) === JSON.stringify(['Собрать мой кубик', 'Уроки', 'Тренировка', 'Таймер']), `названия плиток: ${tiles.join(', ')}`);
    const stats = await page.eval("Object.fromEntries([...document.querySelectorAll('.home-stat')].map((s) => [s.dataset.stat, s.querySelector('.home-stat-value').textContent + '|' + s.querySelector('.home-stat-label').textContent]))");
    check(stats.solves === '2|кубика собрано', `статистика: собрано кубиков ${stats.solves}`);
    check(stats.best === '1:21.00|лучшее время', `лучшее время без DNF и с +2: ${stats.best}`);
    check(stats.lessons === '2|урока пройдено', `статистика: уроков пройдено ${stats.lessons}`);
    const tip = await page.eval("document.querySelector('.home-tip-text').textContent");
    const d = new Date();
    const day = Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);
    check(tip === TIPS[day % TIPS.length], 'совет дня — по номеру дня');
    check(await page.eval("document.querySelectorAll('.btn-primary, .btn-on-accent').length") === 1, 'на главной одна главная кнопка');
    await layoutChecks('главная/вернувшийся 390');
    await shot('home-back-390-light');
    await shot('home-back-390-light-bottom', { bottom: true });

    await navCheck('[data-act=continue]', '#/learn/daisy', 'Продолжить урок', '#/');
    await navCheck('[data-card=resume]', '#/solve?resume=1&mode=learn', 'Продолжить сборку', '#/');
    await navCheck('[data-act=tile-cube]', '#/cube', 'Плитка «Собрать мой кубик»', '#/');
    await navCheck('[data-act=tile-learn]', '#/learn', 'Плитка «Уроки»', '#/');
    await navCheck('[data-act=tile-train]', '#/train', 'Плитка «Тренировка»', '#/');
    await navCheck('[data-act=tile-timer]', '#/timer', 'Плитка «Таймер»', '#/');
    takeErrors('главная/вернувшийся');

    // Карточка сборки: другой режим, законченная и пропавшая сессия.
    const ST = JSON.stringify(SOLVED);
    await storage(`s.set('solveSession', { state: ${ST}, mode: 'fast', index: 10, total: 40, moves: [] }); return true;`);
    await page.waitFor("(document.querySelector('[data-card=resume]') || {}).textContent?.includes('Быстрая сборка')", 3000).catch(() => {});
    const fast = await page.eval("document.querySelector('[data-card=resume]').textContent");
    check(fast.includes('Быстрая сборка') && fast.includes('ход 11 из 40'), `быстрая сборка в карточке (${fast})`);
    await storage(`s.set('solveSession', { state: ${ST}, mode: 'learn', index: 40, total: 40, finished: true }); return true;`);
    await page.sleep(200);
    check(await page.eval("document.querySelectorAll('[data-card=resume]').length") === 0, 'законченная сборка не предлагается');
    await storage(`s.set('solveSession', { state: ${ST}, mode: 'learn', index: 40, total: 40 }); return true;`);
    await page.sleep(200);
    check(await page.eval("document.querySelectorAll('[data-card=resume]').length") === 0, 'все ходы сделаны — сборка не предлагается');
    await storage("s.set('solveSession', { mode: 'learn', index: 3, total: 40 }); return true;");
    await page.sleep(200);
    check(await page.eval("document.querySelectorAll('[data-card=resume]').length") === 0, 'сессия без кубика не предлагается (её нельзя продолжить)');
    await storage(`s.set('solveSession', { state: ${ST}, mode: 'learn', stage: 'middle', finished: false }); return true;`);
    await page.sleep(200);
    check((await page.eval("(document.querySelector('[data-card=resume]') || {}).textContent || ''")).includes('этап «Второй слой»'), 'сессия без числа ходов показывает этап');
    await storage("s.remove('solveSession'); return true;");
    await page.sleep(200);
    check(await page.eval("document.querySelectorAll('[data-card=resume]').length") === 0, 'нет сессии — нет карточки');

    // Все уроки пройдены.
    await storage(`s.set('progress', { lessons: Object.fromEntries(${JSON.stringify(LESSONS.map((l) => l.id))}.map((id) => [id, { done: true, at: 1 }])), practice: {}, solves: 5 }); return true;`);
    await page.sleep(200);
    check((await page.eval("document.querySelector('.home-progress').textContent")).includes('Все уроки пройдены'), 'все уроки пройдены — поздравление');
    await navCheck('[data-act=continue]', '#/timer', 'После всех уроков — «Засечь время»', '#/');
    // Уроков нет, но кубик собирали: «Начать: …» и нет «лучшего времени».
    await storage("s.set('progress', { lessons: {}, practice: {}, solves: 1 }); s.set('times', [{ ms: 5000, at: 9, penalty: 'DNF' }]); return true;");
    await page.sleep(200);
    check(await page.eval("document.querySelector('#screen > .home').dataset.mode") === 'back', 'есть сборки — уже не новичок');
    check((await page.eval("document.querySelector('[data-act=continue]').textContent")).startsWith('Начать: 🧩'), 'ни одного урока — «Начать: …»');
    check(await page.eval("document.querySelector('[data-stat=best] .home-stat-value').textContent") === '—', 'только DNF — лучшего времени нет');
    check(await page.eval("document.querySelector('[data-stat=solves] .home-stat-label').textContent") === 'кубик собран', 'склонение: 1 кубик собран');
    takeErrors('главная/варианты');

    // 320×640, тёмная тема Telegram, обычный браузер, «меньше движения».
    await boot('/', { width: 320, height: 640 });
    await layoutChecks('главная/новый 320');
    const primaryBottom = await page.eval("document.querySelector('[data-act=first-lesson]').getBoundingClientRect().bottom");
    const tabTop = await page.eval("document.getElementById('tabbar').getBoundingClientRect().top");
    check(primaryBottom <= tabTop, `на 320×640 главная кнопка видна без прокрутки (${Math.round(primaryBottom)} ≤ ${Math.round(tabTop)})`);
    await shot('home-new-320-light');
    await boot('/', { width: 320, height: 640, seed: { ...SEED_BACK, times: [{ ms: 754560, at: 1, penalty: '+2' }], progress: { ...SEED_BACK.progress, solves: 1234 } } });
    await layoutChecks('главная/вернувшийся 320 (длинные числа)');
    check(await page.eval("document.querySelector('[data-stat=best] .home-stat-value').textContent") === '12:36.56', 'длинное время с +2 на главной');
    await shot('home-back-320-light');
    await shot('home-back-320-light-bottom', { bottom: true });
    await boot('/', { tg: 'dark' });
    await page.sleep(1200);
    await shot('home-new-390-dark');
    await boot('/', { tg: 'dark', seed: SEED_BACK });
    const darkBg = await page.eval("getComputedStyle(document.querySelector('.home-tile')).backgroundColor");
    check(darkBg === 'rgb(33, 33, 33)', `плитки берут цвет темы Telegram (${darkBg})`);
    await shot('home-back-390-dark');
    await shot('home-back-390-dark-bottom', { bottom: true });
    await boot('/', { tg: 'light', firstName: '' });
    check(await page.eval("document.querySelector('.home-hello .h1').textContent") === 'Привет!', 'без имени — «Привет!»');
    await boot('/', { tg: null, scheme: 'dark' });
    check(await page.eval("document.querySelector('.home-hello .h1').textContent") === 'Привет!', 'в обычном браузере — «Привет!»');
    await page.sleep(1500);
    await shot('home-new-390-browser-dark');
    await navCheck('#topbar-actions button', '#/settings', 'Шестерёнка (браузер)', '#/');
    await boot('/', { reduced: true });
    const still = await heroState();
    await page.sleep(3200);
    check(await heroState() === still && await page.eval('window.__anim') === 0, '«меньше движения»: кубик-заставка неподвижен');
    takeErrors('главная/темы');

    // =====================================================================
    console.log('▶ Настройки');
    await boot('/settings', { seed: SEED_BACK });
    check(await page.eval("document.getElementById('topbar-title').textContent") === 'Настройки', 'заголовок «Настройки»');
    check(await page.eval('window.__tg.backButton.visible'), 'в настройках есть кнопка «Назад» Telegram');
    check(await page.eval("document.querySelectorAll('.settings-preview .c3d').length") === 1, 'есть кубик-превью');
    check(await page.eval("document.querySelector('.settings-speed button[aria-pressed=true]').textContent") === 'Обычно', 'скорость по умолчанию — «Обычно»');
    check(await page.eval("document.querySelectorAll('.settings-preview .c3d-overlay.c3d-show').length") === 1, 'превью показывает стрелку (стрелки включены)');
    await page.sleep(1200);
    check(await page.eval('window.__anim') > 0, 'превью показывает ход при открытии');
    await layoutChecks('настройки 390');
    await shot('settings-390-light');
    await shot('settings-390-light-bottom', { bottom: true });

    const SPEEDS = [['Медленно', 0.6, 500], ['Быстро', 1.7, 176], ['Очень быстро', 2.6, 115], ['Обычно', 1, 300]];
    for (const [label, value, ms] of SPEEDS) {
      const a0 = await page.eval('window.__anim');
      const c0 = (await tgCalls()).length;
      const idx = await page.eval(`[...document.querySelectorAll('.settings-speed button')].findIndex((b) => b.textContent === ${JSON.stringify(label)})`);
      await page.click(`.settings-speed button:nth-child(${idx + 1})`);
      await page.sleep(80);
      const s = await settingsNow();
      check(s.speed === value, `скорость «${label}» сохранена (${s.speed})`);
      check(await page.eval("document.querySelector('.settings-speed button[aria-pressed=true]').textContent") === label, `«${label}» отмечена`);
      check(await storage('const w = await import("/js/core/widgets.js"); return w.moveDuration();') === ms, `длительность хода для «${label}» — ${ms} мс`);
      check(await page.eval('window.__anim') > a0, `превью показало ход на скорости «${label}»`);
      check((await tgCalls()).slice(c0).includes('haptic.select'), `выбор скорости «${label}» с вибрацией`);
      await page.sleep(value < 1 ? 650 : 350);
    }
    const a1 = await page.eval('window.__anim');
    await page.click('[data-act=replay]');
    await page.sleep(100);
    check(await page.eval('window.__anim') > a1, 'кнопка «Показать ход» показывает ход');

    // Буквы на наклейках
    await page.click('[data-row=labels]');
    await page.sleep(80);
    check((await settingsNow()).labels === true, 'буквы на наклейках включились');
    check(await page.eval("document.querySelector('.settings-preview .c3d').classList.contains('c3d-labels')"), 'на превью появились буквы');
    check(await page.eval("document.documentElement.classList.contains('labels-on')"), 'оболочка применила буквы сразу');
    await shot('settings-390-labels');
    await page.click('[data-row=labels]');
    await page.sleep(80);
    check((await settingsNow()).labels === false && !(await page.eval("document.querySelector('.settings-preview .c3d').classList.contains('c3d-labels')")), 'буквы выключились');
    // Стрелки
    await page.click('[data-row=arrows]');
    await page.sleep(80);
    check((await settingsNow()).arrows === false, 'стрелки выключились');
    check(await page.eval("document.querySelectorAll('.settings-preview .c3d-overlay.c3d-show').length") === 0, 'превью без стрелки');
    await page.click('[data-row=arrows]');
    await page.sleep(80);
    check((await settingsNow()).arrows === true && await page.eval("document.querySelectorAll('.settings-preview .c3d-overlay.c3d-show').length") === 1, 'стрелки снова включены');
    // Помощник и таймер
    for (const key of ['autoAdvance', 'inspection']) {
      const before = (await settingsNow())[key];
      await page.click(`[data-row=${key}]`);
      await page.sleep(80);
      check((await settingsNow())[key] === !before, `${key}: переключилось`);
      check(await page.eval(`document.querySelector('[data-setting=${key}]').checked`) === !before, `${key}: тумблер показывает новое значение`);
      await page.click(`[data-row=${key}]`);
      await page.sleep(80);
      check((await settingsNow())[key] === before, `${key}: вернулось`);
    }
    // Вибрация: выключили — вибраций нет; включили — сразу отклик.
    check(await page.eval("!document.querySelector('[data-setting=haptics]').disabled"), 'в Telegram вибрацию можно переключить');
    await page.click('[data-row=haptics]');
    await page.sleep(80);
    check((await settingsNow()).haptics === false, 'вибрация выключилась');
    let c0 = (await tgCalls()).length;
    await page.click('.settings-speed button:nth-child(1)');
    await page.sleep(120);
    check(!(await tgCalls()).slice(c0).some((c) => c.startsWith('haptic')), 'без вибрации нажатия не вибрируют');
    c0 = (await tgCalls()).length;
    await page.click('[data-row=haptics]');
    await page.sleep(80);
    check((await settingsNow()).haptics === true, 'вибрация включилась');
    check((await tgCalls()).slice(c0).includes('haptic.notify:success'), 'включение вибрации сразу даёт отклик');
    await page.click('.settings-speed button:nth-child(2)');

    // Данные: отказ, сброс, очистка
    const rows = await page.eval("Object.fromEntries([...document.querySelectorAll('.settings-row')].map((r) => [r.dataset.row, r.querySelector('.settings-row-value').textContent]))");
    check(rows.lessons === `2 из ${LESSONS.length}` && rows.practice === '3' && rows.solves === '2', `сводка прогресса: ${JSON.stringify(rows)}`);
    check(rows.times === '3' && rows.best === '1:21.00', `сводка таймера: ${rows.times}, лучшее ${rows.best}`);
    await page.eval('window.__tg.confirmAnswer = false; true');
    c0 = await page.eval("window.__tg.count('showConfirm')");
    await page.click('[data-act=reset-progress]');
    await page.sleep(250);
    check(await page.eval("window.__tg.count('showConfirm')") === c0 + 1, 'сброс прогресса спрашивает подтверждение');
    check(Object.keys((await storage('return s.getProgress();')).lessons).length === 2, 'отказ — прогресс не тронут');
    await page.eval('window.__tg.confirmAnswer = true; true');
    await page.click('[data-act=reset-progress]');
    await page.waitFor("document.querySelector('.toast')", 3000).catch(() => {});
    const prog = await storage('return s.getProgress();');
    check(Object.keys(prog.lessons).length === 0 && prog.solves === 0 && Object.keys(prog.practice).length === 0, 'прогресс сброшен');
    check((await page.eval("(document.querySelector('.toast') || {}).textContent || ''")).includes('Прогресс сброшен'), 'тост после сброса');
    check(await page.eval("document.querySelector('[data-act=reset-progress]').disabled"), 'после сброса кнопка неактивна');
    check(await page.eval("document.querySelector('[data-row=lessons] .settings-row-value').textContent") === `0 из ${LESSONS.length}`, 'сводка обновилась');
    check((await storage('return s.getSettings();')).arrows === true, 'настройки при сбросе не тронуты');
    await page.click('[data-act=clear-times]');
    await page.waitFor("(document.querySelector('.toast') || {}).textContent === 'История таймера очищена'", 3000).catch(() => {});
    check(((await storage("return s.get('times', null);")) || []).length === 0, 'история таймера очищена');
    check((await page.eval("(document.querySelector('.toast') || {}).textContent || ''")) === 'История таймера очищена', 'тост после очистки');
    check(await page.eval("document.querySelector('[data-act=clear-times]').disabled"), 'очищать больше нечего — кнопка неактивна');
    check(await page.eval("document.querySelectorAll('[data-note=empty]').length") === 1, 'подсказка, что сбрасывать нечего');
    // Изменения извне (облако или другой экран) — экран показывает их.
    await storage("s.setSetting('speed', 2.6); s.setSetting('arrows', false); s.setSetting('labels', true); s.markLessonDone('intro'); return true;");
    await page.sleep(150);
    check(await page.eval("document.querySelector('.settings-speed button[aria-pressed=true]').textContent") === 'Очень быстро', 'внешнее изменение скорости видно');
    check(await page.eval("document.querySelector('[data-setting=arrows]').checked") === false, 'внешнее выключение стрелок видно');
    check(await page.eval("document.querySelector('.settings-preview .c3d').classList.contains('c3d-labels')"), 'внешнее включение букв видно на превью');
    check(await page.eval("document.querySelector('[data-row=lessons] .settings-row-value').textContent") === `1 из ${LESSONS.length}`, 'сводка обновилась после внешнего изменения');
    // О приложении
    const about = await page.eval("document.querySelector('[data-card=about]').textContent");
    check(about.includes('Версия 0.1.0'), 'версия 0.1.0');
    check(about.includes('Всё считается на вашем телефоне — без сторонних сервисов и подписок'), 'текст «Всё считается на вашем телефоне…»');
    check(about.includes('Прогресс хранится в Telegram и виден на всех ваших устройствах'), 'текст «Прогресс хранится в Telegram…»');
    await page.eval('window.__tg.pressBack()');
    check(await waitHash('#/') === '#/', 'кнопка «Назад» из настроек ведёт на главную');
    await page.sleep(300);
    check(await page.eval("document.querySelectorAll('.settings-preview').length") === 0, 'кубик-превью удалён после ухода');
    takeErrors('настройки');

    await boot('/settings', { width: 320, height: 640, seed: { ...SEED_BACK, times: [{ ms: 754560, at: 1, penalty: null }] } });
    await layoutChecks('настройки 320');
    check(await page.eval("document.querySelector('[data-row=best] .settings-row-value').textContent") === '12:34.56', 'длинное время помещается в сводку');
    await shot('settings-320-light');
    await shot('settings-320-light-bottom', { bottom: true });
    await boot('/settings', { tg: 'dark', seed: SEED_BACK });
    await layoutChecks('настройки тёмная');
    await shot('settings-390-dark');
    await shot('settings-390-dark-bottom', { bottom: true });
    // Обычный браузер: вибрация недоступна, подтверждение — window.confirm.
    await boot('/settings', { tg: null, scheme: 'dark', seed: SEED_BACK });
    check(await page.eval("document.querySelector('[data-setting=haptics]').disabled"), 'в браузере тумблер вибрации неактивен');
    check((await page.eval("document.querySelector('[data-row=haptics]').textContent")).includes('Работает только в приложении Telegram'), 'подсказка, где работает вибрация');
    await page.click('[data-row=haptics]');
    await page.sleep(80);
    check((await settingsNow()).haptics === true, 'нажатие на неактивную вибрацию ничего не меняет');
    check((await page.eval("document.querySelector('[data-card=about]').textContent")).includes('только в этом браузере'), 'в браузере честно сказано, что данные только в этом браузере');
    dialogAccept = false;
    let dlg = dialogs.length;
    await page.click('[data-act=clear-times]');
    await page.sleep(300);
    check(dialogs.length === dlg + 1, 'в браузере сброс спрашивает через окно подтверждения');
    check((await storage("return s.get('times', []);")).length === 3, 'отказ в браузере — история на месте');
    dialogAccept = true;
    dlg = dialogs.length;
    await page.click('[data-act=clear-times]');
    await page.sleep(300);
    check((await storage("return s.get('times', []);")).length === 0, 'согласие в браузере — история очищена');
    await layoutChecks('настройки браузер');
    await shot('settings-390-browser-dark-bottom', { bottom: true });
    check(await page.eval("!document.getElementById('topbar-back').hidden"), 'в браузере своя кнопка «Назад» в шапке');
    await page.click('#topbar-back');
    check(await waitHash('#/') === '#/', 'своя кнопка «Назад» ведёт на главную');
    await boot('/settings', { reduced: true });
    await page.click('.settings-speed button:nth-child(1)');
    await page.sleep(300);
    check(await page.eval('window.__anim') === 0, '«меньше движения»: превью без анимации');
    check((await settingsNow()).speed === 0.6, '«меньше движения»: настройка всё равно сохраняется');
    takeErrors('настройки/темы');

    // =====================================================================
    console.log('▶ Тренировка');
    await boot('/train', { seed: SEED_BACK });
    check(await page.eval("document.getElementById('topbar-title').textContent") === 'Тренировка', 'заголовок «Тренировка»');
    const rowsTrain = await page.eval(`[...document.querySelectorAll('[data-list=stages] .train-stage')].map((r) => ({
      id: r.dataset.stage, title: r.querySelector('.train-stage-title').textContent, emoji: r.querySelector('.list-icon').textContent,
      goal: r.querySelector('.list-sub').textContent, count: r.dataset.count,
      badge: (r.querySelector('[data-count]:not(.train-stage)') || {}).textContent || '', next: Boolean(r.querySelector('[data-next]')) }))`);
    check(rowsTrain.length === 8, `восемь этапов (${rowsTrain.length})`);
    check(!rowsTrain.some((r) => r.id === 'orient'), 'этап «Как держать кубик» не тренируется');
    TRAIN_STAGES.forEach((st, i) => {
      const r = rowsTrain[i] || {};
      const emoji = LESSONS.find((l) => l.stage === st.id)?.emoji;
      check(r.id === st.id && r.title === `${i + 1}. ${st.title}`, `этап ${i + 1}: ${r.title}`);
      check(r.emoji === emoji, `этап ${i + 1}: эмодзи урока ${emoji} (${r.emoji})`);
      check(r.goal === st.goal, `этап ${i + 1}: цель как подзаголовок`);
    });
    check(rowsTrain[0].badge === 'тренировок: 3' && rowsTrain[0].count === '3', `число тренировок ромашки: ${rowsTrain[0].badge}`);
    check(rowsTrain[1].next && !rowsTrain[0].next, 'следующим отмечен первый нетренированный этап');
    const more = await page.eval("[...document.querySelectorAll('[data-list=more] .list-item')].map((b) => b.dataset.act + ':' + b.querySelector('.list-title').textContent)");
    check(JSON.stringify(more) === JSON.stringify(['play:Виртуальный кубик', 'timer:Таймер', 'algs:Шпаргалка алгоритмов']), `раздел «Ещё»: ${more.join(', ')}`);
    await layoutChecks('тренировка 390');
    await shot('train-390-light');
    await shot('train-390-light-bottom', { bottom: true });
    for (const st of TRAIN_STAGES) {
      const c = (await tgCalls()).length;
      await navCheck(`[data-stage=${st.id}]`, `#/practice/${st.id}`, `этап ${st.title}`, '#/train');
      check((await tgCalls()).slice(c).includes('haptic.impact:light'), `этап ${st.title}: вибрация при нажатии`);
    }
    await navCheck('[data-act=play]', '#/play', 'Виртуальный кубик', '#/train');
    await navCheck('[data-act=timer]', '#/timer', 'Таймер', '#/train');
    await navCheck('[data-act=algs]', '#/algs', 'Шпаргалка', '#/train');
    // Живое обновление счётчиков
    await storage("s.countPractice('cross'); s.countPractice('cross'); return true;");
    await page.sleep(200);
    check(await page.eval("document.querySelector('[data-stage=cross]').dataset.count") === '2', 'счётчик тренировок обновился сразу');
    check((await page.eval("document.querySelector('[data-stage=cross]').textContent")).includes('тренировок: 2'), 'подпись «тренировок: 2»');
    check(await page.eval("Boolean(document.querySelector('[data-stage=corners] [data-next]'))"), 'отметка «Следующий» сдвинулась');
    takeErrors('тренировка');
    await boot('/train', { width: 320, height: 640 });
    check(await page.eval("document.querySelector('[data-stage=daisy] [data-next]').textContent") === 'Начните с этого', 'ничего не тренировали — «Начните с этого» на первом этапе');
    await layoutChecks('тренировка 320');
    await shot('train-320-light');
    await shot('train-320-light-bottom', { bottom: true });
    await boot('/train', { tg: 'dark', seed: SEED_BACK });
    await layoutChecks('тренировка тёмная');
    await shot('train-390-dark');
    await boot('/train', { tg: null, scheme: 'dark' });
    await navCheck('[data-stage=middle]', '#/practice/middle', 'этап в браузере', '#/train');
    await shot('train-390-browser-dark');
    takeErrors('тренировка/темы');
  });
} catch (e) {
  failures.push('Проверка упала: ' + (e && e.stack ? e.stack : e));
} finally {
  server.close();
}

for (const name of ['lesson', 'cube', 'solve', 'practice', 'play', 'timer', 'algorithms', 'lessons']) {
  if (!screenExists(name)) notes.push(`экрана ${name}.js пока нет — переход проверен по адресу`);
}
if (notes.length) console.log('\nЗаметки:\n  ' + [...new Set(notes)].join('\n  '));
console.log(`\nСкриншоты (${shots.length}): ${shots.join(', ')}`);
if (failures.length) {
  console.log(`\n✗ Экраны hub: ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Экраны hub: все ${checks} проверок прошли`);
