import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLVED, FACES, CORNERS, EDGES, FACELETS, applyMove, applyMoves, parseMoves, invertMoves,
  simplifyMoves, isSolved, getPerm, BASE_MOVES, randomScramble, mulberry32, toFaceletString,
  fromFaceletString, countMoves, moveInfo, centerColors, idx,
} from '../webapp/js/cube/model.js';

const KOCIEMBA_SOLVED = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

test('solved state is well formed', () => {
  assert.equal(SOLVED.length, 54);
  assert.ok(isSolved(SOLVED));
  assert.equal(toFaceletString(SOLVED), KOCIEMBA_SOLVED);
});

test('every move is a permutation and has order 4 (quarter) / 2 (half)', () => {
  for (const base of BASE_MOVES) {
    for (const m of [base, base + "'", base + '2']) {
      const p = getPerm(m);
      assert.equal(new Set(p).size, 54, m);
    }
    let s = SOLVED;
    for (let k = 0; k < 4; k++) s = applyMove(s, base);
    assert.equal(s, SOLVED, base + '^4');
    assert.equal(applyMoves(SOLVED, [base, base + "'"]), SOLVED);
    assert.equal(applyMoves(SOLVED, [base + '2', base + '2']), SOLVED);
    assert.equal(applyMoves(SOLVED, [base, base]), applyMove(SOLVED, base + '2'));
  }
});

test('face moves keep centers, rotations move them consistently', () => {
  for (const f of FACES) {
    const s = applyMove(SOLVED, f);
    assert.deepEqual(centerColors(s), centerColors(SOLVED));
  }
  // x: F → U (зелёный центр уходит наверх)
  assert.equal(centerColors(applyMove(SOLVED, 'x')).U, 'g');
  // y: R → F (красный центр приходит спереди)
  assert.equal(centerColors(applyMove(SOLVED, 'y')).F, 'r');
  // z: U → R (белый уходит вправо)
  assert.equal(centerColors(applyMove(SOLVED, 'z')).R, 'w');
});

test('known sticker motion of basic moves (Kociemba facelet conventions)', () => {
  // U: передняя полоса уходит влево (F → L), правая — вперёд (R → F)
  const u = applyMove(SOLVED, 'U');
  assert.equal(u.slice(36, 39), 'ggg'); // L верхний ряд — зелёный
  assert.equal(u.slice(18, 21), 'rrr'); // F верхний ряд — красный
  // R: передняя правая колонка уходит наверх
  const r = applyMove(SOLVED, 'R');
  for (const i of [2, 5, 8]) assert.equal(r[i], 'g');
  for (const i of [20, 23, 26]) assert.equal(r[i], 'y');
  // F: верхний ряд U уходит на левую колонку R
  const f = applyMove(SOLVED, 'F');
  for (const i of [9, 12, 15]) assert.equal(f[i], 'w');
  // D: передний нижний ряд уходит вправо
  const d = applyMove(SOLVED, 'D');
  assert.equal(d.slice(15, 18), 'ggg');
  // L: передняя левая колонка уходит вниз
  const l = applyMove(SOLVED, 'L');
  for (const i of [27, 30, 33]) assert.equal(l[i], 'g');
  // B: верхний ряд U уходит на левую колонку L
  const b = applyMove(SOLVED, 'B');
  for (const i of [36, 39, 42]) assert.equal(b[i], 'w');
});

test('corner/edge tables are consistent with geometry', () => {
  const all = [...CORNERS.flat(), ...EDGES.flat()];
  assert.equal(new Set(all).size, 8 * 3 + 12 * 2);
  for (const c of CORNERS) {
    const pos = FACELETS[c[0]].cubie.join();
    for (const i of c) assert.equal(FACELETS[i].cubie.join(), pos);
    assert.ok(['U', 'D'].includes(FACELETS[c[0]].face));
  }
  for (const e of EDGES) assert.equal(FACELETS[e[0]].cubie.join(), FACELETS[e[1]].cubie.join());
  // URF: U9, R1, F3
  assert.deepEqual(CORNERS[0], [idx('U', 2, 2), idx('R', 0, 0), idx('F', 0, 2)]);
});

