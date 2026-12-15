// Хранилище (webapp/js/core/storage.js) офлайн: localStorage и облако Telegram подменены.
// Главное: очистка истории таймера и сброс прогресса не откатываются при синхронизации —
// ни из старой копии в облаке, ни с другого устройства, которое ещё не знает о сбросе.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

/** Подменный localStorage одного устройства. */
function fakeLocalStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(),
    map: m,
  };
}

/** Облако Telegram (одно на все устройства человека). */
const cloudStore = new Map();
const cloudCalls = [];
const WebApp = {
  initData: 'query_id=TEST&auth_date=1700000000&hash=fake',
  isVersionAtLeast: () => true,
  CloudStorage: {
    setItem: (k, v, cb) => { cloudCalls.push(['set', k]); cloudStore.set(k, String(v)); cb(null, true); },
    getItems: (ks, cb) => cb(null, Object.fromEntries(ks.map((k) => [k, cloudStore.has(k) ? cloudStore.get(k) : '']))),
    getKeys: (cb) => cb(null, [...cloudStore.keys()]),
    removeItem: (k, cb) => { cloudCalls.push(['remove', k]); cloudStore.delete(k); cb(null, true); },
  },
};
globalThis.window = { Telegram: { WebApp }, localStorage: fakeLocalStorage() };

/**
 * Устройство: свой экземпляр модуля (своя память) и свой localStorage; облако общее.
 * run(fn) подставляет localStorage этого устройства на время вызова.
 */
async function device(name) {
  const ls = fakeLocalStorage();
  const mod = await import(`../webapp/js/core/storage.js?device=${name}`);
  const run = async (fn) => {
    const keep = globalThis.window.localStorage;
    globalThis.window.localStorage = ls;
    try {
      return await fn(mod);
    } finally {
      globalThis.window.localStorage = keep;
    }
  };
  return { name, ls, mod, run };
}

const cloudJson = (key) => (cloudStore.has(`cc_${key}`) ? JSON.parse(cloudStore.get(`cc_${key}`)) : null);
const solve = (at, extra = {}) => ({ ms: 10000 + at, scramble: 'R U', at, penalty: null, ...extra });
let pure;

before(async () => {
  pure = await import(`../webapp/js/core/storage.js?pure=1`); // свой экземпляр модуля
});

describe('getProgress: странные данные не роняют экраны', () => {
  test('lessons и practice не объекты, null, строки, отрицательные числа', async () => {
    const d = await device('weird');
    await d.run((s) => {
      for (const bad of [null, 'x', 5, [], { lessons: null, practice: 'abc', solves: -3, guided: 'много' },
        { lessons: [1, 2], practice: [3], solves: '7', guided: 2.9 }, { lessons: { intro: 'yes', moves: { done: true } } }]) {
        const p = pure.normaliseProgress(bad);
        assert.equal(typeof p.lessons, 'object');
        assert.ok(!Array.isArray(p.lessons) && !Array.isArray(p.practice));
        assert.ok(Number.isInteger(p.solves) && p.solves >= 0);
        assert.ok(Number.isInteger(p.guided) && p.guided >= 0);
      }
      assert.deepEqual(pure.normaliseProgress({ lessons: [1, 2], practice: [3], solves: '7', guided: 2.9 }).solves, 7);
      assert.deepEqual(pure.normaliseProgress({ lessons: { intro: 'yes', moves: { done: true } } }).lessons, { moves: { done: true, at: 0 } });
      // Как и раньше в isLessonDone: пройден только урок-объект с done.
      assert.deepEqual(pure.normaliseProgress({ lessons: { intro: true, notation: { done: 'да', at: 5 } } }).lessons, { notation: { done: true, at: 5 } });
      // Через сам модуль: запись с мусором → getProgress, isLessonDone и счётчики работают.
      d.ls.setItem('cubecoach.progress', JSON.stringify({ v: { lessons: null, practice: 'abc', solves: -1 }, t: 1 }));
      assert.deepEqual(s.getProgress().lessons, {});
      assert.equal(s.isLessonDone('intro'), false);
      s.markLessonDone('intro');
      s.countPractice('cross');
      s.countSolve('guided');
      const p = s.getProgress();
      assert.equal(s.isLessonDone('intro'), true);
      assert.deepEqual(p.practice, { cross: 1 });
      assert.equal(p.solves, 1);
      assert.equal(p.guided, 1);
    });
  });

  test('«__proto__» в данных из облака не портит объекты', () => {
    const p = pure.normaliseProgress(JSON.parse('{"lessons":{"__proto__":{"done":true}},"practice":{"__proto__":5,"cross":2}}'));
    assert.deepEqual(Object.keys(p.lessons), []);
    assert.deepEqual(p.practice, { cross: 2 });
    assert.equal(Object.getPrototypeOf(p.practice), Object.prototype);
  });
});

