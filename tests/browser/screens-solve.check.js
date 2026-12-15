// Проверка экрана «Сборка» (/solve) в настоящем headless Chrome, офлайн.
//   node tests/browser/screens-solve.check.js
// Порт 8804. Скриншоты — .tmp/screens-solve-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - полная сборка в режиме learn нажатиями «Готово»: после КАЖДОГО хода состояние 3D-кубика
//    равно состоянию решателя, на границе шагов — step.after, в конце — собранный кубик;
//    крупный ход, его описание, часть шага («Пиф-паф — 2-й раз из 3»), счётчик, «как держать»,
//    сохранение 'solveSession' после каждого хода; финал и countSolve('guided') ровно один раз;
//  - «Показать весь шаг», «Почему так?», «Назад» через границу шагов, клавиатура (пробел,
//    Enter, ←, →), «Попробую сам» с лестницей подсказок, «Покажи ходы», «Получилось ✓» и
//    сверка кубика с картинкой («Да, такой же»),
//    лист этапов с переходом в урок, лист «Что-то пошло не так?», справка;
//  - уход с экрана и возвращение (много раз): нет утечек кубиков, листов и слушателей;
//  - перезагрузка посреди сборки и продолжение по /solve?resume=1 с того же хода;
//  - режим fast целиком (короткое решение, сохранённое в сессии), countSolve('solve');
//  - пустое состояние, ошибка ввода, собранный кубик, уже законченная сборка, виртуальный
//    кубик, кубик из ctx.session; 320×640, тёмная тема, обычный браузер без Telegram,
//    «меньше движения».

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import {
  SOLVED, applyMoves, randomScramble, mulberry32, isSolved, isRotation, invertMoves,
} from '../../webapp/js/cube/model.js';
import { solveBeginner } from '../../webapp/js/cube/solver-beginner.js';
import {
  partInfo, moveWords, focusText, colorWord, STEPPER, stepperIndex, splitGoal, orientWords, leadRotations,
} from '../../webapp/js/screens/_solve-plan.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8804;
const BASE = `http://127.0.0.1:${PORT}`;
const PHONE = { width: 390, height: 844, mobile: true };
const SMALL = { width: 320, height: 640, mobile: true };

mkdirSync(TMP, { recursive: true });

const failures = [];
const notes = [];
const counters = { moves: 0, clicks: 0, keys: 0, screenshots: 0, navigations: 0 };
function check(cond, msg) {
  if (!cond) failures.push(msg);
  return Boolean(cond);
}

const STATE = applyMoves(SOLVED, randomScramble(25, mulberry32(42)));
const PLAN = solveBeginner(STATE);
if (!PLAN.ok) throw new Error('решатель не справился с тестовым кубиком');
const STEPS = PLAN.steps;
const OFFSETS = [];
let TOTAL = 0;
for (const s of STEPS) { OFFSETS.push(TOTAL); TOTAL += s.moves.length; }

// ---------- код в странице ----------
const READ = `(() => {
  const r = document.querySelector('.slv');
  const s = r && r.__slv;
  const q = (sel) => { const e = document.querySelector(sel); return e ? e.textContent.trim() : null; };
  const vis = (sel) => { const e = document.querySelector(sel); if (!e) return false; const cs = getComputedStyle(e);
    return !e.closest('[hidden]') && cs.display !== 'none' && cs.visibility !== 'hidden' && e.getClientRects().length > 0; };
  let sess = null; let progress = null;
  try { sess = JSON.parse(localStorage.getItem('cubecoach.solveSession')).v; } catch { sess = null; }
  try { progress = JSON.parse(localStorage.getItem('cubecoach.progress')).v; } catch { progress = null; }
  const deck = document.querySelector('.slv-deck');
  const cubeBox = document.querySelector('.slv-cube');
  return {
    hash: location.hash,
    has: Boolean(s),
    si: s ? s.stepIndex : null, mi: s ? s.moveIndex : null, pos: s ? s.pos : null, total: s ? s.total : null,
    shown: s ? s.shownStep : null, pi: s ? s.playerIndex : null, vi: s ? s.viewIndex : null, busy: s ? s.busy : null,
    cube: s ? s.cubeState : null, fin: s ? s.finished : null, final: s ? Boolean(s.final) : false,
    prev: s ? s.previewing : null, tryA: s ? s.tryActive : null, hint: s ? s.hintLevel : null,
    big: q('.slv-big'), words: q('.slv-words'), part: q('.slv-part'), count: q('.slv-count'),
    holds: [...document.querySelectorAll('.slv-hold-item > span')].map((e) => e.textContent.trim()),
    holdTurn: Boolean(document.querySelector('.slv-hold.turn')),
    holdLabels: [...document.querySelectorAll('.slv-hold-item small')].map((e) => e.textContent.trim()),
    holdAria: (() => { const e = document.querySelector('.slv-hold'); return e ? e.getAttribute('aria-label') : ''; })(),
    goal: q('.slv-goal'), stepTitle: q('.slv-step-title'),
    goalNote: (() => { const e = document.querySelector('.slv-goal-note'); return e && !e.hidden ? e.textContent.trim() : ''; })(),
    main: q('.slv-actions .slv-main'), side: q('.slv-actions .slv-side'),
    mainDisabled: Boolean(document.querySelector('.slv-actions .slv-main[disabled]')),
    notice: (() => { const n = document.querySelector('.slv-notice.show'); return n ? n.textContent.trim() : null; })(),
    stripVisible: vis('.slv-cube .player-strip'),
    hl: Boolean(document.querySelector('.slv-cube .c3d.c3d-hl')),
    deckH: deck ? Math.round(deck.getBoundingClientRect().height) : 0,
    cubeTop: cubeBox ? cubeBox.offsetTop : 0,
    sheets: document.querySelectorAll('.sheet-backdrop').length,
    cubes: document.querySelectorAll('.c3d').length,
    styles: document.querySelectorAll('style#scr-solve').length,
    title: q('#topbar-title'),
    sess, progress,
  };
})()`;

