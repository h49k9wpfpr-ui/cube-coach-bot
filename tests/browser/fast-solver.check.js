// Проверка в настоящем Chrome (headless): короткий решатель через модульный Web Worker.
//   node tests/browser/fast-solver.check.js      (порт 8791; код выхода 1 — ошибка)
//
// Открывает webapp/dev/fast.html: страница строит таблицы в Worker, решает несколько
// случайных (в том числе повёрнутых целиком) кубиков, три кубика разом и проверяет ошибку
// ввода; основной поток при этом должен оставаться свободным.
// Затем то же в режиме без Worker (?noworker=1) — запасной путь в основном потоке.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}/dev/fast.html`;

const failures = [];
function check(cond, message) {
  if (!cond) failures.push(message);
}

function checkRun(label, data, { n, mode }) {
  check(data && data.done, `${label}: страница не закончила работу`);
  if (!data) return;
  check(!data.error, `${label}: ошибка на странице: ${data.error}`);
  check(data.results.length === n, `${label}: решено ${data.results.length} из ${n}`);
  for (const r of data.results) {
    check(r.solved, `${label}: решение не собирает кубик (${r.scramble} / ${r.rotation})`);
    check(r.length <= 30, `${label}: слишком длинное решение ${r.length}`);
    check(r.moves.every((m) => /^[URFDLB][2']?$/.test(m)), `${label}: странные ходы ${r.moves.join(' ')}`);
  }
  const within = data.results.filter((r) => r.length <= 22).length;
  check(within >= Math.ceil(n * 0.8), `${label}: ≤ 22 ходов только ${within} из ${n}`);
  check(data.parallel.length === 3 && data.parallel.every((r) => r.solved && r.length <= 30),
    `${label}: задания, отправленные разом, решены неверно: ${JSON.stringify(data.parallel)}`);
  check(typeof data.invalidError === 'string' && data.invalidError.startsWith('Кубик введён с ошибкой'),
    `${label}: нет понятной ошибки для неправильного кубика (${data.invalidError})`);
  check(data.invalidCode === 'centers', `${label}: код ошибки ${data.invalidCode}, ждали centers`);
  check(data.stats && data.stats.mode === mode, `${label}: режим ${data.stats && data.stats.mode}, ждали ${mode}`);
  if (mode === 'worker') {
    check(data.stats.workerJobs >= n + 1 && data.stats.mainJobs === 0 && !data.stats.workerFailed,
      `${label}: задания должны идти через Worker: ${JSON.stringify(data.stats)}`);
  } else {
    check(data.stats.mainJobs >= n, `${label}: задания должны идти в основном потоке: ${JSON.stringify(data.stats)}`);
  }
}

const server = await serveStatic(path.join(root, 'webapp'), PORT);
try {
  await withBrowser(async (page) => {
    const n = 6;
    // improve=250: каждое решение ищется ≥ 250 мс — в основном потоке это был бы заметный рывок.
    await page.open(`${BASE}?n=${n}&seed=7&improve=250`, { width: 390, height: 844, mobile: true });
    await page.waitFor('window.__fast && window.__fast.done', 60000);
    const worker = await page.eval('window.__fast');
    checkRun('Worker', worker, { n, mode: 'worker' });
    check(worker.maxGapMs < 150, `Worker: основной поток был занят ${worker.maxGapMs} мс подряд — интерфейс бы подвис`);
    await page.screenshot(path.join(root, '.tmp/fast-solver.png'));
    const avg = worker.results.reduce((s, r) => s + r.length, 0) / worker.results.length;
    console.log(`Worker: таблицы ${worker.warmMs} мс; решения ${worker.results.map((r) => `${r.length} х. за ${r.ms} мс`).join(', ')}; средняя длина ${avg.toFixed(1)}; самая долгая занятость основного потока ${worker.maxGapMs} мс`);

    await page.open(`${BASE}?n=2&seed=11&improve=250&noworker=1`, { width: 390, height: 844, mobile: true });
    await page.waitFor('window.__fast && window.__fast.done', 60000);
    const main = await page.eval('window.__fast');
    checkRun('Без Worker', main, { n: 2, mode: 'main' });
    // Замер честный: без Worker основной поток действительно занят ≥ 250 мс подряд.
    check(main.maxGapMs >= 200, `Без Worker: замер занятости не сработал (${main.maxGapMs} мс)`);
    console.log(`Без Worker: решения ${main.results.map((r) => `${r.length} х. за ${r.ms} мс`).join(', ')}; основной поток занят до ${main.maxGapMs} мс`);

    check(page.errors.length === 0, `ошибки в консоли: ${page.errors.join(' | ')}`);
  });
} catch (err) {
  failures.push('сбой проверки: ' + ((err && err.stack) || err));
} finally {
  server.close();
}

if (failures.length) {
  console.error('ПРОВАЛ fast-solver.check:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('OK fast-solver.check: короткий решатель работает в Web Worker и без него, ошибок в консоли нет.');
