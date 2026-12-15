// Настройки бота: data/config.json (права 600, папка 700). Здесь и только здесь
// хранится токен. Запись атомарная: временный файл → fsync → rename.

import { promises as fs, constants as FS, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** Корень проекта — относительно кода, а не текущей папки терминала. */
export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DATA_DIR = path.join(PROJECT_DIR, 'data');
export const WEBAPP_DIR = path.join(PROJECT_DIR, 'webapp');
export const DEFAULT_PORT = 8877;

export const TOKEN_RE = /^\d{5,12}:[A-Za-z0-9_-]{30,64}$/;
/** То же, но внутри большого текста (например, всё сообщение @BotFather). */
export const TOKEN_IN_TEXT_RE = /(?<![\w-])\d{5,12}:[A-Za-z0-9_-]{30,64}(?![\w-])/;

const CONFIG_NAME = 'config.json';
const MAX_URL_LENGTH = 2048;

/** Папка данных: CUBE_COACH_DATA_DIR (для тестов) или <проект>/data. */
export function resolveDataDir(env = process.env) {
  const fromEnv = env.CUBE_COACH_DATA_DIR;
  return fromEnv ? path.resolve(fromEnv) : DEFAULT_DATA_DIR;
}

/** Порт из CUBE_COACH_PORT (0 — любой свободный); null, если это не число 0…65535. */
export function resolvePort(env = process.env) {
  const raw = env.CUBE_COACH_PORT;
  if (raw === undefined || String(raw).trim() === '') return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(String(raw).trim())) return null;
  const port = Number(raw);
  return port <= 65535 ? port : null;
}

export function isValidToken(token) {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

/** «…abcd» — последние 4 символа, чтобы владелец узнал свой токен. */
export function maskToken(token) {
  if (typeof token !== 'string' || token.length < 8) return null;
  return '…' + token.slice(-4);
}

/**
 * Понятная причина, почему строка не похожа на токен (или null, если похожа).
 * Тексты — для новичка: что не так и что сделать.
 */
export function tokenProblem(raw) {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!token) return 'Вставьте токен бота — его присылает @BotFather после команды /newbot.';
  if (TOKEN_RE.test(token)) return null;
  if (/\s/.test(token)) return 'В токене не должно быть пробелов и переносов строк. Скопируйте его ещё раз — только сам токен.';
  if (/^bot/i.test(token)) return 'Уберите слово «bot» в начале: токен начинается с цифр.';
  if (!token.includes(':')) return 'В токене должно быть двоеточие: сначала цифры, потом длинный набор букв и цифр.';
  const [head, tail = ''] = token.split(':');
  if (!/^\d{5,12}$/.test(head)) return 'До двоеточия в токене должны быть только цифры (например, 123456789).';
  if (tail.length < 30) return 'Токен слишком короткий — похоже, он скопировался не целиком.';
  if (tail.length > 64) return 'Токен слишком длинный — похоже, вместе с ним скопировался лишний текст.';
  return 'В токене есть лишние символы. После двоеточия бывают только латинские буквы, цифры, «_» и «-».';
}

/** Адрес этого же компьютера: localhost, 127.x.x.x, ::1, 0.0.0.0. */
export function isLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Проверка адреса Mini App. Пустая строка допустима (бот работает без кнопки).
 * → { ok: true, value } | { ok: false, error }
 */
export function checkWebAppUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ok: true, value: '' };
  if (text.length > MAX_URL_LENGTH) return { ok: false, error: 'Адрес слишком длинный.' };
  let url;
  try {
    url = new URL(text);
  } catch {
    return {
      ok: false,
      error: 'Это не похоже на адрес сайта. Пример: https://имя.github.io/cube-coach-bot/',
    };
  }
  const local = isLocalHost(url.hostname);
  if (local && (url.protocol === 'http:' || url.protocol === 'https:')) {
    return {
      ok: false,
      error: 'Этот адрес открывается только на вашем компьютере — Telegram на телефоне его не увидит. '
        + 'Нужен адрес https:// в интернете (например, GitHub Pages) или оставьте поле пустым.',
    };
  }
  if (url.protocol === 'http:') {
    return {
      ok: false,
      error: 'Адрес должен начинаться с https:// — Telegram открывает Mini App только по защищённому соединению.',
    };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: 'Адрес должен начинаться с https://' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'В адресе не должно быть логина и пароля.' };
  }
  if (!url.hostname || !url.hostname.includes('.')) {
    return { ok: false, error: 'Проверьте адрес: в нём должно быть имя сайта, например имя.github.io.' };
  }
  return { ok: true, value: url.href };
}