// ---------- помощники ----------
async function seed(page, { cube = null, settings = { speed: 3 }, extra = {}, view = PHONE } = {}) {
  await page.open(`${BASE}/icon.svg`, view);
  const lines = [];
  if (cube) lines.push(`put('cube', { state: ${JSON.stringify(cube)}, at: t });`);
  lines.push(`put('settings', ${JSON.stringify(settings)});`);
  for (const [k, v] of Object.entries(extra)) lines.push(`put(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
  await page.eval(`(() => { localStorage.clear(); const t = Date.now();
    const put = (k, v) => localStorage.setItem('cubecoach.' + k, JSON.stringify({ v, t }));
    ${lines.join('\n')} return true; })()`);
}

async function openApp(page, hash, view = PHONE) {
  await page.open(`${BASE}/icon.svg`, view); // настоящая загрузка страницы, а не смена hash
  await page.open(`${BASE}/index.html#${hash}`, view);
  counters.navigations += 1;
}

async function read(page) {
  return page.eval(READ);
}

async function until(page, fn, what, timeout = 8000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    last = await read(page);
    if (fn(last)) return last;
    await page.sleep(25);
  }
  throw new Error(`не дождались: ${what} (последнее: si=${last && last.si} mi=${last && last.mi} pi=${last && last.pi} shown=${last && last.shown} busy=${last && last.busy} hash=${last && last.hash})`);
}

// В «Попробую сам» картинка — уже после поворотов кубика в начале шага (viewIndex ≥ mi).
const synced = (s) => s.has && !s.busy && (s.final || (s.shown === s.si && s.pi === (s.vi == null ? s.mi : s.vi)));
const settle = (page, timeout) => until(page, synced, 'кубик догнал экран', timeout);

async function click(page, selector) {
  await page.click(selector);
  counters.clicks += 1;
}

const KEYS = {
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
};
async function press(page, name) {
  await page.eval('document.activeElement && document.activeElement.blur && document.activeElement.blur(), true');
  const k = KEYS[name];
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.windowsVirtualKeyCode });
  counters.keys += 1;
  await page.sleep(40);
}

async function shot(page, name) {
  await page.sleep(120);
  await page.screenshot(path.join(TMP, `screens-solve-${name}.png`));
  counters.screenshots += 1;
}

/** Ошибки страницы: свои — провал, ошибки чужих экранов (куда мы переходили) — заметка. */
function takeErrors(page, label) {
  const errs = page.errors.splice(0);
  for (const e of errs) {
    const mine = /screens\/solve\.js|_solve-/.test(e);
    const foreign = /screens\/(?!solve)[\w-]+\.js/.test(e) || /dynamically imported module/.test(e);
    if (!mine && foreign) notes.push(`${label}: ошибка чужого экрана (не solve): ${e.split('\n')[0]}`);
    else failures.push(`${label}: ошибка в консоли: ${e.split('\n').slice(0, 3).join(' | ')}`);
  }
}

function expectedPart(step, mi) {
  const move = step.moves[mi];
  if (step.stage === 'orient' && isRotation(move)) return 'Возьмите кубик так';
  if (isRotation(move)) return 'Поверните весь кубик';
  const p = partInfo(step, mi);
  return p ? p.text : '';
}

/** Проверить экран в позиции (si, mi) по плану решателя. */
function verifyPosition(s, label, steps = STEPS, offsets = OFFSETS, total = TOTAL, learn = true) {
  const step = steps[s.si];
  if (!check(step, `${label}: нет шага ${s.si}`)) return;
  const move = step.moves[s.mi];
  const expected = applyMoves(step.before, step.moves.slice(0, s.mi));
  check(s.cube === expected, `${label}: кубик на экране не совпадает с решателем (шаг ${s.si}, ход ${s.mi})`);
  if (s.mi === 0 && s.si > 0) check(s.cube === steps[s.si - 1].after, `${label}: на границе шагов кубик не равен step.after (шаг ${s.si - 1})`);
  // Шаг «как держать кубик»: вместо относительного z2 — значок и каким кубик должен стать.
  const orient = learn && step.stage === 'orient' && isRotation(move);
  check(orient ? s.big === '' : s.big === move, `${label}: крупный ход «${s.big}», ждали «${orient ? '(значок)' : move}»`);
  check(s.words === (orient ? orientWords(step) : moveWords(move)), `${label}: описание хода «${s.words}»`);
  if (learn) check(s.part === expectedPart(step, s.mi), `${label}: часть «${s.part}», ждали «${expectedPart(step, s.mi)}»`);
  check(s.count === `Ход ${offsets[s.si] + s.mi + 1} из ${total}`, `${label}: счётчик «${s.count}»`);
  const g = splitGoal(step.goal);
  check(s.goal === g.main && s.goalNote === g.note, `${label}: цель «${s.goal}» / «${s.goalNote}»`);
  if (!isRotation(move)) {
    check(!s.holdTurn && s.holdLabels[0] === 'Сверху' && /^Держите кубик так/.test(s.holdAria), `${label}: «Держите» в режиме поворота без поворота`);
    check(s.holds[0] === colorWord(expected[4]) && s.holds[1] === colorWord(expected[22]),
      `${label}: «как держать» ${s.holds.join('/')} ≠ центры кубика`);
    if (s.mi >= step.moves.findIndex((m) => !isRotation(m))) {
      check(s.holds[0] === colorWord(step.hold.U) && s.holds[1] === colorWord(step.hold.F),
        `${label}: «как держать» ${s.holds.join('/')} ≠ step.hold ${step.hold.U}/${step.hold.F}`);
    }
  } else {
    check(s.holdTurn && /^Поверните весь кубик/.test(s.holdAria || '') && s.holdLabels[0] === 'Теперь сверху' && s.holdLabels[1] === 'Теперь к себе',
      `${label}: перед поворотом кубика нет «Поверните весь кубик» / «Теперь сверху»`);
  }
  check(s.sess && s.sess.stepIndex === s.si && s.sess.moveIndex === s.mi && s.sess.finished === false,
    `${label}: solveSession не сохранила позицию (${s.sess && s.sess.stepIndex}/${s.sess && s.sess.moveIndex})`);
  check(s.sess && s.sess.index === offsets[s.si] + s.mi && s.sess.total === total, `${label}: solveSession.index/total неверны`);
  check(s.styles === 1, `${label}: стиль экрана вставлен ${s.styles} раз`);
  check(s.cubes === 1, `${label}: на странице ${s.cubes} 3D-кубиков (утечка?)`);
}

// ---------- сценарии ----------

