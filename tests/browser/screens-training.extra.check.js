// Дополнительная проверка экранов тренировки (/practice/:stage, /play, /timer) — ошибки,
// найденные при ревью, чтобы они не вернулись. Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-training.extra.check.js
// Порт 8815. Скриншоты — .tmp/screens-training-extra-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - таймер: провели пальцем по таймеру (листают страницу) — осмотр не начинается, страница
//    листается; без осмотра такой жест не запускает время;
//  - таймер: кнопка «Назад» Telegram во время осмотра отменяет осмотр, во время сборки —
//    останавливает время и сохраняет сборку (а не уводит с экрана, теряя её); без таймера — назад;
//  - таймер: время сохраняется с точностью до сотых — у одной сборки «лучшее» и «среднее» равны;
//  - таймер: «1 сборка / 3 сборки / 14 сборок» на плитке; испорченные записи (отрицательное
//    время, без даты, скрамбл-число) не показываются как настоящие;
//  - таймер: подсказка на таймере и в осмотре читается (контраст ≥ 4,5:1), на 8 и 12 с меняется
//    цвет всего экрана (заметно боковым зрением), светлая и тёмная тема;
//  - кубик: испорченное сохранение (все наклейки белые) не выдаётся за собранный кубик;
//  - кубик: «Перемешать» на начатой сборке спрашивает подтверждение, «Нет» сохраняет кубик;
//    на собранном — без вопроса; «Собрать заново» на собранном кубике только чистит историю;
//  - кубик и этап: двойное касание кнопки перехода открывает экран один раз;
//  - этап: ход мимо подсказки не прячет её — она пересчитывается (с пояснением), стрелка есть;
//    отмена хода по подсказке возвращает её на шаг назад; половина двойного хода объяснена;
//    после «Отменить последний ход» подсказка сразу показывает следующий шаг; пройденный шаг —
//    «Шаг сделан 👍» и цель следующего прямо в карточке (раньше — всплывашка поверх кнопки);
//  - этап: счётчик «тренировок: N» обновляется сразу после успеха своими руками («Показать
//    решение» в тренировки не засчитывается);
//  - кнопки в два ряда — подпись в одну строку на 390 и 320 px.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { SOLVED, applyMove, applyMoves, splitMove } from '../../webapp/js/cube/model.js';
import { stageDone } from '../../webapp/js/cube/solver-beginner.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8815;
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
// Помощники

async function openApp(page, hash, { width = 390, height = 844, settings = null, storage = null, scheme = 'light', confirm = true, direct = false } = {}) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: scheme, confirm }));
  await page.colorScheme(scheme);
  await page.open(`${ORIGIN}/css/app.css?load=${++loads}`, { width, height, mobile: true });
  await page.eval('localStorage.clear()');
  await page.eval(`(() => {
    const now = Date.now();
    localStorage.setItem('cubecoach.settings', JSON.stringify({ v: Object.assign({ speed: 3 }, ${JSON.stringify(settings || {})}), t: now }));
    for (const [k, v] of Object.entries(${JSON.stringify(storage || {})})) localStorage.setItem('cubecoach.' + k, JSON.stringify({ v, t: now }));
  })()`);
  // Сначала — «Тренировка», потом нужный экран: так у экрана есть куда вернуться кнопкой «Назад».
  // direct — экран открыт первым (по ссылке): до него в истории приложения ничего нет.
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

async function waitState(page, expected, label, timeout = 15000) {
  try {
    await page.waitFor(`(() => {
      if (document.querySelector('.screen .c3d-busy')) return false;
      let s = '';
      for (let i = 0; i < 54; i++) {
        const st = document.querySelector('.screen .c3d-face[data-i="' + i + '"] .c3d-sticker');
        s += st ? st.dataset.c : '?';
      }
      return s === ${JSON.stringify(expected)};
    })()`, timeout);
    return true;
  } catch {
    check(false, `${label}: кубик на экране не совпал с моделью`);
    return false;
  }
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

/** Нажать настоящей мышью в центр элемента (проверяя, что сверху ничего не лежит). */
async function press(page, sel) {
  for (let attempt = 0; attempt < 4; attempt++) {
    // Координаты — когда кнопка перестала двигаться (экран мог начать плавную прокрутку).
    const p = await page.steadyPoint(sel);
    if (!p) throw new Error(`Кнопка ${sel}: нет`);
    const r = { x: p.x, y: p.y, ok: p.hit };
    if (r.ok) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
      }
      await sleep(60);
      return;
    }
    await sleep(250);
  }
  throw new Error(`Кнопку ${sel} закрывает что-то другое`);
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
async function centerOf(page, sel) {
  return page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
    e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}
