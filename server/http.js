// Локальный HTTP-сервер (только 127.0.0.1): страница настройки /setup, API /api/*,
// превью Mini App /app/*. Защита: проверка Host (от DNS rebinding), для POST —
// заголовок X-Cube-Coach: 1, JSON, Origin своего адреса, тело ≤ 16 КБ. CORS нет.

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WEBAPP_DIR, suggestWebAppUrl } from './config.js';
import { silentLog } from './log.js';

export const SETUP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'setup');
export const MAX_BODY_BYTES = 16 * 1024;

/** Подсказка адреса Mini App (GitHub Pages по origin); считается один раз. */
let suggested;

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const COMMON_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

const PAGE_HEADERS = {
  ...COMMON_HEADERS,
  'Content-Security-Policy': CSP,
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const APP_PAGE_HEADERS = {
  ...COMMON_HEADERS,
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
};

/** Значок кубика (и favicon, и логотип страницы настройки). */
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
<polygon points="32,4 56,18 32,32 8,18" fill="#ffd500"/>
<polygon points="8,18 32,32 32,60 8,46" fill="#00a651"/>
<polygon points="32,32 56,18 56,46 32,60" fill="#d0202e"/>
<g fill="none" stroke="#1d2433" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
<path d="M40 27.33 16 13.33M48 22.67 24 8.67M24 27.33 48 13.33M16 22.67 40 8.67"/>
<path d="M8 27.33 32 41.33M8 36.67 32 50.67M16 22.67V50.67M24 27.33V55.33"/>
<path d="M32 41.33 56 27.33M32 50.67 56 36.67M40 27.33V55.33M48 22.67V50.67"/>
<path d="M32 4 56 18V46L32 60 8 46V18ZM8 18 32 32 56 18M32 32V60" stroke-width="2.4"/>
</g>
</svg>
`;

const SETUP_FILES = {
  '/setup': 'index.html',
  '/setup/': 'index.html',
  '/setup/setup.css': 'setup.css',
  '/setup/setup.js': 'setup.js',
};

function send(res, status, body, headers) {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  res.writeHead(status, { ...headers, 'Content-Length': buf.length });
  res.end(buf);
}

function sendJson(res, status, data, extra = {}) {
  send(res, status, JSON.stringify(data), {
    ...PAGE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extra,
  });
}

function sendPage(res, status, title, text) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${esc(title)}</title><link rel="stylesheet" href="/setup/setup.css"></head>`
    + `<body><main class="wrap"><section class="card"><h1>${esc(title)}</h1><p>${esc(text)}</p>`
    + `<p><a class="btn" href="/setup">Открыть страницу настройки</a></p></section></main></body></html>`;
  send(res, status, html, { ...PAGE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
}

function redirect(res, location) {
  send(res, 302, '', { ...COMMON_HEADERS, Location: location });
}

/** Host (и Origin) — только адреса этого сервера: защита от DNS rebinding. */
export function allowedHosts(port) {
  return [`127.0.0.1:${port}`, `localhost:${port}`];
}

function hostAllowed(req, port) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  return allowedHosts(port).includes(host);
}

/** Проверки POST. Возвращает null, если всё в порядке, иначе [код, текст]. */
function postProblem(req, port) {
  if (req.headers['x-cube-coach'] !== '1') return [403, 'Запрос отклонён: нет служебного заголовка.'];
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedHosts(port).map((h) => `http://${h}`).includes(String(origin).toLowerCase())) {
    return [403, 'Запрос отклонён: он пришёл с чужого сайта.'];
  }
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return [403, 'Запрос отклонён: он пришёл с чужого сайта.'];
  }
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return [415, 'Нужен JSON (Content-Type: application/json).'];
  const length = Number(req.headers['content-length']);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return [413, 'Слишком большой запрос.'];
  return null;
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > limit) {
        tooBig = true;
        chunks.length = 0;
        const err = new Error('too big');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooBig) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

const API_ACTIONS = {
  '/api/setup': (manager, body) => manager.setup({
    token: body.token, webAppUrl: body.webAppUrl, allowUnreachable: body.allowUnreachable === true,
  }),
  '/api/bot/start': (manager) => manager.start(),
  '/api/bot/stop': (manager) => manager.stop(),
  '/api/bot/delete-webhook': (manager) => manager.deleteWebhook(),
  '/api/config/forget': (manager) => manager.forget(),
  '/api/webapp/check': (manager, body) => manager.checkWebApp(body.url),
};

/** Частые служебные запросы, которые не нужно писать в журнал терминала. */
const QUIET_ACTIONS = new Set(['/api/webapp/check']);

