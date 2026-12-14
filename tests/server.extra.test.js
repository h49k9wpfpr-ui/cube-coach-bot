// Дополнительные (состязательные) проверки модуля server: гонки, странные ответы Telegram,
// ответы в ветках групп, адрес Mini App, который Telegram не принял, запуск браузера, ярлык macOS.
// Всё офлайн: fetch подменён, данные — во временных папках, порты — свободные (0).

import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, constants as FS } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBot, createBotManager, repliesFor, WEBAPP_REJECTED_TEXT, OPEN_BUTTON_TEXT,
} from '../server/bot.js';
import { createTelegramClient, isTransient, TelegramError } from '../server/telegram.js';
import { createConfigStore, checkWebAppUrl, isLocalHost, TOKEN_RE } from '../server/config.js';
import { MIME } from '../server/http.js';
import { startServer, browserCommand } from '../server/index.js';
import {
  TOKEN, OTHER_TOKEN, BOT_INFO, createFakeTelegram, apiError, ok, captureLog, recordingSleep,
  tempDir, waitFor, request, post, textUpdate,
} from './server/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = 'https://me.github.io/cube-coach-bot/';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const emptyPoll = async () => { await delay(5); return []; };

function makeBot({ webAppUrl = APP, fake = createFakeTelegram() } = {}) {
  const { sleep, waits } = recordingSleep();
  const { log, lines, text } = captureLog();
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const bot = createBot({ client, config: { webAppUrl }, log, sleep });
  return { bot, fake, waits, lines, logText: text };
}

// ---------------------------------------------------------------------------
// Long polling: странные ответы
// ---------------------------------------------------------------------------

test('getUpdates вернул не список → пауза с ростом, а не холостой цикл', async () => {
  // Раньше цикл делал `continue` без паузы: с мгновенным ответом процесс зависал и падал по памяти.
  const fake = createFakeTelegram().on('getUpdates', (params, { n }) => (n <= 3 ? ok(n === 2 ? {} : null) : emptyPoll()));
  const { bot, waits } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('getUpdates').length >= 5);
    assert.deepEqual(waits.slice(0, 3), [1000, 2000, 4000]);
    assert.equal(bot.status.state, 'running');
  } finally {
    await bot.stop();
  }
});

test('JSON, но не ответ Bot API (заглушка Wi-Fi, прокси) → временная ошибка bad-response', async () => {
  for (const body of ['{"hello":1}', '[]', '"text"', 'null', '{"ok":"yes"}']) {
    const client = createTelegramClient(TOKEN, {
      fetchImpl: async () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });
    const err = await client.getMe().catch((e) => e);
    assert.ok(err instanceof TelegramError, body);
    assert.equal(err.kind, 'bad-response', body);
    assert.ok(isTransient(err), body);
  }
  // Настоящая ошибка API по-прежнему api.
  const client = createTelegramClient(TOKEN, { fetchImpl: async () => apiError(400, 'Bad Request: chat not found') });
  const err = await client.sendMessage({ chat_id: 1, text: 'x' }).catch((e) => e);
  assert.equal(err.kind, 'api');
  assert.equal(err.code, 400);
});

test('нет сети при запуске, getMe отдаёт заглушку → бот ждёт и пробует снова (не «ошибка 200»)', async () => {
  const fake = createFakeTelegram().on('getMe', (params, { n }) => (n === 1
    ? new Response('{"portal":true}', { status: 200 })
    : BOT_INFO));
  const { bot, waits } = makeBot({ fake });
  const first = await bot.start();
  try {
    assert.equal(first.state, 'starting');
    await waitFor(() => bot.status.state === 'running');
    assert.equal(waits[0], 1000);
  } finally {
    await bot.stop();
  }
});

test('после stop() пришедшие сообщения не обрабатываются', async () => {
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const { bot } = makeBot({ fake });
  await bot.start();
  await waitFor(() => fake.callsOf('getUpdates').length === 1);
  await bot.stop();
  fake.queue(textUpdate(1, '/start'));
  await delay(50);
  assert.equal(fake.callsOf('sendMessage').length, 0);
  assert.equal(fake.callsOf('getUpdates').length, 1);
});

