// Проверки учебных материалов: структура уроков, разметка, русский текст и — главное —
// правдивость: каждый 3D-пример и каждое утверждение о ходах сверяются с моделью кубика.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LESSONS, LESSON_BY_ID, NOTATION, TIPS, GLOSSARY } from '../webapp/js/content/lessons.js';
import { ALGORITHMS, ALGORITHM_BY_ID } from '../webapp/js/content/algorithms.js';
import {
  SOLVED, CENTERS, CORNERS, EDGES, FACELETS, applyMove, applyMoves, parseMoves, invertMoves,
  isSolved, centerColors, mulberry32, movesToString,
} from '../webapp/js/cube/model.js';

const STAGE_IDS = ['daisy', 'cross', 'corners', 'middle', 'yellowCross', 'yellowEdges',
  'yellowCornersPos', 'yellowCornersOrient'];
const LESSON_IDS = ['intro', 'notation', ...STAGE_IDS, 'next'];
const BLOCK_TYPES = ['text', 'cube', 'alg', 'tip', 'warn', 'quiz', 'notation', 'practice'];

const alg = (id) => ALGORITHM_BY_ID[id].moves;
const SEXY = alg('sexy');
const MR = alg('middle-right');
const ML = alg('middle-left');
const YC = alg('yellow-cross');
const SUNE = alg('yellow-edges');
const CP = alg('yellow-corners-pos');
const TW = alg('yellow-corners-orient');
const rep = (m, n) => Array(n).fill(m).join(' ');

/** Кубик жёлтым вверх: спереди зелёный, справа оранжевый. */
const Y0 = applyMoves(SOLVED, 'z2');

// ---------------------------------------------------------------------------
// Помощники: что собрано (всё — относительно центров, ориентация кубика не важна)

const centerOf = (s, i) => s[CENTERS[FACELETS[i].face]];
const slotSolved = (s, idx) => idx.every((i) => s[i] === centerOf(s, i));
const crossDone = (s) => EDGES.slice(4, 8).every((e) => slotSolved(s, e));
const firstLayerDone = (s) => crossDone(s) && CORNERS.slice(4).every((c) => slotSolved(s, c));
const f2lDone = (s) => firstLayerDone(s) && EDGES.slice(8).every((e) => slotSolved(s, e));
const U_EDGE_STICKERS = [1, 3, 5, 7]; // UB, UL, UR, UF
const petals = (s) => U_EDGE_STICKERS.filter((i) => s[i] === s[CENTERS.D]).length;
const yellowCross = (s) => U_EDGE_STICKERS.every((i) => s[i] === s[CENTERS.U]);
/** Картинка сверху для жёлтого креста: какие рёбра жёлтые сверху. */
function topPattern(s) {
  const names = ['UB', 'UL', 'UR', 'UF'];
  const on = names.filter((_, k) => s[U_EDGE_STICKERS[k]] === s[CENTERS.U]);
  return on.length ? on.join('+') : 'dot';
}
/** Какие верхние рёбра совпали боковым цветом с центром (порядок EDGES: UR UF UL UB). */
function matchedEdges(s) {
  const names = ['UR', 'UF', 'UL', 'UB'];
  const on = names.filter((_, k) => slotSolved(s, EDGES[k]));
  return on.length ? on.join('+') : 'none';
}
/** Стоит ли каждый верхний угол на своём месте (цвета = центры вокруг), порядок URF UFL ULB UBR. */
const cornersPlaced = (s) => CORNERS.slice(0, 4).map((c) =>
  c.map((i) => s[i]).sort().join('') === c.map((i) => centerOf(s, i)).sort().join(''));
/** Белые лепестки, стоящие над центром своего цвета. */
const alignedPetals = (s) => [[1, 46], [3, 37], [5, 10], [7, 19]]
  .filter(([u, side]) => s[u] === s[CENTERS.D] && s[side] === centerOf(s, side)).length;
/** Где деталь с данными цветами: индексы наклеек её позиции (порядок как в CORNERS/EDGES). */
function findPiece(s, colors) {
  const key = [...colors].sort().join('');
  for (const slot of [...CORNERS, ...EDGES]) {
    if (slot.map((i) => s[i]).sort().join('') === key) return slot;
  }
  return null;
}
const sameSlot = (a, b) => a && b && a.join() === b.join();

// ---------------------------------------------------------------------------
// Сбор всех текстов, которые видит пользователь

function userStrings() {
  const out = [];
  for (const l of LESSONS) {
    out.push([`${l.id}.title`, l.title], [`${l.id}.subtitle`, l.subtitle]);
    l.blocks.forEach((b, k) => {
      const where = `${l.id}#${k}(${b.type})`;
      for (const key of ['text', 'caption', 'question', 'explain']) if (typeof b[key] === 'string') out.push([where, b[key]]);
      if (Array.isArray(b.options)) for (const o of b.options) out.push([where, o]);
    });
  }
  for (const n of NOTATION) out.push([`notation ${n.move}`, n.title], [`notation ${n.move}`, n.text]);
  TIPS.forEach((t, k) => out.push([`tip ${k}`, t]));
  for (const g of GLOSSARY) out.push([`glossary ${g.term}`, g.term], [`glossary ${g.term}`, g.text]);
  return out;
}
const textBlocks = () => LESSONS.flatMap((l) => l.blocks.filter((b) => ['text', 'tip', 'warn'].includes(b.type))
  .map((b) => [l.id, b.text]));
const cubeBlocks = () => LESSONS.flatMap((l) => l.blocks.filter((b) => b.type === 'cube').map((b) => [l.id, b]));

// ---------------------------------------------------------------------------
// Структура

