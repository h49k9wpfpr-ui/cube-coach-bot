// Проверка адреса Mini App: открывается ли по нему тренажёр (а не 404 GitHub Pages).
// Всё офлайн: «сайты» и Telegram отвечают из подменённого fetch (helpers.js).

import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  probeWebApp, localAppTitle, looksLikeApp, APP_TITLE, WEBAPP_CHECK_TIMEOUT_MS,
} from '../../server/webapp-check.js';
import { createBotManager } from '../../server/bot.js';
import { createConfigStore } from '../../server/config.js';
import { startServer } from '../../server/index.js';
import {
  TOKEN, BAD_TOKEN, APP_PAGE, page, createFakeTelegram, captureLog, tempDir, waitFor, request, post,
} from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = 'https://me.github.io/cube-coach-bot/';
const OTHER = 'https://cube.example.org/app/';

const hang = ({ signal }) => new Promise((resolve, reject) => {
  signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
});
const netError = (code) => () => {
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error(code), { code });
  throw err;
};
const redirect = (location, status = 301) => () => new Response(null, { status, headers: { Location: location } });

// ---------------------------------------------------------------------------
// probeWebApp
// ---------------------------------------------------------------------------

test('тренажёр открывается: ok, один GET без автоматических редиректов', async () => {
  const fake = createFakeTelegram();
  const r = await probeWebApp(APP, { fetchImpl: fake.fetch });
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'ok');
  assert.equal(r.status, 200);
  assert.match(r.message, /открывается/);
  assert.equal(r.warning, '');
  assert.deepEqual(fake.pageRequests.map((x) => [x.url, x.method, x.redirect]), [[APP, 'GET', 'manual']]);
  assert.equal(fake.calls.length, 0, 'в Telegram ничего не ушло');
});

test('тренажёр узнаётся по заголовку из webapp/index.html или по его загрузчику', async () => {
  const title = localAppTitle();
  assert.ok(title && title.length > 3, `заголовок тренажёра прочитан: ${title}`);
  const html = await fs.readFile(path.join(ROOT, 'webapp', 'index.html'), 'utf8');
  assert.equal(looksLikeApp(html, [title]), true, 'настоящий index.html узнаётся');
  assert.equal(looksLikeApp(APP_PAGE, [APP_TITLE]), true);
  assert.equal(looksLikeApp('<title>Новое имя</title><script src="js/app.js"></script>'
    + '<script>s.src="https://telegram.org/js/telegram-web-app.js"</script>', ['Старое имя']), true,
  'опубликована версия с другим заголовком — всё равно тренажёр');
  assert.equal(looksLikeApp('<title>Site not found · GitHub Pages</title>'), false);
  assert.equal(looksLikeApp('<title>My Vue app</title><div id="app"></div><script src="/js/app.js"></script>'), false,
    'чужое приложение с js/app.js — не тренажёр');
  assert.equal(looksLikeApp('<title>Кубик:&nbsp;учимся   собирать</title>', [APP_TITLE]), true, 'пробелы и &nbsp;');
});

test('тренажёр узнаётся по постоянной метке application-name, даже с другим заголовком', async () => {
  const html = await fs.readFile(path.join(ROOT, 'webapp', 'index.html'), 'utf8');
  assert.match(html, /<meta name="application-name" content="cube-coach">/, 'метка есть в webapp/index.html');
  assert.equal(looksLikeApp('<title>Совсем новое имя</title><meta name="application-name" content="cube-coach">', ['Старое имя']), true);
  assert.equal(looksLikeApp("<meta content='cube-coach' name='application-name'/><title>X</title>", ['Y']), true, 'порядок атрибутов и кавычки');
  assert.equal(looksLikeApp('<title>X</title><meta name="application-name" content="cube-coach-fork">', ['Y']), false, 'чужая метка');
  assert.equal(looksLikeApp('<title>X</title><meta name="description" content="cube-coach">', ['Y']), false, 'другое мета-поле');
});

