// Точка входа: `npm start` или двойной клик по «Запустить.command».
// Поднимает локальный сервер на 127.0.0.1, запускает бота, если токен уже сохранён,
// а если нет — открывает страницу настройки в браузере.

import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  createConfigStore, resolveDataDir, resolvePort, DEFAULT_PORT, WEBAPP_DIR,
} from './config.js';
import { createBotManager } from './bot.js';
import { createHttpServer } from './http.js';
import { APP_TITLE, localAppTitle } from './webapp-check.js';
import { createLogger, silentLog } from './log.js';

export const HOST = '127.0.0.1';

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/**
 * Собрать и запустить сервер (без запуска бота — для этого manager.boot()).
 * startServer({ port, dataDir, webappDir, fetchImpl, telegramBaseUrl, log, botOptions,
 *   webAppProbe }) → { server, port, url, setupUrl, manager, store, close() }
 * webAppProbe — настройки проверки адреса Mini App (см. createBotManager); запросы идут через
 * тот же fetchImpl, поэтому в тестах с подменённым fetch наружу ничего не уходит.
 */
export async function startServer({
  port = DEFAULT_PORT,
  dataDir = resolveDataDir(),
  webappDir = WEBAPP_DIR,
  fetchImpl = globalThis.fetch,
  telegramBaseUrl,
  timeoutMs,
  log = silentLog,
  botOptions,
  webAppProbe,
} = {}) {
  const store = createConfigStore(dataDir);
  const manager = createBotManager({
    store, log, fetchImpl, baseUrl: telegramBaseUrl, timeoutMs, botOptions,
    // Тренажёр на сайте узнаём по заголовку той же папки webapp, что отдаёт /app/.
    webAppProbe: { titles: [APP_TITLE, localAppTitle(webappDir)], ...webAppProbe },
  });
  const server = createHttpServer({ manager, webappDir, log });
  await listen(server, port, HOST);
  const actual = server.address().port;
  const url = `http://${HOST}:${actual}`;
  let closing = null;
  return {
    server,
    port: actual,
    url,
    setupUrl: `${url}/setup`,
    manager,
    store,
    close() {
      if (!closing) {
        closing = (async () => {
          await manager.shutdown();
          await new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections?.();
          });
        })();
      }
      return closing;
    },
  };
}

/**
 * Чем открыть адрес в браузере по умолчанию: { cmd, args, options } (ничего не запускает).
 * Открываем только свои адреса http://127.0.0.1:<порт>/… — других символов в них нет,
 * поэтому для Windows кавычки не нужны (а «&» в чужом адресе cmd принял бы за команду).
 */
export function browserCommand(url, platform = process.platform) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}(\/[A-Za-z0-9/._-]*)?$/.test(String(url))) {
    throw new TypeError('Открываю в браузере только адреса этого компьютера');
  }
  if (platform === 'darwin') return { cmd: 'open', args: [url], options: {} };
  if (platform === 'win32') {
    return { cmd: 'cmd', args: ['/c', 'start', '""', url], options: { windowsVerbatimArguments: true } };
  }
  return { cmd: 'xdg-open', args: [url], options: {} };
}

