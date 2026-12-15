// Дополнительная проверка экранов «Главная», «Настройки», «Тренировка» — ошибки, найденные
// при ревью, чтобы они не вернулись. Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-hub.extra.check.js
// Порт 8811. Скриншоты — .tmp/screens-hub-extra-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - начатая сборка у «нового» человека (пошёл сразу собирать свой кубик) видна на главной,
//    и карточка «Продолжить сборку» стоит первой;
//  - обе кнопки знакомства видны без прокрутки на невысоких экранах (360×584, 375×600, 320×512);
//  - «Продолжить сборку» открывает именно сохранённую сборку и в её режиме, даже если за этот
//    запуск был введён другой кубик или тот же кубик в другом режиме;
//  - странные данные в хранилище (null, строки, отрицательные числа) не роняют экраны;
//  - двойное касание не открывает экран дважды (одно «Назад» возвращает обратно);
//  - скорость: фокус остаётся на нажатой кнопке, стрелка не рисуется поверх идущего хода,
//    показ «для знакомства» не обрывает ход, начатый человеком;
//  - «Очистить историю таймера» сразу очищает копию в облаке Telegram (с отметкой очистки),
//    и старые сборки другого устройства не возвращаются при синхронизации;
//  - тост — одной строкой, кнопки данных на 320 px — одной строкой;
//  - в обычном браузере у своей кнопки «Назад» есть значок, и она работает;
//  - «Уменьшить движение», включённое при открытой главной, сразу останавливает заставку;
//  - на плитках нет повторяющихся цифр; утечек нет после быстрых нажатий и ухода посреди хода.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { LESSONS } from '../../webapp/js/content/lessons.js';
import { SOLVED, applyMoves, invertMoves, parseMoves } from '../../webapp/js/cube/model.js';
import { solveBeginner } from '../../webapp/js/cube/solver-beginner.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8811;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MINE = new Set(['home', 'settings', 'train']);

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

// Перемешанные кубики для настоящих сборок (экран «Сборка» их решает).
const SCRAMBLE_A = parseMoves("R U F' L2 D B' R2 U' F D2 L' B");
const SCRAMBLE_B = parseMoves("F2 D' L U2 R' B D F' U L2 R B2");
const STATE_A = applyMoves(SOLVED, SCRAMBLE_A);
const STATE_B = applyMoves(SOLVED, SCRAMBLE_B);

// До загрузки страницы: счётчик анимаций Web Animations и «живые» слушатели window/document.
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

function foreignError(text) {
  const m = [...String(text).matchAll(/\/js\/screens\/([\w-]+)\.js/g)].map((x) => x[1]);
  return m.length > 0 && m.every((name) => !MINE.has(name) && !name.startsWith('_hub-'));
}

mkdirSync(TMP, { recursive: true });
// HUB_WEBAPP — другая папка с сайтом (только для проверки самой проверки на изменённой копии).
const server = await serveStatic(process.env.HUB_WEBAPP || path.join(ROOT, 'webapp'), PORT);

