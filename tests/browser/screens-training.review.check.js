// Проверка доработок экранов тренировки после сквозного ревью (/practice/:stage, /play, /timer),
// чтобы найденные ошибки не вернулись. Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-training.review.check.js
// Порт 8835. Скриншоты — .tmp/screens-training-review-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - подсказки (Node): кубик повернули целиком (y, x, «x y») посреди шага — план «поверните
//    обратно» одним поворотом и дальше тот же план (а не «отмените 17 ходов»); у начатого
//    ремонта и у ремонта из известных планов — свой текст и «Отменить N» (не «вы на верном
//    пути»); кнопка отмены — и при N > 12, если подсказка сама советует отменить; «Отмените
//    последний ход: он…»; у последнего этапа «продолжайте» — про разобранный низ;
//  - этап: «Показать решение» и показ большинства ходов кнопкой «Показать на кубике» не
//    засчитываются в «тренировок: N», карточка честно говорит почему; своими руками — засчитано;
//  - этап: после шага по подсказке — одно сообщение «Шаг сделан 👍 …»; y посреди разворота углов
//    → «Поверните кубик обратно: y'», после «Скрыть»/«Подсказка» — то же; после y' — дальше;
//  - этап: «Отменить последние 3 хода» → «Ходы отменены»; одна отмена → «Ход отменён»;
//  - этап: после «Показать ходы» на 320×640 и 390×844 (тёмная и светлая тема) видны вместе
//    кубик со стрелкой, полоска «следующий ход» и панель; полоска идёт за ходами;
//  - этап: название этапа видно на экране и в обычном браузере на 320 px;
//  - виртуальный кубик: после того как помощник собрал его до конца, на /play он собран,
//    «Помочь собрать» неактивна; чужая или незаконченная сборка помощника кубик не трогает;
//  - таймер: удалили последнюю сборку — на табло новая последняя (как после перезагрузки);
//    в интерфейсе таймера нет слова «скрамбл».

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import {
  SOLVED, applyMove, applyMoves, isSolved, mulberry32, splitMove, randomScramble,
} from '../../webapp/js/cube/model.js';
import { practiceState, stageDone } from '../../webapp/js/cube/solver-beginner.js';
import { planStage, planMoves, statesAlong } from '../../webapp/js/screens/_training-hints.js';
import { formatResult } from '../../webapp/js/screens/_training-stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8835;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const APP = `${ORIGIN}/index.html`;
const MINE = /_training-|screens\/(practice|play|timer)\.js/;

let loads = 0;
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 1. Подсказки в Node

const ends = (from, res, stageId) => res.steps.length > 0 && stageDone(applyMoves(from, planMoves(res.steps)), stageId);

/** Состояние, история и известные планы — как их ведёт экран тренировки. */
function walk(start, stageId, moves, known) {
  const states = statesAlong(start, moves);
  const cur = states[states.length - 1];
  const res = planStage(cur, stageId, { history: { states, moves }, known });
  if (res.steps.length) known.push({ start: cur, steps: res.steps, kind: res.kind, message: res.message });
  return { cur, res };
}

