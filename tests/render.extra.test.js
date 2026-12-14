// Дополнительные офлайн-тесты рендера (ревью): стрелки на плотной сетке видов, направление
// промежуточных углов анимации, крайние случаи разбора вида, разметка без NaN, подписи развёртки.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FACES, FACELETS, BASE_MOVES, getPerm, moveInfo, idx, OPPOSITE_FACE,
} from '../webapp/js/cube/model.js';
import {
  DEFAULT_VIEW, FACE_BASIS, cssRotate, arrowSpec, arrowMarkup, facing, toCss, normalizeView,
} from '../webapp/js/render/cube3d.js';
import { stickerLabel, NET_LAYOUT, faceTitle } from '../webapp/js/render/net.js';

const ALL_MOVES = BASE_MOVES.flatMap((b) => [b, b + "'", b + '2']);
const AI = { x: 0, y: 1, z: 2 };
const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// Плотная сетка видов, которые можно получить вращением пальцем (rx зажат в −85…85).
const GRID = [];
for (let rx = -85; rx <= 85; rx += 10) for (let ry = -180; ry < 180; ry += 10) GRID.push({ rx, ry });

const look = (view, f) => facing(view, FACE_BASIS[f].normal);

/** Смысл стрелки через перестановку модели (независимо от формул рендера). */
function meaningErrors(spec, move) {
  const quarter = move.endsWith('2') ? move[0] : move;
  const perm = getPerm(quarter);
  const where = (i) => perm.indexOf(i);
  if (spec.kind === 'circle') {
    const top = idx(spec.face, 0, 1);
    const target = spec.clockwise ? idx(spec.face, 1, 2) : idx(spec.face, 1, 0);
    return where(top) === target ? null : `${move}: круговая стрелка на ${spec.face} не в ту сторону`;
  }
  const { col, row } = FACE_BASIS[spec.face];
  const d3 = col.map((v, k) => v * spec.dir[0] + row[k] * spec.dir[1]);
  const info = moveInfo(quarter);
  const strip = FACELETS.filter((f) => f.face === spec.face && info.layers.includes(f.cubie[AI[info.axis]]));
  if (strip.length < 3) return `${move}: на грани ${spec.face} нет полосы слоя`;
  for (const f of strip) {
    const to = FACELETS[where(f.i)];
    if (to.normal.join() !== d3.map((v) => v + 0).join()) return `${move}: наклейка ${f.i} уходит не по стрелке`;
  }
  return null;
}

test('стрелка: смысл верен для всех ходов на плотной сетке видов', () => {
  const errs = [];
  for (const view of GRID) {
    for (const move of ALL_MOVES) {
      const e = meaningErrors(arrowSpec(move, view), move);
      if (e) errs.push(`${e} при ${JSON.stringify(view)}`);
    }
  }
  assert.deepEqual(errs.slice(0, 5), []);
});

test('стрелка: повороты всего кубика (x y z) всегда на хорошо видимой грани', () => {
  // При любом виде хотя бы одна грань смотрит на зрителя с cos ≥ 1/√3, а повороты x/y/z
  // крутят все шесть граней — значит, стрелку всегда можно показать на видимой.
  const bad = [];
  for (const view of GRID) {
    for (const move of ALL_MOVES.filter((m) => 'xyz'.includes(m[0]))) {
      const spec = arrowSpec(move, view);
      if (!(look(view, spec.face) > 0.2)) bad.push(`${move} ${JSON.stringify(view)} → ${spec.face} ${look(view, spec.face).toFixed(2)}`);
    }
  }
  assert.deepEqual(bad.slice(0, 5), []);
  // Смотрим на левую грань почти в упор: x показывается круговой стрелкой на L (против часовой).
  const s = arrowSpec('x', { rx: 0, ry: 90 });
  assert.deepEqual([s.face, s.kind, s.clockwise], ['L', 'circle', false]);
  // Снизу: y — круговая на D.
  const d = arrowSpec('y', { rx: 85, ry: 0 });
  assert.deepEqual([d.face, d.kind], ['D', 'circle']);
});

test('стрелка: если слой где-то хорошо виден, стрелка не уходит на грань «с ребра»', () => {
  const bad = [];
  for (const view of GRID) {
    for (const move of ALL_MOVES) {
      const info = moveInfo(move);
      const a = AXIS[info.axis];
      const strips = FACES.filter((f) => dot(FACE_BASIS[f].normal, a) === 0);
      const sum = info.layers.reduce((s, l) => s + l, 0);
      const cands = [...strips];
      if (info.layers.length === 3) cands.push(...FACES.filter((f) => dot(FACE_BASIS[f].normal, a) !== 0));
      else if (sum !== 0) cands.push(FACES.find((f) => dot(FACE_BASIS[f].normal, a) === Math.sign(sum)));
      const best = Math.max(...cands.map((f) => look(view, f)));
      const spec = arrowSpec(move, view);
      if (best > 0.45 && !(look(view, spec.face) > 0.2)) bad.push(`${move} ${JSON.stringify(view)} → ${spec.face}`);
    }
  }
  assert.deepEqual(bad.slice(0, 5), []);
});

