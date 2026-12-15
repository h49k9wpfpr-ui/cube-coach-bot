// Хранилище: мгновенно — localStorage, в фоне — облако Telegram (CloudStorage),
// чтобы прогресс и настройки были на всех устройствах. Никаких сторонних серверов.
//
// Запись в localStorage: { v: значение, t: время записи }. У истории таймера ('times')
// запись ещё хранит «надгробия» — что удалено, чтобы удалённое не вернулось из облака или с
// другого устройства: cleared — время очистки всей истории (сборки с at ≤ cleared не
// возвращаются), deleted — at удалённых по одной сборок (последние TIMES_DELETED_MAX).
// У прогресса надгробие внутри значения: progress.resetAt — когда прогресс сбросили.

import { cloud } from './telegram.js';

const LOCAL_PREFIX = 'cubecoach.';
const CLOUD_PREFIX = 'cc_';
const CLOUD_LIMIT = 4000; // у Telegram ограничение 4096 символов на значение
const TIMES_DELETED_MAX = 60;

/** Ключи, которые синхронизируются через облако Telegram. */
const SYNCED = new Set(['settings', 'progress', 'times']);

export const DEFAULT_SETTINGS = {
  speed: 1, // множитель скорости анимации (0.5 — медленно, 2 — быстро)
  labels: false, // буквы на наклейках (для различения цветов)
  haptics: true,
  arrows: true, // стрелки «куда крутить» на кубике
  inspection: true, // 15 секунд осмотра в таймере
  autoAdvance: false, // в помощнике — сразу показывать следующий ход
};

const memory = new Map();
const listeners = new Set();
const pending = new Map();
let flushTimer = null;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isTime = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const count = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const safeKey = (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype';

function localGet(key) {
  if (memory.has(key)) return memory.get(key);
  let rec = null;
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFIX + key);
    rec = raw ? JSON.parse(raw) : null;
  } catch { rec = null; }
  if (!isObj(rec)) rec = null;
  memory.set(key, rec);
  return rec;
}

function localPut(key, rec) {
  memory.set(key, rec);
  try {
    if (rec === null) window.localStorage.removeItem(LOCAL_PREFIX + key);
    else window.localStorage.setItem(LOCAL_PREFIX + key, JSON.stringify(rec));
  } catch { /* приватный режим или переполнение — живём в памяти */ }
}

function emit(key, value) {
  for (const fn of listeners) {
    try { fn(key, value); } catch (e) { console.error(e); }
  }
}

/** Прочитать значение (или fallback). */
export function get(key, fallback = null) {
  const rec = localGet(key);
  if (!rec || rec.v === undefined) return fallback;
  return rec.v;
}

/** Записать значение; синхронизируемые ключи уходят в облако с небольшой задержкой. */
export function set(key, value) {
  const rec = { v: value, t: Date.now() };
  if (key === 'times') carryTimesTombstones(localGet(key), rec);
  localPut(key, rec);
  emit(key, value);
  if (SYNCED.has(key)) scheduleCloud(key, rec);
}

export function update(key, fn, fallback = null) {
  const next = fn(get(key, fallback));
  set(key, next);
  return next;
}

/**
 * Удалить ключ на этом устройстве и в облаке. Для истории таймера и прогресса используйте
 * clearTimes() и resetProgress(): удаление без надгробия не мешает другому устройству вернуть
 * старые данные при синхронизации.
 */
export function remove(key) {
  pending.delete(key);
  localPut(key, null);
  emit(key, null);
  if (SYNCED.has(key) && cloud.available) cloud.removeItem(CLOUD_PREFIX + key);
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/* ---------- Облако ---------- */

function fitForCloud(key, rec) {
  let json = JSON.stringify(rec);
  if (json.length <= CLOUD_LIMIT) return json;
  if (key === 'times' && Array.isArray(rec.v)) {
    // В облако — только последние сборки, сколько поместится (надгробия — целиком).
    const extra = {};
    if (rec.cleared) extra.cleared = rec.cleared;
    if (rec.deleted) extra.deleted = rec.deleted;
    let list = rec.v.slice(-200);
    while (list.length && JSON.stringify({ v: list, t: rec.t, ...extra }).length > CLOUD_LIMIT) {
      list = list.slice(Math.ceil(list.length / 4));
    }
    return JSON.stringify({ v: list, t: rec.t, ...extra, partial: true });
  }
  return null; // слишком большое — храним только локально
}

function scheduleCloud(key, rec) {
  if (!cloud.available) return;
  pending.set(key, rec);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushCloud, 800);
}

