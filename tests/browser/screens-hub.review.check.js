// Проверка экранов «Главная», «Настройки», «Тренировка» по замечаниям сквозного ревью —
// чтобы найденное не вернулось. Headless Chrome, офлайн (scripts/fake-telegram.js).
//   node tests/browser/screens-hub.review.check.js
// Порт 8831. Скриншоты — .tmp/screens-hub-review-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - плитки со значками этапов в «Тренировке» в тёмной теме тёмные, как и во всём приложении:
//    тот же фон, что у плиток раздела «Ещё» (общий .list-icon), а не почти белые квадраты
//    (тёмная тема Telegram и тёмная тема системы в обычном браузере; светлая не испортилась);
//  - на всех трёх экранах в тёмной теме ни одна плитка-значок не светится белым пятном;
//  - (заметка, не провал) эмодзи этапа различим на своей плитке — по пикселям снимка экрана.
//    Эмодзи берётся из уроков (content/lessons.js), поэтому плохо видный значок — заметка
//    для владельца уроков, а не ошибка этого экрана.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8831;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MINE = new Set(['home', 'settings', 'train']);

const failures = [];
const notes = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) {
    failures.push(msg);
    console.log('  ✗ ' + msg);
  }
}
const shots = [];

function foreignError(text) {
  const m = [...String(text).matchAll(/\/js\/screens\/([\w-]+)\.js/g)].map((x) => x[1]);
  return m.length > 0 && m.every((name) => !MINE.has(name) && !name.startsWith('_hub-'));
}

// В странице: цвет, который человек на самом деле видит у элемента, — фон элемента, наложенный
// на фоны всех его предков (полупрозрачные color-mix(…, transparent) учитываются), и яркость
// по WCAG (0 — чёрный, 1 — белый). Разбирает и rgb()/rgba(), и color(srgb …) из color-mix.
const PAINT = `(() => {
  const parse = (s) => {
    let m = /^rgba?\\(([^)]+)\\)$/.exec(s);
    if (m) {
      const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    }
    m = /^color\\(srgb\\s+([^)]+)\\)$/.exec(s);
    if (m) {
      const [rgb, a] = m[1].split('/');
      const p = rgb.trim().split(/\\s+/).map(Number);
      return [p[0] * 255, p[1] * 255, p[2] * 255, a === undefined ? 1 : Number(a)];
    }
    return null;
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  window.__paint = (el) => {
    const chain = [];
    for (let e = el; e; e = e.parentElement) chain.push(getComputedStyle(e).backgroundColor);
    let out = [255, 255, 255];
    for (const s of chain.reverse()) {
      const c = parse(s);
      if (!c) return { error: 'не разобрать цвет ' + s };
      const a = c[3];
      out = out.map((v, i) => v * (1 - a) + c[i] * a);
    }
    return { rgb: out.map((v) => Math.round(v)), lum: Math.round(lum(out) * 1000) / 1000, own: getComputedStyle(el).backgroundColor };
  };
  return true;
})()`;

