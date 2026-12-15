// Демонстрации на экранах обучения — без DOM (проверяются в Node, tests/learn.review.test.js).
//
//  - algDemo(alg): с какого кубика показать формулу и что проиграть, чтобы начало совпало
//    с её «Когда» (как формулу делают на самом деле), а в конце кубик был собран жёлтым вверх;
//  - demoPlace(demo, i): где демонстрация после i ходов — какой повтор формулы, какая фишка;
//  - figureView(start, moves, frames): какой вид нужен примеру урока, чтобы увидеть
//    подсвеченную деталь (снизу или сзади) — с обычного вида видны только верх, перед и право.

import { SOLVED, FACELETS, applyMove, applyMoves, invertMoves, parseMoves, isRotation } from '../cube/model.js';
import { DEFAULT_VIEW } from '../render/cube3d.js';

/** Собранный кубик жёлтым вверх — так держат кубик во всех формулах метода. */
export const YELLOW_UP = applyMove(SOLVED, 'z2');

/**
 * Формулы, которые делают не ровно один раз. Начало демонстрации — собранный кубик минус
 * все её ходы, поэтому оно само совпадает с «Когда» формулы:
 *  - times — сколько раз подряд повторить формулу;
 *  - after — ходы после формулы, afterHint — что они делают словами;
 *  - view — кнопка другого вида (FIGURE_VIEWS), если важная деталь не видна спереди;
 *  - note — пояснение под кубиком (иначе — общее «в конце кубик собран»).
 */
const PLANS = {
  // «Повторяйте по 2 раза, пока жёлтый не окажется сверху»: угол справа спереди смотрит
  // жёлтым вправо. Один раз из такого положения — наверху белый угол, а низ разобран.
  'yellow-corners-orient': {
    times: 2,
    note: 'Жёлтый смотрит вправо — 2\u00a0раза. Разобранный низ соберётся\u00a0сам.',
  },
  // «Сзади и справа… после формулы поверните верх влево (U)». Заднее ребро с обычного вида не
  // видно — рядом кнопка «Посмотреть сзади».
  'yellow-edges': {
    view: 'backRight',
    after: 'U',
    afterHint: 'верх влево',
    note: 'Совпали рёбра сзади и справа. Формула, затем\u00a0U — кубик собран.',
  },
};

function own(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

/**
 * Демонстрация формулы: { start, moves, formula, times, after, afterHint, view, note }
 * (afterHint, view и note — null, если их нет).
 * moves = formula × times + after; в конце — YELLOW_UP.
 */
export function algDemo(alg) {
  const plan = own(PLANS, alg.id) || {};
  const formula = parseMoves(alg.moves);
  const times = Math.max(1, plan.times | 0);
  const after = parseMoves(plan.after || '');
  const moves = [];
  for (let k = 0; k < times; k++) moves.push(...formula);
  moves.push(...after);
  return {
    start: applyMoves(YELLOW_UP, invertMoves(moves)),
    moves,
    formula,
    times,
    after,
    afterHint: after.length ? plan.afterHint || null : null,
    view: plan.view || null,
    note: plan.note || null,
  };
}

/**
 * Где демонстрация после i сделанных ходов (i — индекс текущего хода, как у CubePlayer):
 *   rep — номер повтора формулы (1…times), chip — текущая фишка формулы (null — формула
 *   уже сделана), after — текущий ход «после» (null — до них не дошли или всё сделано),
 *   done — все ходы сделаны.
 */
export function demoPlace(demo, i) {
  const len = demo.formula.length;
  const body = len * demo.times;
  const total = body + demo.after.length;
  const k = Math.max(0, Math.min(total, i | 0));
  if (k < body) return { rep: Math.floor(k / len) + 1, chip: k % len, after: null, done: false };
  return { rep: demo.times, chip: null, after: k < total ? k - body : null, done: k >= total };
}

// ---------------------------------------------------------------------------
// Вид примера в уроке

/**
 * Другие виды кубика для примеров урока. face, normal — грань, ради которой вид нужен, и её
 * нормаль (вид «включён», пока грань смотрит на зрителя: facing(view, normal) > 0); view —
 * куда повернуть; home — как вернуться к обычному виду (у «снизу» поворот вбок, сделанный
 * пальцем, сохраняется).
 */
export const FIGURE_VIEWS = {
  below: {
    face: 'D', normal: [0, -1, 0], view: { rx: 30 }, home: { rx: DEFAULT_VIEW.rx },
    show: 'Посмотреть снизу', hide: 'Посмотреть сверху',
  },
  // Сзади справа: видны верх, правая и задняя грани.
  backRight: {
    face: 'B', normal: [0, 0, -1], view: { rx: DEFAULT_VIEW.rx, ry: DEFAULT_VIEW.ry - 90 }, home: DEFAULT_VIEW,
    show: 'Посмотреть сзади', hide: 'Посмотреть спереди',
  },
  // Сзади слева: видны верх, задняя и левая грани.
  backLeft: {
    face: 'B', normal: [0, 0, -1], view: { rx: DEFAULT_VIEW.rx, ry: DEFAULT_VIEW.ry + 180 }, home: DEFAULT_VIEW,
    show: 'Посмотреть сзади', hide: 'Посмотреть спереди',
  },
};

const onFace = (list, face) => Boolean(list) && list.some((i) => FACELETS[i] && FACELETS[i].face === face);

/**
 * Какой вид нужен примеру: 'below' | 'backRight' | 'backLeft' | null.
 * На телефоне кубик в уроке крутится пальцем только вбок, а с обычного вида не видно ни
 * нижней, ни задней грани.
 *  - Снизу — если подсвеченная деталь бывает на нижней грани («белым вниз», «загляните под
 *    кубик») или пример меняет нижнюю грань (белый крест, шахматка).
 *  - Сзади — если подсвеченная деталь в начале примера смотрит назад (подпись говорит о ней:
 *    «синее сзади», «уголок сзади слева»); если и влево — вид сзади слева, иначе сзади справа.
 *    Куда деталь уходит по ходу примера, неважно: подпись описывает начало.
 */
export function figureView(start, moves, frames) {
  if (frames && frames.some((f) => onFace(f, 'D'))) return 'below';
  if (moves.length && !moves.every(isRotation) && start.slice(27, 36) !== applyMoves(start, moves).slice(27, 36)) return 'below';
  const first = frames && frames[0];
  if (!onFace(first, 'B')) return null;
  return onFace(first, 'L') ? 'backLeft' : 'backRight';
}
