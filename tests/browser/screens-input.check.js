// Проверка экранов «Мой кубик» (/cube), сканирования (/cube/scan, ?mode=photo) и ручного ввода
// (/cube/manual) в настоящем headless Chrome — офлайн, без зависимостей.
//   node tests/browser/screens-input.check.js
// Порт 8803. Telegram имитируется (scripts/fake-telegram.js), камера — поддельная
// (--use-fake-device-for-media-stream). Скриншоты — в .tmp/screens-input-*.png.
// Код выхода 1 при любой ошибке.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8803;
const BASE = `http://127.0.0.1:${PORT}/index.html`;

const failures = [];
const notes = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) failures.push(msg);
}
const shot = (name) => path.join(TMP, `screens-input-${name}.png`);

// Известный перемешанный кубик для ввода вручную и по фото.
const SCRAMBLE = "R U F' L2 D B' R2 U' F L' D2 B U2 R' F2 D' L";

async function main() {
  mkdirSync(TMP, { recursive: true });
  const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      const tgLight = fakeTelegramScript({ colorScheme: 'light', confirm: true });
      const tgDark = fakeTelegramScript({ colorScheme: 'dark', confirm: true });
      await page.interceptTelegram(tgLight);

      const open = async (route, { width = 390, height = 844 } = {}) => {
        // Новый адрес (?t=…) — полная перезагрузка: иначе смена одного #хеша не перезапускает приложение.
        await page.open(`${BASE}?t=${Date.now()}#${route}`, { width, height, mobile: true });
        await page.waitFor('document.querySelector("#screen") && !document.querySelector(".boot")', 10000);
      };
      const hash = () => page.eval('location.hash');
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
        // Экран /solve может ещё не существовать: ошибка его загрузки допустима только для него.
        const real = errs.filter((x) => !/screens\/solve\.js/.test(x));
        if (real.length) failures.push(`${name}: ошибки в странице: ${real.join(' | ').slice(0, 600)}`);
        notes.push(`${failures.length === before ? 'OK ' : 'FAIL'} ${name}`);
      };
      const known = () => page.eval(`(async () => {
        const m = await import('/js/cube/model.js');
        return m.applyMoves(m.SOLVED, ${JSON.stringify(SCRAMBLE)});
      })()`);
      const savedCube = () => page.eval(`(() => { try { return JSON.parse(localStorage.getItem('cubecoach.cube')).v.state; } catch { return null; } })()`);
      const hapticCount = (name, kind) => page.eval(`window.__tg.calls.filter((c) => c[0] === ${JSON.stringify(name)}${kind ? ` && c[1] === ${JSON.stringify(kind)}` : ''}).length`);
      const noOverflow = async (label) => {
        const r = await page.eval(`({ sw: document.documentElement.scrollWidth, iw: innerWidth })`);
        check(r.sw <= r.iw + 1, `${label}: горизонтальная прокрутка ${r.sw} > ${r.iw}`);
      };
      // Все видимые кнопки экрана (не наклейки развёртки и не фишки ходов) — не меньше 44×44.
      const touchTargets = async (label, scope = '#screen') => {
        const small = await page.eval(`(() => {
          const out = [];
          const els = document.querySelectorAll(${JSON.stringify(scope)} + ' button, ' + ${JSON.stringify(scope)} + ' label.btn, .sheet button');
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
      const clearStore = () => page.eval(`(() => { localStorage.clear(); return true; })()`);
      // Только что открытый лист первые 350 мс не принимает касаний (защита от двойного тапа).
      const sheetReady = () => sleep(420);
      // Затвор камеры после снимка ~0,7 с не срабатывает (двойной тап не снимает две грани).
      const shotReady = () => sleep(760);

      // ───────────────────────── 1. Хаб /cube ─────────────────────────
      await section('хаб: варианты, памятка, переходы', async () => {
        await open('/cube');
        await clearStore();
        await open('/cube');
        await wait('document.querySelectorAll(".hub-opt").length === 4');
        const info = await page.eval(`({
          opts: [...document.querySelectorAll('.hub-opt')].map((b) => b.dataset.opt),
          titles: [...document.querySelectorAll('.hub-title')].map((t) => t.textContent),
          last: !!document.querySelector('.hub-last'),
          title: document.getElementById('topbar-title').textContent,
          style: document.querySelectorAll('#scr-input').length,
        })`);
        check(info.opts.join(',') === 'scan,photo,manual,scramble', 'хаб: порядок вариантов ' + info.opts);
        check(info.titles[3] === 'Кубик собран — перемешать по формуле', 'хаб: заголовок скрамбла ' + info.titles[3]);
        check(!info.last, 'хаб: карточка «Последний кубик» без сохранённого кубика');
        check(info.title === 'Мой кубик', 'хаб: заголовок ' + info.title);
        check(info.style === 1, 'хаб: стиль scr-input вставлен не один раз');
        await page.screenshot(shot('hub-390'));
        await touchTargets('хаб');
        await noOverflow('хаб 390');

        await page.click('[data-act="hold"]');
        await wait('document.querySelectorAll(".sheet .ic-trow").length === 6');
        const rows = await page.eval(`[...document.querySelectorAll('.sheet .ic-trow')].map((r) => r.textContent)`);
        check(/К себе —зелёный/.test(rows[0].replace(/\s+/g, '')) || rows[0].includes('зелёный'), 'памятка: первая строка ' + rows[0]);
        check(rows[4].includes('синий') && rows[5].includes('зелёный'), 'памятка: верх/низ ' + rows[4] + ' / ' + rows[5]);
        await sleep(450); // дождаться конца анимации листа
        await page.screenshot(shot('hub-hold-sheet'));
        await page.click('.sheet .btn-primary');
        await wait('!document.querySelector(".sheet-backdrop")');
        // Тот же лист из шапки, закрытие по Escape.
        await page.click('#topbar-actions .icon-btn');
        await wait('document.querySelector(".sheet .ic-table")');
        await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
        await wait('!document.querySelector(".sheet-backdrop")');

        for (const [opt, expect] of [['scan', '#/cube/scan'], ['photo', '#/cube/scan?mode=photo'], ['manual', '#/cube/manual']]) {
          await page.click(`.hub-opt[data-opt="${opt}"]`);
          await wait(`location.hash === ${JSON.stringify(expect)}`);
          await wait('window.__tg.backButton.visible');
          await page.eval('window.__tg.pressBack()');
          await wait('location.hash === "#/cube" && document.querySelectorAll(".hub-opt").length === 4');
        }
        check(await hapticCount('haptic.impact', 'light') > 0, 'хаб: нет вибрации при выборе');
      });

      await section('хаб: перемешать по формуле → выбор режима → /solve', async () => {
        await open('/cube');
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr") && document.querySelector(".scr-cube .c3d")');
        await sleep(420); // первые 400 мс кнопки перемешивания не срабатывают (защита от двойного тапа)
        const first = await page.eval(`({
          count: document.querySelector('.scr-count').textContent,
          big: document.querySelector('.scr-move .big-move').textContent,
          title: document.querySelector('.scr-move-title').textContent,
          desc: document.querySelector('.scr-move-desc').textContent,
          chips: [...document.querySelectorAll('.scr-strip .move')].map((m) => m.textContent),
          back: document.querySelector('.scr-actions .btn-secondary').disabled,
          did: document.querySelector('[data-act="did"]').textContent,
          hold: document.querySelector('.scr-hold').textContent,
          header: document.getElementById('topbar-title').textContent,
        })`);
        check(first.count === 'Ход 1 из 20', 'скрамбл: счётчик ' + first.count);
        check(first.chips.length === 20 && first.big === first.chips[0], 'скрамбл: формула ' + first.chips.join(' '));
        check(first.title.length > 2 && first.desc.length > 5, 'скрамбл: описание хода словами');
        check(first.back === true, 'скрамбл: «Назад» доступна на первом ходе');
        check(first.did === 'Готово ✓', 'скрамбл: кнопка ' + first.did);
        check(/белый/i.test(first.hold) && /зелёный/i.test(first.hold), 'скрамбл: подсказка как держать');
        check(first.header === 'Перемешиваем', 'скрамбл: заголовок ' + first.header);
        await page.screenshot(shot('scramble-390'));
        await touchTargets('скрамбл');

        const done = () => page.eval(`document.querySelectorAll('.scr-strip .move.done').length`);
        for (let i = 1; i <= 3; i++) {
          await page.click('[data-act="did"]');
          await wait(`document.querySelectorAll('.scr-strip .move.done').length === ${i}`, 4000);
        }
        check(await page.eval(`document.querySelector('.scr-count').textContent`) === 'Ход 4 из 20', 'скрамбл: после трёх ходов');
        await page.click('.scr-actions .btn-secondary');
        await wait(`document.querySelectorAll('.scr-strip .move.done').length === 2`, 4000);
        check(await done() === 2, 'скрамбл: «Назад» не отменил ход');
        // Новая формула после ходов — только «Начать заново» с вопросом (кубик в руках уже не собран).
        check((await page.eval(`document.querySelector('[data-act="new-scramble"]').textContent`)).includes('Начать заново'), 'скрамбл: после ходов кнопка не «Начать заново»');
        for (let i = 1; i >= 0; i--) {
          await page.click('.scr-actions .btn-secondary');
          await wait(`document.querySelectorAll('.scr-strip .move.done').length === ${i}`, 4000);
        }
        await page.click('[data-act="new-scramble"]');
        await wait(`document.querySelector('.scr-count').textContent === 'Ход 1 из 20'`);
        // Дальше быстро: без анимации (prefers-reduced-motion).
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        for (let i = 1; i <= 20; i++) {
          await page.click('[data-act="did"]');
          await wait(`document.querySelectorAll('.scr-strip .move.done').length === ${i}`, 4000);
        }
        const end = await page.eval(`({
          count: document.querySelector('.scr-count').textContent,
          did: document.querySelector('[data-act="did"]').textContent,
          moves: [...document.querySelectorAll('.scr-strip .move')].map((m) => m.textContent),
        })`);
        check(end.count === 'Все 20 ходов сделаны' && end.did.includes('Перемешал!'), 'скрамбл: финал ' + JSON.stringify(end));
        await page.screenshot(shot('scramble-done'));
        await page.click('[data-act="did"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        const expected = await page.eval(`(async () => {
          const m = await import('/js/cube/model.js');
          return m.applyMoves(m.SOLVED, ${JSON.stringify(end.moves)});
        })()`);
        check(await savedCube() === expected, 'скрамбл: saveCube не сохранил перемешанный кубик');
        check(await hapticCount('haptic.notify', 'success') > 0, 'скрамбл: нет вибрации успеха');
        await sleep(450); // дождаться конца анимации листа
        await page.screenshot(shot('mode-sheet'));
        await page.click('.ic-mode-btn[data-mode="learn"]');
        await wait('location.hash === "#/solve?mode=learn"');
        check(!(await page.eval('!!document.querySelector(".sheet-backdrop")')), 'режим: лист не закрылся после выбора');
        await sleep(400);
        await page.send('Emulation.setEmulatedMedia', { features: [] });
        await page.eval('window.__tg.pressBack()');
        // Сборка начата (ход 1): вместо «Последний кубик» — «Начатая сборка» с «Продолжить сборку».
        await wait('location.hash === "#/cube" && document.querySelector(".hub-resume")');
        const last = await page.eval(`({ net: document.querySelectorAll('.hub-resume .net-sticker').length, text: document.querySelector('.hub-resume').textContent })`);
        check(last.net === 54 && /Начатая сборка/.test(last.text) && /ход 1 из \d+/.test(last.text) && /Продолжить сборку/.test(last.text),
          'хаб: карточка начатой сборки ' + JSON.stringify(last));
        await page.screenshot(shot('hub-last'));
        // Ни одного хода не сделано — «Собрать по-другому» без вопроса сразу предлагает режим.
        await page.click('[data-act="restart-solve"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        await sheetReady();
        await page.click('.ic-mode-btn[data-mode="fast"]');
        await wait('location.hash === "#/solve?mode=fast"');
        await page.eval('window.__tg.pressBack()');
        await wait('location.hash === "#/cube"');
        // Закрыть скрамбл крестиком в шапке.
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr")');
        await page.click('#topbar-actions [aria-label="Закрыть перемешивание"]');
        await wait('document.querySelectorAll(".hub-opt").length === 4 && !document.querySelector(".scr .c3d")');
      });

      // ───────────────────────── 2. Ручной ввод ─────────────────────────
      await section('ручной ввод: известный кубик кликами, ошибки, успех', async () => {
        await clearStore();
        await open('/cube/manual');
        await wait('document.querySelectorAll(".man-editor .ic-cell").length === 9');
        const start = await page.eval(`({
          chips: document.querySelectorAll('.ic-chips .ic-chip').length,
          labels: [...document.querySelectorAll('.ic-chip-label')].map((x) => x.textContent),
          cells: [...document.querySelectorAll('.man-editor .ic-cell')].map((c) => c.dataset.c).join(''),
          counts: [...document.querySelectorAll('.ic-pal .ic-count')].map((c) => c.textContent),
          letters: [...document.querySelectorAll('.ic-pal .ic-swatch')].map((c) => c.textContent).join(''),
          hold: document.querySelector('.man-facecard').textContent,
          check: document.querySelector('.man-foot .btn').textContent,
          progress: document.querySelector('.man-progress b').textContent,
        })`);
        check(start.chips === 6 && start.labels.join(',') === 'Перед,Справа,Сзади,Слева,Верх,Низ', 'ручной: чипы ' + start.labels);
        check(start.cells === '....g....', 'ручной: пустая грань ' + start.cells);
        check(start.counts.every((c) => c === '1/9'), 'ручной: счётчики ' + start.counts);
        check(start.letters === 'БЖКОЗС', 'ручной: буквы палитры ' + start.letters);
        check(start.hold.includes('К себе') && start.hold.includes('зелёный центр') && start.hold.includes('белый'), 'ручной: подсказка как держать ' + start.hold);
        check(start.progress === '6 из 54', 'ручной: прогресс ' + start.progress);
        await page.screenshot(shot('manual-390'));
        await touchTargets('ручной ввод');
        await noOverflow('ручной 390');

        // Центр не меняется.
        await page.click('.man-editor .ic-cell[data-k="4"]');
        check((await page.eval(`(document.querySelector('.toast') || {}).textContent || ''`)).includes('Центр не меняется'), 'ручной: нет подсказки про центр');

        // Повторное нажатие тем же цветом ничего не стирает (двойной тап безопасен), «Отменить» возвращает.
        await page.click('.ic-pal-btn[data-color="r"]');
        await page.click('.man-editor .ic-cell[data-k="0"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) === 'r', 'ручной: клетка не закрасилась');
        check(await page.eval(`document.querySelector('.ic-pal-btn[data-color="r"] .ic-count').textContent`) === '2/9', 'ручной: счётчик красного');
        await page.click('.man-editor .ic-cell[data-k="0"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) === 'r', 'ручной: повторное нажатие стёрло цвет');
        await page.click('.man-tool[aria-label="Отменить последнее действие"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) === '.', 'ручной: «Отменить» не убрал цвет');
        await page.click('.man-editor .ic-cell[data-k="0"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) === 'r', 'ручной: клетка не закрасилась снова');
        await page.click('.man-tool[aria-label="Стереть эту грань"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="0"]').dataset.c`) === '.', 'ручной: «Стереть грань»');

        // Проверка с незакрашенными клетками.
        await page.click('.man-foot .btn');
        const remain = await page.eval(`(document.querySelector('.man-msg .callout.warn') || {}).textContent || ''`);
        check(/Осталось закрасить 48 клеток/.test(remain), 'ручной: сообщение про незакрашенные ' + remain);

        // Ввести весь известный кубик кликами (палитра + клетки).
        const S = await known();
        const steps = await page.eval(`(async () => (await import('/js/screens/_input-common.js')).FACE_STEPS.map((s) => s.face))()`);
        const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
        let selected = null;
        for (let k = 0; k < 6; k++) {
          const cur = await page.eval(`document.querySelector('.ic-chip[aria-current="true"]').dataset.step`);
          if (Number(cur) !== k) await page.click(`.ic-chip[data-step="${k}"]`);
          const base = FACES.indexOf(steps[k]) * 9;
          for (let j = 0; j < 9; j++) {
            if (j === 4) continue;
            const c = S[base + j];
            if (c !== selected) {
              await page.click(`.ic-pal-btn[data-color="${c}"]`);
              selected = c;
            }
            await page.click(`.man-editor .ic-cell[data-k="${j}"]`);
          }
          if (k === 0) {
            // Грань закрашена — сама переходим к следующей, и можно вернуться.
            await wait(`document.querySelector('.ic-chip[aria-current="true"]').dataset.step === '1'`, 3000);
            check(await page.eval(`!!document.querySelector('.man-notice [data-act="return"]')`), 'ручной: нет «Вернуться» после перехода');
            await page.screenshot(shot('manual-advance'));
            await page.click('.man-notice [data-act="return"]');
            await wait(`document.querySelector('.ic-chip[aria-current="true"]').dataset.step === '0'`, 3000);
          }
        }
        await sleep(600);
        const entered = await page.eval(`JSON.parse(localStorage.getItem('cubecoach.cubeDraft')).v.state`);
        check(entered === S, 'ручной: введённый кубик не совпал с известным\n' + entered + '\n' + S);
        const counts = await page.eval(`[...document.querySelectorAll('.ic-pal .ic-count')].map((c) => c.textContent)`);
        check(counts.every((c) => c === '9/9'), 'ручной: счётчики после ввода ' + counts);
        check(await page.eval(`document.querySelector('.man-progress b').textContent`) === '54 из 54', 'ручной: прогресс 54');

        // Черновик переживает перезагрузку.
        await open('/cube/manual');
        await wait('document.querySelector(".man-banner")');
        const draft = await page.eval(`({ banner: document.querySelector('.man-banner').textContent,
          cells: [...document.querySelectorAll('.man-editor .ic-cell')].map((c) => c.dataset.c).join('') })`);
        check(/закрашено 54 из 54/.test(draft.banner), 'ручной: баннер черновика ' + draft.banner);

        // Нарочно неверная наклейка → понятная ошибка, «Показать».
        const step0Base = FACES.indexOf(steps[0]) * 9;
        const wrong = S[step0Base + 0] === 'w' ? 'y' : 'w';
        await page.click('.ic-chip[data-step="0"]');
        await page.click(`.ic-pal-btn[data-color="${wrong}"]`);
        await page.click('.man-editor .ic-cell[data-k="0"]');
        await page.click('.man-foot .btn');
        await wait('document.querySelector(".man-msg .ic-errors")');
        const errs = await page.eval(`({ items: [...document.querySelectorAll('.man-msg .ic-err')].map((e) => e.dataset.code + ': ' + e.querySelector('.ic-err-text').textContent),
          show: document.querySelectorAll('.man-msg [data-show]').length })`);
        check(errs.items.length >= 1 && errs.items.every((t) => t.length > 30), 'ручной: ошибки ' + errs.items.join(' | '));
        notes.push('ручной ввод, ошибка: ' + errs.items.join(' | '));
        check(errs.show >= 1, 'ручной: нет кнопки «Показать»');
        check(await hapticCount('haptic.notify', 'error') > 0, 'ручной: нет вибрации ошибки');
        await page.click('.ic-chip[data-step="3"]');
        await page.click('.man-msg [data-show]');
        await sleep(150);
        const shown = await page.eval(`({ step: document.querySelector('.ic-chip[aria-current="true"]').dataset.step,
          err: [...document.querySelectorAll('.man-editor .ic-cell.err')].map((c) => c.dataset.k),
          netErr: document.querySelectorAll('.man-net .net-error').length })`);
        check(shown.err.length > 0 && shown.netErr > 0, 'ручной: «Показать» не подсветил клетки ' + JSON.stringify(shown));
        await page.screenshot(shot('manual-errors'));
        // Исправить → список ошибок помечен «устаревшим», затем успех.
        await page.click('.ic-chip[data-step="0"]');
        await page.click(`.ic-pal-btn[data-color="${S[step0Base]}"]`);
        await page.click('.man-editor .ic-cell[data-k="0"]');
        check(await page.eval(`!!document.querySelector('.man-msg .ic-errors.stale')`), 'ручной: ошибки не помечены после правки');
        await page.click('.man-foot .btn');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check(await savedCube() === S, 'ручной: saveCube');
        await sleep(450); // дождаться конца анимации листа
        await page.screenshot(shot('manual-success'));
        await page.click('.ic-mode-btn[data-mode="learn"]');
        await wait('location.hash === "#/solve?mode=learn"');
        await sleep(300);
      });

      await section('ручной ввод: «Ещё», повёрнутая грань, развёртка', async () => {
        const S = await known();
        // Грань R введена повёрнутой на четверть.
        const rotated = await page.eval(`(async () => {
          const c = await import('/js/screens/_input-common.js');
          return c.rotateFace(${JSON.stringify(S)}, 'R', 1);
        })()`);
        await page.eval(`localStorage.setItem('cubecoach.cubeDraft', JSON.stringify({ v: { state: ${JSON.stringify(rotated)}, face: 1 }, t: Date.now() }))`);
        await open('/cube/manual');
        await wait('document.querySelectorAll(".man-editor .ic-cell").length === 9');
        await page.click('.man-foot .btn');
        await wait('document.querySelector(".man-msg .ic-err")');
        const rot = await page.eval(`({ code: document.querySelector('.man-msg .ic-err').dataset.code,
          fix: (document.querySelector('.man-msg [data-fix]') || {}).textContent || '' })`);
        check(rot.code === 'face-rotated' && rot.fix.includes('Повернуть грань'), 'ручной: повёрнутая грань ' + JSON.stringify(rot));
        await page.screenshot(shot('manual-rotated'));
        await page.click('.man-msg [data-fix]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check(await savedCube() === S, 'ручной: после поворота грани кубик не совпал');
        await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
        await wait('!document.querySelector(".sheet-backdrop")');
        // Отмена поворота возвращает повёрнутую грань.
        await page.click('.man-tool[aria-label="Отменить последнее действие"]');
        check(await page.eval(`JSON.parse(localStorage.getItem('cubecoach.cubeDraft')).v.state`) === rotated, 'ручной: отмена поворота');

        // «Ещё»: заполнить как собранный, очистить всё, отключить переход.
        await page.click('.man-tool[aria-label="Ещё действия"]');
        await wait('document.querySelector(".sheet .list")');
        await sleep(450); // дождаться конца анимации листа
        await page.screenshot(shot('manual-more'));
        await touchTargets('лист «Ещё»', '.sheet');
        await page.click('.sheet .list-item');
        await wait('!document.querySelector(".sheet-backdrop")');
        const solved = await page.eval(`(async () => (await import('/js/cube/model.js')).SOLVED)()`);
        check(await page.eval(`JSON.parse(localStorage.getItem('cubecoach.cubeDraft')).v.state`) === solved, 'ручной: «Заполнить как собранный»');
        await page.click('.man-tool[aria-label="Ещё действия"]');
        await wait('document.querySelector(".sheet .list")');
        await sheetReady();
        await page.click('.sheet .list .list-item:nth-child(2)');
        await wait('!document.querySelector(".sheet-backdrop")');
        check(await page.eval(`document.querySelector('.man-progress b').textContent`) === '6 из 54', 'ручной: «Очистить весь кубик»');
        await page.click('.man-tool[aria-label="Отменить последнее действие"]');
        check(await page.eval(`document.querySelector('.man-progress b').textContent`) === '54 из 54', 'ручной: отмена очистки');
        await page.click('.man-tool[aria-label="Ещё действия"]');
        await wait('document.querySelector(".sheet input[role=switch]")');
        await sheetReady();
        await page.click('.sheet .switch');
        check(await page.eval(`JSON.parse(localStorage.getItem('cubecoach.cubeInputPrefs')).v.autoNext`) === false, 'ручной: переключатель перехода');
        await page.eval(`document.querySelector('.sheet-backdrop').click()`);
        await wait('!document.querySelector(".sheet-backdrop")');
        // Без автоперехода закрашенная грань остаётся на месте.
        await page.click('.man-tool[aria-label="Стереть эту грань"]');
        const cur = await page.eval(`document.querySelector('.ic-chip[aria-current="true"]').dataset.step`);
        for (const k of [0, 1, 2, 3, 5, 6, 7, 8]) await page.click(`.man-editor .ic-cell[data-k="${k}"]`);
        await sleep(700);
        check(await page.eval(`document.querySelector('.ic-chip[aria-current="true"]').dataset.step`) === cur, 'ручной: переход при выключенной настройке');
        // Нажатие на развёртку переключает грань.
        await page.click('.man-net .net-face-D .net-sticker');
        check(await page.eval(`document.querySelector('.ic-chip[aria-current="true"]').dataset.step`) === '5', 'ручной: тап по развёртке не открыл низ');
        check(await page.eval(`document.querySelector('.man-net .net-face-D').classList.contains('man-cur')`), 'ручной: текущая грань не выделена на развёртке');
      });

      // ───────────────────────── 3. Камера ─────────────────────────
      await section('сканер: камера — 6 граней, переснять, проверка, исправление', async () => {
        await clearStore();
        await open('/cube/scan');
        await wait('document.querySelector("[data-act=camera-on]")');
        const intro = await page.eval(`({ text: document.querySelector('.scn-card').textContent, video: !!(document.querySelector('video') && document.querySelector('video').srcObject),
          dots: document.querySelectorAll('.ic-chips .ic-chip').length, hold: document.querySelector('.scn-hint').textContent })`);
        check(!intro.video, 'сканер: камера включилась без нажатия');
        check(/никуда не отправляются/.test(intro.text), 'сканер: нет объяснения, зачем камера');
        check(intro.dots === 6 && /В камеру/.test(intro.hold) && /зелёный центр/.test(intro.hold), 'сканер: шаги/подсказка ' + intro.hold);
        await page.screenshot(shot('scan-intro'));
        await touchTargets('сканер: вступление');
        await page.eval(`(() => {
          window.__streams = [];
          const md = navigator.mediaDevices;
          const orig = md.getUserMedia.bind(md);
          md.getUserMedia = async (c) => { const s = await orig(c); window.__streams.push(s); return s; };
        })()`);
        await page.click('[data-act="camera-on"]');
        await wait('document.querySelector(".scn-shot") && document.querySelector("video").readyState >= 2', 12000);
        await wait('[...document.querySelectorAll(".scn-guide b")].filter((b) => b.dataset.color).length === 9', 6000);
        await page.screenshot(shot('scan-live'));
        await touchTargets('сканер: съёмка');
        await page.click('.scn-shot');
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 2 из 6'`);
        check(await hapticCount('haptic.impact', 'medium') > 0, 'сканер: нет вибрации при съёмке');
        check(/Грань 1 снята/.test(await page.eval(`document.querySelector('.scn-status').textContent`)), 'сканер: нет подтверждения съёмки');
        check(await page.eval(`document.querySelectorAll('.ic-chip-mark').length`) === 1, 'сканер: отметка снятой грани');
        // Переснять предыдущую.
        await page.click('.scn-controls [data-act="prev"]');
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 1 из 6'`);
        await shotReady();
        await page.click('.scn-shot');
        await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань 2 из 6'`);
        const holds = [];
        for (let k = 2; k <= 6; k++) {
          holds.push(await page.eval(`document.querySelector('.scn-hint').textContent`));
          await shotReady();
          await page.click('.scn-shot');
          if (k < 6) await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань ${k + 1} из 6'`);
        }
        check(/красный центр/.test(holds[0]) && /влево/.test(holds[0]), 'сканер: подсказка грани 2 ' + holds[0]);
        check(/белый центр/.test(holds[3]) && /синий/.test(holds[3]), 'сканер: подсказка грани 5 ' + holds[3]);
        check(/жёлтый центр/.test(holds[4]) && /зелёный/.test(holds[4]), 'сканер: подсказка грани 6 ' + holds[4]);
        await wait('document.querySelector(".scn-rev .net")', 10000);
        const rev = await page.eval(`({
          stickers: document.querySelectorAll('.scn-rev .net-sticker').length,
          status: document.querySelector('.scn-rev .callout').textContent,
          ended: window.__streams.length > 0 && window.__streams.every((s) => s.getTracks().every((t) => t.readyState === 'ended')),
          go: document.querySelector('[data-act=confirm]').disabled,
        })`);
        check(rev.stickers === 54, 'сканер: развёртка ' + rev.stickers);
        check(rev.ended, 'сканер: камера не выключилась на проверке');
        notes.push('камера (тестовая картинка): ' + rev.status);
        await page.screenshot(shot('scan-review-camera'));

        // Исправить клетку тапом: лист грани с палитрой.
        await page.click('.scn-netbox .net-face-F .net-sticker[data-i="18"]');
        await wait('document.querySelector(".scn-fs .ic-face")');
        await sheetReady();
        check(await page.eval(`document.querySelector('.scn-fs .ic-cell.sel').dataset.k`) === '0', 'сканер: в листе не выбрана нажатая клетка');
        const pick = (await page.eval(`document.querySelector('.scn-fs .ic-cell.sel').dataset.c`)) === 'o' ? 'b' : 'o';
        await page.click(`.scn-fs .ic-pal-btn[data-color="${pick}"]`);
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="18"]').dataset.c`) === pick, 'сканер: цвет из палитры не применился');
        await sleep(450); // дождаться конца анимации листа
        await page.screenshot(shot('scan-face-sheet'));
        await touchTargets('сканер: лист грани', '.sheet');
        await page.click('.scn-fs [data-act="sheet-done"]');
        await wait('!document.querySelector(".sheet-backdrop")');

        // Переснять одну грань из листа, затем вернуться к проверке без изменений.
        await page.click('.scn-rev .ic-chip[data-step="2"]');
        await wait('document.querySelector(".scn-fs")');
        await sheetReady();
        await page.click('.scn-fs [data-act="retake-face"]');
        await wait(`document.querySelector('.scn-steprow .h3') && document.querySelector('.scn-steprow .h3').textContent === 'Переснимаем грань 3' && document.querySelector('.scn-shot')`, 12000);
        await page.click('[data-act="cancel-retake"]');
        await wait('document.querySelector(".scn-rev .net")');
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="18"]').dataset.c`) === pick, 'сканер: отмена пересъёмки потеряла правку');
        await page.click('.scn-rev .ic-chip[data-step="3"]');
        await wait('document.querySelector(".scn-fs")');
        await sheetReady();
        await page.click('.scn-fs [data-act="retake-face"]');
        await wait('document.querySelector(".scn-shot") && document.querySelector("video").readyState >= 2', 12000);
        await page.click('.scn-shot');
        await wait('document.querySelector(".scn-rev .net")', 10000);
        check(await page.eval(`document.querySelector('.scn-netbox .net-sticker[data-i="18"]').dataset.c`) === pick, 'сканер: пересъёмка другой грани потеряла правку');

        // Довести до верного кубика через лист грани: известный кубик, грань «Справа» повёрнута.
        const S = await known();
        const target = await page.eval(`(async () => (await import('/js/screens/_input-common.js')).rotateFace(${JSON.stringify(S)}, 'R', 3))()`);
        const steps = ['F', 'R', 'B', 'L', 'U', 'D'];
        const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
        for (let k = 0; k < 6; k++) {
          await page.click(`.scn-rev .ic-chip[data-step="${k}"]`);
          await wait('document.querySelector(".scn-fs .ic-face")');
          await sheetReady();
          const base = FACES.indexOf(steps[k]) * 9;
          for (let j = 0; j < 9; j++) {
            const now = await page.eval(`document.querySelector('.scn-fs .ic-cell[data-k="${j}"]').dataset.c`);
            if (now === target[base + j]) continue;
            await page.click(`.scn-fs .ic-cell[data-k="${j}"]`);
            await page.click(`.scn-fs .ic-pal-btn[data-color="${target[base + j]}"]`);
          }
          await page.click('.scn-fs [data-act="sheet-done"]');
          await wait('!document.querySelector(".sheet-backdrop")');
        }
        const netState = await page.eval(`[...document.querySelectorAll('.scn-netbox .net-sticker')].sort((a, b) => a.dataset.i - b.dataset.i).map((b) => b.dataset.c).join('')`);
        check(netState === target, 'сканер: исправления через лист не дали нужный кубик');
        await wait('document.querySelector(".scn-rev .ic-err")');
        const rerr = await page.eval(`({ code: document.querySelector('.scn-rev .ic-err').dataset.code,
          fix: !!document.querySelector('.scn-rev [data-fix="rotate"]'), retake: !!document.querySelector('.scn-rev .ic-err [data-act="retake-face"]'),
          go: document.querySelector('[data-act=confirm]').disabled, warn: document.querySelectorAll('.scn-rev .ic-chip-mark.warn').length })`);
        check(rerr.code === 'face-rotated' && rerr.fix && rerr.retake && rerr.go && rerr.warn === 1, 'сканер: повёрнутая грань ' + JSON.stringify(rerr));
        await page.screenshot(shot('scan-review-rotated'));
        await page.click('.scn-rev [data-fix="rotate"]');
        await wait('!document.querySelector("[data-act=confirm]").disabled');
        await page.click('[data-act="confirm"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check(await savedCube() === S, 'сканер: сохранённый кубик после исправлений');
        await sheetReady();
        await page.click('.ic-mode-btn[data-mode="fast"]');
        await wait('location.hash === "#/solve?mode=fast"');
        await sleep(300);
      });

      await section('сканер: ошибка камеры → фото или вручную', async () => {
        await open('/cube/scan');
        await wait('document.querySelector("[data-act=camera-on]")');
        await page.eval(`navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('нет', 'NotAllowedError'))`);
        await page.click('[data-act="camera-on"]');
        await wait('document.querySelector(".scn-card[role=alert]")');
        const e = await page.eval(`({ text: document.querySelector('.scn-card[role=alert]').textContent,
          primary: document.querySelector('.scn-card[role=alert] .btn-primary').dataset.act,
          manual: !!document.querySelector('.scn-card [data-act=to-manual]') })`);
        check(/Нет доступа к камере/.test(e.text) && e.primary === 'to-photo' && e.manual, 'сканер: ошибка доступа ' + JSON.stringify(e));
        check(await hapticCount('haptic.notify', 'error') > 0, 'сканер: нет вибрации ошибки камеры');
        await page.screenshot(shot('scan-camera-denied'));
        await page.click('.scn-card [data-act="to-photo"]');
        await wait('document.querySelector(".scn-panel input[type=file]")');
        // Не картинка → понятная ошибка.
        await page.eval(`(() => {
          const dt = new DataTransfer();
          dt.items.add(new File(['hello'], 'note.txt', { type: 'text/plain' }));
          const input = document.querySelector('.scn-panel input[type=file]');
          input.files = dt.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await wait('document.querySelector(".scn-panel .callout.danger")');
        check(/не похоже на фото/.test(await page.eval(`document.querySelector('.scn-panel .callout.danger').textContent`)), 'сканер: ошибка «не фото»');
        await page.click('.scn-alt [data-act="to-manual"]');
        await wait('location.hash === "#/cube/manual"');
      });

      // ───────────────────────── 4. Фото: настоящее распознавание ─────────────────────────
      await section('сканер: 6 фото → распознанный кубик совпал с известным', async () => {
        await clearStore();
        await open('/cube/scan?mode=photo');
        await wait('document.querySelector(".scn-panel input[type=file]")');
        check(await page.eval(`document.getElementById('topbar-title').textContent`) === 'Фото кубика', 'фото: заголовок');
        await page.screenshot(shot('photo-pick'));
        await touchTargets('фото: выбор');
        const S = await known();
        const steps = ['F', 'R', 'B', 'L', 'U', 'D'];
        const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
        // Где нарисована грань на снимке 1000×750 (по умолчанию рамка — по центру, 70% меньшей стороны).
        const layouts = [
          { x: 237.5, y: 112.5, size: 525, tint: [1, 0.97, 0.88], light: 1 },
          { x: 237.5, y: 112.5, size: 525, tint: [0.9, 0.96, 1.06], light: 0.9 },
          { x: 80, y: 60, size: 420, tint: [1.04, 1, 0.92], light: 1.05, drag: true },
          // Рамка следующего фото встаёт туда же, где была на прошлом: снятым с того же места — сразу «Готово».
          { x: 80, y: 60, size: 420, tint: [1, 1, 1], light: 0.8, same: true },
          { x: 80, y: 60, size: 470, from: 420, tint: [0.97, 1, 0.97], light: 1, resize: true },
          { x: 80, y: 60, size: 470, tint: [1.02, 0.98, 0.95], light: 0.95, same: true },
        ];
        for (let k = 0; k < 6; k++) {
          const base = FACES.indexOf(steps[k]) * 9;
          const colors = S.slice(base, base + 9).split('');
          const L = layouts[k];
          await page.eval(`(async () => {
            const REAL = { w: [226, 229, 224], y: [238, 198, 32], r: [188, 28, 42], o: [244, 108, 24], g: [18, 158, 82], b: [22, 78, 182] };
            const colors = ${JSON.stringify(colors)};
            const L = ${JSON.stringify(L)};
            let seed = ${k + 1} * 9301;
            const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
            const c = document.createElement('canvas');
            c.width = 1000; c.height = 750;
            const g = c.getContext('2d');
            const bg = g.createLinearGradient(0, 0, 1000, 750);
            bg.addColorStop(0, '#6d6a64'); bg.addColorStop(1, '#3f4147');
            g.fillStyle = bg; g.fillRect(0, 0, 1000, 750);
            g.fillStyle = '#141414';
            g.beginPath(); g.roundRect(L.x - 6, L.y - 6, L.size + 12, L.size + 12, 22); g.fill();
            const cell = L.size / 3, gap = cell * 0.07;
            colors.forEach((col, j) => {
              const v = 0.94 + rnd() * 0.1;
              const rgb = REAL[col].map((x, i) => Math.max(0, Math.min(255, Math.round(x * L.tint[i] * L.light * v))));
              g.fillStyle = 'rgb(' + rgb.join(',') + ')';
              g.beginPath();
              g.roundRect(L.x + (j % 3) * cell + gap, L.y + Math.floor(j / 3) * cell + gap, cell - 2 * gap, cell - 2 * gap, cell * 0.12);
              g.fill();
            });
            // Свет сверху слева и шум матрицы.
            const shade = g.createLinearGradient(L.x, L.y, L.x + L.size, L.y + L.size);
            shade.addColorStop(0, 'rgba(255,255,255,0.08)'); shade.addColorStop(1, 'rgba(0,0,0,0.12)');
            g.fillStyle = shade; g.fillRect(L.x, L.y, L.size, L.size);
            const img = g.getImageData(0, 0, 1000, 750);
            for (let i = 0; i < img.data.length; i += 4) {
              const n = (rnd() - 0.5) * 14;
              img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
            }
            g.putImageData(img, 0, 0);
            const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
            const dt = new DataTransfer();
            dt.items.add(new File([blob], 'face-${k + 1}.jpg', { type: 'image/jpeg' }));
            const input = document.querySelector('.scn-panel input[type=file]');
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
          })()`);
          await wait('document.querySelector(".scn-crop") && document.querySelector(".scn-photo-box").getBoundingClientRect().width > 50', 8000);
          await wait('[...document.querySelectorAll(".scn-crop b")].filter((b) => b.dataset.color).length === 9', 4000);
          if (k === 0) {
            await page.screenshot(shot('photo-align'));
            await touchTargets('фото: рамка');
            await noOverflow('фото: рамка');
          }
          const geom = async () => page.eval(`(() => {
            const box = document.querySelector('.scn-photo-box').getBoundingClientRect();
            const crop = document.querySelector('.scn-crop').getBoundingClientRect();
            const scale = box.width / 900;
            return { box: { x: box.left, y: box.top, w: box.width }, crop: { x: crop.left, y: crop.top, w: crop.width }, scale,
              range: Number(document.querySelector('.scn-size input').value) };
          })()`);
          if (L.drag) {
            // Уменьшить рамку ползунком и перетащить на грань.
            const want = Math.round((L.size * 0.9) / 675 * 100);
            await page.eval(`(() => { const r = document.querySelector('.scn-size input'); r.value = '${want}'; r.dispatchEvent(new Event('input', { bubbles: true })); })()`);
            const g1 = await geom();
            const targetX = g1.box.x + L.x * 0.9 * g1.scale;
            const targetY = g1.box.y + L.y * 0.9 * g1.scale;
            const sx = g1.crop.x + g1.crop.w / 2;
            const sy = g1.crop.y + g1.crop.w / 2;
            const ex = sx + (targetX - g1.crop.x);
            const ey = sy + (targetY - g1.crop.y);
            await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', clickCount: 1 });
            for (let t = 1; t <= 8; t++) {
              await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx + ((ex - sx) * t) / 8, y: sy + ((ey - sy) * t) / 8, button: 'left', buttons: 1 });
            }
            await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'left', clickCount: 1 });
            const g2 = await geom();
            check(Math.abs(g2.crop.x - targetX) < 3 && Math.abs(g2.crop.y - targetY) < 3, 'фото: перетаскивание рамки ' + JSON.stringify({ g2, targetX, targetY }));
            await page.screenshot(shot('photo-dragged'));
          }
          if (L.resize) {
            // Потянуть уголок: рамка растёт, левый верхний угол на месте.
            const g1 = await geom();
            const grow = (L.size - (L.from || 525)) * 0.9 * g1.scale;
            const hx = g1.crop.x + g1.crop.w + 0;
            const hy = g1.crop.y + g1.crop.w + 0;
            await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hx, y: hy, button: 'left', clickCount: 1 });
            for (let t = 1; t <= 6; t++) {
              await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx + (grow * t) / 6, y: hy + (grow * t) / 6, button: 'left', buttons: 1 });
            }
            await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hx + grow, y: hy + grow, button: 'left', clickCount: 1 });
            const g2 = await geom();
            check(Math.abs(g2.crop.w - (g1.crop.w + grow)) < 3 && Math.abs(g2.crop.x - g1.crop.x) < 1, 'фото: уголок рамки ' + JSON.stringify({ g1, g2, grow }));
          }
          if (L.same) {
            const g = await geom();
            check(Math.abs(g.crop.x - (g.box.x + L.x * 0.9 * g.scale)) < 3 && Math.abs(g.crop.w - L.size * 0.9 * g.scale) < 3,
              'фото: рамка не там, где была на прошлом фото ' + JSON.stringify(g));
          }
          await page.click('[data-act="photo-done"]');
          if (k < 5) await wait(`document.querySelector('.scn-steprow .h3').textContent === 'Грань ${k + 2} из 6' && document.querySelector('.scn-panel input[type=file]')`, 6000);
        }
        await wait('document.querySelector(".scn-rev .net")', 10000);
        const got = await page.eval(`({
          state: [...document.querySelectorAll('.scn-netbox .net-sticker')].sort((a, b) => a.dataset.i - b.dataset.i).map((b) => b.dataset.c).join(''),
          low: document.querySelectorAll('.scn-netbox .net-focus').length,
          status: document.querySelector('.scn-rev .callout').textContent,
          go: document.querySelector('[data-act=confirm]').disabled,
        })`);
        const wrongIdx = [...S].map((c, i) => (c !== got.state[i] ? i : -1)).filter((i) => i >= 0);
        check(wrongIdx.length === 0, `фото: распознано неверно в ${wrongIdx.length} клетках: ${wrongIdx.join(',')}`);
        check(!got.go, 'фото: «Всё верно» недоступна для верного кубика');
        notes.push(`фото: распознано ${54 - wrongIdx.length}/54, сомнительных ${got.low}; ${got.status}`);
        await page.screenshot(shot('photo-review'));
        await page.screenshot(shot('photo-review-full'), { fullPage: true });
        await touchTargets('фото: проверка');
        await noOverflow('фото: проверка');
        // «Исправить в редакторе граней» → ручной ввод с этим кубиком.
        await page.click('[data-act="edit-manual"]');
        await wait('location.hash === "#/cube/manual" && document.querySelector(".man-banner")');
        check(/Распознанный кубик/.test(await page.eval(`document.querySelector('.man-banner').textContent`)), 'фото → редактор: баннер');
        check(await page.eval(`JSON.parse(localStorage.getItem('cubecoach.cubeDraft')).v.state`) === S, 'фото → редактор: черновик');
        // Назад к сканеру: снятые грани сохранились в сессии — сразу проверка.
        await page.eval('window.__tg.pressBack()');
        await wait('location.hash === "#/cube/scan?mode=photo" && document.querySelector(".scn-rev .net")', 8000);
        await page.click('[data-act="confirm"]');
        await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
        check(await savedCube() === S, 'фото: saveCube');
        await sheetReady();
        await page.click('.ic-mode-btn[data-mode="learn"]');
        await wait('location.hash === "#/solve?mode=learn"');
        await sleep(300);
      });

      // ───────────────────────── 5. Узкий экран, тёмная тема ─────────────────────────
      await section('320×640 и тёмная тема', async () => {
        await page.interceptTelegram(tgDark);
        await page.colorScheme('dark');
        await clearStore();
        for (const [route, name] of [['/cube', 'hub'], ['/cube/manual', 'manual'], ['/cube/scan', 'scan'], ['/cube/scan?mode=photo', 'photo']]) {
          await open(route, { width: 320, height: 640 });
          await sleep(400);
          await page.screenshot(shot(`${name}-320-dark`));
          await noOverflow(`${name} 320`);
          await touchTargets(`${name} 320`);
          const truncated = await page.eval(`[...document.querySelectorAll('.ic-chip-label')].filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => l.textContent)`);
          check(truncated.length === 0, `${name} 320: обрезаны подписи чипов ${truncated}`);
        }
        await open('/cube/manual', { width: 320, height: 640 });
        const vis = await page.eval(`(() => {
          const cell = document.querySelector('.man-editor .ic-cell').getBoundingClientRect();
          const foot = document.querySelector('.man-foot').getBoundingClientRect();
          return { cell: cell.width, footTop: foot.top, editorBottom: document.querySelector('.man-editor').getBoundingClientRect().bottom, h: innerHeight };
        })()`);
        check(vis.cell >= 60, 'ручной 320: клетки меньше 60 px: ' + vis.cell);
        check(vis.editorBottom <= vis.footTop + 1, 'ручной 320: нижняя панель закрывает грань ' + JSON.stringify(vis));
        await open('/cube/scan', { width: 320, height: 640 });
        await page.click('[data-act="camera-on"]');
        await wait('document.querySelector(".scn-shot") && document.querySelector("video").readyState >= 2', 12000);
        await sleep(500);
        await page.screenshot(shot('scan-live-320-dark'));
        const lay = await page.eval(`(() => {
          const v = document.querySelector('.scn-viewer').getBoundingClientRect();
          const s = document.querySelector('.scn-shot').getBoundingClientRect();
          return { vw: v.width, shotBottom: s.bottom, h: innerHeight };
        })()`);
        check(lay.vw >= 240, 'сканер 320: окно камеры ' + lay.vw);
        await noOverflow('сканер 320 съёмка');
        await open('/cube', { width: 320, height: 640 });
        await page.click('.hub-opt[data-opt="scramble"]');
        await wait('document.querySelector(".scr .c3d")');
        await sleep(400);
        await page.screenshot(shot('scramble-320-dark'));
        await noOverflow('скрамбл 320');
        await touchTargets('скрамбл 320');
        // Лист выбора режима в тёмной теме.
        await page.eval(`localStorage.setItem('cubecoach.cube', JSON.stringify({ v: { state: ${JSON.stringify(await known())}, at: Date.now() }, t: Date.now() }))`);
        await page.eval(`localStorage.removeItem('cubecoach.solveSession')`);
        await open('/cube', { width: 320, height: 640 });
        await wait('document.querySelector(".hub-last [data-act=continue]")');
        await page.screenshot(shot('hub-last-320-dark'));
        await page.click('[data-act="continue"]');
        await wait('document.querySelector(".sheet .ic-mode-btn")');
        await sleep(450); // дождаться конца анимации листа
        await page.screenshot(shot('mode-sheet-320-dark'));
        await touchTargets('лист режима 320', '.sheet');
        await page.colorScheme('light');
        await page.interceptTelegram(tgLight);
      });

      // ───────────────────────── 6. Уход и возврат, обычный браузер ─────────────────────────
      await section('уход и возврат: без утечек', async () => {
        await clearStore();
        await open('/cube');
        await page.eval(`(() => {
          window.__streams = [];
          const md = navigator.mediaDevices;
          const orig = md.getUserMedia.bind(md);
          md.getUserMedia = async (c) => { const s = await orig(c); window.__streams.push(s); return s; };
          window.__listeners = 0;
          const add = document.addEventListener.bind(document);
          const rem = document.removeEventListener.bind(document);
          document.addEventListener = (t, f, o) => { if (t === 'visibilitychange') window.__listeners++; return add(t, f, o); };
          document.removeEventListener = (t, f, o) => { if (t === 'visibilitychange') window.__listeners--; return rem(t, f, o); };
          return true;
        })()`);
        for (let round = 0; round < 4; round++) {
          await page.eval(`location.hash = '#/cube/scan'`);
          await wait('document.querySelector("[data-act=camera-on]")');
          await page.click('[data-act="camera-on"]');
          await wait('document.querySelector(".scn-shot")', 12000);
          await page.click('.scn-shot');
          await page.click('#topbar-actions .icon-btn');
          await wait('document.querySelector(".sheet")');
          // «Назад» при открытом листе закрывает лист, второе «Назад» — уходит с экрана.
          await page.eval('window.__tg.pressBack()');
          await wait('!document.querySelector(".sheet") && location.hash === "#/cube/scan"');
          await page.eval('window.__tg.pressBack()');
          await wait('location.hash === "#/cube" && document.querySelector(".hub")');
          await page.eval(`location.hash = '#/cube/manual'`);
          await wait('document.querySelector(".man-editor")');
          await page.click('.man-tool[aria-label="Ещё действия"]');
          await wait('document.querySelector(".sheet")');
          await page.eval(`location.hash = '#/cube'`);
          await wait('document.querySelector(".hub")');
          await page.click('.hub-opt[data-opt="scramble"]');
          await wait('document.querySelector(".scr .c3d")');
          await page.click('[data-act="did"]');
          await page.eval(`location.hash = '#/cube/scan?mode=photo'`);
          await sleep(300);
          await page.eval(`location.hash = '#/cube'`);
          await wait('document.querySelector(".hub")');
        }
        const leak = await page.eval(`({
          sheets: document.querySelectorAll('.sheet-backdrop').length,
          styles: document.querySelectorAll('#scr-input').length,
          streams: window.__streams.length,
          live: window.__streams.filter((s) => s.getTracks().some((t) => t.readyState !== 'ended')).length,
          cubes: document.querySelectorAll('.c3d').length,
          nets: document.querySelectorAll('.net').length,
          listeners: window.__listeners,
        })`);
        check(leak.sheets === 0, 'утечка: листы остались ' + leak.sheets);
        check(leak.styles === 1, 'утечка: стилей ' + leak.styles);
        check(leak.streams >= 4 && leak.live === 0, 'утечка: камера осталась включённой ' + JSON.stringify(leak));
        check(leak.cubes === 0 && leak.nets === 0, 'утечка: кубики/развёртки ' + JSON.stringify(leak));
        check(leak.listeners === 0, 'утечка: слушатели visibilitychange ' + leak.listeners);
        // Кнопка «Назад» Telegram видна на вложенных экранах и скрыта на хабе.
        check(!(await page.eval('window.__tg.backButton.visible')), 'хаб: кнопка «Назад» Telegram видна');
      });

      await section('обычный браузер без Telegram', async () => {
        await page.interceptTelegram('');
        await clearStore();
        await open('/cube/manual');
        await wait('document.querySelector(".man-editor")');
        const r = await page.eval(`({ back: !document.getElementById('topbar-back').hidden, tg: document.documentElement.classList.contains('tg') })`);
        check(r.back && !r.tg, 'браузер: своя кнопка «Назад» ' + JSON.stringify(r));
        await page.click('.ic-pal-btn[data-color="b"]');
        await page.click('.man-editor .ic-cell[data-k="2"]');
        check(await page.eval(`document.querySelector('.man-editor .ic-cell[data-k="2"]').dataset.c`) === 'b', 'браузер: закрашивание');
        await page.click('#topbar-back');
        await wait('location.hash === "#/cube"');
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
  console.log('Экраны ввода кубика: всё в порядке.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
