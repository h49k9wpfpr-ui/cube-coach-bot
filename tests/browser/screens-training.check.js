// Проверка экранов тренировки в настоящем headless Chrome (без зависимостей):
//   /practice/:stage — тренировка этапа, /play — виртуальный кубик, /timer — таймер.
//   node tests/browser/screens-training.check.js
// Порт 8805. Telegram имитируется офлайн (scripts/fake-telegram.js), есть прогон «обычный
// браузер». Скриншоты — .tmp/screens-training-*.png. Код выхода 1 при любой ошибке.
//
// Сначала в Node проверяется логика подсказок (_training-hints.js) на всех этапах: обычный
// кубик, перевёрнутый, середина формулы, сломанный прежний этап — план всегда доводит этап.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import {
  SOLVED, applyMove, applyMoves, invertMoves, isSolved, mulberry32, splitMove,
} from '../../webapp/js/cube/model.js';
import { practiceState, stageDone } from '../../webapp/js/cube/solver-beginner.js';
import {
  PRACTICE_STAGES, planStage, planMoves, statesAlong, cornersOrientSteps,
} from '../../webapp/js/screens/_training-hints.js';
import { summary, formatMs, formatResult } from '../../webapp/js/screens/_training-stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8805;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const APP = `${ORIGIN}/index.html`;
let loads = 0;
/** Уникальный адрес: иначе переход на тот же index.html#… не перезагружает страницу. */
const appUrl = (hash) => `${APP}?load=${++loads}${hash}`;
const MINE = /_training-|screens\/(practice|play|timer)\.js/;

const failures = [];
const notes = [];
const dialogs = []; // окна confirm/alert браузера (вне Telegram) — закрываем сами, «ОК»
let checks = 0;
const TRACE = Boolean(process.env.TRACE);
const t0 = Date.now();
function check(cond, msg) {
  checks += 1;
  if (TRACE) console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}] ${cond ? 'ok' : 'FAIL'} ${msg.slice(0, 100)}`);
  if (!cond) {
    failures.push(msg);
    console.log('  ✗ ' + msg);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 1. Логика подсказок в Node

function nodeHintChecks() {
  console.log('▶ Подсказки этапа (Node)');
  const rng = mulberry32(20261215);
  let plans = 0;
  for (let round = 0; round < 4; round++) {
    for (const st of PRACTICE_STAGES) {
      const p = practiceState(st.id, rng);
      const ends = (from, res) => res.kind !== 'error' && stageDone(applyMoves(from, planMoves(res.steps)), st.id);
      const base = planStage(p.state, st.id);
      check(base.kind === 'stage' && ends(p.state, base), `${st.id}: обычный план доводит этап`);
      const rotated = applyMove(p.state, 'x');
      const rot = planStage(rotated, st.id, { history: { states: [p.state, rotated], moves: ['x'] } });
      check(rot.kind === 'rotated' && rot.steps[0].stage === 'orient' && ends(rotated, rot), `${st.id}: перевёрнутый кубик — сначала «как держать» (${rot.kind})`);
      const all = planMoves(base.steps);
      for (let k = 1; k < Math.min(all.length, 10); k++) {
        const states = statesAlong(p.state, all.slice(0, k));
        const cur = states[states.length - 1];
        const res = planStage(cur, st.id, { history: { states, moves: all.slice(0, k) }, known: [{ start: p.state, steps: base.steps }] });
        check(res.kind === 'done' || ends(cur, res), `${st.id}: середина плана k=${k} (${res.kind})`);
        if (res.kind !== 'done') check(['stage', 'continue'].includes(res.kind), `${st.id}: середина плана k=${k} — продолжение, а не ремонт (${res.kind})`);
        plans += 1;
      }
      const broken = ['D', "R'"];
      const bStates = statesAlong(p.state, broken);
      const bCur = bStates[2];
      const br = planStage(bCur, st.id, { history: { states: bStates, moves: broken } });
      check(ends(bCur, br), `${st.id}: сломанный кубик — план всё равно доводит этап (${br.kind})`);
      if (st.id !== 'daisy' && br.kind === 'repair') check(br.undo >= 1 && br.undo <= 2, `${st.id}: предлагаем отменить сломавшие ходы (undo=${br.undo})`);
      const noHist = planStage(bCur, st.id);
      check(ends(bCur, noHist), `${st.id}: без истории — solveBeginner доводит этап (${noHist.kind})`);
      plans += 4;
    }
  }
  // Разворот жёлтых углов: человек крутит R' D' R D по-своему, низ разобран.
  for (let round = 0; round < 12; round++) {
    const p = practiceState('yellowCornersOrient', rng);
    check(Boolean(cornersOrientSteps(p.state)), 'разворот углов: метод работает с начала этапа');
    for (const pre of [['U'], ["U'"], ['U2'], []]) {
      const moves = [...pre, "R'", "D'", 'R', 'D', "R'", "D'", 'R', 'D', "R'", "D'"];
      const states = statesAlong(p.state, moves);
      const cur = states[states.length - 1];
      const res = planStage(cur, 'yellowCornersOrient', { history: { states, moves } });
      check(['corners', 'continue'].includes(res.kind) && isSolved(applyMoves(cur, planMoves(res.steps))), `разворот углов посреди формулы: ${res.kind}`);
      plans += 1;
    }
  }
  console.log(`  планов проверено: ${plans}`);
}

// ---------------------------------------------------------------------------
// 2. Помощники страницы

async function stateOf(page, scope = '.screen') {
  return page.eval(`(() => {
    const root = document.querySelector(${JSON.stringify(scope)});
    if (!root) return null;
    let s = '';
    for (let i = 0; i < 54; i++) {
      const st = root.querySelector('.c3d-face[data-i="' + i + '"] .c3d-sticker');
      s += st ? (st.dataset.c || '?') : '?';
    }
    return s;
  })()`);
}

async function waitState(page, expected, label, timeout = 15000, scope = '.screen') {
  try {
    await page.waitFor(`(() => {
      const root = document.querySelector(${JSON.stringify(scope)});
      if (!root || root.querySelector('.c3d-busy')) return false;
      let s = '';
      for (let i = 0; i < 54; i++) {
        const st = root.querySelector('.c3d-face[data-i="' + i + '"] .c3d-sticker');
        s += st ? st.dataset.c : '?';
      }
      return s === ${JSON.stringify(expected)};
    })()`, timeout);
    return true;
  } catch {
    const got = await stateOf(page, scope);
    check(false, `${label}: кубик на экране не совпал с моделью (${got})`);
    return false;
  }
}

/** Нажатия по панели ходов: R2 → R R, y2 → y y. */
function padPresses(moves) {
  const out = [];
  for (const m of moves) {
    const { base, suffix } = splitMove(m);
    if (suffix === '2') out.push(base, base);
    else out.push(m);
  }
  return out;
}

async function pressPad(page, moves) {
  await page.eval(`(() => {
    for (const m of ${JSON.stringify(moves)}) {
      const b = document.querySelector('.trn-pad button[aria-label="Ход ' + m + '"]');
      if (!b) throw new Error('нет кнопки ' + m);
      b.click();
    }
  })()`);
}

/** Нажать кнопку настоящей мышью в её центр; проверяем, что там не лежит что-то другое. */
async function press(page, sel) {
  if (TRACE) console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}] press ${sel}`);
  for (let attempt = 0; attempt < 4; attempt++) {
    // Координаты — когда кнопка перестала двигаться (экран мог начать плавную прокрутку:
    // снятые сразу координаты к нажатию указывали бы на соседнюю кнопку).
    const p = await page.steadyPoint(sel);
    if (!p) throw new Error(`Кнопка ${sel}: нет`);
    if (!p.w || !p.h) throw new Error(`Кнопка ${sel}: не виден`);
    const r = { x: p.x, y: p.y, ok: p.hit, hit: p.over };
    if (r.ok) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
      }
      await sleep(60);
      return;
    }
    if (attempt === 3) throw new Error(`Кнопку ${sel} закрывает «${r.hit}»`);
    await sleep(250);
  }
}

