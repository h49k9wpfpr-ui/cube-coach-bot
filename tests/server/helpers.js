// Общие помощники для офлайн-тестов сервера: поддельный Telegram Bot API
// (подменяет fetch, записывает вызовы), сбор журнала, HTTP-запросы с любыми заголовками.
// Настоящих запросов в Telegram нет: fetch подменяется целиком.

import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLogger } from '../../server/log.js';

// Искусственные токены только для офлайн-тестов (формат как у настоящих).
export const TOKEN = '123456789:AAHfakeTokenForOfflineTests_abcdEFGH1234';
export const OTHER_TOKEN = '987654321:BBHanotherFakeTokenOfflineOnly-zyxw9876';
export const BAD_TOKEN = '555555555:CCHrevokedFakeTokenOfflineOnly_qrst5555';

export const BOT_INFO = {
  id: 123456789, is_bot: true, first_name: 'Тренер Кубика', username: 'test_cube_coach_bot',
};
export const OTHER_BOT_INFO = {
  id: 987654321, is_bot: true, first_name: 'Второй бот', username: 'second_cube_bot',
};

const json = (status, data) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});

export const ok = (result) => json(200, { ok: true, result });

/** Страница тренажёра, как её отдаёт хостинг (заголовок — как в webapp/index.html). */
export const APP_PAGE = '<!doctype html><html lang="ru"><head><meta charset="utf-8">'
  + '<title>Кубик: учимся собирать</title></head><body><div id="app"></div></body></html>';
/** Ответ «сайта» для проверки адреса Mini App. */
export const page = (status, html = '', headers = {}) => new Response(html, {
  status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
});
export const apiError = (code, description, parameters) => json(code, {
  ok: false, error_code: code, description, ...(parameters ? { parameters } : {}),
});

function abortError() {
  return new DOMException('This operation was aborted', 'AbortError');
}

/** Ждать, пока signal прервётся или пройдёт ms (тогда resolve). */
function idle(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = ms === Infinity ? null : setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      if (timer) clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

/**
 * Поддельный Bot API.
 *   fake.fetch          — передать как fetchImpl
 *   fake.calls          — [{ token, method, params }]
 *   fake.on(method, fn) — свой ответ: fn(params, { token, signal, n }) → Response | значение result
 *   fake.queue(updates) — следующие getUpdates вернут эти обновления
 *   fake.longPollMs     — сколько «висит» пустой getUpdates (по умолчанию 20 мс; Infinity — до abort)
 * Другие https-адреса — «сайты» (проверка адреса Mini App), тоже без сети:
 *   fake.site(url, fn)  — fn({ n, signal }) → Response; по умолчанию любой адрес отдаёт тренажёр
 *   fake.pageRequests   — [{ url }] — запросы к «сайтам» (в fake.calls их нет)
 */
export function createFakeTelegram({ bots = { [TOKEN]: BOT_INFO, [OTHER_TOKEN]: OTHER_BOT_INFO } } = {}) {
  const calls = [];
  const handlers = new Map();
  const pending = [];
  const counts = new Map();
  const sites = new Map();
  const fake = {
    calls,
    longPollMs: 20,
    urls: [],
    pageRequests: [],
    defaultSite: () => page(200, APP_PAGE),
    site(url, fn) {
      sites.set(url, fn);
      return fake;
    },
    on(method, fn) {
      handlers.set(method, fn);
      return fake;
    },
    off(method) {
      handlers.delete(method);
      return fake;
    },
    queue(...updates) {
      pending.push(...updates);
      return fake;
    },
    callsOf(method) {
      return calls.filter((c) => c.method === method);
    },
    async fetch(url, init = {}) {
      const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/([A-Za-z]+)$/.exec(url);
      if (!m) {
        if (!/^https:\/\/[^/]+\.[^/]+\//.test(String(url))) throw new Error('Неожиданный адрес в тесте');
        const n = fake.pageRequests.filter((r) => r.url === url).length + 1;
        fake.pageRequests.push({ url, method: init.method || 'GET', redirect: init.redirect });
        if (init.signal?.aborted) throw abortError();
        return (sites.get(url) || fake.defaultSite)({ n, signal: init.signal, url });
      }
      fake.urls.push(url);
      const [, token, method] = m;
      const params = init.body ? JSON.parse(init.body) : {};
      const n = (counts.get(method) || 0) + 1;
      counts.set(method, n);
      calls.push({ token, method, params });
      const { signal } = init;
      if (signal?.aborted) throw abortError();
      if (handlers.has(method)) {
        const out = await handlers.get(method)(params, { token, signal, n });
        return out instanceof Response ? out : ok(out);
      }
      if (!bots[token]) return apiError(401, 'Unauthorized');
      switch (method) {
        case 'getMe':
          return ok(bots[token]);
        case 'getUpdates': {
          if (pending.length) return ok(pending.splice(0));
          await idle(fake.longPollMs, signal);
          return ok(pending.splice(0));
        }
        case 'sendMessage':
          return ok({ message_id: calls.length, chat: { id: params.chat_id }, text: params.text });
        default:
          return ok(true);
      }
    },
  };
  return fake;
}

/** Журнал, который собирает строки в массив. */
export function captureLog() {
  const lines = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  return { log, lines, text: () => lines.join('\n') };
}

export async function tempDir(prefix = 'cube-coach-test-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export async function waitFor(predicate, { timeoutMs = 3000, stepMs = 5 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Не дождались условия');
}

/** Пауза для бота в тестах: записывает задержки и сразу продолжает. */
export function recordingSleep() {
  const waits = [];
  const sleep = (ms, signal) => {
    waits.push(ms);
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      setImmediate(resolve);
    });
  };
  return { sleep, waits };
}

/**
 * HTTP-запрос с полным контролем над заголовками (fetch не даёт менять Host).
 * → { status, headers, body (строка), json() }
 */
export function request(port, { method = 'GET', path: reqPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const finalHeaders = { Host: `127.0.0.1:${port}`, ...headers };
    const setHost = finalHeaders.Host !== null;             // Host: null — запрос вовсе без Host
    for (const [k, v] of Object.entries(finalHeaders)) if (v === null) delete finalHeaders[k];
    const req = http.request({
      host: '127.0.0.1', port, method, path: reqPath, headers: finalHeaders, agent: false, setHost,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: text,
          json: () => JSON.parse(text),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

/** POST к API так, как это делает страница настройки. */
export function post(port, apiPath, body = {}, headers = {}) {
  return request(port, {
    method: 'POST',
    path: apiPath,
    headers: {
      'Content-Type': 'application/json',
      'X-Cube-Coach': '1',
      Origin: `http://127.0.0.1:${port}`,
      ...headers,
    },
    body,
  });
}

/** Обновление Telegram с текстовым сообщением. */
export function textUpdate(updateId, text, { chatType = 'private', chatId = 42, from = {} } = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId * 10,
      date: 1_700_000_000,
      chat: { id: chatId, type: chatType },
      from: { id: chatId, is_bot: false, first_name: 'Аня', ...from },
      text,
    },
  };
}
