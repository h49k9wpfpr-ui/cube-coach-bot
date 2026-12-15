// Распознавание цветов кубика по снимкам — всё локально, без сервисов и библиотек.
//
// Модуль чистый (без DOM): работает и в браузере, и в Node (тесты).
//
//   rgbToLab([r,g,b]) → [L, a, b]           sRGB → линейный RGB → XYZ (D65) → CIELAB
//   deltaE(lab1, lab2) → число               разница цветов CIEDE2000
//   sampleFace(imageData, {x, y, size})      9 средних цветов сетки 3×3 в квадрате кадра
//   classifyFace(samples9, refs?)            быстрая подсказка цветов одной грани (превью)
//   classifyStickers(samples54, options?)    итог: состояние кубика, ровно по 9 каждого цвета
//   refsFromCenters(samples54, state)        калибровка {цвет: [r,g,b]} для classifyFace
//   PALETTE, srgbToLinear, linearToSrgb, linearToLab, labToLinear, hungarian — помощники
//
// Цвета — буквы модели: w y r o g b. Образцы — [r, g, b] в 0…255 (sRGB).
//
// Как распознаётся весь кубик (classifyStickers):
//   1) баланс белого — по самому бесцветному центру или «серому миру» (на кубике ровно по 9
//      наклеек каждого цвета); берётся вариант, после которого цвета ближе к палитре;
//      плюс прикидка экспозиции/оттенка каждой грани (грани снимают отдельными кадрами);
//   2) центры называются лучшей из 720 перестановок цветов (с отблеском и экспозицией);
//   3) стоимость «наклейка → цвет» — CIEDE2000 до кластера этого цвета (сначала — образец
//      центра) и до опорного цвета, с учётом возможного бесцветного отблеска;
//   4) венгерский алгоритм 48×48 (центры закреплены, по 8 мест на цвет) → ровно по 9;
//      затем кластеры и свет граней уточняются и назначение повторяется;
//   5) детали: углы (8×8, три поворота) и рёбра (12×12, два положения) — венгерским
//      алгоритмом, каждая существующая деталь ровно один раз; дешёвые нарушения законов
//      кубика (сумма поворотов углов, чётность переворотов рёбер и перестановок) чинятся.
//      Если цвета явно не складываются в детали (грань снята повёрнутой, кубик собран
//      неправильно), остаётся результат шага 4 — проверка кубика честно покажет ошибку;
//   6) уверенность — отрыв от самой дешёвой перекраски при тех же ограничениях.

import { COLORS, CORNERS, EDGES } from '../cube/model.js';

/** Типичные цвета наклеек на фото при нейтральном свете (опорная палитра). */
export const PALETTE = Object.freeze({
  w: Object.freeze([235, 235, 228]),
  y: Object.freeze([245, 205, 25]),
  r: Object.freeze([185, 20, 35]),
  o: Object.freeze([250, 105, 15]),
  g: Object.freeze([0, 150, 70]),
  b: Object.freeze([10, 70, 175]),
});

/** Индексы центров в порядке наклеек модели (U R F D L B). */
const CENTER_INDEX = [4, 13, 22, 31, 40, 49];

// ---------------------------------------------------------------------------
// Цветовые пространства

/** Компонента sRGB (0…255) → линейная яркость (0…1). */
export function srgbToLinear(c) {
  const v = Math.min(Math.max(c, 0), 255) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** Линейная яркость (0…1) → компонента sRGB (0…255, без округления и обрезки сверху). */
export function linearToSrgb(v) {
  const x = Math.max(v, 0);
  const s = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return s * 255;
}

const XN = 0.95047;
const YN = 1.0;
const ZN = 1.08883;
const EPS = Math.pow(6 / 29, 3);

function labF(t) {
  return t > EPS ? Math.cbrt(t) : t / (3 * (6 / 29) * (6 / 29)) + 4 / 29;
}

/** Линейный RGB (0…1, допускается чуть больше 1) → CIELAB. */
export function linearToLab([R, G, B]) {
  const X = 0.4124564 * R + 0.3575761 * G + 0.1804375 * B;
  const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const Z = 0.0193339 * R + 0.119192 * G + 0.9503041 * B;
  const fx = labF(X / XN);
  const fy = labF(Y / YN);
  const fz = labF(Z / ZN);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** sRGB [r, g, b] (0…255) → CIELAB [L, a, b] (освещение D65). */
export function rgbToLab(rgb) {
  return linearToLab([srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2])]);
}

const RAD = Math.PI / 180;
const POW25_7 = Math.pow(25, 7);

/** Разница цветов CIEDE2000 (Sharma, Wu, Dalal, 2005). 1 ≈ едва заметная разница. */
export function deltaE(lab1, lab2) {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + POW25_7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = C1p === 0 ? 0 : (Math.atan2(b1, a1p) / RAD + 360) % 360;
  const h2p = C2p === 0 ? 0 : (Math.atan2(b2, a2p) / RAD + 360) % 360;

  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * RAD) / 2);

  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) > 180) hbp = h1p + h2p < 360 ? hbp + 360 : hbp - 360;
    hbp /= 2;
  }
  const T = 1
    - 0.17 * Math.cos((hbp - 30) * RAD)
    + 0.24 * Math.cos(2 * hbp * RAD)
    + 0.32 * Math.cos((3 * hbp + 6) * RAD)
    - 0.2 * Math.cos((4 * hbp - 63) * RAD);
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Cbp7 = Math.pow(Cbp, 7);
  const RC = 2 * Math.sqrt(Cbp7 / (Cbp7 + POW25_7));
  const SL = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const SC = 1 + 0.045 * Cbp;
  const SH = 1 + 0.015 * Cbp * T;
  const RT = -Math.sin(2 * dTheta * RAD) * RC;
  const tL = dLp / SL;
  const tC = dCp / SC;
  const tH = dHp / SH;
  return Math.sqrt(tL * tL + tC * tC + tH * tH + RT * tC * tH);
}

