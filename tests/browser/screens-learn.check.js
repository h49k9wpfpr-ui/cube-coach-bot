// Проверка экранов обучения в настоящем headless Chrome: список уроков (/learn), урок
// (/learn/:id), шпаргалка (/algs). Офлайн: Telegram подменён scripts/fake-telegram.js.
//   node tests/browser/screens-learn.check.js
// Порт 8802. Скриншоты — в .tmp/screens-learn-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется: каждый урок целиком (все 3D-примеры: кнопки проигрывателя, лента ходов,
// подсветка, которая едет вместе с деталью; все формулы «Показать» — демонстрация приходит к
// собранному кубику жёлтым вверх; все вопросы — неверный и верный ответ, вибрация; тренажёр
// ходов — все кнопки, «Отменить», «Сбросить»; кнопка тренировки; «Урок пройден» →
// «Следующий урок»; соседние уроки), список уроков (прогресс, «Следующий», все строки),
// шпаргалка (все «Показать», листы, «Урок», нотация, словарик, переходы по разделам),
// неизвестный урок, кнопка «Назад» Telegram, обычный браузер без Telegram, тёмная тема,
// 390×844 и 320×640, размеры касаний, переполнение по ширине, латиница в интерфейсе,
// prefers-reduced-motion, подписи цветов, отсутствие утечек при многократных переходах.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { SOLVED, applyMove, applyMoves, parseMoves, invertMove } from '../../webapp/js/cube/model.js';
import { LESSONS, NOTATION, GLOSSARY, trackHighlight } from '../../webapp/js/content/lessons.js';
import { ALGORITHMS } from '../../webapp/js/content/algorithms.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8802;
const BASE = `http://127.0.0.1:${PORT}/index.html`;
// Модуль хранилища приложения (путь от index.html) — для подготовки прогресса в странице.
const STORAGE_PATH = 'js/core/storage.js';
const MINE = /\/js\/screens\/(lessons|lesson|algorithms|_learn-[a-z-]+)\.js/;
const YELLOW_UP = applyMove(SOLVED, 'z2');

const failures = [];
const notes = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) failures.push(msg);
}
const shot = (page, name) => page.screenshot(path.join(TMP, `screens-learn-${name}.png`));

