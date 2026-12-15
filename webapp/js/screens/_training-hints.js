// Подсказки для тренировки этапа: что делать дальше с ЛЮБЫМ состоянием виртуального кубика.
// Чистые функции без DOM (их проверяет tests/browser/screens-training.check.js в Node).
//
// solveStage(state, stage) работает, только если прежние этапы собраны. Если кубик держат
// не жёлтым вверх, он сам ставит первым шагом «Возьмите кубик правильно» (stage 'orient').
// Если человек в середине формулы (например, R' D' R D временно ломает низ) или сломал уже
// собранную часть, solveStage бросает ошибку. Тогда по порядку:
//   1) ищем текущее состояние на уже известных планах (подсказки, начало задачи, последняя
//      точка истории, где этап ещё «целый») — «вы на верном пути, продолжайте»;
//   2) для разворота жёлтых углов — человеческий метод «R' D' R D, пока жёлтый не сверху»;
//   3) иначе — короче из двух: «отменить последние ходы + решение этапа» или solveBeginner
//      с текущего состояния до выполнения этапа.

import { STAGES, solveStage, solveBeginner, stageDone } from '../cube/solver-beginner.js';
import {
  applyMove, applyMoves, invertMoves, simplifyMoves, isSolved, countMoves, CENTERS, OPPOSITE_FACE,
} from '../cube/model.js';
import { ALGORITHM_BY_ID } from '../content/algorithms.js';

/** Этапы, которые можно тренировать (без «как держать кубик»). */
export const PRACTICE_STAGES = STAGES.filter((s) => s.id !== 'orient');
const ORDER = STAGES.map((s) => s.id);

export function stageInfo(id) {
  return PRACTICE_STAGES.find((s) => s.id === id) || null;
}

/** Следующий этап для тренировки или null после последнего. */
export function nextStage(id) {
  const i = PRACTICE_STAGES.findIndex((s) => s.id === id);
  return i >= 0 && i + 1 < PRACTICE_STAGES.length ? PRACTICE_STAGES[i + 1] : null;
}

/** Короткое напоминание о главном приёме этапа: [{ name, moves }] или текст. */
export function stageReminder(id) {
  const algs = Object.values(ALGORITHM_BY_ID).filter((a) => a.stage === id);
  if (algs.length) return { algs: algs.map((a) => ({ id: a.id, name: a.name, moves: a.moves })) };
  if (id === 'daisy') return { text: 'Формул нет: поднимайте белые рёбра наверх, к жёлтому центру.' };
  if (id === 'cross') return { text: 'Совместите цвет ребра с центром сбоку и поверните эту грань на 180°.' };
  return null;
}

/** Выполнены ли все этапы до stageId (без 'orient'). */
export function prereqsDone(state, stageId) {
  const order = ORDER.indexOf(stageId);
  for (let i = 1; i < order; i++) if (!stageDone(state, ORDER[i])) return false;
  return true;
}

function plainStep(s) {
  return {
    stage: s.stage,
    title: s.title,
    goal: s.goal,
    explain: s.explain || '',
    moves: s.moves.slice(),
    parts: (s.parts || []).map((p) => ({ ...p })),
  };
}

function trySolveStage(state, stageId) {
  try {
    return solveStage(state, stageId).map(plainStep);
  } catch {
    return null;
  }
}

/** Ходы всех шагов подряд. */
export function planMoves(steps) {
  return steps.flatMap((s) => s.moves);
}

/**
 * Найти state на плане (start + шаги). Учитываются и «половинки» двойных ходов (R2 = R R
 * или R' R'): на панели ходов есть только четверти. → { si, j, half } или null.
 */
export function locateOnPlan(start, steps, state) {
  let s = start;
  for (let si = 0; si < steps.length; si++) {
    const mv = steps[si].moves;
    for (let j = 0; j < mv.length; j++) {
      if (s === state) return { si, j, half: null };
      const m = mv[j];
      if (m.endsWith('2')) {
        for (const q of [m[0], m[0] + "'"]) {
          if (applyMove(s, q) === state) return { si, j, half: q };
        }
      }
      s = applyMove(s, m);
    }
  }
  return null;
}

/** Остаток плана с найденного места: первый шаг укорочен, части пересчитаны. */
export function restOfPlan(steps, at) {
  const first = steps[at.si];
  const moves = first.moves.slice(at.j);
  if (at.half) moves[0] = at.half; // вторая половина двойного хода
  const shift = at.j;
  const parts = first.parts
    .filter((p) => p.to > shift)
    .map((p) => ({ label: p.label, from: Math.max(0, p.from - shift), to: p.to - shift }));
  return [{ ...first, moves, parts }, ...steps.slice(at.si + 1)];
}

// ---------- разворот жёлтых углов в середине (низ временно разобран) ----------

