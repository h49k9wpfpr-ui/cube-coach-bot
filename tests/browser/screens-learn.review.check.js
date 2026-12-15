// Проверка экранов обучения после ревью «глазами новичка» — чтобы найденное не вернулось.
// Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-learn.review.check.js
// Порт 8832. Скриншоты — .tmp/screens-learn-review-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - демонстрации формул совпадают с их «Когда» (в уроке и в шпаргалке): «Разворот угла» —
//    угол смотрит жёлтым вправо, формула два раза («Повтор 1 из 2» → «2 из 2»), после первого
//    раза наверху белый угол, в конце кубик собран; «Жёлтые рёбра» — совпали рёбра сзади и
//    справа, после формулы «Затем U — верх влево», в конце собран; фишки формулы на втором
//    повторе загораются заново; у остальных формул — как раньше, один раз;
//  - «Посмотреть сзади»: у примера «синее сзади» (и других, где подсвеченная деталь сзади) и
//    у демонстрации «Жёлтых рёбер» — кубик поворачивается задом, подсвеченная задняя
//    наклейка действительно на экране, подпись «Посмотреть спереди», обратно — обычный вид;
//    двойное касание кубика возвращает обычный вид и подпись;
//  - восемь этапов метода везде называются «Этап»: список уроков, шапка урока («Этап 3 из 8»),
//    шпаргалка (заголовки и подзаголовок листа); слова «Шаг N» на этих экранах нет;
//  - лист шпаргалки с повтором или ходом после формулы помещается целиком на 320×568,
//    320×640 и 360×640 (вместе с «Готово»), кнопки — не меньше 44 px, без выхода за ширину;
//  - тёмная тема, меньше движения (демонстрация не стартует сама), без ошибок и утечек.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { applyMoves, cornerColors, idx, CENTERS } from '../../webapp/js/cube/model.js';
import { LESSONS } from '../../webapp/js/content/lessons.js';
import { ALGORITHMS } from '../../webapp/js/content/algorithms.js';
import { algDemo, YELLOW_UP } from '../../webapp/js/screens/_learn-demos.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8832;
const BASE = `http://127.0.0.1:${PORT}/index.html`;
const MINE = /\/js\/screens\/(lessons|lesson|algorithms|_learn-[a-z-]+)\.js/;
const q = JSON.stringify;
const ALG = Object.fromEntries(ALGORITHMS.map((a) => [a.id, a]));
const ORIENT = algDemo(ALG['yellow-corners-orient']);
const EDGES = algDemo(ALG['yellow-edges']);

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
const shot = (page, name) => page.screenshot(path.join(TMP, `screens-learn-review-${name}.png`));