// ---------- код в странице ----------
function pageHelpers() {
  if (window.__t) return;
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
  // Слушатели document/window, добавленные после загрузки.
  const listeners = new Set();
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    const rem = target.removeEventListener.bind(target);
    const tag = target === window ? 'w' : 'd';
    target.addEventListener = (type, fn, opts) => { listeners.add(`${tag}:${type}:${fnId(fn)}`); return add(type, fn, opts); };
    target.removeEventListener = (type, fn, opts) => { listeners.delete(`${tag}:${type}:${fnId(fn)}`); return rem(type, fn, opts); };
  }
  const ids = new WeakMap();
  let next = 1;
  function fnId(fn) {
    if (!fn || (typeof fn !== 'function' && typeof fn !== 'object')) return 'x';
    if (!ids.has(fn)) ids.set(fn, next++);
    return ids.get(fn);
  }
  const vis = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]');
  };
  window.__t = {
    live,
    listeners: () => [...listeners].sort(),
    stateOf(root) {
      const faces = root.querySelectorAll('.c3d-face');
      if (faces.length !== 54) return null;
      const a = new Array(54);
      for (const f of faces) a[Number(f.dataset.i)] = f.querySelector('.c3d-sticker').dataset.c;
      return a.join('');
    },
    hl(root) {
      return [...root.querySelectorAll('.c3d-sticker.c3d-on')].map((s) => Number(s.closest('.c3d-face').dataset.i)).sort((x, y) => x - y);
    },
    stripIndex(root) {
      const chips = [...root.querySelectorAll('.player-strip .move')];
      return chips.filter((c) => c.classList.contains('done')).length;
    },
    smallTargets(scopeSel) {
      const out = [];
      for (const scope of document.querySelectorAll(scopeSel)) {
        for (const b of scope.querySelectorAll('button, a[href], [role="button"], summary, input')) {
          if (!vis(b)) continue;
          const r = b.getBoundingClientRect();
          if (r.width < 43.5 || r.height < 43.5) out.push(`${(b.getAttribute('aria-label') || b.textContent).trim().slice(0, 30)} ${Math.round(r.width)}×${Math.round(r.height)}`);
        }
      }
      return out;
    },
    unlabeled(scopeSel) {
      const out = [];
      for (const scope of document.querySelectorAll(scopeSel)) {
        for (const b of scope.querySelectorAll('button')) {
          if (!vis(b)) continue;
          if (!b.textContent.trim() && !b.getAttribute('aria-label')) out.push(b.outerHTML.slice(0, 80));
        }
      }
      return out;
    },
    overflow() {
      const W = window.innerWidth;
      const bad = [];
      for (const el of document.querySelectorAll('#screen *, .sheet *, #topbar *')) {
        if (el.closest('.c3d') || el.closest('.player-strip') || !vis(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.right > W + 0.5 || r.left < -0.5) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${Math.round(r.left)}…${Math.round(r.right)}`);
      }
      return { scroll: document.documentElement.scrollWidth - W, bad: bad.slice(0, 8) };
    },
    latin(scopeSel) {
      const words = new Set();
      for (const scope of document.querySelectorAll(scopeSel)) {
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (n.parentElement && n.parentElement.closest('.c3d, style, script')) continue;
          for (const m of n.textContent.matchAll(/[A-Za-z]{3,}/g)) words.add(m[0]);
        }
        for (const el of scope.querySelectorAll('[aria-label]')) {
          for (const m of el.getAttribute('aria-label').matchAll(/[A-Za-z]{3,}/g)) words.add(m[0]);
        }
      }
      return [...words];
    },
    counts() {
      return {
        c3d: document.querySelectorAll('.c3d').length,
        sheets: document.querySelectorAll('.sheet-backdrop').length,
        styles: document.querySelectorAll('#scr-learn').length,
        c3dStyles: document.querySelectorAll('#c3d-style').length,
        confetti: document.querySelectorAll('.confetti').length,
      };
    },
    haptics() {
      return window.__tg ? window.__tg.calls.filter((c) => String(c[0]).startsWith('haptic')).map((c) => c.join(':')) : [];
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

const helpers = `(${pageHelpers})()`;
const q = JSON.stringify;

async function openApp(page, route, { width = 390, height = 844, tg = 'light', reduced = false, labels = false } = {}) {
  await page.interceptTelegram(tg ? fakeTelegramScript({ colorScheme: tg, confirm: true }) : '');
  await page.colorScheme(tg === 'dark' ? 'dark' : 'light');
  await page.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: tg === 'dark' ? 'dark' : 'light' },
      { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' },
    ],
  });
  // Сначала — чистое хранилище и быстрые анимации, затем загрузка с нужного экрана.
  await page.open(`${BASE}#/learn`, { width, height, mobile: true });
  await page.eval(`(() => { localStorage.clear();
    localStorage.setItem('cubecoach.settings', ${q(JSON.stringify({ v: { speed: 3, labels }, t: Date.now() }))});
    return true; })()`);
  // Другой адрес (?r=…), чтобы страница действительно перезагрузилась, а не сменила только #.
  await page.open(`${BASE}?r=${Date.now()}#${route}`, { width, height, mobile: true });
  await page.eval(helpers);
  await waitScreen(page, route);
}

async function waitScreen(page, route) {
  await page.waitFor(`location.hash.startsWith(${q('#' + route)}) && !document.querySelector('#screen .boot') && document.querySelector('#screen').children.length > 0`, 10000);
  await page.sleep(120);
}

async function go(page, route) {
  await page.eval(`(location.hash = ${q('#' + route)}, true)`);
  await waitScreen(page, route);
}

/** Дождаться конца плавной прокрутки. */
async function waitScrollStill(page) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    await page.sleep(120);
    const y = await page.eval('window.scrollY');
    if (y === last) return;
    last = y;
  }
}

async function scrollTo(page, sel) {
  await page.eval(`(() => { const el = document.querySelector(${q(sel)}); el.scrollIntoView({ block: 'center' }); return true; })()`);
  await page.sleep(80);
}

async function waitPlayer(page, figSel) {
  await scrollTo(page, figSel);
  await page.waitFor(`document.querySelector(${q(figSel + ' .player:not(.lrn-skel) .c3d')})`, 5000);
}

async function idle(page, figSel) {
  // Дождаться конца анимации: кнопки снова доступны, ничего не крутится.
  await page.waitFor(`!document.querySelector(${q(figSel + ' .c3d-busy')})`, 5000).catch(() => {});
  await page.sleep(60);
}

function sameSet(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function myErrors(page) {
  const out = [];
  for (const e of page.errors) {
    const foreign = /\/js\/screens\/[a-z_-]+\.js/.test(e) && !MINE.test(e);
    if (foreign) notes.push('чужой экран: ' + e.split('\n')[0].slice(0, 160));
    else out.push(e);
  }
  return out;
}

// ---------- проверки урока ----------

async function checkFigure(page, lesson, block, { playAll = false } = {}) {
  const fig = `#screen [data-example="${block.id}"]`;
  const where = `${lesson.id}/${block.id}`;
  await waitPlayer(page, fig);
  const start = applyMoves(SOLVED, block.setup || '');
  const moves = parseMoves(block.moves || '');
  const frames = block.highlight ? trackHighlight(block.highlight, moves) : null;
  const end = applyMoves(start, moves);
  const st0 = await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`);
  check(st0 === start, `${where}: начальное состояние не совпадает с setup`);
  if (frames) {
    const hl0 = await page.eval(`__t.hl(document.querySelector(${q(fig)}))`);
    check(sameSet(hl0, [...frames[0]].sort((a, b) => a - b)), `${where}: подсветка в начале ${hl0}`);
  }
  check(await page.eval(`document.querySelectorAll(${q(fig + ' .player-strip .move')}).length`) === moves.length, `${where}: лента ходов`);
  // Ход вперёд
  await page.click(`${fig} button[aria-label="Следующий ход"]`);
  await idle(page, fig);
  await page.waitFor(`__t.stripIndex(document.querySelector(${q(fig)})) === 1`, 4000).catch(() => {});
  check(await page.eval(`__t.stripIndex(document.querySelector(${q(fig)}))`) === 1, `${where}: «Следующий ход» не сработал`);
  check(await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`) === applyMove(start, moves[0]), `${where}: после первого хода состояние неверно`);
  if (frames) {
    const hl1 = await page.eval(`__t.hl(document.querySelector(${q(fig)}))`);
    check(sameSet(hl1, [...frames[1]].sort((a, b) => a - b)), `${where}: подсветка не поехала за деталью после хода 1`);
  }
  // Назад
  await page.click(`${fig} button[aria-label="Ход назад"]`);
  await idle(page, fig);
  await page.waitFor(`__t.stripIndex(document.querySelector(${q(fig)})) === 0`, 4000).catch(() => {});
  check(await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`) === start, `${where}: «Ход назад» не вернул кубик`);
  // В конец
  await page.click(`${fig} button[aria-label="В конец"]`);
  await idle(page, fig);
  check(await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`) === end, `${where}: «В конец» — не то состояние`);
  if (frames) {
    const hl = await page.eval(`__t.hl(document.querySelector(${q(fig)}))`);
    check(sameSet(hl, [...frames[moves.length]].sort((a, b) => a - b)), `${where}: подсветка в конце не на детали`);
  }
  // В начало
  await page.click(`${fig} button[aria-label="В начало"]`);
  await idle(page, fig);
  check(await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`) === start, `${where}: «В начало» не сработал`);
  // Фишка в ленте → переход к ходу
  if (moves.length >= 2) {
    await page.click(`${fig} .player-strip .move:nth-child(2)`);
    await idle(page, fig);
    check(await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`) === applyMoves(start, moves.slice(0, 2)), `${where}: фишка ленты не переводит к ходу`);
  }
  // Воспроизвести до конца (быстро: скорость ×3)
  if (playAll) {
    await page.click(`${fig} button[aria-label="В начало"]`);
    await page.click(`${fig} .player-controls .icon-btn.big`);
    await page.waitFor(`__t.stateOf(document.querySelector(${q(fig)})) === ${q(end)} && !document.querySelector(${q(fig + ' .c3d-busy')})`, 12000)
      .catch(() => {});
    check(await page.eval(`__t.stateOf(document.querySelector(${q(fig)}))`) === end, `${where}: «Воспроизвести» не дошёл до конца`);
  }
}

async function checkAlg(page, lesson, alg) {
  const card = `#screen [data-block="alg"][data-alg="${alg.id}"]`;
  const where = `${lesson.id}/формула ${alg.id}`;
  await scrollTo(page, card);
  const chips = await page.eval(`[...document.querySelectorAll(${q(card + ' .lrn-formula .move')})].map((c) => c.textContent)`);
  check(chips.join(' ') === parseMoves(alg.moves).join(' '), `${where}: фишки формулы ${chips.join(' ')}`);
  const text = await page.eval(`document.querySelector(${q(card)}).textContent`);
  check(text.includes(alg.when) && text.includes(alg.mnemonic) && text.includes(alg.name), `${where}: нет названия, «когда» или подсказки`);
  check(await page.eval(`document.querySelector(${q(card + ' .lrn-alg-demo')}).hidden`), `${where}: демонстрация открыта сразу`);
  await page.click(`${card} [data-act="alg-show"]`);
  await page.waitFor(`document.querySelector(${q(card + ' .lrn-alg-demo .c3d')})`, 3000);
  check(await page.eval(`document.querySelector(${q(card + ' [data-act="alg-show"]')}).getAttribute('aria-expanded')`) === 'true', `${where}: aria-expanded`);
  const st0 = await page.eval(`__t.stateOf(document.querySelector(${q(card + ' .lrn-alg-demo')}))`);
  check(st0 === applyMoves(YELLOW_UP, parseMoves(alg.moves).slice().reverse().map(invertMove)), `${where}: демонстрация начинается не там`);
  // Автопоказ доходит до собранного кубика жёлтым вверх.
  await page.waitFor(`__t.stateOf(document.querySelector(${q(card + ' .lrn-alg-demo')})) === ${q(YELLOW_UP)} && !document.querySelector(${q(card + ' .c3d-busy')})`, 12000).catch(() => {});
  check(await page.eval(`__t.stateOf(document.querySelector(${q(card + ' .lrn-alg-demo')}))`) === YELLOW_UP, `${where}: демонстрация не пришла к собранному кубику жёлтым вверх`);
  await page.click(`${card} [data-act="alg-show"]`);
  await page.sleep(60);
  check(await page.eval(`document.querySelector(${q(card + ' .lrn-alg-demo')}).hidden && !document.querySelector(${q(card + ' .c3d')})`), `${where}: «Скрыть» не убрал кубик`);
}