test('lessons: ids, order and required fields', () => {
  assert.deepEqual(LESSONS.map((l) => l.id), LESSON_IDS);
  assert.equal(new Set(LESSONS.map((l) => l.id)).size, LESSONS.length);
  for (const l of LESSONS) {
    assert.equal(LESSON_BY_ID[l.id], l);
    for (const key of ['title', 'subtitle', 'emoji']) assert.ok(typeof l[key] === 'string' && l[key].trim(), `${l.id}.${key}`);
    assert.ok(Number.isInteger(l.minutes) && l.minutes > 0 && l.minutes <= 20, `${l.id}.minutes`);
    assert.ok(Array.isArray(l.blocks) && l.blocks.length > 0, `${l.id}.blocks`);
    if (STAGE_IDS.includes(l.id)) {
      assert.equal(l.stage, l.id, `${l.id}.stage`);
      assert.deepEqual(l.practice, { stage: l.id });
    } else {
      assert.equal(l.stage, null, `${l.id}.stage`);
      assert.equal(l.practice, null, `${l.id}.practice`);
    }
  }
});

test('stage ids match the beginner solver when it is available', async (t) => {
  let mod;
  try {
    mod = await import('../webapp/js/cube/solver-beginner.js');
  } catch {
    t.skip('solver-beginner.js ещё не готов');
    return;
  }
  if (!Array.isArray(mod.STAGES)) { t.skip('нет STAGES'); return; }
  const ids = mod.STAGES.map((s) => s.id);
  for (const id of STAGE_IDS) assert.ok(ids.includes(id), id);
  for (const l of LESSONS) if (l.stage) assert.ok(ids.includes(l.stage));
});

test('blocks are well formed', () => {
  const cubeIds = new Set();
  for (const l of LESSONS) {
    for (const [k, b] of l.blocks.entries()) {
      const where = `${l.id}#${k}`;
      assert.ok(BLOCK_TYPES.includes(b.type), `${where}: неизвестный тип ${b.type}`);
      if (['text', 'tip', 'warn'].includes(b.type)) assert.ok(typeof b.text === 'string' && b.text.trim(), where);
      if (b.type === 'alg') assert.ok(ALGORITHM_BY_ID[b.id], `${where}: нет алгоритма ${b.id}`);
      if (b.type === 'practice') {
        assert.ok(STAGE_IDS.includes(b.stage), `${where}: этап ${b.stage}`);
        assert.equal(b.stage, l.stage, where);
      }
      if (b.type === 'quiz') {
        assert.ok(typeof b.question === 'string' && b.question.trim(), where);
        assert.ok(Array.isArray(b.options) && b.options.length >= 2 && b.options.length <= 4, where);
        for (const o of b.options) assert.ok(typeof o === 'string' && o.trim(), where);
        assert.equal(new Set(b.options).size, b.options.length, `${where}: одинаковые варианты`);
        assert.ok(Number.isInteger(b.answer) && b.answer >= 0 && b.answer < b.options.length, `${where}: answer`);
        assert.ok(typeof b.explain === 'string' && b.explain.trim(), where);
      }
      if (b.type === 'cube') {
        assert.ok(typeof b.id === 'string' && b.id, `${where}: id`);
        assert.ok(!cubeIds.has(b.id), `${where}: повтор id ${b.id}`);
        cubeIds.add(b.id);
        assert.ok(typeof b.caption === 'string' && b.caption.trim(), where);
        assert.equal(typeof b.setup, 'string', where);
        assert.equal(typeof b.moves, 'string', where);
        assert.doesNotThrow(() => parseMoves(b.setup), `${where}: setup`);
        assert.ok(parseMoves(b.moves).length > 0, `${where}: пустые moves`);
        if (b.highlight !== undefined) {
          assert.ok(Array.isArray(b.highlight) && b.highlight.length > 0, where);
          for (const i of b.highlight) assert.ok(Number.isInteger(i) && i >= 0 && i < 54, `${where}: ${i}`);
          assert.equal(new Set(b.highlight).size, b.highlight.length, `${where}: повтор индекса`);
        }
        if (b.labels !== undefined) assert.equal(typeof b.labels, 'boolean', where);
      }
    }
  }
});

test('every method lesson has goal, algorithms, demos, mistakes, quiz and practice', () => {
  for (const id of STAGE_IDS) {
    const l = LESSON_BY_ID[id];
    const count = (type) => l.blocks.filter((b) => b.type === type).length;
    assert.ok(/\*\*Цель этапа:\*\*/.test(l.blocks[0].text || ''), `${id}: первый блок — цель`);
    assert.ok(count('cube') >= 2, `${id}: примеры`);
    assert.ok(count('quiz') >= 2 && count('quiz') <= 3, `${id}: вопросы`);
    assert.ok(l.blocks.some((b) => b.type === 'warn' && /Частые ошибки/.test(b.text)), `${id}: частые ошибки`);
    assert.equal(count('practice'), 1, `${id}: практика`);
    const algIds = l.blocks.filter((b) => b.type === 'alg').map((b) => b.id);
    for (const a of ALGORITHMS.filter((x) => x.stage === id)) assert.ok(algIds.includes(a.id), `${id}: нет карточки ${a.id}`);
  }
  // каждый алгоритм метода хотя бы раз показан в уроках
  const shown = new Set(LESSONS.flatMap((l) => l.blocks.filter((b) => b.type === 'alg').map((b) => b.id)));
  for (const a of ALGORITHMS) assert.ok(shown.has(a.id), a.id);
  // ответы в викторинах не всегда первые
  const answers = LESSONS.flatMap((l) => l.blocks.filter((b) => b.type === 'quiz').map((b) => b.answer));
  assert.ok(new Set(answers).size >= 3);
});

test('notation, tips and glossary', () => {
  const required = ['U', "U'", 'U2', 'D', 'R', 'L', 'F', 'B', 'x', 'y', 'z'];
  const moves = NOTATION.map((n) => n.move);
  for (const m of required) assert.ok(moves.includes(m), `нет ${m}`);
  assert.equal(new Set(moves).size, moves.length);
  for (const n of NOTATION) {
    assert.deepEqual(parseMoves(n.move), [n.move]);
    assert.ok(n.title.trim() && n.text.trim());
  }
  assert.ok(TIPS.length >= 20);
  assert.equal(new Set(TIPS).size, TIPS.length);
  for (const t of TIPS) assert.ok(typeof t === 'string' && t.length >= 10 && t.length <= 140, t);
  assert.ok(GLOSSARY.length >= 10);
  assert.equal(new Set(GLOSSARY.map((g) => g.term)).size, GLOSSARY.length);
  for (const g of GLOSSARY) assert.ok(g.term.trim() && g.text.trim());
});

