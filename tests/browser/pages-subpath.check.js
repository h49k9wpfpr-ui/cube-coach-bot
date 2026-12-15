// GitHub Pages: Mini App живёт в подпапке (https://<имя>.github.io/cube-coach-bot/), а не в корне
// сайта. Проверка в настоящем Chrome (headless), офлайн (scripts/fake-telegram.js).
//   node tests/browser/pages-subpath.check.js      (порт 8840; код выхода 1 — ошибка)
//
// webapp/ копируется как есть (так его публикует .github/workflows/pages.yml — без сборки) в
// .tmp/pages-subpath-<pid>/cube-coach-bot/, раздаётся родительская папка, и в подменном Telegram
// (390×844, запуск с параметрами tgWebApp… в #) проходятся: главная, уроки и урок, шпаргалка,
// «Мой кубик», сканер (фото) и ручной ввод, быстрая сборка (решатель в модульном Web Worker),
// тренировка, тренировка этапа, виртуальный кубик и таймер.
// Ни одной ошибки в консоли, ни одного ответа 404 (в том числе у Worker и его модулей) и ни одного
// запроса мимо подпапки: все адреса внутри webapp/ относительные.
// Скриншоты — .tmp/pages-subpath-*.png.

import path from 'node:path';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';
import { SOLVED, applyMoves, parseMoves } from '../../webapp/js/cube/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PORT = 8840;
const SUB = '/cube-coach-bot/';
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = ORIGIN + SUB;
const TMP = path.join(root, '.tmp', `pages-subpath-${process.pid}`);
const SITE = path.join(TMP, 'cube-coach-bot');
const SHOTS = path.join(root, '.tmp');
// Так Telegram открывает Mini App: параметры запуска — после #.
const LAUNCH = '#tgWebAppData=query_id%3DAA%26user%3D%257B%2522id%2522%253A1%257D%26auth_date%3D1700000000%26hash%3Dfake'
  + '&tgWebAppVersion=8.0&tgWebAppPlatform=ios';
const SCRAMBLED = applyMoves(SOLVED, parseMoves("R U F' L2 D B' R2 U' F2 L D' B2"));

const failures = [];
function check(cond, message) {
  if (!cond) failures.push(message);
}

// Сайт — копия webapp/ в подпапке, как на GitHub Pages.
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
cpSync(path.join(root, 'webapp'), SITE, { recursive: true });

const requests = []; // { path, status } — всё, что спросил браузер (и страница, и Worker)
const server = await serveStatic(TMP, PORT);
server.on('request', (req, res) => {
  res.on('finish', () => requests.push({ path: new URL(req.url, ORIGIN).pathname, status: res.statusCode }));
});

/** Перейти по адресу внутри приложения (как касание ссылки) и дождаться экрана. */
async function go(page, hash, selector, label, timeoutMs = 10000) {
  await page.eval(`(() => { location.hash = ${JSON.stringify(hash)}; return true; })()`);
  try {
    await page.waitFor(`document.querySelector(${JSON.stringify(selector)}) && !document.querySelector('#screen .boot')`, timeoutMs);
  } catch {
    const text = await page.eval("(document.querySelector('#screen') || document.body).textContent.trim().slice(0, 200)");
    failures.push(`${label}: экран не открылся (${hash}): «${text}»`);
    return false;
  }
  await page.sleep(250);
  const where = await page.eval('location.pathname');
  check(where === SUB, `${label}: адрес страницы ${where}, ждали ${SUB}`);
  await page.screenshot(path.join(SHOTS, `pages-subpath-${label}.png`));
  return true;
}

