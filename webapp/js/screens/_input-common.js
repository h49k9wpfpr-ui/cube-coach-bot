// Общее для экранов ввода своего кубика (/cube, /cube/scan, /cube/manual):
// порядок граней и как держать кубик, картинка-подсказка, палитра со счётчиками «7/9»,
// крупный редактор одной грани, чипы граней, список ошибок проверки и лист выбора режима.
// Модуль не трогает DOM при импорте: стили вставляются при первом вызове ensureStyles().

import { h, icon, sheet } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { saveCube, getSettings, get, set, remove } from '../core/storage.js';
import { COLOR_INFO } from '../cube/colors.js';
import { FACES, COLORS, CENTERS, SOLVED, isSolved, isWellFormed, applyMoves } from '../cube/model.js';
import { validateState, colorCounts } from '../cube/validate.js';

/** Символ «цвет не задан» внутри состояния (не цвет: validate и CubeNet рисуют его серым). */
export const UNKNOWN = '.';

/**
 * Порядок граней при вводе (docs/SCREENS.md). Ввод — в модельной ориентации
 * «белый сверху, зелёный к себе»: картинка грани в таком положении совпадает с порядком
 * наклеек модели idx(face, row, col).
 *   front — центр, который смотрит на вас (в камеру), top — центр сверху,
 *   right — центр справа (только для картинки), place — где эта грань в исходном положении,
 *   how — как повернуть кубик из предыдущего шага, fromStart — из исходного положения.
 */
export const FACE_STEPS = Object.freeze([
  {
    face: 'F', front: 'g', top: 'w', right: 'r', place: 'Перед',
    how: 'Это исходное положение — с него и начнём.',
    fromStart: 'Это исходное положение.',
  },
  {
    face: 'R', front: 'r', top: 'w', right: 'b', place: 'Справа',
    how: 'Поверните кубик влево — правая грань окажется перед вами.',
    fromStart: 'Из исходного положения поверните кубик влево.',
  },
  {
    face: 'B', front: 'b', top: 'w', right: 'o', place: 'Сзади',
    how: 'Ещё раз поверните кубик влево.',
    fromStart: 'Из исходного положения разверните кубик задом наперёд.',
  },
  {
    face: 'L', front: 'o', top: 'w', right: 'g', place: 'Слева',
    how: 'И ещё раз влево.',
    fromStart: 'Из исходного положения поверните кубик вправо.',
  },
  {
    face: 'U', front: 'w', top: 'b', right: 'r', place: 'Верх',
    how: 'Верните зелёный к себе и наклоните верх кубика к себе.',
    fromStart: 'Из исходного положения наклоните верх кубика к себе.',
  },
  {
    face: 'D', front: 'y', top: 'g', right: 'r', place: 'Низ',
    how: 'Верните зелёный к себе и наклоните низ кубика к себе.',
    fromStart: 'Из исходного положения наклоните низ кубика к себе.',
  },
]);

export const STEP_OF_FACE = Object.freeze(Object.fromEntries(FACE_STEPS.map((s, k) => [s.face, k])));

/** Центры стандартного кубика по граням (как в таблице порядка). */
export const CENTER_COLOR = Object.freeze(Object.fromEntries(FACE_STEPS.map((s) => [s.face, s.front])));

// Какая грань модели сверху и справа, когда грань шага смотрит на вас.
const STEP_AROUND = { F: ['U', 'R'], R: ['U', 'B'], B: ['U', 'L'], L: ['U', 'F'], U: ['B', 'R'], D: ['F', 'R'] };

/**
 * Шаг таблицы с цветами центров из state (для кубиков с нестандартной раскраской):
 * front/top/right берутся из центров state, если они заданы, иначе — по таблице.
 */
export function stepFor(k, state = null) {
  const s = FACE_STEPS[k];
  if (!state) return s;
  const col = (f) => (COLORS.includes(state[CENTERS[f]]) ? state[CENTERS[f]] : CENTER_COLOR[f]);
  const [top, right] = STEP_AROUND[s.face];
  return { ...s, front: col(s.face), top: col(top), right: col(right) };
}

/** Цвета, у которых буква на наклейке белая. */
const DARK_COLORS = new Set(['r', 'g', 'b']);
const UNKNOWN_HEX = '#c9ccd1';

/* ───────────────────────── Работа с состоянием ───────────────────────── */

export const faceOf = (i) => FACES[Math.floor(i / 9)];
export const faceBase = (face) => FACES.indexOf(face) * 9;
export const faceIndices = (face) => Array.from({ length: 9 }, (_, k) => faceBase(face) + k);
export const isColor = (c) => COLORS.includes(c);

const centerOf = (from, face) => (from && isColor(from[CENTERS[face]]) ? from[CENTERS[face]] : CENTER_COLOR[face]);

/** Пустой кубик: известны только центры (из from, если заданы, иначе по таблице). */
export function emptyState(from = null) {
  let s = '';
  for (const face of FACES) s += UNKNOWN.repeat(4) + centerOf(from, face) + UNKNOWN.repeat(4);
  return s;
}

/** Собранный кубик с центрами из from (или стандартный). */
export function solvedLike(from = null) {
  let s = '';
  for (const face of FACES) s += centerOf(from, face).repeat(9);
  return s;
}

export function setSticker(state, i, c) {
  return state.slice(0, i) + c + state.slice(i + 1);
}

export function unknownIndices(state) {
  const out = [];
  for (let i = 0; i < state.length; i++) if (!isColor(state[i])) out.push(i);
  return out;
}

export function faceFilled(state, face) {
  return faceIndices(face).filter((i) => isColor(state[i])).length;
}

/** Строка из 54 символов, где каждый — цвет или «не задан». */
export function isDraftState(s) {
  return typeof s === 'string' && s.length === 54 && [...s].every((c) => isColor(c) || c === UNKNOWN);
}

/** Шесть центров заданы и все разного цвета. */
export function centresOk(state) {
  const cs = FACES.map((f) => state[CENTERS[f]]);
  return cs.every(isColor) && new Set(cs).size === 6;
}

/** Центры стоят как на обычном кубике в положении ввода (белый сверху, зелёный к себе). */
export function centresStandard(state) {
  return FACES.every((f) => state[CENTERS[f]] === CENTER_COLOR[f]);
}

/** То же состояние, но центры — как на обычном кубике (остальные клетки не трогаем). */
export function withStandardCentres(state) {
  let s = state;
  for (const f of FACES) s = s.slice(0, CENTERS[f]) + CENTER_COLOR[f] + s.slice(CENTERS[f] + 1);
  return s;
}

