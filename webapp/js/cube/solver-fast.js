// Короткое решение кубика 3×3 — двухфазный алгоритм Коцембы (около 20 ходов).
//
// Как это устроено:
//  1. Наклейки переводятся в «детали» (cubie-модель): какой угол/ребро где стоит и как
//     повёрнуто. Буквы граней берутся по центрам (toFaceletString), поэтому кубик можно
//     держать как угодно: решение записано в гранях так, как кубик держат сейчас.
//  2. Фаза 1 приводит кубик в подгруппу G1 = <U, D, R2, L2, F2, B2>: все детали
//     правильно ориентированы, а рёбра среднего слоя стоят в среднем слое.
//     Координаты: twist (2187), flip (2048), UD-slice (495).
//  3. Фаза 2 собирает кубик ходами U, D, R2, L2, F2, B2.
//     Координаты: перестановка углов (40320), рёбер U/D (40320), рёбер среднего слоя (24).
//  Обе фазы — поиск IDA* по таблицам ходов и таблицам расстояний (pruning tables).
//
// Модуль не трогает DOM и работает в браузере, Web Worker и Node.

import { applyMove, applyMoves, toFaceletString, isSolved, CORNERS, EDGES, CENTERS, FACES } from './model.js';

/** Имена 18 ходов в порядке индексов: m = грань·3 + p (p: 0 — четверть по часовой, 1 — 2, 2 — '). */
export const FAST_MOVES = Object.freeze(FACES.flatMap((f) => [f, f + '2', f + "'"]));

/** Самое длинное решение, которое может вернуть solveFast. */
export const FAST_MAX_LENGTH = 30;

/** Сколько миллисекунд после первого найденного решения искать решение короче. */
export const DEFAULT_IMPROVE_MS = 100;

const SOLVED_FACELETS = FACES.map((f) => f.repeat(9)).join('');

const N_TWIST = 2187; // 3^7
const N_FLIP = 2048; // 2^11
const N_SLICE = 495; // C(12, 4)
const N_SLICE_SORTED = 11880; // 495 · 24
const N_PERM8 = 40320; // 8!
const N_SLICE_PERM = 24; // 4!
const N_MOVES = 18;

// Ходы фазы 2: U, U2, U', D, D2, D', R2, F2, L2, B2.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const IS_PHASE2 = new Uint8Array(N_MOVES);
for (const m of PHASE2_MOVES) IS_PHASE2[m] = 1;

// После хода грани lf не ходим той же гранью, а противоположные грани — только в одном
// порядке (U потом D, но не D потом U): так поиск не перебирает одинаковые варианты.
// lf = 6 — ходов ещё не было.
function nextMoves(moves, sameAxisOrder) {
  const out = [];
  for (let lf = 0; lf <= 6; lf++) {
    out.push(Int8Array.from(moves.filter((m) => {
      const f = (m / 3) | 0;
      if (lf === 6) return true;
      if (f === lf) return false;
      return !(sameAxisOrder && f === lf - 3);
    })));
  }
  return out;
}
const ALL_MOVES = Array.from({ length: N_MOVES }, (_, m) => m);
const NEXT1 = nextMoves(ALL_MOVES, true);
// То же правило действует и на стыке фаз: иначе получались лишние ходы вроде
// «L R2 L2» (это «L' R2») или «R L R2» (это «R' L»). Такие варианты не теряются:
// тот же кубик даёт фаза 1, оканчивающаяся другим ходом той же оси.
const NEXT2 = nextMoves(PHASE2_MOVES, true);

// ───────────────────────── ошибки ввода ─────────────────────────