// ---------------------------------------------------------------------------
// Ответы в группах с ветками и темами
// ---------------------------------------------------------------------------

test('ответ в обычной супергруппе — без message_thread_id (иначе «message thread not found»)', () => {
  const opts = { me: BOT_INFO, webAppUrl: APP };
  const reply = textUpdate(1, '/scramble', { chatType: 'supergroup', chatId: -100 });
  reply.message.message_thread_id = 777;                    // ветка ответов, не тема форума
  reply.message.reply_to_message = { message_id: 777 };
  const [r1] = repliesFor(reply, opts);
  assert.equal(r1.message_thread_id, undefined);

  const topic = textUpdate(2, '/help', { chatType: 'supergroup', chatId: -100 });
  topic.message.message_thread_id = 55;
  topic.message.is_topic_message = true;
  assert.equal(repliesFor(topic, opts)[0].message_thread_id, 55, 'тема форума — ответ в ту же тему');

  const privateTopic = textUpdate(3, '/start');
  privateTopic.message.message_thread_id = 9;
  privateTopic.message.is_topic_message = true;
  const [r3] = repliesFor(privateTopic, opts);
  assert.equal(r3.message_thread_id, 9, 'личный чат с темами — тоже в ту же тему');
  assert.equal(r3.reply_markup.inline_keyboard[0][0].text, OPEN_BUTTON_TEXT);
});

test('/help в группе не обещает кнопок, которых там нет', () => {
  const [group] = repliesFor(textUpdate(1, '/help', { chatType: 'group', chatId: -5 }), { me: BOT_INFO, webAppUrl: APP });
  assert.ok(!/Открыть тренажёр»|кнопкой «Кубик»/.test(group.text), group.text);
  assert.match(group.text, /личном чате/);
  assert.equal(group.reply_markup.inline_keyboard[0][0].url, `https://t.me/${BOT_INFO.username}`);
  const [personal] = repliesFor(textUpdate(2, '/help'), { me: BOT_INFO, webAppUrl: APP });
  assert.match(personal.text, /кнопкой «Кубик»/);
});

// ---------------------------------------------------------------------------
// Адрес Mini App, который Telegram не принял
// ---------------------------------------------------------------------------

test('Telegram не принял web_app-кнопку → ответ всё равно уходит (без кнопки) и видна подсказка', async () => {
  const fake = createFakeTelegram().on('sendMessage', (params) => (params.reply_markup
    ? apiError(400, 'Bad Request: BUTTON_URL_INVALID')
    : { message_id: 1 }));
  fake.queue(textUpdate(1, '/start'), textUpdate(2, '/help'));
  const { bot, lines } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('sendMessage').length >= 3);
    await delay(30);
    const sent = fake.callsOf('sendMessage').map((c) => c.params);
    assert.equal(sent.length, 3, '/start: с кнопкой → без кнопки; /help — сразу без кнопки');
    assert.ok(sent[0].reply_markup && !sent[1].reply_markup && !sent[2].reply_markup);
    assert.match(sent[1].text, /Привет/);
    assert.ok(!/ниже 👇/.test(sent[1].text), 'текст не обещает кнопку, которой нет');
    assert.match(sent[2].text, /Как пользоваться/);
    assert.equal(bot.status.state, 'running');
    assert.equal(bot.status.warning, WEBAPP_REJECTED_TEXT);
    assert.equal(lines.filter((l) => /не принял адрес Mini App/.test(l)).length, 1, 'в журнале один раз');
  } finally {
    await bot.stop();
  }
  assert.equal(bot.status.warning, null, 'после остановки подсказка сбрасывается');
});

test('другая ошибка 400 при ответе — без повторной отправки и без подсказки про адрес', async () => {
  const fake = createFakeTelegram().on('sendMessage', () => apiError(400, 'Bad Request: chat not found'));
  fake.queue(textUpdate(1, '/start'));
  const { bot } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('sendMessage').length >= 1);
    await delay(30);
    assert.equal(fake.callsOf('sendMessage').length, 1);
    assert.equal(bot.status.warning, null);
  } finally {
    await bot.stop();
  }
});

