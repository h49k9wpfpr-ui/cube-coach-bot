// Регрессии по замечаниям сквозной проверки (группа «shared»): адреса с испорченной
// %-последовательностью, грань, введённая повёрнутой (в том числе когда похоже на обмен двух
// наклеек или на ошибку чётности), слово «формула» в подсказках помощника и подсказки в
// уроках для кубика, который разбирали. Всё офлайн и детерминировано.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHash } from '../webapp/js/core/router.js';
import {
  SOLVED, FACES, applyMoves, randomState, mulberry32,
} from '../webapp/js/cube/model.js';
import { validateState } from '../webapp/js/cube/validate.js';
import { solveBeginner } from '../webapp/js/cube/solver-beginner.js';
import { LESSON_BY_ID } from '../webapp/js/content/lessons.js';

// ───────────────────────── Адреса ─────────────────────────

test('router: a malformed %-sequence never throws, the raw part is kept', () => {
  for (const [hash, screen, id] of [
    ['#/learn/%', 'lesson', '%'],
    ['#/practice/%', 'practice', '%'],
    ['#/learn/%E0%A4%A', 'lesson', '%E0%A4%A'],
    ['#/learn/%D0%B0', 'lesson', 'а'],
  ]) {
    let r;
    assert.doesNotThrow(() => { r = parseHash(hash); }, hash);
    assert.equal(r.route.screen, screen, hash);
    assert.equal(Object.values(r.params)[0], id, hash);
  }
  assert.equal(parseHash('#/learn/intro?x=%').query.x, '%');
  assert.equal(parseHash('#/нет/такого').route, null);
});

// ───────────────────────── Грань введена повёрнутой ─────────────────────────

const PIC = {
  cw: (r, c) => [2 - c, r],
  half: (r, c) => [2 - r, 2 - c],
  ccw: (r, c) => [c, 2 - r],
};
function picture(state, face, src) {
  const base = FACES.indexOf(face) * 9;
  let grid = '';
  for (let k = 0; k < 9; k++) {
    const [r, c] = src(Math.floor(k / 3), k % 3);
    grid += state[base + r * 3 + c];
  }
  return state.slice(0, base) + grid + state.slice(base + 9);
}
const faceCells = (face) => Array.from({ length: 9 }, (_, k) => FACES.indexOf(face) * 9 + k);
const diff = (a, b) => [...a].flatMap((c, i) => (c !== b[i] ? [i] : []));
/** Какой поворот советует сообщение face-rotated. */
function adviceOf(message) {
  if (/вверх ногами/.test(message)) return PIC.half;
  if (/против часовой стрелки/.test(message)) return PIC.ccw;
  if (/по часовой стрелке/.test(message)) return PIC.cw;
  return null;
}

test('case A from the review: a rotated back face that also looks like a two-sticker swap → "turn the face"', () => {
  const real = applyMoves(SOLVED, "R2 D2 F D2 B F2 R F L' D L2 U2 F' L D' U' B' L' B2 D' L' U2 L2 D' R");
  const entered = picture(real, 'B', PIC.half);
  const res = validateState(entered);
  assert.equal(res.ok, false);
  assert.deepEqual(res.errors.map((e) => e.code), ['face-rotated']);
  assert.deepEqual(res.errors[0].facelets, faceCells('B'));
  assert.match(res.errors[0].message, /^Похоже, задняя грань введена вверх ногами/);
  // Сделать, как сказано, — ровно настоящий кубик.
  assert.equal(picture(entered, 'B', adviceOf(res.errors[0].message)), real);
});

test('case B from the review: a parity-only error says to check how the cube was held', () => {
  const real = applyMoves(SOLVED, "L2 D B' D2 B L B' D2 R B2 R D' B2 R D B' L2 B' F' R F U D2 B R'");
  const entered = picture(real, 'D', PIC.half);
  assert.equal(diff(entered, real).length, 2); // рисунок грани после поворота отличается двумя клетками
  const res = validateState(entered);
  assert.deepEqual(res.errors.map((e) => e.code), ['parity']);
  assert.match(res.errors[0].message, /две детали поменялись местами/);
  assert.match(res.errors[0].message, /грань введена повёрнутой/);
  assert.match(res.errors[0].message, /как держали кубик для верха, низа и задней грани/);
});

test('a rotated face that leaves only a parity error is still shown as the face to turn', () => {
  // Найдено перебором (mulberry32(5), кубик № 2948): правая грань вверх ногами, четыре клетки
  // другие, все детали настоящие — без этого была бы ошибка чётности без подсветки.
  const real = 'wowgwgyrbrrobrgowrgwwogrbyyorgoybobyryrbowwgygygwbobyb';
  const entered = picture(real, 'R', PIC.half);
  assert.equal(diff(entered, real).length, 4);
  const res = validateState(entered);
  assert.deepEqual(res.errors.map((e) => e.code), ['face-rotated']);
  assert.deepEqual(res.errors[0].facelets, faceCells('R'));
  assert.match(res.errors[0].message, /правая грань введена вверх ногами/);
  assert.match(res.errors[0].message, /Если же грань введена верно, значит, на самом кубике две детали поменялись местами/);
  assert.equal(picture(entered, 'R', adviceOf(res.errors[0].message)), real);
});