// Перестановки рисунка грани 3×3: new[k] = old[perm[k]] (центр на месте).
// Повороты — по часовой стрелке, если смотреть на рисунок (как в validate.js).
const FACE_TRANSFORMS = [
  { kind: 'rotate', quarter: 1, src: (r, c) => [2 - c, r] },
  { kind: 'rotate', quarter: 2, src: (r, c) => [2 - r, 2 - c] },
  { kind: 'rotate', quarter: 3, src: (r, c) => [c, 2 - r] },
  { kind: 'mirror', src: (r, c) => [r, 2 - c] },
  { kind: 'mirror', src: (r, c) => [2 - r, c] },
  { kind: 'mirror', src: (r, c) => [c, r] },
  { kind: 'mirror', src: (r, c) => [2 - c, 2 - r] },
].map((t) => ({
  ...t,
  perm: Array.from({ length: 9 }, (_, k) => {
    const [r, c] = t.src(Math.floor(k / 3), k % 3);
    return r * 3 + c;
  }),
}));

export function transformFace(state, face, transform) {
  const base = faceBase(face);
  let grid = '';
  for (let k = 0; k < 9; k++) grid += state[base + transform.perm[k]];
  return state.slice(0, base) + grid + state.slice(base + 9);
}

/** Повернуть рисунок грани на quarter четвертей по часовой стрелке. */
export function rotateFace(state, face, quarter = 1) {
  const q = ((quarter % 4) + 4) % 4;
  if (!q) return state;
  return transformFace(state, face, FACE_TRANSFORMS[q - 1]);
}

/**
 * Для ошибок face-rotated / face-mirrored: как одним касанием исправить грань.
 * → { face, kind: 'rotate' | 'mirror', state } или null, если исправление не нашлось.
 */
export function suggestFaceFix(state, err) {
  if (!err || (err.code !== 'face-rotated' && err.code !== 'face-mirrored')) return null;
  if (!err.facelets || !err.facelets.length) return null;
  const face = faceOf(err.facelets[0]);
  const want = err.code === 'face-rotated' ? 'rotate' : 'mirror';
  const ordered = [...FACE_TRANSFORMS.filter((t) => t.kind === want), ...FACE_TRANSFORMS.filter((t) => t.kind !== want)];
  for (const t of ordered) {
    const fixed = transformFace(state, face, t);
    if (fixed !== state && validateState(fixed).ok) return { face, kind: t.kind, state: fixed, perm: t.perm };
  }
  return null;
}

const IDENTITY = Object.freeze({ kind: 'same', perm: [0, 1, 2, 3, 4, 5, 6, 7, 8] });

function placeBlock(state, face, fromState, fromFace, transform) {
  const base = faceBase(face);
  const src = faceBase(fromFace);
  let grid = '';
  for (let k = 0; k < 9; k++) grid += fromState[src + transform.perm[k]];
  return state.slice(0, base) + grid + state.slice(base + 9);
}

/**
 * Сканер: две грани сняты повёрнутыми (или зеркально) либо перепутаны местами, а цвета
 * распознаны верно — тогда кубик не сходится из-за ориентации граней, а не из-за света.
 * Ищем пару граней и их повороты/отражения (swap — ещё и поменяв их местами), при которых
 * кубик сходится. Ответ один → { faces: [A, B], swap, kinds: [kindA, kindB], moves: [{face, from, perm}], state },
 * иначе null (нет ответа или ответов несколько — пусть решит человек).
 * Порядок поиска: сначала без обмена граней; обмен — только если swap = true.
 */
export function suggestFacePairFix(state, { swap = false } = {}) {
  if (!isWellFormed(state) || validateState(state).ok) return null;
  const found = new Map();
  const consider = (a, b, ta, tb, swapped) => {
    let next = placeBlock(state, a, state, swapped ? b : a, ta);
    next = placeBlock(next, b, state, swapped ? a : b, tb);
    if (next === state || found.has(next) || !validateState(next).ok) return;
    found.set(next, {
      faces: [a, b], swap: swapped, kinds: [ta.kind, tb.kind],
      moves: [{ face: a, from: swapped ? b : a, perm: ta.perm }, { face: b, from: swapped ? a : b, perm: tb.perm }],
      state: next,
    });
  };
  for (let x = 0; x < 6; x++) {
    for (let y = x + 1; y < 6; y++) {
      const a = FACES[x];
      const b = FACES[y];
      for (const ta of FACE_TRANSFORMS) for (const tb of FACE_TRANSFORMS) consider(a, b, ta, tb, false);
    }
  }
  if (found.size === 0 && swap) {
    const all = [IDENTITY, ...FACE_TRANSFORMS];
    for (let x = 0; x < 6; x++) {
      for (let y = x + 1; y < 6; y++) {
        for (const ta of all) for (const tb of all) consider(FACES[x], FACES[y], ta, tb, true);
      }
    }
  }
  return found.size === 1 ? [...found.values()][0] : null;
}

/**
 * Самая частая ошибка ввода — одна клетка не того цвета (одного цвета 10, другого 8).
 * Если ровно одна перекраска делает кубик верным — {i, from, to}, иначе null.
 */
export function suggestStickerFix(state) {
  if (typeof state !== 'string') return null;
  if (!isWellFormed(state) || !centresOk(state)) return null;
  const counts = colorCounts(state);
  const over = COLORS.filter((c) => counts[c] > 9);
  const under = COLORS.filter((c) => counts[c] < 9);
  if (over.length !== 1 || under.length !== 1 || counts[over[0]] !== 10 || counts[under[0]] !== 8) return null;
  let found = null;
  for (let i = 0; i < 54; i++) {
    if (i % 9 === 4 || state[i] !== over[0]) continue;
    if (!validateState(setSticker(state, i, under[0])).ok) continue;
    if (found) return null;
    found = { i, from: over[0], to: under[0] };
  }
  return found;
}

/**
 * Сканер: распознавание держит «по 9 каждого цвета», и одна неверно увиденная клетка может
 * сдвинуть цвет другой (из двух похожих жёлтых одна стала оранжевой). nearest — цвета клеток
 * «как видно на снимке» (classifyStickers().nearest). Если кубик не сходится, а вернуть
 * увиденный цвет одной клетке (и, если нужно, перекрасить ещё одну — единственную, при которой
 * кубик сходится) достаточно, → { state, cells: [{i, from, to}] }, иначе null.
 * locked — клетки, которые человек уже поправил сам (их не трогаем).
 */
export function suggestRecognitionFix(state, nearest, locked = null) {
  if (typeof state !== 'string' || !Array.isArray(nearest) || nearest.length !== 54) return null;
  if (validateState(state).ok) return null;
  const isLocked = (i) => Boolean(locked && locked.has(i));
  let best = null;
  for (let i = 0; i < 54; i++) {
    const want = nearest[i];
    if (i % 9 === 4 || isLocked(i) || !isColor(want) || want === state[i]) continue;
    const one = setSticker(state, i, want);
    const first = { i, from: state[i], to: want };
    if (validateState(one).ok) {
      if (best && best.cells.length === 1) return null; // два разных ответа — не угадываем
      best = { state: one, cells: [first] };
      continue;
    }
    const second = suggestStickerFix(one);
    if (!second || second.i === i || isLocked(second.i)) continue;
    const fixed = setSticker(one, second.i, second.to);
    if (best) {
      if (best.state === fixed || best.cells.length === 1) continue;
      return null; // несколько равных вариантов — пусть человек решит сам
    }
    best = { state: fixed, cells: [first, second] };
  }
  return best;
}