// ---------------------------------------------------------------------------
// Текст: разметка, язык, орфография

test('markup: bold is balanced, lists use "- "', () => {
  for (const [id, text] of textBlocks()) {
    for (const para of text.split(/\n\s*\n/)) {
      const bold = para.match(/\*\*/g) || [];
      assert.equal(bold.length % 2, 0, `${id}: непарные ** в «${para.slice(0, 60)}»`);
      assert.ok(!/(^|[^*])\*([^*]|$)/.test(para), `${id}: одиночная * в «${para.slice(0, 60)}»`);
      for (const line of para.split('\n')) {
        assert.ok(!/^\s*[*•–]\s/.test(line), `${id}: список должен начинаться с «- »: ${line}`);
        assert.ok(!/^\s+\S/.test(line), `${id}: лишний отступ: ${line}`);
      }
    }
    assert.ok(!/\n{3,}/.test(text), `${id}: лишние пустые строки`);
    assert.equal(text, text.trim(), `${id}: пробелы по краям`);
  }
  // в остальных строках разметки нет
  for (const [where, s] of userStrings()) {
    if (/text\)|tip\)|warn\)/.test(where)) continue;
    assert.ok(!s.includes('**'), `${where}: разметка вне текста`);
  }
});

const movesOnly = (s) => { try { return parseMoves(s).length > 0; } catch { return false; } };

test('no English words in user-facing text (only move notation)', () => {
  const MOVE = /^(?:[URFDLBM]|[xyz])2?$/;
  const ALLOWED = new Set(['F2L', 'CFOP']);
  for (const [where, s] of userStrings()) {
    for (const word of s.match(/[A-Za-z][A-Za-z0-9]*/g) || []) {
      assert.ok(MOVE.test(word) || ALLOWED.has(word), `${where}: «${word}» в «${s.slice(0, 80)}»`);
    }
    assert.ok(/[а-яё]/i.test(s) || movesOnly(s) || ALLOWED.has(s), `${where}: нет русского текста`);
  }
});

test('Russian spelling: ё where it is required, no doubled spaces', () => {
  const WRONG = [/(?<![а-яё])желт/i, /(?<![а-яё])зелен/i, /(?<![а-яё])еще(?![а-яё])/i, /перевернут(?!ь)/i,
    /(?<![а-яё])повернут(?![ьс])/i, /(?<![а-яё])развернут(?!ь)/i, /(?<![а-яё])черн/i, /(?<![а-яё])ребер(?![а-яё])/i];
  for (const [where, s] of userStrings()) {
    for (const re of WRONG) assert.ok(!re.test(s), `${where}: «${s.match(re)?.[0]}» — нужна ё`);
    assert.ok(!/ {2,}/.test(s), `${where}: двойной пробел`);
    assert.ok(!/ [,.;:!?]/.test(s), `${where}: пробел перед знаком препинания`);
    assert.ok(!/ - /.test(s), `${where}: дефис вместо тире`);
  }
});

// ---------------------------------------------------------------------------
// 3D-примеры: setup + moves дают ровно то, что написано в подписи

/** Состояния по ходу примера: [после setup, после 1-го хода, ...]. */
function frames(block) {
  const out = [applyMoves(SOLVED, block.setup)];
  for (const m of parseMoves(block.moves)) out.push(applyMove(out[out.length - 1], m));
  return out;
}
const n = (moves) => parseMoves(moves).length;

