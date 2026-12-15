// Подсказки для тренировки этапа: что делать дальше с ЛЮБЫМ состоянием виртуального кубика.
// Чистые функции без DOM (их проверяет tests/browser/screens-training.check.js в Node).
//
// solveStage(state, stage) работает, только если прежние этапы собраны. Если кубик держат
// не жёлтым вверх, он сам ставит первым шагом «Возьмите кубик правильно» (stage 'orient').
// Если человек в середине формулы (например, R' D' R D временно ломает низ) или сломал уже
// собранную часть, solveStage бросает ошибку. Тогда по порядку:
//   1) ищем текущее состояние на уже известных планах (подсказки, начало задачи, последняя
//      точка истории, где этап ещё «целый») — «вы на верном пути, продолжайте»;
//   2) кубик повернули целиком (x, y, z) посреди формулы — «поверните его обратно» и тот же
//      план (ищем состояние на планах во всех 24 положениях кубика);
//   3) для разворота жёлтых углов — человеческий метод «R' D' R D, пока жёлтый не сверху»;
//   4) иначе — короче из двух: «отменить последние ходы + решение этапа» или solveBeginner
//      с текущего состояния до выполнения этапа.

import { STAGES, solveStage, solveBeginner, stageDone } from '../cube/solver-beginner.js';
import {
  SOLVED, applyMove, applyMoves, invertMoves, simplifyMoves, isSolved, isRotation, countMoves, CENTERS,
  OPPOSITE_FACE,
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

// ---------- кубик повернули целиком ----------

/**
 * 23 поворота всего кубика (кроме «никакого»), самые короткие — первыми, y — раньше x и z
 * (повернуть кубик вокруг вертикали — самая частая ошибка). Каждый — список ходов x/y/z.
 */
const TURNS = (() => {
  const singles = ['y', "y'", 'y2', 'x', "x'", 'x2', 'z', "z'", 'z2'];
  const centers = (s) => Object.values(CENTERS).map((i) => s[i]).join('');
  const seen = new Set([centers(SOLVED)]);
  const out = [];
  let layer = [[]];
  while (layer.length && out.length < 23) {
    const nextLayer = [];
    for (const seq of layer) {
      for (const m of singles) {
        const cand = [...seq, m];
        const key = centers(applyMoves(SOLVED, cand));
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(cand);
        nextLayer.push(cand);
      }
    }
    layer = nextLayer;
  }
  return out;
})();

/** Повороты кубика в конце истории (после последнего хода гранью), например ['y'] или ['x', 'y']. */
function trailingTurns(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0 && isRotation(moves[i]); i--) out.unshift(moves[i]);
  return out;
}