async function text(page, sel) {
  return page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.textContent.trim() : null; })()`);
}
async function exists(page, sel) {
  return page.eval(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
}
async function visible(page, sel) {
  return page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })()`);
}
async function center(page, sel) {
  return page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
    e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
const trace = (m) => { if (TRACE) console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}] ${m}`); };
// Как человек: касаемся, когда закрытый лист уже ушёл (уходя, он ещё ловит касания).
const sheetGone = (page) => page.waitFor("!document.querySelector('.sheet-closing')", 1000).catch(() => {});
async function touchDown(page, sel) {
  trace('touchDown ' + sel);
  await sheetGone(page);
  const c = await center(page, sel);
  if (!c) throw new Error('нет элемента ' + sel);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
  return c;
}
async function touchUp(page) {
  trace('touchUp');
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function touchTap(page, sel) {
  await touchDown(page, sel);
  await sleep(40);
  await touchUp(page);
  await sleep(60);
}
async function touchAt(page, x, y) {
  trace(`touchAt ${x},${y}`);
  await sheetGone(page);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(30);
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(60);
}
async function key(page, type, code, keyName, vk) {
  await page.send('Input.dispatchKeyEvent', { type, code, key: keyName, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
async function tg(page, expr) {
  return page.eval(`window.__tg ? (${expr}) : null`);
}
async function ls(page, k) {
  return page.eval(`(() => { const r = localStorage.getItem('cubecoach.' + ${JSON.stringify(k)}); return r ? JSON.parse(r).v : null; })()`);
}
async function noOverflow(page, label) {
  const o = await page.eval(`(() => {
    const W = document.documentElement.clientWidth;
    const bad = [];
    for (const e of document.querySelectorAll('.screen *, .sheet *, .tmr-full *')) {
      if (e.closest('.c3d, .ply-history, .player-strip')) continue;
      const r = e.getBoundingClientRect();
      if (r.width && (r.right > W + 1 || r.left < -1)) bad.push((e.className && e.className.baseVal === undefined ? e.className : e.tagName) + ' ' + Math.round(r.left) + '…' + Math.round(r.right));
    }
    return { W, sw: document.documentElement.scrollWidth, bad: bad.slice(0, 5) };
  })()`);
  check(o.sw <= o.W + 1 && o.bad.length === 0, `${label}: ничего не вылезает за ширину ${o.W}px (${o.sw}; ${o.bad.join('; ')})`);
}
async function smallTargets(page, label) {
  const bad = await page.eval(`(() => {
    const out = [];
    for (const e of document.querySelectorAll('.screen button, .screen [role="button"], .sheet button, .tmr-full button')) {
      if (e.closest('.c3d, .net') || e.hidden || e.offsetParent === null || e.tabIndex < 0) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) out.push((e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 24) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
    }
    return out;
  })()`);
  check(bad.length === 0, `${label}: кнопки не меньше 44 px (${bad.join(', ')})`);
}
async function iconLabels(page, label) {
  const bad = await page.eval(`(() => [...document.querySelectorAll('.screen button, .topbar-actions button, .sheet button')]
    .filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).map((b) => b.outerHTML.slice(0, 60)))()`);
  check(bad.length === 0, `${label}: у кнопок-иконок есть подписи (${bad.join(', ')})`);
}
async function noEnglish(page, label) {
  const words = await page.eval(`(() => {
    const t = [...document.querySelectorAll('.screen, .sheet, .tmr-full, .topbar-title')].map((e) => e.innerText).join(' ');
    return (t.match(/[A-Za-z]{3,}/g) || []).filter((w) => !['DNF', 'WCA'].includes(w));
  })()`);
  check(words.length === 0, `${label}: в интерфейсе нет английских слов (${[...new Set(words)].slice(0, 8).join(', ')})`);
}

async function installProbes(page) {
  await page.eval(`(() => {
    if (window.__probe) return;
    const lists = new Map();
    const keyOf = (type, opts) => type + '|' + (opts === true || (opts && opts.capture) ? 'c' : 'b');
    const add = EventTarget.prototype.addEventListener;
    const rem = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      if (this === document || this === window) {
        const k = (this === document ? 'doc:' : 'win:') + keyOf(type, opts);
        if (!lists.has(k)) lists.set(k, new Set());
        lists.get(k).add(fn);
      }
      return add.call(this, type, fn, opts);
    };
    EventTarget.prototype.removeEventListener = function (type, fn, opts) {
      if (this === document || this === window) {
        const k = (this === document ? 'doc:' : 'win:') + keyOf(type, opts);
        if (lists.has(k)) lists.get(k).delete(fn);
      }
      return rem.call(this, type, fn, opts);
    };
    const intervals = new Set();
    const si = window.setInterval;
    const ci = window.clearInterval;
    window.setInterval = function (...a) { const id = si.apply(this, a); intervals.add(id); return id; };
    window.clearInterval = function (id) { intervals.delete(id); return ci.call(this, id); };
    let rafCalls = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = function (fn) { rafCalls += 1; return raf.call(this, fn); };
    const wl = { req: 0, rel: 0, active: 0 };
    try {
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
        request: async () => {
          wl.req += 1; wl.active += 1;
          const t = new EventTarget();
          let released = false;
          t.release = async () => { if (!released) { released = true; wl.rel += 1; wl.active -= 1; t.dispatchEvent(new Event('release')); } };
          return t;
        },
      } });
    } catch (e) { /* ignore */ }
    let shift = 0;
    const pn = performance.now.bind(performance);
    performance.now = () => pn() + shift;
    window.__probe = {
      listeners: () => [...lists.values()].reduce((n, s) => n + s.size, 0),
      byKey: () => Object.fromEntries([...lists].map(([k, s]) => [k, s.size]).filter(([, n]) => n)),
      intervals: () => intervals.size,
      raf: () => rafCalls,
      wl,
      shift: (ms) => { shift += ms; },
    };
  })()`);
}

async function openApp(page, hash, { width = 390, height = 844, settings = null, storage = null, clear = true } = {}) {
  // Сначала — простой файл того же сайта: чистим хранилище, пока приложение не запущено.
  await page.open(`${ORIGIN}/css/app.css?load=${++loads}`, { width, height, mobile: true });
  if (clear) await page.eval('localStorage.clear()');
  await page.eval(`(() => {
    const now = Date.now();
    localStorage.setItem('cubecoach.settings', JSON.stringify({ v: Object.assign({ speed: 3 }, ${JSON.stringify(settings || {})}), t: now }));
    for (const [k, v] of Object.entries(${JSON.stringify(storage || {})})) localStorage.setItem('cubecoach.' + k, JSON.stringify({ v, t: now }));
  })()`);
  await page.open(appUrl(hash), { width, height, mobile: true });
  await page.waitFor('document.querySelector(".trn-screen, .trn-empty")');
  await installProbes(page);
  await sleep(250);
}

async function go(page, hash) {
  await page.eval(`location.hash = ${JSON.stringify(hash)}`);
  await sleep(150);
}

async function shot(page, name, full = false) {
  await page.screenshot(path.join(TMP, `screens-training-${name}.png`), { fullPage: full });
}

/** Ошибки в чужих экранах (урок, помощник) не наши — переносим в заметки. */
function waiveForeign(page, from, label) {
  const extra = page.errors.splice(from);
  for (const e of extra) {
    if (MINE.test(e)) page.errors.push(e);
    else notes.push(`${label}: ошибка не в экранах тренировки — ${String(e).slice(0, 160)}`);
  }
}

// ---------------------------------------------------------------------------
// 3. Тренировка этапа

async function practiceChecks(page) {
  console.log('▶ /practice/:stage');
  await openApp(page, '#/practice/corners');
  check(await text(page, '#topbar-title') === 'Тренировка: Белые углы', 'заголовок «Тренировка: Белые углы»');
  check((await text(page, '.prc-goal')).includes('Поставьте четыре белых угла'), 'карточка цели с целью этапа');
  check((await text(page, '.prc-goal')).includes("R U R' U'"), 'напоминание о пиф-пафе');
  check(await page.eval('document.querySelectorAll(".trn-pad button").length') === 18, 'панель ходов: 18 кнопок (грани и повороты)');
  check(await tg(page, 'window.__tg.backButton.visible') === true, 'кнопка «Назад» Telegram видна');
  const s0 = await stateOf(page);
  check(stageDone(s0, 'cross') && !stageDone(s0, 'corners') && s0[4] === 'y', 'задача: крест готов, углы — нет, жёлтый сверху');
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', 'счётчик ходов 0');
  check(await page.eval('document.querySelector("[data-act=undo]").disabled'), '«Отменить» неактивна в начале');

  // Один ход и отмена
  const hBefore = await tg(page, 'window.__tg.count("haptic.impact")');
  await press(page, '.trn-pad button[aria-label="Ход R"]');
  check(await text(page, '[data-role="count"]') === 'Ходов: 1', 'после хода счётчик 1');
  check(await tg(page, 'window.__tg.count("haptic.impact")') > hBefore, 'вибрация при нажатии хода');
  await waitState(page, applyMove(s0, 'R'), 'ход R');
  await press(page, '[data-act="undo"]');
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', 'после отмены счётчик 0');
  await waitState(page, s0, 'отмена R');

  // Быстрые нажатия подряд — кубик не рассинхронизируется
  const burst = ['R', 'U', "R'", "U'", 'F', 'D', "L'", 'B', 'y', "x'"];
  await pressPad(page, burst);
  check(await text(page, '[data-role="count"]') === 'Ходов: 8', 'быстрые нажатия: 8 ходов гранями (повороты не считаются)');
  await waitState(page, applyMoves(s0, burst), 'быстрые нажатия');
  for (let i = 0; i < 4; i++) await page.eval('document.querySelector("[data-act=undo]").click()');
  await waitState(page, applyMoves(s0, burst.slice(0, 6)), 'четыре отмены подряд');
  await press(page, '[data-act="reset"]');
  await waitState(page, s0, '«Сначала»');
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', '«Сначала» обнуляет счётчик');

  // Лестница подсказок
  await press(page, '[data-act="hint"]');
  check(await exists(page, '[data-state="hint-1"]'), 'подсказка 1: цель шага');
  check(Boolean(await text(page, '[data-role="step-title"]')), 'подсказка 1: заголовок шага');
  check(!(await exists(page, '[data-role="hint-moves"]')), 'подсказка 1: ходы ещё скрыты');
  await press(page, '[data-act="hint-moves"]');
  check(await exists(page, '[data-state="hint-2"] [data-role="hint-moves"] .move'), 'подсказка 2: ходы фишками');
  check(await exists(page, '.c3d-overlay.c3d-show'), 'подсказка 2: стрелка следующего хода на кубике');
  const chips = await page.eval('[...document.querySelectorAll("[data-role=hint-moves] .move")].map((e) => e.textContent)');
  // Идём по подсказке руками: фишки отмечаются
  const firstPresses = padPresses(chips.slice(0, 2));
  await pressPad(page, firstPresses);
  if (chips.length > 2) {
    check(await page.eval('document.querySelectorAll("[data-role=hint-moves] .move.done").length') === 2,
      `ходы по подсказке отмечаются (${chips.slice(0, 2).join(' ')})`);
    check(await exists(page, '.c3d-overlay.c3d-show'), 'стрелка показывает следующий ход подсказки');
  } else {
    check(await exists(page, '[data-state="hint-1"] [data-role="step-done"]') || await exists(page, '[data-state="success"]'),
      'шаг подсказки сделан — «Шаг сделан 👍» и цель следующего шага');
  }
  await waitState(page, applyMoves(s0, firstPresses), 'ходы по подсказке');
  // Ход не по подсказке (ломает крест) — подсказка не пропадает, а пересчитывается
  if (await exists(page, '[data-state="hint-2"]')) {
    const next = chips[2] || 'U';
    const wrong = ['D', "D'", 'B', "B'"].find((m) => splitMove(m).base !== splitMove(next).base);
    await pressPad(page, [wrong]);
    check(await exists(page, '[data-state="hint-2"] [data-role="hint-moves"] .move'), 'ход мимо подсказки — подсказка с ходами осталась, пересчитана');
    const k = await page.eval('document.querySelector(".prc-hint[data-kind]").dataset.kind');
    check(['repair', 'continue', 'stage'].includes(k), `пересчитанная подсказка понятного вида (${k})`);
    check(await exists(page, '.c3d-overlay.c3d-show'), 'стрелка показывает ход новой подсказки');
    await page.eval('document.querySelector("[data-act=undo]").click()');
    check(await exists(page, '[data-state="hint-2"]'), 'отмена хода — подсказка остаётся');
  }
  await press(page, '[data-act="reset"]');
  await waitState(page, s0, '«Сначала» после подсказок');

  // «Показать на кубике»
  await press(page, '[data-act="hint"]');
  await press(page, '[data-act="hint-moves"]');
  const stepMoves = await page.eval('[...document.querySelectorAll("[data-role=hint-moves] .move")].map((e) => e.textContent)');
  await press(page, '[data-act="hint-play"]');
  check(await exists(page, '[data-state="playing"]'), 'показ шага: идёт проигрывание');
  check(await page.eval('document.querySelector(".trn-pad button").disabled'), 'во время показа панель ходов выключена');
  await page.waitFor('!document.querySelector("[data-state=playing]")', 20000);
  await waitState(page, applyMoves(s0, stepMoves), 'показ шага на кубике');
  check(await exists(page, '[data-state="hint-1"] [data-role="step-done"]') || await exists(page, '[data-state="success"]'),
    'после показа шага — «Шаг показан 👍» и цель следующего (ходы — по кнопке)');
  check(await text(page, '[data-role="count"]') === `Ходов: ${stepMoves.filter((m) => !/^[xyz]/.test(m)).length}`, 'ходы показа учтены в счётчике');

  // «Показать решение» → этап выполнен по показу: в тренировки не засчитывается.
  const progress0 = (await ls(page, 'progress'))?.practice?.corners || 0;
  const notifyOk = () => tg(page, 'window.__tg.calls.filter((c) => c[0] === "haptic.notify" && c[1] === "success").length');
  const notify0 = await notifyOk();
  await press(page, '[data-act="solution"]');
  check(await exists(page, '[data-state="playing"]'), '«Показать решение»: проигрывание');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  check(await page.eval('document.querySelector("[data-state=success]").dataset.how') === 'shown'
    && (await text(page, '[data-state="success"]')).includes('по показу'), 'после «Показать решение» — «выполнен по показу»');
  check(stageDone(await stateOf(page), 'corners'), 'после решения этап «Белые углы» выполнен на кубике');
  check(((await ls(page, 'progress'))?.practice?.corners || 0) === progress0, 'показанное решение в тренировки не засчитано');
  check(await exists(page, '[data-act="again"]') && await exists(page, '[data-act="next"]') && await exists(page, '[data-act="lesson-success"]'), 'кнопки «Ещё задачу», «Следующий этап», «Урок по этапу»');
  check(await page.eval('document.querySelector("[data-act=lesson]").hidden'), 'после успеха нижняя кнопка урока спрятана (урок есть в карточке)');
  await smallTargets(page, 'тренировка: успех');

  // Та же задача «Сначала» и руками по подсказкам → «Получилось! 🎉», засчитано.
  const byHand = async () => {
    for (let guard = 0; guard < 40 && !(await exists(page, '[data-state="success"]')); guard++) {
      if (await exists(page, '[data-role="hint-moves"]')) {
        const left = await page.eval('[...document.querySelectorAll("[data-role=hint-moves] .move:not(.done)")].map((e) => e.textContent)');
        const half = await exists(page, '[data-role="half"]');
        await pressPad(page, padPresses(left).slice(half ? 1 : 0));
        await page.waitFor('!document.querySelector(".screen .c3d-busy")', 15000).catch(() => {});
        await sleep(150);
      } else if (await exists(page, '[data-act="hint-moves"]')) await press(page, '[data-act="hint-moves"]');
      else if (await exists(page, '[data-act="hint"]')) await press(page, '[data-act="hint"]');
      else await sleep(200);
    }
    await page.waitFor('document.querySelector("[data-state=success]")', 15000).catch(() => {});
  };
  await press(page, '[data-act="reset"]');
  await byHand();
  check((await text(page, '[data-state="success"]') || '').includes('Получилось! 🎉'), 'руками по подсказкам — баннер «Получилось! 🎉»');
  check(await notifyOk() > notify0, 'вибрация «успех»');
  check(((await ls(page, 'progress'))?.practice?.corners || 0) === progress0 + 1, 'countPractice: тренировка засчитана');
  await shot(page, 'practice-success-390', true);

  // Тот же этап «Сначала» и снова руками — второй раз не засчитывается
  await press(page, '[data-act="reset"]');
  await byHand();
  check(((await ls(page, 'progress'))?.practice?.corners || 0) === progress0 + 1, 'одна задача засчитывается один раз');
  // Новая задача — засчитывается снова
  await press(page, '[data-act="again"]');
  check(!(await exists(page, '[data-state="success"]')) && await text(page, '[data-role="count"]') === 'Ходов: 0', '«Ещё задачу»: новая задача с нуля');
  const s1 = await stateOf(page);
  check(s1 !== s0 && !stageDone(s1, 'corners'), 'новая задача — другой кубик, этап не выполнен');

  // Перевёрнутый кубик
  await pressPad(page, ['x']);
  await press(page, '[data-act="hint"]');
  check(await page.eval('document.querySelector("[data-kind=rotated]") !== null'), 'перевернули кубик — подсказка про хват');
  check((await text(page, '[data-state="hint-1"]')).includes('перевёрнут'), 'дружелюбное объяснение про переворот');
  check(await text(page, '[data-role="step-title"]') === 'Возьмите кубик правильно', 'первый шаг — «Возьмите кубик правильно»');
  await press(page, '[data-act="hint-hide"]');
  check(await exists(page, '[data-act="hint"]'), '«Скрыть подсказку»');
  await press(page, '[data-act="reset"]');

  // Сломали крест — ремонт с предложением отменить ход
  await pressPad(page, ['D']);
  await press(page, '[data-act="hint"]');
  const kind = await page.eval('document.querySelector(".prc-hint[data-kind]").dataset.kind');
  check(['repair', 'continue'].includes(kind), `сломанный крест: подсказка-ремонт (${kind})`);
  check(Boolean(await text(page, '[data-role="step-title"]')), 'сломанный крест: есть следующий шаг');
  if (await exists(page, '[data-act="undo-k"]')) {
    check((await text(page, '[data-act="undo-k"]')) === 'Отменить последний ход', 'кнопка «Отменить последний ход»');
    await press(page, '[data-act="undo-k"]');
    await waitState(page, s1, 'отмена по подсказке');
    check(await text(page, '[data-role="count"]') === 'Ходов: 0', 'после отмены по подсказке счётчик 0');
  }
  await shot(page, 'practice-hint-390');

  // Клавиатура
  await key(page, 'keyDown', 'KeyR', 'r', 82);
  await key(page, 'keyUp', 'KeyR', 'r', 82);
  check(await text(page, '[data-role="count"]') === 'Ходов: 1', 'клавиша R — ход');
  await key(page, 'keyDown', 'Backspace', 'Backspace', 8);
  await key(page, 'keyUp', 'Backspace', 'Backspace', 8);
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', 'Backspace — отмена');

  // Лист нотации
  await press(page, '[data-act="notation"]');
  check(await exists(page, '.sheet .trn-notation') && await page.eval('document.querySelectorAll(".sheet .trn-notation .list-item").length') >= 12, 'лист «Как читать ходы» с ходами панели');
  await smallTargets(page, 'лист нотации');
  await press(page, '.sheet .btn-primary');
  check(!(await exists(page, '.sheet-backdrop')), 'лист закрывается');

  // Урок и возврат: задача сохраняется
  await pressPad(page, ['U']);
  await waitState(page, applyMove(s1, 'U'), 'ход перед уроком');
  let e0 = page.errors.length;
  await press(page, '[data-act="lesson"]');
  await sleep(300);
  check((await page.eval('location.hash')) === '#/learn/corners', 'кнопка урока ведёт в #/learn/corners');
  await tg(page, 'window.__tg.pressBack()');
  await page.waitFor('location.hash === "#/practice/corners" && document.querySelector(".prc")');
  waiveForeign(page, e0, 'урок');
  await waitState(page, applyMove(s1, 'U'), 'возврат из урока: та же задача');
  check(await text(page, '[data-role="count"]') === 'Ходов: 1', 'возврат из урока: счётчик сохранён');

  // Следующий этап
  await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  await press(page, '[data-act="next"]');
  await page.waitFor('location.hash === "#/practice/middle" && document.querySelector(".prc[data-stage=middle]")');
  check(await text(page, '#topbar-title') === 'Тренировка: Второй слой', '«Следующий этап» → второй слой');
  check((await text(page, '.prc-goal')).includes("U R U' R' U' F' U F"), 'второй слой: напоминание об обоих алгоритмах');

  // Все этапы: задача правильная, решение доводит до успеха
  for (const st of PRACTICE_STAGES) {
    await go(page, `#/practice/${st.id}`);
    await page.waitFor(`document.querySelector(".prc[data-stage=${st.id}]")`);
    const s = await stateOf(page);
    const order = PRACTICE_STAGES.findIndex((x) => x.id === st.id);
    check(!stageDone(s, st.id) && (order === 0 || stageDone(s, PRACTICE_STAGES[order - 1].id)) && s[4] === 'y',
      `${st.id}: прежние этапы готовы, этот — нет, жёлтый сверху`);
    await press(page, '[data-act="solution"]');
    await page.waitFor('document.querySelector("[data-state=success]")', 60000);
    check(stageDone(await stateOf(page), st.id), `${st.id}: «Показать решение» выполняет этап`);
  }
  // Последний этап → «Собрать целиком»
  check(await exists(page, '[data-act="play"]') && !(await exists(page, '[data-act="next"]')), 'последний этап: «Собрать целиком» вместо «Следующий этап»');
  check(isSolved(await stateOf(page)), 'последний этап: кубик собран');
  await press(page, '[data-act="play"]');
  await page.waitFor('location.hash === "#/play" && document.querySelector(".ply")');
  check(true, '«Собрать целиком» → /play');

  // Неизвестный этап и «orient»
  for (const id of ['orient', 'nonsense']) {
    await go(page, `#/practice/${id}`);
    await page.waitFor('document.querySelector("[data-state=not-found]")');
    check((await text(page, '[data-state="not-found"]')).length > 20, `/practice/${id}: понятное сообщение`);
    await shot(page, `practice-${id}-390`);
  }
  e0 = page.errors.length;
  await press(page, '[data-act="to-train"]');
  await page.waitFor('location.hash === "#/train"');
  waiveForeign(page, e0, 'список этапов');
  check(true, '«К списку этапов» → /train');
}