async function touchTap(page, sel) {
  const c = await centerOf(page, sel);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [c] });
  await sleep(40);
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(80);
}
async function touchHold(page, x, y, ms) {
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(ms);
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(80);
}
/** Провести пальцем вверх от центра элемента (как будто листают страницу). */
async function swipeUp(page, sel, { steps = 8, dy = 20, pause = 16 } = {}) {
  const c = await centerOf(page, sel);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [c] });
  for (let i = 1; i <= steps; i++) {
    await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x, y: c.y - i * dy }] });
    await sleep(pause);
  }
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(250);
}
const fullPhase = (page) => page.eval('(() => { const f = document.querySelector("[data-role=full]"); return f.hidden ? "hidden" : f.dataset.phase; })()');

async function installClock(page) {
  await page.eval(`(() => {
    if (window.__clock) return;
    let shift = 0;
    const pn = performance.now.bind(performance);
    performance.now = () => pn() + shift;
    window.__clock = { shift: (ms) => { shift += ms; } };
  })()`);
}

const CONTRAST = `((fgSel, bgSel) => {
  // color-mix() даёт «color(srgb 0.1 0.2 0.3 / 0.5)» — доли единицы, а не 0…255.
  const parse = (c) => { const v = (c.match(/[\\d.]+/g) || []).map(Number); if (/^color\\(srgb/.test(c)) { v[0] *= 255; v[1] *= 255; v[2] *= 255; } return v; };
  const lum = (rgb) => { const m = rgb.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
  const fg = parse(getComputedStyle(document.querySelector(fgSel)).color);
  let el = document.querySelector(bgSel);
  let bg = parse(getComputedStyle(el).backgroundColor);
  while (el && bg.length === 4 && bg[3] === 0) { el = el.parentElement; bg = el ? parse(getComputedStyle(el).backgroundColor) : [255, 255, 255]; }
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
})`;

async function shot(page, name, full = false) {
  await page.screenshot(path.join(TMP, `screens-training-extra-${name}.png`), { fullPage: full });
}

function waiveForeign(page, from, label) {
  const extra = page.errors.splice(from);
  for (const e of extra) {
    if (MINE.test(e)) page.errors.push(e);
    else notes.push(`${label}: ошибка не в экранах тренировки — ${String(e).slice(0, 160)}`);
  }
}

// ---------------------------------------------------------------------------
// Таймер