const MESSAGES = {
  format: 'Кубик введён с ошибкой — нужно заполнить все 54 наклейки.',
  centers: 'Кубик введён с ошибкой — у шести центров должны быть разные цвета.',
  count: 'Кубик введён с ошибкой — каждого цвета должно быть ровно 9 наклеек.',
  'piece-impossible': 'Кубик введён с ошибкой — такой детали не бывает, проверьте цвета.',
  'piece-duplicate': 'Кубик введён с ошибкой — одна деталь встречается дважды, проверьте цвета.',
  'piece-mirror': 'Кубик введён с ошибкой — у одного угла цвета идут в обратном порядке, проверьте цвета.',
  twist: 'Кубик введён с ошибкой — проверьте цвета углов (или один угол перекручен).',
  flip: 'Кубик введён с ошибкой — проверьте цвета рёбер (или одно ребро перевёрнуто).',
  parity: 'Кубик введён с ошибкой — похоже, две детали перепутаны местами. Проверьте цвета.',
};

/** Общий текст ошибки ввода (все сообщения начинаются так же). */
export const FAST_INPUT_ERROR = 'Кубик введён с ошибкой — проверьте цвета.';

// Сбой самого решателя (для правильного кубика не должен случаться).
const SOLVE_ERROR = 'Не получилось найти решение. Попробуйте ещё раз.';

function inputError(code) {
  const err = new Error(MESSAGES[code] || FAST_INPUT_ERROR);
  err.code = code;
  return err;
}

// ───────────────────────── cubie-модель ─────────────────────────

const CORNER_FACES = CORNERS.map((fl) => fl.map((i) => SOLVED_FACELETS[i]));
const EDGE_FACES = EDGES.map((fl) => fl.map((i) => SOLVED_FACELETS[i]));

/**
 * Строка букв граней (URFDLB) → детали {cp, co, ep, eo}.
 * cp[i] — какой угол стоит в позиции i, co[i] — его поворот (0…2);
 * ep/eo — то же для рёбер. Бросает ошибку, если деталь невозможна. Как и validate.js,
 * невозможную деталь называет раньше, чем «зеркальный» угол.
 */
function faceletsToCubie(f) {
  const cp = [];
  const co = [];
  const ep = [];
  const eo = [];
  let mirrorSeen = false;
  for (let i = 0; i < 8; i++) {
    const fl = CORNERS[i];
    let ori = 0;
    while (ori < 3 && f[fl[ori]] !== 'U' && f[fl[ori]] !== 'D') ori++;
    if (ori === 3) throw inputError('piece-impossible');
    const c0 = f[fl[ori]];
    const c1 = f[fl[(ori + 1) % 3]];
    const c2 = f[fl[(ori + 2) % 3]];
    let piece = -1;
    let mirror = false;
    for (let j = 0; j < 8; j++) {
      const cc = CORNER_FACES[j];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { piece = j; break; }
      // Те же цвета, но в обратном порядке: две наклейки угла перепутаны.
      if (cc[0] === c0 && cc[1] === c2 && cc[2] === c1) mirror = true;
    }
    if (piece < 0 && !mirror) throw inputError('piece-impossible');
    if (piece < 0) mirrorSeen = true;
    cp.push(piece);
    co.push(ori);
  }
  for (let i = 0; i < 12; i++) {
    const a = f[EDGES[i][0]];
    const b = f[EDGES[i][1]];
    let piece = -1;
    let flip = 0;
    for (let j = 0; j < 12; j++) {
      const ec = EDGE_FACES[j];
      if (ec[0] === a && ec[1] === b) { piece = j; flip = 0; break; }
      if (ec[0] === b && ec[1] === a) { piece = j; flip = 1; break; }
    }
    if (piece < 0) throw inputError('piece-impossible');
    ep.push(piece);
    eo.push(flip);
  }
  if (mirrorSeen) throw inputError('piece-mirror');
  return { cp, co, ep, eo };
}

/** Детали → строка букв граней (для самопроверки разбора). */
function cubieToFacelets(c) {
  const f = SOLVED_FACELETS.split('');
  for (let i = 0; i < 8; i++) {
    for (let k = 0; k < 3; k++) f[CORNERS[i][(k + c.co[i]) % 3]] = CORNER_FACES[c.cp[i]][k];
  }
  for (let i = 0; i < 12; i++) {
    for (let k = 0; k < 2; k++) f[EDGES[i][(k + c.eo[i]) % 2]] = EDGE_FACES[c.ep[i]][k];
  }
  return f.join('');
}

