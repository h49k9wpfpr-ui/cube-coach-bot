// Дополнительная проверка экранов обучения (/learn, /learn/:id, /algs) — ошибки, найденные
// при ревью, чтобы они не вернулись. Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-learn.extra.check.js
// Порт 8812. Скриншоты — .tmp/screens-learn-extra-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - странные данные прогресса (lessons: null, число, строка, мусор) не роняют список и урок,
//    и «Урок пройден» после этого работает;
//  - двойное касание «Урок пройден» не уводит сразу на следующий урок (на том же месте
//    появляется «Следующий урок»);
//  - двойное касание строки списка, «Тренироваться», «Урок» в шпаргалке — одна запись в
//    истории (одно «Назад» возвращает обратно);
//  - двойное касание «Показать на кубике» не открывает и тут же не закрывает демонстрацию;
//  - двойное касание «Показать» в шпаргалке: второе касание по фону не закрывает лист;
//  - тренажёр ходов: при быстрых нажатиях кубик крутит последний нажатый ход (не отстаёт
//    от крупной подписи и не доигрывает очередь секундами);
//  - тренажёр на 320×640: кубик, пояснение и все 30 кнопок видны одновременно; порядок
//    кнопок — по группам; на 390×844 видно ещё и «Отменить»;
//  - последний урок, открытый с главной: «Ко всем урокам» ведёт к списку уроков, а не назад;
//  - «около 1 ч 15 мин» не разрывается между числом и «ч»; «Остался последний урок»;
//  - соседние уроки подписаны «Предыдущий» / «Следующий», а не «Назад»;
//  - вопрос: после неверного ответа с клавиатуры фокус на следующем варианте;
//  - лист шпаргалки: после закрытия фокус возвращается на «Показать»; на 320×568 лист
//    помещается целиком;
//  - тёмная тема: фишки формулы заметно отличаются от фона карточки;
//  - «Посмотреть снизу»: в примерах, где деталь уходит на нижнюю грань («загляните под
//    кубик», «белым вниз»), кубик можно показать снизу (пальцем на телефоне его можно
//    крутить только вбок); в остальных примерах кнопки нет;
//  - перезагрузка пройденного урока; уход посреди анимации — без ошибок и утечек.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { SOLVED, applyMoves } from '../../webapp/js/cube/model.js';
import { LESSONS, NOTATION } from '../../webapp/js/content/lessons.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8812;
const BASE = `http://127.0.0.1:${PORT}/index.html`;
const STORAGE_PATH = 'js/core/storage.js';
const APP_PATH = 'js/app.js';
const MINE = /\/js\/screens\/(lessons|lesson|algorithms|_learn-[a-z-]+)\.js/;
const q = JSON.stringify;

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
const shot = (page, name) => page.screenshot(path.join(TMP, `screens-learn-extra-${name}.png`));

// ---------- код в странице ----------
function pageHelpers() {
  if (window.__x) return;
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
  window.__x = {
    live,
    stateOf(root) {
      const faces = root ? root.querySelectorAll('.c3d-face') : [];
      if (faces.length !== 54) return null;
      const a = new Array(54);
      for (const f of faces) a[Number(f.dataset.i)] = f.querySelector('.c3d-sticker').dataset.c;
      return a.join('');
    },
    rect(sel) {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    },
    haptics() {
      return window.__tg ? window.__tg.calls.filter((c) => String(c[0]).startsWith('haptic')).map((c) => c.join(':')) : [];
    },
    counts() {
      return {
        c3d: document.querySelectorAll('.c3d').length,
        sheets: document.querySelectorAll('.sheet-backdrop').length,
        styles: document.querySelectorAll('#scr-learn').length,
        errorCard: document.querySelectorAll('.error-card').length,
      };
    },
    lum(color) {
      const m = String(color).match(/[\d.]+/g);
      if (!m) return 0;
      const [r, g, b] = m.slice(0, 3).map((v) => {
        const c = Number(v) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    },
  };
}
const helpers = `(${pageHelpers})()`;

async function openApp(page, route, {
  width = 390, height = 844, tg = 'light', storage = {}, speed = 3,
} = {}) {
  await page.interceptTelegram(tg ? fakeTelegramScript({ colorScheme: tg, confirm: true }) : '');
  await page.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: tg === 'dark' ? 'dark' : 'light' },
      { name: 'prefers-reduced-motion', value: 'no-preference' },
    ],
  });
  await page.open(`${BASE}#/learn`, { width, height, mobile: true });
  const items = { 'cubecoach.settings': JSON.stringify({ v: { speed }, t: Date.now() }), ...storage };
  await page.eval(`(() => { localStorage.clear(); const s = ${q(items)};
    for (const k of Object.keys(s)) localStorage.setItem(k, s[k]); return true; })()`);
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

