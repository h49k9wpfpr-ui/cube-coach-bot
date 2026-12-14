import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBot, repliesFor, parseCommand, COMMANDS, OPEN_BUTTON_TEXT, MENU_BUTTON_TEXT,
  WEBAPP_REJECTED_TEXT,
} from '../../server/bot.js';
import { createTelegramClient } from '../../server/telegram.js';
import { parseMoves } from '../../webapp/js/cube/model.js';
import {
  TOKEN, BOT_INFO, createFakeTelegram, apiError, captureLog, recordingSleep, waitFor, textUpdate,
} from './helpers.js';

const APP = 'https://me.github.io/cube-coach-bot/';
const ME = BOT_INFO;

function makeBot({ webAppUrl = APP, fake = createFakeTelegram(), ...rest } = {}) {
  const { sleep, waits } = recordingSleep();
  const { log, lines, text } = captureLog();
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const bot = createBot({ client, config: { webAppUrl }, log, sleep, ...rest });
  return { bot, fake, waits, lines, logText: text };
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const emptyPoll = async () => { await delay(5); return []; };

const webAppButton = (reply) => reply.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app;

// ---------------------------------------------------------------------------
// Ответы на сообщения
// ---------------------------------------------------------------------------

test('/start в личке: тёплое приветствие (HTML) и кнопка web_app с адресом Mini App', () => {
  const [reply] = repliesFor(textUpdate(1, '/start'), { me: ME, webAppUrl: APP });
  assert.equal(reply.chat_id, 42);
  assert.equal(reply.parse_mode, 'HTML');
  assert.match(reply.text, /Привет, Аня!/);
  assert.match(reply.text, /камерой или нажимая на цвета/);
  assert.match(reply.text, /по шагам/);
  assert.deepEqual(reply.reply_markup, { inline_keyboard: [[{ text: OPEN_BUTTON_TEXT, web_app: { url: APP } }]] });
});

test('/start без адреса Mini App: спокойное объяснение, без кнопки', () => {
  const [reply] = repliesFor(textUpdate(1, '/start'), { me: ME, webAppUrl: '' });
  assert.equal(reply.reply_markup, undefined);
  assert.match(reply.text, /не подключён/);
});

test('кнопка web_app — только для https-адреса', () => {
  for (const url of ['http://127.0.0.1:8787/app/', 'http://example.org/', 'не адрес', '']) {
    for (const text of ['/start', '/help', '/scramble', 'привет']) {
      const replies = repliesFor(textUpdate(1, text), { me: ME, webAppUrl: url });
      assert.equal(replies.length, 1);
      assert.equal(webAppButton(replies[0]), undefined, `${text} при ${url}`);
    }
  }
  const [reply] = repliesFor(textUpdate(1, 'привет'), { me: ME, webAppUrl: APP });
  assert.equal(webAppButton(reply).url, APP);
});

test('имя пользователя экранируется в HTML', () => {
  const [reply] = repliesFor(textUpdate(1, '/start', { from: { first_name: '<b>Хакер</b> & Ко' } }), { me: ME });
  assert.match(reply.text, /&lt;b&gt;Хакер&lt;\/b&gt; &amp; Ко/);
});

test('/help — короткая инструкция со списком команд', () => {
  const [reply] = repliesFor(textUpdate(1, '/help'), { me: ME, webAppUrl: APP });
  assert.match(reply.text, /Как пользоваться/);
  for (const c of ['/start', '/scramble', '/help']) assert.ok(reply.text.includes(c));
  assert.equal(webAppButton(reply).url, APP);
});

test('/scramble — 20 ходов из модели кубика в <code> и подсказка', () => {
  const [reply] = repliesFor(textUpdate(1, '/scramble'), { me: ME, webAppUrl: APP });
  const code = /<code>(.+)<\/code>/.exec(reply.text)[1];
  const moves = parseMoves(code);
  assert.equal(moves.length, 20);
  assert.match(reply.text, /белым центром вверх и зелёным к себе/);
  const fixed = repliesFor(textUpdate(1, '/scramble'), { me: ME, scramble: () => ['R', "U'", 'F2'] })[0];
  assert.match(fixed.text, /<code>R U' F2<\/code>/);
});

test('другой текст и фото — короткий дружелюбный ответ с той же кнопкой', () => {
  const [reply] = repliesFor(textUpdate(1, 'как собрать?'), { me: ME, webAppUrl: APP });
  assert.match(reply.text, /\/start, \/help и \/scramble/);
  assert.equal(webAppButton(reply).url, APP);
  const photo = { update_id: 2, message: { chat: { id: 5, type: 'private' }, from: { id: 5, is_bot: false }, photo: [{}] } };
  const [p] = repliesFor(photo, { me: ME, webAppUrl: APP });
  assert.match(p.text, /камера/);
  assert.equal(webAppButton(p).url, APP);
});

test('игнорируются: боты, правки, каналы, служебные сообщения, команды другим ботам', () => {
  const opts = { me: ME, webAppUrl: APP };
  assert.deepEqual(repliesFor(textUpdate(1, '/start', { from: { is_bot: true } }), opts), []);
  assert.deepEqual(repliesFor({ update_id: 1, edited_message: textUpdate(1, '/start').message }, opts), []);
  assert.deepEqual(repliesFor({ update_id: 1, channel_post: textUpdate(1, '/start').message }, opts), []);
  assert.deepEqual(repliesFor(textUpdate(1, '/start', { chatType: 'channel' }), opts), []);
  assert.deepEqual(repliesFor({ update_id: 1, message: { chat: { id: 1, type: 'private' }, from: { id: 1 }, new_chat_title: 'x' } }), []);
  assert.deepEqual(repliesFor(textUpdate(1, '/start@someone_else_bot'), opts), []);
  assert.equal(repliesFor(textUpdate(1, '/START@Test_Cube_Coach_Bot hello'), opts).length, 1);
});

test('в группах — только команды и без web_app (Telegram не разрешает): ссылка в личный чат', () => {
  const opts = { me: ME, webAppUrl: APP };
  const [reply] = repliesFor(textUpdate(1, '/start', { chatType: 'supergroup', chatId: -100 }), opts);
  assert.equal(webAppButton(reply), undefined);
  assert.equal(reply.reply_markup.inline_keyboard[0][0].url, `https://t.me/${ME.username}`);
  assert.deepEqual(repliesFor(textUpdate(2, 'привет всем', { chatType: 'group' }), opts), []);
});

test('parseCommand', () => {
  assert.deepEqual(parseCommand('/start'), { name: 'start', to: null });
  assert.deepEqual(parseCommand('/Help@My_Bot'), { name: 'help', to: 'My_Bot' });
  assert.deepEqual(parseCommand('/start payload'), { name: 'start', to: null });
  assert.equal(parseCommand('start'), null);
  assert.equal(parseCommand('/старт'), null);
});

// ---------------------------------------------------------------------------
// Запуск и long polling
// ---------------------------------------------------------------------------

test('start: getMe, команды, кнопка меню web_app; статус running с данными бота', async () => {
  const { bot, fake } = makeBot();
  const status = await bot.start();
  try {
    assert.equal(status.state, 'running');
    assert.equal(status.running, true);
    assert.deepEqual(status.bot, { id: ME.id, username: ME.username, first_name: ME.first_name });
    assert.deepEqual(fake.calls.slice(0, 3).map((c) => c.method), ['getMe', 'setMyCommands', 'setChatMenuButton']);
    assert.deepEqual(fake.callsOf('setMyCommands')[0].params, { commands: COMMANDS });
    assert.deepEqual(COMMANDS.map((c) => c.command), ['start', 'help', 'scramble']);
    assert.deepEqual(fake.callsOf('setChatMenuButton')[0].params, {
      menu_button: { type: 'web_app', text: MENU_BUTTON_TEXT, web_app: { url: APP } },
    });
    assert.equal(fake.callsOf('deleteWebhook').length, 0, 'webhook не трогаем без кнопки');
  } finally {
    await bot.stop();
  }
});

test('без адреса Mini App кнопка меню — обычная', async () => {
  const { bot, fake } = makeBot({ webAppUrl: '' });
  await bot.start();
  await bot.stop();
  assert.deepEqual(fake.callsOf('setChatMenuButton')[0].params, { menu_button: { type: 'default' } });
});

test('polling: offset растёт, на каждое сообщение — sendMessage', async () => {
  const fake = createFakeTelegram();
  fake.queue(textUpdate(10, '/start'), textUpdate(11, 'привет'));
  const { bot } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('sendMessage').length >= 2);
    await waitFor(() => fake.callsOf('getUpdates').length >= 2);
    const polls = fake.callsOf('getUpdates').map((c) => c.params);
    assert.equal(polls[0].offset, undefined);
    assert.equal(polls[0].timeout, 25);
    assert.deepEqual(polls[0].allowed_updates, ['message']);
    assert.equal(polls[1].offset, 12);
    const sent = fake.callsOf('sendMessage').map((c) => c.params);
    assert.match(sent[0].text, /Привет/);
    assert.equal(webAppButton(sent[0]).url, APP);
    assert.match(sent[1].text, /\/start, \/help и \/scramble/);

    fake.queue(textUpdate(12, '/scramble'));
    await waitFor(() => fake.callsOf('sendMessage').length >= 3);
    await waitFor(() => fake.callsOf('getUpdates').some((c) => c.params.offset === 13));
    assert.equal(bot.status.handled, 3);
  } finally {
    await bot.stop();
  }
});

