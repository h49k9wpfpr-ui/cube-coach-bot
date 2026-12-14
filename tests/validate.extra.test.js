// Дополнительные (состязательные) проверки модуля validate.js: независимый оракул на уровне
// деталей, типичные ошибки ввода целой грани, точная подсказка для одной неверной клетки,
// качество текстов, чистота функций, экзотический ввод и скорость. Всё офлайн и детерминировано.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SOLVED, COLORS, FACES, CENTERS, CORNERS, EDGES, FACELETS, applyMoves, randomState, mulberry32,
} from '../webapp/js/cube/model.js';
import { COLOR_INFO } from '../webapp/js/cube/colors.js';
import { validateState, identifyPieces, colorCounts, ERROR_CODES } from '../webapp/js/cube/validate.js';

// ───────────────────────── Вспомогательное ─────────────────────────

const CENTER_SET = new Set(Object.values(CENTERS));
const NON_CENTERS = [...Array(54).keys()].filter((i) => !CENTER_SET.has(i));
const ROT = ['x', "x'", 'x2', 'y', "y'", 'y2', 'z', "z'", 'z2'];
const codes = (res) => res.errors.map((e) => e.code);
const pick = (rng, list) => list[Math.floor(rng() * list.length)];

function shuffle(rng, list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const relabel = (s, perm) => {
  const map = Object.fromEntries(COLORS.map((c, k) => [c, perm[k]]));
  return [...s].map((c) => map[c]).join('');
};
const swap = (s, i, j) => {
  const a = [...s];
  [a[i], a[j]] = [a[j], a[i]];
  return a.join('');
};
const setAt = (s, i, c) => s.slice(0, i) + c + s.slice(i + 1);
const states = (n, seed) => {
  const rng = mulberry32(seed);
  return Array.from({ length: n }, () => randomState(rng));
};
const parity = (p) => {
  let inv = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[i] > p[j]) inv++;
  return inv % 2;
};

// Кубик из деталей (cp/co/ep/eo как у Коцембы) — независимо от validate.js.
function build(cp, co, ep, eo) {
  const centerOf = (i) => SOLVED[CENTERS[FACES[Math.floor(i / 9)]]];
  const out = [...SOLVED];
  for (let s = 0; s < 8; s++) for (let n = 0; n < 3; n++) out[CORNERS[s][(n + co[s]) % 3]] = centerOf(CORNERS[cp[s]][n]);
  for (let s = 0; s < 12; s++) for (let n = 0; n < 2; n++) out[EDGES[s][(n + eo[s]) % 2]] = centerOf(EDGES[ep[s]][n]);
  return out.join('');
}

// Преобразования рисунка грани: new[r][c] = old[src(r, c)] (пишутся отдельно от модуля).
const PIC = {
  cw: (r, c) => [2 - c, r],
  half: (r, c) => [2 - r, 2 - c],
  ccw: (r, c) => [c, 2 - r],
  flipH: (r, c) => [r, 2 - c],
  flipV: (r, c) => [2 - r, c],
  diag: (r, c) => [c, r],
  anti: (r, c) => [2 - c, 2 - r],
};
const MIRRORS = ['flipH', 'flipV', 'diag', 'anti'];
function picture(s, face, src) {
  const base = FACES.indexOf(face) * 9;
  const a = [...s];
  for (let k = 0; k < 9; k++) {
    const [r, c] = src(Math.floor(k / 3), k % 3);
    a[base + k] = s[base + r * 3 + c];
  }
  return a.join('');
}
const faceFacelets = (face) => Array.from({ length: 9 }, (_, k) => FACES.indexOf(face) * 9 + k);
const FACE_NOM = { U: 'верхняя', D: 'нижняя', F: 'передняя', B: 'задняя', R: 'правая', L: 'левая' };
const FACE_GEN = { U: 'верхней', D: 'нижней', F: 'передней', B: 'задней', R: 'правой', L: 'левой' };
const genPlural = (c) => COLOR_INFO[c].m.replace(/ый$/, 'ых').replace(/ий$/, 'их');
const cap = (s) => s[0].toUpperCase() + s.slice(1);