// ---------- код в странице ----------
function pageHelpers() {
  if (window.__r) return;
  const live = { io: 0, ro: 0 };
  const wrap = (name, key) => {
    const Orig = window[name];
    if (typeof Orig !== 'function') return;
    window[name] = class extends Orig {
      constructor(...a) { super(...a); live[key] += 1; this.__live = true; }
      disconnect() { if (this.__live) { this.__live = false; live[key] -= 1; } return super.disconnect(); }
    };
  };
  wrap('IntersectionObserver', 'io');
  wrap('ResizeObserver', 'ro');
  const vis = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]');
  };
  window.__r = {
    live,
    stateOf(root) {
      const faces = root ? root.querySelectorAll('.c3d-face') : [];
      if (faces.length !== 54) return null;
      const a = new Array(54);
      for (const f of faces) a[Number(f.dataset.i)] = f.querySelector('.c3d-sticker').dataset.c;
      return a.join('');
    },
    /** Углы вида кубика из transform: rotateX(rx) rotateY(ry). */
    view(root) {
      const t = root.querySelector('.c3d-cube').style.transform;
      const rx = Number((t.match(/rotateX\((-?[\d.]+)deg/) || [])[1]);
      const ry = Number((t.match(/rotateY\((-?[\d.]+)deg/) || [])[1]);
      return { rx, ry };
    },
    /** Наклейка i на экране: в центре её прямоугольника — она сама (а не другая грань). */
    stickerOnScreen(root, i) {
      const face = root.querySelector(`.c3d-face[data-i="${i}"]`);
      if (!face) return false;
      const r = face.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && hit.closest('.c3d-face') === face);
    },
    chipState(root) {
      return [...root.querySelectorAll('.lrn-formula .move')].filter((c) => !c.closest('[data-demo]')).map((c) => (c.classList.contains('current') ? 'c' : (c.classList.contains('done') ? 'd' : '-'))).join('');
    },
    smallTargets(scopeSel) {
      const out = [];
      for (const scope of document.querySelectorAll(scopeSel)) {
        for (const b of scope.querySelectorAll('button')) {
          if (!vis(b)) continue;
          const r = b.getBoundingClientRect();
          if (r.width < 43.5 || r.height < 43.5) out.push(`${(b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30)} ${Math.round(r.width)}×${Math.round(r.height)}`);
        }
      }
      return out;
    },
    overflow() {
      const W = window.innerWidth;
      const bad = [];
      for (const el of document.querySelectorAll('#screen *, .sheet *')) {
        if (el.closest('.c3d') || !vis(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.right > W + 0.5 || r.left < -0.5) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`);
      }
      return bad.slice(0, 6);
    },
    counts() {
      return {
        c3d: document.querySelectorAll('.c3d').length,
        sheets: document.querySelectorAll('.sheet-backdrop').length,
      };
    },
  };
}
const helpers = `(${pageHelpers})()`;

async function openApp(page, route, { width = 390, height = 844, tg = 'light', reduced = false } = {}) {
  await page.interceptTelegram(fakeTelegramScript({ colorScheme: tg, confirm: true }));
  await page.colorScheme(tg);
  await page.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: tg },
      { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
    ],
  });
  await page.open(`${BASE}#/learn`, { width, height, mobile: true });
  await page.eval(`(() => { localStorage.clear();
    localStorage.setItem('cubecoach.settings', ${q(JSON.stringify({ v: { speed: 3 }, t: Date.now() }))}); return true; })()`);
  await page.open(`${BASE}?r=${Date.now()}#${route}`, { width, height, mobile: true });
  await page.eval(helpers);
  await waitScreen(page, route);
}

async function waitScreen(page, route) {
  await page.waitFor(`location.hash.startsWith(${q('#' + route)}) && !document.querySelector('#screen .boot') && document.querySelector('#screen').children.length > 0`, 10000);
  await page.sleep(150);
}

async function go(page, route) {
  await page.eval(`(location.hash = ${q('#' + route)}, true)`);
  await waitScreen(page, route);
}

async function scrollTop(page, sel, offset = 70) {
  await page.eval(`(() => { const el = document.querySelector(${q(sel)}); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -${offset}); return true; })()`);
  await page.sleep(150);
}

async function centerOf(page, sel) {
  return page.eval(`(() => { const el = document.querySelector(${q(sel)}); if (!el) return null;
    const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}

async function tapAt(page, point) {
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
}

async function idle(page, root) {
  await page.waitFor(`!document.querySelector(${q(root + ' .c3d-busy')})`, 5000).catch(() => {});
  await page.sleep(60);
}

function myErrors(page) {
  const out = [];
  for (const e of page.errors) {
    const foreign = /\/js\/screens\/[a-z_-]+\.js/.test(e) && !MINE.test(e);
    if (foreign) notes.push('чужой экран: ' + e.split('\n')[0].slice(0, 160));
    else out.push(e);
  }
  page.errors.length = 0;
  return out;
}

const stateIn = (page, root) => page.eval(`__r.stateOf(document.querySelector(${q(root)}))`);
const textIn = (page, sel) => page.eval(`(() => { const el = document.querySelector(${q(sel)}); return el ? el.textContent : null; })()`);

// ---------- демонстрации формул ----------

/**
 * «Разворот угла»: в root — демонстрация (карточка урока или лист). Ходы — кнопками
 * проигрывателя, чтобы проверить каждое место по очереди.
 */
async function checkOrientDemo(page, root, where) {
  const st0 = await stateIn(page, root);
  check(st0 === ORIENT.start, `${where}: начало — не «жёлтый смотрит вправо»`);
  // То, что видно на экране: угол справа спереди сверху — жёлтый на правой грани.
  check(st0 && st0[idx('R', 0, 0)] === 'y' && st0[idx('U', 2, 2)] !== 'y', `${where}: жёлтый угла смотрит не вправо`);
  check(await textIn(page, `${root} [data-demo="rep"]`) === 'Повтор 1 из 2', `${where}: нет «Повтор 1 из 2»`);
  check(await page.eval(`__r.chipState(document.querySelector(${q(root)}))`) === 'c---', `${where}: фишки в начале`);
  for (let k = 0; k < 4; k++) {
    await page.click(`${root} button[aria-label="Следующий ход"]`);
    await idle(page, root);
  }
  const half = await stateIn(page, root);
  check(half === applyMoves(ORIENT.start, ORIENT.moves.slice(0, 4)), `${where}: после первого раза — не то состояние`);
  check(half && cornerColors(half, 0).includes('w') && half !== YELLOW_UP, `${where}: после первого раза наверху нет белого угла`);
  check(await textIn(page, `${root} [data-demo="rep"]`) === 'Повтор 2 из 2', `${where}: второй повтор не отмечен`);
  check(await page.eval(`__r.chipState(document.querySelector(${q(root)}))`) === 'c---', `${where}: на втором повторе фишки не загорелись заново`);
  await page.click(`${root} button[aria-label="Следующий ход"]`);
  await idle(page, root);
  check(await page.eval(`__r.chipState(document.querySelector(${q(root)}))`) === 'dc--', `${where}: фишки второго повтора не идут`);
  await page.click(`${root} button[aria-label="В конец"]`);
  await idle(page, root);
  check(await stateIn(page, root) === YELLOW_UP, `${where}: после двух раз кубик не собран`);
  check(await page.eval(`document.querySelector(${q(root + ' [data-demo="rep"]')}).classList.contains('success')`), `${where}: в конце повтор не отмечен готовым`);
  check(await page.eval(`__r.chipState(document.querySelector(${q(root)}))`) === '----', `${where}: в конце фишки не обычные`);
  await page.click(`${root} button[aria-label="В начало"]`);
  await idle(page, root);
  check(await textIn(page, `${root} [data-demo="rep"]`) === 'Повтор 1 из 2', `${where}: «В начало» не вернул «Повтор 1 из 2»`);
}

/** «Жёлтые рёбра»: рёбра сзади и справа совпали; формула, затем U; кнопка вида сзади. */
async function checkEdgesDemo(page, root, where) {
  const st0 = await stateIn(page, root);
  check(st0 === EDGES.start, `${where}: начало не то`);
  const c = (s, f) => s[CENTERS[f]];
  const top = (s, f) => s[idx(f, 0, 1)];
  check(st0 && top(st0, 'B') === c(st0, 'B') && top(st0, 'R') === c(st0, 'R')
    && top(st0, 'F') !== c(st0, 'F') && top(st0, 'L') !== c(st0, 'L'), `${where}: совпали не рёбра сзади и справа`);
  const plan = await textIn(page, `${root} [data-demo="after"]`);
  check(plan && /Затем\s*U\s*— верх влево/.test(plan), `${where}: нет «Затем U — верх влево» (${plan})`);
  for (let k = 0; k < 7; k++) {
    await page.click(`${root} button[aria-label="Следующий ход"]`);
    await idle(page, root);
  }
  const s = await page.eval(`({ formula: [...document.querySelectorAll(${q(root + ' .lrn-formula > .move')})].filter((m) => !m.closest('[data-demo]')).map((m) => m.className),
    after: document.querySelector(${q(root + ' [data-demo="after"] .move')}).className })`);
  check(s.after.includes('current') && s.formula.every((cl) => !cl.includes('current')), `${where}: после формулы не подсвечен U ${JSON.stringify(s)}`);
  await page.click(`${root} button[aria-label="Следующий ход"]`);
  await idle(page, root);
  check(await stateIn(page, root) === YELLOW_UP, `${where}: после U кубик не собран`);
  // Вид сзади: заднее синее ребро на экране.
  const btn = `${root} [data-act="view"]`;
  await page.click(`${root} button[aria-label="В начало"]`);
  await idle(page, root);
  check(await textIn(page, btn) === 'Посмотреть сзади', `${where}: нет «Посмотреть сзади»`);
  const cube = `${root} .c3d`;
  check(!(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(cube)}), 46)`)), `${where}: заднее ребро видно и без кнопки?`);
  await page.click(btn);
  await page.sleep(650);
  check(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(cube)}), 46)`), `${where}: «Посмотреть сзади» — задней наклейки ребра не видно`);
  check(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(cube)}), 10)`), `${where}: с вида сзади не видно правого ребра`);
  check(await textIn(page, btn) === 'Посмотреть спереди' && await page.eval(`document.querySelector(${q(btn)}).getAttribute('aria-pressed')`) === 'true', `${where}: подпись не сменилась`);
  await page.click(btn);
  await page.sleep(650);
  const v = await page.eval(`__r.view(document.querySelector(${q(cube)}))`);
  check(v.rx < 0 && Math.abs((((v.ry + 38) % 360) + 360) % 360) < 1, `${where}: «Посмотреть спереди» не вернул обычный вид ${JSON.stringify(v)}`);
  check(await textIn(page, btn) === 'Посмотреть сзади', `${where}: подпись не вернулась`);
}