async function checkQuiz(page, lesson, block, n) {
  const sel = `#screen [data-quiz="${n}"]`;
  const where = `${lesson.id}/вопрос ${n}`;
  await scrollTo(page, sel);
  const before = (await page.eval('__t.haptics()')).length;
  const wrong = block.options.findIndex((_, i) => i !== block.answer);
  await page.click(`${sel} .lsn-opt[data-i="${wrong}"]`);
  const w = await page.eval(`(() => { const b = document.querySelector(${q(sel + ` .lsn-opt[data-i="${wrong}"]`)});
    const fb = document.querySelector(${q(sel + ' .lsn-fb')});
    return { wrong: b.classList.contains('is-wrong'), disabled: b.disabled, fb: fb.className, text: fb.textContent }; })()`);
  check(w.wrong && w.disabled && w.fb.includes('no') && /Не совсем/.test(w.text), `${where}: неверный ответ не отмечен ${JSON.stringify(w)}`);
  const others = await page.eval(`[...document.querySelectorAll(${q(sel + ' .lsn-opt')})].filter((b) => !b.disabled).length`);
  check(others === block.options.length - 1, `${where}: после ошибки нельзя выбрать другой вариант`);
  await page.click(`${sel} .lsn-opt[data-i="${block.answer}"]`);
  const r = await page.eval(`(() => { const b = document.querySelector(${q(sel + ` .lsn-opt[data-i="${block.answer}"]`)});
    const fb = document.querySelector(${q(sel + ' .lsn-fb')});
    return { right: b.classList.contains('is-right'), all: [...document.querySelectorAll(${q(sel + ' .lsn-opt')})].every((x) => x.disabled),
      fb: fb.className, text: fb.textContent }; })()`);
  check(r.right && r.all && r.fb.includes('ok') && r.text.includes(block.explain), `${where}: верный ответ — нет пояснения ${JSON.stringify(r).slice(0, 200)}`);
  const hs = (await page.eval('__t.haptics()')).slice(before);
  check(hs.includes('haptic.notify:error') && hs.includes('haptic.notify:success'), `${where}: нет вибрации ошибки/успеха (${hs.join(', ')})`);
}

async function checkNotation(page) {
  const sel = '#screen [data-block="notation"]';
  await scrollTo(page, sel + ' .lsn-play-cube');
  await page.waitFor(`document.querySelector(${q(sel + ' .c3d')})`, 4000);
  check(await page.eval(`document.querySelector(${q(sel + ' [data-act="undo"]')}).disabled`), 'тренажёр: «Отменить» доступна без ходов');
  const buttons = await page.eval(`[...document.querySelectorAll(${q(sel + ' .movepad button')})].map((b) => b.textContent)`);
  const byMove = Object.fromEntries(NOTATION.map((n) => [n.move, n]));
  check(buttons.length === 30, `тренажёр: ${buttons.length} кнопок вместо 30`);
  check(NOTATION.every((n) => buttons.includes(n.move)), 'тренажёр: не все ходы из NOTATION есть на панели');
  let state = SOLVED;
  const heights = new Set();
  const padTop = new Set();
  for (const m of buttons) {
    await page.click(`${sel} .movepad button[aria-label="Ход ${m}"]`);
    state = applyMove(state, m);
    const shown = await page.eval(`({ move: document.querySelector(${q(sel + ' .lsn-play-move')}).textContent,
      title: document.querySelector(${q(sel + ' .lsn-play-title')}).textContent,
      h: document.querySelector(${q(sel + ' .lsn-play-now')}).offsetHeight,
      pad: document.querySelector(${q(sel + ' .movepad')}).offsetTop })`);
    check(shown.move === m && byMove[m] && shown.title === byMove[m].title, `тренажёр: после ${m} показано ${JSON.stringify(shown)}`);
    heights.add(shown.h);
    padTop.add(shown.pad);
  }
  check(heights.size === 1 && padTop.size === 1, `тренажёр: подсказка меняет высоту, кнопки прыгают (${[...heights]})`);
  await page.waitFor(`__t.stateOf(document.querySelector(${q(sel)})) === ${q(state)}`, 15000).catch(() => {});
  check(await page.eval(`__t.stateOf(document.querySelector(${q(sel)}))`) === state, 'тренажёр: кубик не совпал с нажатыми ходами');
  const hist = await page.eval(`document.querySelector(${q(sel + ' .lsn-play-hist')}).textContent`);
  check(/Ходы \(30\)/.test(hist), `тренажёр: история «${hist}»`);
  // Отменить последний ход
  await page.click(`${sel} [data-act="undo"]`);
  state = applyMove(state, invertMove(buttons[buttons.length - 1]));
  await page.waitFor(`__t.stateOf(document.querySelector(${q(sel)})) === ${q(state)}`, 4000).catch(() => {});
  check(await page.eval(`__t.stateOf(document.querySelector(${q(sel)}))`) === state, 'тренажёр: «Отменить» не вернул ход');
  check(/Отменили/.test(await page.eval(`document.querySelector(${q(sel + ' .lsn-play-title')}).textContent`)), 'тренажёр: не сказано, что ход отменён');
  // Сброс
  await page.click(`${sel} [data-act="reset"]`);
  await page.sleep(80);
  check(await page.eval(`__t.stateOf(document.querySelector(${q(sel)}))`) === SOLVED, 'тренажёр: «Сбросить» не собрал кубик');
  check(await page.eval(`document.querySelector(${q(sel + ' [data-act="reset"]')}).disabled`), 'тренажёр: «Сбросить» доступна после сброса');
  // R, затем R' — «Кубик снова собран»
  await page.click(`${sel} .movepad button[aria-label="Ход R"]`);
  await page.click(`${sel} .movepad button[aria-label="Ход R'"]`);
  check(/снова собран/.test(await page.eval(`document.querySelector(${q(sel + ' .lsn-play-hist')}).textContent`)), 'тренажёр: нет «Кубик снова собран»');
  await page.click(`${sel} [data-act="reset"]`);
}