test('ошибка отправки ответа (пользователь заблокировал бота) не останавливает бота', async () => {
  const fake = createFakeTelegram().on('sendMessage', (params, { n }) => (n === 1
    ? apiError(403, 'Forbidden: bot was blocked by the user')
    : { message_id: 1 }));
  fake.queue(textUpdate(1, '/start'), textUpdate(2, '/help'));
  const { bot, lines } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('sendMessage').length >= 2);
    assert.equal(bot.status.state, 'running');
    assert.ok(lines.some((l) => /Не получилось ответить на \/start/.test(l)));
  } finally {
    await bot.stop();
  }
});

test('stop() быстро прерывает висящий long polling и больше ничего не запрашивает', async () => {
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const { bot } = makeBot({ fake });
  await bot.start();
  await waitFor(() => fake.callsOf('getUpdates').length === 1);
  const t0 = Date.now();
  const status = await bot.stop();
  assert.ok(Date.now() - t0 < 300, `stop занял ${Date.now() - t0} мс`);
  assert.equal(status.state, 'stopped');
  assert.equal(status.running, false);
  const count = fake.calls.length;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fake.calls.length, count);
});

test('401 при опросе → остановка и понятная ошибка про отозванный токен', async () => {
  const fake = createFakeTelegram().on('getUpdates', () => apiError(401, 'Unauthorized'));
  const { bot } = makeBot({ fake });
  await bot.start();
  await waitFor(() => bot.status.state === 'error');
  assert.equal(bot.status.lastError, 'Токен не подходит — возможно, его отозвали в @BotFather. Вставьте новый.');
  assert.equal(bot.status.running, false);
  const count = fake.callsOf('getUpdates').length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fake.callsOf('getUpdates').length, count, 'после 401 опрос прекращён');
});