test('rotated-face sweep: never a silently wrong cube, never a dead end, the fix is the real cube', () => {
  const rng = mulberry32(2026);
  let total = 0;
  let exact = 0;
  let sameValid = 0;
  for (let n = 0; n < 60; n++) {
    const real = randomState(rng);
    for (const face of FACES) {
      for (const src of [PIC.cw, PIC.half, PIC.ccw]) {
        const entered = picture(real, face, src);
        if (entered === real) continue;
        const res = validateState(entered);
        // Изредка повёрнутая грань даёт другой настоящий кубик — такое не отличить никак.
        if (res.ok) { sameValid++; continue; }
        total++;
        const changed = diff(entered, real);
        const where = `${n} ${face}`;
        if (changed.length >= 3) {
          // Настоящая повёрнутая грань: одна ошибка на всю грань с исправлением одним касанием.
          assert.deepEqual(res.errors.map((e) => e.code), ['face-rotated'], where);
          assert.deepEqual(res.errors[0].facelets, faceCells(face), where);
          const fixed = picture(entered, face, adviceOf(res.errors[0].message));
          assert.ok(validateState(fixed).ok, where);
          if (fixed === real) exact++;
          continue;
        }
        // Две клетки — то же, что обмен двух наклеек: обе подсвечены (исправив подсвеченное,
        // человек получает именно свой кубик) или это ошибка чётности с советом про грань.
        const lit = new Set(res.errors.flatMap((e) => e.facelets));
        const both = changed.every((i) => lit.has(i));
        const parityHint = res.errors.some((e) => e.code === 'parity' && /как держали кубик/.test(e.message));
        assert.ok(both || parityHint, `${where}: ${res.errors.map((e) => e.code).join()}`);
        exact++;
      }
    }
  }
  assert.ok(total > 900, String(total));
  assert.ok(exact >= total * 0.98, `${exact}/${total}`);
  assert.ok(sameValid <= total * 0.01, String(sameValid));
});

// ───────────────────────── Слово «формула» ─────────────────────────

test('helper explanations say «формула», like the lessons and the cheat sheet', () => {
  const rng = mulberry32(77);
  let steps = 0;
  for (let n = 0; n < 40; n++) {
    const res = solveBeginner(randomState(rng));
    assert.ok(res.ok, res.error);
    for (const s of res.steps) {
      steps++;
      for (const key of ['title', 'goal', 'explain']) {
        assert.ok(!/алгоритм/i.test(s[key] || ''), `${s.stage}.${key}: ${s[key]}`);
      }
      for (const p of s.parts || []) assert.ok(!/алгоритм/i.test(p.label || ''), p.label);
    }
  }
  assert.ok(steps > 500, String(steps));
});

// ───────────────────────── Уроки ─────────────────────────

const textOf = (id) => LESSON_BY_ID[id].blocks.map((b) => [b.text, b.caption].filter(Boolean).join('\n')).join('\n');

test('intro: the move letters under the first demos are explained as coming in the next lesson', () => {
  for (const id of ['intro-centers', 'intro-hold']) {
    const block = LESSON_BY_ID.intro.blocks.find((b) => b.id === id);
    assert.match(block.caption, /под кубиком/, id);
    assert.match(block.caption, /в следующем уроке/, id);
  }
  assert.equal(LESSON_BY_ID.intro.blocks.indexOf(LESSON_BY_ID.intro.blocks.find((b) => b.id === 'intro-centers')) > 0, true);
});

test('last-layer lessons tell what to do when the cube was taken apart or a piece twisted', () => {
  const warnAfter = (lessonId, marker) => {
    const blocks = LESSON_BY_ID[lessonId].blocks;
    const at = blocks.findIndex((b) => (b.text || '').includes(marker));
    assert.ok(at >= 0, `${lessonId}: нет «${marker}»`);
    const next = blocks[at + 1];
    assert.equal(next.type, 'warn', lessonId);
    assert.match(next.text, /разбирали/, lessonId);
    assert.match(next.text, /вкладке «Мой кубик»/, lessonId);
    return next.text;
  };
  assert.match(warnAfter('yellowCross', 'Картинок всего четыре'), /одно или три жёлтых ребра/);
  assert.match(warnAfter('yellowCornersPos', 'Ровно два или три — не бывает'), /ровно два или три/);
  const orient = LESSON_BY_ID.yellowCornersOrient.blocks.find((b) => b.type === 'warn' && /Повёрнут всего один угол/.test(b.text));
  assert.ok(orient, 'разворот углов: нет подсказки про один повёрнутый угол');
  assert.match(orient.text, /провернули руками или кубик разбирали/);
  assert.match(orient.text, /вкладке «Мой кубик»/);
  assert.match(textOf('yellowCornersOrient'), /Мой кубик/);
});
