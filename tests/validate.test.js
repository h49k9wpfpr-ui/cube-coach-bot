import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLVED, COLORS, FACES, CENTERS, CORNERS, EDGES, FACELETS, OPPOSITE_FACE, applyMove, applyMoves,
  randomState, mulberry32,
} from '../webapp/js/cube/model.js';
import { COLOR_INFO } from '../webapp/js/cube/colors.js';
import { validateState, identifyPieces, colorCounts, ERROR_CODES } from '../webapp/js/cube/validate.js';

// ───────────── Вспомогательные функции (офлайн, детерминированные) ─────────────

const CENTER_SET = new Set(Object.values(CENTERS));
const ROT = ['x', "x'", 'x2', 'y', "y'", 'y2', 'z', "z'", 'z2'];

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function randomRotation(rng) {
  const n = 1 + Math.floor(rng() * 4);
  return Array.from({ length: n }, () => pick(rng, ROT));
}

function shuffle(rng, list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function relabel(state, perm) {
  const map = Object.fromEntries(COLORS.map((c, k) => [c, perm[k]]));
  return [...state].map((c) => map[c]).join('');
}

function setAt(state, changes) {
  const a = [...state];
  for (const [i, c] of Object.entries(changes)) a[i] = c;
  return a.join('');
}

function swap(state, i, j) {
  const a = [...state];
  [a[i], a[j]] = [a[j], a[i]];
  return a.join('');
}

/** Переставить цвета по кругу между наклейками list: list[0] ← list[1] ← … */
function cycle(state, list, shift = 1) {
  const a = [...state];
  const colors = list.map((i) => state[i]);
  list.forEach((i, k) => { a[i] = colors[(k + shift) % list.length]; });
  return a.join('');
}

/** Поменять местами две детали целиком (цвета копируются в порядке наклеек позиций). */
function swapPieces(state, A, B) {
  const a = [...state];
  A.forEach((i, k) => { a[i] = state[B[k]]; a[B[k]] = state[i]; });
  return a.join('');
}

// Зеркальное отражение всего кубика (x → −x): получается кубик с «зеркальной» схемой.
const KEY = new Map(FACELETS.map((f) => [f.cubie.map((v, k) => 2 * v + f.normal[k]).join(','), f.i]));
const REFLECT = new Array(54);
for (const f of FACELETS) {
  const c = [-f.cubie[0], f.cubie[1], f.cubie[2]];
  const n = [-f.normal[0], f.normal[1], f.normal[2]];
  REFLECT[KEY.get(c.map((v, k) => 2 * v + n[k]).join(','))] = f.i;
}
const reflect = (s) => REFLECT.map((i) => s[i]).join('');

const codes = (res) => res.errors.map((e) => e.code);
const sorted = (list) => [...list].sort((a, b) => a - b);

function assertWellFormedResult(res, label = '') {
  assert.equal(typeof res.ok, 'boolean', label);
  assert.ok(Array.isArray(res.errors), label);
  assert.equal(res.ok, res.errors.length === 0, label);
  for (const e of res.errors) {
    assert.ok(ERROR_CODES.includes(e.code), `${label} code ${e.code}`);
    assert.equal(typeof e.message, 'string');
    assert.ok(e.message.length > 10, label);
    assert.match(e.message, /[а-яё]/i, label);
    assert.doesNotMatch(e.message, /undefined|NaN|null|\[object/, label + ' ' + e.message);
    assert.ok(Array.isArray(e.facelets), label);
    for (const i of e.facelets) assert.ok(Number.isInteger(i) && i >= 0 && i < 54, label);
    assert.equal(new Set(e.facelets).size, e.facelets.length, label + ' duplicate facelets');
  }
}

function states(count, seed) {
  const rng = mulberry32(seed);
  return Array.from({ length: count }, () => randomState(rng));
}

// Собрать состояние обратно из опознанных деталей (как toFaceletCube у Коцембы).
function rebuild(state, pieces) {
  const centerOf = (i) => state[CENTERS[FACES[Math.floor(i / 9)]]];
  const out = [...state];
  for (const { slot, piece, twist } of pieces.corners) {
    for (let n = 0; n < 3; n++) out[CORNERS[slot][(n + twist) % 3]] = centerOf(CORNERS[piece][n]);
  }
  for (const { slot, piece, flip } of pieces.edges) {
    for (let n = 0; n < 2; n++) out[EDGES[slot][(n + flip) % 2]] = centerOf(EDGES[piece][n]);
  }
  return out.join('');
}

function parity(perm) {
  let inv = 0;
  for (let i = 0; i < perm.length; i++) for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) inv++;
  return inv % 2;
}

// ───────────────────────── Верные кубики ─────────────────────────

test('solved cube is valid', () => {
  assert.deepEqual(validateState(SOLVED), { ok: true, errors: [] });
});

test('2000 random reachable states are valid', () => {
  for (const s of states(2000, 1)) {
    const res = validateState(s);
    assert.deepEqual(res, { ok: true, errors: [] }, s);
  }
});

test('valid after random whole-cube rotations (any orientation)', () => {
  const rng = mulberry32(2);
  for (const s of states(500, 3)) {
    const r = applyMoves(s, randomRotation(rng));
    assert.ok(validateState(r).ok, r);
  }
  // Все 24 положения собранного кубика.
  const seen = new Set();
  for (const a of ['', 'x', 'x2', "x'", 'z', "z'"]) {
    for (const b of ['', 'y', 'y2', "y'"]) {
      const s = applyMoves(SOLVED, [a, b].filter(Boolean));
      seen.add(s);
      assert.ok(validateState(s).ok, s);
    }
  }
  assert.equal(seen.size, 24);
});

test('valid with any colour scheme (relabelled colours)', () => {
  const rng = mulberry32(4);
  for (const s of states(300, 5)) {
    const r = relabel(s, shuffle(rng, COLORS));
    assert.ok(validateState(r).ok, r);
  }
  // Все 720 перестановок цветов на одном запутанном кубике.
  const base = states(1, 6)[0];
  const perms = (list) => (list.length <= 1 ? [list]
    : list.flatMap((c, i) => perms([...list.slice(0, i), ...list.slice(i + 1)]).map((p) => [c, ...p])));
  const all = perms(COLORS);
  assert.equal(all.length, 720);
  for (const p of all) assert.ok(validateState(relabel(base, p)).ok, p.join(''));
});

test('valid when the whole cube is a mirror image (mirrored colour scheme)', () => {
  for (const s of [SOLVED, ...states(200, 7)]) {
    const m = reflect(s);
    assert.notEqual(m, s);
    assert.ok(validateState(m).ok, m);
  }
});

test('legal combinations of twists/flips/swaps stay valid', () => {
  for (const s of states(100, 8)) {
    // Два угла повёрнуты в разные стороны.
    assert.ok(validateState(cycle(cycle(s, CORNERS[0], 1), CORNERS[5], 2)).ok);
    // Два ребра перевёрнуты.
    assert.ok(validateState(cycle(cycle(s, EDGES[1], 1), EDGES[9], 1)).ok);
    // Переставлены два ребра и два угла.
    assert.ok(validateState(swapPieces(swapPieces(s, EDGES[0], EDGES[7]), CORNERS[2], CORNERS[6])).ok);
    // Три ребра по кругу.
    const e3 = swapPieces(swapPieces(s, EDGES[0], EDGES[4]), EDGES[4], EDGES[10]);
    assert.ok(validateState(e3).ok);
  }
});

// ───────────────────────── identifyPieces ─────────────────────────

test('identifyPieces: solved cube is identity', () => {
  const p = identifyPieces(SOLVED);
  assert.deepEqual(p.corners, CORNERS.map((_, slot) => ({ slot, piece: slot, twist: 0 })));
  assert.deepEqual(p.edges, EDGES.map((_, slot) => ({ slot, piece: slot, flip: 0 })));
});

test('identifyPieces matches Kociemba cubie tables for U, R, F', () => {
  // Таблицы ходов из кода Коцембы (cp/co/ep/eo «какая деталь стоит в позиции»).
  const table = {
    U: { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
      ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    R: { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
      ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    F: { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
      ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  };
  for (const [move, t] of Object.entries(table)) {
    const p = identifyPieces(applyMove(SOLVED, move));
    assert.deepEqual(p.corners.map((c) => c.piece), t.cp, move + ' cp');
    assert.deepEqual(p.corners.map((c) => c.twist), t.co, move + ' co');
    assert.deepEqual(p.edges.map((e) => e.piece), t.ep, move + ' ep');
    assert.deepEqual(p.edges.map((e) => e.flip), t.eo, move + ' eo');
  }
});

test('identifyPieces rebuilds the same state and obeys cube laws (random, rotated, relabelled)', () => {
  const rng = mulberry32(9);
  for (const s0 of states(500, 10)) {
    const s = relabel(applyMoves(s0, randomRotation(rng)), shuffle(rng, COLORS));
    const p = identifyPieces(s);
    assert.equal(rebuild(s, p), s);
    const cp = p.corners.map((c) => c.piece);
    const ep = p.edges.map((e) => e.piece);
    assert.equal(new Set(cp).size, 8);
    assert.equal(new Set(ep).size, 12);
    assert.equal(p.corners.reduce((a, c) => a + c.twist, 0) % 3, 0);
    assert.equal(p.edges.reduce((a, e) => a + e.flip, 0) % 2, 0);
    assert.equal(parity(cp), parity(ep));
  }
});

test('identifyPieces never throws and marks unknown pieces with -1', () => {
  for (const bad of [null, undefined, 42, {}, [], '', 'abc', SOLVED.toUpperCase(), SOLVED.slice(1)]) {
    const p = identifyPieces(bad);
    assert.equal(p.corners.length, 8);
    assert.equal(p.edges.length, 12);
    assert.ok(p.corners.every((c) => c.piece === -1 && c.twist === -1));
    assert.ok(p.edges.every((e) => e.piece === -1 && e.flip === -1));
  }
  // Зеркальный угол и невозможное ребро — −1 только у них.
  const p = identifyPieces(swap(swap(SOLVED, 9, 20), 7, 19));
  assert.deepEqual(p.corners[0], { slot: 0, piece: -1, twist: -1 });
  assert.deepEqual(p.corners[1], { slot: 1, piece: 1, twist: 0 });
  assert.deepEqual(p.edges[1], { slot: 1, piece: 1, flip: 1 });
  const q = identifyPieces(setAt(SOLVED, { 19: 'w' }));
  assert.deepEqual(q.edges[1], { slot: 1, piece: -1, flip: -1 });
});

// ───────────────────────── colorCounts ─────────────────────────

test('colorCounts counts colours and ignores unknown characters', () => {
  assert.deepEqual(colorCounts(SOLVED), { w: 9, y: 9, r: 9, o: 9, g: 9, b: 9 });
  assert.deepEqual(colorCounts('ww?x yW toString'), { w: 2, y: 1, r: 1, o: 1, g: 1, b: 0 });
  assert.deepEqual(colorCounts(null), { w: 0, y: 0, r: 0, o: 0, g: 0, b: 0 });
  assert.deepEqual(colorCounts(undefined), { w: 0, y: 0, r: 0, o: 0, g: 0, b: 0 });
  assert.deepEqual(colorCounts(''), { w: 0, y: 0, r: 0, o: 0, g: 0, b: 0 });
  assert.deepEqual(colorCounts(['w', 'w']), { w: 0, y: 0, r: 0, o: 0, g: 0, b: 0 });
});

// ───────────────────────── format ─────────────────────────

test('format: non-strings, empty, wrong length — without throwing', () => {
  const inputs = [null, undefined, 0, 42, {}, [], [...SOLVED], true, '', 'w', SOLVED.slice(0, 53),
    SOLVED + 'w', SOLVED + SOLVED, Symbol('x')];
  for (const bad of inputs) {
    const res = validateState(bad);
    assertWellFormedResult(res, String(typeof bad));
    assert.deepEqual(codes(res), ['format']);
    assert.deepEqual(res.errors[0].facelets, []);
  }
  assert.match(validateState(SOLVED.slice(0, 53)).errors[0].message, /54.*53/);
  assert.match(validateState(null).errors[0].message, /не введён/);
});

test('format: unknown characters are highlighted', () => {
  const s = setAt(SOLVED, { 0: '?', 17: ' ', 40: 'W' });
  const res = validateState(s);
  assert.deepEqual(codes(res), ['format']);
  assert.deepEqual(res.errors[0].facelets, [0, 17, 40]);
  assert.match(res.errors[0].message, /3 клетки/);
  assert.match(validateState(setAt(SOLVED, { 5: '.' })).errors[0].message, /1 клетку — она подсвечена/);
  assert.match(validateState('.'.repeat(54)).errors[0].message, /54 клетки/);
  assert.deepEqual(validateState('.'.repeat(54)).errors[0].facelets.length, 54);
  assert.deepEqual(codes(validateState(SOLVED.toUpperCase())), ['format']);
});

// ───────────────────────── centers / count ─────────────────────────

test('count: one changed sticker → over and under colour, nothing deeper', () => {
  const rng = mulberry32(11);
  for (const s of states(200, 12)) {
    let i;
    do i = Math.floor(rng() * 54); while (CENTER_SET.has(i));
    const old = s[i];
    const neu = pick(rng, COLORS.filter((c) => c !== old));
    const bad = setAt(s, { [i]: neu });
    const res = validateState(bad);
    assertWellFormedResult(res);
    assert.deepEqual(codes(res), ['count', 'count']);
    const [over, under] = res.errors;
    assert.ok(over.facelets.includes(i));
    assert.equal(over.facelets.length, 10);
    assert.ok(over.facelets.every((k) => bad[k] === neu));
    assert.deepEqual(under.facelets, []);
    const gen = (c) => COLOR_INFO[c].m.replace(/ый$/, 'ых').replace(/ий$/, 'их');
    assert.ok(over.message.toLowerCase().startsWith(gen(neu) + ' наклеек 10'), over.message);
    assert.ok(under.message.toLowerCase().startsWith(gen(old) + ' наклеек 8'), under.message);
  }
});

test('count: message wording from the spec', () => {
  const res = validateState(setAt(SOLVED, { 27: 'w' }));
  assert.equal(res.errors[0].message, 'Белых наклеек 10 — на одну больше, чем нужно. Проверьте подсвеченные клетки.');
  assert.match(res.errors[1].message, /^Жёлтых наклеек 8 — на одну меньше/);
  const two = validateState(setAt(SOLVED, { 27: 'w', 28: 'w' }));
  assert.match(two.errors[0].message, /^Белых наклеек 11 — на две больше/);
  const none = validateState(SOLVED.replace(/b/g, (c, k) => (k === 49 ? 'b' : 'g')));
  assert.ok(none.errors.some((e) => /^Синяя наклейка всего одна — на 8 меньше/.test(e.message)));
});

test('centers: two centres with the same colour are highlighted', () => {
  const s = setAt(SOLVED, { 13: 'w' }); // правый центр стал белым
  const res = validateState(s);
  assertWellFormedResult(res);
  assert.deepEqual(codes(res), ['centers', 'count', 'count']);
  assert.deepEqual(res.errors[0].facelets, [4, 13]);
  assert.match(res.errors[0].message, /верхней и правой граней.*белые.*красного центра/);

  // Центры верха и переда поменяли местами: все центры разные, поэтому проверка идёт
  // глубже и находит детали, которых не бывает при такой раскраске центров.
  const swapped = swap(SOLVED, 4, 22);
  assert.ok(!validateState(swapped).ok);
  assert.ok(!codes(validateState(swapped)).includes('centers'));

  // Три одинаковых центра и два недостающих цвета.
  const three = setAt(SOLVED, { 13: 'w', 22: 'w' });
  const r3 = validateState(three);
  assert.equal(r3.errors[0].code, 'centers');
  assert.deepEqual(r3.errors[0].facelets, [4, 13, 22]);
  assert.match(r3.errors[0].message, /все белые.*Не хватает (красного и зелёного|зелёного и красного) центров/);
});

// ───────────────────────── Детали ─────────────────────────

test('piece-mirror: two stickers of one corner swapped → that corner, with a swap hint', () => {
  const rng = mulberry32(13);
  for (const s of states(300, 14)) {
    const slot = Math.floor(rng() * 8);
    const [p, q] = pick(rng, [[0, 1], [0, 2], [1, 2]]);
    const a = CORNERS[slot][p];
    const b = CORNERS[slot][q];
    const bad = swap(s, a, b);
    const res = validateState(bad);
    assertWellFormedResult(res);
    assert.deepEqual(codes(res), ['piece-mirror'], bad);
    assert.deepEqual(res.errors[0].facelets, sorted(CORNERS[slot]));
    const fa = COLOR_INFO[s[a]].f;
    const fb = COLOR_INFO[s[b]].f;
    assert.ok(res.errors[0].message.includes(`${fa} и ${fb}`) || res.errors[0].message.includes(`${fb} и ${fa}`),
      res.errors[0].message);
    // Исправление по подсказке возвращает верный кубик.
    assert.ok(validateState(swap(bad, a, b)).ok);
  }
});

test('piece-mirror: two mirrored corners → two errors; three or more → one "entered mirrored" error', () => {
  for (const s of states(50, 15)) {
    const two = swap(swap(s, CORNERS[0][1], CORNERS[0][2]), CORNERS[6][0], CORNERS[6][1]);
    const r2 = validateState(two);
    assert.deepEqual(codes(r2), ['piece-mirror', 'piece-mirror']);
    assert.deepEqual(r2.errors.map((e) => e.facelets), [sorted(CORNERS[0]), sorted(CORNERS[6])]);

    let three = two;
    three = swap(three, CORNERS[3][0], CORNERS[3][2]);
    const r3 = validateState(three);
    assert.deepEqual(codes(r3), ['piece-mirror']);
    assert.deepEqual(r3.errors[0].facelets, sorted([...CORNERS[0], ...CORNERS[3], ...CORNERS[6]]));
    assert.match(r3.errors[0].message, /3 углов.*зеркально.*левая и правая/);
  }
  // Весь кубик зеркальный, а центры оставлены как обычно → все 8 углов «зеркальные».
  const mirroredInput = setAt(reflect(SOLVED), { 13: 'r', 40: 'o' });
  const res = validateState(mirroredInput);
  assertWellFormedResult(res);
  assert.deepEqual(codes(res), ['piece-mirror']);
  assert.equal(res.errors[0].facelets.length, 24);
  assert.match(res.errors[0].message, /8 углов/);
});

test('twist: one corner rotated in place', () => {
  const rng = mulberry32(16);
  for (const s of states(300, 17)) {
    const slot = Math.floor(rng() * 8);
    const bad = cycle(s, CORNERS[slot], 1 + Math.floor(rng() * 2));
    const res = validateState(bad);
    assertWellFormedResult(res);
    assert.deepEqual(codes(res), ['twist']);
    assert.deepEqual(res.errors[0].facelets, []);
    assert.match(res.errors[0].message, /^Один угол повёрнут на месте — так бывает, если кубик разбирали или угол ввели неточно/);
    assert.match(res.errors[0].message, /красный с оранжевым и белый с жёлтым/);
  }
  // Два угла в одну сторону — тоже нельзя.
  assert.deepEqual(codes(validateState(cycle(cycle(SOLVED, CORNERS[1], 1), CORNERS[4], 1))), ['twist']);
});

test('flip: one edge flipped in place', () => {
  const rng = mulberry32(18);
  for (const s of states(300, 19)) {
    const slot = Math.floor(rng() * 12);
    const bad = swap(s, EDGES[slot][0], EDGES[slot][1]);
    const res = validateState(bad);
    assertWellFormedResult(res);
    assert.deepEqual(codes(res), ['flip']);
    assert.deepEqual(res.errors[0].facelets, []);
    assert.match(res.errors[0].message, /ребро перевёрнуто/);
    assert.match(res.errors[0].message, /красный с оранжевым/);
  }
});

test('parity: two whole edges or two whole corners swapped', () => {
  const rng = mulberry32(20);
  for (const s of states(300, 21)) {
    const [e1, e2] = shuffle(rng, [...EDGES.keys()]);
    const res = validateState(swapPieces(s, EDGES[e1], EDGES[e2]));
    assertWellFormedResult(res);
    assert.deepEqual(codes(res), ['parity']);
    assert.deepEqual(res.errors[0].facelets, []);
    assert.match(res.errors[0].message, /две детали поменялись местами/);
    assert.match(res.errors[0].message, /красный с оранжевым/);
    const [c1, c2] = shuffle(rng, [...CORNERS.keys()]);
    assert.deepEqual(codes(validateState(swapPieces(s, CORNERS[c1], CORNERS[c2]))), ['parity']);
  }
});

test('twist + flip + parity together: advice is given once', () => {
  let s = cycle(SOLVED, CORNERS[0], 1);
  s = swap(s, EDGES[5][0], EDGES[5][1]);
  s = swapPieces(s, EDGES[0], EDGES[2]);
  const res = validateState(s);
  assert.deepEqual(codes(res), ['twist', 'flip', 'parity']);
  assert.equal(res.errors.filter((e) => /красный с оранжевым/.test(e.message)).length, 1);
  assert.ok(res.errors.every((e) => e.facelets.length === 0));
});

test('piece-impossible: opposite colours on one corner', () => {
  // Красная наклейка угла URF ↔ жёлтая наклейка ребра DF: угол бело-жёлто-зелёный.
  const s = swap(SOLVED, 9, 28);
  const res = validateState(s);
  assertWellFormedResult(res);
  assert.equal(res.errors[0].code, 'piece-impossible');
  assert.deepEqual(res.errors[0].facelets, sorted(CORNERS[0]));
  assert.match(res.errors[0].message, /углу есть и белый, и жёлтый цвет.*противоположных/);
  assert.ok(codes(res).every((c) => c.startsWith('piece-')));
});

test('piece-impossible: the same colour twice on a piece', () => {
  // Ребро UF получает вторую белую, ребро UB — зелёно-синее (противоположные).
  const res = validateState(swap(SOLVED, 19, 1));
  assertWellFormedResult(res);
  assert.deepEqual(codes(res), ['piece-impossible', 'piece-impossible']);
  const byFacelets = new Map(res.errors.map((e) => [e.facelets.join(','), e.message]));
  assert.match(byFacelets.get(sorted(EDGES[1]).join(',')), /ребре обе наклейки белые/);
  assert.match(byFacelets.get(sorted(EDGES[3]).join(',')), /зелёный, и синий/);

  // Угол с двумя красными наклейками.
  const corner = swap(SOLVED, 20, 10); // зелёная наклейка URF ↔ красная ребра UR
  const rc = validateState(corner);
  assert.ok(rc.errors.some((e) => e.code === 'piece-impossible'
    && e.facelets.join(',') === sorted(CORNERS[0]).join(',') && /две красные наклейки/.test(e.message)));
});

test('piece-impossible on random cubes: corner gets the colour opposite to one of its own', () => {
  const rng = mulberry32(22);
  for (const s of states(300, 23)) {
    const slot = Math.floor(rng() * 8);
    const facelets = CORNERS[slot];
    const center = (c) => FACES.find((f) => s[CENTERS[f]] === c);
    const keep = s[facelets[0]];
    const target = facelets[1 + Math.floor(rng() * 2)];
    const opposite = s[CENTERS[OPPOSITE_FACE[center(keep)]]];
    const donor = EDGES.flat().find((i) => s[i] === opposite);
    const bad = swap(s, target, donor);
    const res = validateState(bad);
    assertWellFormedResult(res);
    assert.ok(!res.ok);
    assert.ok(codes(res).every((c) => c.startsWith('piece-')), codes(res).join());
    assert.ok(res.errors.some((e) => e.code === 'piece-impossible' && e.facelets.join(',') === sorted(facelets).join(',')),
      JSON.stringify(res.errors));
  }
});

test('piece-duplicate: two identical pieces are highlighted together, missing piece named', () => {
  // На место UFL скопирован угол URF, а ребро UR стало бело-оранжевым (как UL).
  const s = setAt(SOLVED, { 6: 'w', 18: 'r', 38: 'g', 10: 'o' });
  assert.deepEqual(colorCounts(s), colorCounts(SOLVED));
  const res = validateState(s);
  assertWellFormedResult(res);
  assert.deepEqual(codes(res), ['piece-duplicate', 'piece-duplicate']);
  assert.deepEqual(res.errors[0].facelets, sorted([...CORNERS[0], ...CORNERS[1]]));
  assert.deepEqual(res.errors[1].facelets, sorted([...EDGES[0], ...EDGES[2]]));
  assert.match(res.errors[0].message, /^Бело-красно-зелёный угол встречается дважды.*Зато нет бело-зелёно-оранжевого угла/);
  assert.match(res.errors[1].message, /^Бело-оранжевое ребро встречается дважды.*Зато нет бело-красного ребра/);

  // То же после поворота кубика и смены цветов: те же коды, подсветка переезжает вместе с наклейками.
  const rng = mulberry32(24);
  for (let k = 0; k < 50; k++) {
    const moves = randomRotation(rng);
    const perm = shuffle(rng, COLORS);
    const marked = (list) => {
      const tag = [...'.'.repeat(54)];
      for (const i of list) tag[i] = '#';
      return applyMoves(tag.join(''), moves);
    };
    const r = validateState(relabel(applyMoves(s, moves), perm));
    assert.deepEqual(codes(r), ['piece-duplicate', 'piece-duplicate']);
    const want = res.errors.map((e) => [...marked(e.facelets)].flatMap((c, i) => (c === '#' ? [i] : [])));
    const got = r.errors.map((e) => e.facelets);
    assert.deepEqual(new Set(got.map(String)), new Set(want.map(String)));
  }
});

test('errors are the same for a corrupted cube in any orientation and colour scheme', () => {
  const rng = mulberry32(25);
  const corruptions = [
    (s) => swap(s, CORNERS[2][0], CORNERS[2][1]),
    (s) => cycle(s, CORNERS[7], 2),
    (s) => swap(s, EDGES[10][0], EDGES[10][1]),
    (s) => swapPieces(s, EDGES[3], EDGES[8]),
    (s) => setAt(s, { 0: s[1] === s[0] ? s[2] : s[1] }),
  ];
  for (const s of states(100, 26)) {
    for (const corrupt of corruptions) {
      const bad = corrupt(s);
      const base = codes(validateState(bad));
      const moved = relabel(applyMoves(bad, randomRotation(rng)), shuffle(rng, COLORS));
      assert.deepEqual(codes(validateState(moved)), base);
    }
  }
});

// ───────────────────────── Устойчивость ─────────────────────────

test('fuzz: random sticker shuffles never throw and give well-formed results', () => {
  const rng = mulberry32(27);
  const nonCenters = [...Array(54).keys()].filter((i) => !CENTER_SET.has(i));
  const seenCodes = new Set();
  for (let k = 0; k < 3000; k++) {
    let s;
    const mode = k % 4;
    if (mode === 0) {
      // Перемешать все не-центральные наклейки: счёт цветов верный, центры на месте.
      const colors = shuffle(rng, nonCenters.map((i) => SOLVED[i]));
      const a = [...SOLVED];
      nonCenters.forEach((i, n) => { a[i] = colors[n]; });
      s = a.join('');
    } else if (mode === 1) {
      s = Array.from({ length: 54 }, () => pick(rng, COLORS)).join('');
    } else if (mode === 2) {
      // Несколько случайных обменов наклеек на настоящем кубике.
      s = randomState(rng);
      for (let n = 0; n < 1 + Math.floor(rng() * 3); n++) {
        s = swap(s, pick(rng, nonCenters), pick(rng, nonCenters));
      }
    } else {
      s = Array.from({ length: Math.floor(rng() * 60) }, () => pick(rng, [...COLORS, '?', ' ', 'W'])).join('');
    }
    const res = validateState(s);
    assertWellFormedResult(res, s);
    for (const c of codes(res)) seenCodes.add(c);
    // Если ошибки формата/центров/счёта есть — других нет.
    const basic = codes(res).filter((c) => ['format', 'centers', 'count'].includes(c));
    if (basic.length) assert.equal(basic.length, res.errors.length);
    if (res.ok) {
      const p = identifyPieces(s);
      assert.equal(rebuild(s, p), s);
    }
    identifyPieces(s);
    colorCounts(s);
  }
  // Чистые twist/flip/parity случайно почти не получаются — их проверяют тесты выше.
  for (const c of ERROR_CODES.slice(0, 6)) assert.ok(seenCodes.has(c), 'fuzz reached ' + c);
});
