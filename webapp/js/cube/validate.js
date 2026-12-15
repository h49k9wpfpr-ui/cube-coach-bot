// Проверка кубика, который ввёл пользователь (вручную или камерой).
//
// validateState(state) → { ok, errors: [{ code, message, facelets }] }
//   code     — format | centers | count | piece-impossible | piece-duplicate |
//              piece-mirror | twist | flip | parity | face-rotated | face-mirrored
//   message  — понятный новичку русский текст с советом, что проверить
//   facelets — индексы наклеек, которые стоит подсветить (может быть пустым)
//   face-rotated / face-mirrored — одна грань введена повёрнутой или зеркально (частая
//   ошибка ручного ввода и съёмки): если поворот или отражение рисунка одной грани делает
//   кубик верным, возвращается только эта ошибка с подсветкой всей грани вместо россыпи
//   ошибок деталей вокруг неё (поворот — и тогда, когда сошёлся бы и обмен двух наклеек,
//   и тогда, когда грань дала лишь ошибку чётности). Если верным его делает отражение всех
//   граней сразу — одна ошибка piece-mirror без подсветки.
// identifyPieces(state) → { corners: [{slot, piece, twist}], edges: [{slot, piece, flip}] }
// colorCounts(state) → {w, y, r, o, g, b}
//
// Цветовая схема берётся из шести центров, поэтому подходят кубики с любой раскраской
// и в любом положении (повороты x/y/z). Деталь опознаётся относительно центров:
// цвет → грань, чей центр этого цвета, затем сравнение со списками CORNERS/EDGES.
// Ориентация — как в модели Коцембы: twist угла — какая из трёх его наклеек
// (по порядку CORNERS[slot]) несёт цвет верха/низа; flip ребра — 0, если цвета стоят
// в том же порядке, что и на «родном» месте детали (EDGES[piece]), иначе 1.
// Модуль не трогает DOM и никогда не бросает исключения на плохом вводе.

import {
  FACES, COLORS, CENTERS, OPPOSITE_FACE, CORNERS, EDGES, colorToFace, isWellFormed,
} from './model.js';
import { COLOR_INFO, pieceName, compoundColorName } from './colors.js';

export const ERROR_CODES = [
  'format', 'centers', 'count', 'piece-impossible', 'piece-duplicate', 'piece-mirror',
  'twist', 'flip', 'parity', 'face-rotated', 'face-mirrored',
];

const CENTER_INDICES = FACES.map((f) => CENTERS[f]);
const faceOfIndex = (i) => FACES[Math.floor(i / 9)];
const CORNER_HOME = CORNERS.map((list) => list.map(faceOfIndex));
const EDGE_HOME = EDGES.map((list) => list.map(faceOfIndex));
const isUD = (f) => f === 'U' || f === 'D';

// Сколько углов «зеркальны» одновременно, чтобы считать, что весь ввод зеркальный.
const MASS_MIRROR = 3;

// ───────────────────────── Русские слова ─────────────────────────

const FACE_GEN = { U: 'верхней', D: 'нижней', F: 'передней', B: 'задней', R: 'правой', L: 'левой' };
const FACE_NOM = { U: 'верхняя', D: 'нижняя', F: 'передняя', B: 'задняя', R: 'правая', L: 'левая' };
// Какая сторона кубика вверху рисунка грани (как в модели: U — задняя, D — передняя,
// боковые — верх).
const PICTURE_TOP = { U: 'B', D: 'F', F: 'U', B: 'U', R: 'U', L: 'U' };
const ROW_WORDS = ['в верхнем ряду', 'в среднем ряду', 'в нижнем ряду'];
const COL_WORDS = ['слева', 'посередине', 'справа'];

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** «белых», «синих» — родительный падеж мн. ч. */
const genPlural = (c) => COLOR_INFO[c].m.replace(/ый$/, 'ых').replace(/ий$/, 'их');
/** «белые», «синие» — именительный падеж мн. ч. */
const nomPlural = (c) => COLOR_INFO[c].m.replace(/ый$/, 'ые').replace(/ий$/, 'ие');
/** «белым», «синим» — творительный падеж ед. ч. м. р. */
const instr = (c) => COLOR_INFO[c].m.replace(/ый$/, 'ым').replace(/ий$/, 'им');

