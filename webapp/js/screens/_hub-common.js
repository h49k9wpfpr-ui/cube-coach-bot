// Общее для экранов «Главная», «Настройки» и «Тренировка»: стили и маленькие помощники.
// Модуль ничего не делает при импорте: стиль вставляется вызовом ensureHubStyle().

import { get, getProgress } from '../core/storage.js';
import { toast, icon } from '../core/ui.js';

/** Цвета — только переменные темы, чтобы светлая и тёмная тема Telegram выглядели верно. */
const CSS = `
/* ---------- Главная ---------- */
.home-hello { margin: 4px 2px 0; }
.home-hello .h1 { margin: 6px 0 2px; overflow-wrap: anywhere; }
.home-hello p { margin: 0; }

.home-hero { display: flex; flex-direction: column; gap: 14px; overflow: hidden; }
.home-hero-top { display: flex; align-items: center; gap: 14px; }
.home-hero-cube { flex: 0 0 auto; width: clamp(104px, 32vw, 150px); }
.home-hero-cube .cube-stage { max-width: none; }
.home-hero-title { margin: 0 0 4px; font-size: 20px; font-weight: 800; line-height: 1.2; letter-spacing: -0.01em; }
.home-hero-lead { margin: 0; font-size: 15px; color: var(--hint); }
.home-benefits { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.home-benefits li { display: flex; align-items: flex-start; gap: 10px; font-size: 15px; line-height: 1.35; }
.home-benefit-icon {
  flex: 0 0 32px; width: 32px; height: 32px; border-radius: 10px;
  display: grid; place-items: center; font-size: 17px; background: var(--accent-soft);
}
.home-benefits li > span:last-child { padding-top: 5px; }
.home-hero-actions { display: flex; flex-direction: column; gap: 8px; }

.home-progress { display: flex; flex-direction: column; gap: 10px; }
.home-progress-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.home-progress-label { font-size: 14px; font-weight: 700; opacity: 0.85; }
.home-progress-count { font-size: 15px; font-weight: 800; white-space: nowrap; }
.home-progress-title { margin: 0; font-size: 20px; font-weight: 800; line-height: 1.25; }
.home-progress .btn-on-accent {
  background: var(--accent-text); color: var(--accent);
  justify-content: space-between; text-align: left; padding: 10px 14px 10px 16px; line-height: 1.25;
}
.home-progress .btn-on-accent span.home-next-text { min-width: 0; overflow-wrap: anywhere; }
.home-progress .btn-on-accent svg { flex: 0 0 auto; }

.home-resume { display: flex; align-items: center; gap: 12px; color: var(--text); font: inherit; }
.home-resume-icon {
  flex: 0 0 44px; width: 44px; height: 44px; border-radius: 12px;
  display: grid; place-items: center; background: var(--accent-soft); color: var(--accent);
}
.home-resume-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.home-resume-title { font-weight: 700; font-size: 16px; }
.home-resume-sub { font-size: 14px; color: var(--hint); }
.home-resume-bar { display: flex; align-items: center; gap: 10px; margin-top: 2px; }
.home-resume-bar .progress { height: 6px; background: color-mix(in srgb, var(--hint) 28%, transparent); }
.home-resume-count { flex: 0 0 auto; font-size: 13px; color: var(--hint); font-variant-numeric: tabular-nums; }
.home-resume-end { color: var(--hint); flex: 0 0 auto; }

.home-tiles { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.home-tile {
  display: flex; flex-direction: column; align-items: flex-start; gap: 8px;
  min-height: 112px; padding: 14px; border: 0; border-radius: var(--radius);
  background: var(--section); color: var(--text); box-shadow: var(--shadow);
  text-align: left; font: inherit; transition: transform var(--dur);
  touch-action: manipulation;
}
.home-tile:active { transform: scale(0.97); }
.home-tile-icon {
  width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center;
  background: var(--accent-soft); color: var(--accent);
}
.home-tile-icon svg { width: 22px; height: 22px; }
.home-tile-title { font-weight: 700; font-size: 16px; line-height: 1.2; }
.home-tile-sub { font-size: 13px; color: var(--hint); line-height: 1.3; margin-top: -4px; }

.home-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.home-stat {
  background: var(--section); border-radius: var(--radius-sm); padding: 12px 4px;
  text-align: center; box-shadow: var(--shadow); min-width: 0;
}
.home-stat-value { font-size: clamp(16px, 5.2vw, 22px); font-weight: 800; line-height: 1.15; letter-spacing: -0.02em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
.home-stat-label { font-size: 12px; color: var(--hint); line-height: 1.25; margin-top: 4px; }

.home-tip { align-items: flex-start; }
.home-tip-title { font-weight: 700; font-size: 14px; margin-bottom: 2px; }
.home-tip-text { font-size: 15px; line-height: 1.4; }

@media (max-width: 359px) {
  .home-hero-title { font-size: 18px; }
  .home-hero-lead { display: none; }
  .home-hero-actions .btn svg { display: none; }
  .home-tile { min-height: 104px; padding: 12px; }
}

/* ---------- Настройки ---------- */
.settings > .section:first-child { margin-top: 8px; }
.settings-look { display: flex; flex-direction: column; gap: 14px; }
.settings-look-top { display: flex; align-items: center; gap: 14px; }
.settings-preview {
  flex: 0 0 auto; width: clamp(96px, 30vw, 128px); position: relative;
}
.settings-preview .cube-stage { max-width: none; }
.settings-look-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.settings-look-title { font-weight: 700; font-size: 17px; }
.settings-look-sub { font-size: 14px; color: var(--hint); line-height: 1.35; }
.settings-replay { margin-left: -8px; min-height: 44px; }
.settings-speed.segmented { display: grid; grid-template-columns: 1fr 1fr; }
.settings-speed.segmented button { min-height: 44px; padding: 4px 6px; line-height: 1.2; color: var(--text); opacity: 0.75; }
.settings-speed.segmented button[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); opacity: 1; }
@media (min-width: 480px) {
  .settings-speed.segmented { grid-template-columns: repeat(4, 1fr); }
}
.settings-list .list-item { min-height: 60px; }
.settings-letter { font-weight: 800; font-size: 18px; color: var(--accent); }
.settings-list .list-sub { line-height: 1.35; margin-top: 2px; }
.settings-off { cursor: default; }
.settings-off .list-title, .settings-off .switch { opacity: 0.5; }
.settings-off .switch input { cursor: not-allowed; }
.settings-data { display: flex; flex-direction: column; gap: 12px; }
.settings-rows { display: flex; flex-direction: column; }
.settings-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; padding: 7px 0; }
.settings-row + .settings-row { border-top: 0.5px solid var(--separator); }
.settings-row-label { color: var(--hint); font-size: 15px; }
.settings-row-value { font-weight: 700; font-size: 15px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.settings-actions { display: flex; flex-direction: column; gap: 8px; }
@media (max-width: 359px) {
  .settings-actions .btn { padding: 0 10px; font-size: 15px; }
  .settings-actions .btn svg { display: none; }
}
.settings-about { display: flex; flex-direction: column; gap: 10px; }
.settings-about-head { display: flex; align-items: center; gap: 12px; }
.settings-about-logo {
  flex: 0 0 44px; width: 44px; height: 44px; border-radius: 12px; display: grid; place-items: center;
  background: var(--accent-soft); color: var(--accent);
}
.settings-about-item { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; line-height: 1.4; }
.settings-about-item > span:first-child { flex: 0 0 auto; font-size: 17px; line-height: 1.3; }

/* ---------- Тренировка ---------- */
.train-intro { margin: 4px 2px 0; color: var(--hint); font-size: 15px; }
.train-stage { align-items: flex-start; padding-top: 12px; padding-bottom: 12px; }
.train-stage .list-icon { margin-top: 2px; background: color-mix(in srgb, var(--accent) 18%, var(--accent-text)); }
.train-stage .list-end { align-self: center; }
.train-stage-title { font-weight: 700; display: block; }
.train-stage .list-sub { display: block; }
.train-stage-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 6px; }
.train-stage.is-next { background: color-mix(in srgb, var(--accent) 7%, transparent); }
`;