function turnBackStep(turn, stageId) {
  return {
    stage: stageId,
    title: 'Поверните кубик обратно',
    goal: `Поверните весь кубик в руках обратно: ${turn.join(' ')}`,
    explain: 'x, y, z поворачивают весь кубик, слои при этом не крутятся: меняется только то, какая сторона смотрит на вас. Посреди формулы кубик не поворачивают — иначе следующий ход придётся на другую сторону.',
    moves: turn.slice(),
    parts: [{ label: 'Поворот кубика', from: 0, to: turn.length }],
  };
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

/** «Отмените последний ход: он…» / «Отмените последние 3 хода: они…». */
function undoGoal(n) {
  return n === 1
    ? 'Отмените последний ход: он разобрал уже собранную часть'
    : `Отмените последние ${n} ${wordMoves(n)}: они разобрали уже собранную часть`;
}

/** Короткое «всё идёт как надо» для этапа: показывается вместе с «Шаг сделан 👍». */
function calmBrief(stageId) {
  return stageId === 'yellowCornersOrient'
    ? 'Низ временно разобран — так и должно быть.'
    : 'Часть собранного пока разобрана — так и задумано, она вернётся.';
}

const CORNERS_MESSAGE = 'Низ временно разобран — так и должно быть. Продолжайте разворачивать углы, не поворачивая кубик целиком.';

function continueMessage(stageId) {
  return stageId === 'yellowCornersOrient'
    ? CORNERS_MESSAGE
    : 'Вы на верном пути: кубик сейчас в середине шага, поэтому часть собранного временно разобрана. Продолжайте — всё вернётся.';
}

/** Планы, у начала которых подсказку надо считать заново (у них своё сообщение и «отменить N»). */
const FIX_KINDS = new Set(['repair', 'turned', 'rotated', 'error']);

/**
 * Что делать дальше, чтобы выполнить этап stageId из state.
 *   history: { states: [s0 … sn], moves: [m1 … mn] }, states[n] === state (можно опустить);
 *   known:   [{ start, steps, kind? }] — уже показанные планы (свежие — в конце); kind — какой
 *            это был план (у ремонта и «поверните обратно» в начале — свой текст, не «продолжайте»).
 * → { kind, message, brief, steps, undo }
 *   kind: 'done' | 'stage' | 'rotated' | 'continue' | 'turned' | 'corners' | 'repair' | 'error';
 *   'turned' — кубик повернули целиком посреди шага: первый шаг — повернуть его обратно;
 *   brief — короткое «так и задумано» для карточки «Шаг сделан 👍» (у continue и corners);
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

  const undo = checkpoint ? moves.length - checkpoint.index : 0;

  // 1. Человек идёт по известному плану (подсказке или решению) — продолжаем его.
  const candidates = [...known].reverse();
  if (checkpoint && checkpoint.steps.length) candidates.push({ start: checkpoint.start, steps: checkpoint.steps });
  const usable = (plan) => plan && Array.isArray(plan.steps) && plan.steps.length && typeof plan.start === 'string';
  for (const plan of candidates) {
    if (!usable(plan)) continue;
    const at = locateOnPlan(plan.start, plan.steps, state);
    if (!at) continue;
    const fresh = at.si === 0 && at.j === 0 && !at.half;
    // Подсказка-ремонт или «поверните обратно» ещё не начата: считаем заново, со своим текстом
    // и кнопкой «Отменить N ходов» (а не «вы на верном пути» над «Отмените 17 ходов»).
    if (fresh && FIX_KINDS.has(plan.kind)) continue;
    const rest = restOfPlan(plan.steps, at);
    if (!endsDone(state, rest, stageId)) continue;
    if (plan.kind === 'repair' && at.si === 0 && plan.steps[0].back) {
      // Человек уже делает обратные ходы ремонта сам — ремонт и продолжается.
      const left = rest[0].moves.length;
      rest[0] = {
        ...rest[0],
        goal: `Ещё ${left} ${wordMoves(left)} обратно — и собранная часть снова будет целой`,
        parts: [{ label: `Обратные ходы (${left})`, from: 0, to: left }],
      };
      return {
        kind: 'repair',
        message: 'Продолжайте возвращать кубик назад — собранная часть вот-вот вернётся.',
        steps: rest,
        undo: undo > 0 ? undo : 0,
      };
    }
    if (plan.kind === 'turned' && at.si === 0) {
      // Поворот из двух (x y): один уже сделан — тот же совет «поверните обратно».
      return { kind: 'turned', message: plan.message || '', steps: rest, undo: 0 };
    }
    return {
      kind: 'continue',
      message: continueMessage(stageId),
      brief: calmBrief(stageId),
      steps: rest,
      undo: 0,
    };
  }

  // 2. Кубик повернули целиком посреди шага (частая ошибка — y между углами): то же место
  //    на плане, но в другом положении. Достаточно повернуть кубик обратно.
  const tail = simplifyMoves(invertMoves(trailingTurns(moves)));
  const turns = tail.length ? [tail, ...TURNS] : TURNS;
  const turned = (find) => {
    for (const turn of turns) {
      const back = applyMoves(state, turn);
      const rest = find(back);
      if (!rest) continue;
      return {
        kind: 'turned',
        message: 'Вы повернули весь кубик — ничего страшного. Поверните его обратно, и продолжим с того же места.',
        steps: [turnBackStep(turn, stageId), ...rest],
        undo: 0,
      };
    }
    return null;
  };
  const onKnown = turned((back) => {
    for (const plan of candidates) {
      if (!usable(plan)) continue;
      const at = locateOnPlan(plan.start, plan.steps, back);
      if (!at) continue;
      const rest = restOfPlan(plan.steps, at);
      if (endsDone(back, rest, stageId)) return rest;
    }
    return null;
  });
  if (onKnown) return onKnown;

  // 3. Разворот жёлтых углов: низ разобран, но метод «R' D' R D до жёлтого сверху» работает —
  //    в этом положении или (кубик повернули между углами) после поворота обратно.
  if (stageId === 'yellowCornersOrient') {
    const steps = cornersOrientSteps(state);
    if (steps) {
      return {
        kind: 'corners',
        message: CORNERS_MESSAGE,
        brief: calmBrief(stageId),
        steps,
        undo: 0,
      };
    }
    const viaTurn = turned((back) => cornersOrientSteps(back));
    if (viaTurn) return viaTurn;
  }

  // 4. Собранная часть разобралась: короче — отменить ходы или собрать заново по шагам.
  let viaUndo = null;
  if (checkpoint && undo > 0) {
    const back = simplifyMoves(invertMoves(moves.slice(checkpoint.index)));
    if (applyMoves(state, back) === checkpoint.start) {
      const n = countMoves(back) || back.length;
      viaUndo = [{
        stage: stageId,
        title: 'Верните кубик назад',
        goal: undoGoal(undo),
        explain: 'Каждый ход отменяется обратным, в обратном порядке. После этого продолжим этап.',
        moves: back,
        parts: [{ label: `Обратные ходы (${n})`, from: 0, to: back.length }],
        back: true,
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
      // Подсказка сама советует отменить ходы — кнопка «Отменить последние N ходов» есть при
      // любом N (вводить 17 обратных ходов вручную незачем); иначе это запасной путь — до 12.
      undo: best === viaUndo || (undo > 0 && undo <= 12) ? undo : 0,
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