/** «на правой грани, в верхнем ряду справа» — где наклейка на развёртке. */
function placeWords(i) {
  const face = FACES[Math.floor(i / 9)];
  const k = i % 9;
  return `на ${FACE_GEN[face]} грани, ${ROW_WORDS[Math.floor(k / 3)]} ${COL_WORDS[k % 3]}`;
}

/** plural(5, ['клетка', 'клетки', 'клеток']) → 'клеток'. */
function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** «на одну», «на две», …, «на 5». */
function byHowMany(n) {
  return { 1: 'на одну', 2: 'на две', 3: 'на три', 4: 'на четыре' }[n] || `на ${n}`;
}

function times(n) {
  if (n === 2) return 'дважды';
  if (n === 3) return 'трижды';
  return `${n} ${plural(n, ['раз', 'раза', 'раз'])}`;
}

/** «A», «A и B», «A, B и C». */
function joinAnd(list) {
  if (list.length <= 1) return list.join('');
  return list.slice(0, -1).join(', ') + ' и ' + list[list.length - 1];
}

const KIND = {
  corner: { on: 'На подсвеченном углу', gen: 'угла', self: 'этот угол' },
  edge: { on: 'На подсвеченном ребре', gen: 'ребра', self: 'это ребро' },
};

// ───────────────────────── Подсчёт цветов ─────────────────────────

/** Сколько наклеек каждого цвета; посторонние символы не считаются. Не бросает. */
export function colorCounts(state) {
  const out = { w: 0, y: 0, r: 0, o: 0, g: 0, b: 0 };
  if (typeof state !== 'string') return out;
  for (let i = 0; i < state.length; i++) {
    const c = state[i];
    if (COLORS.includes(c)) out[c] += 1;
  }
  return out;
}

// ───────────────────────── Опознание деталей ─────────────────────────

// Что не так с набором цветов детали ещё до сравнения с образцами.
function pieceProblem(colors, faces) {
  for (let i = 0; i < colors.length; i++) {
    for (let j = i + 1; j < colors.length; j++) {
      if (colors[i] === colors[j]) {
        return { type: 'same', color: colors[i], count: colors.filter((c) => c === colors[i]).length };
      }
    }
  }
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      if (OPPOSITE_FACE[faces[i]] === faces[j]) return { type: 'opposite', colors: [colors[i], colors[j]] };
    }
  }
  return null;
}

function analyzeCorner(state, map, slot) {
  const facelets = CORNERS[slot];
  const colors = facelets.map((i) => state[i]);
  const faces = colors.map((c) => map[c]);
  const base = { slot, facelets, colors, faces };
  if (faces.some((f) => !f)) return { ...base, kind: 'unknown' };
  const problem = pieceProblem(colors, faces);
  if (problem) return { ...base, kind: 'impossible', problem };
  // Набор цветов возможен: по одному цвету с каждой оси, значит ровно один — верх/низ.
  const ori = faces.findIndex(isUD);
  const head = faces[ori];
  const a = faces[(ori + 1) % 3];
  const b = faces[(ori + 2) % 3];
  for (let j = 0; j < 8; j++) {
    const h = CORNER_HOME[j];
    if (h[0] !== head) continue;
    if (h[1] === a && h[2] === b) return { ...base, kind: 'ok', piece: j, twist: ori };
    if (h[1] === b && h[2] === a) return { ...base, kind: 'mirror', piece: j, twist: -1 };
  }
  return { ...base, kind: 'unknown' }; // недостижимо при корректных центрах
}

