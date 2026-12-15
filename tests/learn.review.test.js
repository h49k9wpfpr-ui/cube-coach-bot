// Офлайн-тесты демонстраций на экранах обучения (webapp/js/screens/_learn-demos.js, без DOM):
//  - каждая формула показывается с кубика, который подходит под её «Когда» (как её делают
//    на самом деле), и в конце кубик собран жёлтым вверх — подпись «кубик собран» правдива;
//  - «Разворот угла» — два повтора (жёлтый смотрит вправо), «Жёлтые рёбра» — рёбра совпали
//    сзади и справа, после формулы U;
//  - примеру урока, где подсвеченная деталь сзади («синее сзади»), дана кнопка вида сзади,
//    и с этого вида деталь действительно видна.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLVED, FACELETS, CENTERS, idx, applyMoves, parseMoves, cornerColors, isSolved,
} from '../webapp/js/cube/model.js';
import { facing, DEFAULT_VIEW } from '../webapp/js/render/cube3d.js';
import { ALGORITHMS } from '../webapp/js/content/algorithms.js';
import { LESSONS, trackHighlight } from '../webapp/js/content/lessons.js';
import { currentStage, stageDone } from '../webapp/js/cube/solver-beginner.js';
import {
  YELLOW_UP, algDemo, demoPlace, figureView, FIGURE_VIEWS,
} from '../webapp/js/screens/_learn-demos.js';

const center = (s, f) => s[CENTERS[f]];
/** Верхняя наклейка бокового ребра верхнего слоя (средняя в верхнем ряду грани). */
const sideTop = (s, f) => s[idx(f, 0, 1)];
const matches = (s, f) => sideTop(s, f) === center(s, f);
const cornerIn = (s, slot, faces) => new Set(cornerColors(s, slot)).size === 3
  && faces.every((f) => cornerColors(s, slot).includes(center(s, f)));
const yellowCross = (s) => [1, 3, 5, 7].every((i) => s[i] === center(s, 'U'));
const whiteCross = (s) => [28, 30, 32, 34].every((i) => s[i] === center(s, 'D'))
  && ['F', 'R', 'B', 'L'].every((f) => s[idx(f, 2, 1)] === center(s, f));

/**
 * «Когда» каждой формулы — проверка начала демонстрации. Новая формула без правила здесь
 * уронит тест: её демонстрацию тоже нужно сверить с текстом.
 */