test('409 (webhook или вторая копия) → остановка, conflict и объяснение', async () => {
  const fake = createFakeTelegram().on('getUpdates', () => apiError(409,
    "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first"));
  const { bot } = makeBot({ fake });
  await bot.start();
  await waitFor(() => bot.status.state === 'error');
  assert.equal(bot.status.conflict, true);
  assert.match(bot.status.lastError, /webhook/);
  assert.match(bot.status.lastError, /Отключить webhook/);
  assert.equal(fake.callsOf('deleteWebhook').length, 0, 'webhook сам не отключается');

  const other = createFakeTelegram().on('getUpdates', () => apiError(409, 'Conflict: terminated by other getUpdates request'));
  const second = makeBot({ fake: other }).bot;
  await second.start();
  await waitFor(() => second.status.state === 'error');
  assert.match(second.status.lastError, /уже запущен в другом месте/);
});

test('429 → пауза ровно на retry_after, затем опрос продолжается', async () => {
  const fake = createFakeTelegram().on('getUpdates', (params, { n }) => (n === 1
    ? apiError(429, 'Too Many Requests: retry after 7', { retry_after: 7 })
    : emptyPoll()));
  const { bot, waits } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('getUpdates').length >= 3);
    assert.equal(waits[0], 7000);
    assert.equal(bot.status.state, 'running');
  } finally {
    await bot.stop();
  }
});