/** Полная сборка learn: все ходы нажатиями, по пути — все кнопки и режимы. */
async function learnFullSolve(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light', confirm: true }));
  await seed(page, { cube: STATE });
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  check(s.title === 'Собираем кубик', `learn: заголовок «${s.title}»`);
  check(s.si === 0 && s.mi === 0, 'learn: начало не с первого хода');
  check(await page.eval(`document.querySelectorAll('.slv-stepper .slv-cell').length`) === 8, 'learn: в шкале не 8 этапов');
  check(await page.eval(`document.querySelector('.slv-stepper .slv-cell.current') === document.querySelectorAll('.slv-stepper .slv-cell')[0]`), 'learn: текущий этап не первый');
  check(/Этап 1 из 8/.test(await page.eval(`document.querySelector('.slv-stage-name').textContent`)), 'learn: нет «Этап 1 из 8»');
  check(await page.eval(`window.__tg.count('enableClosingConfirmation')`) >= 1, 'learn: не включено подтверждение закрытия');
  check(s.mainDisabled === false && s.main === 'Готово ✓', `learn: нет активной кнопки «Готово ✓» (${s.main})`);
  check(await page.eval(`document.querySelector('[data-action="back"]').disabled`), 'learn: «Назад» на первом ходу должна быть неактивна');
  await page.waitFor(`getComputedStyle(document.getElementById('screen')).transform === 'none'`, 3000); // анимация появления экрана
  check(await page.eval(`(() => { const r = document.querySelector('.slv-deck').getBoundingClientRect(); return Math.abs(r.bottom - innerHeight) < 2; })()`),
    'learn: нижняя панель с «Готово» не прижата к низу экрана');
  // Крупные кнопки
  const small = await page.eval(`[...document.querySelectorAll('.slv button, .topbar-actions button')].filter((b) => b.offsetParent && !b.closest('.player-strip'))
    .map((b) => { const r = b.getBoundingClientRect(); return { a: b.dataset.action || b.textContent.trim().slice(0, 20), w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter((x) => x.h < 44 || x.w < 44)`);
  check(small.length === 0, `learn: мелкие кнопки (<44 px): ${JSON.stringify(small)}`);
  await shot(page, 'learn-390-start');

  // Первая подсказка-памятка закрывается и больше не показывается
  check(await page.eval(`Boolean(document.querySelector('[data-note="tip"]'))`), 'learn: нет памятки для нового человека');
  await click(page, '[data-action="tip-ok"]');
  check(await page.eval(`!document.querySelector('[data-note="tip"]') && JSON.parse(localStorage.getItem('cubecoach.solveTipSeen')).v === true`), 'learn: памятка не закрылась или не запомнилась');

  // Справка в шапке
  await click(page, '.topbar-actions [data-action="help"]');
  await until(page, (x) => x.sheets === 1, 'лист справки');
  check(await page.eval(`/Как это работает/.test(document.querySelector('.sheet').textContent)`), 'learn: в справке нет заголовка');
  await shot(page, 'learn-help');
  await click(page, '.sheet [data-action="close"]');
  await until(page, (x) => x.sheets === 0, 'справка закрылась');

  // Лист этапов: тап по третьему кружку, переключение этапа, «Открыть урок»
  // (как человек — когда закрытый лист справки уже ушёл: уходя, он ещё ловит касания).
  await page.waitFor("!document.querySelector('.sheet-closing')", 2000).catch(() => {});
  await page.eval(`(() => { const b = document.querySelector('.slv-stepper'); b.scrollIntoView({ block: 'center' }); return true; })()`);
  const box = await page.eval(`(() => { const r = document.querySelector('.slv-stepper').getBoundingClientRect(); return { x: r.left + r.width * (2.5 / 8), y: r.top + r.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }
  counters.clicks += 1;
  await until(page, (x) => x.sheets === 1, 'лист этапов');
  const sheet1 = await page.eval(`document.querySelector('.sheet').textContent`);
  check(sheet1.includes(STEPPER[2].title) && sheet1.includes(STEPPER[2].goal) && sheet1.includes('Впереди'), 'learn: тап по 3-му кружку не открыл этап «Белые углы»');
  await shot(page, 'learn-stages-sheet');
  await click(page, `.sheet [data-stage="${STEPPER[0].id}"]`);
  const sheet2 = await page.eval(`document.querySelector('.sheet').textContent`);
  check(sheet2.includes(STEPPER[0].goal) && sheet2.includes('Сейчас вы здесь'), 'learn: выбор этапа в листе не сработал');
  await click(page, '.sheet [data-action="open-lesson"]');
  s = await until(page, (x) => x.hash === `#/learn/${STEPPER[0].lesson}` && x.sheets === 0 && !x.has, 'переход в урок этапа');
  await page.sleep(400);
  takeErrors(page, 'урок этапа');
  await page.eval(`history.back(), true`);
  s = await settle(page, 8000);
  check(s.si === 0 && s.mi === 0, 'learn: после урока помощник не вернулся к тому же ходу');
  takeErrors(page, 'возврат из урока');

  const specials = new Set();
  const once = (key) => (specials.has(key) ? false : (specials.add(key), true));
  const firstStepOf = (stage) => STEPS.findIndex((x) => x.stage === stage);
  const sexy3 = STEPS.findIndex((x) => x.alg && x.alg.id === 'sexy' && x.alg.times >= 3);
  const previewStep = STEPS.findIndex((x) => x.moves.length >= 6 && x.stage === 'corners');
  const tryStep = firstStepOf('middle');
  const keysStep = STEPS.findIndex((x, i) => i > previewStep && x.moves.length >= 4);
  const undoStep = firstStepOf('cross') + 1;
  const troubleStep = firstStepOf('corners');
  const navStep = firstStepOf('yellowCornersPos') > 0 ? firstStepOf('yellowCornersPos') : STEPS.length - 3;
  const reloadStep = STEPS.length - 2;
  let deckHeights = new Map();
  let lastTryNote = null;
  let guard = 0;

  for (;;) {
    if (++guard > TOTAL * 3 + 200) { failures.push('learn: сборка не закончилась (зацикливание?)'); break; }
    s = await settle(page);
    if (s.fin) break;
    const label = `learn ${s.si}/${s.mi}`;
    if (!s.tryA) verifyPosition(s, label);
    const step = STEPS[s.si];

    // Высота нижней панели не прыгает между ходами одного шага (кроме поворотов кубика)
    if (!s.tryA && !isRotation(step.moves[s.mi])) {
      const k = s.si;
      if (!deckHeights.has(k)) deckHeights.set(k, s.deckH);
      else check(Math.abs(deckHeights.get(k) - s.deckH) <= 1, `${label}: высота нижней панели прыгнула ${deckHeights.get(k)} → ${s.deckH}`);
    }

    if (s.si === sexy3 && s.mi === step.parts.find((p) => /×/.test(p.label)).from + 5 && once('sexy')) {
      check(/2-й раз из \d/.test(s.part), `${label}: нет «2-й раз из N» в части (${s.part})`);
      await shot(page, 'learn-390-mid');
    }

    if (s.si === previewStep && s.mi === 1 && once('preview')) {
      const before = s;
      await click(page, '[data-action="preview"]');
      await until(page, (x) => x.prev && x.pi > before.mi, 'показ шага начался', 4000);
      await shot(page, 'learn-preview');
      check(await page.eval(`document.querySelector('[data-action="preview"]').getAttribute('aria-pressed') === 'true'`), 'preview: кнопка не нажата');
      const back = await until(page, (x) => !x.prev && x.pi === before.mi && !x.busy, 'показ закончился и кубик вернулся к ходу', 15000);
      check(back.si === before.si && back.mi === before.mi && back.cube === before.cube, 'preview: после показа позиция или кубик не вернулись');
      // «Почему так?»
      await click(page, '[data-action="why"]');
      const why = await page.eval(`(() => { const e = document.querySelector('#slv-explain'); return { hidden: e.hidden, text: e.textContent, alg: Boolean(e.querySelector('.slv-alg')), lesson: Boolean(e.querySelector('[data-action="lesson"]')), exp: document.querySelector('[data-action="why"]').getAttribute('aria-expanded') }; })()`);
      check(!why.hidden && why.exp === 'true', 'why: объяснение не открылось');
      check(why.text.includes(step.explain.slice(0, 25).replace(/\*\*/g, '')) || why.text.length > 40, 'why: нет текста объяснения');
      if (step.alg) check(why.alg && why.text.includes('Пиф-паф'), 'why: нет карточки алгоритма');
      check(why.lesson, 'why: нет ссылки на урок');
      await page.eval(`document.querySelector('#slv-explain').scrollIntoView({ block: 'center' }), true`);
      await shot(page, 'learn-why');
      await click(page, '[data-action="why"]');
      check(await page.eval(`document.querySelector('#slv-explain').hidden`), 'why: объяснение не закрылось');
      continue;
    }

    if (s.si === undoStep && s.mi === 0 && once('undo')) {
      const prevLen = STEPS[s.si - 1].moves.length;
      await click(page, '[data-action="back"]');
      const u = await settle(page);
      check(u.si === undoStep - 1 && u.mi === prevLen - 1, `undo: «Назад» через границу шага дал ${u.si}/${u.mi}`);
      verifyPosition(u, 'undo через границу');
      check(u.notice && /верните|обратно/.test(u.notice), `undo: нет подсказки, как вернуть ход (${u.notice})`);
      check(u.sess.stepIndex === u.si && u.sess.moveIndex === u.mi, 'undo: сессия не сохранилась');
      await shot(page, 'learn-undo');
      await click(page, '[data-action="done"]');
      const r = await settle(page);
      check(r.si === undoStep && r.mi === 0, 'undo: «Готово» не вернул на следующий шаг');
      continue;
    }

    if (s.si === keysStep && s.mi === 0 && once('keys')) {
      await press(page, 'ArrowRight');
      let k = await settle(page);
      check(k.si === keysStep && k.mi === 1, `keys: → дал ${k.si}/${k.mi}`);
      await press(page, 'ArrowLeft');
      k = await settle(page);
      check(k.si === keysStep && k.mi === 0, `keys: ← дал ${k.si}/${k.mi}`);
      await press(page, 'Space');
      k = await settle(page);
      check(k.si === keysStep && k.mi === 1, `keys: пробел дал ${k.si}/${k.mi}`);
      await press(page, 'Enter');
      k = await settle(page);
      check(k.si === keysStep && k.mi === 2, `keys: Enter дал ${k.si}/${k.mi}`);
      verifyPosition(k, 'keys');
      continue;
    }

    if (s.si === troubleStep && s.mi === 3 && once('trouble')) {
      await click(page, '[data-action="trouble"]');
      await until(page, (x) => x.sheets === 1, 'лист «Что-то пошло не так?»');
      check(await page.eval(`document.querySelectorAll('.sheet .list .list-item').length`) === 3, 'trouble: не три варианта');
      await shot(page, 'learn-trouble');
      await click(page, '.sheet .list .list-item:nth-child(1)');
      const extra = await page.eval(`document.querySelector('.sheet').textContent`);
      const lastMove = step.moves[2];
      check(extra.includes('Лишний ход') && extra.includes(lastMove), `trouble: нет последнего хода ${lastMove} в «лишнем ходе»`);
      await click(page, '.sheet [data-action="trouble-back"]');
      await click(page, '.sheet .list .list-item:nth-child(3)');
      const inv = await page.eval(`[...document.querySelectorAll('.sheet [data-info="inverse"] .move')].map((m) => m.textContent)`);
      check(JSON.stringify(inv) === JSON.stringify(invertMoves(step.moves.slice(0, 3))), `trouble: обратные ходы ${inv.join(' ')}`);
      await shot(page, 'learn-trouble-restart');
      await click(page, '.sheet [data-action="restart"]');
      const r = await settle(page);
      check(r.sheets === 0 && r.si === troubleStep && r.mi === 0 && r.cube === step.before, 'trouble: шаг не начался заново');
      // «Кубик не похож на картинку» → ввод кубика
      await click(page, '[data-action="trouble"]');
      await until(page, (x) => x.sheets === 1, 'лист снова');
      await click(page, '.sheet .list .list-item:nth-child(2)');
      check(/продолжу/.test(await page.eval(`document.querySelector('.sheet').textContent`)), 'trouble: нет обещания продолжить с нового положения');
      await click(page, '.sheet [data-action="reenter"]');
      await until(page, (x) => x.hash === '#/cube' && x.sheets === 0, 'переход к вводу кубика');
      await page.sleep(300);
      takeErrors(page, 'экран /cube');
      await page.eval(`location.hash = '#/solve?mode=learn', true`);
      const back = await settle(page);
      check(back.si === troubleStep && back.mi === 0, 'trouble: после возврата позиция потерялась');
      continue;
    }

    if (s.si === tryStep && s.mi === 0 && once('try')) {
      await click(page, '[data-action="try"]');
      let t = await until(page, (x) => x.tryA, 'режим «Попробую сам»');
      check(/Получилось/.test(t.main) && /Покажи ходы/.test(t.side), `try: кнопки ${t.main} / ${t.side}`);
      check(!t.stripVisible, 'try: лента ходов видна в режиме «Попробую сам»');
      check(!t.hl, 'try: деталь подсвечена до первой подсказки');
      check(t.sess.tryMode === true, 'try: режим не сохранился в сессии');
      check(await page.eval(`!document.querySelector('.slv-cube .c3d-arrow')`), 'try: на кубике видна стрелка хода');
      await click(page, '[data-action="hint-1"]');
      t = await read(page);
      check(t.hl, 'try: подсказка 1 не подсветила деталь');
      const h1 = await page.eval(`document.querySelector('[data-hint="1"]').textContent`);
      check(h1.includes(focusText(step)), `try: подсказка 1 «${h1}» без «${focusText(step)}»`);
      await click(page, '[data-action="hint-2"]');
      const h2 = await page.eval(`document.querySelector('[data-hint="2"]').textContent`);
      check(h2.includes('План') && (!step.alg || h2.includes('Ребро')), `try: подсказка 2 «${h2.slice(0, 80)}»`);
      check(await page.eval(`!document.querySelector('[data-action="hint-3"]').disabled`), 'try: третья ступень недоступна после второй');
      await page.eval(`document.querySelector('.slv-hints').scrollIntoView({ block: 'center' }), true`);
      await shot(page, 'learn-try');
      // «Получилось» → сверка кубика с картинкой (кубик step.after с двух сторон); шаг пока тот же
      await click(page, '[data-action="got-it"]');
      t = await until(page, (x) => x.sheets === 1, 'лист сверки кубика');
      const chk = await page.eval(`(() => { const sh = document.querySelector('.sheet [data-sheet="check"]');
        return sh && { text: sh.textContent, cubes: sh.querySelectorAll('.c3d').length, states: [...sh.querySelectorAll('.cube-stage')].length }; })()`);
      check(chk && /Ваш кубик такой же\?/.test(chk.text) && chk.cubes === 2, `try: нет листа сверки с двумя кубиками: ${chk && chk.text.slice(0, 60)}`);
      check(t.si === tryStep, 'try: «Получилось» перешёл к следующему шагу до сверки');
      await shot(page, 'learn-try-check');
      await page.sleep(400); // кнопки листа сверки первые 350 мс не нажимаются (двойное касание)
      await click(page, '.sheet [data-action="check-yes"]');
      t = await settle(page);
      const nextStep = STEPS[tryStep + 1];
      const nextView = applyMoves(nextStep.before, nextStep.moves.slice(0, leadRotations(nextStep)));
      check(t.si === tryStep + 1 && t.mi === 0 && nextStep.before === step.after && t.cube === nextView,
        `try: «Да, такой же» не перешёл к следующему шагу (${t.si}/${t.mi}) или картинка не в хвате карточки`);
      check(t.cubes === 1 && t.sheets === 0, `try: после сверки кубиков ${t.cubes}, листов ${t.sheets}`);
      check(t.tryA && t.hint === 0, 'try: на следующем шаге режим «Попробую сам» не сохранился');
      check(t.notice && /Отлично|Этап/.test(t.notice), `try: нет похвалы (${t.notice})`);
      lastTryNote = t.notice;
      // «Покажи ходы» на следующем шаге — пройдём его по ходам
      await click(page, '[data-action="reveal"]');
      t = await read(page);
      check(!t.tryA && t.main === 'Готово ✓' && t.stripVisible, 'try: «Покажи ходы» не показал ходы');
      verifyPosition(t, 'try reveal');
      continue;
    }
    if (s.si === tryStep + 2 && s.mi === 0 && specials.has('try') && once('try-off')) {
      check(s.tryA, 'try: после показанного шага следующий не в режиме «Попробую сам»');
      await click(page, '[data-action="try"]');
      const t = await until(page, (x) => !x.tryA, 'режим «Попробую сам» выключен');
      verifyPosition(t, 'try off');
      check(t.sess.tryMode === false, 'try: выключение не сохранилось');
      continue;
    }

    if (s.si === navStep && s.mi === 1 && once('nav')) {
      const at = s;
      for (let i = 0; i < 5; i++) {
        await page.eval(`location.hash = '#/learn', true`);
        await until(page, (x) => !x.has && x.hash === '#/learn' && x.sheets === 0, 'ушли в уроки');
        await page.sleep(150);
        takeErrors(page, 'экран /learn');
        await page.eval(`location.hash = '#/solve?mode=learn', true`);
        const b = await settle(page);
        check(b.si === at.si && b.mi === at.mi && b.cube === at.cube, `nav ${i}: позиция после возврата ${b.si}/${b.mi}`);
        check(b.cubes === 1 && b.sheets === 0 && b.styles === 1, `nav ${i}: утечка (кубиков ${b.cubes}, листов ${b.sheets}, стилей ${b.styles})`);
      }
      // Кнопка «Назад» Telegram → уходим, прогресс сохранён
      await page.eval(`window.__tg.pressBack(), true`);
      await until(page, (x) => !x.has && x.hash !== '#/solve?mode=learn', 'кнопка «Назад» Telegram увела с экрана');
      check(await page.eval(`window.__tg.count('disableClosingConfirmation')`) >= 1, 'nav: при уходе не выключено подтверждение закрытия');
      await page.sleep(200);
      takeErrors(page, 'после кнопки «Назад»');
      await page.eval(`location.hash = '#/solve?mode=learn', true`);
      await settle(page);
      // Один → — ровно один ход (нет двойных слушателей клавиатуры)
      await press(page, 'ArrowRight');
      const one = await settle(page);
      check(one.si === at.si && one.mi === at.mi + 1, `nav: → после возвратов сдвинул на ${one.mi - at.mi} хода`);
      continue;
    }

    if (s.si === reloadStep && s.mi === 1 && once('reload')) {
      const at = s;
      await openApp(page, '/solve?resume=1');
      const r = await settle(page, 15000);
      check(r.si === at.si && r.mi === at.mi && r.cube === at.cube, `reload: продолжили с ${r.si}/${r.mi}, ждали ${at.si}/${at.mi}`);
      const n = await until(page, (x) => x.notice, 'сообщение о продолжении', 3000).catch(() => r);
      check(n.notice && n.notice.includes(`Продолжаем с хода ${OFFSETS[at.si] + at.mi + 1}`), `reload: нет «Продолжаем с хода…» (${n.notice})`);
      check(await page.eval(`window.__tg.count('enableClosingConfirmation')`) >= 1, 'reload: не включено подтверждение закрытия');
      await shot(page, 'learn-resume');
      continue;
    }

    // Обычный ход
    const before = await page.eval(`window.__tg.calls.filter((c) => c[0] === 'haptic.impact' && c[1] === 'light').length`);
    await click(page, '[data-action="done"]');
    counters.moves += 1;
    const after = await page.eval(`window.__tg.calls.filter((c) => c[0] === 'haptic.impact' && c[1] === 'light').length`);
    check(after > before, `${label}: нет вибрации на «Готово»`);
    if (s.mi === step.moves.length - 1 && s.si < STEPS.length - 1) {
      const n = await until(page, (x) => x.notice && /Готово|Этап/.test(x.notice), 'похвала после шага', 3000).catch(() => null);
      check(n && /Готово|Этап/.test(n.notice), `${label}: после шага нет «Готово: …» (${n && n.notice})`);
      if (n && /Этап/.test(n.notice) && once('stage-done-shot')) await shot(page, 'learn-stage-done');
    }
    if (s.si === STEPS.length - 1 && s.mi === step.moves.length - 1) {
      // Последний ход: успеть увидеть собранный кубик до финала
      const end = await until(page, (x) => x.fin && (x.final || (!x.busy && x.pi === step.moves.length)), 'последний ход доигран', 5000);
      check(isSolved(end.cube), 'learn: в конце 3D-кубик не собран');
      check(end.cube === STEPS[STEPS.length - 1].after, 'learn: в конце кубик не равен after последнего шага');
    }
  }

  check(['sexy', 'preview', 'undo', 'keys', 'trouble', 'try', 'try-off', 'nav', 'reload'].every((k) => specials.has(k)),
    `learn: не все проверки выполнены: ${[...specials].join(', ')}`);
  void lastTryNote;

  // Финал
  s = await until(page, (x) => x.final, 'финал', 6000);
  const fin = await page.eval(`(() => { const f = document.querySelector('.slv-final'); return f && { text: f.textContent, focus: document.activeElement && document.activeElement.textContent,
    moves: document.querySelector('[data-stat="moves"] b').textContent, time: document.querySelector('[data-stat="time"] b').textContent,
    buttons: [...f.querySelectorAll('button')].map((b) => b.dataset.action) }; })()`);
  check(fin && fin.text.includes('Кубик собран! 🎉'), 'finale: нет «Кубик собран! 🎉»');
  check(fin && fin.moves === String(TOTAL), `finale: ходов ${fin && fin.moves}, ждали ${TOTAL}`);
  check(fin && /\d+ (с|мин)/.test(fin.time), `finale: время «${fin && fin.time}»`);
  check(fin && ['again', 'timer', 'learn'].every((a) => fin.buttons.includes(a)), 'finale: не все кнопки');
  check(isSolved(s.cube), 'finale: кубик в финале не собран');
  check(s.progress && s.progress.solves === 1 && s.progress.guided === 1, `finale: countSolve('guided') записан неверно: ${JSON.stringify(s.progress)}`);
  check(s.sess && s.sess.finished === true && s.sess.counted === true && s.sess.index === TOTAL, 'finale: solveSession не помечена законченной');
  check(await page.eval(`window.__tg.calls.some((c) => c[0] === 'haptic.notify' && c[1] === 'success')`), 'finale: нет вибрации успеха');
  check(await page.eval(`window.__tg.calls.filter((c) => c[0].endsWith('ClosingConfirmation')).pop()[0] === 'disableClosingConfirmation'`), 'finale: подтверждение закрытия не выключено');
  check(await page.eval(`Boolean(document.querySelector('.confetti'))`), 'finale: нет праздника');
  await shot(page, 'learn-finale');

  // Повторное открытие не засчитывает сборку второй раз
  await openApp(page, '/solve?resume=1');
  let again = await until(page, (x) => /уже собрали/.test(x.title + ' ' + (x.goal || '')) || true, 'экран после финала');
  await page.waitFor(`document.querySelector('.slv-empty')`);
  const msg = await page.eval(`document.querySelector('.slv-empty').textContent`);
  check(msg.includes('Этот кубик вы уже собрали'), `после финала resume показал: ${msg.slice(0, 80)}`);
  again = await read(page);
  check(again.progress.solves === 1 && again.progress.guided === 1, 'resume после финала засчитал сборку второй раз');
  await shot(page, 'finished-before');
  await openApp(page, '/solve?mode=learn');
  await page.waitFor(`document.querySelector('.slv-empty [data-action="again"]')`);
  await click(page, '.slv-empty [data-action="again"]');
  const restart = await settle(page);
  check(restart.si === 0 && restart.mi === 0 && restart.count === `Ход 1 из ${TOTAL}` && restart.sess.finished === false, '«Пройти эту сборку ещё раз» не начал заново');
  check(restart.progress.solves === 1, 'новая сборка того же кубика изменила счётчик заранее');
  takeErrors(page, 'learn');
}

/** Финальные кнопки ведут куда надо (финал получаем быстро — через «Попробую сам»). */
async function finaleButtons(page, view, scheme, shotPrefix) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: scheme, confirm: true }));
  await page.colorScheme(scheme);
  await seed(page, { cube: STATE, view, extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn', view);
  let s = await settle(page, 15000);
  verifyPosition(s, `${shotPrefix} старт`);
  await shot(page, `${shotPrefix}-start`);
  const overflow = await page.eval(`(() => { const out = []; for (const e of document.querySelectorAll('.slv *')) { if (e.closest('.player-strip, .c3d')) continue;
    const r = e.getBoundingClientRect(); if (r.width && (r.right > innerWidth + 1 || r.left < -1)) out.push(e.className || e.tagName); } return out.slice(0, 5); })()`);
  check(overflow.length === 0, `${shotPrefix}: элементы вылезают за край: ${overflow.join(', ')}`);
  check(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), `${shotPrefix}: горизонтальная прокрутка`);
  await click(page, '[data-action="try"]');
  await until(page, (x) => x.tryA, 'режим «Попробую сам»');
  await click(page, '[data-action="hint-1"]');
  await click(page, '[data-action="hint-2"]');
  await shot(page, `${shotPrefix}-try`);
  await click(page, '[data-action="stages"]');
  await until(page, (x) => x.sheets === 1, 'лист этапов');
  await shot(page, `${shotPrefix}-stages`);
  await page.eval(`document.querySelector('.sheet [data-action="close"]').click(), true`);
  await until(page, (x) => x.sheets === 0, 'лист закрылся');
  const progressBefore = (await read(page)).progress;
  for (let i = 0; i < STEPS.length + 2; i++) {
    s = await read(page);
    if (s.final) break;
    await click(page, '[data-action="got-it"]');
    await page.sleep(30);
    // Шаг с ходами по граням — сначала сверка кубика с картинкой
    if (await page.eval(`Boolean(document.querySelector('.sheet [data-action="check-yes"]'))`)) {
      if (i === 2) await shot(page, `${shotPrefix}-check`);
      await page.sleep(400); // кнопки листа сверки первые 350 мс не нажимаются
      await click(page, '.sheet [data-action="check-yes"]');
      await until(page, (x) => x.sheets === 0, 'лист сверки закрылся');
    }
  }
  s = await until(page, (x) => x.final, 'финал после «Получилось»', 6000);
  check(isSolved(s.cube), `${shotPrefix}: в финале кубик не собран`);
  const solvesBefore = (progressBefore && progressBefore.solves) || 0;
  check(s.progress.solves === solvesBefore + 1, `${shotPrefix}: countSolve не ровно один раз`);
  await shot(page, `${shotPrefix}-finale`);
  return s;
}