const WHEN = {
  // «Белый угол стоит над своим местом справа спереди» — белым вправо: один пиф-паф.
  sexy: (s, d) => {
    assert.ok(whiteCross(s), 'белый крест внизу собран');
    assert.ok(cornerColors(s, 0).includes('w'), 'белый угол справа спереди сверху');
    assert.ok(cornerIn(s, 0, ['D', 'F', 'R']), 'угол — над своим местом');
    assert.equal(s[idx('R', 0, 0)], 'w', 'белая наклейка смотрит вправо (1 раз)');
    assert.equal(d.times, 1);
  },
  // «Ребро наверху совпадает цветом с передним центром, а его верхний цвет — с правым».
  'middle-right': (s) => {
    assert.equal(s[idx('F', 0, 1)], center(s, 'F'));
    assert.equal(s[idx('U', 2, 1)], center(s, 'R'));
  },
  'middle-left': (s) => {
    assert.equal(s[idx('F', 0, 1)], center(s, 'F'));
    assert.equal(s[idx('U', 2, 1)], center(s, 'L'));
  },
  // «Палочка (держите горизонтально)»: жёлтые рёбра слева и справа, спереди и сзади — нет.
  'yellow-cross': (s) => {
    const y = center(s, 'U');
    assert.ok(s[idx('U', 1, 0)] === y && s[idx('U', 1, 2)] === y, 'горизонтальная палочка');
    assert.ok(s[idx('U', 0, 1)] !== y && s[idx('U', 2, 1)] !== y, 'не крест');
  },
  // «Сзади и справа… затем U».
  'yellow-edges': (s, d) => {
    assert.ok(yellowCross(s), 'жёлтый крест есть');
    assert.equal(currentStage(s), 'yellowEdges');
    assert.ok(matches(s, 'B') && matches(s, 'R'), 'совпали рёбра сзади и справа');
    assert.ok(!matches(s, 'F') && !matches(s, 'L'), 'спереди и слева — нет');
    assert.deepEqual(d.after, ['U'], 'после формулы — U');
    assert.equal(d.times, 1);
  },
  // «Держите правильный угол справа спереди сверху. Остальные три поменяются по кругу».
  'yellow-corners-pos': (s) => {
    assert.ok(['F', 'R', 'B', 'L'].every((f) => matches(s, f)), 'жёлтые рёбра собраны');
    assert.ok(cornerIn(s, 0, ['U', 'F', 'R']), 'угол справа спереди — на своём месте');
    assert.ok(!cornerIn(s, 1, ['U', 'F', 'L']) && !cornerIn(s, 2, ['U', 'L', 'B']) && !cornerIn(s, 3, ['U', 'B', 'R']),
      'три других — не на местах');
  },
  // «Неправильный угол справа спереди сверху. Повторяйте по 2 раза» — жёлтый смотрит вправо.
  'yellow-corners-orient': (s, d) => {
    const y = center(s, 'U');
    assert.ok(cornerIn(s, 0, ['U', 'F', 'R']), 'жёлтый угол справа спереди сверху');
    assert.equal(s[idx('R', 0, 0)], y, 'жёлтый смотрит вправо');
    assert.equal(d.times, 2, 'формула 2 раза');
    assert.deepEqual(d.after, []);
    // После первого раза — «наверху белый угол», низ разобран; после второго — всё собрано.
    const half = applyMoves(d.start, d.moves.slice(0, d.formula.length));
    assert.ok(cornerColors(half, 0).includes('w'), 'после первого раза наверху белый угол');
    assert.ok(!isSolved(half), 'после первого раза кубик ещё не собран');
    assert.ok(!stageDone(d.start, 'corners'), 'низ в начале разобран (подпись говорит об этом)');
  },
};

test('каждая формула: начало — по её «Когда», в конце кубик собран жёлтым вверх', () => {
  assert.deepEqual(Object.keys(WHEN).sort(), ALGORITHMS.map((a) => a.id).sort(), 'правило «Когда» есть у каждой формулы');
  for (const alg of ALGORITHMS) {
    const d = algDemo(alg);
    const formula = parseMoves(alg.moves);
    assert.deepEqual(d.formula, formula, `${alg.id}: фишки — сама формула`);
    const expect = [];
    for (let k = 0; k < d.times; k++) expect.push(...formula);
    expect.push(...d.after);
    assert.deepEqual(d.moves, expect, `${alg.id}: формула × ${d.times}, затем ${d.after.join(' ')}`);
    assert.equal(applyMoves(d.start, d.moves), YELLOW_UP, `${alg.id}: в конце кубик собран жёлтым вверх`);
    assert.notEqual(d.start, YELLOW_UP, `${alg.id}: в начале кубик не собран`);
    assert.equal(center(d.start, 'U'), 'y', `${alg.id}: жёлтый центр сверху`);
    WHEN[alg.id](d.start, d);
    if (d.note) assert.ok(/собран|соберётся/.test(d.note), `${alg.id}: подпись говорит, что будет в конце`);
    if (d.view) assert.ok(FIGURE_VIEWS[d.view], `${alg.id}: вид ${d.view}`);
  }
});

test('«Жёлтые рёбра»: после формулы все рёбра сдвинуты на одно, U ставит их на места', () => {
  const d = algDemo(ALGORITHMS.find((a) => a.id === 'yellow-edges'));
  const body = applyMoves(d.start, d.formula);
  assert.ok(['F', 'R', 'B', 'L'].every((f) => !matches(body, f)), 'до U ни одно не совпало');
  assert.ok(['F', 'R', 'B', 'L'].every((f) => matches(applyMoves(body, ['U']), f)), 'после U совпали все');
  // Заднее ребро с обычного вида не видно — кнопка вида сзади, и оттуда видны оба ребра.
  assert.equal(d.view, 'backRight');
  const v = FIGURE_VIEWS[d.view].view;
  assert.ok(facing(v, [0, 0, -1]) > 0.3 && facing(v, [1, 0, 0]) > 0.3, 'видны зад и право');
  assert.equal(d.afterHint, 'верх влево');
});