/** Где наклейка на развёртке — словами, как её должен назвать модуль. */
function place(i) {
  const f = FACELETS[i];
  const row = ['в верхнем ряду', 'в среднем ряду', 'в нижнем ряду'][f.row];
  const col = ['слева', 'посередине', 'справа'][f.col];
  return `на ${FACE_GEN[f.face]} грани, ${row} ${col}`;
}

// ───────────────────────── Независимый оракул ─────────────────────────

test('cubie-level oracle: twist/flip/parity codes match random cubies exactly (any scheme, any orientation)', () => {
  const rng = mulberry32(101);
  let valid = 0;
  for (let k = 0; k < 4000; k++) {
    const cp = shuffle(rng, [...Array(8).keys()]);
    const ep = shuffle(rng, [...Array(12).keys()]);
    const co = cp.map(() => Math.floor(rng() * 3));
    const eo = ep.map(() => Math.floor(rng() * 2));
    const s = build(cp, co, ep, eo);
    const want = [];
    if (co.reduce((a, b) => a + b, 0) % 3) want.push('twist');
    if (eo.reduce((a, b) => a + b, 0) % 2) want.push('flip');
    if (parity(cp) !== parity(ep)) want.push('parity');
    if (!want.length) valid++;
    assert.deepEqual(codes(validateState(s)), want, s);
    // identifyPieces возвращает ровно те детали, из которых кубик собран.
    const p = identifyPieces(s);
    assert.deepEqual(p.corners.map((c) => [c.piece, c.twist]), cp.map((x, i) => [x, co[i]]));
    assert.deepEqual(p.edges.map((e) => [e.piece, e.flip]), ep.map((x, i) => [x, eo[i]]));
    // Поворот всего кубика и другая раскраска не меняют вывода.
    const moved = relabel(applyMoves(s, [pick(rng, ROT), pick(rng, ROT)]), shuffle(rng, COLORS));
    assert.deepEqual(codes(validateState(moved)), want, moved);
  }
  // Около 1/12 случайных наборов деталей собираемы.
  assert.ok(valid > 250 && valid < 420, String(valid));
});

// ───────────────────────── Грань введена повёрнутой или зеркально ─────────────────────────

// Ошибки, возможные, когда цвета не потеряны (счёт и центры верны), а грань не опознана.
const LATER = ['piece-impossible', 'piece-duplicate', 'piece-mirror', 'twist', 'flip', 'parity'];

/** Исправление, о котором говорит сообщение face-rotated, — в виде преобразования рисунка. */
function fixFromMessage(message) {
  if (/вверх ногами/.test(message)) return PIC.half;
  if (/против часовой стрелки/.test(message)) return PIC.ccw;
  if (/по часовой стрелке/.test(message)) return PIC.cw;
  return null;
}

test('face-rotated: a face entered turned by 90/180/270 degrees gives one precise error, and its advice fixes the cube', () => {
  for (const face of FACES) {
    for (const [t, [turn, src]] of [['cw', PIC.cw], ['half', PIC.half], ['ccw', PIC.ccw]].entries()) {
      let found = 0;
      let total = 0;
      for (const s of states(40, 200 + FACES.indexOf(face) * 3 + t)) {
        const entered = picture(s, face, src);
        const res = validateState(entered);
        // Изредка повёрнутая грань даёт другой настоящий кубик — такое не отличить никак.
        if (entered === s || res.ok) continue;
        total++;
        if (res.errors[0].code !== 'face-rotated') {
          // Иначе — обычные ошибки (когда на грани слишком похожие цвета).
          assert.ok(codes(res).every((c) => LATER.includes(c)), codes(res).join());
          continue;
        }
        found++;
        assert.equal(res.errors.length, 1);
        const [e] = res.errors;
        assert.deepEqual(e.facelets, faceFacelets(face), `${face} ${turn}`);
        assert.ok(e.message.startsWith(`Похоже, ${FACE_NOM[face]} грань введена `), e.message);
        if (turn === 'half') assert.match(e.message, /вверх ногами/);
        // Если сделать то, что сказано, кубик становится верным.
        const fix = fixFromMessage(e.message);
        assert.ok(fix, e.message);
        assert.ok(validateState(picture(entered, face, fix)).ok, e.message);
        // Совет, как держать кубик: сторона вверху рисунка этой грани.
        const top = { U: 'B', D: 'F' }[face] || 'U';
        const instr = COLOR_INFO[s[CENTERS[top]]].m.replace(/ый$/, 'ым').replace(/ий$/, 'им');
        assert.ok(e.message.includes(`вверху пусть будет сторона с ${instr} центром`), e.message);
      }
      assert.ok(found >= total * 0.9, `${face} ${turn}: ${found}/${total}`);
    }
  }
});