test('404 на GitHub Pages: понятная причина и как включить Pages', async () => {
  const fake = createFakeTelegram().site(APP, () => page(404, '<title>Site not found · GitHub Pages</title>'));
  const r = await probeWebApp(APP, { fetchImpl: fake.fetch });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'not-found');
  assert.equal(r.status, 404);
  assert.match(r.reason, /«страница не найдена» \(ошибка 404\)/);
  assert.match(r.advice, /Settings → Pages/);
  assert.match(r.advice, /GitHub Actions/);
  assert.match(r.message, /^Тренажёр по этому адресу не открывается: сайт отвечает «страница не найдена»/);
  assert.match(r.warning, /^Кнопка тренажёра в Telegram сейчас не работает/);
  assert.match(r.warning, /исчезнет само/);
});

test('404 не на GitHub: совет открыть адрес в браузере, без GitHub', async () => {
  const fake = createFakeTelegram().site(OTHER, () => page(404));
  const r = await probeWebApp(OTHER, { fetchImpl: fake.fetch });
  assert.equal(r.kind, 'not-found');
  assert.doesNotMatch(r.advice, /GitHub/);
  assert.match(r.advice, /Откройте адрес в браузере/);
});

test('ошибка сервера, чужая страница, не HTML', async () => {
  const fake = createFakeTelegram()
    .site('https://a.example.org/', () => page(503))
    .site('https://b.example.org/', () => page(200, '<!doctype html><title>Мой блог</title><p>Привет</p>'))
    .site('https://c.example.org/', () => new Response('{"a":1}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const a = await probeWebApp('https://a.example.org/', { fetchImpl: fake.fetch });
  assert.equal(a.kind, 'http-error');
  assert.match(a.reason, /503/);
  const b = await probeWebApp('https://b.example.org/', { fetchImpl: fake.fetch });
  assert.equal(b.kind, 'other-site');
  assert.match(b.reason, /другая страница/);
  const c = await probeWebApp('https://c.example.org/', { fetchImpl: fake.fetch });
  assert.equal(c.kind, 'other-site');
});

test('редиректы: https → https — следуем; на http или этот компьютер — нет; по кругу — стоп', async () => {
  const fake = createFakeTelegram()
    .site('https://me.github.io/cube-coach-bot', redirect(APP))
    .site('https://x.example.org/', redirect('http://x.example.org/'))
    .site('https://y.example.org/', redirect('https://127.0.0.1:8877/setup', 302))
    .site('https://loop.example.org/', redirect('/again/'))
    .site('https://loop.example.org/again/', redirect('/'));
  const ok = await probeWebApp('https://me.github.io/cube-coach-bot', { fetchImpl: fake.fetch });
  assert.equal(ok.kind, 'ok', 'адрес без «/» на конце (GitHub Pages перенаправляет)');
  assert.equal((await probeWebApp('https://x.example.org/', { fetchImpl: fake.fetch })).kind, 'insecure-redirect');
  const local = await probeWebApp('https://y.example.org/', { fetchImpl: fake.fetch });
  assert.equal(local.kind, 'insecure-redirect');
  assert.ok(!fake.pageRequests.some((x) => x.url.includes('127.0.0.1')), 'на этот компьютер не пошли');
  const before = fake.pageRequests.length;
  assert.equal((await probeWebApp('https://loop.example.org/', { fetchImpl: fake.fetch })).kind, 'too-many-redirects');
  assert.ok(fake.pageRequests.length - before <= 6, 'не больше 6 запросов');
});

test('сайт молчит или тянет тело: таймаут, а не зависание', async () => {
  const fake = createFakeTelegram()
    .site('https://slow.example.org/', hang)
    .site('https://drip.example.org/', () => new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('<!doctype html><title>')); },  // и больше ничего
    }), { status: 200, headers: { 'Content-Type': 'text/html' } }));
  for (const url of ['https://slow.example.org/', 'https://drip.example.org/']) {
    const started = Date.now();
    const r = await probeWebApp(url, { fetchImpl: fake.fetch, timeoutMs: 80 });
    assert.equal(r.kind, 'timeout', url);
    assert.ok(Date.now() - started < 1500, `${url}: ${Date.now() - started} мс`);
    assert.match(r.reason, new RegExp(`${Math.round(WEBAPP_CHECK_TIMEOUT_MS / 1000)} секунд`));
  }
});

