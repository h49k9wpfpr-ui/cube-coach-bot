import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import {
  createTelegramClient, TelegramError, friendlyError, isTransient, isTokenRejected,
  TOKEN_REJECTED_TEXT,
} from '../../server/telegram.js';
import { createLogger, redact } from '../../server/log.js';
import { TOKEN, BOT_INFO, createFakeTelegram, apiError } from './helpers.js';

/** Нигде в тексте нет токена и адреса запроса. */
function assertClean(text, label = 'text') {
  assert.ok(!text.includes(TOKEN), `${label}: в тексте токен`);
  assert.ok(!text.includes(TOKEN.split(':')[1]), `${label}: в тексте секретная часть токена`);
  assert.ok(!/api\.telegram\.org\/bot/.test(text), `${label}: в тексте адрес запроса`);
}

function assertErrorClean(err) {
  assert.ok(err instanceof TelegramError);
  assertClean(err.message, 'message');
  assertClean(String(err.stack), 'stack');
  assertClean(JSON.stringify(err), 'JSON');
  assertClean(inspect(err, { depth: 5 }), 'inspect');
  assert.equal(err.cause, undefined, 'исходное исключение не прикладывается');
}

test('call: POST JSON на нужный метод, возвращает result', async () => {
  const fake = createFakeTelegram();
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const me = await client.getMe();
  assert.deepEqual(me, BOT_INFO);
  await client.sendMessage({ chat_id: 1, text: 'привет' });
  assert.deepEqual(fake.calls.map((c) => c.method), ['getMe', 'sendMessage']);
  assert.deepEqual(fake.calls[1].params, { chat_id: 1, text: 'привет' });
  assert.equal(fake.urls[0], `https://api.telegram.org/bot${TOKEN}/getMe`);
});

test('ошибка API → TelegramError с кодом, описанием и retry_after', async () => {
  const fake = createFakeTelegram().on('sendMessage', () => apiError(429, 'Too Many Requests: retry after 7', { retry_after: 7 }));
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const err = await client.sendMessage({ chat_id: 1, text: 'x' }).catch((e) => e);
  assert.equal(err.code, 429);
  assert.equal(err.kind, 'api');
  assert.equal(err.retryAfter, 7);
  assert.match(err.description, /Too Many Requests/);
  assert.ok(isTransient(err));
  assertErrorClean(err);
});

test('сетевая ошибка с адресом и токеном внутри не выносит их наружу', async () => {
  const leaky = async (url) => {
    const err = new TypeError(`fetch failed for ${url}`);
    err.cause = Object.assign(new Error(`connect ECONNREFUSED ${url}`), { code: 'ECONNREFUSED' });
    throw err;
  };
  const client = createTelegramClient(TOKEN, { fetchImpl: leaky });
  const err = await client.getMe().catch((e) => e);
  assert.equal(err.kind, 'network');
  assert.equal(err.code, 0);
  assert.match(err.description, /ECONNREFUSED/);
  assertErrorClean(err);
  assert.ok(isTransient(err));
});

test('описание ошибки от сервера с токеном маскируется', async () => {
  const fake = createFakeTelegram().on('getMe', () => apiError(400, `Bad Request: token ${TOKEN} is odd`));
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const err = await client.getMe().catch((e) => e);
  assert.equal(err.code, 400);
  assertErrorClean(err);
  assert.match(err.description, /скрыто/);
});

test('не-JSON ответ → bad-response', async () => {
  const client = createTelegramClient(TOKEN, {
    fetchImpl: async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
  });
  const err = await client.getMe().catch((e) => e);
  assert.equal(err.kind, 'bad-response');
  assert.equal(err.code, 502);
  assert.ok(isTransient(err));
  assertErrorClean(err);
});