/** Сразу отправить в облако всё, что ждёт отправки (например, когда приложение сворачивают). */
export async function flushCloud() {
  clearTimeout(flushTimer);
  flushTimer = null;
  const batch = [...pending.entries()];
  pending.clear();
  for (const [key, rec] of batch) {
    const json = fitForCloud(key, rec);
    if (json) await cloud.setItem(CLOUD_PREFIX + key, json);
  }
}

/** Записать ключ в облако сейчас же, без задержки (сброс, очистка). */
function writeCloudNow(key, rec) {
  pending.delete(key);
  if (!cloud.available) return Promise.resolve(false);
  const json = fitForCloud(key, rec);
  return json ? cloud.setItem(CLOUD_PREFIX + key, json) : Promise.resolve(false);
}

/* ---------- История таймера: надгробия и объединение ---------- */

const timeAt = (x) => (isObj(x) && typeof x.at === 'number' && Number.isFinite(x.at) ? x.at : null);

function tombstonesOf(rec) {
  const cleared = rec && isTime(rec.cleared) ? rec.cleared : 0;
  const deleted = new Set(rec && Array.isArray(rec.deleted) ? rec.deleted.filter((at) => typeof at === 'number' && at > cleared) : []);
  return { cleared, deleted };
}

function packDeleted(deleted, cleared) {
  return [...deleted].filter((at) => at > cleared).sort((a, b) => a - b).slice(-TIMES_DELETED_MAX);
}

/** set('times', …): сохранить надгробия прежней записи и добавить удалённые сейчас сборки. */
function carryTimesTombstones(prev, rec) {
  const { cleared, deleted } = tombstonesOf(prev);
  const next = Array.isArray(rec.v) ? rec.v : [];
  const now = new Set(next.map(timeAt).filter((at) => at !== null));
  if (prev && Array.isArray(prev.v)) {
    for (const x of prev.v) {
      const at = timeAt(x);
      if (at !== null && !now.has(at)) deleted.add(at);
    }
  }
  for (const at of now) deleted.delete(at);
  const list = packDeleted(deleted, cleared);
  if (cleared) rec.cleared = cleared;
  if (list.length) rec.deleted = list;
}

/**
 * Объединить две записи истории таймера ({v, t, cleared?, deleted?}): сборки без повторов
 * (по времени at), без очищенных и удалённых ни на одном из устройств. → новая запись.
 */
export function mergeTimes(localRec, remoteRec) {
  const a = tombstonesOf(localRec);
  const b = tombstonesOf(remoteRec);
  const cleared = Math.max(a.cleared, b.cleared);
  const deleted = new Set([...a.deleted, ...b.deleted]);
  const gone = (at) => at !== null && (at <= cleared || deleted.has(at));
  const out = [];
  const seen = new Set();
  const local = localRec && Array.isArray(localRec.v) ? localRec.v : [];
  const remote = remoteRec && Array.isArray(remoteRec.v) ? remoteRec.v : [];
  for (const x of local) {
    const at = timeAt(x);
    if (gone(at)) continue;
    if (at !== null) seen.add(at);
    out.push(x);
  }
  for (const x of remote) {
    const at = timeAt(x);
    if (at === null || gone(at) || seen.has(at)) continue;
    seen.add(at);
    out.push(x);
  }
  out.sort((x, y) => (timeAt(x) ?? 0) - (timeAt(y) ?? 0));
  const rec = { v: out, t: Math.max(Number(localRec && localRec.t) || 0, Number(remoteRec && remoteRec.t) || 0) };
  if (cleared) rec.cleared = cleared;
  const list = packDeleted(deleted, cleared);
  if (list.length) rec.deleted = list;
  return rec;
}