function nodeChecks() {
  console.log('▶ Подсказки (Node)');
  const rng = mulberry32(20261215);

  // Разворот жёлтых углов: шаг 1 по подсказке, затем y — «поверните обратно: y'».
  let turnedOk = 0;
  for (let round = 0; round < 25; round++) {
    const p = practiceState('yellowCornersOrient', rng);
    const known = [];
    const first = walk(p.state, 'yellowCornersOrient', [], known);
    const step1 = first.res.steps[0].moves;
    const hist = [...step1];
    const after = walk(p.state, 'yellowCornersOrient', hist, known);
    if (after.res.kind === 'done') continue;
    if (after.res.kind === 'continue') {
      check(!after.res.message.includes('в середине шага') && after.res.message.includes('Низ временно разобран'),
        `последний этап: «продолжайте» говорит про разобранный низ (${after.res.message})`);
      check(after.res.brief === 'Низ временно разобран — так и должно быть.', `последний этап: короткое «так и должно быть» (${after.res.brief})`);
    }
    hist.push('y');
    const turned = walk(p.state, 'yellowCornersOrient', hist, known);
    check(turned.res.kind === 'turned' && turned.res.steps[0].moves.join(' ') === "y'" && turned.res.undo === 0,
      `после y посреди углов — «поверните обратно: y'» (${turned.res.kind} ${turned.res.steps[0] && turned.res.steps[0].moves.join(' ')})`);
    check(ends(turned.cur, turned.res, 'yellowCornersOrient'), 'план «поверните обратно» доводит этап');
    check(!planMoves(turned.res.steps).slice(0, step1.length).every((m, i) => m === step1[i]), 'план не повторяет уже сделанный угол');
    // Спросили подсказку ещё раз (Скрыть → Подсказка) — тот же совет, не «вы на верном пути».
    const again = walk(p.state, 'yellowCornersOrient', hist, known);
    check(again.res.kind === 'turned' && !again.res.message.includes('верном пути'), `повторная подсказка после y — снова «поверните обратно» (${again.res.kind})`);
    hist.push("y'");
    const back = walk(p.state, 'yellowCornersOrient', hist, known);
    check(['continue', 'stage', 'corners', 'done'].includes(back.res.kind), `после y' — дальше по плану, без ремонта (${back.res.kind})`);
    if (back.res.kind !== 'done') check(ends(back.cur, back.res, 'yellowCornersOrient'), 'после y\' план доводит этап');
    turnedOk += 1;
  }
  check(turnedOk >= 20, `разворот углов: проверено задач с поворотом ${turnedOk}`);

  // Остальные этапы: поворот кубика посреди формулы (y, x', «x y»).
  for (const stageId of ['corners', 'middle', 'yellowCross', 'yellowEdges', 'yellowCornersPos']) {
    let tried = 0;
    for (let round = 0; round < 6; round++) {
      const p = practiceState(stageId, rng);
      const base = planStage(p.state, stageId);
      const all = planMoves(base.steps);
      // Середина формулы: точка, где прежние этапы временно разобраны.
      const ks = [];
      for (let k = 1; k < all.length; k++) {
        const st = applyMoves(p.state, all.slice(0, k));
        if (!stageDone(st, stageId) && planStage(st, stageId).kind !== 'stage') ks.push(k);
      }
      if (!ks.length) continue;
      const k = ks[Math.floor(ks.length / 2)];
      for (const turn of [['y'], ["x'"], ['x', 'y']]) {
        const known = [{ start: p.state, steps: base.steps, kind: base.kind, message: base.message }];
        const hist = [...all.slice(0, k), ...turn];
        const { cur, res } = walk(p.state, stageId, hist, known);
        check(res.kind === 'turned' && ends(cur, res, stageId), `${stageId}: поворот ${turn.join(' ')} посреди формулы — «поверните обратно» (${res.kind})`);
        if (res.kind === 'turned') {
          check(applyMoves(cur, res.steps[0].moves) === applyMoves(p.state, all.slice(0, k)),
            `${stageId}: первый шаг (${res.steps[0].moves.join(' ')}) возвращает кубик в положение до поворота ${turn.join(' ')}`);
          check(res.steps[0].moves.every((m) => /^[xyz]/.test(m)), `${stageId}: первый шаг — только поворот кубика`);
        }
        tried += 1;
      }
    }
    check(tried >= 6, `${stageId}: проверено поворотов ${tried}`);
  }

  // «Отмените последний ход: он…» и ремонт из известных планов.
  for (const stageId of ['yellowCross', 'corners', 'yellowCornersOrient']) {
    const p = practiceState(stageId, rng);
    const known = [];
    walk(p.state, stageId, [], known);
    const broke = stageId === 'corners' ? ['D'] : ['R'];
    const r1 = walk(p.state, stageId, broke, known);
    if (r1.res.kind === 'repair' && r1.res.steps[0].back) {
      check(r1.res.steps[0].goal === 'Отмените последний ход: он разобрал уже собранную часть', `${stageId}: «Отмените последний ход: он…» (${r1.res.steps[0].goal})`);
      check(r1.res.undo === 1, `${stageId}: кнопка «Отменить последний ход» (${r1.res.undo})`);
      const r2 = walk(p.state, stageId, broke, known);
      check(r2.res.kind === 'repair' && r2.res.undo === 1 && !r2.res.message.includes('верном пути'),
        `${stageId}: повторная подсказка у сломанного кубика — снова ремонт с отменой (${r2.res.kind}, ${r2.res.undo})`);
    } else {
      notes.push(`${stageId}: ход ${broke} — подсказка ${r1.res.kind} без «отменить»`);
    }
  }
  {
    const p = practiceState('middle', rng);
    const known = [];
    walk(p.state, 'middle', [], known);
    const broke = ['R', 'U', 'F'];
    const r = walk(p.state, 'middle', broke, known);
    if (r.res.kind === 'repair' && r.res.steps[0].back) {
      check(/^Отмените последние 3 хода: они/.test(r.res.steps[0].goal), `«Отмените последние 3 хода: они…» (${r.res.steps[0].goal})`);
      // Человек начал обратные ходы сам и спросил подсказку снова — это всё ещё ремонт.
      const first = r.res.steps[0].moves[0];
      const mid = walk(p.state, 'middle', [...broke, first], known);
      check(mid.res.kind === 'repair' && mid.res.message.includes('Продолжайте') && /^Ещё 2 хода обратно/.test(mid.res.steps[0].goal),
        `начатый ремонт: «Ещё 2 хода обратно» (${mid.res.kind}: ${mid.res.steps[0] && mid.res.steps[0].goal})`);
      check(ends(mid.cur, mid.res, 'middle'), 'начатый ремонт доводит этап');
    } else {
      notes.push(`второй слой: R U F — подсказка ${r.res.kind}`);
    }
  }
  // Отмена больше 12 ходов: кнопка есть, если подсказка сама советует отменить.
  let bigUndo = 0;
  for (let round = 0; round < 8; round++) {
    const p = practiceState('yellowCornersOrient', rng);
    const base = planStage(p.state, 'yellowCornersOrient');
    const step1 = base.steps[0].moves;
    const hist = [...step1, 'F'];
    const { res } = walk(p.state, 'yellowCornersOrient', hist, [{ start: p.state, steps: base.steps, kind: base.kind }]);
    if (res.kind === 'repair' && res.steps[0].back) {
      // Отменить нужно всё после последней «целой» точки (поворот кубика в начале шага — не нужно).
      const n = res.undo;
      check(n >= hist.length - 2 && n <= hist.length && res.steps[0].goal.startsWith(`Отмените последние ${n} `),
        `ремонт «отмените ${n}» — есть кнопка «Отменить последние ${n}» (ходов после целой точки: ${hist.length}; ${res.steps[0].goal})`);
      if (n > 12) bigUndo += 1;
    }
  }
  if (!bigUndo) notes.push('не нашлось ремонта с отменой больше 12 ходов');
}