async function checkLesson(page, lesson, { screenshots = false } = {}) {
  await go(page, `/learn/${lesson.id}`);
  check(await page.eval('document.getElementById("topbar-title").textContent') === lesson.title, `${lesson.id}: заголовок шапки`);
  check(await page.eval('window.__tg.backButton.visible'), `${lesson.id}: нет кнопки «Назад» Telegram`);
  const blocks = lesson.blocks;
  // Все блоки на месте
  const counts = await page.eval(`(() => {
    const a = document.querySelector('#screen .lsn-article');
    return { text: a.querySelectorAll(':scope > .prose').length, cube: a.querySelectorAll('[data-block="cube"]').length,
      alg: a.querySelectorAll('[data-block="alg"]').length, tip: a.querySelectorAll('.callout.tip').length,
      warn: a.querySelectorAll('.callout.warn').length, quiz: a.querySelectorAll('[data-block="quiz"]').length,
      notation: a.querySelectorAll('[data-block="notation"]').length, practice: a.querySelectorAll('[data-block="practice"]').length };
  })()`);
  for (const type of Object.keys(counts)) {
    const want = blocks.filter((b) => b.type === type).length;
    check(counts[type] === want, `${lesson.id}: блоков ${type} ${counts[type]} вместо ${want}`);
  }
  // Кубики создаются лениво: внизу длинного урока их ещё нет
  const created0 = await page.eval('document.querySelectorAll("#screen .c3d").length');
  const figs = blocks.filter((b) => b.type === 'cube');
  if (figs.length >= 3) check(created0 < figs.length, `${lesson.id}: все кубики созданы сразу (${created0})`);
  if (screenshots) await shot(page, `lesson-${lesson.id}-top`);

  for (const block of figs) {
    // «Воспроизвести» целиком — у первого примера урока и у коротких (остальные кнопки — у всех).
    const len = parseMoves(block.moves).length;
    await checkFigure(page, lesson, block, { playAll: len <= 3 || (block === figs[0] && len <= 8) });
  }
  for (const block of blocks.filter((b) => b.type === 'alg')) {
    const alg = ALGORITHMS.find((a) => a.id === block.id);
    await checkAlg(page, lesson, alg);
  }
  let n = 0;
  for (const block of blocks) {
    if (block.type !== 'quiz') continue;
    n += 1;
    await checkQuiz(page, lesson, block, n);
  }
  if (blocks.some((b) => b.type === 'notation')) await checkNotation(page);

  // Тренировка этапа
  const practice = blocks.find((b) => b.type === 'practice');
  if (practice) {
    await scrollTo(page, '#screen [data-act="practice"]');
    await page.click('#screen [data-act="practice"]');
    await page.waitFor(`location.hash === ${q('#/practice/' + practice.stage)}`, 3000).catch(() => {});
    check(await page.eval('location.hash') === `#/practice/${practice.stage}`, `${lesson.id}: «Тренироваться» ведёт не туда`);
    await page.sleep(150);
    await page.eval('(history.back(), true)');
    await waitScreen(page, `/learn/${lesson.id}`);
  }

  // Урок пройден → «Следующий урок»
  await scrollTo(page, '#screen .lsn-end');
  const idx = LESSONS.indexOf(lesson);
  const next = LESSONS[idx + 1];
  const before = (await page.eval('__t.haptics()')).length;
  await page.click('#screen [data-act="done"]');
  await page.sleep(80);
  const done = await page.eval(`(() => {
    const raw = JSON.parse(localStorage.getItem('cubecoach.progress') || 'null');
    return { stored: Boolean(raw && raw.v && raw.v.lessons && raw.v.lessons[${q(lesson.id)}] && raw.v.lessons[${q(lesson.id)}].done),
      badge: !document.querySelector('#screen .lsn-hero .badge.success').hidden,
      next: document.querySelector('#screen [data-act="next"], #screen [data-act="list"]')?.textContent || '',
      focused: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.act : null,
      confetti: document.querySelectorAll('.confetti').length };
  })()`);
  check(done.stored, `${lesson.id}: урок не отмечен пройденным`);
  check(done.badge, `${lesson.id}: нет отметки «Пройден» в шапке урока`);
  check(next ? done.next.includes(`Следующий урок: ${next.title}`) : /Ко всем урокам/.test(done.next), `${lesson.id}: кнопка после прохождения «${done.next}»`);
  check(done.focused === (next ? 'next' : 'list'), `${lesson.id}: фокус не на следующем действии`);
  check(done.confetti === 1, `${lesson.id}: нет праздника`);
  const hs = (await page.eval('__t.haptics()')).slice(before);
  check(hs.includes('haptic.notify:success'), `${lesson.id}: нет вибрации успеха при «Урок пройден»`);
  if (screenshots) await shot(page, `lesson-${lesson.id}-done`);

  // Соседние уроки
  const prev = LESSONS[idx - 1];
  check(Boolean(await page.eval('document.querySelector("#screen [data-act=nav-prev]")')) === Boolean(prev), `${lesson.id}: кнопка предыдущего урока`);
  check(Boolean(await page.eval('document.querySelector("#screen [data-act=nav-next]")')) === Boolean(next), `${lesson.id}: кнопка следующего урока`);
  if (prev) {
    await page.click('#screen [data-act="nav-prev"]');
    await waitScreen(page, `/learn/${prev.id}`);
    check(await page.eval('document.getElementById("topbar-title").textContent') === prev.title, `${lesson.id}: «Назад» открыл не тот урок`);
    await go(page, `/learn/${lesson.id}`);
  }
  if (next) {
    await scrollTo(page, '#screen [data-act="nav-next"]');
    await page.click('#screen [data-act="nav-next"]');
    await waitScreen(page, `/learn/${next.id}`);
    check(await page.eval('window.scrollY') < 5, `${lesson.id}: следующий урок открылся не сверху`);
    await go(page, `/learn/${lesson.id}`);
    await scrollTo(page, '#screen [data-act="next"]');
    await page.click('#screen [data-act="next"]');
    await waitScreen(page, `/learn/${next.id}`);
    check(await page.eval('document.getElementById("topbar-title").textContent') === next.title, `${lesson.id}: «Следующий урок» открыл не тот урок`);
  } else {
    await page.click('#screen [data-act="list"]');
    await waitScreen(page, '/learn');
  }
}

// ---------- сценарии ----------