/** Центр элемента в окне (без прокрутки). */
async function centerOf(page, sel) {
  return page.eval(`(() => { const el = document.querySelector(${q(sel)}); if (!el) return null;
    const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
}

/** Двойное касание в одну точку: два настоящих клика с паузой gap мс. */
async function doubleTap(page, point, gap = 90) {
  for (let i = 0; i < 2; i++) {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: i + 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: i + 1 });
    if (!i) await page.sleep(gap);
  }
}

async function tapAt(page, point) {
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
}

async function scrollCenter(page, sel) {
  await page.eval(`(() => { document.querySelector(${q(sel)}).scrollIntoView({ block: 'center' }); return true; })()`);
  await page.sleep(120);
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

async function markDone(page, ids) {
  await page.eval(`(async () => { const s = await import(new URL(${q(STORAGE_PATH)}, location.href).href);
    ${q(ids)}.forEach((id) => s.markLessonDone(id)); return true; })()`);
  await page.sleep(120);
}

// ---------- сценарии ----------

/** Странные данные прогресса в хранилище не роняют экраны. */
async function scenarioWeirdStorage(page) {
  const variants = [
    ['lessons-null', '{"v":{"lessons":null},"t":1}'],
    ['lessons-number', '{"v":{"lessons":5},"t":1}'],
    ['lessons-string', '{"v":{"lessons":"intro"},"t":1}'],
    ['lesson-null', '{"v":{"lessons":{"intro":null,"cross":"да"}},"t":1}'],
    ['v-array', '{"v":[1,2],"t":1}'],
    ['garbage', '{не json'],
  ];
  for (const [name, raw] of variants) {
    for (const route of ['/learn', '/learn/intro', '/algs']) {
      await openApp(page, route, { storage: { 'cubecoach.progress': raw } });
      const s = await page.eval(`({ c: __x.counts(), rows: document.querySelectorAll('#screen .lsl-row').length,
        done: document.querySelectorAll('#screen .lsl-check').length, article: Boolean(document.querySelector('#screen .lsn-article')),
        cards: document.querySelectorAll('#screen .lrn-alg').length })`);
      check(s.c.errorCard === 0, `хранилище ${name} ${route}: экран упал («Что-то пошло не так»)`);
      if (route === '/learn') check(s.rows === LESSONS.length && s.done === 0, `хранилище ${name}: список ${JSON.stringify(s)}`);
      if (route === '/learn/intro') check(s.article, `хранилище ${name}: урок не открылся`);
      if (route === '/algs') check(s.cards === 7, `хранилище ${name}: шпаргалка не открылась`);
      const err = myErrors(page);
      check(err.length === 0, `хранилище ${name} ${route}: ошибки ${err.join(' | ').slice(0, 300)}`);
    }
  }
  // После lessons: null «Урок пройден» записывает прогресс, список видит урок пройденным.
  await openApp(page, '/learn/intro', { storage: { 'cubecoach.progress': '{"v":{"lessons":null},"t":1}' } });
  await scrollCenter(page, '#screen [data-act="done"]');
  await page.click('#screen [data-act="done"]');
  await page.sleep(100);
  check(await page.eval('Boolean(document.querySelector("#screen [data-act=next]"))'), 'хранилище lessons: null: «Урок пройден» не сработал');
  await go(page, '/learn');
  const after = await page.eval(`({ done: [...document.querySelectorAll('#screen .lsl-row.is-done')].map((r) => r.dataset.lesson),
    title: document.querySelector('#screen .lsl-hero-title').textContent })`);
  check(after.done.join() === 'intro' && /Пройдено 1 из 11/.test(after.title), `хранилище lessons: null: после отметки ${JSON.stringify(after)}`);
}

/** Двойные касания. */
async function scenarioDoubleTaps(page) {
  // «Урок пройден» дважды: остаёмся на уроке, видим «Следующий урок».
  await openApp(page, '/learn/intro');
  await scrollCenter(page, '#screen [data-act="done"]');
  const before = (await page.eval('__x.haptics()')).length;
  await doubleTap(page, await centerOf(page, '#screen [data-act="done"]'));
  await page.sleep(500);
  const s = await page.eval(`({ hash: location.hash, next: Boolean(document.querySelector('#screen [data-act="next"]')) })`);
  check(s.hash === '#/learn/intro' && s.next, `двойное «Урок пройден» увело дальше: ${JSON.stringify(s)}`);
  const hs = (await page.eval('__x.haptics()')).slice(before);
  check(hs.filter((x) => x === 'haptic.notify:success').length === 1, `двойное «Урок пройден»: вибрация ${hs.join(', ')}`);
  await shot(page, 'double-done');
  // Через секунду «Следующий урок» работает с одного касания.
  await page.sleep(500);
  await page.click('#screen [data-act="next"]');
  await waitScreen(page, '/learn/notation');
  check(await page.eval('location.hash') === '#/learn/notation', '«Следующий урок» после двойного касания не работает');

  // Строка списка дважды: одна запись в истории, одно «Назад» — снова список.
  await go(page, '/learn');
  const len0 = await page.eval('history.length');
  await scrollCenter(page, '#screen .lsl-row[data-lesson="cross"]');
  const hs0 = (await page.eval('__x.haptics()')).length;
  await doubleTap(page, await centerOf(page, '#screen .lsl-row[data-lesson="cross"]'), 60);
  await waitScreen(page, '/learn/cross');
  await page.sleep(300);
  const len1 = await page.eval('history.length');
  check(len1 - len0 === 1, `двойное касание строки: записей в истории ${len1 - len0}`);
  const sel = (await page.eval('__x.haptics()')).slice(hs0).filter((x) => x === 'haptic.select').length;
  check(sel === 1, `двойное касание строки: вибраций ${sel}`);
  await page.eval('(window.__tg.pressBack(), true)');
  await waitScreen(page, '/learn');
  check(!(await page.eval('window.__tg.backButton.visible')), 'после «Назад» к списку осталась кнопка «Назад»');

  // «Тренироваться» дважды: одно «Назад» возвращает в урок.
  await go(page, '/learn/cross');
  await scrollCenter(page, '#screen [data-act="practice"]');
  const len2 = await page.eval('history.length');
  await doubleTap(page, await centerOf(page, '#screen [data-act="practice"]'), 60);
  await page.waitFor('location.hash === "#/practice/cross"', 4000).catch(() => {});
  await page.sleep(300);
  check(await page.eval('history.length') - len2 === 1, 'двойное «Тренироваться»: две записи в истории');
  await page.eval('history.back()');
  await waitScreen(page, '/learn/cross');

  // «Показать на кубике» дважды: демонстрация открыта.
  await go(page, '/learn/corners');
  await scrollCenter(page, '#screen [data-alg="sexy"] [data-act="alg-show"]');
  await doubleTap(page, await centerOf(page, '#screen [data-alg="sexy"] [data-act="alg-show"]'), 80);
  await page.sleep(300);
  const demo = await page.eval(`({ exp: document.querySelector('#screen [data-alg="sexy"] [data-act="alg-show"]').getAttribute('aria-expanded'),
    cube: Boolean(document.querySelector('#screen [data-alg="sexy"] .lrn-alg-demo .c3d')) })`);
  check(demo.exp === 'true' && demo.cube, `двойное «Показать на кубике»: демонстрация не открыта ${JSON.stringify(demo)}`);
  // Обычное нажатие позже — закрывает.
  await page.sleep(500);
  await page.click('#screen [data-alg="sexy"] [data-act="alg-show"]');
  check(await page.eval('document.querySelector(\'#screen [data-alg="sexy"] [data-act="alg-show"]\').getAttribute("aria-expanded")') === 'false', '«Скрыть» не закрыл демонстрацию');

  // Шпаргалка: «Показать» у верхнего края — второе касание приходится на затемнённый фон.
  await go(page, '/algs');
  await page.eval(`(() => { const b = document.querySelector('#screen [data-act="show"][data-alg="sexy"]');
    window.scrollBy(0, b.getBoundingClientRect().top - 120); return true; })()`);
  await page.sleep(150);
  const pt = await centerOf(page, '#screen [data-act="show"][data-alg="sexy"]');
  await doubleTap(page, pt, 90);
  await page.sleep(300);
  const sheetTop = await page.eval('__x.rect(".sheet").top');
  check(pt.y < sheetTop, `проверка не про фон: кнопка ${Math.round(pt.y)}, лист с ${Math.round(sheetTop)}`);
  check(await page.eval('document.querySelectorAll(".sheet-backdrop").length') === 1, 'двойное «Показать»: лист сразу закрылся');
  // Позже касание фона закрывает лист как обычно.
  await page.sleep(500);
  await tapAt(page, { x: pt.x, y: 60 });
  await page.sleep(150);
  check(await page.eval('document.querySelectorAll(".sheet-backdrop").length') === 0, 'касание фона не закрыло лист');
  check(await page.eval('location.hash') === '#/algs', 'касание фона ушло с экрана');

  // «Урок» в шпаргалке дважды — одна запись в истории.
  const len3 = await page.eval('history.length');
  await scrollCenter(page, '#screen .algs-stage[data-stage="middle"] [data-act="lesson"]');
  await doubleTap(page, await centerOf(page, '#screen .algs-stage[data-stage="middle"] [data-act="lesson"]'), 60);
  await waitScreen(page, '/learn/middle');
  await page.sleep(300);
  check(await page.eval('history.length') - len3 === 1, 'двойное «Урок» в шпаргалке: две записи в истории');
  await page.eval('(window.__tg.pressBack(), true)');
  await waitScreen(page, '/algs');
}

/** Тренажёр ходов: быстрые нажатия и раскладка. */
async function scenarioPlayground(page) {
  await openApp(page, '/learn/notation', { speed: 1 });
  const sel = '#screen [data-block="notation"]';
  await scrollCenter(page, sel + ' .lsn-play-stage');
  await page.waitFor(`document.querySelector(${q(sel + ' .c3d')})`, 4000);
  // Порядок кнопок: грани, двойные, средний слой и повороты по осям.
  const order = await page.eval(`[...document.querySelectorAll(${q(sel + ' .movepad button')})].map((b) => b.textContent)`);
  const want = ['U', "U'", 'D', "D'", 'R', "R'", 'L', "L'", 'F', "F'", 'B', "B'",
    'U2', 'D2', 'R2', 'L2', 'F2', 'B2', 'M', "M'", 'M2', 'x', "x'", 'x2', 'y', "y'", 'y2', 'z', "z'", 'z2'];
  check(order.join(' ') === want.join(' '), `тренажёр: порядок кнопок ${order.join(' ')}`);
  check(NOTATION.every((n) => order.includes(n.move)), 'тренажёр: не все ходы NOTATION на панели');
  // Пять нажатий подряд: кубик сразу крутит последний ход.
  const seq = ['R', 'U', 'F', 'L', 'D'];
  const t0 = await page.eval(`(() => { const t = performance.now();
    for (const m of ${q(seq)}) document.querySelector(${q(sel)} + ' .movepad button[aria-label="Ход ' + m + '"]').click();
    return t; })()`);
  const mid = await page.eval(`({ st: __x.stateOf(document.querySelector(${q(sel)})), label: document.querySelector(${q(sel + ' .lsn-play-move')}).textContent })`);
  const four = applyMoves(SOLVED, seq.slice(0, 4));
  const five = applyMoves(SOLVED, seq);
  check(mid.label === 'D', `тренажёр: крупная подпись ${mid.label} вместо D`);
  check(mid.st === four || mid.st === five, 'тренажёр: при быстрых нажатиях кубик отстал от нажатых ходов');
  await page.waitFor(`!document.querySelector(${q(sel + ' .c3d-busy')})`, 3000).catch(() => {});
  const dt = (await page.eval('performance.now()')) - t0;
  check(dt < 900, `тренажёр: кубик доигрывал очередь ${Math.round(dt)} мс`);
  check(await page.eval(`__x.stateOf(document.querySelector(${q(sel)}))`) === five, 'тренажёр: после быстрых нажатий кубик не совпал с ходами');
  // Быстрые «Отменить» ×5 — снова собран.
  await page.eval(`(() => { for (let i = 0; i < 5; i++) document.querySelector(${q(sel + ' [data-act="undo"]')}).click(); return true; })()`);
  await page.waitFor(`!document.querySelector(${q(sel + ' .c3d-busy')})`, 3000).catch(() => {});
  check(await page.eval(`__x.stateOf(document.querySelector(${q(sel)}))`) === SOLVED, 'тренажёр: быстрые «Отменить» не вернули собранный кубик');
  check(await page.eval(`document.querySelector(${q(sel + ' [data-act="undo"]')}).disabled`), 'тренажёр: «Отменить» доступна без ходов');
  // Крупная буква — поверх кубика, без хода — скрыта.
  check(await page.eval(`document.querySelector(${q(sel + ' .lsn-play-move')}).textContent === "R'"`), 'тренажёр: после отмены R показан не R\'');
  await page.click(sel + ' .movepad button[aria-label="Ход F2"]');
  await page.click(sel + ' [data-act="reset"]');
  check(await page.eval(`document.querySelector(${q(sel + ' .lsn-play-move')}).hidden`), 'тренажёр: после сброса видна старая буква');
  check(await page.eval(`__x.stateOf(document.querySelector(${q(sel)}))`) === SOLVED, 'тренажёр: «Сбросить» не собрал кубик');
  const err = myErrors(page);
  check(err.length === 0, `тренажёр: ошибки ${err.join(' | ').slice(0, 300)}`);

  // Раскладка: кубик, пояснение и все кнопки — на одном экране.
  for (const [width, height, tg, withButtons] of [[320, 640, 'dark', false], [390, 844, 'light', true]]) {
    await openApp(page, '/learn/notation', { width, height, tg });
    await page.eval(`(() => { const st = document.querySelector(${q(sel + ' .lsn-play-stage')});
      const top = document.getElementById('topbar').getBoundingClientRect().bottom;
      window.scrollBy(0, st.getBoundingClientRect().top - top - 2); return true; })()`);
    await page.waitFor(`document.querySelector(${q(sel + ' .c3d')})`, 4000);
    await page.click(sel + ' .movepad button[aria-label="Ход B"]');
    await page.eval(`(() => { const st = document.querySelector(${q(sel + ' .lsn-play-stage')});
      const top = document.getElementById('topbar').getBoundingClientRect().bottom;
      window.scrollBy(0, st.getBoundingClientRect().top - top - 2); return true; })()`);
    await page.sleep(500);
    const g = await page.eval(`({ top: __x.rect('#topbar').bottom, tab: __x.rect('#tabbar').top, cube: __x.rect(${q(sel + ' .lsn-play-cube .c3d')}),
      now: __x.rect(${q(sel + ' .lsn-play-now')}), pad: __x.rect(${q(sel + ' .movepad')}), undo: __x.rect(${q(sel + ' [data-act="undo"]')}),
      letter: __x.rect(${q(sel + ' .lsn-play-move')}) })`);
    const tag = `${width}×${height}`;
    check(g.cube.top >= g.top - 8 && g.now.top >= g.cube.bottom - 1, `тренажёр ${tag}: кубик не над пояснением ${JSON.stringify(g)}`);
    check(g.pad.top >= g.now.bottom && g.pad.bottom <= g.tab + 0.5, `тренажёр ${tag}: кнопки ходов не помещаются (${Math.round(g.pad.bottom)} > ${Math.round(g.tab)})`);
    if (withButtons) check(g.undo.bottom <= g.tab + 0.5, `тренажёр ${tag}: «Отменить» не видно`);
    check(g.letter.top >= g.top - 1 && g.letter.right <= width, `тренажёр ${tag}: крупная буква за краем ${JSON.stringify(g.letter)}`);
    await shot(page, `playground-${width}-${tg}`);
  }
}

/** Последний урок, открытый с главной: «Ко всем урокам» — к списку. */
async function scenarioLastLessonFromHome(page) {
  await openApp(page, '/');
  await markDone(page, LESSONS.filter((l) => l.id !== 'next').map((l) => l.id));
  await page.eval(`(async () => { const app = await import(new URL(${q(APP_PATH)}, location.href).href); app.navigate('/learn/next'); return true; })()`);
  await waitScreen(page, '/learn/next');
  await scrollCenter(page, '#screen [data-act="done"]');
  await page.click('#screen [data-act="done"]');
  await page.sleep(800);
  await page.click('#screen [data-act="list"]');
  await waitScreen(page, '/learn');
  check(await page.eval('location.hash') === '#/learn', `последний урок: «Ко всем урокам» привёл на ${await page.eval('location.hash')}`);
  check(await page.eval('/Все уроки пройдены/.test(document.querySelector("#screen .lsl-hero-title").textContent)'), 'последний урок: список не показывает «Все уроки пройдены»');
  check(!(await page.eval('window.__tg.backButton.visible')), 'последний урок: на списке видна кнопка «Назад»');
}

/** Тексты: неразрывные пробелы, «последний урок», подписи соседних уроков. */
async function scenarioTexts(page) {
  await openApp(page, '/learn', { width: 320, height: 640, tg: 'dark' });
  await markDone(page, ['intro']);
  const sub = await page.eval('document.querySelector("#screen .lsl-hero-sub").textContent');
  check(/около 1 ч 15 мин/.test(sub), `герой: «${sub}» — число и «ч» могут разорваться`);
  const lines = await page.eval(`(() => { const p = document.querySelector('#screen .lsl-hero-sub');
    const r = document.createRange(); const t = p.firstChild; const i = t.textContent.indexOf('1 ч');
    r.setStart(t, i); r.setEnd(t, i + 3); return r.getClientRects().length; })()`);
  check(lines === 1, 'герой: «1 ч» разорвано переносом строки');
  await shot(page, 'list-320-dark');
  await markDone(page, LESSONS.filter((l) => l.id !== 'next').map((l) => l.id));
  const last = await page.eval('document.querySelector("#screen .lsl-hero-sub").textContent');
  check(/Остался последний урок/.test(last), `герой: при одном уроке «${last}»`);
  await go(page, '/learn/cross');
  const nav = await page.eval(`[...document.querySelectorAll('#screen .lsn-nav-dir')].map((d) => d.textContent)`);
  check(nav.join('|') === 'Предыдущий|Следующий', `соседние уроки: подписи ${nav.join('|')}`);
  check(!/\d мин/.test(await page.eval('document.querySelector("#screen .lsn-hero .lrn-kicker").textContent')), 'урок: в «6 мин» обычный пробел');
  // Тёмная тема: фишки формулы видны на карточке.
  await go(page, '/learn/corners');
  const contrast = await page.eval(`(() => { const chip = document.querySelector('#screen [data-alg="sexy"] .lrn-formula .move');
    const card = chip.closest('.card'); return { chip: __x.lum(getComputedStyle(chip).backgroundColor), card: __x.lum(getComputedStyle(card).backgroundColor) }; })()`);
  const ratio = (Math.max(contrast.chip, contrast.card) + 0.05) / (Math.min(contrast.chip, contrast.card) + 0.05);
  check(ratio >= 1.15, `тёмная тема: фишки формулы сливаются с карточкой (${ratio.toFixed(2)})`);
}

/** Клавиатура и экранный диктор: фокус после неверного ответа и после закрытия листа. */
async function scenarioFocus(page) {
  await openApp(page, '/learn/cross');
  await scrollCenter(page, '#screen [data-quiz="1"]');
  const wrong = await page.eval(`(() => { const opts = [...document.querySelectorAll('#screen [data-quiz="1"] .lsn-opt')];
    const right = opts.findIndex((o) => o.dataset.i === '1'); const w = opts.find((o, i) => i !== right);
    w.focus(); w.click(); return { act: document.activeElement.classList.contains('lsn-opt'), dis: document.activeElement.disabled }; })()`);
  check(wrong.act && !wrong.dis, `вопрос: после неверного ответа фокус потерян ${JSON.stringify(wrong)}`);
  await go(page, '/algs');
  await scrollCenter(page, '#screen [data-act="show"][data-alg="yellow-cross"]');
  await page.eval(`(() => { const b = document.querySelector('#screen [data-act="show"][data-alg="yellow-cross"]'); b.focus(); b.click(); return true; })()`);
  await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
  await page.sleep(200);
  await page.eval(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true)`);
  await page.sleep(100);
  const f = await page.eval(`({ alg: document.activeElement && document.activeElement.dataset.alg, sheets: document.querySelectorAll('.sheet-backdrop').length })`);
  check(f.sheets === 0 && f.alg === 'yellow-cross', `лист: фокус не вернулся на «Показать» ${JSON.stringify(f)}`);
  // Лист на маленьком экране помещается целиком.
  for (const [width, height] of [[320, 568], [320, 640]]) {
    await openApp(page, '/algs', { width, height, tg: 'light' });
    await page.click('#screen [data-act="show"][data-alg="middle-right"]');
    await page.waitFor('document.querySelector(".sheet .c3d")', 3000);
    await page.sleep(400);
    const over = await page.eval('(() => { const s = document.querySelector(".sheet"); return s.scrollHeight - s.clientHeight; })()');
    check(over <= 1, `лист ${width}×${height}: прокручивается на ${over} px («Готово» за краем)`);
    if (height === 568) await shot(page, 'sheet-320x568');
    await page.click('.sheet [data-act="sheet-close"]');
  }
}

