// Короткое решение без подвисаний: задания уходят в общий модульный Web Worker
// (solver-fast.worker.js). Если Worker недоступен (старый браузер, Node) или сломался,
// решаем в основном потоке, сначала дав интерфейсу отрисоваться.
//
//   solveFastAsync(state, { maxLength, timeoutMs, improveMs }) → Promise<string[]>
//   warmUpFast() → Promise<void>      // заранее начать строить таблицы (никогда не отклоняется)
//   fastClientStats() → { mode, workerJobs, mainJobs, workerFailed }
//
// Ошибка ввода приходит как отклонённый Promise с Error (русский текст, поле code).
// Любая другая ошибка — тоже Error с понятным русским текстом (без поля code).

const WORKER_URL = new URL('./solver-fast.worker.js', import.meta.url);

const DEFAULT_TIMEOUT_MS = 4000;
// Если Worker молчит слишком долго (завис или не загрузился без события error),
// решаем в основном потоке. Запас большой: медленный телефон строит таблицы несколько секунд.
const WATCHDOG_EXTRA_MS = 25000;
// Больше setTimeout не умеет: большее значение срабатывает сразу.
const MAX_TIMER_MS = 2147483647;

const SOLVE_ERROR = 'Не получилось найти решение. Попробуйте ещё раз.';
const LOAD_ERROR = 'Не получилось загрузить решатель. Обновите страницу и попробуйте ещё раз.';

let worker = null;
let workerFailed = false;
let mode = 'idle'; // 'worker' | 'main'
let nextId = 1;
let workerJobs = 0;
let mainJobs = 0;
let warmPromise = null;
let mainModule = null;
let watchdog = null;
let quietSince = 0; // с какого момента Worker молчит, хотя ему есть что делать
const jobs = new Map(); // id → { kind, state, options, limit, resolve, reject }

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Error с русским текстом: чужой (английский) текст заменяется общим. */
function makeError(message, code, cause) {
  const text = typeof message === 'string' && /[А-Яа-яЁё]/.test(message) ? message : SOLVE_ERROR;
  const err = cause === undefined ? new Error(text) : new Error(text, { cause });
  if (code) err.code = code;
  return err;
}

/** Только понятные решателю числовые настройки (их можно передать в Worker). */
function plainOptions(options) {
  const out = {};
  if (!options || typeof options !== 'object') return out;
  for (const key of ['maxLength', 'timeoutMs', 'improveMs']) {
    const v = options[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
  }
  return out;
}

/** Сколько можно ждать ответа Worker на задание. */
function jobLimit(opts) {
  const t = typeof opts.timeoutMs === 'number' && opts.timeoutMs >= 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMER_MS, t + WATCHDOG_EXTRA_MS);
}

async function loadMain() {
  if (!mainModule) mainModule = await import('./solver-fast.js');
  return mainModule;
}

async function solveOnMainThread(state, options) {
  mode = 'main';
  // Дать браузеру отрисовать «Думаю…», прежде чем занять основной поток.
  await pause(20);
  let mod;
  try {
    mod = await loadMain();
  } catch (err) {
    throw makeError(LOAD_ERROR, null, err);
  }
  try {
    if (!mod.isFastReady()) {
      mod.initFast();
      await pause(0);
    }
    mainJobs++;
    return mod.solveFast(state, plainOptions(options));
  } catch (err) {
    if (err && err.code) throw err; // ошибка ввода: уже русский текст и code
    throw makeError(err && err.message, null, err);
  }
}

/** Сторож: Worker молчит дольше, чем можно ждать самое долгое из ждущих заданий. */
function armWatchdog() {
  clearTimeout(watchdog);
  watchdog = null;
  if (!jobs.size || !worker) return;
  let limit = 0;
  for (const job of jobs.values()) if (job.limit > limit) limit = job.limit;
  const delay = Math.max(0, Math.min(MAX_TIMER_MS, quietSince + limit - Date.now()));
  watchdog = setTimeout(() => failWorker(), delay);
}

/** Worker сломался: больше им не пользуемся, начатые задания доделываем в основном потоке. */
function failWorker() {
  if (workerFailed) return;
  workerFailed = true;
  mode = 'main';
  clearTimeout(watchdog);
  watchdog = null;
  if (worker) {
    try { worker.terminate(); } catch { /* уже остановлен */ }
    worker = null;
  }
  const pending = [...jobs.values()];
  jobs.clear();
  for (const job of pending) {
    if (job.kind === 'warmup') {
      loadMain().then(() => job.resolve(), () => job.resolve());
    } else {
      solveOnMainThread(job.state, job.options).then(job.resolve, job.reject);
    }
  }
}

function onWorkerMessage(event) {
  const data = (event && event.data) || {};
  const job = jobs.get(data.id);
  if (!job) return;
  jobs.delete(data.id);
  // Worker ответил — значит, жив; следующее задание считаем с этого момента.
  quietSince = Date.now();
  armWatchdog();
  if (job.kind === 'warmup') {
    job.resolve();
    return;
  }
  workerJobs++;
  if (data.error) job.reject(makeError(data.error, data.code));
  else job.resolve(Array.isArray(data.moves) ? data.moves : []);
}

function getWorker() {
  if (worker) return worker;
  if (workerFailed || typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(WORKER_URL, { type: 'module' });
  } catch {
    workerFailed = true;
    worker = null;
    return null;
  }
  mode = 'worker';
  worker.addEventListener('message', onWorkerMessage);
  worker.addEventListener('error', (event) => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    failWorker();
  });
  worker.addEventListener('messageerror', () => failWorker());
  return worker;
}

function sendJob(w, job, message) {
  if (!jobs.size) quietSince = Date.now();
  jobs.set(job.id, job);
  try {
    w.postMessage(message);
  } catch {
    failWorker();
    return;
  }
  armWatchdog();
}

/**
 * Найти короткое решение (до ~22 ходов) в фоне.
 * @param {string} state 54 цвета (как в model.js)
 * @param {{maxLength?: number, timeoutMs?: number, improveMs?: number}} [options]
 * @returns {Promise<string[]>} повороты граней: «R», «U'», «F2»
 */
export function solveFastAsync(state, options = {}) {
  const w = getWorker();
  if (!w) return solveOnMainThread(state, options);
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const opts = plainOptions(options);
    const job = { id, kind: 'solve', state, options: opts, limit: jobLimit(opts), resolve, reject };
    sendJob(w, job, { id, state: String(state), options: opts });
  });
}

/** Заранее начать строить таблицы (в Worker). Без Worker только загружает модуль. */
export function warmUpFast() {
  if (warmPromise) return warmPromise;
  const w = getWorker();
  if (!w) {
    warmPromise = loadMain().then(() => undefined, () => undefined);
    return warmPromise;
  }
  warmPromise = new Promise((resolve) => {
    const id = nextId++;
    const job = { id, kind: 'warmup', limit: jobLimit({}), resolve, reject: resolve };
    sendJob(w, job, { id, warmup: true });
  });
  return warmPromise;
}

/** Как сейчас решаются задания (для проверок и отладки). */
export function fastClientStats() {
  return { mode, workerJobs, mainJobs, workerFailed };
}