// ---------------------------------------------------------------------------
// 4. Виртуальный кубик

async function playChecks(page) {
  console.log('▶ /play');
  await openApp(page, '#/play');
  check(await text(page, '#topbar-title') === 'Виртуальный кубик', 'заголовок «Виртуальный кубик»');
  check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'solved', 'в начале кубик собран');
  check(await page.eval('document.querySelector("[data-act=help]").disabled'), '«Помочь собрать» выключена, пока кубик собран');
  check(await page.eval('document.querySelector("[data-act=scramble]").classList.contains("btn-primary")'), 'главная кнопка — «Перемешать»');
  check(await exists(page, '.ply-history-empty'), 'пустая история с подсказкой');
  await press(page, '.trn-pad button[aria-label="Ход F"]');
  check(await text(page, '[data-role="count"]') === 'Ходов: 1', 'ход: счётчик 1');
  check(await page.eval('document.querySelectorAll("[data-role=history] .move").length') === 1, 'ход в истории');
  check(await page.eval('!document.querySelector("[data-act=help]").disabled && document.querySelector("[data-act=help]").classList.contains("btn-primary")'), 'после хода главная — «Помочь собрать»');
  await press(page, '[data-act="undo"]');
  await waitState(page, SOLVED, 'отмена F');
  check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'solved', 'после отмены — собран');

  // Перемешать
  await press(page, '[data-act="scramble"]');
  check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'scrambling', 'перемешивание: статус');
  check(await page.eval('[...document.querySelectorAll(".trn-pad button")].every((b) => b.disabled) && document.querySelector("[data-act=help]").disabled'), 'во время перемешивания ввод выключен');
  await pressPad(page, ['R']).catch(() => {});
  await page.waitFor('document.querySelector("[data-status]").dataset.status !== "scrambling"', 20000);
  const line = await text(page, '[data-role="scramble-line"]');
  const scramble = line.replace('Перемешано по формуле: ', '').split(' ');
  check(scramble.length === 20, 'формула перемешивания из 20 ходов');
  const mixed = applyMoves(SOLVED, scramble);
  await waitState(page, mixed, 'перемешивание');
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', 'после перемешивания счётчик 0 (нажатие во время перемешивания не прошло)');
  await shot(page, 'play-scrambled-390');

  // Быстрые нажатия
  const burst = ['U', 'R', 'R', "F'", 'L', "D'", 'z'];
  await pressPad(page, burst);
  await waitState(page, applyMoves(mixed, burst), 'быстрые нажатия');
  check(await page.eval('document.querySelectorAll("[data-role=history] .move").length') === burst.length, 'история ходов');

  // «Помочь собрать» → помощник, затем назад
  const before = await stateOf(page);
  let e0 = page.errors.length;
  await press(page, '[data-act="help"]');
  await sleep(300);
  check((await page.eval('location.hash')).startsWith('#/solve?mode=learn'), '«Помочь собрать» → /solve?mode=learn');
  await tg(page, 'window.__tg.pressBack()');
  await page.waitFor('location.hash === "#/play" && document.querySelector(".ply")');
  waiveForeign(page, e0, 'помощник');
  await waitState(page, before, 'возврат из помощника: тот же кубик');

  // Перезагрузка: положение сохраняется на устройстве
  await page.open(appUrl('#/play'), { width: 390, height: 844, mobile: true });
  await page.waitFor('document.querySelector(".ply")');
  await installProbes(page);
  await waitState(page, before, 'после перезагрузки: тот же кубик');

  // Собрать самому: обратные ходы
  const solves0 = (await ls(page, 'progress'))?.solves || 0;
  const back = padPresses(invertMoves([...scramble, ...burst]));
  await pressPad(page, back);
  await waitState(page, SOLVED, 'сборка обратными ходами', 30000);
  await page.waitFor('document.querySelector("[data-state=solved]")', 5000).catch(() => {});
  check((await text(page, '[data-state="solved"]') || '').includes('Собрано! 🎉'), 'собрал сам — «Собрано! 🎉»');
  check(((await ls(page, 'progress'))?.solves || 0) === solves0 + 1, 'countSolve: сборка засчитана');
  check(await tg(page, 'window.__tg.calls.some((c) => c[0] === "haptic.notify" && c[1] === "success")'), 'вибрация «успех» после сборки');
  await smallTargets(page, 'виртуальный кубик: собран');
  await shot(page, 'play-solved-390', true);
  // Ещё ход и обратно — повторно не засчитывается (нужно снова перемешать)
  await pressPad(page, ['R', "R'"]);
  await waitState(page, SOLVED, 'R R\'');
  check(((await ls(page, 'progress'))?.solves || 0) === solves0 + 1, 'R R\' после сборки не считается новой сборкой');

  // «Собрать заново» с подтверждением
  await pressPad(page, ['B']);
  const conf0 = await tg(page, 'window.__tg.count("showConfirm")');
  await press(page, '[data-act="reset"]');
  await page.waitFor('document.querySelector("[data-status]").dataset.status === "solved"', 5000);
  check(await tg(page, 'window.__tg.count("showConfirm")') === conf0 + 1, '«Собрать заново» спрашивает подтверждение');
  await waitState(page, SOLVED, '«Собрать заново»');
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', '«Собрать заново»: история очищена');
  check(await page.eval('document.querySelector("[data-act=reset]").disabled'), 'на собранном кубике «Собрать заново» неактивна');

  // Клавиатура
  await key(page, 'keyDown', 'KeyU', 'U', 85);
  await key(page, 'keyUp', 'KeyU', 'U', 85);
  await waitState(page, applyMove(SOLVED, 'U'), 'клавиша U');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyU', key: 'U', windowsVirtualKeyCode: 85, modifiers: 8 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyU', key: 'U', windowsVirtualKeyCode: 85, modifiers: 8 });
  await waitState(page, SOLVED, "Shift+U — U'");

  // История: не больше 30 фишек
  await pressPad(page, Array.from({ length: 40 }, (_, i) => ['R', 'U', "R'", "U'"][i % 4]));
  check(await page.eval('document.querySelectorAll("[data-role=history] .move").length') === 30, 'в истории последние 30 ходов');
  check(await text(page, '[data-role="count"]') === 'Ходов: 42', 'счётчик считает все ходы');
  await press(page, '[data-act="notation"]');
  check(await exists(page, '.sheet .trn-notation'), 'лист нотации на /play');
  await page.eval('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))');
  check(!(await exists(page, '.sheet-backdrop')), 'лист закрывается по Escape');
}