/** «Посмотреть снизу» в примерах, где важна нижняя грань. */
async function scenarioBottomView(page) {
  await openApp(page, '/learn/daisy');
  const fig = '#screen [data-example="daisy-bottom"]';
  await scrollCenter(page, fig);
  await page.waitFor(`document.querySelector(${q(fig + ' .player:not(.lrn-skel) .c3d')})`, 4000);
  const rx = () => page.eval(`Number((document.querySelector(${q(fig + ' .c3d-cube')}).style.transform.match(/rotateX\\((-?[\\d.]+)deg/) || [])[1])`);
  check(await rx() < 0, 'снизу: пример открылся не с обычного вида сверху');
  const btn = `${fig} [data-act="view"]`;
  check(await page.eval(`document.querySelector(${q(btn)}).textContent`) === 'Посмотреть снизу', 'снизу: нет кнопки «Посмотреть снизу» у «загляните под кубик»');
  await page.click(btn);
  await page.sleep(650);
  check(await rx() > 0, 'снизу: кубик не повернулся нижней гранью к зрителю');
  check(await page.eval(`document.querySelector(${q(btn)}).getAttribute('aria-pressed')`) === 'true'
    && await page.eval(`document.querySelector(${q(btn)}).textContent`) === 'Посмотреть сверху', 'снизу: подпись кнопки не сменилась');
  // Стрелка следующего хода рисуется на видимой грани и при виде снизу.
  const arrowFace = await page.eval(`(() => { const ov = document.querySelector(${q(fig + ' .c3d-show')}); return ov ? ov.className : ''; })()`);
  check(Boolean(arrowFace), 'снизу: пропала стрелка хода');
  await shot(page, 'daisy-bottom-below');
  // Ходы при виде снизу работают, потом — обратно сверху.
  await page.click(`${fig} button[aria-label="В конец"]`);
  await page.sleep(100);
  await page.click(btn);
  await page.sleep(650);
  check(await rx() < 0, 'снизу: «Посмотреть сверху» не вернул обычный вид');
  // Вид снизу, потом двойное касание по кубику (обычный вид) — подпись снова «снизу».
  await page.click(btn);
  await page.sleep(650);
  const c = await centerOf(page, fig + ' .c3d');
  await tapAt(page, c);
  await page.sleep(120);
  await tapAt(page, c);
  await page.sleep(650);
  check(await rx() < 0, 'снизу: двойное касание кубика не вернуло обычный вид');
  check(await page.eval(`document.querySelector(${q(btn)}).textContent`) === 'Посмотреть снизу', 'снизу: после двойного касания кубика подпись кнопки не сменилась');
  // В уроке без нижней грани кнопки нет; кнопки — не меньше 44 px.
  await go(page, '/learn/middle');
  check(await page.eval('document.querySelectorAll("#screen [data-act=view]").length') === 0, 'снизу: кнопка в уроке, где нижняя грань не меняется');
  await go(page, '/learn/corners');
  const n = await page.eval('document.querySelectorAll("#screen [data-act=view]").length');
  check(n === 3, `снизу: в уроке «Белые углы» кнопок ${n} вместо 3`);
  const small = await page.eval(`[...document.querySelectorAll('#screen [data-act=view]')].filter((b) => b.getBoundingClientRect().height < 44).length`);
  check(small === 0, 'снизу: кнопка меньше 44 px');
}

