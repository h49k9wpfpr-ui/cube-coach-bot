// Регрессии ревью экрана «Сборка» (/solve), декабрь 2026: то, что нашли сквозные проверки.
//   node tests/browser/screens-solve.review.check.js
// Порт 8834. Скриншоты — .tmp/screens-solve-review-*.png. Код выхода 1 при любой ошибке.
// ONLY=check,holds,first,orient,virtual,texts,trouble — запустить только часть.
//
//  1. «Попробую сам» → «Получилось»: помощник не идёт дальше молча со своего кубика, а
//     спрашивает «Ваш кубик такой же?» (картинка step.after с двух сторон). «Ещё не готово» —
//     остаёмся на шаге; «Нет — поправить картинку» — ручной ввод с этой картинкой (повёрнутой
//     как при вводе); «Назад» без ввода — та же сборка; «Проверить» → «Научиться» — новый план
//     с исправленного кубика, «Попробую сам» остаётся включённым. Своя ромашка (план + U)
//     даёт новый план: дальше белый крест, и он собирает именно этот кубик.
//  2. В «Попробую сам» картинка нарисована так, как держат кубик по карточке «как держать»
//     (после y в начале шага), на всех шагах кубика mulberry32(777).
//  3. 320×640 и др.: на первом экране (памятка 👋, ход z2) кубик со стрелкой целиком над
//     нижней панелью; памятка — в панели; тёмная тема; виртуальный кубик.
//  4. Первый шаг «как держать кубик» — абсолютно: «сверху жёлтый, к себе зелёный», без «как F2»;
//     «Почему так?» называет, как кубик держат на картинке.
//  5. Финал виртуального кубика: «Ещё раз на виртуальном кубике» → /play (кубик сразу перемешан,
//     адрес без ?scramble), «Собрать настоящий» → /cube.
//  6. Тексты без мужского рода: «Готово ✓», «Сделан лишний ход», «Кубик не менялся — начать сначала».
//  7. «Что-то пошло не так?» → «Кубик не похож на картинку» → «Поправить картинку»: ввод с
//     текущей картинкой, «Назад» — на тот же ход.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import {
  SOLVED, applyMoves, applyMove, randomScramble, mulberry32, isSolved,
} from '../../webapp/js/cube/model.js';
import { stageDone } from '../../webapp/js/cube/solver-beginner.js';
import {
  makePlan, orientLike, orientWords, leadRotations, holdOf, colorWord, pickInput,
} from '../../webapp/js/screens/_solve-plan.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8834;
const BASE = `http://127.0.0.1:${PORT}`;
const PHONE = { width: 390, height: 844, mobile: true };
const ONLY = new Set((process.env.ONLY || '').split(',').map((x) => x.trim()).filter(Boolean));

mkdirSync(TMP, { recursive: true });

const failures = [];
const notes = [];
const counters = { checks: 0, clicks: 0, screenshots: 0, loads: 0 };
function check(cond, msg) {
  counters.checks += 1;
  if (!cond) failures.push(msg);
  return Boolean(cond);
}

// Кубик из отчёта ревью: «L R D' R2 D2 L2 U2 D2 B2 U' L' D2 U' R2 F U' F2 B' U2 B2 U2 D B L2 R».
const STATE = applyMoves(SOLVED, randomScramble(25, mulberry32(777)));
const PLAN = makePlan('learn', STATE);
if (!PLAN.ok) throw new Error('решатель не справился с тестовым кубиком');
const STEPS = PLAN.steps;
const stateAt = (si, mi) => applyMoves(STEPS[si].before, STEPS[si].moves.slice(0, mi));
const LAST = STEPS.length - 1;