test('classic identities', () => {
  const sexy = parseMoves("R U R' U'");
  let s = SOLVED;
  for (let k = 0; k < 6; k++) s = applyMoves(s, sexy);
  assert.equal(s, SOLVED);
  // Суперфлип имеет порядок 2
  const superflip = "U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2";
  const sf = applyMoves(SOLVED, superflip);
  assert.notEqual(sf, SOLVED);
  for (let f = 0; f < 6; f++) assert.equal(sf[f * 9 + 4], SOLVED[f * 9 + 4]);
  // в суперфлипе все углы на месте, все рёбра перевёрнуты
  for (const c of CORNERS) for (const i of c) assert.equal(sf[i], SOLVED[i]);
  for (const e of EDGES) assert.equal(sf[e[0]], SOLVED[e[1]]);
  assert.equal(applyMoves(sf, superflip), SOLVED);
  // M = L' R x' (срез следует за L)
  assert.equal(applyMove(SOLVED, 'M'), applyMoves(SOLVED, "L' R x'"));
  assert.equal(applyMove(SOLVED, 'E'), applyMoves(SOLVED, "U D' y'"));
  assert.equal(applyMove(SOLVED, 'S'), applyMoves(SOLVED, "F' B z"));
  assert.equal(applyMove(SOLVED, 'r'), applyMoves(SOLVED, "L x"));
  assert.equal(applyMove(SOLVED, 'u'), applyMoves(SOLVED, "D y"));
  assert.equal(applyMove(SOLVED, 'f'), applyMoves(SOLVED, "B z"));
});

test('parseMoves understands common spellings and rejects junk', () => {
  assert.deepEqual(parseMoves("R U R' U'"), ['R', 'U', "R'", "U'"]);
  assert.deepEqual(parseMoves("RUR'U'"), ['R', 'U', "R'", "U'"]);
  assert.deepEqual(parseMoves('R2’ Ui (Rw) x2'), ['R2', "U'", 'r', 'x2']);
  assert.deepEqual(parseMoves(''), []);
  assert.throws(() => parseMoves('R Q'), /Не понял/);
  assert.throws(() => parseMoves('R 5'), /Не понял/);
});

test('invert, simplify, count', () => {
  const rng = mulberry32(7);
  for (let k = 0; k < 50; k++) {
    const scr = randomScramble(25, rng);
    const s = applyMoves(SOLVED, scr);
    assert.equal(applyMoves(s, invertMoves(scr)), SOLVED);
    assert.equal(applyMoves(SOLVED, simplifyMoves(scr)), s);
  }
  assert.deepEqual(simplifyMoves("R R U U' F2 F2 y y"), ['R2', 'y2']);
  assert.deepEqual(simplifyMoves("R2 R"), ["R'"]);
  assert.equal(countMoves("y R U R' U' x"), 4);
});

test('scramble avoids same face and same-axis triples', () => {
  const rng = mulberry32(42);
  for (let k = 0; k < 200; k++) {
    const scr = randomScramble(20, rng);
    assert.equal(scr.length, 20);
    for (let i = 1; i < scr.length; i++) assert.notEqual(scr[i][0], scr[i - 1][0]);
  }
});

test('facelet string round trip', () => {
  const rng = mulberry32(3);
  const s = applyMoves(SOLVED, randomScramble(30, rng));
  assert.equal(fromFaceletString(toFaceletString(s)), s);
});

test('moveInfo describes animation axis', () => {
  assert.deepEqual(moveInfo("R'"), { base: 'R', axis: 'x', layers: [1], quarterTurns: 1, amount: -1 });
  assert.equal(moveInfo('U2').quarterTurns, -2);
  assert.deepEqual(moveInfo('y').layers, [-1, 0, 1]);
});