test('сетевые ошибки → паузы 1 с → 2 с → … → 30 с, после успеха снова 1 с', async () => {
  const failing = new Set([1, 2, 3, 4, 5, 6, 7, 9]);
  const fake = createFakeTelegram().on('getUpdates', (params, { n }) => {
    if (failing.has(n)) throw new TypeError('fetch failed');
    return emptyPoll();
  });
  const { bot, waits } = makeBot({ fake });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('getUpdates').length >= 10);
    assert.deepEqual(waits.slice(0, 8), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 1000]);
    assert.equal(bot.status.state, 'running');
  } finally {
    await bot.stop();
  }
});

test('нет сети при запуске: состояние starting с предупреждением, затем сам подключается', async () => {
  const fake = createFakeTelegram().on('getMe', (params, { n }) => {
    if (n <= 2) throw new TypeError('fetch failed');
    return BOT_INFO;
  });
  let release;
  const gate = new Promise((r) => { release = r; });
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); await gate; };
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const bot = createBot({ client, config: { webAppUrl: APP }, sleep });
  const first = await bot.start();
  assert.equal(first.state, 'starting');
  assert.match(first.warning, /Нет связи с Telegram/);
  release();
  await waitFor(() => bot.status.state === 'running');
  assert.deepEqual(waits.slice(0, 2), [1000, 2000]);
  await bot.stop();
});

test('getMe 401 при запуске → error без опроса', async () => {
  const fake = createFakeTelegram().on('getMe', () => apiError(401, 'Unauthorized'));
  const { bot } = makeBot({ fake });
  const status = await bot.start();
  assert.equal(status.state, 'error');
  assert.match(status.lastError, /Токен не подходит/);
  assert.equal(fake.callsOf('getUpdates').length, 0);
  assert.equal(fake.callsOf('setMyCommands').length, 0);
});

test('ошибка настройки меню не мешает работе (кроме отозванного токена)', async () => {
  const fake = createFakeTelegram().on('setChatMenuButton', () => apiError(400, 'Bad Request: WEB_APP_URL_INVALID'));
  const { bot, lines } = makeBot({ fake });
  const status = await bot.start();
  try {
    assert.equal(status.state, 'running');
    // Telegram не принял адрес — владелец видит это на странице настройки, а не только в журнале.
    assert.equal(status.warning, WEBAPP_REJECTED_TEXT);
    assert.ok(lines.some((l) => /не принял адрес Mini App/.test(l)));
  } finally {
    await bot.stop();
  }

  const other = createFakeTelegram().on('setMyCommands', () => apiError(500, 'Internal Server Error'));
  const second = makeBot({ fake: other });
  const s2 = await second.bot.start();
  try {
    assert.equal(s2.state, 'running');
    assert.equal(s2.warning, null, 'временная беда с командами — без постоянного предупреждения');
    assert.ok(second.lines.some((l) => /Не получилось настроить команды/.test(l)));
  } finally {
    await second.bot.stop();
  }
});

test('повторный start не создаёт второй цикл опроса; после stop можно запустить снова', async () => {
  const fake = createFakeTelegram();
  fake.longPollMs = Infinity;
  const { bot } = makeBot({ fake });
  await bot.start();
  await bot.start();
  await waitFor(() => fake.callsOf('getUpdates').length >= 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fake.callsOf('getMe').length, 1);
  assert.equal(fake.callsOf('getUpdates').length, 1);
  await bot.stop();
  const again = await bot.start();
  assert.equal(again.state, 'running');
  assert.equal(fake.callsOf('getMe').length, 2);
  await bot.stop();
});

test('в журнале бота нет токена', async () => {
  const fake = createFakeTelegram().on('getUpdates', () => apiError(401, 'Unauthorized'));
  const { bot, logText } = makeBot({ fake });
  await bot.start();
  await waitFor(() => bot.status.state === 'error');
  assert.ok(logText().length > 0);
  assert.ok(!logText().includes(TOKEN));
  assert.ok(!JSON.stringify(bot.status).includes(TOKEN));
});