// ---------- в Node: почему сверка нужна и что даёт новый план ----------
{
  const daisyEnd = STEPS.findIndex((s) => s.stage === 'cross') - 1;
  const crossSteps = STEPS.filter((s) => s.stage === 'cross');
  const own = applyMove(STEPS[daisyEnd].after, 'U'); // своя ромашка: план + лишний U, ромашка цела
  check(stageDone(own, 'daisy'), 'node: своя ромашка — не ромашка (тест неверен)');
  const blind = applyMoves(own, crossSteps.flatMap((s) => s.moves));
  check(!stageDone(blind, 'cross'), 'node: ходы креста из старого плана собрали крест на своей ромашке — тест не показывает ошибку');
  const fixed = orientLike(own, STATE);
  check(fixed && fixed[4] === STATE[4] && fixed[22] === STATE[22], 'node: orientLike не повернул кубик как при вводе');
  const again = makePlan('learn', fixed);
  check(again.ok && again.steps[0].stage === 'orient' && again.steps.find((s) => s.stage !== 'orient').stage === 'cross',
    `node: новый план со своей ромашки начинается не с креста: ${again.steps.slice(0, 2).map((s) => s.stage)}`);
  check(isSolved(applyMoves(fixed, again.steps.flatMap((s) => s.moves))), 'node: новый план не собирает исправленный кубик');
  // «Назад» из ручного ввода без нового кубика — та же сборка; новый ввод — новая сборка
  const saved = { state: STATE, mode: 'learn', stepIndex: 1, moveIndex: 0, finished: false };
  const back = pickInput({ sessionCube: { state: fixed, source: 'manual', resumeOf: STATE }, query: { mode: 'learn' }, saved, savedCube: { state: STATE } });
  check(back && back.from === 'resume' && back.state === STATE && back.saved, 'node: pickInput с resumeOf не продолжил ту же сборку');
  const fresh = pickInput({ sessionCube: { state: fixed, source: 'manual' }, query: { mode: 'learn' }, saved, savedCube: { state: fixed } });
  check(fresh && fresh.from === 'session' && fresh.state === fixed && !fresh.saved, 'node: новый ввод после правки не начал новую сборку');
  for (const s of STEPS) {
    const k = leadRotations(s);
    const held = applyMoves(s.before, s.moves.slice(0, k));
    check(held[4] === s.hold.U && held[22] === s.hold.F, `node: «${s.title}»: после поворотов в начале шага кубик не в хвате карточки`);
  }
}

const READ = `(() => {
  const r = document.querySelector('.slv');
  const s = r && r.__slv;
  const q = (sel) => { const e = document.querySelector(sel); return e ? e.textContent.trim() : null; };
  const box = (sel) => { const e = document.querySelector(sel); if (!e || e.closest('[hidden]')) return null; const b = e.getBoundingClientRect();
    return b.height ? { top: b.top, bottom: b.bottom, height: b.height, width: b.width, left: b.left, right: b.right } : null; };
  let sess = null;
  try { sess = JSON.parse(localStorage.getItem('cubecoach.solveSession')).v; } catch { sess = null; }
  const notice = document.querySelector('.slv-notice.show');
  return {
    hash: location.hash, has: Boolean(s && 'stepIndex' in s), final: Boolean(s && s.final),
    si: s ? s.stepIndex : null, mi: s ? s.moveIndex : null, vi: s ? s.viewIndex : null,
    shown: s ? s.shownStep : null, pi: s ? s.playerIndex : null, busy: s ? s.busy : null,
    cube: s ? s.cubeState : null, fin: s ? s.finished : null, tryA: s ? s.tryActive : null, total: s ? s.total : null,
    big: q('.slv-big'), bigSvg: Boolean(document.querySelector('.slv-big svg')), part: q('.slv-part'), words: q('.slv-words'),
    main: q('.slv-actions .slv-main'), mainLabel: (document.querySelector('.slv-actions .slv-main') || { getAttribute: () => null }).getAttribute('aria-label'),
    holds: [...document.querySelectorAll('.slv-hold-item > span')].map((e) => e.textContent.trim()),
    holdLabels: [...document.querySelectorAll('.slv-hold-item small')].map((e) => e.textContent.trim()),
    stage: box('.slv-cube .cube-stage'), arrow: box('.slv-cube .c3d-arrow'), deck: box('.slv-deck'), card: box('.slv-step'),
    tipInDeck: Boolean(document.querySelector('.slv-deck [data-note]')), tip: q('.slv-deck [data-note]'),
    notice: notice ? notice.textContent.trim() : null,
    sheets: document.querySelectorAll('.sheet-backdrop').length, cubes: document.querySelectorAll('.c3d').length,
    sess, vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth,
  };
})()`;

