// Решатель «как учат новичков»: послойный метод с объяснениями.
//
// ромашка → белый крест → белые углы (пиф-паф) → второй слой → жёлтый крест →
// жёлтые рёбра → расстановка жёлтых углов → разворот жёлтых углов.
//
// Каждый шаг — то, что сделал бы человек по урокам: понятная цель, «почему так»,
// ходы с подписанными частями и деталь, с которой работаем. После шага «Возьмите
// кубик правильно» кубик держат жёлтым (последним) цветом вверх и больше не
// переворачивают: только повороты y / y' / y2, и только в начале шага.
//
// Модуль не трогает DOM и работает и в браузере, и в Node.

import {
  SOLVED, FACES, CENTERS, CORNERS, EDGES, CORNER_NAMES, EDGE_NAMES, getPerm, applyMove,
  applyMoves, parseMoves, simplifyMoves, isSolved, isWellFormed, isRotation, countMoves,
  randomScramble,
} from './model.js';
import { COLOR_INFO, pieceName } from './colors.js';
import { ALGORITHM_BY_ID } from '../content/algorithms.js';

// ---------------------------------------------------------------------------
// Этапы

export const STAGES = [
  { id: 'orient', title: 'Как держать кубик', short: 'Хват',
    goal: 'Жёлтый центр — сверху, белый — снизу' },
  { id: 'daisy', title: 'Ромашка', short: 'Ромашка',
    goal: 'Соберите вокруг жёлтого центра четыре белых ребра-«лепестка»' },
  { id: 'cross', title: 'Белый крест', short: 'Крест',
    goal: 'Опустите лепестки вниз — получится белый крест, совпадающий с центрами' },
  { id: 'corners', title: 'Белые углы', short: 'Углы',
    goal: 'Поставьте четыре белых угла — первый слой готов' },
  { id: 'middle', title: 'Второй слой', short: 'Слой 2',
    goal: 'Поставьте на места четыре ребра среднего слоя' },
  { id: 'yellowCross', title: 'Жёлтый крест', short: 'Ж. крест',
    goal: 'Сделайте сверху жёлтый крест' },
  { id: 'yellowEdges', title: 'Жёлтые рёбра', short: 'Рёбра',
    goal: 'Совместите боковые цвета жёлтых рёбер с центрами' },
  { id: 'yellowCornersPos', title: 'Расстановка жёлтых углов', short: 'Углы на места',
    goal: 'Поставьте жёлтые углы на свои места (повёрнуты они или нет — пока неважно)' },
  { id: 'yellowCornersOrient', title: 'Разворот жёлтых углов', short: 'Разворот',
    goal: 'Разверните жёлтые углы жёлтым вверх — кубик собран!' },
];

const STAGE_IDS = STAGES.map((s) => s.id);
const STAGE_TITLE = Object.fromEntries(STAGES.map((s) => [s.id, s.title]));

class SolveError extends Error {}

// ---------------------------------------------------------------------------
// Тексты: падежи цветов, которых нет в colors.js

const INSTR = { w: 'белым', y: 'жёлтым', r: 'красным', o: 'оранжевым', g: 'зелёным', b: 'синим' };
const DAT = { w: 'белому', y: 'жёлтому', r: 'красному', o: 'оранжевому', g: 'зелёному', b: 'синему' };
const F_INS = { w: 'белой', y: 'жёлтой', r: 'красной', o: 'оранжевой', g: 'зелёной', b: 'синей' }; // и род. п. ж. р.
const PL_NOM = { w: 'белые', y: 'жёлтые', r: 'красные', o: 'оранжевые', g: 'зелёные', b: 'синие' };
const PL_GEN = { w: 'белых', y: 'жёлтых', r: 'красных', o: 'оранжевых', g: 'зелёных', b: 'синих' };

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const nom = (c) => COLOR_INFO[c].m;
const fem = (c) => COLOR_INFO[c].f;

const NAME_ORDER = ['w', 'y', 'r', 'o', 'g', 'b'];
/** Название детали с постоянным порядком цветов: «бело-красно-зелёный угол». */
function nameOf(colors) {
  return pieceName([...colors].sort((a, b) => NAME_ORDER.indexOf(a) - NAME_ORDER.indexOf(b)));
}

/** Винительный падеж грани для «поверните … грань». */
const FACE_ACC = { F: 'переднюю', R: 'правую', L: 'левую', B: 'заднюю', U: 'верхнюю', D: 'нижнюю' };

function timesWord(n) {
  if (n === 1) return '1 раз';
  if (n >= 2 && n <= 4) return n + ' раза';
  return n + ' раз';
}

function algMoves(id) {
  return parseMoves(ALGORITHM_BY_ID[id].moves);
}
const ALG = {
  sexy: algMoves('sexy'),
  middleRight: algMoves('middle-right'),
  middleLeft: algMoves('middle-left'),
  yellowCross: algMoves('yellow-cross'),
  yellowEdges: algMoves('yellow-edges'),
  cornersPos: algMoves('yellow-corners-pos'),
  cornersOrient: algMoves('yellow-corners-orient'),
};

function repeat(list, n) {
  const out = [];
  for (let k = 0; k < n; k++) out.push(...list);
  return out;
}

// ---------------------------------------------------------------------------
// Геометрия по центрам

const FACE_OF_INDEX = Array.from({ length: 54 }, (_, i) => FACES[Math.floor(i / 9)]);
const CENTER_OF_INDEX = Array.from({ length: 54 }, (_, i) => Math.floor(i / 9) * 9 + 4);
const OPP = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };

function faceWithCenter(state, colour) {
  for (const f of FACES) if (state[CENTERS[f]] === colour) return f;
  return null;
}

/** Первый и последний цвета: последний — центр напротив первого. */
function makeCtx(state, firstColor) {
  const f = faceWithCenter(state, firstColor);
  if (!f) return null;
  return { first: firstColor, last: state[CENTERS[OPP[f]]] };
}

const matches = (state, i) => state[i] === state[CENTER_OF_INDEX[i]];

function edgeSolved(state, k) {
  const [a, b] = EDGES[k];
  return matches(state, a) && matches(state, b);
}

function cornerSolved(state, k) {
  const [a, b, c] = CORNERS[k];
  return matches(state, a) && matches(state, b) && matches(state, c);
}

const edgeHas = (state, k, c) => state[EDGES[k][0]] === c || state[EDGES[k][1]] === c;
const cornerHas = (state, k, c) => CORNERS[k].some((i) => state[i] === c);

/** Индексы наклеек ребра с цветами c1, c2 (в этом порядке) или null. */
function locateEdge(state, c1, c2) {
  for (const [i, j] of EDGES) {
    if (state[i] === c1 && state[j] === c2) return [i, j];
    if (state[i] === c2 && state[j] === c1) return [j, i];
  }
  return null;
}

/** Индексы наклеек угла с цветами cols (в этом порядке) или null. */
function locateCorner(state, cols) {
  for (const idx of CORNERS) {
    const out = cols.map((c) => idx.find((i) => state[i] === c));
    if (out.every((i) => i !== undefined) && new Set(out).size === 3) return out;
  }
  return null;
}

function locateCenter(state, c) {
  return CENTERS[faceWithCenter(state, c)];
}

// ---------------------------------------------------------------------------
// Проверка выполненности этапов (не зависит от того, как повёрнут кубик)

function levelChecks(state, ctx) {
  const { first, last } = ctx;
  const lastFace = faceWithCenter(state, last);
  const whiteEdges = [];
  const middleEdges = [];
  const lastEdges = [];
  for (let k = 0; k < 12; k++) {
    if (edgeHas(state, k, first)) whiteEdges.push(k);
    else if (edgeHas(state, k, last)) lastEdges.push(k);
    else middleEdges.push(k);
  }
  const whiteCorners = [];
  const lastCorners = [];
  for (let k = 0; k < 8; k++) {
    if (cornerHas(state, k, first)) whiteCorners.push(k);
    else lastCorners.push(k);
  }
  return { first, last, lastFace, whiteEdges, middleEdges, lastEdges, whiteCorners, lastCorners };
}

function isPetal(state, k, ctx, lastFace) {
  const [a, b] = EDGES[k];
  return (state[a] === ctx.first && FACE_OF_INDEX[a] === lastFace)
    || (state[b] === ctx.first && FACE_OF_INDEX[b] === lastFace);
}