/** PNG (8 бит, RGB или RGBA, без чересстрочности — так снимает Chrome) → {w, h, bpp, px}. */
function decodePng(buf) {
  let pos = 8;
  let w = 0;
  let h = 0;
  let type = -1;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (name === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      type = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error('неожиданный PNG');
    }
    if (name === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : 0;
  if (!bpp) throw new Error('неожиданный тип PNG ' + type);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = v & 255;
    }
  }
  return { w, h, bpp, px };
}
const lumOf = (r, g, b) => {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

mkdirSync(TMP, { recursive: true });
// HUB_WEBAPP — другая папка с сайтом (только для проверки самой проверки на изменённой копии).
const server = await serveStatic(process.env.HUB_WEBAPP || path.join(ROOT, 'webapp'), PORT);

// Ромашку уже тренировали, следующий — крест: есть и обычные строки, и выделенная «Следующий».
const SEED = { progress: { lessons: { intro: { done: true, at: 1 } }, practice: { daisy: 3 } } };

try {
  await withBrowser(async (page) => {
    let errorsSeen = 0;
    function takeErrors(scenario) {
      const fresh = page.errors.slice(errorsSeen);
      errorsSeen = page.errors.length;
      for (const e of fresh) {
        if (foreignError(e)) notes.push(`${scenario}: ошибка чужого экрана: ${String(e).split('\n')[0]}`);
        else check(false, `${scenario}: ошибка в странице: ${String(e).split('\n').slice(0, 3).join(' | ')}`);
      }
    }

    let n = 0;
    /** tg: 'light' | 'dark' — подменный Telegram с этой темой; null — обычный браузер с темой scheme. */
    async function boot(route, opts = {}) {
      const o = { tg: 'light', scheme: null, width: 390, height: 844, seed: SEED, ...opts };
      await page.interceptTelegram(o.tg ? fakeTelegramScript({ colorScheme: o.tg, confirm: true }) : '');
      await page.colorScheme(o.scheme || o.tg || 'light');
      await page.open(`${ORIGIN}/icon.svg`, { width: o.width, height: o.height, mobile: true });
      const seed = Object.entries(o.seed || {}).map(([k, v]) => `localStorage.setItem(${JSON.stringify('cubecoach.' + k)}, ${JSON.stringify(JSON.stringify({ v, t: Date.now() }))});`).join('');
      await page.eval(`localStorage.clear(); ${seed} true`);
      n += 1;
      await page.open(`${ORIGIN}/index.html?r=${n}#${route}`, { width: o.width, height: o.height, mobile: true });
      const cls = { '/': 'home', '/settings': 'settings', '/train': 'train' }[route];
      await page.waitFor(`document.querySelector('#screen > .${cls}')`, 10000);
      await page.waitFor("getComputedStyle(document.getElementById('screen')).transform === 'none'", 3000).catch(() => {});
      await page.eval(PAINT);
    }
    async function shot(name) {
      await page.eval('window.scrollTo(0, 0); true');
      await page.sleep(150);
      const file = path.join(TMP, `screens-hub-review-${name}.png`);
      await page.screenshot(file);
      shots.push(path.relative(ROOT, file));
    }
    const paintAll = (sel) => page.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => ({ ...window.__paint(e), id: e.closest('[data-stage],[data-act],[data-card],[data-stat]')?.dataset.stage || e.className }))`);
    const fmt = (p) => (p && p.rgb ? `rgb(${p.rgb.join(', ')}), яркость ${p.lum}` : JSON.stringify(p));

    /**
     * Насколько эмодзи виден на своей плитке — по пикселям настоящего снимка (холст в headless
     * Chrome рисует эмодзи без цветного шрифта, по нему мерить нельзя). Фон — самый частый цвет
     * плитки; «чернила» — пиксели, заметно отличные от фона; p90 — контраст по WCAG и разница
     * по каналу, которые набирают 10 % самых заметных пикселей значка.
     */
    async function glyphVisibility(sel) {
      const out = [];
      const count = await page.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      for (let i = 0; i < count; i++) {
        const r = await page.eval(`(() => {
          const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}];
          e.scrollIntoView({ block: 'center' });
          const b = e.getBoundingClientRect();
          return { x: b.left, y: b.top, w: b.width, h: b.height, dpr: devicePixelRatio, text: e.textContent,
            id: e.closest('[data-stage]')?.dataset.stage || '' };
        })()`);
        await page.sleep(60);
        const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
        const img = decodePng(Buffer.from(data, 'base64'));
        // Без 4 px по краям: скруглённые углы плитки — не значок.
        const x0 = Math.round((r.x + 4) * r.dpr); const x1 = Math.round((r.x + r.w - 4) * r.dpr);
        const y0 = Math.round((r.y + 4) * r.dpr); const y1 = Math.round((r.y + r.h - 4) * r.dpr);
        const pixels = [];
        const freq = new Map();
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const o = (y * img.w + x) * img.bpp;
            const p = [img.px[o], img.px[o + 1], img.px[o + 2]];
            pixels.push(p);
            const k = (p[0] << 16) | (p[1] << 8) | p[2];
            freq.set(k, (freq.get(k) || 0) + 1);
          }
        }
        const bgKey = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0];
        const bg = [bgKey >> 16, (bgKey >> 8) & 255, bgKey & 255];
        const bgLum = lumOf(...bg);
        const ink = pixels
          .map((p) => ({ diff: Math.max(...p.map((v, k) => Math.abs(v - bg[k]))), cr: contrast(lumOf(...p), bgLum) }))
          .filter((p) => p.diff >= 12);
        const p90 = (key) => {
          const s = ink.map((p) => p[key]).sort((a, b) => a - b);
          return s.length ? s[Math.floor(s.length * 0.9)] : 0;
        };
        out.push({ text: r.text, id: r.id, bg, cr: Math.round(p90('cr') * 100) / 100, diff: p90('diff'), share: ink.length / pixels.length });
      }
      await page.eval('window.scrollTo(0, 0); true');
      return out;
    }

    // =====================================================================
    // Тренировка: плитки этапов в тёмной и светлой теме.
    const themes = [
      { name: 'тёмная тема Telegram', tg: 'dark', dark: true, file: 'train-390-dark' },
      { name: 'обычный браузер, тёмная тема системы', tg: null, scheme: 'dark', dark: true, file: 'train-390-browser-dark' },
      { name: 'светлая тема Telegram', tg: 'light', dark: false, file: 'train-390-light' },
      { name: 'обычный браузер, светлая тема системы', tg: null, scheme: 'light', dark: false, file: 'train-390-browser-light' },
    ];
    for (const t of themes) {
      console.log(`▶ Тренировка: плитки этапов — ${t.name}`);
      await boot('/train', { tg: t.tg, scheme: t.scheme });
      const tiles = await paintAll('[data-list=stages] .train-stage .list-icon');
      const rows = await paintAll('[data-list=stages] .train-stage');
      const refs = await paintAll('[data-list=more] .list-icon');
      const listBg = (await paintAll('[data-list=stages]'))[0];
      check(tiles.length === 8 && rows.length === 8, `${t.name}: восемь плиток этапов (${tiles.length})`);
      check(refs.length === 3, `${t.name}: три плитки в «Ещё» для сравнения (${refs.length})`);
      check(await page.eval("Boolean(document.querySelector('.train-stage.is-next'))"), `${t.name}: есть выделенный «Следующий» этап`);
      const ref = refs[0] || {};
      for (const [i, tile] of tiles.entries()) {
        const row = rows[i] || {};
        if (tile.error || row.error) { check(false, `${t.name}: ${tile.error || row.error}`); continue; }
        // Тот же фон, что у всех плиток-значков приложения (общий .list-icon — «Ещё», уроки, «Мой кубик»).
        check(tile.own === ref.own, `${t.name}, ${tile.id}: фон плитки как у плиток «Ещё» (${tile.own} ≠ ${ref.own})`);
        if (t.dark) {
          check(tile.lum <= 0.12, `${t.name}, ${tile.id}: плитка тёмная, а не светлое пятно (${fmt(tile)})`);
          check(Math.abs(tile.lum - row.lum) <= 0.06, `${t.name}, ${tile.id}: плитка близка к фону строки (${fmt(tile)} / строка ${fmt(row)})`);
        } else {
          check(tile.lum >= 0.6, `${t.name}, ${tile.id}: в светлой теме плитка светлая (${fmt(tile)})`);
        }
        // Плитку всё ещё видно: оттенок акцента отличает её от строки.
        const diff = Math.max(...tile.rgb.map((v, k) => Math.abs(v - row.rgb[k])));
        check(diff >= 8, `${t.name}, ${tile.id}: плитка заметна на строке (разница ${diff}: ${fmt(tile)} / ${fmt(row)})`);
      }
      if (t.dark && listBg && !listBg.error) {
        check(listBg.lum <= 0.06, `${t.name}: сам список тёмный (${fmt(listBg)})`);
      }
      await shot(t.file);
      // Различим ли значок: контраст ≥ 2 по яркости или яркий цвет (жёлтая звезда на светлом —
      // контраст небольшой, но её видно по цвету). Иначе — заметка владельцу эмодзи уроков.
      const glyphs = await glyphVisibility('[data-list=stages] .train-stage .list-icon');
      check(glyphs.length === 8 && glyphs.every((g) => g.share > 0.03), `${t.name}: на каждой плитке нарисован значок (${glyphs.map((g) => g.share.toFixed(2)).join(', ')})`);
      for (const g of glyphs) {
        if (g.cr < 2 && g.diff < 96) {
          notes.push(`${t.name}: значок ${g.text} этапа ${g.id} почти не виден на плитке rgb(${g.bg.join(', ')}) — контраст ${g.cr}, разница цвета ${g.diff}. Эмодзи берётся из урока (webapp/js/content/lessons.js) — так же он выглядит и в «Уроках».`);
        }
      }
      takeErrors(`тренировка/${t.name}`);
    }

    console.log('▶ Тренировка: 320 px, тёмная тема');
    await boot('/train', { tg: 'dark', width: 320, height: 640 });
    const narrow = await paintAll('[data-list=stages] .train-stage .list-icon');
    check(narrow.length === 8 && narrow.every((p) => !p.error && p.lum <= 0.12), `320 px: все плитки этапов тёмные (${narrow.map((p) => p.lum).join(', ')})`);
    const overflow = await page.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    check(overflow <= 0, `320 px: нет прокрутки вбок (${overflow})`);
    await shot('train-320-dark');
    takeErrors('тренировка/320');

    // =====================================================================
    // Все плитки-значки трёх экранов в тёмной теме — без светлых пятен.
    const TILE_SEL = '.list-icon, .home-tile-icon, .home-benefit-icon, .home-resume-icon, .settings-about-logo';
    const RESUME = {
      ...SEED,
      solveSession: {
        state: 'wwwwwwwwwrrrrrrrrrgggggggggyyyyyyyyyooooooooobbbbbbbbb'.split('').reverse().join(''),
        mode: 'learn', stepIndex: 1, moveIndex: 0, index: 4, total: 40, stage: 'cross', finished: false,
      },
    };
    const screens = [
      { route: '/', seed: null, label: 'главная нового человека' },
      { route: '/', seed: RESUME, label: 'главная вернувшегося' },
      { route: '/settings', seed: SEED, label: 'настройки' },
      { route: '/train', seed: SEED, label: 'тренировка' },
    ];
    for (const tg of ['dark', null]) {
      const theme = tg ? 'тёмная тема Telegram' : 'браузер, тёмная тема';
      console.log(`▶ Плитки-значки на всех экранах — ${theme}`);
      for (const s of screens) {
        await boot(s.route, { tg, scheme: 'dark', seed: s.seed });
        const all = await paintAll(TILE_SEL);
        check(all.length > 0, `${theme}, ${s.label}: плитки-значки найдены`);
        const bright = all.filter((p) => p.error || p.lum > 0.12);
        check(bright.length === 0, `${theme}, ${s.label}: нет светлых плиток (${bright.map((p) => `${p.id}: ${fmt(p)}`).join('; ')})`);
        takeErrors(`${s.label}/${theme}`);
      }
    }
  });
} catch (e) {
  failures.push('Проверка упала: ' + (e && e.stack ? e.stack : e));
} finally {
  server.close();
}

if (notes.length) console.log('\nЗаметки:\n  ' + [...new Set(notes)].join('\n  '));
console.log(`\nСкриншоты (${shots.length}): ${shots.join(', ')}`);
if (failures.length) {
  console.log(`\n✗ Экраны hub (ревью): ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Экраны hub (ревью): все ${checks} проверок прошли`);