try {
  await withBrowser(async (page) => {
    await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'light' }));
    // Новый человек: пустое хранилище (общий origin с другими страницами этого сервера).
    await page.open(`${BASE}icon.svg`, { width: 390, height: 844, mobile: true, bootTimeoutMs: 0 });
    await page.eval('(() => { localStorage.clear(); return true; })()');

    await page.open(BASE + LAUNCH, { width: 390, height: 844, mobile: true });
    await page.eval('(() => { performance.setResourceTimingBufferSize(2000); return true; })()');
    // Неизвестный адрес (параметры запуска Telegram) — главная.
    await page.waitFor("document.querySelector('.home-hero-title, .home-tiles') && !document.querySelector('#screen .boot')", 10000);
    const home = await page.eval(`({
      pathname: location.pathname, hash: location.hash, title: document.querySelector('#topbar-title').textContent,
      tabs: document.querySelectorAll('#tabbar button, #tabbar a').length,
      css: getComputedStyle(document.body).fontFamily.length > 0 && getComputedStyle(document.querySelector('.topbar')).display !== 'inline',
      tg: Boolean(window.__tg && window.__tg.calls.some((c) => c[0] === 'ready')),
    })`);
    check(home.pathname === SUB, `главная: адрес ${home.pathname}`);
    check(home.hash === '#/', `главная: hash ${home.hash}, ждали #/`);
    check(home.tabs === 4, `главная: вкладок ${home.tabs}`);
    check(home.css, 'главная: стили css/app.css не применились');
    check(home.tg, 'главная: Telegram.WebApp.ready() не вызван');
    await page.screenshot(path.join(SHOTS, 'pages-subpath-home.png'));

    await go(page, '#/learn', '.lsl-row', 'learn');
    if (await go(page, '#/learn/cross', '.lsn-article[data-lesson="cross"]', 'lesson')) {
      // Кубики урока создаются, когда видны: первый пример — уже на экране после прокрутки.
      await page.eval("(() => { const c = document.querySelector('.lsn-article .cube-stage, .lsn-article [data-lazy]'); if (c) c.scrollIntoView({ block: 'center' }); return true; })()");
      try {
        await page.waitFor("document.querySelector('.lsn-article .c3d')", 6000);
      } catch {
        failures.push('урок: 3D-кубик примера не появился');
      }
    }
    await go(page, '#/algs', '.algs-stage-head', 'algs');
    await go(page, '#/cube', '.hub', 'cube');
    await go(page, '#/cube/scan?mode=photo', '.scn .scn-card', 'scan');
    if (await go(page, '#/cube/manual', '.man', 'manual')) {
      const cells = await page.eval("document.querySelectorAll('.man .net-sticker').length");
      check(cells === 54, `ручной ввод: развёртка из ${cells} клеток`);
    }

    // Быстрая сборка: кубик уже введён раньше (сохранён), решение ищет Web Worker.
    // Через модуль хранилища самого приложения (он держит копию в памяти).
    await page.eval(`import(new URL('js/core/storage.js', document.baseURI).href).then((m) => { m.saveCube(${JSON.stringify(SCRAMBLED)}); return true; })`);
    if (await go(page, '#/solve?mode=fast', '.slv [data-action="done"]', 'solve-fast', 40000)) {
      const stats = await page.eval("import(new URL('js/cube/fast-client.js', document.baseURI).href).then((m) => m.fastClientStats())");
      check(stats && stats.mode === 'worker' && stats.workerJobs >= 1 && stats.mainJobs === 0 && !stats.workerFailed,
        `быстрая сборка: решение не через Worker: ${JSON.stringify(stats)}`);
      const total = await page.eval("(document.querySelector('.slv') || document.body).textContent");
      check(/Ход 1 из \d+/.test(total), 'быстрая сборка: нет «Ход 1 из N»');
    }

    await go(page, '#/train', '[data-list="stages"] .train-stage', 'train');
    if (await go(page, '#/practice/cross', '.prc[data-stage="cross"] .c3d', 'practice')) {
      await page.click('.trn-pad button');
      await page.sleep(500);
      const moves = await page.eval("(document.querySelector('[data-role=\"count\"]') || {}).textContent || ''");
      check(/1/.test(moves), `тренировка этапа: ход с панели не засчитан («${moves}»)`);
    }
    await go(page, '#/play', '.ply .c3d', 'play');
    if (await go(page, '#/timer', '.tmr [data-role="pad"]', 'timer')) {
      const formula = await page.eval("[...document.querySelectorAll('.tmr [data-role=\"scramble\"] span')].map((x) => x.textContent).join(' ')");
      const moves = formula.split(/\s+/).filter((m) => /^[URFDLB]['2]?$/.test(m));
      check(moves.length >= 15, `таймер: нет формулы для перемешивания («${formula.slice(0, 80)}»)`);
    }

    // Что загружала страница (Worker — в журнале сервера ниже).
    const resources = await page.eval(`performance.getEntriesByType('resource').map((e) => ({ name: e.name, status: e.responseStatus || 0 }))`);
    const local = resources.filter((r) => r.name.startsWith(ORIGIN));
    check(local.length > 20, `страница загрузила подозрительно мало файлов: ${local.length}`);
    const outside = local.filter((r) => !r.name.startsWith(BASE));
    check(outside.length === 0, `запросы мимо подпапки ${SUB}: ${outside.map((r) => r.name).join(', ')}`);
    const bad = local.filter((r) => r.status >= 400);
    check(bad.length === 0, `ответы с ошибкой: ${bad.map((r) => `${r.status} ${r.name}`).join(', ')}`);
    const foreign = resources.filter((r) => !r.name.startsWith(ORIGIN) && !/^https:\/\/telegram\.org\/js\/telegram-web-app\.js/.test(r.name) && !/^(data|blob):/.test(r.name));
    check(foreign.length === 0, `сторонние адреса: ${foreign.map((r) => r.name).join(', ')}`);

    check(page.errors.length === 0, `ошибки в консоли: ${page.errors.join(' | ')}`);
  });
} catch (err) {
  failures.push('сбой проверки: ' + ((err && err.stack) || err));
} finally {
  server.close();
}

// Журнал сервера: и страница, и Web Worker (его модули не видны в performance страницы).
const worker = requests.find((r) => r.path === `${SUB}js/cube/solver-fast.worker.js`);
check(worker && worker.status === 200, `Web Worker решателя не загрузился из подпапки: ${JSON.stringify(worker || null)}`);
check(requests.some((r) => r.path === `${SUB}js/cube/solver-fast.js` && r.status === 200), 'модуль решателя для Worker не загрузился');
const notFound = requests.filter((r) => r.status >= 400 && r.path !== '/favicon.ico');
check(notFound.length === 0, `сервер ответил ошибкой: ${notFound.map((r) => `${r.status} ${r.path}`).join(', ')}`);
const missed = requests.filter((r) => !r.path.startsWith(SUB) && r.path !== '/favicon.ico');
check(missed.length === 0, `запросы мимо подпапки: ${missed.map((r) => r.path).join(', ')}`);

rmSync(TMP, { recursive: true, force: true });

if (failures.length) {
  console.log(`✗ pages-subpath.check: ${failures.length} проблем(ы):`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
const files = new Set(requests.map((r) => r.path)).size;
console.log(`✓ pages-subpath.check: Mini App из подпапки ${SUB} — файлов загружено без ошибок: ${files}, решатель работает в Worker, экраны открываются`);
