// Клиент Telegram Bot API без зависимостей (глобальный fetch).
// Токен живёт только в замыкании: его нет ни в свойствах клиента, ни в ошибках,
// ни в журнале. Адрес запроса (в нём токен) наружу никогда не попадает.

import { redact } from './log.js';

const METHOD_RE = /^[A-Za-z]{2,64}$/;
const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Ошибка Bot API или сети.
 * code — error_code Telegram (401, 409, 429…) или HTTP-статус; 0 — ответа не было.
 * kind — 'api' | 'network' | 'timeout' | 'aborted' | 'bad-response'.
 */
export class TelegramError extends Error {
  constructor({ method = '', code = 0, kind = 'api', description = '', retryAfter = null }) {
    super(`Telegram ${method || 'запрос'}: ${description || 'ошибка'}${code ? ` (код ${code})` : ''}`);
    this.name = 'TelegramError';
    this.method = method;
    this.code = code;
    this.kind = kind;
    this.description = description;
    this.retryAfter = retryAfter;
  }

  toJSON() {
    return {
      name: this.name, method: this.method, code: this.code, kind: this.kind,
      description: this.description, retryAfter: this.retryAfter,
    };
  }
}

/** Ошибка из-за связи (стоит повторить позже), а не из-за токена или запроса. */
export function isTransient(err) {
  if (!(err instanceof TelegramError)) return true;
  if (err.kind === 'network' || err.kind === 'timeout' || err.kind === 'bad-response') return true;
  return err.code === 429 || err.code >= 500;
}

/** Токен не принят: отозван, неверный или с ошибкой. */
export function isTokenRejected(err) {
  return err instanceof TelegramError && err.kind === 'api' && (err.code === 401 || err.code === 404);
}

export const TOKEN_REJECTED_TEXT =
  'Токен не подходит — возможно, его отозвали в @BotFather. Вставьте новый.';

/** Понятное объяснение ошибки для страницы настройки. */
export function friendlyError(err) {
  if (!(err instanceof TelegramError)) return 'Что-то пошло не так. Попробуйте ещё раз.';
  if (err.kind === 'network') return 'Нет связи с Telegram. Проверьте интернет — бот попробует снова сам.';
  if (err.kind === 'timeout') return 'Telegram долго не отвечает. Проверьте интернет — бот попробует снова сам.';
  if (err.kind === 'aborted') return 'Запрос остановлен.';
  if (isTokenRejected(err)) return TOKEN_REJECTED_TEXT;
  if (err.code === 409) {
    return /webhook/i.test(err.description)
      ? 'У этого бота включён webhook: Telegram отправляет его сообщения на другой адрес, '
        + 'поэтому отсюда бот их не получает. Нажмите «Отключить webhook», чтобы бот работал с этого компьютера.'
      : 'Этот бот уже запущен в другом месте — в другом окне или на другом компьютере. '
        + 'Закройте ту копию и нажмите «Запустить». Если других копий точно нет, нажмите «Отключить webhook».';
  }
  if (err.code === 429) {
    const wait = err.retryAfter ? ` ${err.retryAfter} с` : '';
    return `Telegram просит немного подождать${wait} — слишком много запросов. Бот продолжит сам.`;
  }
  if (err.code >= 500 || err.kind === 'bad-response') {
    return 'У Telegram временные неполадки. Бот попробует снова сам.';
  }
  return `Telegram ответил ошибкой ${err.code}${err.description ? `: ${err.description}` : ''}.`;
}

/**
 * createTelegramClient(token, { fetchImpl, baseUrl, timeoutMs }) →
 *   { call(method, params, { signal, timeoutMs }), getMe, getUpdates, sendMessage,
 *     setMyCommands, setChatMenuButton, deleteWebhook }
 */
export function createTelegramClient(token, {
  fetchImpl = globalThis.fetch,
  baseUrl = 'https://api.telegram.org',
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof token !== 'string' || !token) throw new TypeError('Нужен токен бота');
  if (typeof fetchImpl !== 'function') throw new TypeError('Нужна функция fetch');
  const root = String(baseUrl).replace(/\/+$/, '');
  const clean = (text) => redact(String(text ?? ''), [token]);

  async function call(method, params = {}, options = {}) {
    if (!METHOD_RE.test(method)) throw new TypeError('Неизвестный метод Bot API');
    const limitMs = options.timeoutMs ?? timeoutMs;
    const outer = options.signal;
    if (outer?.aborted) throw new TelegramError({ method, kind: 'aborted', description: 'запрос остановлен' });

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, limitMs);
    const onAbort = () => controller.abort();
    outer?.addEventListener('abort', onAbort, { once: true });

    const failure = (err) => {
      if (err instanceof TelegramError) return err;
      if (outer?.aborted) return new TelegramError({ method, kind: 'aborted', description: 'запрос остановлен' });
      if (timedOut) return new TelegramError({ method, kind: 'timeout', description: 'нет ответа вовремя' });
      // Сырой текст исключения может содержать адрес с токеном — берём только код (ECONNRESET и т.п.).
      const code = err?.cause?.code || err?.code;
      const detail = typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? ` (${code})` : '';
      return new TelegramError({ method, kind: 'network', description: 'нет связи с сервером' + detail });
    };

    try {
      let res;
      try {
        res = await fetchImpl(`${root}/bot${token}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params ?? {}),
          signal: controller.signal,
          redirect: 'error',
        });
      } catch (err) {
        throw failure(err);
      }
      let data;
      try {
        data = await res.json();
      } catch (err) {
        if (outer?.aborted || timedOut) throw failure(err);
        throw new TelegramError({
          method, code: res.status || 0, kind: 'bad-response',
          description: `неожиданный ответ сервера (HTTP ${res.status})`,
        });
      }
      if (data && data.ok === true) return data.result;
      if (!data || typeof data !== 'object' || data.ok !== false) {
        // JSON, но не ответ Bot API (например, страница-заглушка Wi-Fi или прокси) — временная беда.
        throw new TelegramError({
          method, code: res.status || 0, kind: 'bad-response',
          description: `неожиданный ответ сервера (HTTP ${res.status})`,
        });
      }
      const retry = Number(data?.parameters?.retry_after);
      throw new TelegramError({
        method,
        code: Number(data?.error_code) || res.status || 0,
        kind: 'api',
        description: clean(data?.description || ''),
        retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null,
      });
    } catch (err) {
      throw failure(err);
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onAbort);
    }
  }

  return {
    call,
    getMe: (options) => call('getMe', {}, options),
    /** Long polling: время ожидания запроса = timeout Telegram + запас. */
    getUpdates: (params = {}, options = {}) => call('getUpdates', params, {
      timeoutMs: ((Number(params.timeout) || 0) * 1000) + 15000,
      ...options,
    }),
    sendMessage: (params, options) => call('sendMessage', params, options),
    setMyCommands: (params, options) => call('setMyCommands', params, options),
    setChatMenuButton: (params, options) => call('setChatMenuButton', params, options),
    deleteWebhook: (params = {}, options) => call('deleteWebhook', params, options),
  };
}