async function fastFullSolve(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light', confirm: true }));
  await page.colorScheme('light');
  await seed(page, { cube: STATE, extra: { solveTipSeen: true, progress: { lessons: {}, practice: {}, solves: 4, guided: 2 } } });
  await openApp(page, '/solve?mode=fast');
  const waitShot = await page.eval(`Boolean(document.querySelector('.slv-wait'))`);
  if (waitShot) await shot(page, 'fast-wait');
  let s = await settle(page, 30000);
  check(s.title === 'Быстрая сборка', `fast: заголовок «${s.title}»`);
  const moves = s.sess && s.sess.moves;
  check(Array.isArray(moves) && moves.length > 0 && moves.length <= 30, `fast: ходы не сохранены в сессии (${moves && moves.length})`);
  check(isSolved(applyMoves(STATE, moves)), 'fast: сохранённое решение не собирает кубик');
  check(!(await page.eval(`Boolean(document.querySelector('.slv-stepper'))`)), 'fast: в быстром режиме не должно быть этапов');
  check(!(await page.eval(`Boolean(document.querySelector('[data-action="why"]'))`)), 'fast: «Почему так?» в быстром режиме');
  const fsteps = [{ moves, before: STATE, after: applyMoves(STATE, moves), goal: s.goal, hold: { U: STATE[4], F: STATE[22] }, parts: [] }];
  check(s.holds[0] === colorWord(STATE[4]) && s.holds[1] === colorWord(STATE[22]), 'fast: «как держать» не по центрам ввода');
  await shot(page, 'fast-390');
  let guard = 0;
  let didReload = false;
  let didPreview = false;
  let didUndo = false;
  for (;;) {
    if (++guard > moves.length * 3 + 20) { failures.push('fast: сборка не закончилась'); break; }
    s = await settle(page);
    if (s.fin) break;
    verifyPosition(s, `fast ${s.mi}`, fsteps, [0], moves.length, false);
    if (s.mi === 3 && !didPreview) {
      didPreview = true;
      await click(page, '[data-action="preview"]');
      await until(page, (x) => x.prev, 'показ всего решения', 3000);
      await click(page, '[data-action="preview"]'); // остановить
      const b = await settle(page);
      check(!b.prev && b.mi === 3 && b.cube === s.cube, 'fast: «Остановить показ» не вернул кубик');
      continue;
    }
    if (s.mi === 5 && !didUndo) {
      didUndo = true;
      await click(page, '[data-action="back"]');
      const b = await settle(page);
      check(b.mi === 4, 'fast: «Назад» не вернул ход');
      continue;
    }
    if (s.mi === 7 && !didReload) {
      didReload = true;
      await openApp(page, '/solve?resume=1');
      const r = await settle(page, 15000);
      check(r.mi === 7 && JSON.stringify(r.sess.moves) === JSON.stringify(moves) && r.cube === s.cube, `fast: после перезагрузки ${r.mi}, решение то же: ${JSON.stringify(r.sess.moves) === JSON.stringify(moves)}`);
      continue;
    }
    await click(page, '[data-action="done"]');
    counters.moves += 1;
    if (s.mi === moves.length - 1) {
      const end = await until(page, (x) => x.fin && (x.final || (!x.busy && x.pi === moves.length)), 'последний ход', 5000);
      check(isSolved(end.cube), 'fast: в конце 3D-кубик не собран');
    }
  }
  check(didReload && didPreview && didUndo, 'fast: не все проверки выполнены');
  s = await until(page, (x) => x.final, 'финал fast', 6000);
  check(isSolved(s.cube), 'fast: в финале кубик не собран');
  check(s.progress.solves === 5 && s.progress.guided === 2, `fast: countSolve('solve') записан неверно: ${JSON.stringify(s.progress)}`);
  check(await page.eval(`document.querySelector('[data-stat="moves"] b').textContent`) === String(moves.length), 'fast: число ходов в финале');
  await shot(page, 'fast-finale');
  await click(page, '.slv-final [data-action="learn"]');
  await until(page, (x) => x.hash === '#/learn', 'финал → уроки');
  await page.sleep(200);
  takeErrors(page, 'fast');
}