/** Произведение a·b: сначала a, потом b. */
function multiply(a, b) {
  const out = { cp: [], co: [], ep: [], eo: [] };
  for (let i = 0; i < 8; i++) {
    out.cp[i] = a.cp[b.cp[i]];
    out.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    out.ep[i] = a.ep[b.ep[i]];
    out.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return out;
}

function permParity(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) s++;
  return s & 1;
}

/**
 * Проверить состояние-строку и разобрать её на детали.
 * Возвращает {facelets, cube}; при ошибке бросает Error с русским текстом и полем code.
 */
function parseState(state) {
  if (typeof state !== 'string' || state.length !== 54) throw inputError('format');
  const centers = FACES.map((f) => state[CENTERS[f]]);
  if (new Set(centers).size !== 6) throw inputError('centers');
  const counts = new Map();
  for (const ch of state) counts.set(ch, (counts.get(ch) || 0) + 1);
  if (counts.size !== 6) throw inputError('count');
  for (const c of centers) if (counts.get(c) !== 9) throw inputError('count');
  const facelets = toFaceletString(state);
  const cube = faceletsToCubie(facelets);
  if (new Set(cube.cp).size !== 8 || new Set(cube.ep).size !== 12) throw inputError('piece-duplicate');
  if (cubieToFacelets(cube) !== facelets) throw inputError('piece-impossible');
  if (cube.co.reduce((s, v) => s + v, 0) % 3 !== 0) throw inputError('twist');
  if (cube.eo.reduce((s, v) => s + v, 0) % 2 !== 0) throw inputError('flip');
  if (permParity(cube.cp) !== permParity(cube.ep)) throw inputError('parity');
  return { facelets, cube };
}

// ───────────────────────── координаты ─────────────────────────

const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k === 0) BINOM[n].push(1);
    else if (n === 0) BINOM[n].push(0);
    else BINOM[n].push(BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}

function encodeTwist(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = 3 * t + co[i];
  return t;
}

function decodeTwist(t, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}

function encodeFlip(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = 2 * f + eo[i];
  return f;
}

function decodeFlip(f, eo) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  eo[11] = sum & 1;
}

/** Номер перестановки первых n элементов (код Лемера), тождественная → 0. */
function rankPerm(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    const v = p[i];
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < v) c++;
    r = r * (n - i) + c;
  }
  return r;
}

const UNRANK_TMP = new Int8Array(12);
/** Обратное к rankPerm: перестановка чисел 0…n−1 в out[0…n−1]. */
function unrankPerm(r, n, out) {
  const digits = UNRANK_TMP;
  for (let i = n - 1; i >= 0; i--) {
    digits[i] = r % (n - i);
    r = (r / (n - i)) | 0;
  }
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) out[i] = avail.splice(digits[i], 1)[0];
}

const SLICE_TMP = new Int8Array(4);
/**
 * Положение и порядок четырёх рёбер среднего слоя (FR, FL, BL, BR = 8…11):
 * сочетание позиций (0…494, 0 — все в среднем слое) · 24 + их перестановка.
 * В G1 значение < 24 и равно перестановке рёбер среднего слоя.
 */
function encodeSliceSorted(ep) {
  let a = 0;
  let x = 0;
  for (let j = 11; j >= 0; j--) {
    if (ep[j] >= 8) {
      a += BINOM[11 - j][x + 1];
      SLICE_TMP[3 - x] = ep[j];
      x++;
    }
  }
  return a * 24 + rankPerm(SLICE_TMP, 4);
}

// ───────────────────────── таблицы ─────────────────────────