async function scenarioLessonDemos(page) {
  await openApp(page, '/learn/yellowCornersOrient');
  const card = '#screen [data-block="alg"][data-alg="yellow-corners-orient"]';
  await scrollTop(page, card);
  await page.click(`${card} [data-act="alg-show"]`);
  await page.waitFor(`document.querySelector(${q(card + ' .lrn-alg-demo .c3d')})`, 3000);
  // Сам запускается через 0,7 с — ставим паузу и идём по ходам кнопками.
  await page.sleep(900);
  await page.eval(`(() => { const p = document.querySelector(${q(card + ' button[aria-label="Пауза"]')}); if (p) p.click(); return true; })()`);
  await idle(page, card);
  await page.click(`${card} button[aria-label="В начало"]`);
  await idle(page, card);
  const note = await textIn(page, `${card} .lrn-alg-demo-note`);
  check(/вправо/.test(note) && /2\sраза/.test(note) && /соберётся/.test(note), `урок «Разворот»: подпись «${note}»`);
  check(!/В конце формулы кубик собран/.test(note), 'урок «Разворот»: осталась общая подпись «В конце формулы кубик собран»');
  await shot(page, 'orient-lesson-start');
  await checkOrientDemo(page, card, 'урок «Разворот угла»');
  // Автопоказ доходит до собранного кубика (два повтора подряд).
  await page.click(`${card} .player-controls .icon-btn.big`);
  await page.waitFor(`__r.stateOf(document.querySelector(${q(card)})) === ${q(YELLOW_UP)} && !document.querySelector(${q(card + ' .c3d-busy')})`, 15000).catch(() => {});
  check(await stateIn(page, card) === YELLOW_UP, 'урок «Разворот угла»: «Воспроизвести» не дошёл до собранного');

  await go(page, '/learn/yellowEdges');
  const ecard = '#screen [data-block="alg"][data-alg="yellow-edges"]';
  await scrollTop(page, ecard);
  await page.click(`${ecard} [data-act="alg-show"]`);
  await page.waitFor(`document.querySelector(${q(ecard + ' .lrn-alg-demo .c3d')})`, 3000);
  await page.sleep(900);
  await page.eval(`(() => { const p = document.querySelector(${q(ecard + ' button[aria-label="Пауза"]')}); if (p) p.click(); return true; })()`);
  await idle(page, ecard);
  await page.click(`${ecard} button[aria-label="В начало"]`);
  await idle(page, ecard);
  const enote = await textIn(page, `${ecard} .lrn-alg-demo-note`);
  check(/сзади и справа/.test(enote) && /затем\sU/.test(enote), `урок «Жёлтые рёбра»: подпись «${enote}»`);
  await shot(page, 'edges-lesson-start');
  await checkEdgesDemo(page, ecard, 'урок «Жёлтые рёбра»');
  // Остальные формулы — один раз, без лишней подсказки.
  await go(page, '/learn/corners');
  const scard = '#screen [data-block="alg"][data-alg="sexy"]';
  await scrollTop(page, scard);
  await page.click(`${scard} [data-act="alg-show"]`);
  await page.waitFor(`document.querySelector(${q(scard + ' .lrn-alg-demo .c3d')})`, 3000);
  check(!(await page.eval(`document.querySelector(${q(scard + ' .lrn-demo-plan, ' + scard + ' [data-act="view"]')})`)), 'пиф-паф: лишняя подсказка или кнопка вида');
  check(await stateIn(page, scard) === algDemo(ALG.sexy).start, 'пиф-паф: начало демонстрации');
}

