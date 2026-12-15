import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { suggestWebAppUrl } from '../../server/config.js';

function repoWith(config) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cc-suggest-'));
  if (config !== null) {
    mkdirSync(path.join(dir, '.git'));
    writeFileSync(path.join(dir, '.git', 'config'), config);
  }
  return dir;
}

test('suggests GitHub Pages address from origin', () => {
  const cases = [
    ['[remote "origin"]\n\turl = https://github.com/Some-User/cube-coach-bot.git\n', 'https://some-user.github.io/cube-coach-bot/'],
    ['[remote "origin"]\n\turl = git@github.com:me/my.repo.git\n', 'https://me.github.io/my.repo/'],
    ['[remote "origin"]\n\turl = https://github.com/me/app\n', 'https://me.github.io/app/'],
    ['[remote "upstream"]\n\turl = https://github.com/me/app\n', null],
    ['[remote "origin"]\n\turl = https://gitlab.com/me/app.git\n', null],
    [null, null],
  ];
  for (const [config, expected] of cases) {
    const dir = repoWith(config);
    try {
      assert.equal(suggestWebAppUrl(dir), expected, String(config));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
