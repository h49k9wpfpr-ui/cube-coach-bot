// Дополнительные (состязательные) проверки учебных материалов: то, что основной набор
// tests/content.test.js не ловит. Разметка — так, как её разбирает renderMarkup (по строкам),
// подсветка, которая едет вместе с деталью, словесные описания формул, сверка примеров
// с решателем, честность викторин и полнота шпаргалки.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LESSONS, LESSON_BY_ID, NOTATION, TIPS, GLOSSARY, trackHighlight,
} from '../webapp/js/content/lessons.js';
import { ALGORITHMS } from '../webapp/js/content/algorithms.js';
import {
  SOLVED, CENTERS, CORNERS, EDGES, applyMove, applyMoves, parseMoves, invertMoves,
  mulberry32, randomState, ALL_FACE_TURNS,
} from '../webapp/js/cube/model.js';

const STAGE_IDS = ['daisy', 'cross', 'corners', 'middle', 'yellowCross', 'yellowEdges',
  'yellowCornersPos', 'yellowCornersOrient'];

const blocksOf = (type) => LESSONS.flatMap((l) => l.blocks.filter((b) => b.type === type).map((b) => [l, b]));
const markupBlocks = () => LESSONS.flatMap((l) => l.blocks
  .filter((b) => ['text', 'tip', 'warn'].includes(b.type)).map((b) => [l.id, b.text]));

/** Все строки, которые видит пользователь. */
function userStrings() {
  const out = [];
  for (const l of LESSONS) {
    out.push(l.title, l.subtitle);
    for (const b of l.blocks) {
      for (const k of ['text', 'caption', 'question', 'explain']) if (typeof b[k] === 'string') out.push(b[k]);
      if (Array.isArray(b.options)) out.push(...b.options);
    }
  }
  for (const n of NOTATION) out.push(n.title, n.text);
  out.push(...TIPS);
  for (const g of GLOSSARY) out.push(g.term, g.text);
  return out;
}

// ---------------------------------------------------------------------------
// Разметка: renderMarkup (core/ui.js) разбирает **жирный** по строкам, а список
// собирает в один <ul>, только если весь абзац состоит из пунктов.

test('markup: bold is balanced on every line, not just in a paragraph', () => {
  for (const [id, text] of markupBlocks()) {
    for (const line of text.split('\n')) {
      assert.equal((line.match(/\*\*/g) || []).length % 2, 0, `${id}: «${line}»`);
      assert.ok(!/\*\*\s|\s\*\*(?=[,.;:!?]|$)/.test(line.replace(/\*\*[^*]+\*\*/g, (m) => m.replace(/\*\*/g, ''))),
        `${id}: пробел внутри **…**: «${line}»`);
      assert.ok(!line.includes('`'), `${id}: обратные кавычки не используются`);
    }
  }
});

test('markup: a list is a paragraph of its own (one <ul>, not one per item)', () => {
  for (const [id, text] of markupBlocks()) {
    for (const para of text.split(/\n\s*\n/)) {
      const lines = para.split('\n');
      const bullets = lines.filter((x) => /^- /.test(x)).length;
      assert.ok(bullets === 0 || bullets === lines.length,
        `${id}: в абзаце «${lines[0].slice(0, 50)}» смешаны текст и пункты — отделите список пустой строкой`);
      if (bullets) assert.ok(bullets >= 2, `${id}: список из одного пункта`);
    }
  }
});