function analyzeEdge(state, map, slot) {
  const facelets = EDGES[slot];
  const colors = facelets.map((i) => state[i]);
  const faces = colors.map((c) => map[c]);
  const base = { slot, facelets, colors, faces };
  if (faces.some((f) => !f)) return { ...base, kind: 'unknown' };
  const problem = pieceProblem(colors, faces);
  if (problem) return { ...base, kind: 'impossible', problem };
  for (let j = 0; j < 12; j++) {
    const h = EDGE_HOME[j];
    if (h[0] === faces[0] && h[1] === faces[1]) return { ...base, kind: 'ok', piece: j, flip: 0 };
    if (h[0] === faces[1] && h[1] === faces[0]) return { ...base, kind: 'ok', piece: j, flip: 1 };
  }
  return { ...base, kind: 'unknown' }; // недостижимо: два разных не противоположных цвета — всегда ребро
}

function centersDistinct(state) {
  return new Set(CENTER_INDICES.map((i) => state[i])).size === 6;
}

function analyzePieces(state) {
  const map = colorToFace(state);
  return {
    map,
    corners: CORNERS.map((_, slot) => analyzeCorner(state, map, slot)),
    edges: EDGES.map((_, slot) => analyzeEdge(state, map, slot)),
  };
}

/**
 * Собирается ли кубик (быстрая проверка без текстов). Ожидает строку из 54 известных
 * цветов с разными центрами; для подбора исправлений (грань, наклейка).
 */
function isSolvable(state) {
  const { corners, edges } = analyzePieces(state);
  if (!corners.every((p) => p.kind === 'ok') || !edges.every((p) => p.kind === 'ok')) return false;
  const cp = corners.map((p) => p.piece);
  const ep = edges.map((p) => p.piece);
  if (new Set(cp).size !== 8 || new Set(ep).size !== 12) return false;
  if (corners.reduce((s, p) => s + p.twist, 0) % 3 !== 0) return false;
  if (edges.reduce((s, p) => s + p.flip, 0) % 2 !== 0) return false;
  return permParity(cp) === permParity(ep);
}

// Как можно исправить рисунок грани 3×3 (центр остаётся на месте): new[r][c] = old[src(r, c)].
// Повороты — по часовой стрелке, если смотреть на рисунок; отражения — все четыре оси.
const PICTURE_FIXES = [
  { kind: 'rotate', quarter: 1, src: (r, c) => [2 - c, r] },
  { kind: 'rotate', quarter: 2, src: (r, c) => [2 - r, 2 - c] },
  { kind: 'rotate', quarter: 3, src: (r, c) => [c, 2 - r] },
  { kind: 'mirror', src: (r, c) => [r, 2 - c] },
  { kind: 'mirror', src: (r, c) => [2 - r, c] },
  { kind: 'mirror', src: (r, c) => [c, r] },
  { kind: 'mirror', src: (r, c) => [2 - c, 2 - r] },
].map((fix) => ({
  ...fix,
  perm: Array.from({ length: 9 }, (_, k) => {
    const [r, c] = fix.src(Math.floor(k / 3), k % 3);
    return r * 3 + c;
  }),
}));
const MIRROR_LEFT_RIGHT = PICTURE_FIXES[3];

function fixFacePicture(state, face, fix) {
  const base = FACES.indexOf(face) * 9;
  let grid = '';
  for (let k = 0; k < 9; k++) grid += state[base + fix.perm[k]];
  return state.slice(0, base) + grid + state.slice(base + 9);
}

function changedCount(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n += 1;
  return n;
}

// Если «исправление» грани меняет только две клетки, это обычный обмен двух наклеек
// (из-за похожих цветов на грани), а не повёрнутая грань: такой вариант пропускаем и ищем
// дальше (иначе его всё равно отбросила бы проверка fixedBySingleSwap).
const MIN_FACE_FIX_CHANGES = 3;

/**
 * Становится ли кубик верным, если поменять местами какие-нибудь две наклейки.
 * broken — наклейки невозможных и «зеркальных» деталей: обмен должен задеть каждую из них,
 * а задеть он может не больше двух деталей.
 */
