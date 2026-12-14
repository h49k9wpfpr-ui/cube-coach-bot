// Дополнительные (состязательные) тесты решателя «как учат новичков».
// Офлайн и детерминированно: переборы по деталям, проверка утверждений в текстах на
// модели, странные входы, сверка с проверкой ввода (validate.js), тренировка этапов.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGES, solveBeginner, solveStage, stageDone, currentStage, practiceState,
} from '../webapp/js/cube/solver-beginner.js';
import {
  SOLVED, CENTERS, CORNERS, EDGES, applyMove, applyMoves, parseMoves, simplifyMoves, isSolved,
  isRotation, countMoves, mulberry32, randomScramble,
} from '../webapp/js/cube/model.js';
import { ALGORITHM_BY_ID } from '../webapp/js/content/algorithms.js';
import { validateState } from '../webapp/js/cube/validate.js';

const STAGE_IDS = STAGES.map((s) => s.id);
// SOLVER_FULL=1 node --test tests/solver-beginner.extra.test.js — полные переборы (около минуты).
const FULL = process.env.SOLVER_FULL === '1';
const every = (n) => (FULL ? 1 : n);
const HELD = applyMoves(SOLVED, 'z2'); // собранный кубик жёлтым вверх, зелёным к себе
const CORNER_COLS = CORNERS.map((c) => c.map((i) => HELD[i]));
const EDGE_COLS = EDGES.map((e) => e.map((i) => HELD[i]));
const centreOf = (i) => Math.floor(i / 9) * 9 + 4;
const BAD_TEXT = /undefined|null|NaN|\$\{|\[object/;

function parity(perm) {
  let p = 0;
  for (let i = 0; i < perm.length; i++) for (let j = i + 1; j < perm.length; j++) if (perm[i] > perm[j]) p ^= 1;
  return p;
}

/** Кубик по деталям (жёлтым вверх): cp/co — углы и их поворот, ep/eo — рёбра и переворот. */
function build(cp, co, ep, eo) {
  const a = [...HELD];
  for (let k = 0; k < 8; k++) for (let j = 0; j < 3; j++) a[CORNERS[k][(j + co[k]) % 3]] = CORNER_COLS[cp[k]][j];
  for (let k = 0; k < 12; k++) for (let j = 0; j < 2; j++) a[EDGES[k][(j + eo[k]) % 2]] = EDGE_COLS[ep[k]][j];
  return a.join('');
}

function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  return arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p]));
}

/** Все состояния последнего слоя (62208): первые два слоя собраны, жёлтый сверху. */
function* lastLayerStates() {
  const p4 = permutations([0, 1, 2, 3]);
  for (const cpt of p4) {
    for (let tw = 0; tw < 27; tw++) {
      const t = [tw % 3, Math.floor(tw / 3) % 3, Math.floor(tw / 9) % 3];
      const co = [...t, (6 - t[0] - t[1] - t[2]) % 3, 0, 0, 0, 0];
      for (const ept of p4) {
        if (parity(ept) !== parity(cpt)) continue;
        for (let fl = 0; fl < 8; fl++) {
          const f = [fl & 1, (fl >> 1) & 1, (fl >> 2) & 1];
          const eo = [...f, (f[0] + f[1] + f[2]) % 2, 0, 0, 0, 0, 0, 0, 0, 0];
          yield build([...cpt, 4, 5, 6, 7], co, [...ept, 4, 5, 6, 7, 8, 9, 10, 11], eo);
        }
      }
    }
  }
}

/** Белые рёбра (детали 4…7) в любых местах и с любым переворотом; остальное — как получится. */
function* whiteEdgeStates(step = 1) {
  let n = 0;
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) for (let c = 0; c < 12; c++) for (let d = 0; d < 12; d++) {
    if (new Set([a, b, c, d]).size < 4) continue;
    const ep = new Array(12).fill(-1);
    ep[a] = 4; ep[b] = 5; ep[c] = 6; ep[d] = 7;
    const rest = [0, 1, 2, 3, 8, 9, 10, 11];
    let r = 0;
    for (let k = 0; k < 12; k++) if (ep[k] < 0) ep[k] = rest[r++];
    const cp = parity(ep) ? [1, 0, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (let fl = 0; fl < 16; fl++) {
      if (n++ % step) continue;
      const eo = new Array(12).fill(0);
      [a, b, c, d].forEach((s, i) => { eo[s] = (fl >> i) & 1; });
      if (eo.reduce((x, y) => x + y, 0) % 2) eo[ep.findIndex((p) => p < 4 || p >= 8)] ^= 1;
      yield build(cp, new Array(8).fill(0), ep, eo);
    }
  }
}