test('огромная страница читается не целиком', async () => {
  let sent = 0;
  const fake = createFakeTelegram().site('https://big.example.org/', () => new Response(new ReadableStream({
    pull(c) {
      if (sent > 50 * 1024 * 1024) return c.close();
      const chunk = new Uint8Array(64 * 1024).fill(65);
      sent += chunk.length;
      c.enqueue(chunk);
    },
  }), { status: 200, headers: { 'Content-Type': 'text/html' } }));
  const r = await probeWebApp('https://big.example.org/', { fetchImpl: fake.fetch });
  assert.equal(r.kind, 'other-site');
  assert.ok(sent < 2 * 1024 * 1024, `прочитано ${sent} байт`);
});

test('ошибки сети: нет такого сайта, плохой сертификат, прочее; исключений нет', async () => {
  const cases = [
    [netError('ENOTFOUND'), 'dns', /не нашлось/],
    [netError('CERT_HAS_EXPIRED'), 'tls', /сертификат/],
    [netError('ERR_TLS_CERT_ALTNAME_INVALID'), 'tls', /сертификат/],
    [netError('ECONNREFUSED'), 'network', /связаться/],
    [() => { throw new Error('boom'); }, 'network', /связаться/],
  ];
  for (const [fn, kind, re] of cases) {
    const r = await probeWebApp(APP, { fetchImpl: async () => fn() });
    assert.equal(r.kind, kind);
    assert.match(r.reason, re);
  }
  const sync = await probeWebApp(APP, { fetchImpl: () => { throw new Error('sync'); } });
  assert.equal(sync.kind, 'network');
});

// ---------------------------------------------------------------------------
// Менеджер и страница настройки
// ---------------------------------------------------------------------------

async function server(t, { fake = createFakeTelegram(), webAppProbe } = {}) {
  const tmp = await tempDir();
  fake.longPollMs = Infinity;
  const { log, text } = captureLog();
  const app = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: fake.fetch, log, webAppProbe });
  t.after(async () => {
    await app.close();
    await tmp.cleanup();
  });
  const bodies = [];
  const keep = async (p) => {
    const r = await p;
    bodies.push(r.body);
    return r;
  };
  return {
    app,
    fake,
    logText: text,
    configFile: path.join(tmp.dir, 'config.json'),
    post: (p, body, headers) => keep(post(app.port, p, body, headers)),
    get: (p) => keep(request(app.port, { path: p })),
    status: async () => (await keep(request(app.port, { path: '/api/status' }))).json(),
    leaks: () => {
      const all = bodies.join('\n') + text();
      return [TOKEN, BAD_TOKEN].some((s) => all.includes(s.split(':')[1]));
    },
  };
}

const exists = (p) => fs.stat(p).then(() => true, () => false);

