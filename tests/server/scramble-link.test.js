// Бот: формула /scramble открывается в тренажёре той же формулой; тексты бота согласованы
// с тренажёром (одно имя, понятное описание команды, уроки начинаются с ромашки).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBot, repliesFor, scrambleAppUrl, COMMANDS, SCRAMBLE_BUTTON_TEXT, OPEN_BUTTON_TEXT, MENU_BUTTON_TEXT,
} from '../../server/bot.js';
import { createTelegramClient } from '../../server/telegram.js';
import { parseMoves } from '../../webapp/js/cube/model.js';
import { parseHash } from '../../webapp/js/core/router.js';
import {
  TOKEN, BOT_INFO, createFakeTelegram, apiError, recordingSleep, waitFor, textUpdate,
} from './helpers.js';

const APP = 'https://me.github.io/cube-coach-bot/';
const FORMULA = ['R', "U'", 'F2', 'D', "L'", 'B2', 'U', "R'", 'F', 'D2'];
const button = (reply) => reply.reply_markup?.inline_keyboard?.[0]?.[0];
const formulaOf = (reply) => /<code>(.+)<\/code>/.exec(reply.text)[1];

test('/scramble в личке: кнопка открывает тренажёр сразу на этой же формуле', () => {
  const [reply] = repliesFor(textUpdate(1, '/scramble'), { me: BOT_INFO, webAppUrl: APP });
  const b = button(reply);
  assert.equal(b.text, SCRAMBLE_BUTTON_TEXT);
  assert.ok(b.web_app.url.startsWith(`${APP}#/cube?`), b.web_app.url);
  // Так адрес разберёт сам тренажёр (hash-роутер): экран /cube, перемешивание, та же формула.
  const parsed = parseHash(new URL(b.web_app.url).hash);
  assert.equal(parsed.route.path, '/cube');
  assert.equal(parsed.query.flow, 'scramble');
  assert.equal(parsed.query.s, formulaOf(reply));
  assert.equal(parseMoves(parsed.query.s).length, 20);
  assert.match(reply.text, /эту же формулу в тренажёре/);
});

test('ссылка на формулу переживает параметры запуска, которые Telegram дописывает в #', () => {
  const url = scrambleAppUrl(APP, FORMULA);
  for (const tail of ['&tgWebAppData=query_id%3DAA%26user%3D%257B%257D&tgWebAppVersion=7.10&tgWebAppPlatform=ios', '']) {
    const parsed = parseHash(new URL(url + tail).hash);
    assert.equal(parsed.route.path, '/cube');
    assert.equal(parsed.query.flow, 'scramble');
    assert.deepEqual(parseMoves(parsed.query.s), FORMULA);
  }
});

test('scrambleAppUrl: свой #хеш адреса заменяется, путь и ?параметры сохраняются', () => {
  const url = scrambleAppUrl('https://cube.example.org/app/?v=2#/learn', FORMULA);
  const u = new URL(url);
  assert.equal(u.pathname, '/app/');
  assert.equal(u.search, '?v=2');
  assert.equal(parseHash(u.hash).query.s, FORMULA.join(' '));
  assert.doesNotMatch(url, /[\s"<>`]/, 'в адресе нет символов, которые надо экранировать');
});

test('/scramble без тренажёра и в группе — только формула, без обещания кнопки', () => {
  const none = repliesFor(textUpdate(1, '/scramble'), { me: BOT_INFO, webAppUrl: '' })[0];
  assert.equal(none.reply_markup, undefined);
  assert.doesNotMatch(none.text, /Кнопка ниже/);
  const group = repliesFor(textUpdate(2, '/scramble', { chatType: 'supergroup', chatId: -100 }), { me: BOT_INFO, webAppUrl: APP })[0];
  assert.equal(button(group)?.web_app, undefined);
  assert.doesNotMatch(group.text, /Кнопка ниже/);
});

test('другие ответы — по-прежнему кнопка «Открыть тренажёр» на главную', () => {
  for (const text of ['/start', '/help', 'привет']) {
    const [reply] = repliesFor(textUpdate(1, text), { me: BOT_INFO, webAppUrl: APP });
    assert.deepEqual(button(reply), { text: OPEN_BUTTON_TEXT, web_app: { url: APP } }, text);
  }
});

test('тексты бота: описание команды без жаргона, одно имя с тренажёром, уроки — от ромашки', () => {
  const scramble = COMMANDS.find((c) => c.command === 'scramble');
  assert.equal(scramble.description, 'Формула, чтобы перемешать кубик');
  for (const c of COMMANDS) {
    assert.doesNotMatch(c.description, /скрамбл/i);
    assert.ok(c.description.length >= 3 && c.description.length <= 256);
  }
  const start = repliesFor(textUpdate(1, '/start'), { me: BOT_INFO, webAppUrl: APP })[0].text;
  const help = repliesFor(textUpdate(1, '/help'), { me: BOT_INFO, webAppUrl: APP })[0].text;
  for (const text of [start, help]) {
    assert.doesNotMatch(text, /Cube Coach/, 'у тренажёра в Telegram одно имя — «Кубик»');
  }
  assert.match(help, new RegExp(`кнопкой «${MENU_BUTTON_TEXT}»`));
  assert.match(help, /от «ромашки» до последнего слоя/);
  assert.doesNotMatch(help, /первого креста/);
  assert.match(help, /\/scramble — случайная формула, чтобы перемешать кубик/);
});

test('Telegram не принял кнопку формулы — формула всё равно приходит, без кнопки и без обещания', async () => {
  const fake = createFakeTelegram().on('sendMessage', (params) => (params.reply_markup
    ? apiError(400, 'Bad Request: BUTTON_URL_INVALID')
    : { message_id: 1, chat: { id: params.chat_id }, text: params.text }));
  fake.on('getUpdates', async (params, { n }) => {
    if (n === 1) return [textUpdate(1, '/scramble')];
    await new Promise((r) => setTimeout(r, 5));
    return [];
  });
  const { sleep } = recordingSleep();
  const client = createTelegramClient(TOKEN, { fetchImpl: fake.fetch });
  const bot = createBot({ client, config: { webAppUrl: APP }, sleep, scramble: () => FORMULA });
  await bot.start();
  try {
    await waitFor(() => fake.callsOf('sendMessage').length >= 2);
    const [first, second] = fake.callsOf('sendMessage').map((c) => c.params);
    assert.ok(button(first).web_app.url.includes('flow=scramble'));
    assert.equal(second.reply_markup, undefined);
    assert.match(second.text, /<code>R U' F2/);
    assert.doesNotMatch(second.text, /Кнопка ниже/);
    assert.match(bot.status.warning, /не принял адрес Mini App/);
  } finally {
    await bot.stop();
  }
});
