// Проверка страницы настройки в настоящем Chrome (headless). Запуск:
//   node tests/browser/setup.check.js
// 1) Настоящий процесс `node server/index.js` (без токена, временная папка данных, порт 8794):
//    отдаёт /setup и /api/status, страница без ошибок, проверки ввода работают. Проверку адреса
//    Mini App (POST /api/webapp/check) отвечает сам браузер — процесс не ходит в интернет.
// 2) Тот же сервер в этом процессе с поддельным Telegram (офлайн): настройка → «Работает»,
//    остановка, конфликт 409 с кнопкой «Отключить webhook», «Забыть токен».
// Скриншоты — в .tmp/setup-*.png. Код выхода 1 — если что-то не так.

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { startServer } from '../../server/index.js';
import { suggestWebAppUrl } from '../../server/config.js';
import { probeWebApp } from '../../server/webapp-check.js';
import { createFakeTelegram, apiError, page as sitePage, TOKEN } from '../server/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, '.tmp');
const PORT = 8794;
const BASE = `http://127.0.0.1:${PORT}`;
const APP = 'https://me.github.io/cube-coach-bot/';

const failures = [];
function check(cond, message) {
  if (cond) console.log('  ✔ ' + message);
  else {
    console.log('  ✖ ' + message);
    failures.push(message);
  }
}

const shot = (name) => path.join(OUT, `setup-${name}.png`);
const state = (page) => page.eval('document.getElementById("status").dataset.state');
const visible = (page, id) => page.eval(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);
const text = (page, id) => page.eval(`document.getElementById(${JSON.stringify(id)}).textContent`);
/** Токен закрыт точками: CSS-маска (Chrome, Safari) или, где её нет, type=password. */
const masked = (page) => page.eval(`(() => {
  const e = document.getElementById('token');
  return e.type === 'password' || getComputedStyle(e).webkitTextSecurity === 'disc';
})()`);

async function setValue(page, selector, value) {
  await page.click(selector);
  await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await page.type(value);
}

async function blur(page) {
  await page.eval('document.activeElement && document.activeElement.blur()');
}

/**
 * Ответить на проверку адреса Mini App прямо из браузера (CDP Fetch): настоящий процесс
 * не должен ходить в интернет. check — итог настоящего probeWebApp на подменённом «сайте».
 */
async function stubWebAppCheck(page, check) {
  const seen = [];
  page.listeners.push((msg) => {
    if (msg.method !== 'Fetch.requestPaused') return;
    seen.push(msg.params.request.postData || '');
    page.send('Fetch.fulfillRequest', {
      requestId: msg.params.requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
      body: Buffer.from(JSON.stringify({ ok: true, check }), 'utf8').toString('base64'),
    }).catch(() => {});
  });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/webapp/check*', requestStage: 'Request' }] });
  return seen;
}

async function noHorizontalScroll(page, label) {
  const overflow = await page.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  check(overflow <= 0, `${label}: нет горизонтальной прокрутки (${overflow})`);
}

// ---------------------------------------------------------------------------
// 1. Настоящий процесс
// ---------------------------------------------------------------------------