function fixedBySingleSwap(state, broken) {
  if (broken.length > 2) return false;
  const touchesAll = (i, j) => broken.every((p) => p.includes(i) || p.includes(j));
  const a = [...state];
  for (let i = 0; i < 54; i++) {
    if (CENTER_INDICES.includes(i)) continue;
    for (let j = i + 1; j < 54; j++) {
      if (a[i] === a[j] || CENTER_INDICES.includes(j) || !touchesAll(i, j)) continue;
      [a[i], a[j]] = [a[j], a[i]];
      const ok = isSolvable(a.join(''));
      [a[i], a[j]] = [a[j], a[i]];
      if (ok) return true;
    }
  }
  return false;
}

// mustTouch — списки наклеек (невозможная или «зеркальная» деталь, группа одинаковых деталей).
// Исправление грани face не меняет детали без её наклеек, поэтому чинит кубик, только если
// каждый список задевает эту грань. Остальные грани не перебираем (ускорение, вывод тот же).
function findFaceFixCandidate(state, mustTouch) {
  const touched = FACES.filter((face) => mustTouch.every((list) => list.some((i) => faceOfIndex(i) === face)));
  for (const fix of PICTURE_FIXES) {
    for (const face of touched) {
      const fixed = fixFacePicture(state, face, fix);
      if (changedCount(fixed, state) >= MIN_FACE_FIX_CHANGES && isSolvable(fixed)) return { face, fix };
    }
  }
  const all = FACES.reduce((s, face) => fixFacePicture(s, face, MIRROR_LEFT_RIGHT), state);
  return changedCount(all, state) >= MIN_FACE_FIX_CHANGES && isSolvable(all)
    ? { face: null, fix: MIRROR_LEFT_RIGHT } : null;
}

/**
 * Ввод с ошибкой целой грани: {face, fix}, если поворот или отражение рисунка одной грани
 * делает кубик верным; {face: null, fix}, если все грани отражены (зеркальные снимки).
 *
 * Повёрнутую грань предлагаем всегда, даже если кубик сходится и после обмена двух наклеек.
 * Грань, введённая повёрнутой, — частая ошибка (верх, низ и задняя сторона), и примерно
 * в одном случае из ста её следы похожи на обмен двух наклеек; тогда ошибки деталей
 * подсвечивают только часть грани, и, исправив подсвеченное, человек получал верный на вид,
 * но чужой кубик. Настоящий обмен двух наклеек на повёрнутую грань почти никогда не похож.
 * С отражением наоборот: оно изредка совпадает с обменом двух наклеек, и это объяснение
 * проще — тогда null, и пользователь видит обычные ошибки деталей (иначе он перевводил бы
 * верную грань по кругу).
 */
function findFaceFix(state, broken, duplicateGroups) {
  const candidate = findFaceFixCandidate(state, [...broken, ...duplicateGroups]);
  if (!candidate) return null;
  if (candidate.face && candidate.fix.kind === 'rotate') return candidate;
  return fixedBySingleSwap(state, broken) ? null : candidate;
}

/**
 * Все детали настоящие, но «две детали поменялись местами» (чётность): изредка так выглядит
 * одна грань, введённая повёрнутой. → {face, fix}, если ровно один поворот рисунка ровно
 * одной грани делает кубик верным, иначе null (не угадываем). Поворот, меняющий всего две
 * клетки, не в счёт: это то же, что обмен двух наклеек, а их при чётности подходит много —
 * такой совет часто указал бы на верную грань. Тогда остаётся обычная ошибка чётности
 * (с подсказкой проверить, как держали кубик).
 */
function findRotatedFace(state) {
  let found = null;
  for (const fix of PICTURE_FIXES) {
    if (fix.kind !== 'rotate') continue;
    for (const face of FACES) {
      const fixed = fixFacePicture(state, face, fix);
      if (changedCount(fixed, state) < MIN_FACE_FIX_CHANGES || !isSolvable(fixed)) continue;
      if (found) return null;
      found = { face, fix };
    }
  }
  return found;
}

/**
 * Какая деталь стоит в каждой позиции и как повёрнута (как в модели Коцембы).
 * piece — номер «родной» позиции детали (индекс в CORNERS/EDGES), twist 0…2, flip 0…1.
 * Если деталь невозможна, «зеркальна» или вход испорчен — piece и twist/flip равны −1.
 * Не бросает исключений.
 */