test('адрес этого компьютера (и по https) не годится для Mini App — с объяснением', () => {
  for (const url of ['https://127.0.0.1/', 'https://127.1/app/', 'https://localhost:8443/', 'https://app.localhost/',
    'https://[::1]/', 'https://0.0.0.0/', 'http://localhost/', 'https://LOCALHOST./']) {
    const res = checkWebAppUrl(url);
    assert.equal(res.ok, false, url);
    assert.match(res.error, /только на вашем компьютере/, url);
  }
  assert.ok(isLocalHost('127.0.0.1') && isLocalHost('localhost') && isLocalHost('a.localhost'));
  assert.ok(!isLocalHost('me.github.io') && !isLocalHost('localhost.example.org') && !isLocalHost('127.example.org'));
  assert.equal(checkWebAppUrl('https://me.github.io/cube-coach-bot/').ok, true);
  assert.equal(checkWebAppUrl('https://пример.рф/куб/').ok, true, 'кириллический домен допустим');
});

// ---------------------------------------------------------------------------
// Менеджер: гонки и состояние для страницы настройки
// ---------------------------------------------------------------------------

/** Хранилище, у которого чтение ждёт, пока тест его не отпустит. */
function gatedStore(dir) {
  const real = createConfigStore(dir);
  const gates = [];
  return {
    real,
    gates,
    get problem() { return real.problem; },
    async load() {
      const result = await real.load();
      await new Promise((resolve) => gates.push(resolve));
      return result;
    },
    save: (x) => real.save(x),
    forget: () => real.forget(),
  };
}

test('статус и настройка одновременно: сохранённый токен не теряется', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const store = gatedStore(tmp.dir);
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const manager = createBotManager({ store, fetchImpl: fake.fetch });
  t.after(() => manager.shutdown());

  const first = manager.getStatus();                       // страница открылась
  await delay(10);
  const setup = manager.setup({ token: TOKEN, webAppUrl: APP });  // и сразу «Проверить и запустить»
  await delay(10);
  // Раньше было два чтения файла; если первое завершалось последним — свежие настройки затирались.
  for (const release of [...store.gates].reverse()) release();
  assert.equal((await setup).status, 200);
  await first;
  const s = await manager.getStatus();
  assert.equal(s.configured, true);
  assert.equal(s.state, 'running');
  assert.ok(store.gates.length <= 1, `файл прочитан ${store.gates.length} раз(а)`);
});

test('tokenRejected: true после 401, false при конфликте и после «Запустить»', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const store = createConfigStore(tmp.dir);
  await store.save({ token: TOKEN, webAppUrl: APP });
  let mode = '401';
  const fake = createFakeTelegram().on('getUpdates', (params, { signal }) => {
    if (mode === '401') return apiError(401, 'Unauthorized');
    if (mode === '409') return apiError(409, 'Conflict: terminated by other getUpdates request');
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  });
  const manager = createBotManager({ store, fetchImpl: fake.fetch });
  t.after(() => manager.shutdown());

  await manager.boot();
  await waitFor(async () => (await manager.getStatus()).state === 'error');
  let s = await manager.getStatus();
  assert.equal(s.tokenRejected, true);
  assert.equal(s.conflict, false);

  mode = '409';
  await manager.start();
  await waitFor(async () => (await manager.getStatus()).conflict);
  s = await manager.getStatus();
  assert.equal(s.tokenRejected, false);

  mode = 'ok';
  const started = await manager.start();
  assert.equal(started.body.state, 'running');
  assert.equal(started.body.tokenRejected, false);
  assert.equal(started.body.conflict, false);
});