let READY = false;
let MOVE_CP; // Int8Array(18·8): cubie-перестановки ходов
let MOVE_CO;
let MOVE_EP; // Int8Array(18·12)
let MOVE_EO;
let TWIST_MOVE;
let FLIP_MOVE;
let SLICE_MOVE;
let SLICE_SORTED_MOVE;
let CORNER_MOVE;
let UD_EDGE_MOVE;
let PRUNE_TWIST_SLICE;
let PRUNE_FLIP_SLICE;
let PRUNE_CORNER_SLICE;
let PRUNE_EDGE_SLICE;
let INIT_MS = 0;

const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? () => performance.now()
  : () => Date.now();

function buildMoveCubes() {
  const basic = FACES.map((face) => faceletsToCubie(applyMove(SOLVED_FACELETS, face)));
  const identity = faceletsToCubie(SOLVED_FACELETS);
  MOVE_CP = new Int8Array(N_MOVES * 8);
  MOVE_CO = new Int8Array(N_MOVES * 8);
  MOVE_EP = new Int8Array(N_MOVES * 12);
  MOVE_EO = new Int8Array(N_MOVES * 12);
  for (let face = 0; face < 6; face++) {
    let cur = identity;
    for (let p = 0; p < 3; p++) {
      cur = multiply(cur, basic[face]);
      const m = face * 3 + p;
      for (let i = 0; i < 8; i++) { MOVE_CP[m * 8 + i] = cur.cp[i]; MOVE_CO[m * 8 + i] = cur.co[i]; }
      for (let i = 0; i < 12; i++) { MOVE_EP[m * 12 + i] = cur.ep[i]; MOVE_EO[m * 12 + i] = cur.eo[i]; }
    }
  }
}

function buildMoveTables() {
  const a = new Int8Array(12);
  const b = new Int8Array(12);

  TWIST_MOVE = new Uint16Array(N_TWIST * N_MOVES);
  for (let t = 0; t < N_TWIST; t++) {
    decodeTwist(t, a);
    for (let m = 0; m < N_MOVES; m++) {
      for (let i = 0; i < 8; i++) b[i] = (a[MOVE_CP[m * 8 + i]] + MOVE_CO[m * 8 + i]) % 3;
      TWIST_MOVE[t * N_MOVES + m] = encodeTwist(b);
    }
  }

  FLIP_MOVE = new Uint16Array(N_FLIP * N_MOVES);
  for (let f = 0; f < N_FLIP; f++) {
    decodeFlip(f, a);
    for (let m = 0; m < N_MOVES; m++) {
      for (let i = 0; i < 12; i++) b[i] = (a[MOVE_EP[m * 12 + i]] + MOVE_EO[m * 12 + i]) & 1;
      FLIP_MOVE[f * N_MOVES + m] = encodeFlip(b);
    }
  }

  // Положение+порядок рёбер среднего слоя: перебираем все 11880 вариантов.
  SLICE_SORTED_MOVE = new Uint16Array(N_SLICE_SORTED * N_MOVES);
  const perm4 = new Int8Array(4);
  let filled = 0;
  for (let p0 = 0; p0 < 12; p0++) {
    for (let p1 = p0 + 1; p1 < 12; p1++) {
      for (let p2 = p1 + 1; p2 < 12; p2++) {
        for (let p3 = p2 + 1; p3 < 12; p3++) {
          for (let r = 0; r < 24; r++) {
            unrankPerm(r, 4, perm4);
            a.fill(0);
            a[p0] = 8 + perm4[0];
            a[p1] = 8 + perm4[1];
            a[p2] = 8 + perm4[2];
            a[p3] = 8 + perm4[3];
            const code = encodeSliceSorted(a);
            for (let m = 0; m < N_MOVES; m++) {
              for (let i = 0; i < 12; i++) b[i] = a[MOVE_EP[m * 12 + i]];
              SLICE_SORTED_MOVE[code * N_MOVES + m] = encodeSliceSorted(b);
            }
            filled++;
          }
        }
      }
    }
  }
  if (filled !== N_SLICE_SORTED) throw new Error('slice table size');

  SLICE_MOVE = new Uint16Array(N_SLICE * N_MOVES);
  for (let s = 0; s < N_SLICE; s++) {
    for (let m = 0; m < N_MOVES; m++) {
      SLICE_MOVE[s * N_MOVES + m] = (SLICE_SORTED_MOVE[s * 24 * N_MOVES + m] / 24) | 0;
    }
  }

  // Перестановка углов — для всех 18 ходов (нужна и в конце фазы 1).
  CORNER_MOVE = new Uint16Array(N_PERM8 * N_MOVES);
  for (let r = 0; r < N_PERM8; r++) {
    unrankPerm(r, 8, a);
    for (let m = 0; m < N_MOVES; m++) {
      const base = m * 8;
      for (let i = 0; i < 8; i++) b[i] = a[MOVE_CP[base + i]];
      CORNER_MOVE[r * N_MOVES + m] = rankPerm(b, 8);
    }
  }

  // Перестановка рёбер U и D — только для ходов фазы 2 (они не уводят эти рёбра в средний слой).
  UD_EDGE_MOVE = new Uint16Array(N_PERM8 * N_MOVES);
  for (let r = 0; r < N_PERM8; r++) {
    unrankPerm(r, 8, a);
    for (const m of PHASE2_MOVES) {
      const base = m * 12;
      for (let i = 0; i < 8; i++) b[i] = a[MOVE_EP[base + i]];
      UD_EDGE_MOVE[r * N_MOVES + m] = rankPerm(b, 8);
    }
  }
}