export function identifyPieces(state) {
  const ok = isWellFormed(state) && centersDistinct(state);
  const pieces = ok ? analyzePieces(state) : null;
  return {
    corners: CORNERS.map((_, slot) => {
      const p = pieces && pieces.corners[slot];
      return p && p.kind === 'ok'
        ? { slot, piece: p.piece, twist: p.twist }
        : { slot, piece: -1, twist: -1 };
    }),
    edges: EDGES.map((_, slot) => {
      const p = pieces && pieces.edges[slot];
      return p && p.kind === 'ok'
        ? { slot, piece: p.piece, flip: p.flip }
        : { slot, piece: -1, flip: -1 };
    }),
  };
}

// ───────────────────────── Проверки ─────────────────────────

function error(code, message, facelets = []) {
  return { code, message, facelets: [...facelets].sort((a, b) => a - b) };
}

function checkFormat(state) {
  if (typeof state !== 'string' || state.length === 0) {
    return [error('format', 'Кубик ещё не введён. Закрасьте все 54 клетки — по 9 на каждой из 6 граней.')];
  }
  if (state.length !== 54) {
    const n = state.length;
    return [error('format',
      `Должно быть ровно 54 наклейки (6 граней по 9), а получено ${n}. Попробуйте ввести кубик заново.`)];
  }
  const bad = [];
  for (let i = 0; i < 54; i++) if (!COLORS.includes(state[i])) bad.push(i);
  if (bad.length) {
    const n = bad.length;
    return [error('format',
      `Осталось закрасить ${n} ${plural(n, ['клетку', 'клетки', 'клеток'])} — `
      + `${n === 1 ? 'она подсвечена' : 'они подсвечены'}. `
      + 'Для каждой клетки выберите один из шести цветов.', bad)];
  }
  return [];
}

function checkCenters(state) {
  const errors = [];
  const byColor = new Map();
  for (const f of FACES) {
    const c = state[CENTERS[f]];
    if (!byColor.has(c)) byColor.set(c, []);
    byColor.get(c).push(f);
  }
  const missing = COLORS.filter((c) => !byColor.has(c));
  for (const [c, faces] of byColor) {
    if (faces.length < 2) continue;
    const names = joinAnd(faces.map((f) => FACE_GEN[f]));
    const all = faces.length === 2 ? 'оба' : 'все';
    let text = `Центры ${names} граней одного цвета — ${all} ${nomPlural(c)}.`
      + ' У настоящего кубика все шесть центров разного цвета.';
    if (errors.length === 0 && missing.length) {
      text += ` Не хватает ${joinAnd(missing.map((m) => COLOR_INFO[m].gen))} `
        + `${missing.length === 1 ? 'центра' : 'центров'}.`;
    }
    text += ' Проверьте подсвеченные центры.';
    errors.push(error('centers', text, faces.map((f) => CENTERS[f])));
  }
  return errors;
}

// Одна клетка введена не тем цветом (лишнего цвета на одну больше, другого на одну меньше):
// какая именно — если замена ровно одной клетки делает кубик верным. Иначе −1.
function findWrongSticker(state, over, under) {
  let found = -1;
  for (let i = 0; i < 54; i++) {
    if (state[i] !== over || CENTER_INDICES.includes(i)) continue;
    if (!isSolvable(state.slice(0, i) + under + state.slice(i + 1))) continue;
    if (found !== -1) return -1;
    found = i;
  }
  return found;
}