/** Состояния всех 3D-кубиков внутри селектора — по наклейкам (data-i → data-c). */
const CUBE_STATES = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)} + ' .c3d')].map((c) => {
  const out = new Array(54).fill('.');
  for (const f of c.querySelectorAll('.c3d-face[data-i]')) { const st = f.querySelector('.c3d-sticker'); out[Number(f.dataset.i)] = st ? st.dataset.c : '?'; }
  return out.join('');
})`;
/** Кубик на развёртке ручного ввода. */
const NET_STATE = `(() => { const out = new Array(54).fill('.'); const cells = document.querySelectorAll('.net-sticker[data-i]');
  for (const b of cells) out[Number(b.dataset.i)] = b.dataset.c || '.'; return cells.length === 54 ? out.join('') : null; })()`;

async function seed(page, { cube = STATE, settings = { speed: 3 }, extra = {}, view = PHONE, tipSeen = true } = {}) {
  await page.open(`${BASE}/icon.svg`, view);
  const lines = [];
  if (cube) lines.push(`put('cube', { state: ${JSON.stringify(cube)}, at: t });`);
  if (settings) lines.push(`put('settings', ${JSON.stringify(settings)});`);
  if (tipSeen) lines.push(`put('solveTipSeen', true);`);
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
  throw new Error(`не дождались: ${what} (si=${last && last.si} mi=${last && last.mi} vi=${last && last.vi} pi=${last && last.pi} busy=${last && last.busy} sheets=${last && last.sheets} hash=${last && last.hash})`);
}
const synced = (s) => s.final || (s.has && !s.busy && s.shown === s.si && s.pi === s.vi);
const settle = (page, timeout) => until(page, synced, 'кубик догнал экран', timeout);

async function click(page, selector) {
  await page.click(selector);
  counters.clicks += 1;
}
/** Кнопки листа сверки первые 350 мс не нажимаются (защита от второго касания «Получилось»). */
async function sheetClick(page, selector) {
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, 4000);
  await page.sleep(400);
  await click(page, selector);
}

async function shot(page, name) {
  await page.sleep(150);
  await page.screenshot(path.join(TMP, `screens-solve-review-${name}.png`));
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

async function useTelegram(page, scheme = 'light') {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: scheme, confirm: true }));
  await page.colorScheme(scheme);
}

// ---------- 1. Сверка после «Получилось» ----------
async function tryCheck(page) {
  await useTelegram(page, 'light');
  await seed(page);
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  check(STEPS[0].stage === 'orient' && s.si === 0, 'check: первый шаг не «как держать кубик»');
  await click(page, '[data-action="done"]'); // z2
  s = await settle(page);
  check(s.si === 1, `check: после z2 шаг ${s.si}`);
  await click(page, '[data-action="try"]');
  s = await until(page, (x) => x.tryA && x.notice, '«Попробую сам» с объяснением');
  check(/сверим кубик с картинкой/i.test(s.notice), `check: при включении «Попробую сам» нет предупреждения о сверке: «${s.notice}»`);
  const step = STEPS[1];
  const expectFix = orientLike(step.after, STATE);

  // «Получилось» → лист сверки, шаг не меняется
  await click(page, '[data-action="got-it"]');
  s = await until(page, (x) => x.sheets === 1, 'лист сверки');
  check(s.si === 1 && s.tryA, `check: «Получилось» сдвинул шаг до сверки (${s.si})`);
  const sheet = await page.eval(`(() => { const b = document.querySelector('.sheet [data-sheet="check"]'); return b && { text: b.textContent,
    hold: (b.querySelector('[data-info="hold"]') || {}).textContent || '',
    buttons: [...b.querySelectorAll('button')].map((x) => ({ a: x.dataset.action, h: Math.round(x.getBoundingClientRect().height), w: Math.round(x.getBoundingClientRect().width) })) }; })()`);
  check(sheet && /Ваш кубик такой же\?/.test(sheet.text) && /все стороны/.test(sheet.text), `check: текст листа сверки: ${sheet && sheet.text.slice(0, 80)}`);
  const hold = holdOf(step.after);
  check(sheet && sheet.hold.replace(/\s+/g, ' ').includes(`сверху ${colorWord(hold.U)}, к себе ${colorWord(hold.F)}`), `check: как держать кубик для сверки: «${sheet && sheet.hold}»`);
  check(sheet && ['check-yes', 'check-fix', 'check-back'].every((a) => sheet.buttons.some((b) => b.a === a && b.h >= 44)), `check: кнопки листа сверки ${JSON.stringify(sheet && sheet.buttons)}`);
  const pics = await page.eval(CUBE_STATES('.sheet [data-sheet="check"]'));
  check(pics.length === 2 && pics.every((p) => p === step.after), `check: на листе сверки не два кубика step.after (${pics.length})`);
  await shot(page, 'check-sheet');
  // «Получилось» вторым касанием сразу после открытия листа не нажимает «Да»
  await page.eval(`document.querySelector('.sheet [data-action="check-yes"]').click(), true`);
  await page.sleep(60);
  check((await read(page)).si === 1, 'check: «Да» сработал в первые мгновения листа (двойное касание)');
  // «Ещё не готово» — остаёмся на шаге
  await sheetClick(page, '.sheet [data-action="check-back"]');
  s = await until(page, (x) => x.sheets === 0, 'лист закрылся');
  check(s.si === 1 && s.tryA && s.cubes === 1, `check: «Ещё не готово» не вернул к шагу (${s.si}, кубиков ${s.cubes})`);

  // «Нет — поправить картинку» → ручной ввод с картинкой, повёрнутой как при вводе
  await click(page, '[data-action="got-it"]');
  await until(page, (x) => x.sheets === 1, 'лист сверки снова');
  await sheetClick(page, '.sheet [data-action="check-fix"]');
  await until(page, (x) => x.hash === '#/cube/manual' && !x.has && x.sheets === 0, 'переход к ручному вводу');
  await page.waitFor(`document.querySelectorAll('.net-sticker[data-i]').length === 54`, 5000);
  await page.sleep(200);
  const net = await page.eval(NET_STATE);
  check(net === expectFix, 'check: ручной ввод открылся не с картинкой шага (повёрнутой как при вводе)');
  check(expectFix[4] === STATE[4] && expectFix[22] === STATE[22], 'check: картинка для правки не в положении ввода');
  const banner = await page.eval(`(() => { const b = document.querySelector('.man-banner'); return b ? { origin: b.dataset.origin, text: b.textContent } : null; })()`);
  check(banner && banner.origin === 'fix' && /по подсказкам/.test(banner.text) && !/показали последним/.test(banner.text),
    `check: баннер ручного ввода не говорит, что это картинка по подсказкам: ${JSON.stringify(banner)}`);
  await shot(page, 'check-manual');
  takeErrors(page, 'check → manual');

  // «Назад» без нового ввода — та же сборка, тот же шаг, «Попробую сам» включён
  await page.eval('history.back(), true');
  s = await until(page, (x) => x.has && /solve/.test(x.hash), 'вернулись в помощника');
  s = await settle(page);
  check(s.si === 1 && s.mi === 0 && s.tryA && s.sess && s.sess.state === STATE, `check: «Назад» из ввода не вернул к той же сборке (${s.si}/${s.mi}, try ${s.tryA})`);

  // Ввод «как есть» → «Проверить» → «Научиться» → новый план с этого кубика, «Попробую сам» включён
  await click(page, '[data-action="got-it"]');
  await until(page, (x) => x.sheets === 1, 'лист сверки ещё раз');
  await sheetClick(page, '.sheet [data-action="check-fix"]');
  await until(page, (x) => x.hash === '#/cube/manual' && !x.has, 'ручной ввод ещё раз');
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => /Проверить/.test(b.textContent) && b.offsetParent)`, 5000);
  await page.eval(`[...document.querySelectorAll('button')].find((b) => /Проверить/.test(b.textContent) && b.offsetParent).click(), true`);
  await page.waitFor(`Boolean(document.querySelector('[data-mode="learn"]'))`, 5000);
  await page.sleep(400);
  await click(page, '[data-mode="learn"]');
  s = await until(page, (x) => x.has && x.hash === '#/solve?mode=learn', 'новая сборка', 15000);
  s = await settle(page, 15000);
  const plan2 = makePlan('learn', expectFix);
  check(s.sess && s.sess.state === expectFix && s.total === plan2.total && s.si === 0, `check: новая сборка не с исправленного кубика (всего ${s.total}, ждали ${plan2.total})`);
  check(s.tryA && s.sess.tryMode === true, 'check: после правки картинки «Попробую сам» выключился');
  takeErrors(page, 'check → новая сборка');

  // Своя ромашка: новый ввод (как из ручного ввода) — план с креста, «Попробую сам» сохранён
  const daisyEnd = STEPS.findIndex((x) => x.stage === 'cross') - 1;
  const own = orientLike(applyMove(STEPS[daisyEnd].after, 'U'), STATE);
  const ownPlan = makePlan('learn', own);
  const direct = await page.eval(`(async () => {
    const mod = (await import(new URL('js/screens/solve.js', location.href).href)).default;
    const host = document.createElement('div'); document.body.appendChild(host);
    const session = { cube: { state: ${JSON.stringify(own)}, source: 'manual' }, solveFix: { tryMode: true, at: Date.now() } };
    const ctx = { params: {}, query: { mode: 'learn' }, session, navigate() {}, back() {}, setTitle() {}, setActions() {}, settings() { return {}; }, isActive: () => true };
    const cleanup = await mod.mount(host, ctx);
    const r = host.querySelector('.slv').__slv;
    const out = { total: r.total, tryA: r.tryActive, steps: r.steps, fixLeft: 'solveFix' in session };
    cleanup(); host.remove();
    return out;
  })()`);
  check(direct.total === ownPlan.total && direct.steps === ownPlan.steps.length && direct.tryA && !direct.fixLeft,
    `check: своя ромашка — помощник не пересчитал план или не сохранил «Попробую сам»: ${JSON.stringify(direct)}`);
  takeErrors(page, 'check');
}