/**
 * Таблица расстояний для пары координат (a, b): индекс a·nB + b, значение — сколько
 * ходов минимум до (0, 0). Поиск в ширину; ближе к концу — «обратный» проход по
 * ещё не найденным клеткам (их меньше, чем фронт).
 */
function buildPrune(nA, nB, moveA, moveB, moves) {
  const size = nA * nB;
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let filled = 1;
  let depth = 0;
  const nm = moves.length;
  while (filled < size) {
    let added = 0;
    const backward = filled > size / 2;
    const want = backward ? 255 : depth;
    for (let i = 0; i < size; i++) {
      if (table[i] !== want) continue;
      const x = (i / nB) | 0;
      const ra = x * N_MOVES;
      const rb = (i - x * nB) * N_MOVES;
      for (let k = 0; k < nm; k++) {
        const m = moves[k];
        const j = moveA[ra + m] * nB + moveB[rb + m];
        if (backward) {
          if (table[j] === depth) { table[i] = depth + 1; added++; break; }
        } else if (table[j] === 255) {
          table[j] = depth + 1;
          added++;
        }
      }
    }
    if (added === 0) break;
    filled += added;
    depth++;
  }
  return table;
}

/** Построить таблицы (синхронно, повторный вызов ничего не делает). */
export function initFast() {
  if (READY) return;
  const t0 = now();
  buildMoveCubes();
  buildMoveTables();
  PRUNE_TWIST_SLICE = buildPrune(N_TWIST, N_SLICE, TWIST_MOVE, SLICE_MOVE, ALL_MOVES);
  PRUNE_FLIP_SLICE = buildPrune(N_FLIP, N_SLICE, FLIP_MOVE, SLICE_MOVE, ALL_MOVES);
  PRUNE_CORNER_SLICE = buildPrune(N_PERM8, N_SLICE_PERM, CORNER_MOVE, SLICE_SORTED_MOVE, PHASE2_MOVES);
  PRUNE_EDGE_SLICE = buildPrune(N_PERM8, N_SLICE_PERM, UD_EDGE_MOVE, SLICE_SORTED_MOVE, PHASE2_MOVES);
  READY = true;
  INIT_MS = now() - t0;
}

/** Таблицы уже построены? */
export function isFastReady() {
  return READY;
}

