import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { startServer } from '../../server/index.js';
import { MAX_BODY_BYTES } from '../../server/http.js';
import {
  TOKEN, OTHER_TOKEN, BAD_TOKEN, BOT_INFO, OTHER_BOT_INFO, createFakeTelegram, apiError, captureLog,
  recordingSleep, tempDir, waitFor, request, post,
} from './helpers.js';

const APP = 'https://me.github.io/cube-coach-bot/';

/** Сервер на свободном порту с поддельным Telegram, временной папкой данных и своим webapp. */
async function setup(t, { fake = createFakeTelegram() } = {}) {
  const tmp = await tempDir();
  const dataDir = path.join(tmp.dir, 'data');
  const webappDir = path.join(tmp.dir, 'webapp');
  await fs.mkdir(path.join(webappDir, 'js'), { recursive: true });
  await fs.writeFile(path.join(webappDir, 'index.html'), '<!doctype html><title>app</title>');
  await fs.writeFile(path.join(webappDir, 'js', 'app.js'), 'export const x = 1;\n');
  await fs.writeFile(path.join(webappDir, 'style.css'), 'body{}');
  await fs.writeFile(path.join(webappDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await fs.writeFile(path.join(webappDir, '.secret'), 'hidden');
  await fs.writeFile(path.join(tmp.dir, 'outside.txt'), 'outside-secret');
  await fs.symlink(path.join(tmp.dir, 'outside.txt'), path.join(webappDir, 'link.txt'));

  const { log, text: logText } = captureLog();
  const { sleep } = recordingSleep();
  fake.longPollMs = Infinity;                               // опрос «висит», пока бота не остановят
  const app = await startServer({
    port: 0, dataDir, webappDir, fetchImpl: fake.fetch, log, botOptions: { sleep },
  });
  const responses = [];
  const port = app.port;
  const track = async (p) => {
    const res = await p;
    responses.push(res.body + JSON.stringify(res.headers));
    return res;
  };
  const ctx = {
    app, port, fake, dataDir, webappDir, logText,
    configFile: path.join(dataDir, 'config.json'),
    get: (p, headers) => track(request(port, { path: p, headers })),
    post: (p, body, headers) => track(post(port, p, body, headers)),
    raw: (opts) => track(request(port, opts)),
    status: async () => (await track(request(port, { path: '/api/status' }))).json(),
    /** Ни в одном ответе и ни в одной строке журнала нет токена. */
    assertNoTokenLeaks() {
      const all = responses.join('\n') + '\n' + logText();
      for (const secret of [TOKEN, OTHER_TOKEN, BAD_TOKEN]) {
        assert.ok(!all.includes(secret), 'токен попал в ответ или журнал');
        assert.ok(!all.includes(secret.split(':')[1]), 'секретная часть токена попала в ответ или журнал');
      }
    },
  };
  t.after(async () => {
    await app.close();
    await tmp.cleanup();
  });
  return ctx;
}

const exists = (p) => fs.stat(p).then(() => true, () => false);

// ---------------------------------------------------------------------------
// Страница настройки и статика
// ---------------------------------------------------------------------------

test('сервер слушает только 127.0.0.1', async (t) => {
  const ctx = await setup(t);
  assert.equal(ctx.app.server.address().address, '127.0.0.1');
});

test('/ → /setup; страница настройки с заголовками безопасности', async (t) => {
  const ctx = await setup(t);
  const root = await ctx.get('/');
  assert.equal(root.status, 302);
  assert.equal(root.headers.location, '/setup');

  const page = await ctx.get('/setup');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal(page.headers['access-control-allow-origin'], undefined);
  assert.match(page.body, /Создайте бота/);
  assert.match(page.body, /Вставьте токен/);
  assert.match(page.body, /Ссылка на Mini App/);
  assert.match(page.body, /Проверить и запустить/);
  assert.match(page.body, /https:\/\/t\.me\/BotFather/);
  assert.ok(!/https?:\/\/(?!t\.me)[^"'\s<]*\.(js|css|woff2?)/.test(page.body), 'нет внешних скриптов, стилей и шрифтов');

  const js = await ctx.get('/setup/setup.js');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /text\/javascript/);
  const css = await ctx.get('/setup/setup.css');
  assert.match(css.headers['content-type'], /text\/css/);
  assert.match(css.body, /prefers-color-scheme: dark/);
  const icon = await ctx.get('/setup/icon.svg');
  assert.match(icon.headers['content-type'], /image\/svg\+xml/);

  assert.equal((await ctx.get('/nope')).status, 404);
  assert.equal((await ctx.raw({ method: 'DELETE', path: '/setup' })).status, 405);
});

test('/app — превью Mini App: index.html, MIME-типы, папки', async (t) => {
  const ctx = await setup(t);
  assert.equal((await ctx.get('/app')).headers.location, '/app/');
  const index = await ctx.get('/app/');
  assert.equal(index.status, 200);
  assert.match(index.headers['content-type'], /text\/html/);
  assert.match(index.body, /<title>app<\/title>/);
  assert.match((await ctx.get('/app/js/app.js')).headers['content-type'], /text\/javascript/);
  assert.match((await ctx.get('/app/style.css')).headers['content-type'], /text\/css/);
  assert.match((await ctx.get('/app/icon.svg')).headers['content-type'], /image\/svg\+xml/);
  const dir = await ctx.get('/app/js');
  assert.equal(dir.status, 302);
  assert.equal(dir.headers.location, '/app/js/');
  assert.equal((await ctx.get('/app/missing.js')).status, 404);
});

test('/app: выйти за папку webapp нельзя (.., %2e%2e, %2f, ссылки, скрытые файлы, \\0)', async (t) => {
  const ctx = await setup(t);
  const attempts = [
    '/app/../outside.txt',
    '/app/%2e%2e/outside.txt',
    '/app/..%2foutside.txt',
    '/app/%2e%2e%2foutside.txt',
    '/app/js/..%2f..%2foutside.txt',
    '/app/..%5coutside.txt',
    '/app/%2e%2e%2f%2e%2e%2fserver%2fconfig.js',
    '/app/link.txt',
    '/app/.secret',
    '/app/%00.html',
    '/app/%E0%A4%A',
  ];
  for (const p of attempts) {
    const res = await ctx.raw({ path: p });
    assert.ok([400, 403, 404].includes(res.status), `${p} → ${res.status}`);
    assert.ok(!res.body.includes('outside-secret'), `${p} отдал файл вне webapp`);
    assert.ok(!res.body.includes('hidden'), `${p} отдал скрытый файл`);
  }
  assert.equal((await ctx.raw({ path: '/app/..%2foutside.txt' })).status, 403);
  assert.equal((await ctx.raw({ path: '/app/link.txt' })).status, 403);
});

// ---------------------------------------------------------------------------
// Защита API
// ---------------------------------------------------------------------------

test('чужой Host → 403 (защита от DNS rebinding)', async (t) => {
  const ctx = await setup(t);
  for (const host of ['evil.example', `evil.example:${ctx.port}`, `127.0.0.1:${ctx.port + 1}`, '127.0.0.1', `[::1]:${ctx.port}`, null]) {
    // Без Host запрос отклоняет уже сам node:http (400), с чужим — наш сервер (403).
    const expected = host === null ? 400 : 403;
    const res = await ctx.get('/api/status', { Host: host });
    assert.equal(res.status, expected, `Host ${host}`);
    assert.ok(!res.body.includes('"configured"'));
    assert.equal((await ctx.get('/setup', { Host: host })).status, expected);
  }
  assert.equal((await ctx.get('/api/status', { Host: `localhost:${ctx.port}` })).status, 200);
  assert.equal((await ctx.get('/api/status', { Host: `LOCALHOST:${ctx.port}` })).status, 200);
});

test('POST без X-Cube-Coach, с чужим Origin или не-JSON → отказ; CORS нет', async (t) => {
  const ctx = await setup(t);
  const body = { token: TOKEN };
  const cases = [
    [{ 'X-Cube-Coach': null }, 403],
    [{ 'X-Cube-Coach': '0' }, 403],
    [{ Origin: 'http://evil.example' }, 403],
    [{ Origin: 'null' }, 403],
    [{ Origin: `http://127.0.0.1:${ctx.port + 1}` }, 403],
    [{ Origin: `https://127.0.0.1:${ctx.port}` }, 403],
    [{ 'Sec-Fetch-Site': 'cross-site' }, 403],
    [{ 'Content-Type': 'text/plain' }, 415],
    [{ 'Content-Type': 'application/x-www-form-urlencoded' }, 415],
    [{ Host: 'evil.example' }, 403],
  ];
  for (const [headers, code] of cases) {
    const res = await ctx.post('/api/setup', body, headers);
    assert.equal(res.status, code, JSON.stringify(headers));
    assert.equal(res.headers['access-control-allow-origin'], undefined);
  }
  for (const p of ['/api/bot/start', '/api/bot/stop', '/api/config/forget', '/api/bot/delete-webhook']) {
    assert.equal((await ctx.post(p, {}, { 'X-Cube-Coach': null })).status, 403, p);
  }
  // Origin не обязателен (запросы без него — не из браузера), localhost тоже свой.
  assert.equal((await ctx.post('/api/bot/stop', {}, { Origin: null })).status, 200);
  assert.equal((await ctx.post('/api/bot/stop', {}, { Origin: `http://localhost:${ctx.port}`, Host: `localhost:${ctx.port}` })).status, 200);

  const preflight = await ctx.raw({ method: 'OPTIONS', path: '/api/setup', headers: { Origin: 'http://evil.example' } });
  assert.equal(preflight.status, 405);
  assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  assert.equal(ctx.fake.calls.length, 0, 'ни одного запроса в Telegram');
  assert.equal(await exists(ctx.configFile), false);
});

test('тело больше 16 КБ → 413; битый JSON → 400; GET на POST-адрес → 405', async (t) => {
  const ctx = await setup(t);
  const big = JSON.stringify({ token: TOKEN, webAppUrl: 'https://a.org/' + 'x'.repeat(MAX_BODY_BYTES) });
  assert.equal((await ctx.post('/api/setup', big)).status, 413);
  const chunked = await ctx.raw({
    method: 'POST', path: '/api/setup', body: big,
    headers: { 'Content-Type': 'application/json', 'X-Cube-Coach': '1', 'Transfer-Encoding': 'chunked' },
  });
  assert.equal(chunked.status, 413);
  assert.equal((await ctx.post('/api/setup', '{ не json')).status, 400);
  assert.equal((await ctx.post('/api/setup', '[1,2]')).status, 400);
  assert.equal((await ctx.get('/api/setup')).status, 405);
  assert.equal((await ctx.raw({ method: 'POST', path: '/api/status' })).status, 405);
  assert.equal((await ctx.get('/api/unknown')).status, 404);
  assert.equal(await exists(ctx.configFile), false);
});

// ---------------------------------------------------------------------------
// Настройка от начала до конца
// ---------------------------------------------------------------------------

test('статус до настройки: не подключён, без токена', async (t) => {
  const ctx = await setup(t);
  const s = await ctx.status();
  assert.equal(s.configured, false);
  assert.equal(s.running, false);
  assert.equal(s.state, 'not-configured');
  assert.equal(s.bot, null);
  assert.equal(s.tokenHint, null);
  assert.equal(s.webAppUrl, '');
  assert.equal(s.lastError, null);
});

test('неверный формат токена → 400 с русским текстом, в Telegram ничего не уходит', async (t) => {
  const ctx = await setup(t);
  for (const token of ['', 'abc', 'bot' + TOKEN, '123456789:short', `${TOKEN} extra`]) {
    const res = await ctx.post('/api/setup', { token, webAppUrl: '' });
    assert.equal(res.status, 400, token);
    const data = res.json();
    assert.equal(data.ok, false);
    assert.equal(data.field, 'token');
    assert.match(data.error, /[А-Яа-я]/);
  }
  assert.equal(ctx.fake.calls.length, 0);
  assert.equal(await exists(ctx.configFile), false);
  ctx.assertNoTokenLeaks();
});

test('неверный адрес Mini App → 400 field webAppUrl, без запросов в Telegram', async (t) => {
  const ctx = await setup(t);
  const res = await ctx.post('/api/setup', { token: TOKEN, webAppUrl: 'http://example.org/' });
  assert.equal(res.status, 400);
  assert.equal(res.json().field, 'webAppUrl');
  assert.match(res.json().error, /https/);
  assert.equal(ctx.fake.calls.length, 0);
});

test('getMe 401 → понятная ошибка, ничего не сохранено, бот не запущен', async (t) => {
  const ctx = await setup(t);
  const res = await ctx.post('/api/setup', { token: BAD_TOKEN, webAppUrl: APP });
  assert.equal(res.status, 400);
  const data = res.json();
  assert.equal(data.field, 'token');
  assert.match(data.error, /Telegram не узнал этот токен/);
  assert.equal(await exists(ctx.configFile), false);
  assert.deepEqual(ctx.fake.calls.map((c) => c.method), ['getMe']);
  assert.equal((await ctx.status()).configured, false);
  ctx.assertNoTokenLeaks();
});

test('нет связи с Telegram при проверке → 502 и совет проверить интернет', async (t) => {
  const fake = createFakeTelegram().on('getMe', () => { throw new TypeError(`fetch failed ${TOKEN}`); });
  const ctx = await setup(t, { fake });
  const res = await ctx.post('/api/setup', { token: TOKEN });
  assert.equal(res.status, 502);
  assert.match(res.json().error, /интернет/);
  assert.equal(await exists(ctx.configFile), false);
  ctx.assertNoTokenLeaks();
});

test('правильный токен → сохранён (600), бот запущен, токен нигде не виден', async (t) => {
  const ctx = await setup(t);
  const res = await ctx.post('/api/setup', { token: `  ${TOKEN}\n`, webAppUrl: APP });
  assert.equal(res.status, 200);
  const data = res.json();
  assert.equal(data.ok, true);
  assert.equal(data.configured, true);
  assert.equal(data.running, true);
  assert.equal(data.state, 'running');
  assert.deepEqual(data.bot, { id: BOT_INFO.id, username: BOT_INFO.username, first_name: BOT_INFO.first_name });
  assert.equal(data.webAppUrl, APP);
  assert.equal(data.tokenHint, '…' + TOKEN.slice(-4));
  assert.equal(data.lastError, null);

  assert.equal((await fs.stat(ctx.configFile)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(ctx.dataDir)).mode & 0o777, 0o700);
  const saved = JSON.parse(await fs.readFile(ctx.configFile, 'utf8'));
  assert.equal(saved.token, TOKEN);
  assert.equal(saved.webAppUrl, APP);

  const methods = ctx.fake.calls.map((c) => c.method);
  assert.deepEqual(methods.slice(0, 4), ['getMe', 'getMe', 'setMyCommands', 'setChatMenuButton']);
  assert.deepEqual(ctx.fake.callsOf('setChatMenuButton')[0].params.menu_button.web_app, { url: APP });
  await waitFor(() => ctx.fake.callsOf('getUpdates').length === 1);

  const s = await ctx.status();
  assert.equal(s.running, true);
  ctx.assertNoTokenLeaks();
});

test('замена только адреса Mini App: пустой токен сохраняет текущий', async (t) => {
  const ctx = await setup(t);
  assert.equal((await ctx.post('/api/setup', { token: TOKEN, webAppUrl: '' })).status, 200);
  assert.deepEqual(ctx.fake.callsOf('setChatMenuButton')[0].params, { menu_button: { type: 'default' } });
  const res = await ctx.post('/api/setup', { token: '', webAppUrl: APP });
  assert.equal(res.status, 200);
  assert.equal(res.json().webAppUrl, APP);
  assert.equal(res.json().running, true);
  const last = ctx.fake.callsOf('setChatMenuButton').at(-1).params;
  assert.equal(last.menu_button.type, 'web_app');
  assert.equal(JSON.parse(await fs.readFile(ctx.configFile, 'utf8')).token, TOKEN);
  await waitFor(() => ctx.fake.callsOf('getUpdates').length >= 1);
  ctx.assertNoTokenLeaks();
});

test('замена токена: новый бот, старый опрос остановлен', async (t) => {
  const ctx = await setup(t);
  await ctx.post('/api/setup', { token: TOKEN });
  await waitFor(() => ctx.fake.callsOf('getUpdates').length === 1);
  const res = await ctx.post('/api/setup', { token: OTHER_TOKEN });
  assert.equal(res.status, 200);
  assert.equal(res.json().bot.username, OTHER_BOT_INFO.username);
  await waitFor(() => ctx.fake.callsOf('getUpdates').some((c) => c.token === OTHER_TOKEN));
  await new Promise((r) => setTimeout(r, 30));
  const polls = ctx.fake.callsOf('getUpdates');
  assert.equal(polls.filter((c) => c.token === TOKEN).length, 1, 'старый бот больше не опрашивает');
  ctx.assertNoTokenLeaks();
});

test('остановить, запустить, забыть токен', async (t) => {
  const ctx = await setup(t);
  await ctx.post('/api/setup', { token: TOKEN, webAppUrl: APP });

  const stopped = await ctx.post('/api/bot/stop', {});
  assert.equal(stopped.status, 200);
  assert.equal(stopped.json().state, 'stopped');
  assert.equal(stopped.json().running, false);
  assert.equal(stopped.json().bot.username, BOT_INFO.username, 'имя бота видно и у остановленного');

  const started = await ctx.post('/api/bot/start', {});
  assert.equal(started.json().state, 'running');

  const forgot = await ctx.post('/api/config/forget', {});
  assert.equal(forgot.status, 200);
  assert.equal(forgot.json().configured, false);
  assert.equal(forgot.json().state, 'not-configured');
  assert.equal(await exists(ctx.configFile), false);

  const again = await ctx.post('/api/bot/start', {});
  assert.equal(again.status, 409);
  assert.match(again.json().error, /токен/);
  ctx.assertNoTokenLeaks();
});

test('409 при опросе → статус с conflict; «Отключить webhook» — только по запросу, затем бот работает', async (t) => {
  const fake = createFakeTelegram();
  let webhook = true;
  fake.on('getUpdates', (params, { signal }) => (webhook
    ? apiError(409, "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first")
    : new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))));
  fake.on('deleteWebhook', () => {
    webhook = false;
    return true;
  });
  const ctx = await setup(t, { fake });
  await ctx.post('/api/setup', { token: TOKEN });
  await waitFor(async () => (await ctx.status()).state === 'error');
  const s = await ctx.status();
  assert.equal(s.conflict, true);
  assert.match(s.lastError, /webhook/);
  assert.equal(fake.callsOf('deleteWebhook').length, 0, 'без кнопки webhook не трогаем');

  const res = await ctx.post('/api/bot/delete-webhook', {});
  assert.equal(res.status, 200);
  assert.equal(res.json().state, 'running');
  assert.equal(res.json().conflict, false);
  assert.deepEqual(fake.callsOf('deleteWebhook')[0].params, { drop_pending_updates: false });
  const order = fake.calls.map((c) => c.method);
  const del = order.indexOf('deleteWebhook');
  assert.equal(order[del - 1], 'getMe', 'перед изменением — getMe');
  ctx.assertNoTokenLeaks();
});

test('при запуске программы сохранённый токен проверяется и бот стартует (boot)', async (t) => {
  const ctx = await setup(t);
  await ctx.post('/api/setup', { token: TOKEN, webAppUrl: APP });
  await ctx.app.close();

  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const { log, text } = captureLog();
  const second = await startServer({ port: 0, dataDir: ctx.dataDir, webappDir: ctx.webappDir, fetchImpl: fake.fetch, log });
  try {
    const before = await second.manager.getStatus();
    assert.equal(before.configured, true);
    assert.equal(before.state, 'stopped');
    const after = await second.manager.boot();
    assert.equal(after.state, 'running');
    assert.equal(fake.calls[0].method, 'getMe');
    assert.ok(!text().includes(TOKEN));
  } finally {
    await second.close();
  }
});

test('close() останавливает бота и сервер быстро', async (t) => {
  const ctx = await setup(t);
  await ctx.post('/api/setup', { token: TOKEN });
  await waitFor(() => ctx.fake.callsOf('getUpdates').length === 1);
  const t0 = Date.now();
  await ctx.app.close();
  assert.ok(Date.now() - t0 < 1000, `close занял ${Date.now() - t0} мс`);
  assert.equal(ctx.app.server.listening, false);
});