// ---------------------------------------------------------------------------
// Снятие цветов с кадра

/** Какая часть стороны клетки берётся для замера (0.67² ≈ 45 % площади, по центру). */
const INNER = 0.67;
/** Не больше стольких точек по стороне клетки — достаточно для устойчивого среднего. */
const MAX_SIDE_POINTS = 28;

function quantile(sorted, q) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// Среднее по середине распределения (от 25-го до 75-го перцентиля) — устойчиво к выбросам.
function trimmedMean(values) {
  const s = values.slice().sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  if (n < 4) return quantile(s, 0.5);
  const lo = Math.floor(n * 0.25);
  const hi = Math.max(lo + 1, Math.ceil(n * 0.75));
  let sum = 0;
  for (let i = lo; i < hi; i++) sum += s[i];
  return sum / (hi - lo);
}

// Один цвет клетки по набору точек: без бликов и тёмных краёв, если остаётся достаточно точек.
function robustColor(px) {
  const n = px.length / 3;
  if (n === 0) return [0, 0, 0];
  const mins = new Array(n);
  const maxs = new Array(n);
  for (let k = 0; k < n; k++) {
    const r = px[3 * k];
    const g = px[3 * k + 1];
    const b = px[3 * k + 2];
    mins[k] = Math.min(r, g, b);
    maxs[k] = Math.max(r, g, b);
  }
  // Блик — точка намного «белее» обычной точки клетки или почти пересвеченная бесцветная.
  const typicalMin = quantile(mins.slice().sort((a, b) => a - b), 0.3);
  const glareMin = Math.max(typicalMin + 55, 150);
  const glare = (k) => mins[k] >= glareMin || (mins[k] >= 248 && typicalMin < 200);
  const nonGlare = [];
  for (let k = 0; k < n; k++) if (!glare(k)) nonGlare.push(k);
  // Тёмная точка — чёрная рамка между наклейками или глубокая тень.
  const typicalMax = quantile(nonGlare.map((k) => maxs[k]).sort((a, b) => a - b), 0.6);
  const clean = nonGlare.filter((k) => maxs[k] >= typicalMax * 0.45);

  let use;
  if (clean.length >= Math.max(4, n * 0.25)) use = clean;
  else if (nonGlare.length >= Math.max(3, n * 0.1)) use = nonGlare;
  else use = Array.from({ length: n }, (_, k) => k);

  const out = [];
  for (let ch = 0; ch < 3; ch++) out.push(Math.round(trimmedMean(use.map((k) => px[3 * k + ch]))));
  return out;
}

/**
 * Средние цвета 9 наклеек в квадрате кадра.
 * imageData — {width, height, data: RGBA} (как у canvas); rect — квадрат грани в пикселях кадра.
 * Без rect берётся центральный квадрат кадра. Возвращает [[r,g,b] × 9] по строкам.
 */