test('face-mirrored: a face entered as a mirror image gives one precise error on that face', () => {
  for (const face of FACES) {
    for (const m of MIRRORS) {
      let found = 0;
      let total = 0;
      for (const s of states(25, 300 + FACES.indexOf(face) * 7 + MIRRORS.indexOf(m))) {
        const entered = picture(s, face, PIC[m]);
        const res = validateState(entered);
        if (entered === s || res.ok) continue;
        total++;
        const [e] = res.errors;
        if (e.code !== 'face-mirrored' && e.code !== 'face-rotated') {
          assert.ok(codes(res).every((c) => LATER.includes(c)), codes(res).join());
          continue;
        }
        found++;
        assert.equal(res.errors.length, 1);
        assert.deepEqual(e.facelets, faceFacelets(face), `${face} ${m}`);
        if (e.code === 'face-mirrored') {
          assert.match(e.message, new RegExp(`^Похоже, ${FACE_NOM[face]} грань введена зеркально`));
          // Какое-то отражение этой грани действительно чинит кубик.
          assert.ok(MIRRORS.some((k) => validateState(picture(entered, face, PIC[k])).ok));
        }
      }
      assert.ok(found >= total * 0.8, `${face} ${m}: ${found}/${total}`);
    }
  }
});

test('all faces mirrored (mirrored photos) → one piece-mirror error without highlight', () => {
  for (const s of states(100, 400)) {
    const entered = FACES.reduce((x, f) => picture(x, f, PIC.flipH), s);
    const res = validateState(entered);
    assert.deepEqual(codes(res), ['piece-mirror'], entered);
    assert.deepEqual(res.errors[0].facelets, []);
    assert.match(res.errors[0].message, /все грани введены зеркально/);
  }
});

test('no false "face" diagnosis: two swapped stickers are never blamed on a whole face', () => {
  const rng = mulberry32(103);
  let n = 0;
  for (const s of states(6000, 104)) {
    const i = pick(rng, NON_CENTERS);
    const j = pick(rng, NON_CENTERS);
    if (s[i] === s[j]) continue;
    n++;
    const res = validateState(swap(s, i, j));
    assert.ok(!res.ok);
    for (const e of res.errors) {
      assert.ok(!['face-rotated', 'face-mirrored'].includes(e.code), `${i}↔${j}: ${e.message}`);
      if (e.code === 'piece-mirror') assert.ok(e.facelets.length > 0, e.message);
    }
  }
  assert.ok(n > 4500);
});

test('a blamed face always contains part of the damage (re-entering it changes something)', () => {
  const rng = mulberry32(105);
  for (const s of states(8000, 106)) {
    const a = [...s];
    for (let t = 0; t < 2 + Math.floor(rng() * 3); t++) {
      const i = pick(rng, NON_CENTERS);
      const j = pick(rng, NON_CENTERS);
      [a[i], a[j]] = [a[j], a[i]];
    }
    const entered = a.join('');
    const [e] = validateState(entered).errors;
    if (!e || !['face-rotated', 'face-mirrored'].includes(e.code)) continue;
    const diff = [...s].flatMap((c, i) => (c !== entered[i] ? [i] : []));
    assert.ok(diff.some((i) => e.facelets.includes(i)), e.message);
  }
});