function checkCounts(state, centersOk) {
  const counts = colorCounts(state);
  const errors = [];
  const over = COLORS.filter((c) => counts[c] > 9);
  const under = COLORS.filter((c) => counts[c] < 9);
  // Типичная ошибка ввода — одна клетка не того цвета: её можно найти точно.
  const wrong = centersOk && over.length === 1 && under.length === 1
    && counts[over[0]] === 10 && counts[under[0]] === 8
    ? findWrongSticker(state, over[0], under[0]) : -1;
  // Сначала лишние цвета (их наклейки подсвечиваются), потом недостающие.
  for (const c of [...over, ...under]) {
    const n = counts[c];
    const who = cap(genPlural(c));
    if (n > 9) {
      const facelets = [];
      for (let i = 0; i < 54; i++) if (state[i] === c) facelets.push(i);
      errors.push(error('count',
        `${who} наклеек ${n} — ${byHowMany(n - 9)} больше, чем нужно. Проверьте подсвеченные клетки.`,
        facelets));
      continue;
    }
    let text = n === 0 ? `${who} наклеек нет совсем, а нужно 9.`
      : n === 1 ? `${cap(COLOR_INFO[c].f)} наклейка всего одна — на 8 меньше, чем нужно.`
        : `${who} наклеек ${n} — ${byHowMany(9 - n)} меньше, чем нужно.`;
    if (over.length === 1) {
      text += ` Похоже, ${n === 0 ? 'везде' : 'где-то'} вместо ${COLOR_INFO[c].gen} выбран ${COLOR_INFO[over[0]].m}`
        + (wrong >= 0 ? `: скорее всего, ${placeWords(wrong)}.` : '.');
    } else if (n === 0) {
      text += ` Похоже, ${COLOR_INFO[c].m} цвет везде заменён другим.`;
    } else {
      text += ` Похоже, где-то вместо ${COLOR_INFO[c].gen} выбран другой цвет.`;
    }
    errors.push(error('count', text));
  }
  return errors;
}

/** Название детали по её «родному» месту в цветах этого кубика. */
function homeColors(state, kind, piece) {
  const home = kind === 'corner' ? CORNERS[piece] : EDGES[piece];
  return home.map((i) => state[CENTERS[faceOfIndex(i)]]);
}

function impossibleMessage(kind, problem) {
  const k = KIND[kind];
  if (problem.type === 'same') {
    const c = problem.color;
    const many = problem.count === 2 && kind === 'edge' ? `обе наклейки ${nomPlural(c)}`
      : `${problem.count === 3 ? 'три' : 'две'} ${nomPlural(c)} наклейки`;
    return `${k.on} ${many} — так не бывает: у каждой детали кубика все цвета разные. `
      + `Сверьте ${k.self} с кубиком.`;
  }
  const [a, b] = [...problem.colors].sort((x, y) => COLORS.indexOf(x) - COLORS.indexOf(y));
  const easyToMix = (a === 'w' && b === 'y') || (a === 'r' && b === 'o');
  let text = `${k.on} есть и ${COLOR_INFO[a].m}, и ${COLOR_INFO[b].m} цвет — так не бывает: `
    + 'это цвета противоположных сторон кубика, на одной детали они не встречаются. '
    + 'Скорее всего, один из них введён неверно.';
  if (easyToMix) text += ` ${cap(COLOR_INFO[a].m)} и ${COLOR_INFO[b].m} легко перепутать — посмотрите внимательнее.`;
  return text;
}

// Какие две наклейки «зеркального» угла, скорее всего, перепутаны: та пара, после обмена
// которой сумма поворотов углов делится на 3 (если остальные углы в порядке).
function mirrorSwapHint(corner, otherTwistSum) {
  const need = (3 - (otherTwistSum % 3)) % 3;
  for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    const faces = corner.faces.slice();
    [faces[p], faces[q]] = [faces[q], faces[p]];
    if (faces.findIndex(isUD) === need) return [corner.colors[p], corner.colors[q]];
  }
  return null;
}

function permParity(perm) {
  const seen = new Array(perm.length).fill(false);
  let parity = 0;
  for (let i = 0; i < perm.length; i++) {
    if (seen[i]) continue;
    let len = 0;
    for (let j = i; !seen[j]; j = perm[j]) {
      seen[j] = true;
      len += 1;
    }
    parity ^= (len - 1) & 1;
  }
  return parity;
}

const CHECK_TIP = 'Сверьте ввод с кубиком ещё раз — особенно красный с оранжевым и белый с жёлтым.';
const CHECK_AGAIN = 'Сверьте ввод с кубиком ещё раз.';