async function timerChecks(page) {
  console.log('▶ Таймер');
  await openApp(page, '#/timer');
  await installClock(page);

  // Провели пальцем по таймеру (осмотр включён): это прокрутка, а не касание.
  await page.eval('window.scrollTo(0, 0)');
  await swipeUp(page, '[data-role="pad"]');
  check(await fullPhase(page) === 'hidden', 'провели пальцем по таймеру — осмотр не начался');
  check(await page.eval('scrollY') > 40, `страница листается и по таймеру (scrollY=${await page.eval('scrollY')})`);
  check(await page.eval('getComputedStyle(document.querySelector("[data-role=pad]")).touchAction') === 'pan-y', 'в режиме касания таймер пропускает вертикальную прокрутку');
  // Обычное касание по-прежнему начинает осмотр.
  await touchTap(page, '[data-role="pad"]');
  check(await fullPhase(page) === 'inspect', 'касание без движения — осмотр начался');

  // «Назад» Telegram во время осмотра — отмена осмотра, а не уход с экрана.
  await tg(page, 'window.__tg.pressBack()');
  await sleep(150);
  check(await page.eval('location.hash') === '#/timer', '«Назад» во время осмотра не уводит с экрана');
  check(await fullPhase(page) === 'hidden', '«Назад» во время осмотра отменяет осмотр');
  check((await ls(page, 'times') || []).length === 0, 'отменённый осмотр не записан');

  // «Назад» во время сборки — стоп и запись.
  await touchTap(page, '[data-role="pad"]');
  await touchHold(page, 200, 420, 450);
  await sleep(700);
  check(await fullPhase(page) === 'running', 'удержание в осмотре — время пошло');
  await tg(page, 'window.__tg.pressBack()');
  await sleep(150);
  check(await page.eval('location.hash') === '#/timer', '«Назад» во время сборки не уводит с экрана');
  check(await fullPhase(page) === 'hidden', '«Назад» во время сборки останавливает время');
  let times = await ls(page, 'times') || [];
  check(times.length === 1 && times[0].ms >= 500 && times[0].ms < 3000, `сборка, остановленная «Назад», сохранена (${times[0] && times[0].ms} мс)`);
  check(times.length === 1 && times[0].ms % 10 === 0, 'время записано с точностью до сотых');
  check(await text(page, '[data-stat="best"] b') === await text(page, '[data-stat="mean"] b'), 'у одной сборки «лучшее» и «среднее всех» совпадают');
  check(await text(page, '[data-stat="count"] span') === 'Сборка', 'плитка: «1 — Сборка»');
  check(await tg(page, 'window.__tg.count("enableClosingConfirmation")') === await tg(page, 'window.__tg.count("disableClosingConfirmation")'), 'подтверждение закрытия выключено после сборки');

  // Без таймера «Назад» снова ведёт назад.
  await tg(page, 'window.__tg.pressBack()');
  await page.waitFor('location.hash === "#/train"');
  check(true, '«Назад» без идущего таймера — к списку тренировок');

  // Без осмотра: провели пальцем — время не идёт.
  await openApp(page, '#/timer', { settings: { inspection: false } });
  await page.eval('window.scrollTo(0, 0)');
  await swipeUp(page, '[data-role="pad"]', { steps: 6, dy: 12, pause: 80 });
  check(await fullPhase(page) === 'hidden' && (await ls(page, 'times') || []).length === 0, 'без осмотра: провели пальцем — время не пошло');
  check(await page.eval('document.querySelector("[data-role=pad]").dataset.hold') === '', 'без осмотра: удержание отменено, таймер не красный');
  check(await page.eval('getComputedStyle(document.querySelector("[data-role=pad]")).touchAction') === 'none', 'удержание без осмотра — без прокрутки (надёжный старт)');

  // Плитка «Сборок»: склонение.
  const base = Date.now() - 100000;
  for (const [n, word] of [[3, 'Сборки'], [14, 'Сборок'], [21, 'Сборка']]) {
    const list = Array.from({ length: n }, (_, i) => ({ ms: 20000 + i * 10, scramble: 'R U', at: base + i, penalty: null }));
    await openApp(page, '#/timer', { storage: { times: list } });
    check(await text(page, '[data-stat="count"] span') === word, `плитка: «${n} — ${word}»`);
  }

  // Испорченные записи.
  await openApp(page, '#/timer', { storage: { times: [
    { ms: -5, at: 5, penalty: null }, { ms: 1000 }, null, 'x', [1, 2],
    { ms: 15000, at: base, scramble: 123, penalty: null },
    { ms: 12000, at: base + 1, scramble: "R U R' U'", penalty: 'XYZ' },
  ] } });
  check(await page.eval('document.querySelectorAll("[data-role=history] .list-item").length') === 1, 'испорченные записи не попадают в историю');
  check(await text(page, '[data-stat="count"] b') === '1' && await text(page, '[data-stat="best"] b') === '15.00', 'статистика — только по настоящим сборкам');
  await press(page, '[data-role="history"] .list-item');
  check((await text(page, '.sheet')).includes('не сохранилась'), 'формула-число показана как «не сохранилась»');
  await press(page, '.sheet [data-act="sheet-close"]');

  // Контраст подсказок и цвет экрана при предупреждениях — в обеих темах.
  for (const scheme of ['light', 'dark']) {
    await openApp(page, '#/timer', { scheme });
    await installClock(page);
    const padC = await page.eval(`${CONTRAST}('[data-role=pad-status]', '[data-role=pad]')`);
    check(padC >= 4.5, `подсказка на таймере читается: ${padC.toFixed(1)}:1 (${scheme})`);
    await touchTap(page, '[data-role="pad"]');
    const fullC = await page.eval(`${CONTRAST}('[data-role=full-status]', '[data-role=full]')`);
    check(fullC >= 4.5, `подсказка в осмотре читается: ${fullC.toFixed(1)}:1 (${scheme})`);
    const bg0 = await page.eval('getComputedStyle(document.querySelector("[data-role=full]")).backgroundColor');
    await page.eval('window.__clock.shift(8200)');
    await sleep(350);
    const bg8 = await page.eval('getComputedStyle(document.querySelector("[data-role=full]")).backgroundColor');
    check(bg8 !== bg0, `8 секунд — фон осмотра меняется (${scheme})`);
    const warnC = await page.eval(`${CONTRAST}('[data-role=full-time]', '[data-role=full]')`);
    check(warnC >= 3, `цифры на 8 секундах заметны: ${warnC.toFixed(1)}:1 (${scheme})`);
    await shot(page, `inspect-8s-${scheme}`);
    await page.eval('window.__clock.shift(4000)');
    await sleep(350);
    const bg12 = await page.eval('getComputedStyle(document.querySelector("[data-role=full]")).backgroundColor');
    check(bg12 !== bg8 && bg12 !== bg0, `12 секунд — фон осмотра другой (${scheme})`);
    await shot(page, `inspect-12s-${scheme}`);
    await press(page, '[data-act="cancel-inspection"]');
    check(await fullPhase(page) === 'hidden', `осмотр отменён (${scheme})`);
  }
}

