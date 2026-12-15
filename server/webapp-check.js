// Проверка адреса Mini App: открывается ли по нему сам тренажёр, а не страница ошибки
// (например, 404 GitHub Pages, пока Pages не включён или ещё не опубликован).
// Один GET с коротким таймаутом; редиректы — вручную и только на https:// в интернете.
// Telegram принимает любой https-адрес, поэтому без этой проверки владелец узнал бы
// о проблеме только от людей, у которых вместо тренажёра открылась ошибка.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { WEBAPP_DIR, isLocalHost } from './config.js';

export const WEBAPP_CHECK_TIMEOUT_MS = 5000;
/** Заголовок страницы тренажёра (webapp/index.html) — по нему узнаём, что открылся он. */
export const APP_TITLE = 'Кубик: учимся собирать';
const MAX_HTML_BYTES = 256 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

const TLS_CODES = /^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_|HOSTNAME_MISMATCH)/;

/** <title> из webapp/index.html этого компьютера (null — файла нет). */
export function localAppTitle(webappDir = WEBAPP_DIR) {
  try {
    return pageTitle(readFileSync(path.join(webappDir, 'index.html'), 'utf8'));
  } catch {
    return null;
  }
}

function pageTitle(html) {
  const m = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html);
  if (!m) return null;
  return m[1]
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Постоянная метка тренажёра в webapp/index.html: <meta name="application-name" content="cube-coach">. */
export const APP_MARKER = 'cube-coach';

function hasMarker(html) {
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (/\bname\s*=\s*["']?application-name["']?(?=[\s>/])/i.test(tag)
      && new RegExp(`\\bcontent\\s*=\\s*["']?${APP_MARKER}["']?(?=[\\s>/])`, 'i').test(tag)) return true;
  }
  return false;
}

/**
 * Похожа ли страница на тренажёр: его метка (application-name), тот же заголовок или его
 * загрузчик (js/app.js + скрипт Telegram).
 */
export function looksLikeApp(html, titles = [APP_TITLE]) {
  if (hasMarker(html)) return true;
  const title = pageTitle(html);
  if (title && titles.some((t) => t && t === title)) return true;
  return html.includes('js/app.js') && html.includes('telegram-web-app.js');
}

const isGithubPages = (url) => {
  try {
    return /(^|\.)github\.io$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

const PAGES_ADVICE =
  'Включите GitHub Pages: в репозитории на GitHub откройте Settings → Pages, в «Source» выберите '
  + '«GitHub Actions» и дождитесь публикации — пару минут после изменений в ветке main. '
  + 'Если Pages уже включён — проверьте адрес.';
const OPEN_ADVICE = 'Откройте адрес в браузере: там должен быть тренажёр. Если нет — проверьте адрес.';

/** Причина (со строчной буквы) и совет для каждого вида неудачи. */
function describe(kind, { status, url }) {
  switch (kind) {
    case 'not-found':
      return {
        reason: `сайт отвечает «страница не найдена» (ошибка ${status})`,
        advice: isGithubPages(url) ? PAGES_ADVICE : OPEN_ADVICE,
      };
    case 'http-error':
      return { reason: `сайт отвечает ошибкой ${status}`, advice: 'Проверьте адрес или попробуйте чуть позже.' };
    case 'other-site':
      return { reason: 'по адресу открывается другая страница, а не тренажёр', advice: OPEN_ADVICE };
    case 'timeout':
      return {
        reason: `сайт не ответил за ${Math.round(WEBAPP_CHECK_TIMEOUT_MS / 1000)} секунд`,
        advice: 'Проверьте адрес и интернет.',
      };
    case 'dns':
      return { reason: 'такого сайта не нашлось', advice: 'Проверьте, нет ли в адресе опечатки.' };
    case 'tls':
      return {
        reason: 'у сайта неправильный сертификат https',
        advice: 'Telegram такой адрес не откроет. Подойдёт, например, бесплатный GitHub Pages.',
      };
    case 'insecure-redirect':
      return {
        reason: 'адрес перенаправляет на страницу без https://',
        advice: 'Telegram такую страницу не откроет. Укажите адрес, который сразу открывается по https://.',
      };
    case 'too-many-redirects':
      return { reason: 'адрес перенаправляет по кругу', advice: OPEN_ADVICE };
    default:
      return { reason: 'не получилось связаться с сайтом', advice: 'Проверьте адрес и интернет.' };
  }
}

function result(kind, { url, status = null }) {
  const checkedAt = new Date().toISOString();
  if (kind === 'ok') {
    return {
      ok: true, kind, status, url, checkedAt, reason: '', advice: '',
      message: 'Тренажёр открывается по этому адресу ✓',
      warning: '',
    };
  }
  const { reason, advice } = describe(kind, { status, url });
  return {
    ok: false,
    kind,
    status,
    url,
    checkedAt,
    reason,
    advice,
    /** Для поля адреса на странице настройки. */
    message: `Тренажёр по этому адресу не открывается: ${reason}. ${advice}`,
    /** Для карточки состояния, когда адрес уже сохранён. */
    warning: `Кнопка тренажёра в Telegram сейчас не работает: ${reason}. ${advice} `
      + 'Как только сайт заработает, это предупреждение исчезнет само.',
  };
}

function errorKind(err, timedOut) {
  if (timedOut) return 'timeout';
  const code = String(err?.cause?.code || err?.code || '');
  if (code === 'ENOTFOUND') return 'dns';
  if (TLS_CODES.test(code)) return 'tls';
  return 'network';
}

/** Прочитать не больше limit байт тела (дальше не нужно — заголовок в начале страницы). */
async function readHead(res, limit = MAX_HTML_BYTES) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    return (await res.text()).slice(0, limit);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).subarray(0, limit).toString('utf8');
}

