// Настоящий процесс `node server/index.js` — без токена (значит, без запросов в Telegram),
// с временной папкой данных, без открытия браузера.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../../server/index.js';
import { tempDir } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function run(env, { cwd = ROOT } = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js'), '--no-open'], {
    cwd,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CUBE_COACH_NO_OPEN: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  return {
    child,
    exited,
    output: () => output,
    async waitFor(re, timeoutMs = 8000) {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const m = re.exec(output);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 20));
      }
      child.kill('SIGKILL');
      throw new Error('Не дождались вывода: ' + re + '\n' + output);
    },
  };
}

test('настоящий процесс: печатает адрес настройки, отдаёт /setup и /api/status, корректно завершается', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  // cwd — временная папка: данные и страницы должны находиться относительно кода, а не cwd.
  const proc = run({ CUBE_COACH_PORT: '0', CUBE_COACH_DATA_DIR: tmp.dir }, { cwd: tmp.dir });
  const [, url] = await proc.waitFor(/(http:\/\/127\.0\.0\.1:\d+)\/setup/);
  assert.match(proc.output(), /Бот ещё не подключён/);

  const page = await fetch(url + '/setup');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Проверить и запустить/);
  const status = await (await fetch(url + '/api/status')).json();
  assert.equal(status.configured, false);
  assert.equal(status.app, 'cube-coach');

  proc.child.kill('SIGTERM');
  const { code } = await proc.exited;
  assert.equal(code, 0);
  assert.match(proc.output(), /До встречи/);
});

test('порт занят чужой программой: понятное сообщение, выход с кодом 1, чужой сервер жив', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const foreign = http.createServer((req, res) => res.end('чужой сервер'));
  await new Promise((r) => foreign.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => foreign.close(r)));
  const { port } = foreign.address();

  const proc = run({ CUBE_COACH_PORT: String(port), CUBE_COACH_DATA_DIR: tmp.dir });
  const { code } = await proc.exited;
  assert.equal(code, 1);
  assert.match(proc.output(), new RegExp(`Порт ${port} уже занят другой программой`));
  assert.match(proc.output(), /CUBE_COACH_PORT=/);
  const still = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(await still.text(), 'чужой сервер');
});

test('порт занят другой копией Cube Coach: подсказывает адрес и выходит спокойно', async (t) => {
  const tmp = await tempDir();
  t.after(tmp.cleanup);
  const first = await startServer({ port: 0, dataDir: tmp.dir, fetchImpl: async () => { throw new Error('offline'); } });
  t.after(() => first.close());

  const proc = run({ CUBE_COACH_PORT: String(first.port), CUBE_COACH_DATA_DIR: tmp.dir });
  const { code } = await proc.exited;
  assert.equal(code, 0);
  assert.match(proc.output(), /Cube Coach уже запущен/);
  assert.match(proc.output(), new RegExp(`127\\.0\\.0\\.1:${first.port}/setup`));
});

test('неверный CUBE_COACH_PORT → понятное сообщение', async () => {
  const proc = run({ CUBE_COACH_PORT: 'восемь' });
  const { code } = await proc.exited;
  assert.equal(code, 1);
  assert.match(proc.output(), /CUBE_COACH_PORT/);
});