async function scenarioSheetDemos(page) {
  await openApp(page, '/algs');
  await page.click('#screen [data-act="show"][data-alg="yellow-corners-orient"]');
  await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
  await page.sleep(700);
  await page.eval('(() => { const p = document.querySelector(\'.sheet button[aria-label="Пауза"]\'); if (p) p.click(); return true; })()');
  await idle(page, '.sheet');
  await page.click('.sheet button[aria-label="В начало"]');
  await idle(page, '.sheet');
  check(await textIn(page, '.sheet .muted.small') === 'Этап 8 · Разворот жёлтых углов', `лист: подзаголовок «${await textIn(page, '.sheet .muted.small')}»`);
  check(/вправо/.test(await textIn(page, '.sheet .algs-sheet-note')), 'лист «Разворот»: подпись не про «жёлтый вправо»');
  await checkOrientDemo(page, '.sheet', 'лист «Разворот угла»');
  await shot(page, 'orient-sheet');
  await page.click('.sheet [data-act="sheet-done"]');
  await page.sleep(300);
  await page.click('#screen [data-act="show"][data-alg="yellow-edges"]');
  await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
  await page.sleep(700);
  await page.eval('(() => { const p = document.querySelector(\'.sheet button[aria-label="Пауза"]\'); if (p) p.click(); return true; })()');
  await idle(page, '.sheet');
  await page.click('.sheet button[aria-label="В начало"]');
  await idle(page, '.sheet');
  await checkEdgesDemo(page, '.sheet', 'лист «Жёлтые рёбра»');
  await shot(page, 'edges-sheet');
  // «Назад» закрывает лист (а не уходит с экрана); кубик убран.
  await page.eval('(window.__tg.pressBack(), true)');
  await page.sleep(350);
  check(await page.eval('location.hash') === '#/algs' && (await page.eval('__r.counts()')).sheets === 0, 'лист: «Назад» не закрыл лист');
  // Остальные листы — один раз, начало — собранный кубик минус формула.
  for (const alg of ALGORITHMS) {
    if (alg.id === 'yellow-edges' || alg.id === 'yellow-corners-orient') continue;
    await page.click(`#screen [data-act="show"][data-alg="${alg.id}"]`);
    await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
    check(await stateIn(page, '.sheet') === algDemo(alg).start, `лист ${alg.id}: начало`);
    check(!(await page.eval('document.querySelector(".sheet .lrn-demo-plan, .sheet [data-act=view]")')), `лист ${alg.id}: лишняя подсказка`);
    await page.click('.sheet [data-act="sheet-close"]');
    await page.sleep(300);
  }
}