const ORIENT_ALG = ['R\'', 'D\'', 'R', 'D'];
const TOP_CORNER_U = [8, 6, 0, 2]; // U-наклейки углов URF, UFL, ULB, UBR

function lastColor(state) {
  const whiteFace = Object.keys(CENTERS).find((f) => state[CENTERS[f]] === 'w');
  return whiteFace ? state[CENTERS[OPPOSITE_FACE[whiteFace]]] : null;
}

/**
 * Человеческий метод для последнего этапа: угол справа спереди сверху — R' D' R D, пока
 * жёлтый не сверху; затем только верх (U) к следующему углу; в конце совместить верх.
 * Работает, только если кубик держат жёлтым вверх. → шаги или null, если так не собрать.
 */
export function cornersOrientSteps(state) {
  const last = lastColor(state);
  if (!last || state[CENTERS.U] !== last) return null;
  // Человек мог остановиться посреди R' D' R D — сначала закончить начатую формулу.
  let best = null;
  for (const finish of [[], ['D'], ['R', 'D'], ["D'", 'R', 'D']]) {
    const steps = cornersOrientCore(applyMoves(state, finish), last);
    if (!steps) continue;
    if (finish.length) {
      steps.unshift({
        stage: 'yellowCornersOrient',
        title: 'Закончите формулу',
        goal: 'Доделайте начатую формулу R\' D\' R D до конца',
        explain: 'Формулу R\' D\' R D делают целиком, все четыре хода. Потом смотрите на угол справа спереди сверху.',
        moves: finish.slice(),
        parts: [{ label: 'Конец формулы', from: 0, to: finish.length }],
      });
    }
    const n = planMoves(steps).length;
    if (!best || n < best.n) best = { steps, n };
  }
  return best ? best.steps : null;
}

function cornersOrientCore(state, last) {
  const steps = [];
  let s = state;
  for (let guard = 0; guard < 16 && !isSolved(s); guard++) {
    if (s[8] !== last) {
      const moves = [];
      let t = s;
      let reps = 0;
      while (t[8] !== last && reps < 6) {
        t = applyMoves(t, ORIENT_ALG);
        moves.push(...ORIENT_ALG);
        reps += 1;
      }
      if (t[8] !== last) return null;
      steps.push({
        stage: 'yellowCornersOrient',
        title: 'Разверните угол',
        goal: 'Повторяйте R\' D\' R D, пока жёлтая наклейка угла справа спереди сверху не окажется сверху',
        explain: 'Низ временно разобран — так и задумано. Не поворачивайте кубик целиком: низ соберётся сам, когда все углы развернутся.',
        moves,
        parts: [{ label: `R' D' R D ×${reps}`, from: 0, to: moves.length }],
      });
      s = t;
      continue;
    }
    if (TOP_CORNER_U.some((i) => s[i] !== last)) {
      const turn = ['U', "U'", 'U2'].find((u) => applyMove(s, u)[8] !== last);
      steps.push({
        stage: 'yellowCornersOrient',
        title: 'Следующий угол',
        goal: 'Поверните только верх, чтобы неразвёрнутый угол встал справа спереди сверху',
        explain: 'Весь кубик не поворачивайте — крутите только верхний слой.',
        moves: [turn],
        parts: [{ label: 'Поверните верх', from: 0, to: 1 }],
      });
      s = applyMove(s, turn);
      continue;
    }
    const align = ['U', "U'", 'U2'].find((u) => isSolved(applyMove(s, u)));
    if (!align) return null;
    steps.push({
      stage: 'yellowCornersOrient',
      title: 'Совместите верх',
      goal: 'Поверните верх, чтобы цвета совпали с центрами',
      explain: 'Все углы развёрнуты — осталось повернуть верхний слой.',
      moves: [align],
      parts: [{ label: 'Поверните верх', from: 0, to: 1 }],
    });
    s = applyMove(s, align);
  }
  return isSolved(s) && steps.length ? steps : null;
}

// ---------- главное: план до конца этапа ----------

function endsDone(start, steps, stageId) {
  return stageDone(applyMoves(start, planMoves(steps)), stageId);
}

function wordMoves(n) {
  const a = n % 100;
  const b = n % 10;
  if (a > 10 && a < 20) return 'ходов';
  if (b === 1) return 'ход';
  if (b > 1 && b < 5) return 'хода';
  return 'ходов';
}

/**
 * Что делать дальше, чтобы выполнить этап stageId из state.
 *   history: { states: [s0 … sn], moves: [m1 … mn] }, states[n] === state (можно опустить);
 *   known:   [{ start, steps }] — уже показанные планы (свежие — в конце).
 * → { kind, message, steps, undo }
 *   kind: 'done' | 'stage' | 'rotated' | 'continue' | 'corners' | 'repair' | 'error';
 *   steps — шаги до выполнения этапа ({ stage, title, goal, explain, moves, parts });
 *   undo — сколько последних ходов достаточно отменить, чтобы вернуться к «целому» кубику (0 — не нужно).
 */