/** Крест собран, белые углы (детали 4…7) в любых местах и с любым поворотом. */
function* whiteCornerStates(step = 1) {
  let n = 0;
  for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) for (let c = 0; c < 8; c++) for (let d = 0; d < 8; d++) {
    if (new Set([a, b, c, d]).size < 4) continue;
    const cp = new Array(8).fill(-1);
    cp[a] = 4; cp[b] = 5; cp[c] = 6; cp[d] = 7;
    let r = 0;
    for (let k = 0; k < 8; k++) if (cp[k] < 0) cp[k] = r++;
    const ep = [...Array(12).keys()];
    if (parity(cp)) [ep[0], ep[1]] = [ep[1], ep[0]];
    for (let tw = 0; tw < 81; tw++) {
      if (n++ % step) continue;
      const co = new Array(8).fill(0);
      [a, b, c, d].forEach((s, i) => { co[s] = Math.floor(tw / 3 ** i) % 3; });
      const sum = co.reduce((x, y) => x + y, 0) % 3;
      if (sum) { const k = cp.findIndex((p) => p < 4); co[k] = (co[k] + 3 - sum) % 3; }
      yield build(cp, co, ep, new Array(12).fill(0));
    }
  }
}

/** Первый слой собран, средние рёбра (детали 8…11) — в любом из 8 мест (верх + средний слой). */
function* middleEdgeStates() {
  const SL = [0, 1, 2, 3, 8, 9, 10, 11];
  for (const a of SL) for (const b of SL) for (const c of SL) for (const d of SL) {
    if (new Set([a, b, c, d]).size < 4) continue;
    const ep = [...Array(12).keys()].map((k) => (SL.includes(k) ? -1 : k));
    ep[a] = 8; ep[b] = 9; ep[c] = 10; ep[d] = 11;
    let r = 0;
    for (let k = 0; k < 12; k++) if (ep[k] < 0) ep[k] = r++;
    const cp = parity(ep) ? [1, 0, 2, 3, 4, 5, 6, 7] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (let fl = 0; fl < 16; fl++) {
      const eo = new Array(12).fill(0);
      [a, b, c, d].forEach((s, i) => { eo[s] = (fl >> i) & 1; });
      if (eo.reduce((x, y) => x + y, 0) % 2) eo[ep.findIndex((p) => p < 4)] ^= 1;
      yield build(cp, new Array(8).fill(0), ep, eo);
    }
  }
}

const leadRotations = (moves) => {
  let k = 0;
  while (k < moves.length && isRotation(moves[k])) k++;
  return k;
};

/**
 * Проверка цепочки шагов и того, что каждый шаг делает именно то, что обещает текст.
 * first — первый цвет, stages — какие этапы разрешены.
 */