// ---------- вид сзади у примеров урока ----------

async function scenarioBackView(page) {
  await openApp(page, '/learn/yellowEdges');
  const fig = '#screen [data-example="yedges-adjacent"]';
  await scrollTop(page, fig);
  await page.waitFor(`document.querySelector(${q(fig + ' .player:not(.lrn-skel) .c3d')})`, 5000);
  const btn = `${fig} [data-act="view"]`;
  check(await textIn(page, btn) === 'Посмотреть сзади', '«синее сзади»: нет кнопки «Посмотреть сзади»');
  const cube = `${fig} .c3d`;
  // Подсветка «синее сзади»: наклейка 46 (задняя у заднего ребра).
  check(!(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(cube)}), 46)`)), '«синее сзади»: заднее ребро видно и так?');
  await shot(page, 'yedges-front');
  await page.click(btn);
  await page.sleep(650);
  check(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(cube)}), 46)`), '«Посмотреть сзади»: синей задней наклейки не видно');
  check(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(cube)}), 10)`), '«Посмотреть сзади»: оранжевой правой наклейки не видно');
  check(await textIn(page, btn) === 'Посмотреть спереди', '«Посмотреть сзади»: подпись не сменилась');
  check(Boolean(await page.eval(`document.querySelector(${q(fig + ' .c3d-show')})`)), 'вид сзади: пропала стрелка хода');
  await shot(page, 'yedges-back');
  // Ходы с вида сзади работают.
  await page.click(`${fig} button[aria-label="Следующий ход"]`);
  await idle(page, fig);
  // Двойное касание кубика — обычный вид и прежняя подпись.
  const c = await centerOf(page, cube);
  await tapAt(page, c);
  await page.sleep(120);
  await tapAt(page, c);
  await page.sleep(700);
  const v = await page.eval(`__r.view(document.querySelector(${q(cube)}))`);
  check(Math.abs((((v.ry + 38) % 360) + 360) % 360) < 1, `двойное касание: вид не обычный ${JSON.stringify(v)}`);
  check(await textIn(page, btn) === 'Посмотреть сзади', 'двойное касание: подпись не вернулась к «Посмотреть сзади»');
  const small = await page.eval('__r.smallTargets("#screen")');
  check(small.length === 0, `мелкие кнопки: ${small.join('; ')}`);
  // Другие примеры урока: «спереди и сзади» — тоже; в «Жёлтом кресте» — «уголок сзади слева».
  check(await page.eval('document.querySelector(\'#screen [data-example="yedges-opposite"] [data-act="view"]\')?.textContent') === 'Посмотреть сзади', '«спереди и сзади»: нет кнопки');
  await go(page, '/learn/yellowCross');
  const corner = '#screen [data-example="ycross-corner"]';
  await scrollTop(page, corner);
  await page.waitFor(`document.querySelector(${q(corner + ' .player:not(.lrn-skel) .c3d')})`, 5000);
  await page.click(`${corner} [data-act="view"]`);
  await page.sleep(650);
  const vis = await page.eval(`[46, 37].map((i) => __r.stickerOnScreen(document.querySelector(${q(corner + ' .c3d')}), i))`);
  check(vis.every(Boolean), `«уголок сзади слева»: с вида сзади не видно ${vis}`);
  check(!(await page.eval('document.querySelector(\'#screen [data-example="ycross-line"] [data-act="view"]\')')), '«палочка»: кнопка вида не нужна');
  // «Посмотреть снизу» — как раньше.
  await go(page, '/learn/daisy');
  check(await page.eval('document.querySelector(\'#screen [data-example="daisy-bottom"] [data-act="view"]\')?.textContent') === 'Посмотреть снизу', '«загляните под кубик»: нет «Посмотреть снизу»');
  await go(page, '/learn/middle');
  check(await page.eval('document.querySelectorAll("#screen [data-act=view]").length') === 0, 'средний слой: лишняя кнопка вида');
}

// ---------- «Этап», а не «Шаг» ----------

async function scenarioStageWord(page) {
  await openApp(page, '/learn');
  const metas = await page.eval('[...document.querySelectorAll("#screen .lsl-row .lsl-meta")].map((m) => m.textContent)');
  for (let i = 1; i <= 8; i++) check(metas.some((t) => t.includes(`Этап ${i}`)), `список: нет «Этап ${i}»`);
  const method = LESSONS.filter((l) => l.stage);
  check(metas.filter((t) => /Этап \d/.test(t)).length === method.length, 'список: «Этап» не у каждого урока метода');
  const noStep = async (where) => {
    const t = await page.eval('document.querySelector("#screen").textContent + " " + (document.querySelector(".sheet") ? document.querySelector(".sheet").textContent : "")');
    check(!/Шаг\s*\d|ШАГ\s*\d/.test(t), `${where}: осталось «Шаг N»`);
  };
  await noStep('список уроков');
  await go(page, '/learn/corners');
  const kicker = await textIn(page, '#screen .lsn-hero .lrn-kicker');
  check(/^Этап 3 из 8 · /.test(kicker), `урок: «${kicker}»`);
  check(/Цель этапа/.test(await textIn(page, '#screen .lsn-article')), 'урок: нет «Цель этапа»');
  for (const l of method) {
    await go(page, `/learn/${l.id}`);
    await noStep(`урок ${l.id}`);
    const k = await textIn(page, '#screen .lsn-hero .lrn-kicker');
    check(/^Этап [1-8] из 8 · /.test(k), `урок ${l.id}: «${k}»`);
  }
  await go(page, '/learn/intro');
  check(/^Основы · /.test(await textIn(page, '#screen .lsn-hero .lrn-kicker')), 'урок «Основы»: подпись в шапке');
  await go(page, '/algs');
  const heads = await page.eval('[...document.querySelectorAll("#screen .algs-stage .section-title")].map((t) => t.textContent)');
  check(heads.length === 8 && heads.every((t, i) => t.startsWith(`Этап ${i + 1} · `)), `шпаргалка: заголовки ${heads}`);
  await noStep('шпаргалка');
  await page.click('#screen [data-act="show"][data-alg="sexy"]');
  await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
  check(await textIn(page, '.sheet .muted.small') === 'Этап 3 · Белые углы', 'лист: подзаголовок не «Этап 3 · Белые углы»');
  await noStep('лист шпаргалки');
  await page.click('.sheet [data-act="sheet-close"]');
}

// ---------- лист на маленьком экране, тёмная тема, меньше движения ----------

async function scenarioSmallSheets(page) {
  for (const [width, height, tg] of [[320, 568, 'dark'], [320, 640, 'light'], [360, 640, 'dark']]) {
    await openApp(page, '/algs', { width, height, tg });
    for (const alg of ALGORITHMS) {
      await page.click(`#screen [data-act="show"][data-alg="${alg.id}"]`);
      await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
      await page.sleep(350);
      const r = await page.eval(`(() => { const s = document.querySelector('.sheet'); const done = s.querySelector('[data-act="sheet-done"]').getBoundingClientRect();
        return { over: s.scrollHeight - s.clientHeight, doneBottom: done.bottom, H: innerHeight }; })()`);
      check(r.over <= 1 && r.doneBottom <= r.H, `лист ${alg.id} ${width}×${height}: не помещается (${JSON.stringify(r)})`);
      const small = await page.eval('__r.smallTargets(".sheet")');
      check(small.length === 0, `лист ${alg.id} ${width}×${height}: мелкие кнопки ${small.join('; ')}`);
      const over = await page.eval('__r.overflow()');
      check(over.length === 0, `лист ${alg.id} ${width}×${height}: выходит за ширину ${over}`);
      if (alg.id === 'yellow-edges' || alg.id === 'yellow-corners-orient') await shot(page, `sheet-${alg.id}-${width}x${height}-${tg}`);
      await page.click('.sheet [data-act="sheet-close"]');
      await page.sleep(300);
    }
  }
  // Урок на 320 в тёмной теме: подсказки, кнопка вида, ширина.
  await openApp(page, '/learn/yellowEdges', { width: 320, height: 640, tg: 'dark' });
  const card = '#screen [data-block="alg"][data-alg="yellow-edges"]';
  await scrollTop(page, card, 60);
  await page.click(`${card} [data-act="alg-show"]`);
  await page.sleep(500);
  const over = await page.eval('__r.overflow()');
  check(over.length === 0, `урок 320 тёмная: выходит за ширину ${over}`);
  const small = await page.eval('__r.smallTargets("#screen")');
  check(small.length === 0, `урок 320 тёмная: мелкие кнопки ${small.join('; ')}`);
  await shot(page, 'edges-lesson-320-dark');
}