// ---------- 2. Картинка в «Попробую сам» — в хвате карточки ----------
async function tryHolds(page) {
  await useTelegram(page, 'dark');
  await seed(page);
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  await click(page, '[data-action="try"]');
  s = await until(page, (x) => x.tryA, '«Попробую сам»');
  let bad = 0;
  let checked = 0;
  let sheets = 0;
  const corner2 = STEPS.findIndex((x) => x.title === 'Угол 2 из 4');
  for (let guard = 0; guard < STEPS.length + 5; guard++) {
    s = await settle(page);
    if (s.final) break;
    const step = STEPS[s.si];
    checked += 1;
    const ok = s.cube[4] === step.hold.U && s.cube[22] === step.hold.F
      && s.holds[0] === colorWord(step.hold.U) && s.holds[1] === colorWord(step.hold.F);
    if (!ok) {
      bad += 1;
      if (bad <= 3) failures.push(`holds: «${step.title}»: картинка сверху ${s.cube[4]}, к себе ${s.cube[22]}; карточка ${s.holds.join('/')}; ждали ${step.hold.U}/${step.hold.F}`);
    }
    if (s.si === corner2) {
      const turn = leadRotations(step) > 0;
      check(!turn || (s.holdLabels[0] === 'Теперь сверху' && s.holdLabels[1] === 'Теперь к себе'), `holds: «Угол 2 из 4»: подписи ${s.holdLabels.join('/')}`);
      check(s.cube[22] === 'b' && s.cube === applyMoves(step.before, step.moves.slice(0, leadRotations(step))), `holds: «Угол 2 из 4»: к себе ${s.cube[22]}, ждали синий после y`);
      await shot(page, 'try-corner2');
    }
    if (s.notice) check(!/Сверьте/.test(s.notice), `holds: старое «Сверьте свой кубик с картинкой»: ${s.notice}`);
    await click(page, '[data-action="got-it"]');
    await page.sleep(40);
    if ((await read(page)).sheets) {
      sheets += 1;
      const pics = await page.eval(CUBE_STATES('.sheet [data-sheet="check"]'));
      check(pics[0] === step.after, `holds: «${step.title}»: на листе сверки не step.after`);
      await sheetClick(page, '.sheet [data-action="check-yes"]');
      await until(page, (x) => x.sheets === 0, 'лист сверки закрылся');
    }
  }
  s = await until(page, (x) => x.final, 'финал «Попробую сам»', 8000);
  check(isSolved(s.cube), 'holds: в финале кубик не собран');
  check(bad === 0 && checked === STEPS.length, `holds: картинка не в хвате карточки на ${bad} из ${checked} шагов (всего ${STEPS.length})`);
  const rotOnly = STEPS.filter((x, i) => i < LAST && leadRotations(x) >= x.moves.length).length;
  check(sheets === STEPS.length - 1 - rotOnly, `holds: листов сверки ${sheets}, ждали ${STEPS.length - 1 - rotOnly} (без шагов из одних поворотов и последнего)`);
  takeErrors(page, 'holds');
}