test('таймаут и остановка снаружи различаются', async () => {
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch, timeoutMs: 30 });
  const slow = await client.call('getUpdates', {}, { timeoutMs: 30 }).catch((e) => e);
  assert.equal(slow.kind, 'timeout');
  assertErrorClean(slow);

  const controller = new AbortController();
  const pending = client.getUpdates({ timeout: 25 }, { signal: controller.signal }).catch((e) => e);
  setTimeout(() => controller.abort(), 10);
  const aborted = await pending;
  assert.equal(aborted.kind, 'aborted');
  assertErrorClean(aborted);
});

test('getUpdates ждёт дольше, чем timeout long polling', async () => {
  let seen;
  const client = createTelegramClient(TOKEN, {
    fetchImpl: async (url, init) => {
      seen = init.signal;
      return new Response(JSON.stringify({ ok: true, result: [] }));
    },
    timeoutMs: 10,
  });
  await client.getUpdates({ timeout: 25 });
  assert.ok(seen instanceof AbortSignal);
  // Сам таймаут проверить напрямую нельзя — убеждаемся, что короткий timeoutMs не обрывает запрос.
  assert.equal(seen.aborted, false);
});

test('клиент не хранит токен в свойствах; неизвестный метод отклоняется', async () => {
  const client = createTelegramClient(TOKEN, { fetchImpl: async () => new Response('{}') });
  assertClean(inspect(client, { depth: 5, showHidden: true }), 'inspect(client)');
  assertClean(JSON.stringify(client) || '', 'JSON(client)');
  await assert.rejects(client.call('getMe/../x'), TypeError);
  assert.throws(() => createTelegramClient(''), TypeError);
});

test('понятные тексты ошибок', () => {
  const e = (code, description = '', extra = {}) => new TelegramError({ code, description, ...extra });
  assert.equal(friendlyError(e(401, 'Unauthorized')), TOKEN_REJECTED_TEXT);
  assert.equal(friendlyError(e(404, 'Not Found')), TOKEN_REJECTED_TEXT);
  assert.ok(isTokenRejected(e(401)));
  assert.match(friendlyError(e(409, "Conflict: can't use getUpdates method while webhook is active")), /webhook/);
  assert.match(friendlyError(e(409, 'Conflict: terminated by other getUpdates request')), /уже запущен в другом месте/);
  assert.match(friendlyError(e(429, 'Too Many Requests', { retryAfter: 5 })), /5 с/);
  assert.match(friendlyError(new TelegramError({ kind: 'network' })), /интернет/);
  assert.match(friendlyError(e(500)), /временные/);
  assert.ok(!isTransient(e(400)));
  assert.ok(isTransient(e(502)));
});

test('журнал: отметка времени и маскировка токена в каждой строке', () => {
  const lines = [];
  const log = createLogger({ write: (l) => lines.push(l), now: () => new Date(2026, 11, 14, 9, 5, 7) });
  log.info('старт', TOKEN);
  log.addSecret(TOKEN);
  log.warn(new Error(`упало на https://api.telegram.org/bot${TOKEN}/getMe`));
  log.error({ token: TOKEN });
  log.plain(`адрес /bot${TOKEN.slice(0, 15)}/getMe`);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^\[2026-12-14 09:05:07\] старт/);
  for (const line of lines) {
    assert.ok(!line.includes(TOKEN) && !line.includes(TOKEN.split(':')[1]), line);
    assert.ok(!/\/bot\d/.test(line), 'путь /bot<токен> скрыт: ' + line);
  }
  assert.match(lines[1], /^\[2026-12-14 09:05:07\] Внимание: Error: упало/);
  assert.ok(lines[3].includes('/bot‹скрыто›'), 'обрывок токена в пути тоже скрыт');
});

test('redact: известный секрет, похожее на токен и путь /bot<токен>', () => {
  assert.equal(redact('x 123456789:AAHfakeTokenForOfflineTests_abcdEFGH1234 y'), 'x ‹скрыто› y');
  assert.equal(redact('секрет-строка-длинная', ['секрет-строка-длинная']), '‹скрыто›');
  assert.equal(redact('/bot12345:abc/getMe'), '/bot‹скрыто›/getMe');
  assert.equal(redact('обычный текст /bottom'), 'обычный текст /bottom');
});