// ---------------------------------------------------------------------------
// Виртуальный кубик

async function playChecks(page) {
  console.log('▶ Виртуальный кубик');
  // Испорченное сохранение: все наклейки белые — не «собранный кубик».
  await openApp(page, '#/play', { storage: { playCube: { state: 'w'.repeat(54), history: ['R'], scrambled: true, scramble: [] } } });
  check(await stateOf(page) === SOLVED, 'испорченное сохранение заменено собранным кубиком');
  check(await page.eval('document.querySelector("[data-status]").dataset.status') === 'solved', 'статус — «Кубик собран»');
  await openApp(page, '#/play', { storage: { playCube: { state: SOLVED.slice(0, 53) + 'w', history: [] } } });
  check(await stateOf(page) === SOLVED, 'невозможный кубик из сохранения не показывается');
  await openApp(page, '#/play', { storage: { playCube: 'мусор' } });
  check(await stateOf(page) === SOLVED, 'сохранение-строка не роняет экран');
  const good = applyMoves(SOLVED, ['R', 'U', 'x']);
  await openApp(page, '#/play', { storage: { playCube: { state: good, history: ['R', 'U', 'x'], scrambled: false, scramble: [] } } });
  check(await stateOf(page) === good, 'настоящее сохранение (с поворотом x) восстанавливается');

  // «Перемешать» на начатой сборке — с вопросом; «Нет» — кубик на месте.
  await openApp(page, '#/play', { confirm: false });
  await pressPad(page, ['R', 'U']);
  const mixed = applyMoves(SOLVED, ['R', 'U']);
  await waitState(page, mixed, 'два хода');
  const c0 = await tg(page, 'window.__tg.count("showConfirm")');
  await press(page, '[data-act="scramble"]');
  await sleep(200);
  check(await tg(page, 'window.__tg.count("showConfirm")') === c0 + 1, '«Перемешать» на начатой сборке спрашивает подтверждение');
  check(await stateOf(page) === mixed && await text(page, '[data-role="count"]') === 'Ходов: 2', 'ответ «Нет» — кубик и ходы на месте');
  // Ответ «Да» — перемешивает.
  await page.eval('window.__tg.confirmAnswer = true');
  await press(page, '[data-act="scramble"]');
  await page.waitFor('document.querySelector("[data-status]").dataset.status === "mixed" && !document.querySelector(".screen .c3d-busy")', 20000);
  check(await text(page, '[data-role="count"]') === 'Ходов: 0' && await stateOf(page) !== mixed, 'ответ «Да» — новое перемешивание');
  check(await page.eval('document.querySelector("[data-role=scramble-line]").hidden') === true, 'формулу перемешивания не собранного кубика не показываем');
  // Собранный кубик — перемешивание без вопроса.
  await openApp(page, '#/play');
  const c1 = await tg(page, 'window.__tg.count("showConfirm")');
  await press(page, '[data-act="scramble"]');
  await page.waitFor('document.querySelector("[data-status]").dataset.status === "mixed"', 20000);
  check(await tg(page, 'window.__tg.count("showConfirm")') === c1, 'собранный кубик перемешивается без вопроса');

  // «Собрать заново» на собранном кубике: только история, без вопроса.
  await openApp(page, '#/play');
  await pressPad(page, ['R', "R'"]);
  await waitState(page, SOLVED, 'R R\'');
  const c2 = await tg(page, 'window.__tg.count("showConfirm")');
  check(!(await page.eval('document.querySelector("[data-act=reset]").disabled')), '«Собрать заново» доступна, когда есть история');
  await press(page, '[data-act="reset"]');
  await sleep(150);
  check(await tg(page, 'window.__tg.count("showConfirm")') === c2 && await text(page, '[data-role="count"]') === 'Ходов: 0', 'на собранном кубике — без вопроса, история очищена');

  // Двойное касание «Помочь собрать» — один переход. Экран открыт первым (по ссылке): лишний
  // переход сбил бы счёт, и второе «Назад» ушло бы из приложения вместо списка тренировок.
  await openApp(page, '#/play', { direct: true });
  await pressPad(page, ['F']);
  const e0 = page.errors.length;
  await page.eval('(() => { const b = document.querySelector("[data-act=help]"); b.click(); b.click(); })()');
  await page.waitFor('location.hash.startsWith("#/solve")');
  await sleep(300);
  await tg(page, 'window.__tg.pressBack()');
  await page.waitFor('location.hash === "#/play" && document.querySelector(".ply")');
  await tg(page, 'window.__tg.pressBack()');
  await sleep(400);
  check(await page.eval('location.pathname + location.hash') === '/index.html#/train', `двойное касание «Помочь собрать» — один переход: два «Назад» ведут к тренировкам (${await page.eval('location.href')})`);
  waiveForeign(page, e0, 'помощник');
}

