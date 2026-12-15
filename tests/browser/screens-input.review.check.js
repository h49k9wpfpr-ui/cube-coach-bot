// Проверки экранов ввода кубика по замечаниям ревью (/cube, /cube/scan, /cube/manual).
// Каждая держит исправленную ошибку исправленной:
//  - начатая сборка: на «Мой кубик» — кубик таким, каким он должен быть сейчас, «Продолжить
//    сборку»; «Собрать по-другому» — с текущего положения и после вопроса; ручной ввод из сборки
//    открывает кубик сейчас, а не исходный;
//  - перемешивание по формуле переживает «Назад», ✕ и перезагрузку, спрашивает перед новой
//    формулой и закрытием; «Готово ✓» видна на 320×640 и 320×568; кнопка под /scramble в чате
//    бота открывает ту же формулу и «Кубик уже перемешан»;
//  - камера и рамка фото помещаются на обычных экранах; рамка запоминается;
//  - снятые грани переживают перезагрузку, закрытие — только с подтверждением;
//  - проверка сканера: две перепутанные клетки — в рамке только они; две грани сняты
//    повёрнутыми или не по порядку — исправление одним касанием, без «плохого света»;
//    выбранная клетка с ошибкой видна; поворот грани заново распознаёт снимки;
//  - пересъёмка: выбор другой грани не стирает ручные правки; кнопка «Переснять»;
//  - редактор граней из сканера показывает сомнительные клетки и не теряет подсказки;
//  - нет камеры или доступ запрещён: первым — фото, и где разрешить доступ;
//  - «Уменьшить движение»: прокрутка без анимации.
//   node tests/browser/screens-input.review.check.js   (ONLY=пересъёмка — только подходящие разделы)
// Порт 8833. Офлайн, без зависимостей. Telegram имитируется (scripts/fake-telegram.js),
// камера — поддельная. Скриншоты — в .tmp/screens-input-review-*.png. Код выхода 1 при любой ошибке.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8833;
const BASE = `http://127.0.0.1:${PORT}/index.html`;

const failures = [];
const notes = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) failures.push(msg);
}
const shot = (name) => path.join(TMP, `screens-input-review-${name}.png`);

const SCRAMBLE = "R U F' L2 D B' R2 U' F L' D2 B U2 R' F2 D' L";
const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
const STEPS = ['F', 'R', 'B', 'L', 'U', 'D'];
const REAL = { w: [226, 229, 224], y: [238, 198, 32], r: [188, 28, 42], o: [244, 108, 24], g: [18, 158, 82], b: [22, 78, 182] };

/** Грань face кубика state, повёрнутая (perm: откуда брать каждую из 9 клеток). */
function permFace(state, face, perm) {
  const b = FACES.indexOf(face) * 9;
  const block = state.slice(b, b + 9);
  return state.slice(0, b) + perm.map((j) => block[j]).join('') + state.slice(b + 9);
}
function swapFaces(state, a, c) {
  const ia = FACES.indexOf(a) * 9;
  const ic = FACES.indexOf(c) * 9;
  const arr = state.split('');
  for (let j = 0; j < 9; j++) [arr[ia + j], arr[ic + j]] = [arr[ic + j], arr[ia + j]];
  return arr.join('');
}
const ROT180 = [8, 7, 6, 5, 4, 3, 2, 1, 0];
const ROT90 = [6, 3, 0, 7, 4, 1, 8, 5, 2];

/** Черновик сканера: шесть «снятых» граней кубика shotState (в порядке съёмки). */
function scanDraft(shotState, review) {
  const samples = STEPS.map((f) => {
    const b = FACES.indexOf(f) * 9;
    return shotState.slice(b, b + 9).split('').map((c) => REAL[c].slice());
  });
  const thumbs = STEPS.map((f) => {
    const b = FACES.indexOf(f) * 9;
    return shotState.slice(b, b + 9).split('');
  });
  return { at: Date.now(), samples, thumbs, sources: Array(6).fill('photo'), rect: null, review };
}