test('face diagnosis is not used for law errors (twist/flip/parity keep their own messages)', () => {
  for (const s of states(200, 107)) {
    const twisted = swap(swap(s, CORNERS[3][0], CORNERS[3][1]), CORNERS[3][1], CORNERS[3][2]);
    assert.deepEqual(codes(validateState(twisted)), ['twist']);
    assert.deepEqual(codes(validateState(swap(s, EDGES[6][0], EDGES[6][1]))), ['flip']);
  }
});

test('piece-duplicate counts a mirrored copy too: both copies highlighted, the missing piece named', () => {
  // На месте UFL — зеркальная копия угла URF; ребро UR стало копией UL (счёт цветов верный).
  const s = setAt(setAt(SOLVED, 38, 'r'), 10, 'o');
  const res = validateState(s);
  assert.deepEqual(codes(res), ['piece-mirror', 'piece-duplicate', 'piece-duplicate']);
  assert.deepEqual(res.errors[0].facelets, [...CORNERS[1]].sort((a, b) => a - b));
  assert.deepEqual(res.errors[1].facelets, [...CORNERS[0], ...CORNERS[1]].sort((a, b) => a - b));
  assert.match(res.errors[1].message, /^Бело-красно-зелёный угол встречается дважды.*Зато нет бело-зелёно-оранжевого угла/);
  assert.deepEqual(identifyPieces(s).corners[1], { slot: 1, piece: -1, twist: -1 });
});

// ───────────────────────── Одна неверная клетка ─────────────────────────

test('count: one wrong sticker — the hint names both colours and the exact cell on the net', () => {
  const rng = mulberry32(108);
  for (const s of states(300, 109)) {
    const i = pick(rng, NON_CENTERS);
    const was = s[i];
    const now = pick(rng, COLORS.filter((c) => c !== was));
    const res = validateState(setAt(s, i, now));
    assert.deepEqual(codes(res), ['count', 'count']);
    const [over, under] = res.errors;
    // Текст лишнего цвета — дословно как в задании; подсвечены все его наклейки.
    assert.equal(over.message,
      `${cap(genPlural(now))} наклеек 10 — на одну больше, чем нужно. Проверьте подсвеченные клетки.`);
    assert.equal(over.facelets.length, 10);
    // Недостающий цвет — без подсветки, но с точным местом ошибки.
    assert.deepEqual(under.facelets, []);
    assert.equal(under.message,
      `${cap(genPlural(was))} наклеек 8 — на одну меньше, чем нужно. `
      + `Похоже, где-то вместо ${COLOR_INFO[was].gen} выбран ${COLOR_INFO[now].m}: скорее всего, ${place(i)}.`);
  }
});

test('count: several wrong stickers — no false exact cell, honest general hint', () => {
  // Две клетки одного цвета превратились в другой цвет: +2 / −2.
  const s = states(1, 110)[0];
  const ys = NON_CENTERS.filter((i) => s[i] === 'y').slice(0, 2);
  const two = validateState(setAt(setAt(s, ys[0], 'w'), ys[1], 'w'));
  assert.deepEqual(codes(two), ['count', 'count']);
  assert.match(two.errors[1].message, /^Жёлтых наклеек 7 — на две меньше, чем нужно\. Похоже, где-то вместо жёлтого выбран белый\.$/);
  // Два разных лишних цвета: какой цвет выбран вместо, неизвестно.
  const rs = NON_CENTERS.filter((i) => s[i] === 'r');
  const mixed = validateState(setAt(setAt(s, ys[0], 'w'), rs[0], 'g'));
  const unders = mixed.errors.filter((e) => /меньше/.test(e.message));
  assert.equal(unders.length, 2);
  for (const e of unders) assert.match(e.message, /выбран другой цвет\.$/);
  // Центры повторяются — места не ищем, но и не падаем.
  const dupCenter = validateState(setAt(s, CENTERS.R, s[CENTERS.U]));
  assert.equal(dupCenter.errors[0].code, 'centers');
  assert.ok(dupCenter.errors.every((e) => !/скорее всего, на/.test(e.message)));
});

