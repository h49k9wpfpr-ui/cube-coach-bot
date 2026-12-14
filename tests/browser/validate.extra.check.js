// Проверка validate.js в настоящем браузере (headless Chrome): модуль грузится как ES-модуль
// без сборки, работает без ошибок в консоли и даёт те же ответы, что и в Node.
//   node tests/browser/validate.extra.check.js     → код выхода 1 при ошибке
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIRST_PORT = 18961;

// Свободный порт рядом с назначенным (чтобы параллельные проверки не мешали друг другу).
async function freePort(from) {
  for (let port = from; port < from + 20; port++) {
    const free = await new Promise((resolve) => {
      const probe = net.createServer().once('error', () => resolve(false))
        .once('listening', () => probe.close(() => resolve(true)));
      probe.listen(port, '127.0.0.1');
    });
    if (free) return port;
  }
  throw new Error('нет свободного порта');
}

const port = await freePort(FIRST_PORT);
const server = await serveStatic(path.join(ROOT, 'webapp'), port);
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); };

try {
  await withBrowser(async (page) => {
    // Нейтральная страница того же адреса: модуль импортируется динамически.
    await page.open(`http://127.0.0.1:${port}/js/cube/validate.js`, { width: 390, height: 844, mobile: true });
    const out = await page.eval(`(async () => {
      const v = await import('/js/cube/validate.js');
      const m = await import('/js/cube/model.js');
      const rng = m.mulberry32(7);
      const s = m.randomState(rng);
      const swap = (x, i, j) => { const a = [...x]; [a[i], a[j]] = [a[j], a[i]]; return a.join(''); };
      // Правая грань введена повёрнутой на четверть оборота.
      const r = [...s];
      for (let k = 0; k < 9; k++) r[9 + k] = s[9 + (2 - (k % 3)) * 3 + Math.floor(k / 3)];
      // Одна клетка не того цвета.
      const one = s.slice(0, 0) + (s[0] === 'r' ? 'o' : 'r') + s.slice(1);
      let valid = 0;
      const t = performance.now();
      for (let k = 0; k < 300; k++) if (v.validateState(m.randomState(rng)).ok) valid++;
      const ms = performance.now() - t;
      const codes = (x) => v.validateState(x).errors.map((e) => e.code).join(',');
      return {
        solved: v.validateState(m.SOLVED).ok,
        valid,
        ms,
        mirror: codes(swap(s, m.CORNERS[0][0], m.CORNERS[0][1])),
        flip: codes(swap(s, m.EDGES[4][0], m.EDGES[4][1])),
        rotated: v.validateState(r.join('')).errors,
        one: v.validateState(one).errors.map((e) => e.message),
        nul: codes(null),
        counts: v.colorCounts(m.SOLVED),
        pieces: v.identifyPieces(m.applyMove(m.SOLVED, 'R')).corners.map((c) => c.piece).join(''),
        nCodes: v.ERROR_CODES.length,
      };
    })()`);
    check(out.solved === true, 'собранный кубик верен');
    check(out.valid === 300, `случайные кубики верны: ${out.valid}/300`);
    check(out.mirror === 'piece-mirror', 'piece-mirror: ' + out.mirror);
    check(out.flip === 'flip', 'flip: ' + out.flip);
    check(out.rotated.length === 1 && out.rotated[0].code === 'face-rotated'
      && out.rotated[0].facelets.join() === '9,10,11,12,13,14,15,16,17'
      && /^Похоже, правая грань введена повёрнутой/.test(out.rotated[0].message), 'face-rotated: ' + JSON.stringify(out.rotated));
    check(out.one.length === 2 && /скорее всего, на верхней грани, в верхнем ряду слева\.$/.test(out.one[1]),
      'точная клетка: ' + JSON.stringify(out.one));
    check(out.nul === 'format', 'null → format');
    check(Object.values(out.counts).every((n) => n === 9), 'colorCounts');
    check(out.pieces === '41207563', 'identifyPieces R: ' + out.pieces);
    check(out.nCodes === 11, 'ERROR_CODES: ' + out.nCodes);
    check(out.ms < 1500, `300 проверок за ${out.ms.toFixed(0)} мс`);
    check(page.errors.length === 0, 'ошибки на странице: ' + JSON.stringify(page.errors));
    console.log(`validate.js в Chrome: 300 проверок за ${out.ms.toFixed(0)} мс, ошибок на странице ${page.errors.length}`);
  });
} catch (e) {
  failures.push('сбой проверки: ' + e.message);
} finally {
  server.close();
}

if (failures.length) {
  console.log('✗ ' + failures.join('\n✗ '));
  process.exit(1);
}
console.log('✓ validate.extra.check: всё в порядке');
