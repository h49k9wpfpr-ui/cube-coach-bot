// Полная проверка проекта: синтаксис, импорты, тесты, проверки в браузере, утечки секретов.
//   npm run check            — всё
//   npm run check -- --fast  — без проверок в браузере

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fast = process.argv.includes('--fast');
let failed = 0;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.git', 'data', '.tmp'].includes(name)) continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function step(title, fn) {
  process.stdout.write(`\n▶ ${title}\n`);
  try {
    const ok = fn();
    if (ok === false) { failed += 1; console.log('  ✗ не прошло'); } else console.log('  ✓ ок');
  } catch (e) {
    failed += 1;
    console.log('  ✗ ' + e.message);
  }
}

const files = walk(ROOT);
const jsFiles = files.filter((f) => f.endsWith('.js'));

step(`Синтаксис ${jsFiles.length} JS-файлов`, () => {
  let ok = true;
  for (const f of jsFiles) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) { ok = false; console.log('  ' + path.relative(ROOT, f) + '\n' + r.stderr); }
  }
  return ok;
});

step('Относительные импорты указывают на существующие файлы', () => {
  let ok = true;
  // Только настоящие инструкции: начало строки, без комментариев. В проверках браузера
  // import('./…') внутри page.eval — это код страницы, а не модуль Node, его не считаем.
  const re = /^[ \t]*(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|(?<![\w.$])import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm;
  for (const f of jsFiles) {
    let src = readFileSync(f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^[ \t]*\/\/.*$/gm, '');
    if (f.includes(`${path.sep}tests${path.sep}browser${path.sep}`)) src = src.replace(/import\(/g, 'import_(');
    let m;
    while ((m = re.exec(src))) {
      const spec = m[1] || m[2];
      if (spec.includes('${')) continue;
      const target = path.resolve(path.dirname(f), spec);
      if (!existsSync(target)) { ok = false; console.log(`  ${path.relative(ROOT, f)} → ${spec} (нет файла)`); }
    }
  }
  // Экраны, на которые ссылается роутер
  const router = readFileSync(path.join(ROOT, 'webapp/js/core/router.js'), 'utf8');
  for (const [, name] of router.matchAll(/screen:\s*'([^']+)'/g)) {
    if (!existsSync(path.join(ROOT, 'webapp/js/screens', name + '.js'))) { ok = false; console.log('  нет экрана: ' + name); }
  }
  return ok;
});

step('Браузерный код не тянет модули Node и сторонние адреса', () => {
  let ok = true;
  for (const f of jsFiles.filter((x) => x.includes(`${path.sep}webapp${path.sep}`))) {
    const src = readFileSync(f, 'utf8');
    if (/from\s+['"]node:/.test(src)) { ok = false; console.log('  node: импорт в ' + path.relative(ROOT, f)); }
    const urls = [...src.matchAll(/https?:\/\/[^\s'"`)]+/g)].map((m) => m[0])
      .filter((u) => !/^https:\/\/(t\.me|telegram\.org|core\.telegram\.org)\b/.test(u) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(u) && !/w3\.org/.test(u));
    if (urls.length) { ok = false; console.log('  внешние адреса в ' + path.relative(ROOT, f) + ': ' + urls.join(', ')); }
  }
  return ok;
});

step('Модульные тесты (node --test)', () => {
  const r = spawnSync(process.execPath, ['--test', 'tests/**/*.test.js'], { cwd: ROOT, encoding: 'utf8' });
  const tail = (r.stdout || '').split('\n').filter((l) => /^ℹ (tests|pass|fail)/.test(l));
  console.log('  ' + tail.join('\n  '));
  if (r.status !== 0) console.log((r.stdout || '').split('\n').filter((l) => /✖|not ok|Error/.test(l)).slice(0, 30).join('\n'));
  return r.status === 0;
});

if (!fast) {
  const checks = existsSync(path.join(ROOT, 'tests/browser'))
    ? readdirSync(path.join(ROOT, 'tests/browser')).filter((f) => f.endsWith('.check.js')).sort()
    : [];
  for (const c of checks) {
    step(`Браузер: ${c}`, () => {
      const r = spawnSync(process.execPath, [path.join('tests/browser', c)], { cwd: ROOT, encoding: 'utf8', timeout: 240000 });
      if (r.status !== 0) console.log(((r.stdout || '') + (r.stderr || '')).split('\n').slice(-25).join('\n'));
      return r.status === 0;
    });
  }
}

step('В Git не попадают секреты и данные бота', () => {
  const r = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  const tracked = r.stdout.split('\n').filter(Boolean);
  const bad = tracked.filter((f) => f.startsWith('data/') || /(^|\/)\.env/.test(f));
  const tokenRe = /\b\d{6,12}:[A-Za-z0-9_-]{35}\b/;
  for (const f of tracked) {
    const full = path.join(ROOT, f);
    if (!existsSync(full) || statSync(full).size > 2e6) continue;
    const text = readFileSync(full, 'utf8');
    if (tokenRe.test(text) && !/test|fake|example/i.test(f)) bad.push(f + ' (похоже на токен)');
  }
  if (bad.length) console.log('  ' + bad.join('\n  '));
  return bad.length === 0;
});

console.log(failed ? `\n✗ Проблем: ${failed}` : '\n✓ Все проверки пройдены');
process.exit(failed ? 1 : 0);
