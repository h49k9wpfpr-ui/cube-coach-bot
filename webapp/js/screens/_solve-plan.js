// Помощник сборки: план (шаги и ходы), тексты для экрана и сохранение прогресса.
// Без DOM — модуль можно импортировать и в Node для проверок.
//
//   makePlan(mode, state, fastMoves?) → { ok, error?, mode, state, steps, offsets, total, frames }
//   pickInput({ sessionCube, query, saved, savedCube }) → { state, source, mode, saved } | null
//   partInfo(step, moveIndex), focusText(step), moveWords(move), holdOf(state), formatDuration(ms)

import { solveBeginner, STAGES } from '../cube/solver-beginner.js';
import { applyMoves, CENTERS, isSolved } from '../cube/model.js';
import { compoundColorName, pieceName, COLOR_INFO } from '../cube/colors.js';
import { NOTATION, LESSONS, LESSON_BY_ID, trackHighlight } from '../content/lessons.js';
import { plural } from '../core/ui.js';

/** Ключ незаконченной сборки (только локально, без облака). */
export const SESSION_KEY = 'solveSession';
/** Сколько времени между ходами засчитывать, если человек отвлёкся. */
export const IDLE_CAP_MS = 5 * 60 * 1000;

function lessonFor(stageId) {
  const lesson = LESSONS.find((l) => l.stage === stageId);
  return lesson ? lesson.id : null;
}

/** 8 этапов для шкалы сверху: «как держать кубик» входит в первый этап. */
export const STEPPER = STAGES.filter((s) => s.id !== 'orient').map((s) => ({
  id: s.id, title: s.title, short: s.short, goal: s.goal, lesson: lessonFor(s.id),
}));

/** Номер этапа шкалы (0…7) для этапа решателя. */
export function stepperIndex(stageId) {
  if (stageId === 'orient') return 0;
  const i = STEPPER.findIndex((s) => s.id === stageId);
  return i < 0 ? 0 : i;
}

/** Урок, который объясняет шаг этого этапа. */
export function lessonForStage(stageId) {
  if (stageId === 'orient') return LESSON_BY_ID.intro ? 'intro' : lessonFor('daisy');
  return lessonFor(stageId);
}

export function lessonTitle(id) {
  return (LESSON_BY_ID[id] && LESSON_BY_ID[id].title) || 'Урок';
}

const NOTATION_BY_MOVE = Object.fromEntries(NOTATION.map((n) => [n.move, n]));

/** Ход словами: «Правую сторону — от себя, вверх.» */
export function moveWords(move) {
  const n = NOTATION_BY_MOVE[move];
  return n ? n.text : '';
}

/** Как держат кубик в этом состоянии: цвет верхнего и переднего центров. */
export function holdOf(state) {
  return { U: state[CENTERS.U], F: state[CENTERS.F] };
}

export function colorWord(c) {
  return (COLOR_INFO[c] && COLOR_INFO[c].m) || '';
}

function fastStep(state, moves) {
  const n = moves.length;
  return {
    stage: 'fast',
    title: 'Повторяйте ходы по одному',
    goal: `Кубик соберётся за ${n} ${plural(n, 'ход', 'хода', 'ходов')}`,
    explain: '',
    moves: moves.slice(),
    hold: holdOf(state),
    alg: null,
    parts: [],
    before: state,
    after: applyMoves(state, moves),
    focus: null,
  };
}

/**
 * План сборки. mode 'learn' — метод для начинающих (solveBeginner), 'fast' — готовые
 * короткие ходы fastMoves (из fast-client) одним шагом.
 */