// Для каждого примера: что видно в начале, что в ключевые моменты и чем кончается;
// piece — цвета подсвеченной детали (или деталей), track — куда она должна прийти.
const EXPECT = {
  'intro-centers': {
    pieces: [['w'], ['r'], ['g'], ['y'], ['o'], ['b']],
    check(f) {
      assert.ok(isSolved(f[0]));
      const end = f.at(-1);
      assert.ok(!isSolved(end));
      assert.deepEqual(centerColors(end), centerColors(SOLVED));
    },
  },
  'intro-hold': {
    check(f) {
      assert.ok(isSolved(f.at(-1)));
      assert.equal(centerColors(f.at(-1)).U, 'y');
      assert.equal(centerColors(f.at(-1)).D, 'w');
    },
  },
  'notation-r': { check: (f) => { assert.ok(!isSolved(f[1])); assert.ok(isSolved(f.at(-1))); } },
  'notation-u': { check: (f) => { assert.ok(!isSolved(f[1])); assert.ok(isSolved(f.at(-1))); } },
  'notation-y': {
    check(f) {
      const c = centerColors(f.at(-1));
      assert.ok(isSolved(f.at(-1)));
      assert.equal(c.F, 'r');
      assert.equal(c.L, 'g');
    },
  },
  'notation-sexy6': {
    check(f) {
      for (let k = 1; k < 6; k++) assert.ok(!isSolved(f[4 * k]), `после ${k} раз`);
      assert.ok(isSolved(f.at(-1)));
    },
  },
  'daisy-middle': {
    pieces: [['w', '*']],
    check(f, piece) {
      const s = f[0];
      assert.equal(petals(s), 3);
      assert.equal(s[23], 'w'); // белым на нас, справа в среднем слое
      assert.notEqual(s[5], 'w'); // место над ним свободно
      const end = f.at(-1);
      assert.equal(petals(end), 4);
      assert.ok(sameSlot(findPiece(end, piece), EDGES[0]));
    },
  },
  'daisy-bottom': {
    pieces: [['w', '*']],
    check(f, piece) {
      const s = f[0];
      assert.equal(petals(s), 3);
      assert.equal(s[28], 'w'); // внизу спереди, белым вниз
      assert.equal(s[7], 'w'); // место над ним занято лепестком
      assert.notEqual(f[1][7], 'w'); // U освободил место
      assert.equal(petals(f[1]), 3);
      assert.equal(petals(f.at(-1)), 4);
      assert.ok(sameSlot(findPiece(f.at(-1), piece), EDGES[1]));
    },
  },
  'daisy-side': {
    pieces: [['w', '*']],
    check(f, piece) {
      const s = f[0];
      assert.equal(petals(s), 3);
      assert.equal(s[25], 'w'); // внизу, белым на нас
      assert.equal(f[1][21], 'w'); // F: в среднем слое слева, белым на нас
      assert.equal(petals(f[1]), 3); // F не сбил лепестки
      assert.equal(f[1][3], 'w'); // место над ним занято
      assert.notEqual(f[2][3], 'w'); // U освободил
      assert.equal(petals(f.at(-1)), 4);
      assert.ok(sameSlot(findPiece(f.at(-1), piece), EDGES[2]));
    },
  },
  'cross-one': {
    pieces: [['w', 'g']],
    check(f) {
      assert.equal(petals(f[0]), 4);
      assert.equal(alignedPetals(f[0]), 0);
      assert.equal(alignedPetals(f[1]), 1);
      assert.equal(f[1][7], 'w');
      assert.equal(f[1][19], 'g');
      assert.equal(f[1][22], 'g');
      const end = f.at(-1);
      assert.ok(slotSolved(end, EDGES[5]));
      assert.equal(petals(end), 3);
    },
  },
  'cross-full': {
    check(f, _p, block) {
      assert.equal(petals(f[0]), 4);
      const moves = parseMoves(block.moves);
      const side = { F: [7, 19], R: [5, 10], B: [1, 46], L: [3, 37] };
      moves.forEach((m, k) => {
        if (!m.endsWith('2') || m[0] === 'U') return;
        const [u, sd] = side[m[0]];
        assert.equal(f[k][u], 'w', `перед ${m} лепесток наверху`);
        assert.equal(f[k][sd], centerOf(f[k], sd), `перед ${m} лепесток над своим центром`);
        assert.equal(moves[k - 1][0], 'U', `перед ${m} — поворот верха`);
      });
      assert.ok(crossDone(f.at(-1)));
    },
  },
  'corners-right': {
    pieces: [['w', 'g', 'o']],
    check(f) {
      assert.ok(crossDone(f[0]));
      assert.ok(sameSlot(findPiece(f[0], 'wgo'), CORNERS[1])); // наверху слева спереди
      assert.ok(sameSlot(findPiece(f[1], 'wgo'), CORNERS[0])); // U' — над своим местом
      assert.equal(f[1][9], 'w'); // белым вправо
      const end = f.at(-1);
      assert.ok(firstCornerDone(end));
    },
  },
  'corners-up': {
    pieces: [['w', 'g', 'o']],
    check(f) {
      assert.ok(crossDone(f[0]));
      assert.ok(sameSlot(findPiece(f[0], 'wgo'), CORNERS[0]));
      assert.equal(f[0][8], 'w'); // белым вверх
      assert.ok(!slotSolved(f[4], CORNERS[4]) && !slotSolved(f[8], CORNERS[4]));
      assert.ok(firstCornerDone(f.at(-1)));
    },
  },
  'corners-front': {
    pieces: [['w', 'g', 'o']],
    check(f) {
      assert.ok(crossDone(f[0]));
      assert.ok(sameSlot(findPiece(f[0], 'wgo'), CORNERS[0]));
      assert.equal(f[0][20], 'w'); // белым на нас
      for (let k = 1; k < 5; k++) assert.ok(!slotSolved(f[4 * k], CORNERS[4]));
      assert.ok(firstCornerDone(f.at(-1)));
    },
  },
  'middle-right': {
    pieces: [['g', 'o']],
    check(f) {
      const s = f[0];
      assert.ok(firstLayerDone(s));
      assert.equal(s[19], centerOf(s, 19)); // спереди совпало с центром
      assert.equal(s[7], s[CENTERS.R]); // сверху — цвет правого центра
      assert.ok(firstLayerDone(f.at(-1)) && slotSolved(f.at(-1), EDGES[8]));
    },
  },
  'middle-left': {
    pieces: [['g', 'r']],
    check(f) {
      const s = f[0];
      assert.ok(firstLayerDone(s));
      assert.equal(s[19], centerOf(s, 19));
      assert.equal(s[7], s[CENTERS.L]);
      assert.ok(firstLayerDone(f.at(-1)) && slotSolved(f.at(-1), EDGES[9]));
    },
  },
  'middle-stuck': {
    pieces: [['g', 'o']],
    check(f) {
      const s = f[0];
      assert.ok(firstLayerDone(s));
      assert.equal(s[23], 'o'); // на своём месте, но перевёрнуто: спереди оранжевый
      assert.equal(s[12], 'g'); // справа зелёный
      const out = f[n(MR)];
      assert.equal(FACELETS[findPiece(out, 'go')[0]].face, 'U'); // вынули наверх
      const aligned = f[n(MR) + 1];
      assert.equal(aligned[19], 'g'); // над зелёным центром
      assert.equal(aligned[7], 'o'); // сверху — как правый центр
      assert.ok(firstLayerDone(f.at(-1)) && slotSolved(f.at(-1), EDGES[8]));
    },
  },
  'ycross-line': {
    pieces: [['y', '*'], ['y', '*']],
    check(f) {
      assert.ok(f2lDone(f[0]));
      assert.equal(topPattern(f[0]), 'UL+UR');
      assert.ok(yellowCross(f.at(-1)) && f2lDone(f.at(-1)));
    },
  },
  'ycross-corner': {
    pieces: [['y', '*'], ['y', '*']],
    check(f) {
      assert.ok(f2lDone(f[0]));
      assert.equal(topPattern(f[0]), 'UB+UL');
      assert.equal(topPattern(f[n(YC)]), 'UL+UR');
      assert.ok(yellowCross(f.at(-1)) && f2lDone(f.at(-1)));
    },
  },
  'ycross-dot': {
    check(f) {
      assert.ok(f2lDone(f[0]));
      assert.equal(topPattern(f[0]), 'dot');
      assert.equal(topPattern(f[n(YC)]), 'UR+UF'); // уголок справа спереди
      assert.equal(topPattern(f[n(YC) + 1]), 'UB+UL'); // U2 — сзади слева
      assert.equal(topPattern(f[2 * n(YC) + 1]), 'UL+UR');
      assert.ok(yellowCross(f.at(-1)) && f2lDone(f.at(-1)));
    },
  },
  'yedges-adjacent': {
    pieces: [['y', 'b'], ['y', 'o']],
    check(f) {
      const s = f[0];
      assert.ok(f2lDone(s) && yellowCross(s));
      assert.equal(matchedEdges(s), 'UR+UB'); // сзади и справа
      assert.equal(s[46], 'b');
      assert.equal(s[10], 'o');
      assert.equal(matchedEdges(f.at(-1)), 'UR+UF+UL+UB');
      assert.ok(f2lDone(f.at(-1)));
    },
  },
  'yedges-opposite': {
    // в setup есть поворот y, поэтому спереди здесь оранжевый центр, сзади — красный
    pieces: [['y', 'o'], ['y', 'r']],
    check(f) {
      assert.ok(f2lDone(f[0]) && yellowCross(f[0]));
      assert.equal(matchedEdges(f[0]), 'UF+UB'); // спереди и сзади
      assert.equal(matchedEdges(f[n(SUNE)]), 'UR+UF'); // спереди и справа
      assert.equal(matchedEdges(f[n(SUNE) + 1]), 'UR+UB'); // после y' — сзади и справа
      assert.equal(matchedEdges(f.at(-1)), 'UR+UF+UL+UB');
      assert.ok(f2lDone(f.at(-1)));
    },
  },
  'ycp-one': {
    pieces: [['y', 'g', 'o']],
    check(f) {
      assert.ok(f2lDone(f[0]));
      assert.equal(matchedEdges(f[0]), 'UR+UF+UL+UB');
      assert.deepEqual(cornersPlaced(f[0]), [true, false, false, false]);
      const end = f.at(-1);
      assert.deepEqual(cornersPlaced(end), [true, true, true, true]);
      assert.ok(!isSolved(end)); // некоторые углы ещё повёрнуты
      assert.equal(matchedEdges(end), 'UR+UF+UL+UB');
    },
  },
  'ycp-none': {
    check(f) {
      assert.ok(f2lDone(f[0]));
      assert.equal(matchedEdges(f[0]), 'UR+UF+UL+UB');
      assert.deepEqual(cornersPlaced(f[0]), [false, false, false, false]);
      assert.deepEqual(cornersPlaced(f[n(CP)]), [false, false, false, true]); // сзади справа
      assert.deepEqual(cornersPlaced(f[n(CP) + 1]), [true, false, false, false]); // после y — справа спереди
      assert.deepEqual(cornersPlaced(f.at(-1)), [true, true, true, true]);
    },
  },
  'yco-two': {
    pieces: [['y', 'g', 'o']],
    check(f) {
      const s = f[0];
      assert.ok(f2lDone(s));
      assert.deepEqual(cornersPlaced(s), [true, true, true, true]);
      assert.equal(s[9], 'y'); // жёлтым вправо
      const a = f[2 * n(TW)];
      assert.equal(a[8], 'y'); // после двух раз — жёлтым вверх
      assert.ok(!firstLayerDone(a)); // низ «разъехался»
      assert.equal(f[2 * n(TW) + 1][20], 'y'); // следующий угол — жёлтым на нас
      assert.ok(isSolved(f.at(-1)));
    },
  },
  'yco-three': {
    pieces: [['y', 'g', 'o']],
    check(f) {
      const step = 2 * n(TW) + 1;
      for (let k = 0; k < 3; k++) {
        assert.equal(f[k * step][9], 'y', `угол ${k + 1} — жёлтым вправо`);
        assert.equal(f[k * step + 2 * n(TW)][8], 'y', `угол ${k + 1} развёрнут`);
      }
      assert.ok(isSolved(f.at(-1)));
    },
  },
  'next-undo': { check: (f) => { assert.ok(!isSolved(f[0])); assert.ok(isSolved(f.at(-1))); } },
  'next-checker': {
    check(f, _p, block) {
      const end = f.at(-1);
      const opposite = { w: 'y', y: 'w', r: 'o', o: 'r', g: 'b', b: 'g' };
      for (let face = 0; face < 6; face++) {
        const c = end[face * 9 + 4];
        for (const k of [0, 2, 6, 8]) assert.equal(end[face * 9 + k], c);
        for (const k of [1, 3, 5, 7]) assert.equal(end[face * 9 + k], opposite[c]);
      }
      assert.ok(isSolved(applyMoves(end, block.moves)));
    },
  },
};