function sameTimes(x, y) {
  const ats = (r) => (r && Array.isArray(r.v) ? r.v.map((e) => `${timeAt(e)}:${isObj(e) ? e.penalty : ''}`).join(',') : '');
  const marks = (r) => {
    const { cleared, deleted } = tombstonesOf(r);
    return `${cleared}|${packDeleted(deleted, cleared).join(',')}`;
  };
  return ats(x) === ats(y) && marks(x) === marks(y) && (x && Array.isArray(x.v) ? x.v.length : 0) === (y && Array.isArray(y.v) ? y.v.length : 0);
}

/* ---------- Синхронизация ---------- */

/**
 * Подтянуть данные из облака Telegram. Настройки — более свежая запись заменяет локальную.
 * История таймера и прогресс — объединяются с учётом надгробий (очистка истории, удалённые
 * сборки, сброс прогресса), и если у этого устройства есть то, чего нет в облаке, объединённая
 * запись уходит обратно в облако. → true, если локальные данные изменились.
 */
export async function syncFromCloud() {
  if (!cloud.available) return false;
  const keys = [...SYNCED].map((k) => CLOUD_PREFIX + k);
  const values = await cloud.getItems(keys);
  let changed = false;
  for (const key of SYNCED) {
    const raw = values[CLOUD_PREFIX + key];
    if (!raw) continue;
    let remote;
    try { remote = JSON.parse(raw); } catch { continue; }
    if (!isObj(remote) || typeof remote.t !== 'number') continue;
    const local = localGet(key);
    if (key === 'times') {
      const merged = mergeTimes(local, remote);
      if (!local || !sameTimes(merged, local)) {
        const before = local && Array.isArray(local.v) ? local.v : null;
        localPut(key, merged);
        if (!before || !sameTimes({ v: before }, { v: merged.v })) {
          emit(key, merged.v);
          changed = true;
        }
      }
      // В облаке не хватает того, что есть здесь (сборки или надгробия), — отправим объединённое.
      const out = fitForCloud(key, merged);
      if (out && out !== raw) scheduleCloud(key, merged);
      continue;
    }
    if (key === 'progress') {
      const merged = mergeProgress(local ? local.v : null, remote.v);
      const t = Math.max(Number(local && local.t) || 0, remote.t);
      if (!local || canonical(merged) !== canonical(normaliseProgress(local.v))) {
        localPut(key, { v: merged, t });
        emit(key, merged);
        changed = true;
      }
      if (canonical(merged) !== canonical(normaliseProgress(remote.v))) scheduleCloud(key, { v: merged, t });
      continue;
    }
    if (!local || remote.t > local.t) {
      localPut(key, { v: remote.v, t: remote.t });
      emit(key, remote.v);
      changed = true;
    }
  }
  return changed;
}

/* ---------- Настройки ---------- */

export function getSettings() {
  const s = get('settings', {});
  return { ...DEFAULT_SETTINGS, ...(isObj(s) ? s : {}) };
}

export function setSetting(name, value) {
  update('settings', (s) => ({ ...(isObj(s) ? s : {}), [name]: value }), {});
}

/* ---------- История таймера ---------- */

/**
 * Очистить историю таймера на всех устройствах: пустой список и надгробие cleared сразу
 * уходят в облако; старые сборки не вернутся ни из облака, ни с другого устройства.
 */
export function clearTimes() {
  const now = Date.now();
  const prev = localGet('times');
  const rec = { v: [], t: now, cleared: Math.max(now, tombstonesOf(prev).cleared) };
  localPut('times', rec);
  emit('times', []);
  return writeCloudNow('times', rec);
}

/* ---------- Прогресс обучения ---------- */

function emptyProgress() {
  return { lessons: {}, practice: {}, solves: 0, guided: 0, firstVisit: Date.now() };
}

/**
 * Привести прогресс к надёжной форме, что бы ни лежало в хранилище (старая версия,
 * повреждённая запись из облака): lessons — {id: {done: true, at}}, practice — {stage: n ≥ 1},
 * solves и guided — целые ≥ 0, resetAt — время сброса или 0. Прочие поля сохраняются.
 */