// ---------------------------------------------------------------------------
// 5. Таймер

async function timerChecks(page) {
  console.log('▶ /timer');
  await openApp(page, '#/timer');
  check(await text(page, '#topbar-title') === 'Таймер', 'заголовок «Таймер»');
  const scr = () => page.eval('[...document.querySelectorAll("[data-role=scramble] span")].map((e) => e.textContent)');
  const sc0 = await scr();
  check(sc0.length === 20, 'скрамбл из 20 ходов');
  check(await exists(page, '[data-empty="stats"]') && await exists(page, '[data-empty="history"]'), 'пустые статистика и история с подсказками');
  await press(page, '[data-act="new-scramble"]');
  check((await scr()).join(' ') !== sc0.join(' '), '«Новый скрамбл» меняет скрамбл');

  // Показать на кубике
  const sc1 = await scr();
  await press(page, '[data-act="show-scramble"]');
  await page.waitFor('document.querySelector(".sheet [data-role=scramble-cube] .c3d")');
  await waitState(page, applyMoves(SOLVED, sc1), 'скрамбл на кубике в листе', 5000, '.sheet');
  check(await exists(page, '.sheet [data-role=scramble-net] .net'), 'в листе — развёртка всех сторон');
  check(!(await exists(page, '.sheet .c3d-orbit')), 'кубик в листе не крутится (неинтерактивный)');
  await smallTargets(page, 'лист скрамбла');
  await shot(page, 'timer-scramble-sheet-390');
  await press(page, '.sheet [data-act="sheet-close"]');
  check(!(await exists(page, '.sheet-backdrop')) && !(await exists(page, '.c3d')), 'лист закрыт, кубик уничтожен');

  // Осмотр → удержание → старт → стоп (касаниями)
  check((await text(page, '[data-role="pad-status"]')).includes('осмотр'), 'с осмотром: «Коснитесь, чтобы начать осмотр»');
  await touchTap(page, '[data-role="pad"]');
  check(await page.eval('!document.querySelector("[data-role=full]").hidden && document.querySelector("[data-role=full]").dataset.phase === "inspect"'), 'касание — начался осмотр на весь экран');
  check(await text(page, '[data-role="full-time"]') === '15', 'осмотр: обратный отсчёт с 15');
  check(await page.eval('window.__probe.wl.active') === 1, 'Wake Lock включён на время осмотра');
  check(await tg(page, 'window.__tg.count("enableClosingConfirmation")') >= 1, 'подтверждение закрытия во время осмотра');
  await shot(page, 'timer-inspect-390');
  // Короткое удержание не стартует
  await touchDown(page, '[data-role="full"]');
  await sleep(120);
  check(await page.eval('document.querySelector("[data-role=full]").classList.contains("is-wait")'), 'удержание: красный');
  await touchUp(page);
  await sleep(60);
  check(await page.eval('document.querySelector("[data-role=full]").dataset.phase') === 'inspect', 'отпустили раньше зелёного — время не пошло');
  check((await text(page, '[data-role="full-status"]')).includes('дольше'), 'подсказка «держите дольше»');
  // Нормальное удержание
  await touchDown(page, '[data-role="full"]');
  await sleep(450);
  check(await page.eval('document.querySelector("[data-role=full]").classList.contains("is-ready")'), 'через 0,35 с — зелёный');
  await shot(page, 'timer-ready-390');
  await touchUp(page);
  await sleep(50);
  check(await page.eval('document.querySelector("[data-role=full]").dataset.phase') === 'running', 'отпустили — время пошло');
  check(await page.eval('window.__probe.intervals()') === 0, 'интервал осмотра остановлен');
  await sleep(1100);
  check(/^1\.\d\d$/.test(await text(page, '[data-role="full-time"]')), 'время идёт');
  await shot(page, 'timer-running-390');
  await touchAt(page, 30, 700);
  await sleep(100);
  check(await page.eval('document.querySelector("[data-role=full]").hidden'), 'касание — стоп, окно закрыто после отпускания');
  let times = await ls(page, 'times');
  check(Array.isArray(times) && times.length === 1, 'сборка сохранена в «times»');
  check(times[0].ms >= 1000 && times[0].ms < 4000 && times[0].penalty === null, `время сборки правдоподобно (${times[0].ms} мс), без штрафа`);
  check(times[0].scramble === sc1.join(' '), 'со сборкой сохранён её скрамбл');
  check((await scr()).join(' ') !== sc1.join(' '), 'после сборки — следующий скрамбл');
  check(await page.eval('window.__probe.wl.active') === 0 && await page.eval('window.__probe.wl.rel') >= 1, 'Wake Lock отпущен после сборки');
  check(await tg(page, 'window.__tg.count("disableClosingConfirmation")') >= 1, 'подтверждение закрытия выключено после сборки');
  check(await text(page, '[data-role="pad-time"]') === formatResult(times[0]), 'большое время на экране');
  check(await exists(page, '[data-kind="tip"]'), 'первая сборка — ободряющая подсказка');

  // Штрафы для последней сборки
  await press(page, '[data-act="pen-plus2"]');
  times = await ls(page, 'times');
  check(times[0].penalty === '+2' && (await text(page, '[data-role="last-time"]')).endsWith('+'), 'кнопка +2');
  check(await page.eval('document.querySelector("[data-act=pen-plus2]").getAttribute("aria-pressed")') === 'true', '+2 отмечена');
  await press(page, '[data-act="pen-dnf"]');
  check((await ls(page, 'times'))[0].penalty === 'DNF' && await text(page, '[data-role="last-time"]') === 'DNF', 'кнопка DNF');
  await press(page, '[data-act="pen-ok"]');
  check((await ls(page, 'times'))[0].penalty === null, 'кнопка OK снимает штраф');
  check(await text(page, '[data-stat="count"] b') === '1', 'статистика: 1 сборка');

  // Осмотр дольше 15 с → +2 (сдвигаем часы страницы)
  await touchTap(page, '[data-role="pad"]');
  await page.eval('window.__probe.shift(8100)');
  await sleep(250);
  check(await page.eval('document.querySelector("[data-role=full]").classList.contains("is-warn")') && (await text(page, '[data-role="full-status"]')).includes('8 секунд'), 'предупреждение на 8 секундах');
  await page.eval('window.__probe.shift(4000)');
  await sleep(250);
  check(await page.eval('document.querySelector("[data-role=full]").classList.contains("is-alert")') && (await text(page, '[data-role="full-status"]')).includes('12 секунд'), 'предупреждение на 12 секундах');
  check(await tg(page, 'window.__tg.calls.filter((c) => c[0] === "haptic.notify" && c[1] === "warning").length') >= 2, 'вибрация-предупреждение на 8 и 12 с');
  await page.eval('window.__probe.shift(2400)');
  await page.waitFor('document.querySelector("[data-role=full-time]").textContent === "+2"', 3000);
  check((await text(page, '[data-role="full-status"]')).includes('Штраф +2'), 'после 15 с — «+2» и объяснение');
  await shot(page, 'timer-plus2-390');
  await touchDown(page, '[data-role="full"]');
  await sleep(450);
  await touchUp(page);
  await sleep(300);
  await touchAt(page, 200, 300);
  await sleep(100);
  times = await ls(page, 'times');
  check(times.length === 2 && times[1].penalty === '+2', 'старт после 15 с осмотра — штраф +2');

  // Осмотр дольше 17 с → DNF автоматически
  await touchTap(page, '[data-role="pad"]');
  await page.eval('window.__probe.shift(17600)');
  await sleep(300);
  times = await ls(page, 'times');
  check(times.length === 3 && times[2].penalty === 'DNF' && times[2].ms === 0, 'после 17 с — DNF автоматически');
  check(await page.eval('document.querySelector("[data-role=full]").hidden') && await exists(page, '[data-kind="warn"]'), 'DNF: окно закрыто, понятное объяснение');
  check(await page.eval('document.querySelector("[data-act=pen-ok]").disabled && !document.querySelector("[data-act=pen-dnf]").disabled'), 'у DNF без времени нельзя поставить OK/+2');
  check(await page.eval('window.__probe.wl.active') === 0 && await page.eval('window.__probe.intervals()') === 0, 'DNF: Wake Lock и интервал остановлены');
  await shot(page, 'timer-dnf-390', true);

  // Отмена осмотра кнопкой и Escape
  await touchTap(page, '[data-role="pad"]');
  await press(page, '[data-act="cancel-inspection"]');
  check(await page.eval('document.querySelector("[data-role=full]").hidden') && (await ls(page, 'times')).length === 3, '«Отменить осмотр» — без записи');
  await touchTap(page, '[data-role="pad"]');
  // Escape через CDP в headless Chrome прячет страницу (visibilityState = hidden) — шлём событие в самой странице.
  await page.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }))');
  check(await page.eval('document.querySelector("[data-role=full]").hidden'), 'Escape отменяет осмотр');
  check(await page.eval('document.visibilityState') === 'visible', 'страница видна');

  // Удалить последнюю (с подтверждением)
  const conf0 = await tg(page, 'window.__tg.count("showConfirm")');
  await press(page, '[data-act="delete-last"]');
  await page.waitFor(`(() => { const r = localStorage.getItem('cubecoach.times'); return r && JSON.parse(r).v.length === 2; })()`, 3000);
  check(await tg(page, 'window.__tg.count("showConfirm")') === conf0 + 1, 'удаление спрашивает подтверждение');

  // Без осмотра: удержание мышью, стоп клавишей
  await press(page, '[data-role="inspection-setting"] input');
  check((await ls(page, 'settings')).inspection === false, 'переключатель осмотра сохраняется в настройках');
  check((await text(page, '[data-role="pad-status"]')).startsWith('Удерживайте'), 'без осмотра: «Удерживайте…»');
  const pc = await center(page, '[data-role="pad"]');
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pc.x, y: pc.y, button: 'left', clickCount: 1 });
  await sleep(120);
  check(await page.eval('document.querySelector("[data-role=pad]").classList.contains("is-wait")'), 'удержание мышью: красный');
  await sleep(330);
  check(await page.eval('document.querySelector("[data-role=pad]").classList.contains("is-ready")'), 'удержание мышью: зелёный');
  await shot(page, 'timer-pad-ready-390');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pc.x, y: pc.y, button: 'left', clickCount: 1 });
  await sleep(500);
  check(await page.eval('document.querySelector("[data-role=full]").dataset.phase') === 'running', 'без осмотра — старт сразу');
  await key(page, 'keyDown', 'KeyA', 'a', 65);
  await key(page, 'keyUp', 'KeyA', 'a', 65);
  check(await page.eval('document.querySelector("[data-role=full]").hidden'), 'любая клавиша останавливает');
  times = await ls(page, 'times');
  check(times.length === 3 && times[2].ms >= 400 && times[2].ms < 1500, `стоп клавишей — сборка сохранена (${times[2] && times[2].ms} мс)`);

  // Пробел: удержать и отпустить
  await key(page, 'keyDown', 'Space', ' ', 32);
  await sleep(100);
  check(await page.eval('document.querySelector("[data-role=pad]").classList.contains("is-wait")'), 'пробел: красный');
  await sleep(350);
  check(await page.eval('document.querySelector("[data-role=pad]").classList.contains("is-ready")'), 'пробел: зелёный');
  await key(page, 'keyUp', 'Space', ' ', 32);
  await sleep(300);
  check(await page.eval('document.querySelector("[data-role=full]").dataset.phase') === 'running', 'отпустили пробел — время пошло');
  await key(page, 'keyDown', 'Space', ' ', 32);
  await key(page, 'keyUp', 'Space', ' ', 32);
  check((await ls(page, 'times')).length === 4 && await page.eval('document.querySelector("[data-role=full]").hidden'), 'пробел останавливает');
  await key(page, 'keyDown', 'Space', ' ', 32);
  await sleep(80);
  await key(page, 'keyUp', 'Space', ' ', 32);
  check(await page.eval('document.querySelector("[data-role=full]").hidden') && (await ls(page, 'times')).length === 4, 'короткое нажатие пробела не запускает');
  check((await text(page, '[data-role="pad-status"]')).includes('дольше'), 'подсказка «держите дольше» на таймере');

  // Статистика: подставляем 14 сборок с известными значениями
  const base = Date.now() - 100000;
  const vals = [30000, 25000, 27000, 26000, 40000, 24000, 23500, 28000, 22000, 31000, 26500, 21000, 20000, 25500];
  const injected = vals.map((ms, i) => ({ ms, scramble: "R U R' U'", at: base + i * 1000, penalty: i === 4 ? 'DNF' : i === 7 ? '+2' : null }));
  await openApp(page, '#/timer', { storage: { times: injected } });
  const s = summary(injected);
  check(await text(page, '[data-stat="best"] b') === formatMs(s.best), `лучшее: ${formatMs(s.best)}`);
  check(await text(page, '[data-stat="ao5"] b') === formatMs(s.ao5), `среднее из 5: ${formatMs(s.ao5)}`);
  check(await text(page, '[data-stat="ao12"] b') === formatMs(s.ao12), `среднее из 12: ${formatMs(s.ao12)}`);
  check(await text(page, '[data-stat="mean"] b') === formatMs(s.mean), `среднее всех: ${formatMs(s.mean)}`);
  check(await text(page, '[data-stat="count"] b') === '14', 'число сборок: 14');
  check(await text(page, '[data-stat="best-ao5"] b') === formatMs(s.bestAo5), `лучшее среднее из 5: ${formatMs(s.bestAo5)}`);
  check(await page.eval('document.querySelectorAll("[data-role=history] .list-item").length') === 14, 'история: 14 строк');
  check(await page.eval('document.querySelector("[data-role=history] .list-item").dataset.at') === String(injected[13].at), 'история: новые сверху');
  await smallTargets(page, 'таймер со статистикой');
  await iconLabels(page, 'таймер');
  await shot(page, 'timer-stats-390', true);
  // Лист сборки из истории
  await press(page, `[data-role="history"] .list-item[data-at="${injected[7].at}"]`);
  check(await text(page, '.sheet [data-role="sheet-time"]') === formatResult(injected[7]), 'лист сборки: время со штрафом');
  check((await text(page, '.sheet')).includes("R U R' U'") && (await text(page, '.sheet')).includes('Сборка №8'), 'лист сборки: номер и скрамбл');
  await smallTargets(page, 'лист сборки');
  await shot(page, 'timer-time-sheet-390');
  await press(page, '.sheet [data-act="pen-dnf"]');
  check((await ls(page, 'times')).find((x) => x.at === injected[7].at).penalty === 'DNF', 'лист: штраф DNF сохранён');
  check(await text(page, '.sheet [data-role="sheet-time"]') === 'DNF', 'лист обновился');
  await press(page, '.sheet [data-act="sheet-delete"]');
  await page.waitFor('!document.querySelector(".sheet-backdrop")', 3000);
  check((await ls(page, 'times')).length === 13 && await page.eval('document.querySelectorAll("[data-role=history] .list-item").length') === 13, 'лист: удаление');
  // Рекорд
  await press(page, '[data-role="inspection-setting"] input');
  await touchDown(page, '[data-role="pad"]');
  await sleep(450);
  await touchUp(page);
  await sleep(200);
  await touchAt(page, 100, 400);
  await sleep(100);
  check(await exists(page, '[data-badge="record"]'), 'новый рекорд — значок «Новый рекорд!»');
  // Длинная история
  const many = Array.from({ length: 80 }, (_, i) => ({ ms: 20000 + i * 37, scramble: 'R', at: base + i, penalty: null }));
  await openApp(page, '#/timer', { storage: { times: many } });
  check(await page.eval('document.querySelectorAll("[data-role=history] .list-item").length') === 50, 'в истории последние 50');
  check((await text(page, '[data-role="history"]')).includes('Показаны последние 50 из 80'), 'подпись «последние 50 из 80»');

  // Уход с экрана посреди осмотра
  await press(page, '[data-act="help"]');
  check(await exists(page, '.sheet'), 'лист «Как пользоваться таймером»');
  await press(page, '.sheet .btn-primary');
  await touchTap(page, '[data-role="pad"]');
  check(await page.eval('document.documentElement.classList.contains("tmr-focus")'), 'во время осмотра прокрутка страницы заблокирована');
  await tg(page, 'window.__tg.pressBack()');
  await sleep(300);
  check(!(await page.eval('document.documentElement.classList.contains("tmr-focus")')), 'ушли во время осмотра — блокировка снята');
  check(await page.eval('window.__probe.intervals()') === 0 && await page.eval('window.__probe.wl.active') === 0, 'ушли во время осмотра — интервал и Wake Lock остановлены');
}

