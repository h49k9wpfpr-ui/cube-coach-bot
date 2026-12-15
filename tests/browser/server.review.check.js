// Проверка адреса Mini App на странице настройки в настоящем Chrome (headless).
//   node tests/browser/server.review.check.js
// Сервер в этом процессе (порт 8836) с поддельным Telegram и поддельными «сайтами» — офлайн:
// fetch подменён целиком, ни Telegram, ни GitHub не получают ни одного запроса.
// Проверяет: подставленный адрес GitHub Pages сразу проверяется (и не называется подходящим, если
// там 404), рабочий адрес отмечается ✓, сохранение с неоткрывающимся адресом — только после
// предупреждения («Всё равно сохранить и запустить»), предупреждение в карточке состояния и его
// исчезновение, когда сайт заработал; 320 px, тёмная тема, «уменьшить движение», диктор.
// Скриншоты — .tmp/setup-review-*.png. Код выхода 1 — если что-то не так.

import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { startServer } from '../../server/index.js';
import { suggestWebAppUrl } from '../../server/config.js';
import { createFakeTelegram, page as sitePage, APP_PAGE, TOKEN } from '../server/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, '.tmp');
const PORT = 8836;
const BASE = `http://127.0.0.1:${PORT}`;
const GOOD = 'https://cube.example.org/app/';
const BAD = 'https://bad.example.org/app/';

const failures = [];
function check(cond, message) {
  console.log((cond ? '  ✔ ' : '  ✖ ') + message);
  if (!cond) failures.push(message);
}

const shot = (name) => path.join(OUT, `setup-review-${name}.png`);
const js = (v) => JSON.stringify(v);
const stateIs = (s) => `document.getElementById("status").dataset.state === ${js(s)}`;
const text = (p, id) => p.eval(`document.getElementById(${js(id)}).textContent`);
const hasClass = (p, id, cls) => p.eval(`document.getElementById(${js(id)}).classList.contains(${js(cls)})`);
const visible = (p, id) => p.eval(`(() => { const e = document.getElementById(${js(id)}); return !!e && !e.hidden && e.getClientRects().length > 0; })()`);
const exists = (f) => stat(f).then(() => true, () => false);

