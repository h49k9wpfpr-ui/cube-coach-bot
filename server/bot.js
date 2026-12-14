// Бот: long polling, команды /start /help /scramble и менеджер, который связывает
// бота с настройками (data/config.json) для страницы настройки.

import { randomScramble } from '../webapp/js/cube/model.js';
import {
  createTelegramClient, friendlyError, isTokenRejected, isTransient, TelegramError,
  TOKEN_REJECTED_TEXT,
} from './telegram.js';
import { checkWebAppUrl, maskToken, tokenProblem } from './config.js';
import { silentLog } from './log.js';

export const COMMANDS = [
  { command: 'start', description: 'Открыть тренажёр' },
  { command: 'help', description: 'Как пользоваться' },
  { command: 'scramble', description: 'Случайная скрамбл-формула' },
];

export const MENU_BUTTON_TEXT = 'Кубик';
export const OPEN_BUTTON_TEXT = '🧩 Открыть тренажёр';
const POLL_TIMEOUT_S = 25;
const MAX_RETRY_AFTER_S = 3600;

/** Пауза, которую прерывает signal (тогда промис просто завершается). */
export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** web_app-кнопку Telegram принимает только с адресом https://. */
export function isHttpsUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export const WEBAPP_REJECTED_TEXT =
  'Telegram не принял адрес Mini App, поэтому кнопки тренажёра в чате нет. Бот отвечает без неё. '
  + 'Проверьте адрес: он должен открываться в браузере телефона и начинаться с https://. '
  + 'Исправить — кнопкой «Изменить адрес Mini App».';

/** Ошибка 400 из-за адреса кнопки (BUTTON_URL_INVALID, WEB_APP_URL_INVALID и т.п.). */
function isWebAppRejection(err) {
  return err instanceof TelegramError && err.kind === 'api' && err.code === 400
    && /url|button|web_?app/i.test(err.description || '');
}

function hasWebAppButton(params) {
  const rows = params?.reply_markup?.inline_keyboard;
  return Array.isArray(rows) && rows.some((row) => Array.isArray(row) && row.some((b) => b && b.web_app));
}

// ---------------------------------------------------------------------------
// Ответы на сообщения (чистые функции — легко проверять)
// ---------------------------------------------------------------------------

function openKeyboard(webAppUrl) {
  return { inline_keyboard: [[{ text: OPEN_BUTTON_TEXT, web_app: { url: webAppUrl } }]] };
}

function privateChatKeyboard(username) {
  if (!username) return undefined;
  return { inline_keyboard: [[{ text: 'Открыть в личном чате', url: `https://t.me/${username}` }]] };
}

const NOT_CONNECTED =
  'Тренажёр пока не подключён: владелец бота ещё не указал адрес Mini App. '
  + 'Как только он это сделает, здесь появится кнопка.';

/** mode: 'app' — есть кнопка тренажёра, 'none' — Mini App не подключён, 'group' — групповой чат. */
function greetingText(name, mode) {
  const hello = name ? `Привет, ${escapeHtml(name)}! 👋` : 'Привет! 👋';
  const ending = {
    app: 'Нажмите «Открыть тренажёр» ниже 👇',
    none: `${NOT_CONNECTED} А пока можно размяться: /scramble пришлёт формулу, чтобы перемешать кубик.`,
    group: 'Тренажёр открывается в личном чате со мной — нажмите кнопку ниже.',
  }[mode];
  return [
    hello,
    '',
    'Я <b>Cube Coach</b> — помогу научиться собирать кубик Рубика 3×3.',
    '',
    '<b>Что можно делать в тренажёре:</b>',
    '📚 учиться по шагам — простым методом для начинающих, с объяснением каждого хода;',
    '📷 показать свой кубик — камерой или нажимая на цвета;',
    '🧩 дособрать его с подсказками — и понять, почему ход именно такой, чтобы в следующий раз справиться самому.',
    '',
    ending,
  ].join('\n');
}