// ───────────────────────── поиск ─────────────────────────
//
// Сначала ищем любое решение не длиннее limitTotal (обычно за миллисекунды). Пока время
// есть, продолжаем тот же перебор с limitTotal = длина − 1 — так для почти собранного
// кубика получается самое короткое решение («R» → «R'», а не 8 ходов). Если первое
// решение не нашлось к сроку, limitTotal постепенно растёт до 30, а фаза 2 перестаёт
// ограничиваться: для правильного кубика решение находится всегда.

const sol = new Int8Array(64); // ходы текущего варианта: фаза 1, затем фаза 2
let limitTotal = 22; // сколько ходов разрешено всего
let phase2Cap = 12; // фазу 2 длиннее не ищем (кроме запасного режима)
let deadline = Infinity; // срок поиска первого решения (потом limitTotal растёт)
let bumpMs = 250;
let improveMs = 100;
let hardDeadline = Infinity; // общий срок (timeoutMs) — улучшать решение только до него
let improveDeadline = Infinity;
let stop = false;
let best = null;
let nodes = 0;
let phase1Len = 0;
let startCorner = 0;
let startSliceSorted = 0;
const startEp = new Int8Array(12);
const epA = new Int8Array(12);
const epB = new Int8Array(12);

// Короткая фаза 2 обычно находится быстрее, если перебрать больше решений фазы 1.
const BASE_PHASE2_CAP = 12;
function capFor(limit) {
  if (limit >= FAST_MAX_LENGTH) return 18;
  return Math.min(18, BASE_PHASE2_CAP + Math.max(0, limit - 22));
}

function checkTime() {
  const t = now();
  if (best) {
    if (t > improveDeadline) stop = true;
    return;
  }
  if (t <= deadline) return;
  if (limitTotal < FAST_MAX_LENGTH) {
    limitTotal++;
    phase2Cap = capFor(limitTotal);
    deadline = t + bumpMs;
  } else {
    phase2Cap = 18;
    deadline = Infinity;
  }
}

function record(len) {
  best = Array.from(sol.subarray(0, len), (m) => FAST_MOVES[m]);
  limitTotal = len - 1;
  // Короче при этой длине фазы 1 уже не будет: все меньшие длины фазы 1 перебраны.
  if (limitTotal < phase1Len) stop = true;
  const t = now();
  if (improveDeadline === Infinity) improveDeadline = Math.min(t + improveMs, hardDeadline);
  if (t >= improveDeadline) stop = true;
}

function phase2(cp, ud, sp, depth, togo) {
  if (togo === 0) return true;
  const lf = depth === 0 ? 6 : (sol[depth - 1] / 3) | 0;
  const list = NEXT2[lf];
  for (let k = 0; k < list.length; k++) {
    const m = list[k];
    const c2 = CORNER_MOVE[cp * N_MOVES + m];
    const s2 = SLICE_SORTED_MOVE[sp * N_MOVES + m];
    if (PRUNE_CORNER_SLICE[c2 * 24 + s2] >= togo) continue;
    const u2 = UD_EDGE_MOVE[ud * N_MOVES + m];
    if (PRUNE_EDGE_SLICE[u2 * 24 + s2] >= togo) continue;
    sol[depth] = m;
    if (phase2(c2, u2, s2, depth + 1, togo - 1)) return true;
  }
  if ((++nodes & 1023) === 0) checkTime();
  return stop;
}

/**
 * Фаза 1 закончилась (кубик в G1): ищем самую короткую фазу 2 в пределах оставшихся
 * ходов. Возвращает true, если поиск пора остановить.
 */