// ---------------------------------------------------------------------------
// 2. Помощники страницы

async function openApp(page, hash, { width = 390, height = 844, storage = null, scheme = 'light', tgOn = true, direct = false } = {}) {
  await page.interceptTelegram(tgOn ? fakeTelegramScript({ colorScheme: scheme, confirm: true }) : '');
  await page.colorScheme(scheme);
  await page.open(`${ORIGIN}/css/app.css?load=${++loads}`, { width, height, mobile: true });
  await page.eval('localStorage.clear()');
  await page.eval(`(() => {
    const now = Date.now();
    localStorage.setItem('cubecoach.settings', JSON.stringify({ v: { speed: 3 }, t: now }));
    for (const [k, v] of Object.entries(${JSON.stringify(storage || {})})) localStorage.setItem('cubecoach.' + k, JSON.stringify({ v, t: now }));
  })()`);
  // Сначала — «Тренировка», потом нужный экран: так у экрана есть куда вернуться.
  await page.open(`${APP}?load=${++loads}${direct ? hash : '#/train'}`, { width, height, mobile: true });
  await page.waitFor(direct ? 'document.querySelector(".trn-screen, .trn-empty")' : 'document.querySelector(".train")');
  if (!direct && hash !== '#/train') {
    await page.eval(`location.hash = ${JSON.stringify(hash)}`);
    await page.waitFor('document.querySelector(".trn-screen, .trn-empty")');
  }
  await sleep(300);
}

async function stateOf(page) {
  return page.eval(`(() => {
    let s = '';
    for (let i = 0; i < 54; i++) {
      const st = document.querySelector('.screen .c3d-face[data-i="' + i + '"] .c3d-sticker');
      s += st ? (st.dataset.c || '?') : '?';
    }
    return s;
  })()`);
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

const padPresses = (moves) => moves.flatMap((m) => {
  const { base, suffix } = splitMove(m);
  return suffix === '2' ? [base, base] : [m];
});

/** Нажать настоящей мышью в центр элемента (проверяя, что сверху ничего не лежит). */
async function press(page, sel) {
  for (let attempt = 0; attempt < 6; attempt++) {
    // Координаты — когда кнопка перестала двигаться: «Показать ходы» прокручивает страницу
    // плавно, и снятые сразу координаты к нажатию указывали на соседнюю кнопку.
    const r = await page.steadyPoint(sel);
    if (!r) throw new Error(`Кнопка ${sel}: нет`);
    if (r.hit) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
      }
      await sleep(80);
      return;
    }
    await sleep(250);
  }
  throw new Error(`Кнопку ${sel} закрывает что-то другое`);
}