async function setValue(p, selector, value) {
  await p.click(selector);
  await p.eval(`(() => { const e = document.querySelector(${js(selector)}); e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  if (value) await p.type(value);
}

async function noHorizontalScroll(p, label) {
  const overflow = await p.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  check(overflow <= 0, `${label}: нет горизонтальной прокрутки (${overflow})`);
}

/** Контраст текста предупреждения с его фоном (WCAG: не меньше 4,5). */
async function contrast(p, id) {
  return p.eval(`(() => {
    const e = document.getElementById(${js(id)});
    const cs = getComputedStyle(e);
    const rgb = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const a = lum(rgb(cs.color));
    const b = lum(rgb(cs.backgroundColor));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  })()`);
}

async function main() {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'cube-coach-review-'));
  const suggested = suggestWebAppUrl();
  let badLive = false;
  const fake = createFakeTelegram()
    .site(BAD, () => (badLive ? sitePage(200, APP_PAGE) : sitePage(404, '<title>Site not found</title>')));
  if (suggested) fake.site(suggested, () => sitePage(404, '<title>Site not found · GitHub Pages</title>'));
  fake.longPollMs = Infinity;
  const app = await startServer({
    port: PORT, dataDir, fetchImpl: fake.fetch, webAppProbe: { recheckBadMs: 500 },
  });
  try {
    await withBrowser(async (p) => {
      await p.send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: 'light' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ] });
      await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor(stateIs('not-configured'));

      if (suggested) {
        console.log('1. Подставленный адрес GitHub Pages сразу проверяется');
        await p.waitFor('document.getElementById("url-msg").classList.contains("is-warn")');
        const msg = await text(p, 'url-msg');
        check(/^Подставили адрес вашего GitHub Pages, но тренажёр там пока не открывается/.test(msg), 'честно: тренажёр там пока не открывается');
        check(/ошибка 404/.test(msg) && /Settings → Pages/.test(msg) && /GitHub Actions/.test(msg), 'причина и как включить Pages: ' + msg);
        check(/добавить адрес позже/.test(msg), 'можно оставить поле пустым и добавить адрес позже');
        check(!/оставьте как есть/.test(msg), 'нет совета «оставить как есть»');
        check(fake.pageRequests.filter((r) => r.url === suggested).length === 1, 'один запрос к сайту (через программу, не из браузера)');
        check(await text(p, 'submit-label') === 'Всё равно сохранить и запустить', 'главная кнопка: «Всё равно сохранить и запустить»');
        check(await p.eval('document.getElementById("webapp-url").getAttribute("aria-invalid")') === null, 'не ошибка ввода: aria-invalid нет');
        check(await p.eval('document.getElementById("webapp-url").getAttribute("aria-describedby").split(" ").includes("url-msg")'), 'поле связано с предупреждением (диктор прочитает)');
        check(await contrast(p, 'url-msg') >= 4.5, `контраст предупреждения ≥ 4,5 (${(await contrast(p, 'url-msg')).toFixed(1)})`);
        await p.eval('document.getElementById("webapp-url").scrollIntoView({ block: "center" })');
        await p.screenshot(shot('suggested-404-390'));
        await p.open(`${BASE}/setup`, { width: 320, height: 640, mobile: true });
        await p.waitFor('document.getElementById("url-msg").classList.contains("is-warn")');
        await noHorizontalScroll(p, '320 px');
        const submitH = await p.eval('document.getElementById("submit").getBoundingClientRect().height');
        check(submitH >= 44, `кнопка сохранения не ниже 44 px (${submitH})`);
        await p.eval('document.getElementById("webapp-url").scrollIntoView({ block: "center" })');
        await p.screenshot(shot('suggested-404-320'));
        await p.send('Emulation.setEmulatedMedia', { features: [
          { name: 'prefers-color-scheme', value: 'dark' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ] });
        await p.sleep(100);
        check(await contrast(p, 'url-msg') >= 4.5, `тёмная тема: контраст ≥ 4,5 (${(await contrast(p, 'url-msg')).toFixed(1)})`);
        await p.screenshot(shot('suggested-404-320-dark'));
        await p.send('Emulation.setEmulatedMedia', { features: [
          { name: 'prefers-color-scheme', value: 'light' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ] });
        await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
        await p.waitFor(stateIs('not-configured'));
      } else {
        console.log('1. (адреса GitHub Pages для подстановки нет — шаг пропущен)');
      }

      console.log('2. Рабочий адрес — проверен и отмечен');
      await setValue(p, '#webapp-url', GOOD);
      check(await text(p, 'url-msg') === '', 'пока печатаешь — без поспешных выводов');
      check(await text(p, 'submit-label') === 'Проверить и запустить', 'обычная кнопка, пока адрес не проверен');
      await p.eval('document.activeElement.blur()');
      await p.waitFor('document.getElementById("url-msg").classList.contains("is-ok")');
      check(await text(p, 'url-msg') === 'Тренажёр открывается по этому адресу ✓', 'после ухода из поля: «Тренажёр открывается по этому адресу ✓»');
      check(await text(p, 'submit-label') === 'Проверить и запустить', 'кнопка обычная');

      console.log('3. Адрес с 404 и сразу «Enter»: сервер не сохраняет, а предупреждает');
      await setValue(p, '#token', TOKEN);
      await setValue(p, '#webapp-url', BAD);
      const menuBefore = fake.callsOf('setChatMenuButton').length;
      await p.eval('document.getElementById("setup-form").requestSubmit()');  // Enter в поле — без ухода из него
      await p.waitFor('document.getElementById("url-msg").classList.contains("is-warn")', 8000);
      const msg3 = await text(p, 'url-msg');
      check(/^Тренажёр по этому адресу не открывается: сайт отвечает «страница не найдена» \(ошибка 404\)/.test(msg3), 'понятная причина: ' + msg3);
      check(!/GitHub/.test(msg3), 'для адреса не на GitHub — без советов про GitHub');
      check(await p.eval('document.activeElement.id') === 'webapp-url', 'фокус в поле адреса');
      check(await text(p, 'submit-label') === 'Всё равно сохранить и запустить', 'кнопка сменилась на «Всё равно сохранить и запустить»');
      check(await p.eval(stateIs('not-configured')), 'ничего не сохранено: бот не подключён');
      check(!(await exists(path.join(dataDir, 'config.json'))), 'файла настроек нет');
      check(fake.callsOf('setChatMenuButton').length === menuBefore, 'кнопку меню в Telegram не трогали');
      check(await p.eval('document.getElementById("token").value') === TOKEN, 'токен остаётся в поле');
      await p.screenshot(shot('unreachable-390'));

      console.log('4. Исправил адрес — кнопка снова обычная; вернул — снова «всё равно»');
      await p.type('x');
      check(await text(p, 'submit-label') === 'Проверить и запустить', 'другой адрес — обычная кнопка');
      await p.eval(`(() => { const e = document.getElementById('webapp-url'); e.value = ${js(BAD)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      check(await text(p, 'submit-label') === 'Всё равно сохранить и запустить', 'тот же адрес — снова «всё равно» (предупреждение уже было)');

      console.log('5. «Всё равно сохранить и запустить»');
      await p.click('#submit');
      await p.waitFor(stateIs('running'), 8000);
      check(fake.callsOf('setChatMenuButton').some((c) => c.params.menu_button?.web_app?.url === BAD), 'кнопка меню — с этим адресом');
      await p.waitFor('!document.getElementById("status-webapp").hidden', 8000);
      const warn = await text(p, 'status-webapp');
      check(/^Кнопка тренажёра в Telegram сейчас не работает: сайт отвечает «страница не найдена»/.test(warn), 'в карточке состояния — предупреждение: ' + warn);
      check(/исчезнет само/.test(warn), 'и что оно исчезнет само');
      check(await p.eval('document.querySelector("#fact-app .fact-note")?.textContent') === 'Тренажёр по этому адресу не открывается', 'рядом с адресом — «не открывается»');
      check(await hasClass(p, 'status-webapp', 'alert-warn'), 'предупреждение, а не ошибка');
      await noHorizontalScroll(p, '390 px с предупреждением');
      await p.screenshot(shot('running-warning-390'));
      await p.open(`${BASE}/setup`, { width: 1280, height: 800, mobile: false, dpr: 1 });
      await p.waitFor('!document.getElementById("status-webapp").hidden', 8000);
      await p.screenshot(shot('running-warning-1280'));
      await p.send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: 'dark' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ] });
      await p.open(`${BASE}/setup`, { width: 390, height: 844, mobile: true });
      await p.waitFor('!document.getElementById("status-webapp").hidden', 8000);
      check(await contrast(p, 'status-webapp') >= 4.5, `тёмная тема: контраст предупреждения ≥ 4,5 (${(await contrast(p, 'status-webapp')).toFixed(1)})`);
      await p.screenshot(shot('running-warning-390-dark'));
      await p.send('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: 'light' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ] });

      console.log('6. Сайт заработал — страница сама это видит');
      badLive = true;
      await p.waitFor('document.getElementById("status-webapp").hidden', 12000);
      check(await p.eval('document.querySelector("#fact-app .fact-note")?.textContent') === 'Тренажёр открывается ✓', 'рядом с адресом — «Тренажёр открывается ✓»');
      await p.waitFor('/открывается/.test(document.getElementById("status-announce").textContent)', 3000).catch(() => {});
      check(/Тренажёр по адресу Mini App открывается/.test(await text(p, 'status-announce')), 'диктор сообщил, что тренажёр открывается');
      check(await p.eval(stateIs('running')), 'бот всё это время работает');
      await p.screenshot(shot('running-ok-390'));

      console.log('7. Страница сама в интернет не ходит');
      const external = await p.eval(`performance.getEntriesByType('resource').map((e) => e.name).filter((u) => !u.startsWith(${js(BASE)}))`);
      check(external.length === 0, 'все запросы страницы — к этой программе: ' + js(external));
      check(fake.urls.every((u) => u.startsWith('https://api.telegram.org/')), 'Telegram — только подменённый');

      // Ожидаемая запись сети: 422 «тренажёр не открывается» на шаге 3.
      const expected = (e) => /Failed to load resource: the server responded with a status of 422/.test(e);
      check(p.errors.filter((e) => !expected(e)).length === 0, 'нет ошибок в консоли: ' + js(p.errors.filter((e) => !expected(e))));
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
console.log('\nВсе проверки адреса Mini App на странице настройки прошли. Скриншоты: .tmp/setup-review-*.png');
process.exit(0);
