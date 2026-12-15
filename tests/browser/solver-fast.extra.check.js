// Дополнительная проверка в настоящем Chrome (headless): короткий решатель, когда Worker
// ломается так, как бывает в настоящих браузерах. Во всех случаях решения должны найтись
// в основном потоке, а ошибка ввода — остаться понятной и русской.
//   node tests/browser/solver-fast.extra.check.js     (порт выбирает система; код 1 — ошибка)
//
//  1. ?fake=throw   — конструктор Worker бросает исключение (запрет политикой, старый браузер);
//  2. ?fake=classic — браузер не понимает {type: 'module'}: Worker грузится обычным скриптом,
//                     import в нём — синтаксическая ошибка;
//  3. /broken/...   — файл Worker не найден (404): так бывает при неполной выкладке сайта.

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { MIME } from '../../scripts/static-server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const webapp = path.join(root, 'webapp');
const WORKER_PATH = '/js/cube/solver-fast.worker.js';

// Сервер папки webapp/; под префиксом /broken/ — та же папка, но без файла Worker.
function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let broken = false;
      if (rel.startsWith('/broken/')) {
        broken = true;
        rel = rel.slice('/broken'.length);
      }
      if (broken && rel === WORKER_PATH) throw new Error('нет файла');
      const file = path.resolve(webapp, '.' + rel);
      if (!file.startsWith(webapp + path.sep)) throw new Error('вне папки');
      if (!(await stat(file)).isFile()) throw new Error('не файл');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(await readFile(file));
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const failures = [];
function check(cond, message) {
  if (!cond) failures.push(message);
}

function checkFallback(label, data, n) {
  check(data && data.done, `${label}: страница не закончила работу`);
  if (!data) return;
  check(!data.error, `${label}: ошибка на странице: ${data.error}`);
  check(data.results.length === n, `${label}: решено ${data.results.length} из ${n}`);
  for (const r of data.results) {
    check(r.solved, `${label}: решение не собирает кубик (${r.scramble} / ${r.rotation})`);
    check(r.length <= 30 && r.moves.every((m) => /^[URFDLB][2']?$/.test(m)), `${label}: странное решение ${r.moves.join(' ')}`);
  }
  check(data.parallel.length === 3 && data.parallel.every((r) => r.solved), `${label}: задания разом решены неверно`);
  check(typeof data.invalidError === 'string' && data.invalidError.startsWith('Кубик введён с ошибкой') && data.invalidCode === 'centers',
    `${label}: нет понятной ошибки ввода (${data.invalidError}, ${data.invalidCode})`);
  check(data.stats && data.stats.mode === 'main' && data.stats.workerFailed === true && data.stats.workerJobs === 0
    && data.stats.mainJobs >= n + 3, `${label}: ждали запасной путь в основном потоке: ${JSON.stringify(data.stats)}`);
}

const server = await startServer();
const base = `http://127.0.0.1:${server.address().port}`;
try {
  await withBrowser(async (page) => {
    const scenarios = [
      ['Конструктор Worker бросает', `${base}/dev/fast.html?n=2&seed=21&fake=throw`],
      ['Worker без поддержки модулей', `${base}/dev/fast.html?n=2&seed=22&fake=classic`],
      ['Файл Worker не найден (404)', `${base}/broken/dev/fast.html?n=2&seed=23`],
    ];
    for (const [label, url] of scenarios) {
      const before = page.errors.length;
      await page.open(url, { width: 390, height: 844, mobile: true });
      await page.waitFor('window.__fast && window.__fast.done', 60000);
      const data = await page.eval('window.__fast');
      checkFallback(label, data, 2);
      // Ждём только сообщение браузера о 404 самого файла Worker; другие ошибки консоли — провал.
      const errors = page.errors.slice(before)
        .filter((e) => !(label.includes('404') && /404|Failed to load resource/i.test(e)));
      check(errors.length === 0, `${label}: ошибки в консоли: ${errors.join(' | ')}`);
      console.log(`${label}: ${data.results.map((r) => `${r.length} х.`).join(', ')}; режим ${data.stats && data.stats.mode}`);
    }
  });
} catch (err) {
  failures.push('сбой проверки: ' + ((err && err.stack) || err));
} finally {
  server.close();
}

if (failures.length) {
  console.error('ПРОВАЛ solver-fast.extra.check:\n- ' + failures.join('\n- '));
  process.exit(1);
}
console.log('OK solver-fast.extra.check: при любой поломке Worker кубик решается в основном потоке.');