async function main() {
  mkdirSync(TMP, { recursive: true });
  const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      const tgLight = fakeTelegramScript({ colorScheme: 'light', confirm: true });
      await page.interceptTelegram(tgLight);

      const open = async (route, { width = 390, height = 844 } = {}) => {
        await page.open(`${BASE}?t=${Date.now()}#${route}`, { width, height, mobile: true });
        await page.waitFor('document.querySelector("#screen") && !document.querySelector(".boot")', 10000);
      };
      const wait = (expr, ms = 8000) => page.waitFor(expr, ms);
      const sleep = (ms) => page.sleep(ms);
      // ONLY=часть названия — прогнать только подходящие разделы (для отладки).
      const section = async (name, fn) => {
        if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
        const before = failures.length;
        try {
          await fn();
        } catch (e) {
          failures.push(`${name}: ${e.message}`);
        }
        const errs = page.errors.splice(0);
        const real = errs.filter((x) => !/screens\/solve\.js/.test(x));
        if (real.length) failures.push(`${name}: ошибки в странице: ${real.join(' | ').slice(0, 600)}`);
        notes.push(`${failures.length === before ? 'OK ' : 'FAIL'} ${name}`);
        await page.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
      };
      const clearStore = () => page.eval(`(() => { localStorage.clear(); return true; })()`);
      const setStore = (key, value) => page.eval(`(() => {
        localStorage.setItem('cubecoach.' + ${JSON.stringify(key)}, JSON.stringify({ v: ${JSON.stringify(value)}, t: Date.now() }));
        return true;
      })()`);
      const getStore = (key) => page.eval(`(() => { try { return JSON.parse(localStorage.getItem('cubecoach.' + ${JSON.stringify(key)})).v; } catch { return null; } })()`);
      const cubeOf = (moves, start = null) => page.eval(`(async () => {
        const m = await import('/js/cube/model.js');
        return m.applyMoves(${start ? JSON.stringify(start) : 'm.SOLVED'}, ${JSON.stringify(moves)});
      })()`);
      const tgCount = (name) => page.eval(`window.__tg.calls.filter((c) => c[0] === ${JSON.stringify(name)}).length`);
      const lastClosing = () => page.eval(`(() => {
        const c = window.__tg.calls.filter((x) => /ClosingConfirmation$/.test(x[0]));
        return c.length ? c[c.length - 1][0] : '';
      })()`);
      const text = (sel) => page.eval(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
      const count = (sel) => page.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const netState = (scope) => page.eval(`[...document.querySelectorAll(${JSON.stringify(scope + ' .net-sticker')})].sort((a, b) => a.dataset.i - b.dataset.i).map((b) => b.dataset.c).join('')`);
      const sheetReady = () => sleep(450);
      const rect = (sel) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null;
        const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height, vh: innerHeight }; })()`);
      // Нажатие настоящими событиями мыши (как палец): элемент должен быть виден и не закрыт другим.
      const tap = async (sel) => {
        const p = await page.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          if (!el) return null;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (!p) throw new Error(`Нет элемента: ${sel}`);
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      };
      const feedPhoto = (colors, seedNo) => page.eval(`(async () => {
        const REAL = ${JSON.stringify(REAL)};
        const colors = ${JSON.stringify(colors)};
        let seed = ${seedNo} * 9301;
        const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
        const c = document.createElement('canvas');
        c.width = 1000; c.height = 750;
        const g = c.getContext('2d');
        g.fillStyle = '#55565a'; g.fillRect(0, 0, 1000, 750);
        const L = { x: 237.5, y: 112.5, size: 525 };
        g.fillStyle = '#141414';
        g.beginPath(); g.roundRect(L.x - 6, L.y - 6, L.size + 12, L.size + 12, 22); g.fill();
        const cell = L.size / 3, gap = cell * 0.07;
        colors.forEach((col, j) => {
          const v = 0.96 + rnd() * 0.06;
          g.fillStyle = 'rgb(' + REAL[col].map((x) => Math.round(Math.min(255, x * v))).join(',') + ')';
          g.beginPath();
          g.roundRect(L.x + (j % 3) * cell + gap, L.y + Math.floor(j / 3) * cell + gap, cell - 2 * gap, cell - 2 * gap, cell * 0.12);
          g.fill();
        });
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
        const dt = new DataTransfer();
        dt.items.add(new File([blob], 'face.jpg', { type: 'image/jpeg' }));
        const input = document.querySelector('.scn-panel input[type=file]');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      const photoFace = async (state, k, seedNo, { done = true } = {}) => {
        const base = FACES.indexOf(STEPS[k]) * 9;
        await feedPhoto(state.slice(base, base + 9).split(''), seedNo);
        await wait('document.querySelector(".scn-crop") && document.querySelector(".scn-photo-box").getBoundingClientRect().width > 50', 8000);
        await wait('[...document.querySelectorAll(".scn-crop b")].filter((b) => b.dataset.color).length === 9', 4000);
        if (done) await page.click('[data-act="photo-done"]');
      };
      const photoCube = async (state, opts = {}) => {
        await clearStore();
        await open('/cube/scan?mode=photo', opts);
        await wait('document.querySelector(".scn-panel input[type=file]")');
        for (let k = 0; k < 6; k++) {
          await photoFace(state, k, k + 1);
          if (k < 5) await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань ${k + 2} из 6' && document.querySelector('.scn-panel input[type=file]')`, 6000);
        }
        await wait('document.querySelector(".scn-rev .net")', 10000);
      };
      // Запоминать, с какой анимацией прокручивали (scrollIntoView / scrollTo).
      const recordScroll = () => page.eval(`(() => {
        window.__scrolls = [];
        const siv = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function (o) { window.__scrolls.push(o && typeof o === 'object' ? o.behavior || 'auto' : 'auto'); return siv.call(this, o); };
        const st = window.scrollTo.bind(window);
        window.scrollTo = (a, b) => { window.__scrolls.push(a && typeof a === 'object' ? a.behavior || 'auto' : 'auto'); return st(a, b); };
        return true;
      })()`);

      await open('/cube');
      const S = await cubeOf(SCRAMBLE);
      const plan = ["R", "U", "R'", "U'", "F"]; // любые первые ходы «сборки»
      const NOW = await cubeOf(plan, S);

      // ───────────── 1. Начатая сборка на «Мой кубик» ─────────────
      await section('хаб: начатая сборка — кубик сейчас и «Продолжить сборку»', async () => {
        await clearStore();
        const t0 = Date.now() - 60000;
        await setStore('cube', { state: S, at: t0 });
        await setStore('solveSession', {
          state: S, mode: 'learn', stepIndex: 1, moveIndex: 2, index: 5, total: 120, current: NOW,
          finished: false, updatedAt: t0 + 30000,
        });
        await open('/cube');
        await wait('document.querySelector(".hub-resume")');
        check(!(await count('.hub [data-act="continue"]')), 'хаб: при начатой сборке предлагается исходный кубик «Собрать этот кубик»');
        const card = await text('.hub-resume');
        check(/Начатая сборка/.test(card) && /ход 6 из 120/.test(card) && /С обучением|с обучением/.test(card), 'хаб: текст карточки ' + card);
        check(await netState('.hub-resume') === NOW, 'хаб: развёртка показывает исходный кубик, а не кубик сейчас');
        check(/каким он должен быть сейчас/.test(await text('.hub-opt[data-opt="manual"]')), 'хаб: ручной ввод не говорит, что откроется кубик сейчас');
        await page.screenshot(shot('hub-resume'));
        await tap('[data-act="resume"]');
        await wait('/^#\\/solve\\?/.test(location.hash)');
        const h1 = await page.eval('location.hash');
        check(/resume=1/.test(h1) && /mode=learn/.test(h1), 'хаб: «Продолжить сборку» ведёт на ' + h1);
        await sleep(300);
        // Помощник сохраняет сессию, уходя — вернём нашу и откроем хаб заново.
        await open('/cube');
        await setStore('solveSession', {
          state: S, mode: 'fast', index: 5, total: 60, current: NOW, finished: false, updatedAt: Date.now(),
        });
        await open('/cube');
        await wait('document.querySelector(".hub-resume")');
        check(/Быстрая сборка/.test(await text('.hub-resume')), 'хаб: быстрая сборка не названа');
        // «Собрать по-другому»: сначала вопрос; «нет» — ничего не меняется.
        await page.eval('window.__tg.confirmAnswer = false');
        await tap('[data-act="restart-solve"]');
        await sleep(300);
        check(await tgCount('showConfirm') === 1, 'хаб: «Собрать по-другому» без вопроса');
        check(!(await count('.sheet .ic-mode-btn')), 'хаб: «нет» всё равно открыло выбор режима');
        await page.eval('window.__tg.confirmAnswer = true');
        await tap('[data-act="restart-solve"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check((await getStore('cube')).state === NOW, 'хаб: новая сборка начнётся не с кубика сейчас');
        await sheetReady();
        await page.click('.ic-mode-btn[data-mode="fast"]');
        await wait('location.hash === "#/solve?mode=fast"');
        await sleep(300);
        // Позже введён другой кубик — карточка «Последний кубик» для него.
        await open('/cube');
        await setStore('solveSession', { state: S, mode: 'learn', index: 3, total: 100, current: NOW, finished: false, updatedAt: Date.now() - 5000 });
        const other = await cubeOf("F R U'");
        await setStore('cube', { state: other, at: Date.now() });
        await open('/cube');
        await wait('document.querySelector(".hub-last")');
        check(!(await count('.hub-resume')) && await count('.hub-last [data-act="continue"]') === 1, 'хаб: после нового кубика осталась старая начатая сборка');
        // Старая запись без положения кубика: продолжить можно, «по-другому» — нет.
        await setStore('solveSession', { state: S, mode: 'learn', stepIndex: 2, moveIndex: 1, finished: false });
        await setStore('cube', { state: S, at: Date.now() - 100000 });
        await open('/cube');
        await wait('document.querySelector(".hub-resume")');
        check(!(await count('[data-act="restart-solve"]')), 'хаб: «Собрать по-другому» без известного положения кубика');
        // 320 px: карточка помещается, кнопки не меньше 44 px.
        await setStore('solveSession', { state: S, mode: 'learn', index: 5, total: 120, current: NOW, finished: false, updatedAt: Date.now() });
        await open('/cube', { width: 320, height: 640 });
        await wait('document.querySelector(".hub-resume")');
        const sw = await page.eval('document.documentElement.scrollWidth');
        check(sw <= 321, 'хаб 320: горизонтальная прокрутка ' + sw);
        for (const sel of ['[data-act="resume"]', '[data-act="restart-solve"]']) {
          const r = await rect(sel);
          check(r && r.h >= 44 && r.w >= 44, `хаб 320: кнопка ${sel} ${JSON.stringify(r)}`);
        }
        await page.screenshot(shot('hub-resume-320'));
      });

      await section('ручной ввод из начатой сборки: кубик сейчас, а не исходный', async () => {
        await clearStore();
        await setStore('cube', { state: S, at: Date.now() - 60000 });
        await setStore('solveSession', { state: S, mode: 'learn', index: 5, total: 120, current: NOW, finished: false, updatedAt: Date.now() });
        await open('/cube/manual');
        await wait('document.querySelector(".man-banner") && document.querySelector(".man-net .net-sticker")');
        check(await netState('.man-net') === NOW, 'ручной: открыт исходный кубик, а не кубик после ходов сборки');
        const banner = await text('.man-banner');
        check(/после 5 ходов сборки/.test(banner), 'ручной: баннер ' + banner);
        await page.screenshot(shot('manual-from-solve'));
        // Незаконченный черновик человека важнее: его не подменяем.
        const draft = S.split('');
        draft[0] = draft[0] === 'w' ? 'y' : 'w';
        await setStore('cubeDraft', { state: draft.join(''), face: 0, done: false });
        await open('/cube/manual');
        await wait('document.querySelector(".man-net .net-sticker")');
        check(await netState('.man-net') === draft.join(''), 'ручной: незаконченный черновик подменён кубиком сборки');
      });

      // ───────────── 2. Перемешивание по формуле ─────────────
      await section('перемешивание: прогресс переживает «Назад», ✕ и перезагрузку', async () => {
        await clearStore();
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await open('/cube');
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        await sleep(450);
        const moves = await page.eval(`[...document.querySelectorAll('.scr-strip .move')].map((m) => m.textContent)`);
        for (let i = 1; i <= 3; i++) {
          await page.click('[data-act="did"]');
          await wait(`document.querySelectorAll('.scr-strip .move.done').length === ${i}`, 4000);
        }
        const kept = await getStore('scrambleFlow');
        check(kept && kept.index === 3 && kept.moves.join(' ') === moves.join(' '), 'перемешивание: прогресс не сохранён ' + JSON.stringify(kept));
        check(await lastClosing() === 'enableClosingConfirmation', 'перемешивание: закрыть приложение можно без вопроса');
        // «Назад» Telegram: к выбору способа, с подсказкой, что ничего не потерялось.
        await page.eval('window.__tg.pressBack()');
        await wait('document.querySelector(".hub")');
        check(/сохранено/.test(await text('.toast')), 'перемешивание: нет подсказки, что прогресс сохранён ' + await text('.toast'));
        check(await lastClosing() === 'disableClosingConfirmation', 'перемешивание: подтверждение закрытия осталось на хабе');
        check(/сделано 3 из 20/.test(await text('.hub-opt[data-opt="scramble"]')), 'хаб: нет «Продолжить: сделано 3 из 20» ' + await text('.hub-opt[data-opt="scramble"]'));
        // Перезагрузка: продолжаем тот же ход той же формулы.
        await open('/cube');
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        await sleep(450);
        check(await text('.scr-count') === 'Ход 4 из 20', 'перемешивание после перезагрузки: ' + await text('.scr-count'));
        check((await page.eval(`[...document.querySelectorAll('.scr-strip .move')].map((m) => m.textContent)`)).join(' ') === moves.join(' '),
          'перемешивание после перезагрузки: другая формула');
        check(await page.eval(`document.querySelectorAll('.scr-strip .move.done').length`) === 3, 'перемешивание после перезагрузки: сделанные ходы потерялись');
        // «Начать заново» — с вопросом; «нет» ничего не меняет.
        check(/Начать заново/.test(await text('[data-act="new-scramble"]')), 'перемешивание: после ходов кнопка ' + await text('[data-act="new-scramble"]'));
        await page.eval('window.__tg.confirmAnswer = false');
        const c0 = await tgCount('showConfirm');
        await page.click('[data-act="new-scramble"]');
        await sleep(300);
        check(await tgCount('showConfirm') === c0 + 1, 'перемешивание: «Начать заново» без вопроса');
        check(await text('.scr-count') === 'Ход 4 из 20', 'перемешивание: «нет» сбросило прогресс');
        await page.eval('window.__tg.confirmAnswer = true');
        // ✕ в шапке — тоже к выбору, прогресс остаётся.
        await page.click('#topbar-actions [aria-label="Закрыть перемешивание"]');
        await wait('document.querySelector(".hub")');
        check((await getStore('scrambleFlow') || {}).index === 3, 'перемешивание: ✕ потерял прогресс');
        // Новая формула по прямому адресу (?flow=scramble) — с начала.
        await open('/cube?flow=scramble');
        await wait('document.querySelector(".scr .c3d")');
        check(await text('.scr-count') === 'Ход 1 из 20', 'перемешивание по адресу: не с начала');
        await sleep(450);
        await page.click('[data-act="did"]');
        await wait(`document.querySelectorAll('.scr-strip .move.done').length === 1`, 4000);
        // До конца — «Перемешал!» убирает сохранённое перемешивание.
        for (let i = 2; i <= 20; i++) {
          await page.click('[data-act="did"]');
          await wait(`document.querySelectorAll('.scr-strip .move.done').length === ${i}`, 4000);
        }
        await page.click('[data-act="did"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check(!(await getStore('scrambleFlow')), 'перемешивание: после «Перемешал!» сохранённое перемешивание осталось');
        check(await lastClosing() === 'disableClosingConfirmation', 'перемешивание: подтверждение закрытия после «Перемешал!»');
      });

      await section('перемешивание на 320×640 и 320×568: «Готово ✓» на экране', async () => {
        for (const [w, hgt] of [[320, 640], [320, 568], [375, 667]]) {
          await clearStore();
          await open('/cube', { width: w, height: hgt });
          await page.click('.hub-opt[data-opt="scramble"]');
          await wait('document.querySelector(".scr .c3d")');
          await sleep(450);
          const g = await page.eval(`(() => {
            const did = document.querySelector('[data-act="did"]').getBoundingClientRect();
            const back = document.querySelector('.scr-actions .btn-secondary').getBoundingClientRect();
            const bar = document.getElementById('tabbar');
            const barVisible = bar && !bar.hidden && bar.getBoundingClientRect().height > 0 && getComputedStyle(bar).display !== 'none';
            const cube = document.querySelector('.scr-cube .cube-stage, .scr-cube .c3d').getBoundingClientRect();
            const at = document.elementFromPoint(did.left + did.width / 2, did.top + did.height / 2);
            return { didTop: did.top, didBottom: did.bottom, backBottom: back.bottom, h: innerHeight, barVisible, cube: cube.height,
              hit: Boolean(at && at.closest('[data-act="did"]')), sw: document.documentElement.scrollWidth };
          })()`);
          check(g.didBottom <= g.h + 0.5 && g.backBottom <= g.h + 0.5 && g.hit, `перемешивание ${w}×${hgt}: «Готово ✓» за краем или закрыта ${JSON.stringify(g)}`);
          check(!g.barVisible, `перемешивание ${w}×${hgt}: нижняя панель вкладок видна`);
          check(g.cube >= 110, `перемешивание ${w}×${hgt}: кубик слишком мал ${g.cube}`);
          check(g.sw <= w + 1, `перемешивание ${w}×${hgt}: горизонтальная прокрутка ${g.sw}`);
          await page.screenshot(shot(`scramble-${w}x${hgt}`));
          // Закрыли — панель вкладок вернулась.
          await page.eval('window.__tg.pressBack()');
          await wait('document.querySelector(".hub")');
          check(await page.eval(`!document.getElementById('tabbar').hidden`), `перемешивание ${w}×${hgt}: панель вкладок не вернулась на хабе`);
        }
      });

      await section('перемешивание по ссылке из чата (/scramble): та же формула, «Кубик уже перемешан»', async () => {
        // Так адрес кнопки собирает бот (server/bot.js scrambleAppUrl), а Telegram дописывает
        // свои параметры запуска после #.
        const formula = "R U' F2 D L' B2 U R' F D2";
        const link = '/cube?' + new URLSearchParams({ flow: 'scramble', s: formula }).toString()
          + '&tgWebAppData=query_id%3DAA&tgWebAppVersion=8.0&tgWebAppPlatform=ios';
        const read = () => page.eval(`({ hash: location.hash, chips: [...document.querySelectorAll('.scr-strip .move')].map((m) => m.textContent).join(' '),
          count: (document.querySelector('.scr-count') || {}).textContent || '',
          mixed: (() => { const b = document.querySelector('[data-act="already-scrambled"]'); return b && !b.hidden && b.offsetHeight > 0 ? b.textContent.trim() : null; })() })`);
        await clearStore();
        await open(link);
        await wait('document.querySelector(".scr .c3d")');
        let g = await read();
        check(g.hash === '#/cube', `ссылка из чата: адрес не очищен ${g.hash}`);
        check(g.chips === formula && g.count === 'Ход 1 из 10', `ссылка из чата: формула «${g.chips}» (${g.count}), ждали «${formula}»`);
        check(g.mixed === 'Кубик уже перемешан', `ссылка из чата: нет кнопки «уже перемешан» (${g.mixed})`);
        await page.screenshot(shot('scramble-link'));
        // Первый ход по подсказке — кнопка уходит (уже перемешивают вместе с нами), ход запомнен.
        await sleep(450);
        await page.click('[data-act="did"]');
        await wait('document.querySelector(".scr-count").textContent === "Ход 2 из 10"');
        g = await read();
        check(g.mixed === null, 'ссылка из чата: «уже перемешан» видна после первого хода');
        check((await getStore('scrambleFlow') || {}).index === 1, 'ссылка из чата: сделанный ход не сохранён');
        // Та же ссылка ещё раз (вернулись в чат и нажали снова) — продолжаем с того же хода.
        await open(link);
        await wait('document.querySelector(".scr .c3d")');
        g = await read();
        check(g.count === 'Ход 2 из 10' && g.chips === formula, `ссылка из чата ещё раз: не продолжили (${g.count}, «${g.chips}»)`);
        // Уже перемешали по сообщению в чате: одно касание — и выбор режима, кубик тот самый.
        await clearStore();
        await open(link);
        await wait('document.querySelector(".scr .c3d")');
        await sleep(450);
        await page.click('[data-act="already-scrambled"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        const saved = await getStore('cube');
        check(saved && saved.state === await cubeOf(formula.split(' ')), 'ссылка из чата: «уже перемешан» сохранил не тот кубик');
        check(!(await getStore('scrambleFlow')), 'ссылка из чата: после «уже перемешан» осталось сохранённое перемешивание');
        // Испорченная формула — обычное перемешивание по новой формуле, без кнопки «уже перемешан».
        for (const bad of ['R U Q', 'R '.repeat(41).trim(), "x y R", '']) {
          await clearStore();
          await open('/cube?' + new URLSearchParams({ flow: 'scramble', s: bad }).toString());
          await wait('document.querySelector(".scr .c3d")');
          g = await read();
          check(g.count === 'Ход 1 из 20' && g.mixed === null && g.hash === '#/cube', `испорченная формула «${bad.slice(0, 12)}»: ${JSON.stringify(g)}`);
        }
      });

      // ───────────── 3. Камера: всё на экране ─────────────
      await section('камера: окно, кнопка съёмки и статус помещаются на экране', async () => {
        for (const [w, hgt] of [[390, 844], [390, 750], [412, 780], [375, 667], [360, 720], [320, 640], [375, 590], [320, 568]]) {
          await clearStore();
          await open('/cube/scan', { width: w, height: hgt });
          await page.click('[data-act="camera-on"]');
          await wait('document.querySelector(".scn-shot") && document.querySelector("video").readyState >= 2', 12000);
          await sleep(400);
          const g = await page.eval(`(() => {
            const v = document.querySelector('.scn-viewer').getBoundingClientRect();
            const s = document.querySelector('.scn-shot').getBoundingClientRect();
            const st = document.querySelector('.scn-status');
            const sr = st ? st.getBoundingClientRect() : null;
            return { vw: v.width, vTop: v.top, shotBottom: s.bottom, statusBottom: sr ? sr.bottom : 0, h: innerHeight, y: scrollY,
              sw: document.documentElement.scrollWidth };
          })()`);
          check(g.shotBottom <= g.h + 0.5, `камера ${w}×${hgt}: кнопка съёмки за краем ${JSON.stringify(g)}`);
          check(g.statusBottom <= g.h + 0.5, `камера ${w}×${hgt}: статус за краем ${JSON.stringify(g)}`);
          check(g.vw >= 150, `камера ${w}×${hgt}: окно камеры ${g.vw}`);
          check(g.sw <= w + 1, `камера ${w}×${hgt}: горизонтальная прокрутка ${g.sw}`);
          if (w === 320 && hgt === 568) await page.screenshot(shot('camera-320x568'));
          if (w === 375 && hgt === 667) await page.screenshot(shot('camera-375x667'));
        }
      });

      await section('камера: «Переснять» вместо «Назад», снятые грани переживают перезагрузку', async () => {
        await clearStore();
        await open('/cube/scan');
        await page.click('[data-act="camera-on"]');
        await wait('document.querySelector(".scn-shot") && document.querySelector("video").readyState >= 2', 12000);
        await wait('[...document.querySelectorAll(".scn-guide b")].filter((b) => b.dataset.color).length === 9', 6000);
        await page.click('.scn-shot');
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 2 из 6'`, 6000);
        const side = await text('[data-act="prev"]');
        check(/Переснять/.test(side) && !/Назад/.test(side), 'камера: кнопка предыдущей грани ' + side);
        check(await lastClosing() === 'enableClosingConfirmation', 'камера: закрыть со снятой гранью можно без вопроса');
        check(Boolean(await getStore('scanDraft')), 'камера: снятая грань только в памяти');
        await open('/cube/scan');
        await wait('document.querySelector(".scn")');
        await sleep(300);
        const restored = await page.eval(`document.querySelectorAll('.ic-chip-mark').length`);
        check(restored === 1, 'камера: после перезагрузки снятых граней ' + restored);
        // «Мой кубик» предлагает продолжить.
        await open('/cube');
        await wait('document.querySelector(".hub-opt")');
        check(/Продолжить: 1 из 6/.test(await text('.hub-opt[data-opt="scan"]')), 'хаб: нет «Продолжить» для начатой съёмки ' + await text('.hub-opt[data-opt="scan"]'));
      });

      // ───────────── 4. Рамка на фото ─────────────
      await section('фото: рамка, подсказка и «Готово» на экране, рамка запоминается', async () => {
        for (const [w, hgt] of [[390, 844], [375, 667], [320, 640], [320, 568]]) {
          await clearStore();
          await open('/cube/scan?mode=photo', { width: w, height: hgt });
          await wait('document.querySelector(".scn-panel input[type=file]")');
          await photoFace(S, 0, 1, { done: false });
          await sleep(500);
          const g = await page.eval(`(() => {
            const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
            const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
            const done = document.querySelector('[data-act="photo-done"]').getBoundingClientRect();
            const at = document.elementFromPoint(done.left + done.width / 2, done.top + done.height / 2);
            return { tip: r('.scn-align-tip'), box: r('.scn-photo-box'), done: { top: done.top, bottom: done.bottom }, top, h: innerHeight,
              doneHit: Boolean(at && at.closest('[data-act="photo-done"]')),
              touch: getComputedStyle(document.querySelector('.scn-photo-box')).touchAction };
          })()`);
          check(g.done.bottom <= g.h + 0.5 && g.doneHit, `фото ${w}×${hgt}: «Готово» не видна ${JSON.stringify(g)}`);
          check(g.tip && g.tip.top >= g.top - 1 && g.tip.bottom <= g.h, `фото ${w}×${hgt}: подсказка не на экране ${JSON.stringify(g)}`);
          check(g.box.top >= g.top - 1 && g.box.bottom <= g.done.top + 1, `фото ${w}×${hgt}: снимок обрезан ${JSON.stringify(g)}`);
          check(g.touch !== 'none', `фото ${w}×${hgt}: страницу нельзя прокрутить пальцем по снимку (touch-action: none)`);
          if (w === 320 && hgt === 640) await page.screenshot(shot('photo-align-320x640'));
        }
        // Рамка: меньше и в углу — на следующем фото там же.
        await page.eval(`(() => { const r = document.querySelector('.scn-size input'); r.value = String(Number(r.min) + 5); r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        const before = await page.eval(`(() => { const b = document.querySelector('.scn-photo-box').getBoundingClientRect(); const c = document.querySelector('.scn-crop').getBoundingClientRect();
          return { x: (c.left - b.left) / b.width, y: (c.top - b.top) / b.height, s: c.width / b.width }; })()`);
        await page.click('[data-act="photo-done"]');
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 2 из 6' && document.querySelector('.scn-panel input[type=file]')`, 6000);
        await photoFace(S, 1, 2, { done: false });
        await sleep(300);
        const after = await page.eval(`(() => { const b = document.querySelector('.scn-photo-box').getBoundingClientRect(); const c = document.querySelector('.scn-crop').getBoundingClientRect();
          return { x: (c.left - b.left) / b.width, y: (c.top - b.top) / b.height, s: c.width / b.width }; })()`);
        check(Math.abs(after.x - before.x) < 0.01 && Math.abs(after.y - before.y) < 0.01 && Math.abs(after.s - before.s) < 0.01,
          'фото: рамка не запомнилась ' + JSON.stringify({ before, after }));
      });

      // ───────────── 5. Проверка сканера ─────────────
      await section('проверка: две перепутанные клетки — в рамке только они', async () => {
        await clearStore();
        // Распознавание «увидело» клетки верно (nearest), но итог перепутал две клетки разных граней.
        const a = 0; // U, угол
        const bad = S.split('');
        let b = -1;
        for (let i = 9; i < 54; i++) if (i % 9 !== 4 && bad[i] !== bad[a] && i % 9 !== 0) { b = i; break; }
        [bad[a], bad[b]] = [bad[b], bad[a]];
        const state = bad.join('');
        const draft = scanDraft(state, { state, low: [], overrides: [], nearest: S.split(''), alternative: null });
        await setStore('scanDraft', draft);
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-rev .net")', 10000);
        check(await count('[data-role="recognition-fix"]') === 1, 'проверка: нет подсказки исправить две клетки');
        const marks = await page.eval(`({
          focus: [...document.querySelectorAll('.scn-netbox .net-focus')].map((x) => Number(x.dataset.i)).sort((p, q) => p - q),
          err: document.querySelectorAll('.scn-netbox .net-error').length,
          chips: document.querySelectorAll('.scn-rev .ic-chip-mark.warn, .scn-rev .ic-chip-mark.check').length,
        })`);
        check(marks.focus.length === 2 && marks.focus.includes(a) && marks.focus.includes(b), 'проверка: в рамке не две клетки ' + JSON.stringify(marks));
        check(marks.err === 0, 'проверка: красные кольца закрывают рамку клеток ' + JSON.stringify(marks));
        check(marks.chips <= 2, 'проверка: отмечены все грани ' + JSON.stringify(marks));
        check(await count('[data-act="show-errors"]') === 1, 'проверка: длинный список замечаний не свёрнут');
        await page.screenshot(shot('recfix'));
        await page.click('[data-act="show-errors"]');
        await wait('document.querySelector(".scn-rev .ic-err")');
        check(await count('.scn-netbox .net-error') > 0, 'проверка: «Все замечания» не показали ошибки на развёртке');
        await page.click('[data-fix="recognition"]');
        await wait('!document.querySelector("[data-act=confirm]").disabled');
        check(await netState('.scn-netbox') === S, 'проверка: клетки исправлены неверно');
      });

      await section('проверка: выбранная клетка с ошибкой и сомнительная клетка видны', async () => {
        await clearStore();
        const bad = S.split('');
        const i0 = FACES.indexOf('F') * 9; // F, верхний левый угол — грань 1 съёмки
        bad[i0] = bad[i0] === 'w' ? 'y' : 'w';
        const state = bad.join('');
        const draft = scanDraft(state, { state, low: [i0, i0 + 1], overrides: [], nearest: null, alternative: null });
        await setStore('scanDraft', draft);
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-rev .net")', 10000);
        await page.click('.scn-rev .ic-chip[data-step="0"]');
        await wait('document.querySelector(".scn-fs .ic-face")');
        await sheetReady();
        await page.click('.scn-fs .ic-cell[data-k="0"]');
        await sleep(100);
        const st = await page.eval(`(() => {
          const c = document.querySelector('.scn-fs .ic-cell[data-k="0"]');
          const d = document.querySelector('.scn-fs .ic-cell[data-k="1"]');
          return { cls: c.className, sel: getComputedStyle(c).boxShadow, after: getComputedStyle(c, '::after').boxShadow,
            markErr: getComputedStyle(c.querySelector('.ic-mark')).display, mark: getComputedStyle(d.querySelector('.ic-mark')).display,
            markStyle: getComputedStyle(d.querySelector('.ic-mark')).borderTopStyle, z: getComputedStyle(c).zIndex };
        })()`);
        check(/\bsel\b/.test(st.cls) && /\berr\b/.test(st.cls), 'лист грани: клетка не выбрана или без ошибки ' + st.cls);
        check(st.sel !== 'none' && /inset/.test(st.after), 'лист грани: выбор клетки с ошибкой не виден ' + JSON.stringify(st));
        check(st.mark === 'block' && st.markErr === 'block', 'лист грани: пунктир сомнения не виден ' + JSON.stringify(st));
        await page.screenshot(shot('sheet-sel-err'));
      });

      await section('проверка: лист грани на 320×640 — палитра целиком', async () => {
        await clearStore();
        const draft = scanDraft(S, { state: S, low: [], overrides: [], nearest: null, alternative: null });
        await setStore('scanDraft', draft);
        await open('/cube/scan?mode=photo', { width: 320, height: 640 });
        await wait('document.querySelector(".scn-rev .net")', 10000);
        await page.click('.scn-rev .ic-chip[data-step="0"]');
        await wait('document.querySelector(".scn-fs .ic-face")');
        await sheetReady();
        await page.click('.scn-fs .ic-cell[data-k="0"]');
        await sleep(200);
        const g = await page.eval(`(() => {
          const btns = [...document.querySelectorAll('.scn-fs .ic-pal-btn')].map((b) => b.getBoundingClientRect());
          return { n: btns.length, maxBottom: Math.max(...btns.map((r) => r.bottom)), minH: Math.min(...btns.map((r) => r.height)), h: innerHeight };
        })()`);
        check(g.n === 6 && g.maxBottom <= g.h + 0.5, 'лист грани 320×640: палитра за краем ' + JSON.stringify(g));
        check(g.minH >= 44, 'лист грани 320×640: кнопки палитры меньше 44 px ' + JSON.stringify(g));
        await page.screenshot(shot('sheet-320x640'));
      });

      await section('проверка: две грани сняты повёрнутыми — исправить одним касанием', async () => {
        const shotState = permFace(permFace(S, 'U', ROT180), 'D', ROT180);
        await photoCube(shotState);
        await wait('document.querySelector(".scn-rev .callout")');
        const status = await text('.scn-rev .callout');
        check(await count('[data-role="pair-fix"]') === 1, 'проверка: нет подсказки про две повёрнутые грани: ' + status);
        check(!/свет/.test(status), 'проверка: винит свет ' + status);
        const g = await page.eval(`({ focus: document.querySelectorAll('.scn-netbox .net-focus').length, err: document.querySelectorAll('.scn-netbox .net-error').length })`);
        check(g.focus === 18 && g.err === 0, 'проверка: в рамке не две грани ' + JSON.stringify(g));
        check(await count('[data-role="pair-fix"] [data-act="retake-face"]') === 2, 'проверка: нет «Переснять» для двух граней');
        await page.screenshot(shot('pair-rotate'));
        await page.click('[data-fix="pair"]');
        await wait('!document.querySelector("[data-act=confirm]").disabled');
        check(await netState('.scn-netbox') === S, 'проверка: грани повёрнуты неверно');
        // Снимки граней тоже повёрнуты: распознавание заново даёт тот же кубик.
        const d = await getStore('scanDraft');
        const uStep = STEPS.indexOf('U');
        check(d && d.thumbs[uStep].join('') === S.slice(0, 9), 'проверка: снимок грани не повернули вместе с ней');
      });

      await section('проверка: две грани сняты не в том порядке — поменять местами', async () => {
        const shotState = swapFaces(S, 'B', 'L');
        await photoCube(shotState);
        await wait('document.querySelector(".scn-rev .callout")');
        const status = await text('.scn-rev .callout');
        check(await count('[data-fix="pair-swap"]') === 1, 'проверка: нет «Поменять грани местами»: ' + status);
        check(/не в том порядке/.test(status) && !/свет/.test(status), 'проверка: текст ' + status);
        check(!(await count('.scn-centres')), 'проверка: рядом ещё подсказка про центры');
        await page.screenshot(shot('pair-swap'));
        await page.click('[data-fix="pair-swap"]');
        await wait('!document.querySelector("[data-act=confirm]").disabled');
        check(await netState('.scn-netbox') === S, 'проверка: грани поменялись неверно');
        check(!(await count('.scn-centres')), 'проверка: подсказка про центры осталась после исправления');
      });

      await section('проверка: одна грань повёрнута — снимок поворачивается, распознаётся заново', async () => {
        const shotState = permFace(S, 'F', ROT90);
        await photoCube(shotState);
        await wait('document.querySelector(".scn-rev [data-fix=rotate]")', 6000);
        await page.click('.scn-rev [data-fix="rotate"]');
        await wait('!document.querySelector("[data-act=confirm]").disabled');
        check(await netState('.scn-netbox') === S, 'проверка: грань повёрнута неверно');
        const d = await getStore('scanDraft');
        const fb = FACES.indexOf('F') * 9;
        check(d && d.thumbs[0].join('') === S.slice(fb, fb + 9), 'проверка: снимок грани не повёрнут');
        check(d && d.review && Array.isArray(d.review.nearest) && d.review.nearest.slice(fb, fb + 9).join('') === S.slice(fb, fb + 9),
          'проверка: подсказки распознавания не обновлены после поворота');
      });

      await section('пересъёмка: другая грань не стирает ручные правки', async () => {
        await photoCube(S);
        const rBase = FACES.indexOf('R') * 9; // грань 2 съёмки
        const fix = S[rBase] === 'w' ? 'y' : 'w';
        await page.click('.scn-rev .ic-chip[data-step="1"]');
        await wait('document.querySelector(".scn-fs .ic-face")');
        await sheetReady();
        await page.click('.scn-fs .ic-cell[data-k="0"]');
        await page.click(`.scn-fs .ic-pal-btn[data-color="${fix}"]`);
        await page.click('.scn-fs [data-act="sheet-done"]');
        await wait('!document.querySelector(".sheet-backdrop")');
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="${rBase}"]').dataset.c`) === fix, 'пересъёмка: правка не применилась');
        // Переснять грань 2, но передумать и выбрать грань 3.
        await page.click('.scn-rev .ic-chip[data-step="1"]');
        await wait('document.querySelector(".scn-fs [data-act=retake-face]")');
        await sheetReady();
        await page.click('.scn-fs [data-act="retake-face"]');
        await wait('document.querySelector(".scn-panel input[type=file]")', 6000);
        await page.click('.scn .ic-chip[data-step="2"]');
        await wait(`document.querySelector('.scn-steprow .h3') && /грань 3/i.test(document.querySelector('.scn-steprow .h3').textContent)`, 4000);
        await photoFace(S, 2, 3);
        await wait('document.querySelector(".scn-rev .net")', 10000);
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="${rBase}"]').dataset.c`) === fix,
          'пересъёмка: ручная правка грани 2 пропала после пересъёмки грани 3');
      });

      await section('редактор граней из проверки: сомнения видны, подсказки сохраняются', async () => {
        await clearStore();
        const fb = FACES.indexOf('F') * 9;
        const low = [fb + 1, fb + 3, FACES.indexOf('R') * 9 + 2];
        const draft = scanDraft(S, { state: S, low, overrides: [], nearest: S.split(''), alternative: S.split('') });
        await setStore('scanDraft', draft);
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-rev .net")', 10000);
        await page.click('[data-act="edit-manual"]');
        await wait('location.hash === "#/cube/manual" && document.querySelector(".man-editor .ic-cell")');
        const m = await page.eval(`({
          doubts: [...document.querySelectorAll('.man-editor .ic-cell.doubt')].map((c) => Number(c.dataset.k)).sort(),
          focus: document.querySelectorAll('.man-net .net-focus').length,
          chips: document.querySelectorAll('.ic-chip-mark.check').length,
          banner: document.querySelector('.man-banner').textContent,
        })`);
        check(m.doubts.join(',') === '1,3', 'редактор: сомнительные клетки грани не отмечены ' + JSON.stringify(m));
        check(m.focus === 3 && m.chips === 2, 'редактор: сомнения не видны на развёртке и вкладках ' + JSON.stringify(m));
        check(/[Пп]унктиром/.test(m.banner), 'редактор: баннер не объясняет отметки ' + m.banner);
        await page.screenshot(shot('manual-doubts'));
        // Тот же цвет по сомнительной клетке — подтверждение.
        const col = S[fb + 1];
        await page.click(`.ic-pal-btn[data-color="${col}"]`);
        await page.click('.man-editor .ic-cell[data-k="1"]');
        await sleep(150);
        check(!(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="1"]').classList.contains('doubt')`)), 'редактор: подтверждённая клетка осталась сомнительной');
        // Правка другой клетки — подсказки распознавания не теряются.
        const other = S[fb + 2] === 'b' ? 'g' : 'b';
        await page.click(`.ic-pal-btn[data-color="${other}"]`);
        await page.click('.man-editor .ic-cell[data-k="2"]');
        await sleep(150);
        const d = await getStore('scanDraft');
        check(d && d.review && Array.isArray(d.review.nearest) && d.review.nearest.length === 54, 'редактор: подсказки распознавания потерялись');
        check(d && d.review && !d.review.low.includes(fb + 1) && d.review.low.includes(fb + 3), 'редактор: сомнения не переданы проверке ' + JSON.stringify(d && d.review && d.review.low));
        await page.eval('window.__tg.pressBack()');
        await wait('location.hash === "#/cube/scan?mode=photo" && document.querySelector(".scn-rev .net")', 8000);
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="${fb + 2}"]').dataset.c`) === other, 'редактор → проверка: правка потерялась');
      });

      // ───────────── 6. Нет камеры / доступ запрещён ─────────────
      await section('нет камеры: первым — фото; запрет доступа — где разрешить', async () => {
        await page.interceptTelegram(tgLight + `;try { Object.defineProperty(Navigator.prototype, 'mediaDevices', { get: () => undefined, configurable: true }); } catch (e) {}`);
        await clearStore();
        await open('/cube');
        await wait('document.querySelector(".hub-opt")');
        const opts = await page.eval(`[...document.querySelectorAll('.hub-opt')].map((b) => b.dataset.opt + (b.classList.contains('main') ? '*' : ''))`);
        check(opts[0] === 'photo*' && !opts.includes('scan') && !opts.includes('scan*'), 'хаб без камеры: варианты ' + opts.join(','));
        await page.screenshot(shot('hub-no-camera'));

        await page.interceptTelegram(tgLight + `;navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));`);
        await clearStore();
        await open('/cube/scan');
        await page.click('[data-act="camera-on"]');
        await wait('document.querySelector("[data-role=camera-howto]")', 8000);
        const how = await text('[data-role="camera-howto"]');
        check(/Настройки → Telegram → Камера/.test(how) && /Android/.test(how), 'камера запрещена: нет, где разрешить ' + how);
        await page.screenshot(shot('camera-denied'));
        await page.eval('window.__tg.pressBack()');
        await wait('location.hash === "#/cube" && document.querySelector(".hub-opt")');
        const opts2 = await page.eval(`[...document.querySelectorAll('.hub-opt')].map((b) => b.dataset.opt + (b.classList.contains('main') ? '*' : ''))`);
        check(opts2[0] === 'photo*' && opts2.includes('scan'), 'хаб после запрета камеры: варианты ' + opts2.join(','));
        check(/не включилась/.test(await text('.hub-opt[data-opt="scan"]')), 'хаб после запрета: камера не объясняет ' + await text('.hub-opt[data-opt="scan"]'));
        await page.interceptTelegram(tgLight);
      });

      // ───────────── 7. Уменьшить движение ─────────────
      await section('«Уменьшить движение»: прокрутка без анимации', async () => {
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await clearStore();
        await open('/cube/manual');
        await wait('document.querySelector(".man-net .net-sticker")');
        await recordScroll();
        await page.eval(`document.querySelector('.man-net .net-sticker[data-i="0"]').click()`);
        await sleep(100);
        check(!(await page.eval('window.__scrolls')).includes('smooth'), 'ручной: плавная прокрутка при «Уменьшить движение» ' + JSON.stringify(await page.eval('window.__scrolls')));
        const bad = S.split('');
        bad[9] = bad[9] === 'w' ? 'y' : 'w';
        const state = bad.join('');
        await setStore('scanDraft', scanDraft(state, { state, low: [], overrides: [], nearest: null, alternative: null }));
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-rev .net")', 10000);
        await recordScroll();
        if (await count('[data-act="show-errors"]')) await page.click('[data-act="show-errors"]');
        await wait('document.querySelector(".scn-rev [data-show]")');
        await page.click('.scn-rev [data-show]');
        await sleep(100);
        const sc = await page.eval('window.__scrolls');
        check(sc.length > 0 && !sc.includes('smooth'), 'сканер: плавная прокрутка при «Уменьшить движение» ' + JSON.stringify(sc));
      });
    });
  } finally {
    server.close();
  }
  for (const n of notes) console.log(n);
  console.log(`\nПроверок: ${checks}, ошибок: ${failures.length}`);
  if (failures.length) {
    console.log('\nОШИБКИ:');
    for (const f of failures) console.log('- ' + f);
    process.exitCode = 1;
  } else {
    console.log('Экраны ввода кубика (ревью): всё в порядке.');
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
