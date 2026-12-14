// Тесты решателя «как учат новичков» (офлайн, детерминированные).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGES, solveBeginner, solveStage, stageDone, currentStage, practiceState,
} from '../webapp/js/cube/solver-beginner.js';
import {
  SOLVED, FACES, CENTERS, CORNERS, EDGES, applyMove, applyMoves, mulberry32, randomScramble,
  isSolved, isRotation, countMoves, parseMoves,
} from '../webapp/js/cube/model.js';
import { ALGORITHM_BY_ID } from '../webapp/js/content/algorithms.js';

const STAGE_IDS = STAGES.map((s) => s.id);
const RANDOM_COUNT = 3000;

// Все 24 ориентации кубика (кратчайшие записи поворотами).
const ORIENTATIONS = (() => {
  const label = Array.from({ length: 54 }, (_, i) => String.fromCharCode(48 + i)).join('');
  const seen = new Map([[label, []]]);
  let frontier = [label];
  while (frontier.length) {
    const next = [];
    for (const s of frontier) {
      for (const g of ['x', 'y', 'z']) {
        const t = applyMove(s, g);
        if (!seen.has(t)) { seen.set(t, [...seen.get(s), g]); next.push(t); }
      }
    }
    frontier = next;
  }
  return [...seen.values()];
})();

function randomCube(rng) {
  return applyMoves(SOLVED, randomScramble(20 + Math.floor(rng() * 11), rng));
}

function relabel(state, map) {
  return [...state].map((c) => map[c] || c).join('');
}

function lastOf(state, first) {
  const opp = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };
  const f = FACES.find((x) => state[CENTERS[x]] === first);
  return state[CENTERS[opp[f]]];
}

function pieceSlot(indices) {
  const set = [...indices].sort((a, b) => a - b).join(',');
  const all = indices.length === 2 ? EDGES : CORNERS;
  return all.findIndex((p) => [...p].sort((a, b) => a - b).join(',') === set);
}

function repeatMoves(list, n) {
  const out = [];
  for (let k = 0; k < n; k++) out.push(...list);
  return out;
}

