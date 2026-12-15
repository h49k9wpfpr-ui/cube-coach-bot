// Дополнительные (состязательные) офлайн-тесты короткого решателя и его клиента:
// лишние ходы на стыке фаз, странные настройки, сроки, зеркальные углы и поломки Worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initFast, solveFast, fastSolverStats, FAST_MAX_LENGTH, _internals as X,
} from '../webapp/js/cube/solver-fast.js';
import {
  SOLVED, CORNERS, ALL_FACE_TURNS, applyMoves, isSolved, mulberry32, randomState, toFaceletString,
} from '../webapp/js/cube/model.js';

const PREFIX = 'Кубик введён с ошибкой';
const OPPOSITE = { U: 'D', D: 'U', R: 'L', L: 'R', F: 'B', B: 'F' };
const SUPERFLIP = applyMoves(SOLVED, "U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2");

/** Решение собирает кубик и записано без лишних ходов. */
function assertClean(state, moves, label) {
  assert.ok(Array.isArray(moves), label);
  assert.ok(moves.length <= FAST_MAX_LENGTH, `${label}: ${moves.length} ходов`);
  for (const m of moves) assert.ok(ALL_FACE_TURNS.includes(m), `${label}: странный ход ${m}`);
  for (let i = 1; i < moves.length; i++) {
    assert.notEqual(moves[i][0], moves[i - 1][0], `${label}: два хода одной грани подряд: ${moves.join(' ')}`);
  }
  // «L R2 L2» — это «L' R2»: такие тройки на одной оси всегда можно сократить.
  for (let i = 2; i < moves.length; i++) {
    const [a, b, c] = [moves[i - 2][0], moves[i - 1][0], moves[i][0]];
    assert.ok(!(a === c && OPPOSITE[a] === b), `${label}: лишний ход «${moves.slice(i - 2, i + 1).join(' ')}» в ${moves.join(' ')}`);
  }
  assert.ok(isSolved(applyMoves(state, moves)), `${label}: решение не собирает кубик`);
}

test('нет лишних ходов на стыке фаз (раньше бывало «L R2 L2» вместо «L\' R2»)', () => {
  initFast();
  // Эти кубики раньше получали несокращённые решения (при improveMs: 0).
  for (const seed of [44, 46, 288, 353, 803]) {
    const state = randomState(mulberry32(seed * 7919));
    assertClean(state, solveFast(state, { improveMs: 0 }), `seed ${seed}`);
  }
  let total = 0;
  for (let seed = 1; seed <= 600; seed++) {
    const state = randomState(mulberry32(seed * 104729));
    const moves = solveFast(state, { improveMs: 0 });
    assertClean(state, moves, `seed ${seed}`);
    total += moves.length;
  }
  assert.ok(total / 600 <= 22, `средняя длина ${total / 600}`);
});

test('странные настройки не ломают решатель', () => {
  const state = randomState(mulberry32(31337));
  const variants = [
    null, undefined, 5, 'x', {}, { maxLength: NaN }, { maxLength: Infinity }, { maxLength: -3 },
    { maxLength: 0 }, { maxLength: '20' }, { maxLength: 99 }, { timeoutMs: NaN }, { timeoutMs: -1 },
    { timeoutMs: Infinity }, { improveMs: NaN }, { improveMs: -5 }, { improveMs: '0' },
  ];
  for (const opts of variants) {
    const label = JSON.stringify(opts) ?? String(opts);
    const t0 = performance.now();
    assertClean(state, solveFast(state, opts), label);
    // maxLength 0 или меньше раньше превращался в 1, и решатель секундами искал решение из 1 хода.
    const ms = performance.now() - t0;
    assert.ok(ms < 2000, `${label}: ${ms.toFixed(0)} мс`);
  }
});

test('неисполнимый maxLength: срок соблюдается, решение всё равно есть', () => {
  const state = randomState(mulberry32(2718));
  const t0 = performance.now();
  const moves = solveFast(state, { maxLength: 16, timeoutMs: 150 });
  const ms = performance.now() - t0;
  assertClean(state, moves, 'maxLength 16');
  assert.ok(ms < 3000, `слишком долго: ${ms.toFixed(0)} мс`);
  // Самые трудные кубики при нулевом сроке и maxLength 1 тоже решаются (не длиннее 30).
  for (const hard of [SUPERFLIP, applyMoves(SUPERFLIP, "F2 B2 U D' R2 L2 U D'")]) {
    assertClean(hard, solveFast(hard, { maxLength: 1, timeoutMs: 0, improveMs: 0 }), 'трудный кубик');
  }
});