async function scenarioLessons(page) {
  await openApp(page, '/learn');
  const base = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners() })');
  check(await page.eval('document.getElementById("topbar-title").textContent') === 'Уроки', 'список: заголовок');
  check(!(await page.eval('window.__tg.backButton.visible')), 'список: кнопка «Назад» видна на корне вкладки');
  // Новичок: «Начать», «Следующий» — первый урок
  const s0 = await page.eval(`({ primary: document.querySelector('#screen [data-act="primary"]').textContent,
    rows: document.querySelectorAll('#screen .lsl-row').length,
    next: [...document.querySelectorAll('#screen .lsl-row.is-next')].map((r) => r.dataset.lesson),
    groups: [...document.querySelectorAll('#screen .section-title')].map((t) => t.textContent),
    steps: [...document.querySelectorAll('#screen .lsl-row .lsl-meta')].map((m) => m.textContent),
    checks: document.querySelectorAll('#screen .lsl-check').length,
    bar: document.querySelector('#screen .lsl-hero .progress').getAttribute('aria-valuenow') })`);
  check(/Начать: Знакомство с кубиком/.test(s0.primary), `список: главная кнопка «${s0.primary}»`);
  check(s0.rows === LESSONS.length, `список: ${s0.rows} строк`);
  check(s0.next.length === 1 && s0.next[0] === LESSONS[0].id, `список: «Следующий» ${s0.next}`);
  check(['Основы', 'Метод для начинающих', 'Дальше', 'Справка'].every((g) => s0.groups.includes(g)), `список: группы ${s0.groups}`);
  for (let i = 1; i <= 8; i++) check(s0.steps.some((t) => t.includes(`Шаг ${i}`)), `список: нет «Шаг ${i}»`);
  check(s0.steps.every((t) => /\d+\sмин/.test(t)), 'список: у урока нет длительности');
  check(s0.checks === 0 && s0.bar === '0', 'список: у новичка есть пройденные уроки');
  await shot(page, 'list-390-new');
  // Шапка: «Шпаргалка»
  await page.click('#topbar-actions button');
  await waitScreen(page, '/algs');
  check(await page.eval('window.__tg.backButton.visible'), 'шпаргалка: нет «Назад»');
  await page.eval('(window.__tg.pressBack(), true)');
  await waitScreen(page, '/learn');
  // Каждая строка открывает свой урок; «Назад» Telegram возвращает к списку
  for (const l of LESSONS) {
    await page.click(`#screen .lsl-row[data-lesson="${l.id}"]`);
    await waitScreen(page, `/learn/${l.id}`);
    check(await page.eval('document.getElementById("topbar-title").textContent') === l.title, `список → ${l.id}: заголовок`);
    await page.eval('(window.__tg.pressBack(), true)');
    await waitScreen(page, '/learn');
    check(await page.eval('location.hash') === '#/learn', `список → ${l.id}: «Назад» не вернул к списку`);
  }
  // Справка
  await page.click('#screen [data-act="algs"]');
  await waitScreen(page, '/algs');
  await page.eval('(window.__tg.pressBack(), true)');
  await waitScreen(page, '/learn');
  await page.click('#screen [data-act="glossary"]');
  await waitScreen(page, '/algs');
  await page.sleep(250);
  const gl = await page.eval(`(() => { const r = document.getElementById('algs-glossary').getBoundingClientRect(); return r.top; })()`);
  check(gl >= 0 && gl < 200, `словарик: раздел не прокручен к началу (${Math.round(gl)})`);
  await page.eval('(window.__tg.pressBack(), true)');
  await waitScreen(page, '/learn');
  // Главная кнопка
  await page.click('#screen [data-act="primary"]');
  await waitScreen(page, '/learn/intro');
  await page.eval('(window.__tg.pressBack(), true)');
  await waitScreen(page, '/learn');
  const hs = await page.eval('__t.haptics()');
  check(hs.includes('haptic.select') && hs.includes('haptic.impact:medium'), `список: нет вибрации при нажатиях (${hs.slice(-5)})`);

  // Часть пройдена — «Продолжить», отметки, «Следующий» — первый непройденный
  await page.eval(`(async () => { const s = await import(new URL(${q(STORAGE_PATH)}, location.href).href); s.markLessonDone('intro'); s.markLessonDone('notation'); s.markLessonDone('cross'); return true; })()`);
  await page.sleep(100);
  const s1 = await page.eval(`({ primary: document.querySelector('#screen [data-act="primary"]').textContent,
    title: document.querySelector('#screen .lsl-hero-title').textContent,
    next: [...document.querySelectorAll('#screen .lsl-row.is-next')].map((r) => r.dataset.lesson),
    done: [...document.querySelectorAll('#screen .lsl-row.is-done')].map((r) => r.dataset.lesson),
    bar: document.querySelector('#screen .lsl-hero .progress > i').style.width })`);
  check(/Продолжить: Ромашка/.test(s1.primary) && /Пройдено 3 из 11/.test(s1.title), `список: прогресс ${JSON.stringify(s1)}`);
  check(s1.next.join() === 'daisy' && s1.done.join() === 'intro,notation,cross', `список: отметки ${JSON.stringify(s1)}`);
  check(s1.bar === '27%', `список: полоса прогресса ${s1.bar}`);
  await shot(page, 'list-390-progress');
  // Облако Telegram получило прогресс
  await page.sleep(900);
  check(await page.eval('window.__tg.calls.some((c) => c[0] === "cloud.set" && c[1] === "cc_progress")'), 'прогресс не ушёл в облако Telegram');

  // Всё пройдено
  await page.eval(`(async () => { const s = await import(new URL(${q(STORAGE_PATH)}, location.href).href); ${q(LESSONS.map((l) => l.id))}.forEach((id) => s.markLessonDone(id)); return true; })()`);
  await page.sleep(100);
  const s2 = await page.eval(`({ title: document.querySelector('#screen .lsl-hero-title').textContent,
    primary: document.querySelector('#screen [data-act="primary"]').textContent,
    next: document.querySelectorAll('#screen .lsl-row.is-next').length, checks: document.querySelectorAll('#screen .lsl-check').length })`);
  check(/Все уроки пройдены/.test(s2.title) && /тренировке/.test(s2.primary) && s2.next === 0 && s2.checks === LESSONS.length, `список: всё пройдено ${JSON.stringify(s2)}`);
  await shot(page, 'list-390-all-done');
  await page.click('#screen [data-act="primary"]');
  await page.waitFor('location.hash === "#/train"', 3000).catch(() => {});
  check(await page.eval('location.hash') === '#/train', 'список: «Перейти к тренировке» ведёт не туда');
  await go(page, '/learn');

  // Неизвестный урок
  await go(page, '/learn/nope');
  const nf = await page.eval(`({ title: document.getElementById('topbar-title').textContent, text: document.querySelector('#screen').textContent })`);
  check(/не найден/.test(nf.title) && /Такого урока нет/.test(nf.text), 'неизвестный урок: нет понятного сообщения');
  await shot(page, 'lesson-not-found');
  await page.click('#screen [data-act="to-list"]');
  await waitScreen(page, '/learn');
  await go(page, '/learn/constructor');
  check(/Такого урока нет/.test(await page.eval('document.querySelector("#screen").textContent')), 'урок «constructor» не должен открываться');
  await go(page, '/learn');

  const after = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners(), c: __t.counts() })');
  check(after.io === base.io && after.ro === base.ro, `список: наблюдатели не убраны ${JSON.stringify(after)} / ${JSON.stringify(base)}`);
  check(JSON.stringify(after.l) === JSON.stringify(base.l), `список: остались слушатели ${after.l.filter((x) => !base.l.includes(x))}`);
  check(after.c.c3d === 0 && after.c.sheets === 0 && after.c.styles === 1, `список: остатки ${JSON.stringify(after.c)}`);
}

async function scenarioAllLessons(page) {
  await openApp(page, '/learn');
  const base = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners() })');
  for (const lesson of LESSONS) {
    await checkLesson(page, lesson, { screenshots: ['corners', 'notation', 'yellowCornersOrient'].includes(lesson.id) });
    const err = myErrors(page);
    if (err.length) { failures.push(`${lesson.id}: ошибки в консоли: ${err.join(' | ').slice(0, 400)}`); page.errors.length = 0; }
  }
  await go(page, '/learn');
  await page.sleep(100);
  const after = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners(), c: __t.counts() })');
  check(after.io === base.io && after.ro === base.ro, `уроки: наблюдатели не убраны ${JSON.stringify(after)} / ${JSON.stringify(base)}`);
  check(JSON.stringify(after.l) === JSON.stringify(base.l), `уроки: остались слушатели ${after.l.filter((x) => !base.l.includes(x))}`);
  check(after.c.c3d === 0 && after.c.sheets === 0 && after.c.styles === 1 && after.c.c3dStyles <= 1, `уроки: остатки ${JSON.stringify(after.c)}`);
}