async function realProcess() {
  console.log('1. Настоящий процесс server/index.js');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'cube-coach-check-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js'), '--no-open'], {
    cwd: ROOT,
    env: { ...process.env, CUBE_COACH_NO_OPEN: '1', CUBE_COACH_DATA_DIR: dataDir, CUBE_COACH_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  try {
    const end = Date.now() + 8000;
    while (!output.includes(`${BASE}/setup`) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    check(output.includes(`${BASE}/setup`), 'печатает адрес страницы настройки');

    const page = await fetch(`${BASE}/setup`);
    check(page.status === 200, `GET /setup → ${page.status}`);
    check(/default-src 'self'/.test(page.headers.get('content-security-policy') || ''), 'CSP на странице');
    const status = await (await fetch(`${BASE}/api/status`)).json();
    check(status.configured === false && status.state === 'not-configured', 'GET /api/status → не подключён');

    const suggested = suggestWebAppUrl(ROOT);
    const notFound = await probeWebApp(suggested || 'https://me.github.io/cube-coach-bot/', {
      fetchImpl: async () => sitePage(404, '<title>Site not found · GitHub Pages</title>'),
    });
    await withBrowser(async (p) => {
      const probes = await stubWebAppCheck(p, notFound);
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor('document.getElementById("status").dataset.state === "not-configured"');
      check(await text(p, 'status-label') === 'Не подключён', 'метка состояния «Не подключён»');
      if (suggested) {
        // Подставленный адрес GitHub Pages — не обещание: страница сразу проверяет его.
        await p.waitFor('document.getElementById("url-msg").classList.contains("is-warn")');
        const msg = await text(p, 'url-msg');
        check(await p.eval('document.getElementById("webapp-url").value') === suggested, 'подставлен адрес GitHub Pages');
        check(probes.length === 1 && probes[0].includes(JSON.stringify(suggested).slice(1, -1)), `страница проверила подставленный адрес (${probes.length})`);
        check(/пока не открывается/.test(msg) && /Settings → Pages/.test(msg) && /добавить адрес позже/.test(msg), 'предупреждение, если тренажёр там не открывается: ' + msg);
        check(!/оставьте как есть/.test(msg), 'не советует «оставить как есть» непроверенный адрес');
        check(await text(p, 'submit-label') === 'Всё равно сохранить и запустить', 'кнопка честно говорит «всё равно сохранить»');
        check(await p.eval('document.getElementById("webapp-url").getAttribute("aria-invalid")') === null, 'это не ошибка ввода (aria-invalid нет)');
      }
      check(await visible(p, 'setup-form'), 'форма видна');
      check(!(await visible(p, 'btn-forget')), 'кнопки управления скрыты, пока бота нет');
      check(await masked(p), 'токен скрыт точками');
      check(await p.eval('document.getElementById("token").type') === 'text', 'поле токена не password — браузер не предложит сохранить его как пароль');
      check(await p.eval('document.getElementById("local-app").textContent') === `${BASE}/app/`, 'ссылка на локальное превью Mini App');
      await noHorizontalScroll(p, '390 px');
      await p.screenshot(shot('390'));
      await p.screenshot(shot('390-full'), { fullPage: true });

      // Проверка токена при вводе.
      await setValue(p, '#token', '123:abc');
      await blur(p);
      check(/двоеточия|цифры|короткий/.test(await text(p, 'token-msg')), 'подсказка при неверном токене: ' + await text(p, 'token-msg'));
      check(await p.eval('document.getElementById("token").getAttribute("aria-invalid")') === 'true', 'aria-invalid на неверном токене');
      await setValue(p, '#token', TOKEN);
      check(/Похоже на токен/.test(await text(p, 'token-msg')), 'правильный формат отмечен');

      // Показать / скрыть.
      await p.click('#toggle-token');
      check(!(await masked(p)), '«Показать» открывает токен');
      check(await p.eval('document.getElementById("toggle-token").getAttribute("aria-pressed")') === 'true', 'aria-pressed у переключателя');
      await p.click('#toggle-token');
      check(await masked(p), '«Скрыть» прячет токен');

      // Вставка всего сообщения BotFather — остаётся только токен.
      await setValue(p, '#token', '');
      await p.eval(`(() => {
        const dt = new DataTransfer();
        dt.setData('text/plain', 'Done! Use this token to access the HTTP API:\\n${TOKEN}\\nKeep your token secure');
        document.getElementById('token').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      })()`);
      check(await p.eval('document.getElementById("token").value') === TOKEN, 'из вставленного сообщения извлечён только токен');

      // Адрес Mini App.
      await setValue(p, '#webapp-url', 'http://127.0.0.1:8787/app/');
      await blur(p);
      check(/только на вашем компьютере/.test(await text(p, 'url-msg')), 'объясняет, что локальный адрес Telegram не откроет');
      await setValue(p, '#webapp-url', '');
      await blur(p);
      check(await text(p, 'submit-label') === 'Проверить и запустить', 'пустой адрес — обычная кнопка');

      // Неверный токен уходит на сервер? Нет — форма не отправляется.
      await setValue(p, '#token', 'не токен');
      await p.click('#submit');
      await p.sleep(150);
      check(await p.eval('document.activeElement && document.activeElement.id') === 'token', 'при ошибке фокус возвращается в поле токена');

      await p.open(`${BASE}/setup`, { width: 1280, height: 800, mobile: false, dpr: 1 });
      await p.waitFor('document.getElementById("status").dataset.state === "not-configured"');
      await noHorizontalScroll(p, '1280 px');
      await p.screenshot(shot('1280'));

      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      await p.sleep(100);
      const bg = await p.eval('getComputedStyle(document.body).backgroundColor');
      check(bg !== 'rgb(243, 245, 250)', `тёмная тема меняет фон (${bg})`);
      await p.screenshot(shot('1280-dark'));
      await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor('document.getElementById("status").dataset.state === "not-configured"');
      await p.screenshot(shot('390-dark'));
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

      check(p.errors.length === 0, 'нет ошибок в консоли (в том числе CSP): ' + JSON.stringify(p.errors));
    });
  } finally {
    child.kill('SIGTERM');
    const code = await exited;
    check(code === 0, `процесс завершился по SIGTERM с кодом ${code}`);
    await rm(dataDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 2. Сервер с поддельным Telegram: состояния «Работает», «Остановлен», «Ошибка»
// ---------------------------------------------------------------------------

async function withFakeTelegram() {
  console.log('2. Сервер с поддельным Telegram (офлайн)');
  const dataDir = await mkdtemp(path.join(tmpdir(), 'cube-coach-check-'));
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const app = await startServer({ port: PORT, dataDir, fetchImpl: fake.fetch });
  try {
    await withBrowser(async (p) => {
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor('document.getElementById("status").dataset.state === "not-configured"');
      await setValue(p, '#token', TOKEN);
      await setValue(p, '#webapp-url', APP);
      await p.click('#submit');
      await p.waitFor('document.getElementById("status").dataset.state === "running"', 8000);
      check(await text(p, 'status-label') === 'Работает', 'после проверки — «Работает»');
      check(await p.eval('document.getElementById("token").value') === '', 'поле токена очищено после сохранения');
      check(!(await p.eval(`document.documentElement.outerHTML.includes(${JSON.stringify(TOKEN)})`)), 'токена нет в странице');
      check(await p.eval('document.getElementById("bot-link").href') === 'https://t.me/test_cube_coach_bot', 'ссылка «Открыть бота в Telegram»');
      check(await text(p, 'bot-username') === '@test_cube_coach_bot', '@username бота');
      check((await text(p, 'fact-token')).includes(TOKEN.slice(-4)), 'маска токена');
      check(!(await visible(p, 'setup-form')), 'форма свёрнута, когда бот подключён');
      check(await visible(p, 'btn-stop') && await visible(p, 'btn-replace') && await visible(p, 'btn-forget'), 'кнопки «Остановить», «Заменить токен», «Забыть токен»');
      check(await p.eval('document.getElementById("status-announce").getAttribute("aria-live")') === 'polite', 'aria-live для состояния');
      await p.screenshot(shot('running-390'));

      await p.open(`${BASE}/setup`, { width: 1280, height: 800, mobile: false, dpr: 1 });
      await p.waitFor('document.getElementById("status").dataset.state === "running"');
      await p.screenshot(shot('running-1280'));

      // «Заменить токен» открывает форму с необязательным полем.
      await p.click('#btn-replace');
      check(await visible(p, 'setup-form'), '«Заменить токен» открывает форму');
      check(await p.eval('document.activeElement.id') === 'token', 'фокус в поле токена');
      check(await p.eval('document.getElementById("webapp-url").value') === APP, 'адрес Mini App подставлен');
      await p.click('#cancel-edit');
      check(!(await visible(p, 'setup-form')), '«Отмена» сворачивает форму');

      // Остановить.
      await p.click('#btn-stop');
      await p.waitFor('document.getElementById("status").dataset.state === "stopped"');
      check(await visible(p, 'btn-start'), 'после остановки — кнопка «Запустить»');
      await p.screenshot(shot('stopped-1280'));

      // Конфликт 409 → ошибка и кнопка «Отключить webhook».
      fake.on('getUpdates', () => apiError(409, "Conflict: can't use getUpdates method while webhook is active"));
      await p.click('#btn-start');
      await p.waitFor('document.getElementById("status").dataset.state === "error"', 8000);
      check(await visible(p, 'btn-webhook'), 'при конфликте видна кнопка «Отключить webhook»');
      check(await p.eval('document.getElementById("btn-webhook").classList.contains("btn-primary")'), '«Отключить webhook» — главная кнопка при конфликте');
      check(await p.eval(`(() => {
        const a = document.getElementById('btn-webhook').getBoundingClientRect();
        const b = document.getElementById('btn-start').getBoundingClientRect();
        return a.top < b.top || (a.top === b.top && a.left < b.left);
      })()`), '«Отключить webhook» стоит первой');
      check(/webhook/.test(await text(p, 'status-error')), 'объяснение конфликта: ' + await text(p, 'status-error'));
      check(fake.callsOf('deleteWebhook').length === 0, 'webhook не отключается без нажатия');
      await p.screenshot(shot('conflict-1280'));
      await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor('document.getElementById("status").dataset.state === "error"');
      await p.screenshot(shot('conflict-390'));

      fake.off('getUpdates');
      await p.click('#btn-webhook');
      await p.waitFor('document.getElementById("status").dataset.state === "running"', 8000);
      check(fake.callsOf('deleteWebhook').length === 1, '«Отключить webhook» → deleteWebhook и снова «Работает»');

      // Забыть токен — через диалог подтверждения.
      await p.click('#btn-forget');
      await p.waitFor('document.getElementById("forget-dialog").open');
      await p.screenshot(shot('forget-dialog-390'));
      await p.click('#forget-dialog button[value="cancel"]');
      await p.sleep(100);
      check(await state(p) === 'running', '«Отмена» в диалоге ничего не удаляет');
      await p.click('#btn-forget');
      await p.waitFor('document.getElementById("forget-dialog").open');
      await p.click('#forget-dialog button[value="confirm"]');
      await p.waitFor('document.getElementById("status").dataset.state === "not-configured"', 8000);
      check(await visible(p, 'setup-form'), 'после «Забыть токен» снова видна форма');

      check(p.errors.length === 0, 'нет ошибок в консоли: ' + JSON.stringify(p.errors));
    });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

try {
  await realProcess();
  await withFakeTelegram();
} catch (err) {
  failures.push(String(err && err.stack || err));
  console.error(err);
}

if (failures.length) {
  console.log(`\nНе прошло проверок: ${failures.length}`);
  process.exit(1);
}
console.log('\nВсе проверки страницы настройки прошли. Скриншоты: .tmp/setup-*.png');
process.exit(0);