/** Перезагрузка, уход посреди анимации — без ошибок и утечек. */
async function scenarioReloadAndLeave(page) {
  await openApp(page, '/learn/corners');
  await markDone(page, ['corners']);
  await page.open(`${BASE}?r=${Date.now()}#/learn/corners`, { width: 390, height: 844, mobile: true });
  await page.eval(helpers);
  await waitScreen(page, '/learn/corners');
  const s = await page.eval(`({ badge: !document.querySelector('#screen .lsn-hero .badge.success').hidden,
    next: Boolean(document.querySelector('#screen [data-act="next"]')) })`);
  check(s.badge && s.next, `перезагрузка пройденного урока: ${JSON.stringify(s)}`);
  await go(page, '/learn');
  const base = await page.eval('({ io: __x.live.io, ro: __x.live.ro, c: __x.counts() })');
  for (let i = 0; i < 6; i++) {
    await go(page, i % 2 ? '/learn/notation' : '/learn/corners');
    if (i % 2) {
      await scrollCenter(page, '#screen [data-block="notation"] .lsn-play-stage');
      await page.waitFor('document.querySelector("#screen [data-block=notation] .c3d")', 4000);
      await page.eval(`(() => { for (const m of ['R', 'U2', 'x', 'M']) document.querySelector('#screen [data-block="notation"] .movepad button[aria-label="Ход ' + m + '"]').click(); return true; })()`);
    } else {
      await scrollCenter(page, '#screen [data-alg="sexy"] [data-act="alg-show"]');
      await page.click('#screen [data-alg="sexy"] [data-act="alg-show"]');
      await page.sleep(750); // автопоказ начался
    }
    await page.eval('(window.__tg.pressBack(), true)');
    await waitScreen(page, '/learn');
  }
  await page.sleep(300);
  const after = await page.eval('({ io: __x.live.io, ro: __x.live.ro, c: __x.counts() })');
  check(after.io === base.io && after.ro === base.ro, `уход посреди анимации: наблюдатели ${JSON.stringify(after)} / ${JSON.stringify(base)}`);
  check(after.c.c3d === 0 && after.c.sheets === 0 && after.c.styles === 1, `уход посреди анимации: остатки ${JSON.stringify(after.c)}`);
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
    await run('странное хранилище', () => scenarioWeirdStorage(page));
    await run('двойные касания', () => scenarioDoubleTaps(page));
    await run('тренажёр ходов', () => scenarioPlayground(page));
    await run('последний урок с главной', () => scenarioLastLessonFromHome(page));
    await run('тексты и тёмная тема', () => scenarioTexts(page));
    await run('фокус и маленький лист', () => scenarioFocus(page));
    await run('посмотреть снизу', () => scenarioBottomView(page));
    await run('перезагрузка и уход', () => scenarioReloadAndLeave(page));
  });
} finally {
  server.close();
}

for (const n of [...new Set(notes)]) console.log('  ℹ ' + n);
if (failures.length) {
  console.log(`\n✗ Экраны обучения (доп.): ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures.slice(0, 60)) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Экраны обучения (доп.): ${checks} проверок пройдено. Скриншоты: .tmp/screens-learn-extra-*.png`);