describe('mergeTimes и mergeProgress (чистые функции)', () => {
  test('история: объединение без повторов, очищенное и удалённое не возвращается', () => {
    const local = { v: [solve(5), solve(30)], t: 40, cleared: 20, deleted: [25] };
    const remote = { v: [solve(1), solve(5), solve(25), solve(31)], t: 35 };
    const m = pure.mergeTimes(local, remote);
    assert.deepEqual(m.v.map((x) => x.at), [30, 31], 'сборки до очистки и удалённая не вернулись');
    assert.equal(m.cleared, 20);
    assert.equal(m.t, 40);
    assert.deepEqual(m.deleted, [25]);
    const old = pure.mergeTimes({ v: [], t: 50, cleared: 40 }, { v: [solve(5), solve(45), solve(46)], t: 30, deleted: [10, 45] });
    assert.deepEqual(old.v.map((x) => x.at), [46]);
    assert.deepEqual(old.deleted, [45], 'удалённые раньше очистки больше не нужны');
    const m2 = pure.mergeTimes({ v: [solve(30)], t: 1, deleted: [31] }, { v: [solve(30), solve(31), solve(32)], t: 2 });
    assert.deepEqual(m2.v.map((x) => x.at), [30, 32]);
    assert.deepEqual(m2.deleted, [31]);
  });

  test('прогресс: сброс побеждает старые данные другого устройства, новое не теряется', () => {
    const resetHere = { lessons: {}, practice: {}, solves: 0, guided: 0, resetAt: 100 };
    const stale = {
      lessons: { intro: { done: true, at: 50 }, cross: { done: true, at: 150 } },
      practice: { cross: 4 }, solves: 9, guided: 2,
    };
    const m = pure.mergeProgress(resetHere, stale);
    assert.deepEqual(Object.keys(m.lessons), ['cross'], 'урок, пройденный после сброса, остался');
    assert.deepEqual(m.practice, {});
    assert.equal(m.solves, 0);
    assert.equal(m.resetAt, 100);
    // Оба знают о сбросе — ничего не теряем: уроки объединяются, счётчики — максимум.
    const a = { lessons: { a: { done: true, at: 120 } }, practice: { cross: 2 }, solves: 3, resetAt: 100 };
    const b = { lessons: { b: { done: true, at: 130 } }, practice: { cross: 1, daisy: 1 }, solves: 5, resetAt: 100 };
    const ab = pure.mergeProgress(a, b);
    assert.deepEqual(Object.keys(ab.lessons).sort(), ['a', 'b']);
    assert.deepEqual(ab.practice, { cross: 2, daisy: 1 });
    assert.equal(ab.solves, 5);
  });
});