export function sampleFace(imageData, rect) {
  const { width, height, data } = imageData;
  let { x, y, size } = rect || {};
  if (!(size > 0)) {
    size = Math.min(width, height);
    x = (width - size) / 2;
    y = (height - size) / 2;
  }
  x = Number(x) || 0;
  y = Number(y) || 0;
  const cell = size / 3;
  const inner = cell * INNER;
  const margin = (cell - inner) / 2;
  const step = Math.max(1, inner / MAX_SIDE_POINTS);
  const result = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const x0 = x + col * cell + margin;
      const y0 = y + row * cell + margin;
      const px = [];
      for (let py = y0 + step / 2; py < y0 + inner; py += step) {
        const iy = Math.floor(py);
        if (iy < 0 || iy >= height) continue;
        for (let qx = x0 + step / 2; qx < x0 + inner; qx += step) {
          const ix = Math.floor(qx);
          if (ix < 0 || ix >= width) continue;
          const o = (iy * width + ix) * 4;
          px.push(data[o], data[o + 1], data[o + 2]);
        }
      }
      result.push(robustColor(px));
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Общие помощники классификации

function checkRgb(s, i) {
  if (!Array.isArray(s) && !(s && typeof s.length === 'number')) {
    throw new TypeError(`Образец ${i}: ожидался цвет [r, g, b]`);
  }
  if (s.length < 3 || [0, 1, 2].some((k) => !Number.isFinite(Number(s[k])))) {
    throw new TypeError(`Образец ${i}: ожидался цвет [r, g, b]`);
  }
  return [Number(s[0]), Number(s[1]), Number(s[2])];
}

const toLinear = (rgb) => rgb.map(srgbToLinear);
const REF_LINEAR = Object.fromEntries(COLORS.map((c) => [c, toLinear(PALETTE[c])]));
const REF_LAB = Object.fromEntries(COLORS.map((c) => [c, linearToLab(REF_LINEAR[c])]));

function saturation([r, g, b]) {
  const mx = Math.max(r, g, b);
  return mx <= 0 ? 0 : (mx - Math.min(r, g, b)) / mx;
}

/** Нормированный отрыв лучшего варианта от второго: 0 — ничья, 1 — без сомнений. */
function marginConfidence(best, second) {
  if (!Number.isFinite(second)) return 1;
  const d = second - best;
  if (d <= 0) return 0;
  return Math.min(1, d / (d + 2 * Math.max(best, 0) + 1));
}

// ---------------------------------------------------------------------------
// Превью одной грани

// Поправки света для превью: экспозиция (во сколько раз светлее/темнее) и тёплый/холодный
// оттенок. Перебираем сетку и берём вариант, при котором 9 цветов грани ближе всего к палитре.
const EXPOSURES = [0.5, 0.7, 1, 1.4, 2, 2.8, 4, 5.6];
const TEMPS = [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6];
const tempGains = (t) => [1 - 0.25 * t, 1, 1 + 0.5 * t];

/** Насколько опорный центр «хуже» палитры: он лишь подсказывает, когда палитра далека. */
const REF_PENALTY = 4;

/**
 * Быстрая подсказка цветов грани во время съёмки.
 * refs — необязательная калибровка {цвет: [r,g,b]} по уже снятым центрам. Белый центр
 * (если не пересвечен) задаёт баланс белого; цветные центры — запасные образцы своих цветов
 * (помогают с непривычными оттенками конкретного кубика). Пересвеченные бликом цветные
 * центры не используются. Совет: добавьте в refs и центр текущей грани под ожидаемым
 * цветом (свет тот же) — так однотонная грань почти собранного кубика не «перекрасится».
 * Без калибровки свет грани подбирается сам (экспозиция и оттенок).
 * Возвращает {colors: string[9], confidence: number[9]}.
 */
export function classifyFace(samples9, refs) {
  if (!samples9 || samples9.length !== 9) throw new TypeError('classifyFace: нужно 9 образцов');
  const samples = Array.from(samples9, checkRgb);
  const cal = {};
  if (refs && typeof refs === 'object') {
    for (const c of COLORS) if (refs[c]) cal[c] = checkRgb(refs[c], c);
  }
  // Баланс белого — только по белому центру, если он не пересвечен и не слишком тёмный.
  // (Сумма цветных центров для этого не годится: у ярких цветов один канал обычно упирается
  // в 255, и «поправка» окрашивает белое, например, в розовый.)
  let gains = null;
  if (cal.w && Math.max(...cal.w) < 250 && Math.max(...cal.w) > 20) {
    const lw = toLinear(cal.w);
    gains = [0, 1, 2].map((k) => REF_LINEAR.w[k] / Math.max(lw[k], 1e-4));
  }
  for (const c of COLORS) {
    // Блик делает цветной центр почти белым — такой образец только мешает.
    if (cal[c] && c !== 'w' && saturation(cal[c]) < 0.3) delete cal[c];
  }
  const base = gains || [1, 1, 1];
  const refLab = {};
  for (const c of COLORS) if (cal[c]) refLab[c] = linearToLab(toLinear(cal[c]).map((v, k) => v * base[k]));
  const lin = samples.map(toLinear);
  const temps = gains ? [-0.1, 0, 0.1] : TEMPS;

  const scoreAll = (mul) => lin.map((l) => {
    const lab = linearToLab([l[0] * mul[0], l[1] * mul[1], l[2] * mul[2]]);
    return COLORS.map((c) => {
      const d = deltaE(lab, REF_LAB[c]);
      return refLab[c] ? Math.min(d, deltaE(lab, refLab[c]) + REF_PENALTY) : d;
    });
  });

  let best = null;
  for (const e of EXPOSURES) {
    for (const t of temps) {
      const tg = tempGains(t);
      const mul = [0, 1, 2].map((k) => base[k] * tg[k] * e);
      const scores = scoreAll(mul);
      let total = 2 * Math.abs(Math.log2(e)) + 8 * Math.abs(t);
      for (const row of scores) total += Math.min(...row);
      if (!best || total < best.total) best = { total, scores };
    }
  }

  const colors = [];
  const confidence = [];
  for (const row of best.scores) {
    const order = COLORS.map((c, k) => [c, row[k]]).sort((p, q) => p[1] - q[1]);
    colors.push(order[0][0]);
    confidence.push(round3(marginConfidence(order[0][1], order[1][1])));
  }
  return { colors, confidence };
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Итоговое распознавание всего кубика

// Стандартная схема: тройки цветов углов собранного кубика по часовой стрелке.
const STANDARD_CORNERS = ['wrg', 'wgo', 'wob', 'wbr', 'ygr', 'yog', 'ybo', 'yrb'];
const STANDARD_TRIPLES = new Set(
  STANDARD_CORNERS.flatMap((t) => [t, t[1] + t[2] + t[0], t[2] + t[0] + t[1]]),
);
const STANDARD_OPPOSITE = { w: 'y', y: 'w', r: 'o', o: 'r', g: 'b', b: 'g' };
/** Небольшой штраф за нестандартную раскраску центров: решает только почти-ничьи. */
const SCHEME_PENALTY = 6;

function isStandardScheme(names) {
  // names — цвета центров в порядке U R F D L B.
  const [U, R, F, D, L, B] = names;
  if (STANDARD_OPPOSITE[U] !== D || STANDARD_OPPOSITE[R] !== L || STANDARD_OPPOSITE[F] !== B) return false;
  return STANDARD_TRIPLES.has(U + R + F);
}

function permutations(list) {
  if (list.length <= 1) return [list.slice()];
  const out = [];
  list.forEach((head, i) => {
    const rest = list.slice(0, i).concat(list.slice(i + 1));
    for (const p of permutations(rest)) out.push([head, ...p]);
  });
  return out;
}
const COLOR_PERMS = permutations(COLORS);

/**
 * Венгерский алгоритм (минимальная стоимость назначения) для квадратной матрицы n×n.
 * Возвращает rowToCol: номер столбца для каждой строки.
 */
export function hungarian(cost) {
  const n = cost.length;
  const INF = Infinity;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1); // p[j] — строка, назначенная столбцу j (1-based)
  const way = new Int32Array(n + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(INF);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = INF;
      let j1 = 0;
      const row = cost[i0 - 1];
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = row[j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const rowToCol = new Array(n);
  for (let j = 1; j <= n; j++) rowToCol[p[j] - 1] = j - 1;
  return rowToCol;
}

// Варианты баланса белого: множители для линейного RGB, приводящие снимки к опорной палитре.
function gainCandidates(lin, rgb) {
  const out = [];
  // 1) Бесцветные светлые центры — кандидаты в белый (обычно он один, но блик тоже бесцветен).
  for (const i of CENTER_INDEX) {
    const s = rgb[i];
    const mx = Math.max(...s);
    if (saturation(s) < 0.5 && mx < 250 && mx > 20) {
      out.push({ gains: [0, 1, 2].map((k) => REF_LINEAR.w[k] / Math.max(lin[i][k], 1e-5)), method: 'white-center' });
    }
  }
  // 2) «Серый мир» относительно палитры: на кубике ровно по 9 наклеек каждого цвета,
  //    поэтому среднее всех наклеек ≈ свет × среднее палитры.
  const mean = [0, 0, 0];
  const refMean = [0, 0, 0];
  for (const l of lin) for (let k = 0; k < 3; k++) mean[k] += l[k] / 54;
  for (const c of COLORS) for (let k = 0; k < 3; k++) refMean[k] += REF_LINEAR[c][k] / 6;
  out.push({ gains: [0, 1, 2].map((k) => refMean[k] / Math.max(mean[k], 1e-5)), method: 'gray-world' });
  return out;
}

// Насколько хорошо снимки после баланса белого похожи на палитру (меньше — лучше).
function paletteFit(lin, gains) {
  let sum = 0;
  for (const l of lin) {
    const lab = linearToLab([l[0] * gains[0], l[1] * gains[1], l[2] * gains[2]]);
    let best = Infinity;
    for (const c of COLORS) best = Math.min(best, deltaE(lab, REF_LAB[c]));
    sum += best;
  }
  return sum;
}

// Стоимость «наклейка → цвет» учитывает блик: наблюдаемый цвет может быть цветом наклейки
// плюс бесцветный отблеск (в линейном RGB). Подбираем силу отблеска s с небольшим штрафом.
const W_CLUSTER = 0.7;
const W_REF = 0.3;
const GLARE_STEPS = [0, 0.03, 0.06, 0.1, 0.15, 0.21, 0.28, 0.36];
const GLARE_PENALTY = 30;
const CENTER_EXPOSURES = [0.6, 0.75, 0.88, 1, 1.14, 1.33, 1.6];
const CENTER_EXPOSURE_PENALTY = 4;

// Блик добавляет к цвету наклейки свет источника; после баланса белого он бесцветный.
function glareLab(base, s) {
  return linearToLab([base[0] + s, base[1] + s, base[2] + s]);
}

function costMatrix(lin, gains, faceGain, centroidLin) {
  const targets = COLORS.map((c) => GLARE_STEPS.map((s) => [
    glareLab(centroidLin[c], s), glareLab(REF_LINEAR[c], s), GLARE_PENALTY * s,
  ]));
  return lin.map((l, i) => {
    const g = faceGain[Math.floor(i / 9)];
    const lab = linearToLab([l[0] * gains[0] * g[0], l[1] * gains[1] * g[1], l[2] * gains[2] * g[2]]);
    return targets.map((steps) => {
      let best = Infinity;
      for (const [cl, rl, pen] of steps) {
        const d = W_CLUSTER * deltaE(lab, cl) + W_REF * deltaE(lab, rl) + pen;
        if (d < best) best = d;
      }
      return best;
    });
  });
}

function meanLab(list) {
  const out = [0, 0, 0];
  for (const l of list) for (let k = 0; k < 3; k++) out[k] += l[k] / list.length;
  return out;
}

// Центроид цвета: среднее Lab наклеек, без самых далёких (блики, ошибки).
function robustCentroid(labs) {
  if (labs.length <= 3) return meanLab(labs);
  const m = meanLab(labs);
  const sorted = labs.slice().sort((p, q) => deltaE(p, m) - deltaE(q, m));
  return meanLab(sorted.slice(0, Math.max(3, labs.length - 2)));
}

/**
 * Распознать весь кубик по 54 образцам в порядке наклеек модели (U R F D L B, по строкам).
 * Возвращает {state, confidence: number[54], whiteBalance: 'white-center' | 'gray-world',
 * pieces: boolean} — в state ровно по 9 наклеек каждого цвета. confidence — нормированный
 * отрыв выбранного цвета от лучшей альтернативы с учётом ограничений: ниже 0,3 —
 * «проверьте эту наклейку», около 1 — уверенно. Наклейки, которые пришлось бы поменять
 * вместе (пара «перепутаны местами»), получают одинаково низкую уверенность.
 * pieces = true — цвета сложились в настоящие детали кубика (каждая ровно один раз);
 * false — не сложились (чаще всего грань снята повёрнутой или кубик собран неправильно):
 * тогда state — «как увидено», а наклейки, мешающие деталям, помечены уверенностью < 0,3.
 * nearest: string[54] — цвет, ближайший к каждой наклейке самой по себе (без ограничений;
 * у центров — их название): где nearest[i] ≠ state[i], назначение «по 9» или детали
 * поменяли увиденный цвет — такую клетку стоит показать человеку. alternative: string[54] —
 * ближайший цвет, отличный от state[i] (что предложить вместо выбранного).
 * options.refineFaces = false — не подстраивать свет каждой грани (для сравнения в тестах);
 * options.pieces = false — не использовать детали (только «по 9 каждого цвета»).
 */
export function classifyStickers(samples54, options = {}) {
  if (!samples54 || samples54.length !== 54) throw new TypeError('classifyStickers: нужно 54 образца');
  const rgb = Array.from(samples54, checkRgb);
  const lin = rgb.map(toLinear);
  const refineFaces = !options || options.refineFaces !== false;

  // 1. Баланс белого: из кандидатов выбираем тот, после которого цвета ближе всего к палитре.
  let wb = null;
  for (const cand of gainCandidates(lin, rgb)) {
    const fit = paletteFit(lin, cand.gains);
    if (!wb || fit < wb.fit) wb = { ...cand, fit };
  }
  const { gains } = wb;
  const faceGain = refineFaces ? initialFaceGains(lin, gains) : Array.from({ length: 6 }, () => [1, 1, 1]);
  const labsFor = () => lin.map((l, i) => {
    const fg = faceGain[Math.floor(i / 9)];
    return linearToLab([l[0] * gains[0] * fg[0], l[1] * gains[1] * fg[1], l[2] * gains[2] * fg[2]]);
  });
  let labs = labsFor();

  // 2. Названия центров: лучшая из 720 перестановок. Грани снимали по отдельности, поэтому
  //    центру разрешена своя экспозиция (с небольшим штрафом) и отблеск.
  const glareRef = COLORS.map((c) => GLARE_STEPS.map((s) => [glareLab(REF_LINEAR[c], s), GLARE_PENALTY * s]));
  const centerCost = CENTER_INDEX.map((i, f) => {
    const exposed = CENTER_EXPOSURES.map((e) => [
      linearToLab([0, 1, 2].map((k) => lin[i][k] * gains[k] * faceGain[f][k] * e)),
      CENTER_EXPOSURE_PENALTY * Math.abs(Math.log2(e)),
    ]);
    return glareRef.map((steps) => {
      let best = Infinity;
      for (const [lab, pen] of steps) {
        for (const [x, epen] of exposed) best = Math.min(best, deltaE(x, lab) + pen + epen);
      }
      return best;
    });
  });
  const permCosts = COLOR_PERMS.map((perm) => {
    let sum = 0;
    for (let f = 0; f < 6; f++) sum += centerCost[f][COLORS.indexOf(perm[f])];
    if (!isStandardScheme(perm)) sum += SCHEME_PENALTY;
    return sum;
  });
  let bestPerm = 0;
  for (let p = 1; p < permCosts.length; p++) if (permCosts[p] < permCosts[bestPerm]) bestPerm = p;
  const centerNames = COLOR_PERMS[bestPerm];
  // Уверенность центра: насколько дороже лучшая раскладка, где у него другое название.
  const centerConfidence = CENTER_INDEX.map((_, f) => {
    let alt = Infinity;
    for (let p = 0; p < COLOR_PERMS.length; p++) {
      if (COLOR_PERMS[p][f] !== centerNames[f] && permCosts[p] < alt) alt = permCosts[p];
    }
    return marginConfidence(0, (alt - permCosts[bestPerm]) / 2);
  });

  const fixed = new Map(CENTER_INDEX.map((i, f) => [i, centerNames[f]]));
  const free = [];
  for (let i = 0; i < 54; i++) if (!fixed.has(i)) free.push(i);
  const slots = [];
  for (const c of COLORS) for (let k = 0; k < 8; k++) slots.push(c);

  let centroids = Object.fromEntries(CENTER_INDEX.map((i, f) => [centerNames[f], labs[i]]));
  let assign = null;
  let cost = null;

  const solve = () => {
    const centroidLin = Object.fromEntries(COLORS.map((c) => [c, labToLinear(centroids[c])]));
    cost = costMatrix(lin, gains, faceGain, centroidLin);
    const matrix = free.map((i) => slots.map((c) => cost[i][COLORS.indexOf(c)]));
    const rowToCol = hungarian(matrix);
    const next = new Array(54);
    for (const [i, c] of fixed) next[i] = c;
    free.forEach((i, r) => { next[i] = slots[rowToCol[r]]; });
    return next;
  };

  const updateCentroids = () => {
    const groups = Object.fromEntries(COLORS.map((c) => [c, []]));
    for (let i = 0; i < 54; i++) groups[assign[i]].push(labs[i]);
    centroids = Object.fromEntries(COLORS.map((c) => [c, robustCentroid(groups[c])]));
  };

  // 3–4. Назначение с ограничением «по 9», затем уточнение кластеров и света каждой грани.
  for (let iter = 0; iter < 7; iter++) {
    const next = solve();
    const same = assign && next.every((c, i) => c === assign[i]);
    assign = next;
    if (same && iter >= 2) break;
    updateCentroids();
    if (refineFaces && iter >= 1) {
      refineFaceGains(lin, gains, faceGain, assign, centroids, cost);
      labs = labsFor();
      updateCentroids();
    }
  }

  // 5. Детали настоящего кубика: каждый угол и каждое ребро — одна из существующих деталей
  //    (по цветам центров), каждая ровно один раз. Это гораздо сильнее, чем «по 9 каждого
  //    цвета»: например, на почти собранном кубике пересвеченный оранжевый и жёлтый
  //    различаются по тому, какая деталь из них получается. Если же цвета явно не складываются
  //    в детали (грань снята повёрнутой, наклейки переклеены), честно оставляем «по 9», а
  //    проверка кубика покажет, что не так.
  const usePieces = !options || options.pieces !== false;
  const choose = (res) => (res.strict.plausible ? res.strict : res.loose.plausible ? res.loose : null);
  const firstPieces = usePieces ? pieceAssignment(cost, assign, centerNames) : null;
  let pieces = firstPieces ? choose(firstPieces) : null;
  if (pieces && pieces.state.some((c, i) => c !== assign[i])) {
    // Кластеры и свет граней по согласованному назначению — и ещё раз детали.
    const colourAssign = assign;
    const colourCost = cost;
    assign = pieces.state;
    updateCentroids();
    if (refineFaces) {
      refineFaceGains(lin, gains, faceGain, assign, centroids, cost);
      labs = labsFor();
      updateCentroids();
    }
    const centroidLin = Object.fromEntries(COLORS.map((c) => [c, labToLinear(centroids[c])]));
    cost = costMatrix(lin, gains, faceGain, centroidLin);
    pieces = choose(pieceAssignment(cost, colourAssign, centerNames));
    assign = colourAssign;
    if (!pieces) cost = colourCost;
  }

  // 6. Уверенность: во сколько обойдётся сменить цвет наклейки при тех же ограничениях.
  let confidence;
  if (pieces) {
    assign = pieces.state;
    confidence = assign.map((c, i) => {
      if (fixed.has(i)) return round3(centerConfidence[CENTER_INDEX.indexOf(i)]);
      const own = cost[i][COLORS.indexOf(c)];
      return round3(marginConfidence(own, own + Math.max(0, pieces.regret[i])));
    });
  } else {
    confidence = stickerConfidence(assign, cost, fixed, centerConfidence);
    // Цвета не складываются в детали: под подозрением наклейки, которые пришлось бы
    // перекрасить, чтобы детали сошлись, — просим их проверить.
    if (firstPieces) {
      firstPieces.loose.state.forEach((c, i) => {
        if (c !== assign[i] && !fixed.has(i)) confidence[i] = Math.min(confidence[i], SUSPECT_CONFIDENCE);
      });
    }
  }
  // 7. Для проверки человеком: каждая наклейка сама по себе, без ограничений «по 9» и деталей.
  //    Ограничения обычно точнее, но одна неверно увиденная наклейка может «сдвинуть» цвет
  //    другой; nearest показывает, где назначение разошлось с тем, что видно на снимке, а
  //    alternative — какой цвет предложить человеку вместо выбранного.
  const ranked = cost.map((row) => COLORS.map((c, k) => [c, row[k]]).sort((a, b) => a[1] - b[1]));
  const nearest = assign.map((c, i) => (fixed.has(i) ? c : ranked[i][0][0]));
  const alternative = assign.map((c, i) => {
    const alt = ranked[i].find(([x]) => x !== c);
    return alt ? alt[0] : c;
  });
  return {
    state: assign.join(''), confidence, whiteBalance: wb.method, pieces: Boolean(pieces), nearest, alternative,
  };
}

// ---------------------------------------------------------------------------
// Детали: углы и рёбра

/** Цена, выше которой перекраска одной наклейки ради деталей считается неправдоподобной. */
const PIECE_EXCESS_LIMIT = 18;
/**
 * Законы кубика чиним, только если поправка дешёвая (на кубике есть по-настоящему
 * неоднозначная деталь). Дорогая поправка значит, что кубик, скорее всего, собран
 * неправильно (перевёрнутое ребро, повёрнутый угол) — это честно покажет проверка кубика.
 */
const LAW_FIX_LIMIT = 12;
/** Уверенность наклеек, из-за которых цвета не складываются в детали (ниже порога 0,3). */
const SUSPECT_CONFIDENCE = 0.25;

// Назначение деталей по местам: углы (8×8, три поворота) и рёбра (12×12, два положения)
// венгерским алгоритмом. Детали берутся из цветов центров (подходит и нестандартная
// раскраска). regret[i] — насколько дороже лучшая раскладка деталей, где у наклейки i другой
// цвет (точно: перебор детали на её месте и оптимальное назначение остальных).
// Затем — законы настоящего кубика: сумма поворотов углов кратна 3, перевёрнутых рёбер —
// чётное число, чётность перестановок углов и рёбер совпадает. Если закон нарушен, берётся
// самая дешёвая поправка (обычно неоднозначная пара «жёлтый/оранжевый» на одной детали).
// Возвращает варианты strict (с законами) и loose (только детали): {state, regret, plausible}.
function pieceAssignment(cost, colourAssign, centerNames) {
  const ci = (c) => COLORS.indexOf(c);
  const regret = new Array(54).fill(Infinity);
  const groups = [CORNERS, EDGES].map((slots) => {
    const n = slots.length;
    const k = slots[0].length;
    const piecesOf = slots.map((slot) => slot.map((i) => centerNames[Math.floor(i / 9)]));
    // c3[s][p][o] — цена детали p на месте s в положении o (наклейка j места — цвет (j+o)%k).
    const c3 = slots.map((slot) => piecesOf.map((piece) => Array.from({ length: k }, (_, o) => {
      let sum = 0;
      for (let j = 0; j < k; j++) sum += cost[slot[j]][ci(piece[(j + o) % k])];
      return sum;
    })));
    const best = c3.map((row) => row.map((oris) => Math.min(...oris)));
    const perm = hungarian(best);
    const bestOri = (s, p) => c3[s][p].indexOf(best[s][p]);
    const ori = perm.map((p, s) => bestOri(s, p));
    let total = 0;
    for (let s = 0; s < n; s++) total += best[s][perm[s]];
    const colourAt = (s, j, p = perm[s], o = ori[s]) => piecesOf[p][(j + o) % k];
    // Точная цена альтернатив: деталь q в положении o на месте s + лучшие остальные.
    for (let s = 0; s < n; s++) {
      for (let q = 0; q < n; q++) {
        const rest = restCost(best, s, q);
        for (let o = 0; o < k; o++) {
          const alt = c3[s][q][o] + rest - total;
          slots[s].forEach((i, j) => {
            if (colourAt(s, j, q, o) !== colourAt(s, j) && alt < regret[i]) regret[i] = alt;
          });
        }
      }
    }
    return { slots, n, k, c3, best, perm, ori, bestOri, colourAt };
  });

  const render = () => {
    const out = colourAssign.slice();
    for (const g of groups) {
      for (let s = 0; s < g.n; s++) g.slots[s].forEach((i, j) => { out[i] = g.colourAt(s, j); });
    }
    return out;
  };
  const plausibleState = (state) => state.every((c, i) => cost[i][ci(c)] - cost[i][ci(colourAssign[i])] <= PIECE_EXCESS_LIMIT);

  const looseState = render();
  const loose = { state: looseState, regret: regret.slice(), plausible: plausibleState(looseState) };

  // Поправка: из кандидатов {delta, apply, touches} выбрать самый дешёвый; наклейки, которые
  // меняет он или следующий за ним кандидат, получают regret не больше разницы их цен.
  const strictRegret = regret.slice();
  const fix = (candidates) => {
    if (!candidates.length) return;
    candidates.sort((a, b) => a.delta - b.delta);
    const [first, second] = candidates;
    if (!(first.delta <= LAW_FIX_LIMIT)) return;
    const before = render();
    first.apply();
    const after = render();
    const margin = second ? second.delta - first.delta : Infinity;
    for (let i = 0; i < 54; i++) if (before[i] !== after[i]) strictRegret[i] = margin;
    if (second) for (const i of second.touches) strictRegret[i] = Math.min(strictRegret[i], margin);
  };
  const [corners, edges] = groups;
  const parity = (perm) => {
    const seen = new Array(perm.length).fill(false);
    let cycles = 0;
    for (let s = 0; s < perm.length; s++) {
      if (seen[s]) continue;
      cycles++;
      for (let v = s; !seen[v]; v = perm[v]) seen[v] = true;
    }
    return (perm.length - cycles) % 2;
  };
  // 1) Чётность: поменять местами две детали (углы или рёбра).
  if (parity(corners.perm) !== parity(edges.perm)) {
    const cands = [];
    for (const g of groups) {
      for (let s1 = 0; s1 < g.n; s1++) {
        for (let s2 = s1 + 1; s2 < g.n; s2++) {
          const p1 = g.perm[s1];
          const p2 = g.perm[s2];
          cands.push({
            delta: g.best[s1][p2] + g.best[s2][p1] - g.best[s1][p1] - g.best[s2][p2],
            touches: [...g.slots[s1], ...g.slots[s2]],
            apply: () => {
              g.perm[s1] = p2;
              g.perm[s2] = p1;
              g.ori[s1] = g.bestOri(s1, p2);
              g.ori[s2] = g.bestOri(s2, p1);
            },
          });
        }
      }
    }
    fix(cands);
  }
  // 2) Повороты углов: сумма кратна 3 — повернуть один угол или два одинаково.
  const twist = corners.ori.reduce((a, b) => a + b, 0) % 3;
  if (twist) {
    const cands = [];
    const turn = (s, a) => (corners.ori[s] + a) % 3;
    const price = (s, a) => corners.c3[s][corners.perm[s]][turn(s, a)] - corners.c3[s][corners.perm[s]][corners.ori[s]];
    const one = (3 - twist) % 3; // один угол: a ≡ −twist
    const two = twist; // два угла по a: 2a ≡ −twist
    for (let s = 0; s < 8; s++) {
      cands.push({ delta: price(s, one), touches: corners.slots[s], apply: () => { corners.ori[s] = turn(s, one); } });
      for (let s2 = s + 1; s2 < 8; s2++) {
        cands.push({
          delta: price(s, two) + price(s2, two),
          touches: [...corners.slots[s], ...corners.slots[s2]],
          apply: () => {
            const a = turn(s, two);
            const b = turn(s2, two);
            corners.ori[s] = a;
            corners.ori[s2] = b;
          },
        });
      }
    }
    fix(cands);
  }
  // 3) Перевёрнутые рёбра: чётное число — перевернуть одно ребро.
  if (edges.ori.reduce((a, b) => a + b, 0) % 2) {
    const cands = [];
    for (let s = 0; s < 12; s++) {
      const p = edges.perm[s];
      const o = edges.ori[s];
      cands.push({ delta: edges.c3[s][p][1 - o] - edges.c3[s][p][o], touches: edges.slots[s], apply: () => { edges.ori[s] = 1 - o; } });
    }
    fix(cands);
  }
  const strictState = render();
  const strict = { state: strictState, regret: strictRegret, plausible: plausibleState(strictState) };
  return { strict, loose };
}

// Лучшее назначение без строки s и столбца q.
function restCost(matrix, s, q) {
  const sub = [];
  for (let r = 0; r < matrix.length; r++) {
    if (r === s) continue;
    sub.push(matrix[r].filter((_, c) => c !== q));
  }
  if (!sub.length) return 0;
  const rowToCol = hungarian(sub);
  let sum = 0;
  sub.forEach((row, r) => { sum += row[rowToCol[r]]; });
  return sum;
}

// Первая прикидка света каждой грани: экспозиция и оттенок, при которых 9 цветов грани
// ближе всего к палитре (как в classifyFace), с мягким штрафом за отклонение.
const FACE_EXPOSURES = [0.6, 0.75, 0.88, 1, 1.14, 1.33, 1.6];
const FACE_TEMPS = [-0.3, -0.15, 0, 0.15, 0.3];

function initialFaceGains(lin, gains) {
  const out = [];
  for (let f = 0; f < 6; f++) {
    let best = null;
    for (const e of FACE_EXPOSURES) {
      for (const t of FACE_TEMPS) {
        const tg = tempGains(t);
        const mul = [0, 1, 2].map((k) => gains[k] * tg[k] * e);
        let total = 6 * Math.abs(Math.log2(e)) + 12 * Math.abs(t);
        for (let j = 0; j < 9; j++) {
          const l = lin[f * 9 + j];
          const lab = linearToLab([l[0] * mul[0], l[1] * mul[1], l[2] * mul[2]]);
          let m = Infinity;
          for (const c of COLORS) m = Math.min(m, deltaE(lab, REF_LAB[c]));
          total += m;
        }
        if (!best || total < best.total) best = { total, g: [0, 1, 2].map((k) => tg[k] * e) };
      }
    }
    out.push(best.g);
  }
  return out;
}

// Поправка света для каждой грани (грани снимают по отдельности: экспозиция и оттенок
// немного разные). Множители по каналам подбираются так, чтобы наклейки грани в среднем
// совпали с цветами своих кластеров; поправка мягкая и ограниченная.
function refineFaceGains(lin, gains, faceGain, assign, centroids, cost) {
  const centroidLin = {};
  for (const c of COLORS) centroidLin[c] = labToLinear(centroids[c]);
  for (let f = 0; f < 6; f++) {
    const num = [0, 0, 0];
    const den = [0, 0, 0];
    for (let k = 0; k < 9; k++) {
      const i = f * 9 + k;
      const c = assign[i];
      const w = 1 / (1 + (cost[i][COLORS.indexOf(c)] / 4) ** 2);
      for (let ch = 0; ch < 3; ch++) {
        const obs = lin[i][ch] * gains[ch];
        const tgt = centroidLin[c][ch];
        num[ch] += w * obs * tgt;
        den[ch] += w * obs * obs;
      }
    }
    for (let ch = 0; ch < 3; ch++) {
      if (den[ch] <= 1e-9) continue;
      const g = num[ch] / den[ch];
      faceGain[f][ch] = Math.min(2.2, Math.max(0.45, Math.pow(g, 0.9)));
    }
  }
}

/** CIELAB → линейный RGB (обратное к linearToLab). */
export function labToLinear([L, a, b]) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t) => (t > 6 / 29 ? t * t * t : 3 * (6 / 29) * (6 / 29) * (t - 4 / 29));
  const X = XN * inv(fx);
  const Y = YN * inv(fy);
  const Z = ZN * inv(fz);
  return [
    3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    -0.969266 * X + 1.8760108 * Y + 0.041556 * Z,
    0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  ].map((v) => Math.max(v, 0));
}

// Уверенность каждой наклейки с учётом ограничения «ровно 9»: самый дешёвый способ
// перекрасить наклейку i в другой цвет b — это цикл переносов b → … → a между цветами.
// Кратчайшие пути между 6 цветами (Флойд — Уоршелл) дают точную цену такого цикла.
// Наклейки, которые пришлось бы перекрасить вместе с i, получают не больше её уверенности:
// если ошиблись в i, то ошиблись и в них (обычно это пара «поменять местами»).
function stickerConfidence(assign, cost, fixed, centerConfidence) {
  const n = COLORS.length;
  const ci = (c) => COLORS.indexOf(c);
  const edge = Array.from({ length: n }, () => new Array(n).fill(Infinity));
  const who = Array.from({ length: n }, () => new Array(n).fill(-1));
  for (let i = 0; i < 54; i++) {
    if (fixed.has(i)) continue;
    const a = ci(assign[i]);
    for (let b = 0; b < n; b++) {
      if (b === a) continue;
      const d = cost[i][b] - cost[i][a];
      if (d < edge[a][b]) {
        edge[a][b] = d;
        who[a][b] = i;
      }
    }
  }
  const dist = edge.map((row, a) => row.map((v, b) => (a === b ? 0 : v)));
  const next = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => b));
  for (let k = 0; k < n; k++) {
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        if (dist[a][k] + dist[k][b] < dist[a][b] - 1e-12) {
          dist[a][b] = dist[a][k] + dist[k][b];
          next[a][b] = next[a][k];
        }
      }
    }
  }
  const own = new Array(54).fill(1);
  const partners = new Array(54).fill(null);
  for (let i = 0; i < 54; i++) {
    if (fixed.has(i)) continue;
    const a = ci(assign[i]);
    let regret = Infinity;
    let bestB = -1;
    for (let b = 0; b < n; b++) {
      if (b === a || !Number.isFinite(dist[b][a])) continue;
      const r = cost[i][b] - cost[i][a] + dist[b][a];
      if (r < regret) {
        regret = r;
        bestB = b;
      }
    }
    if (bestB < 0) continue;
    own[i] = marginConfidence(cost[i][a], cost[i][a] + Math.max(0, regret));
    // Наклейки на пути b → … → a, которые сменят цвет вместе с i.
    const list = [];
    for (let v = bestB, guard = 0; v !== a && guard < n; guard++) {
      const w = next[v][a];
      if (who[v][w] >= 0) list.push(who[v][w]);
      v = w;
    }
    partners[i] = list;
  }
  const out = own.slice();
  for (let i = 0; i < 54; i++) {
    if (!partners[i]) continue;
    for (const j of partners[i]) out[j] = Math.min(out[j], own[i]);
  }
  return out.map((v, i) => round3(fixed.has(i) ? centerConfidence[CENTER_INDEX.indexOf(i)] : v));
}

/** Цвета центров по образцам и состоянию — калибровка для classifyFace(…, refs). */
export function refsFromCenters(samples54, state) {
  const refs = {};
  for (const i of CENTER_INDEX) {
    if (samples54[i] && state[i]) refs[state[i]] = Array.from(samples54[i]).slice(0, 3);
  }
  return refs;
}
