// 3D-кубик на чистом CSS (без WebGL и библиотек): анимация ходов, стрелки-подсказки,
// подсветка наклеек, подписи цветов, вращение мышью/пальцем.
//
//   const cube = new Cube3D(container, { state, interactive, labels, view, speed, onStickerTap, touchAction });
//   touchAction — CSS touch-action корня кубика. По умолчанию у вращаемого кубика 'none' (любой
//   жест вращает его); 'pan-y' — вертикальный свайп листает страницу (кубик в тексте урока),
//   вращение — горизонтальным движением.
//   await cube.play("R");  await cube.playMoves("R U R' U'", { onMove: (i, m) => … });
//   cube.showArrow("U'");  cube.highlight([8, 9, 20]);  cube.destroy();
//
// Как устроено. 26 «кубиков» (.c3d-cubie) стоят на своих местах и никогда не переезжают:
// у каждого есть только внешние грани (.c3d-face) с наклейкой (.c3d-sticker), всего 54.
// Наклейка №i всегда показывает state[i]. Ход анимируется так: кубики нужного слоя
// поворачиваются вокруг оси (Web Animations API, запасной вариант — requestAnimationFrame),
// на срезе слоя появляются тёмные «крышки», чтобы не было видно пустоты; в конце поворот
// снимается, а цвета перерисовываются по applyMove — картинка совпадает с моделью.
//
// Координаты модели: x вправо, y вверх, z к зрителю. В CSS ось y направлена вниз, поэтому
// точка модели (x, y, z) рисуется в (x, −y, z), а поворот модели на θ (против часовой с конца
// оси) — это CSS rotateX(−θ), rotateY(θ), rotateZ(−θ) (см. cssRotate, проверено тестами).
//
// Модуль не трогает DOM при импорте: чистые функции (arrowSpec, cssRotate, …) работают в Node.

import {
  SOLVED, FACES, FACELETS, idx, moveInfo, applyMove, normalizeMove, parseMoves,
} from '../cube/model.js';
import { COLOR_INFO } from '../cube/colors.js';

/** Вид по умолчанию: видны верх (U), перед (F) и правая сторона (R). */
export const DEFAULT_VIEW = Object.freeze({ rx: -28, ry: -38 });

const UNKNOWN_COLOR = '#5d636c';
const EASING = 'cubic-bezier(.45,.05,.25,1)';
const SIZE_PER_PITCH = 5.5; // сторона сцены / шаг кубика
const PERSPECTIVE = 3.4; // перспектива в сторонах сцены
const VISIBLE = 0.2; // грань «видна», если её нормаль смотрит на зрителя хотя бы так
const DARK_LABEL = new Set(['r', 'g', 'b']);

const AXIS_VEC = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const AXIS_INDEX = { x: 0, y: 1, z: 2 };
/** Поворот всего кубика x/y/z крутится «как» эта грань. */
const ROTATION_FACE = { x: 'R', y: 'U', z: 'F' };

// ---------- векторная мелочь ----------

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Модель (y вверх) → CSS (y вниз). Обратное преобразование — то же самое. */
export const toCss = (v) => [v[0], -v[1], v[2]];