test('две настройки подряд без ожидания: выполняются по очереди, опрашивает только последний бот', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const app = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: fake.fetch });
  t.after(() => app.close());
  const [a, b] = await Promise.all([
    post(app.port, '/api/setup', { token: TOKEN, webAppUrl: APP }),
    post(app.port, '/api/setup', { token: OTHER_TOKEN, webAppUrl: '' }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  await waitFor(() => fake.callsOf('getUpdates').some((c) => c.token === OTHER_TOKEN));
  await delay(30);
  const saved = JSON.parse(await fs.readFile(path.join(tmp.dir, 'config.json'), 'utf8'));
  assert.equal(saved.token, OTHER_TOKEN);
  const status = await (await request(app.port, { path: '/api/status' })).json();
  assert.equal(status.bot.username, 'second_cube_bot');
  const polls = fake.callsOf('getUpdates');
  // Первый бот мог успеть начать один опрос до замены, но после замены — ни одного.
  const lastOld = polls.map((c) => c.token).lastIndexOf(TOKEN);
  const firstNew = polls.findIndex((c) => c.token === OTHER_TOKEN);
  assert.ok(lastOld < firstNew, 'старый бот не опрашивает после замены');
});

test('закрытие программы во время настройки: после close() бот не запускается', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const fake = createFakeTelegram().on('getMe', async (params, { token }) => {
    await delay(40);
    return token === TOKEN ? BOT_INFO : apiError(401, 'Unauthorized');
  });
  fake.longPollMs = Infinity;
  const app = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: fake.fetch });
  const pending = post(app.port, '/api/setup', { token: TOKEN, webAppUrl: APP }).catch(() => null);
  await waitFor(() => fake.callsOf('getMe').length === 1);
  await app.close();
  await pending;
  await delay(150);
  assert.equal(fake.callsOf('getUpdates').length, 0, 'после закрытия Telegram не опрашивается');
});

// ---------------------------------------------------------------------------
// HTTP: настоящая папка webapp, HEAD, утечки
// ---------------------------------------------------------------------------

test('/app/ отдаёт настоящую папку webapp: известные MIME-типы, без CSP, скрытые файлы закрыты', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const app = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: createFakeTelegram().fetch });
  t.after(() => app.close());
  const webapp = path.join(ROOT, 'webapp');
  const files = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files.push(path.relative(webapp, full).split(path.sep).join('/'));
    }
  }
  await walk(webapp);
  assert.ok(files.includes('index.html'), 'в webapp есть index.html');
  for (const rel of files) {
    const res = await request(app.port, { path: '/app/' + rel.split('/').map(encodeURIComponent).join('/') });
    if (rel.split('/').some((s) => s.startsWith('.'))) {
      assert.equal(res.status, 404, rel);
      continue;
    }
    assert.equal(res.status, 200, rel);
    const ext = path.extname(rel).toLowerCase();
    assert.ok(MIME[ext], `для ${rel} известен MIME-тип`);
    assert.equal(res.headers['content-type'], MIME[ext], rel);
  }
  const index = await request(app.port, { path: '/app/' });
  assert.equal(index.status, 200);
  // Mini App вставляет свои <style>: полного CSP нет, но в чужую рамку превью не вставить.
  assert.equal(index.headers['content-security-policy'], "frame-ancestors 'none'");
  assert.equal(index.headers['x-frame-options'], 'DENY');
  assert.equal(index.headers['x-content-type-options'], 'nosniff');
  const script = await request(app.port, { path: '/app/js/app.js' });
  assert.equal(script.headers['content-security-policy'], undefined, 'у скриптов и стилей — без лишнего');
  const head = await request(app.port, { method: 'HEAD', path: '/api/status' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('межсайтовые попытки: тот же хост с другим портом и same-site — отказ', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const fake = createFakeTelegram();
  const app = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: fake.fetch });
  t.after(() => app.close());
  const p = app.port;
  const cases = [
    { Origin: `http://127.0.0.1:${p === 3000 ? 3001 : 3000}`, 'Sec-Fetch-Site': 'same-site' },
    { Origin: `http://localhost:${p}`, 'Sec-Fetch-Site': 'cross-site' },  // localhost ↔ 127.0.0.1 — разные сайты
    { 'Sec-Fetch-Site': 'same-site' },
    { Origin: `http://127.0.0.1:${p}.evil.example` },
    { Origin: `http://127.0.0.1:${p}/` },
  ];
  for (const headers of cases) {
    const res = await post(p, '/api/setup', { token: TOKEN, webAppUrl: 'https://evil.example/' }, headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
  }
  assert.equal(fake.calls.length, 0);
});

