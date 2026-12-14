// Дополнительные офлайн-тесты сканера (ревью): трудные, но жизненные случаи.
//  - почти собранный кубик (ради него человек и сканирует: «помоги досборать»);
//  - камера телефона сама подстраивает баланс белого и яркость под каждую грань;
//  - кубик собран неправильно или грань снята повёрнутой — читаем как есть, не «чиним»;
//  - превью грани с калибровкой по центрам не хуже, чем без неё.
// Только искусственные данные, без камеры и сети.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  COLORS, FACES, SOLVED, CORNERS, EDGES, applyMoves, randomScramble, randomState, mulberry32,
} from '../webapp/js/cube/model.js';
import {
  PALETTE, rgbToLab, sampleFace, classifyFace, classifyStickers, srgbToLinear, linearToSrgb, labToLinear,
} from '../webapp/js/scan/color-detect.js';

const clamp = (v) => Math.min(255, Math.max(0, v));

function gauss(rng) {
  const u = Math.max(rng(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

function countColors(state) {
  const out = Object.fromEntries(COLORS.map((c) => [c, 0]));
  for (const c of state) out[c]++;
  return out;
}

const BRANDS = [
  { w: [235, 235, 228], y: [245, 205, 25], r: [185, 20, 35], o: [250, 105, 15], g: [0, 150, 70], b: [10, 70, 175] },
  { w: [245, 245, 245], y: [255, 225, 0], r: [220, 20, 40], o: [255, 120, 0], g: [0, 190, 80], b: [0, 110, 230] },
  { w: [220, 220, 210], y: [230, 200, 40], r: [160, 15, 30], o: [235, 90, 25], g: [20, 135, 60], b: [20, 55, 150] },
  // розоватый красный и желтоватый оранжевый — самый трудный случай
  { w: [240, 240, 235], y: [250, 215, 60], r: [200, 30, 60], o: [255, 140, 30], g: [40, 170, 90], b: [30, 90, 200] },
];

function shiftColor(rgb, dh, cMul, dL) {
  const [L, a, b] = rgbToLab(rgb);
  const C = Math.hypot(a, b) * cMul;
  const h = Math.atan2(b, a) + (dh * Math.PI) / 180;
  return labToLinear([L + dL, C * Math.cos(h), C * Math.sin(h)]).map((v) => clamp(linearToSrgb(v)));
}

function lightMultipliers(t, tint, brightness) {
  const e = Math.pow(brightness, 2.2);
  return [1 + 0.2 * t, 1 + tint, 1 - 0.38 * t].map((m) => m * e);
}

/** Тот же «фотограф», что и в color-detect.test.js, но для заданного состояния. */
function photographCube(state, rng, { faceBright = 0.12, faceTemp = 0.15 } = {}) {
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
    samples.push(pal[state[i]].map((v, k) => {
      const s = linearToSrgb((srgbToLinear(v) + (glare.get(i) || 0)) * mult[k] * Math.pow(local, 2.2)) + gauss(rng) * 3;
      return Math.round(clamp(s));
    }));
  }
  return samples;
}

/**
 * Камера телефона: на каждом кадре (грани) свой автоматический баланс белого и своя
 * автоэкспозиция по кадру, где грань занимает faceFrac; плюс «сочность» обработки,
 * перекрёстные помехи каналов сенсора и шум. Автобаланс, как у настоящих камер, двигается
 * вдоль «тёплый — холодный» (и чуть по зелёному) и ограничен: однотонную красную грань
 * он делает холоднее, но не превращает в серую.
 */
function phoneCamera(state, rng, { awb = 0.8, ae = 0.8, faceFrac = 0.9, noise = 6 } = {}) {
  const pal = BRANDS[Math.floor(rng() * BRANDS.length)];
  const temp = (rng() * 2 - 1) * 1.2;
  const bright = 0.5 + rng() * 0.7;
  const light = [1 + 0.2 * temp, 1 + (rng() * 2 - 1) * 0.12, 1 - 0.38 * temp].map((m) => m * bright ** 2.2);
  const cross = [[0.85, 0.12, 0.03], [0.08, 0.84, 0.08], [0.03, 0.12, 0.85]];
  const samples = new Array(54);
  for (let f = 0; f < 6; f++) {
    const lin = [];
    for (let j = 0; j < 9; j++) {
      const [L, a, b] = rgbToLab(pal[state[f * 9 + j]]);
      const k = 0.7 + rng() * 0.6;
      const rgb = labToLinear([L, a * k, b * k]).map((v) => clamp(linearToSrgb(v)));
      lin.push(rgb.map((v, ch) => srgbToLinear(v) * light[ch]));
    }
    const bg = light.map((m) => 0.05 * m);
    const mean = [0, 1, 2].map((ch) => faceFrac * lin.reduce((s, l) => s + l[ch], 0) / 9 + (1 - faceFrac) * bg[ch]);
    const gray = (mean[0] + mean[1] + mean[2]) / 3;
    const lim = (v, m) => Math.min(m, Math.max(-m, v));
    const warm = lim(-Math.log(mean[0] / Math.max(mean[2], 1e-6)) * awb, 0.9);
    const green = lim(Math.log(gray / Math.max(mean[1], 1e-6)) * awb * 0.5, 0.2);
    let mul = [Math.exp(warm / 2), Math.exp(green), Math.exp(-warm / 2)];
    const Y = lin.reduce((s, l) => s + 0.2126 * l[0] * mul[0] + 0.7152 * l[1] * mul[1] + 0.0722 * l[2] * mul[2], 0) / 9;
    const Yall = faceFrac * Y + (1 - faceFrac) * 0.05 * bright ** 2.2;
    mul = mul.map((m) => m * Math.pow(0.18 / Yall, ae));
    for (let j = 0; j < 9; j++) {
      const l = lin[j].map((v, ch) => v * mul[ch]);
      const mixed = [0, 1, 2].map((r) => cross[r][0] * l[0] + cross[r][1] * l[1] + cross[r][2] * l[2]);
      samples[f * 9 + j] = mixed.map((v) => Math.round(clamp(linearToSrgb(v) + gauss(rng) * noise)));
    }
  }
  return samples;
}

/** Сколько наклеек неверно и попали ли ошибки в «проверьте» (< 0,3) или в 3 самых сомнительных. */
function score(truth, res) {
  const wrong = [];
  for (let i = 0; i < 54; i++) if (res.state[i] !== truth[i]) wrong.push(i);
  const hidden = wrong.filter((i) => res.confidence[i] >= 0.3
    && res.confidence.filter((c) => c < res.confidence[i]).length > 2);
  return { wrong, hidden };
}

function rotateFace(state, f, turns) {
  const a = [...state];
  let g = a.slice(f * 9, f * 9 + 9);
  for (let t = 0; t < turns; t++) g = [6, 3, 0, 7, 4, 1, 8, 5, 2].map((k) => g[k]);
  for (let k = 0; k < 9; k++) a[f * 9 + k] = g[k];
  return a.join('');
}

function twistCorner(state, slot) {
  const a = [...state];
  const [x, y, z] = CORNERS[slot];
  [a[x], a[y], a[z]] = [state[y], state[z], state[x]];
  return a.join('');
}

function flipEdge(state, slot) {
  const a = [...state];
  const [x, y] = EDGES[slot];
  [a[x], a[y]] = [state[y], state[x]];
  return a.join('');
}

// ---------------------------------------------------------------------------

describe('почти собранный кубик (главный случай «помоги досборать»)', () => {
  test('собранный и 1–3 хода от собранного: без ошибок, ошибки — только помеченные', (t) => {
    const rng = mulberry32(20261215);
    const N = 400;
    let perfect = 0;
    let maxWrong = 0;
    const hidden = [];
    for (let k = 0; k < N; k++) {
      const state = applyMoves(SOLVED, randomScramble(k % 4, rng));
      const res = classifyStickers(photographCube(state, rng));
      assert.deepEqual(countColors(res.state), { w: 9, y: 9, r: 9, o: 9, g: 9, b: 9 });
      const s = score(state, res);
      if (!s.wrong.length) perfect++;
      maxWrong = Math.max(maxWrong, s.wrong.length);
      for (const i of s.hidden) hidden.push(`кубик ${k}: наклейка ${i} ${state[i]}→${res.state[i]} (${res.confidence[i]})`);
    }
    t.diagnostic(`почти собранные: без ошибок ${perfect}/${N}, максимум ошибок на кубик ${maxWrong}`);
    assert.ok(perfect / N >= 0.99, `без ошибок только ${perfect}/${N}`);
    assert.ok(maxWrong <= 2, `ошибок на кубик до ${maxWrong}`);
    assert.deepEqual(hidden, []);
  });

  test('грани сняты в разном свете (экспозиция ±30 %): почти собранный тоже читается', (t) => {
    const rng = mulberry32(4243);
    const N = 200;
    let perfect = 0;
    let maxWrong = 0;
    for (let k = 0; k < N; k++) {
      const state = applyMoves(SOLVED, randomScramble(k % 3, rng));
      const res = classifyStickers(photographCube(state, rng, { faceBright: 0.3, faceTemp: 0.35 }));
      const s = score(state, res);
      if (!s.wrong.length) perfect++;
      maxWrong = Math.max(maxWrong, s.wrong.length);
    }
    t.diagnostic(`почти собранные, грани в разном свете: без ошибок ${perfect}/${N}, максимум ${maxWrong}`);
    assert.ok(perfect / N >= 0.97, `без ошибок только ${perfect}/${N}`);
    assert.ok(maxWrong <= 2, `ошибок на кубик до ${maxWrong}`);
  });
});

describe('камера телефона подстраивается под каждую грань', () => {
  test('автобаланс белого и автоэкспозиция на каждом кадре, «сочная» обработка, помехи каналов', (t) => {
    const rng = mulberry32(8080);
    const N = 300;
    let perfect = 0;
    let maxWrong = 0;
    let hiddenCount = 0;
    for (let k = 0; k < N; k++) {
      const state = k % 3 === 0 ? applyMoves(SOLVED, randomScramble(k % 4, rng)) : randomState(rng);
      const res = classifyStickers(phoneCamera(state, rng));
      const s = score(state, res);
      if (!s.wrong.length) perfect++;
      maxWrong = Math.max(maxWrong, s.wrong.length);
      hiddenCount += s.hidden.length;
    }
    t.diagnostic(`камера телефона: без ошибок ${perfect}/${N}, максимум ${maxWrong}, незамеченных ошибок ${hiddenCount}`);
    assert.ok(perfect / N >= 0.97, `без ошибок только ${perfect}/${N}`);
    assert.ok(maxWrong <= 2, `ошибок на кубик до ${maxWrong}`);
    assert.equal(hiddenCount, 0);
  });
});

describe('честность: неправильный кубик не «исправляется» молча', () => {
  test('повёрнутый угол, перевёрнутое ребро, грань снята повёрнутой — читаются как есть', (t) => {
    const rng = mulberry32(606);
    const N = 120;
    const exact = { twisted: 0, flipped: 0, rotated: 0 };
    let rotatedFlagged = 0;
    for (let k = 0; k < N; k++) {
      const base = randomState(rng);
      const cases = {
        twisted: twistCorner(base, Math.floor(rng() * 8)),
        flipped: flipEdge(base, Math.floor(rng() * 12)),
        rotated: rotateFace(base, Math.floor(rng() * 6), 1 + Math.floor(rng() * 3)),
      };
      for (const [name, state] of Object.entries(cases)) {
        const res = classifyStickers(photographCube(state, rng));
        if (res.state === state) exact[name]++;
        if (name === 'rotated' && !res.pieces) rotatedFlagged++;
      }
    }
    t.diagnostic(`прочитано как есть из ${N}: ${JSON.stringify(exact)}; повёрнутая грань → pieces=false: ${rotatedFlagged}`);
    for (const name of Object.keys(exact)) assert.ok(exact[name] / N >= 0.97, `${name}: ${exact[name]}/${N}`);
    assert.ok(rotatedFlagged / N >= 0.95, `повёрнутая грань не замечена: ${rotatedFlagged}/${N}`);
  });

  test('детали не сходятся — подозрительные наклейки помечены для проверки', () => {
    // Грань U снята повёрнутой на 90°: цвета верные, но детали из них не складываются.
    const rng = mulberry32(11);
    const state = rotateFace(randomState(rng), 0, 1);
    const res = classifyStickers(photographCube(state, rng));
    assert.equal(res.pieces, false);
    assert.equal(res.state, state);
    assert.ok(res.confidence.some((c) => c < 0.3), 'нет ни одной помеченной наклейки');
  });

  test('pieces: false — только ограничение «по 9», как раньше', () => {
    const rng = mulberry32(12);
    const state = randomState(rng);
    const samples = photographCube(state, rng);
    const res = classifyStickers(samples, { pieces: false });
    assert.equal(res.pieces, false);
    assert.deepEqual(countColors(res.state), { w: 9, y: 9, r: 9, o: 9, g: 9, b: 9 });
    assert.equal(classifyStickers(samples).pieces, true);
  });
});

describe('мелочи API', () => {
  test('options = null не ломает classifyStickers; типизированные массивы как образцы', () => {
    const samples = photographCube(SOLVED, mulberry32(3)).map((s) => Uint8ClampedArray.from(s));
    assert.equal(classifyStickers(samples, null).state, SOLVED);
    const face = classifyFace(samples.slice(0, 9), null);
    assert.deepEqual(face.colors, Array(9).fill('w'));
  });

  test('PALETTE нельзя испортить снаружи', () => {
    assert.ok(Object.isFrozen(PALETTE));
    for (const c of COLORS) assert.ok(Object.isFrozen(PALETTE[c]), c);
    assert.throws(() => { 'use strict'; PALETTE.w[0] = 0; }, TypeError);
  });

  test('рамка целиком вне кадра — без ошибок', () => {
    const img = { width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4) };
    const out = sampleFace(img, { x: 500, y: 500, size: 60 });
    assert.equal(out.length, 9);
    for (const s of out) assert.ok(s.every((v) => Number.isFinite(v)));
  });

  test('скорость: classifyStickers в среднем быстрее 25 мс на кубик (Node)', (t) => {
    const rng = mulberry32(99);
    const cubes = Array.from({ length: 40 }, () => photographCube(randomState(rng), rng));
    const t0 = performance.now();
    for (const s of cubes) classifyStickers(s);
    const ms = (performance.now() - t0) / cubes.length;
    t.diagnostic(`classifyStickers: ${ms.toFixed(1)} мс на кубик`);
    assert.ok(ms < 25, `${ms.toFixed(1)} мс`);
  });
});

describe('classifyFace: калибровка по центрам не должна мешать', () => {
  test('пересвеченная белая грань остаётся белой, даже если красный центр снят с бликом', () => {
    // Было: «баланс белого» по сумме цветных центров (у ярких цветов канал упирается в 255)
    // окрашивал белое в розовый, и белая грань показывалась красной.
    const refs = { g: [57, 196, 86], r: [255, 148, 154], b: [84, 115, 236], o: [255, 172, 4] };
    const res = classifyFace(Array(9).fill([255, 255, 255]), refs);
    assert.deepEqual(res.colors, Array(9).fill('w'));
  });

  test('превью по порядку съёмки: с калибровкой не хуже, чем без неё', (t) => {
    const ORDER = ['F', 'R', 'B', 'L', 'U', 'D'];
    const rng = mulberry32(31337);
    const errors = { none: 0, refs: 0, own: 0 };
    let total = 0;
    for (let k = 0; k < 150; k++) {
      const state = k % 2 ? randomState(rng) : applyMoves(SOLVED, randomScramble(k % 3, rng));
      const samples = photographCube(state, rng);
      const refs = {};
      for (const f of ORDER) {
        const fi = FACES.indexOf(f);
        const s9 = samples.slice(fi * 9, fi * 9 + 9);
        const truth = state.slice(fi * 9, fi * 9 + 9);
        const centre = truth[4];
        const variants = {
          none: classifyFace(s9),
          refs: classifyFace(s9, refs),
          // Центр текущей грани известен из подсказки «держите … к камере».
          own: classifyFace(s9, { ...refs, [centre]: s9[4] }),
        };
        for (const [name, res] of Object.entries(variants)) {
          errors[name] += res.colors.filter((c, j) => c !== truth[j]).length;
        }
        total += 9;
        refs[centre] = s9[4];
      }
    }
    const pct = (n) => ((100 * n) / total).toFixed(2) + ' %';
    t.diagnostic(`ошибки превью: без калибровки ${pct(errors.none)}, по снятым центрам ${pct(errors.refs)}, `
      + `плюс центр текущей грани ${pct(errors.own)}`);
    assert.ok(errors.refs <= errors.none * 1.15 + 3, `калибровка ухудшает превью: ${errors.refs} против ${errors.none}`);
    assert.ok(errors.own <= errors.none, `центр текущей грани не помогает: ${errors.own} против ${errors.none}`);
    assert.ok(errors.own / total < 0.01, `ошибок превью ${pct(errors.own)}`);
  });
});

describe('нестандартная раскраска', () => {
  test('зеркальная (красный ↔ оранжевый) и японская (жёлтый ↔ синий): детали тоже сходятся', () => {
    const rng = mulberry32(2024);
    for (let k = 0; k < 10; k++) {
      const base = randomState(rng);
      for (const swap of [{ r: 'o', o: 'r' }, { y: 'b', b: 'y' }]) {
        const state = [...base].map((c) => swap[c] || c).join('');
        const res = classifyStickers(photographCube(state, rng));
        assert.equal(res.state, state);
        assert.equal(res.pieces, true);
      }
    }
  });
});

describe('PALETTE в превью и итоге согласованы', () => {
  test('чистые цвета палитры: и превью, и итог', () => {
    const res = classifyStickers([...SOLVED].map((c) => PALETTE[c]));
    assert.equal(res.state, SOLVED);
    assert.equal(res.pieces, true);
    for (const f of FACES) {
      const fi = FACES.indexOf(f);
      assert.deepEqual(classifyFace([...SOLVED.slice(fi * 9, fi * 9 + 9)].map((c) => PALETTE[c])).colors, [...SOLVED.slice(fi * 9, fi * 9 + 9)]);
    }
  });
});
