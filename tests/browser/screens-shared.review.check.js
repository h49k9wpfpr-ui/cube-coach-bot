// Регрессии по замечаниям сквозной проверки (группа «shared»): оболочка, общие модули,
// тексты уроков. Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-shared.review.check.js
// Порт 8830. Скриншоты — .tmp/shared-review-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - запуск, когда telegram.org не отвечает или отвечает медленно: «Загружаем…» видно сразу,
//    приложение стартует без скрипта Telegram через ~4 с (или с ним, когда он пришёл);
//  - адрес с испорченной %-последовательностью: «Урок не найден» / «Такого этапа нет», а не
//    вечное «Загружаем…»; то же при смене адреса внутри приложения;
//  - медленная синхронизация облака Telegram не открывает экран заново: идущий таймер,
//    перемешивание по формуле и место в уроке остаются, а главная, настройки, отметка «Пройден»
//    в уроке и «тренировок: N» в тренировке этапа обновляются;
//  - Telegram 6.0 (нет системной «Назад»): видна своя кнопка в шапке, 44×44, и она работает;
//  - масштаб страницы не запрещён, двойное касание не увеличивает;
//  - подсветка детали не делает белые и жёлтые наклейки серыми (ромашка, крест);
//  - тексты уроков: буквы под первыми кубиками, кубик, который разбирали;
//  - ручной ввод с гранью «Сзади», введённой вверх ногами (похоже и на обмен двух наклеек):
//    «Повернуть грань» — и сохранён именно настоящий кубик; ошибка чётности — с советом.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8830;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const APP = `${ORIGIN}/index.html`;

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
const shot = (name) => path.join(TMP, `shared-review-${name}.png`);

// Кубики из замечания (mulberry32(1616) и mulberry32(205894)).
const CASE_A = "R2 D2 F D2 B F2 R F L' D L2 U2 F' L D' U' B' L' B2 D' L' U2 L2 D' R";
const CASE_B = "L2 D B' D2 B L B' D2 R B2 R D' B2 R D B' L2 B' F' R F U D2 B R'";

mkdirSync(TMP, { recursive: true });
const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);