function helpText(hasApp, isPrivate = true) {
  let first;
  if (!isPrivate) first = '1. Тренажёр открывается в личном чате со мной — нажмите кнопку ниже или найдите меня в поиске Telegram.';
  else if (hasApp) first = '1. Откройте тренажёр — кнопкой «🧩 Открыть тренажёр» или кнопкой «Кубик» рядом с полем ввода.';
  else first = '1. Тренажёр откроется кнопкой «Кубик» рядом с полем ввода — когда владелец бота его подключит.';
  return [
    '<b>Как пользоваться</b>',
    '',
    first,
    '2. Если кубик для вас новый — начните с уроков: от первого креста до последнего слоя, по одному шагу.',
    '3. Чтобы собрать свой кубик, покажите его тренажёру: сфотографируйте грани или раскрасьте развёртку нажатиями. '
      + 'Тренажёр подскажет, как держать кубик и какой ход сделать, — и объяснит зачем.',
    '',
    '<b>Команды</b>',
    '/start — открыть тренажёр',
    '/scramble — случайная формула, чтобы перемешать кубик',
    '/help — эта подсказка',
    '',
    'Всё бесплатно и без регистрации.',
  ].join('\n');
}

function scrambleText(moves) {
  return [
    '🎲 <b>Формула для перемешивания</b>',
    '',
    `<code>${escapeHtml(moves.join(' '))}</code>`,
    '',
    'Держите кубик белым центром вверх и зелёным к себе и делайте ходы по порядку.',
    'Буква — какую грань крутить: <b>R</b> правую, <b>L</b> левую, <b>U</b> верхнюю, <b>D</b> нижнюю, '
      + '<b>F</b> переднюю, <b>B</b> заднюю.',
    'Без значка — по часовой стрелке (если смотреть прямо на эту грань), <b>\'</b> — против часовой, '
      + '<b>2</b> — на пол-оборота.',
  ].join('\n');
}

function otherText(hasApp) {
  return [
    'Я понимаю команды /start, /help и /scramble 🙂',
    hasApp
      ? 'Всё самое интересное — в тренажёре: уроки, ваш кубик и подсказки по шагам.'
      : 'Тренажёр с уроками и подсказками скоро появится — владелец бота ещё не подключил его.',
  ].join('\n');
}

function photoText(hasApp) {
  return hasApp
    ? 'Фото в чате я пока не разбираю 🙂 Покажите кубик в тренажёре — там камера сама распознает цвета.'
    : 'Фото в чате я пока не разбираю 🙂 Когда тренажёр подключат, кубик можно будет показать камерой прямо в нём.';
}

const MEDIA_KEYS = ['photo', 'sticker', 'animation', 'video', 'video_note', 'voice', 'audio', 'document'];

/** Команда из текста: «/start@my_bot payload» → { name: 'start', to: 'my_bot' }. */
export function parseCommand(text) {
  const m = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{1,64}))?(?:\s|$)/.exec(text || '');
  if (!m) return null;
  return { name: m[1].toLowerCase(), to: m[2] || null };
}

/**
 * Какие сообщения отправить в ответ на update.
 * → массив параметров sendMessage (пустой — не отвечать).
 */