// ---------------------------------------------------------------------------
// 6. Уходы и возвраты: нет ошибок и утечек

async function leakChecks(page) {
  console.log('▶ Переходы туда-обратно');
  await openApp(page, '#/timer');
  // Слушатели первого экрана добавлены до установки счётчиков — пересоздаём экран.
  await go(page, '#/play');
  await page.waitFor('document.querySelector(".ply")');
  await go(page, '#/timer');
  await page.waitFor('document.querySelector(".tmr")');
  await sleep(300);
  const e0 = page.errors.length;
  const base = await page.eval('window.__probe.listeners()');
  const baseKeys = await page.eval('window.__probe.byKey()');
  for (let round = 0; round < 5; round++) {
    await go(page, '#/practice/middle');
    await page.waitFor('document.querySelector(".prc[data-stage=middle]")');
    await pressPad(page, ['R', 'U']);
    if (round % 2 === 0) await press(page, '[data-act="hint"]');
    if (round === 1) await press(page, '[data-act="solution"]');
    if (round === 3) await press(page, '[data-act="notation"]');
    await go(page, '#/play');
    await page.waitFor('document.querySelector(".ply")');
    if (round === 2) await press(page, '[data-act="scramble"]');
    await pressPad(page, ['F']).catch(() => {});
    await go(page, '#/timer');
    await page.waitFor('document.querySelector(".tmr")');
    if (round === 4) {
      await press(page, '[data-act="show-scramble"]');
      await sleep(100);
    }
    await tg(page, 'window.__tg.pressBack()');
    await sleep(150);
    await tg(page, 'window.__tg.pressBack()');
    await sleep(150);
    await go(page, '#/timer');
    await page.waitFor('document.querySelector(".tmr")');
  }
  await sleep(400);
  waiveForeign(page, e0, 'экран тренировок');
  check(!(await exists(page, '.sheet-backdrop')), 'после переходов не осталось открытых листов');
  check(await page.eval('document.querySelectorAll(".c3d").length') === 0, 'после переходов не осталось 3D-кубиков');
  const after = await page.eval('window.__probe.listeners()');
  check(after === base, `слушатели document/window не копятся (${base} → ${after}; ${JSON.stringify(baseKeys)} → ${JSON.stringify(await page.eval('window.__probe.byKey()'))})`);
  check(await page.eval('window.__probe.intervals()') === 0, 'не осталось интервалов');
  const r0 = await page.eval('window.__probe.raf()');
  await sleep(600);
  const r1 = await page.eval('window.__probe.raf()');
  check(r1 - r0 <= 2, `нет бесконечных циклов анимации (${r1 - r0} кадров за 0,6 с)`);
  check(await page.eval('window.__probe.wl.active') === 0, 'Wake Lock не удерживается');
  check(await page.eval('document.querySelectorAll("#scr-training").length') === 1, 'стили экранов вставлены один раз');
}