// ---------- 3. Первый экран на маленьких экранах ----------
async function firstScreen(page) {
  const views = [['320x640', 'dark'], ['320x640', 'light'], ['360x640', 'dark'], ['375x667', 'light']];
  for (const [size, scheme] of views) {
    const [w, hgt] = size.split('x').map(Number);
    const view = { width: w, height: hgt, mobile: true };
    await useTelegram(page, scheme);
    await seed(page, { view, tipSeen: false });
    await openApp(page, '/solve?mode=learn', view);
    let s = await settle(page, 15000);
    await page.waitFor(`getComputedStyle(document.getElementById('screen')).transform === 'none'`, 3000);
    await page.eval('window.scrollTo(0, 0), true');
    await page.sleep(150);
    s = await read(page);
    check(s.tipInDeck && /Готово/.test(s.tip || ''), `${size} ${scheme}: памятки нет в нижней панели: «${s.tip}»`);
    check(s.stage && s.deck && s.stage.bottom <= s.deck.top + 1, `${size} ${scheme}: кубик (низ ${s.stage && Math.round(s.stage.bottom)}) уходит под панель (верх ${s.deck && Math.round(s.deck.top)})`);
    check(s.arrow && s.arrow.bottom <= s.deck.top + 1 && s.arrow.top >= s.card.bottom, `${size} ${scheme}: стрелка z2 не видна целиком`);
    check(s.stage && s.stage.width >= 120, `${size} ${scheme}: кубик меньше 120 px (${s.stage && s.stage.width})`);
    check(s.sw <= s.vw, `${size} ${scheme}: горизонтальная прокрутка`);
    const small = await page.eval(`[...document.querySelectorAll('.slv-deck button')].filter((b) => b.offsetParent)
      .map((b) => { const r = b.getBoundingClientRect(); return { a: b.dataset.action, w: Math.round(r.width), h: Math.round(r.height) }; }).filter((x) => x.w < 44 || x.h < 44)`);
    check(small.length === 0, `${size} ${scheme}: мелкие кнопки в панели ${JSON.stringify(small)}`);
    await shot(page, `first-${size}-${scheme}`);
    // После первого «Готово» памятка уходит, кубик становится крупнее
    await click(page, '[data-action="done"]');
    const after = await settle(page);
    await page.sleep(100);
    const a = await read(page);
    check(!a.tipInDeck && a.stage.width >= s.stage.width, `${size} ${scheme}: после первого «Готово» памятка не ушла или кубик не вырос`);
    void after;
    takeErrors(page, `first ${size}`);
  }
  // Виртуальный кубик (из /play): одна памятка в панели, кубик тоже виден
  const view = { width: 320, height: 640, mobile: true };
  await useTelegram(page, 'dark');
  await seed(page, { view, tipSeen: false, extra: { solveSession: { state: STATE, mode: 'learn', stepIndex: 0, moveIndex: 0, finished: false, source: 'virtual', current: STATE } } });
  await openApp(page, '/solve?resume=1', view);
  await settle(page, 15000);
  await page.waitFor(`getComputedStyle(document.getElementById('screen')).transform === 'none'`, 3000);
  await page.eval('window.scrollTo(0, 0), true');
  await page.sleep(150);
  const v = await read(page);
  check(await page.eval(`document.querySelectorAll('[data-note]').length === 1 && /virtual/.test(document.querySelector('.slv-deck [data-note]').dataset.note)`), 'virtual 320: памятка о виртуальном кубике не одна или не в панели');
  check(v.stage && v.stage.bottom <= v.deck.top + 1, `virtual 320: кубик уходит под панель (${v.stage && Math.round(v.stage.bottom)} > ${v.deck && Math.round(v.deck.top)})`);
  await shot(page, 'first-virtual-320');
  takeErrors(page, 'first virtual');
}

