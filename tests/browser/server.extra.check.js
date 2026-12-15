// Дополнительная (состязательная) проверка страницы настройки в настоящем Chrome (headless).
//   node tests/browser/server.extra.check.js
// Сервер в этом процессе с поддельным Telegram (офлайн), свободный порт.
// Проверяет: токен не в поле пароля (браузер не унесёт его в менеджер паролей), пустую отправку,
// обрыв связи при проверке, адрес Mini App, который Telegram не принял, отозванный токен
// («Заменить токен» — главная и первая кнопка), порядок кнопок для Tab при конфликте,
// «нет сети» при запуске, пропажу и возвращение программы.
// Скриншоты — .tmp/setup-extra-*.png. Код выхода 1 — если что-то не так.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { startServer } from '../../server/index.js';
import { createFakeTelegram, apiError, TOKEN } from '../server/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, '.tmp');
const APP = 'https://me.github.io/cube-coach-bot/';

const failures = [];
function check(cond, message) {
  console.log((cond ? '  ✔ ' : '  ✖ ') + message);
  if (!cond) failures.push(message);
}

const shot = (name) => path.join(OUT, `setup-extra-${name}.png`);
const js = (v) => JSON.stringify(v);
const stateIs = (s) => `document.getElementById("status").dataset.state === ${js(s)}`;
const text = (p, id) => p.eval(`document.getElementById(${js(id)}).textContent`);
const visible = (p, id) => p.eval(`(() => { const e = document.getElementById(${js(id)}); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);
const firstAction = (p) => p.eval(`[...document.getElementById('status-actions').children].find((b) => b.tagName === 'BUTTON' && !b.hidden)?.id`);
const isPrimary = (p, id) => p.eval(`document.getElementById(${js(id)}).classList.contains('btn-primary')`);
const masked = (p) => p.eval(`(() => {
  const e = document.getElementById('token');
  return e.type === 'password' || getComputedStyle(e).webkitTextSecurity === 'disc';
})()`);
const passwordFields = (p) => p.eval('document.querySelectorAll(\'input[type="password"]\').length');

async function setValue(p, selector, value) {
  await p.click(selector);
  await p.eval(`(() => { const e = document.querySelector(${js(selector)}); e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  if (value) await p.type(value);
}

const neverAnswers = (params, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
});

async function main() {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'cube-coach-extra-'));
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  let app = await startServer({ port: 0, dataDir, fetchImpl: fake.fetch });
  const port = app.port;
  const base = `http://127.0.0.1:${port}`;
  try {
    await withBrowser(async (p) => {
      // «Уменьшить движение»: страница прокручивает сразу, без анимации (и клики не промахиваются).
      await p.send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: 'light' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ] });
      console.log('0. Скрипт не загрузился: обычная отправка формы не уносит токен в адрес');
      await p.send('Emulation.setScriptExecutionDisabled', { value: true });
      await p.open(`${base}/setup`, { width: 390, height: 844, mobile: true });
      await p.sleep(200);
      await p.click('#token');
      await p.type(TOKEN);
      await p.click('#submit');
      await p.sleep(600);
      await p.send('Emulation.setScriptExecutionDisabled', { value: false });
      const href = decodeURIComponent(await p.eval('location.href'));
      check(!href.includes(TOKEN.split(':')[1]), 'токена нет в адресе страницы (и в истории браузера)');
      check(fake.calls.length === 0, 'и в Telegram ничего не ушло');

      await p.open(`${base}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor(stateIs('not-configured'));
      check(await p.eval('document.getElementById("token").value') === '', 'после перезагрузки поле пустое');

      console.log('1. Поле токена и пустая отправка');
      check(await p.eval("CSS.supports('-webkit-text-security', 'disc')"), 'Chrome умеет CSS-маску');
      check(await passwordFields(p) === 0, 'на странице нет полей пароля (менеджер паролей не предложит сохранить токен)');
      check(await masked(p), 'токен закрыт точками');
      await p.click('#submit');
      await p.sleep(150);
      check(/Вставьте токен/.test(await text(p, 'token-msg')), 'пустая отправка — подсказка вставить токен');
      check(await p.eval('document.activeElement.id') === 'token', 'фокус в поле токена');
      check(fake.calls.length === 0, 'в Telegram ничего не ушло');

      console.log('2. Адрес этого компьютера по https');
      await setValue(p, '#webapp-url', 'https://127.0.0.1/app/');
      await p.eval('document.activeElement.blur()');
      await p.sleep(50);
      check(/только на вашем компьютере/.test(await text(p, 'url-msg')), 'объясняет и для https://127.0.0.1');
      await setValue(p, '#webapp-url', '');

      console.log('3. Обрыв связи при проверке токена');
      fake.on('getMe', () => { throw new TypeError('fetch failed'); });
      await setValue(p, '#token', TOKEN);
      await p.click('#toggle-token');                       // человек открыл токен, чтобы проверить
      await p.click('#submit');
      await p.waitFor('!document.getElementById("form-error").hidden', 8000);
      check(/интернет/.test(await text(p, 'form-error')), 'понятная ошибка: ' + await text(p, 'form-error'));
      check(await p.eval('document.getElementById("token").value') === TOKEN, 'токен остаётся в поле — можно повторить');
      check(await p.eval('document.getElementById("submit").disabled') === false, 'кнопка снова доступна');
      fake.off('getMe');

      console.log('4. Telegram не принял адрес Mini App');
      fake.on('setChatMenuButton', () => apiError(400, 'Bad Request: WEB_APP_URL_INVALID'));
      fake.on('getUpdates', neverAnswers);
      await setValue(p, '#webapp-url', APP);
      await p.click('#submit');
      await p.waitFor(stateIs('running'), 8000);
      const y1 = await p.eval('scrollY');
      await p.sleep(120);
      check(await p.eval('scrollY') === y1 && await p.eval('document.getElementById("status").getBoundingClientRect().top') < 50,
        'при «уменьшить движение» прокрутка к состоянию мгновенная');
      check(await masked(p), 'после сохранения токен снова скрыт');
      check(await p.eval('document.getElementById("token").value') === '', 'поле токена пустое');
      check(await passwordFields(p) === 0, 'полей пароля так и нет');
      await p.waitFor('!document.getElementById("status-warning").hidden', 8000);
      check(/не принял адрес Mini App/.test(await text(p, 'status-warning')), 'видна подсказка: ' + await text(p, 'status-warning'));
      await p.screenshot(shot('webapp-rejected-390'));
      fake.off('setChatMenuButton');

      console.log('5. Токен отозвали: главная кнопка — «Заменить токен»');
      fake.on('getUpdates', () => apiError(401, 'Unauthorized'));
      await p.click('#btn-stop');
      await p.waitFor(stateIs('stopped'));
      await p.click('#btn-start');
      await p.waitFor(stateIs('error'), 8000);
      check(/Токен не подходит/.test(await text(p, 'status-error')), 'объяснение: ' + await text(p, 'status-error'));
      check(await firstAction(p) === 'btn-replace', '«Заменить токен» — первая кнопка и в порядке Tab');
      check(await isPrimary(p, 'btn-replace'), '«Заменить токен» — главная (синяя)');
      check(!(await isPrimary(p, 'btn-start')), '«Запустить» — второстепенная');
      check(!(await visible(p, 'btn-webhook')), 'кнопки «Отключить webhook» нет');
      await p.screenshot(shot('token-rejected-390'));
      await p.click('#btn-replace');
      check(await visible(p, 'setup-form') && await p.eval('document.activeElement.id') === 'token', 'форма открыта, фокус в поле токена');
      await p.click('#cancel-edit');

      console.log('6. Конфликт: «Отключить webhook» первая и в разметке');
      fake.on('getUpdates', () => apiError(409, "Conflict: can't use getUpdates method while webhook is active"));
      await p.click('#btn-start');
      await p.waitFor('document.getElementById("btn-webhook").hidden === false', 8000);
      check(await firstAction(p) === 'btn-webhook', '«Отключить webhook» — первая в порядке Tab');
      check(await isPrimary(p, 'btn-webhook') && !(await isPrimary(p, 'btn-replace')), 'главная — только она');
      fake.on('getUpdates', neverAnswers);
      await p.click('#btn-webhook');
      await p.waitFor(stateIs('running'), 8000);
      check(await firstAction(p) === 'btn-stop', 'после исправления порядок обычный');
      check(fake.callsOf('deleteWebhook').length === 1, 'deleteWebhook — один раз, по нажатию');

      console.log('7. Нет сети при запуске');
      await p.click('#btn-stop');
      await p.waitFor(stateIs('stopped'));
      fake.on('getMe', () => { throw new TypeError('fetch failed'); });
      await p.click('#btn-start');
      await p.waitFor(stateIs('starting'), 8000);
      check(await text(p, 'status-label') === 'Запускается…', 'метка «Запускается…»');
      check(/Нет связи с Telegram/.test(await text(p, 'status-warning')), 'предупреждение про связь');
      check(await visible(p, 'btn-stop'), 'можно остановить');
      await p.screenshot(shot('starting-390'));
      fake.off('getMe');
      await p.click('#btn-stop');
      await p.waitFor(stateIs('stopped'));

      console.log('8. Программа закрылась и снова открылась');
      await app.close();
      await p.waitFor(stateIs('offline'), 8000);
      check(/не отвечает/.test(await text(p, 'status-text')), 'понятно, что программа не отвечает');
      check(!(await visible(p, 'btn-start')), 'кнопки управления спрятаны');
      await p.screenshot(shot('offline-390'));
      app = await startServer({ port, dataDir, fetchImpl: fake.fetch });
      await app.manager.boot();
      await p.waitFor(stateIs('running'), 8000);
      check(true, 'страница сама увидела, что бот снова работает');

      // Ожидаемые записи сети: 502 при обрыве связи (шаг 3) и отказ соединения, пока программы нет (шаг 8).
      const expected = (e) => /Failed to load resource: (the server responded with a status of 502|net::ERR_CONNECTION_REFUSED)/.test(e);
      check(p.errors.filter((e) => !expected(e)).length === 0, 'нет ошибок в консоли: ' + js(p.errors.filter((e) => !expected(e))));
      check(p.errors.some(expected), 'а ожидаемые сетевые записи действительно были (проверка не слепая)');
    });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (err) {
  failures.push(String((err && err.stack) || err));
  console.error(err);
}

if (failures.length) {
  console.log(`\nНе прошло проверок: ${failures.length}`);
  process.exit(1);
}
console.log('\nВсе дополнительные проверки страницы настройки прошли. Скриншоты: .tmp/setup-extra-*.png');
process.exit(0);