test('короткий кубик и точный maxLength', () => {
  const state = applyMoves(SOLVED, 'R U');
  assert.deepEqual(solveFast(state, { maxLength: 2 }), ["U'", "R'"]);
  // Меньше нельзя — решатель всё равно отвечает (разрешает длиннее).
  assertClean(state, solveFast(state, { maxLength: 1, timeoutMs: 50 }), 'maxLength 1');
  const stats = fastSolverStats();
  assert.equal(stats.ready, true);
  assert.ok(stats.last && stats.last.length >= 2 && stats.last.ms >= 0);
});

test('строка из букв граней URFDLB решается так же, как цветная', () => {
  const rng = mulberry32(8080);
  for (let k = 0; k < 10; k++) {
    const state = randomState(rng);
    const letters = toFaceletString(state);
    assert.deepEqual(solveFast(letters, { improveMs: 0 }), solveFast(state, { improveMs: 0 }));
  }
});

test('без улучшения результат повторяется', () => {
  const state = randomState(mulberry32(616));
  assert.deepEqual(solveFast(state, { improveMs: 0 }), solveFast(state, { improveMs: 0 }));
});

test('зеркальный угол — код piece-mirror, как в проверке ввода', () => {
  // Две наклейки одного угла поменяли местами: цвета те же, порядок обратный.
  for (const slot of [0, 3, 6]) {
    const a = SOLVED.split('');
    const [i, j] = [CORNERS[slot][1], CORNERS[slot][2]];
    [a[i], a[j]] = [a[j], a[i]];
    assert.throws(() => solveFast(a.join('')), (err) => {
      assert.ok(err.message.startsWith(PREFIX), err.message);
      assert.equal(err.code, 'piece-mirror');
      return true;
    });
  }
  // Белый и жёлтый (противоположные грани) на одном углу — не «зеркало», а невозможная деталь.
  const b = SOLVED.split('');
  [b[CORNERS[0][1]], b[CORNERS[4][0]]] = [b[CORNERS[4][0]], b[CORNERS[0][1]]];
  assert.throws(() => solveFast(b.join('')), (err) => err.code === 'piece-impossible');
});

test('разбор деталей: каждая ошибка ввода — с русским текстом и известным кодом', () => {
  const codes = new Set(['format', 'centers', 'count', 'piece-impossible', 'piece-duplicate', 'piece-mirror', 'twist', 'flip', 'parity']);
  const rng = mulberry32(4040);
  let errors = 0;
  for (let k = 0; k < 400; k++) {
    const a = randomState(rng).split('');
    const i = Math.floor(rng() * 54);
    const j = Math.floor(rng() * 54);
    [a[i], a[j]] = [a[j], a[i]];
    const state = a.join('');
    try {
      assertClean(state, solveFast(state, { improveMs: 0 }), 'обмен наклеек');
    } catch (err) {
      if (err instanceof assert.AssertionError) throw err;
      errors++;
      assert.ok(err.message.startsWith(PREFIX), err.message);
      assert.ok(codes.has(err.code), `код ${err.code}`);
    }
  }
  assert.ok(errors > 300, `ошибок мало: ${errors}`);
  assert.equal(X.parseState(SOLVED).facelets, X.SOLVED_FACELETS);
});

// ───────────────────── fast-client с поддельным Worker ─────────────────────

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/**
 * Поддельный модульный Worker. behavior: 'ok' (решает, как настоящий), 'silent' (молчит),
 * 'slow' (решает по очереди, каждое задание — workMs по таймеру), 'english' (непонятная ошибка).
 */