// ---------- 4. Первый шаг — как держать, без относительного z2 ----------
async function orientTexts(page) {
  await useTelegram(page, 'light');
  await seed(page);
  await openApp(page, '/solve?mode=learn');
  const s = await settle(page, 15000);
  const step = STEPS[0];
  check(s.big === '' && s.bigSvg, `orient: в крупной плитке «${s.big}» вместо значка`);
  check(s.part === 'Возьмите кубик так', `orient: подпись «${s.part}»`);
  check(s.words === orientWords(step) && /неважно/.test(s.words) && s.words.includes(`сверху ${colorWord(step.hold.U)}`)
    && s.words.includes(`к себе ${colorWord(step.hold.F)}`) && !/F2|пол-оборота/.test(s.words), `orient: слова «${s.words}»`);
  check(s.holdLabels[0] === 'Теперь сверху' && s.holds[0] === colorWord(step.hold.U) && s.holds[1] === colorWord(step.hold.F), `orient: карточка ${s.holdLabels.join('/')} ${s.holds.join('/')}`);
  check(s.mainLabel === 'Готово: кубик повёрнут', `orient: aria-label «${s.mainLabel}»`);
  await click(page, '[data-action="why"]');
  const from = holdOf(step.before);
  const why = await page.eval(`(document.querySelector('[data-info="orient-from"]') || {}).textContent || ''`);
  check(why.includes(`сверху ${colorWord(from.U)}, к себе ${colorWord(from.F)}`), `orient: «Почему так?» не называет положение на картинке: «${why}»`);
  await shot(page, 'orient-why');
  takeErrors(page, 'orient');
}

