// Распознавание для проверки человеком: classifyStickers().nearest / .alternative и подсказка
// экрана сканирования suggestRecognitionFix (одна неверно увиденная клетка «сдвигает» другую).
// Только искусственные данные, без камеры и сети.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { COLORS, SOLVED, randomState, mulberry32 } from '../webapp/js/cube/model.js';
import { validateState } from '../webapp/js/cube/validate.js';
import { PALETTE, classifyStickers } from '../webapp/js/scan/color-detect.js';
import { suggestRecognitionFix } from '../webapp/js/screens/_input-common.js';

const CENTERS = [4, 13, 22, 31, 40, 49];
const pick = (rng, list) => list[Math.floor(rng() * list.length)];
const cellsOf = (state, c) => [...state].map((x, i) => (x === c && !CENTERS.includes(i) ? i : -1)).filter((i) => i >= 0);

/**
 * Кубик с двумя трудными клетками: оранжевая на снимке почти жёлтая (m), а жёлтая — с
 * оранжевым оттенком (y2). Ограничение «по 9» без деталей (pieces: false) выбирает «самую
 * оранжевую» из десяти жёлтых — и ошибается сразу в двух клетках.
 */
function swappedCase(rng) {
  const state = randomState(rng);
  const samples = [...state].map((c) => PALETTE[c].slice());
  const m = pick(rng, cellsOf(state, 'o'));
  const y2 = pick(rng, cellsOf(state, 'y'));
  samples[m] = [255, 200, 20];
  samples[y2] = [255, 175, 10];
  return { state, samples, m, y2 };
}

describe('classifyStickers: nearest и alternative', () => {
  test('форма ответа: 54 цвета, у центров nearest — их название, alternative ≠ state', () => {
    const res = classifyStickers(SOLVED.split('').map((c) => PALETTE[c]));
    assert.equal(res.state, SOLVED);
    assert.equal(res.nearest.length, 54);
    assert.equal(res.alternative.length, 54);
    for (let i = 0; i < 54; i++) {
      assert.ok(COLORS.includes(res.nearest[i]) && COLORS.includes(res.alternative[i]), `клетка ${i}`);
      assert.notEqual(res.alternative[i], res.state[i], `клетка ${i}: альтернатива совпала с выбранным цветом`);
    }
    for (const i of CENTERS) assert.equal(res.nearest[i], res.state[i]);
    assert.deepEqual(res.nearest.join(''), SOLVED, 'чистые цвета: увиденное совпадает с итогом');
  });

  test('чистые цвета случайного кубика: nearest совпадает с итогом', () => {
    const rng = mulberry32(31);
    for (let k = 0; k < 20; k++) {
      const state = randomState(rng);
      const res = classifyStickers([...state].map((c) => PALETTE[c]));
      assert.equal(res.state, state);
      assert.equal(res.nearest.join(''), state);
    }
  });

  test('детали исправили неверно увиденную клетку — nearest показывает, как она выглядела', () => {
    const rng = mulberry32(5);
    const state = randomState(rng);
    const samples = [...state].map((c) => PALETTE[c].slice());
    const m = pick(rng, cellsOf(state, 'o'));
    samples[m] = [252, 175, 20]; // оранжевая наклейка в блике — почти жёлтая
    const res = classifyStickers(samples);
    assert.equal(res.state, state, 'детали должны сохранить верный ответ');
    assert.equal(res.nearest[m], 'y');
    assert.equal(res.alternative[m], 'y');
    assert.deepEqual(res.nearest.map((c, i) => (c !== res.state[i] ? i : -1)).filter((i) => i >= 0), [m]);
  });

  test('«по 9» сдвинуло цвет: nearest отмечает клетку, которую сдвинули', () => {
    const rng = mulberry32(7);
    for (let k = 0; k < 30; k++) {
      const { state, samples, y2 } = swappedCase(rng);
      const res = classifyStickers(samples, { pieces: false });
      const wrong = [...res.state].map((c, i) => (c !== state[i] ? i : -1)).filter((i) => i >= 0);
      assert.equal(wrong.length, 2, `кубик ${k}: ожидали пару перепутанных клеток`);
      assert.ok(!validateState(res.state).ok, `кубик ${k}: кубик с ошибкой должен не проходить проверку`);
      assert.equal(res.state[y2], 'o');
      assert.equal(res.nearest[y2], 'y', `кубик ${k}: сдвинутая клетка не отмечена`);
    }
  });
});

describe('suggestRecognitionFix — подсказка экрана сканирования', () => {
  test('пара перепутанных клеток исправляется одним касанием', () => {
    const rng = mulberry32(9);
    let n = 0;
    for (let k = 0; k < 40; k++) {
      const { state, samples, m, y2 } = swappedCase(rng);
      const res = classifyStickers(samples, { pieces: false });
      if (res.state === state) continue;
      n += 1;
      const fix = suggestRecognitionFix(res.state, res.nearest);
      assert.ok(fix, `кубик ${k}: нет подсказки`);
      assert.equal(fix.state, state, `кубик ${k}: подсказка не вернула настоящий кубик`);
      assert.deepEqual(fix.cells.map((c) => c.i).sort((a, b) => a - b), [m, y2].sort((a, b) => a - b));
      assert.ok(validateState(fix.state).ok);
    }
    assert.ok(n >= 30, `проверено только ${n} кубиков`);
  });

  test('клетки, которые человек поправил сам, не трогаем; верный кубик не «чиним»', () => {
    const rng = mulberry32(13);
    const { state, samples, y2 } = swappedCase(rng);
    const res = classifyStickers(samples, { pieces: false });
    assert.equal(suggestRecognitionFix(res.state, res.nearest, new Set([y2])), null);
    assert.equal(suggestRecognitionFix(state, res.nearest), null, 'кубик уже верный');
    assert.equal(suggestRecognitionFix(res.state, null), null);
    assert.equal(suggestRecognitionFix(res.state, [...res.state]), null, 'увиденное совпадает с итогом — подсказывать нечего');
  });

  test('одна клетка: вернуть увиденный цвет достаточно', () => {
    const rng = mulberry32(17);
    const state = randomState(rng);
    const i = pick(rng, cellsOf(state, 'r'));
    const broken = state.slice(0, i) + 'o' + state.slice(i + 1);
    const nearest = [...state];
    // Сама клетка на снимке красная, а итог почему-то оранжевый.
    const fix = suggestRecognitionFix(broken, nearest);
    assert.ok(fix);
    assert.equal(fix.state, state);
    assert.deepEqual(fix.cells, [{ i, from: 'o', to: 'r' }]);
  });
});