function installFakeWorker(behavior, { workMs = 0, throwOnCreate = false } = {}) {
  const log = { created: [], posted: [], terminated: 0, instances: [] };
  class FakeWorker extends EventTarget {
    constructor(url, opts) {
      super();
      if (throwOnCreate) throw new Error('blocked');
      log.created.push({ url: String(url), opts });
      log.instances.push(this);
      this.queue = Promise.resolve();
      this.dead = false;
    }

    postMessage(data) {
      const msg = structuredClone(data);
      log.posted.push(msg);
      if (behavior === 'silent') return;
      const answer = () => {
        if (msg.warmup) { initFast(); return { id: msg.id, ready: true }; }
        if (behavior === 'english') return { id: msg.id, error: 'TypeError: x is undefined', code: null };
        try {
          return { id: msg.id, moves: solveFast(msg.state, msg.options || {}) };
        } catch (err) {
          return { id: msg.id, error: err.message, code: err.code || null };
        }
      };
      // Задания выполняются по очереди, как в настоящем Worker.
      this.queue = this.queue.then(() => new Promise((resolve) => {
        setTimeout(() => {
          if (!this.dead) this.dispatchEvent(Object.assign(new Event('message'), { data: answer() }));
          resolve();
        }, behavior === 'slow' ? workMs : 1);
      }));
    }

    fail(type = 'error') {
      this.dispatchEvent(new Event(type));
    }

    terminate() {
      this.dead = true;
      log.terminated++;
    }
  }
  globalThis.Worker = FakeWorker;
  return log;
}

let clientCase = 0;
async function freshClient() {
  clientCase++;
  return import(`../webapp/js/cube/fast-client.js?case=${clientCase}`);
}

test('fast-client: Worker работает — задания идут в него, настройки чистые', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  const log = installFakeWorker('ok');
  const C = await freshClient();
  await C.warmUpFast();
  assert.equal(log.created.length, 1);
  assert.match(log.created[0].url, /\/solver-fast\.worker\.js$/);
  assert.deepEqual(log.created[0].opts, { type: 'module' });

  const states = [1, 2, 3].map((s) => randomState(mulberry32(s + 500)));
  const answers = await Promise.all(states.map((s) => C.solveFastAsync(s, { improveMs: 0, junk: () => 1, timeoutMs: NaN })));
  answers.forEach((moves, k) => assertClean(states[k], moves, `задание ${k}`));
  // В Worker уходят только числовые настройки (функции не клонируются, NaN не нужен).
  for (const msg of log.posted.filter((m) => !m.warmup)) assert.deepEqual(msg.options, { improveMs: 0 });

  await assert.rejects(C.solveFastAsync('w'.repeat(54)), (err) => err.message.startsWith(PREFIX) && err.code === 'centers');
  await assert.rejects(C.solveFastAsync(null), (err) => err.code === 'format');
  const stats = C.fastClientStats();
  assert.equal(stats.mode, 'worker');
  assert.equal(stats.workerFailed, false);
  assert.equal(stats.workerJobs, 5);
  assert.equal(stats.mainJobs, 0);
  assert.equal(log.created.length, 1, 'Worker общий, создаётся один раз');
});

test('fast-client: timeoutMs NaN, Infinity или огромный не убивает Worker (регрессия)', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  const log = installFakeWorker('ok');
  const C = await freshClient();
  const state = applyMoves(SOLVED, "R U F'");
  for (const timeoutMs of [NaN, Infinity, 1e12, -1]) {
    const moves = await C.solveFastAsync(state, { timeoutMs });
    assertClean(state, moves, String(timeoutMs));
    // Даём сработать сторожу, если он был заведён неправильно (setTimeout(NaN) = сразу).
    await new Promise((r) => setTimeout(r, 5));
  }
  const stats = C.fastClientStats();
  assert.equal(stats.workerFailed, false, JSON.stringify(stats));
  assert.equal(stats.mainJobs, 0);
  assert.equal(log.terminated, 0);
});

test('fast-client: конструктор Worker бросает — решаем в основном потоке', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  installFakeWorker('ok', { throwOnCreate: true });
  const C = await freshClient();
  await C.warmUpFast();
  const state = applyMoves(SOLVED, "L2 D B'");
  assertClean(state, await C.solveFastAsync(state), 'main');
  const stats = C.fastClientStats();
  assert.equal(stats.mode, 'main');
  assert.equal(stats.workerFailed, true);
  assert.equal(stats.mainJobs, 1);
});