// ---------- 5. Финал виртуального кубика ----------
async function virtualFinale(page) {
  const last = STEPS[LAST];
  const atEnd = (source) => ({ state: STATE, mode: 'learn', stepIndex: LAST, moveIndex: last.moves.length - 1, finished: false, source,
    current: stateAt(LAST, last.moves.length - 1), startedAt: Date.now() - 90000, activeMs: 80000 });
  for (const [source, button, target, label] of [
    ['virtual', 'again', '#/play', 'Ещё раз на виртуальном кубике'],
    ['virtual', 'real', '#/cube', 'Собрать настоящий кубик'],
    ['scan', 'again', '#/cube', 'Перемешать и собрать снова'],
  ]) {
    await useTelegram(page, source === 'virtual' ? 'dark' : 'light');
    await seed(page, { extra: { solveSession: atEnd(source) } });
    await openApp(page, '/solve?resume=1');
    await settle(page, 15000);
    await click(page, '[data-action="done"]');
    await until(page, (x) => x.final, 'финал', 8000);
    const btn = await page.eval(`(() => { const b = document.querySelector('.slv-final [data-action="${button}"]'); return b && b.textContent.trim(); })()`);
    check(btn === label, `finale ${source}: кнопка «${btn}», ждали «${label}»`);
    if (source === 'virtual' && button === 'again') {
      check(!(await page.eval(`[...document.querySelectorAll('.slv-final button')].some((b) => /Перемешать и собрать снова/.test(b.textContent))`)), 'finale virtual: осталась «Перемешать и собрать снова» (ведёт к вводу кубика)');
      await shot(page, 'finale-virtual');
    }
    await click(page, `.slv-final [data-action="${button}"]`);
    await until(page, (x) => x.hash === target, `финал ${source} → ${target}`);
    if (target === '#/play') {
      // Повтор в одно касание: собранный виртуальный кубик сразу перемешивается.
      try {
        await page.waitFor(`(() => { try { const p = JSON.parse(localStorage.getItem('cubecoach.playCube')).v;
          return p.scrambled === true && p.scramble.length === 20 && document.querySelector('.ply'); } catch { return false; } })()`, 8000);
      } catch {
        check(false, 'finale virtual: на /play кубик не перемешался сам');
      }
    }
    await page.sleep(300);
    takeErrors(page, `finale ${source} ${button}`);
  }
}

// ---------- 6. Тексты без мужского рода ----------
const MASC = /(^|[^а-яё])(я\s+)?(сделал|крутил|повернул|вернул|собрал|понял|ошибся)([^а-яё]|$)/i;
async function neutralTexts(page) {
  await useTelegram(page, 'light');
  await seed(page, { tipSeen: false });
  await openApp(page, '/solve?mode=learn');
  let s = await settle(page, 15000);
  const texts = [];
  const grab = async (label) => texts.push([label, await page.eval(`(document.querySelector('#app') || document.body).textContent + ' ' + [...document.querySelectorAll('.sheet, [aria-label]')].map((e) => e.textContent + ' ' + (e.getAttribute('aria-label') || '')).join(' ')`)]);
  check(/«Готово»/.test(s.tip || ''), `texts: памятка «${s.tip}»`);
  await grab('экран');
  await click(page, '[data-action="done"]');
  s = await settle(page);
  check(s.main === 'Готово ✓' && s.mainLabel === `Готово: ход ${STEPS[s.si].moves[s.mi]} сделан`, `texts: кнопка «${s.main}» / «${s.mainLabel}»`);
  await click(page, '.topbar-actions [data-action="help"]');
  await until(page, (x) => x.sheets === 1, 'справка');
  const help = await page.eval(`document.querySelector('.sheet').textContent`);
  check(/«Готово ✓»/.test(help) && /«Готово»/.test(help), 'texts: справка не про «Готово»');
  await grab('справка');
  await click(page, '.sheet [data-action="help-trouble"]');
  await page.waitFor(`document.querySelectorAll('.sheet .list .list-item').length === 3`, 3000);
  const list = await page.eval(`document.querySelector('.sheet').textContent`);
  check(list.includes('Сделан лишний ход'), `texts: в листе нет «Сделан лишний ход»: ${list.slice(0, 120)}`);
  await grab('что случилось');
  for (const k of [1, 2, 3]) {
    await click(page, `.sheet .list .list-item:nth-child(${k})`);
    await grab(`что случилось ${k}`);
    await click(page, '.sheet [data-action="trouble-back"]');
  }
  await page.eval('window.__tg.pressBack(), true');
  await until(page, (x) => x.sheets === 0, 'лист закрылся');
  // «Попробую сам» и сверка
  await click(page, '[data-action="try"]');
  await until(page, (x) => x.tryA, '«Попробую сам»');
  await grab('попробую сам');
  await click(page, '[data-action="got-it"]');
  await until(page, (x) => x.sheets === 1, 'лист сверки');
  await grab('сверка');
  await sheetClick(page, '.sheet [data-action="check-back"]');
  // Сохранённая сборка не сходится — «Кубик не менялся — начать сначала»
  await seed(page, { extra: { solveSession: { state: STATE, mode: 'learn', stepIndex: 5, moveIndex: 1, finished: false, current: SOLVED } } });
  await openApp(page, '/solve?resume=1');
  await page.waitFor(`document.querySelector('.slv-empty [data-action="restart-all"]')`);
  check(await page.eval(`document.querySelector('[data-action="restart-all"]').textContent.trim()`) === 'Кубик не менялся — начать сначала', 'texts: кнопка «начать сначала» без мужского рода');
  await grab('не продолжить');
  for (const [label, text] of texts) {
    const m = MASC.exec(text);
    check(!m, `texts: ${label}: мужской род «${m && m[0].trim()}»`);
  }
  takeErrors(page, 'texts');
}