/** Вставить общий стиль трёх экранов (один раз на документ). */
export function ensureHubStyle() {
  if (document.getElementById('scr-hub')) return;
  const st = document.createElement('style');
  st.id = 'scr-hub';
  st.textContent = CSS;
  document.head.appendChild(st);
}

/** Время сборки с учётом штрафа: +2 — плюс 2 секунды, DNF — нет времени (null). */
export function effectiveTime(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.penalty === 'DNF') return null;
  const ms = Number(entry.ms);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms + (entry.penalty === '+2' ? 2000 : 0);
}

/**
 * Запись истории таймера — по тем же правилам, что и у самого экрана «Таймер»
 * ({ms: число ≥ 0, at: число, penalty: null | '+2' | 'DNF'}), чтобы число сборок и лучшее
 * время на главной и в настройках совпадали с тем, что показывает таймер.
 */
export function isTimeEntry(t) {
  return Boolean(t) && typeof t === 'object' && typeof t.ms === 'number' && Number.isFinite(t.ms) && t.ms >= 0
    && typeof t.at === 'number' && (t.penalty === null || t.penalty === undefined || t.penalty === '+2' || t.penalty === 'DNF');
}

/** История таймера (массив), без мусора. */
export function getTimes() {
  const list = get('times', []);
  return Array.isArray(list) ? list.filter(isTimeEntry) : [];
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const count = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Прогресс, который можно спокойно читать: что бы ни лежало в хранилище (старая версия,
 * повреждённая запись из облака), lessons и practice — объекты, счётчики — целые ≥ 0.
 */
export function readProgress() {
  let p;
  try { p = getProgress(); } catch { p = {}; }
  const lessons = isPlainObject(p && p.lessons) ? p.lessons : {};
  const rawPractice = isPlainObject(p && p.practice) ? p.practice : {};
  const practice = {};
  for (const [k, v] of Object.entries(rawPractice)) practice[k] = count(v);
  return { lessons, practice, solves: count(p && p.solves), guided: count(p && p.guided) };
}

/** Пройден ли урок (как isLessonDone в storage.js, но без падения на странных данных). */
export function lessonDone(progress, id) {
  const rec = progress.lessons[id];
  return Boolean(rec && typeof rec === 'object' && rec.done);
}

/** Сколько раз тренировали этап. */
export function practiceCount(progress, stageId) {
  return count(progress.practice[stageId]);
}

/** Всего тренировок этапов. */
export function practiceTotal(progress) {
  return Object.values(progress.practice).reduce((s, n) => s + count(n), 0);
}

/**
 * Короткое сообщение внизу. Обёртка над toast(): у общего .toast (left: 50% + сдвиг) ширина
 * по содержимому ограничена половиной экрана, и короткая фраза рвётся на две строки.
 */
export function hubToast(text, ms) {
  toast(text, ms);
  const els = document.querySelectorAll('.toast');
  const el = els[els.length - 1];
  if (el) el.style.width = 'max-content';
}

/**
 * В обычном браузере (без Telegram) своя кнопка «Назад» в шапке пустая — без значка её не видно.
 * Добавляем стрелку один раз; в Telegram кнопка скрыта стилями и не мешает.
 */
export function ensureTopbarBackIcon() {
  const back = document.getElementById('topbar-back');
  if (back && !back.querySelector('svg')) back.appendChild(icon('prev'));
}

/** Лучшее время в мс (без DNF, с учётом +2) или null, если засчитанных сборок нет. */
export function bestTime(times = getTimes()) {
  let best = null;
  for (const t of times) {
    const v = effectiveTime(t);
    if (v !== null && (best === null || v < best)) best = v;
  }
  return best;
}

/** Номер текущего дня по местному времени: совет дня меняется в полночь, а не в 3 часа ночи. */
export function localDayNumber(date = new Date()) {
  return Math.floor((date.getTime() - date.getTimezoneOffset() * 60000) / 86400000);
}

/** Совет дня: один и тот же весь день. */
export function tipOfDay(tips, date = new Date()) {
  if (!Array.isArray(tips) || !tips.length) return '';
  const n = localDayNumber(date);
  return tips[((n % tips.length) + tips.length) % tips.length];
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Незаконченная сборка с помощником из ключа 'solveSession' → { mode, done, total, stage }
 * или null (нет сессии, она закончена или её нельзя продолжить). Сессию пишет экран «Сборка»
 * (solve.js): { state, mode, index — сколько ходов сделано всего, total, stage, finished, … }.
 * Читаем бережно: без кубика (state) продолжить нельзя, остальные поля — по возможности.
 */
export function describeSolveSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.state !== 'string' || raw.state.length !== 54) return null;
  if (raw.finished === true || raw.complete === true || raw.completed === true || raw.solved === true) return null;
  if (raw.done === true || raw.status === 'done' || raw.status === 'finished') return null;
  const mode = raw.mode === 'fast' ? 'fast' : 'learn';
  const moveList = Array.isArray(raw.moves) ? raw.moves : null;
  let total = num(raw.total) ?? num(raw.totalMoves) ?? num(raw.moveCount) ?? (moveList ? moveList.length : null);
  if (total === null && Array.isArray(raw.steps)) {
    total = raw.steps.reduce((s, st) => s + (st && Array.isArray(st.moves) ? st.moves.length : 0), 0) || null;
  }
  const done = num(raw.index) ?? num(raw.moveIndex) ?? num(raw.position) ?? num(raw.pos) ?? num(raw.doneMoves)
    ?? (typeof raw.done === 'number' ? raw.done : null);
  if (total !== null && done !== null && total > 0 && done >= total) return null;
  const stage = typeof raw.stage === 'string' ? raw.stage : null;
  return {
    mode,
    total: total !== null && total > 0 ? Math.round(total) : null,
    done: done !== null ? Math.max(0, Math.round(done)) : null,
    stage,
  };
}