export function makePlan(mode, state, fastMoves = null) {
  let steps;
  if (mode === 'fast') {
    if (!Array.isArray(fastMoves)) return { ok: false, error: 'Не получилось найти решение. Попробуйте ещё раз.' };
    steps = fastMoves.length ? [fastStep(state, fastMoves)] : [];
  } else {
    const res = solveBeginner(state);
    if (!res.ok) return { ok: false, error: res.error || 'Не получилось найти решение. Проверьте, правильно ли введены цвета.' };
    steps = res.steps.filter((s) => s.moves.length);
  }
  const offsets = [];
  let total = 0;
  for (const s of steps) {
    offsets.push(total);
    total += s.moves.length;
  }
  const frames = steps.map((s) => {
    const list = s.focus && Array.isArray(s.focus.before) ? s.focus.before.filter((i) => Number.isInteger(i)) : [];
    return list.length ? trackHighlight(list, s.moves) : null;
  });
  return { ok: true, mode, state, steps, offsets, total, frames };
}

/** Порядковое «2-й». */
function ordinal(n) {
  return `${n}-й`;
}

/**
 * Часть шага, в которой сейчас ход moveIndex: { label, text, rep, times }.
 * «Пиф-паф ×3» → «Пиф-паф — 2-й раз из 3».
 */
export function partInfo(step, moveIndex) {
  const part = (step.parts || []).find((p) => moveIndex >= p.from && moveIndex < p.to);
  if (!part) return null;
  const m = /^(.*?)\s*×\s*(\d+)\s*$/.exec(part.label || '');
  if (!m) return { label: part.label, text: part.label, rep: 1, times: 1 };
  const times = Number(m[2]);
  if (times <= 1) return { label: m[1], text: m[1], rep: 1, times: 1 };
  const len = Math.max(1, Math.round((part.to - part.from) / times));
  const rep = Math.min(times, Math.floor((moveIndex - part.from) / len) + 1);
  return { label: m[1], text: `${m[1]} — ${ordinal(rep)} раз из ${times}`, rep, times };
}

const PLURAL_ADJ = { w: 'белые', y: 'жёлтые', r: 'красные', o: 'оранжевые', g: 'зелёные', b: 'синие' };

/** Какая деталь в работе: «бело-красное ребро», «жёлто-красное и жёлто-синее рёбра»… */
export function focusText(step) {
  const f = step && step.focus;
  if (!f || !Array.isArray(f.colors) || !f.colors.length) return null;
  const c = f.colors;
  const n = Array.isArray(f.before) ? f.before.length : 0;
  if (step.stage === 'orient' && c.length === 2) return `${colorWord(c[0])} и ${colorWord(c[1])} центры`;
  if (c.length === 1) {
    return n >= 9 ? `вся ${COLOR_INFO[c[0]].f} грань сверху` : `${PLURAL_ADJ[c[0]]} наклейки сверху`;
  }
  if (c.length === 2) return pieceName(c);
  if (c.length === 3 && n === 3) return pieceName(c);
  if (n === 2 * (c.length - 1)) {
    const others = c.slice(1);
    if (others.length >= 4) return `все ${PLURAL_ADJ[c[0]]} рёбра`;
    return others.map((x) => compoundColorName([c[0], x], 'n')).join(' и ') + ' рёбра';
  }
  return pieceName(c.slice(0, 3));
}

/** «4 мин 12 с». */
export function formatDuration(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m} мин ${r} с` : `${m} мин`;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${hh} ч ${mm} мин` : `${hh} ч`;
}

/** Первая буква строчная: «Готово: поставьте угол на место». */
export function lowerFirst(s) {
  const t = String(s || '');
  return t ? t.charAt(0).toLocaleLowerCase('ru') + t.slice(1) : t;
}

function cleanSession(raw) {
  return raw && typeof raw === 'object' && typeof raw.state === 'string' && raw.state.length === 54 ? raw : null;
}

/**
 * Что собираем. ?resume=1 (карточка «Продолжить сборку») — всегда сохранённая сборка в её
 * режиме, даже если в этом запуске уже вводили другой кубик. Иначе: кубик с экрана ввода
 * (ctx.session.cube) → последний сохранённый кубик (loadCube). Если для того же кубика и
 * режима есть сохранённая сборка — saved, с неё продолжаем.
 */