async function scenarioReducedMotion(page) {
  await openApp(page, '/learn/yellowCornersOrient', { reduced: true });
  const card = '#screen [data-block="alg"][data-alg="yellow-corners-orient"]';
  await scrollTop(page, card);
  await page.click(`${card} [data-act="alg-show"]`);
  await page.sleep(1200);
  check(await stateIn(page, card) === ORIENT.start, 'меньше движения: демонстрация запустилась сама');
  await page.click(`${card} .player-controls .icon-btn.big`);
  await page.waitFor(`__r.stateOf(document.querySelector(${q(card)})) === ${q(YELLOW_UP)}`, 8000).catch(() => {});
  check(await stateIn(page, card) === YELLOW_UP, 'меньше движения: «Воспроизвести» не довёл два повтора до конца');
  check(await textIn(page, `${card} [data-demo="rep"]`) === 'Повтор 2 из 2', 'меньше движения: повтор в конце');
  await go(page, '/learn/yellowEdges');
  const fig = '#screen [data-example="yedges-adjacent"]';
  await scrollTop(page, fig);
  await page.waitFor(`document.querySelector(${q(fig + ' .player:not(.lrn-skel) .c3d')})`, 5000);
  await page.click(`${fig} [data-act="view"]`);
  await page.sleep(100);
  check(await page.eval(`__r.stickerOnScreen(document.querySelector(${q(fig + ' .c3d')}), 46)`), 'меньше движения: вид сзади не сработал');
}