const BAD_TEXT = /undefined|null|NaN|\$\{/;
const stats = {
  solves: 0, totalMs: 0, maxMs: 0, moves: 0,
  perStage: Object.fromEntries(STAGE_IDS.map((id) => [id, []])),
  kinds: new Map(),
};

/** Проверка всех инвариантов решения. */
function checkSolution(input, res, { firstColor = 'w' } = {}) {
  const first = firstColor;
  const last = lastOf(input, first);
  const opts = { firstColor };
  assert.equal(res.ok, true, res.error);
  assert.ok(Array.isArray(res.steps));
  if (isSolved(input)) {
    assert.equal(res.steps.length, 0);
    return;
  }
  let cur = input;
  let stageIndex = -1;
  let total = 0;
  const perStage = Object.fromEntries(STAGE_IDS.map((id) => [id, 0]));
  res.steps.forEach((step, i) => {
    const where = `шаг ${i} (${step.stage}: ${step.title}) для ${input}`;
    // цепочка
    assert.equal(step.before, cur, where + ': before');
    assert.ok(Array.isArray(step.moves) && step.moves.length > 0, where + ': пустой шаг');
    for (const m of step.moves) assert.deepEqual(parseMoves([m]), [m], where + ': ход ' + m);
    assert.equal(step.after, applyMoves(step.before, step.moves), where + ': after');
    // этапы по порядку
    const si = STAGE_IDS.indexOf(step.stage);
    assert.ok(si >= 0, where + ': этап');
    assert.ok(si >= stageIndex, where + ': порядок этапов');
    if (si !== stageIndex) {
      // начало этапа: этап ещё не выполнен, прежние — выполнены
      if (step.stage === 'orient') assert.notEqual(step.before[CENTERS.U], last, where);
      else assert.equal(stageDone(step.before, step.stage, opts), false, where + ': этап уже выполнен');
      for (let k = 1; k < si; k++) assert.ok(stageDone(step.before, STAGE_IDS[k], opts), where + ': не выполнен ' + STAGE_IDS[k]);
      stageIndex = si;
    }
    // повороты кубика — только в начале шага
    let lead = 0;
    while (lead < step.moves.length && isRotation(step.moves[lead])) lead++;
    for (const m of step.moves.slice(lead)) assert.ok('URFDLB'.includes(m[0]), where + ': не грань ' + m);
    if (step.stage === 'orient') {
      assert.equal(i, 0, where + ': orient не первый');
      assert.equal(lead, step.moves.length, where + ': orient только повороты');
      assert.equal(step.after[CENTERS.U], last, where + ': жёлтый сверху');
    } else {
      assert.equal(step.before[CENTERS.U], last, where + ': держим жёлтым вверх');
      for (const m of step.moves.slice(0, lead)) assert.equal(m[0], 'y', where + ': только y');
    }
    // как держать
    let held = step.before;
    for (const m of step.moves.slice(0, lead)) held = applyMove(held, m);
    assert.deepEqual(step.hold, { U: held[CENTERS.U], F: held[CENTERS.F] }, where + ': hold');
    if (step.stage !== 'orient') assert.equal(step.hold.U, last);
    // части
    assert.ok(Array.isArray(step.parts) && step.parts.length > 0, where + ': parts');
    let pos = 0;
    for (const p of step.parts) {
      assert.equal(p.from, pos, where + ': parts подряд');
      assert.ok(p.to > p.from, where + ': пустая часть');
      assert.ok(typeof p.label === 'string' && p.label.length > 0 && !BAD_TEXT.test(p.label), where + ': label');
      pos = p.to;
    }
    assert.equal(pos, step.moves.length, where + ': parts покрывают ходы');
    // алгоритм
    if (step.alg !== null) {
      const alg = ALGORITHM_BY_ID[step.alg.id];
      assert.ok(alg, where + ': alg id');
      assert.ok(Number.isInteger(step.alg.times) && step.alg.times >= 1);
      const want = repeatMoves(parseMoves(alg.moves), step.alg.times).join(' ');
      const found = step.parts.some((p) => step.moves.slice(p.from, p.to).join(' ') === want);
      assert.ok(found, where + ': часть с алгоритмом');
      assert.equal(alg.stage === step.stage || (alg.id === 'sexy' && step.stage === 'corners')
        || (alg.id === 'middle-right' && step.stage === 'middle'), true, where + ': алгоритм своего этапа');
    }
    // фокус
    const { focus } = step;
    assert.ok(Array.isArray(focus.colors) && focus.colors.length > 0, where + ': focus.colors');
    for (const [name, state] of [['before', step.before], ['after', step.after]]) {
      const list = focus[name];
      assert.ok(Array.isArray(list) && list.length > 0, where + ': focus.' + name);
      for (const idx of list) {
        assert.ok(Number.isInteger(idx) && idx >= 0 && idx < 54, where + ': индекс');
        assert.ok(focus.colors.includes(state[idx]), where + `: focus.${name} цвет ${state[idx]}`);
      }
      if ((focus.colors.length === 2 || focus.colors.length === 3) && list.length === focus.colors.length) {
        list.forEach((idx, k) => assert.equal(state[idx], focus.colors[k], where + ': порядок цветов фокуса'));
        const centres = Object.values(CENTERS);
        if (!list.every((idx) => centres.includes(idx))) assert.ok(pieceSlot(list) >= 0, where + ': фокус — одна деталь');
      }
    }
    // тексты
    for (const key of ['title', 'goal', 'explain']) {
      assert.ok(typeof step[key] === 'string' && step[key].length > 3, where + ': ' + key);
      assert.ok(!BAD_TEXT.test(step[key]), where + ': ' + key + ' = ' + step[key]);
    }
    // особенности метода
    if (step.stage === 'daisy') {
      assert.equal(lead, 0);
      assert.ok(step.moves.length <= 7);
    }
    if (step.stage === 'cross') {
      assert.equal(lead, 0);
      const lastMove = step.moves[step.moves.length - 1];
      assert.ok(['F2', 'R2', 'L2', 'B2'].includes(lastMove), where);
      assert.ok(step.moves.length <= 2 && (step.moves.length === 1 || step.moves[0][0] === 'U'), where);
    }
    if (step.stage === 'corners') {
      assert.equal(step.alg.id, 'sexy');
      assert.ok([1, 3, 5].includes(step.alg.times), where);
    }
    if (step.stage === 'yellowCross' || step.stage === 'daisy') assert.equal(lead, 0);
    if (step.stage === 'yellowCornersPos') {
      assert.deepEqual(step.moves.slice(lead), parseMoves(ALGORITHM_BY_ID['yellow-corners-pos'].moves), where);
    }
    if (step.stage === 'yellowCornersOrient' && step.alg) assert.ok([2, 4].includes(step.alg.times), where);
    // конец этапа: он и все прежние выполнены
    const next = res.steps[i + 1];
    if (!next || next.stage !== step.stage) {
      for (let k = 0; k <= si; k++) assert.ok(stageDone(step.after, STAGE_IDS[k], opts), where + ': после этапа не выполнен ' + STAGE_IDS[k]);
    }
    const n = countMoves(step.moves);
    total += n;
    perStage[step.stage] += n;
    const kind = step.stage + ': ' + step.title.replace(/\d+ из \d+/, 'N из M');
    stats.kinds.set(kind, (stats.kinds.get(kind) || 0) + 1);
    cur = step.after;
  });
  assert.ok(isSolved(cur), 'в конце кубик собран');
  assert.equal(res.moveCount, total);
  return perStage;
}

function timedSolve(state, opts) {
  const t0 = performance.now();
  const res = solveBeginner(state, opts);
  const ms = performance.now() - t0;
  stats.solves += 1;
  stats.totalMs += ms;
  stats.maxMs = Math.max(stats.maxMs, ms);
  return res;
}

// ---------------------------------------------------------------------------

test('STAGES: порядок и поля', () => {
  assert.deepEqual(STAGE_IDS, ['orient', 'daisy', 'cross', 'corners', 'middle', 'yellowCross',
    'yellowEdges', 'yellowCornersPos', 'yellowCornersOrient']);
  for (const s of STAGES) {
    for (const key of ['title', 'short', 'goal']) assert.ok(typeof s[key] === 'string' && s[key].length > 1);
  }
});

test('собранный кубик (в любой ориентации) → шагов нет', () => {
  for (const rot of ORIENTATIONS) {
    const s = applyMoves(SOLVED, rot);
    const res = solveBeginner(s);
    assert.deepEqual(res, { ok: true, steps: [], moveCount: 0 });
    assert.equal(currentStage(s), 'done');
    for (const id of STAGE_IDS.slice(1)) assert.equal(stageDone(s, id), true);
  }
});

test('обычное положение после сканирования (белый сверху, зелёный спереди) → z2', () => {
  const s = applyMoves(SOLVED, "R U F' L2 D B R' U2 F L D'");
  const res = solveBeginner(s);
  checkSolution(s, res);
  const st = res.steps[0];
  assert.equal(st.stage, 'orient');
  assert.deepEqual(st.moves, ['z2']);
  assert.deepEqual(st.hold, { U: 'y', F: 'g' });
  assert.equal(st.title, 'Возьмите кубик правильно');
  assert.equal(st.goal, 'Жёлтый центр — сверху, белый — снизу');
  assert.deepEqual(st.focus, { colors: ['y', 'w'], before: [31, 4], after: [4, 31] });
  assert.equal(res.steps[1].stage, 'daisy');
});

test('ориентация: один поворот и сохранение передней грани, где возможно', () => {
  const base = applyMoves(SOLVED, "R U2 F' D L' B2");
  for (const rot of ORIENTATIONS) {
    const s = applyMoves(base, rot);
    const res = solveBeginner(s);
    checkSolution(s, res);
    if (s[CENTERS.U] === 'y') {
      assert.notEqual(res.steps[0].stage, 'orient');
      continue;
    }
    const st = res.steps[0];
    assert.equal(st.moves.length, 1);
    if (s[CENTERS.D] === 'y' || s[CENTERS.R] === 'y' || s[CENTERS.L] === 'y') {
      assert.equal(st.hold.F, s[CENTERS.F], 'передняя грань сохраняется');
    }
  }
});

test(`${RANDOM_COUNT} случайных кубиков собираются, все инварианты выполнены`, () => {
  const rng = mulberry32(20261214);
  for (let n = 0; n < RANDOM_COUNT; n++) {
    const s = randomCube(rng);
    const res = timedSolve(s);
    const per = checkSolution(s, res);
    stats.moves += res.moveCount;
    for (const id of STAGE_IDS) stats.perStage[id].push(per[id]);
  }
});

test('случайная ориентация всего кубика на входе', () => {
  const rng = mulberry32(77);
  for (let n = 0; n < 600; n++) {
    const rot = ORIENTATIONS[Math.floor(rng() * 24)];
    const s = applyMoves(randomCube(rng), rot);
    checkSolution(s, timedSolve(s));
  }
});

test('другая раскраска: w и y на месте, r/o/g/b переставлены', () => {
  const rng = mulberry32(99);
  const perms = [];
  const permute = (arr, acc = []) => {
    if (!arr.length) { perms.push(acc); return; }
    arr.forEach((c, i) => permute([...arr.slice(0, i), ...arr.slice(i + 1)], [...acc, c]));
  };
  permute(['r', 'o', 'g', 'b']);
  for (let n = 0; n < 600; n++) {
    const p = perms[n % perms.length];
    const map = { r: p[0], o: p[1], g: p[2], b: p[3] };
    const rot = ORIENTATIONS[Math.floor(rng() * 24)];
    const s = relabel(applyMoves(randomCube(rng), rot), map);
    checkSolution(s, timedSolve(s));
  }
});

test('первый цвет не белый (firstColor)', () => {
  const rng = mulberry32(5);
  for (const firstColor of ['y', 'r', 'o', 'g', 'b']) {
    for (let n = 0; n < 40; n++) {
      const s = randomCube(rng);
      const res = timedSolve(s, { firstColor });
      checkSolution(s, res, { firstColor });
      if (firstColor === 'y') assert.equal(res.steps.find((x) => x.stage !== 'orient').hold.U, 'w');
    }
  }
});

test('встречаются все виды шагов метода', () => {
  const kinds = [...stats.kinds.keys()];
  const need = [
    'orient: Возьмите кубик правильно',
    'daisy: Лепесток N из M',
    'cross: Ребро креста N из M',
    'corners: Угол N из M',
    'corners: Достаём угол',
    'middle: Ребро N из M',
    'middle: Достаём ребро',
    'yellowCross: Жёлтый крест: точка',
    'yellowCross: Жёлтый крест: уголок',
    'yellowCross: Жёлтый крест: палочка',
    'yellowEdges: Совместите верх',
    'yellowEdges: Меняем два ребра местами',
    'yellowEdges: Жёлтые рёбра: подготовка',
    'yellowCornersPos: Жёлтые углы на места',
    'yellowCornersOrient: Разворот угла N из M',
    'yellowCornersOrient: Последний поворот верха',
  ];
  for (const k of need) assert.ok(kinds.includes(k), 'нет шага: ' + k);
});

test('stageDone не зависит от того, как повёрнут кубик', () => {
  const rng = mulberry32(404);
  for (let n = 0; n < 60; n++) {
    const res = solveBeginner(randomCube(rng));
    for (const step of res.steps) {
      const want = STAGE_IDS.slice(1).map((id) => stageDone(step.before, id));
      for (let r = 0; r < 24; r += 5) {
        const s = applyMoves(step.before, ORIENTATIONS[r]);
        assert.deepEqual(STAGE_IDS.slice(1).map((id) => stageDone(s, id)), want);
      }
    }
  }
});

test('ромашка выполнена и при готовом кресте, и при смеси лепестков с готовыми рёбрами', () => {
  const held = applyMoves(SOLVED, 'z2'); // жёлтый сверху, всё собрано
  assert.equal(stageDone(held, 'daisy'), true);
  // крест собран, остальное перемешано — ромашка не нужна
  const crossOnly = applyMoves(held, "R U R' U' y L' U' L");
  assert.equal(stageDone(crossOnly, 'cross'), true);
  assert.equal(stageDone(crossOnly, 'daisy'), true);
  const res = solveBeginner(crossOnly);
  checkSolution(crossOnly, res);
  assert.ok(!res.steps.some((s) => s.stage === 'daisy' || s.stage === 'cross'));
  // одно ребро поднято лепестком (F2), остальные три — на месте
  const mixed = applyMoves(held, 'F2');
  assert.equal(stageDone(mixed, 'daisy'), true);
  assert.equal(stageDone(mixed, 'cross'), false);
  const r2 = solveBeginner(mixed);
  checkSolution(mixed, r2);
  assert.deepEqual(r2.steps.map((s) => s.stage), ['cross']);
  assert.deepEqual(r2.steps[0].moves, ['F2']);
});

test('currentStage — первый невыполненный этап', () => {
  const rng = mulberry32(31);
  for (let n = 0; n < 50; n++) {
    const s = randomCube(rng);
    const res = solveBeginner(s);
    for (const step of res.steps) {
      if (step.stage === 'orient') continue;
      const prev = res.steps[res.steps.indexOf(step) - 1];
      if (prev && prev.stage === step.stage) continue;
      assert.equal(currentStage(step.before), step.stage);
    }
    assert.equal(currentStage(res.steps[res.steps.length - 1].after), 'done');
  }
});

test('solveStage совпадает с шагами полного решения', () => {
  const rng = mulberry32(8);
  for (let n = 0; n < 60; n++) {
    const s = randomCube(rng);
    const res = solveBeginner(s);
    for (const id of STAGE_IDS) {
      const i = res.steps.findIndex((x) => x.stage === id);
      if (i < 0) continue;
      const own = res.steps.filter((x) => x.stage === id);
      assert.deepEqual(solveStage(res.steps[i].before, id), own);
    }
    const end = res.steps[res.steps.length - 1].after;
    for (const id of STAGE_IDS) assert.deepEqual(solveStage(end, id), []);
  }
  // кубик не жёлтым вверх: первым идёт шаг orient
  const s = applyMoves(SOLVED, "R U F'");
  const steps = solveStage(s, 'daisy');
  assert.equal(steps[0].stage, 'orient');
  assert.ok(steps.slice(1).every((x) => x.stage === 'daisy'));
  // прежний этап не выполнен — понятная ошибка
  assert.throws(() => solveStage(applyMoves(s, 'z2'), 'corners'), /Сначала/);
  assert.throws(() => solveStage(s, 'nope'), /Неизвестный этап/);
});

test('practiceState: кубик в начале каждого этапа', () => {
  for (const id of STAGE_IDS) {
    for (let seed = 1; seed <= 6; seed++) {
      const out = practiceState(id, mulberry32(seed * 1000 + id.length));
      const again = practiceState(id, mulberry32(seed * 1000 + id.length));
      assert.deepEqual(out, again, 'детерминированность');
      const { state, scramble, setup } = out;
      assert.ok(Array.isArray(scramble) && scramble.every((m) => 'URFDLB'.includes(m[0])));
      assert.equal(applyMoves(SOLVED, setup), state, 'setup приводит собранный кубик в state');
      if (id === 'orient') {
        assert.equal(stageDone(state, 'orient'), false);
        assert.equal(solveBeginner(state).steps[0].stage, 'orient');
        continue;
      }
      assert.equal(stageDone(state, 'orient'), true, id + ': жёлтый сверху');
      for (let k = 1; k < STAGE_IDS.indexOf(id); k++) assert.equal(stageDone(state, STAGE_IDS[k]), true, id + ': ' + STAGE_IDS[k]);
      assert.equal(stageDone(state, id), false, id + ': этап ещё не выполнен');
      assert.equal(currentStage(state), id);
      assert.equal(solveBeginner(state).steps[0].stage, id);
    }
  }
});

test('неверный кубик → ok: false с понятной ошибкой, без исключений', () => {
  const s = applyMoves(SOLVED, "R U F' D2 L");
  const swap = (str, i, j) => {
    const a = [...str];
    [a[i], a[j]] = [a[j], a[i]];
    return a.join('');
  };
  const twistCorner = (str) => {
    const [a, b, c] = CORNERS[0];
    const arr = [...str];
    [arr[a], arr[b], arr[c]] = [str[c], str[a], str[b]];
    return arr.join('');
  };
  const flipEdge = (str) => swap(str, EDGES[0][0], EDGES[0][1]);
  const swapEdges = (str) => {
    const arr = [...str];
    const [a0, a1] = EDGES[0];
    const [b0, b1] = EDGES[1];
    [arr[a0], arr[b0]] = [str[b0], str[a0]];
    [arr[a1], arr[b1]] = [str[b1], str[a1]];
    return arr.join('');
  };
  const cases = {
    пусто: '',
    коротко: s.slice(0, 53),
    'чужой символ': s.slice(0, 53) + 'x',
    'один цвет': 'w'.repeat(54),
    'два центра местами': swap(SOLVED, CENTERS.U, CENTERS.R),
    'одинаковые центры': swap(s, CENTERS.U, 0).replace(/./, s[CENTERS.U]),
    'повёрнутый угол': twistCorner(s),
    'перевёрнутое ребро': flipEdge(s),
    'два ребра местами': swapEdges(s),
    'неверное число цветов': swap(SOLVED, 0, 9).replace('r', 'w'),
  };
  for (const [name, bad] of Object.entries(cases)) {
    const res = solveBeginner(bad);
    assert.equal(res.ok, false, 'должна быть ошибка: ' + name);
    assert.ok(typeof res.error === 'string' && res.error.length > 10, name);
    assert.deepEqual(res.steps, []);
  }
  for (const bad of [twistCorner(s), flipEdge(s), swapEdges(s)]) assert.match(solveBeginner(bad).error, /нельзя/);
  assert.throws(() => solveStage(twistCorner(s), 'daisy'), /нельзя/);
});

test('жёлтый крест, жёлтые рёбра, углы: алгоритмы ведут себя как в объяснениях', () => {
  const held = applyMoves(SOLVED, 'z2'); // собранный кубик жёлтым вверх
  const top = (st) => [1, 3, 5, 7].filter((i) => st[i] === 'y');
  // ставим жёлтый вверх только у рёбер ups (индексы U-наклеек), остальные переворачиваем
  const orientOnly = (ups) => {
    const arr = [...held];
    for (const [u, side] of [[1, 46], [3, 37], [5, 10], [7, 19]]) {
      if (!ups.includes(u)) [arr[u], arr[side]] = [arr[side], arr[u]];
    }
    return arr.join('');
  };
  const cross = ALGORITHM_BY_ID['yellow-cross'].moves;
  assert.deepEqual(top(applyMoves(orientOnly([]), cross)), [5, 7]); // точка → уголок UR+UF
  assert.deepEqual(top(applyMoves(orientOnly([1, 3]), cross)), [3, 5]); // уголок UB+UL → палочка UL+UR
  assert.deepEqual(top(applyMoves(orientOnly([3, 5]), cross)), [1, 3, 5, 7]); // палочка → крест
  // жёлтые рёбра: алгоритм + U меняет местами переднее и левое ребро, заднее и правое остаются
  const after = applyMoves(held, [...parseMoves(ALGORITHM_BY_ID['yellow-edges'].moves), 'U']);
  const correct = (st, f) => st[{ F: 19, R: 10, B: 46, L: 37 }[f]] === st[CENTERS[f]];
  assert.deepEqual(['F', 'R', 'B', 'L'].map((f) => correct(after, f)), [false, true, true, false]);
  // расстановка углов: угол справа спереди сверху остаётся на месте, три других — по кругу
  const pos = parseMoves(ALGORITHM_BY_ID['yellow-corners-pos'].moves);
  const cp = applyMoves(held, pos);
  assert.deepEqual(CORNERS[0].map((i) => cp[i]), CORNERS[0].map((i) => held[i]));
  assert.equal(isSolved(applyMoves(cp, [...pos, ...pos])), true);
  // разворот угла: R' D' R D дважды крутит только угол справа спереди сверху (низ потом собирается)
  const tw = applyMoves(held, repeatMoves(parseMoves(ALGORITHM_BY_ID['yellow-corners-orient'].moves), 2));
  assert.notEqual(tw[CORNERS[0][0]], 'y');
  assert.equal(isSolved(applyMoves(tw, repeatMoves(parseMoves(ALGORITHM_BY_ID['yellow-corners-orient'].moves), 4))), true);
});

test('скорость и статистика ходов', () => {
  const avgMs = stats.totalMs / stats.solves;
  const avgMoves = stats.moves / RANDOM_COUNT;
  console.log(`\nРешений: ${stats.solves}; время: среднее ${avgMs.toFixed(2)} мс, максимум ${stats.maxMs.toFixed(1)} мс; `
    + `ходов гранями в среднем ${avgMoves.toFixed(1)}`);
  console.log('Ходы по этапам (среднее / максимум, гистограмма средних):');
  for (const id of STAGE_IDS) {
    const list = stats.perStage[id];
    const avg = list.reduce((a, b) => a + b, 0) / list.length;
    const max = Math.max(...list);
    console.log(`  ${id.padEnd(20)} ${avg.toFixed(1).padStart(5)} / ${String(max).padStart(3)}  ${'█'.repeat(Math.round(avg / 2))}`);
  }
  const totals = stats.perStage.orient.map((_, i) => STAGE_IDS.reduce((n, id) => n + stats.perStage[id][i], 0));
  const buckets = new Map();
  for (const t of totals) {
    const b = Math.floor(t / 20) * 20;
    buckets.set(b, (buckets.get(b) || 0) + 1);
  }
  console.log('Всего ходов (распределение):');
  for (const b of [...buckets.keys()].sort((x, y) => x - y)) {
    const n = buckets.get(b);
    console.log(`  ${String(b).padStart(3)}–${String(b + 19).padEnd(3)} ${String(n).padStart(5)} ${'▇'.repeat(Math.ceil(n / 40))}`);
  }
  assert.ok(stats.maxMs < 300, 'максимальное время решения ' + stats.maxMs);
  assert.ok(avgMoves > 90 && avgMoves < 170, 'среднее число ходов ' + avgMoves);
});