function checkSteps(input, steps, { first = 'w' } = {}) {
  let cur = input;
  for (const [n, st] of steps.entries()) {
    const where = `шаг ${n} (${st.stage}: ${st.title}) для ${input}`;
    assert.equal(st.before, cur, where + ': before');
    assert.ok(st.moves.length > 0, where + ': пустой шаг');
    assert.equal(st.after, applyMoves(st.before, st.moves), where + ': after');
    const lead = leadRotations(st.moves);
    assert.ok(st.moves.slice(lead).every((m) => 'URFDLB'.includes(m[0])), where + ': повороты кубика только в начале');
    let held = st.before;
    for (const m of st.moves.slice(0, lead)) held = applyMove(held, m);
    assert.deepEqual(st.hold, { U: held[CENTERS.U], F: held[CENTERS.F] }, where + ': hold');
    // части: подряд, без пустых, внутри части нет двух ходов одной грани подряд
    let pos = 0;
    for (const p of st.parts) {
      assert.equal(p.from, pos, where + ': части подряд');
      assert.ok(p.to > p.from, where + ': пустая часть');
      const part = st.moves.slice(p.from, p.to);
      assert.deepEqual(simplifyMoves(part), part, where + ': лишние ходы внутри части ' + p.label);
      pos = p.to;
    }
    assert.equal(pos, st.moves.length, where + ': части покрывают ходы');
    for (const key of ['title', 'goal', 'explain']) assert.ok(!BAD_TEXT.test(st[key]), where + ': ' + key + ' = ' + st[key]);
    assert.ok(st.explain.split(/(?<=[.!])\s+/).length <= 3, where + ': explain длиннее трёх предложений: ' + st.explain);
    // у шагов с деталью фокус — эта деталь до и после
    const { focus } = st;
    const pieceStep = ['daisy', 'cross', 'corners', 'middle', 'yellowCornersPos'].includes(st.stage)
      || (st.stage === 'yellowCornersOrient' && st.alg);
    if (pieceStep) {
      for (const [list, s] of [[focus.before, st.before], [focus.after, st.after]]) {
        assert.equal(list.length, focus.colors.length, where + ': фокус');
        list.forEach((i, k) => assert.equal(s[i], focus.colors[k], where + ': цвет фокуса'));
      }
    }
    const parts = Object.fromEntries(st.parts.map((p) => [p.label, st.moves.slice(p.from, p.to)]));
    const afterPart = (label) => {
      const p = st.parts.find((x) => x.label === label);
      return applyMoves(st.before, st.moves.slice(0, p ? p.to : lead));
    };
    if (st.stage === 'daisy') {
      // деталь стала лепестком; в объяснении названы все ходы, кроме U, по порядку
      assert.equal(focus.colors[0], first);
      assert.ok([1, 3, 5, 7].includes(focus.after[0]), where + ': ребро не лепесток');
      const named = [...st.explain.matchAll(/\(([RFDLB][2']?)\)/g)].map((m) => m[1]);
      assert.deepEqual(named, st.moves.filter((m) => m[0] !== 'U'), where + ': ходы в объяснении: ' + st.explain);
      if (st.moves.some((m) => m[0] === 'U')) assert.match(st.explain, /Поворот(ы)? верха/, where);
    }
    if (st.stage === 'cross') {
      const [w, side] = focus.colors;
      assert.equal(w, first);
      const top = afterPart('Совместите с центром');
      const face = st.moves[st.moves.length - 1][0];
      assert.equal(top[CENTERS[face]], side, where + ': лепесток не над своим центром');
      assert.ok(focus.after.every((i) => st.after[i] === st.after[centreOf(i)]), where + ': ребро креста не на месте');
    }
    if (st.stage === 'corners' && st.title.startsWith('Угол')) {
      const slot = [held[CENTERS.D], held[CENTERS.F], held[CENTERS.R]].sort().join('');
      assert.equal(slot, [...focus.colors].sort().join(''), where + ': место угла не справа спереди внизу');
      const s = afterPart('Подведите угол');
      assert.equal([8, 9, 20].map((i) => s[i]).sort().join(''), slot, where + ': угол не над своим местом');
      if (st.explain.includes('оно уже справа спереди')) assert.equal(lead, 0, where);
      if (st.explain.includes('Угол уже стоит прямо над ним')) assert.equal(parts['Подведите угол'], undefined, where);
      assert.equal(st.explain.match(/здесь (\d)/)[1], String(st.alg.times), where + ': число пиф-пафов в тексте');
      assert.deepEqual([...focus.after].sort((a, b) => a - b), [15, 26, 29], where + ': угол не встал справа спереди внизу');
      assert.ok(focus.after.every((i) => st.after[i] === st.after[centreOf(i)]), where + ': угол не на месте');
    }
    if (st.stage === 'corners' && st.title === 'Достаём угол') {
      const inSlot = [29, 26, 15].map((i) => held[i]).sort().join('');
      assert.equal(inSlot, [...focus.colors].sort().join(''), where + ': угол не справа спереди внизу');
      assert.ok(focus.after.every((i) => [0, 1, 2, 3].some((k) => CORNERS[k].includes(i))), where + ': угол не поднялся');
    }
    if (st.stage === 'middle' && st.title.startsWith('Ребро')) {
      const [side, top] = focus.colors;
      assert.equal(held[CENTERS.F], side, where + ': держим не тем центром к себе');
      const s = afterPart('Подведите ребро');
      assert.deepEqual([s[19], s[7]], [side, top], where + ': ребро не спереди буквой «Т»');
      const right = st.alg.id === 'middle-right';
      assert.equal(s[right ? CENTERS.R : CENTERS.L], top, where + ': не тот боковой центр');
      assert.ok(focus.after.every((i) => st.after[i] === st.after[centreOf(i)]), where + ': ребро не встало');
    }
    if (st.stage === 'middle' && st.title === 'Достаём ребро') {
      assert.equal([23, 12].map((i) => held[i]).sort().join(''), [...focus.colors].sort().join(''), where);
      assert.ok(focus.after.some((i) => Math.floor(i / 9) === 0), where + ': ребро не поднялось наверх');
    }
    if (st.stage === 'yellowCross') {
      const up = (s) => [1, 3, 5, 7].filter((i) => s[i] === s[CENTERS.U]);
      const s = afterPart('Поверните верх');
      const before = up(s).join(',');
      if (st.title.endsWith('точка')) assert.equal(before, '', where);
      if (st.title.endsWith('уголок')) assert.equal(before, '1,3', where + ': уголок не слева сзади');
      if (st.title.endsWith('палочка')) assert.equal(before, '3,5', where + ': палочка не горизонтально');
      assert.equal(up(st.after).length, before === '' ? 2 : before === '1,3' ? 2 : 4, where);
    }
    if (st.stage === 'yellowEdges' && st.title === 'Меняем два ребра местами') {
      const s = afterPart('Совместите два ребра');
      assert.ok(s[46] === s[CENTERS.B] && s[10] === s[CENTERS.R], where + ': пара не сзади и справа');
      assert.ok([1, 3, 5, 7].every((i) => st.after[i] === st.after[CENTERS.U]));
    }
    if (st.stage === 'yellowCornersPos') {
      const kept = [8, 9, 20].map((i) => held[i]).sort().join('');
      const home = CORNERS[0].map((i) => held[centreOf(i)]).sort().join('');
      if (/уже на своём месте|Держите кубик так же/.test(st.explain)) assert.equal(kept, home, where + ': угол справа спереди не на месте');
      if (st.explain.includes('Держите кубик так же')) assert.equal(lead, 0, where);
    }
    if (st.stage === 'yellowCornersOrient' && st.alg) {
      const setupPart = st.parts.length > 1 ? st.parts[0] : null;
      const s = applyMoves(st.before, setupPart ? st.moves.slice(0, setupPart.to) : []);
      assert.notEqual(s[8], s[CENTERS.U], where + ': угол уже развёрнут');
      assert.equal(st.after[8], st.after[CENTERS.U], where + ': угол не развернулся');
      assert.equal(focus.after[0], 8, where);
      if (n > 0 && steps[n - 1].stage === 'yellowCornersOrient') {
        assert.ok(setupPart && st.moves.slice(0, setupPart.to).every((m) => m[0] === 'U'), where + ': между углами — только U');
      }
      assert.ok(st.explain.includes('Низ временно разберётся — это нормально.'), where);
    }
    cur = st.after;
  }
  return cur;
}

// ---------------------------------------------------------------------------

test('последний слой: каждое третье из 62208 положений (все — с SOLVER_FULL=1), тексты верны', () => {
  let n = 0;
  let k = 0;
  let maxMoves = 0;
  for (const s of lastLayerStates()) {
    if (k++ % every(3)) continue;
    const res = solveBeginner(s);
    assert.equal(res.ok, true, s + ': ' + res.error);
    // полная проверка текстов — на каждом пятом, цепочка и итог — на всех
    if (n % every(5) === 0) assert.ok(isSolved(checkSteps(s, res.steps)), s);
    else assert.ok(isSolved(res.steps.length ? res.steps[res.steps.length - 1].after : s), s);
    assert.ok(res.steps.every((st) => st.stage === 'yellowCross' || st.stage.startsWith('yellow')), s);
    maxMoves = Math.max(maxMoves, res.moveCount);
    n++;
  }
  assert.equal(n, FULL ? 62208 : 20736);
  assert.ok(maxMoves <= 110, 'последний слой: ходов ' + maxMoves);
});

test('ромашка и крест: белые рёбра в любых местах (перебор с шагом)', () => {
  let n = 0;
  for (const s of whiteEdgeStates(every(13))) {
    const daisy = solveStage(s, 'daisy');
    const mid = checkSteps(s, daisy);
    assert.ok(stageDone(mid, 'daisy'), s);
    assert.ok(daisy.every((st) => st.stage === 'daisy' && st.moves.length <= 7), s);
    const cross = solveStage(mid, 'cross');
    const end = checkSteps(mid, cross);
    assert.ok(stageDone(end, 'cross'), s);
    assert.ok(STAGE_IDS.indexOf(currentStage(end)) > STAGE_IDS.indexOf('cross') || currentStage(end) === 'done');
    n++;
  }
  assert.ok(n > 14000);
});

test('белые углы при готовом кресте: любые места и повороты (перебор с шагом)', () => {
  let n = 0;
  for (const s of whiteCornerStates(every(23))) {
    const steps = solveStage(s, 'corners');
    let solvedBefore = [4, 5, 6, 7].filter((k) => CORNERS[k].every((i) => s[i] === s[centreOf(i)])).length;
    for (const st of steps) {
      assert.ok(stageDone(st.after, 'cross'), 'крест сломан: ' + s);
      const now = [4, 5, 6, 7].filter((k) => CORNERS[k].every((i) => st.after[i] === st.after[centreOf(i)])).length;
      assert.ok(now >= solvedBefore, 'собранный угол сломан: ' + s);
      solvedBefore = now;
    }
    assert.ok(stageDone(checkSteps(s, steps), 'corners'), s);
    n++;
  }
  assert.ok(n > 5900);
});

test('второй слой: средние рёбра — каждое второе из 26880 положений', () => {
  let n = 0;
  let k = 0;
  for (const s of middleEdgeStates()) {
    if (k++ % every(2)) continue;
    const steps = solveStage(s, 'middle');
    for (const st of steps) assert.ok(stageDone(st.after, 'corners'), 'первый слой сломан: ' + s);
    const end = n % every(3) === 0 ? checkSteps(s, steps) : (steps.length ? steps[steps.length - 1].after : s);
    assert.ok(stageDone(end, 'middle'), s);
    n++;
  }
  assert.equal(n, FULL ? 26880 : 13440);
});

test('жёлтые рёбра и углы: число алгоритмов минимально (поиск в ширину по макросам)', () => {
  const edgesAlg = parseMoves(ALGORITHM_BY_ID['yellow-edges'].moves);
  const posAlg = parseMoves(ALGORITHM_BY_ID['yellow-corners-pos'].moves);
  const edgesDone = (s) => [1, 3, 5, 7].every((i) => EDGES.find((e) => e.includes(i)).every((j) => s[j] === s[centreOf(j)]));
  const cornersHome = (s) => [0, 1, 2, 3].every((k) => CORNERS[k].map((i) => s[i]).sort().join('') === CORNERS[k].map((i) => s[centreOf(i)]).sort().join(''));
  /** 0-1 BFS: алгоритм стоит 1, повороты верха и кубика — 0. */
  const minAlgs = (s0, alg, free, done) => {
    const dist = new Map([[s0, 0]]);
    const dq = [[s0, 0]];
    while (dq.length) {
      const [s, d] = dq.shift();
      if (d > dist.get(s)) continue;
      if (done(s)) return d;
      for (const m of [...free.map((x) => [x]), alg]) {
        const t = applyMoves(s, m);
        const c = m === alg ? 1 : 0;
        if (!dist.has(t) || dist.get(t) > d + c) {
          dist.set(t, d + c);
          if (c) dq.push([t, d + c]); else dq.unshift([t, d + c]);
        }
      }
    }
    return -1;
  };
  for (const ept of permutations([0, 1, 2, 3])) {
    const cpt = parity(ept) ? [1, 0, 2, 3] : [0, 1, 2, 3];
    const s = build([...cpt, 4, 5, 6, 7], new Array(8).fill(0), [...ept, 4, 5, 6, 7, 8, 9, 10, 11], new Array(12).fill(0));
    const used = solveStage(s, 'yellowEdges').filter((st) => st.alg).length;
    assert.equal(used, minAlgs(s, edgesAlg, ['U', "U'", 'U2', 'y', "y'", 'y2'], edgesDone), 'рёбра ' + ept);
  }
  for (const cpt of permutations([0, 1, 2, 3])) {
    if (parity(cpt)) continue;
    for (let tw = 0; tw < 27; tw += 13) {
      const t = [tw % 3, Math.floor(tw / 3) % 3, Math.floor(tw / 9) % 3];
      const s = build([...cpt, 4, 5, 6, 7], [...t, (6 - t[0] - t[1] - t[2]) % 3, 0, 0, 0, 0], [...Array(12).keys()], new Array(12).fill(0));
      const used = solveStage(s, 'yellowCornersPos').length;
      assert.equal(used, minAlgs(s, posAlg, ['y', "y'", 'y2'], cornersHome), 'углы ' + cpt);
    }
  }
});

test('скрамблы со средними слоями, двойными слоями и поворотами кубика', () => {
  const rng = mulberry32(2718);
  const pool = ['U', 'R', 'F', 'D', 'L', 'B', 'M', 'E', 'S', 'u', 'r', 'f', 'd', 'l', 'b', 'x', 'y', 'z'];
  for (let n = 0; n < 400; n++) {
    const moves = Array.from({ length: 25 }, () => pool[Math.floor(rng() * pool.length)] + ['', "'", '2'][Math.floor(rng() * 3)]);
    const s = applyMoves(SOLVED, moves);
    const res = solveBeginner(s);
    assert.equal(res.ok, true, moves.join(' ') + ': ' + res.error);
    assert.ok(isSolved(checkSteps(s, res.steps)), moves.join(' '));
  }
});

test('любая раскраска шести цветов (белый не обязательно напротив жёлтого)', () => {
  const rng = mulberry32(31337);
  const all = permutations(['w', 'y', 'r', 'o', 'g', 'b']);
  for (let n = 0; n < 240; n++) {
    const p = all[Math.floor(rng() * all.length)];
    const map = Object.fromEntries(['w', 'y', 'r', 'o', 'g', 'b'].map((c, i) => [c, p[i]]));
    const s = [...applyMoves(SOLVED, randomScramble(25, rng))].map((c) => map[c]).join('');
    const res = solveBeginner(s);
    assert.equal(res.ok, true, s + ': ' + res.error);
    assert.ok(isSolved(checkSteps(s, res.steps)), s);
    const last = s[CENTERS[{ U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' }[['U', 'R', 'F', 'D', 'L', 'B'].find((f) => s[CENTERS[f]] === 'w')]]];
    for (const st of res.steps) if (st.stage !== 'orient') assert.equal(st.hold.U, last);
  }
});

test('решатель и проверка ввода (validate.js) согласны, исключений нет', () => {
  const rng = mulberry32(4242);
  const ri = (n) => Math.floor(rng() * n);
  const mutations = [
    (a) => { const i = ri(54); const j = ri(54); [a[i], a[j]] = [a[j], a[i]]; },
    (a) => { const c = CORNERS[ri(8)]; [a[c[0]], a[c[1]], a[c[2]]] = [a[c[1]], a[c[2]], a[c[0]]]; },
    (a) => { const e = EDGES[ri(12)]; [a[e[0]], a[e[1]]] = [a[e[1]], a[e[0]]]; },
    (a) => {
      const e = EDGES[ri(12)]; const f = EDGES[ri(12)];
      [a[e[0]], a[f[0]]] = [a[f[0]], a[e[0]]]; [a[e[1]], a[f[1]]] = [a[f[1]], a[e[1]]];
    },
    (a) => { a[ri(54)] = 'wyrogb'[ri(6)]; },
  ];
  let ok = 0;
  for (let n = 0; n < 3000; n++) {
    const a = [...applyMoves(SOLVED, randomScramble(20, rng))];
    const k = 1 + ri(2);
    for (let i = 0; i < k; i++) mutations[ri(mutations.length)](a);
    const s = a.join('');
    const res = solveBeginner(s);
    assert.equal(res.ok, validateState(s).ok, s + ': ' + res.error);
    if (res.ok) { ok++; assert.ok(isSolved(res.steps.length ? res.steps[res.steps.length - 1].after : s)); }
    if (!res.ok) {
      assert.ok(typeof res.error === 'string' && res.error.length > 10);
      assert.throws(() => solveStage(s, 'daisy'));
    }
    for (const id of STAGE_IDS) assert.equal(typeof stageDone(s, id), 'boolean');
    assert.ok([...STAGE_IDS.slice(1), 'done'].includes(currentStage(s)));
  }
  assert.ok(ok > 100, 'есть и верные кубики');
});

test('странные входы и настройки: понятный ответ, без падений', () => {
  for (const bad of [null, undefined, 42, {}, [], ['w'], SOLVED.toUpperCase(), SOLVED + ' ', ' '.repeat(54)]) {
    const res = solveBeginner(bad);
    assert.equal(res.ok, false);
    assert.deepEqual(res.steps, []);
    assert.equal(res.moveCount, 0);
    assert.equal(stageDone(bad, 'daisy'), false);
    assert.equal(currentStage(bad), 'daisy');
    assert.throws(() => solveStage(bad, 'daisy'), /54 наклейки/);
  }
  const s = applyMoves(SOLVED, "R U F'");
  for (const opts of [null, undefined, {}, 'w', 5]) {
    assert.equal(solveBeginner(s, opts).ok, true);
    assert.equal(stageDone(SOLVED, 'cross', opts), true);
    assert.equal(currentStage(SOLVED, opts), 'done');
    assert.ok(Array.isArray(solveStage(s, 'daisy', opts)));
  }
  for (const firstColor of ['x', 'W', '', null]) {
    const res = solveBeginner(s, { firstColor });
    assert.equal(res.ok, false);
    assert.match(res.error, /центра/);
    assert.equal(stageDone(s, 'daisy', { firstColor }), false);
  }
  // неизвестный этап — всегда исключение, независимо от кубика
  for (const id of ['nope', 'toString', '__proto__', '', undefined]) {
    assert.throws(() => stageDone(SOLVED, id), /Неизвестный этап/);
    assert.throws(() => stageDone('плохой', id), /Неизвестный этап/);
    assert.throws(() => solveStage(SOLVED, id), /Неизвестный этап/);
    assert.throws(() => practiceState(id, mulberry32(1)), /Неизвестный этап/);
  }
});

test('solveStage по этапам подряд даёт то же, что полное решение; ошибки этапов понятны', () => {
  const rng = mulberry32(606);
  const ORIENT = ['', 'x', "x'", 'z', "z'", 'x2', 'y', 'z2 y'];
  for (let n = 0; n < 80; n++) {
    const s = applyMoves(applyMoves(SOLVED, randomScramble(25, rng)), ORIENT[n % ORIENT.length]);
    const full = solveBeginner(s).steps;
    let cur = s;
    const got = [];
    for (const id of STAGE_IDS.slice(1)) {
      const steps = solveStage(cur, id);
      // orient — только первым и только если кубик держат не жёлтым вверх
      steps.forEach((st, i) => assert.ok(st.stage === id || (st.stage === 'orient' && i === 0 && got.length === 0)));
      got.push(...steps);
      if (steps.length) cur = steps[steps.length - 1].after;
      assert.equal(stageDone(cur, id), true);
      const next = currentStage(cur);
      assert.ok(next === 'done' || STAGE_IDS.indexOf(next) > STAGE_IDS.indexOf(id), id + ' → ' + next);
    }
    assert.deepEqual(got, full);
  }
  // этап через один — ошибка с названием первого невыполненного этапа
  const scrambled = applyMoves(HELD, "R U F' L2 D B'");
  assert.throws(() => solveStage(scrambled, 'middle'), /Сначала выполните этап «Ромашка»/);
  const daisyDone = solveStage(scrambled, 'daisy').at(-1).after;
  assert.throws(() => solveStage(daisyDone, 'corners'), /Сначала выполните этап «Белый крест»/);
  assert.deepEqual(solveStage(daisyDone, 'daisy'), []);
});

test('practiceState: много задач на каждый этап, подсказка решателя работает', () => {
  for (const id of STAGE_IDS) {
    for (let seed = 100; seed < 125; seed++) {
      const { state, scramble, setup } = practiceState(id, mulberry32(seed));
      assert.equal(scramble.length, 25);
      assert.equal(applyMoves(SOLVED, setup), state);
      assert.ok(setup.every((m, i) => !isRotation(m) || setup.slice(i).every(isRotation)), 'повороты кубика — в конце setup');
      if (id === 'orient') {
        assert.equal(stageDone(state, 'orient'), false);
        continue;
      }
      assert.equal(state[CENTERS.U], 'y');
      assert.equal(currentStage(state), id);
      // «Подсказка» на экране тренировки: шаги этапа без лишнего orient
      const steps = solveStage(state, id);
      assert.ok(steps.length > 0 && steps.every((st) => st.stage === id));
      assert.equal(stageDone(steps.at(-1).after, id), true);
    }
  }
  // по умолчанию — Math.random
  const { state } = practiceState('middle');
  assert.equal(currentStage(state), 'middle');
});

test('собранный кубик и почти собранные: без лишних шагов', () => {
  for (const rot of ['', 'z2', 'x', 'y', "z'"]) {
    const s = applyMoves(SOLVED, rot);
    assert.deepEqual(solveBeginner(s), { ok: true, steps: [], moveCount: 0 });
    for (const id of STAGE_IDS.slice(1)) assert.deepEqual(solveStage(s, id), []);
  }
  // один поворот верха: только «Совместите верх» (жёлтые рёбра) — без лишних этапов
  for (const m of ['U', "U'", 'U2']) {
    const s = applyMoves(HELD, m);
    const res = solveBeginner(s);
    assert.deepEqual(res.steps.map((st) => st.title), ['Совместите верх']);
    assert.equal(res.moveCount, 1);
    assert.deepEqual(res.steps[0].moves, [m === 'U' ? "U'" : m === "U'" ? 'U' : 'U2']);
  }
  // один ход низом (собранный кубик жёлтым вверх): метод честно проходит все этапы
  for (const m of ['D', "D'", 'D2']) {
    const res = solveBeginner(applyMoves(HELD, m));
    assert.equal(res.ok, true);
    assert.ok(isSolved(checkSteps(applyMoves(HELD, m), res.steps)), m);
  }
});

test('скорость: худшие случаи переборов укладываются в 300 мс', () => {
  let max = 0;
  const rng = mulberry32(9);
  for (let n = 0; n < 300; n++) {
    const s = applyMoves(SOLVED, randomScramble(40, rng));
    const t = performance.now();
    solveBeginner(s);
    max = Math.max(max, performance.now() - t);
  }
  assert.ok(max < 300, 'максимум ' + max.toFixed(1) + ' мс');
});

test('доля шагов каждого вида и длина решения из случайных кубиков разумны', () => {
  const rng = mulberry32(123);
  let total = 0;
  let maxTotal = 0;
  for (let n = 0; n < 500; n++) {
    const res = solveBeginner(applyMoves(SOLVED, randomScramble(25, rng)));
    total += res.moveCount;
    maxTotal = Math.max(maxTotal, res.moveCount);
    assert.equal(res.moveCount, res.steps.reduce((k, st) => k + countMoves(st.moves), 0));
  }
  const avg = total / 500;
  assert.ok(avg > 90 && avg < 170, 'среднее ' + avg);
  assert.ok(maxTotal < 260, 'максимум ' + maxTotal);
});