/** Уход с экрана с открытыми демонстрациями: кубики убраны, наблюдатели не копятся. */
async function scenarioLeaks(page) {
  await openApp(page, '/learn');
  const base = await page.eval('({ io: __r.live.io, ro: __r.live.ro, c: __r.counts() })');
  for (let i = 0; i < 4; i++) {
    await go(page, i % 2 ? '/learn/yellowEdges' : '/learn/yellowCornersOrient');
    await page.eval('(() => { document.querySelectorAll("#screen [data-act=alg-show]").forEach((b) => b.click()); return true; })()');
    await page.sleep(200);
    await page.eval('(() => { const b = document.querySelector("#screen [data-act=view]"); if (b) b.click(); return true; })()');
    await go(page, '/algs');
    await page.click(`#screen [data-act="show"][data-alg="${i % 2 ? 'yellow-edges' : 'yellow-corners-orient'}"]`);
    await page.sleep(200);
    await page.eval('(() => { const b = document.querySelector(".sheet [data-act=view]"); if (b) b.click(); return true; })()');
    await go(page, '/learn');
  }
  await page.sleep(300);
  const after = await page.eval('({ io: __r.live.io, ro: __r.live.ro, c: __r.counts() })');
  check(after.io === base.io && after.ro === base.ro, `утечки: наблюдатели ${JSON.stringify(after)} / ${JSON.stringify(base)}`);
  check(after.c.c3d === 0 && after.c.sheets === 0, `утечки: остались кубики или лист ${JSON.stringify(after.c)}`);
}

