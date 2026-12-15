// Проверка решателя «как учат новичков» в настоящем браузере (headless Chrome): модуль грузится
// как ES-модуль без сборки, собирает случайные кубики, даёт задачи для тренировки и работает
// быстро; ошибок на странице нет.
//   node tests/browser/solver-beginner.extra.check.js     → код выхода 1 при ошибке
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIRST_PORT = 18981;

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
    // Нейтральный адрес того же сайта: модуль импортируется динамически.
    await page.open(`http://127.0.0.1:${port}/js/cube/solver-beginner.js`, { width: 390, height: 844, mobile: true });
    const out = await page.eval(`(async () => {
      const t0 = performance.now();
      const sb = await import('/js/cube/solver-beginner.js');
      const m = await import('/js/cube/model.js');
      const importMs = performance.now() - t0;
      const rng = m.mulberry32(2026);
      let solved = 0, chained = 0, maxMs = 0, total = 0, moves = 0;
      const titles = new Set();
      for (let k = 0; k < 200; k++) {
        const s = m.applyMoves(m.SOLVED, m.randomScramble(25, rng));
        const t = performance.now();
        const res = sb.solveBeginner(s);
        const ms = performance.now() - t;
        total += ms; maxMs = Math.max(maxMs, ms); moves += res.moveCount;
        let cur = s, ok = res.ok;
        for (const st of res.steps) {
          ok = ok && st.before === cur && m.applyMoves(st.before, st.moves) === st.after;
          titles.add(st.stage);
          cur = st.after;
        }
        if (ok) chained++;
        if (m.isSolved(cur)) solved++;
      }
      const practice = {};
      for (const st of sb.STAGES) {
        const p = sb.practiceState(st.id, m.mulberry32(5));
        practice[st.id] = {
          setupOk: m.applyMoves(m.SOLVED, p.setup) === p.state,
          current: sb.currentStage(p.state),
          hint: st.id === 'orient' ? null : sb.solveStage(p.state, st.id).every((x) => x.stage === st.id),
        };
      }
      const bad = sb.solveBeginner('w'.repeat(54));
      return { importMs, solved, chained, maxMs, avgMs: total / 200, avgMoves: moves / 200,
        stages: [...titles], practice, bad: { ok: bad.ok, error: bad.error } };
    })()`);
    check(out.solved === 200, `собрано ${out.solved} из 200`);
    check(out.chained === 200, `цепочка шагов верна в ${out.chained} из 200`);
    check(out.stages.length === 9, 'встречаются не все этапы: ' + out.stages.join(','));
    check(out.maxMs < 300, `самое долгое решение ${out.maxMs.toFixed(1)} мс`);
    check(out.avgMoves > 90 && out.avgMoves < 170, `в среднем ${out.avgMoves.toFixed(1)} ходов`);
    for (const [id, p] of Object.entries(out.practice)) {
      check(p.setupOk, `${id}: setup не приводит к задаче`);
      if (id !== 'orient') {
        check(p.current === id, `${id}: currentStage = ${p.current}`);
        check(p.hint === true, `${id}: подсказка не из этого этапа`);
      }
    }
    check(out.bad.ok === false && /цвет/.test(out.bad.error), 'неверный кубик: ' + JSON.stringify(out.bad));
    check(page.errors.length === 0, 'ошибки на странице: ' + JSON.stringify(page.errors));
    console.log(`solver-beginner в Chrome: импорт ${out.importMs.toFixed(0)} мс, 200 решений — в среднем `
      + `${out.avgMs.toFixed(2)} мс (максимум ${out.maxMs.toFixed(1)} мс), ${out.avgMoves.toFixed(1)} ходов`);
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
console.log('✓ solver-beginner.extra.check: всё в порядке');
