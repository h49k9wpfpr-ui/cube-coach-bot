// Офлайн-тесты чистой геометрии рендера (без DOM): соответствие CSS-поворотов модели,
// базисы граней, выбор грани и направления стрелок, подписи развёртки.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLVED, FACES, FACELETS, BASE_MOVES, getPerm, moveInfo, idx,
} from '../webapp/js/cube/model.js';
import {
  DEFAULT_VIEW, FACE_BASIS, cssRotate, planeMatrix, arrowSpec, arrowMarkup, facing, toCss,
  faceWithNormal, normalizeView,
} from '../webapp/js/render/cube3d.js';
import { stickerLabel, faceTitle, NET_LAYOUT } from '../webapp/js/render/net.js';

const ALL_MOVES = BASE_MOVES.flatMap((b) => [b, b + "'", b + '2']);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Матрицы CSS-функций — по спецификации CSS Transforms (rotate3d со стандартной формулой),
// в координатах CSS (x вправо, y вниз, z к зрителю).
function cssMatrix(fn) {
  const m = /^rotate([XYZ])\((-?[\d.]+)deg\)$/.exec(fn);
  assert.ok(m, 'неожиданная функция ' + fn);
  const a = (Number(m[2]) * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  if (m[1] === 'X') return [[1, 0, 0], [0, c, -s], [0, s, c]];
  if (m[1] === 'Y') return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
const apply = (M, v) => M.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

const KEY = new Map(FACELETS.map((f) => [f.cubie.map((c, k) => 2 * c + f.normal[k]).join(','), f.i]));
const keyOf = (p) => p.map((v) => Math.round(v)).join(',');

test('CSS-поворот cssRotate переносит наклейки туда же, куда модель (все ходы)', () => {
  for (const move of ALL_MOVES) {
    const info = moveInfo(move);
    const M = cssMatrix(cssRotate(info.axis, info.quarterTurns * 90));
    const ai = { x: 0, y: 1, z: 2 }[info.axis];
    const perm = getPerm(move);
    for (const f of FACELETS) {
      if (!info.layers.includes(f.cubie[ai])) continue;
      // Точка наклейки (в «полушагах») → CSS → поворот → обратно в модель.
      const p = f.cubie.map((c, k) => 2 * c + f.normal[k]);
      const q = toCss(apply(M, toCss(p)));
      const j = KEY.get(keyOf(q));
      assert.ok(j !== undefined, `${move}: наклейка ${f.i} ушла мимо сетки`);
      assert.equal(perm[j], f.i, `${move}: наклейка ${f.i} должна попасть на ${perm.indexOf(f.i)}, а не на ${j}`);
    }
  }
});

test('базис граней совпадает с порядком наклеек модели (вид снаружи, без зеркала)', () => {
  for (const face of FACES) {
    const { col, row, normal } = FACE_BASIS[face];
    // Снаружи: «вправо × вниз» смотрит внутрь кубика.
    assert.deepEqual(cross(col, row).map((v) => v + 0), normal.map((v) => -v + 0), face);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const f = FACELETS[idx(face, r, c)];
        const center = FACELETS[idx(face, 1, 1)].cubie;
        const expect = center.map((v, k) => v + (c - 1) * col[k] + (r - 1) * row[k]);
        assert.deepEqual(f.cubie, expect, `${face} ${r},${c}`);
      }
    }
    assert.equal(faceWithNormal(normal), face);
    // matrix3d не зеркальный: определитель столбцов (col,row,normal) в CSS = +1.
    const m = planeMatrix(face).match(/matrix3d\((.*)\)/)[1].split(',').map(Number);
    const A = [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)];
    assert.equal(Math.round(dot(cross(A[0], A[1]), A[2])), 1, face);
  }
});

test('вид по умолчанию показывает верх, перед и правую сторону', () => {
  const look = (f) => facing(DEFAULT_VIEW, FACE_BASIS[f].normal);
  for (const f of ['U', 'F', 'R']) assert.ok(look(f) > 0.3, f);
  for (const f of ['D', 'L', 'B']) assert.ok(look(f) < 0, f);
  assert.deepEqual(normalizeView({ rx: -200, ry: 10 }), { rx: -85, ry: 10 });
  assert.deepEqual(normalizeView(undefined), { rx: -28, ry: -38 });
});

// Независимая проверка смысла стрелки через перестановку модели (а не через формулы рендера).
function checkArrowMeaning(spec, move) {
  const quarter = move.endsWith('2') ? move[0] : move;
  const perm = getPerm(quarter);
  const where = (i) => perm.indexOf(i); // куда переезжает наклейка i
  const { col, row } = FACE_BASIS[spec.face];
  if (spec.kind === 'circle') {
    // По часовой (снаружи): верхняя средняя наклейка уходит на правую среднюю.
    const top = idx(spec.face, 0, 1);
    const target = spec.clockwise ? idx(spec.face, 1, 2) : idx(spec.face, 1, 0);
    assert.equal(where(top), target, `${move}: круговая стрелка не в ту сторону`);
    return;
  }
  const d3 = col.map((v, k) => v * spec.dir[0] + row[k] * spec.dir[1]);
  const info = moveInfo(quarter);
  const ai = { x: 0, y: 1, z: 2 }[info.axis];
  const strip = FACELETS.filter((f) => f.face === spec.face && info.layers.includes(f.cubie[ai]));
  assert.ok(strip.length >= 3, `${move}: полоса на грани ${spec.face}`);
  // Центр полосы на картинке.
  const cx = strip.reduce((s, f) => s + f.col + 0.5, 0) / strip.length;
  const cy = strip.reduce((s, f) => s + f.row + 0.5, 0) / strip.length;
  assert.deepEqual(spec.center, [cx, cy], `${move}: центр полосы`);
  // Каждая наклейка полосы уходит на соседнюю грань в сторону стрелки.
  for (const f of strip) {
    const to = FACELETS[where(f.i)];
    assert.deepEqual(to.normal, d3.map((v) => v || 0), `${move}: наклейка ${f.i} уходит не по стрелке`);
  }
}