export function repliesFor(update, { me = null, webAppUrl = '', scramble = () => randomScramble(20) } = {}) {
  const message = update?.message;
  if (!message || !message.chat) return [];                 // edited_message, channel_post и т.п.
  if (message.from?.is_bot) return [];                      // сообщения других ботов
  const chat = message.chat;
  if (chat.type === 'channel') return [];
  const isPrivate = chat.type === 'private';
  const hasApp = isPrivate && isHttpsUrl(webAppUrl);
  const text = typeof message.text === 'string' ? message.text : '';
  const command = parseCommand(text);

  if (command?.to && me?.username && command.to.toLowerCase() !== me.username.toLowerCase()) {
    return [];                                              // команда для другого бота
  }

  const base = { chat_id: chat.id, parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
  // message_thread_id есть и у обычных ответов в супергруппах (ветка ответов), но отправить
  // в неё нельзя — Telegram ответит «message thread not found». Только для тем форума.
  if (message.is_topic_message && message.message_thread_id) base.message_thread_id = message.message_thread_id;
  const appMarkup = hasApp ? { reply_markup: openKeyboard(webAppUrl) } : {};
  const groupMarkup = () => {
    const kb = privateChatKeyboard(me?.username);
    return kb ? { reply_markup: kb } : {};
  };

  if (command) {
    if (command.name === 'start') {
      const name = message.from?.first_name || '';
      if (!isPrivate) return [{ ...base, text: greetingText(name, 'group'), ...groupMarkup() }];
      return [{ ...base, text: greetingText(name, hasApp ? 'app' : 'none'), ...appMarkup }];
    }
    if (command.name === 'help') {
      return [{ ...base, text: helpText(isHttpsUrl(webAppUrl), isPrivate), ...(isPrivate ? appMarkup : groupMarkup()) }];
    }
    if (command.name === 'scramble') {
      return [{ ...base, text: scrambleText(scramble()), ...appMarkup }];
    }
  }

  if (!isPrivate) return [];                                // в группах — только команды
  if (text) return [{ ...base, text: otherText(hasApp), ...appMarkup }];
  if (MEDIA_KEYS.some((k) => message[k])) {
    return [{ ...base, text: photoText(hasApp), ...appMarkup }];
  }
  return [];                                                // служебные сообщения
}

function commandLabel(update) {
  const cmd = parseCommand(update?.message?.text);
  return cmd ? '/' + cmd.name : 'сообщение';
}

// ---------------------------------------------------------------------------
// Бот: проверка токена, команды и меню, long polling
// ---------------------------------------------------------------------------

/**
 * createBot({ client, config: { webAppUrl }, log, sleep, backoff, scramble }) →
 *   { start(), stop(), status }
 * start() → Promise<status> после первой попытки подключения (getMe + команды + меню).
 *   Если сети нет, бот остаётся в состоянии 'starting' и сам повторяет попытки.
 * status → { state: 'stopped'|'starting'|'running'|'error', running, bot, lastError,
 *            warning, conflict, tokenRejected, handled }
 * warning — временная беда со связью или постоянная подсказка, что Telegram не принял
 *   адрес Mini App (тогда бот отвечает без кнопки тренажёра).
 */
export function createBot({
  client,
  config = {},
  log = silentLog,
  sleep: wait = sleep,
  backoff = {},
  scramble = () => randomScramble(20),
} = {}) {
  if (!client) throw new TypeError('Нужен клиент Telegram');
  const webAppUrl = isHttpsUrl(config.webAppUrl) ? config.webAppUrl : '';
  const initialMs = backoff.initialMs ?? 1000;
  const maxMs = backoff.maxMs ?? 30000;

  let state = 'stopped';
  let me = null;
  let lastError = null;
  let warning = null;          // временное: нет связи, 429 — исчезает после удачного запроса
  let setupWarning = null;     // постоянное, пока бот работает: Telegram не принял адрес Mini App
  let conflict = false;
  let tokenRejected = false;
  let offset;
  let handled = 0;
  let controller = null;
  let loop = null;
  let firstAttempt = null;

  const snapshot = () => ({
    state,
    running: state === 'running',
    bot: me ? { id: me.id, username: me.username || '', first_name: me.first_name || '' } : null,
    lastError,
    warning: warning || setupWarning,
    conflict,
    tokenRejected,
    handled,
  });

  function fail(err, { isConflict = false } = {}) {
    state = 'error';
    warning = null;
    setupWarning = null;
    conflict = isConflict;
    tokenRejected = isTokenRejected(err);
    lastError = tokenRejected ? TOKEN_REJECTED_TEXT : friendlyError(err);
    log.error(lastError);
  }

  /** Telegram отказался принять адрес Mini App (кнопку меню или web_app в сообщении). */
  function rejectWebApp(err) {
    if (setupWarning) return;
    setupWarning = WEBAPP_REJECTED_TEXT;
    log.warn(`${WEBAPP_REJECTED_TEXT} (${friendlyError(err)})`);
  }

  /** Повторяемые ошибки: пауза (retry_after для 429, иначе растущая). */
  async function pause(err, delay, signal) {
    warning = friendlyError(err);
    if (err instanceof TelegramError && err.code === 429 && err.retryAfter) {
      const ms = Math.min(err.retryAfter, MAX_RETRY_AFTER_S) * 1000;
      log.warn(`Telegram просит подождать ${Math.round(ms / 1000)} с.`);
      await wait(ms, signal);
      return delay;
    }
    log.warn(`${warning} Следующая попытка через ${Math.round(delay / 1000)} с.`);
    await wait(delay, signal);
    return Math.min(delay * 2, maxMs);
  }

  async function send(params, signal) {
    try {
      await client.sendMessage(params, { signal });
    } catch (err) {
      if (err instanceof TelegramError && err.code === 429 && err.retryAfter && err.retryAfter <= 60 && !signal.aborted) {
        await wait(err.retryAfter * 1000, signal);
        if (!signal.aborted) await client.sendMessage(params, { signal });
        return;
      }
      throw err;
    }
  }

  async function handleUpdate(update, signal) {
    // После отказа Telegram кнопку больше не предлагаем — отвечаем как без Mini App.
    const appUrl = () => (setupWarning ? '' : webAppUrl);
    let replies = repliesFor(update, { me, webAppUrl: appUrl(), scramble });
    for (let i = 0; i < replies.length; i += 1) {
      if (signal.aborted) return;
      try {
        await send(replies[i], signal);
      } catch (err) {
        // Telegram не принял кнопку тренажёра (плохой адрес Mini App) — ответить без неё,
        // чтобы человек не остался без ответа, а владелец увидел подсказку на странице настройки.
        if (!isWebAppRejection(err) || !hasWebAppButton(replies[i]) || signal.aborted) throw err;
        rejectWebApp(err);
        replies = repliesFor(update, { me, webAppUrl: appUrl(), scramble });
        if (replies[i]) await send(replies[i], signal);
      }
    }
    if (replies.length) {
      handled += 1;
      log.info(`Ответил на ${commandLabel(update)}.`);
    }
  }

  async function connect(signal, ready) {
    let delay = initialMs;
    while (!signal.aborted) {
      try {
        const result = await client.getMe({ signal });
        if (!result || typeof result.id !== 'number') {
          throw new TelegramError({ method: 'getMe', kind: 'bad-response', description: 'пустой ответ' });
        }
        me = result;
        return true;
      } catch (err) {
        if (signal.aborted) return false;
        if (!isTransient(err)) {
          fail(err);
          ready();
          return false;
        }
        ready();                                            // первая попытка не удалась — сообщить, но пробовать дальше
        delay = await pause(err, delay, signal);
      }
    }
    return false;
  }

  /** setMyCommands и кнопка меню. Ошибка сети — не повод не запускаться. */
  async function configure(signal) {
    const steps = [
      ['команды', () => client.setMyCommands({ commands: COMMANDS }, { signal })],
      ['кнопку меню', () => client.setChatMenuButton({
        menu_button: webAppUrl
          ? { type: 'web_app', text: MENU_BUTTON_TEXT, web_app: { url: webAppUrl } }
          : { type: 'default' },
      }, { signal })],
    ];
    for (const [what, step] of steps) {
      try {
        await step();
      } catch (err) {
        if (signal.aborted) return false;
        if (isTokenRejected(err)) {
          fail(err);
          return false;
        }
        if (what === 'кнопку меню' && webAppUrl && isWebAppRejection(err)) rejectWebApp(err);
        else log.warn(`Не получилось настроить ${what}: ${friendlyError(err)}`);
      }
    }
    return true;
  }

  async function poll(signal) {
    let delay = initialMs;
    while (!signal.aborted) {
      let updates;
      try {
        updates = await client.getUpdates(
          { offset, timeout: POLL_TIMEOUT_S, allowed_updates: ['message'] },
          { signal },
        );
      } catch (err) {
        if (signal.aborted) return;
        if (isTokenRejected(err)) return fail(err);
        if (err instanceof TelegramError && err.code === 409) return fail(err, { isConflict: true });
        delay = await pause(err, delay, signal);
        continue;
      }
      if (!Array.isArray(updates)) {
        // Без паузы такой ответ закрутил бы цикл вхолостую (и с мгновенным ответом — повесил процесс).
        delay = await pause(new TelegramError({
          method: 'getUpdates', kind: 'bad-response', description: 'вместо списка обновлений пришло другое',
        }), delay, signal);
        continue;
      }
      delay = initialMs;
      warning = null;
      for (const update of updates) {
        if (Number.isSafeInteger(update?.update_id)) offset = update.update_id + 1;
        if (signal.aborted) return;
        try {
          await handleUpdate(update, signal);
        } catch (err) {
          if (signal.aborted) return;
          log.warn(`Не получилось ответить на ${commandLabel(update)}: ${friendlyError(err)}`);
        }
      }
    }
  }

  async function run(signal, ready) {
    if (!(await connect(signal, ready))) return;
    if (!(await configure(signal))) {
      ready();
      return;
    }
    if (signal.aborted) return;
    state = 'running';
    warning = null;
    lastError = null;
    ready();
    log.info(`Бот @${me.username} запущен и ждёт сообщений.`);
    await poll(signal);
  }

  async function start() {
    if (state === 'running') return snapshot();
    if (state === 'starting' && firstAttempt) {
      await firstAttempt;
      return snapshot();
    }
    controller = new AbortController();
    const { signal } = controller;
    state = 'starting';
    lastError = null;
    warning = null;
    setupWarning = null;
    conflict = false;
    tokenRejected = false;
    let markReady;
    firstAttempt = new Promise((resolve) => { markReady = resolve; });
    loop = run(signal, markReady)
      .catch((err) => {
        if (!signal.aborted) fail(err);
      })
      .finally(() => {
        markReady();
        if (!signal.aborted && state !== 'error') state = 'stopped';
      });
    await firstAttempt;
    return snapshot();
  }

  async function stop() {
    if (controller) controller.abort();
    const pending = loop;
    if (pending) await pending;
    if (state !== 'stopped') log.info('Бот остановлен.');
    state = 'stopped';
    warning = null;
    setupWarning = null;
    lastError = null;
    conflict = false;
    tokenRejected = false;
    controller = null;
    loop = null;
    firstAttempt = null;
    return snapshot();
  }

  return {
    start,
    stop,
    get status() { return snapshot(); },
  };
}

// ---------------------------------------------------------------------------
// Менеджер: настройки + бот, по одному действию за раз
// ---------------------------------------------------------------------------

const TOKEN_UNKNOWN_TEXT =
  'Telegram не узнал этот токен. Проверьте, что скопировали его целиком из сообщения @BotFather. '
  + 'Если токен отозвали — получите новый командой /token.';
const NO_CONNECTION_TEXT =
  'Не получилось связаться с Telegram. Проверьте интернет и попробуйте ещё раз.';

/**
 * createBotManager({ store, log, fetchImpl, baseUrl, timeoutMs, botOptions }) →
 *   { getStatus(), boot(), setup({ token, webAppUrl }), start(), stop(), forget(),
 *     deleteWebhook(), shutdown() }
 * Методы-действия возвращают { status: HTTP-код, body } — body без токена.
 */
export function createBotManager({
  store,
  log = silentLog,
  fetchImpl = globalThis.fetch,
  baseUrl,
  timeoutMs,
  botOptions = {},
  createClient = createTelegramClient,
} = {}) {
  let config = null;
  let loading = null;          // одно чтение файла на всех: параллельный запрос не затрёт свежие настройки
  let problem = null;
  let bot = null;
  let closed = false;
  let chain = Promise.resolve();

  const exclusive = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const clientFor = (token) => createClient(token, {
    fetchImpl, ...(baseUrl ? { baseUrl } : {}), ...(timeoutMs ? { timeoutMs } : {}),
  });

  function ensureLoaded() {
    if (!loading) {
      loading = (async () => {
        config = await store.load();
        problem = config ? null : store.problem;
        if (config) log.addSecret(config.token);
        if (problem) log.warn(problem);
      })();
      loading.catch(() => { loading = null; });             // не получилось — попробовать в следующий раз
    }
    return loading.then(() => config);
  }

  function status() {
    const b = bot?.status;
    const state = !config ? 'not-configured' : (b ? b.state : 'stopped');
    return {
      app: 'cube-coach',
      configured: Boolean(config),
      state,
      running: state === 'running',
      bot: (b && b.bot) || config?.bot || null,
      webAppUrl: config?.webAppUrl || '',
      tokenHint: config ? maskToken(config.token) : null,
      lastError: (b && b.lastError) || (config ? null : problem),
      warning: (b && b.warning) || null,
      conflict: Boolean(b?.conflict),
      tokenRejected: Boolean(b?.tokenRejected),
    };
  }

  const ok = () => ({ status: 200, body: { ok: true, ...status() } });
  const fail = (code, error, field) => ({
    status: code, body: { ok: false, error, ...(field ? { field } : {}) },
  });

  async function startBot() {
    if (closed || !config) return;
    if (bot) await bot.stop();
    if (closed) return;                                     // пока останавливали — программа закрывается
    bot = createBot({
      client: clientFor(config.token),
      config: { webAppUrl: config.webAppUrl },
      log,
      ...botOptions,
    });
    await bot.start();
  }

  async function verify(token) {
    try {
      const me = await clientFor(token).getMe();
      if (!me || typeof me.id !== 'number') return { error: fail(502, NO_CONNECTION_TEXT) };
      return { me };
    } catch (err) {
      if (isTokenRejected(err)) return { error: fail(400, TOKEN_UNKNOWN_TEXT, 'token') };
      if (isTransient(err)) return { error: fail(502, NO_CONNECTION_TEXT) };
      return { error: fail(502, friendlyError(err)) };
    }
  }

  return {
    async getStatus() {
      await ensureLoaded();
      return status();
    },

    /** При запуске программы: есть токен — проверить и запустить бота. */
    boot: () => exclusive(async () => {
      await ensureLoaded();
      if (config) await startBot();
      return status();
    }),

    setup: (input = {}) => exclusive(async () => {
      await ensureLoaded();
      const raw = typeof input.token === 'string' ? input.token.trim() : '';
      let token = raw;
      if (!raw) {
        if (!config) return fail(400, tokenProblem(''), 'token');
        token = config.token;                               // меняем только адрес Mini App
      } else {
        const problemText = tokenProblem(raw);
        if (problemText) return fail(400, problemText, 'token');
      }
      const url = checkWebAppUrl(typeof input.webAppUrl === 'string' ? input.webAppUrl : '');
      if (!url.ok) return fail(400, url.error, 'webAppUrl');

      log.addSecret(token);
      const checked = await verify(token);
      if (checked.error) return checked.error;
      const { me } = checked;

      if (bot) {
        await bot.stop();
        bot = null;
      }
      try {
        config = await store.save({ token, webAppUrl: url.value, bot: me });
      } catch {
        return fail(500, 'Не получилось сохранить настройки на диск. Проверьте, что в папке проекта можно создавать файлы.');
      }
      problem = null;
      log.info(`Токен подошёл: бот @${me.username}. Настройки сохранены.`);
      await startBot();
      return ok();
    }),

    start: () => exclusive(async () => {
      await ensureLoaded();
      if (!config) return fail(409, 'Сначала вставьте токен бота.');
      const s = bot?.status.state;
      if (s !== 'running' && s !== 'starting') await startBot();
      return ok();
    }),

    stop: () => exclusive(async () => {
      await ensureLoaded();
      if (bot) await bot.stop();
      return ok();
    }),

    forget: () => exclusive(async () => {
      await ensureLoaded();
      if (bot) await bot.stop();
      bot = null;
      await store.forget();
      config = null;
      problem = null;
      log.info('Токен удалён с этого компьютера.');
      return ok();
    }),

    /** Только по кнопке владельца: отключить webhook и запустить бота отсюда. */
    deleteWebhook: () => exclusive(async () => {
      await ensureLoaded();
      if (!config) return fail(409, 'Сначала вставьте токен бота.');
      if (bot) await bot.stop();
      const client = clientFor(config.token);
      const checked = await verify(config.token);
      if (checked.error) return checked.error;
      try {
        await client.deleteWebhook({ drop_pending_updates: false });
      } catch (err) {
        return fail(502, isTransient(err) ? NO_CONNECTION_TEXT : friendlyError(err));
      }
      log.info('Webhook отключён по кнопке на странице настройки.');
      await startBot();
      return ok();
    }),

    async shutdown() {
      closed = true;
      if (bot) await bot.stop();
    },
  };
}
