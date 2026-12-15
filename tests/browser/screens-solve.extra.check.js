// Дополнительная проверка экрана «Сборка» (/solve): то, что нашёл и исправил ревью.
//   node tests/browser/screens-solve.extra.check.js
// Порт 8814. Скриншоты — .tmp/screens-solve-extra-*.png. Код выхода 1 при любой ошибке.
// ONLY=fit,resume,texts,auto,race — запустить только часть.
//
//  - кубик целиком над нижней панелью на 6 размерах экрана (светлая и тёмная тема), карточка
//    и панель не меняют высоту от хода к ходу внутри этапа, памятка уходит после первого хода;
//  - ?resume=1 продолжает сохранённую сборку в её режиме, даже если в этом запуске уже
//    вводили другой кубик; сохранённая позиция проверяется по положению кубика;
//  - тексты: подсказка 1 без ошибок согласования, «Готово: «шаг»», «Ход назад», нейтральный
//    значок «Впереди», обратные ходы со словами, «Осталось N ходов» в быстром режиме;
//  - текущий поворот кубика в ленте читается (фон акцентный, а не бежевый);
//  - «Сразу показывать следующий ход» (настройка): ходы идут сами, пауза, «Назад» и листы
//    ставят паузу, «Попробую сам» её отключает, финал засчитывается один раз;
//  - быстрые нажатия с анимацией через границу шагов, уход посреди анимации и посреди
//    последнего хода, странные данные в хранилище, перезагрузка во время расчёта,
//    кнопка «Назад» Telegram при открытом листе, Escape.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import {
  SOLVED, applyMoves, randomScramble, mulberry32, isSolved, invertMoves, isRotation,
} from '../../webapp/js/cube/model.js';
import { solveBeginner } from '../../webapp/js/cube/solver-beginner.js';
import { moveWords, splitGoal, remainingText, locateInPlan } from '../../webapp/js/screens/_solve-plan.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8814;
const BASE = `http://127.0.0.1:${PORT}`;
const PHONE = { width: 390, height: 844, mobile: true };

mkdirSync(TMP, { recursive: true });

const failures = [];
const notes = [];
const counters = { checks: 0, clicks: 0, moves: 0, screenshots: 0, loads: 0 };
function check(cond, msg) {
  counters.checks += 1;
  if (!cond) failures.push(msg);
  return Boolean(cond);
}

const SCRAMBLE = randomScramble(25, mulberry32(42));
const STATE = applyMoves(SOLVED, SCRAMBLE);
const PLAN = solveBeginner(STATE);
if (!PLAN.ok) throw new Error('решатель не справился с тестовым кубиком');
const STEPS = PLAN.steps;
const OFFSETS = [];
let TOTAL = 0;
for (const s of STEPS) { OFFSETS.push(TOTAL); TOTAL += s.moves.length; }
const FAST_MOVES = invertMoves(SCRAMBLE); // любое решение подходит для сохранённой быстрой сборки
const OTHER = applyMoves(SOLVED, randomScramble(20, mulberry32(7)));
const stateAt = (si, mi) => applyMoves(STEPS[si].before, STEPS[si].moves.slice(0, mi));

const READ = `(() => {
  const r = document.querySelector('.slv');
  const s = r && r.__slv;
  const q = (sel) => { const e = document.querySelector(sel); return e ? e.textContent.trim() : null; };
  const box = (sel) => { const e = document.querySelector(sel); if (!e || e.closest('[hidden]')) return null; const b = e.getBoundingClientRect();
    return b.height ? { top: b.top, bottom: b.bottom, height: b.height, width: b.width } : null; };
  let sess = null; let progress = null;
  try { sess = JSON.parse(localStorage.getItem('cubecoach.solveSession')).v; } catch { sess = null; }
  try { progress = JSON.parse(localStorage.getItem('cubecoach.progress')).v; } catch { progress = null; }
  const notice = document.querySelector('.slv-notice.show');
  return {
    hash: location.hash, has: Boolean(s && 'stepIndex' in s), final: Boolean(s && s.final),
    si: s ? s.stepIndex : null, mi: s ? s.moveIndex : null, pos: s ? s.pos : null, total: s ? s.total : null,
    shown: s ? s.shownStep : null, pi: s ? s.playerIndex : null, vi: s ? s.viewIndex : null, busy: s ? s.busy : null,
    cube: s ? s.cubeState : null, fin: s ? s.finished : null, mode: s ? s.mode : null,
    tryA: s ? s.tryActive : null, autoOn: s ? s.autoOn : null, autoPaused: s ? s.autoPaused : null, autoArmed: s ? s.autoArmed : null,
    cubeSize: s ? s.cubeSize : 0, stripShown: s ? s.stripShown : null,
    stage: box('.slv-cube .cube-stage'), strip: box('.slv-cube .player-strip'), deck: box('.slv-deck'), card: box('.slv-step'),
    big: q('.slv-big'), part: q('.slv-part'), words: q('.slv-words'), goal: q('.slv-goal'),
    notice: notice ? notice.textContent.trim() : null,
    sheets: document.querySelectorAll('.sheet-backdrop').length, cubes: document.querySelectorAll('.c3d').length,
    empty: q('.slv-empty'), sess, progress, vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth,
  };
})()`;