try {
  await withBrowser(async (page) => {
    let n = 0;
    const sleep = (ms) => page.sleep(ms);
    const wait = (expr, ms = 8000) => page.waitFor(expr, ms);
    const section = async (name, fn) => {
      console.log('▶ ' + name);
      const before = failures.length;
      try {
        // Зависшая страница (например, если скрипт Telegram снова блокирует разбор) — ошибка
        // раздела, а не вечное ожидание.
        let timer;
        await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('раздел не закончился за 90 с')), 90000); })])
          .finally(() => clearTimeout(timer));
      } catch (e) {
        failures.push(`${name}: ${e.message}`);
        console.log('  ✗ ' + e.message);
      }
      const errs = page.errors.splice(0);
      if (errs.length) failures.push(`${name}: ошибки в странице: ${errs.join(' | ').slice(0, 600)}`);
      notes.push(`${failures.length === before ? 'OK  ' : 'FAIL'} ${name}`);
    };
    /** Чистое хранилище (и свои записи) до запуска приложения. */
    async function seed(items = {}, { width = 390, height = 844 } = {}) {
      await page.open(`${ORIGIN}/icon.svg`, { width, height, mobile: true });
      await page.eval(`(() => { localStorage.clear(); const t = Date.now();
        for (const [k, v] of Object.entries(${JSON.stringify(items)})) localStorage.setItem('cubecoach.' + k, JSON.stringify({ v, t: k === 'settings' ? 1 : t }));
        return true; })()`);
    }
    async function boot(route, { tg = {}, scheme = 'light', width = 390, height = 844, items = { settings: { speed: 3 } } } = {}) {
      await page.interceptTelegram(tg === null ? '' : fakeTelegramScript({ colorScheme: scheme, ...tg }));
      await page.colorScheme(scheme);
      await seed(items, { width, height });
      n += 1;
      await page.open(`${APP}?r=${n}#${route}`, { width, height, mobile: true });
      await wait('document.querySelector("#screen > *:not(.boot)")', 10000);
    }
    const screenText = () => page.eval('document.getElementById("screen").innerText');
    const title = () => page.eval('document.getElementById("topbar-title").textContent');

    // ───────────── Запуск без ответа от telegram.org ─────────────
    await section('запуск: telegram.org не отвечает — «Загружаем…» сразу, приложение через ~4 с', async () => {
      await page.interceptTelegram(fakeTelegramScript({}), { delayMs: Infinity });
      await seed({});
      n += 1;
      const t0 = Date.now();
      await page.send('Page.navigate', { url: `${APP}?r=${n}#/` });
      await sleep(900);
      const early = await page.eval(`(() => {
        const b = document.querySelector('.boot');
        return { body: Boolean(document.body), boot: Boolean(b && b.offsetHeight > 0),
          text: b ? b.innerText : '', state: document.readyState };
      })()`);
      check(early.body && early.boot && /Загружаем/.test(early.text), 'через 0,9 с нет «Загружаем…»: ' + JSON.stringify(early));
      // Снимок — только если страница уже нарисована: иначе captureScreenshot ждёт кадра вечно.
      if (early.boot) await page.screenshot(shot('boot-hang'));
      await wait('document.querySelector("#screen > *:not(.boot)")', 9000);
      const took = Date.now() - t0;
      check(took > 3000 && took < 8000, `приложение стартовало через ${took} мс (ждём ~4 с)`);
      const r = await page.eval(`({ tg: document.documentElement.classList.contains('tg'),
        home: Boolean(document.querySelector('#screen .home, #screen .home-hero')), title: document.getElementById('topbar-title').textContent })`);
      check(!r.tg && r.title === 'Главная', 'без скрипта Telegram — обычный браузер, главная: ' + JSON.stringify(r));
      // Переход работает.
      await page.eval('location.hash = "#/learn"; true');
      await wait('document.getElementById("topbar-title").textContent === "Уроки"');
    });

    await section('запуск: telegram.org отвечает за 1,5 с — «Загружаем…», затем приложение уже с Telegram', async () => {
      await page.interceptTelegram(fakeTelegramScript({}), { delayMs: 1500 });
      await seed({});
      n += 1;
      const t0 = Date.now();
      await page.send('Page.navigate', { url: `${APP}?r=${n}#/` });
      await sleep(700);
      check(await page.eval('Boolean(document.querySelector(".boot") && document.querySelector(".boot").offsetHeight > 0)'),
        'медленный telegram.org: нет «Загружаем…»');
      await wait('document.querySelector("#screen > *:not(.boot)")', 9000);
      const took = Date.now() - t0;
      check(took >= 1400 && took < 4000, `старт через ${took} мс`);
      const r = await page.eval(`({ tg: document.documentElement.classList.contains('tg'),
        ready: window.__tg ? window.__tg.count('ready') : -1 })`);
      check(r.tg && r.ready === 1, 'скрипт Telegram пришёл — приложение в режиме Telegram: ' + JSON.stringify(r));
      await page.interceptTelegram(fakeTelegramScript({}), { delayMs: 0 });
    });

    // ───────────── Испорченные адреса ─────────────
    await section('адрес с испорченной %-последовательностью', async () => {
      for (const [route, want] of [
        ['/learn/%', /Такого урока нет/],
        ['/practice/%', /Такого этапа нет/],
        ['/learn/%E0%A4%A', /Такого урока нет/],
      ]) {
        await boot(route);
        const text = await screenText();
        check(want.test(text), `${route}: ${text.slice(0, 80)}`);
        check(await page.eval('document.querySelector("#tabbar").children.length > 0 || document.querySelector("#tabbar").hidden'), `${route}: нижняя панель не построена`);
      }
      await boot('/learn');
      await page.eval('location.hash = "#/learn/%E0%A4%A"; true');
      await wait('/Такого урока нет/.test(document.getElementById("screen").innerText)');
      check(await title() !== 'Уроки', 'смена адреса внутри приложения: экран не сменился');
    });

    // ───────────── Медленная синхронизация облака ─────────────
    const now = Date.now();
    const cloud = {
      cc_progress: JSON.stringify({ v: { lessons: { intro: { done: true, at: now - 50000 } }, practice: {}, solves: 3, guided: 1, firstVisit: now - 9e6 }, t: now - 50000 }),
      cc_times: JSON.stringify({ v: [{ ms: 61234, scramble: 'R U', at: now - 90000, penalty: null }], t: now - 90000 }),
      cc_settings: JSON.stringify({ v: { speed: 3, inspection: false, labels: true }, t: now - 1000 }),
    };
    const slowCloud = { cloud, cloudDelayMs: 2500 };
    const space = (type) => page.eval(`document.dispatchEvent(new KeyboardEvent('${type}', { key: ' ', code: 'Space', bubbles: true })); true`);

    await section('облако: идущий таймер не сбрасывается', async () => {
      await boot('/timer', { tg: slowCloud, items: { settings: { speed: 3, inspection: false } } });
      await sleep(200);
      await space('keydown');
      await sleep(700);
      await space('keyup');
      await sleep(150);
      check(await page.eval('document.querySelector(".tmr-pad").dataset.phase') === 'running', 'таймер не запустился');
      await sleep(3000); // облако ответило
      check(await page.eval('document.documentElement.classList.contains("labels-on")'), 'настройки из облака не применились');
      check(await page.eval('document.querySelector(".tmr-pad").dataset.phase') === 'running', 'синхронизация остановила таймер');
      await space('keydown');
      await sleep(100);
      await space('keyup');
      await sleep(300);
      const times = await page.eval(`JSON.parse(localStorage.getItem('cubecoach.times')).v`);
      check(times.length === 2 && times.some((t) => t.ms === 61234), 'история: облачная сборка и новая — ' + JSON.stringify(times.map((t) => t.ms)));
    });

    await section('облако: перемешивание по формуле остаётся на своём ходу', async () => {
      await boot('/cube?flow=scramble', { tg: slowCloud });
      await wait('document.querySelector("[data-act=did]")');
      await sleep(500);
      for (let k = 0; k < 4; k++) {
        await page.click('[data-act="did"]');
        await sleep(450);
      }
      const before = await page.eval('document.querySelector(".scr-count").textContent');
      await sleep(2800);
      const after = await page.eval('document.querySelector(".scr-count") ? document.querySelector(".scr-count").textContent : "нет"');
      check(before === 'Ход 5 из 20' && after === before, `ход: до «${before}», после «${after}»`);
    });

    await section('облако: место в уроке остаётся', async () => {
      await boot('/learn/daisy', { tg: slowCloud });
      await sleep(200);
      await page.eval('window.scrollTo(0, 1500); true');
      await sleep(100);
      check(await page.eval('window.scrollY') === 1500, 'урок короче 1500 px — проверка прокрутки бессмысленна');
      await sleep(2700);
      check(await page.eval('document.documentElement.classList.contains("labels-on")'), 'урок: облако не ответило');
      const y = await page.eval('window.scrollY');
      check(Math.abs(y - 1500) < 5, `прокрутка после синхронизации: ${y}`);
    });

    await section('облако: главная обновляется сама', async () => {
      await boot('/', { tg: slowCloud });
      check(await page.eval('Boolean(document.querySelector(".home-hero"))'), 'новый человек: нет знакомства');
      await wait('document.querySelector(".home-hello") && !document.querySelector(".home-hero")', 6000);
      const count = await page.eval('(document.querySelector(".home-progress-count") || {}).textContent || ""');
      check(/^1 из \d+ урок/.test(count), 'главная не показала пройденный урок из облака: ' + count);
    });

    await section('облако: урок и тренировка этапа обновляют отметки сами', async () => {
      const synced = {
        ...cloud,
        cc_progress: JSON.stringify({ v: { lessons: { intro: { done: true, at: now - 50000 } }, practice: { cross: 3 }, solves: 3, guided: 1, firstVisit: now - 9e6 }, t: now - 50000 }),
      };
      await boot('/learn/intro', { tg: { cloud: synced, cloudDelayMs: 2500 } });
      const before = await page.eval(`({ badge: document.querySelector('.lsn-hero .badge.success').hidden, end: Boolean(document.querySelector('.lsn-end [data-act="done"]')) })`);
      check(before.badge && before.end, `урок до облака: уже «Пройден» ${JSON.stringify(before)}`);
      await wait(`!document.querySelector('.lsn-hero .badge.success').hidden && document.querySelector('.lsn-end [data-act="next"]')`, 6000);
      await boot('/practice/cross', { tg: { cloud: synced, cloudDelayMs: 2500 } });
      check(await page.eval(`document.querySelector('[data-role="practiced"]').textContent`) === '', 'тренировка этапа до облака: уже есть «тренировок»');
      await wait(`document.querySelector('[data-role="practiced"]').textContent === 'тренировок: 3'`, 6000);
    });

    // ───────────── «Назад» в Telegram 6.0 ─────────────
    await section('Telegram 6.0: своя кнопка «Назад» в шапке', async () => {
      for (const route of ['/timer', '/play', '/cube/manual', '/solve?mode=learn']) {
        await boot('/train', { tg: { version: '6.0' } });
        await page.eval(`location.hash = ${JSON.stringify('#' + route)}; true`);
        await wait(`location.hash === ${JSON.stringify('#' + route)} && document.querySelector("#screen > *:not(.boot)")`);
        await sleep(300);
        const r = await page.eval(`(() => { const b = document.getElementById('topbar-back'); const rc = b.getBoundingClientRect();
          return { shown: !b.hidden && getComputedStyle(b).display !== 'none', w: rc.width, h: rc.height,
            tg: document.documentElement.classList.contains('tg'), native: document.documentElement.classList.contains('tg-native-back') }; })()`);
        check(r.shown && r.tg && !r.native, `${route}: своей кнопки «Назад» нет ${JSON.stringify(r)}`);
        check(r.w >= 44 && r.h >= 44, `${route}: кнопка «Назад» меньше 44×44 (${r.w}×${r.h})`);
        if (route === '/timer') await page.screenshot(shot('tg60-timer'));
        await page.click('#topbar-back');
        await sleep(400);
        // На /solve без кубика экран сам может предложить уйти; главное — кнопка срабатывает.
        const hash = await page.eval('location.hash');
        check(hash !== '#' + route, `${route}: «Назад» не сработала (${hash})`);
      }
      await boot('/timer', { tg: { version: '8.0' } });
      const r = await page.eval(`({ own: getComputedStyle(document.getElementById('topbar-back')).display,
        native: window.__tg.backButton.visible, cls: document.documentElement.classList.contains('tg-native-back') })`);
      check(r.own === 'none' && r.native && r.cls, 'Telegram 8.0: системная «Назад», своя спрятана ' + JSON.stringify(r));
    });

    // ───────────── Масштаб ─────────────
    await section('масштаб: можно увеличить двумя пальцами', async () => {
      await boot('/learn/intro');
      const r = await page.eval(`({ meta: document.querySelector('meta[name=viewport]').content,
        html: getComputedStyle(document.documentElement).touchAction })`);
      check(!/user-scalable\s*=\s*no|maximum-scale/.test(r.meta), 'viewport запрещает масштаб: ' + r.meta);
      check(r.html === 'manipulation', 'двойное касание может увеличить страницу: touch-action ' + r.html);
      await page.eval('document.querySelector(".c3d") && document.querySelector(".c3d").scrollIntoView({block:"center"}); true');
      await wait('document.querySelector(".c3d")');
      const cube = await page.eval('getComputedStyle(document.querySelector(".c3d")).touchAction');
      check(cube === 'pan-y', 'кубик в уроке: touch-action ' + cube);
    });

    // ───────────── Подсветка: белые не серые ─────────────
    async function demoStickers(example) {
      const sel = `[data-example="${example}"]`;
      await page.eval(`document.querySelector('${sel}').scrollIntoView({ block: 'center' }); true`);
      await wait(`document.querySelector('${sel} .c3d.c3d-hl')`);
      await sleep(400); // переход затемнения 0,2 с
      return page.eval(`[...document.querySelectorAll('${sel} .c3d-sticker')].map((s) => {
        const a = getComputedStyle(s, '::after');
        return { c: s.dataset.c, on: s.classList.contains('c3d-on'), op: Number(a.opacity), bg: a.backgroundColor };
      })`);
    }
    async function zoom(example, name) {
      const r = await page.eval(`(() => { const b = document.querySelector('[data-example="${example}"]').getBoundingClientRect();
        return { x: b.left + scrollX, y: b.top + scrollY, w: b.width, h: b.height }; })()`);
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 } });
      writeFileSync(shot(name), Buffer.from(data, 'base64'));
    }
    for (const [lesson, example, scheme] of [['daisy', 'daisy-middle', 'light'], ['daisy', 'daisy-bottom', 'light'], ['cross', 'cross-one', 'dark']]) {
      await section(`подсветка: ${example} (${scheme}) — белые и жёлтые наклейки не темнеют`, async () => {
        await boot(`/learn/${lesson}`, { scheme, tg: { colorScheme: scheme } });
        const list = await demoStickers(example);
        check(list.length === 54, 'наклеек ' + list.length);
        const lit = list.filter((s) => s.on);
        check(lit.length >= 2, 'подсвеченных наклеек ' + lit.length);
        for (const [i, s] of list.entries()) {
          if (s.on) check(s.op < 0.05, `${example}: подсвеченная №${i} затемнена`);
          else if (s.c === 'w' || s.c === 'y') check(s.op < 0.05, `${example}: ${s.c === 'w' ? 'белая' : 'жёлтая'} №${i} затемнена (стала серой)`);
          else {
            const alpha = Number((s.bg.match(/[\d.]+(?=\))/) || [0])[0]);
            check(s.op > 0.9 && alpha > 0.15 && alpha <= 0.3, `${example}: цветная №${i}: opacity ${s.op}, ${s.bg}`);
          }
        }
        const whites = list.filter((s) => s.c === 'w' && !s.on).length;
        check(whites >= 3, `${example}: незатемнённых белых ${whites}`);
        await zoom(example, `${example}-${scheme}`);
      });
    }

    // ───────────── Тексты уроков ─────────────
    await section('уроки: буквы под первыми кубиками и кубик, который разбирали', async () => {
      await boot('/learn/intro', { width: 320, height: 640 });
      for (const ex of ['intro-centers', 'intro-hold']) {
        const t = await page.eval(`document.querySelector('[data-example="${ex}"]').innerText`);
        check(/под кубиком/.test(t) && /в следующем уроке/.test(t), `${ex}: нет пояснения букв: ${t.slice(0, 120)}`);
      }
      for (const [id, phrase] of [
        ['yellowCross', 'Видите другую картинку?'],
        ['yellowCornersPos', 'Насчитали ровно два или три?'],
        ['yellowCornersOrient', 'Повёрнут всего один угол, а остальное собрано?'],
      ]) {
        await boot(`/learn/${id}`, { width: 320, height: 640, scheme: 'dark', tg: { colorScheme: 'dark' } });
        const box = await page.eval(`(() => {
          const el = [...document.querySelectorAll('#screen *')].find((x) => x.children.length < 4 && x.innerText && x.innerText.startsWith(${JSON.stringify(phrase)}));
          if (!el) return null;
          const card = el.closest('.callout') || el;
          card.scrollIntoView({ block: 'center' });
          return { text: card.innerText, warn: card.classList.contains('warn') || Boolean(card.closest('.warn')),
            sw: document.documentElement.scrollWidth, iw: innerWidth };
        })()`);
        check(box && /Мой кубик/.test(box.text) && /разбирали/.test(box.text), `${id}: нет подсказки «${phrase}» ${JSON.stringify(box)}`);
        if (!box) continue;
        check(box.warn, `${id}: подсказка не в блоке-предупреждении`);
        check(box.sw <= box.iw + 1, `${id}: горизонтальная прокрутка на 320 px`);
        if (id === 'yellowCross') { await sleep(300); await page.screenshot(shot('ycross-warn-320-dark')); }
      }
    });

    // ───────────── Ручной ввод: грань вверх ногами ─────────────
    const cubeOf = (scramble) => page.eval(`(async () => { const m = await import('/js/cube/model.js');
      return m.applyMoves(m.SOLVED, ${JSON.stringify(scramble)}); })()`);
    const upsideDown = (state, face) => page.eval(`(async () => { const c = await import('/js/screens/_input-common.js');
      return c.rotateFace(${JSON.stringify(state)}, ${JSON.stringify(face)}, 2); })()`);
    async function manualWith(entered) {
      await boot('/cube', { items: { settings: { speed: 3 }, cubeDraft: { state: entered, face: 2 } } });
      await page.eval('location.hash = "#/cube/manual"; true');
      await wait('document.querySelectorAll(".man-editor .ic-cell").length === 9');
      await page.click('.man-foot .btn');
      await wait('document.querySelector(".man-msg .ic-err")');
    }

    await section('ручной ввод: «Сзади» вверх ногами (похоже и на обмен двух наклеек) → «Повернуть грань»', async () => {
      await boot('/');
      const real = await cubeOf(CASE_A);
      const entered = await upsideDown(real, 'B');
      await manualWith(entered);
      const r = await page.eval(`({ codes: [...document.querySelectorAll('.man-msg .ic-err')].map((e) => e.dataset.code),
        fix: (document.querySelector('.man-msg [data-fix="rotate"]') || {}).textContent || '' })`);
      check(r.codes.join() === 'face-rotated' && /Повернуть грань/.test(r.fix), 'случай A: ' + JSON.stringify(r));
      await page.screenshot(shot('manual-case-a'));
      await page.click('.man-msg [data-fix="rotate"]');
      await wait('document.querySelectorAll(".sheet .ic-mode-btn").length === 2');
      const saved = await page.eval(`JSON.parse(localStorage.getItem('cubecoach.cube')).v.state`);
      check(saved === real, 'случай A: сохранён не тот кубик, что на руках');
    });

    await section('ручной ввод: ошибка чётности подсказывает, где проверить', async () => {
      await boot('/');
      const real = await cubeOf(CASE_B);
      const entered = await upsideDown(real, 'D');
      await manualWith(entered);
      const t = await page.eval(`[...document.querySelectorAll('.man-msg .ic-err')].map((e) => e.dataset.code + ': ' + e.innerText).join('\\n')`);
      check(/^parity: /.test(t) && /как держали кубик для верха, низа и задней грани/.test(t), 'случай B: ' + t.slice(0, 300));
    });
  });
} finally {
  server.close();
}

for (const line of notes) console.log(line);
console.log(`\nПроверок: ${checks}, ошибок: ${failures.length}`);
if (failures.length) {
  console.error('\nОШИБКИ:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('Общие исправления (shared): всё в порядке.');