/** Нажать, не прокручивая страницу (кнопка должна быть видна и не закрыта). */
async function tapInPlace(page, sel) {
  const r = await page.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return { err: 'нет' };
    const b = el.getBoundingClientRect();
    const x = b.left + b.width / 2;
    const y = b.top + b.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, ok: Boolean(hit && (hit === el || el.contains(hit))) };
  })()`);
  if (r.err || !r.ok) throw new Error(`Кнопка ${sel} не видна на месте`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
  }
  await sleep(80);
}

async function text(page, sel) {
  return page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.textContent.trim() : null; })()`);
}
async function exists(page, sel) {
  return page.eval(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
}
async function ls(page, k) {
  return page.eval(`(() => { const r = localStorage.getItem('cubecoach.' + ${JSON.stringify(k)}); return r ? JSON.parse(r).v : null; })()`);
}
async function tg(page, expr) {
  return page.eval(`window.__tg ? (${expr}) : null`);
}
/** Виден ли элемент целиком между шапкой и низом экрана: 'full' | 'part' | 'off' | 'none'. */
async function seen(page, sel) {
  return page.eval(`(() => {
    const e = document.querySelector(${JSON.stringify(sel)});
    if (!e || e.hidden || !e.getClientRects().length) return 'none';
    const r = e.getBoundingClientRect();
    const bar = document.querySelector('.topbar');
    const top = bar ? bar.getBoundingClientRect().bottom : 0;
    const H = innerHeight;
    if (r.bottom <= top || r.top >= H) return 'off';
    return r.top >= top - 1 && r.bottom <= H + 1 ? 'full' : 'part';
  })()`);
}
async function noOverflow(page, label) {
  const o = await page.eval(`(() => {
    const W = document.documentElement.clientWidth;
    const bad = [];
    for (const e of document.querySelectorAll('.screen *')) {
      if (e.closest('.c3d, .ply-history, .prc-next-rest')) continue;
      const r = e.getBoundingClientRect();
      if (r.width && (r.right > W + 1 || r.left < -1)) bad.push((typeof e.className === 'string' ? e.className : e.tagName) + ' ' + Math.round(r.left) + '…' + Math.round(r.right));
    }
    return { W, sw: document.documentElement.scrollWidth, bad: bad.slice(0, 5) };
  })()`);
  check(o.sw <= o.W + 1 && o.bad.length === 0, `${label}: ничего не вылезает за ширину ${o.W}px (${o.bad.join('; ')})`);
}
async function smallTargets(page, label) {
  const bad = await page.eval(`(() => {
    const out = [];
    for (const e of document.querySelectorAll('.screen button, .screen [role="button"], .sheet button')) {
      if (e.closest('.c3d, .net') || e.hidden || e.offsetParent === null || e.tabIndex < 0) continue;
      const r = e.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) out.push((e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 24) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
    }
    return out;
  })()`);
  check(bad.length === 0, `${label}: кнопки не меньше 44 px (${bad.join(', ')})`);
}
async function shot(page, name, full = false) {
  await page.screenshot(path.join(TMP, `screens-training-review-${name}.png`), { fullPage: full });
}
function waiveForeign(page, from, label) {
  const extra = page.errors.splice(from);
  for (const e of extra) {
    if (MINE.test(e)) page.errors.push(e);
    else notes.push(`${label}: ошибка не в экранах тренировки — ${String(e).slice(0, 160)}`);
  }
}
const kindOf = (page) => page.eval('(() => { const c = document.querySelector(".prc-hint[data-kind]"); return c ? c.dataset.kind : null; })()');
const hintChips = (page, sel = '.move') => page.eval(`[...document.querySelectorAll("[data-role=hint-moves] ${sel}")].map((e) => e.textContent)`);
const settle = (page) => page.waitFor('!document.querySelector(".screen .c3d-busy")', 20000).catch(() => {});

/** Пройти этап по подсказкам: руками (pad) или показом каждого шага (play). */
async function solveByHints(page, how) {
  for (let guard = 0; guard < 60 && !(await exists(page, '[data-state="success"]')); guard++) {
    if (await exists(page, '[data-state="playing"]')) {
      await page.waitFor('!document.querySelector("[data-state=playing]")', 30000);
    } else if (how === 'play' && await exists(page, '[data-act="hint-play"]')) {
      await press(page, '[data-act="hint-play"]');
    } else if (await exists(page, '[data-role="hint-moves"]')) {
      const left = await hintChips(page, '.move:not(.done)');
      const half = await exists(page, '[data-role="half"]');
      await pressPad(page, padPresses(left).slice(half ? 1 : 0));
      await settle(page);
      await sleep(150);
    } else if (await exists(page, '[data-act="hint-moves"]')) await press(page, '[data-act="hint-moves"]');
    else if (await exists(page, '[data-act="hint"]')) await press(page, '[data-act="hint"]');
    else await sleep(200);
  }
  await page.waitFor('document.querySelector("[data-state=success]")', 20000).catch(() => {});
}

// ---------------------------------------------------------------------------
// 3. Тренировка этапа

async function countingChecks(page) {
  console.log('▶ Что засчитывается в тренировки');
  // «Показать решение» — по показу, не засчитано.
  await openApp(page, '#/practice/daisy');
  await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  check(await page.eval('document.querySelector("[data-state=success]").dataset.how') === 'shown', 'решение по показу: карточка «по показу»');
  check((await text(page, '[data-state="success"]')).includes('не засчитан'), 'карточка объясняет, что тренировка не засчитана');
  check(await text(page, '[data-role="practiced"]') === '', 'решение по показу — «тренировок: N» не появилось');
  check(!((await ls(page, 'progress')) || {}).practice?.daisy, 'решение по показу — прогресс этапа не вырос');
  await shot(page, 'shown-390', true);

  // Каждый шаг — «Показать на кубике»: тоже не засчитано.
  await openApp(page, '#/practice/cross');
  await solveByHints(page, 'play');
  check(await page.eval('document.querySelector("[data-state=success]")?.dataset.how') === 'helped', 'все шаги показаны кнопкой — «с подсказкой»');
  check((await text(page, '[data-state="success"]') || '').includes('не засчитан') && !(await text(page, '[data-state="success"]')).includes('выполнен: '),
    'карточка не пишет «выполнен: N ходов», как будто сами');
  check(!((await ls(page, 'progress')) || {}).practice?.cross, 'показ всех шагов — прогресс этапа не вырос');

  // Своими руками по подсказкам — засчитано.
  await press(page, '[data-act="again"]');
  await solveByHints(page, 'pad');
  check(await page.eval('document.querySelector("[data-state=success]")?.dataset.how') === 'self', 'руками по подсказкам — «Получилось!»');
  check(await text(page, '[data-role="practiced"]') === 'тренировок: 1', 'руками — «тренировок: 1»');
  check(((await ls(page, 'progress')) || {}).practice?.cross === 1, 'руками — прогресс этапа засчитан');
}

async function hintFlowChecks(page) {
  console.log('▶ Последний этап: шаг по подсказке и поворот кубика');
  await openApp(page, '#/practice/yellowCornersOrient');
  await press(page, '[data-act="hint"]');
  await press(page, '[data-act="hint-moves"]');
  const step1 = await hintChips(page);
  await pressPad(page, padPresses(step1));
  await settle(page);
  await sleep(200);
  if (await exists(page, '[data-state="success"]')) {
    notes.push('разворот углов: задача решилась за один шаг');
    return;
  }
  check(await exists(page, '[data-state="hint-1"] [data-role="step-done"]'), 'шаг по подсказке пройден — «Шаг сделан 👍»');
  check(!(await exists(page, '.prc-hint .callout')) && !(await text(page, '.prc-hint')).includes('середине шага'),
    'после шага — одно сообщение, без «вы в середине шага» над ним');
  const note = await text(page, '[data-role="step-done"]');
  check(note === 'Шаг сделан 👍 Низ временно разобран — так и должно быть. Вот что дальше.', `сообщение после шага понятное (${note})`);
  check(await seen(page, '[data-role="step-done"]') !== 'off', 'карточка «Шаг сделан» прокручена на экран');
  await shot(page, 'corners-step-done');

  // y — классическая ошибка: подсказка «поверните обратно».
  await press(page, '[data-act="hint-moves"]');
  await pressPad(page, ['y']);
  await settle(page);
  check(await kindOf(page) === 'turned', `после y — подсказка «поверните кубик обратно» (${await kindOf(page)})`);
  check(JSON.stringify(await hintChips(page)) === JSON.stringify(["y'"]), `ход подсказки — один y' (${(await hintChips(page)).join(' ')})`);
  check(!(await text(page, '.prc-hint')).includes('Отмените последние'), 'нет «Отмените последние N ходов»');
  check(await text(page, '[data-role="next-chip"]') === "y'", 'полоска над панелью — y\'');
  check(await exists(page, '.c3d-overlay.c3d-show'), 'стрелка y\' на кубике');
  await shot(page, 'corners-turned');
  // Скрыть и спросить снова — тот же совет, не «вы на верном пути».
  await press(page, '[data-act="hint-hide"]');
  await press(page, '[data-act="hint"]');
  check(await kindOf(page) === 'turned' && !(await text(page, '.prc-hint')).includes('верном пути'), `повторная подсказка — снова «поверните обратно» (${await kindOf(page)})`);
  await press(page, '[data-act="hint-moves"]');
  await pressPad(page, ["y'"]);
  await settle(page);
  check(['continue', 'corners', 'stage'].includes(await kindOf(page)) || await exists(page, '[data-state="success"]'),
    `после y' — дальше по плану (${await kindOf(page)})`);
  check(!(await exists(page, '[data-state="success"]')) ? await exists(page, '[data-role="step-done"]') : true, 'поворот обратно — «Шаг сделан 👍»');
  // И этап доводится до конца руками.
  await solveByHints(page, 'pad');
  check(await page.eval('document.querySelector("[data-state=success]")?.dataset.how') === 'self', 'последний этап собран руками после поворота');
}

async function wordingChecks(page) {
  console.log('▶ Тексты ремонта и отмены');
  await openApp(page, '#/practice/yellowCross');
  await pressPad(page, ['R']);
  await settle(page);
  await press(page, '[data-act="hint"]');
  const hintText = await text(page, '.prc-hint');
  check(!hintText.includes('последние 1 ход') && !hintText.includes('они разобрали'), `нет «Отмените последние 1 ход: они…» (${hintText.slice(0, 160)})`);
  if (await kindOf(page) === 'repair') check(hintText.includes('Отмените последний ход: он разобрал уже собранную часть'), '«Отмените последний ход: он разобрал…»');
  await shot(page, 'repair-1');

  await openApp(page, '#/practice/middle');
  const s0 = await stateOf(page);
  await pressPad(page, ['R', 'U', 'F']);
  await settle(page);
  await press(page, '[data-act="hint"]');
  if (await exists(page, '[data-act="undo-k"]')) {
    check(await text(page, '[data-act="undo-k"]') === 'Отменить последние 3 хода', `кнопка «Отменить последние 3 хода» (${await text(page, '[data-act="undo-k"]')})`);
    await press(page, '[data-act="hint-moves"]');
    await press(page, '[data-act="undo-k"]');
    await settle(page);
    check(await stateOf(page) === s0, 'три хода отменены');
    check(await text(page, '[data-role="replanned"]') === 'Ходы отменены — подсказка пересчитана.', `после отмены трёх ходов — «Ходы отменены» (${await text(page, '[data-role="replanned"]')})`);
  } else {
    notes.push(`второй слой R U F: подсказка ${await kindOf(page)} без «отменить»`);
  }
  // Одна отмена хода мимо подсказки — «Ход отменён».
  await press(page, '[data-act="hint-hide"]').catch(() => {});
  await press(page, '[data-act="hint"]');
  await press(page, '[data-act="hint-moves"]');
  const first = (await hintChips(page))[0];
  const wrong = ['D', 'B', "D'", "B'"].find((m) => splitMove(m).base !== splitMove(first).base);
  await pressPad(page, [wrong]);
  await page.eval('document.querySelector("[data-act=undo]").click()');
  await sleep(100);
  check(await text(page, '[data-role="replanned"]') === 'Ход отменён — подсказка пересчитана.', `одна отмена — «Ход отменён» (${await text(page, '[data-role="replanned"]')})`);
}

async function layoutChecks(page) {
  for (const [w, hgt, scheme] of [[320, 640, 'dark'], [320, 640, 'light'], [390, 844, 'light'], [390, 844, 'dark']]) {
    console.log(`▶ Подсказка с ходами: ${w}×${hgt}, ${scheme}`);
    for (const stageId of ['middle', 'corners']) {
      await openApp(page, `#/practice/${stageId}`, { width: w, height: hgt, scheme });
      check(await seen(page, '[data-role="next-move"]') === 'none', `${stageId} ${w}: без подсказки полоски хода нет`);
      await press(page, '[data-act="hint"]');
      await press(page, '[data-act="hint-moves"]');
      await sleep(700); // плавная прокрутка
      const v = {
        cube: await seen(page, '.trn-cube'),
        next: await seen(page, '[data-role="next-move"]'),
        pad: await seen(page, '.trn-pad'),
        arrow: await seen(page, '.c3d-overlay.c3d-show'),
      };
      check(v.next === 'full' && v.pad === 'full' && v.arrow === 'full' && v.cube !== 'off',
        `${stageId} ${w}×${hgt} ${scheme}: кубик со стрелкой, следующий ход и панель видны вместе ${JSON.stringify(v)}`);
      const chips = await hintChips(page);
      check(await text(page, '[data-role="next-chip"]') === chips[0], `полоска показывает текущий ход подсказки (${chips[0]})`);
      check((await text(page, '[data-role="next-count"]')) === `1 из ${chips.length}`, 'полоска: «1 из N»');
      await smallTargets(page, `${stageId} ${w} подсказка с ходами`);
      await noOverflow(page, `${stageId} ${w} подсказка с ходами`);
      if (stageId === 'middle') await shot(page, `hint2-${w}-${scheme}`);
      // Ход по подсказке — прямо с панели, без прокрутки: полоска идёт дальше.
      const firstPress = padPresses([chips[0]])[0];
      await tapInPlace(page, `.trn-pad button[aria-label="Ход ${firstPress}"]`);
      await sleep(150);
      if (chips.length > 1 && !splitMove(chips[0]).suffix) {
        check(await text(page, '[data-role="next-chip"]') === chips[1], `после хода полоска показывает следующий (${chips[1]})`);
        check(await seen(page, '[data-role="next-move"]') === 'full' && await seen(page, '.trn-pad') === 'full', 'полоска и панель остались на экране');
      }
      // Показ шага — кубик на экране.
      if (await exists(page, '[data-act="hint-play"]')) {
        await press(page, '[data-act="hint-play"]');
        await sleep(500);
        check(await seen(page, '.trn-cube') !== 'off', `${stageId} ${w}: во время показа кубик на экране`);
        check(await seen(page, '[data-role="next-move"]') === 'none', 'во время показа полоски хода нет');
        await page.waitFor('!document.querySelector("[data-state=playing]")', 30000);
      }
    }
  }
  // Название этапа — на экране, и в обычном браузере на 320 px (там шапка его обрезает).
  for (const tgOn of [false, true]) {
    await openApp(page, '#/practice/yellowCornersPos', { width: 320, height: 640, tgOn });
    check(await text(page, '[data-role="stage-name"]') === 'Расстановка жёлтых углов' && await seen(page, '[data-role="stage-name"]') === 'full',
      `${tgOn ? 'Telegram' : 'браузер'} 320: название этапа «Расстановка жёлтых углов» видно на экране`);
    await noOverflow(page, `${tgOn ? 'Telegram' : 'браузер'} 320: карточка этапа`);
    if (!tgOn) await shot(page, 'plain-320-title');
  }
}

// ---------------------------------------------------------------------------
// 4. Виртуальный кубик

async function playChecks(page) {
  console.log('▶ Виртуальный кубик после помощника');
  const scrambled = applyMoves(SOLVED, randomScramble(20, mulberry32(77)));
  const playCube = { state: scrambled, history: ['R', 'U'], scrambled: true, scramble: [] };
  const session = (extra) => ({ state: scrambled, mode: 'learn', stepIndex: 3, moveIndex: 0, source: 'virtual', finished: true, counted: true, ...extra });

  // Помощник собрал именно этот кубик — на /play он собран.
  await openApp(page, '#/play', { storage: { playCube, solveSession: session() } });
  check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'solved', 'после помощника: «Кубик собран»');
  check(isSolved(await stateOf(page)), 'после помощника: кубик на экране собран');
  check((await text(page, '[data-role="status-text"]')).includes('помощником'), 'после помощника: «собран вместе с помощником»');
  check(await page.eval('document.querySelector("[data-act=help]").disabled'), '«Помочь собрать» неактивна у собранного кубика');
  check(await text(page, '[data-role="count"]') === 'Ходов: 0', 'история ходов пуста');
  const saved = await ls(page, 'playCube');
  check(saved && isSolved(saved.state) && saved.history.length === 0 && saved.scrambled === false, 'собранный кубик сохранён');
  check(!(await exists(page, '[data-state="solved"]')), 'карточки «Вы собрали сами» нет — собирал помощник');

  // Чужая, незаконченная или другая сборка — кубик не трогаем.
  for (const [label, extra] of [['сборка своего кубика', { source: 'scan' }], ['незаконченная', { finished: false }], ['другой кубик', { state: SOLVED.split('').reverse().join('') }]]) {
    await openApp(page, '#/play', { storage: { playCube, solveSession: session(extra) } });
    check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'mixed' && await stateOf(page) === scrambled,
      `${label}: перемешанный кубик остался`);
  }

  // Настоящий путь: перемешать → «Помочь собрать» → до конца → «Назад».
  await openApp(page, '#/play', { storage: { solveTipSeen: true } });
  await press(page, '[data-act="scramble"]');
  await page.waitFor('document.querySelector("[data-status=mixed]")', 15000);
  await sleep(300);
  const e0 = page.errors.length;
  await press(page, '[data-act="help"]');
  await page.waitFor('location.hash.startsWith("#/solve") && document.querySelector("[data-action=done]")', 15000);
  for (let i = 0; i < 600 && !(await exists(page, '[data-final="true"]')); i++) {
    await page.eval('(() => { const b = document.querySelector("[data-action=done]"); if (b && !b.disabled) b.click(); })()');
    await sleep(40);
  }
  check(await exists(page, '[data-final="true"]'), 'помощник довёл виртуальный кубик до конца');
  await tg(page, 'window.__tg.pressBack()');
  await page.waitFor('location.hash === "#/play" && document.querySelector("[data-status]")', 8000).catch(() => {});
  await sleep(300);
  waiveForeign(page, e0, 'помощник');
  check(await page.eval('document.querySelector("[data-status]")?.dataset.status') === 'solved', '«Назад» из помощника: на /play кубик собран');
  check(await page.eval('document.querySelector("[data-act=help]").disabled'), '«Помочь собрать» больше не предлагает «этот кубик вы уже собрали»');
  await shot(page, 'play-after-helper');
}