/** Угол бело-зелёно-оранжевый стоит на месте, крест цел и второй угол не сломан. */
function firstCornerDone(s) {
  return crossDone(s) && slotSolved(s, CORNERS[4]) && CORNERS.slice(4).filter((c) => slotSolved(s, c)).length === 2;
}

test('every cube demo has a documented expectation', () => {
  const ids = cubeBlocks().map(([, b]) => b.id);
  assert.deepEqual([...ids].sort(), Object.keys(EXPECT).sort());
});

for (const [lessonId, block] of cubeBlocks()) {
  test(`demo ${lessonId}/${block.id}: setup + moves give what the caption says`, () => {
    const exp = EXPECT[block.id];
    assert.ok(exp, block.id);
    const f = frames(block);
    // Подсветка: ровно целые детали в состоянии после setup, с ожидаемыми цветами.
    let piece = null;
    if (exp.pieces) {
      assert.ok(block.highlight, `${block.id}: нужна подсветка`);
      const groups = [];
      const rest = new Set(block.highlight);
      for (const slot of [...CORNERS, ...EDGES, ...Object.values(CENTERS).map((i) => [i])]) {
        if (slot.every((i) => rest.has(i))) {
          groups.push(slot);
          for (const i of slot) rest.delete(i);
        }
      }
      assert.equal(rest.size, 0, `${block.id}: подсветка не по целым деталям`);
      assert.equal(groups.length, exp.pieces.length, `${block.id}: число подсвеченных деталей`);
      const got = groups.map((g) => g.map((i) => f[0][i]));
      for (const want of exp.pieces) {
        const idx = got.findIndex((cols) => cols.length === want.length
          && want.every((c) => c === '*' || cols.includes(c)));
        assert.ok(idx >= 0, `${block.id}: нет подсвеченной детали ${want.join('')}, есть ${got.map((g) => g.join('')).join(' ')}`);
        if (!piece) piece = got[idx];
        got.splice(idx, 1);
      }
    } else {
      assert.equal(block.highlight, undefined, `${block.id}: подсветка без ожиданий`);
    }
    exp.check(f, piece, block);
  });
}