async function edgeStates(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light', confirm: true }));
  await page.colorScheme('light');
  // Нет кубика
  await seed(page, {});
  await openApp(page, '/solve?mode=learn');
  await page.waitFor(`document.querySelector('.slv-empty')`);
  check(/Сначала покажите кубик/.test(await page.eval(`document.querySelector('.slv-empty').textContent`)), 'empty: нет понятного текста');
  await shot(page, 'empty');
  await click(page, '.slv-empty [data-action="to-cube"]');
  await until(page, (x) => x.hash === '#/cube', 'пусто → /cube');
  await page.sleep(200);
  takeErrors(page, 'empty → /cube');

  // Ошибка ввода: повёрнутый угол
  const bad = STATE.split('');
  const t = bad[8]; bad[8] = bad[9]; bad[9] = bad[20]; bad[20] = t; // URF: U9 R1 F3
  await seed(page, { cube: bad.join('') });
  await openApp(page, '/solve?mode=fast');
  await page.waitFor(`document.querySelector('.slv-empty')`);
  const inv = await page.eval(`document.querySelector('.slv-empty').textContent`);
  check(/ошибка/.test(inv) && /\S{10,}/.test(inv), `invalid: текст «${inv.slice(0, 80)}»`);
  check(await page.eval(`Boolean(document.querySelector('.slv-empty [data-action="fix"]'))`), 'invalid: нет «Исправить цвета»');
  await shot(page, 'invalid');
  await click(page, '.slv-empty [data-action="fix"]');
  await until(page, (x) => x.hash === '#/cube/manual', 'ошибка → /cube/manual');
  await page.sleep(200);
  takeErrors(page, 'invalid → /cube/manual');

  // Собранный кубик
  await seed(page, { cube: SOLVED });
  await openApp(page, '/solve?mode=learn');
  await page.waitFor(`document.querySelector('.slv-empty')`);
  check(/уже собран/.test(await page.eval(`document.querySelector('.slv-empty').textContent`)), 'solved: нет «уже собран»');

  // Кубик из ctx.session (как с экранов ввода) и виртуальный кубик — монтируем экран напрямую
  await seed(page, { cube: SOLVED, extra: { solveTipSeen: true } });
  await openApp(page, '/settings');
  await page.sleep(300);
  takeErrors(page, 'экран /settings');
  const direct = await page.eval(`(async () => {
    const url = new URL('js/screens/solve.js', location.href).href; // адрес страницы, не файла проверки
    const mod = (await import(url)).default;
    const host = document.createElement('div'); host.id = 'direct'; document.body.appendChild(host);
    const nav = [];
    const ctx = (source) => ({ params: {}, query: { mode: 'learn' }, session: { cube: { state: ${JSON.stringify(STATE)}, source } },
      navigate: (p, o) => nav.push(p), back() {}, setTitle(t) { window.__title = t; }, setActions() {}, settings() { return {}; }, isActive: () => true });
    const c1 = ctx('virtual');
    let cleanup = await mod.mount(host, c1);
    const virtual = Boolean(host.querySelector('[data-note="virtual"]'));
    const r = host.querySelector('.slv');
    const wait = (ms) => new Promise((res) => setTimeout(res, ms));
    for (let i = 0; i < 3; i++) { host.querySelector('[data-action="done"]').click(); await wait(400); }
    const at = [r.__slv.stepIndex, r.__slv.moveIndex];
    cleanup();
    const leftCubes = host.querySelectorAll('.c3d').length;
    host.replaceChildren();
    cleanup = await mod.mount(host, c1); // тот же кубик из ctx.session → продолжить
    const r2 = host.querySelector('.slv');
    const again = [r2.__slv.stepIndex, r2.__slv.moveIndex];
    cleanup(); host.replaceChildren();
    cleanup = await mod.mount(host, { ...ctx('scan'), query: { mode: 'learn' }, session: { cube: { state: ${JSON.stringify(applyMoves(SOLVED, ['R', 'U']))}, source: 'scan' } } });
    const fresh = [host.querySelector('.slv').__slv.stepIndex, host.querySelector('.slv').__slv.moveIndex, host.querySelector('.slv').__slv.total];
    cleanup(); host.remove();
    return { virtual, at, again, fresh, leftCubes, title: window.__title, sheets: document.querySelectorAll('.sheet-backdrop').length };
  })()`);
  check(direct.virtual, 'virtual: нет пометки «Собираем виртуальный кубик»');
  check(direct.at[1] === 3 || direct.at[0] > 0, `session: три «Готово» дали ${direct.at}`);
  check(JSON.stringify(direct.again) === JSON.stringify(direct.at), `session: повторный вход с тем же ctx.session.cube не продолжил (${direct.again} ≠ ${direct.at})`);
  check(direct.fresh[0] === 0 && direct.fresh[1] === 0 && direct.fresh[2] > 0, 'session: новый кубик из ctx.session не начал новую сборку');
  check(direct.leftCubes === 0, `cleanup: после уборки осталось ${direct.leftCubes} кубиков`);
  check(direct.title === 'Собираем кубик' && direct.sheets === 0, 'session: заголовок или листы');
  takeErrors(page, 'edge');
}