function doneAt(state, stageId, ctx) {
  if (!ctx) return false;
  const L = levelChecks(state, ctx);
  if (stageId === 'orient') return state[CENTERS.U] === ctx.last;
  if (stageId === 'daisy') {
    return L.whiteEdges.every((k) => edgeSolved(state, k) || isPetal(state, k, ctx, L.lastFace));
  }
  const order = STAGE_IDS.indexOf(stageId);
  if (order < 0) throw new Error('Неизвестный этап: ' + stageId);
  if (!L.whiteEdges.every((k) => edgeSolved(state, k))) return false;
  if (order === 2) return true;
  if (!L.whiteCorners.every((k) => cornerSolved(state, k))) return false;
  if (order === 3) return true;
  if (!L.middleEdges.every((k) => edgeSolved(state, k))) return false;
  if (order === 4) return true;
  const lastOnFace = L.lastEdges.every((k) => {
    const [a, b] = EDGES[k];
    const i = state[a] === ctx.last ? a : b;
    return FACE_OF_INDEX[i] === L.lastFace;
  });
  if (!lastOnFace) return false;
  if (order === 5) return true;
  if (!L.lastEdges.every((k) => edgeSolved(state, k))) return false;
  if (order === 6) return true;
  const inHome = L.lastCorners.every((k) => {
    const have = CORNERS[k].map((i) => state[i]).sort().join('');
    const want = CORNERS[k].map((i) => state[CENTER_OF_INDEX[i]]).sort().join('');
    return have === want;
  });
  if (!inHome) return false;
  if (order === 7) return true;
  return isSolved(state);
}

/** Первый цвет из настроек (null и посторонние значения — белый по умолчанию). */
function firstOf(options) {
  const c = options && typeof options === 'object' ? options.firstColor : undefined;
  return c === undefined ? 'w' : c;
}

/** Выполнен ли этап (вместе со всеми прежними). Не зависит от того, как повёрнут кубик. */
export function stageDone(state, stageId, options = {}) {
  if (!STAGE_IDS.includes(stageId)) throw new Error('Неизвестный этап: ' + stageId);
  if (!isWellFormed(state)) return false;
  return doneAt(state, stageId, makeCtx(state, firstOf(options)));
}

/** Первый невыполненный этап, начиная с ромашки, или 'done'. */
export function currentStage(state, options = {}) {
  const ctx = isWellFormed(state) ? makeCtx(state, firstOf(options)) : null;
  for (const id of STAGE_IDS) {
    if (id === 'orient') continue;
    if (!doneAt(state, id, ctx)) return id;
  }
  return 'done';
}

// ---------------------------------------------------------------------------
// Проверка собираемости (кратко; подробные сообщения — в validate.js)

