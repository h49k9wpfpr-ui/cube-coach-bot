// Дополнительные проверки экранов ввода кубика (/cube, /cube/scan, /cube/manual): двойные
// касания, странные сохранённые данные, кнопка «Назад» во время перемешивания, собранный
// кубик, исправление одной клетки, похожие грани при съёмке. Каждая проверка держит
// исправленную ошибку исправленной.
//   node tests/browser/screens-input.extra.check.js
// Порт 8813. Офлайн, без зависимостей. Telegram имитируется (scripts/fake-telegram.js),
// камера — поддельная. Скриншоты — в .tmp/screens-input-*.png. Код выхода 1 при любой ошибке.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8813;
const BASE = `http://127.0.0.1:${PORT}/index.html`;

const failures = [];
const notes = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) failures.push(msg);
}
const shot = (name) => path.join(TMP, `screens-input-${name}.png`);

const SCRAMBLE = "R U F' L2 D B' R2 U' F L' D2 B U2 R' F2 D' L";
const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
const STEPS = ['F', 'R', 'B', 'L', 'U', 'D'];

async function main() {
  mkdirSync(TMP, { recursive: true });
  const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      const tgLight = fakeTelegramScript({ colorScheme: 'light', confirm: true });
      const tgDark = fakeTelegramScript({ colorScheme: 'dark', confirm: true });
      await page.interceptTelegram(tgLight);

      const open = async (route, { width = 390, height = 844 } = {}) => {
        await page.open(`${BASE}?t=${Date.now()}#${route}`, { width, height, mobile: true });
        await page.waitFor('document.querySelector("#screen") && !document.querySelector(".boot")', 10000);
      };
      const wait = (expr, ms = 8000) => page.waitFor(expr, ms);
      const sleep = (ms) => page.sleep(ms);
      const section = async (name, fn) => {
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
      };
      const clearStore = () => page.eval(`(() => { localStorage.clear(); return true; })()`);
      const setStore = (key, value) => page.eval(`(() => {
        localStorage.setItem('cubecoach.' + ${JSON.stringify(key)}, JSON.stringify({ v: ${JSON.stringify(value)}, t: Date.now() }));
        return true;
      })()`);
      const getStore = (key) => page.eval(`(() => { try { return JSON.parse(localStorage.getItem('cubecoach.' + ${JSON.stringify(key)})).v; } catch { return null; } })()`);
      const cubeOf = (moves) => page.eval(`(async () => {
        const m = await import('/js/cube/model.js');
        return m.applyMoves(m.SOLVED, ${JSON.stringify(moves)});
      })()`);
      const hapticCount = (name, kind) => page.eval(`window.__tg.calls.filter((c) => c[0] === ${JSON.stringify(name)}${kind ? ` && c[1] === ${JSON.stringify(kind)}` : ''}).length`);
      const text = (sel) => page.eval(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
      const count = (sel) => page.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const sheetReady = () => sleep(420);
      // Двойной тап настоящими событиями мыши в одной точке (как палец), промежуток gap мс.
      const dbl = async (sel, gap = 50) => {
        const p = await page.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        for (let k = 0; k < 2; k++) {
          await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
          await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
          if (k === 0) await sleep(gap);
        }
      };
      const touchTargets = async (label, scope = '#screen') => {
        const small = await page.eval(`(() => {
          const out = [];
          const els = document.querySelectorAll(${JSON.stringify(scope)} + ' button, .sheet button');
          for (const el of els) {
            if (el.closest('.net') || el.closest('.c3d') || el.closest('.tabbar')) continue;
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            if (r.width < 43.5 || r.height < 43.5) out.push((el.getAttribute('aria-label') || el.textContent).trim().slice(0, 30) + ' ' + Math.round(r.width) + '×' + Math.round(r.height));
          }
          return out;
        })()`);
        check(small.length === 0, `${label}: мелкие кнопки: ${small.join('; ')}`);
      };
      const noOverflow = async (label) => {
        const r = await page.eval(`({ sw: document.documentElement.scrollWidth, iw: innerWidth })`);
        check(r.sw <= r.iw + 1, `${label}: горизонтальная прокрутка ${r.sw} > ${r.iw}`);
      };
      // Снимок грани для «Загрузить фото»: 9 клеток заданных цветов в рамке по умолчанию.
      const feedPhoto = (colors, seedNo) => page.eval(`(async () => {
        const REAL = { w: [226, 229, 224], y: [238, 198, 32], r: [188, 28, 42], o: [244, 108, 24], g: [18, 158, 82], b: [22, 78, 182] };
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
      const photoFace = async (state, k, seedNo) => {
        const base = FACES.indexOf(STEPS[k]) * 9;
        await feedPhoto(state.slice(base, base + 9).split(''), seedNo);
        await wait('document.querySelector(".scn-crop") && document.querySelector(".scn-photo-box").getBoundingClientRect().width > 50', 8000);
        await wait('[...document.querySelectorAll(".scn-crop b")].filter((b) => b.dataset.color).length === 9', 4000);
        await page.click('[data-act="photo-done"]');
      };
      // Пройти «Загрузить фото» для всего кубика: сразу экран проверки.
      const photoCube = async (state) => {
        await clearStore();
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-panel input[type=file]")');
        for (let k = 0; k < 6; k++) {
          await photoFace(state, k, k + 1);
          if (k < 5) await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань ${k + 2} из 6' && document.querySelector('.scn-panel input[type=file]')`, 6000);
        }
        await wait('document.querySelector(".scn-rev .net")', 10000);
      };

      const S = await (async () => { await open('/cube'); return cubeOf(SCRAMBLE); })();

      // ───────────── 1. Хаб: странные данные и двойные касания ─────────────
      await section('хаб: странные данные, собранный кубик, двойные касания', async () => {
        await clearStore();
        // Дата сохранения испорчена: без «Введён » с пустой датой.
        await setStore('cube', { state: S, at: 'вчера' });
        await open('/cube');
        await wait('document.querySelector(".hub-last")');
        const t = await text('.hub-last');
        check(/Сохранён раньше\./.test(t) && !/Введён/.test(t) && !/Сохранён\s+\./.test(t), 'хаб: подпись при испорченной дате ' + t);
        check((await text('.hub-last [data-act="continue"]')).includes('Собрать этот кубик'), 'хаб: кнопка карточки');

        // Двойной тап по «Собрать этот кубик»: лист открывается и остаётся открытым.
        await dbl('[data-act="continue"]', 60);
        await sleep(450);
        check(await count('.sheet-backdrop') === 1 && await count('.sheet .ic-mode-btn') === 2,
          'хаб: двойной тап закрыл лист выбора режима или открыл два');
        check((await text('.sheet .ic-sheet-title')) === 'Соберём этот кубик', 'хаб: заголовок листа ' + await text('.sheet .ic-sheet-title'));
        // Двойной тап по режиму: один переход, второе касание не уходит на экран под листом.
        const sel0 = await hapticCount('haptic.select');
        await dbl('.ic-mode-btn[data-mode="fast"]', 40);
        await sleep(900);
        check(await page.eval('location.hash') === '#/solve?mode=fast', 'хаб: после двойного тапа по режиму адрес ' + await page.eval('location.hash'));
        check(await hapticCount('haptic.select') - sel0 === 1, 'хаб: режим выбран дважды ' + (await hapticCount('haptic.select') - sel0));

        // Собранный кубик собирать нечего — карточки нет (начатой сборки тоже нет).
        const solved = await cubeOf('');
        await open('/cube'); // уйти с экрана сборки: он сохраняет сессию, уходя
        await setStore('solveSession', null);
        await setStore('cube', { state: solved, at: Date.now() });
        await open('/cube');
        await wait('document.querySelectorAll(".hub-opt").length === 4');
        check(!(await count('.hub-last')), 'хаб: карточка для собранного кубика');
        // Этот кубик уже собрали с помощником — карточки нет; не дособрали — есть.
        await setStore('cube', { state: S, at: Date.now() });
        await setStore('solveSession', { state: S, mode: 'learn', finished: true });
        await open('/cube');
        await wait('document.querySelectorAll(".hub-opt").length === 4');
        check(!(await count('.hub-last')), 'хаб: карточка для уже собранного с помощником кубика');
        // Не дособрали — «Начатая сборка» с «Продолжить сборку».
        await setStore('solveSession', { state: S, mode: 'learn', finished: false });
        await open('/cube');
        await wait('document.querySelector(".hub-resume")');
        check(/Начатая сборка/.test(await text('.hub-resume')) && await count('.hub-resume [data-act="resume"]') === 1,
          'хаб: карточка незаконченной сборки ' + await text('.hub-resume'));
        await setStore('solveSession', null);
        await open('/cube');
        await wait('document.querySelector(".hub-last")');
        check(/Сохранён [^.\s]/.test(await text('.hub-last')), 'хаб: подпись свежего кубика ' + await text('.hub-last'));

        // Незаконченный ручной ввод — видно, сколько уже закрашено.
        const half = S.split('').map((c, i) => (i < 27 || i % 9 === 4 ? c : '.')).join('');
        await setStore('cubeDraft', { state: half, face: 2, at: Date.now() });
        await open('/cube');
        await wait('document.querySelectorAll(".hub-opt").length === 4');
        const sub = await text('.hub-opt[data-opt="manual"] .hub-sub');
        check(sub === 'Продолжить: закрашено 30 из 54.', 'хаб: прогресс ручного ввода ' + sub);
        // Двойной тап по варианту: один экран, «Назад» сразу на хаб.
        await dbl('.hub-opt[data-opt="manual"]', 60);
        await wait('location.hash === "#/cube/manual" && document.querySelector(".man-editor")');
        await sleep(300);
        await page.eval('window.__tg.pressBack()');
        await wait('location.hash === "#/cube" && document.querySelector(".hub")');
        check(!(await page.eval('window.__tg.backButton.visible')), 'хаб: «Назад» Telegram видна на хабе');
        await page.screenshot(shot('extra-hub'));
      });

      await section('хаб 320, тёмная тема: карточка последнего кубика', async () => {
        await page.interceptTelegram(tgDark);
        await clearStore();
        await setStore('cube', { state: S, at: Date.now() - 3 * 86400000 });
        await open('/cube', { width: 320, height: 640 });
        await wait('document.querySelector(".hub-last")');
        const b = await page.eval(`(() => { const r = document.querySelector('.hub-last [data-act="continue"]').getBoundingClientRect(); return { w: r.width, h: r.height }; })()`);
        check(b.h <= 52 && b.w >= 240, 'хаб 320: кнопка «Собрать этот кубик» переносится или узкая ' + JSON.stringify(b));
        await touchTargets('хаб 320');
        await noOverflow('хаб 320');
        await page.screenshot(shot('extra-hub-320-dark'));
        await page.interceptTelegram(tgLight);
      });

      // ───────────── 2. Перемешивание ─────────────
      await section('перемешивание: формула, «Назад», кнопка Telegram, ?flow', async () => {
        await clearStore();
        await open('/cube');
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        const hold = await text('.scr-hold');
        check(/Сверху —/.test(hold) && /К себе —/.test(hold) && /белый/.test(hold) && /зелёный/.test(hold), 'перемешивание: как держать ' + hold);
        check(await page.eval('window.__tg.backButton.visible'), 'перемешивание: нет кнопки «Назад» Telegram');
        const top0 = await page.eval(`document.querySelector('.scr-top').getBoundingClientRect().height`);
        const newVisible = () => page.eval(`(() => { const b = document.querySelector('[data-act="new-scramble"]'); return !b.hidden && getComputedStyle(b).visibility !== 'hidden'; })()`);
        check(await newVisible(), 'перемешивание: «Другая формула» скрыта до начала');
        const first = await page.eval(`document.querySelector('.scr-move .big-move').textContent`);
        // Первые 400 мс после открытия кнопки не срабатывают (второе касание двойного тапа по карточке).
        await sleep(450);
        await page.click('[data-act="did"]');
        await wait(`document.querySelectorAll('.scr-strip .move.done').length === 1`, 4000);
        // После первого хода новая формула не подходит к кубику в руках — только «Начать заново» (с вопросом), макет не прыгает.
        check(await newVisible() && /Начать заново/.test(await text('[data-act="new-scramble"]')), 'перемешивание: после хода нет «Начать заново»');
        const top1 = await page.eval(`document.querySelector('.scr-top').getBoundingClientRect().height`);
        check(Math.abs(top1 - top0) < 1, `перемешивание: строка счётчика прыгнула ${top0} → ${top1}`);
        // «Назад» напоминает вернуть ход на кубике — в карточке хода, не всплывающим окном над кнопками.
        await page.click('.scr-actions .btn-secondary');
        await wait(`document.querySelectorAll('.scr-strip .move.done').length === 0`, 4000);
        const note = await text('.scr-move .scr-undo-note');
        const inv = await page.eval(`(async () => (await import('/js/cube/model.js')).invertMove(${JSON.stringify(first)}))()`);
        check(note.includes(first) && note.includes(inv), 'перемешивание: подсказка вернуть ход ' + note);
        check(!(await count('.toast')), 'перемешивание: всплывающее окно закрывает кнопки');
        check(await newVisible(), 'перемешивание: «Другая формула» не вернулась на первом ходе');
        await page.screenshot(shot('extra-scramble-back'));
        // Кнопка «Назад» Telegram возвращает к выбору способа, а не уходит из приложения.
        await page.eval('window.__tg.pressBack()');
        await wait('document.querySelector(".hub")');
        check(await page.eval('location.hash') === '#/cube', 'перемешивание: «Назад» Telegram увела на ' + await page.eval('location.hash'));
        check(!(await page.eval('window.__tg.backButton.visible')), 'перемешивание: «Назад» Telegram осталась на хабе');
        check(!(await count('.c3d')), 'перемешивание: 3D-кубик не убран');

        // Двойной тап «Готово» без анимации — ровно один ход.
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        await sleep(450);
        await dbl('[data-act="did"]', 40);
        await wait(`document.querySelectorAll('.scr-strip .move.done').length >= 1`, 4000);
        await sleep(700); // второй ход (если бы он встал в очередь) успел бы закончиться
        check(await count('.scr-strip .move.done') === 1, 'перемешивание: двойной тап сделал ходов ' + await count('.scr-strip .move.done'));
        for (let i = 2; i <= 20; i++) {
          await page.click('[data-act="did"]');
          await wait(`document.querySelectorAll('.scr-strip .move.done').length === ${i}`, 4000);
        }
        const doneText = await text('.scr-done');
        check(/нажмите «Перемешал!»/.test(doneText) && !/жмите/.test(doneText.replace('нажмите', '')), 'перемешивание: текст финала ' + doneText);
        await page.send('Emulation.setEmulatedMedia', { features: [] });

        // Прямой адрес /cube?flow=scramble — сразу перемешивание, в адресе остаётся /cube.
        await open('/cube?flow=scramble');
        await wait('document.querySelector(".scr .c3d")');
        check(await page.eval('location.hash') === '#/cube', 'перемешивание: ?flow остался в адресе ' + await page.eval('location.hash'));
        check(await page.eval('window.__tg.backButton.visible'), 'перемешивание по адресу: нет «Назад»');
      });

      // ───────────── 3. Ручной ввод ─────────────
      await section('ручной ввод: двойной тап, испорченные центры, одна лишняя клетка', async () => {
        await clearStore();
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        await page.click('.ic-pal-btn[data-color="r"]');
        await dbl('.man-editor .ic-cell[data-k="0"]', 60);
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) === 'r', 'ручной: двойной тап стёр цвет');
        check(/закрасьте клетку заново/.test(await text('.man-hint')), 'ручной: подсказка ' + await text('.man-hint'));

        // Автопереход: касание, начатое на старой грани, не красит новую.
        const fB = FACES.indexOf('F') * 9;
        const almost = S.split('').map((c, i) => (i % 9 === 4 || (i >= fB && i < fB + 8) ? c : '.')).join('');
        await setStore('cubeDraft', { state: almost, face: 0, at: Date.now() });
        await setStore('cubeInputPrefs', { autoNext: true });
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        await page.click(`.ic-pal-btn[data-color="${S[fB + 8]}"]`);
        await page.click('.man-editor .ic-cell[data-k="8"]');
        const p0 = await page.eval(`(() => { const r = document.querySelector('.man-editor .ic-cell[data-k="0"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', clickCount: 1 });
        await sleep(650);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p0.x, y: p0.y, button: 'left', clickCount: 1 });
        await sleep(100);
        const adv = await page.eval(`({ step: document.querySelector('.ic-chip[aria-current="true"]').dataset.step,
          c0: document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c })`);
        check(adv.step === '1' && adv.c0 === '.', 'ручной: касание со старой грани закрасило новую ' + JSON.stringify(adv));
        await page.click('.man-editor .ic-cell[data-k="0"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) !== '.', 'ручной: новое касание после перехода не закрасило');

        // Черновик без центров (испорчен) — центры как на обычном кубике, ввод можно закончить.
        await setStore('cubeDraft', { state: '.'.repeat(54), face: 2, at: Date.now() });
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        const c1 = await page.eval(`({ centre: document.querySelector('.man-editor .ic-cell[data-k="4"]').dataset.c, banner: (document.querySelector('.man-banner') || {}).textContent || '' })`);
        check(c1.centre === 'b', 'ручной: центр испорченного черновика (грань 3 — синий центр) ' + JSON.stringify(c1));
        check(/Центры поставлены как на обычном кубике/.test(c1.banner), 'ручной: нет пояснения про центры ' + c1.banner);
        // Два белых центра — тоже исправляются при открытии.
        await setStore('cubeDraft', { state: 'wwwwwwwwwrrrrrrrrrgggggggggyyyyyyyyyooooooooowwwwwwwww', face: 0, at: Date.now() });
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        const centres = await page.eval(`[4, 13, 22, 31, 40, 49].map((i) => document.querySelector('.man-net .net-sticker[data-i="' + i + '"]').dataset.c).join('')`);
        check(centres === 'wrgyob', 'ручной: повторяющиеся центры остались ' + centres);
        await page.screenshot(shot('extra-manual-centres'));

        // Одна клетка не того цвета: подсвечена только она (не центр), исправление в одно касание.
        const bad = S.slice(0, 20) + (S[20] === 'w' ? 'y' : 'w') + S.slice(21);
        const from = bad[20];
        await setStore('cubeDraft', { state: bad, face: 0, at: Date.now() });
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        await page.click('.man-foot .btn');
        await wait('document.querySelector(".man-msg .ic-err, .ic-errors .ic-err")');
        await sleep(600); // плавная прокрутка к списку ошибок
        const hl = await page.eval(`[...document.querySelectorAll('.man-net .net-error')].map((b) => Number(b.dataset.i))`);
        check(hl.length >= 1 && hl.every((i) => i % 9 !== 4), 'ручной: подсвечены центры ' + hl.join(','));
        check(hl.includes(20), 'ручной: лишняя клетка не подсвечена ' + hl.join(','));
        check(await count('[data-fix="sticker"]') === 1, 'ручной: нет кнопки исправить клетку');
        const fixText = await text('[data-fix="sticker"]');
        notes.push(`ручной: ${fixText} (было ${from})`);
        await page.screenshot(shot('extra-manual-onefix'));
        await touchTargets('ручной: ошибки');
        // «Показать» у ошибки про недостающий цвет ведёт на грань с этой клеткой.
        const errs = await page.eval(`[...document.querySelectorAll('.ic-err')].map((e) => e.dataset.code)`);
        check(errs.filter((c) => c === 'count').length >= 1, 'ручной: ошибки ' + errs.join(','));
        await page.click('[data-fix="sticker"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check(await getStore('cube').then((c) => c && c.state) === S, 'ручной: после исправления сохранён не тот кубик');
        await sheetReady();
        await page.click('.ic-mode-btn[data-mode="learn"]');
        await wait('location.hash === "#/solve?mode=learn"');
        const draft = await getStore('cubeDraft');
        check(draft && draft.done === true && draft.state === S, 'ручной: черновик не помечен готовым ' + JSON.stringify(draft));
        await sleep(300);
      });

      await section('ручной ввод: много ошибок, собранный кубик, готовый черновик', async () => {
        // Готовый черновик — понятный баннер, а не «Продолжаем».
        await open('/cube/manual');
        await wait('document.querySelector(".man-banner")');
        check(/ввели раньше/.test(await text('.man-banner')), 'ручной: баннер готового черновика ' + await text('.man-banner'));
        await open('/cube');
        await wait('document.querySelectorAll(".hub-opt").length === 4');
        check(!/Продолжить/.test(await text('.hub-opt[data-opt="manual"] .hub-sub')), 'хаб: готовый черновик показан как незаконченный');
        // Много ошибок — показываются три, остальные по кнопке.
        const messy = S.split('').map((c, i) => (i % 9 === 4 ? c : 'wyrogb'[(i * 7) % 6])).join('');
        await setStore('cubeDraft', { state: messy, face: 0, at: Date.now() });
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        await page.click('.man-foot .btn');
        await wait('document.querySelector(".ic-err")');
        const n0 = await count('.ic-err');
        const more = await count('[data-act="more-errors"]');
        notes.push(`ручной: беспорядок — видно ${n0} замечаний, кнопка «ещё»: ${more}`);
        if (more) {
          check(n0 === 3, 'ручной: до «Показать ещё» видно ' + n0);
          await page.click('[data-act="more-errors"]');
          check(await count('.ic-err') > 3 && !(await count('[data-act="more-errors"]')), 'ручной: «Показать ещё» не раскрыл список');
        }
        // Собранный кубик: не сохраняется, лист предлагает перемешать по формуле.
        await clearStore();
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor .ic-cell")');
        await page.click('.man-tool[aria-label="Ещё действия"]');
        await wait('document.querySelector(".sheet .list")');
        await sheetReady();
        await page.click('.sheet .list .list-item:nth-child(1)');
        await wait('!document.querySelector(".sheet-backdrop")');
        await page.click('.man-foot .btn');
        await wait('document.querySelector("[data-act=solved-scramble]")');
        check(/уже собран/.test(await text('.sheet .ic-sheet-title')), 'ручной: лист собранного кубика ' + await text('.sheet .ic-sheet-title'));
        check(await getStore('cube') === null, 'ручной: собранный кубик сохранён как «мой»');
        await sheetReady();
        await page.screenshot(shot('extra-manual-solved'));
        await page.click('[data-act="solved-scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        check(await page.eval('location.hash') === '#/cube', 'ручной → перемешивание: адрес ' + await page.eval('location.hash'));
        await page.eval('window.__tg.pressBack()');
        await wait('document.querySelector(".hub")');
      });

      await section('ручной ввод: открыт кубик, который показали последним', async () => {
        await clearStore();
        await setStore('cube', { state: S, at: Date.now() });
        await open('/cube');
        await page.click('[data-act="continue"]');
        await wait('document.querySelector(".sheet .ic-mode-btn")');
        await sheetReady();
        await page.eval(`document.querySelector('.sheet-backdrop').click()`);
        await wait('!document.querySelector(".sheet-backdrop")');
        await page.click('.hub-opt[data-opt="manual"]');
        await wait('document.querySelector(".man-editor .ic-cell")');
        check(/показали последним/.test(await text('.man-banner')), 'ручной: баннер кубика из сессии ' + await text('.man-banner'));
        check(await text('.man-progress b') === '54 из 54', 'ручной: кубик из сессии не открыт ' + await text('.man-progress b'));
      });

      // ───────────── 4. Сканер ─────────────
      await section('сканер: двойной тап затвора, «Начать заново» с вопросом', async () => {
        await clearStore();
        await open('/cube/scan');
        await wait('document.querySelector("[data-act=camera-on]")');
        await page.click('[data-act="camera-on"]');
        await wait('document.querySelector(".scn-shot") && document.querySelector("video").readyState >= 2', 12000);
        await wait('[...document.querySelectorAll(".scn-guide b")].filter((b) => b.dataset.color).length === 9', 6000);
        await dbl('.scn-shot', 60);
        await sleep(400);
        check(await text('.scn-steprow .h3') === 'Грань 2 из 6', 'сканер: двойной тап снял две грани: ' + await text('.scn-steprow .h3'));
        check(await count('.ic-chip-mark') === 1, 'сканер: отметок снятых граней ' + await count('.ic-chip-mark'));
        // «Начать заново» спрашивает: «нет» — ничего не теряем.
        await page.eval('window.__tg.confirmAnswer = false');
        const restart = await page.eval(`!!document.querySelector('[data-act="restart"]')`);
        if (restart) {
          await page.click('[data-act="restart"]');
          await sleep(200);
          check(await hapticCount('showConfirm') === 1, 'сканер: «Начать заново» без вопроса');
          check(await count('.ic-chip-mark') === 1, 'сканер: «нет» стёрло снятые грани');
          await page.eval('window.__tg.confirmAnswer = true');
          await page.click('[data-act="restart"]');
          await wait('document.querySelectorAll(".ic-chip-mark").length === 0');
        } else {
          notes.push('сканер: кнопки «Начать заново» на этапе съёмки нет — проверено на экране проверки');
        }
        await page.eval('window.__tg.confirmAnswer = true');
      });

      await section('сканер: похожая грань — предупреждение и пересъёмка', async () => {
        await clearStore();
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-panel input[type=file]")');
        await photoFace(S, 0, 1);
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 2 из 6' && document.querySelector('.scn-panel input[type=file]')`, 6000);
        check(!(await count('.scn-status.warn')), 'сканер: предупреждение после первой грани');
        // Тот же снимок ещё раз — «кубик не повернули».
        await photoFace(S, 0, 1);
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 3 из 6'`, 6000);
        const warn = await text('.scn-status.warn');
        check(/очень похожа на грань 1/.test(warn), 'сканер: нет предупреждения о похожей грани ' + warn);
        check(await hapticCount('haptic.notify', 'warning') > 0, 'сканер: нет вибрации предупреждения');
        await page.screenshot(shot('extra-scan-twin'));
        check(/нажмите «Переснять грань 2»/.test(warn), 'сканер: предупреждение не говорит, что нажать ' + warn);
        await page.click('.scn-panel [data-act="prev"]');
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 2 из 6'`);
        check(!(await count('.scn-status.warn')), 'сканер: предупреждение осталось после перехода');
        // Настоящая вторая грань — без предупреждения.
        await photoFace(S, 1, 2);
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 3 из 6'`, 6000);
        check(!(await count('.scn-status.warn')), 'сканер: ложное предупреждение для другой грани ' + await text('.scn-status'));
      });

      await section('сканер: проверка — одна клетка, центры, длинный список', async () => {
        // Распознавание всегда даёт по 9 клеток каждого цвета, поэтому «одна лишняя клетка»
        // появляется после правки: в листе грани поставим одной клетке не тот цвет.
        await photoCube(S);
        check(!(await page.eval(`document.querySelector('[data-act=confirm]').disabled`)), 'сканер: верный кубик не принят');
        const legend = await page.eval(`({ focus: !document.querySelector('.scn-legend span:first-child').hidden, err: !document.querySelector('.scn-legend span:last-child').hidden,
          marked: document.querySelectorAll('.scn-netbox .net-focus').length })`);
        check(legend.focus === legend.marked > 0 && !legend.err, 'сканер: легенда без отмеченных клеток ' + JSON.stringify(legend));
        await page.click('.scn-rev .ic-chip[data-step="0"]');
        await wait('document.querySelector(".scn-fs .ic-face")');
        const title = await text('.scn-fs .ic-sheet-title');
        check(title === 'Грань 1: зелёный центр', 'сканер: заголовок листа грани ' + title);
        await sheetReady();
        const fBase = FACES.indexOf('F') * 9;
        const wrongColour = S[fBase] === 'w' ? 'y' : 'w';
        await page.click('.scn-fs .ic-cell[data-k="0"]');
        await page.click(`.scn-fs .ic-pal-btn[data-color="${wrongColour}"]`);
        await page.click('.scn-fs [data-act="sheet-done"]');
        await wait('!document.querySelector(".sheet-backdrop") && document.querySelector(".scn-rev .ic-err")');
        const hl = await page.eval(`[...document.querySelectorAll('.scn-netbox .net-error')].map((b) => Number(b.dataset.i))`);
        check(hl.length === 1 && hl[0] === fBase, 'сканер: подсвечена не одна неверная клетка ' + hl.join(','));
        check(await count('.scn-rev [data-fix="sticker"]') === 1, 'сканер: нет кнопки исправить клетку');
        check(await page.eval(`document.querySelector('[data-act=confirm]').disabled`), 'сканер: «Всё верно» доступна при ошибке');
        await page.screenshot(shot('extra-scan-onefix'));
        await page.click('.scn-rev [data-fix="sticker"]');
        await wait('!document.querySelector("[data-act=confirm]").disabled');
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="${fBase}"]').dataset.c`) === S[fBase], 'сканер: клетка исправлена не тем цветом');
        // Лист грани: подсказка — по таблице съёмки, даже если центр поправили.
        await page.click('.scn-rev .ic-chip[data-step="1"]');
        await wait('document.querySelector(".scn-fs")');
        check(await text('.scn-fs .ic-sheet-title') === 'Грань 2: красный центр', 'сканер: заголовок листа грани 2 ' + await text('.scn-fs .ic-sheet-title'));
        await sheetReady();
        await page.click('.scn-fs [data-act="sheet-done"]');
        await wait('!document.querySelector(".sheet-backdrop")');
        // Правка в редакторе граней видна на проверке после «Назад».
        await page.click('[data-act="edit-manual"]');
        await wait('location.hash === "#/cube/manual" && document.querySelector(".man-editor .ic-cell")');
        check(/Распознанный кубик/.test(await text('.man-banner')), 'сканер → редактор: баннер ' + await text('.man-banner'));
        const editColour = S[fBase + 2] === 'b' ? 'g' : 'b';
        await page.click(`.ic-pal-btn[data-color="${editColour}"]`);
        await page.click('.man-editor .ic-cell[data-k="2"]');
        await page.eval('window.__tg.pressBack()');
        await wait('location.hash === "#/cube/scan?mode=photo" && document.querySelector(".scn-rev .net")', 8000);
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="${fBase + 2}"]').dataset.c`) === editColour,
          'сканер: правка из редактора граней потерялась на проверке');

        // Красный и оранжевый перепутаны во всём кубике: подсказка поменять их одним касанием.
        const swapped = S.split('').map((c) => (c === 'r' ? 'o' : c === 'o' ? 'r' : c)).join('');
        const valid = await page.eval(`(async () => (await import('/js/cube/validate.js')).validateState(${JSON.stringify(swapped)}).ok)()`);
        await photoCube(swapped);
        const centresNote = await text('.scn-centres');
        notes.push(`сканер: перепутаны красный и оранжевый (кубик ${valid ? 'сходится' : 'не сходится'}): ${centresNote.slice(0, 90)}…`);
        check(/Центры не как на обычном кубике/.test(centresNote), 'сканер: нет подсказки про центры ' + centresNote);
        await page.screenshot(shot('extra-scan-centres'));
        if (valid) {
          check(await count('.scn-rev [data-fix="swap"]') === 1, 'сканер: нет кнопки поменять цвета');
          await page.click('.scn-rev [data-fix="swap"]');
          await wait('!document.querySelector(".scn-centres")');
        } else {
          check(await count('.scn-centres [data-act="retake-face"]') >= 1, 'сканер: нет кнопок переснять грани');
        }
        check(await page.eval(`document.querySelector('.scn-legend').hidden`), 'сканер: пустая легенда занимает место');

        // Цвета распознаны плохо: подсказка что делать, три замечания и «Показать ещё».
        const messy = S.split('').map((c, i) => (i % 9 === 4 ? c : 'wyrogb'[(i * 5 + 1) % 6])).join('');
        await photoCube(messy);
        await wait('document.querySelector(".scn-rev .ic-err")');
        const n = await count('.scn-rev .ic-err');
        const status = await text('.scn-rev .callout');
        notes.push(`сканер: беспорядок — видно ${n} замечаний; ${status.slice(0, 70)}…`);
        if (await count('.scn-rev [data-act="more-errors"]')) {
          check(n === 3, 'сканер: до «Показать ещё» видно ' + n);
          check(/переснять|редакторе/.test(status), 'сканер: нет совета при многих ошибках ' + status);
        }
        await touchTargets('сканер: проверка', '.scn-rev');
        await noOverflow('сканер: проверка');
        await page.screenshot(shot('extra-scan-messy'));
      });

      await section('обычный браузер: перемешивание и своя кнопка «Назад»', async () => {
        await page.interceptTelegram('');
        await clearStore();
        await open('/cube', { width: 320, height: 640 });
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        check(await page.eval(`!document.getElementById('topbar-back').hidden`), 'браузер: нет своей кнопки «Назад» при перемешивании');
        await noOverflow('браузер 320: перемешивание');
        await page.screenshot(shot('extra-scramble-320-browser'));
        await page.click('#topbar-back');
        await wait('document.querySelector(".hub")');
        check(await page.eval(`document.getElementById('topbar-back').hidden`), 'браузер: кнопка «Назад» осталась на хабе');
        await page.interceptTelegram(tgLight);
      });
    });
  } finally {
    server.close();
  }

  for (const n of notes) console.log(n);
  console.log(`\nПроверок: ${checks}, ошибок: ${failures.length}`);
  if (failures.length) {
    console.error('\nОШИБКИ:\n- ' + failures.join('\n- '));
    process.exit(1);
  }
  console.log('Экраны ввода кубика (дополнительно): всё в порядке.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