async function seed(page, { cube = STATE, settings = { speed: 3 }, extra = {}, view = PHONE } = {}) {
  await page.open(`${BASE}/icon.svg`, view);
  const lines = [];
  if (cube) lines.push(`put('cube', { state: ${JSON.stringify(cube)}, at: t });`);
  if (settings) lines.push(`put('settings', ${JSON.stringify(settings)});`);
  for (const [k, v] of Object.entries(extra)) lines.push(`put(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
  await page.eval(`(() => { localStorage.clear(); const t = Date.now();
    const put = (k, v) => localStorage.setItem('cubecoach.' + k, JSON.stringify({ v, t }));
    ${lines.join('\n')} return true; })()`);
}

async function openApp(page, hash, view = PHONE) {
  await page.open(`${BASE}/icon.svg`, view);
  await page.open(`${BASE}/index.html#${hash}`, view);
  counters.loads += 1;
}

const read = (page) => page.eval(READ);

async function until(page, fn, what, timeout = 8000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await read(page);
    if (fn(last)) return last;
    await page.sleep(25);
  }
  throw new Error(`не дождались: ${what} (si=${last && last.si} mi=${last && last.mi} pi=${last && last.pi} shown=${last && last.shown} busy=${last && last.busy} hash=${last && last.hash})`);
}
const synced = (s) => s.has && !s.busy && (s.final || (s.shown === s.si && s.pi === (s.vi == null ? s.mi : s.vi)));
const settle = (page, timeout) => until(page, synced, 'кубик догнал экран', timeout);

async function click(page, selector) {
  await page.click(selector);
  counters.clicks += 1;
}
async function tap(page, selector) { // без прокрутки и ожидания — как быстрый палец
  await page.eval(`document.querySelector(${JSON.stringify(selector)}).click(), true`);
  counters.clicks += 1;
}

async function shot(page, name) {
  await page.sleep(150);
  await page.screenshot(path.join(TMP, `screens-solve-extra-${name}.png`));
  counters.screenshots += 1;
}

function takeErrors(page, label) {
  for (const e of page.errors.splice(0)) {
    const mine = /screens\/solve\.js|_solve-/.test(e);
    const foreign = /screens\/(?!solve)[\w-]+\.js/.test(e) || /dynamically imported module/.test(e);
    if (!mine && foreign) notes.push(`${label}: ошибка чужого экрана: ${e.split('\n')[0]}`);
    else failures.push(`${label}: ошибка в консоли: ${e.split('\n').slice(0, 3).join(' | ')}`);
  }
}

function samePosition(s, si, mi, label) {
  return check(s.si === si && s.mi === mi && s.cube === stateAt(si, mi), `${label}: позиция ${s.si}/${s.mi}, ждали ${si}/${mi} (или кубик не тот)`);
}