function cleanBot(bot) {
  if (!bot || typeof bot !== 'object') return null;
  const id = Number(bot.id);
  if (!Number.isSafeInteger(id)) return null;
  return {
    id,
    username: typeof bot.username === 'string' ? bot.username : '',
    first_name: typeof bot.first_name === 'string' ? bot.first_name : '',
  };
}

/**
 * Хранилище настроек в папке dataDir.
 * load() → { token, webAppUrl, bot, savedAt } | null   (повреждённый файл → null + problem)
 * save({ token, webAppUrl, bot }) → сохранённый объект
 * forget() → удалить файл (нет файла — не ошибка)
 */
/**
 * Подсказка адреса Mini App на GitHub Pages по адресу репозитория origin из .git/config:
 * https://github.com/<владелец>/<репо>(.git) или git@github.com:<владелец>/<репо>.git →
 * https://<владелец>.github.io/<репо>/. Нет репозитория или он не на GitHub — null.
 */
export function suggestWebAppUrl(projectDir = PROJECT_DIR) {
  let text;
  try {
    text = readFileSync(path.join(projectDir, '.git', 'config'), 'utf8');
  } catch {
    return null;
  }
  const section = text.split(/^\[/m).find((part) => /^remote "origin"\]/.test(part));
  if (!section) return null;
  const m = section.match(/^\s*url\s*=\s*(\S+)/m);
  if (!m) return null;
  const found = m[1].match(/github\.com[/:]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/);
  if (!found) return null;
  const [, owner, repo] = found;
  return `https://${owner.toLowerCase()}.github.io/${repo}/`;
}

export function createConfigStore(dataDir = resolveDataDir()) {
  const dir = path.resolve(dataDir);
  const file = path.join(dir, CONFIG_NAME);
  let problem = null;

  async function ensureDir() {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      await fs.chmod(dir, 0o700);
    } catch { /* на некоторых ФС права не меняются — не страшно */ }
  }

  async function load() {
    problem = null;
    let text;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      problem = 'Не получилось прочитать файл настроек (data/config.json). Вставьте токен заново.';
      return null;
    }
    // Если права случайно стали шире (файл скопировали вручную) — вернуть 600.
    try {
      const st = await fs.stat(file);
      if ((st.mode & 0o077) !== 0) await fs.chmod(file, 0o600);
    } catch { /* не страшно */ }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      problem = 'Файл настроек повреждён. Вставьте токен заново — файл перезапишется.';
      return null;
    }
    if (!data || typeof data !== 'object' || !isValidToken(data.token)) {
      problem = 'В файле настроек нет правильного токена. Вставьте токен заново.';
      return null;
    }
    const url = checkWebAppUrl(data.webAppUrl || '');
    return {
      token: data.token,
      webAppUrl: url.ok ? url.value : '',
      bot: cleanBot(data.bot),
      savedAt: typeof data.savedAt === 'string' ? data.savedAt : null,
    };
  }

  async function save({ token, webAppUrl = '', bot = null }) {
    if (!isValidToken(token)) throw new Error('Неверный формат токена');
    const url = checkWebAppUrl(webAppUrl);
    if (!url.ok) throw new Error(url.error);
    const data = {
      version: 1,
      token,
      webAppUrl: url.value,
      bot: cleanBot(bot),
      savedAt: new Date().toISOString(),
    };
    await ensureDir();
    const tmp = path.join(dir, `.${CONFIG_NAME}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
    let handle;
    try {
      handle = await fs.open(tmp, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, 0o600);
      await handle.writeFile(JSON.stringify(data, null, 2) + '\n', 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.chmod(tmp, 0o600);
      await fs.rename(tmp, file);
    } catch (err) {
      if (handle) await handle.close().catch(() => {});
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw new Error('Не получилось сохранить настройки: ' + (err.code || 'ошибка записи'));
    }
    problem = null;
    return { token: data.token, webAppUrl: data.webAppUrl, bot: data.bot, savedAt: data.savedAt };
  }

  async function forget() {
    await fs.rm(file, { force: true });
    problem = null;
  }

  return {
    dir,
    file,
    load,
    save,
    forget,
    /** Почему последний load() не смог прочитать настройки (или null). */
    get problem() { return problem; },
  };
}