test('text: no Latin homoglyphs inside Russian words, no stray characters', () => {
  for (const s of userStrings()) {
    assert.ok(!/[A-Za-z][а-яё]|[а-яё][A-Za-z]/i.test(s), `латиница внутри слова: «${s.slice(0, 80)}»`);
    assert.ok(!/[ ​ ’‘“”"]/.test(s), `посторонний символ: «${s.slice(0, 80)}»`);
    assert.ok(!/\.\.\./.test(s), `три точки вместо «…»: «${s.slice(0, 80)}»`);
  }
});

// ---------------------------------------------------------------------------
// Формулы в тексте и их описание «руками»

const HAND = {
  'правую от себя': 'R', 'правую на себя': "R'", 'левую на себя': 'L', 'левую от себя': "L'",
  'верх влево': 'U', 'верх вправо': "U'", 'верх два раза': 'U2', 'низ вправо': 'D', 'низ влево': "D'",
  'переднюю по часовой': 'F', 'переднюю против часовой': "F'", 'пиф-паф': "R U R' U'",
};
const sameMoves = (a, b) => parseMoves(a).join(' ') === parseMoves(b).join(' ');

test('every move-by-move description in words spells a real algorithm, and every algorithm has one', () => {
  const phrase = `(?:${Object.keys(HAND).sort((a, b) => b.length - a.length).join('|')})`;
  const chain = new RegExp(`${phrase}(?:(?: — |, )${phrase}){2,}`, 'gi');
  const described = new Set();
  for (const l of LESSONS) {
    for (const b of l.blocks) {
      for (const k of ['text', 'caption', 'explain']) {
        if (!b[k]) continue;
        for (const [words] of b[k].matchAll(chain)) {
          const moves = words.toLowerCase().split(/ — |, /).map((w) => HAND[w]).join(' ');
          const alg = ALGORITHMS.find((a) => sameMoves(a.moves, moves));
          assert.ok(alg, `${l.id}: «${words}» = ${moves} — такой формулы нет`);
          described.add(alg.id);
          // описание стоит в том же уроке, где карточка формулы (или пиф-паф в нотации)
          const cards = l.blocks.filter((x) => x.type === 'alg').map((x) => x.id);
          assert.ok(cards.includes(alg.id) || (l.id === 'notation' && alg.id === 'sexy'), `${l.id}: ${alg.id}`);
        }
      }
    }
  }
  for (const a of ALGORITHMS) assert.ok(described.has(a.id), `нет описания руками для ${a.id}`);
});

test('formulas quoted in text are real algorithms, their inverses or the undo example', () => {
  const known = [...ALGORITHMS.map((a) => a.moves), ...ALGORITHMS.map((a) => invertMoves(a.moves).join(' ')),
    'R U F', "F' U' R'", "R' U' F'"];
  const seq = /(?<![A-Za-z0-9'])[URFDLBMxyz]['2]?(?: [URFDLBMxyz]['2]?){2,}(?![A-Za-z0-9])/g;
  let count = 0;
  for (const s of userStrings()) {
    for (const [m] of s.matchAll(seq)) {
      count++;
      assert.ok(known.some((k) => sameMoves(k, m)), `«${m}» в «${s.slice(0, 60)}»`);
    }
  }
  assert.ok(count >= 10);
  // «R U R' U' отменяется формулой U R U' R'» и пример отмены R U F
  assert.equal(applyMoves(applyMoves(SOLVED, "R U R' U'"), "U R U' R'"), SOLVED);
  assert.notEqual(applyMoves(applyMoves(SOLVED, 'R U F'), "R' U' F'"), SOLVED); // неверный вариант викторины
});

// Какой ход примера назван в подписи: номер хода в moves (s — номер в setup) по порядку
// упоминаний. Подпись «U' ставит его…» обязана говорить именно о ходе, который делает это.
const CAPTION_MOVES = {
  'notation-r': [0, 1], 'notation-u': [0, 1], 'notation-y': [0],
  'daisy-middle': [0], 'daisy-bottom': [0, 1], 'daisy-side': [0, 1, 2], 'cross-one': [0, 1],
  'corners-right': [0], 'middle-stuck': [8], 'ycross-dot': [6],
  'yedges-adjacent': [7], 'yedges-opposite': [7, 15], 'ycp-none': [8],
  'yco-two': [0, 1, 2, 3, 8], 'yco-three': [0, 1, 2, 3],
  'next-undo': ['s0', 's1', 's2', 0, 1, 2],
};

test('every move named in a demo caption is the very move of the demo it talks about', () => {
  const tok = /(?<![A-Za-z0-9'])[URFDLBMxyz]['2]?(?![A-Za-z0-9])/g;
  const seen = new Set();
  for (const [l, b] of blocksOf('cube')) {
    const named = [...b.caption.matchAll(tok)].map((m) => m[0]);
    if (!named.length) continue;
    seen.add(b.id);
    const where = CAPTION_MOVES[b.id];
    assert.ok(where, `${l.id}/${b.id}: подпись называет ходы ${named.join(' ')} — добавьте их в CAPTION_MOVES`);
    assert.equal(named.length, where.length, `${b.id}: число названных ходов`);
    const setup = parseMoves(b.setup);
    const moves = parseMoves(b.moves);
    named.forEach((m, k) => {
      const at = where[k];
      const actual = typeof at === 'string' ? setup[Number(at.slice(1))] : moves[at];
      assert.equal(actual, m, `${l.id}/${b.id}: в подписи ${m}, а ход №${at} — ${actual}`);
    });
  }
  assert.deepEqual([...seen].sort(), Object.keys(CAPTION_MOVES).sort());
});

// ---------------------------------------------------------------------------
// Шпаргалка по нотации: описание есть у каждого хода, который пользователь может увидеть

test('NOTATION describes every move shown in demos, on the move pad and in solver steps', () => {
  const described = new Set(NOTATION.map((n) => n.move));
  const need = new Set(ALL_FACE_TURNS);
  for (const m of ['x', "x'", 'y', "y'", 'z', "z'", 'x2', 'y2', 'z2']) need.add(m);
  for (const [, b] of blocksOf('cube')) for (const m of parseMoves(b.moves)) need.add(m);
  for (const a of ALGORITHMS) for (const m of parseMoves(a.moves)) need.add(m);
  for (const m of need) assert.ok(described.has(m), `нет описания хода ${m}`);
});

test('NOTATION moves the solver emits are described (when the solver is available)', async (t) => {
  let solver;
  try { solver = await import('../webapp/js/cube/solver-beginner.js'); } catch { t.skip('решателя нет'); return; }
  const described = new Set(NOTATION.map((n) => n.move));
  const rng = mulberry32(21);
  for (let k = 0; k < 30; k++) {
    const res = solver.solveBeginner(randomState(rng));
    assert.ok(res.ok);
    for (const step of res.steps) for (const m of step.moves) assert.ok(described.has(m), `решатель показывает ${m} без описания`);
  }
});

// ---------------------------------------------------------------------------
// Подсветка, которая едет вместе с деталью

const pieceSlots = [...CORNERS, ...EDGES, ...Object.values(CENTERS).map((i) => [i])];
function wholePieces(indices) {
  const rest = new Set(indices);
  for (const slot of pieceSlots) if (slot.every((i) => rest.has(i))) for (const i of slot) rest.delete(i);
  return rest.size === 0;
}

test('trackHighlight: the highlighted stickers follow their piece through every move of every demo', () => {
  let tracked = 0;
  for (const [l, b] of blocksOf('cube')) {
    if (!b.highlight) continue;
    tracked++;
    const moves = parseMoves(b.moves);
    const frames = trackHighlight(b.highlight, b.moves);
    assert.equal(frames.length, moves.length + 1, b.id);
    assert.deepEqual(frames[0], b.highlight);
    let s = applyMoves(SOLVED, b.setup);
    const colours = b.highlight.map((i) => s[i]);
    // Метки вместо цветов: каждая подсвеченная наклейка уникальна, её путь однозначен.
    let marks = Array(54).fill('.');
    b.highlight.forEach((i, k) => { marks[i] = String.fromCharCode(65 + k); });
    marks = marks.join('');
    frames.forEach((f, k) => {
      if (k > 0) { s = applyMove(s, moves[k - 1]); marks = applyMove(marks, moves[k - 1]); }
      assert.equal(new Set(f).size, f.length, `${b.id}: кадр ${k}`);
      f.forEach((i, j) => {
        assert.ok(Number.isInteger(i) && i >= 0 && i < 54, `${b.id}: кадр ${k}`);
        assert.equal(marks[i], String.fromCharCode(65 + j), `${l.id}/${b.id}: кадр ${k}, наклейка ${j}`);
        assert.equal(s[i], colours[j], `${b.id}: цвет в кадре ${k}`);
      });
      assert.ok(wholePieces(f), `${b.id}: кадр ${k} — подсветка рассыпалась`);
    });
  }
  assert.ok(tracked >= 15);
  // центры на месте при поворотах граней; пустые ходы — один кадр; поворот кубика двигает всё
  assert.deepEqual(trackHighlight([4, 13, 22], "R U F'").at(-1), [4, 13, 22]);
  assert.deepEqual(trackHighlight([8, 9, 20], ''), [[8, 9, 20]]);
  assert.deepEqual(trackHighlight([4], 'z2').at(-1), [CENTERS.D]);
  assert.deepEqual(trackHighlight([8, 9, 20], ['U', "U'"]).at(-1), [8, 9, 20]);
});

// ---------------------------------------------------------------------------
// Сверка примеров с решателем другого модуля (если он уже есть)

const COMPLETES_STAGE = new Set(['daisy-middle', 'daisy-bottom', 'daisy-side', 'cross-full',
  'ycross-line', 'ycross-corner', 'ycross-dot', 'yedges-adjacent', 'yedges-opposite',
  'ycp-one', 'ycp-none', 'yco-two', 'yco-three']);

test('stage demos start at their stage and the finishing ones complete it (beginner solver agrees)', async (t) => {
  let solver;
  try { solver = await import('../webapp/js/cube/solver-beginner.js'); } catch { t.skip('решателя нет'); return; }
  const order = solver.STAGES.map((s) => s.id);
  const rank = (id) => (id === 'done' ? order.length : order.indexOf(id));
  for (const id of STAGE_IDS) {
    const l = LESSON_BY_ID[id];
    for (const b of l.blocks.filter((x) => x.type === 'cube')) {
      const start = applyMoves(SOLVED, b.setup);
      const end = applyMoves(start, b.moves);
      assert.equal(solver.currentStage(start), id, `${b.id}: пример начинается на этапе «${id}»`);
      assert.ok(!solver.stageDone(start, id), `${b.id}: этап ещё не собран`);
      assert.ok(rank(solver.currentStage(end)) >= rank(id), `${b.id}: пример ничего не ломает`);
      assert.equal(solver.stageDone(end, id), COMPLETES_STAGE.has(b.id), `${b.id}: этап в конце`);
    }
  }
  for (const id of COMPLETES_STAGE) assert.ok(LESSONS.some((l) => l.blocks.some((b) => b.id === id)), id);
});

// ---------------------------------------------------------------------------
// Викторины: верный ответ не угадывается по длине и не стоит всегда на одном месте

test('quizzes: the right answer is not given away by its length or position', () => {
  const quizzes = blocksOf('quiz').map(([, b]) => b);
  let longest = 0;
  for (const q of quizzes) {
    const len = q.options.map((o) => o.length);
    const others = Math.max(...len.filter((_, i) => i !== q.answer));
    assert.ok(len[q.answer] <= others * 1.25, `«${q.question}»: верный ответ заметно длиннее остальных`);
    if (len[q.answer] > others) longest++;
    assert.notEqual(q.explain.trim(), q.question.trim());
    assert.ok(q.options.every((o) => !/[.;]$/.test(o)), `«${q.question}»: точка в конце варианта`);
  }
  assert.ok(longest <= Math.ceil(quizzes.length * 0.4), `самый длинный вариант верен в ${longest} из ${quizzes.length}`);
  const at = [0, 0, 0, 0];
  for (const q of quizzes) at[q.answer]++;
  for (const k of [0, 1, 2]) assert.ok(at[k] >= 5, `ответ №${k + 1} верен лишь ${at[k]} раз`);
});

// ---------------------------------------------------------------------------
// Требования задания к содержанию уроков

test('lessons cover what the assignment asks for', () => {
  const all = (id) => LESSON_BY_ID[id].blocks.map((b) => [b.text, b.caption, b.question, b.explain, ...(b.options || [])]
    .filter(Boolean).join('\n')).join('\n');
  const intro = all('intro');
  for (const re of [/центр/i, /\*\*6\*\*|6 центр|шесть/i, /12 рёбер/, /8 углов/, /белый и жёлтый/, /красный и оранжевый/,
    /зелёный и синий/, /по слоям/, /Как держать кубик/]) assert.match(intro, re);
  const notation = all('notation');
  for (const re of [/по часовой/, /против часовой/, /пол-оборота/, /от себя/, /на себя/, /влево/, /вправо/,
    /весь кубик|всего кубика/i, /пиф-паф/]) assert.match(notation, re);
  assert.ok(LESSON_BY_ID.notation.blocks.some((b) => b.type === 'notation'));
  const next = all('next');
  for (const re of [/время/i, /фингертрикс/i, /Смотрите вперёд|глаза уже ищут/, /F2L/, /CFOP/, /отменяется обратным/])
    assert.match(next, re);
  // у каждого урока-этапа есть пошаговая инструкция и распознавание случаев (текст между целью и примерами)
  for (const id of STAGE_IDS) {
    const l = LESSON_BY_ID[id];
    const firstCube = l.blocks.findIndex((b) => b.type === 'cube');
    assert.ok(l.blocks.slice(1, firstCube).some((b) => b.type === 'text' && /^- |\n- |\*\*1\./.test(b.text)
      || /\*\*(Как|Что делать|Сколько|Что бывает|Сначала|С чего)/.test(b.text || '')), `${id}: нет инструкции`);
  }
});

test('lessons are plain data: JSON round-trip keeps them intact', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(LESSONS)), LESSONS);
  assert.deepEqual(JSON.parse(JSON.stringify({ NOTATION, TIPS, GLOSSARY })), { NOTATION, TIPS, GLOSSARY });
  for (const g of GLOSSARY) assert.ok(g.text.length <= 160, g.term);
  // термины, которые часто встречаются в уроках, есть в словарике
  const terms = GLOSSARY.map((g) => g.term);
  for (const t of ['Деталь', 'Лепесток', 'Ромашка', 'Пиф-паф', 'Формула', 'Слой', 'Перехват', 'F2L', 'CFOP']) {
    assert.ok(terms.includes(t), t);
  }
});

test('numbers promised in the intro match the method: 8 stages, 7 formulas, 8 items on the path', () => {
  const intro = LESSON_BY_ID.intro.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
  assert.equal(STAGE_IDS.length, 8);
  assert.match(intro, /восемь простых этапов/);
  assert.equal(ALGORITHMS.length, 7);
  assert.match(intro, /семь коротких формул/);
  const path = intro.split(/\n\s*\n/).find((p, k, all) => k > 0 && /Весь путь/.test(all[k - 1]));
  assert.equal(path.split('\n').filter((x) => x.startsWith('- ')).length, STAGE_IDS.length);
});