async function scenarioAlgs(page) {
  await openApp(page, '/algs');
  check(await page.eval('document.getElementById("topbar-title").textContent') === 'Шпаргалка', 'шпаргалка: заголовок');
  const info = await page.eval(`({
    cards: [...document.querySelectorAll('#screen .lrn-alg')].map((c) => c.dataset.alg),
    stages: [...document.querySelectorAll('#screen .algs-stage')].map((s) => s.dataset.stage),
    heads: [...document.querySelectorAll('#screen .algs-stage .section-title')].map((t) => t.textContent),
    nota: [...document.querySelectorAll('#screen .algs-nota [data-move]')].map((b) => b.dataset.move),
    gloss: document.querySelectorAll('#screen .algs-gloss dt').length })`);
  check(info.cards.join() === ALGORITHMS.map((a) => a.id).join(), `шпаргалка: формулы ${info.cards}`);
  check(info.stages.join() === 'daisy,cross,corners,middle,yellowCross,yellowEdges,yellowCornersPos,yellowCornersOrient', `шпаргалка: этапы ${info.stages}`);
  check(info.heads[2] === 'Шаг 3 · Белые углы', `шпаргалка: заголовок этапа ${info.heads[2]}`);
  check(info.nota.join() === NOTATION.map((n) => n.move).join(), 'шпаргалка: нотация не вся');
  check(info.gloss === GLOSSARY.length, 'шпаргалка: словарик не весь');
  await shot(page, 'algs-390-top');
  const base = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners() })');
  for (const alg of ALGORITHMS) {
    const card = `#screen .lrn-alg[data-alg="${alg.id}"]`;
    const text = await page.eval(`document.querySelector(${q(card)}).textContent`);
    check(text.includes(alg.name) && text.includes(alg.when) && text.includes(alg.mnemonic), `шпаргалка ${alg.id}: текст карточки`);
    await page.click(`${card} [data-act="show"]`);
    await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
    const start = applyMoves(YELLOW_UP, parseMoves(alg.moves).slice().reverse().map(invertMove));
    check(await page.eval('__t.stateOf(document.querySelector(".sheet"))') === start, `шпаргалка ${alg.id}: старт демонстрации`);
    check(await page.eval('window.__tg.backButton.visible'), `шпаргалка ${alg.id}: нет «Назад» при открытом листе`);
    await page.waitFor(`__t.stateOf(document.querySelector(".sheet")) === ${q(YELLOW_UP)} && !document.querySelector('.sheet .c3d-busy')`, 12000).catch(() => {});
    check(await page.eval('__t.stateOf(document.querySelector(".sheet"))') === YELLOW_UP, `шпаргалка ${alg.id}: кубик не пришёл к собранному жёлтым вверх`);
    if (alg.id === 'middle-right') await shot(page, 'algs-390-sheet');
    // Закрываем по-разному: крестик, «Готово», «Назад» Telegram, фон, Escape
    const how = ALGORITHMS.indexOf(alg) % 5;
    if (how === 0) await page.click('.sheet [data-act="sheet-close"]');
    else if (how === 1) await page.click('.sheet [data-act="sheet-done"]');
    else if (how === 2) await page.eval('(window.__tg.pressBack(), true)');
    else if (how === 3) await page.eval(`(document.querySelector('.sheet-backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true })), true)`);
    else await page.eval(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true)`);
    await page.sleep(80);
    check(await page.eval('location.hash') === '#/algs', `шпаргалка ${alg.id}: закрытие листа ушло с экрана`);
    const c = await page.eval('__t.counts()');
    check(c.sheets === 0 && c.c3d === 0, `шпаргалка ${alg.id}: лист или кубик остались ${JSON.stringify(c)}`);
  }
  // «Назад» после закрытия листа снова уходит с экрана — проверим в конце.
  // Нотация: каждый ход показывает свой лист
  for (const n of NOTATION) {
    await page.click(`#screen .algs-nota [data-move="${n.move}"]`);
    await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
    const head = await page.eval('document.querySelector(".sheet .h2").textContent');
    check(head === `${n.move} — ${n.title}`, `нотация ${n.move}: заголовок «${head}»`);
    const end = applyMove(SOLVED, n.move);
    // Сам проигрыш проверен на формулах выше; здесь — сразу к концу кнопкой проигрывателя.
    await page.click('.sheet button[aria-label="В конец"]');
    await page.waitFor(`__t.stateOf(document.querySelector(".sheet")) === ${q(end)}`, 3000).catch(() => {});
    check(await page.eval('__t.stateOf(document.querySelector(".sheet"))') === end, `нотация ${n.move}: кубик не сделал ход`);
    if (n.move === 'x2') await shot(page, 'algs-390-notation-sheet');
    await page.click('.sheet [data-act="sheet-close"]');
    await page.sleep(40);
  }
  // «Урок» у каждого этапа
  for (const stage of info.stages) {
    await page.click(`#screen .algs-stage[data-stage="${stage}"] [data-act="lesson"]`);
    const lesson = LESSONS.find((l) => l.stage === stage);
    await waitScreen(page, `/learn/${lesson.id}`);
    await page.eval('(window.__tg.pressBack(), true)');
    await waitScreen(page, '/algs');
  }
  // Переходы по разделам
  for (const [jump, id] of [['notation', 'algs-notation'], ['glossary', 'algs-glossary']]) {
    await page.eval('(window.scrollTo(0, 0), true)');
    await page.click(`#screen [data-jump="${jump}"]`);
    await waitScrollStill(page);
    const top = await page.eval(`document.getElementById(${q(id)}).getBoundingClientRect().top`);
    check(top >= 40 && top < 140, `шпаргалка: переход «${jump}» — раздел на ${Math.round(top)} px`);
    if (jump === 'notation') await shot(page, 'algs-390-notation');
    if (jump === 'glossary') await shot(page, 'algs-390-glossary');
  }
  await page.eval('(window.__tg.pressBack(), true)');
  await page.waitFor('location.hash === "#/learn"', 3000).catch(() => {});
  check(await page.eval('location.hash') === '#/learn', 'шпаргалка: «Назад» после листов не вернул к урокам');
  await page.sleep(100);
  const after = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners(), c: __t.counts() })');
  check(after.ro === base.ro && after.io === base.io, `шпаргалка: наблюдатели ${JSON.stringify(after)} / ${JSON.stringify(base)}`);
  check(JSON.stringify(after.l) === JSON.stringify(base.l), `шпаргалка: остались слушатели ${after.l.filter((x) => !base.l.includes(x))}`);
  // Уход с экрана при открытом листе: лист и кубик убираются
  await go(page, '/algs');
  await page.click('#screen [data-act="show"][data-alg="sexy"]');
  await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
  await go(page, '/learn');
  await page.sleep(100);
  const c2 = await page.eval('({ c: __t.counts(), l: __t.listeners(), back: window.__tg.backButton.visible })');
  check(c2.c.sheets === 0 && c2.c.c3d === 0, `шпаргалка: лист пережил уход с экрана ${JSON.stringify(c2.c)}`);
  check(JSON.stringify(c2.l) === JSON.stringify(base.l), 'шпаргалка: слушатель листа остался после ухода');
  check(!c2.back, 'шпаргалка: на корне вкладки осталась кнопка «Назад»');
}