/**
 * Какие клетки подсветить по ошибке: центры не подсвечиваем (на них нет ошибки — они лишь
 * попадают в список «все белые»), кроме ошибок самих центров.
 */
export function errorCells(err) {
  const list = (err && err.facelets) || [];
  if (err && (err.code === 'centers' || err.code === 'centres-standard')) return list.slice();
  const cells = list.filter((i) => i % 9 !== 4);
  return cells.length ? cells : list.slice();
}

/** На какой шаг таблицы перейти, чтобы увидеть клетки (сначала — текущий, если подходит). */
export function stepForCells(cells, current = -1) {
  const steps = new Set(cells.map((i) => STEP_OF_FACE[faceOf(i)]));
  if (steps.has(current)) return current;
  for (let k = 0; k < 6; k++) if (steps.has(k)) return k;
  return -1;
}

/**
 * Ошибки проверки + подсказка «одна клетка не того цвета». Если такая клетка одна, обе ошибки
 * про количество показывают только её (а не все девять клеток лишнего цвета), а ошибка про
 * лишний цвет получает stickerFix — для кнопки «Сделать клетку …».
 */
export function withStickerFix(errors, state) {
  const fix = suggestStickerFix(state);
  if (!fix) return errors;
  let given = false;
  return errors.map((e) => {
    if (e.code !== 'count') return e;
    const out = { ...e, facelets: [fix.i] };
    if (!given && (e.facelets || []).includes(fix.i)) {
      out.stickerFix = fix;
      out.message = String(e.message || '').replace('Проверьте подсвеченные клетки.', 'Похоже, лишняя — подсвеченная клетка.');
      given = true;
    }
    return out;
  });
}

/** «красной», «синей» — клетка (какой?) этого цвета. */
export const cellColorInstr = (c) => COLOR_INFO[c].f.replace(/ая$/, 'ой').replace(/яя$/, 'ей');

/** Не дать второму касанию повторить действие (двойной тап): fn сработает раз в ms. */
export function oncePer(fn, ms = 700) {
  let last = -Infinity;
  return (...args) => {
    const now = performance.now();
    if (now - last < ms) return undefined;
    last = now;
    return fn(...args);
  };
}

/* ───────────────────────── Слова ───────────────────────── */

export function pluralRu(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября',
  'октября', 'ноября', 'декабря'];

/** «сегодня в 14:05», «вчера в 9:30», «12 декабря». */
export function whenText(ts, now = Date.now()) {
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const today = new Date(now);
  const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(d)) / 86400000);
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (days === 0) return `сегодня в ${hm}`;
  if (days === 1) return `вчера в ${hm}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** «зелёный центр» и т. п. */
export const centerName = (c) => `${COLOR_INFO[c].m} центр`;

/* ───────────────────────── Стили ───────────────────────── */

const COMMON_CSS = `
.ic-chips{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px}
.ic-chip{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:60px;min-width:0;
  padding:6px 1px 5px;border:0;border-radius:12px;background:var(--section);color:var(--text);box-shadow:var(--shadow);
  font-size:11px;font-weight:650;line-height:1.1;touch-action:manipulation;transition:background var(--dur),box-shadow var(--dur)}