test('настройка с адресом, где тренажёр не открывается: 422, ничего не сохранено, бот не запущен', async (t) => {
  const fake = createFakeTelegram().site(APP, () => page(404));
  const ctx = await server(t, { fake });
  const res = await ctx.post('/api/setup', { token: TOKEN, webAppUrl: APP });
  assert.equal(res.status, 422);
  const body = res.json();
  assert.equal(body.ok, false);
  assert.equal(body.field, 'webAppUrl');
  assert.equal(body.unreachable, true);
  assert.match(body.error, /ошибка 404/);
  assert.match(body.error, /Settings → Pages/);
  assert.match(body.error, /добавить адрес позже/);
  assert.equal(body.webAppCheck.kind, 'not-found');
  assert.equal(fake.callsOf('getMe').length, 1, 'токен проверен (одновременно с адресом)');
  assert.equal(fake.callsOf('setChatMenuButton').length, 0, 'кнопку меню не меняли');
  assert.equal(fake.callsOf('getUpdates').length, 0, 'бот не запущен');
  assert.equal(await exists(ctx.configFile), false, 'настройки не сохранены');
  assert.equal((await ctx.status()).configured, false);
  assert.equal(ctx.leaks(), false);
});

test('плохой токен важнее адреса: ошибка токена, даже если и тренажёр не открывается', async (t) => {
  const fake = createFakeTelegram().site(APP, () => page(404));
  const ctx = await server(t, { fake });
  const res = await ctx.post('/api/setup', { token: BAD_TOKEN, webAppUrl: APP });
  assert.equal(res.status, 400);
  assert.equal(res.json().field, 'token');
  assert.equal(ctx.leaks(), false);
});

test('«Всё равно сохранить»: сохраняет, бот работает, а на странице — предупреждение до починки сайта', async (t) => {
  let live = false;
  const fake = createFakeTelegram().site(APP, () => (live ? page(200, APP_PAGE) : page(404)));
  const ctx = await server(t, { fake, webAppProbe: { recheckBadMs: 0 } });
  assert.equal((await ctx.post('/api/setup', { token: TOKEN, webAppUrl: APP })).status, 422);
  const before = fake.pageRequests.length;
  const res = await ctx.post('/api/setup', { token: TOKEN, webAppUrl: APP, allowUnreachable: true });
  assert.equal(res.status, 200);
  assert.equal(res.json().running, true);
  assert.deepEqual(fake.callsOf('setChatMenuButton')[0].params.menu_button.web_app, { url: APP });
  assert.equal(await exists(ctx.configFile), true);
  let s = res.json();
  assert.equal(s.webAppCheck.ok, false, 'итог недавней проверки сразу в ответе');
  assert.match(s.webAppWarning, /Кнопка тренажёра в Telegram сейчас не работает/);
  assert.match(ctx.logText(), /Тренажёр по адресу Mini App https:\/\/me\.github\.io\/cube-coach-bot\/ не открывается/);
  assert.ok(fake.pageRequests.length - before <= 1);

  // Владелец включил GitHub Pages: страница настройки (опрос состояния) сама видит, что всё в порядке.
  live = true;
  await waitFor(async () => (await ctx.status()).webAppCheck?.ok === true);
  s = await ctx.status();
  assert.equal(s.webAppWarning, null);
  assert.match(ctx.logText(), /снова открывается/);
  assert.equal(ctx.leaks(), false);
});

test('настройка с рабочим адресом — сразу 200, итог проверки в состоянии, без лишних запросов', async (t) => {
  const ctx = await server(t);
  const res = await ctx.post('/api/setup', { token: TOKEN, webAppUrl: APP });
  assert.equal(res.status, 200);
  assert.equal(res.json().webAppCheck.ok, true);
  assert.equal(res.json().webAppWarning, null);
  const s = await ctx.status();
  assert.equal(s.webAppCheck.ok, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ctx.fake.pageRequests.length, 1, 'одна проверка: удачный итог помнится 10 минут');
});

test('без адреса Mini App сайт не проверяется', async (t) => {
  const ctx = await server(t);
  assert.equal((await ctx.post('/api/setup', { token: TOKEN, webAppUrl: '' })).status, 200);
  const s = await ctx.status();
  assert.equal(s.webAppCheck, null);
  assert.equal(s.webAppWarning, null);
  assert.equal(ctx.fake.pageRequests.length, 0);
});