// ---------------------------------------------------------------------------
// 7. Ширина 320, тёмная тема, обычный браузер, «меньше движения»

async function layoutChecks(page, { width, height, scheme }) {
  const tag = `${width}-${scheme}`;
  console.log(`▶ Вёрстка ${width}×${height}, ${scheme}`);
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: scheme, confirm: true }));
  await page.colorScheme(scheme);
  await openApp(page, '#/practice/yellowCross', { width, height });
  await noOverflow(page, `тренировка ${tag}`);
  await smallTargets(page, `тренировка ${tag}`);
  await iconLabels(page, `тренировка ${tag}`);
  await noEnglish(page, `тренировка ${tag}`);
  const docBottom = '(document.querySelector(".prc-goal").getBoundingClientRect().bottom + window.scrollY)';
  await sleep(350);
  const goalBottom = await page.eval(docBottom);
  await shot(page, `practice-${tag}`);
  await press(page, '[data-act="hint"]');
  await press(page, '[data-act="hint-moves"]');
  await noOverflow(page, `подсказка ${tag}`);
  await shot(page, `practice-hint-${tag}`, true);
  check(Math.abs(await page.eval(docBottom) - goalBottom) < 1, 'подсказка не сдвигает верх экрана');
  await press(page, '[data-act="hint-play"]');
  await shot(page, `practice-playing-${tag}`);
  await page.waitFor('!document.querySelector("[data-state=playing]")', 20000);
  // Иногда одного шага подсказки хватает на весь этап — тогда «Показать решение» уже не нужна.
  if (!(await exists(page, '[data-state="success"]'))) await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  await noOverflow(page, `успех ${tag}`);
  await shot(page, `practice-success-${tag}`, true);

  await go(page, '#/play');
  await page.waitFor('document.querySelector(".ply")');
  await noOverflow(page, `кубик ${tag}`);
  await smallTargets(page, `кубик ${tag}`);
  await noEnglish(page, `кубик ${tag}`);
  const cubeTopExpr = '(document.querySelector(".ply .cube-stage").getBoundingClientRect().top + window.scrollY)';
  await sleep(350); // экран въезжает 220 мс — меряем после
  const cubeTop = await page.eval(cubeTopExpr);
  await press(page, '[data-act="scramble"]');
  await page.waitFor('document.querySelector("[data-status]").dataset.status !== "scrambling"', 20000);
  check(Math.abs(await page.eval(cubeTopExpr) - cubeTop) < 1, `кубик не прыгает при смене статуса (${tag})`);
  await pressPad(page, ['R', 'U', "R'", "U'", 'F', 'y']);
  await sleep(1200);
  await noOverflow(page, `кубик с историей ${tag}`);
  await shot(page, `play-${tag}`, true);

  await go(page, '#/timer');
  await page.waitFor('document.querySelector(".tmr")');
  await noOverflow(page, `таймер ${tag}`);
  await smallTargets(page, `таймер ${tag}`);
  await noEnglish(page, `таймер ${tag}`);
  await shot(page, `timer-${tag}`, true);
  await touchTap(page, '[data-role="pad"]');
  await noOverflow(page, `осмотр ${tag}`);
  await shot(page, `timer-inspect-${tag}`);
  await touchDown(page, '[data-role="full"]');
  await sleep(450);
  await touchUp(page);
  await sleep(700);
  await shot(page, `timer-running-${tag}`);
  await touchAt(page, 50, 50);
  await sleep(200);
  await press(page, '[data-act="show-scramble"]');
  await page.waitFor('document.querySelector(".sheet .c3d")');
  await noOverflow(page, `лист скрамбла ${tag}`);
  await sleep(300); // лист выезжает 220 мс
  await shot(page, `timer-sheet-${tag}`);
  await press(page, '.sheet [data-act="sheet-close"]');
  await noOverflow(page, `таймер с результатом ${tag}`);
  await shot(page, `timer-result-${tag}`, true);
  // Контраст главного времени
  const contrast = await page.eval(`(() => {
    const lum = (c) => { const m = c.match(/\\d+(\\.\\d+)?/g).slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
    const t = getComputedStyle(document.querySelector('[data-role=pad-time]')).color;
    const b = getComputedStyle(document.querySelector('[data-role=pad]')).backgroundColor;
    const [a, c] = [lum(t), lum(b)].sort((x, y) => y - x);
    return (a + 0.05) / (c + 0.05);
  })()`);
  check(contrast >= 4.5, `контраст времени на таймере ${contrast.toFixed(1)}:1 (${tag})`);
}