// ---------- запуск ----------

const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
const started = Date.now();
try {
  await withBrowser(async (page) => {
    const run = async (name, fn) => {
      try {
        await fn();
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
        try { await shot(page, `fail-${name.replace(/\s+/g, '-')}`); } catch { /* ignore */ }
      }
      const err = myErrors(page);
      if (err.length) failures.push(`${name}: ошибки в консоли: ${err.join(' | ').slice(0, 500)}`);
      console.log(`  · ${name} (${((Date.now() - started) / 1000).toFixed(1)} с)`);
    };
    await run('демонстрации в уроке', () => scenarioLessonDemos(page));
    await run('демонстрации в шпаргалке', () => scenarioSheetDemos(page));
    await run('вид сзади', () => scenarioBackView(page));
    await run('этапы', () => scenarioStageWord(page));
    await run('маленькие листы и тёмная тема', () => scenarioSmallSheets(page));
    await run('меньше движения', () => scenarioReducedMotion(page));
    await run('утечки', () => scenarioLeaks(page));
  });
} finally {
  server.close();
}

for (const n of [...new Set(notes)]) console.log('  ℹ ' + n);
if (failures.length) {
  console.log(`\n✗ Экраны обучения (ревью): ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures.slice(0, 60)) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Экраны обучения (ревью): ${checks} проверок пройдено. Скриншоты: .tmp/screens-learn-review-*.png`);