test('count: grammar for 0 and 1 stickers of a colour', () => {
  const one = validateState(SOLVED.replace(/b/g, (c, k) => (k === 49 ? 'b' : 'g')));
  const msg = one.errors.find((e) => /синяя|синих/i.test(e.message)).message;
  assert.equal(msg, 'Синяя наклейка всего одна — на 8 меньше, чем нужно. Похоже, где-то вместо синего выбран зелёный.');
  const zero = validateState(SOLVED.replace(/b/g, 'g'));
  assert.ok(zero.errors.some((e) => e.message === 'Синих наклеек нет совсем, а нужно 9. Похоже, везде вместо синего выбран зелёный.'));
});

// ───────────────────────── Тексты ─────────────────────────

test('twist / flip / parity: every message suggests re-checking; the colour tip is given once', () => {
  let s = swap(swap(SOLVED, CORNERS[0][0], CORNERS[0][1]), CORNERS[0][1], CORNERS[0][2]);
  s = swap(s, EDGES[5][0], EDGES[5][1]);
  const a = [...s];
  for (let k = 0; k < 2; k++) [a[EDGES[0][k]], a[EDGES[2][k]]] = [a[EDGES[2][k]], a[EDGES[0][k]]];
  const res = validateState(a.join(''));
  assert.deepEqual(codes(res), ['twist', 'flip', 'parity']);
  for (const e of res.errors) assert.match(e.message, /Сверьте ввод с кубиком ещё раз/);
  assert.equal(res.errors.filter((e) => /красный с оранжевым и белый с жёлтым/.test(e.message)).length, 1);
  // Причины названы: ошибка ввода, разборка кубика, переклеенные наклейки.
  const all = res.errors.map((e) => e.message).join(' ');
  for (const re of [/ввели/, /разбирали/, /переклеи/]) assert.match(all, re);
});

