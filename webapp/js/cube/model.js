// Модель кубика 3×3: 54 наклейки, ходы и повороты.
//
// Состояние — строка из 54 букв цветов: w (белый), y (жёлтый), r (красный),
// o (оранжевый), g (зелёный), b (синий). Порядок наклеек — как в facelet-нотации
// Коцембы: U(0–8), R(9–17), F(18–26), D(27–35), L(36–44), B(45–53).
// Внутри грани — по строкам слева направо, если смотреть прямо на грань:
//   U — сверху, задняя сторона вверху картинки;   D — снизу, передняя вверху;
//   F, R, B, L — сбоку, верх (U) вверху картинки.
//
// Пространство: x — вправо, y — вверх, z — к зрителю (на переднюю грань).
// Модуль не зависит от DOM и работает и в браузере, и в Node.

export const FACES = ['U', 'R', 'F', 'D', 'L', 'B'];
export const COLORS = ['w', 'y', 'r', 'o', 'g', 'b'];

/** Стандартная схема: белый сверху, зелёный спереди. */
export const SOLVED = 'wwwwwwwww' + 'rrrrrrrrr' + 'ggggggggg' + 'yyyyyyyyy' + 'ooooooooo' + 'bbbbbbbbb';

/** Индексы центров граней по порядку FACES. */
export const CENTERS = { U: 4, R: 13, F: 22, D: 31, L: 40, B: 49 };

export const OPPOSITE_FACE = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };

/** Индекс наклейки по грани и позиции в ней. */
export function idx(face, row, col) {
  return FACES.indexOf(face) * 9 + row * 3 + col;
}

// Углы и рёбра — как в коде Коцембы: первая наклейка лежит на U или D,
// остальные идут по часовой стрелке, если смотреть на угол снаружи.
export const CORNER_NAMES = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
export const CORNERS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
export const EDGE_NAMES = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
export const EDGES = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];

const FACE_NORMAL = {
  U: [0, 1, 0], D: [0, -1, 0], R: [1, 0, 0], L: [-1, 0, 0], F: [0, 0, 1], B: [0, 0, -1],
};

// Координаты кубика (−1…1) для наклейки (row, col) на грани.
function cubieOf(face, row, col) {
  switch (face) {
    case 'U': return [col - 1, 1, row - 1];
    case 'D': return [col - 1, -1, 1 - row];
    case 'F': return [col - 1, 1 - row, 1];
    case 'B': return [1 - col, 1 - row, -1];
    case 'R': return [1, 1 - row, 1 - col];
    case 'L': return [-1, 1 - row, col - 1];
    default: throw new Error('unknown face ' + face);
  }
}

/**
 * Геометрия каждой наклейки: {i, face, row, col, cubie:[x,y,z], normal:[nx,ny,nz]}.
 * Нужна рендеру и для вычисления ходов.
 */
export const FACELETS = [];
for (const face of FACES) {
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      FACELETS.push({
        i: FACELETS.length, face, row, col,
        cubie: cubieOf(face, row, col),
        normal: FACE_NORMAL[face].slice(),
      });
    }
  }
}

const KEY_TO_INDEX = new Map();
for (const f of FACELETS) {
  const p = f.cubie.map((c, k) => 2 * c + f.normal[k]);
  KEY_TO_INDEX.set(p.join(','), f.i);
}

// Поворот вектора на 90° против часовой стрелки, если смотреть с конца оси
// (правило правой руки), quarter раз.
function rotate(v, axis, quarter) {
  let [x, y, z] = v;
  const n = ((quarter % 4) + 4) % 4;
  for (let k = 0; k < n; k++) {
    if (axis === 'x') [y, z] = [-z, y];
    else if (axis === 'y') [x, z] = [z, -x];
    else [x, y] = [-y, x];
  }
  return [x, y, z];
}

const AXIS_INDEX = { x: 0, y: 1, z: 2 };

// Описание базовых ходов: ось, слои и направление четверти оборота
// (+1 — против часовой с конца оси, −1 — по часовой).
const BASE = {
  U: { axis: 'y', layers: [1], dir: -1 },
  D: { axis: 'y', layers: [-1], dir: 1 },
  E: { axis: 'y', layers: [0], dir: 1 },
  y: { axis: 'y', layers: [-1, 0, 1], dir: -1 },
  u: { axis: 'y', layers: [0, 1], dir: -1 },
  d: { axis: 'y', layers: [-1, 0], dir: 1 },
  R: { axis: 'x', layers: [1], dir: -1 },
  L: { axis: 'x', layers: [-1], dir: 1 },
  M: { axis: 'x', layers: [0], dir: 1 },
  x: { axis: 'x', layers: [-1, 0, 1], dir: -1 },
  r: { axis: 'x', layers: [0, 1], dir: -1 },
  l: { axis: 'x', layers: [-1, 0], dir: 1 },
  F: { axis: 'z', layers: [1], dir: -1 },
  B: { axis: 'z', layers: [-1], dir: 1 },
  S: { axis: 'z', layers: [0], dir: -1 },
  z: { axis: 'z', layers: [-1, 0, 1], dir: -1 },
  f: { axis: 'z', layers: [0, 1], dir: -1 },
  b: { axis: 'z', layers: [-1, 0], dir: 1 },
};