async function plainBrowserChecks(page) {
  console.log('▶ Обычный браузер (без Telegram)');
  await page.interceptTelegram('');
  await page.colorScheme('light');
  await openApp(page, '#/practice/daisy');
  check(await visible(page, '#topbar-back'), 'своя кнопка «Назад» в шапке');
  await pressPad(page, ['R', 'U']);
  await press(page, '[data-act="hint"]');
  await press(page, '[data-act="hint-moves"]');
  await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  check(true, 'ромашка: решение без Telegram');
  await go(page, '#/play');
  await page.waitFor('document.querySelector(".ply")');
  await pressPad(page, ['R']);
  await sleep(300);
  const d0 = dialogs.length;
  await press(page, '[data-act="reset"]');
  await waitState(page, SOLVED, '«Собрать заново» в браузере');
  check(dialogs.length === d0 + 1 && /собранное положение/.test(dialogs[d0] || ''), 'без Telegram — обычное окно подтверждения');
  await go(page, '#/timer');
  await page.waitFor('document.querySelector(".tmr")');
  await key(page, 'keyDown', 'Space', ' ', 32);
  await sleep(60);
  await key(page, 'keyUp', 'Space', ' ', 32);
  check(await page.eval('document.querySelector("[data-role=full]").dataset.phase') === 'inspect', 'пробел начинает осмотр');
  await key(page, 'keyDown', 'Space', ' ', 32);
  await sleep(420);
  await key(page, 'keyUp', 'Space', ' ', 32);
  await sleep(300);
  await key(page, 'keyDown', 'Space', ' ', 32);
  await key(page, 'keyUp', 'Space', ' ', 32);
  check((await ls(page, 'times') || []).length === 1, 'сборка с осмотром пробелом сохранена');
  await press(page, '#topbar-back');
  await sleep(200);
  check((await page.eval('location.hash')) === '#/train', 'своя «Назад» ведёт к тренировкам');
  await shot(page, 'plain-train-390');
}