/** Внешний вид: ширина, касания, подписи, латиница — на всех экранах в разных размерах. */
async function scenarioLayout(page, { width, height, tg, sweep = true }) {
  const tag = `${width}-${tg}`;
  await openApp(page, '/learn', { width, height, tg });
  await page.eval(`(async () => { const s = await import(new URL(${q(STORAGE_PATH)}, location.href).href); s.markLessonDone('intro'); return true; })()`);
  await page.sleep(60);
  const routes = sweep ? ['/learn', '/algs', ...LESSONS.map((l) => `/learn/${l.id}`)] : ['/learn', '/algs', '/learn/corners'];
  for (const r of routes) {
    await go(page, r);
    // Прокрутить до конца, чтобы создались все кубики
    const H = await page.eval('document.documentElement.scrollHeight');
    for (let y = 0; y < H; y += height * 0.8) {
      await page.eval(`(window.scrollTo(0, ${y}), true)`);
      await page.sleep(30);
    }
    await page.eval('(window.scrollTo(0, document.documentElement.scrollHeight), true)');
    await page.sleep(150);
    // Открыть все демонстрации формул в уроке
    await page.eval(`(() => { document.querySelectorAll('#screen [data-act="alg-show"]').forEach((b) => b.click()); return true; })()`);
    await page.sleep(150);
    const o = await page.eval('__t.overflow()');
    check(o.scroll <= 0 && o.bad.length === 0, `${tag} ${r}: выходит за ширину экрана ${JSON.stringify(o)}`);
    const small = await page.eval('__t.smallTargets("#screen, #topbar-actions")');
    check(small.length === 0, `${tag} ${r}: мелкие кнопки: ${small.slice(0, 6).join('; ')}`);
    const unl = await page.eval('__t.unlabeled("#screen, #topbar-actions")');
    check(unl.length === 0, `${tag} ${r}: кнопки без подписи: ${unl.slice(0, 3).join('; ')}`);
    const latin = (await page.eval('__t.latin("#screen, #topbar")')).filter((w) => !['CFOP'].includes(w));
    check(latin.length === 0, `${tag} ${r}: латиница в интерфейсе: ${latin.join(', ')}`);
    const players = await page.eval('[...document.querySelectorAll("#screen .player-controls")].map((c) => c.scrollWidth - c.clientWidth)');
    check(players.every((d) => d <= 0), `${tag} ${r}: кнопки проигрывателя не помещаются ${players}`);
  }
  // Скриншоты ключевых мест
  await go(page, '/learn');
  await shot(page, `list-${tag}`);
  await go(page, '/learn/corners');
  await shot(page, `lesson-corners-top-${tag}`);
  await waitPlayer(page, '#screen [data-example="corners-right"]');
  await page.eval(`(() => { const el = document.querySelector('#screen [data-example="corners-right"]'); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -60); return true; })()`);
  await page.sleep(150);
  await shot(page, `lesson-figure-${tag}`);
  await page.eval(`(() => { const el = document.querySelector('#screen [data-alg="sexy"]'); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -60); return true; })()`);
  await page.sleep(100);
  await page.click('#screen [data-alg="sexy"] [data-act="alg-show"]');
  await page.sleep(900);
  const demo = await page.eval(`(() => { const r = document.querySelector('#screen [data-alg="sexy"] .lrn-alg-demo .player-controls').getBoundingClientRect();
    const f = document.querySelector('#screen [data-alg="sexy"] .lrn-formula').getBoundingClientRect();
    const tab = document.getElementById('tabbar').getBoundingClientRect();
    const top = document.getElementById('topbar').getBoundingClientRect();
    return { bottom: r.bottom, limit: tab.top, chipsTop: f.top, topbar: top.bottom }; })()`);
  check(demo.bottom <= demo.limit + 1, `${tag}: демонстрация формулы открылась за краем экрана ${JSON.stringify(demo)}`);
  check(demo.chipsTop >= demo.topbar - 1, `${tag}: при демонстрации не видно фишек формулы ${JSON.stringify(demo)}`);
  await shot(page, `lesson-alg-demo-${tag}`);
  await page.eval(`(() => { const el = document.querySelector('#screen [data-quiz="2"]'); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -60); return true; })()`);
  await page.click('#screen [data-quiz="2"] .lsn-opt[data-i="0"]');
  await page.click('#screen [data-quiz="2"] .lsn-opt[data-i="1"]');
  await page.eval(`(() => { const el = document.querySelector('#screen [data-quiz="2"]'); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -60); return true; })()`);
  await page.sleep(100);
  await shot(page, `lesson-quiz-${tag}`);
  await page.eval('(window.scrollTo(0, document.documentElement.scrollHeight), true)');
  await page.sleep(100);
  await shot(page, `lesson-end-${tag}`);
  await go(page, '/learn/notation');
  await page.eval(`(() => { const el = document.querySelector('#screen [data-block="notation"]'); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -56); return true; })()`);
  await page.sleep(300);
  await page.click('#screen [data-block="notation"] .movepad button[aria-label="Ход B"]');
  await page.sleep(400);
  await page.eval(`(() => { const el = document.querySelector('#screen [data-block="notation"]'); el.scrollIntoView({ block: 'start' }); window.scrollBy(0, -56); return true; })()`);
  await shot(page, `lesson-notation-${tag}`);
  await go(page, '/algs');
  await shot(page, `algs-${tag}`);
  await page.click('#screen [data-act="show"][data-alg="middle-right"]');
  await page.sleep(1200);
  await shot(page, `algs-sheet-${tag}`);
  const o = await page.eval('__t.overflow()');
  check(o.scroll <= 0 && o.bad.length === 0, `${tag}: лист шпаргалки шире экрана ${JSON.stringify(o)}`);
  const small = await page.eval('__t.smallTargets(".sheet")');
  check(small.length === 0, `${tag}: мелкие кнопки в листе: ${small.join('; ')}`);
  const fit = await page.eval('(() => { const s = document.querySelector(".sheet"); return s.scrollHeight - s.clientHeight; })()');
  if (fit > 0) notes.push(`${tag}: лист шпаргалки прокручивается на ${fit} px`);
  await page.click('.sheet [data-act="sheet-close"]');
  const err = myErrors(page);
  if (err.length) failures.push(`${tag}: ошибки: ${err.join(' | ').slice(0, 400)}`);
  page.errors.length = 0;
}

/** Заготовка на месте кубика той же высоты, что и кубик: страница не прыгает. */
async function scenarioNoJump(page) {
  await openApp(page, '/learn/yellowCornersOrient');
  const last = '#screen [data-example="yco-three"] .lsn-slot';
  const h0 = await page.eval(`(() => { const s = document.querySelector(${q(last)}); return { h: s.getBoundingClientRect().height, skel: Boolean(s.querySelector('.lrn-skel')) }; })()`);
  check(h0.skel, 'заготовка: последний кубик урока создан заранее (не лениво)');
  await waitPlayer(page, '#screen [data-example="yco-three"]');
  const h1 = await page.eval(`document.querySelector(${q(last)}).getBoundingClientRect().height`);
  check(Math.abs(h1 - h0.h) <= 1, `заготовка: высота ${h0.h} → ${h1} (страница прыгнет)`);
  // Обычный браузер без Telegram: своя кнопка «Назад» в шапке
}

async function scenarioPlainBrowser(page) {
  await openApp(page, '/learn', { tg: '' });
  check(await page.eval('!window.Telegram || !window.Telegram.WebApp'), 'обычный браузер: Telegram не должен быть');
  await page.click('#screen .lsl-row[data-lesson="cross"]');
  await waitScreen(page, '/learn/cross');
  check(await page.eval('!document.getElementById("topbar-back").hidden'), 'обычный браузер: нет своей кнопки «Назад»');
  await shot(page, 'plain-browser-lesson');
  await scrollTo(page, '#screen [data-quiz="1"]');
  await page.click('#screen [data-quiz="1"] .lsn-opt[data-i="1"]');
  check(await page.eval('document.querySelector("#screen [data-quiz=\\"1\\"] .lsn-fb").classList.contains("ok")'), 'обычный браузер: вопрос не работает');
  await page.click('#topbar-back');
  await waitScreen(page, '/learn');
  check(await page.eval('location.hash') === '#/learn', 'обычный браузер: «Назад» не вернул к списку');
  await go(page, '/algs');
  await page.click('#screen [data-act="show"][data-alg="sexy"]');
  await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
  // Касание фона в первые полсекунды считается вторым касанием двойного нажатия
  // «Показать» и лист не закрывает (см. screens-learn.extra.check.js) — ждём, как человек.
  await page.sleep(600);
  await page.click('#topbar-back');
  await page.sleep(100);
  check(await page.eval('location.hash') === '#/algs', 'обычный браузер: «Назад» при листе ушёл с экрана');
  check(await page.eval('document.querySelectorAll(".sheet-backdrop").length') === 0, 'обычный браузер: «Назад» не закрыл лист');
  const err = myErrors(page);
  if (err.length) failures.push(`обычный браузер: ошибки: ${err.join(' | ').slice(0, 400)}`);
  page.errors.length = 0;
}