/** Открыть адрес в браузере по умолчанию. Ошибки не страшны — адрес напечатан в терминале. */
export function openInBrowser(url, platform = process.platform) {
  try {
    const { cmd, args, options } = browserCommand(url, platform);
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, ...options });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Занят ли порт другой копией Cube Coach (а не чужой программой). */
async function isCubeCoachAt(port) {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/status`, { signal: AbortSignal.timeout(1500) });
    const data = await res.json();
    return data && data.app === 'cube-coach';
  } catch {
    return false;
  }
}

async function main() {
  const log = createLogger();
  const noOpen = process.argv.includes('--no-open') || process.env.CUBE_COACH_NO_OPEN === '1';
  const open = (url) => {
    if (noOpen) return;
    log.plain('Открываю страницу в браузере…');
    openInBrowser(url);
  };

  process.on('uncaughtException', (err) => {
    log.error('Непредвиденная ошибка:', err);
    process.exit(1);
  });
  process.on('unhandledRejection', (err) => {
    log.error('Непредвиденная ошибка:', err instanceof Error ? err : String(err));
  });

  const port = resolvePort();
  if (port === null) {
    log.plain('Переменная CUBE_COACH_PORT должна быть числом от 1 до 65535, например 8788 (или 0 — любой свободный).');
    process.exit(1);
  }

  log.plain('');
  log.plain('  🧩 Cube Coach — тренер по кубику Рубика');
  log.plain('');

  let app;
  try {
    app = await startServer({ port, log });
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      const setupUrl = `http://${HOST}:${port}/setup`;
      if (await isCubeCoachAt(port)) {
        log.plain(`Cube Coach уже запущен в другом окне. Страница настройки: ${setupUrl}`);
        open(setupUrl);
        process.exit(0);
      }
      log.plain(`Порт ${port} уже занят другой программой. Cube Coach не будет её трогать.`);
      const other = port === 8788 ? 8789 : 8788;
      log.plain(`Закройте ту программу или запустите Cube Coach на другом порту: CUBE_COACH_PORT=${other} npm start`);
      process.exit(1);
    }
    if (err.code === 'EACCES') {
      log.plain(`Нет доступа к порту ${port}. Выберите другой: CUBE_COACH_PORT=8788 npm start`);
      process.exit(1);
    }
    throw err;
  }

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) {
      log.plain('Выход без ожидания.');
      process.exit(1);
    }
    stopping = true;
    log.plain('');
    log.info(`Останавливаю Cube Coach (${signal})…`);
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    try {
      await app.close();
    } catch { /* выходим всё равно */ }
    log.info('Готово. До встречи!');
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('Ctrl+C'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  const status = await app.manager.getStatus();
  if (!status.configured) {
    if (status.lastError) log.warn(status.lastError);
    log.plain('Бот ещё не подключён — это займёт пару минут.');
    log.plain(`Откройте в браузере ${app.setupUrl} — там всё по шагам.`);
    log.plain('Окно терминала не закрывайте: страница настройки и бот работают, пока оно открыто.');
    log.plain('');
    open(app.setupUrl);
    return;
  }

  log.info('Проверяю токен и запускаю бота…');
  const after = await app.manager.boot();
  if (after.running) {
    const name = after.bot?.username ? `@${after.bot.username}` : 'Бот';
    log.plain('');
    log.plain(`✅ ${name} работает: https://t.me/${after.bot?.username || ''}`);
    if (!after.webAppUrl) log.plain('   Адрес Mini App не указан — кнопки тренажёра в Telegram пока нет.');
    else if (after.webAppWarning) {
      log.plain('   ⚠️  Тренажёр по адресу Mini App пока не открывается — подробности на странице настройки.');
    }
    log.plain(`   Настройки: ${app.setupUrl}`);
    log.plain(`   Тренажёр на этом компьютере: ${app.url}/app/`);
    log.plain('   Не закрывайте это окно: бот отвечает, пока оно открыто. Остановить — Ctrl+C.');
    log.plain('');
  } else if (after.state === 'starting') {
    log.plain('');
    log.plain('Нет связи с Telegram — бот подключится сам, как только появится интернет.');
    log.plain(`Настройки: ${app.setupUrl}`);
    log.plain('');
  } else {
    log.plain('');
    log.plain(`Бот не запустился: ${after.lastError || 'неизвестная причина'}`);
    log.plain(`Исправить можно на странице настройки: ${app.setupUrl}`);
    log.plain('');
    open(app.setupUrl);
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

const isMain = isMainModule();
if (isMain) {
  main().catch((err) => {
    createLogger().error('Не получилось запустить:', err);
    process.exit(1);
  });
}