// ---------------------------------------------------------------------------
// Утверждения из текстов уроков, проверенные на модели

test('notation lesson: physical description of every move is true', () => {
  const after = (m) => applyMove(SOLVED, m);
  const moved = (m, from, to) => from.every((i, k) => after(m)[to[k]] === SOLVED[i]);
  // R — правую от себя (вверх): правый столбец спереди уходит наверх; R' — вниз
  assert.ok(moved('R', [20, 23, 26], [2, 5, 8]));
  assert.ok(moved("R'", [20, 23, 26], [29, 32, 35]));
  // L — левую на себя (вниз); L' — вверх
  assert.ok(moved('L', [18, 21, 24], [27, 30, 33]));
  assert.ok(moved("L'", [18, 21, 24], [0, 3, 6]));
  // U — верх влево; U' — вправо; U2 — пол-оборота
  assert.ok(moved('U', [18, 19, 20], [36, 37, 38]));
  assert.ok(moved("U'", [18, 19, 20], [9, 10, 11]));
  assert.ok(moved('U2', [18, 19, 20], [45, 46, 47]));
  assert.equal(after('U2'), applyMoves(SOLVED, "U' U'"));
  // D — низ вправо; D' — влево
  assert.ok(moved('D', [24, 25, 26], [15, 16, 17]));
  assert.ok(moved("D'", [24, 25, 26], [42, 43, 44]));
  // F — по часовой: верх уходит вправо; F' — влево
  assert.ok(moved('F', [6, 7, 8], [9, 12, 15]));
  assert.ok(moved("F'", [6, 7, 8], [44, 41, 38]));
  // B — спереди видно, как верх уходит влево; B' — вправо
  assert.ok(moved('B', [0, 1, 2], [42, 39, 36]));
  assert.ok(moved("B'", [0, 1, 2], [11, 14, 17]));
  // M — как L: передний средний столбец уходит вниз
  assert.ok(moved('M', [19, 22, 25], [28, 31, 34]));
  assert.ok(moved("M'", [19, 22, 25], [1, 4, 7]));
  // x — как R: перед наверх; y — как U: перед влево; z — как F: верх вправо; со штрихом — обратно
  assert.equal(centerColors(after('x')).U, 'g');
  assert.equal(centerColors(after("x'")).D, 'g');
  assert.equal(centerColors(after('y')).L, 'g');
  assert.equal(centerColors(after("y'")).R, 'g');
  assert.equal(centerColors(after('z')).R, 'w');
  assert.equal(centerColors(after("z'")).L, 'w');
  // «как R», «как U'» и т. п.: поворот кубика двигает соседний с гранью слой так же
  for (const [rot, face] of [['x', 'R'], ['y', 'U'], ['z', 'F']]) {
    for (const suf of ['', "'"]) {
      const a = after(rot + suf);
      const b = after(face + suf);
      for (const f of FACELETS) if (b[f.i] !== SOLVED[f.i]) assert.equal(a[f.i], b[f.i], rot + suf);
    }
  }
  // двойные повороты — два одинаковых четвертных, в любую сторону
  for (const f of ['R', 'L', 'U', 'D', 'F', 'B', 'M', 'x', 'y', 'z']) {
    assert.equal(after(f + '2'), applyMoves(SOLVED, `${f} ${f}`));
    assert.equal(after(f + '2'), applyMoves(SOLVED, `${f}' ${f}'`));
  }
  // x2 — верх и низ, перед и зад меняются; y2 — к вам задняя грань; z2 — вверх ногами, перед на месте
  const swapped = (m) => centerColors(after(m));
  assert.deepEqual(swapped('x2'), { U: 'y', D: 'w', F: 'b', B: 'g', R: 'r', L: 'o' });
  assert.deepEqual(swapped('y2'), { U: 'w', D: 'y', F: 'b', B: 'g', R: 'o', L: 'r' });
  assert.deepEqual(swapped('z2'), { U: 'y', D: 'w', F: 'g', B: 'b', R: 'o', L: 'r' });
  // «как R2», «как U2», «как F2»: соседний с гранью слой двигается так же
  for (const [rot, face] of [['x2', 'R2'], ['y2', 'U2'], ['z2', 'F2']]) {
    const a = after(rot);
    const b = after(face);
    for (const f of FACELETS) if (b[f.i] !== SOLVED[f.i]) assert.equal(a[f.i], b[f.i], rot);
  }
  // все ходы шпаргалки покрыты проверками выше
  const checked = ['R', "R'", 'L', "L'", 'U', "U'", 'D', "D'", 'F', "F'", 'B', "B'", 'M', "M'",
    'x', "x'", 'y', "y'", 'z', "z'", 'R2', 'L2', 'U2', 'D2', 'F2', 'B2', 'M2', 'x2', 'y2', 'z2'];
  for (const m of NOTATION.map((x) => x.move)) assert.ok(checked.includes(m), m);
});

test('intro facts: pieces and colour scheme', () => {
  assert.equal(Object.keys(CENTERS).length, 6);
  assert.equal(EDGES.length, 12);
  assert.equal(CORNERS.length, 8);
  const c = centerColors(SOLVED);
  const opposite = [[c.U, c.D], [c.R, c.L], [c.F, c.B]].map((p) => p.sort().join(''));
  assert.deepEqual(opposite.sort(), ['bg', 'or', 'wy']);
  // ходы граней не двигают центры
  const s = applyMoves(SOLVED, "R U F' L D' B2");
  assert.deepEqual(centerColors(s), c);
});