async function scenarioReducedMotionAndLabels(page) {
  await openApp(page, '/learn/corners', { reduced: true, labels: true });
  await waitPlayer(page, '#screen [data-example="corners-right"]');
  check(await page.eval('document.querySelector("#screen [data-example=\\"corners-right\\"] .c3d").classList.contains("c3d-labels")'), 'подписи цветов: настройка не учтена');
  await scrollTo(page, '#screen [data-alg="sexy"]');
  await page.click('#screen [data-alg="sexy"] [data-act="alg-show"]');
  await page.sleep(1200);
  const st = await page.eval('__t.stateOf(document.querySelector("#screen [data-alg=\\"sexy\\"] .lrn-alg-demo"))');
  const start = applyMoves(YELLOW_UP, ["U", "R", "U'", "R'"]);
  check(st === start, 'меньше движения: демонстрация не должна запускаться сама');
  await page.click('#screen [data-alg="sexy"] .lrn-alg-demo button[aria-label="Воспроизвести"]');
  await page.waitFor(`__t.stateOf(document.querySelector('#screen [data-alg="sexy"] .lrn-alg-demo')) === ${q(YELLOW_UP)}`, 5000).catch(() => {});
  check(await page.eval('__t.stateOf(document.querySelector("#screen [data-alg=\\"sexy\\"] .lrn-alg-demo"))') === YELLOW_UP, 'меньше движения: «Воспроизвести» не довёл до конца');
  await page.eval('(window.scrollTo(0, document.documentElement.scrollHeight), true)');
  await page.click('#screen [data-act="done"]');
  await page.sleep(60);
  check(await page.eval('document.querySelectorAll(".confetti").length') === 0, 'меньше движения: конфетти не нужно');
  check(Boolean(await page.eval('document.querySelector("#screen [data-act=next]")')), 'меньше движения: нет «Следующий урок»');
  await go(page, '/algs');
  await page.click('#screen [data-act="show"][data-alg="yellow-edges"]');
  await page.sleep(900);
  check(await page.eval('__t.stateOf(document.querySelector(".sheet"))') === algStart('yellow-edges'), 'меньше движения: лист не должен проигрывать сам');
  await page.click('.sheet [data-act="sheet-close"]');
  const err = myErrors(page);
  if (err.length) failures.push(`меньше движения: ошибки: ${err.join(' | ').slice(0, 400)}`);
  page.errors.length = 0;
}

function algStart(id) {
  const alg = ALGORITHMS.find((a) => a.id === id);
  return applyMoves(YELLOW_UP, parseMoves(alg.moves).slice().reverse().map(invertMove));
}

/** Многократные переходы туда-обратно: нет ошибок, кубики и наблюдатели не копятся. */
async function scenarioStress(page) {
  await openApp(page, '/learn');
  const base = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners(), c: __t.counts() })');
  for (let i = 0; i < 12; i++) {
    const lesson = LESSONS[(i * 5) % LESSONS.length];
    await page.click(`#screen .lsl-row[data-lesson="${lesson.id}"]`);
    await waitScreen(page, `/learn/${lesson.id}`);
    await page.eval('(window.scrollTo(0, document.documentElement.scrollHeight / 2), true)');
    await page.sleep(60);
    const fig = await page.eval('(() => { const b = document.querySelector("#screen .player:not(.lrn-skel) .icon-btn.big"); if (b) b.click(); return Boolean(b); })()');
    if (i % 3 === 0) {
      await page.eval('(() => { const b = document.querySelector("#screen [data-act=alg-show]"); if (b) b.click(); return true; })()');
    }
    await page.sleep(fig ? 120 : 30);
    if (i % 2) {
      await page.eval('(window.__tg.pressBack(), true)');
    } else {
      await go(page, '/algs');
      await page.click('#screen [data-act="show"][data-alg="yellow-cross"]');
      await page.sleep(80);
      await go(page, '/learn');
    }
    await waitScreen(page, '/learn');
    // Быстрая смена экранов во время загрузки
    await page.eval('(location.hash = "#/learn/daisy", location.hash = "#/algs", location.hash = "#/learn/middle", true)');
    await page.sleep(200);
    await go(page, '/learn');
  }
  await page.sleep(300);
  const after = await page.eval('({ io: __t.live.io, ro: __t.live.ro, l: __t.listeners(), c: __t.counts() })');
  check(after.io === base.io && after.ro === base.ro, `переходы: копятся наблюдатели ${JSON.stringify({ io: after.io, ro: after.ro })} / ${JSON.stringify({ io: base.io, ro: base.ro })}`);
  check(JSON.stringify(after.l) === JSON.stringify(base.l), `переходы: копятся слушатели ${after.l.filter((x) => !base.l.includes(x))}`);
  check(after.c.c3d === 0 && after.c.sheets === 0 && after.c.styles === 1 && after.c.c3dStyles <= 1, `переходы: остатки ${JSON.stringify(after.c)}`);
  const err = myErrors(page);
  if (err.length) failures.push(`переходы: ошибки: ${err.join(' | ').slice(0, 400)}`);
  page.errors.length = 0;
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
        try { await shot(page, `fail-${name}`); } catch { /* ignore */ }
      }
      const err = myErrors(page);
      if (err.length) failures.push(`${name}: ошибки в консоли: ${err.join(' | ').slice(0, 500)}`);
      page.errors.length = 0;
      console.log(`  · ${name} (${((Date.now() - started) / 1000).toFixed(1)} с)`);
    };
    await run('список уроков', () => scenarioLessons(page));
    await run('все уроки', () => scenarioAllLessons(page));
    await run('шпаргалка', () => scenarioAlgs(page));
    await run('без прыжков', () => scenarioNoJump(page));
    await run('обычный браузер', () => scenarioPlainBrowser(page));
    await run('меньше движения и подписи', () => scenarioReducedMotionAndLabels(page));
    await run('переходы туда-обратно', () => scenarioStress(page));
    await run('390×844 светлая', () => scenarioLayout(page, { width: 390, height: 844, tg: 'light' }));
    await run('320×640 тёмная', () => scenarioLayout(page, { width: 320, height: 640, tg: 'dark' }));
    await run('320×640 светлая', () => scenarioLayout(page, { width: 320, height: 640, tg: 'light', sweep: false }));
  });
} finally {
  server.close();
}

for (const n of [...new Set(notes)]) console.log('  ℹ ' + n);
if (failures.length) {
  console.log(`\n✗ Экраны обучения: ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures.slice(0, 60)) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Экраны обучения: ${checks} проверок пройдено. Скриншоты: .tmp/screens-learn-*.png`);