test('стрелка: противоположная грань — только для поворотов всего кубика', () => {
  for (const view of GRID) {
    for (const move of ALL_MOVES) {
      const spec = arrowSpec(move, view);
      if (spec.kind !== 'circle') continue;
      const info = moveInfo(move);
      if (info.layers.length === 3) continue;
      // Для граней и двойных слоёв — только сама поворачиваемая грань; у срезов кругов нет.
      const sum = info.layers.reduce((s, l) => s + l, 0);
      assert.notEqual(sum, 0, `${move}: круговая стрелка у среднего слоя`);
      const n = FACE_BASIS[spec.face].normal;
      assert.equal(dot(n, AXIS[info.axis]), Math.sign(sum), `${move}: круг не на своей грани`);
    }
  }
  assert.equal(OPPOSITE_FACE.R, 'L');
});

test('промежуточные углы CSS-поворота идут в ту же сторону, что и ход модели', () => {
  // Матрицы CSS (y вниз) по спецификации; скорость точки при малом угле сравниваем с ω × p.
  const M = (fn) => {
    const m = /^rotate([XYZ])\((-?[\d.]+)deg\)$/.exec(fn);
    const t = (Number(m[2]) * Math.PI) / 180;
    const c = Math.cos(t);
    const s = Math.sin(t);
    if (m[1] === 'X') return [[1, 0, 0], [0, c, -s], [0, s, c]];
    if (m[1] === 'Y') return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
    return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
  };
  const apply = (A, v) => A.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
  for (const move of ALL_MOVES) {
    const info = moveInfo(move);
    const a = AXIS[info.axis];
    for (const frac of [0.1, 0.5, 0.9]) {
      const deg = info.quarterTurns * 90 * frac;
      const p = [0.7, -0.4, 0.9];
      const q = toCss(apply(M(cssRotate(info.axis, deg)), toCss(p)));
      // Поворот на угол deg против часовой с конца оси: Родриг.
      const t = (deg * Math.PI) / 180;
      const k = cross(a, p);
      const ka = dot(a, p);
      const want = p.map((v, i) => v * Math.cos(t) + k[i] * Math.sin(t) + a[i] * ka * (1 - Math.cos(t)));
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(q[i] - want[i]) < 1e-3, `${move} на ${frac}: ${q} ≠ ${want}`);
    }
  }
});

test('вид: пропуски, null, строки и крайние значения', () => {
  assert.deepEqual(normalizeView({ rx: null, ry: '' }), { ...DEFAULT_VIEW });
  assert.deepEqual(normalizeView({ rx: '10', ry: '-20' }), { rx: 10, ry: -20 });
  assert.deepEqual(normalizeView({ rx: 1000, ry: 720 }), { rx: 85, ry: 720 });
  assert.deepEqual(normalizeView({ rx: Infinity, ry: NaN }), { ...DEFAULT_VIEW });
  assert.deepEqual(normalizeView({}), { ...DEFAULT_VIEW });
});

test('разметка стрелки: без NaN и внутри грани для любых видов и ходов', () => {
  for (const view of GRID.filter((_, i) => i % 7 === 0)) {
    for (const move of ALL_MOVES) {
      const spec = arrowSpec(move, view);
      const html = arrowMarkup(spec, { animate: true });
      assert.ok(!/NaN|undefined|Infinity/.test(html), `${move} ${JSON.stringify(view)}`);
      const nums = html.match(/ d="[^"]*"/g).join(' ').match(/-?\d+(\.\d+)?/g).map(Number);
      for (const n of nums) assert.ok(n >= -5 && n <= 305, `${move}: ${n}`);
      assert.match(html, /c3d-nudge-(u|d|l|r|cw|ccw)/);
      assert.ok(html.includes(`data-move="${spec.move}"`));
    }
  }
  // Ход нормализуется: «Rw» → r, «R2'» → R2; мусор — ошибка, а не пустая стрелка.
  assert.equal(arrowSpec('Rw').move, 'r');
  assert.equal(arrowSpec("R2'").move, 'R2');
  assert.throws(() => arrowSpec('Q'));
  assert.throws(() => arrowSpec('R U'));
});

test('развёртка: подписи всех 54 наклеек и названия граней', () => {
  const names = { U: 'Верх', R: 'Правая сторона', F: 'Перед', D: 'Низ', L: 'Левая сторона', B: 'Зад' };
  for (const f of FACELETS) {
    const label = stickerLabel(f.i, 'w');
    assert.ok(label.startsWith(`${names[f.face]}, ряд ${f.row + 1}, клетка ${f.col + 1}: белый`), label);
    assert.equal(label.endsWith(', центр'), f.row === 1 && f.col === 1);
  }
  for (const c of ['.', '?', ' ', 'x']) assert.match(stickerLabel(0, c), /цвет не задан$/);
  for (const face of FACES) assert.equal(faceTitle(face), names[face]);
  // Крест: соседние грани в сетке 4 × 3 стыкуются так же, как на кубике.
  const at = (c, r) => Object.keys(NET_LAYOUT).find((f) => NET_LAYOUT[f][0] === c && NET_LAYOUT[f][1] === r);
  assert.deepEqual([at(2, 1), at(1, 2), at(2, 2), at(3, 2), at(4, 2), at(2, 3)], ['U', 'L', 'F', 'R', 'B', 'D']);
});