// ---------- 1. Кубик помещается над нижней панелью ----------
async function layoutFit(page) {
  const views = [
    ['390x844', 'light'], ['390x750', 'dark'], ['375x667', 'light'], ['360x740', 'dark'], ['320x640', 'light'], ['320x568', 'dark'],
  ];
  for (const [size, scheme] of views) {
    const [w, hgt] = size.split('x').map(Number);
    const view = { width: w, height: hgt, mobile: true };
    await page.interceptTelegram(fakeTelegramScript({ colorScheme: scheme }));
    await page.colorScheme(scheme);
    await seed(page, { view });
    await openApp(page, '/solve?mode=learn', view);
    let s = await settle(page, 15000);
    await page.waitFor(`getComputedStyle(document.getElementById('screen')).transform === 'none'`, 3000);
    check(await page.eval(`Boolean(document.querySelector('[data-note="tip"]'))`), `${size}: нет памятки для нового человека`);
    await click(page, '[data-action="done"]');
    counters.moves += 1;
    s = await settle(page);
    await page.sleep(80);
    check(await page.eval(`!document.querySelector('[data-note="tip"]') && JSON.parse(localStorage.getItem('cubecoach.solveTipSeen')).v === true`),
      `${size}: памятка не ушла после первого «Готово»`);
    // Прокрутка вверх: так человек видит экран, не трогая его
    await page.eval('window.scrollTo(0, 0), true');
    const heights = new Map();
    let worst = null;
    for (let i = 0; i < 40; i++) {
      s = await read(page);
      if (!s.has || s.fin) break;
      const stage = STEPS[s.si].stage;
      const bottom = s.stripShown && s.strip ? s.strip.bottom : s.stage.bottom;
      if (s.cubeSize > 151) {
        check(bottom <= s.deck.top + 1, `${size} ${s.si}/${s.mi}: кубик (низ ${Math.round(bottom)}) заходит под панель (верх ${Math.round(s.deck.top)})`);
      } else if (!worst) worst = `${size}: кубик минимального размера, низ ${Math.round(bottom)} при верхе панели ${Math.round(s.deck.top)}`;
      check(s.stage.top >= s.card.bottom, `${size}: кубик наезжает на карточку`);
      const key = stage;
      const hh = [Math.round(s.card.height), Math.round(s.deck.height), Math.round(s.stage.top)];
      if (!heights.has(key)) heights.set(key, hh);
      else {
        const was = heights.get(key);
        check(was.join() === hh.join(), `${size} ${s.si}/${s.mi}: высоты карточки/панели/кубика прыгнули ${was.join('/')} → ${hh.join('/')}`);
      }
      check(s.sw <= s.vw, `${size}: горизонтальная прокрутка`);
      if (i === 6) await shot(page, `fit-${size}-${scheme}`);
      await tap(page, '[data-action="done"]');
      counters.moves += 1;
      await settle(page);
      await page.eval('window.scrollTo(0, 0), true');
    }
    if (worst) notes.push(worst);
    // Строка «как держать» не обрезана
    const clipped = await page.eval(`[...document.querySelectorAll('.slv-hold-item span, .slv-hold-item small')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)`);
    check(clipped.length === 0, `${size}: в строке «как держать» обрезан текст: ${clipped.join(', ')}`);
    // Кнопки не меньше 44 px
    const small = await page.eval(`[...document.querySelectorAll('.slv button, .topbar-actions button')].filter((b) => b.offsetParent && !b.closest('.player-strip'))
      .map((b) => { const r = b.getBoundingClientRect(); return { a: b.dataset.action || b.textContent.trim().slice(0, 16), w: Math.round(r.width), h: Math.round(r.height) }; })
      .filter((x) => x.h < 44 || x.w < 44)`);
    check(small.length === 0, `${size}: мелкие кнопки: ${JSON.stringify(small)}`);
    takeErrors(page, `fit ${size}`);
  }
  // Поворот экрана: кубик пересчитывается
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
  await page.colorScheme('light');
  await seed(page, { extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn', PHONE);
  const big = await settle(page, 15000);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 600, deviceScaleFactor: 2, mobile: true });
  await page.sleep(300);
  const low = await read(page);
  check(low.cubeSize < big.cubeSize, `resize: кубик не уменьшился при низком окне (${big.cubeSize} → ${low.cubeSize})`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await page.sleep(300);
  const back = await read(page);
  check(Math.abs(back.cubeSize - big.cubeSize) <= 1, `resize: кубик не вернулся к прежнему размеру (${big.cubeSize} → ${back.cubeSize})`);
  takeErrors(page, 'fit resize');
}

// ---------- 2. Продолжение сборки ----------
async function resumeChecks(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
  await page.colorScheme('light');
  const fastSaved = { state: STATE, mode: 'fast', stepIndex: 0, moveIndex: 5, moves: FAST_MOVES, finished: false, source: 'scan', startedAt: Date.now() - 60000, activeMs: 30000, current: applyMoves(STATE, FAST_MOVES.slice(0, 5)) };
  await seed(page, { cube: STATE, extra: { solveTipSeen: true, solveSession: fastSaved } });
  await openApp(page, '/settings');
  await page.sleep(300);
  takeErrors(page, 'экран /settings');
  // Экран монтируется напрямую: так можно задать ctx.session.cube, как после ввода другого кубика.
  const res = await page.eval(`(async () => {
    const mod = (await import(new URL('js/screens/solve.js', location.href).href)).default;
    const host = document.createElement('div'); document.body.appendChild(host);
    const ctx = (query, cube) => ({ params: {}, query, session: cube ? { cube: { state: cube, source: 'scan' } } : {},
      navigate() {}, back() {}, setTitle(t) { window.__title = t; }, setActions() {}, settings() { return {}; }, isActive: () => true });
    const out = {};
    let cleanup = await mod.mount(host, ctx({ resume: '1' }, ${JSON.stringify(OTHER)}));
    let r = host.querySelector('.slv').__slv;
    out.a = { mode: r.mode, mi: r.moveIndex, total: r.total, title: window.__title, cube: r.cubeState };
    cleanup(); host.replaceChildren();
    // без resume — кубик из ctx.session (новый ввод) важнее старой сборки
    cleanup = await mod.mount(host, ctx({ mode: 'learn' }, ${JSON.stringify(OTHER)}));
    r = host.querySelector('.slv').__slv;
    out.b = { mode: r.mode, si: r.stepIndex, mi: r.moveIndex, cube: r.cubeState };
    cleanup(); host.remove();
    return out;
  })()`);
  check(res.a.mode === 'fast' && res.a.mi === 5 && res.a.total === FAST_MOVES.length && res.a.title === 'Быстрая сборка'
    && res.a.cube === applyMoves(STATE, FAST_MOVES.slice(0, 5)), `resume: ?resume=1 не продолжил сохранённую быструю сборку: ${JSON.stringify({ ...res.a, cube: undefined })}`);
  check(res.b.mode === 'learn' && res.b.si === 0 && res.b.mi === 0, `resume: новый кубик из ввода не начал новую сборку: ${JSON.stringify({ ...res.b, cube: undefined })}`);
  takeErrors(page, 'resume direct');

  // Сохранённая позиция не сходится с положением кубика, но такое положение есть в плане → продолжаем с него
  const at = { si: 7, mi: 1 };
  await seed(page, { extra: { solveTipSeen: true, solveSession: { state: STATE, mode: 'learn', stepIndex: 5, moveIndex: 1, finished: false, current: stateAt(at.si, at.mi) } } });
  await openApp(page, '/solve?resume=1');
  let s = await settle(page, 15000);
  samePosition(s, at.si, at.mi, 'resume по положению кубика');
  check(locateInPlan({ steps: STEPS }, stateAt(at.si, at.mi), { stepIndex: 5, moveIndex: 1 }).stepIndex === at.si, 'locateInPlan: не нашёл позицию');
  // Положения нет в плане → честное сообщение, без продолжения «вслепую»
  await seed(page, { extra: { solveTipSeen: true, solveSession: { state: STATE, mode: 'learn', stepIndex: 5, moveIndex: 1, finished: false, current: OTHER } } });
  await openApp(page, '/solve?resume=1');
  await page.waitFor(`document.querySelector('.slv-empty')`);
  s = await read(page);
  check(/Не получилось продолжить/.test(s.empty) && await page.eval(`Boolean(document.querySelector('[data-action="to-cube"]')) && Boolean(document.querySelector('[data-action="restart-all"]'))`),
    `resume: при несовпадении нет понятного сообщения: ${s.empty && s.empty.slice(0, 80)}`);
  await shot(page, 'resume-lost');
  await click(page, '[data-action="restart-all"]');
  s = await settle(page, 15000);
  check(s.si === 0 && s.mi === 0 && s.sess.stepIndex === 0 && typeof s.sess.current === 'string', 'resume: «начать сначала» не начал сборку');
  // Быстрая сборка с испорченными ходами и прогрессом → то же сообщение
  await seed(page, { extra: { solveTipSeen: true, solveSession: { state: STATE, mode: 'fast', stepIndex: 0, moveIndex: 9, moves: ['Q', 5], finished: false } } });
  await openApp(page, '/solve?resume=1');
  await page.waitFor(`document.querySelector('.slv-empty')`);
  check(/Не получилось продолжить/.test((await read(page)).empty), 'resume fast: испорченные ходы не дали сообщения');
  // Сохранённая сборка пишет положение кубика после каждого хода
  await seed(page, { extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn');
  await settle(page, 15000);
  for (let i = 0; i < 4; i++) { await click(page, '[data-action="done"]'); await settle(page); }
  s = await read(page);
  check(s.sess.current === stateAt(s.si, s.mi), 'session.current не совпадает с кубиком');
  takeErrors(page, 'resume');
}

// ---------- 3. Тексты, листы, лента ----------
async function textsAndSheets(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
  await page.colorScheme('light');
  await seed(page, { extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  // Текущий поворот кубика в ленте — читаемый
  const chip = await page.eval(`(() => { const c = document.querySelector('.slv-cube .player-strip .move.rotation.current'); const m = document.querySelector('.slv-main');
    if (!c) return null; const a = getComputedStyle(c), b = getComputedStyle(m); return { bg: a.backgroundColor, fg: a.color, accent: b.backgroundColor, accentText: b.color }; })()`);
  check(chip && chip.bg === chip.accent && chip.fg === chip.accentText, `лента: текущий поворот кубика не выделен как текущий: ${JSON.stringify(chip)}`);
  // «Как держать»: перед поворотом — «Теперь сверху»
  check(await page.eval(`document.querySelector('.slv-hold.turn') && document.querySelector('.slv-hold-item small').textContent === 'Теперь сверху'`), 'hold: нет «Теперь сверху» перед поворотом');
  // Готово: «название шага»
  await click(page, '[data-action="done"]');
  s = await until(page, (x) => x.notice && x.si === 1, 'похвала после шага');
  check(s.notice === `Готово: «${STEPS[0].title}».`, `notice: «${s.notice}»`);
  // Ход назад
  await settle(page);
  await click(page, '[data-action="done"]');
  await settle(page);
  await click(page, '[data-action="back"]');
  s = await until(page, (x) => x.notice && /^Ход назад\./.test(x.notice), '«Ход назад»', 3000).catch(() => read(page));
  check(s.notice && /^Ход назад\. Если уже сделали \S+, верните его: \S+\.$/.test(s.notice), `undo: «${s.notice}»`);
  await settle(page);
  // Лист этапов: «Впереди» — нейтральный значок
  await click(page, '[data-action="stages"]');
  await until(page, (x) => x.sheets === 1, 'лист этапов');
  await click(page, `.sheet [data-stage="middle"]`);
  const badge = await page.eval(`(() => { const b = document.querySelector('.sheet .badge'); return { cls: b.className, text: b.textContent }; })()`);
  check(badge.text === 'Впереди' && /slv-badge-next/.test(badge.cls) && !/warn/.test(badge.cls), `лист этапов: значок «Впереди» ${JSON.stringify(badge)}`);
  // Escape закрывает лист, после него → двигает ровно на один ход
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  s = await until(page, (x) => x.sheets === 0, 'Escape закрыл лист');
  const before = s.pos;
  await page.eval('document.activeElement && document.activeElement.blur && document.activeElement.blur(), true');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  s = await settle(page);
  check(s.pos === before + 1, `клавиши: после Escape → сдвинула на ${s.pos - before}`);
  // Справка → «Что-то пошло не так?» → лист с тремя вариантами; «начать шаг заново» — ходы со словами
  while (s.mi < 1) { await click(page, '[data-action="done"]'); s = await settle(page); }
  await click(page, '.topbar-actions [data-action="help"]');
  await until(page, (x) => x.sheets === 1, 'справка');
  await click(page, '.sheet [data-action="help-trouble"]');
  await page.waitFor(`document.querySelectorAll('.sheet .list .list-item').length === 3`, 3000);
  check((await read(page)).sheets === 1, 'справка → «Что-то пошло не так?»: листов не один');
  await click(page, '.sheet .list .list-item:nth-child(3)');
  const inv = await page.eval(`[...document.querySelectorAll('.sheet [data-info="inverse"] li')].map((li) => [li.querySelector('.move').textContent, li.querySelector('.slv-inverse-words').textContent])`);
  const step = STEPS[s.si];
  const expect = invertMoves(step.moves.slice(0, s.mi));
  check(inv.length > 0 && inv.length === expect.length && inv.every(([m, w], i) => m === expect[i] && w === moveWords(m) && w.length > 5),
    `restart: обратные ходы без слов: ${JSON.stringify(inv)}`);
  await shot(page, 'restart-words');
  // Кнопка «Назад» Telegram при открытом листе: сначала закрывает лист (экран остаётся),
  // второе нажатие уходит с экрана
  await page.eval('window.__tg.pressBack(), true');
  s = await until(page, (x) => x.has && x.sheets === 0, '«Назад» Telegram закрыл лист');
  check(/solve/.test(s.hash), `«Назад» Telegram с открытым листом ушёл с экрана: ${s.hash}`);
  await page.eval('window.__tg.pressBack(), true');
  s = await until(page, (x) => !x.has && x.sheets === 0, '«Назад» Telegram без листа');
  check(!/solve/.test(s.hash), `«Назад» Telegram: остались на ${s.hash}`);
  await page.sleep(200);
  takeErrors(page, 'назад с листом');

  // Подсказка 1 «Попробую сам»: согласование для центров и для детали
  await seed(page, { extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn');
  await settle(page, 15000);
  await click(page, '[data-action="try"]');
  await until(page, (x) => x.tryA, '«Попробую сам»');
  await click(page, '[data-action="hint-1"]');
  const h1 = await page.eval(`document.querySelector('[data-hint="1"]').textContent`);
  check(/В этом шаге важно: жёлтый и белый центры\./.test(h1) && /Нужные наклейки подсвечены/.test(h1) && !/Она подсвечена|Нужна деталь/.test(h1), `hint 1: «${h1}»`);
  await click(page, '[data-action="got-it"]');
  s = await until(page, (x) => x.notice, 'похвала «Получилось»');
  // Шаг «как держать кубик» — только поворот: сверять нечего, сразу похвала
  check(/^Отлично! Готово: «.+»\.$/.test(s.notice) && (await read(page)).sheets === 0, `try: «${s.notice}»`);
  await click(page, '[data-action="hint-1"]');
  const h1b = await page.eval(`document.querySelector('[data-hint="1"]').textContent`);
  check(h1b.includes('В этом шаге важно: бело-красное ребро.'), `hint 1 (ребро): «${h1b}»`);
  takeErrors(page, 'texts');

  // Быстрый режим: «Осталось N ходов» и «Последний ход!»
  await seed(page, { extra: { solveTipSeen: true, solveSession: { state: STATE, mode: 'fast', stepIndex: 0, moveIndex: 0, moves: FAST_MOVES, finished: false } } });
  await openApp(page, '/solve?mode=fast');
  s = await settle(page, 15000);
  check(s.part === remainingText(FAST_MOVES.length) && s.part === `Осталось ${FAST_MOVES.length} ходов`, `fast: подпись «${s.part}»`);
  for (let i = 0; i < FAST_MOVES.length - 1; i++) { await tap(page, '[data-action="done"]'); counters.moves += 1; }
  s = await settle(page);
  check(s.mi === FAST_MOVES.length - 1 && s.part === 'Последний ход!', `fast: на последнем ходу «${s.part}»`);
  check(s.cube === applyMoves(STATE, FAST_MOVES.slice(0, s.mi)), 'fast: кубик после быстрых нажатий не тот');
  takeErrors(page, 'fast label');
}

// ---------- 4. «Сразу показывать следующий ход» ----------
async function autoAdvance(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'dark' }));
  await page.colorScheme('dark');
  await seed(page, { settings: { speed: 3, autoAdvance: true } });
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  check(s.autoOn && s.autoArmed && !s.autoPaused, `auto: автопоказ не запущен ${JSON.stringify({ on: s.autoOn, armed: s.autoArmed })}`);
  check(/сменяются сами/.test(await page.eval(`document.querySelector('[data-note="tip"]').textContent`)), 'auto: памятка не говорит, что ходы сменяются сами');
  check(await page.eval(`Boolean(document.querySelector('.slv-main.slv-auto')) && document.querySelector('[data-action="pause"]').getAttribute('aria-label').length > 5`), 'auto: нет полоски отсчёта или паузы');
  await shot(page, 'auto-dark');
  const hapticsBefore = await page.eval(`window.__tg.calls.filter((c) => c[0] === 'haptic.impact').length`);
  s = await until(page, (x) => x.pos === 1, 'ход сменился сам', 4000);
  s = await until(page, (x) => x.pos === 2, 'второй ход сменился сам', 5000);
  samePosition(await settle(page), s.si, s.mi, 'auto');
  check(await page.eval(`window.__tg.calls.filter((c) => c[0] === 'haptic.impact').length`) >= hapticsBefore + 2, 'auto: нет вибрации на смене хода');
  check(await page.eval(`Boolean(document.querySelector('[data-note="tip"]'))`), 'auto: памятка ушла без участия человека');
  // Пауза
  await click(page, '[data-action="pause"]');
  s = await read(page);
  check(s.autoPaused && !s.autoArmed && await page.eval(`document.querySelector('[data-action="pause"]').getAttribute('aria-pressed') === 'true'`), 'auto: пауза не включилась');
  const p0 = s.pos;
  await page.sleep(3500);
  check((await read(page)).pos === p0, 'auto: ход сменился на паузе');
  await click(page, '[data-action="pause"]');
  s = await until(page, (x) => x.pos === p0 + 1, 'после паузы ходы снова идут', 6000);
  // «Готово» на автопоказе — сразу следующий ход, отсчёт заново
  await click(page, '[data-action="done"]');
  s = await settle(page);
  check(s.pos === p0 + 2 && (await read(page)).autoArmed, 'auto: «Готово» не сдвинул ход или отсчёт не перезапустился');
  // «Назад» ставит паузу
  await click(page, '[data-action="back"]');
  s = await settle(page);
  check(s.autoPaused && s.pos === p0 + 1, `auto: «Назад» не поставил паузу (${s.autoPaused}, ${s.pos})`);
  await page.sleep(2500);
  check((await read(page)).pos === p0 + 1, 'auto: после «Назад» ход сменился сам');
  await click(page, '[data-action="pause"]');
  // Лист — без смены ходов; закрыли — отсчёт снова
  await click(page, '.topbar-actions [data-action="help"]');
  s = await until(page, (x) => x.sheets === 1 && !x.autoArmed, 'справка остановила отсчёт');
  await page.sleep(3200);
  check((await read(page)).pos === s.pos, 'auto: ход сменился при открытом листе');
  await click(page, '.sheet [data-action="close"]');
  s = await until(page, (x) => x.sheets === 0 && x.autoArmed, 'после листа отсчёт снова идёт');
  // «Почему так?» — пауза
  await click(page, '[data-action="why"]');
  s = await read(page);
  check(s.autoPaused && !s.autoArmed, 'auto: «Почему так?» не поставил паузу');
  await click(page, '[data-action="why"]');
  await click(page, '[data-action="pause"]');
  // «Попробую сам» — без автопоказа и без кнопки паузы
  await click(page, '[data-action="try"]');
  s = await until(page, (x) => x.tryA, '«Попробую сам»');
  check(!s.autoArmed && await page.eval(`document.querySelector('[data-action="pause"]').hidden`), 'auto: в «Попробую сам» идёт автопоказ');
  await click(page, '[data-action="try"]');
  s = await until(page, (x) => !x.tryA && x.autoArmed, 'автопоказ после «Попробую сам»');
  takeErrors(page, 'auto learn');

  // Быстрый режим: доходим почти до конца, последние ходы — сами, финал засчитан один раз
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
  await page.colorScheme('light');
  await seed(page, { settings: { speed: 3, autoAdvance: true }, extra: { solveTipSeen: true, progress: { lessons: {}, practice: {}, solves: 2, guided: 1 },
    solveSession: { state: STATE, mode: 'fast', stepIndex: 0, moveIndex: 0, moves: FAST_MOVES, finished: false } } });
  await openApp(page, '/solve?mode=fast', { width: 320, height: 640, mobile: true });
  s = await settle(page, 15000);
  for (let i = 0; i < FAST_MOVES.length - 2; i++) { await tap(page, '[data-action="done"]'); counters.moves += 1; }
  await settle(page);
  await shot(page, 'auto-fast-320');
  s = await until(page, (x) => x.final, 'финал после автопоказа', 12000);
  check(isSolved(s.cube) && s.progress.solves === 3 && s.progress.guided === 1, `auto: финал засчитан неверно ${JSON.stringify(s.progress)}`);
  await page.sleep(1500);
  check((await read(page)).progress.solves === 3, 'auto: сборка засчитана дважды');
  takeErrors(page, 'auto fast');
}

// ---------- 5. Быстрые нажатия, уход посреди анимации, странные данные ----------
async function raceAndStorage(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
  await page.colorScheme('light');
  // Медленная анимация (скорость 1): три быстрых «Готово» через границу шагов и этапов
  await seed(page, { settings: { speed: 1 }, extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  const target = OFFSETS[3] - 1; // последний ход 3-го шага (конец ромашки рядом)
  while (s.pos < target) { await tap(page, '[data-action="done"]'); s = await settle(page); counters.moves += 1; }
  for (let i = 0; i < 3; i++) { await tap(page, '[data-action="done"]'); counters.moves += 1; await page.sleep(40); }
  s = await settle(page);
  check(s.pos === target + 3, `быстрые нажатия: позиция ${s.pos}, ждали ${target + 3}`);
  samePosition(s, s.si, s.mi, 'быстрые нажатия');
  check(s.cubes === 1, `быстрые нажатия: кубиков ${s.cubes}`);
  // Два быстрых «Назад» через границу
  await tap(page, '[data-action="back"]');
  await page.sleep(40);
  await tap(page, '[data-action="back"]');
  s = await settle(page);
  check(s.pos === target + 1, `быстрые «Назад»: позиция ${s.pos}, ждали ${target + 1}`);
  samePosition(s, s.si, s.mi, 'быстрые «Назад»');
  // Уход посреди анимации хода
  await tap(page, '[data-action="done"]');
  await page.eval('window.__tg.pressBack(), true');
  s = await until(page, (x) => !x.has, 'ушли посреди анимации');
  await page.sleep(300);
  takeErrors(page, 'уход посреди анимации');
  await page.eval(`location.hash = '#/solve?resume=1', true`);
  s = await settle(page);
  check(s.pos === target + 2 && s.cubes === 1, `после ухода посреди анимации: позиция ${s.pos}, кубиков ${s.cubes}`);
  samePosition(s, s.si, s.mi, 'после ухода посреди анимации');

  // Уход посреди последнего хода: сборка засчитана один раз, при возвращении — «уже собрали»
  const last = STEPS.length - 1;
  await seed(page, { settings: { speed: 0.5 }, extra: { solveTipSeen: true, progress: { lessons: {}, practice: {}, solves: 0, guided: 0 },
    solveSession: { state: STATE, mode: 'learn', stepIndex: last, moveIndex: STEPS[last].moves.length - 1, finished: false, current: stateAt(last, STEPS[last].moves.length - 1) } } });
  await openApp(page, '/solve?resume=1');
  s = await settle(page, 15000);
  check(s.si === last, `последний ход: продолжили с ${s.si}`);
  await tap(page, '[data-action="done"]');
  await page.eval('window.__tg.pressBack(), true');
  await until(page, (x) => !x.has && !x.final, 'ушли посреди последнего хода');
  await page.sleep(800);
  s = await read(page);
  check(s.progress && s.progress.solves === 1 && s.progress.guided === 1, `последний ход: засчитано ${JSON.stringify(s.progress)}`);
  check(await page.eval(`window.__tg.calls.filter((c) => c[0].endsWith('ClosingConfirmation')).pop()[0] === 'disableClosingConfirmation'`), 'последний ход: подтверждение закрытия осталось');
  await page.eval(`location.hash = '#/solve?resume=1', true`);
  await page.waitFor(`document.querySelector('.slv-empty')`);
  s = await read(page);
  check(/уже собрали/.test(s.empty) && s.progress.solves === 1, 'последний ход: при возвращении нет «уже собрали» или повторный счёт');
  takeErrors(page, 'уход на последнем ходу');

  // Странные данные в хранилище
  const weird = [
    ['битая сборка', { solveSession: { state: 'x'.repeat(54), mode: 'learn', stepIndex: 'abc', moveIndex: -5 } }, '/solve?resume=1', /ошибка/],
    ['сборка-строка', { solveSession: 'garbage' }, '/solve?resume=1', /Сначала покажите кубик|Собираем|Ход/],
    ['кубик-число', { cube: { state: 123 } }, '/solve?mode=learn', /Сначала покажите кубик/],
    ['чужие индексы', { solveSession: { state: STATE, mode: 'learn', stepIndex: 999, moveIndex: 999, finished: false, startedAt: 'вчера', activeMs: -50 } }, '/solve?resume=1', null],
    ['странные настройки', { settings: { speed: 'abc', autoAdvance: 0, arrows: 'нет' } }, '/solve?mode=learn', null],
  ];
  for (const [label, extra, hash, expectText] of weird) {
    const withCube = label === 'кубик-число' ? null : STATE;
    await seed(page, { cube: withCube, settings: extra.settings || { speed: 3 }, extra: { solveTipSeen: true, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'settings')) } });
    await openApp(page, hash);
    await page.waitFor(`document.querySelector('.slv-empty') || document.querySelector('.slv-deck')`, 15000);
    await page.sleep(200);
    const text = await page.eval(`document.querySelector('.slv').textContent`);
    if (expectText) check(expectText.test(text), `${label}: экран «${text.slice(0, 70)}»`);
    check(!/Что-то пошло не так\s*Экран не открылся/.test(await page.eval(`document.getElementById('screen').textContent`)), `${label}: экран упал`);
    if (label === 'чужие индексы') {
      s = await settle(page);
      check(s.si === STEPS.length - 1 && s.mi === STEPS[s.si].moves.length - 1, `${label}: индексы не ограничены (${s.si}/${s.mi})`);
      check(!/NaN|undefined/.test(text), `${label}: в тексте NaN/undefined`);
    }
    if (label === 'странные настройки') {
      s = await settle(page);
      await click(page, '[data-action="done"]');
      s = await settle(page);
      check(s.pos === 1 && !/NaN|undefined/.test(await page.eval(`document.querySelector('.slv').textContent`)), `${label}: ход не прошёл`);
    }
    takeErrors(page, label);
  }

  // Перезагрузка во время расчёта короткого решения
  await seed(page, { extra: { solveTipSeen: true } });
  await page.open(`${BASE}/index.html#/solve?mode=fast`, PHONE);
  await page.open(`${BASE}/index.html#/solve?mode=fast`, PHONE);
  counters.loads += 2;
  s = await settle(page, 30000);
  check(s.mode === 'fast' && s.pos === 0 && Array.isArray(s.sess.moves) && isSolved(applyMoves(STATE, s.sess.moves)), 'перезагрузка во время расчёта: нет решения');
  takeErrors(page, 'перезагрузка во время расчёта');
}

// ---------- запуск ----------
const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
const t0 = Date.now();
try {
  await withBrowser(async (page) => {
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null; // ONLY=resume,auto — часть проверок
    const run = async (name, fn) => {
      if (only && !only.includes(name)) return;
      const t = Date.now();
      try {
        await fn(page);
      } catch (err) {
        failures.push(`${name}: сбой: ${(err && err.stack) || err}`);
        try { await shot(page, `fail-${name}`); } catch { /* ignore */ }
      }
      takeErrors(page, name);
      console.log(`  ${name}: ${((Date.now() - t) / 1000).toFixed(1)} с`);
    };
    await run('fit', layoutFit);
    await run('resume', resumeChecks);
    await run('texts', textsAndSheets);
    await run('auto', autoAdvance);
    await run('race', raceAndStorage);
  });
} catch (err) {
  failures.push('сбой проверки: ' + ((err && err.stack) || err));
} finally {
  server.close();
}

void isRotation; void splitGoal;
console.log(`Проверок: ${counters.checks}, нажатий: ${counters.clicks}, ходов: ${counters.moves}, загрузок: ${counters.loads}, скриншотов: ${counters.screenshots}. ${((Date.now() - t0) / 1000).toFixed(1)} с`);
for (const n of notes) console.log('  заметка: ' + n);
if (failures.length) {
  console.log(`\n✗ screens-solve.extra: ${failures.length} ошибок`);
  for (const f of failures.slice(0, 60)) console.log('  - ' + f);
  process.exit(1);
}
console.log('✓ screens-solve.extra: всё в порядке');