const VIEWS = [
  DEFAULT_VIEW,
  { rx: -28, ry: 38 }, // видна левая сторона
  { rx: 30, ry: -38 }, // снизу
  { rx: -28, ry: 142 }, // сзади
  { rx: -60, ry: -10 },
  { rx: -20, ry: -70 },
];

test('стрелка: смысл направления верен для всех ходов и видов, грань видна', () => {
  for (const view of VIEWS) {
    for (const move of ALL_MOVES) {
      const spec = arrowSpec(move, view);
      assert.ok(facing(view, FACE_BASIS[spec.face].normal) > 0.2, `${move} при ${JSON.stringify(view)}: грань ${spec.face} не видна`);
      checkArrowMeaning(spec, move);
      if (move.endsWith('2')) {
        const q = arrowSpec(move[0], view);
        assert.equal(spec.half, true);
        assert.deepEqual({ ...spec, move: q.move, half: false }, q, `${move}: полуоборот рисуется как ${move[0]}`);
      }
    }
  }
});

test('стрелка: ожидаемые грани при обычном виде', () => {
  const s = (m) => arrowSpec(m);
  assert.deepEqual([s('R').face, s('R').kind, s('R').center, s('R').dir], ['F', 'strip', [2.5, 1.5], [0, -1]]);
  assert.deepEqual([s("R'").dir], [[0, 1]]);
  assert.deepEqual([s('U').face, s('U').center, s('U').dir], ['F', [1.5, 0.5], [-1, 0]]);
  assert.deepEqual([s('L').center, s('L').dir], [[0.5, 1.5], [0, 1]]);
  assert.deepEqual([s('D').center, s('D').dir], [[1.5, 2.5], [1, 0]]);
  assert.deepEqual([s('B').face, s('B').center, s('B').dir], ['U', [1.5, 0.5], [-1, 0]]);
  assert.deepEqual([s('F').face, s('F').kind, s('F').clockwise], ['F', 'circle', true]);
  assert.deepEqual([s("F'").kind, s("F'").clockwise], ['circle', false]);
  assert.deepEqual([s('z').face, s('z').kind, s('z').whole], ['F', 'circle', true]);
  assert.deepEqual([s('M').center, s('M').dir], [[1.5, 1.5], [0, 1]]);
  assert.deepEqual([s('S').face, s('S').center, s('S').dir], ['U', [1.5, 1.5], [1, 0]]);
  assert.deepEqual([s('x').face, s('x').kind, s('x').layers, s('x').dir], ['F', 'strip', 3, [0, -1]]);
  assert.deepEqual([s('r').center, s('r').layers], [[2, 1.5], 2]);
  // Смотрим прямо на правую грань — R становится круговой стрелкой на R.
  const onR = arrowSpec('R', { rx: -5, ry: -85 });
  assert.deepEqual([onR.face, onR.kind, onR.clockwise], ['R', 'circle', true]);
});

test('разметка стрелки: стрелка внутри грани, полуоборот с меткой ×2', () => {
  for (const move of ALL_MOVES) {
    const html = arrowMarkup(arrowSpec(move), { animate: false });
    assert.match(html, /<svg class="c3d-arrow"/);
    assert.ok(!/NaN|undefined/.test(html), move);
    const coords = html.match(/ d="[^"]*"/g).join(' ').match(/-?\d+(\.\d+)?/g).map(Number);
    for (const n of coords) assert.ok(n >= -5 && n <= 305, `${move}: ${n}`);
    assert.equal(html.includes('×2'), move.endsWith('2'), move);
  }
  assert.match(arrowMarkup(arrowSpec('R')), /c3d-nudge-u/);
  assert.match(arrowMarkup(arrowSpec("F'")), /c3d-nudge-ccw/);
});

test('развёртка: подписи наклеек по-русски и раскладка креста', () => {
  assert.equal(stickerLabel(1, 'w'), 'Верх, ряд 1, клетка 2: белый');
  assert.equal(stickerLabel(idx('F', 1, 1), 'g'), 'Перед, ряд 2, клетка 2: зелёный, центр');
  assert.equal(stickerLabel(idx('R', 2, 0), 'r'), 'Правая сторона, ряд 3, клетка 1: красный');
  assert.equal(stickerLabel(idx('D', 0, 2), '.'), 'Низ, ряд 1, клетка 3: цвет не задан');
  assert.equal(faceTitle('B'), 'Зад');
  const labels = new Set(FACELETS.map((f) => stickerLabel(f.i, SOLVED[f.i])));
  assert.equal(labels.size, 54);
  assert.deepEqual(NET_LAYOUT.U, [2, 1]);
  assert.deepEqual(NET_LAYOUT.D, [2, 3]);
  assert.deepEqual(['L', 'F', 'R', 'B'].map((f) => NET_LAYOUT[f]), [[1, 2], [2, 2], [3, 2], [4, 2]]);
});