try {
  await withBrowser(async (page) => {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    page.listeners.push((msg) => {
      if (msg.method !== 'Page.javascriptDialogOpening') return;
      page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    });

    let errorsSeen = 0;
    function takeErrors(scenario) {
      const fresh = page.errors.slice(errorsSeen);
      errorsSeen = page.errors.length;
      for (const e of fresh) {
        if (foreignError(e)) notes.push(`${scenario}: ошибка чужого экрана: ${String(e).split('\n')[0]}`);
        else check(false, `${scenario}: ошибка в странице: ${String(e).split('\n').slice(0, 3).join(' | ')}`);
      }
    }

    let n = 0;
    async function boot(route, opts = {}) {
      const o = { tg: 'light', width: 390, height: 844, seed: null, reduced: false, ...opts };
      await page.interceptTelegram(o.tg ? fakeTelegramScript({ colorScheme: o.tg, confirm: true }) : '');
      await page.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-color-scheme', value: o.tg || 'light' },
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
      await page.waitFor("getComputedStyle(document.getElementById('screen')).transform === 'none'", 3000).catch(() => {});
    }

    const hash = () => page.eval('location.hash');
    const local = (key) => page.eval(`(() => { const r = localStorage.getItem('cubecoach.${key}'); return r ? JSON.parse(r).v : null; })()`);
    /** Текст / атрибут элемента или '' — чтобы отсутствующий элемент давал провал проверки, а не падение. */
    const text = (sel) => page.eval(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
    const data = (sel, key) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? (e.dataset[${JSON.stringify(key)}] ?? '') : ''; })()`);
    const attr = (sel, name) => page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? (e.getAttribute(${JSON.stringify(name)}) || '') : ''; })()`);
    async function waitHash(want, ms = 5000) {
      try { await page.waitFor(`location.hash === ${JSON.stringify(want)}`, ms); } catch { /* проверим ниже */ }
      return hash();
    }
    async function shot(name, { bottom = false } = {}) {
      await page.eval(bottom ? 'window.scrollTo(0, document.documentElement.scrollHeight); true' : 'window.scrollTo(0, 0); true');
      await page.sleep(bottom ? 350 : 150);
      const file = path.join(TMP, `screens-hub-extra-${name}.png`);
      await page.screenshot(file);
      shots.push(path.relative(ROOT, file));
      await page.eval('window.scrollTo(0, 0); true');
    }
    const previewState = () => page.eval("[...document.querySelectorAll('.settings-preview .c3d-sticker')].map((s) => s.dataset.c).join('')");
    const heroState = () => page.eval("[...document.querySelectorAll('.home-hero-cube .c3d-sticker')].map((s) => s.dataset.c).join('')");
    const solvedPaint = async () => {
      // Как выглядит собранный кубик в разметке (порядок наклеек рендера, а не модели).
      await boot('/settings');
      return previewState();
    };

    // =====================================================================
    console.log('▶ Главная: начатая сборка у нового человека');
    await boot('/', {
      seed: { solveSession: { state: STATE_A, mode: 'fast', stepIndex: 0, moveIndex: 3, index: 3, total: 12, stage: 'fast', finished: false, moves: invertMoves(SCRAMBLE_A) } },
    });
    check(await data('#screen > .home', 'mode') === 'back', 'есть начатая сборка — это уже не «новый человек»');
    check(await page.eval("Boolean(document.querySelector('[data-card=resume]'))"), 'начатая сборка видна на главной');
    const order = await page.eval("[...document.querySelectorAll('#screen > .home > [data-card]')].map((e) => e.dataset.card).join(',')");
    check(order.startsWith('resume,progress'), `«Продолжить сборку» — первой, до прогресса уроков (${order})`);
    check((await text('[data-card=resume]')).includes('ход 4 из 12'), 'на карточке — «ход 4 из 12»');
    check((await text('[data-card=progress] [data-act=continue]')).startsWith('Начать'), 'уроков нет — «Начать: …»');
    const tilesText = await page.eval("[...document.querySelectorAll('.home-tile-sub')].map((e) => e.textContent).join(' ')");
    check(!/\d/.test(tilesText), `на плитках нет повторяющихся цифр: «${tilesText}»`);
    await shot('home-newcomer-with-session-390');
    takeErrors('главная/начатая сборка');

    console.log('▶ Главная: кнопки знакомства видны на невысоком экране');
    // Telegram на телефоне занимает часть высоты своей шапкой: 360×584 — частый случай на Android.
    for (const [w, hgt] of [[360, 584], [375, 600], [320, 512]]) {
      await boot('/', { width: w, height: hgt });
      const r = await page.eval(`(() => {
        const tab = document.getElementById('tabbar').getBoundingClientRect().top;
        const b = (s) => document.querySelector(s).getBoundingClientRect().bottom;
        return { tab, first: b('[data-act=first-lesson]'), mine: b('[data-act=solve-mine]') };
      })()`);
      check(r.first <= r.tab && r.mine <= r.tab, `${w}×${hgt}: «Начать первый урок» и «Сразу собрать мой кубик» видны без прокрутки (${Math.round(r.first)}, ${Math.round(r.mine)} / ${Math.round(r.tab)})`);
    }
    await shot('home-new-360x584');
    takeErrors('главная/невысокий экран');

    console.log('▶ Главная: только тренировки, странные числа');
    await boot('/', { seed: { progress: { lessons: {}, practice: { daisy: -3, cross: 'много', corners: 2.7 }, solves: -5 } } });
    check(await data('#screen > .home', 'mode') === 'back', 'были тренировки — главная для вернувшегося');
    const homeText = await page.eval("document.getElementById('screen').innerText");
    check(!/-\d/.test(homeText), 'отрицательные числа не показываются');
    check(await text('[data-stat=solves] .home-stat-value') === '0', 'отрицательный счётчик сборок — 0');
    await boot('/train', { seed: { progress: { lessons: {}, practice: { daisy: -3, cross: 'много', corners: 2.7 }, solves: -5 } } });
    check(await data('[data-stage=daisy]', 'count') === '0', 'тренировок «-3» не бывает — 0');
    check(await data('[data-stage=corners]', 'count') === '2', 'дробное число тренировок — целое');
    check((await attr('[data-stage=daisy]', 'aria-label')).includes('Начните с этого'), 'отметка «Начните с этого» есть и в подписи для диктора');
    takeErrors('странные числа');

    console.log('▶ Странные данные в хранилище');
    const WEIRD = [
      { progress: { lessons: null, practice: null, solves: 'x' } },
      { progress: 'мусор', times: 'нет', solveSession: 42 },
      { progress: [1, 2, 3], times: [null, 5, { ms: '12000', at: 1 }, { ms: -1, at: 2 }, { ms: 3000 }], solveSession: { state: 'abc' } },
      { progress: { lessons: { intro: true, notation: { done: 'да' } }, practice: { daisy: null } }, settings: { speed: 'warp', arrows: 'no' } },
    ];
    for (const seed of WEIRD) {
      for (const route of ['/', '/settings', '/train']) {
        await boot(route, { seed });
        const screenText = await page.eval("document.getElementById('screen').innerText");
        check(!screenText.includes('Что-то пошло не так'), `${route} с данными ${JSON.stringify(seed).slice(0, 60)}: экран открылся`);
        check(!/NaN|undefined|null|\[object/.test(screenText), `${route} с данными ${JSON.stringify(seed).slice(0, 60)}: нет NaN/undefined на экране`);
        if (route === '/settings') {
          check(await text('[data-row=lessons] .settings-row-value') === `${seed.progress && seed.progress.lessons && seed.progress.lessons.notation ? 1 : 0} из ${LESSONS.length}`, `${route}: число уроков посчитано честно`);
          check(await text('[data-row=times] .settings-row-value') === 'пока нет', `${route}: мусор в истории таймера не считается сборками`);
        }
        takeErrors(`странные данные ${route}`);
      }
    }

    // =====================================================================
    console.log('▶ «Продолжить сборку» открывает сохранённую сборку');
    // Доступ к ctx.session (общий объект на время запуска) — через mount экрана «Тренировка».
    const captureCtx = () => page.eval(`(async () => {
      const m = (await import('/js/screens/train.js')).default;
      if (!m.__hubPatched) {
        const orig = m.mount;
        m.mount = function (el, ctx) { window.__ctx = ctx; return orig.call(this, el, ctx); };
        m.__hubPatched = true;
      }
      return true;
    })()`);
    /**
     * Сохранена сборка saved, а в памяти запуска (ctx.session.cube) — sessionCube.
     * Нажимаем «Продолжить сборку» и проверяем, что экран «Сборка» выберет именно saved:
     * по его же правилу выбора (pickInput из _solve-plan.js, без DOM) и по тому, что он открыл.
     */
    async function resumeWithSessionCube(saved, sessionCube, label) {
      await boot('/', { seed: { progress: { lessons: { intro: { done: true, at: 1 } } }, solveSession: saved } });
      await captureCtx();
      await page.click('#tabbar .tab:nth-child(4)');
      await page.waitFor('window.__ctx && document.querySelector("#screen > .train")');
      await page.eval(`window.__ctx.session.cube = ${JSON.stringify(sessionCube)}; true`);
      await page.click('#tabbar .tab:nth-child(1)');
      await page.waitFor("document.querySelector('[data-card=resume]')");
      // Правило выбора самого экрана «Сборка»: что он откроет при таком адресе и такой памяти запуска.
      const pick = (query) => page.eval(`(async () => {
        try {
          const { pickInput } = await import('/js/screens/_solve-plan.js');
          const saved = JSON.parse(localStorage.getItem('cubecoach.solveSession')).v;
          const c = pickInput({ sessionCube: window.__ctx.session.cube, query: ${JSON.stringify(query)}, saved, savedCube: null });
          return c ? { state: c.state, mode: c.mode, resumed: Boolean(c.saved) } : null;
        } catch (e) { return { error: String(e) }; }
      })()`);
      const errBefore = page.errors.length;
      await page.click('[data-card=resume]');
      const want = `#/solve?resume=1&mode=${saved.mode}`;
      const got = await waitHash(want);
      check(got === want, `${label}: открыт адрес сборки с режимом (${got})`);
      const query = Object.fromEntries(new URLSearchParams(got.split('?')[1] || ''));
      const chosen = await pick(query);
      if (chosen && chosen.error) {
        notes.push(`${label}: правило выбора экрана «Сборка» недоступно: ${chosen.error}`);
      } else {
        check(chosen && chosen.state === saved.state && chosen.mode === saved.mode && chosen.resumed,
          `${label}: экран «Сборка» продолжит сохранённую сборку (${JSON.stringify(chosen)})`);
      }
      // Что открылось на самом деле (экран «Сборка» — чужой; его ошибки — заметки, не провал).
      try {
        await page.waitFor("(document.querySelector('.slv-notice') || {}).textContent && document.querySelector('.slv-notice').textContent.includes('Продолжаем')", 12000);
      } catch { /* ниже */ }
      const notice = await page.eval("(document.querySelector('.slv-notice') || {}).textContent || ''");
      if (page.errors.length > errBefore && !notice) {
        notes.push(`${label}: экран «Сборка» упал сам (чужой экран), проверено правило выбора`);
      } else {
        check(notice.includes(`Продолжаем с хода ${saved.index + 1}`), `${label}: сборка продолжается с хода ${saved.index + 1} («${notice}»)`);
        const after = await local('solveSession');
        check(after && after.state === saved.state && after.mode === saved.mode, `${label}: сохранённая сборка не перезаписана другим кубиком или режимом`);
      }
      return page.eval("document.getElementById('topbar-title').textContent");
    }
    const fastMoves = invertMoves(SCRAMBLE_A);
    const fastSaved = { state: STATE_A, mode: 'fast', stepIndex: 0, moveIndex: 3, index: 3, total: fastMoves.length, stage: 'fast', finished: false, moves: fastMoves, startedAt: 1, activeMs: 0 };
    const title = await resumeWithSessionCube(fastSaved, { state: STATE_A, source: 'manual' }, 'тот же кубик, быстрая сборка');
    check(title === 'Быстрая сборка', `тот же кубик: открыта быстрая сборка, а не обучение с нуля (${title})`);
    takeErrors('продолжить быструю сборку');

    // Обучение: сохранена сборка кубика A, а в памяти запуска — другой кубик B.
    // Начало второго шага плана = число ходов первого непустого шага решателя.
    const firstStep = solveBeginner(STATE_A).steps.find((st) => st.moves.length);
    const learnIndex = firstStep ? firstStep.moves.length : 0;
    if (learnIndex > 0) {
      const learnSaved = { state: STATE_A, mode: 'learn', stepIndex: 1, moveIndex: 0, index: learnIndex, total: 200, stage: 'daisy', finished: false, startedAt: 1, activeMs: 0 };
      const t2 = await resumeWithSessionCube(learnSaved, { state: STATE_B, source: 'manual' }, 'другой кубик в памяти');
      check(t2 === 'Собираем кубик', `другой кубик: открыта сохранённая сборка с обучением (${t2})`);
    } else {
      check(false, 'решатель не дал первого шага для тестового кубика');
    }
    takeErrors('продолжить сборку с обучением');

    // =====================================================================
    console.log('▶ Двойное касание');
    // Второе касание не должно сработать: ни второй вибрации, ни второго перехода
    // (иначе оболочка считает два шага вглубь, а в истории — один).
    const impacts = () => page.eval("window.__tg.count('haptic.impact')");
    const hashChanges = () => page.eval('window.__hc || 0');
    await boot('/', { seed: { progress: { lessons: { intro: { done: true, at: 1 } } } } });
    await page.eval("window.__hc = 0; window.addEventListener('hashchange', () => { window.__hc += 1; }); true");
    for (const [sel, want] of [['[data-act=tile-learn]', '#/learn'], ['#topbar-actions button', '#/settings'], ['[data-act=continue]', '#/learn/notation']]) {
      if (!(await page.eval('location.hash === "#/"'))) {
        await page.click('#tabbar .tab:nth-child(1)');
        await page.waitFor("location.hash === '#/' && document.querySelector('#screen > .home')");
      }
      const i0 = await impacts();
      const c0 = await hashChanges();
      await page.eval(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); b.click(); b.click(); })()`);
      check(await waitHash(want) === want, `${sel}: открылся ${want}`);
      await page.sleep(300);
      check(await impacts() - i0 === 1, `${sel}: двойное касание — одна вибрация, один переход`);
      check(await hashChanges() - c0 === 1, `${sel}: адрес сменился один раз`);
      if (want === '#/settings' || want === '#/learn/notation') {
        await page.eval('window.__tg.pressBack()');
        const back = await waitHash('#/');
        check(back === '#/', `${sel}: одно «Назад» возвращает на главную (${back})`);
        await page.waitFor("document.querySelector('#screen > .home')");
      }
    }
    await page.click('#tabbar .tab:nth-child(4)');
    await page.waitFor("location.hash === '#/train' && document.querySelector('#screen > .train')");
    const i1 = await impacts();
    await page.eval("(() => { const b = document.querySelector('[data-stage=cross]'); b.click(); b.click(); })()");
    check(await waitHash('#/practice/cross') === '#/practice/cross', 'этап: открылась тренировка этапа');
    await page.sleep(300);
    check(await impacts() - i1 === 1, 'этап: двойное касание — одна вибрация, один переход');
    await page.eval('window.__tg.pressBack()');
    check(await waitHash('#/train') === '#/train', 'с этапа одно «Назад» возвращает к тренировке');
    takeErrors('двойное касание');

    // =====================================================================
    console.log('▶ Настройки: скорость, превью, очистка истории');
    const SOLVED_PAINT = await solvedPaint();
    // Показ «для знакомства» (через 0,7 с) не обрывает ход, начатый человеком.
    await boot('/settings');
    await page.click('.settings-speed [data-speed="0.6"]');
    await page.sleep(1500);
    check((await previewState()) !== SOLVED_PAINT, 'показ при открытии не отменил ход, начатый человеком (R остался сделанным)');
    // Фокус остаётся на нажатой кнопке (клавиатура, экранный диктор).
    await page.eval("document.querySelector('.settings-speed [data-speed=\"1.7\"]').focus(); document.querySelector('.settings-speed [data-speed=\"1.7\"]').click(); true");
    check(await page.eval("document.activeElement && document.activeElement.dataset.speed") === '1.7', 'после выбора скорости фокус остаётся на кнопке');
    check(await page.eval("document.querySelectorAll('.settings-speed button[aria-pressed=true]').length") === 1, 'выбрана ровно одна скорость');
    // Быстрые нажатия: стрелка не рисуется поверх идущего хода.
    await page.sleep(800);
    let arrowDuringMove = 0;
    let samples = 0;
    await page.click('.settings-speed [data-speed="0.6"]');
    await page.sleep(80);
    await page.click('.settings-speed [data-speed="0.6"]');
    await page.click('.settings-speed [data-speed="1"]');
    for (let i = 0; i < 12; i++) {
      const r = await page.eval(`(() => {
        const prev = document.querySelector('.settings-preview');
        const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.target && prev.contains(a.effect.target) && !a.effect.target.closest('.c3d-overlay'));
        const arrow = Boolean(prev.querySelector('.c3d-overlay.c3d-show'));
        return { moving, arrow };
      })()`);
      if (r.moving) {
        samples += 1;
        if (r.arrow) arrowDuringMove += 1;
      }
      await page.sleep(40);
    }
    check(samples > 0, 'во время проверки ход действительно шёл');
    check(arrowDuringMove === 0, `стрелка не видна, пока слой поворачивается (${arrowDuringMove} из ${samples})`);
    await page.sleep(900);
    check(await page.eval("Boolean(document.querySelector('.settings-preview .c3d-overlay.c3d-show'))"), 'после хода стрелка следующего хода снова видна');
    takeErrors('настройки/скорость');

    // Очистка истории: в облако Telegram сразу уходит пустая история с отметкой очистки,
    // и старые сборки не возвращаются ни из облака, ни с другого устройства.
    const TIMES = [{ ms: 30000, scramble: 'R U', at: 1, penalty: null }, { ms: 40000, scramble: 'R U', at: 2, penalty: '+2' }];
    await boot('/settings', { seed: { times: TIMES } });
    await page.eval(`window.__tg.store.set('cc_times', ${JSON.stringify(JSON.stringify({ v: TIMES, t: 1 }))}); true`);
    const cloudTimes = () => page.eval("(() => { const raw = window.__tg.store.get('cc_times'); return raw ? JSON.parse(raw) : null; })()");
    await page.click('[data-act=clear-times]');
    await page.waitFor("(document.querySelector('.toast') || {}).textContent === 'История таймера очищена'", 3000).catch(() => {});
    let cloudNow = await cloudTimes();
    check(cloudNow && Array.isArray(cloudNow.v) && cloudNow.v.length === 0 && cloudNow.cleared > 2,
      `история очищена в облаке Telegram сразу: ${JSON.stringify(cloudNow)}`);
    check(((await local('times')) || []).length === 0, 'история удалена на устройстве');
    // Другое устройство, ещё не знающее об очистке, записало в облако старые сборки.
    await page.eval(`window.__tg.store.set('cc_times', ${JSON.stringify(JSON.stringify({ v: TIMES, t: Date.now() + 1000 }))}); true`);
    await page.eval("(async () => { await (await import('/js/core/storage.js')).syncFromCloud(); return true; })()");
    check(((await local('times')) || []).length === 0, 'старые сборки вернулись из облака после очистки');
    check(await text('[data-row=times] .settings-row-value') === 'пока нет', 'сводка: после синхронизации сборок нет');
    const toastBox = await page.eval("(() => { const t = document.querySelector('.toast'); if (!t) return null; const r = t.getBoundingClientRect(); return { h: r.height, line: parseFloat(getComputedStyle(t).lineHeight) || 22 }; })()");
    check(toastBox && toastBox.h < toastBox.line * 2 + 4, `тост — одной строкой (${toastBox && Math.round(toastBox.h)} px)`);
    await shot('settings-cleared-390');
    await page.sleep(1300);
    cloudNow = await cloudTimes();
    check(cloudNow && cloudNow.v.length === 0 && cloudNow.cleared > 2, `через 1,3 с старая история в облако не вернулась: ${JSON.stringify(cloudNow)}`);
    takeErrors('настройки/очистка');

    // 320 px: кнопки данных — в одну строку.
    await boot('/settings', { width: 320, height: 640, seed: { times: TIMES, progress: { lessons: { intro: { done: true, at: 1 } } } } });
    const btnH = await page.eval("[...document.querySelectorAll('.settings-actions .btn')].map((b) => Math.round(b.getBoundingClientRect().height))");
    check(btnH.every((x) => x <= 50), `на 320 px кнопки «Сбросить…» и «Очистить…» в одну строку (${btnH.join(', ')})`);
    check(await text('.settings-look-sub') === 'Как быстро кубик поворачивается в уроках и подсказках.', 'понятная подпись скорости');
    await shot('settings-320-bottom', { bottom: true });

    // Обычный браузер: у своей кнопки «Назад» есть значок, и она работает.
    await boot('/', { tg: null, seed: { progress: { lessons: { intro: { done: true, at: 1 } } } } });
    await page.click('#topbar-actions button');
    await waitHash('#/settings');
    await page.waitFor("document.querySelector('#screen > .settings')");
    const backBox = await page.eval("(() => { const b = document.getElementById('topbar-back'); const s = b.querySelector('svg'); if (!s || b.hidden) return null; const r = s.getBoundingClientRect(); return { w: r.width, h: r.height, color: getComputedStyle(s).color }; })()");
    check(backBox && backBox.w >= 20 && backBox.h >= 20, 'в браузере у кнопки «Назад» виден значок');
    await shot('settings-browser-back');
    await page.click('#topbar-back');
    check(await waitHash('#/') === '#/', 'кнопка «Назад» в браузере возвращает на главную');
    await page.waitFor("document.querySelector('#screen > .home')");
    await page.click('#topbar-actions button');
    await page.waitFor("document.querySelector('#screen > .settings')");
    check(await page.eval("document.querySelectorAll('#topbar-back svg').length") === 1, 'значок «Назад» не дублируется при повторном входе');
    check((await text('[data-card=about]')).includes('только в этом браузере'), 'в браузере честно сказано, где хранятся данные');
    takeErrors('браузер');

    // =====================================================================
    console.log('▶ Главная: «Уменьшить движение» на лету');
    await boot('/');
    const solvedHero = await heroState();
    let moved = false;
    for (let i = 0; i < 40 && !moved; i++) {
      await page.sleep(120);
      if ((await heroState()) !== solvedHero) moved = true;
    }
    check(moved, 'заставка крутится');
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.sleep(300);
    check(await heroState() === solvedHero, 'включили «Уменьшить движение» — кубик сразу собран и стоит');
    const a0 = await page.eval('window.__anim');
    await page.sleep(2500);
    check(await page.eval('window.__anim') === a0, 'при «Уменьшить движение» новых анимаций нет');
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    let resumed = false;
    for (let i = 0; i < 40 && !resumed; i++) {
      await page.sleep(120);
      if ((await page.eval('window.__anim')) > a0) resumed = true;
    }
    check(resumed, 'выключили — заставка снова крутится');
    takeErrors('главная/движение');

    // =====================================================================
    console.log('▶ Утечки: быстрые нажатия и уход посреди хода');
    await boot('/', { seed: { progress: { lessons: { intro: { done: true, at: 1 } } } } });
    await page.sleep(300);
    const base = await page.eval('window.__listeners()');
    for (let i = 0; i < 4; i++) {
      await page.click('#topbar-actions button');
      await page.waitFor("document.querySelector('#screen > .settings')");
      await page.click('.settings-speed [data-speed="0.6"]');
      await page.click('[data-act=replay]');
      await page.click('[data-act=replay]');
      await page.eval('window.__tg.pressBack()'); // посреди медленного хода
      await page.waitFor("document.querySelector('#screen > .home')");
      check(await page.eval("document.querySelectorAll('.c3d').length") === 0, `круг ${i + 1}: на главной вернувшегося нет чужих кубиков`);
      await page.click('#tabbar .tab:nth-child(4)');
      await page.waitFor("document.querySelector('#screen > .train')");
      await page.click('#tabbar .tab:nth-child(1)');
      await page.waitFor("document.querySelector('#screen > .home')");
    }
    await page.sleep(700);
    check(await page.eval('window.__listeners()') === base, `слушатели window/document не копятся (${base} → ${await page.eval('window.__listeners()')})`);
    const a1 = await page.eval('window.__anim');
    await page.sleep(1200);
    check(await page.eval('window.__anim') === a1, 'после ухода из настроек превью больше не анимируется');
    check(await page.eval("document.querySelectorAll('style#scr-hub').length") === 1, 'стиль экранов один');
    takeErrors('утечки');
  });
} catch (e) {
  failures.push('Проверка упала: ' + (e && e.stack ? e.stack : e));
} finally {
  server.close();
}

if (notes.length) console.log('\nЗаметки:\n  ' + [...new Set(notes)].join('\n  '));
console.log(`\nСкриншоты (${shots.length}): ${shots.join(', ')}`);
if (failures.length) {
  console.log(`\n✗ Экраны hub (доп.): ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Экраны hub (доп.): все ${checks} проверок прошли`);