function endPhase1(d1) {
  if (d1 > 0 && IS_PHASE2[sol[d1 - 1]]) return false; // такое решение уже было короче
  // Без ходов фазы 1 (кубик уже в G1) — единственный вариант, ищем фазу 2 без ограничения.
  const limit = d1 === 0 ? limitTotal : Math.min(limitTotal - d1, phase2Cap);
  if (limit < 0) return false;
  let cp = startCorner;
  let ss = startSliceSorted;
  for (let i = 0; i < d1; i++) {
    const m = sol[i];
    cp = CORNER_MOVE[cp * N_MOVES + m];
    ss = SLICE_SORTED_MOVE[ss * N_MOVES + m];
  }
  const hc = PRUNE_CORNER_SLICE[cp * 24 + ss];
  if (hc > limit) return false;
  let src = startEp;
  let dst = epA;
  for (let i = 0; i < d1; i++) {
    const base = sol[i] * 12;
    for (let j = 0; j < 12; j++) dst[j] = src[MOVE_EP[base + j]];
    src = dst;
    dst = dst === epA ? epB : epA;
  }
  const ud = rankPerm(src, 8);
  const he = PRUNE_EDGE_SLICE[ud * 24 + ss];
  if (he > limit) return false;
  phase1Len = d1;
  for (let togo = hc > he ? hc : he; togo <= limit; togo++) {
    const found = phase2(cp, ud, ss, d1, togo);
    if (stop) return true;
    if (found) {
      record(d1 + togo);
      return stop;
    }
  }
  return false;
}

function phase1(tw, fl, sl, depth, togo, h) {
  if (togo === 0) return h === 0 && endPhase1(depth);
  const lf = depth === 0 ? 6 : (sol[depth - 1] / 3) | 0;
  const list = NEXT1[lf];
  // Уже в G1 и осталось меньше 5 ходов: ходы фазы 2 здесь ничего не дадут.
  const skipPhase2 = h === 0 && togo < 5;
  for (let k = 0; k < list.length; k++) {
    const m = list[k];
    if (skipPhase2 && IS_PHASE2[m]) continue;
    const s2 = SLICE_MOVE[sl * N_MOVES + m];
    const t2 = TWIST_MOVE[tw * N_MOVES + m];
    const h1 = PRUNE_TWIST_SLICE[t2 * N_SLICE + s2];
    if (h1 >= togo) continue;
    const f2 = FLIP_MOVE[fl * N_MOVES + m];
    const h2 = PRUNE_FLIP_SLICE[f2 * N_SLICE + s2];
    if (h2 >= togo) continue;
    sol[depth] = m;
    if (phase1(t2, f2, s2, depth + 1, togo - 1, h1 > h2 ? h1 : h2)) return true;
  }
  if ((++nodes & 1023) === 0) checkTime();
  return stop;
}

function search(cube, maxLength, timeoutMs, improve) {
  const tw = encodeTwist(cube.co);
  const fl = encodeFlip(cube.eo);
  startSliceSorted = encodeSliceSorted(cube.ep);
  const sl = (startSliceSorted / 24) | 0;
  startCorner = rankPerm(cube.cp, 8);
  for (let i = 0; i < 12; i++) startEp[i] = cube.ep[i];
  const h0 = Math.max(PRUNE_TWIST_SLICE[tw * N_SLICE + sl], PRUNE_FLIP_SLICE[fl * N_SLICE + sl]);

  const t0 = now();
  limitTotal = maxLength;
  phase2Cap = capFor(limitTotal);
  deadline = t0 + timeoutMs;
  hardDeadline = t0 + timeoutMs;
  improveDeadline = Infinity;
  improveMs = improve;
  bumpMs = Math.max(10, Math.min(250, timeoutMs / 16));
  nodes = 0;
  stop = false;
  best = null;
  for (;;) {
    // Полный проход: 30 ходов и фаза 2 без ограничения с самого начала. Первое же решение
    // фазы 1 (≤ 12 ходов) даёт фазу 2 не длиннее 18 — решение найдётся обязательно.
    const fullPass = limitTotal >= FAST_MAX_LENGTH && phase2Cap >= 18;
    for (let d1 = h0; d1 <= limitTotal && !stop; d1++) phase1(tw, fl, sl, 0, d1, h0);
    if (best) return best;
    if (fullPass) return null; // для правильного кубика сюда не попасть
    // Всё в пределах limitTotal перебрано, а решения нет — разрешаем длиннее.
    stop = false;
    limitTotal = Math.min(FAST_MAX_LENGTH, limitTotal + 1);
    phase2Cap = capFor(limitTotal);
  }
}