async function handleApi(req, res, pathname, { manager, port, log }) {
  if (pathname === '/api/status') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { ok: false, error: 'Метод не поддерживается.' }, { Allow: 'GET' });
    }
    const status = await manager.getStatus();
    if (!status.webAppUrl) {
      if (suggested === undefined) suggested = suggestWebAppUrl();
      if (suggested) status.suggestedWebAppUrl = suggested;
    }
    return sendJson(res, 200, status);
  }
  const action = API_ACTIONS[pathname];
  if (!action) return sendJson(res, 404, { ok: false, error: 'Нет такого адреса.' });
  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: 'Метод не поддерживается.' }, { Allow: 'POST' });
  }
  const problem = postProblem(req, port);
  if (problem) {
    req.resume();
    return sendJson(res, problem[0], { ok: false, error: problem[1] }, { Connection: 'close' });
  }
  let body;
  try {
    const text = await readBody(req);
    body = text.trim() ? JSON.parse(text) : {};
  } catch (err) {
    if (err.status === 413) {
      req.resume();
      return sendJson(res, 413, { ok: false, error: 'Слишком большой запрос.' }, { Connection: 'close' });
    }
    return sendJson(res, 400, { ok: false, error: 'Не получилось прочитать запрос (ожидался JSON).' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { ok: false, error: 'Ожидался JSON-объект.' });
  }
  const result = await action(manager, body);
  if (!QUIET_ACTIONS.has(pathname)) log.info(`Страница настройки: ${pathname} → ${result.status}`);
  return sendJson(res, result.status, result.body);
}

async function serveFile(res, file, headers) {
  const body = await fs.readFile(file);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  send(res, 200, body, { ...headers, 'Content-Type': type });
}

function inside(base, target) {
  return target === base || target.startsWith(base + path.sep);
}

/** /app/... → файлы webapp/ (превью Mini App на этом компьютере). */
async function serveWebapp(req, res, pathname, webappDir) {
  let rel;
  try {
    rel = decodeURIComponent(pathname.slice('/app'.length));
  } catch {
    return sendPage(res, 400, 'Неверный адрес', 'В адресе есть ошибка.');
  }
  if (rel.includes('\0')) return sendPage(res, 400, 'Неверный адрес', 'В адресе есть ошибка.');
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  if (segments.includes('..')) return sendPage(res, 403, 'Доступ запрещён', 'Такой адрес открыть нельзя.');
  if (segments.some((s) => s.startsWith('.'))) {
    return sendPage(res, 404, 'Не найдено', 'Такого файла нет.');
  }
  let base;
  try {
    base = await fs.realpath(webappDir);
  } catch {
    return sendPage(res, 404, 'Mini App ещё не готов', 'Папка webapp не найдена.');
  }
  let target = path.resolve(base, segments.join(path.sep));
  if (!inside(base, target)) return sendPage(res, 403, 'Доступ запрещён', 'Такой адрес открыть нельзя.');
  try {
    let st = await fs.stat(target);
    if (st.isDirectory()) {
      if (!pathname.endsWith('/')) return redirect(res, pathname + '/');
      target = path.join(target, 'index.html');
      st = await fs.stat(target);
    }
    if (!st.isFile()) throw new Error('not a file');
    const real = await fs.realpath(target);
    if (!inside(base, real)) return sendPage(res, 403, 'Доступ запрещён', 'Такой адрес открыть нельзя.');
    // Полный CSP сломал бы встроенные стили Mini App, но вставлять превью в чужие рамки незачем.
    const isHtml = path.extname(real).toLowerCase() === '.html';
    return await serveFile(res, real, isHtml ? APP_PAGE_HEADERS : COMMON_HEADERS);
  } catch {
    const atRoot = segments.length === 0;
    return sendPage(res, 404, atRoot ? 'Mini App ещё не готов' : 'Не найдено',
      atRoot ? 'В папке webapp пока нет index.html.' : 'Такого файла нет.');
  }
}

/**
 * createHttpServer({ manager, webappDir, setupDir, log }) → http.Server (ещё не слушает).
 * Порт для проверки Host берётся из server.address() — работает и с портом 0.
 */
export function createHttpServer({
  manager,
  webappDir = WEBAPP_DIR,
  setupDir = SETUP_DIR,
  log = silentLog,
} = {}) {
  const server = http.createServer({ requestTimeout: 30000, headersTimeout: 15000 });

  server.on('request', async (req, res) => {
    const port = server.address()?.port;
    try {
      if (!hostAllowed(req, port)) {
        req.resume();
        return send(res, 403, `Доступ запрещён. Откройте http://127.0.0.1:${port}/setup\n`, {
          ...COMMON_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close',
        });
      }
      let url;
      try {
        url = new URL(req.url, `http://127.0.0.1:${port}`);
      } catch {
        return sendPage(res, 400, 'Неверный адрес', 'В адресе есть ошибка.');
      }
      const { pathname } = url;
      if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname, { manager, port, log });

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        req.resume();
        return send(res, 405, 'Метод не поддерживается.\n', {
          ...COMMON_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD',
        });
      }
      if (pathname === '/') return redirect(res, '/setup');
      if (SETUP_FILES[pathname]) return await serveFile(res, path.join(setupDir, SETUP_FILES[pathname]), PAGE_HEADERS);
      if (pathname === '/setup/icon.svg' || pathname === '/favicon.ico') {
        return send(res, 200, ICON_SVG, { ...PAGE_HEADERS, 'Content-Type': 'image/svg+xml' });
      }
      if (pathname === '/app') return redirect(res, '/app/');
      if (pathname.startsWith('/app/')) return await serveWebapp(req, res, pathname, webappDir);
      return sendPage(res, 404, 'Страница не найдена', 'Здесь ничего нет — всё самое нужное на странице настройки.');
    } catch (err) {
      log.error('Ошибка при ответе на запрос:', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка. Попробуйте ещё раз.' });
      else res.destroy();
    }
  });

  return server;
}