const discard = (res) => {
  try {
    res.body?.cancel?.().catch?.(() => {});
  } catch { /* не страшно */ }
};

/**
 * probeWebApp(url, { fetchImpl, timeoutMs, titles, signal }) →
 *   { ok, kind, status, url, checkedAt, reason, advice, message, warning }
 * kind: 'ok' | 'not-found' | 'http-error' | 'other-site' | 'timeout' | 'dns' | 'tls' | 'network'
 *       | 'insecure-redirect' | 'too-many-redirects'.
 * Никогда не бросает исключений. Тело страницы наружу не отдаёт.
 */
export async function probeWebApp(url, {
  fetchImpl = globalThis.fetch,
  timeoutMs = WEBAPP_CHECK_TIMEOUT_MS,
  titles = [APP_TITLE, localAppTitle()],
  signal,
} = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  // Тело страницы может «висеть» и после заголовков: таймаут общий на всё.
  const expired = new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve('abort'), { once: true }));
  const race = (p) => Promise.race([p, expired.then(() => { throw new Error('aborted'); })]);

  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const res = await race(fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      }));
      if (REDIRECT_CODES.has(res.status)) {
        discard(res);
        const location = res.headers.get('location');
        if (!location) return result('http-error', { url, status: res.status });
        let next;
        try {
          next = new URL(location, current);
        } catch {
          return result('http-error', { url, status: res.status });
        }
        if (next.protocol !== 'https:' || isLocalHost(next.hostname)) return result('insecure-redirect', { url });
        current = next.href;
        continue;
      }
      if (res.status === 404 || res.status === 410) {
        discard(res);
        return result('not-found', { url, status: res.status });
      }
      if (res.status < 200 || res.status > 299) {
        discard(res);
        return result('http-error', { url, status: res.status });
      }
      const type = String(res.headers.get('content-type') || '').toLowerCase();
      if (type && !/html/.test(type)) {
        discard(res);
        return result('other-site', { url, status: res.status });
      }
      const html = await race(readHead(res));
      return result(looksLikeApp(html, titles) ? 'ok' : 'other-site', { url, status: res.status });
    }
    return result('too-many-redirects', { url });
  } catch (err) {
    return result(errorKind(err, timedOut), { url });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** То, что можно отдать странице настройки (без лишнего). */
export function publicCheck(check) {
  if (!check) return null;
  const { ok, kind, status, url, checkedAt, reason, advice, message, warning } = check;
  return { ok, kind, status, url, checkedAt, reason, advice, message, warning };
}