test('POST /api/webapp/check: проверка поля адреса без сохранения, с защитой страницы настройки', async (t) => {
  const fake = createFakeTelegram().site(OTHER, () => page(404));
  const ctx = await server(t, { fake });
  const good = await ctx.post('/api/webapp/check', { url: APP });
  assert.equal(good.status, 200);
  assert.equal(good.json().check.ok, true);
  const bad = await ctx.post('/api/webapp/check', { url: OTHER });
  assert.equal(bad.json().check.kind, 'not-found');
  assert.equal((await ctx.post('/api/webapp/check', { url: 'http://example.org/' })).status, 400);
  assert.equal((await ctx.post('/api/webapp/check', { url: 'https://127.0.0.1/app/' })).json().field, 'webAppUrl');
  assert.equal((await ctx.post('/api/webapp/check', { url: '' })).status, 400);
  assert.equal((await ctx.get('/api/webapp/check')).status, 405);
  const requests = fake.pageRequests.length;
  for (const headers of [{ 'X-Cube-Coach': null }, { Origin: 'https://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const res = await ctx.post('/api/webapp/check', { url: 'https://victim.example.org/' }, headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
  }
  assert.equal(fake.pageRequests.length, requests, 'чужие сайты не могут заставить программу ходить по адресам');
  assert.equal(fake.calls.length, 0, 'в Telegram ничего не ушло');
  assert.equal((await ctx.status()).configured, false, 'ничего не сохранено');
  assert.doesNotMatch(ctx.logText(), /webapp\/check/, 'частые проверки поля не засоряют терминал');
});

test('одновременные проверки одного адреса — один запрос к сайту', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const fake = createFakeTelegram().site(APP, async () => {
    await gate;
    return page(200, APP_PAGE);
  });
  const ctx = await server(t, { fake });
  const all = Promise.all([1, 2, 3].map(() => ctx.post('/api/webapp/check', { url: APP })));
  await waitFor(() => fake.pageRequests.length === 1);
  release();
  const results = await all;
  assert.ok(results.every((r) => r.json().check.ok));
  assert.equal(fake.pageRequests.length, 1);
});

test('запуск с сохранённым адресом: проверка вместе с ботом, предупреждение в журнале один раз', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const store = createConfigStore(tmp.dir);
  await store.save({ token: TOKEN, webAppUrl: APP });
  const fake = createFakeTelegram().site(APP, () => page(404));
  fake.longPollMs = Infinity;
  const { log, text } = captureLog();
  const manager = createBotManager({ store, log, fetchImpl: fake.fetch, webAppProbe: { recheckBadMs: 0 } });
  t.after(() => manager.shutdown());
  const s = await manager.boot();
  assert.equal(s.running, true, 'бот работает и с неоткрывающимся адресом');
  assert.equal(s.webAppCheck.kind, 'not-found', 'итог проверки уже есть после запуска');
  assert.match(s.webAppWarning, /не работает: сайт отвечает «страница не найдена»/);
  await waitFor(async () => {
    await manager.getStatus();                              // страница настройки открыта и опрашивает
    return fake.pageRequests.length >= 3;
  });
  const warnings = text().split('\n').filter((l) => /не открывается/.test(l));
  assert.equal(warnings.length, 1, 'та же беда не пишется в терминал при каждой проверке');
});

test('выход из программы обрывает «висящую» проверку адреса', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const store = createConfigStore(tmp.dir);
  await store.save({ token: TOKEN, webAppUrl: APP });
  const fake = createFakeTelegram().site(APP, hang);
  fake.longPollMs = Infinity;
  const manager = createBotManager({ store, fetchImpl: fake.fetch });
  const s = await manager.getStatus();
  assert.equal(s.configured, true);
  await waitFor(async () => (await manager.getStatus()).webAppChecking === true);
  const started = Date.now();
  await manager.shutdown();
  await waitFor(async () => (await manager.getStatus()).webAppChecking === false, { timeoutMs: 1000 });
  assert.ok(Date.now() - started < 1000);
});