let lastStats = null;

/**
 * Короткое решение (двухфазный алгоритм).
 * state — 54 цвета (как в model.js), кубик можно держать как угодно.
 * Возвращает массив поворотов граней («R», «U'», «F2») без поворотов всего кубика.
 * Сначала ищет решение не длиннее maxLength (1…30; NaN, ∞, 0 и меньше — как 22); если за
 * timeoutMs не нашлось — разрешает решения длиннее (до 30 ходов), так что для правильного
 * кубика ответ есть всегда. Найдя решение, ещё до improveMs (по умолчанию 100 мс, но не
 * дольше timeoutMs) ищет решение короче; почти собранный кубик получает самое короткое.
 * Ошибка ввода — Error с понятным русским текстом и полем code (коды как в validate.js:
 * format, centers, count, piece-impossible, piece-duplicate, piece-mirror, twist, flip,
 * parity). Сбой самого решателя — Error с русским текстом без code.
 */
export function solveFast(state, options = {}) {
  const opts = options || {};
  let maxLength = Number(opts.maxLength ?? 22);
  // Бессмысленное значение (NaN, ∞, 0 и меньше) — как не заданное: иначе решатель
  // секундами искал бы решение из 1 хода.
  if (!Number.isFinite(maxLength) || maxLength < 1) maxLength = 22;
  maxLength = Math.max(1, Math.min(FAST_MAX_LENGTH, Math.floor(maxLength)));
  let timeoutMs = Number(opts.timeoutMs ?? 4000);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) timeoutMs = 4000;
  let improve = Number(opts.improveMs ?? DEFAULT_IMPROVE_MS);
  if (!Number.isFinite(improve) || improve < 0) improve = DEFAULT_IMPROVE_MS;

  const { facelets, cube } = parseState(state);
  if (facelets === SOLVED_FACELETS) {
    lastStats = { ms: 0, length: 0, nodes: 0 };
    return [];
  }
  let t0 = 0;
  let moves = null;
  try {
    initFast();
    t0 = now();
    moves = search(cube, maxLength, timeoutMs, improve);
  } catch (err) {
    // Сбой внутри решателя (не ошибка ввода): человеку — понятный текст, причина — в cause.
    throw new Error(SOLVE_ERROR, { cause: err });
  }
  if (!moves || !isSolved(applyMoves(facelets, moves))) throw new Error(SOLVE_ERROR);
  lastStats = { ms: now() - t0, length: moves.length, nodes };
  return moves;
}

/** Сведения о последнем решении и о построении таблиц (для проверок и отладки). */
export function fastSolverStats() {
  return { ready: READY, initMs: INIT_MS, last: lastStats };
}

/** Внутренности для тестов (не использовать в интерфейсе). */
export const _internals = {
  SOLVED_FACELETS,
  parseState,
  faceletsToCubie,
  cubieToFacelets,
  multiply,
  encodeTwist,
  decodeTwist,
  encodeFlip,
  decodeFlip,
  encodeSliceSorted,
  rankPerm,
  unrankPerm,
  moveCube(m) {
    initFast();
    return {
      cp: Array.from(MOVE_CP.subarray(m * 8, m * 8 + 8)),
      co: Array.from(MOVE_CO.subarray(m * 8, m * 8 + 8)),
      ep: Array.from(MOVE_EP.subarray(m * 12, m * 12 + 12)),
      eo: Array.from(MOVE_EO.subarray(m * 12, m * 12 + 12)),
    };
  },
  tables() {
    initFast();
    return {
      TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, SLICE_SORTED_MOVE, CORNER_MOVE, UD_EDGE_MOVE,
      PRUNE_TWIST_SLICE, PRUNE_FLIP_SLICE, PRUNE_CORNER_SLICE, PRUNE_EDGE_SLICE,
    };
  },
};