export function planStage(state, stageId, { history = null, known = [] } = {}) {
  if (stageDone(state, stageId)) return { kind: 'done', message: '', steps: [], undo: 0 };

  const direct = trySolveStage(state, stageId);
  if (direct && direct.length) {
    if (direct[0].stage === 'orient') {
      return {
        kind: 'rotated',
        message: 'Кубик перевёрнут — ничего страшного. Сначала верните жёлтый центр наверх, а белый — вниз.',
        steps: direct,
        undo: 0,
      };
    }
    return { kind: 'stage', message: '', steps: direct, undo: 0 };
  }

  // Последняя точка истории, где прежние этапы ещё собраны.
  const states = history && Array.isArray(history.states) ? history.states : [];
  const moves = history && Array.isArray(history.moves) ? history.moves : [];
  let checkpoint = null;
  for (let i = states.length - 1; i >= 0; i--) {
    if (states[i] === state) continue;
    if (!prereqsDone(states[i], stageId)) continue;
    const steps = trySolveStage(states[i], stageId);
    if (steps) checkpoint = { index: i, start: states[i], steps };
    break;
  }

  // 1. Человек идёт по известному плану (подсказке или решению) — продолжаем его.
  const candidates = [...known].reverse();
  if (checkpoint && checkpoint.steps.length) candidates.push({ start: checkpoint.start, steps: checkpoint.steps });
  for (const plan of candidates) {
    if (!plan || !plan.steps || !plan.steps.length) continue;
    const at = locateOnPlan(plan.start, plan.steps, state);
    if (!at) continue;
    const rest = restOfPlan(plan.steps, at);
    if (!endsDone(state, rest, stageId)) continue;
    return {
      kind: 'continue',
      message: 'Вы на верном пути: кубик сейчас в середине шага, поэтому часть собранного временно разобрана. Продолжайте — всё вернётся.',
      steps: rest,
      undo: 0,
    };
  }

  const undo = checkpoint ? moves.length - checkpoint.index : 0;

  // 2. Разворот жёлтых углов: низ разобран, но метод «R' D' R D до жёлтого сверху» работает.
  if (stageId === 'yellowCornersOrient') {
    const steps = cornersOrientSteps(state);
    if (steps) {
      return {
        kind: 'corners',
        message: 'Низ временно разобран — так и должно быть. Продолжайте разворачивать углы, не поворачивая кубик целиком.',
        steps,
        undo: 0,
      };
    }
  }

  // 3. Собранная часть разобралась: короче — отменить ходы или собрать заново по шагам.
  let viaUndo = null;
  if (checkpoint && undo > 0) {
    const back = simplifyMoves(invertMoves(moves.slice(checkpoint.index)));
    if (applyMoves(state, back) === checkpoint.start) {
      const n = countMoves(back) || back.length;
      viaUndo = [{
        stage: stageId,
        title: 'Верните кубик назад',
        goal: `Отмените последние ${undo} ${wordMoves(undo)}: они разобрали уже собранную часть`,
        explain: 'Каждый ход отменяется обратным, в обратном порядке. После этого продолжим этап.',
        moves: back,
        parts: [{ label: `Обратные ходы (${n})`, from: 0, to: back.length }],
      }, ...checkpoint.steps];
      if (!back.length || !endsDone(state, viaUndo, stageId)) viaUndo = null;
    }
  }

  let viaSolver = null;
  const res = solveBeginner(state);
  if (res.ok) {
    const out = [];
    let cur = state;
    for (const st of res.steps) {
      out.push(plainStep(st));
      cur = st.after;
      if (stageDone(cur, stageId)) break;
    }
    if (out.length && stageDone(cur, stageId)) viaSolver = out;
  }

  const cost = (steps) => (steps ? countMoves(planMoves(steps)) : Infinity);
  const best = cost(viaUndo) <= cost(viaSolver) ? viaUndo : viaSolver;
  if (best) {
    return {
      kind: 'repair',
      message: 'Похоже, уже собранная часть кубика разобралась. Ничего страшного — подсказка поможет её вернуть.',
      steps: best,
      undo: undo > 0 && undo <= 12 ? undo : 0,
    };
  }

  return {
    kind: 'error',
    message: 'Не получилось подобрать подсказку для этого положения. Нажмите «Сначала», чтобы вернуть кубик к началу задачи.',
    steps: [],
    undo: undo > 0 && undo <= 12 ? undo : 0,
  };
}

/** Состояния вдоль ходов: [start, после 1-го, …]. */
export function statesAlong(start, moveList) {
  const out = [start];
  let s = start;
  for (const m of moveList) {
    s = applyMove(s, m);
    out.push(s);
  }
  return out;
}
