// Офлайн-тесты распознавания цветов: только искусственные данные, без камеры и сети.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { COLORS, SOLVED, randomState, mulberry32 } from '../webapp/js/cube/model.js';
import {
  PALETTE, rgbToLab, deltaE, sampleFace, classifyFace, classifyStickers, hungarian,
  srgbToLinear, linearToSrgb, labToLinear, refsFromCenters,
} from '../webapp/js/scan/color-detect.js';

const CENTERS = [4, 13, 22, 31, 40, 49];
const clamp = (v) => Math.min(255, Math.max(0, v));
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} ≠ ${b} (±${eps})`);

function gauss(rng) {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

function countColors(state) {
  const out = Object.fromEntries(COLORS.map((c) => [c, 0]));
  for (const c of state) out[c]++;
  return out;
}

// ---------------------------------------------------------------------------
// Искусственный «фотограф»: реальные цвета наклеек разных производителей и разный свет.

/** Палитры кубиков разных производителей (цвета на фото при нейтральном свете). */
const BRANDS = [
  { w: [235, 235, 228], y: [245, 205, 25], r: [185, 20, 35], o: [250, 105, 15], g: [0, 150, 70], b: [10, 70, 175] },
  // яркий «безнаклеечный» пластик
  { w: [245, 245, 245], y: [255, 225, 0], r: [220, 20, 40], o: [255, 120, 0], g: [0, 190, 80], b: [0, 110, 230] },
  // тёмные старые наклейки
  { w: [220, 220, 210], y: [230, 200, 40], r: [160, 15, 30], o: [235, 90, 25], g: [20, 135, 60], b: [20, 55, 150] },
  // розоватый красный и желтоватый оранжевый — самый трудный случай
  { w: [240, 240, 235], y: [250, 215, 60], r: [200, 30, 60], o: [255, 140, 30], g: [40, 170, 90], b: [30, 90, 200] },
];

/** Сдвиг цвета в LCh: тон (градусы), насыщенность (множитель), светлота. */
function shiftColor(rgb, dh, cMul, dL) {
  const [L, a, b] = rgbToLab(rgb);
  const C = Math.hypot(a, b) * cMul;
  const h = Math.atan2(b, a) + (dh * Math.PI) / 180;
  return labToLinear([L + dL, C * Math.cos(h), C * Math.sin(h)]).map((v) => clamp(linearToSrgb(v)));
}

/** Множители линейного RGB для цветовой температуры t (−1 холодный … +1 тёплый) и яркости. */
function lightMultipliers(t, tint, brightness) {
  const e = Math.pow(brightness, 2.2); // яркость задана «в шкале sRGB»
  return [1 + 0.2 * t, 1 + tint, 1 - 0.38 * t].map((m) => m * e);
}

/** Как камера видит цвет: линейный свет × наклейка (+ отблеск), гамма, шум, обрезка. */
function photograph(rgb, mult, sheen = 0, local = 1, noise = 0, rng = null) {
  return rgb.map((v, k) => {
    let s = linearToSrgb((srgbToLinear(v) + sheen) * mult[k] * Math.pow(local, 2.2));
    if (noise && rng) s += gauss(rng) * noise;
    return Math.round(clamp(s));
  });
}

/**
 * Случайный кубик под случайным светом: 54 образца в порядке модели.
 * Каждую грань снимают отдельно, поэтому у граней немного разная экспозиция и оттенок,
 * по грани идёт неравномерное освещение, у части наклеек — отблеск.
 */
function simulateCube(rng, { faceBright = 0.12, faceTemp = 0.15 } = {}) {
  const state = randomState(rng);
  const brand = Math.floor(rng() * BRANDS.length);
  const pal = {};
  for (const c of COLORS) {
    pal[c] = c === 'w'
      ? shiftColor(BRANDS[brand][c], 0, 1, (rng() - 0.5) * 6)
      : shiftColor(BRANDS[brand][c], (rng() - 0.5) * 10, 0.92 + rng() * 0.16, (rng() - 0.5) * 8);
  }
  const temp = rng() * 2 - 1;
  const tint = (rng() * 2 - 1) * 0.06;
  const brightness = 0.45 + rng() * 0.8;
  const faces = [];
  for (let f = 0; f < 6; f++) {
    const t = temp + (rng() * 2 - 1) * faceTemp;
    const fb = brightness * (1 + (rng() * 2 - 1) * faceBright);
    faces.push({ mult: lightMultipliers(t, tint, fb), grad: [(rng() * 2 - 1) * 0.08, (rng() * 2 - 1) * 0.08] });
  }
  const glare = new Map();
  const nGlare = Math.floor(rng() * 4);
  for (let k = 0; k < nGlare; k++) glare.set(Math.floor(rng() * 54), 0.04 + rng() * 0.21);
  const samples = [];
  for (let i = 0; i < 54; i++) {
    const f = Math.floor(i / 9);
    const row = Math.floor((i % 9) / 3);
    const col = i % 3;
    const { mult, grad } = faces[f];
    const local = (1 + grad[0] * (col - 1) + grad[1] * (row - 1)) * (1 + (rng() * 2 - 1) * 0.05);
    samples.push(photograph(pal[state[i]], mult, glare.get(i) || 0, local, 3, rng));
  }
  return { state, samples, temp, brightness, brand, glare };
}

/** Образцы для состояния при заданном свете без шума. */
function cleanSamples(state, { temp = 0, brightness = 1, palette = PALETTE } = {}) {
  const mult = lightMultipliers(temp, 0, brightness);
  return [...state].map((c) => photograph(palette[c], mult));
}

// ---------------------------------------------------------------------------
// Искусственная картинка грани для sampleFace

/**
 * Рисует грань в буфере RGBA: тёмный фон, чёрный пластик, 9 наклеек со скруглениями,
 * лёгкий градиент освещения, шум и блики. face — {x, y, size} в пикселях.
 */
function renderFace({ width, height, face, colors, glares = [], noise = 5, seed = 1 }) {
  const rng = mulberry32(seed);
  const data = new Uint8ClampedArray(width * height * 4);
  const cell = face.size / 3;
  const gap = cell * 0.07;
  const radius = cell * 0.12;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      let rgb = [40, 42, 48];
      const fx = px + 0.5 - face.x;
      const fy = py + 0.5 - face.y;
      if (fx >= 0 && fy >= 0 && fx < face.size && fy < face.size) {
        rgb = [18, 18, 20];
        const col = Math.min(2, Math.floor(fx / cell));
        const row = Math.min(2, Math.floor(fy / cell));
        const lx = fx - col * cell;
        const ly = fy - row * cell;
        // Скруглённый квадрат наклейки.
        const dx = Math.max(gap + radius - lx, 0, lx - (cell - gap - radius));
        const dy = Math.max(gap + radius - ly, 0, ly - (cell - gap - radius));
        if (lx > gap && ly > gap && lx < cell - gap && ly < cell - gap && dx * dx + dy * dy <= radius * radius) {
          const shade = 1 - 0.06 * (fx / face.size) + 0.03 * (fy / face.size);
          rgb = colors[row * 3 + col].map((v) => v * shade);
          for (const g of glares) {
            if (g.cell !== row * 3 + col) continue;
            const d = Math.hypot(lx - g.cx * cell, ly - g.cy * cell) / (g.r * cell);
            const w = d < 0.6 ? 1 : d < 1 ? (1 - d) / 0.4 : 0;
            rgb = rgb.map((v) => v * (1 - w) + 255 * w);
          }
        }
      }
      const o = (py * width + px) * 4;
      data[o] = rgb[0] + gauss(rng) * noise;
      data[o + 1] = rgb[1] + gauss(rng) * noise;
      data[o + 2] = rgb[2] + gauss(rng) * noise;
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Наивное среднее центральной части клетки — для сравнения с устойчивым замером. */
function naiveMean(img, rect, cellIndex) {
  const cell = rect.size / 3;
  const row = Math.floor(cellIndex / 3);
  const col = cellIndex % 3;
  const m = cell * 0.165;
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = Math.floor(rect.y + row * cell + m); y < rect.y + (row + 1) * cell - m; y++) {
    for (let x = Math.floor(rect.x + col * cell + m); x < rect.x + (col + 1) * cell - m; x++) {
      const o = (y * img.width + x) * 4;
      for (let k = 0; k < 3; k++) sum[k] += img.data[o + k];
      n++;
    }
  }
  return sum.map((v) => v / n);
}

const FACE_COLORS = [PALETTE.w, PALETTE.y, PALETTE.r, PALETTE.o, PALETTE.g, PALETTE.b, PALETTE.r, PALETTE.w, PALETTE.b];

// ---------------------------------------------------------------------------

describe('цветовые пространства', () => {
  test('rgbToLab: белый, чёрный, основные цвета (D65)', () => {
    const white = rgbToLab([255, 255, 255]);
    near(white[0], 100, 0.01, 'L белого');
    near(white[1], 0, 0.01, 'a белого');
    near(white[2], 0, 0.01, 'b белого');
    assert.deepEqual(rgbToLab([0, 0, 0]).map((v) => Math.round(v * 1000) / 1000), [0, 0, 0]);
    const red = rgbToLab([255, 0, 0]);
    near(red[0], 53.24, 0.05, 'L красного');
    near(red[1], 80.09, 0.05, 'a красного');
    near(red[2], 67.2, 0.05, 'b красного');
    const blue = rgbToLab([0, 0, 255]);
    near(blue[0], 32.3, 0.05, 'L синего');
    near(blue[2], -107.86, 0.1, 'b синего');
    const gray = rgbToLab([119, 119, 119]);
    near(gray[1], 0, 0.01, 'a серого');
    near(gray[2], 0, 0.01, 'b серого');
  });

  test('sRGB ↔ линейный и Lab → линейный обратимы', () => {
    for (const v of [0, 1, 10, 50, 128, 200, 255]) near(linearToSrgb(srgbToLinear(v)), v, 1e-6, 'sRGB ' + v);
    for (const rgb of Object.values(PALETTE)) {
      const back = labToLinear(rgbToLab(rgb)).map(linearToSrgb);
      rgb.forEach((v, k) => near(back[k], v, 0.05, 'Lab→RGB'));
    }
  });

  test('deltaE — CIEDE2000 по эталонным парам Шармы', () => {
    const pairs = [
      [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
      [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
      [[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
      [[50, -1.3802, -84.2814], [50, 0, -82.7485], 1.0],
      [[50, 2.5, 0], [73, 25, -18], 27.1492],
      [[50, 2.5, 0], [61, -5, 29], 22.8977],
      [[50, 2.5, 0], [56, -27, -3], 31.903],
      [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
      [[22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619], 2.0373],
      [[90.8027, -2.0831, 1.441], [91.1528, -1.6435, 0.0447], 1.4441],
      [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
    ];
    for (const [a, b, want] of pairs) {
      near(deltaE(a, b), want, 1e-4, `ΔE00 ${JSON.stringify(a)} ${JSON.stringify(b)}`);
      near(deltaE(b, a), want, 1e-4, 'симметрия');
    }
    assert.equal(deltaE([40, 10, -20], [40, 10, -20]), 0);
  });
});

describe('sampleFace — цвета наклеек с картинки', () => {
  const W = 640;
  const H = 480;
  const face = { x: 170, y: 90, size: 300 };

  test('ровная рамка: цвета совпадают с наклейками, края и шум не мешают', () => {
    const img = renderFace({ width: W, height: H, face, colors: FACE_COLORS, seed: 2 });
    const samples = sampleFace(img, face);
    assert.equal(samples.length, 9);
    samples.forEach((s, i) => {
      assert.equal(s.length, 3);
      const d = deltaE(rgbToLab(s), rgbToLab(FACE_COLORS[i]));
      assert.ok(d < 3, `клетка ${i}: ΔE ${d.toFixed(2)}`);
    });
  });

  test('рамка сдвинута и чуть меньше грани: в замер попадает чёрный край — он отбрасывается', () => {
    const img = renderFace({ width: W, height: H, face, colors: FACE_COLORS, seed: 3 });
    for (const rect of [
      { x: face.x + 18, y: face.y - 12, size: face.size * 0.95 },
      { x: face.x - 15, y: face.y + 16, size: face.size * 1.04 },
    ]) {
      const samples = sampleFace(img, rect);
      samples.forEach((s, i) => {
        const d = deltaE(rgbToLab(s), rgbToLab(FACE_COLORS[i]));
        assert.ok(d < 4, `клетка ${i} при рамке ${JSON.stringify(rect)}: ΔE ${d.toFixed(2)}`);
      });
    }
  });

  test('блики на наклейках не превращают цвет в белый', () => {
    const glares = [
      { cell: 1, cx: 0.45, cy: 0.4, r: 0.32 }, // жёлтая
      { cell: 2, cx: 0.5, cy: 0.55, r: 0.3 }, // красная
      { cell: 5, cx: 0.4, cy: 0.5, r: 0.34 }, // синяя
      { cell: 0, cx: 0.5, cy: 0.5, r: 0.3 }, // белая
    ];
    const img = renderFace({ width: W, height: H, face, colors: FACE_COLORS, glares, seed: 4 });
    const samples = sampleFace(img, face);
    for (const g of glares) {
      const want = rgbToLab(FACE_COLORS[g.cell]);
      const robust = deltaE(rgbToLab(samples[g.cell]), want);
      const naive = deltaE(rgbToLab(naiveMean(img, face, g.cell)), want);
      assert.ok(robust < 4, `клетка ${g.cell} с бликом: ΔE ${robust.toFixed(2)}`);
      if (g.cell !== 0) assert.ok(naive > robust * 2, `простое среднее хуже (${naive.toFixed(1)} против ${robust.toFixed(1)})`);
    }
    assert.deepEqual(classifyFace(samples).colors, ['w', 'y', 'r', 'o', 'g', 'b', 'r', 'w', 'b']);
  });

  test('пересвеченная клетка целиком: возвращается то, что есть, без ошибок', () => {
    const colors = FACE_COLORS.slice();
    colors[4] = [255, 255, 255];
    const img = renderFace({ width: W, height: H, face, colors, noise: 0, seed: 5 });
    const s = sampleFace(img, face)[4];
    assert.ok(s.every((v) => v >= 250), JSON.stringify(s));
  });

  test('рамка частично за краем кадра и рамка по умолчанию', () => {
    const img = renderFace({ width: W, height: H, face, colors: FACE_COLORS, seed: 6 });
    const out = sampleFace(img, { x: -100, y: 300, size: 400 });
    assert.equal(out.length, 9);
    for (const s of out) assert.ok(s.every((v) => Number.isFinite(v) && v >= 0 && v <= 255));
    const square = renderFace({ width: 300, height: 300, face: { x: 0, y: 0, size: 300 }, colors: FACE_COLORS, seed: 7 });
    const byDefault = sampleFace(square);
    byDefault.forEach((s, i) => assert.ok(deltaE(rgbToLab(s), rgbToLab(FACE_COLORS[i])) < 3));
  });

  test('большой кадр 1280×720 обрабатывается быстро', (t) => {
    const big = renderFace({ width: 1280, height: 720, face: { x: 340, y: 60, size: 600 }, colors: FACE_COLORS, seed: 8 });
    const t0 = performance.now();
    for (let k = 0; k < 20; k++) sampleFace(big, { x: 340, y: 60, size: 600 });
    t.diagnostic(`sampleFace 1280×720: ${((performance.now() - t0) / 20).toFixed(2)} мс на кадр`);
  });
});

describe('classifyFace — подсказка при съёмке', () => {
  const truth = ['w', 'y', 'r', 'o', 'g', 'b', 'o', 'w', 'y'];

  test('чистые цвета без калибровки', () => {
    const res = classifyFace(truth.map((c) => PALETTE[c]));
    assert.deepEqual(res.colors, truth);
    assert.equal(res.confidence.length, 9);
    for (const c of res.confidence) assert.ok(c > 0.5 && c <= 1, 'уверенность ' + c);
  });

  test('тёплый тусклый и холодный яркий свет: без калибровки и с калибровкой по центрам', () => {
    for (const light of [{ temp: 0.8, brightness: 0.55 }, { temp: -0.8, brightness: 1.15 }, { temp: 0.3, brightness: 0.45 }]) {
      const samples = cleanSamples(truth.join(''), light);
      assert.deepEqual(classifyFace(samples).colors, truth, 'без калибровки ' + JSON.stringify(light));
      const centres = cleanSamples('wyrogb', light);
      const refs = Object.fromEntries(['w', 'y', 'r', 'o', 'g', 'b'].map((c, k) => [c, centres[k]]));
      const res = classifyFace(samples, refs);
      assert.deepEqual(res.colors, truth, 'с калибровкой ' + JSON.stringify(light));
      for (const c of res.confidence) assert.ok(c >= 0 && c <= 1);
    }
  });

  test('частичная калибровка (только два центра) тоже работает', () => {
    const light = { temp: 0.6, brightness: 0.7 };
    const samples = cleanSamples(truth.join(''), light);
    const centres = cleanSamples('wr', light);
    assert.deepEqual(classifyFace(samples, { w: centres[0], r: centres[1] }).colors, truth);
  });

  test('сомнительный цвет получает низкую уверенность', () => {
    const between = PALETTE.r.map((v, k) => (v + PALETTE.o[k]) / 2);
    const res = classifyFace([between, ...truth.slice(1).map((c) => PALETTE[c])]);
    assert.ok(res.confidence[0] < 0.3, 'между красным и оранжевым: ' + res.confidence[0]);
  });

  test('неверный ввод — понятная ошибка', () => {
    assert.throws(() => classifyFace([[1, 2, 3]]), /9 образцов/);
    assert.throws(() => classifyFace(Array(9).fill('red')), /r, g, b/);
  });
});

describe('classifyStickers — весь кубик', () => {
  test('собранный кубик при нейтральном свете', () => {
    const res = classifyStickers(cleanSamples(SOLVED));
    assert.equal(res.state, SOLVED);
    assert.equal(res.confidence.length, 54);
    for (const c of res.confidence) assert.ok(c > 0.5 && c <= 1, 'уверенность ' + c);
  });

  test('зеркальная и нестандартная раскраска центров распознаётся по цветам', () => {
    const rng = mulberry32(99);
    const base = randomState(rng);
    // Красный и оранжевый поменяны местами — схема «наоборот».
    const mirrored = [...base].map((c) => ({ r: 'o', o: 'r' }[c] || c)).join('');
    assert.equal(classifyStickers(cleanSamples(mirrored, { temp: 0.3, brightness: 0.8 })).state, mirrored);
    // Японская схема: белый напротив синего.
    const japanese = [...base].map((c) => ({ y: 'b', b: 'y' }[c] || c)).join('');
    assert.equal(classifyStickers(cleanSamples(japanese, { temp: -0.3, brightness: 0.9 })).state, japanese);
  });

  test('всегда ровно по 9 наклеек каждого цвета, даже для мусора на входе', () => {
    const rng = mulberry32(5);
    const junk = Array.from({ length: 54 }, () => [rng() * 255, rng() * 255, rng() * 255]);
    for (const samples of [junk, Array(54).fill([0, 0, 0]), Array(54).fill([128, 64, 32])]) {
      const res = classifyStickers(samples);
      assert.deepEqual(countColors(res.state), { w: 9, y: 9, r: 9, o: 9, g: 9, b: 9 });
      for (const c of res.confidence) assert.ok(Number.isFinite(c) && c >= 0 && c <= 1);
    }
  });

  test('неверный ввод — понятная ошибка', () => {
    assert.throws(() => classifyStickers([]), /54 образца/);
    assert.throws(() => classifyStickers(Array(54).fill([1, 2])), /r, g, b/);
  });

  test('результат не зависит от повторного запуска', () => {
    const cube = simulateCube(mulberry32(1234));
    assert.deepEqual(classifyStickers(cube.samples), classifyStickers(cube.samples));
  });

  test('refsFromCenters даёт калибровку для превью', () => {
    const samples = cleanSamples(SOLVED, { temp: 0.5, brightness: 0.6 });
    const refs = refsFromCenters(samples, SOLVED);
    assert.deepEqual(Object.keys(refs).sort(), [...COLORS].sort());
    assert.deepEqual(classifyFace(samples.slice(9, 18), refs).colors, Array(9).fill('r'));
  });

  test('500 случайных кубиков при разном свете, производителях, бликах', (t) => {
    const rng = mulberry32(20261214);
    const N = 500;
    let perfect = 0;
    let wrongStickers = 0;
    let maxWrong = 0;
    let rankedLow = 0;
    let wrongTotal = 0;
    const confRight = [];
    const confWrong = [];
    const byMethod = {};
    const byBrand = BRANDS.map(() => [0, 0]);
    const failures = [];
    const t0 = performance.now();
    for (let k = 0; k < N; k++) {
      const cube = simulateCube(rng);
      const res = classifyStickers(cube.samples);
      assert.deepEqual(countColors(res.state), { w: 9, y: 9, r: 9, o: 9, g: 9, b: 9 });
      byMethod[res.whiteBalance] = (byMethod[res.whiteBalance] || 0) + 1;
      byBrand[cube.brand][1]++;
      const wrong = [];
      for (let i = 0; i < 54; i++) {
        if (res.state[i] === cube.state[i]) confRight.push(res.confidence[i]);
        else {
          wrong.push(i);
          confWrong.push(res.confidence[i]);
        }
      }
      if (!wrong.length) {
        perfect++;
        byBrand[cube.brand][0]++;
        continue;
      }
      wrongStickers += wrong.length;
      maxWrong = Math.max(maxWrong, wrong.length);
      for (const i of wrong) {
        wrongTotal++;
        const lower = res.confidence.filter((c) => c < res.confidence[i]).length;
        if (lower <= 2) rankedLow++;
        else failures.push(`кубик ${k}: наклейка ${i} (${cube.state[i]}→${res.state[i]}) не среди 3 самых сомнительных`);
      }
      assert.ok(!CENTERS.some((i) => wrong.includes(i)), `кубик ${k}: ошибка в центре`);
    }
    const ms = (performance.now() - t0) / N;
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN).toFixed(3);
    t.diagnostic(`распознано без ошибок: ${perfect}/${N} (${((100 * perfect) / N).toFixed(1)} %)`);
    t.diagnostic(`точность по наклейкам: ${(100 - (100 * wrongStickers) / (N * 54)).toFixed(3)} %, `
      + `ошибочных наклеек всего ${wrongStickers}, максимум на кубик ${maxWrong}`);
    t.diagnostic(`ошибочные наклейки среди 3 самых сомнительных: ${rankedLow}/${wrongTotal}`);
    t.diagnostic(`средняя уверенность: верные ${avg(confRight)}, ошибочные ${avg(confWrong)}; `
      + `верных с уверенностью < 0.3: ${confRight.filter((c) => c < 0.3).length}`);
    t.diagnostic(`баланс белого: ${JSON.stringify(byMethod)}; по производителям (без ошибок/всего): `
      + byBrand.map(([a, b]) => `${a}/${b}`).join(', '));
    t.diagnostic(`время: ${ms.toFixed(2)} мс на кубик`);
    assert.ok(perfect / N >= 0.97, `без ошибок только ${perfect}/${N}`);
    assert.ok(maxWrong <= 2, `ошибок на кубик до ${maxWrong}`);
    assert.deepEqual(failures, []);
  });
});

describe('classifyStickers — грани сняты в разном свете', () => {
  test('экспозиция граней ±30 % и разный оттенок: подстройка света граней помогает', (t) => {
    const N = 200;
    const run = (options) => {
      const rng = mulberry32(777);
      let perfect = 0;
      let maxWrong = 0;
      for (let k = 0; k < N; k++) {
        const cube = simulateCube(rng, { faceBright: 0.3, faceTemp: 0.35 });
        const res = classifyStickers(cube.samples, options);
        let wrong = 0;
        for (let i = 0; i < 54; i++) if (res.state[i] !== cube.state[i]) wrong++;
        if (!wrong) perfect++;
        maxWrong = Math.max(maxWrong, wrong);
      }
      return { perfect, maxWrong };
    };
    const tuned = run({});
    const plain = run({ refineFaces: false });
    t.diagnostic(`с подстройкой граней: ${tuned.perfect}/${N} без ошибок (максимум ${tuned.maxWrong} на кубик); `
      + `без подстройки: ${plain.perfect}/${N} (максимум ${plain.maxWrong})`);
    assert.ok(tuned.perfect / N >= 0.97, `без ошибок только ${tuned.perfect}/${N}`);
    assert.ok(tuned.perfect >= plain.perfect);
  });
});

describe('hungarian — назначение минимальной стоимости', () => {
  test('совпадает с полным перебором на случайных матрицах', () => {
    const rng = mulberry32(3);
    const perms = (n) => (n === 1 ? [[0]] : perms(n - 1).flatMap((p) => Array.from({ length: n }, (_, i) => [...p.slice(0, i), n - 1, ...p.slice(i)])));
    for (let trial = 0; trial < 30; trial++) {
      const n = 2 + (trial % 5);
      const m = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round(rng() * 100) / 10));
      const got = hungarian(m);
      assert.deepEqual([...got].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
      const cost = (p) => p.reduce((s, j, i) => s + m[i][j], 0);
      const best = Math.min(...perms(n).map(cost));
      near(cost(got), best, 1e-9, 'оптимум');
    }
  });
});