export const BASE_MOVES = Object.keys(BASE);
export const FACE_MOVES = ['U', 'R', 'F', 'D', 'L', 'B'];
export const ROTATIONS = ['x', 'y', 'z'];

/** Все 18 поворотов граней в полуоборотной метрике. */
export const ALL_FACE_TURNS = FACE_MOVES.flatMap((f) => [f, f + "'", f + '2']);

function amountOf(suffix) {
  if (suffix === '') return 1;
  if (suffix === "'") return -1;
  if (suffix === '2') return 2;
  throw new Error('bad suffix ' + suffix);
}

/** Разбор нормализованного хода «R», «R'», «R2» → {base, suffix, amount}. */
export function splitMove(move) {
  const base = move[0];
  const suffix = move.slice(1);
  if (!BASE[base]) throw new Error('Неизвестный ход: ' + move);
  return { base, suffix, amount: amountOf(suffix) };
}

/**
 * Данные для анимации хода: ось, слои (координаты −1/0/1 по оси) и число
 * четвертей против часовой стрелки с конца оси (правая система, y вверх).
 */
export function moveInfo(move) {
  const { base, amount } = splitMove(move);
  const b = BASE[base];
  let quarterTurns = b.dir * amount;
  if (amount === 2) quarterTurns = 2 * b.dir;
  return { base, axis: b.axis, layers: b.layers.slice(), quarterTurns, amount };
}

const PERM_CACHE = new Map();

function computePerm(base, quarterTurns) {
  const { axis, layers } = BASE[base];
  const ai = AXIS_INDEX[axis];
  const perm = new Array(54);
  for (const f of FACELETS) {
    if (!layers.includes(f.cubie[ai])) {
      perm[f.i] = f.i;
      continue;
    }
  }
  for (const f of FACELETS) {
    if (!layers.includes(f.cubie[ai])) continue;
    const c = rotate(f.cubie, axis, quarterTurns);
    const n = rotate(f.normal, axis, quarterTurns);
    const key = c.map((v, k) => 2 * v + n[k]).join(',');
    const target = KEY_TO_INDEX.get(key);
    // Наклейка f переезжает на место target: new[target] = old[f.i].
    perm[target] = f.i;
  }
  return perm;
}

/** Перестановка «откуда брать»: new[i] = old[perm[i]]. */
export function getPerm(move) {
  let p = PERM_CACHE.get(move);
  if (!p) {
    const info = moveInfo(move);
    p = computePerm(info.base, info.quarterTurns);
    PERM_CACHE.set(move, p);
  }
  return p;
}

/** Применить один ход к состоянию-строке. */
export function applyMove(state, move) {
  const p = getPerm(move);
  let out = '';
  for (let i = 0; i < 54; i++) out += state[p[i]];
  return out;
}

/** Применить последовательность (массив или строку нотации). */
export function applyMoves(state, moves) {
  const list = typeof moves === 'string' ? parseMoves(moves) : moves;
  let s = state;
  for (const m of list) s = applyMove(s, m);
  return s;
}

const TOKEN_RE = /([URFDLBMESxyzurfdlb])(w?)(2'|2’|2|'|’|i)?/g;

/**
 * Разбор нотации в массив нормализованных ходов.
 * Понимает «R U R' U'», «RUR'U'», «Rw» (= r), «R2'» (= R2), «Ri» (= R'), «’».
 * Бросает ошибку с понятным текстом при посторонних символах.
 */
export function parseMoves(text) {
  if (Array.isArray(text)) return text.map(normalizeMove);
  const src = String(text || '').replace(/[()\[\],.;]/g, ' ');
  const out = [];
  TOKEN_RE.lastIndex = 0;
  let m;
  let last = 0;
  while ((m = TOKEN_RE.exec(src))) {
    const gap = src.slice(last, m.index);
    if (gap.trim() !== '') throw new Error('Не понял запись хода: «' + gap.trim() + '»');
    last = TOKEN_RE.lastIndex;
    let base = m[1];
    if (m[2] === 'w') {
      if (!'URFDLB'.includes(base)) throw new Error('Не понял запись хода: «' + m[0] + '»');
      base = base.toLowerCase();
    }
    let suffix = m[3] || '';
    if (suffix.startsWith('2')) suffix = '2';
    else if (suffix === '’' || suffix === 'i') suffix = "'";
    out.push(base + suffix);
  }
  const tail = src.slice(last);
  if (tail.trim() !== '') throw new Error('Не понял запись хода: «' + tail.trim() + '»');
  return out;
}

