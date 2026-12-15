import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createConfigStore, checkWebAppUrl, tokenProblem, isValidToken, maskToken, resolveDataDir,
  resolvePort, DEFAULT_DATA_DIR, PROJECT_DIR, TOKEN_IN_TEXT_RE,
} from '../../server/config.js';
import { TOKEN, BOT_INFO, tempDir } from './helpers.js';

const mode = async (p) => (await fs.stat(p)).mode & 0o777;

test('save → load: токен, адрес и бот сохраняются; файл 600, папка 700, без временных файлов', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const dataDir = path.join(dir, 'data');
    const store = createConfigStore(dataDir);
    assert.equal(await store.load(), null);
    const saved = await store.save({ token: TOKEN, webAppUrl: 'https://me.github.io/cube-coach-bot/', bot: BOT_INFO });
    assert.equal(saved.token, TOKEN);
    assert.equal(await mode(store.file), 0o600);
    assert.equal(await mode(dataDir), 0o700);
    assert.deepEqual(await fs.readdir(dataDir), ['config.json']);
    const loaded = await store.load();
    assert.equal(loaded.token, TOKEN);
    assert.equal(loaded.webAppUrl, 'https://me.github.io/cube-coach-bot/');
    assert.deepEqual(loaded.bot, { id: BOT_INFO.id, username: BOT_INFO.username, first_name: BOT_INFO.first_name });
    assert.ok(loaded.savedAt);
  } finally {
    await cleanup();
  }
});

test('повторное сохранение перезаписывает файл атомарно и оставляет права 600', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const store = createConfigStore(dir);
    await store.save({ token: TOKEN, webAppUrl: '' });
    await store.save({ token: TOKEN, webAppUrl: 'https://a.example.org/app/' });
    assert.equal(await mode(store.file), 0o600);
    assert.equal((await store.load()).webAppUrl, 'https://a.example.org/app/');
    const leftovers = (await fs.readdir(dir)).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    await cleanup();
  }
});

test('forget удаляет файл; повторный forget — не ошибка', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const store = createConfigStore(dir);
    await store.save({ token: TOKEN });
    await store.forget();
    await assert.rejects(fs.stat(store.file), { code: 'ENOENT' });
    await store.forget();
    assert.equal(await store.load(), null);
  } finally {
    await cleanup();
  }
});

test('save отказывается сохранять неправильный токен или http-адрес', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const store = createConfigStore(dir);
    await assert.rejects(store.save({ token: 'nope' }));
    await assert.rejects(store.save({ token: TOKEN, webAppUrl: 'http://example.com/' }));
    assert.equal(await store.load(), null);
  } finally {
    await cleanup();
  }
});

test('повреждённый файл: load → null и понятная причина; широкие права исправляются', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const store = createConfigStore(dir);
    await fs.writeFile(store.file, '{ это не json', { mode: 0o644 });
    await fs.chmod(store.file, 0o644);
    assert.equal(await store.load(), null);
    assert.match(store.problem, /повреждён/);
    assert.equal(await mode(store.file), 0o600);

    await fs.writeFile(store.file, JSON.stringify({ token: 'abc' }));
    assert.equal(await store.load(), null);
    assert.match(store.problem, /токен/);
  } finally {
    await cleanup();
  }
});

test('папка данных — относительно кода, а не текущей папки; переменная окружения для тестов', () => {
  assert.equal(DEFAULT_DATA_DIR, path.join(PROJECT_DIR, 'data'));
  assert.ok(path.isAbsolute(DEFAULT_DATA_DIR));
  assert.equal(resolveDataDir({}), DEFAULT_DATA_DIR);
  assert.equal(resolveDataDir({ CUBE_COACH_DATA_DIR: '/tmp/x' }), path.resolve('/tmp/x'));
});

test('порт: по умолчанию 8877, из переменной, неверные значения → null', () => {
  assert.equal(resolvePort({}), 8877);
  assert.equal(resolvePort({ CUBE_COACH_PORT: '8794' }), 8794);
  assert.equal(resolvePort({ CUBE_COACH_PORT: '0' }), 0);
  assert.equal(resolvePort({ CUBE_COACH_PORT: 'abc' }), null);
  assert.equal(resolvePort({ CUBE_COACH_PORT: '70000' }), null);
  assert.equal(resolvePort({ CUBE_COACH_PORT: '-1' }), null);
});

test('формат токена и понятные подсказки', () => {
  assert.ok(isValidToken(TOKEN));
  assert.equal(tokenProblem(TOKEN), null);
  assert.equal(tokenProblem('  ' + TOKEN + '\n'), null, 'пробелы по краям не мешают');
  assert.match(tokenProblem(''), /BotFather/);
  assert.match(tokenProblem('bot' + TOKEN), /bot/);
  assert.match(tokenProblem('123456789 AAH'), /пробел/);
  assert.match(tokenProblem('123456789AAHfakeTokenForOfflineTests'), /двоеточие/);
  assert.match(tokenProblem('12ab:AAHfakeTokenForOfflineTests_abcdEFGH1234'), /цифры/);
  assert.match(tokenProblem('123456789:short'), /короткий/);
  assert.match(tokenProblem('123456789:' + 'a'.repeat(70)), /длинный/);
  assert.match(tokenProblem('123456789:AAHfakeTokenForOfflineTests_abcdEFGH12$4'), /лишние символы/);
  assert.ok(!isValidToken('123:abc'));
});

test('токен находится внутри всего сообщения BotFather', () => {
  const message = `Done! Use this token to access the HTTP API:\n${TOKEN}\nKeep your token secure`;
  assert.equal(message.match(TOKEN_IN_TEXT_RE)[0], TOKEN);
});

test('маска токена показывает только последние 4 символа', () => {
  assert.equal(maskToken(TOKEN), '…' + TOKEN.slice(-4));
  assert.ok(!maskToken(TOKEN).includes(TOKEN.slice(0, 10)));
  assert.equal(maskToken(''), null);
});

test('адрес Mini App: пусто или https; http и чужие схемы — с объяснением', () => {
  assert.deepEqual(checkWebAppUrl(''), { ok: true, value: '' });
  assert.deepEqual(checkWebAppUrl('  '), { ok: true, value: '' });
  assert.deepEqual(checkWebAppUrl('https://me.github.io/cube-coach-bot/'),
    { ok: true, value: 'https://me.github.io/cube-coach-bot/' });
  assert.equal(checkWebAppUrl('https://example.org').value, 'https://example.org/');
  assert.match(checkWebAppUrl('http://example.org/').error, /https/);
  assert.match(checkWebAppUrl('http://127.0.0.1:8787/app/').error, /только на вашем компьютере/);
  assert.equal(checkWebAppUrl('javascript:alert(1)').ok, false);
  assert.equal(checkWebAppUrl('просто текст').ok, false);
  assert.equal(checkWebAppUrl('https://user:pass@example.org/').ok, false);
  assert.equal(checkWebAppUrl('https://localhost/').ok, false);
  assert.equal(checkWebAppUrl('https://' + 'a'.repeat(3000) + '.org/').ok, false);
});