async function reducedMotionChecks(page) {
  console.log('▶ Меньше движения');
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light', confirm: true }));
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  await openApp(page, '#/play');
  await press(page, '[data-act="scramble"]');
  check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'mixed', 'перемешивание мгновенно');
  const line = await text(page, '[data-role="scramble-line"]');
  await waitState(page, applyMoves(SOLVED, line.replace('Перемешано по формуле: ', '').split(' ')), 'мгновенное перемешивание', 3000);
  await go(page, '#/practice/cross');
  await page.waitFor('document.querySelector(".prc[data-stage=cross]")');
  await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 20000);
  check(true, 'решение этапа без анимации');
  await page.send('Emulation.setEmulatedMedia', { features: [] });
}

// ---------------------------------------------------------------------------

async function main() {
  mkdirSync(TMP, { recursive: true });
  nodeHintChecks();
  const srv = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      // Окно confirm() остановило бы страницу — отвечаем «ОК» и запоминаем текст.
      page.listeners.push((msg) => {
        if (msg.method !== 'Page.javascriptDialogOpening') return;
        dialogs.push(msg.params.message);
        page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      });
      await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light', confirm: true }));
      const steps = [
        ['practice', () => practiceChecks(page)],
        ['play', () => playChecks(page)],
        ['timer', () => timerChecks(page)],
        ['leaks', () => leakChecks(page)],
        ['layout-390-dark', () => layoutChecks(page, { width: 390, height: 844, scheme: 'dark' })],
        ['layout-320-light', () => layoutChecks(page, { width: 320, height: 640, scheme: 'light' })],
        ['layout-320-dark', () => layoutChecks(page, { width: 320, height: 640, scheme: 'dark' })],
        ['plain', () => plainBrowserChecks(page)],
        ['reduced', () => reducedMotionChecks(page)],
      ];
      const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
      for (const [name, fn] of steps) {
        if (only && !only.includes(name)) continue;
        try {
          let timer;
          await Promise.race([
            fn(),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('завис больше 4 минут')), 240000); }),
          ]).finally(() => clearTimeout(timer));
          check(await page.eval('document.visibilityState') === 'visible', `${name}: страница осталась видимой`);
        } catch (e) {
          check(false, `${name}: проверка прервалась — ${e.message}`);
          await shot(page, `fail-${name}`).catch(() => {});
        }
      }
      const errs = page.errors.filter((e) => !/favicon/.test(e));
      check(errs.length === 0, `ошибок в консоли нет (${errs.slice(0, 5).join(' | ')})`);
    });
  } finally {
    srv.close();
  }
  for (const n of notes) console.log('  ℹ ' + n);
  console.log(`\nПроверок: ${checks}, ошибок: ${failures.length}`);
  if (failures.length) {
    console.log('Не прошло:\n' + failures.map((f) => '  - ' + f).join('\n'));
    process.exit(1);
  }
  console.log('✓ Экраны тренировки в порядке');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
