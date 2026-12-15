// Хранилище: мгновенно — localStorage, в фоне — облако Telegram (CloudStorage),
// чтобы прогресс и настройки были на всех устройствах. Никаких сторонних серверов.

import { cloud } from './telegram.js';

const LOCAL_PREFIX = 'cubecoach.';
const CLOUD_PREFIX = 'cc_';
const CLOUD_LIMIT = 4000; // у Telegram ограничение 4096 символов на значение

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

function localGet(key) {
  if (memory.has(key)) return memory.get(key);
  let rec = null;
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFIX + key);
    rec = raw ? JSON.parse(raw) : null;
  } catch { rec = null; }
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
  localPut(key, rec);
  emit(key, value);
  if (SYNCED.has(key)) scheduleCloud(key, rec);
}

export function update(key, fn, fallback = null) {
  const next = fn(get(key, fallback));
  set(key, next);
  return next;
}

export function remove(key) {
  localPut(key, null);
  emit(key, null);
  if (SYNCED.has(key) && cloud.available) cloud.removeItem(CLOUD_PREFIX + key);
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function fitForCloud(key, rec) {
  let json = JSON.stringify(rec);
  if (json.length <= CLOUD_LIMIT) return json;
  if (key === 'times' && Array.isArray(rec.v)) {
    // В облако — только последние сборки, сколько поместится.
    let list = rec.v.slice(-200);
    while (list.length && JSON.stringify({ v: list, t: rec.t }).length > CLOUD_LIMIT) {
      list = list.slice(Math.ceil(list.length / 4));
    }
    return JSON.stringify({ v: list, t: rec.t, partial: true });
  }
  return null; // слишком большое — храним только локально
}

function scheduleCloud(key, rec) {
  if (!cloud.available) return;
  pending.set(key, rec);
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushCloud, 800);
}

async function flushCloud() {
  const batch = [...pending.entries()];
  pending.clear();
  for (const [key, rec] of batch) {
    const json = fitForCloud(key, rec);
    if (json) await cloud.setItem(CLOUD_PREFIX + key, json);
  }
}

/**
 * Подтянуть данные из облака Telegram: более свежие записи заменяют локальные.
 * Для истории сборок — объединение без повторов.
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
    if (!remote || typeof remote.t !== 'number') continue;
    const local = localGet(key);
    if (key === 'times' && local && Array.isArray(local.v) && Array.isArray(remote.v)) {
      const seen = new Set(local.v.map((x) => x.at));
      const merged = [...local.v, ...remote.v.filter((x) => !seen.has(x.at))].sort((a, b) => a.at - b.at);
      if (merged.length !== local.v.length) {
        localPut(key, { v: merged, t: Math.max(local.t, remote.t) });
        emit(key, merged);
        changed = true;
      }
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
  return { ...DEFAULT_SETTINGS, ...(get('settings', {}) || {}) };
}

export function setSetting(name, value) {
  update('settings', (s) => ({ ...(s || {}), [name]: value }), {});
}

/* ---------- Прогресс обучения ---------- */

function emptyProgress() {
  return { lessons: {}, practice: {}, solves: 0, guided: 0, firstVisit: Date.now() };
}

export function getProgress() {
  return { ...emptyProgress(), ...(get('progress', {}) || {}) };
}

export function markLessonDone(id) {
  update('progress', (p) => {
    const next = { ...emptyProgress(), ...(p || {}) };
    next.lessons = { ...next.lessons, [id]: { done: true, at: Date.now() } };
    return next;
  }, {});
}

export function isLessonDone(id) {
  return Boolean(getProgress().lessons[id]?.done);
}

/** Засчитать тренировку этапа (stage) и, если нужно, собранный кубик. */
export function countPractice(stage) {
  update('progress', (p) => {
    const next = { ...emptyProgress(), ...(p || {}) };
    next.practice = { ...next.practice, [stage]: (next.practice[stage] || 0) + 1 };
    return next;
  }, {});
}

/** kind: 'guided' — собрал свой кубик с помощником, 'solve' — любая сборка. */
export function countSolve(kind = 'solve') {
  update('progress', (p) => {
    const next = { ...emptyProgress(), ...(p || {}) };
    next.solves = (next.solves || 0) + 1;
    if (kind === 'guided') next.guided = (next.guided || 0) + 1;
    return next;
  }, {});
}

export function resetProgress() {
  set('progress', emptyProgress());
}

/* ---------- Сессия (только в памяти и localStorage, без облака) ---------- */

/** Последний введённый пользователем кубик (чтобы не вводить заново). */
export function saveCube(state) {
  set('cube', { state, at: Date.now() });
}
export function loadCube() {
  return get('cube', null);
}