for (const type of ['error', 'messageerror']) {
  test(`fast-client: событие ${type} — ждущие задания доделываются в основном потоке`, async (t) => {
    t.after(() => { delete globalThis.Worker; });
    const log = installFakeWorker('silent');
    const C = await freshClient();
    const warm = C.warmUpFast();
    const states = [applyMoves(SOLVED, "R U R'"), applyMoves(SOLVED, "F2 D' L")];
    const pending = states.map((s) => C.solveFastAsync(s));
    const bad = C.solveFastAsync('w'.repeat(54));
    log.instances[0].fail(type);
    await warm; // разогрев не зависает и не отклоняется
    const answers = await Promise.all(pending);
    answers.forEach((moves, k) => assertClean(states[k], moves, `задание ${k}`));
    await assert.rejects(bad, (err) => err.code === 'centers' && err.message.startsWith(PREFIX));
    // Новые задания — сразу в основном потоке, новый Worker не создаётся.
    assertClean(states[0], await C.solveFastAsync(states[0]), 'после поломки');
    const stats = C.fastClientStats();
    assert.equal(stats.mode, 'main');
    assert.equal(stats.workerFailed, true);
    assert.equal(stats.mainJobs, 4); // три ждавших (включая ошибочный кубик) и одно новое
    assert.equal(log.terminated, 1);
    assert.equal(log.created.length, 1);
  });
}

test('fast-client: непонятная (английская) ошибка из Worker превращается в русский текст', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  installFakeWorker('english');
  const C = await freshClient();
  await assert.rejects(C.solveFastAsync(SOLVED), (err) => {
    assert.match(err.message, /^Не получилось найти решение/);
    assert.equal(err.code, undefined);
    return true;
  });
});

test('fast-client: Worker молчит — сторож переводит задание в основной поток', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  initFast();
  installFakeWorker('silent');
  const C = await freshClient();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const state = applyMoves(SOLVED, "B U' R2");
  let result = null;
  const p = C.solveFastAsync(state, { timeoutMs: 1000 }).then((m) => { result = m; });
  t.mock.timers.tick(25999); // 1000 + 25000 мс ещё не прошли
  await flush();
  assert.equal(C.fastClientStats().workerFailed, false);
  t.mock.timers.tick(2);
  await flush();
  assert.equal(C.fastClientStats().workerFailed, true);
  t.mock.timers.tick(20); // пауза перед решением в основном потоке
  await flush();
  await p;
  assertClean(state, result, 'после сторожа');
  assert.equal(C.fastClientStats().mainJobs, 1);
});

test('fast-client: разогрев с молчащим Worker не зависает навсегда', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  installFakeWorker('silent');
  const C = await freshClient();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  let done = false;
  const warm = C.warmUpFast().then(() => { done = true; });
  t.mock.timers.tick(30000);
  await flush();
  await warm;
  assert.equal(done, true);
  assert.equal(C.fastClientStats().workerFailed, true);
});

test('fast-client: очередь из долгих заданий не считается зависанием', async (t) => {
  t.after(() => { delete globalThis.Worker; });
  initFast();
  // Каждое задание Worker выполняет 20 с (медленный телефон и большой timeoutMs).
  const log = installFakeWorker('slow', { workMs: 20000 });
  const C = await freshClient();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const states = [applyMoves(SOLVED, "R U'"), applyMoves(SOLVED, "F D2")];
  const results = [];
  const all = Promise.all(states.map((s, k) => C.solveFastAsync(s, { timeoutMs: 4000 }).then((m) => { results[k] = m; })));
  // Второе задание ждёт первое 20 с, потом решается ещё 20 с: всего 40 с от отправки —
  // больше 4 + 25 с, но Worker всё это время отвечал, значит, он жив.
  for (let i = 0; i < 45; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  await all;
  states.forEach((s, k) => assertClean(s, results[k], `задание ${k}`));
  const stats = C.fastClientStats();
  assert.equal(stats.workerFailed, false, JSON.stringify(stats));
  assert.equal(stats.workerJobs, 2);
  assert.equal(stats.mainJobs, 0);
  assert.equal(log.terminated, 0);
});