export function pickInput({ sessionCube, query = {}, saved, savedCube }) {
  const s = cleanSession(saved);
  const wanted = query.mode === 'fast' ? 'fast' : 'learn';
  const same = (state, mode) => (s && s.state === state && s.mode === mode ? s : null);
  if (query.resume && s) {
    const mode = s.mode === 'fast' ? 'fast' : 'learn';
    return { state: s.state, source: typeof s.source === 'string' ? s.source : 'saved', mode, saved: s, from: 'resume' };
  }
  if (sessionCube && typeof sessionCube.state === 'string') {
    const state = sessionCube.state;
    return { state, source: sessionCube.source || 'input', mode: wanted, saved: same(state, wanted), from: 'session' };
  }
  if (savedCube && typeof savedCube.state === 'string') {
    const state = savedCube.state;
    const match = same(state, wanted);
    return { state, source: (match && typeof match.source === 'string' && match.source) || 'saved', mode: wanted, saved: match, from: 'saved' };
  }
  return null;
}

/**
 * Цель шага крупно и уточнение мельче: «Сделайте … лепестком: белой наклейкой вверх…» →
 * { main: 'Сделайте … лепестком', note: 'Белой наклейкой вверх…' }.
 */
export function splitGoal(goal) {
  const text = String(goal || '');
  const k = text.indexOf(': ');
  if (k < 0) return { main: text, note: '' };
  const rest = text.slice(k + 2).trim();
  return { main: text.slice(0, k), note: rest ? rest.charAt(0).toLocaleUpperCase('ru') + rest.slice(1) : '' };
}

/** «Осталось 5 ходов» / «Последний ход!» (сколько ходов ещё впереди, считая текущий). */
export function remainingText(left) {
  if (left <= 1) return 'Последний ход!';
  return `Осталось ${left} ${plural(left, 'ход', 'хода', 'ходов')}`;
}

/** Пауза автопоказа хода, мс: новичку нужно время, повороту кубика и началу шага — больше. */
export function autoDelay(move, { speed = 1, stepStart = false } = {}) {
  const k = Math.min(3, Math.max(0.3, Number(speed) || 1));
  let d = 3200 / k;
  if (move && /^[xyz]/.test(move)) d *= 1.5;
  else if (move && /2$/.test(move)) d *= 1.25;
  if (stepStart) d += 1500;
  return Math.round(Math.max(1500, Math.min(9000, d)));
}

/** Сделал ли человек в сохранённой сборке хоть один ход (тогда его кубик уже не как на вводе). */
export function hasProgress(saved) {
  return Boolean(saved) && !saved.finished
    && ((Number(saved.stepIndex) || 0) > 0 || (Number(saved.moveIndex) || 0) > 0);
}

/**
 * Где в плане кубик в состоянии current: { stepIndex, moveIndex } или null. Сначала —
 * сохранённая позиция (обычный случай), иначе — первая позиция плана с этим состоянием
 * (например, приложение обновилось и шаги стали другими).
 */
export function locateInPlan(plan, current, hint = {}) {
  if (!plan || !plan.steps.length || typeof current !== 'string') return null;
  const si = Math.floor(Number(hint.stepIndex) || 0);
  const mi = Math.floor(Number(hint.moveIndex) || 0);
  const step = plan.steps[si];
  if (step && mi >= 0 && mi < step.moves.length && applyMoves(step.before, step.moves.slice(0, mi)) === current) {
    return { stepIndex: si, moveIndex: mi };
  }
  for (let k = 0; k < plan.steps.length; k++) {
    let s = plan.steps[k].before;
    for (let j = 0; j < plan.steps[k].moves.length; j++) {
      if (s === current) return { stepIndex: k, moveIndex: j };
      s = applyMoves(s, [plan.steps[k].moves[j]]);
    }
  }
  return null;
}

/** Решение fast из сохранённой сессии, если оно всё ещё собирает этот кубик. */
export function savedFastMoves(saved, state) {
  if (!saved || !Array.isArray(saved.moves) || !saved.moves.every((m) => typeof m === 'string')) return null;
  try {
    return isSolved(applyMoves(state, saved.moves)) ? saved.moves.slice() : null;
  } catch {
    return null;
  }
}