.ic-chip:active{transform:scale(.96)}
.ic-chip[aria-current="true"]{background:var(--accent-soft);box-shadow:0 0 0 2px var(--accent)}
.ic-chip-label{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--hint)}
.ic-chip[aria-current="true"] .ic-chip-label{color:var(--accent)}
.ic-chip-mark{position:absolute;top:-4px;right:-4px;width:16px;height:16px;border-radius:50%;display:grid;place-items:center;
  background:var(--success);color:#fff;font-size:10px;font-weight:900;box-shadow:0 0 0 2px var(--section)}
.ic-chip-mark.warn{background:var(--danger)}
.ic-chip-mark.check{background:var(--warning);color:#15171a}
.ic-mini{position:relative;display:grid;grid-template-columns:repeat(3,1fr);gap:1.5px;width:30px;height:30px;padding:2px;
  border-radius:7px;background:var(--c3d-body)}
.ic-mini i{border-radius:2px;background:${UNKNOWN_HEX}}
.ic-mini i.ic-mini-c{box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}

.ic-hold{display:flex;gap:12px;align-items:center}
.ic-hold-pic{flex:0 0 auto;width:68px}
.ic-hold-pic svg{width:100%;height:auto;overflow:visible}
.ic-hold-lines{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.ic-hold-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;font-size:15px;line-height:1.3}
.ic-hold-how{font-size:14px;color:var(--hint);line-height:1.35}
.ic-cchip{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:2px 10px 2px 4px;border-radius:999px;
  background:var(--bg2);font-weight:650;font-size:14px;white-space:nowrap}
.ic-cchip .ic-dot{width:20px;height:20px;border-radius:6px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.2)}
.card .ic-cchip,.sheet-box .ic-cchip{background:var(--bg2)}

.ic-face{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;padding:6px;width:min(100%,300px);
  margin:0 auto;border-radius:18px;background:var(--c3d-body);touch-action:manipulation}
.ic-face.sm{width:min(100%,228px);gap:5px;padding:5px;border-radius:15px}
.ic-cell{position:relative;display:grid;place-items:center;width:100%;aspect-ratio:1/1;min-height:44px;margin:0;padding:0;
  border:0;border-radius:12px;background:${UNKNOWN_HEX};color:#15171a;font-weight:800;font-size:22px;line-height:1;
  -webkit-appearance:none;appearance:none;
  background-image:radial-gradient(farthest-corner at 50% 50%,rgba(255,255,255,.14),rgba(255,255,255,0) 55%,rgba(0,0,0,.10));
  box-shadow:inset 0 0 0 1px rgba(255,255,255,.16);transition:transform .12s ease,background-color .15s ease}
.ic-cell:active{transform:scale(.92)}
.ic-cell.dark{color:#fff}
.ic-cell .ic-letter{display:none;pointer-events:none}
.ic-cell.unknown .ic-letter,.labels-on .ic-cell .ic-letter{display:block}
.ic-cell.unknown{color:#4b5059;background-image:repeating-linear-gradient(135deg,rgba(0,0,0,.07) 0 6px,rgba(0,0,0,0) 6px 12px)}
.ic-cell.center::before{content:"";position:absolute;left:50%;top:50%;width:20%;height:20%;margin:-10% 0 0 -10%;border-radius:50%;
  background:rgba(0,0,0,.28);box-shadow:0 0 0 2px rgba(255,255,255,.4);pointer-events:none}
.labels-on .ic-cell.center::before{left:auto;top:8%;right:8%;margin:0;width:14%;height:14%}
/* Выбранная клетка — толстое кольцо акцента снаружи; ошибка — красное кольцо (снаружи, а у выбранной —
   внутри клетки, чтобы оба были видны); сомнение — пунктир внутри (свой элемент, не мешает кольцам). */
.ic-cell.sel{box-shadow:0 0 0 3px var(--c3d-body),0 0 0 7px var(--accent);z-index:3}
.ic-cell .ic-mark{display:none;position:absolute;inset:5px;border-radius:8px;border:2.5px dashed rgba(0,0,0,.55);pointer-events:none}
.ic-cell.doubt .ic-mark{display:block}
.ic-cell.doubt.dark .ic-mark{border-color:rgba(255,255,255,.85)}
.ic-cell.err{z-index:1}
.ic-cell.err.sel{z-index:3}
.ic-cell.err::after{content:"";position:absolute;inset:-2px;border-radius:14px;pointer-events:none;
  box-shadow:0 0 0 2px #fff,0 0 0 5px var(--danger);animation:ic-pulse .9s ease-in-out infinite alternate}
.ic-cell.err.sel::after{inset:0;border-radius:12px;box-shadow:inset 0 0 0 2px #fff,inset 0 0 0 5px var(--danger)}
.ic-cell.err.sel .ic-mark{inset:8px;border-radius:6px}
@keyframes ic-pulse{from{opacity:.55}to{opacity:1}}
.ic-face.ic-in{animation:ic-face-in .32s cubic-bezier(.2,.8,.2,1)}
@keyframes ic-face-in{from{opacity:.2;transform:translateX(28px)}to{opacity:1;transform:none}}
.ic-face.ic-in-back{animation:ic-face-back .32s cubic-bezier(.2,.8,.2,1)}
@keyframes ic-face-back{from{opacity:.2;transform:translateX(-28px)}to{opacity:1;transform:none}}

.ic-pal{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px}
.ic-pal-btn{display:flex;flex-direction:column;align-items:center;gap:5px;min-width:0;min-height:68px;padding:6px 0 4px;border:0;
  border-radius:14px;background:transparent;color:var(--text);touch-action:manipulation}
.ic-pal-btn:active .ic-swatch{transform:scale(.92)}
.ic-swatch{display:grid;place-items:center;width:42px;height:42px;max-width:100%;border-radius:11px;font-weight:800;font-size:16px;
  color:#15171a;box-shadow:inset 0 0 0 1px rgba(0,0,0,.2);transition:transform .12s ease,box-shadow .15s ease}
.ic-swatch.dark{color:#fff}
.ic-pal-btn[aria-pressed="true"] .ic-swatch{box-shadow:inset 0 0 0 1px rgba(0,0,0,.2),0 0 0 3px var(--bg),0 0 0 6px var(--accent)}
.ic-count{font-size:12px;font-weight:700;color:var(--hint);font-variant-numeric:tabular-nums;line-height:1.1}
.ic-count.full{color:var(--success)}
.ic-count.over{color:var(--danger)}

.ic-errors{display:flex;flex-direction:column;gap:0;border-left:4px solid var(--danger)}
.ic-errors.stale{opacity:.6}
.ic-errors-head{display:flex;align-items:center;gap:8px;font-weight:700;font-size:17px;margin-bottom:4px}
.ic-errors-head svg{color:var(--danger);width:22px;height:22px}
.ic-err{display:flex;gap:10px;padding:10px 0 4px;border-top:0.5px solid var(--separator)}
.ic-errors-head + .ic-err{border-top:0}
.ic-err-num{flex:0 0 26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:13px;
  color:var(--danger);background:color-mix(in srgb,var(--danger) 14%,transparent)}
.ic-err-body{flex:1;min-width:0}
.ic-err-text{margin:2px 0 0;font-size:15px;line-height:1.4}
.ic-err-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.ic-err-actions .btn{min-height:44px}
.ic-errors-more{margin-top:6px;border-top:0.5px solid var(--separator);border-radius:0}

.ic-mode{display:flex;flex-direction:column;gap:10px}
.ic-mode-btn{display:flex;align-items:center;gap:14px;width:100%;min-height:76px;padding:14px 16px;border:0;border-radius:16px;
  text-align:left;background:var(--bg2);color:var(--text);touch-action:manipulation;transition:transform var(--dur)}
.ic-mode-btn:active{transform:scale(.98)}
.ic-mode-btn.primary{background:var(--accent);color:var(--accent-text)}
.ic-mode-ico{flex:0 0 44px;height:44px;border-radius:12px;display:grid;place-items:center;font-size:24px;
  background:color-mix(in srgb,var(--text) 8%,transparent)}
.ic-mode-btn.primary .ic-mode-ico{background:color-mix(in srgb,var(--accent-text) 20%,transparent)}
.ic-mode-title{display:block;font-weight:700;font-size:17px;line-height:1.25}
.ic-mode-sub{display:block;margin-top:2px;font-size:14px;line-height:1.35;opacity:.8}
.ic-mode-badge{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:700;vertical-align:2px;
  background:color-mix(in srgb,var(--accent-text) 24%,transparent)}
.ic-sheet-title{margin:0 0 4px;font-size:20px;font-weight:800;line-height:1.25}
.ic-sheet-lead{margin:0 0 14px;color:var(--hint)}

.ic-table{display:flex;flex-direction:column;gap:0}
.ic-trow{display:flex;gap:12px;align-items:center;padding:10px 0;border-top:0.5px solid var(--separator)}
.ic-trow:first-child{border-top:0}
.ic-trow .ic-hold-pic{width:56px}
.ic-tnum{flex:0 0 26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:800;font-size:13px;
  background:var(--accent-soft);color:var(--accent)}
.ic-spinner{width:28px;height:28px;border-radius:50%;border:3px solid var(--accent-soft);border-top-color:var(--accent);
  animation:ic-spin .8s linear infinite}
@keyframes ic-spin{to{transform:rotate(360deg)}}
.ic-busy{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;min-height:160px;color:var(--hint);text-align:center}
.hub .btn-sm,.scr .btn-sm,.man .btn-sm,.scn .btn-sm,.scn-rev .btn-sm,.ic-errors .btn-sm{min-height:44px}
@media (max-width:360px){.ic-chips{gap:4px}.ic-chip{font-size:10px}.ic-chip-label{letter-spacing:-.02em}.ic-pal{gap:2px}}
@media (prefers-reduced-motion:reduce){
  .ic-cell.err::after{animation:none}
  .ic-face.ic-in,.ic-face.ic-in-back{animation:none}
  .ic-spinner{animation-duration:2.4s!important;animation-iteration-count:infinite!important}
}
`;

/**
 * Вставить стили группы один раз: <style id="scr-input">. Каждый экран добавляет свой кусок
 * (key — имя куска), повторно кусок не добавляется.
 */
export function ensureStyles(key = 'common', css = COMMON_CSS) {
  if (key !== 'common') ensureStyles('common', COMMON_CSS);
  let st = document.getElementById('scr-input');
  if (!st) {
    st = document.createElement('style');
    st.id = 'scr-input';
    st.dataset.parts = '';
    document.head.appendChild(st);
  }
  const have = st.dataset.parts ? st.dataset.parts.split(',') : [];
  if (have.includes(key)) return;
  st.appendChild(document.createTextNode(css));
  st.dataset.parts = [...have, key].join(',');
}

/* ───────────────────────── Мелкие элементы ───────────────────────── */

/** Цветной квадратик с понятным цветом (без подписи). */
export function dot(c, cls = 'ic-dot') {
  return h('span', { class: cls, style: { background: COLOR_INFO[c] ? COLOR_INFO[c].hex : UNKNOWN_HEX }, 'aria-hidden': 'true' });
}

/** Чип «● зелёный». */
export function colorChip(c, text = COLOR_INFO[c].m) {
  return h('span', { class: 'ic-cchip' }, dot(c), text);
}

/** Миниатюра грани 3×3 (для чипов граней и миниатюр снятых граней). */
export function miniFace(colors9) {
  const box = h('span', { class: 'ic-mini', 'aria-hidden': 'true' });
  for (let k = 0; k < 9; k++) {
    const c = colors9[k];
    box.appendChild(h('i', {
      class: k === 4 ? 'ic-mini-c' : null,
      style: { background: COLOR_INFO[c] ? COLOR_INFO[c].hex : UNKNOWN_HEX },
    }));
  }
  return box;
}

/* ───────────────────────── Картинка «как держать» ───────────────────────── */

// Кубик в изометрии: перед (слева, шире), правая сторона, верх. Координаты — viewBox 0 0 100 86.
const P = { A: [42, 4], B: [8, 22], C: [58, 32], D: [92, 14], E: [8, 70], F: [58, 80], G: [92, 62] };
const DIAGRAM_FACES = [
  // [origin, точка конца столбцов, точка конца строк, тень]
  { key: 'top', o: P.A, u: P.D, v: P.B, shade: 0 },
  { key: 'front', o: P.B, u: P.C, v: P.E, shade: 0.1 },
  { key: 'right', o: P.C, u: P.D, v: P.F, shade: 0.22 },
];

/**
 * SVG-картинка: как держать кубик. front/top/right — цвета центров; solved — закрасить
 * все наклейки (собранный кубик), иначе только центры (остальное — серое).
 * highlight — обвести переднюю грань цветом акцента («эту грань — к себе / в камеру»).
 */
export function holdDiagram({ front, top, right, solved = false, highlight = true } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-3 -2 106 90');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const colors = { top, front, right };
  const body = (pts) => {
    const p = document.createElementNS(NS, 'polygon');
    p.setAttribute('points', pts.map((q) => q.join(',')).join(' '));
    return p;
  };
  const outline = body([P.A, P.D, P.G, P.F, P.E, P.B]);
  outline.setAttribute('fill', 'var(--c3d-body, #15171a)');
  outline.setAttribute('stroke', 'var(--c3d-body, #15171a)');
  outline.setAttribute('stroke-width', '3');
  outline.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(outline);
  for (const f of DIAGRAM_FACES) {
    const du = [(f.u[0] - f.o[0]) / 3, (f.u[1] - f.o[1]) / 3];
    const dv = [(f.v[0] - f.o[0]) / 3, (f.v[1] - f.o[1]) / 3];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const at = (cc, rr) => [f.o[0] + du[0] * cc + dv[0] * rr, f.o[1] + du[1] * cc + dv[1] * rr];
        const inset = 0.11;
        const q = [at(c + inset, r + inset), at(c + 1 - inset, r + inset), at(c + 1 - inset, r + 1 - inset), at(c + inset, r + 1 - inset)];
        const poly = body(q);
        const isCenter = r === 1 && c === 1;
        const col = (isCenter || solved) && colors[f.key] ? COLOR_INFO[colors[f.key]].hex : UNKNOWN_HEX;
        poly.setAttribute('fill', col);
        poly.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(poly);
        if (f.shade) {
          const sh = body(q);
          sh.setAttribute('fill', '#000');
          sh.setAttribute('fill-opacity', String(f.shade));
          svg.appendChild(sh);
        }
        if (isCenter && !solved) {
          const m = at(1.5, 1.5);
          const circle = document.createElementNS(NS, 'circle');
          circle.setAttribute('cx', String(m[0]));
          circle.setAttribute('cy', String(m[1]));
          circle.setAttribute('r', '1.6');
          circle.setAttribute('fill', 'rgba(0,0,0,.35)');
          svg.appendChild(circle);
        }
      }
    }
  }
  if (highlight) {
    const ring = body([P.B, P.C, P.F, P.E]);
    ring.setAttribute('fill', 'none');
    ring.setAttribute('stroke', 'var(--accent)');
    ring.setAttribute('stroke-width', '3.2');
    ring.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(ring);
  }
  return svg;
}

/**
 * Подсказка «как держать кубик» для шага: картинка + «К себе — ● зелёный центр,
 * сверху — ● белый» + как повернуть. sequential — текст «из предыдущего шага» (съёмка по
 * порядку), иначе — «из исходного положения» (ручной ввод, грани в любом порядке).
 * toward — как назвать «к себе» («К себе» или «В камеру»).
 */
export function holdHint(step, { sequential = false, toward = 'К себе', showHow = true } = {}) {
  const s = typeof step === 'number' ? FACE_STEPS[step] : step;
  return h('div', { class: 'ic-hold' },
    h('div', { class: 'ic-hold-pic' }, holdDiagram({ front: s.front, top: s.top, right: s.right })),
    h('div', { class: 'ic-hold-lines' },
      h('div', { class: 'ic-hold-row' }, h('span', {}, `${toward} —`),
        // «центр» можно спрятать на низком экране (класс .ic-c-word) — цвет остаётся.
        h('span', { class: 'ic-cchip' }, dot(s.front), h('span', {}, COLOR_INFO[s.front].m, h('span', { class: 'ic-c-word' }, ' центр')))),
      h('div', { class: 'ic-hold-row' }, h('span', {}, 'Сверху —'), colorChip(s.top)),
      showHow ? h('div', { class: 'ic-hold-how' }, sequential ? s.how : s.fromStart) : null));
}

/** Таблица «как держать кубик» для всех граней (для листа-памятки). */
export function holdTable() {
  return h('div', { class: 'ic-table' }, FACE_STEPS.map((s, k) => h('div', { class: 'ic-trow' },
    h('span', { class: 'ic-tnum', 'aria-hidden': 'true' }, String(k + 1)),
    h('div', { class: 'ic-hold-pic' }, holdDiagram({ front: s.front, top: s.top, right: s.right })),
    h('div', { class: 'ic-hold-lines' },
      h('div', { class: 'ic-hold-row' }, h('span', { class: 'visually-hidden' }, `Шаг ${k + 1}.`),
        h('span', {}, 'К себе —'), colorChip(s.front)),
      h('div', { class: 'ic-hold-row' }, h('span', {}, 'Сверху —'), colorChip(s.top)),
      h('div', { class: 'ic-hold-how' }, s.how)))));
}

/* ───────────────────────── Листы ───────────────────────── */

/**
 * Листы экрана ввода — ui.sheet() с защитой от двойного тапа: первые SHEET_GUARD_MS (ui.js)
 * лист не принимает касаний совсем — второе касание по кнопке, которая открыла лист, не
 * должно ни закрыть его, ни нажать кнопку в нём. closeAll() закрывает листы этого экрана
 * (переход на другой экран и так закрывает все листы — closeAllSheets в оболочке).
 */
export function createSheets() {
  const open = new Set();
  return {
    open(content, opts = {}) {
      const handle = sheet(content, {
        ...opts,
        guardContent: true,
        onClose: () => {
          open.delete(handle);
          if (opts.onClose) opts.onClose();
        },
      });
      open.add(handle);
      return handle;
    },
    closeAll() {
      for (const s of [...open]) s.close();
      open.clear();
    },
    get count() { return open.size; },
  };
}

/** Лист-памятка «Как держать кубик». */
export function openHoldSheet(sheets) {
  return sheets.open((close) => h('div', { class: 'stack' },
    h('h2', { class: 'ic-sheet-title' }, 'Как держать кубик'),
    h('p', { class: 'ic-sheet-lead' },
      'Цвет грани — это цвет её центра. Центры не двигаются, поэтому по ним всегда понятно, где какая грань.'),
    holdTable(),
    h('div', { class: 'callout tip small' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '💡'),
      h('span', {}, 'На обычном кубике белый напротив жёлтого, красный напротив оранжевого, зелёный напротив синего.')),
    h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: close }, 'Понятно')),
  { label: 'Как держать кубик' });
}

/**
 * Кубик готов и верен: передать его помощнику. Ставит ctx.session.cube, сохраняет его
 * (saveCube) и предлагает выбрать режим в листе. Собранный кубик собирать нечего — вместо
 * этого лист предлагает перемешать его по формуле (onScramble или /cube?flow=scramble).
 * extra.onChosen() — вызывается перед переходом к помощнику (например, пометить черновик).
 */
export function finishCube(ctx, sheets, state, source, { onScramble = null, onChosen = null } = {}) {
  if (isSolved(state)) {
    haptic.warning();
    return sheets.open((close) => h('div', { class: 'stack' },
      h('h2', { class: 'ic-sheet-title' }, 'Кубик уже собран 🎉'),
      h('p', { class: 'ic-sheet-lead' },
        'Собирать пока нечего. Перемешайте его по формуле — я покажу 20 ходов, а потом соберём его вместе.'),
      h('button', {
        class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'solved-scramble',
        onclick: () => {
          haptic.light();
          close();
          if (onScramble) onScramble();
          else ctx.navigate('/cube', { query: { flow: 'scramble' } });
        },
      }, icon('shuffle'), 'Перемешать по формуле'),
      h('button', { class: 'btn btn-secondary btn-lg btn-block', type: 'button', 'data-act': 'solved-close', onclick: close }, 'Закрыть')),
    { label: 'Кубик уже собран' });
  }
  ctx.session.cube = { state, source };
  saveCube(state);
  haptic.success();
  let gone = false;
  const go = (mode) => {
    if (gone) return; // двойной тап не должен дважды открыть помощника
    gone = true;
    haptic.select();
    if (onChosen) onChosen(mode);
    // Лист закроет переход (closeAllSheets в оболочке); уходящий лист ещё ловит второе касание
    // двойного тапа, а старый экран, пока грузится помощник, неактивен (inert).
    ctx.navigate('/solve', { query: { mode } });
  };
  return sheets.open(() => h('div', { class: 'stack' },
    h('h2', { class: 'ic-sheet-title' }, source === 'saved' ? 'Соберём этот кубик' : 'Кубик готов! 🎉'),
    h('p', { class: 'ic-sheet-lead' }, 'Как будем собирать?'),
    h('div', { class: 'ic-mode' },
      h('button', {
        class: 'ic-mode-btn primary', type: 'button', 'data-mode': 'learn', onclick: () => go('learn'),
      },
      h('span', { class: 'ic-mode-ico', 'aria-hidden': 'true' }, '🎓'),
      h('span', {},
        h('span', { class: 'ic-mode-title' }, 'Научиться, собирая мой кубик', h('span', { class: 'ic-mode-badge' }, 'советуем')),
        h('span', { class: 'ic-mode-sub' }, 'Шаг за шагом, с объяснениями. Так вы научитесь собирать сами.'))),
      h('button', {
        class: 'ic-mode-btn', type: 'button', 'data-mode': 'fast', onclick: () => go('fast'),
      },
      h('span', { class: 'ic-mode-ico', 'aria-hidden': 'true' }, '⚡'),
      h('span', {},
        h('span', { class: 'ic-mode-title' }, 'Просто собрать быстро'),
        h('span', { class: 'ic-mode-sub' }, 'Коротко, около 20 ходов, без объяснений.'))))),
  { label: 'Выбор режима сборки' });
}

/* ───────────────────────── Палитра ───────────────────────── */

/**
 * Палитра из 6 цветов с буквами и счётчиками «7/9».
 *   const pal = createPalette({ selected: 'w', onSelect: (c) => … });
 *   pal.update({ counts, selected });
 * counts — {w: 7, …} или null (тогда счётчики скрыты).
 */
export function createPalette({ selected = 'w', onSelect, counts = null, label = 'Цвет для закрашивания' } = {}) {
  const el = h('div', { class: 'ic-pal', role: 'group', 'aria-label': label });
  const buttons = {};
  let current = selected;
  let lastCounts = counts;
  for (const c of COLORS) {
    const info = COLOR_INFO[c];
    const count = h('span', { class: 'ic-count' });
    const btn = h('button', {
      class: 'ic-pal-btn', type: 'button', 'data-color': c,
      onclick: () => {
        haptic.select();
        current = c;
        paint();
        if (onSelect) onSelect(c);
      },
    },
    h('span', { class: `ic-swatch${DARK_COLORS.has(c) ? ' dark' : ''}`, style: { background: info.hex }, 'aria-hidden': 'true' }, info.label),
    count);
    buttons[c] = { btn, count };
    el.appendChild(btn);
  }
  function paint() {
    for (const c of COLORS) {
      const { btn, count } = buttons[c];
      const name = COLOR_INFO[c].m;
      btn.setAttribute('aria-pressed', String(c === current));
      if (lastCounts) {
        const n = lastCounts[c] || 0;
        count.textContent = `${n}/9`;
        count.classList.toggle('full', n === 9);
        count.classList.toggle('over', n > 9);
        count.hidden = false;
        btn.setAttribute('aria-label', `${name[0].toUpperCase() + name.slice(1)}: ${n} из 9${n > 9 ? ', больше, чем нужно' : ''}`);
      } else {
        count.hidden = true;
        btn.setAttribute('aria-label', name[0].toUpperCase() + name.slice(1));
      }
    }
  }
  paint();
  return {
    el,
    get selected() { return current; },
    update({ counts: nextCounts, selected: nextSelected } = {}) {
      if (nextCounts !== undefined) lastCounts = nextCounts;
      if (nextSelected) current = nextSelected;
      paint();
    },
  };
}

/* ───────────────────────── Крупная грань 3×3 ───────────────────────── */

/**
 * Крупная грань 3×3 из кнопок-наклеек.
 *   const grid = createFaceGrid({ onTap: (k) => …, small });
 *   grid.render(colors9, { face, selected, errors: Set(k), doubts: Set(k), lockedCenter });
 * k — номер клетки 0…8 (по строкам). Неизвестный цвет — серая клетка с «?».
 */
export function createFaceGrid({ onTap, small = false, label = 'Грань' } = {}) {
  const el = h('div', { class: `ic-face${small ? ' sm' : ''}`, role: 'group', 'aria-label': label });
  const cells = [];
  for (let k = 0; k < 9; k++) {
    const letter = h('span', { class: 'ic-letter', 'aria-hidden': 'true' });
    const b = h('button', {
      class: 'ic-cell', type: 'button', 'data-k': String(k),
      onclick: () => { if (onTap) onTap(k); },
    }, letter, h('span', { class: 'ic-mark', 'aria-hidden': 'true' }));
    cells.push({ b, letter });
    el.appendChild(b);
  }
  const ROWS = ['верхний ряд', 'средний ряд', 'нижний ряд'];
  const COLS = ['слева', 'посередине', 'справа'];
  return {
    el,
    cells: cells.map((c) => c.b),
    render(colors9, { selected = -1, errors = null, doubts = null, lockedCenter = false } = {}) {
      for (let k = 0; k < 9; k++) {
        const c = colors9[k];
        const { b, letter } = cells[k];
        const info = COLOR_INFO[c];
        b.dataset.c = info ? c : UNKNOWN;
        b.style.backgroundColor = info ? info.hex : UNKNOWN_HEX;
        b.classList.toggle('unknown', !info);
        b.classList.toggle('dark', Boolean(info) && DARK_COLORS.has(c));
        b.classList.toggle('center', k === 4);
        b.classList.toggle('sel', k === selected);
        b.classList.toggle('err', Boolean(errors && errors.has(k)));
        b.classList.toggle('doubt', Boolean(doubts && doubts.has(k)));
        letter.textContent = info ? info.label : '?';
        const where = k === 4 ? 'центр' : `${ROWS[Math.floor(k / 3)]}, ${COLS[k % 3]}`;
        let text = `${where[0].toUpperCase() + where.slice(1)}: ${info ? info.m : 'цвет не задан'}`;
        if (k === 4 && lockedCenter) text += ', не меняется';
        if (errors && errors.has(k)) text += ', ошибка';
        if (doubts && doubts.has(k)) text += ', проверьте';
        if (k === selected) text += ', выбрана';
        b.setAttribute('aria-label', text);
      }
    },
    animateIn(back = false) {
      el.classList.remove('ic-in', 'ic-in-back');
      void el.offsetWidth;
      el.classList.add(back ? 'ic-in-back' : 'ic-in');
    },
  };
}

/* ───────────────────────── Чипы граней ───────────────────────── */

/**
 * Ряд из 6 чипов граней в порядке таблицы: миниатюра (цвет центра и текущие наклейки)
 * и короткое название (по месту: «Перед», «Справа» … или номер шага).
 *   const chips = createFaceChips({ onSelect: (stepIndex) => …, labels: 'place' | 'number' });
 *   chips.update(state, current, { marks: { [stepIndex]: 'done' | 'warn' | 'check' } });
 * 'warn' — «!» (ошибка), 'check' — «?» (есть сомнительные клетки), 'done' — «✓».
 */
export function createFaceChips({ onSelect, labels = 'place', label = 'Грани' } = {}) {
  const el = h('div', { class: 'ic-chips', role: 'group', 'aria-label': label });
  const chips = FACE_STEPS.map((s, k) => {
    const btn = h('button', {
      class: 'ic-chip', type: 'button', 'data-step': String(k), style: { position: 'relative' },
      onclick: () => { if (onSelect) onSelect(k); },
    });
    el.appendChild(btn);
    return btn;
  });
  return {
    el,
    chips,
    update(state, current, { marks = {}, faceColors = null } = {}) {
      FACE_STEPS.forEach((s, k) => {
        const btn = chips[k];
        const colors = faceColors ? faceColors[k] : faceIndices(s.face).map((i) => state[i]);
        const mark = marks[k];
        btn.replaceChildren(...[
          miniFace(colors || []),
          h('span', { class: 'ic-chip-label' }, labels === 'number' ? String(k + 1) : s.place),
          mark ? h('span', { class: `ic-chip-mark${mark === 'done' ? '' : ` ${mark}`}`, 'aria-hidden': 'true' },
            mark === 'warn' ? '!' : mark === 'check' ? '?' : '✓') : null,
        ].filter(Boolean));
        btn.setAttribute('aria-current', String(k === current));
        const known = colors ? colors.filter((c) => isColor(c)).length : 0;
        let text = `Грань ${k + 1}: ${centerName(s.front)}`;
        if (labels !== 'number') text += `, ${s.place.toLowerCase()}`;
        if (mark === 'done') text += ', готово';
        else if (mark === 'warn') text += ', есть ошибка';
        else if (mark === 'check') text += ', проверьте отмеченные клетки';
        else if (!faceColors) text += `, закрашено ${known} из 9`;
        btn.setAttribute('aria-label', text);
      });
    },
  };
}

/* ───────────────────────── Ошибки проверки ───────────────────────── */

/**
 * Список ошибок validateState понятным языком.
 *   renderErrors(errors, { onShow(err), actions(err) → nodes, title, limit })
 * onShow — кнопка «Показать» (только у ошибок с подсвечиваемыми наклейками).
 * limit — сколько ошибок показать сразу; остальные — по кнопке «Показать ещё N».
 */
export function renderErrors(errors, { onShow, actions, title = 'Нужно поправить', limit = 0 } = {}) {
  const box = h('div', { class: 'card ic-errors', role: 'region', 'aria-label': title },
    h('div', { class: 'ic-errors-head' }, icon('info', 22), h('span', {}, title)));
  const item = (err, n) => {
    const extra = actions ? (actions(err) || []) : [];
    const show = onShow && err.facelets && err.facelets.length
      ? h('button', {
        class: 'btn btn-secondary btn-sm', type: 'button', 'data-show': String(n),
        onclick: () => { haptic.light(); onShow(err); },
      }, icon('eye', 18), 'Показать')
      : null;
    return h('div', { class: 'ic-err', 'data-code': err.code },
      errors.length > 1 ? h('span', { class: 'ic-err-num', 'aria-hidden': 'true' }, String(n + 1)) : null,
      h('div', { class: 'ic-err-body' },
        h('p', { class: 'ic-err-text' }, err.message),
        show || extra.length ? h('div', { class: 'ic-err-actions' }, extra, show) : null));
  };
  // Свернуть есть смысл, только если прячем хотя бы две ошибки.
  const visible = limit > 0 && errors.length > limit + 1 ? limit : errors.length;
  errors.slice(0, visible).forEach((err, n) => box.appendChild(item(err, n)));
  if (visible < errors.length) {
    const rest = errors.length - visible;
    const more = h('button', {
      class: 'btn btn-ghost btn-block ic-errors-more', type: 'button', 'data-act': 'more-errors',
      onclick: () => {
        haptic.light();
        const nodes = errors.slice(visible).map((err, n) => item(err, visible + n));
        more.replaceWith(...nodes);
      },
    }, `Показать ещё ${rest} ${pluralRu(rest, 'замечание', 'замечания', 'замечаний')}`);
    box.appendChild(more);
  }
  return box;
}

/** Летучая подпись цвета: «белый» → «Белый». */
export const colorTitle = (c) => {
  const m = COLOR_INFO[c] ? COLOR_INFO[c].m : 'не задан';
  return m[0].toUpperCase() + m.slice(1);
};

/** Включены ли буквы на наклейках (настройка). */
export const labelsOn = () => Boolean(getSettings().labels);

/** Прокрутка с учётом «уменьшить движение»: без плавности, если человек её отключил. */
export function scrollBehavior() {
  try {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  } catch {
    return 'smooth';
  }
}

/* ───────────────────────── Черновик сканера ───────────────────────── */

export const SCAN_DRAFT_KEY = 'scanDraft';
export const SCAN_DRAFT_TTL = 60 * 60 * 1000;

const isRgb = (c) => Array.isArray(c) && c.length === 3 && c.every((x) => Number.isFinite(x));
const isIndex = (i) => Number.isInteger(i) && i >= 0 && i < 54;

/** Черновик сканера в надёжной форме или null (испорчен, устарел). */
export function cleanScanDraft(d, now = Date.now()) {
  if (!d || typeof d !== 'object' || !Number.isFinite(d.at) || now - d.at > SCAN_DRAFT_TTL || now - d.at < -60000) return null;
  const six = (a) => Array.isArray(a) && a.length === 6;
  if (!six(d.samples) || !d.samples.every((f) => f === null || (Array.isArray(f) && f.length === 9 && f.every(isRgb)))) return null;
  if (!d.samples.some(Boolean)) return null;
  const thumbs = six(d.thumbs) ? d.thumbs.map((t) => (Array.isArray(t) && t.length === 9 ? t.map((c) => (isColor(c) ? c : UNKNOWN)) : null)) : Array(6).fill(null);
  const sources = six(d.sources) ? d.sources.map((x) => (x === 'camera' || x === 'photo' ? x : null)) : Array(6).fill(null);
  let review = null;
  const r = d.review;
  if (r && typeof r === 'object' && isWellFormed(r.state) && d.samples.every(Boolean)) {
    const colors54 = (a) => (Array.isArray(a) && a.length === 54 && a.every((c) => isColor(c)) ? a.slice() : null);
    review = {
      state: r.state,
      low: Array.isArray(r.low) ? r.low.filter(isIndex) : [],
      overrides: Array.isArray(r.overrides) ? r.overrides.filter((x) => Array.isArray(x) && isIndex(x[0]) && isColor(x[1])) : [],
      nearest: colors54(r.nearest),
      alternative: colors54(r.alternative),
    };
  }
  return {
    at: d.at,
    samples: d.samples.map((f) => (f ? f.map((c) => c.slice()) : null)),
    thumbs, sources, review,
    rect: d.rect && ['x', 'y', 'size'].every((k) => Number.isFinite(d.rect[k])) ? { x: d.rect.x, y: d.rect.y, size: d.rect.size } : null,
  };
}

/**
 * Снятые грани переживают закрытие приложения (Telegram может пересоздать окно, пока человек
 * фотографирует): копия в памяти сессии и в localStorage ('scanDraft', живёт час).
 */
export function loadScanDraft(session) {
  const d = cleanScanDraft((session && session.scanDraft) || get(SCAN_DRAFT_KEY, null));
  if (session) {
    if (d) session.scanDraft = d;
    else delete session.scanDraft;
  }
  return d;
}

export function saveScanDraft(session, d) {
  if (session) session.scanDraft = d;
  set(SCAN_DRAFT_KEY, d);
}

export function clearScanDraft(session) {
  if (session) delete session.scanDraft;
  remove(SCAN_DRAFT_KEY);
}

/* ───────────────────────── Начатая сборка ───────────────────────── */

// 24 положения кубика в руках: какой центр сверху (6) × какой к себе (4).
const HOLDS = ['', 'x', 'x2', "x'", 'z', "z'"].flatMap((a) => ['', 'y', 'y2', "y'"].map((b) => `${a} ${b}`.trim()));

/**
 * Тот же кубик, но повёрнутый целиком так, чтобы центры стояли как в like (обычно белый
 * сверху, зелёный к себе — как кубик держат при вводе). null — так повернуть нельзя.
 */
export function holdLike(state, like) {
  if (!isWellFormed(state) || !isWellFormed(like)) return null;
  const same = (s) => FACES.every((f) => s[CENTERS[f]] === like[CENTERS[f]]);
  for (const rot of HOLDS) {
    const s = rot ? applyMoves(state, rot) : state;
    if (same(s)) return s;
  }
  return null;
}

/**
 * Незаконченная сборка с помощником ('solveSession', пишет solve.js) → { mode, index, total,
 * state — кубик на входе, now — каким кубик должен быть сейчас (в положении ввода), moved —
 * сделан ли хоть один ход, updatedAt } или null.
 */
export function unfinishedSolve(raw = get('solveSession', null)) {
  const s = raw;
  if (!s || typeof s !== 'object' || s.finished === true || !isWellFormed(s.state)) return null;
  const total = Number.isFinite(s.total) && s.total > 0 ? Math.round(s.total) : null;
  const index = Number.isFinite(s.index) ? Math.max(0, Math.round(s.index)) : null;
  if (total !== null && index !== null && index >= total) return null;
  const moved = index !== null ? index > 0 : (Number(s.stepIndex) || 0) > 0 || (Number(s.moveIndex) || 0) > 0;
  // Где кубик сейчас, неизвестно (старая запись без current) — now: null: продолжить можно,
  // а начать с текущего положения — нет.
  const known = typeof s.current === 'string' || !moved;
  const now = known ? holdLike(typeof s.current === 'string' ? s.current : s.state, s.state) : null;
  if (known && (!now || isSolved(now))) return null;
  return {
    mode: s.mode === 'fast' ? 'fast' : 'learn',
    index: index !== null ? index : (moved ? null : 0),
    total,
    state: s.state,
    now,
    moved,
    updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : 0,
  };
}

export { SOLVED, CENTERS, FACES, COLORS, COLOR_INFO };
