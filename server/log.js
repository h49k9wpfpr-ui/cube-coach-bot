// Журнал с отметками времени. Каждая строка проходит через redact(): токен бота
// (известный или просто похожий на токен) и адреса Bot API с токеном вырезаются
// до того, как текст попадёт в терминал.

const TOKEN_LIKE = /\d{5,12}:[A-Za-z0-9_-]{30,64}/g;
const BOT_PATH = /\/bot\d+:[^/\s"'?#]*/gi;
const MASK = '‹скрыто›';

/** Убрать из текста токены: известные секреты, всё похожее на токен, путь /bot<токен>. */
export function redact(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8) out = out.split(secret).join(MASK);
  }
  return out.replace(TOKEN_LIKE, MASK).replace(BOT_PATH, '/bot' + MASK);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Текст для журнала: у ошибок — только имя и сообщение (без стека и cause). */
function format(part) {
  if (part instanceof Error) return `${part.name}: ${part.message}`;
  if (typeof part === 'string') return part;
  try {
    return JSON.stringify(part);
  } catch {
    return String(part);
  }
}

/**
 * createLogger({ write, now, secrets }) →
 *   { info, warn, error, plain, addSecret(s), redact(text) }
 * write(line) получает уже очищенную строку без перевода строки.
 */
export function createLogger({
  write = (line) => process.stdout.write(line + '\n'),
  now = () => new Date(),
  secrets = [],
} = {}) {
  const known = new Set(secrets.filter(Boolean));
  const clean = (text) => redact(text, [...known]);
  const line = (level, parts) => {
    const text = parts.map(format).join(' ');
    const prefix = level ? `[${stamp(now())}] ${level} ` : `[${stamp(now())}] `;
    write(clean(prefix + text));
  };
  return {
    info: (...parts) => line('', parts),
    warn: (...parts) => line('Внимание:', parts),
    error: (...parts) => line('Ошибка:', parts),
    /** Строка без отметки времени (приветствие в терминале). */
    plain: (...parts) => write(clean(parts.map(format).join(' '))),
    addSecret(secret) {
      if (typeof secret === 'string' && secret) known.add(secret);
    },
    redact: clean,
  };
}

/** Журнал, который ничего не пишет (по умолчанию в модулях и тестах). */
export const silentLog = {
  info() {}, warn() {}, error() {}, plain() {}, addSecret() {}, redact: (t) => redact(t),
};