test('undo facts: inverse moves in reverse order', () => {
  assert.equal(movesToString(invertMoves(SEXY)), "U R U' R'");
  assert.equal(movesToString(invertMoves('R U F')), "F' U' R'");
  assert.ok(isSolved(applyMoves(SOLVED, SEXY + ' ' + invertMoves(SEXY).join(' '))));
  assert.ok(isSolved(applyMoves(SOLVED, rep(SEXY, 6))));
  assert.ok(isSolved(applyMoves(SOLVED, rep(TW, 6))));
});

test('daisy rules: how each white edge reaches the top white up', () => {
  // Метки вместо цветов: W — белая наклейка ребра, Q — вторая.
  const probe = (marks) => {
    const out = Array(54).fill('.');
    for (const [i, c] of Object.entries(marks)) out[i] = c;
    return out.join('');
  };
  const faceOf = (s, mark) => FACELETS[s.indexOf(mark)].face;
  // Средний слой: крутим грань, на которой нет белой наклейки, в сторону подъёма.
  for (const slot of EDGES.slice(8)) { // FR FL BL BR
    for (const whiteAt of slot) {
      const other = slot.find((i) => i !== whiteAt);
      const s = probe({ [whiteAt]: 'W', [other]: 'Q' });
      const face = FACELETS[other].face; // грань без белой наклейки
      const lifts = [face, face + "'"].filter((m) => faceOf(applyMove(s, m), 'Q') === 'U' || faceOf(applyMove(s, m), 'W') === 'U');
      assert.equal(lifts.length, 1, `${slot}: белый на ${whiteAt}`);
      assert.equal(faceOf(applyMove(s, lifts[0]), 'W'), 'U', `${lifts[0]}: белым вверх`);
      // поворот грани с белой наклейкой тоже поднимает ребро, но белым вбок
      const wface = FACELETS[whiteAt].face;
      for (const m of [wface, wface + "'"]) {
        const t = applyMove(s, m);
        if (faceOf(t, 'Q') === 'U') assert.notEqual(faceOf(t, 'W'), 'U');
      }
    }
  }
  // Внизу белым вниз: двойной поворот этой грани поднимает ребро белым вверх.
  for (const [d, side] of EDGES.slice(4, 8)) {
    const face = FACELETS[side].face;
    assert.equal(faceOf(applyMove(probe({ [d]: 'W', [side]: 'Q' }), face + '2'), 'W'), 'U', `${face}2`);
  }
  // Белым вбок (внизу или наверху): один поворот этой грани уводит ребро в средний слой.
  for (const [ud, side] of EDGES.slice(0, 8)) {
    const face = FACELETS[side].face;
    for (const m of [face, face + "'"]) {
      const t = applyMove(probe({ [side]: 'W', [ud]: 'Q' }), m);
      const slot = EDGES.findIndex((e) => e.includes(t.indexOf('W')));
      assert.ok(slot >= 8, `${m}: ребро в среднем слое`);
    }
  }
});

test('corners rules: пиф-паф 1/3/5 times by where white looks, the rest of the bottom stays', () => {
  // Угол над своим местом справа спереди (остальное собрано): белым вправо, вверх, на нас.
  const cases = { 9: 1, 8: 3, 20: 5 };
  for (const [sticker, times] of Object.entries(cases)) {
    let found = 0;
    for (let k = 1; k <= 5; k++) {
      const s = applyMoves(Y0, rep(invertMoves(SEXY).join(' '), k));
      if (!sameSlot(findPiece(s, 'wgo'), CORNERS[0]) || s[Number(sticker)] !== 'w') continue;
      found++;
      for (let j = 1; j <= 5; j++) {
        const t = applyMoves(s, rep(SEXY, j));
        assert.equal(slotSolved(t, CORNERS[4]), j === times, `белый на ${sticker}, ${j} раз`);
      }
    }
    assert.equal(found, 1, `случай ${sticker}`);
  }
  // Пиф-паф не трогает в нижнем слое ничего, кроме угла справа спереди.
  for (let j = 1; j <= 5; j++) {
    const t = applyMoves(Y0, rep(SEXY, j));
    assert.ok(crossDone(t));
    for (const c of [CORNERS[5], CORNERS[6], CORNERS[7]]) assert.ok(slotSolved(t, c));
  }
  // Один пиф-паф поднимает угол снизу справа спереди наверх, прямо над тем же местом.
  assert.ok(sameSlot(findPiece(applyMoves(Y0, SEXY), 'wgo'), CORNERS[0]));
});

test('middle layer rules: formulas insert the front-top edge, «Ребро вправо» lifts a stuck edge', () => {
  const r = applyMoves(Y0, invertMoves(MR));
  assert.equal(r[19], 'g');
  assert.equal(r[7], r[CENTERS.R]);
  const l = applyMoves(Y0, invertMoves(ML));
  assert.equal(l[19], 'g');
  assert.equal(l[7], l[CENTERS.L]);
  for (const s of [applyMoves(Y0, MR), applyMoves(Y0, ML)]) assert.ok(firstLayerDone(s));
  const out = applyMoves(Y0, MR);
  assert.equal(FACELETS[findPiece(out, 'go')[0]].face, 'U');
});

// Случайные состояния с собранными первыми двумя слоями (только из настоящих ходов).
const YMAP = { R: 'B', F: 'R', L: 'F', B: 'L', U: 'U', D: 'D' };
function conjY(moves, k) {
  let list = parseMoves(moves);
  for (let i = 0; i < k; i++) list = list.map((m) => YMAP[m[0]] + m.slice(1));
  return list.join(' ');
}
const all4 = (m) => [0, 1, 2, 3].map((k) => conjY(m, k));
const TWIST2 = rep(TW, 2) + ' U ' + rep(TW, 4) + " U'";
const LL_WORDS = ['U', "U'", 'U2', ...all4(SUNE), ...all4("R U2 R' U' R U' R'"), ...all4(CP), ...all4(TWIST2), ...all4(YC)];
function randomLL(rng, words = LL_WORDS, count = 6) {
  const list = [];
  for (let i = 0; i < count; i++) list.push(words[Math.floor(rng() * words.length)]);
  return applyMoves(Y0, list.join(' '));
}
const ROT = ['', 'U', 'U2', "U'"];
const withU = (s, u) => (u ? applyMoves(s, u) : s);