function fx(n) {
  if (Math.abs(n) < 1e-9) return 0;
  return Math.round(n * 1000) / 1000;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Базис каждой грани, как её видно снаружи: col — направление «вправо по картинке грани»,
 * row — «вниз по картинке», normal — наружу. Берётся прямо из FACELETS модели.
 */
export const FACE_BASIS = {};
for (const face of FACES) {
  const a = FACELETS[idx(face, 0, 0)];
  const b = FACELETS[idx(face, 0, 1)];
  const c = FACELETS[idx(face, 1, 0)];
  FACE_BASIS[face] = {
    col: [b.cubie[0] - a.cubie[0], b.cubie[1] - a.cubie[1], b.cubie[2] - a.cubie[2]],
    row: [c.cubie[0] - a.cubie[0], c.cubie[1] - a.cubie[1], c.cubie[2] - a.cubie[2]],
    normal: a.normal.slice(),
  };
}

/** Грань с данной нормалью (единичный вектор вдоль оси). */
export function faceWithNormal(n) {
  return FACES.find((f) => {
    const m = FACE_BASIS[f].normal;
    return m[0] === Math.sign(n[0]) && m[1] === Math.sign(n[1]) && m[2] === Math.sign(n[2]);
  });
}

/**
 * CSS-функция поворота, равная повороту модели на deg градусов против часовой стрелки,
 * если смотреть с конца оси axis (как moveInfo().quarterTurns × 90).
 */
export function cssRotate(axis, deg) {
  if (axis === 'x') return `rotateX(${fx(-deg)}deg)`;
  if (axis === 'y') return `rotateY(${fx(deg)}deg)`;
  return `rotateZ(${fx(-deg)}deg)`;
}

/** matrix3d плоскости грани face (локальные x/y элемента = col/row грани) со сдвигом t (CSS px). */
export function planeMatrix(face, t = [0, 0, 0]) {
  const { col, row, normal } = FACE_BASIS[face];
  const c = toCss(col);
  const r = toCss(row);
  const n = toCss(normal);
  return `matrix3d(${[c[0], c[1], c[2], 0, r[0], r[1], r[2], 0, n[0], n[1], n[2], 0, t[0], t[1], t[2], 1].map(fx).join(',')})`;
}

const num = (x) => (x == null || x === '' ? NaN : Number(x));

export function normalizeView(view) {
  const v = view || DEFAULT_VIEW;
  const rx = Number.isFinite(num(v.rx)) ? num(v.rx) : DEFAULT_VIEW.rx;
  const ry = Number.isFinite(num(v.ry)) ? num(v.ry) : DEFAULT_VIEW.ry;
  return { rx: clamp(rx, -85, 85), ry };
}

/**
 * Насколько грань с нормалью normal (модель) смотрит на зрителя при виде view:
 * z-компонента нормали после transform: rotateX(rx) rotateY(ry). >0 — грань видна.
 */
export function facing(view, normal) {
  const { rx, ry } = normalizeView(view);
  const [x, y, z] = toCss(normal);
  const a = (ry * Math.PI) / 180;
  const b = (rx * Math.PI) / 180;
  // rotateY(ry): x' = x cos + z sin, z' = −x sin + z cos; затем rotateX(rx): z'' = y sin + z' cos
  const z1 = -x * Math.sin(a) + z * Math.cos(a);
  return y * Math.sin(b) + z1 * Math.cos(b);
}

/**
 * Как нарисовать стрелку хода при данном виде. Всё вычисляется из геометрии модели:
 *  - «circle»: круговая стрелка на самой поворачиваемой грани, если она видна лучше всех
 *    (F, f, z при обычном виде);
 *  - «strip»: прямая стрелка вдоль полосы слоя на видимой грани (R → правый столбец переда
 *    вверх, U → верхний ряд переда влево, B → задний ряд верха влево, M/E/S — средние полосы).
 * Возвращает { move, face, kind, center:[col,row] (0…3, центр полосы на картинке грани),
 *   dir:[dx,dy] (для strip, единичный по картинке грани), clockwise (для circle, как видно
 *   снаружи грани), layers (1…3), half, whole }.
 */
export function arrowSpec(move, view = DEFAULT_VIEW) {
  const m = normalizeMove(move);
  const info = moveInfo(m);
  const a = AXIS_VEC[info.axis];
  const ai = AXIS_INDEX[info.axis];
  const sense = Math.sign(info.quarterTurns); // +1 — против часовой с конца оси
  const { layers } = info;
  const look = (f) => facing(view, FACE_BASIS[f].normal);
  const base = {
    move: m,
    axis: info.axis,
    layers: layers.length,
    half: Math.abs(info.quarterTurns) === 2,
    whole: layers.length === 3,
  };

  let turn = null;
  if (layers.length === 3) turn = ROTATION_FACE[info.axis];
  else {
    const sum = layers.reduce((s, l) => s + l, 0);
    if (sum !== 0) turn = faceWithNormal(scale(a, Math.sign(sum)));
  }

  // Грани, на которых слой виден полосой (нормаль перпендикулярна оси хода).
  const strips = FACES.filter((f) => dot(FACE_BASIS[f].normal, a) === 0);
  let best = strips[0];
  let bestScore = -Infinity;
  let bestLook = -Infinity;
  for (const f of strips) {
    const l = look(f);
    bestLook = Math.max(bestLook, l);
    // Видимые — всегда лучше невидимых; верх/низ чуть предпочтительнее боков
    // («задний ряд верха влево» понятнее, чем «дальний столбец правой грани вверх»).
    const score = (l > VISIBLE ? 10 : 0) + l + (FACE_BASIS[f].normal[1] !== 0 ? 0.2 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = f;
    }
  }

  let circle = turn && look(turn) > VISIBLE && look(turn) >= bestLook ? turn : null;
  if (!circle && base.whole && bestLook <= VISIBLE) {
    // Поворот всего кубика, а все полосы видны «с ребра» (смотрим вдоль оси с другой
    // стороны): крутится и противоположная грань — круговая стрелка на ней.
    const other = faceWithNormal(scale(FACE_BASIS[turn].normal, -1));
    if (look(other) > VISIBLE) circle = other;
  }
  if (circle) {
    const { col, row } = FACE_BASIS[circle];
    // Скорость точки справа от центра грани: если она идёт «вниз по картинке» — по часовой.
    const vel = scale(cross(a, col), sense);
    return { ...base, face: circle, kind: 'circle', center: [1.5, 1.5], clockwise: dot(vel, row) > 0 };
  }

  const cells = FACELETS.filter((f) => f.face === best && layers.includes(f.cubie[ai]));
  let c2 = [0, 0];
  let p3 = [0, 0, 0];
  for (const f of cells) {
    c2 = [c2[0] + f.col + 0.5, c2[1] + f.row + 0.5];
    p3 = add(p3, add(f.cubie, scale(f.normal, 0.5)));
  }
  c2 = [c2[0] / cells.length, c2[1] / cells.length];
  p3 = scale(p3, 1 / cells.length);
  // Скорость центра полосы при повороте вокруг оси a: v = sense · (a × p).
  const vel = scale(cross(a, p3), sense);
  const { col, row } = FACE_BASIS[best];
  const dx = Math.sign(Math.round(dot(vel, col) * 1000));
  const dy = Math.sign(Math.round(dot(vel, row) * 1000));
  return { ...base, face: best, kind: 'strip', center: c2, dir: [dx, dy] };
}

// ---------- стрелка (SVG в координатах грани 0…300) ----------

const ARROW_SIZES = {
  // ширина древка, полуширина и длина наконечника (прямая стрелка вдоль полосы)
  1: { w: 30, hw: 46, hl: 60 },
  2: { w: 44, hw: 60, hl: 68 },
  3: { w: 60, hw: 84, hl: 82 },
};
const CIRCLE_SIZES = {
  // то же для круговой стрелки + радиус дуги; наконечник не выходит за край грани
  1: { w: 30, hw: 46, hl: 60, r: 94 },
  2: { w: 38, hw: 50, hl: 62, r: 96 },
  3: { w: 46, hw: 52, hl: 64, r: 98 },
};
const OUTLINE = 7;

function pt(p) {
  return `${fx(p[0])} ${fx(p[1])}`;
}

/** Разметка стрелки для spec из arrowSpec(). Чистая функция (строка), без DOM. */
export function arrowMarkup(spec, { animate = true } = {}) {
  const S = (spec.kind === 'circle' ? CIRCLE_SIZES : ARROW_SIZES)[spec.layers] || ARROW_SIZES[1];
  let shaft;
  let head;
  let data;
  let badgeAt;
  let nudge;
  if (spec.kind === 'circle') {
    const cw = spec.clockwise;
    const r = S.r;
    const c = 150;
    const P = (deg) => [c + r * Math.cos((deg * Math.PI) / 180), c + r * Math.sin((deg * Math.PI) / 180)];
    const start = cw ? 135 : 45;
    const end = cw ? start + 270 : start - 270;
    const hlDeg = (S.hl / r) * (180 / Math.PI);
    const shaftEnd = cw ? end - hlDeg : end + hlDeg;
    const shaftDraw = cw ? shaftEnd + 3 : shaftEnd - 3;
    const tip = P(end);
    const b = P(shaftEnd);
    const len = Math.hypot(tip[0] - b[0], tip[1] - b[1]);
    const u = [(tip[0] - b[0]) / len, (tip[1] - b[1]) / len];
    const n = [-u[1], u[0]];
    const h1 = [b[0] + n[0] * S.hw, b[1] + n[1] * S.hw];
    const h2 = [b[0] - n[0] * S.hw, b[1] - n[1] * S.hw];
    shaft = `M ${pt(P(start))} A ${r} ${r} 0 1 ${cw ? 1 : 0} ${pt(P(shaftDraw))}`;
    head = `M ${pt(tip)} L ${pt(h1)} L ${pt(h2)} Z`;
    data = `data-kind="circle" data-cw="${cw ? 1 : 0}" data-r="${r}" data-start="${start}" data-end="${end}"`;
    badgeAt = [150, 150];
    nudge = cw ? 'cw' : 'ccw';
  } else {
    const [dx, dy] = spec.dir;
    const c = [spec.center[0] * 100, spec.center[1] * 100];
    const L = 246;
    const tail = [c[0] - (dx * L) / 2, c[1] - (dy * L) / 2];
    const tip = [c[0] + (dx * L) / 2, c[1] + (dy * L) / 2];
    const b = [tip[0] - dx * S.hl, tip[1] - dy * S.hl];
    const bDraw = [b[0] + dx * 4, b[1] + dy * 4];
    const n = [-dy, dx];
    const h1 = [b[0] + n[0] * S.hw, b[1] + n[1] * S.hw];
    const h2 = [b[0] - n[0] * S.hw, b[1] - n[1] * S.hw];
    shaft = `M ${pt(tail)} L ${pt(bDraw)}`;
    head = `M ${pt(tip)} L ${pt(h1)} L ${pt(h2)} Z`;
    data = `data-kind="strip" data-tail="${fx(tail[0])},${fx(tail[1])}" data-tip="${fx(tip[0])},${fx(tip[1])}"`;
    badgeAt = c;
    if (dx > 0) nudge = 'r';
    else if (dx < 0) nudge = 'l';
    else if (dy > 0) nudge = 'd';
    else nudge = 'u';
  }
  const badge = spec.half
    ? `<g class="c3d-badge" transform="translate(${pt(badgeAt)})"><rect x="-36" y="-25" width="72" height="50" rx="25"/><text x="0" y="2">×2</text></g>`
    : '';
  return `<div class="c3d-arrow-wrap${animate ? ` c3d-nudge-${nudge}` : ''}">`
    + `<svg class="c3d-arrow" viewBox="0 0 300 300" ${data} data-move="${spec.move}" aria-hidden="true" focusable="false">`
    + `<path class="c3d-ao c3d-as" d="${shaft}" stroke-width="${S.w + OUTLINE * 2}"/>`
    + `<path class="c3d-ao" d="${head}" stroke-width="${OUTLINE * 2 + 4}"/>`
    + `<path class="c3d-af c3d-as" d="${shaft}" stroke-width="${S.w}"/>`
    + `<path class="c3d-af" d="${head}" stroke-width="4"/>`
    + `${badge}</svg></div>`;
}

// ---------- стили ----------

// Квадрат задаётся самим CSS (padding-bottom:100%), а не высотой из JS: так ResizeObserver
// не меняет размер наблюдаемого элемента в своём же обработчике (иначе — ошибка
// «ResizeObserver loop completed with undelivered notifications» при каждом изменении ширины).
const CSS = `
.c3d{position:relative;width:100%;height:0;padding-bottom:100%;-webkit-user-select:none;user-select:none;
  -webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;outline:none}
.c3d.c3d-orbit{touch-action:none;cursor:grab}
.c3d.c3d-dragging{cursor:grabbing}
.c3d-scene{position:absolute;left:0;top:0;right:0;bottom:0;perspective-origin:50% 50%}
.c3d-shadow{position:absolute;left:18%;right:18%;bottom:3%;height:11%;border-radius:50%;pointer-events:none;
  background:radial-gradient(closest-side,var(--c3d-shadow,rgba(0,0,0,.20)),rgba(0,0,0,0))}
.c3d-cube,.c3d-cubie,.c3d-capwrap{position:absolute;left:0;top:0;width:0;height:0;
  -webkit-transform-style:preserve-3d;transform-style:preserve-3d}
.c3d-cube{left:50%;top:50%}
.c3d-ease .c3d-cube{transition:transform .5s cubic-bezier(.3,.7,.2,1)}
.c3d-face,.c3d-cap,.c3d-overlay{position:absolute;box-sizing:border-box;
  -webkit-backface-visibility:hidden;backface-visibility:hidden}
.c3d-face{background:var(--c3d-body,#15171a)}
.c3d-cap{background:var(--c3d-inner,#0b0c0e)}
.c3d-sticker{position:absolute;left:6.5%;top:6.5%;width:87%;height:87%;border-radius:17%;
  background-color:${UNKNOWN_COLOR};
  background-image:radial-gradient(farthest-corner at 50% 50%,rgba(255,255,255,.13) 0%,rgba(255,255,255,0) 55%,rgba(0,0,0,.13) 100%);
  box-shadow:inset 0 0 0 calc(var(--c3d-p,60px)*.022) rgba(255,255,255,.16),inset 0 0 0 calc(var(--c3d-p,60px)*.045) rgba(0,0,0,.07)}
.c3d-label{display:none;position:absolute;left:0;top:0;right:0;bottom:0;align-items:center;justify-content:center;
  font:800 1em/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#15171a}
.c3d-sticker.c3d-dark .c3d-label{color:#fff}
.c3d-labels .c3d-label{display:flex}
.c3d-sticker::after{content:"";position:absolute;left:0;top:0;right:0;bottom:0;border-radius:inherit;
  background:rgba(8,9,12,.25);opacity:0;transition:opacity .2s}
.c3d-hl .c3d-sticker:not(.c3d-on):not([data-c="w"]):not([data-c="y"])::after{opacity:1}
.c3d-sticker.c3d-on::before{content:"";position:absolute;left:-8%;top:-8%;right:-8%;bottom:-8%;border-radius:24%;
  box-shadow:0 0 0 calc(var(--c3d-p,60px)*.045) var(--c3d-glow,#fff),0 0 calc(var(--c3d-p,60px)*.16) calc(var(--c3d-p,60px)*.03) var(--c3d-glow,#fff);
  animation:c3d-pulse 1.1s ease-in-out infinite alternate}
@keyframes c3d-pulse{from{opacity:.35}to{opacity:1}}
.c3d-overlay{display:none;pointer-events:none;transition:opacity .12s}
.c3d-overlay.c3d-show{display:block}
.c3d-busy .c3d-overlay{opacity:0}
.c3d-arrow-wrap{position:absolute;left:0;top:0;width:100%;height:100%}
.c3d-arrow{display:block;width:100%;height:100%;overflow:visible;
  -webkit-filter:drop-shadow(0 2px 3px rgba(0,0,0,.35));filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
.c3d-ao{fill:var(--c3d-arrow-edge,#121418);stroke:var(--c3d-arrow-edge,#121418);stroke-linecap:round;stroke-linejoin:round}
.c3d-af{fill:var(--c3d-arrow,#fff);stroke:var(--c3d-arrow,#fff);stroke-linecap:round;stroke-linejoin:round}
.c3d-as{fill:none}
.c3d-badge rect{fill:var(--c3d-arrow-edge,#121418);stroke:var(--c3d-arrow,#fff);stroke-width:5}
.c3d-badge text{fill:var(--c3d-arrow,#fff);font:800 30px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
  text-anchor:middle;dominant-baseline:central}
.c3d-nudge-u{animation:c3d-nu 1.5s ease-in-out infinite}
.c3d-nudge-d{animation:c3d-nd 1.5s ease-in-out infinite}
.c3d-nudge-l{animation:c3d-nl 1.5s ease-in-out infinite}
.c3d-nudge-r{animation:c3d-nr 1.5s ease-in-out infinite}
.c3d-nudge-cw{animation:c3d-ncw 1.5s ease-in-out infinite}
.c3d-nudge-ccw{animation:c3d-nccw 1.5s ease-in-out infinite}
@keyframes c3d-nu{0%,100%{transform:translate(0,1.5%)}40%{transform:translate(0,-3%)}}
@keyframes c3d-nd{0%,100%{transform:translate(0,-1.5%)}40%{transform:translate(0,3%)}}
@keyframes c3d-nl{0%,100%{transform:translate(1.5%,0)}40%{transform:translate(-3%,0)}}
@keyframes c3d-nr{0%,100%{transform:translate(-1.5%,0)}40%{transform:translate(3%,0)}}
@keyframes c3d-ncw{0%,100%{transform:rotate(-3deg)}40%{transform:rotate(7deg)}}
@keyframes c3d-nccw{0%,100%{transform:rotate(3deg)}40%{transform:rotate(-7deg)}}
@media (prefers-reduced-motion:reduce){
  .c3d-sticker.c3d-on::before,.c3d-arrow-wrap{animation:none!important}
  .c3d-ease .c3d-cube,.c3d-sticker::after,.c3d-overlay{transition:none}
}
`;

function injectStyle(doc) {
  if (doc.getElementById('c3d-style')) return;
  const st = doc.createElement('style');
  st.id = 'c3d-style';
  st.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(st);
}

function prefersReducedMotion() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function checkState(s) {
  if (typeof s !== 'string' || s.length !== 54) throw new Error('Состояние кубика — строка из 54 символов');
  return s;
}

function ease(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2;
}

// ---------- компонент ----------

export class Cube3D {
  constructor(container, opts = {}) {
    if (!container) throw new Error('Cube3D: нужен контейнер');
    this.container = container;
    this.doc = container.ownerDocument || document;
    this.win = this.doc.defaultView || window;
    this._state = checkState(opts.state || SOLVED);
    this._interactive = opts.interactive !== false;
    this._labels = Boolean(opts.labels);
    this._view = normalizeView(opts.view);
    this._home = { ...this._view };
    this._speed = Number.isFinite(Number(opts.speed)) ? Math.max(0, Number(opts.speed)) : 280;
    this._onTap = typeof opts.onStickerTap === 'function' ? opts.onStickerTap : null;
    this._touchAction = typeof opts.touchAction === 'string' && opts.touchAction ? opts.touchAction : null;
    this._queue = [];
    this._current = null;
    this._gen = 0;
    this._sleepers = new Set();
    this._highlight = new Set();
    this._arrowMove = null;
    this._arrowKey = null;
    this._painted = new Array(54).fill(null);
    this._size = 0;
    this._p = 0;
    this._destroyed = false;
    /** Для проверок: вызывается в конце анимации хода, до перерисовки цветов. */
    this._beforeCommit = null;

    injectStyle(this.doc);
    this._build();
    this._applyView();
    this._paint();
    this._observe();
    this._bindPointer();
  }

  // ---------- публичное API ----------

  get state() {
    return this._state;
  }

  /** Идёт ли анимация (или в очереди есть ходы). */
  get playing() {
    return Boolean(this._current) || this._queue.length > 0;
  }

  get view() {
    return { ...this._view };
  }

  setState(s) {
    checkState(s);
    this.stop();
    this._state = s;
    this._paint();
  }

  /**
   * Анимировать один ход (любой: грани, срезы M E S, повороты x y z, двойные слои, ' и 2).
   * Ходы ставятся в очередь. Промис разрешается новым состоянием после хода.
   */
  play(move, { duration } = {}) {
    let m;
    try {
      m = normalizeMove(move);
    } catch (e) {
      return Promise.reject(e);
    }
    return this._enqueue(m, duration).then((r) => r.state);
  }

  /**
   * Проиграть последовательность. onMove(i, move) вызывается, когда ход действительно
   * начинается (после ходов, уже стоявших в очереди). signal (AbortSignal) или stop()
   * прерывают: текущий ход мгновенно доигрывается, остальные не выполняются.
   * Каждый ход, для которого был вызван onMove, применён. Промис разрешается числом
   * сделанных ходов (ошибка из onMove отклоняет промис после этого хода).
   */
  async playMoves(moves, { duration, onMove, signal, pause = 0 } = {}) {
    const list = typeof moves === 'string' ? parseMoves(moves) : Array.from(moves || [], normalizeMove);
    if (this._destroyed || (signal && signal.aborted)) return 0;
    const gen = this._gen;
    let done = 0;
    const onAbort = () => this.stop();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      for (let i = 0; i < list.length; i++) {
        if (this._gen !== gen || this._destroyed) break;
        const start = typeof onMove === 'function' ? () => onMove(i, list[i]) : null;
        // eslint-disable-next-line no-await-in-loop
        const r = await this._enqueue(list[i], duration, start);
        if (r.applied) done = i + 1;
        if (r.error) throw r.error;
        if (this._gen !== gen || !r.applied) break;
        // eslint-disable-next-line no-await-in-loop
        if (pause > 0 && i < list.length - 1) await this._sleep(pause);
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    return done;
  }

  /** Мгновенно закончить текущий ход, очистить очередь, разрешить все ожидающие промисы. */
  stop() {
    this._gen += 1;
    const queued = this._queue.splice(0);
    const cur = this._current;
    if (cur) {
      this._complete(cur);
      this._release(cur, false);
    }
    for (const job of queued) job.resolve({ applied: false, state: this._state });
    for (const wake of this._sleepers) wake();
    this._sleepers.clear();
  }

  /** Длительность четверти оборота, мс (полуоборот — в 1,5 раза дольше). */
  setSpeed(ms) {
    const v = Number(ms);
    if (Number.isFinite(v)) this._speed = clamp(v, 0, 10000);
  }

  /**
   * Подсветить наклейки (номера 0…53): они мерцают, остальные цветные слегка темнеют.
   * Белые и жёлтые не темнеют никогда: затемнённый белый выглядит серым (такого цвета у кубика
   * нет), а по белым и жёлтым наклейкам новичок узнаёт ромашку, крест и жёлтый слой.
   */
  highlight(indices) {
    this._highlight = new Set(Array.from(indices || [], Number).filter((i) => i >= 0 && i < 54));
    this._root.classList.toggle('c3d-hl', this._highlight.size > 0);
    for (let i = 0; i < 54; i++) this._stickers[i].classList.toggle('c3d-on', this._highlight.has(i));
  }

  clearHighlight() {
    this.highlight([]);
  }

  /** Буквы цветов на наклейках (для тех, кто плохо различает цвета). */
  setLabels(on) {
    this._labels = Boolean(on);
    this._root.classList.toggle('c3d-labels', this._labels);
  }

  setView(view, { animate = false } = {}) {
    // Пропущенный или нечисловой угол остаётся прежним (а не сбрасывается к виду по умолчанию).
    const pick = (k) => (view && Number.isFinite(num(view[k])) ? num(view[k]) : this._view[k]);
    const v = normalizeView({ rx: pick('rx'), ry: pick('ry') });
    if (animate && !prefersReducedMotion()) {
      // Сначала незаметно (без перехода) приводим текущий угол к ближайшему обороту,
      // чтобы кубик не раскручивался назад через несколько полных оборотов.
      const near = v.ry + ((((this._view.ry - v.ry + 180) % 360) + 360) % 360) - 180;
      if (near !== this._view.ry) {
        this._root.classList.remove('c3d-ease');
        this._view = { rx: this._view.rx, ry: near };
        this._applyView();
        void this.win.getComputedStyle(this._cube).transform;
      }
      this._easeView();
    }
    this._view = v;
    this._applyView();
  }

  /** Вернуть вид, с которым кубик был создан (по умолчанию — U, F, R). */
  resetView() {
    this.setView(this._home, { animate: true });
  }

  /** Показать стрелку для хода (null — убрать). Стрелка рисуется на видимой грани. */
  showArrow(move) {
    let m = null;
    if (move) {
      try {
        m = normalizeMove(move);
      } catch {
        m = null;
      }
    }
    this._arrowMove = m;
    this._renderArrow(true);
  }

  destroy() {
    if (this._destroyed) return;
    this.stop();
    this._destroyed = true;
    if (this._ro) this._ro.disconnect();
    if (this._onWinResize) this.win.removeEventListener('resize', this._onWinResize);
    clearTimeout(this._easeTimer);
    if (this._raf) this.win.cancelAnimationFrame(this._raf);
    this._root.remove();
  }

  // ---------- построение ----------

  _el(cls, parent) {
    const e = this.doc.createElement('div');
    e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }

  _build() {
    const root = this._el('c3d');
    root.setAttribute('role', 'img');
    root.setAttribute('aria-label', this._interactive
      ? 'Кубик в 3D. Проведите по нему пальцем, чтобы повернуть и рассмотреть.'
      : 'Кубик в 3D');
    if (this._interactive) root.classList.add('c3d-orbit');
    if (this._touchAction) root.style.touchAction = this._touchAction;
    if (this._labels) root.classList.add('c3d-labels');
    const scene = this._el('c3d-scene', root);
    this._el('c3d-shadow', scene);
    const cube = this._el('c3d-cube', scene);
    this._root = root;
    this._scene = scene;
    this._cube = cube;

    this._cubies = [];
    const byKey = new Map();
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (let z = -1; z <= 1; z++) {
          if (!x && !y && !z) continue;
          const c = this._el('c3d-cubie', cube);
          c._pos = [x, y, z];
          c._base = '';
          this._cubies.push(c);
          byKey.set(`${x},${y},${z}`, c);
        }
      }
    }
    this._faces = new Array(54);
    this._stickers = new Array(54);
    this._labelEls = new Array(54);
    for (const f of FACELETS) {
      const face = this._el('c3d-face', byKey.get(f.cubie.join(',')));
      face.dataset.i = String(f.i);
      face.dataset.face = f.face;
      const st = this._el('c3d-sticker', face);
      const lb = this.doc.createElement('span');
      lb.className = 'c3d-label';
      st.appendChild(lb);
      this._faces[f.i] = face;
      this._stickers[f.i] = st;
      this._labelEls[f.i] = lb;
    }
    this._overlays = {};
    for (const face of FACES) {
      const ov = this._el('c3d-overlay', cube);
      ov.dataset.face = face;
      this._overlays[face] = ov;
    }
    this.container.appendChild(root);
  }

  /**
   * Ширина корня без учёта CSS-трансформаций предков (getBoundingClientRect видит, например,
   * scale(.9) у появляющегося окна — тогда кубик навсегда остался бы меньше контейнера).
   */
  _width() {
    const w = this._root.offsetWidth || 0;
    const r = this._root.getBoundingClientRect().width;
    return Math.abs(r - w) < 1 ? r : w;
  }

  _observe() {
    const measure = (w) => {
      if (this._destroyed) return;
      if (w > 0 && Math.abs(w - this._size) > 0.5) this._layout(w);
    };
    measure(this._width());
    if (typeof this.win.ResizeObserver === 'function') {
      this._ro = new this.win.ResizeObserver((entries) => {
        const e = entries[entries.length - 1];
        // contentRect — размер по раскладке (без трансформаций), с дробной частью.
        measure(e && e.contentRect ? e.contentRect.width : this._width());
      });
      this._ro.observe(this._root);
    } else {
      this._onWinResize = () => measure(this._width());
      this.win.addEventListener('resize', this._onWinResize);
    }
  }

  _layout(size) {
    const p = size / SIZE_PER_PITCH;
    this._size = size;
    this._p = p;
    const root = this._root;
    root.style.setProperty('--c3d-p', `${fx(p)}px`);
    root.style.fontSize = `${fx(p * 0.4)}px`;
    this._scene.style.perspective = `${fx(size * PERSPECTIVE)}px`;
    const busy = new Set(this._current && this._current.anim ? this._current.anim.map((a) => a.el) : []);
    for (const c of this._cubies) {
      c._base = `translate3d(${fx(c._pos[0] * p)}px,${fx(-c._pos[1] * p)}px,${fx(c._pos[2] * p)}px)`;
      if (!busy.has(c)) c.style.transform = c._base;
    }
    // Грани чуть больше шага (на 1px), чтобы между соседними не просвечивали волоски.
    const fs = p + 1;
    for (const f of FACELETS) {
      const face = this._faces[f.i];
      face.style.width = `${fx(fs)}px`;
      face.style.height = `${fx(fs)}px`;
      face.style.left = `${fx(-fs / 2)}px`;
      face.style.top = `${fx(-fs / 2)}px`;
      face.style.transform = planeMatrix(f.face, toCss(scale(f.normal, p / 2)));
    }
    const os = 3 * p;
    const lift = 1.5 * p + Math.max(1.5, p * 0.035);
    for (const face of FACES) {
      const ov = this._overlays[face];
      ov.style.width = `${fx(os)}px`;
      ov.style.height = `${fx(os)}px`;
      ov.style.left = `${fx(-os / 2)}px`;
      ov.style.top = `${fx(-os / 2)}px`;
      ov.style.transform = planeMatrix(face, toCss(scale(FACE_BASIS[face].normal, lift)));
    }
  }

  _applyView() {
    const { rx, ry } = this._view;
    this._cube.style.transform = `rotateX(${fx(rx)}deg) rotateY(${fx(ry)}deg)`;
    this._renderArrow(false);
  }

  _easeView() {
    this._root.classList.add('c3d-ease');
    clearTimeout(this._easeTimer);
    this._easeTimer = setTimeout(() => this._root.classList.remove('c3d-ease'), 550);
  }

  _paint() {
    const s = this._state;
    for (let i = 0; i < 54; i++) {
      const c = s[i];
      if (this._painted[i] === c) continue;
      this._painted[i] = c;
      const info = COLOR_INFO[c];
      const st = this._stickers[i];
      st.style.backgroundColor = info ? info.hex : UNKNOWN_COLOR;
      st.dataset.c = c;
      st.classList.toggle('c3d-dark', !info || DARK_LABEL.has(c));
      this._labelEls[i].textContent = info ? info.label : '?';
    }
  }

  _renderArrow(force) {
    const move = this._arrowMove;
    if (!move) {
      if (this._arrowKey !== null || force) {
        for (const face of FACES) {
          this._overlays[face].classList.remove('c3d-show');
          this._overlays[face].textContent = '';
        }
      }
      this._arrowKey = null;
      return;
    }
    const spec = arrowSpec(move, this._view);
    const key = `${move}|${spec.face}|${spec.kind}`;
    if (!force && key === this._arrowKey) return;
    this._arrowKey = key;
    for (const face of FACES) {
      const ov = this._overlays[face];
      if (face === spec.face) {
        ov.innerHTML = arrowMarkup(spec, { animate: !prefersReducedMotion() });
        ov.classList.add('c3d-show');
      } else {
        ov.classList.remove('c3d-show');
        ov.textContent = '';
      }
    }
  }

  // ---------- анимация ходов ----------

  _enqueue(move, duration, onStart = null) {
    if (this._destroyed) return Promise.resolve({ applied: false, state: this._state });
    return new Promise((resolve) => {
      const job = { move, duration, onStart, resolve: null };
      job.resolve = (r) => resolve({ ...r, error: job.error });
      this._queue.push(job);
      this._pump();
    });
  }

  _pump() {
    if (this._current || !this._queue.length || this._destroyed) return;
    this._start(this._queue.shift());
  }

  _sleep(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(t);
        this._sleepers.delete(wake);
        resolve();
      };
      const t = setTimeout(wake, ms);
      this._sleepers.add(wake);
    });
  }

  _start(job) {
    this._current = job;
    job.anim = [];
    job.anims = [];
    job.caps = [];
    if (typeof job.onStart === 'function') {
      try {
        job.onStart();
      } catch (e) {
        job.error = e;
      }
      // stop()/setState()/destroy() прямо из onMove: ход уже доведён до конца и отпущен.
      if (job.done || this._current !== job) return;
    }
    const info = moveInfo(job.move);
    const q = info.quarterTurns;
    let dur = job.duration != null && Number.isFinite(Number(job.duration)) ? Number(job.duration) : this._speed;
    dur = Math.max(0, dur);
    if (Math.abs(q) === 2) dur *= 1.5;

    if (prefersReducedMotion() || dur < 16 || !this._p) {
      // Без движения: сразу новое состояние. При «меньше движения» сохраняем паузу,
      // чтобы последовательность можно было проследить глазами.
      this._complete(job);
      if (prefersReducedMotion() && dur >= 16) job.hold = setTimeout(() => this._release(job, true), dur);
      else this._release(job, true);
      return;
    }

    const ai = AXIS_INDEX[info.axis];
    const from = cssRotate(info.axis, 0);
    const to = cssRotate(info.axis, q * 90);
    for (const c of this._cubies) {
      if (!info.layers.includes(c._pos[ai])) continue;
      job.anim.push({ el: c, from: `${from} ${c._base}`, to: `${to} ${c._base}` });
    }
    this._makeCaps(info, job, from, to);
    this._root.classList.add('c3d-busy');

    const canAnimate = typeof this._cube.animate === 'function';
    if (canAnimate) {
      for (const a of job.anim) {
        a.el.style.transform = a.from;
        job.anims.push(a.el.animate([{ transform: a.from }, { transform: a.to }], {
          duration: dur, easing: EASING, fill: 'forwards',
        }));
      }
      job.anims[0].onfinish = () => this._finishJob(job);
    } else {
      const t0 = performance.now();
      const frame = (now) => {
        if (job.done) return;
        // Метка кадра rAF может быть чуть раньше t0 — без отрицательного «рывка назад».
        const t = Math.min(1, Math.max(0, (now - t0) / dur));
        const r = cssRotate(info.axis, q * 90 * ease(t));
        for (const a of job.anim) a.el.style.transform = `${r} ${a.el._base || ''}`;
        if (t < 1) job.raf = this.win.requestAnimationFrame(frame);
        else this._finishJob(job);
      };
      job.raf = this.win.requestAnimationFrame(frame);
    }
    // Страховка: в фоновой вкладке анимации могут не закончиться сами.
    job.safety = setTimeout(() => this._finishJob(job), dur + 600);
  }

  _makeCaps(info, job, from, to) {
    const a = AXIS_VEC[info.axis];
    const p = this._p;
    const size = 3 * p;
    const cap = (face, t, parent) => {
      const d = this._el('c3d-cap', parent);
      d.style.width = `${fx(size)}px`;
      d.style.height = `${fx(size)}px`;
      d.style.left = `${fx(-size / 2)}px`;
      d.style.top = `${fx(-size / 2)}px`;
      d.style.transform = planeMatrix(face, t);
      return d;
    };
    for (const k of [-1, 0]) {
      const inLow = info.layers.includes(k);
      const inHigh = info.layers.includes(k + 1);
      if (inLow === inHigh) continue;
      const t = toCss(scale(a, (k + 0.5) * p));
      const movingFace = faceWithNormal(scale(a, inHigh ? -1 : 1));
      const fixedFace = faceWithNormal(scale(a, inHigh ? 1 : -1));
      const wrap = this._el('c3d-capwrap', this._cube);
      wrap._base = '';
      cap(movingFace, t, wrap);
      job.caps.push(wrap, cap(fixedFace, t, this._cube));
      job.anim.push({ el: wrap, from, to });
    }
  }

  _finishJob(job) {
    if (job.done || this._current !== job) return;
    this._complete(job);
    this._release(job, true);
  }

  /** Довести ход до конца: поворот снять, состояние применить, цвета перерисовать. */
  _complete(job) {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.safety);
    if (job.raf) this.win.cancelAnimationFrame(job.raf);
    if (job.anim.length) {
      for (const a of job.anim) a.el.style.transform = a.to;
      for (const an of job.anims) {
        try {
          an.onfinish = null;
          an.cancel();
        } catch { /* ignore */ }
      }
      if (typeof this._beforeCommit === 'function') {
        try {
          this._beforeCommit(job.move);
        } catch (e) {
          console.error(e);
        }
      }
      for (const a of job.anim) a.el.style.transform = a.el._base || '';
      for (const c of job.caps) c.remove();
    }
    this._root.classList.remove('c3d-busy');
    this._state = applyMove(this._state, job.move);
    this._paint();
  }

  _release(job, pump) {
    clearTimeout(job.hold);
    if (job.released) return;
    job.released = true;
    if (this._current === job) this._current = null;
    job.resolve({ applied: true, state: this._state });
    if (pump) this._pump();
  }

  // ---------- вращение и касания ----------

  _bindPointer() {
    if (!this._interactive && !this._onTap) return;
    const root = this._root;
    const TAP_PX = 6;
    const onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // Второй палец во время жеста не мешает. Новое «главное» касание значит, что
      // прежний жест уже закончился (даже если его pointerup потерялся), — начинаем заново.
      if (this._ptr && !e.isPrimary) return;
      if (this._ptr) root.classList.remove('c3d-dragging');
      this._ptr = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        view: { ...this._view },
        dragging: false,
        face: e.target && e.target.closest ? e.target.closest('.c3d-face') : null,
      };
      if (this._interactive) {
        try {
          root.setPointerCapture(e.pointerId);
        } catch { /* ignore */ }
      }
    };
    const onMove = (e) => {
      const p = this._ptr;
      if (!p || e.pointerId !== p.id) return;
      const dx = e.clientX - p.x0;
      const dy = e.clientY - p.y0;
      if (!p.dragging && this._interactive && Math.hypot(dx, dy) >= TAP_PX) {
        p.dragging = true;
        root.classList.add('c3d-dragging');
        root.classList.remove('c3d-ease');
      }
      if (!p.dragging) return;
      e.preventDefault();
      const k = 200 / Math.max(160, this._size || 300);
      this._pendingView = normalizeView({ rx: p.view.rx - dy * k, ry: p.view.ry + dx * k });
      if (!this._raf) {
        this._raf = this.win.requestAnimationFrame(() => {
          this._raf = 0;
          if (this._pendingView && !this._destroyed) {
            this._view = this._pendingView;
            this._pendingView = null;
            this._applyView();
          }
        });
      }
    };
    const onUp = (e) => {
      const p = this._ptr;
      if (!p || e.pointerId !== p.id) return;
      this._ptr = null;
      root.classList.remove('c3d-dragging');
      if (p.dragging || e.type === 'pointercancel') return;
      if (Math.hypot(e.clientX - p.x0, e.clientY - p.y0) >= TAP_PX) return;
      const i = p.face ? Number(p.face.dataset.i) : -1;
      if (i >= 0 && this._onTap) {
        this._lastTap = null;
        this._onTap(i);
        return;
      }
      if (!this._interactive) return;
      const now = Date.now();
      const last = this._lastTap;
      if (last && now - last.t < 350 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
        this._lastTap = null;
        this.resetView();
      } else {
        this._lastTap = { t: now, x: e.clientX, y: e.clientY };
      }
    };
    // Без захвата указателя (режим «только касания») палец может уйти с кубика —
    // тогда касание не засчитывается и следующее начинается с чистого листа.
    const onLost = (e) => {
      const p = this._ptr;
      if (!p || e.pointerId !== p.id) return;
      // lostpointercapture всплывает: наклейка теряет неявный захват касания, когда его
      // забирает корень, — это не конец жеста.
      if (e.type === 'lostpointercapture' && e.target !== root) return;
      if (e.type === 'pointerleave' && p.dragging) return;
      this._ptr = null;
      root.classList.remove('c3d-dragging');
    };
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    root.addEventListener('pointerleave', onLost);
    root.addEventListener('lostpointercapture', onLost);
    root.addEventListener('dblclick', (e) => e.preventDefault());
  }
}

export default Cube3D;