/** Привести одиночный ход к форме «R», «R'», «R2». */
export function normalizeMove(move) {
  const parsed = parseMoves(String(move));
  if (parsed.length !== 1) throw new Error('Ожидался один ход: ' + move);
  return parsed[0];
}

/** Обратный ход. */
export function invertMove(move) {
  const { base, suffix } = splitMove(move);
  if (suffix === '') return base + "'";
  if (suffix === "'") return base;
  return move;
}

/** Обратная последовательность. */
export function invertMoves(moves) {
  const list = typeof moves === 'string' ? parseMoves(moves) : moves;
  return list.slice().reverse().map(invertMove);
}

/** Склеить подряд идущие ходы одной и той же грани: R R → R2, R R' → ничего. */
export function simplifyMoves(moves) {
  const list = typeof moves === 'string' ? parseMoves(moves) : moves;
  const out = [];
  for (const m of list) {
    const { base, amount } = splitMove(m);
    const prev = out[out.length - 1];
    if (prev && prev[0] === base) {
      const total = (((splitMove(prev).amount + amount) % 4) + 4) % 4;
      out.pop();
      if (total === 1) out.push(base);
      else if (total === 2) out.push(base + '2');
      else if (total === 3) out.push(base + "'");
    } else {
      out.push(m);
    }
  }
  return out;
}

export function isRotation(move) {
  return ROTATIONS.includes(move[0]);
}

/** Число ходов без учёта поворотов всего кубика. */
export function countMoves(moves) {
  const list = typeof moves === 'string' ? parseMoves(moves) : moves;
  return list.filter((m) => !isRotation(m)).length;
}

export function movesToString(moves) {
  return (typeof moves === 'string' ? parseMoves(moves) : moves).join(' ');
}

/** Цвета центров: {U:'w', R:'r', ...}. */
export function centerColors(state) {
  const out = {};
  for (const f of FACES) out[f] = state[CENTERS[f]];
  return out;
}

/** Какой грани соответствует цвет (по центрам): {w:'U', ...}. */
export function colorToFace(state) {
  const out = {};
  for (const f of FACES) out[state[CENTERS[f]]] = f;
  return out;
}

/** Строка в буквах граней URFDLB (как ждут классические решатели). */
export function toFaceletString(state) {
  const map = colorToFace(state);
  let out = '';
  for (let i = 0; i < 54; i++) {
    const f = map[state[i]];
    if (!f) throw new Error('Цвет без центра: ' + state[i]);
    out += f;
  }
  return out;
}

/** Обратное преобразование: буквы граней → цвета по заданной раскраске центров. */
export function fromFaceletString(facelets, centers = centerColors(SOLVED)) {
  let out = '';
  for (let i = 0; i < 54; i++) out += centers[facelets[i]];
  return out;
}

/** Каждая грань одного цвета (в любой ориентации кубика). */
export function isSolved(state) {
  for (let f = 0; f < 6; f++) {
    const c = state[f * 9 + 4];
    for (let k = 0; k < 9; k++) if (state[f * 9 + k] !== c) return false;
  }
  return true;
}

/** Цвета угла в позиции slot (0…7) в порядке CORNERS[slot]. */
export function cornerColors(state, slot) {
  return CORNERS[slot].map((i) => state[i]);
}

/** Цвета ребра в позиции slot (0…11) в порядке EDGES[slot]. */
export function edgeColors(state, slot) {
  return EDGES[slot].map((i) => state[i]);
}

/** Детерминированный генератор случайных чисел (для тестов и повторяемых тренировок). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AXIS_OF_FACE = { U: 'y', D: 'y', R: 'x', L: 'x', F: 'z', B: 'z' };

/**
 * Случайная скрамбл-последовательность из поворотов граней.
 * Без двух ходов одной грани подряд и без «R L R» на одной оси.
 */
export function randomScramble(length = 20, rng = Math.random) {
  const out = [];
  const suffixes = ['', "'", '2'];
  while (out.length < length) {
    const face = FACE_MOVES[Math.floor(rng() * 6)];
    const prev = out[out.length - 1];
    const prev2 = out[out.length - 2];
    if (prev && prev[0] === face) continue;
    if (prev && prev2 && AXIS_OF_FACE[prev[0]] === AXIS_OF_FACE[face] && AXIS_OF_FACE[prev2[0]] === AXIS_OF_FACE[face]) continue;
    out.push(face + suffixes[Math.floor(rng() * 3)]);
  }
  return out;
}

/** Случайное (достижимое) состояние: SOLVED + длинный скрамбл. */
export function randomState(rng = Math.random, length = 30) {
  return applyMoves(SOLVED, randomScramble(length, rng));
}

/** Проверка формата: 54 символа из COLORS. Не проверяет собираемость (см. validate.js). */
export function isWellFormed(state) {
  return typeof state === 'string' && state.length === 54 && [...state].every((c) => COLORS.includes(c));
}