// Одна ошибка вместо россыпи: грань введена повёрнутой или зеркально.
function faceFixError(state, { face, fix }) {
  if (!face) {
    return error('piece-mirror',
      'Похоже, все грани введены зеркально, как в отражении: если отразить каждую грань '
      + 'слева направо, всё сходится. Так бывает со снимками с фронтальной камеры. '
      + 'Введите или снимите грани заново, глядя прямо на каждую.');
  }
  const top = state[CENTERS[PICTURE_TOP[face]]];
  const again = `Введите эту грань заново: смотрите прямо на неё снаружи, `
    + `а вверху пусть будет сторона с ${instr(top)} центром.`;
  const facelets = Array.from({ length: 9 }, (_, k) => FACES.indexOf(face) * 9 + k);
  if (fix.kind === 'mirror') {
    return error('face-mirrored',
      `Похоже, ${FACE_NOM[face]} грань введена зеркально — как будто на неё смотрели `
      + `сквозь кубик: если её отразить, всё сходится. ${again}`, facelets);
  }
  const how = fix.quarter === 2
    ? 'вверх ногами: если повернуть её рисунок на пол-оборота'
    : 'повёрнутой на четверть оборота: если повернуть её рисунок '
      + (fix.quarter === 1 ? 'по часовой стрелке' : 'против часовой стрелки');
  return error('face-rotated', `Похоже, ${FACE_NOM[face]} грань введена ${how}, всё сходится. ${again}`,
    facelets);
}