test('message style on a large corpus: Russian, capitalised, punctuated, no doubled spaces, short', () => {
  const rng = mulberry32(111);
  const corpus = new Map();
  const add = (s) => { for (const e of validateState(s).errors) corpus.set(e.message, e.code); };
  for (const s of states(1500, 112)) {
    const a = [...s];
    for (let t = 0; t < 1 + Math.floor(rng() * 4); t++) {
      const i = pick(rng, NON_CENTERS);
      const j = pick(rng, NON_CENTERS);
      [a[i], a[j]] = [a[j], a[i]];
    }
    add(a.join(''));
    add(setAt(s, pick(rng, NON_CENTERS), pick(rng, COLORS)));
    add(picture(s, pick(rng, FACES), PIC[pick(rng, Object.keys(PIC))]));
    add(Array.from({ length: 54 }, () => pick(rng, COLORS)).join(''));
  }
  // Законы кубика: повёрнутый угол, перевёрнутое ребро, две детали поменялись местами.
  const law = swap(swap(swap(SOLVED, 8, 9), 9, 20), 7, 19);
  add(law);
  add(swap(swap(SOLVED, 5, 7), 10, 19));
  add(null);
  add('w'.repeat(54));
  add(SOLVED.slice(1) + '?');
  const seen = new Set(corpus.values());
  for (const c of ERROR_CODES) assert.ok(seen.has(c), 'corpus has ' + c);
  for (const [m, code] of corpus) {
    assert.match(m, /^[А-ЯЁ]/, m);
    assert.match(m, /[.!]$/, m);
    assert.doesNotMatch(m, / {2}|\s[.,:;!?]|undefined|NaN|null|\[object|\$\{/, m);
    assert.doesNotMatch(m, /[a-z]/, m);
    assert.ok(m.length <= 400, `${code} (${m.length}): ${m}`);
  }
});

// ───────────────────────── Контракт и устойчивость ─────────────────────────

test('ERROR_CODES: unique, includes the documented codes and the face diagnoses', () => {
  assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length);
  for (const c of ['format', 'centers', 'count', 'piece-impossible', 'piece-duplicate', 'piece-mirror',
    'twist', 'flip', 'parity', 'face-rotated', 'face-mirrored']) assert.ok(ERROR_CODES.includes(c), c);
});

test('pure and deterministic: repeated calls agree, returned arrays are fresh', () => {
  const inputs = [SOLVED, swap(SOLVED, 8, 9), picture(states(1, 113)[0], 'R', PIC.cw), setAt(SOLVED, 0, 'y'), null];
  for (const s of inputs) {
    const a = validateState(s);
    for (const e of a.errors) { e.facelets.push(999); e.message = 'x'; }
    a.errors.push({ code: 'junk' });
    const b = validateState(s);
    const c = validateState(s);
    assert.deepEqual(b, c);
    assert.ok(b.errors.every((e) => !e.facelets.includes(999) && e.message !== 'x' && e.code !== 'junk'));
    const p = identifyPieces(s);
    p.corners[0].piece = 99;
    assert.notEqual(identifyPieces(s).corners[0].piece, 99);
  }
});

test('hostile input never throws: proxies, throwing getters, boxed strings, huge strings', () => {
  const trap = () => { throw new Error('boom'); };
  const hostile = [
    new Proxy({}, { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap }),
    { toString: trap, valueOf: trap, [Symbol.toPrimitive]: trap, length: 54 },
    Object.freeze([...SOLVED]),
    new String(SOLVED),
    Object.create(null),
    () => SOLVED,
    NaN,
    -0,
    10n,
  ];
  for (const h of hostile) {
    const res = validateState(h);
    assert.deepEqual(codes(res), ['format']);
    assert.deepEqual(colorCounts(h), { w: 0, y: 0, r: 0, o: 0, g: 0, b: 0 });
    const p = identifyPieces(h);
    assert.ok(p.corners.every((c) => c.piece === -1) && p.edges.every((e) => e.piece === -1));
  }
  const huge = 'w'.repeat(2_000_000);
  const t = performance.now();
  assert.deepEqual(codes(validateState(huge)), ['format']);
  assert.equal(identifyPieces(huge).corners[0].piece, -1);
  assert.ok(performance.now() - t < 500);
  assert.equal(colorCounts(huge).w, 2_000_000);
});

test('speed: typical invalid inputs stay far below a frame budget', () => {
  const rng = mulberry32(114);
  const inputs = [];
  for (const s of states(1500, 115)) {
    inputs.push(picture(s, pick(rng, FACES), PIC[pick(rng, Object.keys(PIC))]));
    inputs.push(swap(s, pick(rng, NON_CENTERS), pick(rng, NON_CENTERS)));
    inputs.push(setAt(s, pick(rng, NON_CENTERS), pick(rng, COLORS)));
    const a = [...s];
    const colors = shuffle(rng, NON_CENTERS.map((i) => s[i]));
    NON_CENTERS.forEach((i, k) => { a[i] = colors[k]; });
    inputs.push(a.join(''));
  }
  let worst = 0;
  const t0 = performance.now();
  for (const s of inputs) {
    const t = performance.now();
    validateState(s);
    worst = Math.max(worst, performance.now() - t);
  }
  const avg = (performance.now() - t0) / inputs.length;
  assert.ok(avg < 2, `average ${avg.toFixed(3)} ms`);
  assert.ok(worst < 100, `worst ${worst.toFixed(1)} ms`);
});

test('module stays DOM-free and depends only on model.js and colors.js', () => {
  const src = readFileSync(new URL('../webapp/js/cube/validate.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ['./colors.js', './model.js']);
  assert.doesNotMatch(src, /\b(document|window|localStorage|fetch|XMLHttpRequest|eval|Function\()\b/);
});