function checkCube(state, firstColor) {
  if (!isWellFormed(state)) {
    return 'Кубик заполнен не полностью: нужно 54 наклейки шести цветов.';
  }
  const centers = FACES.map((f) => state[CENTERS[f]]);
  if (new Set(centers).size !== 6) return 'У шести центров должны быть шесть разных цветов.';
  const count = {};
  for (const c of state) count[c] = (count[c] || 0) + 1;
  if (Object.values(count).some((n) => n !== 9)) return 'Каждого цвета должно быть ровно по 9 наклеек.';
  if (!centers.includes(firstColor)) return 'Нет центра цвета, с которого начинается сборка.';
  const faceOf = {};
  for (const f of FACES) faceOf[state[CENTERS[f]]] = f;
  const letters = [...state].map((c) => faceOf[c]);
  const bad = 'Есть деталь с невозможным сочетанием цветов. Проверьте, правильно ли введены цвета.';
  const cornerPerm = [];
  let twist = 0;
  for (let k = 0; k < 8; k++) {
    const idx = CORNERS[k];
    const ori = idx.findIndex((i) => letters[i] === 'U' || letters[i] === 'D');
    if (ori < 0) return bad;
    const a = letters[idx[ori]];
    const b = letters[idx[(ori + 1) % 3]];
    const c = letters[idx[(ori + 2) % 3]];
    const j = CORNER_NAMES.findIndex((n) => n[0] === a && n[1] === b && n[2] === c);
    if (j < 0) return bad;
    cornerPerm.push(j);
    twist += ori;
  }
  const edgePerm = [];
  let flip = 0;
  for (let k = 0; k < 12; k++) {
    const [i, j] = EDGES[k];
    const name = letters[i] + letters[j];
    let p = EDGE_NAMES.indexOf(name);
    if (p >= 0) { edgePerm.push(p); continue; }
    p = EDGE_NAMES.indexOf(letters[j] + letters[i]);
    if (p < 0) return bad;
    edgePerm.push(p);
    flip += 1;
  }
  if (new Set(cornerPerm).size !== 8 || new Set(edgePerm).size !== 12) {
    return 'Одна и та же деталь встречается дважды. Проверьте, правильно ли введены цвета.';
  }
  const parity = (perm) => {
    let p = 0;
    for (let i = 0; i < perm.length; i++) for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) p ^= 1;
    return p;
  };
  if (twist % 3 !== 0 || flip % 2 !== 0 || parity(cornerPerm) !== parity(edgePerm)) {
    return 'Такой кубик собрать нельзя: похоже, деталь повёрнута или переставлена после разборки. Проверьте цвета.';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Конструктор шага

function buildStep(stage, before, segments, meta) {
  const moves = [];
  const parts = [];
  for (const seg of segments) {
    if (!seg.moves.length) continue;
    parts.push({ label: seg.label, from: moves.length, to: moves.length + seg.moves.length });
    moves.push(...seg.moves);
  }
  if (!moves.length) return null;
  const after = applyMoves(before, moves);
  let held = before;
  for (const m of moves) {
    if (!isRotation(m)) break;
    held = applyMove(held, m);
  }
  return {
    stage,
    title: meta.title,
    goal: meta.goal,
    explain: meta.explain,
    moves,
    hold: { U: held[CENTERS.U], F: held[CENTERS.F] },
    alg: meta.alg || null,
    parts,
    before,
    after,
    focus: meta.focus(before, after),
  };
}

const pieceFocus = (colors) => (before, after) => {
  const find = (s) => (colors.length === 2 ? locateEdge(s, colors[0], colors[1]) : locateCorner(s, colors));
  return { colors: colors.slice(), before: find(before), after: find(after) };
};

const Y_ROTS = [[], ['y'], ["y'"], ['y2']];
const U_TURNS = [[], ['U'], ["U'"], ['U2']];
const QUARTERS = [0, 1, 1, 2];

// ---------------------------------------------------------------------------
// 0. Как держать кубик

const ORIENT_TEXT = {
  x: 'Наклоните кубик верхом от себя: передняя грань окажется сверху.',
  "x'": 'Наклоните кубик верхом к себе: задняя грань окажется сверху.',
  z: 'Поверните кубик целиком по часовой стрелке, как руль вправо: левая грань окажется сверху.',
  "z'": 'Поверните кубик целиком против часовой стрелки, как руль влево: правая грань окажется сверху.',
  z2: 'Поверните кубик целиком на пол-оборота, как руль: верх и низ поменяются местами, а передняя грань останется перед вами.',
  x2: 'Переверните кубик через верх на пол-оборота: верх и низ поменяются местами.',
};

function solveOrient(state, ctx) {
  if (state[CENTERS.U] === ctx.last) return [];
  const options = ['z', "z'", 'x', "x'", 'z2', 'x2'];
  let pick = null;
  for (const r of options) {
    const s = applyMove(state, r);
    if (s[CENTERS.U] !== ctx.last) continue;
    const keepsFront = s[CENTERS.F] === state[CENTERS.F];
    if (!pick || (keepsFront && !pick.keepsFront)) pick = { r, keepsFront };
  }
  const goal = `${cap(nom(ctx.last))} центр — сверху, ${nom(ctx.first)} — снизу`;
  const step = buildStep('orient', state, [{ label: 'Поверните кубик', moves: [pick.r] }], {
    title: 'Возьмите кубик правильно',
    goal,
    explain: ORIENT_TEXT[pick.r] + ` Так держим кубик до конца сборки: ${INSTR[ctx.last]} центром вверх, ${INSTR[ctx.first]} вниз.`
      + ' Дальше кубик только поворачивают вокруг вертикальной оси, не переворачивая.',
    focus: (before, after) => ({
      colors: [ctx.last, ctx.first],
      before: [locateCenter(before, ctx.last), locateCenter(before, ctx.first)],
      after: [locateCenter(after, ctx.last), locateCenter(after, ctx.first)],
    }),
  });
  return [step];
}

// ---------------------------------------------------------------------------
// 1. Ромашка: IDA* по компактным таблицам рёбер

const EDGE_FACELETS = EDGES.flat();
const EF_INDEX = new Int8Array(54).fill(-1);
EDGE_FACELETS.forEach((f, i) => { EF_INDEX[f] = i; });
const MATE = (e) => e ^ 1; // EDGES.flat(): наклейки одного ребра идут парами

const SEARCH_FACES = ['U', 'F', 'R', 'L', 'D', 'B'];
const SEARCH_MOVES = SEARCH_FACES.flatMap((f) => [f, f + "'", f + '2']);
const FACE_AXIS = [0, 1, 2, 2, 0, 1];
const FACE_BD = [0, 0, 0, 0, 1, 1];
const EDGE_MOVE = new Int8Array(18 * 24);
SEARCH_MOVES.forEach((m, mi) => {
  const p = getPerm(m);
  for (let i = 0; i < 54; i++) {
    const from = EF_INDEX[p[i]];
    if (from >= 0) EDGE_MOVE[mi * 24 + from] = EF_INDEX[i];
  }
});

const DIST = new Int8Array(24 * 24).fill(-1);
for (let s = 0; s < 24; s++) {
  DIST[s * 24 + s] = 0;
  let frontier = [s];
  for (let d = 1; frontier.length; d++) {
    const next = [];
    for (const e of frontier) {
      for (let mi = 0; mi < 18; mi++) {
        const t = EDGE_MOVE[mi * 24 + e];
        if (DIST[s * 24 + t] < 0) { DIST[s * 24 + t] = d; next.push(t); }
      }
    }
    frontier = next;
  }
}
const PETAL_SET = [1, 3, 5, 7].map((f) => EF_INDEX[f]);
const PETAL_DIST = new Int8Array(24);
for (let e = 0; e < 24; e++) PETAL_DIST[e] = Math.min(...PETAL_SET.map((p) => DIST[e * 24 + p]));

const DAISY_MAX_DEPTH = 7;

/**
 * Поиск ходов: ребро start[0] (и все start[i] с goal −1) — лепестки, остальные
 * отслеживаемые рёбра — в позициях goals[i]. Длина ровно depth, меньше ходов B/D.
 */
function daisyDfs(start, goals, depth, bdBound) {
  const n = start.length;
  const levels = Array.from({ length: depth + 1 }, () => new Int8Array(n));
  levels[0].set(start);
  const path = new Int8Array(depth);
  let bestBd = bdBound;
  let bestPath = null;
  const h = (pos) => {
    let m = 0;
    for (let i = 0; i < n; i++) {
      const v = goals[i] < 0 ? PETAL_DIST[pos[i]] : DIST[pos[i] * 24 + goals[i]];
      if (v > m) m = v;
    }
    return m;
  };
  const rec = (level, prevFace, bd) => {
    const pos = levels[level];
    const remaining = depth - level;
    if (h(pos) > remaining) return;
    if (remaining === 0) { bestBd = bd; bestPath = Array.from(path); return; }
    const next = levels[level + 1];
    for (let mi = 0; mi < 18; mi++) {
      const face = (mi / 3) | 0;
      if (prevFace >= 0 && (face === prevFace || (FACE_AXIS[face] === FACE_AXIS[prevFace] && face < prevFace))) continue;
      const nbd = bd + FACE_BD[face];
      if (nbd >= bestBd) continue;
      for (let i = 0; i < n; i++) next[i] = EDGE_MOVE[mi * 24 + pos[i]];
      path[level] = mi;
      rec(level + 1, face, nbd);
      if (bestBd === 0) return;
    }
  };
  rec(0, -1, 0);
  return bestPath ? { path: bestPath.map((mi) => SEARCH_MOVES[mi]), bd: bestBd } : null;
}

function whiteEdgeInfo(state, ctx) {
  const out = [];
  for (let k = 0; k < 12; k++) {
    const [a, b] = EDGES[k];
    let w; let s;
    if (state[a] === ctx.first) { w = a; s = b; } else if (state[b] === ctx.first) { w = b; s = a; } else continue;
    const status = [1, 3, 5, 7].includes(w) ? 'petal' : (edgeSolved(state, k) ? 'solved' : 'other');
    out.push({ slot: k, w, s, side: state[s], status });
  }
  return out;
}

/** Где белое ребро: petal (белым вверх), topSide, mid, bottomDown, bottomSide; at — индекс белой наклейки. */
function edgePlace(state, first, side) {
  const [w, o] = locateEdge(state, first, side);
  const fw = FACE_OF_INDEX[w];
  const fo = FACE_OF_INDEX[o];
  let kind = 'mid';
  if (fw === 'U') kind = 'petal';
  else if (fo === 'U') kind = 'topSide';
  else if (fw === 'D') kind = 'bottomDown';
  else if (fo === 'D') kind = 'bottomSide';
  return { kind, at: w };
}

const DAISY_PLACE = {
  topSide: (c) => `Ребро уже наверху, но ${fem(c)} наклейка смотрит вбок`,
  mid: () => 'Ребро стоит в среднем слое',
  bottomDown: (c) => `Ребро внизу, ${F_INS[c]} наклейкой вниз`,
  bottomSide: (c) => `Ребро внизу, ${fem(c)} наклейка смотрит вбок`,
};

/** «лепесток», «собранные рёбра креста»… по списку статусов 'petal' | 'solved'. */
function keptName(statuses) {
  const petals = statuses.filter((s) => s === 'petal').length;
  const solved = statuses.length - petals;
  const parts = [];
  if (petals) parts.push(petals > 1 ? 'лепестки' : 'лепесток');
  if (solved) parts.push(solved > 1 ? 'собранные рёбра креста' : 'собранное ребро креста');
  return { text: parts.join(' и '), plural: statuses.length > 1 };
}

function joinClauses(list) {
  if (list.length === 1) return list[0];
  if (list.length === 2) return `сначала ${list[0]}, затем ${list[1]}`;
  return `сначала ${list[0]}, затем ${list.slice(1, -1).join(', потом ')}, и наконец ${list[list.length - 1]}`;
}

/**
 * Объяснение шага ромашки по тому, что на самом деле делает каждый ход: прослеживаем
 * ребро и готовые лепестки / рёбра креста, которые ход сдвигает или возвращает.
 */
function daisyExplain(state, edge, moves, ctx) {
  const { first } = ctx;
  const { side } = edge;
  const statusMap = (s) => new Map(whiteEdgeInfo(s, ctx).map((e) => [e.side, e.status]));
  const start = [...statusMap(state)].filter(([c, st]) => c !== side && st !== 'other');
  const hadPetals = start.some(([, st]) => st === 'petal');
  const clauses = [];
  const notes = [];
  const lostBy = new Map(); // цвет детали → ход, который её сдвинул
  let freeU = 0;
  let asideU = 0;
  let raised = false;
  let s = state;
  for (const m of moves) {
    const t = applyMove(s, m);
    const from = edgePlace(s, first, side);
    const to = edgePlace(t, first, side);
    const was = statusMap(s);
    const now = statusMap(t);
    for (const [c, st] of start) if (was.get(c) === st && now.get(c) !== st) lostBy.set(c, m);
    const back = start.filter(([c, st]) => was.get(c) !== st && now.get(c) === st);
    s = t;
    if (m[0] === 'U') {
      if (raised) asideU += 1; else freeU += 1;
      continue;
    }
    const face = m[0];
    if (from.kind === 'petal') {
      // ребро уже лепесток: ход возвращает то, что сдвинули раньше
      const k = keptName(back.map(([, st]) => st));
      clauses.push(`верните ${FACE_ACC[face]} грань обратно (${m})`
        + (back.length ? ` — ${k.text} ${k.plural ? 'встанут' : 'встанет'} на место` : ''));
      continue;
    }
    if (to.kind === 'petal') {
      raised = true;
      clauses.push(from.kind === 'bottomDown'
        ? `поверните ${FACE_ACC[face]} грань на 180° (${m}) — ребро поднимется наверх ${INSTR[first]} вверх`
        : `поверните ${FACE_ACC[face]} грань (${m}) — ребро поднимется наверх ${F_INS[first]} наклейкой вверх`);
      if (back.length) {
        const k = keptName(back.map(([, st]) => st));
        const by = [...new Set(back.map(([c]) => lostBy.get(c)))].join(', ');
        notes.push(`Ход ${m} заодно возвращает на место ${k.text} — ${k.plural ? 'их' : 'его'} сдвинул ход ${by}.`);
      }
      continue;
    }
    if (to.at === from.at) clauses.push(`временно поверните ${FACE_ACC[face]} грань (${m})`);
    else if (to.kind === 'mid' && from.kind === 'mid') clauses.push(`переставьте его на другое место в среднем слое (${m})`);
    else if (to.kind === 'mid') clauses.push(`${from.kind === 'topSide' ? 'уведите' : 'поднимите'} его в средний слой (${m})`);
    else clauses.push(`переставьте его (${m})`);
  }
  let text = `${DAISY_PLACE[edgePlace(state, first, side).kind](first)}: ${joinClauses(clauses)}.`;
  const uTexts = [];
  if (freeU) {
    uTexts.push(hadPetals
      ? `${freeU > 1 ? 'Повороты верха (U) освобождают' : 'Поворот верха (U) освобождает'} место, чтобы не сбить готовые лепестки`
      : `${freeU > 1 ? 'Повороты верха (U) ставят' : 'Поворот верха (U) ставит'} ребро над удобной боковой гранью`);
  }
  if (asideU) {
    uTexts.push(`${asideU > 1 ? 'повороты' : 'поворот'} верха после подъёма ${asideU > 1 ? 'уводят' : 'уводит'} новый лепесток в сторону, чтобы обратный ход его не сбил`);
  }
  if (uTexts.length) text += ' ' + cap(uTexts.join(', а ')) + '.';
  if (notes.length) text += ' ' + notes.join(' ');
  return text;
}

function solveDaisy(state, ctx) {
  const steps = [];
  let cur = state;
  for (let guard = 0; guard < 6; guard++) {
    const info = whiteEdgeInfo(cur, ctx);
    const rest = info.filter((e) => e.status === 'other');
    if (!rest.length) break;
    const petals = info.filter((e) => e.status === 'petal');
    const solved = info.filter((e) => e.status === 'solved');
    let best = null;
    for (let d = 1; d <= DAISY_MAX_DEPTH && !best; d++) {
      for (const cand of rest) {
        const start = [cand, ...petals, ...solved].map((e) => EF_INDEX[e.w]);
        const goals = [-1, ...petals.map(() => -1), ...solved.map((e) => EF_INDEX[e.w])];
        const found = daisyDfs(start, goals, d, best ? best.bd : Infinity);
        if (found && (!best || found.bd < best.bd)) best = { edge: cand, moves: found.path, bd: found.bd };
        if (best && best.bd === 0) break;
      }
    }
    if (!best) throw new SolveError('Не удалось собрать ромашку. Проверьте, правильно ли введены цвета.');
    const { edge, moves } = best;
    const after = applyMoves(cur, moves);
    const infoAfter = whiteEdgeInfo(after, ctx);
    const petalsAfter = infoAfter.filter((e) => e.status === 'petal').length;
    const need = 4 - infoAfter.filter((e) => e.status === 'solved').length;
    const colors = [ctx.first, edge.side];
    const leadU = moves.findIndex((m) => m[0] !== 'U');
    const segs = leadU > 0 && petals.length
      ? [{ label: 'Освободите место', moves: moves.slice(0, leadU) }, { label: 'Поднимите ребро', moves: moves.slice(leadU) }]
      : [{ label: 'Поднимите ребро', moves }];
    const step = buildStep('daisy', cur, segs, {
      title: `Лепесток ${petalsAfter} из ${need}`,
      goal: `Сделайте ${nameOf(colors)} лепестком: ${F_INS[ctx.first]} наклейкой вверх, рядом с ${INSTR[ctx.last]} центром`,
      explain: daisyExplain(cur, edge, moves, ctx),
      focus: pieceFocus(colors),
    });
    steps.push(step);
    cur = step.after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 2. Белый крест: лепесток над своим центром → грань на 180°

const CROSS_FACE_ORDER = ['F', 'R', 'L', 'B'];

function solveCross(state, ctx) {
  const steps = [];
  let cur = state;
  for (let guard = 0; guard < 6; guard++) {
    const petals = whiteEdgeInfo(cur, ctx).filter((e) => e.status === 'petal');
    if (!petals.length) break;
    let best = null;
    for (const p of petals) {
      const e0 = EF_INDEX[p.w];
      for (let t = 0; t < 4; t++) {
        let e = e0;
        if (t) e = EDGE_MOVE[[0, 1, 2][t - 1] * 24 + e0];
        const sideFacelet = EDGE_FACELETS[MATE(e)];
        const face = FACE_OF_INDEX[sideFacelet];
        if (cur[CENTERS[face]] !== p.side) continue;
        const cost = [QUARTERS[t], CROSS_FACE_ORDER.indexOf(face)];
        if (!best || cost[0] < best.cost[0] || (cost[0] === best.cost[0] && cost[1] < best.cost[1])) {
          best = { p, t, face, cost };
        }
      }
    }
    if (!best) throw new SolveError('Не удалось собрать белый крест. Проверьте, правильно ли введены цвета.');
    const turn = [[], ['U'], ["U'"], ['U2']][best.t];
    const colors = [ctx.first, best.p.side];
    const done = whiteEdgeInfo(cur, ctx).filter((e) => e.status === 'solved').length;
    const step = buildStep('cross', cur, [
      { label: 'Совместите с центром', moves: turn },
      { label: 'Опустите ребро', moves: [best.face + '2'] },
    ], {
      title: `Ребро креста ${done + 1} из 4`,
      goal: `Опустите ${nameOf(colors)} вниз к ${DAT[ctx.first]} центру`,
      explain: 'Поворачивайте верх, пока второй цвет ребра не окажется над своим центром, затем поверните эту грань на 180° — '
        + `ребро опустится к ${DAT[ctx.first]} центру.`
        + (best.t
          ? ` Здесь ${fem(best.p.side)} наклейка ребра должна встать над ${INSTR[best.p.side]} центром.`
          : ` Здесь ${fem(best.p.side)} наклейка уже стоит над ${INSTR[best.p.side]} центром — сразу поверните ${FACE_ACC[best.face]} грань на 180°.`),
      focus: pieceFocus(colors),
    });
    steps.push(step);
    cur = step.after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 3. Белые углы: пиф-паф

function whiteCorners(state, ctx) {
  const out = [];
  for (let k = 0; k < 8; k++) {
    const idx = CORNERS[k];
    if (!idx.some((i) => state[i] === ctx.first)) continue;
    const others = idx.map((i) => state[i]).filter((c) => c !== ctx.first);
    out.push({ slot: k, colors: [ctx.first, ...others], solved: cornerSolved(state, k) });
  }
  return out;
}

function rotationToDFR(state, cols) {
  // поворот y, после которого место угла (между центрами cols[1], cols[2]) — справа спереди внизу
  for (let r = 0; r < 4; r++) {
    const s = applyMoves(state, Y_ROTS[r]);
    const fr = [s[CENTERS.F], s[CENTERS.R]];
    if (fr.includes(cols[1]) && fr.includes(cols[2])) return { r, s };
  }
  return null;
}

function cornerSlotOf(state, cols) {
  const idx = locateCorner(state, cols);
  return idx ? CORNERS.findIndex((c) => c.includes(idx[0])) : -1;
}

/**
 * Лучший порядок деталей: перебор вариантов с запоминанием (вариантов мало —
 * не больше четырёх деталей на каждом шаге). options(state) → null, если этап
 * выполнен, иначе [{ moves, cost, ... }]. Возвращает { cost, opt } или null.
 */
function planSearch(state, options, memo, depth = 0) {
  if (memo.has(state)) return memo.get(state);
  let res = null;
  const opts = depth > 16 ? [] : options(state);
  if (opts === null) {
    res = { cost: 0, opt: null };
  } else {
    for (const o of opts) {
      const rest = planSearch(o.after, options, memo, depth + 1);
      if (!rest) continue;
      const cost = o.cost + rest.cost;
      if (!res || cost < res.cost) res = { cost, opt: o };
    }
  }
  memo.set(state, res);
  return res;
}

function withCost(state, opt) {
  const after = applyMoves(state, opt.moves);
  // главное — число ходов гранями; при равенстве — меньше поворотов кубика
  return { ...opt, after, cost: countMoves(opt.moves) * 100 + opt.rq };
}

/** Вставка белого угла из верхнего слоя: поворот, подводка, пиф-паф ×n. */
function planCornerInsert(state, colors) {
  const rot = rotationToDFR(state, colors);
  if (!rot) return null;
  let s1 = null; let t = -1;
  for (let k = 0; k < 4; k++) {
    const s = applyMoves(rot.s, U_TURNS[k]);
    if (cornerSlotOf(s, colors) === 0) { s1 = s; t = k; break; }
  }
  if (!s1) return null;
  let s = s1;
  for (let n = 1; n <= 5; n++) {
    s = applyMoves(s, ALG.sexy);
    if (cornerSolved(s, 4) && cornerSlotOf(s, colors) === 4) {
      return { r: rot.r, t, n, moves: [...Y_ROTS[rot.r], ...U_TURNS[t], ...repeat(ALG.sexy, n)], rq: QUARTERS[rot.r] };
    }
  }
  return null;
}

function cornerOptions(ctx) {
  return (state) => {
    const unsolved = whiteCorners(state, ctx).filter((c) => !c.solved);
    if (!unsolved.length) return null;
    const top = unsolved.filter((c) => c.slot < 4);
    const out = [];
    if (top.length) {
      for (const c of top) {
        const plan = planCornerInsert(state, c.colors);
        if (plan) out.push(withCost(state, { kind: 'insert', c, ...plan }));
      }
      return out;
    }
    // все нерешённые белые углы внизу — один нужно достать
    for (const c of unsolved) {
      for (let r = 0; r < 4; r++) {
        if (cornerSlotOf(applyMoves(state, Y_ROTS[r]), c.colors) !== 4) continue;
        out.push(withCost(state, { kind: 'extract', c, r, moves: [...Y_ROTS[r], ...ALG.sexy], rq: QUARTERS[r] }));
      }
    }
    return out;
  };
}

function solveCorners(state, ctx) {
  const steps = [];
  const memo = new Map();
  const options = cornerOptions(ctx);
  let cur = state;
  for (let guard = 0; guard < 12; guard++) {
    const plan = planSearch(cur, options, memo);
    if (!plan) throw new SolveError('Не удалось поставить белые углы. Проверьте, правильно ли введены цвета.');
    if (!plan.opt) break;
    const o = plan.opt;
    const { c } = o;
    let step;
    if (o.kind === 'insert') {
      const doneBefore = whiteCorners(cur, ctx).filter((x) => x.solved).length;
      const [w, a, b] = [c.colors[0], ...c.colors.slice(1).sort((x, y) => NAME_ORDER.indexOf(x) - NAME_ORDER.indexOf(y))];
      step = buildStep('corners', cur, [
        { label: 'Поверните кубик', moves: Y_ROTS[o.r] },
        { label: 'Подведите угол', moves: U_TURNS[o.t] },
        { label: `Пиф-паф ×${o.n}`, moves: repeat(ALG.sexy, o.n) },
      ], {
        title: `Угол ${doneBefore + 1} из 4`,
        goal: `Поставьте ${nameOf(c.colors)} на место`,
        explain: `Место угла — внизу между ${INSTR[w]}, ${INSTR[a]} и ${INSTR[b]} центрами: `
          + (o.r ? 'поверните кубик, чтобы оно было справа спереди. ' : 'оно уже справа спереди. ')
          + (o.t ? 'Поверните верх, чтобы угол оказался прямо над этим местом, и повторяйте' : 'Угол уже стоит прямо над ним — повторяйте')
          + ` «пиф-паф» (R U R' U'), пока угол не встанет ${INSTR[w]} вниз — здесь ${timesWord(o.n)}.`,
        alg: { id: 'sexy', times: o.n },
        focus: pieceFocus(c.colors),
      });
    } else {
      const inHome = CORNERS[c.slot].every((i) => c.colors.includes(cur[CENTER_OF_INDEX[i]]));
      step = buildStep('corners', cur, [
        { label: 'Поверните кубик', moves: Y_ROTS[o.r] },
        { label: 'Пиф-паф ×1', moves: ALG.sexy },
      ], {
        title: 'Достаём угол',
        goal: `Поднимите ${nameOf(c.colors)} наверх`,
        explain: (inHome
          ? `Угол стоит на своём месте, но повёрнут: ${fem(ctx.first)} наклейка смотрит не вниз. `
          : 'Угол стоит внизу, но не на своём месте. ')
          + 'Держите его справа спереди внизу и сделайте один «пиф-паф» — угол поднимется наверх, и его можно будет вставить правильно.',
        alg: { id: 'sexy', times: 1 },
        focus: pieceFocus(c.colors),
      });
    }
    steps.push(step);
    cur = step.after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 4. Второй слой

function middleEdges(state, ctx) {
  const out = [];
  for (let k = 0; k < 12; k++) {
    if (edgeHas(state, k, ctx.first) || edgeHas(state, k, ctx.last)) continue;
    out.push({ slot: k, solved: edgeSolved(state, k) });
  }
  return out;
}

function middleOptions(ctx) {
  return (state) => {
    const unsolved = middleEdges(state, ctx).filter((e) => !e.solved);
    if (!unsolved.length) return null;
    const top = unsolved.filter((e) => e.slot < 4);
    const out = [];
    if (top.length) {
      for (const e of top) {
        const [ui, si] = EDGES[e.slot]; // ui — наклейка сверху
        const topC = state[ui];
        const sideC = state[si];
        for (let r = 0; r < 4; r++) {
          const s = applyMoves(state, Y_ROTS[r]);
          if (s[CENTERS.F] !== sideC) continue;
          for (let t = 0; t < 4; t++) {
            const s2 = applyMoves(s, U_TURNS[t]);
            if (s2[7] !== topC || s2[19] !== sideC) continue;
            const right = s2[CENTERS.R] === topC;
            if (!right && s2[CENTERS.L] !== topC) continue;
            const alg = right ? ALG.middleRight : ALG.middleLeft;
            out.push(withCost(state, {
              kind: 'insert', topC, sideC, r, t, right, moves: [...Y_ROTS[r], ...U_TURNS[t], ...alg], rq: QUARTERS[r],
            }));
          }
        }
      }
      return out;
    }
    // наверху подходящих рёбер нет — достаём ребро, стоящее не на месте
    for (const e of unsolved) {
      const [i, j] = EDGES[e.slot];
      const colors = [state[i], state[j]];
      for (let r = 0; r < 4; r++) {
        const at = locateEdge(applyMoves(state, Y_ROTS[r]), colors[0], colors[1]);
        if (!at || !EDGES[8].includes(at[0])) continue;
        out.push(withCost(state, { kind: 'extract', colors, r, moves: [...Y_ROTS[r], ...ALG.middleRight], rq: QUARTERS[r] }));
      }
    }
    return out;
  };
}

function solveMiddle(state, ctx) {
  const steps = [];
  const memo = new Map();
  const options = middleOptions(ctx);
  let cur = state;
  for (let guard = 0; guard < 12; guard++) {
    const plan = planSearch(cur, options, memo);
    if (!plan) throw new SolveError('Не удалось собрать второй слой. Проверьте, правильно ли введены цвета.');
    if (!plan.opt) break;
    const o = plan.opt;
    let step;
    if (o.kind === 'insert') {
      const doneBefore = middleEdges(cur, ctx).filter((e) => e.solved).length;
      const id = o.right ? 'middle-right' : 'middle-left';
      const colors = [o.sideC, o.topC];
      step = buildStep('middle', cur, [
        { label: 'Поверните кубик', moves: Y_ROTS[o.r] },
        { label: 'Подведите ребро', moves: U_TURNS[o.t] },
        { label: ALGORITHM_BY_ID[id].name, moves: o.right ? ALG.middleRight : ALG.middleLeft },
      ], {
        title: `Ребро ${doneBefore + 1} из 4`,
        goal: `Поставьте ${nameOf(colors)} во второй слой`,
        explain: `Держите кубик ${INSTR[o.sideC]} центром к себе. `
          + (o.t
            ? `Поверните верх, чтобы ребро стояло спереди, а его ${fem(o.sideC)} наклейка совпала с центром (получится буква «Т»). `
            : `Ребро уже стоит спереди, и его ${fem(o.sideC)} наклейка совпадает с центром (буква «Т»). `)
          + `Верхний цвет ребра — ${nom(o.topC)}, как у ${o.right ? 'правого' : 'левого'} центра, `
          + `поэтому ребро уходит ${o.right ? 'вправо' : 'влево'}: алгоритм «${ALGORITHM_BY_ID[id].name}».`,
        alg: { id, times: 1 },
        focus: pieceFocus(colors),
      });
    } else {
      step = buildStep('middle', cur, [
        { label: 'Поверните кубик', moves: Y_ROTS[o.r] },
        { label: ALGORITHM_BY_ID['middle-right'].name, moves: ALG.middleRight },
      ], {
        title: 'Достаём ребро',
        goal: `Достаньте ${nameOf(o.colors)} из среднего слоя наверх`,
        explain: 'Ребро застряло в среднем слое не на своём месте (или перевёрнуто), а наверху подходящих рёбер нет. '
          + 'Держите его справа спереди и сделайте «Ребро вправо» — оно поднимется наверх, и его можно будет поставить правильно.',
        alg: { id: 'middle-right', times: 1 },
        focus: pieceFocus(o.colors),
      });
    }
    steps.push(step);
    cur = step.after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 5. Жёлтый крест

const TOP_EDGE_FACELETS = [1, 3, 5, 7]; // UB, UL, UR, UF

function yellowUp(state, ctx) {
  return TOP_EDGE_FACELETS.filter((i) => state[i] === ctx.last);
}

const topStickersFocus = (ctx) => (before, after) => ({
  colors: [ctx.last],
  before: TOP_EDGE_FACELETS.filter((i) => before[i] === ctx.last).concat(4),
  after: TOP_EDGE_FACELETS.filter((i) => after[i] === ctx.last).concat(4),
});

function solveYellowCross(state, ctx) {
  const steps = [];
  let cur = state;
  const yName = INSTR[ctx.last];
  const crossName = `${cap(nom(ctx.last))} крест`;
  for (let guard = 0; guard < 4; guard++) {
    const up = yellowUp(cur, ctx);
    if (up.length === 4) break;
    let turn = [];
    let meta;
    if (up.length === 0) {
      meta = {
        title: `${crossName}: точка`,
        goal: `Сделайте из ${F_INS[ctx.last]} «точки» «уголок»`,
        explain: `Сверху ${nom(ctx.last)} только центр: ни одно ребро не смотрит ${yName} вверх — это «точка» (на углы пока не смотрим). `
          + `Алгоритм F R U R' U' F' поднимет два ребра ${yName} вверх — получится «уголок».`,
      };
    } else if (up.length === 2) {
      const adjacent = !((up[0] === 1 && up[1] === 7) || (up[0] === 3 && up[1] === 5));
      const want = adjacent ? '1,3' : '3,5';
      let t = -1;
      for (let k = 0; k < 4; k++) {
        if (yellowUp(applyMoves(cur, U_TURNS[k]), ctx).join(',') === want) { t = k; break; }
      }
      if (t < 0) throw new SolveError('Не удалось собрать жёлтый крест.');
      turn = U_TURNS[t];
      meta = adjacent ? {
        title: `${crossName}: уголок`,
        goal: 'Сделайте из «уголка» «палочку»',
        explain: `Два ${PL_GEN[ctx.last]} ребра вместе с центром образуют «уголок». `
          + (t ? 'Поверните верх, чтобы уголок был слева и сзади, и сделайте алгоритм' : 'Уголок уже слева и сзади: сразу сделайте алгоритм')
          + ' — получится «палочка».',
      } : {
        title: `${crossName}: палочка`,
        goal: `Сделайте из «палочки» ${nom(ctx.last)} крест`,
        explain: `Два ${PL_GEN[ctx.last]} ребра стоят в линию с центром — «палочка». `
          + (t ? 'Поверните верх, чтобы палочка лежала горизонтально (слева направо), и сделайте алгоритм'
            : 'Палочка уже лежит горизонтально (слева направо): сразу сделайте алгоритм')
          + ' — получится крест.',
      };
    } else {
      throw new SolveError('Сверху нечётное число рёбер нужного цвета — такой кубик собрать нельзя. Проверьте цвета.');
    }
    const step = buildStep('yellowCross', cur, [
      { label: 'Поверните верх', moves: turn },
      { label: ALGORITHM_BY_ID['yellow-cross'].name, moves: ALG.yellowCross },
    ], { ...meta, alg: { id: 'yellow-cross', times: 1 }, focus: topStickersFocus(ctx) });
    steps.push(step);
    cur = step.after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 6. Жёлтые рёбра

const TOP_SIDE = { F: 19, R: 10, B: 46, L: 37 }; // боковая наклейка верхнего ребра
const TOP_EDGE_PAIRS = { F: [7, 19], R: [5, 10], B: [1, 46], L: [3, 37] };

function topEdgesCorrect(state) {
  const out = {};
  for (const f of ['F', 'R', 'B', 'L']) out[f] = state[TOP_SIDE[f]] === state[CENTERS[f]];
  return out;
}

function topEdgesSolved(state) {
  const c = topEdgesCorrect(state);
  return c.F && c.R && c.B && c.L;
}

/** Фокус на верхних рёбрах, которые стоят на гранях faces в положении held. */
function edgesFocus(ctx, held, faces) {
  const pairs = faces.map((f) => [held[TOP_EDGE_PAIRS[f][0]], held[TOP_EDGE_PAIRS[f][1]]]);
  const find = (s) => pairs.flatMap(([a, b]) => locateEdge(s, a, b));
  const colors = [ctx.last, ...new Set(pairs.map((p) => p[1]))];
  return (before, after) => ({ colors, before: find(before), after: find(after) });
}

function uAlignment(state) {
  for (let t = 0; t < 4; t++) if (topEdgesSolved(applyMoves(state, U_TURNS[t]))) return t;
  return -1;
}

/** Повороты верха, после которых два соседних ребра совпадают с центрами: [t, пара]. */
function adjacentPairs(state) {
  const out = [];
  for (let t = 0; t < 4; t++) {
    const c = topEdgesCorrect(applyMoves(state, U_TURNS[t]));
    const n = [c.F, c.R, c.B, c.L].filter(Boolean).length;
    if (n !== 2) continue;
    for (const [a, b] of [['B', 'R'], ['R', 'F'], ['F', 'L'], ['L', 'B']]) if (c[a] && c[b]) out.push({ t, pair: [a, b] });
  }
  return out;
}

function solveYellowEdges(state, ctx) {
  const steps = [];
  let cur = state;
  const algName = ALGORITHM_BY_ID['yellow-edges'].name;
  const algText = ALGORITHM_BY_ID['yellow-edges'].moves;
  for (let guard = 0; guard < 4; guard++) {
    if (topEdgesSolved(cur)) break;
    const t0 = uAlignment(cur);
    if (t0 >= 0) {
      steps.push(buildStep('yellowEdges', cur, [{ label: 'Совместите верх', moves: U_TURNS[t0] }], {
        title: 'Совместите верх',
        goal: 'Поверните верх, чтобы цвета рёбер совпали с центрами',
        explain: `${cap(PL_NOM[ctx.last])} рёбра уже стоят в правильном порядке — достаточно повернуть верхний слой.`,
        focus: edgesFocus(ctx, cur, ['F', 'R', 'B', 'L']),
      }));
      cur = steps[steps.length - 1].after;
      continue;
    }
    const adj = adjacentPairs(cur);
    if (adj.length) {
      // держим два совпавших соседних ребра сзади и справа
      let best = null;
      for (const { t } of adj) {
        for (let r = 0; r < 4; r++) {
          const s = applyMoves(cur, [...Y_ROTS[r], ...U_TURNS[t]]);
          const c = topEdgesCorrect(s);
          if (!(c.B && c.R)) continue;
          const s2 = applyMoves(s, ALG.yellowEdges);
          const fin = uAlignment(s2);
          if (fin < 0) continue;
          const cost = (t ? 1 : 0) * 10 + (fin ? 1 : 0) * 10 + QUARTERS[r];
          if (!best || cost < best.cost) best = { r, t, fin, cost };
        }
      }
      if (!best) throw new SolveError('Не удалось собрать жёлтые рёбра.');
      const s = applyMoves(cur, [...Y_ROTS[best.r], ...U_TURNS[best.t]]);
      const pairFaces = ['B', 'R'];
      const pairColors = pairFaces.map((f) => s[TOP_SIDE[f]]);
      steps.push(buildStep('yellowEdges', cur, [
        { label: 'Поверните кубик', moves: Y_ROTS[best.r] },
        { label: 'Совместите два ребра', moves: U_TURNS[best.t] },
        { label: algName, moves: ALG.yellowEdges },
        { label: 'Совместите верх', moves: U_TURNS[best.fin] },
      ], {
        title: 'Меняем два ребра местами',
        goal: `Совместите боковые цвета всех ${PL_GEN[ctx.last]} рёбер с центрами`,
        explain: (best.t
          ? `Поверните верх так, чтобы два соседних ребра (с ${F_INS[pairColors[0]]} и ${F_INS[pairColors[1]]} наклейками) совпали с центрами, `
            + 'и держите их сзади и справа. '
          : `Два соседних ребра (с ${F_INS[pairColors[0]]} и ${F_INS[pairColors[1]]} наклейками) уже совпадают с центрами — `
            + 'держите их сзади и справа. ')
          + `Алгоритм ${algText} и поворот верха поменяют местами два других ребра.`,
        alg: { id: 'yellow-edges', times: 1 },
        focus: edgesFocus(ctx, s, pairFaces),
      }));
      cur = steps[steps.length - 1].after;
      continue;
    }
    // Совпадают только противоположные рёбра: алгоритм один раз, чтобы получить соседние
    let best = null;
    for (let t = 0; t < 4; t++) {
      const c = topEdgesCorrect(applyMoves(cur, U_TURNS[t]));
      const fb = c.F && c.B; const lr = c.L && c.R;
      if (!fb && !lr) continue;
      for (let r = 0; r < 4; r++) {
        const s = applyMoves(cur, [...Y_ROTS[r], ...U_TURNS[t]]);
        const s2 = applyMoves(s, ALG.yellowEdges);
        const nextAdj = adjacentPairs(s2);
        if (uAlignment(s2) < 0 && !nextAdj.length) continue;
        const nextCost = nextAdj.length ? Math.min(...nextAdj.map((a) => (a.t ? 1 : 0))) : 0;
        const cost = ((t ? 1 : 0) + nextCost) * 10 + QUARTERS[r];
        if (!best || cost < best.cost) best = { r, t, cost };
      }
    }
    if (!best) throw new SolveError('Не удалось собрать жёлтые рёбра.');
    const s = applyMoves(cur, [...Y_ROTS[best.r], ...U_TURNS[best.t]]);
    const cc = topEdgesCorrect(s);
    const faces = cc.F && cc.B ? ['F', 'B'] : ['L', 'R'];
    steps.push(buildStep('yellowEdges', cur, [
      { label: 'Поверните кубик', moves: Y_ROTS[best.r] },
      { label: 'Совместите два ребра', moves: U_TURNS[best.t] },
      { label: algName, moves: ALG.yellowEdges },
    ], {
      title: `${cap(PL_NOM[ctx.last])} рёбра: подготовка`,
      goal: 'Сделайте так, чтобы совпали два соседних ребра',
      explain: 'Сейчас с центрами могут совпасть только два противоположных ребра. '
        + (best.t ? 'Поверните верх, чтобы они совпали' : 'Они уже совпадают')
        + ` (${faces[0] === 'F' ? 'спереди и сзади' : 'слева и справа'})`
        + (best.t ? ', и сделайте' : ' — сделайте')
        + ` алгоритм ${algText} один раз: после этого найдутся два соседних совпадающих ребра.`
        + (best.r ? ' Подойдёт любая сторона, но если держать кубик так, дальше понадобится меньше ходов.' : ''),
      alg: { id: 'yellow-edges', times: 1 },
      focus: edgesFocus(ctx, s, faces),
    }));
    cur = steps[steps.length - 1].after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 7. Расстановка жёлтых углов

function cornerInHome(state, k) {
  const have = CORNERS[k].map((i) => state[i]).sort().join('');
  const want = CORNERS[k].map((i) => state[CENTER_OF_INDEX[i]]).sort().join('');
  return have === want;
}

function topCornersHome(state) {
  return [0, 1, 2, 3].filter((k) => cornerInHome(state, k));
}

/**
 * Поиск по {y, y', y2, ALG}: как держать кубик перед алгоритмом и сколько всего
 * применений нужно. Если один угол уже на месте, его держат справа спереди сверху.
 */
function cornersPosPlan(state, depth = 3) {
  const home = topCornersHome(state);
  if (home.length === 4) return { algs: 0, first: null, cost: 0 };
  if (depth === 0) return null;
  let best = null;
  for (let r = 0; r < 4; r++) {
    const held = applyMoves(state, Y_ROTS[r]);
    if (home.length && !cornerInHome(held, 0)) continue;
    const rest = cornersPosPlan(applyMoves(held, ALG.cornersPos), depth - 1);
    if (!rest) continue;
    const cost = 100 + rest.cost + QUARTERS[r];
    if (!best || cost < best.cost) best = { algs: 1 + rest.algs, first: r, cost };
  }
  return best;
}

function solveYellowCornersPos(state, ctx) {
  const steps = [];
  let cur = state;
  const algName = ALGORITHM_BY_ID['yellow-corners-pos'].name;
  let prevKept = null;
  for (let guard = 0; guard < 4; guard++) {
    const home = topCornersHome(cur);
    if (home.length === 4) break;
    const plan = cornersPosPlan(cur);
    if (!plan) throw new SolveError('Не удалось расставить жёлтые углы. Проверьте цвета.');
    const held = applyMoves(cur, Y_ROTS[plan.first]);
    const keptColors = CORNERS[0].map((i) => held[i]);
    const keptCorrect = cornerInHome(held, 0);
    const lastSorted = [ctx.last, ...keptColors.filter((c) => c !== ctx.last)];
    let explain;
    if (!keptCorrect) {
      explain = `Ни один ${nom(ctx.last)} угол не стоит на своём месте. Сделайте алгоритм один раз — `
        + 'после этого один из углов встанет на место.'
        + (plan.first ? ' Подойдёт любая сторона, но если держать кубик так, дальше понадобится меньше повторов.' : '');
    } else if (prevKept && prevKept === keptColors.slice().sort().join('') && plan.first === 0) {
      explain = 'Углы поменялись по кругу, но ещё не встали на места. Держите кубик так же и повторите алгоритм.';
    } else {
      explain = `${cap(nameOf(lastSorted))} уже на своём месте: его цвета совпадают с тремя центрами рядом `
        + '(повёрнут он или нет — неважно). Держите его справа спереди сверху и сделайте алгоритм: '
        + 'этот угол останется на месте, а три других поменяются по кругу.';
    }
    prevKept = keptCorrect ? keptColors.slice().sort().join('') : null;
    const step = buildStep('yellowCornersPos', cur, [
      { label: 'Поверните кубик', moves: Y_ROTS[plan.first] },
      { label: algName, moves: ALG.cornersPos },
    ], {
      title: `${cap(PL_NOM[ctx.last])} углы на места`,
      goal: `Поставьте все ${PL_NOM[ctx.last]} углы на свои места`,
      explain,
      alg: { id: 'yellow-corners-pos', times: 1 },
      focus: pieceFocus(lastSorted),
    });
    steps.push(step);
    cur = step.after;
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 8. Разворот жёлтых углов

const ORIENT_WARNING = 'Низ временно разберётся — это нормально. Не поворачивайте кубик целиком, пока все углы не развернутся.';

function solveYellowCornersOrient(state, ctx) {
  const steps = [];
  let cur = state;
  const algName = ALGORITHM_BY_ID['yellow-corners-orient'].name;
  const isBad = (s, k) => s[CORNERS[k][0]] !== ctx.last;
  const total = [0, 1, 2, 3].filter((k) => isBad(state, k)).length;
  let first = true;
  let done = 0;
  for (let guard = 0; guard < 6; guard++) {
    if (![0, 1, 2, 3].some((k) => isBad(cur, k))) break;
    let pick = -1;
    for (const k of [0, 1, 2, 3]) {
      const s = applyMoves(cur, first ? Y_ROTS[k] : U_TURNS[k]);
      if (isBad(s, 0) && (pick < 0 || QUARTERS[k] < QUARTERS[pick])) pick = k;
    }
    if (pick < 0) throw new SolveError('Не удалось развернуть жёлтые углы.');
    const setup = first ? Y_ROTS[pick] : U_TURNS[pick];
    let s = applyMoves(cur, setup);
    const colors = CORNERS[0].map((i) => s[i]);
    const focusColors = [ctx.last, ...colors.filter((c) => c !== ctx.last)];
    let n = 0;
    while (n < 6 && isBad(s, 0)) { s = applyMoves(s, ALG.cornersOrient); n++; }
    if (isBad(s, 0)) throw new SolveError('Не удалось развернуть жёлтый угол. Проверьте цвета.');
    done += 1;
    const step = buildStep('yellowCornersOrient', cur, [
      { label: first ? 'Поверните кубик' : 'Подведите угол (только верх)', moves: setup },
      { label: `${algName} ×${n}`, moves: repeat(ALG.cornersOrient, n) },
    ], {
      title: `Разворот угла ${done} из ${total}`,
      goal: `Разверните ${nameOf(focusColors)} ${INSTR[ctx.last]} вверх`,
      explain: (first
        ? `Держите угол, у которого ${nom(ctx.last)} цвет смотрит не вверх, справа спереди сверху `
        : 'Поворачивая только верх (U), подведите следующий неправильный угол справа спереди сверху ')
        + `и повторяйте R' D' R D, пока ${fem(ctx.last)} наклейка не окажется сверху — здесь ${timesWord(n)}. `
        + ORIENT_WARNING,
      alg: { id: 'yellow-corners-orient', times: n },
      focus: pieceFocus(focusColors),
    });
    steps.push(step);
    cur = step.after;
    first = false;
  }
  if (!isSolved(cur)) {
    let t = -1;
    for (let k = 1; k < 4; k++) if (isSolved(applyMoves(cur, U_TURNS[k]))) { t = k; break; }
    if (t < 0) throw new SolveError('Не удалось завершить сборку. Проверьте цвета.');
    steps.push(buildStep('yellowCornersOrient', cur, [{ label: 'Совместите верх', moves: U_TURNS[t] }], {
      title: 'Последний поворот верха',
      goal: 'Поверните верх — и кубик соберётся!',
      explain: 'Все углы развёрнуты, низ снова собрался сам. Осталось повернуть верхний слой, чтобы его цвета совпали с центрами.',
      focus: (before, after) => ({
        colors: [ctx.last],
        before: [0, 1, 2, 3, 4, 5, 6, 7, 8],
        after: [0, 1, 2, 3, 4, 5, 6, 7, 8],
      }),
    }));
  }
  return steps;
}

// ---------------------------------------------------------------------------
// Сборка по этапам

const STAGE_SOLVERS = {
  orient: solveOrient,
  daisy: solveDaisy,
  cross: solveCross,
  corners: solveCorners,
  middle: solveMiddle,
  yellowCross: solveYellowCross,
  yellowEdges: solveYellowEdges,
  yellowCornersPos: solveYellowCornersPos,
  yellowCornersOrient: solveYellowCornersOrient,
};

function runStage(state, stageId, ctx) {
  if (stageId !== 'orient' && doneAt(state, stageId, ctx)) return [];
  const steps = STAGE_SOLVERS[stageId](state, ctx);
  const end = steps.length ? steps[steps.length - 1].after : state;
  if (!doneAt(end, stageId, ctx)) {
    throw new SolveError(`Не удалось выполнить этап «${STAGE_TITLE[stageId]}». Проверьте, правильно ли введены цвета.`);
  }
  return steps;
}

/**
 * Полное решение методом для начинающих.
 * → { ok, error?, steps, moveCount }  (moveCount — без поворотов всего кубика)
 */
export function solveBeginner(state, options = {}) {
  const firstColor = firstOf(options);
  const error = checkCube(state, firstColor);
  if (error) return { ok: false, error, steps: [], moveCount: 0 };
  if (isSolved(state)) return { ok: true, steps: [], moveCount: 0 };
  const ctx = makeCtx(state, firstColor);
  try {
    const steps = [];
    let cur = state;
    for (const id of STAGE_IDS) {
      for (const step of runStage(cur, id, ctx)) {
        steps.push(step);
        cur = step.after;
      }
    }
    if (!isSolved(cur)) throw new SolveError('Не удалось собрать кубик. Проверьте, правильно ли введены цвета.');
    const moveCount = steps.reduce((n, s) => n + countMoves(s.moves), 0);
    return { ok: true, steps, moveCount };
  } catch (e) {
    if (e instanceof SolveError) return { ok: false, error: e.message, steps: [], moveCount: 0 };
    throw e;
  }
}

/**
 * Шаги одного этапа. Прежние этапы должны быть уже выполнены (иначе — ошибка с
 * понятным текстом). Если кубик держат не жёлтым вверх, первым идёт шаг «orient».
 * Уже выполненный этап → [].
 */
export function solveStage(state, stageId, options = {}) {
  const firstColor = firstOf(options);
  if (!STAGE_IDS.includes(stageId)) throw new Error('Неизвестный этап: ' + stageId);
  const error = checkCube(state, firstColor);
  if (error) throw new Error(error);
  const ctx = makeCtx(state, firstColor);
  try {
    if (stageId === 'orient') return runStage(state, 'orient', ctx);
    const order = STAGE_IDS.indexOf(stageId);
    for (let i = 1; i < order; i++) {
      if (!doneAt(state, STAGE_IDS[i], ctx)) {
        throw new Error(`Сначала выполните этап «${STAGE_TITLE[STAGE_IDS[i]]}».`);
      }
    }
    if (doneAt(state, stageId, ctx)) return [];
    const pre = runStage(state, 'orient', ctx);
    const start = pre.length ? pre[0].after : state;
    return [...pre, ...runStage(start, stageId, ctx)];
  } catch (e) {
    if (e instanceof SolveError) throw new Error(e.message);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Тренировка этапа

const ROT_CONJ = new Map();
function conjugate(rot, move) {
  // ход move после поворота rot = ход m' до поворота: [rot, move] ≡ [m', rot]
  const key = rot + ' ' + move;
  let m = ROT_CONJ.get(key);
  if (m) return m;
  const label = Array.from({ length: 54 }, (_, i) => String.fromCharCode(48 + i)).join('');
  const target = applyMoves(label, [rot, move]);
  for (const f of ['U', 'R', 'F', 'D', 'L', 'B']) {
    for (const cand of [f, f + "'", f + '2']) {
      if (applyMoves(label, [cand, rot]) === target) { m = cand; break; }
    }
    if (m) break;
  }
  ROT_CONJ.set(key, m);
  return m;
}

const ROTATION_WORDS = (() => {
  // кратчайшая запись каждой из 24 ориентаций поворотами x / y / z
  const label = Array.from({ length: 54 }, (_, i) => String.fromCharCode(48 + i)).join('');
  const words = new Map([[label, []]]);
  let frontier = [label];
  const gens = ['z2', 'y', "y'", 'y2', 'z', "z'", 'x', "x'", 'x2'];
  while (frontier.length) {
    const next = [];
    for (const s of frontier) {
      for (const g of gens) {
        const t = applyMove(s, g);
        if (!words.has(t)) { words.set(t, [...words.get(s), g]); next.push(t); }
      }
    }
    frontier = next;
  }
  return { label, words };
})();

/** Ходы с поворотами → те же ходы гранями + повороты в конце (короткой записью). */
function rotationsToEnd(moves) {
  const out = [];
  const rots = [];
  for (const m of moves) {
    if (isRotation(m)) { rots.push(m); continue; }
    let f = m;
    for (let i = rots.length - 1; i >= 0; i--) f = conjugate(rots[i], f);
    out.push(f);
  }
  const orient = applyMoves(ROTATION_WORDS.label, rots);
  return [...simplifyMoves(out), ...ROTATION_WORDS.words.get(orient)];
}

/**
 * Кубик в начале этапа stageId: случайный скрамбл, решение, состояние перед первым
 * шагом этапа (прежние этапы выполнены, этот — нет).
 * → { state, scramble, setup }; applyMoves(SOLVED, setup) === state.
 */
export function practiceState(stageId, rng = Math.random) {
  const order = STAGE_IDS.indexOf(stageId);
  if (order < 0) throw new Error('Неизвестный этап: ' + stageId);
  for (let attempt = 0; attempt < 100; attempt++) {
    const scramble = randomScramble(25, rng);
    const scrambled = applyMoves(SOLVED, scramble);
    if (stageId === 'orient') {
      if (stageDone(scrambled, 'orient')) continue;
      return { state: scrambled, scramble, setup: scramble.slice() };
    }
    const res = solveBeginner(scrambled);
    if (!res.ok) continue;
    const i = res.steps.findIndex((s) => s.stage === stageId);
    if (i < 0) continue;
    const state = res.steps[i].before;
    if (stageDone(state, stageId)) continue;
    if (order > 1 && !stageDone(state, STAGE_IDS[order - 1])) continue;
    if (!stageDone(state, 'orient')) continue;
    const setup = rotationsToEnd([...scramble, ...res.steps.slice(0, i).flatMap((s) => s.moves)]);
    return { state, scramble, setup };
  }
  throw new Error('Не удалось подобрать кубик для тренировки этапа.');
}
