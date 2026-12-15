// Офлайн-тесты короткого решателя (двухфазный алгоритм Коцембы) и его клиента.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initFast, isFastReady, solveFast, fastSolverStats, FAST_MOVES, FAST_MAX_LENGTH, FAST_INPUT_ERROR,
  _internals as X,
} from '../webapp/js/cube/solver-fast.js';
import {
  SOLVED, CORNERS, EDGES, ALL_FACE_TURNS, applyMove, applyMoves, isSolved, mulberry32, randomState,
  randomScramble, toFaceletString, invertMoves,
} from '../webapp/js/cube/model.js';

const PREFIX = 'Кубик введён с ошибкой';
const ROTATIONS = ['x', "x'", 'x2', 'y', "y'", 'y2', 'z', "z'", 'z2', 'x y', 'x z', "y' z2", 'x2 y', "z x'"];

function maxOf(xs) {
  let m = -Infinity;
  for (const v of xs) if (v > m) m = v;
  return m;
}

function mean(xs) {
  return xs.reduce((s, v) => s + v, 0) / xs.length;
}

/** Решение собирает кубик и записано только поворотами граней без повторов одной грани. */
function assertGoodSolution(state, moves, label) {
  assert.ok(Array.isArray(moves), label);
  for (const m of moves) assert.ok(ALL_FACE_TURNS.includes(m), `${label}: странный ход ${m}`);
  for (let i = 1; i < moves.length; i++) {
    assert.notEqual(moves[i][0], moves[i - 1][0], `${label}: два хода одной грани подряд`);
  }
  assert.ok(moves.length <= FAST_MAX_LENGTH, `${label}: ${moves.length} ходов`);
  assert.ok(isSolved(applyMoves(state, moves)), `${label}: решение не собирает кубик`);
}

function swap(state, i, j) {
  const a = state.split('');
  [a[i], a[j]] = [a[j], a[i]];
  return a.join('');
}

function cycle(state, idxs) {
  // наклейки idxs[k] получают цвет idxs[k+1] (поворот детали на месте)
  const a = state.split('');
  const first = a[idxs[0]];
  for (let k = 0; k < idxs.length - 1; k++) a[idxs[k]] = a[idxs[k + 1]];
  a[idxs[idxs.length - 1]] = first;
  return a.join('');
}

test('initFast строит таблицы быстро и повторный вызов ничего не делает', (t) => {
  const t0 = performance.now();
  initFast();
  const first = performance.now() - t0;
  assert.ok(isFastReady());
  const t1 = performance.now();
  initFast();
  const second = performance.now() - t1;
  t.diagnostic(`таблицы построены за ${first.toFixed(0)} мс (внутренний замер ${fastSolverStats().initMs.toFixed(0)} мс)`);
  assert.ok(second < 5, 'повторный initFast должен быть мгновенным');
  assert.ok(first < 4000, `init слишком долгий: ${first.toFixed(0)} мс (цель < 2000)`);
});

test('таблицы: размеры, достижимость и известные глубины', () => {
  const T = X.tables();
  assert.equal(T.TWIST_MOVE.length, 2187 * 18);
  assert.equal(T.FLIP_MOVE.length, 2048 * 18);
  assert.equal(T.SLICE_MOVE.length, 495 * 18);
  assert.equal(T.SLICE_SORTED_MOVE.length, 11880 * 18);
  assert.equal(T.CORNER_MOVE.length, 40320 * 18);
  for (const [name, table] of Object.entries(T)) {
    if (!name.startsWith('PRUNE')) continue;
    assert.equal(table[0], 0, name);
    assert.ok(!table.includes(255), `${name}: есть недостижимые клетки`);
  }
  // Известные максимумы: twist×slice и flip×slice — 9 ходов, фаза 2 — не больше 18.
  assert.equal(maxOf(T.PRUNE_TWIST_SLICE), 9);
  assert.equal(maxOf(T.PRUNE_FLIP_SLICE), 9);
  assert.ok(maxOf(T.PRUNE_CORNER_SLICE) <= 18);
  assert.ok(maxOf(T.PRUNE_EDGE_SLICE) <= 18);
});