// ---------- 7. «Кубик не похож на картинку» → поправить картинку ----------
async function troubleFix(page) {
  await useTelegram(page, 'dark');
  const at = { si: STEPS.findIndex((x) => x.moves.length >= 6 && x.stage === 'corners'), mi: 3 };
  await seed(page, { extra: { solveSession: { state: STATE, mode: 'learn', stepIndex: at.si, moveIndex: at.mi, finished: false, current: stateAt(at.si, at.mi) } } });
  await openApp(page, '/solve?resume=1');
  let s = await settle(page, 15000);
  check(s.si === at.si && s.mi === at.mi, `trouble: продолжили не с ${at.si}/${at.mi}`);
  await click(page, '[data-action="trouble"]');
  await until(page, (x) => x.sheets === 1, 'лист «Что-то пошло не так?»');
  await click(page, '.sheet .list .list-item:nth-child(2)');
  check(await page.eval(`Boolean(document.querySelector('.sheet [data-action="fix-picture"]')) && Boolean(document.querySelector('.sheet [data-action="reenter"]'))`), 'trouble: нет «Поправить картинку» или ввода с нуля');
  await shot(page, 'trouble-fix');
  await click(page, '.sheet [data-action="fix-picture"]');
  await until(page, (x) => x.hash === '#/cube/manual' && !x.has, 'ручной ввод');
  await page.waitFor(`document.querySelectorAll('.net-sticker[data-i]').length === 54`, 5000);
  await page.sleep(200);
  check(await page.eval(NET_STATE) === orientLike(stateAt(at.si, at.mi), STATE), 'trouble: ручной ввод открылся не с текущей картинкой');
  check(await page.eval(`(document.querySelector('.man-banner') || { dataset: {} }).dataset.origin || ''`) === 'fix', 'trouble: баннер ручного ввода — не картинка по подсказкам');
  takeErrors(page, 'trouble → manual');
  await page.eval('history.back(), true');
  s = await until(page, (x) => x.has && /solve/.test(x.hash), 'назад в помощника');
  s = await settle(page);
  check(s.si === at.si && s.mi === at.mi && s.sess.state === STATE, `trouble: «Назад» из ввода — не тот же ход (${s.si}/${s.mi})`);
  takeErrors(page, 'trouble');
}

// ---------- запуск ----------
const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
const t0 = Date.now();
try {
  await withBrowser(async (page) => {
    const run = async (name, fn) => {
      if (ONLY.size && !ONLY.has(name)) return;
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
    await run('check', tryCheck);
    await run('holds', tryHolds);
    await run('first', firstScreen);
    await run('orient', orientTexts);
    await run('virtual', virtualFinale);
    await run('texts', neutralTexts);
    await run('trouble', troubleFix);
  });
} catch (err) {
  failures.push('сбой проверки: ' + ((err && err.stack) || err));
} finally {
  server.close();
}

console.log(`Кубик: ${STEPS.length} шагов, ${PLAN.total} ходов. Проверок: ${counters.checks}, нажатий: ${counters.clicks}, загрузок: ${counters.loads}, скриншотов: ${counters.screenshots}. ${((Date.now() - t0) / 1000).toFixed(1)} с`);
for (const n of notes) console.log('  заметка: ' + n);
if (failures.length) {
  console.log(`\n✗ screens-solve.review: ${failures.length} ошибок`);
  for (const f of failures.slice(0, 60)) console.log('  - ' + f);
  process.exit(1);
}
console.log('✓ screens-solve.review: всё в порядке');