async function smallDark(page) {
  const s = await finaleButtons(page, SMALL, 'dark', 'dark-320');
  check(s.final, 'dark-320: нет финала');
  await click(page, '.slv-final [data-action="again"]');
  await until(page, (x) => x.hash === '#/cube', 'финал → /cube');
  await page.sleep(200);
  takeErrors(page, 'dark-320');
}

async function plainBrowser(page) {
  await page.interceptTelegram('');
  await page.colorScheme('dark');
  await seed(page, { cube: STATE, extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn', PHONE);
  let s = await settle(page, 15000);
  for (let i = 0; i < 4; i++) {
    await click(page, '[data-action="done"]');
    s = await settle(page);
  }
  verifyPosition(s, 'браузер');
  check(await page.eval(`!document.getElementById('topbar-back').hidden`), 'браузер: нет своей кнопки «Назад» в шапке');
  await shot(page, 'browser-dark');
  await click(page, '#topbar-back');
  await until(page, (x) => !x.has, 'браузер: «Назад» ушёл с экрана');
  await page.sleep(200);
  takeErrors(page, 'браузер');
}

async function reducedMotion(page) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
  await seed(page, { cube: STATE, extra: { solveTipSeen: true } });
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  for (let i = 0; i < 6; i++) {
    await click(page, '[data-action="done"]');
    s = await settle(page);
    verifyPosition(s, `меньше движения ${i}`);
  }
  // Быстрые нажатия подряд не теряют и не путают ходы
  for (let i = 0; i < 5; i++) await page.eval(`document.querySelector('[data-action="done"]').click(), true`);
  s = await settle(page);
  verifyPosition(s, 'быстрые нажатия');
  check(OFFSETS[s.si] + s.mi === 11, `быстрые нажатия: позиция ${OFFSETS[s.si] + s.mi}, ждали 11`);
  await page.send('Emulation.setEmulatedMedia', { features: [] });
  takeErrors(page, 'reduced motion');
}

// ---------- запуск ----------
const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
const t0 = Date.now();
try {
  await withBrowser(async (page) => {
    const run = async (name, fn) => {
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
    await run('learn', learnFullSolve);
    await run('fast', fastFullSolve);
    await run('edge', edgeStates);
    await run('dark-320', smallDark);
    await run('light-320', (p) => finaleButtons(p, SMALL, 'light', 'light-320'));
    await run('browser', plainBrowser);
    await run('reduced-motion', reducedMotion);
  });
} catch (err) {
  failures.push('сбой проверки: ' + ((err && err.stack) || err));
} finally {
  server.close();
}

console.log(`Кубик: ${STEPS.length} шагов, ${TOTAL} ходов. Нажатий: ${counters.clicks}, клавиш: ${counters.keys}, ходов «Готово»: ${counters.moves}, загрузок: ${counters.navigations}, скриншотов: ${counters.screenshots}. ${((Date.now() - t0) / 1000).toFixed(1)} с`);
for (const n of notes) console.log('  заметка: ' + n);
if (failures.length) {
  console.log(`\n✗ screens-solve: ${failures.length} ошибок`);
  for (const f of failures.slice(0, 60)) console.log('  - ' + f);
  process.exit(1);
}
console.log('✓ screens-solve: всё в порядке');