function checkPieces(state) {
  const { corners, edges } = analyzePieces(state);
  const impossible = [];
  const duplicates = [];
  const mirrors = [];

  for (const [kind, list] of [['corner', corners], ['edge', edges]]) {
    for (const p of list) {
      if (p.kind === 'impossible') {
        impossible.push(error('piece-impossible', impossibleMessage(kind, p.problem), p.facelets));
      }
    }
    // Одинаковые детали (по набору цветов; «зеркальные» углы тоже считаются).
    const groups = new Map();
    for (const p of list) {
      if (p.kind !== 'ok' && p.kind !== 'mirror') continue;
      if (!groups.has(p.piece)) groups.set(p.piece, []);
      groups.get(p.piece).push(p);
    }
    const total = kind === 'corner' ? 8 : 12;
    const missing = [];
    for (let j = 0; j < total; j++) if (!groups.has(j)) missing.push(j);
    let first = true;
    for (const [piece, same] of groups) {
      if (same.length < 2) continue;
      let text = `${cap(pieceName(homeColors(state, kind, piece)))} встречается ${times(same.length)}, `
        + 'а на кубике каждая деталь только одна.';
      if (first && missing.length && missing.length <= 2) {
        const names = missing.map((m) => `${compoundColorName(homeColors(state, kind, m), 'gen')} ${KIND[kind].gen}`);
        text += ` Зато нет ${joinAnd(names)}.`;
      }
      text += ' Скорее всего, в одной из подсвеченных деталей неверно введён цвет.';
      duplicates.push(error('piece-duplicate', text, same.flatMap((p) => p.facelets)));
      first = false;
    }
  }

  const mirrored = corners.filter((p) => p.kind === 'mirror');
  if (mirrored.length >= MASS_MIRROR) {
    mirrors.push(error('piece-mirror',
      `Сразу у ${mirrored.length} ${plural(mirrored.length, ['угла', 'углов', 'углов'])} цвета идут `
      + 'в зеркальном порядке — на настоящем кубике так не бывает. Похоже, грани вводили зеркально: '
      + 'левая и правая стороны поменялись местами. Проверьте, как вы держите кубик для каждой грани '
      + '(как на подсказке), и введите грани ещё раз.',
      mirrored.flatMap((p) => p.facelets)));
  } else {
    const othersOk = corners.filter((p) => p.kind === 'ok');
    const canHint = mirrored.length === 1 && othersOk.length === 7
      && new Set(corners.map((p) => p.piece)).size === 8;
    for (const p of mirrored) {
      let text = `Подсвеченный ${pieceName(homeColors(state, 'corner', p.piece))} получился зеркальным: `
        + 'его цвета идут в обратном порядке, а на настоящем кубике такого угла нет.';
      const hint = canHint ? mirrorSwapHint(p, othersOk.reduce((s, c) => s + c.twist, 0)) : null;
      text += hint
        ? ` Скорее всего, перепутаны местами ${COLOR_INFO[hint[0]].f} и ${COLOR_INFO[hint[1]].f} наклейки этого угла.`
        : ' Скорее всего, две его наклейки перепутаны местами — сверьте этот угол с кубиком.';
      mirrors.push(error('piece-mirror', text, p.facelets));
    }
  }

  const pieceErrors = mirrored.length >= MASS_MIRROR
    ? [...mirrors, ...impossible, ...duplicates]
    : [...impossible, ...mirrors, ...duplicates];
  if (pieceErrors.length) {
    // Россыпь ошибок деталей часто означает одну грань, введённую повёрнутой или зеркально.
    const broken = [...corners, ...edges]
      .filter((p) => p.kind === 'impossible' || p.kind === 'mirror').map((p) => p.facelets);
    const faceFix = findFaceFix(state, broken, duplicates.map((e) => e.facelets));
    return faceFix ? [faceFixError(state, faceFix)] : pieceErrors;
  }

  // Все детали настоящие и по одной: остаются законы, которые нельзя нарушить поворотами.
  // Подробный совет — в первой ошибке, в остальных — коротко (они идут списком).
  const errors = [];
  const tip = () => ` ${errors.length === 0 ? CHECK_TIP : CHECK_AGAIN}`;
  const twistSum = corners.reduce((s, p) => s + p.twist, 0);
  if (twistSum % 3 !== 0) {
    errors.push(error('twist',
      'Один угол повёрнут на месте — так бывает, если кубик разбирали или угол ввели неточно. '
      + 'Обычными поворотами такое не собрать, а какой именно угол виноват, по картинке не понять.'
      + tip()
      + ' Если всё введено верно, значит, угол на самом кубике провернули или переклеили наклейки.'));
  }
  const flipSum = edges.reduce((s, p) => s + p.flip, 0);
  if (flipSum % 2 !== 0) {
    errors.push(error('flip',
      'Одно ребро перевёрнуто на месте — так бывает, если цвета ребра ввели наоборот, '
      + 'кубик разбирали или наклейки переклеивали. Обычными поворотами такое не собрать.'
      + tip()));
  }
  const cornerParity = permParity(corners.map((p) => p.piece));
  const edgeParity = permParity(edges.map((p) => p.piece));
  if (cornerParity !== edgeParity) {
    // Только чётность — и её объясняет одна повёрнутая грань: показываем грань с
    // исправлением, а не ошибку без подсветки, с которой непонятно, что делать.
    const faceFix = errors.length === 0 ? findRotatedFace(state) : null;
    if (faceFix) {
      const e = faceFixError(state, faceFix);
      e.message += ' Если же грань введена верно, значит, на самом кубике две детали поменялись местами:'
        + ' его разбирали и собрали не так.';
      return [e];
    }
    errors.push(error('parity',
      'Похоже, две детали поменялись местами — обычными поворотами так не бывает. '
      + 'Чаще всего это ошибка ввода: перепутан цвет, наклейки не на своих местах '
      + 'или грань введена повёрнутой (проверьте, как держали кубик для верха, низа и задней грани).'
      + tip()
      + ' Если всё верно, кубик, скорее всего, разбирали или переклеивали наклейки.'));
  }
  return errors;
}

/**
 * Проверить введённый кубик. Никогда не бросает исключений.
 * Если есть ошибки format / centers / count — возвращаются только они.
 */
export function validateState(state) {
  try {
    const format = checkFormat(state);
    if (format.length) return { ok: false, errors: format };
    const centers = checkCenters(state);
    const basic = [...centers, ...checkCounts(state, centers.length === 0)];
    if (basic.length) return { ok: false, errors: basic };
    const errors = checkPieces(state);
    return { ok: errors.length === 0, errors };
  } catch {
    return {
      ok: false,
      errors: [error('format', 'Не получилось проверить кубик. Попробуйте ввести его заново.')],
    };
  }
}