describe('синхронизация двух устройств через облако Telegram', () => {
  test('очистка истории таймера сразу уходит в облако и не откатывается', async () => {
    cloudStore.clear();
    const A = await device('a1');
    const B = await device('b1');
    const old = [solve(1000), solve(2000)];
    // Оба устройства знают о двух сборках, в облаке — они же.
    await A.run(async (s) => { s.set('times', old); await s.flushCloud(); });
    await B.run(async (s) => { assert.equal(await s.syncFromCloud(), true); assert.equal(s.get('times').length, 2); });

    // A очищает историю: облако обновляется сразу, без задержки.
    await A.run(async (s) => {
      const calls = cloudCalls.length;
      s.clearTimes();
      assert.ok(cloudCalls.length > calls, 'запись в облако не ушла сразу');
      assert.deepEqual(s.get('times'), []);
    });
    assert.deepEqual(cloudJson('times').v, []);
    assert.ok(cloudJson('times').cleared > 2000, 'нет надгробия очистки');

    // B ничего не знает, синхронизируется — старые сборки исчезают и там.
    await B.run(async (s) => {
      assert.equal(await s.syncFromCloud(), true);
      assert.deepEqual(s.get('times'), []);
      // Новая сборка после очистки сохраняется и уходит в облако.
      s.set('times', [solve(Date.now() + 10)]);
      await s.flushCloud();
    });
    await A.run(async (s) => {
      await s.syncFromCloud();
      assert.equal(s.get('times').length, 1, 'новая сборка с другого устройства пришла');
    });
  });

  test('очистка без связи: старая копия в облаке не возвращает сборки, облако догоняет', async () => {
    cloudStore.clear();
    const A = await device('a2');
    const old = [solve(1000), solve(2000)];
    await A.run(async (s) => { s.set('times', old); await s.flushCloud(); });
    // Облако «недоступно» в момент очистки: запись не дошла.
    const keep = WebApp.CloudStorage.setItem;
    WebApp.CloudStorage.setItem = (k, v, cb) => cb(new Error('offline'), false);
    await A.run((s) => s.clearTimes());
    WebApp.CloudStorage.setItem = keep;
    assert.equal(cloudJson('times').v.length, 2, 'в облаке всё ещё старая копия');
    await A.run(async (s) => {
      await s.syncFromCloud();
      assert.deepEqual(s.get('times'), [], 'старые сборки вернулись из облака');
      await s.flushCloud();
    });
    assert.deepEqual(cloudJson('times').v, [], 'облако не получило очищенную историю');
    assert.ok(cloudJson('times').cleared, 'облако не получило надгробие');
  });

  test('удалённая сборка не возвращается с другого устройства', async () => {
    cloudStore.clear();
    const A = await device('a3');
    const B = await device('b3');
    await A.run(async (s) => { s.set('times', [solve(1), solve(2), solve(3)]); await s.flushCloud(); });
    await B.run((s) => s.syncFromCloud());
    await A.run(async (s) => { s.set('times', s.get('times').filter((x) => x.at !== 2)); await s.flushCloud(); });
    // B добавляет свою сборку, ещё не зная об удалении, и отправляет всё в облако.
    await B.run(async (s) => { s.set('times', [...s.get('times'), solve(4)]); await s.flushCloud(); });
    await A.run(async (s) => {
      await s.syncFromCloud();
      assert.deepEqual(s.get('times').map((x) => x.at), [1, 3, 4]);
      await s.flushCloud();
    });
    await B.run(async (s) => {
      await s.syncFromCloud();
      assert.deepEqual(s.get('times').map((x) => x.at), [1, 3, 4], 'удалённая на A сборка осталась на B');
    });
  });

  test('сброс прогресса не откатывается устройством, которое о нём не знало', async () => {
    cloudStore.clear();
    const A = await device('a4');
    const B = await device('b4');
    await A.run(async (s) => {
      s.markLessonDone('intro');
      s.markLessonDone('notation');
      s.countPractice('cross');
      s.countSolve('guided');
      await s.flushCloud();
    });
    await B.run(async (s) => {
      await s.syncFromCloud();
      assert.equal(s.isLessonDone('intro'), true);
    });
    await A.run((s) => {
      const calls = cloudCalls.length;
      s.resetProgress();
      assert.ok(cloudCalls.length > calls, 'сброс не ушёл в облако сразу');
      assert.equal(s.isLessonDone('intro'), false);
    });
    // B, не синхронизировавшись, проходит ещё урок и отправляет свой (старый) прогресс.
    await new Promise((r) => setTimeout(r, 5));
    await B.run(async (s) => {
      s.markLessonDone('cross');
      s.countSolve('solve');
      await s.flushCloud();
    });
    // Облако теперь от B, но надгробия сброса там нет; A синхронизируется.
    await A.run(async (s) => {
      await s.syncFromCloud();
      const p = s.getProgress();
      assert.equal(s.isLessonDone('intro'), false, 'урок до сброса вернулся');
      assert.equal(s.isLessonDone('notation'), false, 'урок до сброса вернулся');
      assert.equal(s.isLessonDone('cross'), true, 'урок после сброса потерялся');
      assert.equal(p.solves, 0, 'счётчики устройства, не знавшего о сбросе, вернулись');
      await s.flushCloud();
    });
    assert.ok(cloudJson('progress').v.resetAt > 0, 'надгробие сброса не вернулось в облако');
    await B.run(async (s) => {
      await s.syncFromCloud();
      assert.equal(s.isLessonDone('intro'), false, 'на B остался урок до сброса');
      assert.equal(s.isLessonDone('cross'), true);
    });
  });

  test('настройки: побеждает более свежая запись; синхронизация без изменений — false', async () => {
    cloudStore.clear();
    const A = await device('a5');
    const B = await device('b5');
    await A.run(async (s) => { s.setSetting('speed', 2.6); await s.flushCloud(); });
    await B.run(async (s) => {
      assert.equal(await s.syncFromCloud(), true);
      assert.equal(s.getSettings().speed, 2.6);
      assert.equal(await s.syncFromCloud(), false, 'повторная синхронизация что-то поменяла');
    });
  });

  test('сломанная запись в облаке не мешает', async () => {
    cloudStore.clear();
    cloudStore.set('cc_times', '{нет');
    cloudStore.set('cc_progress', JSON.stringify({ v: { lessons: null, practice: 7 }, t: 5 }));
    const A = await device('a6');
    await A.run(async (s) => {
      await s.syncFromCloud();
      assert.deepEqual(s.getProgress().lessons, {});
      assert.equal(s.isLessonDone('intro'), false);
    });
  });
});