test('yellow cross: what F R U R\' U\' F\' does to each picture on top', () => {
  const expected = {
    dot: 'UR+UF', // точка → уголок справа спереди
    'UB+UL': 'UL+UR', // уголок сзади слева → горизонтальная палочка
    'UL+UR': 'UB+UL+UR+UF', // горизонтальная палочка → крест
    'UB+UF': 'dot', // вертикальная палочка → точка
    'UB+UR': 'UB+UR', // уголок сзади справа — без изменений
    'UL+UF': 'UL+UF', // уголок спереди слева — без изменений
    'UR+UF': 'UB+UF', // уголок справа спереди → вертикальная палочка
    'UB+UL+UR+UF': 'UB+UL', // крест ломается в уголок
  };
  const seen = new Set();
  const rng = mulberry32(11);
  for (let k = 0; k < 600; k++) {
    const s = randomLL(rng);
    assert.ok(f2lDone(s));
    const p = topPattern(s);
    seen.add(p);
    assert.equal(topPattern(applyMoves(s, YC)), expected[p], p);
  }
  assert.equal(seen.size, 8);
});

test('yellow edges: at least two always match, adjacent pair is fixed from back+right only', () => {
  const rng = mulberry32(12);
  const oriented = LL_WORDS.filter((w) => !all4(YC).includes(w));
  let adjacent = 0;
  let opposite = 0;
  for (let k = 0; k < 800; k++) {
    const s = randomLL(rng, oriented);
    assert.ok(yellowCross(s));
    const counts = ROT.map((u) => matchedEdges(withU(s, u)));
    const best = Math.max(...counts.map((p) => (p === 'none' ? 0 : p.split('+').length)));
    assert.ok(best >= 2, 'хотя бы два совпадают');
    assert.ok(counts.every((p) => p.split('+').length !== 3), 'ровно три не бывает');
    const p = matchedEdges(s);
    const fixedBySune = ROT.some((u) => matchedEdges(withU(applyMoves(s, SUNE), u)) === 'UR+UF+UL+UB');
    if (p === 'UR+UB') {
      adjacent++;
      assert.equal(matchedEdges(applyMoves(s, SUNE + ' U')), 'UR+UF+UL+UB');
    } else if (['UR+UF', 'UF+UL', 'UL+UB'].includes(p)) {
      assert.ok(!fixedBySune, `соседние ${p} не исправляются`);
    } else if (p === 'UF+UB' || p === 'UR+UL') {
      opposite++;
      const after = ROT.map((u) => matchedEdges(withU(applyMoves(s, SUNE), u)));
      assert.ok(after.some((q) => ['UR+UF', 'UF+UL', 'UL+UB', 'UR+UB'].includes(q)), 'становятся соседними');
      assert.ok(!after.includes('UR+UF+UL+UB'));
    }
  }
  assert.ok(adjacent > 10 && opposite > 10);
});

test('yellow corners: placed count is 0, 1 or 4; formula keeps front-right corner and fixes in 1–2 tries', () => {
  // Сама формула не трогает угол справа спереди сверху, рёбра и первые два слоя.
  const s0 = applyMoves(Y0, CP);
  assert.ok(slotSolved(s0, CORNERS[0]) && f2lDone(s0));
  assert.equal(matchedEdges(s0), 'UR+UF+UL+UB');
  const rng = mulberry32(13);
  const words = ['U2', ...all4(CP), ...all4(TWIST2), ...all4('U ' + SUNE + ' U ' + SUNE)];
  let none = 0;
  let one = 0;
  for (let k = 0; k < 800; k++) {
    let s = randomLL(rng, words, 5);
    const u = ROT.find((r) => matchedEdges(withU(s, r)) === 'UR+UF+UL+UB');
    if (u === undefined) continue;
    s = withU(s, u);
    const placed = cornersPlaced(s).filter(Boolean).length;
    assert.ok([0, 1, 4].includes(placed), `на местах ${placed}`);
    if (placed === 0) {
      none++;
      for (const y of ['', 'y', 'y2', "y'"]) {
        const t = applyMoves(s, (y ? y + ' ' : '') + CP);
        assert.equal(cornersPlaced(t).filter(Boolean).length, 1, 'после одной формулы — ровно один');
      }
    }
    if (placed === 1 && cornersPlaced(s)[0]) {
      one++;
      const once = cornersPlaced(applyMoves(s, CP)).every(Boolean);
      const twice = cornersPlaced(applyMoves(s, CP + ' ' + CP)).every(Boolean);
      assert.ok(once || twice);
    }
  }
  assert.ok(none > 5 && one > 5);
});

test("yellow corners orient: R' D' R D twice for yellow right, four times for yellow front", () => {
  const inv = invertMoves(TW).join(' ');
  const right = applyMoves(Y0, rep(inv, 2));
  assert.equal(right[9], 'y');
  assert.ok(isSolved(applyMoves(right, rep(TW, 2))));
  const front = applyMoves(Y0, rep(inv, 4));
  assert.equal(front[20], 'y');
  assert.ok(isSolved(applyMoves(front, rep(TW, 4))));
  // После первого повтора наверху справа спереди оказывается белый угол снизу.
  const once = applyMoves(Y0, TW);
  assert.ok(findPiece(once, 'wgo') && sameSlot(findPiece(once, 'wgo'), CORNERS[0]));
  // Нечётное число повторов оставляет жёлтый угол внизу.
  for (const k of [1, 3, 5]) assert.ok(FACELETS[findPiece(applyMoves(Y0, rep(TW, k)), 'ygo')[0]].face === 'D');
});