// ---------------------------------------------------------------------------
// Тренировка этапа

function pickWrongMove(state, planned) {
  const next = planned ? applyMove(state, planned) : null;
  for (const m of ['y', "y'", 'U', "U'"]) {
    if (planned && splitMove(planned).suffix === '2' && splitMove(planned).base === splitMove(m).base) continue;
    if (applyMove(state, m) !== next) return m;
  }
  return 'y';
}

async function practiceChecks(page) {
  console.log('▶ Тренировка этапа');
  await openApp(page, '#/practice/corners');
  const s0 = await stateOf(page);
  check(await text(page, '[data-role="practiced"]') === '', 'новичок: счётчика тренировок ещё нет');

  // Ход мимо подсказки — подсказка пересчитана и осталась на экране.
  await press(page, '[data-act="hint"]');
  await press(page, '[data-act="hint-moves"]');
  const chips0 = await page.eval('[...document.querySelectorAll("[data-role=hint-moves] .move")].map((e) => e.textContent)');
  const wrong = pickWrongMove(s0, chips0[0]);
  await pressPad(page, [wrong]);
  const s1 = applyMove(s0, wrong);
  check(await exists(page, '[data-state="hint-2"]'), `ход мимо подсказки (${wrong}) — подсказка с ходами осталась`);
  check(await exists(page, '[data-role="replanned"]') && (await text(page, '[data-role="replanned"]')).includes('пересчитана'), 'объяснение «подсказка пересчитана»');
  check(await exists(page, '.c3d-overlay.c3d-show'), 'стрелка показывает ход новой подсказки');
  const chips1 = await page.eval('[...document.querySelectorAll("[data-role=hint-moves] .move")].map((e) => e.textContent)');
  check(chips1.length > 0, 'у новой подсказки есть ходы');
  // Новая подсказка ведёт к цели: проходим её шаг по кнопкам. По дороге — отмена хода по
  // подсказке (шаг назад, без пересчёта) и половина двойного хода (R2 = R R).
  const presses = [];
  let halfChecked = false;
  let undoChecked = false;
  for (let i = 0; i < chips1.length; i++) {
    const m = chips1[i];
    const { base, suffix } = splitMove(m);
    if (suffix === '2' && !halfChecked) {
      halfChecked = true;
      await pressPad(page, [base]);
      if (await exists(page, '[data-state="hint-2"]')) {
        check((await text(page, '[data-role="half"]') || '').includes('ещё раз'), `половина хода ${m} — «нажмите ${base} ещё раз»`);
        await page.eval('document.querySelector("[data-act=undo]").click()');
        check(await exists(page, '[data-state="hint-2"]') && !(await exists(page, '[data-role="half"]')) && !(await exists(page, '[data-role="replanned"]')),
          'отмена половины хода — подсказка на месте, без пересчёта');
      }
      await pressPad(page, [base, base]);
      presses.push(base, base);
    } else if (suffix !== '2' && !undoChecked && i === 0 && chips1.length > 1) {
      undoChecked = true;
      await pressPad(page, [m]);
      check(await page.eval('document.querySelectorAll("[data-role=hint-moves] .move.done").length') === 1, 'ход по подсказке отмечен');
      await page.eval('document.querySelector("[data-act=undo]").click()');
      check(await page.eval('document.querySelectorAll("[data-role=hint-moves] .move.done").length') === 0 && !(await exists(page, '[data-role="replanned"]')),
        'отмена хода по подсказке — шаг назад по ней, без пересчёта');
      await pressPad(page, [m]);
      presses.push(m);
    } else {
      const list = suffix === '2' ? [base, base] : [m];
      await pressPad(page, list);
      presses.push(...list);
    }
  }
  await waitState(page, applyMoves(s1, presses), 'шаг новой подсказки пройден', 20000);
  check(await exists(page, '[data-state="hint-1"] [data-role="step-done"]') || await exists(page, '[data-state="success"]'),
    'шаг пройден — «Шаг сделан 👍» и сразу цель следующего шага (без всплывашки поверх кнопок)');
  check(!(await exists(page, '.toast')), 'всплывающее сообщение не закрывает кнопку подсказки');
  check(stageDone(await stateOf(page), 'cross'), 'по пересчитанной подсказке крест цел');
  await shot(page, 'practice-replan-390', true);

  // Сломали крест → «Отменить последний ход» → подсказка сразу про следующий шаг.
  await press(page, '[data-act="reset"]');
  await waitState(page, s0, '«Сначала»');
  await pressPad(page, ['D']);
  await press(page, '[data-act="hint"]');
  if (await exists(page, '[data-act="undo-k"]')) {
    await press(page, '[data-act="undo-k"]');
    await waitState(page, s0, 'отмена по подсказке');
    check(await exists(page, '[data-state="hint-1"]') && !(await exists(page, '[data-act="undo-k"]')), 'после «Отменить последний ход» подсказка показывает следующий шаг');
    check(await page.eval('document.querySelector(".prc-hint[data-kind]").dataset.kind') === 'stage', 'подсказка — обычный шаг этапа');
  } else {
    notes.push('сломанный крест: подсказка без кнопки отмены (план продолжения)');
  }

  // Показанное решение не засчитывается; успех своими руками → счётчик обновлён сразу.
  await press(page, '[data-act="hint-hide"]').catch(() => {});
  await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  check(await text(page, '[data-role="practiced"]') === '', 'решение по показу — счётчик тренировок не растёт');
  await press(page, '[data-act="again"]');
  for (let guard = 0; guard < 40 && !(await exists(page, '[data-state="success"]')); guard++) {
    if (await exists(page, '[data-role="hint-moves"]')) {
      const left = await page.eval('[...document.querySelectorAll("[data-role=hint-moves] .move:not(.done)")].map((e) => e.textContent)');
      const list = left.flatMap((m) => (splitMove(m).suffix === '2' ? [splitMove(m).base, splitMove(m).base] : [m]));
      await pressPad(page, (await exists(page, '[data-role="half"]')) ? list.slice(1) : list);
      await page.waitFor('!document.querySelector(".screen .c3d-busy")', 15000).catch(() => {});
      await sleep(150);
    } else if (await exists(page, '[data-act="hint-moves"]')) await press(page, '[data-act="hint-moves"]');
    else if (await exists(page, '[data-act="hint"]')) await press(page, '[data-act="hint"]');
    else await sleep(200);
  }
  await page.waitFor('document.querySelector("[data-state=success]")', 15000).catch(() => {});
  check(await text(page, '[data-role="practiced"]') === 'тренировок: 1', 'после успеха своими руками — «тренировок: 1» сразу');

  // Кнопки в два ряда — одной строкой.
  for (const [w, hgt] of [[390, 844], [320, 640]]) {
    await openApp(page, '#/practice/yellowCross', { width: w, height: hgt });
    const tall = await page.eval(`[...document.querySelectorAll('.trn-actions .btn')].filter((b) => b.offsetParent).map((b) => [b.textContent.trim(), Math.round(b.getBoundingClientRect().height)]).filter(([, hh]) => hh > 50)`);
    check(tall.length === 0, `${w}px: кнопки «Показать решение» и «Новая задача» — в одну строку (${JSON.stringify(tall)})`);
    await press(page, '[data-act="solution"]');
    await page.waitFor('document.querySelector("[data-state=success]")', 40000);
    const tall2 = await page.eval(`[...document.querySelectorAll('[data-state=success] .trn-actions .btn')].map((b) => [b.textContent.trim(), Math.round(b.getBoundingClientRect().height)]).filter(([, hh]) => hh > 50)`);
    if (w >= 390) check(tall2.length === 0, `${w}px: кнопки после успеха — в одну строку (${JSON.stringify(tall2)})`);
    await shot(page, `practice-success-${w}`, true);
  }

  // Двойное касание «Урок по этапу» — один переход (экран открыт первым, по ссылке).
  await openApp(page, '#/practice/daisy', { direct: true });
  await press(page, '[data-act="solution"]');
  await page.waitFor('document.querySelector("[data-state=success]")', 40000);
  const e0 = page.errors.length;
  await page.eval('(() => { const b = document.querySelector("[data-act=lesson-success]"); b.click(); b.click(); })()');
  await page.waitFor('location.hash.startsWith("#/learn/")');
  await sleep(300);
  await tg(page, 'window.__tg.pressBack()');
  await page.waitFor('location.hash === "#/practice/daisy" && document.querySelector(".prc")');
  await tg(page, 'window.__tg.pressBack()');
  await sleep(400);
  check(await page.eval('location.pathname + location.hash') === '/index.html#/train', `двойное касание «Урок по этапу» — один переход: два «Назад» ведут к тренировкам (${await page.eval('location.href')})`);
  waiveForeign(page, e0, 'урок');
}

// ---------------------------------------------------------------------------

async function main() {
  mkdirSync(TMP, { recursive: true });
  const srv = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      page.listeners.push((msg) => {
        if (msg.method !== 'Page.javascriptDialogOpening') return;
        page.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      });
      const steps = [
        ['timer', () => timerChecks(page)],
        ['play', () => playChecks(page)],
        ['practice', () => practiceChecks(page)],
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
  console.log('✓ Доработки экранов тренировки в порядке');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