// ---------------------------------------------------------------------------
// 5. Таймер

async function timerChecks(page) {
  console.log('▶ Таймер');
  const now = Date.now();
  const times = [
    { ms: 15230, scramble: "R U R' U'", at: now - 30000, penalty: null },
    { ms: 0, scramble: "R U R' U'", at: now - 20000, penalty: 'DNF' },
    { ms: 12340, scramble: "R U R' U'", at: now - 10000, penalty: null },
  ];
  await openApp(page, '#/timer', { storage: { times } });
  check(await text(page, '[data-role="pad-time"]') === '12.34', 'на табло — последняя сборка');
  await press(page, '[data-act="delete-last"]');
  await sleep(300);
  check(await text(page, '[data-role="pad-time"]') === formatResult(times[1]) && await text(page, '[data-role="last-time"]') === formatResult(times[1]),
    `удалили последнюю — на табло новая последняя, как в карточке (${await text(page, '[data-role="pad-time"]')})`);
  await page.eval('location.reload()');
  await page.waitFor('document.querySelector(".tmr")');
  await sleep(300);
  check(await text(page, '[data-role="pad-time"]') === formatResult(times[1]), 'после перезагрузки на табло то же');
  // Удалить через лист сборки — тоже.
  await press(page, '[data-role="history"] .list-item');
  await press(page, '.sheet [data-act="sheet-delete"]');
  await sleep(400);
  check(await text(page, '[data-role="pad-time"]') === formatResult(times[0]), 'удалили из листа — на табло новая последняя');
  await press(page, '[data-act="delete-last"]');
  await sleep(300);
  check(await text(page, '[data-role="pad-time"]') === '0.00', 'удалили все — 0.00');

  // Без жаргона «скрамбл»: экран, листы, всплывашка.
  const jargon = () => page.eval('/скрамбл/i.test([...document.querySelectorAll(".screen, .sheet, .toast")].map((e) => e.innerText + " " + [...e.querySelectorAll("[aria-label]")].map((x) => x.getAttribute("aria-label")).join(" ")).join(" "))');
  await openApp(page, '#/timer', { storage: { times: times.slice(0, 1) } });
  check(!(await jargon()), 'экран таймера без слова «скрамбл»');
  check((await text(page, '[data-act="new-scramble"]')) === 'Другая формула', 'кнопка «Другая формула»');
  await press(page, '[data-act="new-scramble"]');
  check(!(await jargon()) && (await text(page, '.toast') || '').includes('формула'), 'всплывашка «Новая формула готова»');
  for (const sel of ['[data-act="show-scramble"]', '[data-role="history"] .list-item', '[data-act="help"]']) {
    await press(page, sel);
    await page.waitFor('document.querySelector(".sheet")');
    check(!(await jargon()), `лист ${sel}: без слова «скрамбл»`);
    await page.key('Escape');
    await page.waitFor('!document.querySelector(".sheet-backdrop")', 3000).catch(() => {});
    await sleep(300);
  }
  for (const [w, hgt] of [[320, 640], [390, 844]]) {
    await openApp(page, '#/timer', { width: w, height: hgt, scheme: 'dark' });
    await noOverflow(page, `таймер ${w}`);
    const headH = await page.eval('Math.round(document.querySelector(".tmr-scramble-head").getBoundingClientRect().height)');
    check(headH <= 48, `${w}px: «Формула» и «Другая формула» в одну строку (${headH}px)`);
    await smallTargets(page, `таймер ${w}`);
    if (w === 320) await shot(page, 'timer-320-dark');
  }
}

// ---------------------------------------------------------------------------

async function main() {
  mkdirSync(TMP, { recursive: true });
  nodeChecks();
  const srv = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      page.listeners.push((msg) => {
        if (msg.method !== 'Page.javascriptDialogOpening') return;
        page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      });
      const steps = [
        ['counting', () => countingChecks(page)],
        ['hints', () => hintFlowChecks(page)],
        ['wording', () => wordingChecks(page)],
        ['layout', () => layoutChecks(page)],
        ['play', () => playChecks(page)],
        ['timer', () => timerChecks(page)],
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
  console.log('✓ Доработки экранов тренировки после ревью в порядке');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