test('токен не попадает ни в статус, ни в журнал, ни в ответы при всех действиях подряд', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const { log, text } = captureLog();
  const app = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: fake.fetch, log });
  t.after(() => app.close());
  const bodies = [];
  const keep = async (p) => { const r = await p; bodies.push(r.body + JSON.stringify(r.headers)); return r; };
  await keep(post(app.port, '/api/setup', { token: TOKEN, webAppUrl: APP }));
  await keep(post(app.port, '/api/setup', { token: '', webAppUrl: '' }));
  await keep(post(app.port, '/api/bot/stop'));
  await keep(post(app.port, '/api/bot/start'));
  await keep(post(app.port, '/api/bot/delete-webhook'));
  await keep(request(app.port, { path: '/api/status' }));
  await keep(post(app.port, '/api/setup', { token: OTHER_TOKEN + 'x' }));
  await keep(post(app.port, '/api/config/forget'));
  const all = bodies.join('\n') + text();
  for (const secret of [TOKEN, OTHER_TOKEN]) {
    assert.ok(!all.includes(secret.split(':')[1].slice(0, 20)), 'секретная часть токена утекла');
  }
});

test('файл настроек создаётся без «окна» с открытыми правами и не через симлинк', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const dir = path.join(tmp.dir, 'data');
  await fs.mkdir(dir, { mode: 0o755 });
  const outside = path.join(tmp.dir, 'outside.json');
  await fs.writeFile(outside, '{}');
  await fs.symlink(outside, path.join(dir, 'config.json'));
  const store = createConfigStore(dir);
  await store.save({ token: TOKEN });
  assert.equal(await fs.readFile(outside, 'utf8'), '{}', 'файл по ссылке не перезаписан');
  const st = await fs.lstat(store.file);
  assert.ok(st.isFile());
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal((await fs.stat(dir)).mode & 0o777, 0o700, 'папка данных закрыта, даже если была 755');
  assert.match(JSON.parse(await fs.readFile(store.file, 'utf8')).token, TOKEN_RE);
});

// ---------------------------------------------------------------------------
// Запуск браузера и ярлык macOS
// ---------------------------------------------------------------------------

test('browserCommand: open / cmd start / xdg-open — только для своих адресов', () => {
  const url = 'http://127.0.0.1:8787/setup';
  assert.deepEqual(browserCommand(url, 'darwin'), { cmd: 'open', args: [url], options: {} });
  assert.deepEqual(browserCommand(url, 'linux'), { cmd: 'xdg-open', args: [url], options: {} });
  const win = browserCommand(url, 'win32');
  assert.equal(win.cmd, 'cmd');
  assert.deepEqual(win.args, ['/c', 'start', '""', url]);
  assert.equal(win.options.windowsVerbatimArguments, true);
  for (const bad of ['https://evil.example/', 'http://127.0.0.1:8787/a&calc', 'file:///etc/passwd',
    'http://127.0.0.1:8787/setup"', '-a Calculator', 'http://127.0.0.1:8787/x y']) {
    assert.throws(() => browserCommand(bad, 'win32'), TypeError, bad);
  }
});

test('Запустить.command: исполняемый, корректный zsh, проверяет Node и запускает сервер из своей папки', async () => {
  const file = path.join(ROOT, 'Запустить.command');
  const st = await fs.stat(file);
  assert.ok(st.mode & 0o100, 'есть право на запуск');
  await fs.access(file, FS.X_OK);
  const text = await fs.readFile(file, 'utf8');
  assert.match(text, /^#!\/bin\/zsh\n/);
  assert.match(text, /cd "\$\{0:A:h\}"/, 'переходит в свою папку (пути с пробелами и кириллицей)');
  assert.match(text, /https:\/\/nodejs\.org/);
  assert.match(text, /node server\/index\.js/);
  const zsh = spawnSync('/bin/zsh', ['-n', file], { encoding: 'utf8' });
  if (zsh.error?.code === 'ENOENT') return;                 // не macOS — синтаксис проверить нечем
  assert.equal(zsh.status, 0, zsh.stderr);
});