export function normaliseProgress(raw) {
  const p = isObj(raw) ? raw : {};
  const lessons = {};
  if (isObj(p.lessons)) {
    for (const [id, rec] of Object.entries(p.lessons)) {
      if (!safeKey(id)) continue;
      if (isObj(rec) && rec.done) lessons[id] = { done: true, at: isTime(rec.at) ? rec.at : 0 };
    }
  }
  const practice = {};
  if (isObj(p.practice)) {
    for (const [stage, n] of Object.entries(p.practice)) {
      if (safeKey(stage) && count(n)) practice[stage] = count(n);
    }
  }
  const out = { ...p, lessons, practice, solves: count(p.solves), guided: count(p.guided), resetAt: isTime(p.resetAt) ? p.resetAt : 0 };
  if (isTime(p.firstVisit)) out.firstVisit = p.firstVisit;
  else delete out.firstVisit;
  return out;
}

/**
 * Объединить прогресс двух устройств. Сброс (resetAt) побеждает всё, что было до него:
 * уроки, пройденные раньше сброса, и счётчики устройства, которое о сбросе ещё не знало,
 * не возвращаются. В остальном — ничего не теряем: уроки объединяются, счётчики — максимум.
 */
export function mergeProgress(a, b) {
  const x = normaliseProgress(a);
  const y = normaliseProgress(b);
  const resetAt = Math.max(x.resetAt, y.resetAt);
  const lessons = {};
  const practice = {};
  let solves = 0;
  let guided = 0;
  for (const p of [x, y]) {
    const aware = p.resetAt >= resetAt; // запись сделана уже после сброса
    for (const [id, rec] of Object.entries(p.lessons)) {
      if (!aware && rec.at <= resetAt) continue;
      if (!lessons[id] || rec.at > lessons[id].at) lessons[id] = rec;
    }
    if (!aware) continue;
    for (const [stage, n] of Object.entries(p.practice)) practice[stage] = Math.max(practice[stage] || 0, n);
    solves = Math.max(solves, p.solves);
    guided = Math.max(guided, p.guided);
  }
  const out = { ...y, ...x, lessons, practice, solves, guided, resetAt };
  const visits = [x.firstVisit, y.firstVisit].filter(isTime);
  if (visits.length) out.firstVisit = Math.min(...visits);
  else delete out.firstVisit;
  return out;
}

/** Строка для сравнения: ключи объектов по порядку. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v === undefined ? null : v);
}

/** Прогресс в надёжной форме (см. normaliseProgress) — на странных данных не падает. */
export function getProgress() {
  return normaliseProgress(get('progress', {}));
}

function updateProgress(fn) {
  update('progress', (p) => {
    const next = normaliseProgress(p);
    if (!next.firstVisit) next.firstVisit = Date.now();
    fn(next);
    return next;
  }, {});
}

export function markLessonDone(id) {
  updateProgress((p) => { p.lessons = { ...p.lessons, [id]: { done: true, at: Date.now() } }; });
}

export function isLessonDone(id) {
  const rec = getProgress().lessons[id];
  return Boolean(rec && rec.done);
}

/** Засчитать тренировку этапа (stage). */
export function countPractice(stage) {
  updateProgress((p) => { p.practice = { ...p.practice, [stage]: (p.practice[stage] || 0) + 1 }; });
}

/** kind: 'guided' — собрал свой кубик с помощником, 'solve' — любая сборка. */
export function countSolve(kind = 'solve') {
  updateProgress((p) => {
    p.solves += 1;
    if (kind === 'guided') p.guided += 1;
  });
}

/**
 * Сбросить прогресс на всех устройствах: надгробие resetAt сразу уходит в облако, и уроки
 * и счётчики, накопленные до сброса, не вернутся при синхронизации. Настройки не меняются.
 */
export function resetProgress() {
  const now = Date.now();
  const value = { ...emptyProgress(), resetAt: now };
  const rec = { v: value, t: now };
  localPut('progress', rec);
  emit('progress', value);
  return writeCloudNow('progress', rec);
}

/* ---------- Сессия (только в памяти и localStorage, без облака) ---------- */

/** Последний введённый пользователем кубик (чтобы не вводить заново). */
export function saveCube(state) {
  set('cube', { state, at: Date.now() });
}
export function loadCube() {
  return get('cube', null);
}
