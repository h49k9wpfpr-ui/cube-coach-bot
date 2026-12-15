// Проверка учебных материалов в настоящем браузере (headless Chrome):
// - lessons.js грузится как ES-модуль без сборки (вместе с model.js);
// - каждый текстовый блок, разобранный renderMarkup из core/ui.js, даёт чистый HTML:
//   без «сырых» звёздочек, списки — одним <ul>, без пустых абзацев;
// - подсветка примера, ведомая trackHighlight, на каждом шаге CubePlayer стоит на той же детали.
//   node tests/browser/content.extra.check.js     → код выхода 1 при ошибке
import net from 'node:net';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIRST_PORT = 18981;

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
mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });

try {
  await withBrowser(async (page) => {
    // Нейтральная страница того же адреса: модули импортируются динамически.
    await page.open(`http://127.0.0.1:${port}/js/content/lessons.js`, { width: 390, height: 844, mobile: true });

    // 1. Разметка всех текстовых блоков через настоящий renderMarkup.
    const markup = await page.eval(`(async () => {
      const L = await import('/js/content/lessons.js');
      const ui = await import('/js/core/ui.js');
      const problems = [];
      let blocks = 0, lists = 0, strong = 0;
      for (const l of L.LESSONS) {
        l.blocks.forEach((b, k) => {
          if (!['text', 'tip', 'warn'].includes(b.type)) return;
          blocks++;
          const el = ui.renderMarkup(b.text);
          const where = l.id + '#' + k;
          if (el.textContent.includes('*')) problems.push(where + ': звёздочки в тексте');
          if (el.querySelector('em, code')) problems.push(where + ': случайный курсив или код');
          for (const ul of el.querySelectorAll('ul')) {
            lists++;
            if (ul.children.length < 2) problems.push(where + ': список из одного пункта (разорван?)');
            if (ul.previousElementSibling && ul.previousElementSibling.tagName === 'UL') problems.push(where + ': два списка подряд');
          }
          for (const p of el.querySelectorAll('p, li')) if (!p.textContent.trim()) problems.push(where + ': пустой абзац');
          const pairs = (b.text.match(/\\*\\*/g) || []).length / 2;
          strong += el.querySelectorAll('strong').length;
          if (el.querySelectorAll('strong').length !== pairs) problems.push(where + ': жирный текст разобран не полностью');
        });
      }
      return { problems, blocks, lists, strong, lessons: L.LESSONS.length, notation: L.NOTATION.length };
    })()`);
    check(markup.lessons === 11, `уроков ${markup.lessons}`);
    check(markup.blocks > 50 && markup.lists > 20 && markup.strong > 50, `мало блоков: ${JSON.stringify(markup)}`);
    for (const p of markup.problems) failures.push(p);

    // 2. Пример урока в CubePlayer: подсветка, ведомая trackHighlight, держится на детали.
    const player = await page.eval(`(async () => {
      const L = await import('/js/content/lessons.js');
      const M = await import('/js/cube/model.js');
      const { CubePlayer } = await import('/js/core/widgets.js');
      document.body.innerHTML = '<div id="host" style="width:360px"></div>';
      const host = document.getElementById('host');
      const problems = [];
      const ids = ['corners-right', 'daisy-side', 'middle-stuck', 'yco-two'];
      for (const id of ids) {
        const block = L.LESSONS.flatMap((l) => l.blocks).find((b) => b.id === id);
        const start = M.applyMoves(M.SOLVED, block.setup);
        const moves = M.parseMoves(block.moves);
        const frames = L.trackHighlight(block.highlight, moves);
        const want = block.highlight.map((i) => start[i]).sort().join('');
        const p = new CubePlayer(host, {
          start, moves, highlight: frames[0], showStrip: true,
          onStep: (i, pl) => pl.cube.highlight(frames[i]),
        });
        const lit = () => [...host.querySelectorAll('.c3d-sticker.c3d-on')].map((s) => s.dataset.c).sort().join('');
        const steps = [0, 1, Math.floor(moves.length / 2), moves.length, 0];
        for (const k of steps) {
          p.goTo(k);
          if (lit() !== want) problems.push(id + ': шаг ' + k + ' подсвечено ' + lit() + ', нужна деталь ' + want);
        }
        // Шаг вперёд с анимацией тоже переносит подсветку.
        p.cube.setSpeed(0);
        await p.next();
        if (lit() !== want) problems.push(id + ': после next() подсвечено ' + lit());
        await p.prev();
        if (lit() !== want) problems.push(id + ': после prev() подсвечено ' + lit());
        p.destroy();
      }
      return { problems, checked: ids.length };
    })()`);
    check(player.checked === 4, 'проверены не все примеры');
    for (const p of player.problems) failures.push(p);

    // 3. Снимок одного примера для глаз (в .tmp/, вне Git).
    await page.eval(`(async () => {
      const L = await import('/js/content/lessons.js');
      const M = await import('/js/cube/model.js');
      const ui = await import('/js/core/ui.js');
      const { CubePlayer } = await import('/js/core/widgets.js');
      const lesson = L.LESSON_BY_ID.corners;
      document.body.innerHTML = '<div id="host" style="padding:12px;width:360px;font:15px system-ui"></div>';
      const host = document.getElementById('host');
      host.appendChild(ui.renderMarkup(lesson.blocks.find((b) => b.type === 'text' && b.text.includes('Сколько раз')).text));
      const block = lesson.blocks.find((b) => b.id === 'corners-right');
      const frames = L.trackHighlight(block.highlight, block.moves);
      const p = new CubePlayer(host, { start: M.applyMoves(M.SOLVED, block.setup), moves: M.parseMoves(block.moves),
        highlight: frames[0], onStep: (i, pl) => pl.cube.highlight(frames[i]) });
      p.goTo(1);
      return true;
    })()`);
    await page.screenshot(path.join(ROOT, '.tmp', 'content-extra.png'));

    const errs = page.errors.filter((e) => !/favicon/i.test(String(e)));
    check(errs.length === 0, 'ошибки в консоли: ' + errs.join(' | '));
  });
} catch (err) {
  failures.push('сбой проверки: ' + (err && err.message ? err.message : err));
} finally {
  server.close();
}

if (failures.length) {
  console.error('✖ content.extra.check: ' + failures.length + ' проблем');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('✔ content.extra.check: разметка уроков и подсветка примеров в браузере — без ошибок');