test('demoPlace: повтор, фишка формулы и ход «после»', () => {
  const orient = algDemo(ALGORITHMS.find((a) => a.id === 'yellow-corners-orient'));
  assert.deepEqual(demoPlace(orient, 0), { rep: 1, chip: 0, after: null, done: false });
  assert.deepEqual(demoPlace(orient, 3), { rep: 1, chip: 3, after: null, done: false });
  assert.deepEqual(demoPlace(orient, 4), { rep: 2, chip: 0, after: null, done: false });
  assert.deepEqual(demoPlace(orient, 8), { rep: 2, chip: null, after: null, done: true });
  assert.deepEqual(demoPlace(orient, 99), demoPlace(orient, 8));
  const edges = algDemo(ALGORITHMS.find((a) => a.id === 'yellow-edges'));
  assert.deepEqual(demoPlace(edges, 6), { rep: 1, chip: 6, after: null, done: false });
  assert.deepEqual(demoPlace(edges, 7), { rep: 1, chip: null, after: 0, done: false });
  assert.deepEqual(demoPlace(edges, 8), { rep: 1, chip: null, after: null, done: true });
  const sexy = algDemo(ALGORITHMS.find((a) => a.id === 'sexy'));
  assert.deepEqual(demoPlace(sexy, 4), { rep: 1, chip: null, after: null, done: true });
});

test('виды примеров урока: снизу, сзади справа, сзади слева', () => {
  for (const [name, v] of Object.entries(FIGURE_VIEWS)) {
    assert.ok(facing({ ...DEFAULT_VIEW, ...v.view }, v.normal) > 0.3, `${name}: грань видна`);
    assert.ok(facing({ ...DEFAULT_VIEW, ...v.home }, v.normal) < 0, `${name}: обычный вид — грань не видна`);
    assert.ok(facing({ ...DEFAULT_VIEW, ...v.view }, [0, 1, 0]) !== 0, `${name}: вид — не ребром`);
  }
  const byId = {};
  for (const l of LESSONS) {
    for (const b of l.blocks) {
      if (b.type !== 'cube') continue;
      const start = applyMoves(SOLVED, b.setup || '');
      const moves = parseMoves(b.moves || '');
      const frames = b.highlight ? trackHighlight(b.highlight, moves) : null;
      const view = figureView(start, moves, frames);
      byId[b.id] = view;
      // Подсвеченная в начале деталь сзади — есть кнопка вида сзади, и каждая подсвеченная
      // наклейка видна с обычного вида или с этого.
      if (frames && frames[0].some((i) => FACELETS[i].face === 'B') && view !== 'below') {
        assert.ok(view === 'backRight' || view === 'backLeft', `${b.id}: нет вида сзади`);
        const v = { ...DEFAULT_VIEW, ...FIGURE_VIEWS[view].view };
        for (const i of frames[0]) {
          const n = FACELETS[i].normal;
          assert.ok(facing(v, n) > 0.3 || facing(DEFAULT_VIEW, n) > 0.3, `${b.id}: наклейку ${i} не видно ни спереди, ни с вида ${view}`);
        }
        assert.ok(frames[0].filter((i) => FACELETS[i].face === 'B').every((i) => facing(v, FACELETS[i].normal) > 0.3),
          `${b.id}: с вида ${view} не видно задней наклейки`);
      }
    }
  }
  assert.equal(byId['yedges-adjacent'], 'backRight', '«синее сзади и оранжевое справа»');
  assert.equal(byId['yedges-opposite'], 'backRight', '«спереди и сзади»');
  assert.equal(byId['ycross-corner'], 'backLeft', '«уголок сзади слева»');
  assert.equal(byId['daisy-bottom'], 'below', '«загляните под кубик»');
  for (const id of ['middle-right', 'middle-left', 'middle-stuck', 'ycross-line', 'ycp-one', 'notation-r']) {
    assert.equal(byId[id], null, `${id}: всё видно и так`);
  }
});