test('координаты: кодирование и раскодирование взаимно обратны', () => {
  const co = new Int8Array(8);
  for (let t = 0; t < 2187; t++) {
    X.decodeTwist(t, co);
    assert.equal(co.reduce((s, v) => s + v, 0) % 3, 0);
    assert.equal(X.encodeTwist(co), t);
  }
  const eo = new Int8Array(12);
  for (let f = 0; f < 2048; f++) {
    X.decodeFlip(f, eo);
    assert.equal(eo.reduce((s, v) => s + v, 0) % 2, 0);
    assert.equal(X.encodeFlip(eo), f);
  }
  const p = new Int8Array(8);
  for (let r = 0; r < 40320; r += 7) {
    X.unrankPerm(r, 8, p);
    assert.equal(new Set(p).size, 8);
    assert.equal(X.rankPerm(p, 8), r);
  }
  assert.equal(X.encodeSliceSorted([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), 0);
});

test('cubie-модель согласована с моделью наклеек', () => {
  const S = X.SOLVED_FACELETS;
  const solved = X.faceletsToCubie(S);
  assert.deepEqual(solved, {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });
  const rng = mulberry32(77);
  for (let k = 0; k < 60; k++) {
    const seq = randomScramble(1 + Math.floor(rng() * 25), rng);
    let cube = solved;
    for (const m of seq) cube = X.multiply(cube, X.moveCube(FAST_MOVES.indexOf(m)));
    const facelets = applyMoves(S, seq);
    assert.deepEqual(X.faceletsToCubie(facelets), cube, seq.join(' '));
    assert.equal(X.cubieToFacelets(cube), facelets);
  }
  // Известное: R поворачивает углы (URF → 2, UBR → 1 …) и не трогает ориентацию рёбер.
  const r = X.moveCube(FAST_MOVES.indexOf('R'));
  assert.deepEqual(r.co, [2, 0, 0, 1, 1, 0, 0, 2]);
  assert.deepEqual(r.eo, new Array(12).fill(0));
  assert.deepEqual(X.moveCube(FAST_MOVES.indexOf('F')).eo, [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]);
  assert.equal(CORNERS.length, 8);
  assert.equal(EDGES.length, 12);
});

test('собранный кубик → пустое решение (в любой ориентации и раскраске)', () => {
  assert.deepEqual(solveFast(SOLVED), []);
  for (const rot of ROTATIONS) assert.deepEqual(solveFast(applyMoves(SOLVED, rot)), [], rot);
  const recolor = { w: 'b', y: 'g', r: 'w', o: 'y', g: 'o', b: 'r' };
  assert.deepEqual(solveFast([...SOLVED].map((c) => recolor[c]).join('')), []);
  assert.deepEqual(solveFast(toFaceletString(SOLVED)), []);
});

test('почти собранный кубик получает самое короткое решение', () => {
  const cases = {
    R: 1, "U'": 1, F2: 1, 'R U': 2, "R L'": 2, 'U D': 2, "R U R' U'": 4, "F R U R' U' F'": 6,
    'R2 L2 U2 D2 F2 B2': 6, "U D' R L' F B' U D'": 8,
  };
  for (const [scramble, optimal] of Object.entries(cases)) {
    const state = applyMoves(SOLVED, scramble);
    const moves = solveFast(state);
    assertGoodSolution(state, moves, scramble);
    assert.equal(moves.length, optimal, `${scramble}: ${moves.join(' ')}`);
  }
  assert.deepEqual(solveFast(applyMove(SOLVED, 'R')), ["R'"]);
});

test('300 случайных кубиков: решение собирает, ≤ 22 ходов как минимум в 95%', (t) => {
  initFast();
  const lengths = [];
  const times = [];
  for (let seed = 1; seed <= 300; seed++) {
    const state = randomState(mulberry32(seed));
    const t0 = performance.now();
    // Без досрочного улучшения: проверяем само ядро (первое решение ≤ 22).
    const moves = solveFast(state, { improveMs: 0 });
    times.push(performance.now() - t0);
    assertGoodSolution(state, moves, `seed ${seed}`);
    lengths.push(moves.length);
  }
  const within = lengths.filter((n) => n <= 22).length;
  t.diagnostic(`300 кубиков: время среднее ${mean(times).toFixed(1)} мс, максимум ${Math.max(...times).toFixed(0)} мс; ` +
    `длина средняя ${mean(lengths).toFixed(2)}, максимум ${Math.max(...lengths)}, ≤ 22 ходов: ${within}/300`);
  assert.ok(within >= 285, `≤ 22 ходов только у ${within} из 300`);
  assert.ok(Math.max(...lengths) <= 30);
});

test('настройки по умолчанию (с улучшением): короче и всё ещё быстро', (t) => {
  const lengths = [];
  const times = [];
  for (let seed = 1001; seed <= 1030; seed++) {
    const state = randomState(mulberry32(seed));
    const t0 = performance.now();
    const moves = solveFast(state);
    times.push(performance.now() - t0);
    assertGoodSolution(state, moves, `seed ${seed}`);
    assert.ok(moves.length <= 22);
    lengths.push(moves.length);
  }
  t.diagnostic(`30 кубиков по умолчанию: время среднее ${mean(times).toFixed(0)} мс, максимум ${Math.max(...times).toFixed(0)} мс; ` +
    `длина средняя ${mean(lengths).toFixed(2)}, максимум ${Math.max(...lengths)}`);
  assert.ok(Math.max(...times) < 1500);
});

test('кубик, повёрнутый целиком: решение в гранях, как его держат сейчас', () => {
  const rng = mulberry32(4242);
  for (let k = 0; k < 40; k++) {
    const base = randomState(rng);
    const rot = ROTATIONS[k % ROTATIONS.length];
    const state = applyMoves(base, rot);
    const moves = solveFast(state, { improveMs: 0 });
    assertGoodSolution(state, moves, `rot ${rot}`);
    assert.ok(moves.length <= 22, `rot ${rot}: ${moves.length}`);
  }
});

test('другая раскраска (переставленные цвета) решается так же', () => {
  const rng = mulberry32(99);
  const colors = ['w', 'y', 'r', 'o', 'g', 'b'];
  for (let k = 0; k < 40; k++) {
    const state = randomState(rng);
    const shuffled = colors.slice().sort(() => rng() - 0.5);
    const map = Object.fromEntries(colors.map((c, i) => [c, shuffled[i]]));
    const recolored = [...state].map((c) => map[c]).join('');
    const moves = solveFast(recolored, { improveMs: 0 });
    assertGoodSolution(recolored, moves, 'recolor');
    assert.deepEqual(solveFast(state, { improveMs: 0 }), moves, 'раскраска не должна менять решение');
  }
});

test('решение всегда находится: маленький maxLength и нулевое время', () => {
  const rng = mulberry32(5150);
  for (let k = 0; k < 4; k++) {
    const state = randomState(rng);
    for (const opts of [{ maxLength: 12, timeoutMs: 30 }, { timeoutMs: 0 }, { maxLength: 1, timeoutMs: 0 }, { maxLength: 30 }]) {
      const moves = solveFast(state, opts);
      assertGoodSolution(state, moves, JSON.stringify(opts));
    }
  }
  // Суперфлип — один из самых трудных кубиков (20 ходов в оптимуме).
  const superflip = applyMoves(SOLVED, "U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2");
  const moves = solveFast(superflip, { improveMs: 0 });
  assertGoodSolution(superflip, moves, 'superflip');
  assert.ok(moves.length <= 22);
  // Состояния только из ходов фазы 2 (кубик уже в подгруппе G1).
  const g1 = applyMoves(SOLVED, "U R2 D' F2 U2 L2 B2 D R2 U' F2 D2 B2 L2 U");
  assertGoodSolution(g1, solveFast(g1), 'G1');
  assert.ok(solveFast(g1).length <= 15);
});

test('решение обратимо: скрамбл, обращённый решением, совпадает по действию', () => {
  const state = applyMoves(SOLVED, "R U F' L2 D B'");
  const moves = solveFast(state);
  assert.equal(applyMoves(SOLVED, invertMoves(moves)), state);
});

test('ошибки ввода — понятный русский текст и код', () => {
  const s = randomState(mulberry32(3));
  const cases = [
    ['format', 'abc'],
    ['format', 42],
    ['format', null],
    ['centers', 'w'.repeat(54)],
    ['centers', 'y' + SOLVED.slice(1, 31) + 'w' + SOLVED.slice(32)], // два белых центра, цветов по 9
    ['piece-impossible', swap(SOLVED, 4, 13)], // центры белый и красный поменяли местами
    ['count', SOLVED.slice(0, 53) + 'w'],
    ['count', 'q' + SOLVED.slice(1)],
    ['piece-impossible', swap(SOLVED, 5, 9)], // наклейку ребра поменяли с наклейкой угла
    ['piece-mirror', swap(SOLVED, 8, 29)], // белый и жёлтый у двух углов: зеркальные детали
    ['twist', cycle(SOLVED, CORNERS[0])],
    ['twist', cycle(s, CORNERS[5])],
    ['flip', cycle(SOLVED, EDGES[3])],
    ['flip', cycle(s, EDGES[10])],
    ['parity', (() => { // поменять местами два ребра целиком
      let x = swap(SOLVED, EDGES[0][0], EDGES[1][0]);
      x = swap(x, EDGES[0][1], EDGES[1][1]);
      return x;
    })()],
    ['parity', (() => { // поменять местами два угла целиком
      let x = s;
      for (let k = 0; k < 3; k++) x = swap(x, CORNERS[2][k], CORNERS[6][k]);
      return x;
    })()],
  ];
  for (const [code, state] of cases) {
    assert.throws(() => solveFast(state), (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.startsWith(PREFIX), err.message);
      assert.match(err.message, /[а-яё]/i);
      assert.equal(err.code, code, `${code}: получили ${err.code} (${err.message})`);
      return true;
    }, code);
  }
  assert.ok(FAST_INPUT_ERROR.startsWith(PREFIX));
  // Одинаковые детали: два одинаковых ребра вместо двух разных (цвета при этом сходятся).
  const dup = (() => {
    const a = SOLVED.split('');
    // UR (w,r) → UF (w,g), а DF (y,g) → DR (y,r): цвета сохранились, деталей UF две
    a[EDGES[0][1]] = 'g';
    a[EDGES[5][1]] = 'r';
    return a.join('');
  })();
  assert.throws(() => solveFast(dup), (err) => err.message.startsWith(PREFIX) && err.code === 'piece-duplicate');
});

test('fast-client в Node (без Worker) решает в основном потоке', async () => {
  const { solveFastAsync, warmUpFast, fastClientStats } = await import('../webapp/js/cube/fast-client.js');
  await warmUpFast();
  const state = applyMoves(SOLVED, "R U2 F' D L2 B U'");
  const moves = await solveFastAsync(state);
  assertGoodSolution(state, moves, 'client');
  await assert.rejects(solveFastAsync('w'.repeat(54)), (err) => err.message.startsWith(PREFIX) && err.code === 'centers');
  const stats = fastClientStats();
  assert.equal(stats.mode, 'main');
  assert.ok(stats.mainJobs >= 1);
});
