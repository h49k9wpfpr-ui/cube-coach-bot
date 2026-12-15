// Проверка 3D-кубика и развёртки в настоящем headless Chrome (без зависимостей).
//   node tests/browser/render.check.js
// Порт 8792. Скриншоты — в .tmp/render-*.png. Код выхода 1 при любой ошибке.
//
// Главное: для КАЖДОГО хода (U R F D L B M E S x y z u r f d l b с ' и 2) в конце поворота,
// ДО перерисовки цветов, положение и нормаль каждой наклейки вычисляются из DOM (цепочка
// computed transform → DOMMatrix) и сравниваются с перестановкой модели. Так ловится
// поворот не в ту сторону, а не только итоговое состояние.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { SOLVED, mulberry32, randomState, BASE_MOVES } from '../../webapp/js/cube/model.js';
import { stickerLabel } from '../../webapp/js/render/net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8792;
const PAGE = `http://127.0.0.1:${PORT}/dev/render.html`;
const ALL_MOVES = BASE_MOVES.flatMap((b) => [b, b + "'", b + '2']);

const failures = [];
const notes = [];
function check(cond, msg) {
  if (!cond) failures.push(msg);
}

// ---------- код, который выполняется в странице ----------
function pageHelpers() {
  const { model, COLOR_INFO } = window.__dev;
  const KEY = new Map(model.FACELETS.map((f) => [f.cubie.map((c, k) => 2 * c + f.normal[k]).join(','), f.i]));
  const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const AI = { x: 0, y: 1, z: 2 };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = (n = 2) => new Promise((r) => {
    const step = () => (n-- <= 0 ? r() : requestAnimationFrame(step));
    step();
  });

  function rgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
  }

  // Локальная матрица элемента в системе координат родителя (left/top + transform вокруг origin).
  function localMatrix(node) {
    const cs = getComputedStyle(node);
    const t = cs.transform && cs.transform !== 'none' ? new DOMMatrix(cs.transform) : new DOMMatrix();
    const o = cs.transformOrigin.split(' ').map(parseFloat);
    const left = parseFloat(cs.left) || 0;
    const top = parseFloat(cs.top) || 0;
    return new DOMMatrix().translate(left, top).translate(o[0], o[1], o[2] || 0)
      .multiply(t).translate(-o[0], -o[1], -(o[2] || 0));
  }
  function chain(el, stop) {
    let m = new DOMMatrix();
    for (let n = el; n && n !== stop; n = n.parentElement) m = localMatrix(n).multiply(m);
    return m;
  }
  // CSS px (y вниз) → единицы модели (шаг кубика, y вверх).
  function toModel(pt, p) {
    return [pt.x / p, -pt.y / p, pt.z / p];
  }
  function stickerWorld(cube, i) {
    const st = cube._stickers[i];
    const M = chain(st, cube._cube);
    const w = st.offsetWidth;
    const h = st.offsetHeight;
    const c = M.transformPoint(new DOMPoint(w / 2, h / 2, 0));
    const c1 = M.transformPoint(new DOMPoint(w / 2, h / 2, 1));
    return { pos: toModel(c, cube._p), n: [c1.x - c.x, -(c1.y - c.y), c1.z - c.z] };
  }
  function positionIndex(w) {
    const n = w.n.map((v) => Math.round(v));
    if (Math.abs(Math.hypot(...w.n) - 1) > 0.02 || n.reduce((s, v) => s + Math.abs(v), 0) !== 1) return -1;
    const c = w.pos.map((v, k) => Math.round(v - n[k] * 0.5));
    const err = Math.hypot(...w.pos.map((v, k) => v - (c[k] + n[k] * 0.5)));
    if (err > 0.05) return -1;
    const j = KEY.get(c.map((v, k) => 2 * v + n[k]).join(','));
    return j === undefined ? -1 : j;
  }
  function domColorsMatch(cube, state) {
    const bad = [];
    for (let i = 0; i < 54; i++) {
      const got = getComputedStyle(cube._stickers[i]).backgroundColor;
      if (got !== rgb(COLOR_INFO[state[i]].hex)) bad.push(`${i}:${got}`);
    }
    return bad;
  }
  function staticGeometry(cube) {
    const bad = [];
    for (let i = 0; i < 54; i++) {
      const j = positionIndex(stickerWorld(cube, i));
      if (j !== i) bad.push(`${i}→${j}`);
    }
    return bad;
  }
  function waapi() {
    return document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
  }

  // Ход за ходом: геометрия в конце поворота (до перерисовки) против модели.
  async function checkMoves(cube, moves, duration) {
    const errors = [];
    const rng = model.mulberry32(11);
    for (const move of moves) {
      const before = model.randomState(rng);
      cube.setState(before);
      const expected = model.applyMove(before, move);
      const perm = model.getPerm(move);
      let geo = null;
      let caps = 0;
      cube._beforeCommit = () => {
        caps = cube._cube.querySelectorAll('.c3d-cap').length;
        geo = [];
        for (let i = 0; i < 54; i++) geo.push(positionIndex(stickerWorld(cube, i)));
      };
      const res = await cube.play(move, { duration });
      cube._beforeCommit = null;
      if (res !== expected) errors.push(`${move}: play() вернул не то состояние`);
      if (cube.state !== expected) errors.push(`${move}: cube.state ≠ applyMove`);
      if (!geo) {
        errors.push(`${move}: конец анимации не наблюдался`);
        continue;
      }
      const info = model.moveInfo(move);
      const boundaries = [-1, 0].filter((k) => info.layers.includes(k) !== info.layers.includes(k + 1)).length;
      if (caps !== boundaries * 2) errors.push(`${move}: крышек ${caps}, ожидалось ${boundaries * 2}`);
      const landed = new Set(geo);
      if (landed.size !== 54 || landed.has(-1)) errors.push(`${move}: наклейки не на сетке: ${geo.join(',')}`);
      for (let i = 0; i < 54; i++) {
        const j = geo[i];
        if (j < 0) continue;
        if (perm[j] !== i) errors.push(`${move}: наклейка ${i} приехала на ${j}, по модели — на ${perm.indexOf(i)}`);
        if (expected[j] !== before[i]) errors.push(`${move}: на месте ${j} цвет ${before[i]}, по модели ${expected[j]}`);
      }
      const colors = domColorsMatch(cube, expected);
      if (colors.length) errors.push(`${move}: цвета после хода ≠ модели: ${colors.slice(0, 4).join(' ')}`);
      const stat = staticGeometry(cube);
      if (stat.length) errors.push(`${move}: после хода наклейки не вернулись на места: ${stat.slice(0, 4).join(' ')}`);
      if (cube._cube.querySelector('.c3d-cap')) errors.push(`${move}: крышки не убраны`);
    }
    return errors;
  }

  // Середина анимации: слой повёрнут в сторону модели и только он.
  async function checkMid(cube, move) {
    const errors = [];
    cube.setState(model.SOLVED);
    const info = model.moveInfo(move);
    const a = AXIS[info.axis];
    const ai = AI[info.axis];
    const done = cube.play(move, { duration: 4000 });
    await frames(2);
    const anims = waapi();
    if (!anims.length) errors.push(`${move}: нет анимации`);
    for (const an of anims) {
      an.pause();
      an.currentTime = an.effect.getTiming().duration / 2;
    }
    if (!cube._root.classList.contains('c3d-busy')) errors.push(`${move}: нет класса c3d-busy`);
    const angles = [];
    for (const f of model.FACELETS) {
      const base = f.cubie.map((c, k) => c + f.normal[k] * 0.5);
      const w = stickerWorld(cube, f.i).pos;
      if (!info.layers.includes(f.cubie[ai])) {
        if (Math.hypot(...w.map((v, k) => v - base[k])) > 0.02) errors.push(`${move}: сдвинулась неподвижная наклейка ${f.i}`);
        continue;
      }
      const bp = base.map((v, k) => v - a[k] * dot(base, a));
      const wp = w.map((v, k) => v - a[k] * dot(w, a));
      if (Math.hypot(...bp) < 0.3) continue;
      angles.push((Math.atan2(dot(cross(bp, wp), a), dot(bp, wp)) * 180) / Math.PI);
    }
    const q = info.quarterTurns;
    const max = Math.abs(q) * 90;
    const spread = Math.max(...angles) - Math.min(...angles);
    const ang = angles[0];
    if (spread > 0.5) errors.push(`${move}: слой поворачивается не как целое (${spread.toFixed(2)}°)`);
    if (Math.sign(ang) !== Math.sign(q)) errors.push(`${move}: в середине анимации поворот в обратную сторону (${ang.toFixed(1)}°)`);
    if (!(Math.abs(ang) > 10 && Math.abs(ang) < max - 10)) errors.push(`${move}: угол в середине ${ang.toFixed(1)}° из ${max}°`);
    cube.stop();
    const res = await done;
    if (res !== model.applyMove(model.SOLVED, move)) errors.push(`${move}: stop() посреди хода не довёл ход до конца`);
    if (waapi().length) errors.push(`${move}: после stop() остались анимации`);
    const stat = staticGeometry(cube);
    if (stat.length) errors.push(`${move}: после stop() наклейки не на местах`);
    return { errors, angle: ang };
  }

  // Стрелка: на видимой грани, наконечник показывает направление движения слоя.
  function checkArrow(cube, move, arrowSpec) {
    const errors = [];
    cube.showArrow(move);
    const shown = cube._cube.querySelectorAll('.c3d-overlay.c3d-show');
    if (shown.length !== 1) return [`${move}: показано стрелок: ${shown.length}`];
    const ov = shown[0];
    const spec = arrowSpec(move, cube.view);
    if (ov.dataset.face !== spec.face) errors.push(`${move}: стрелка на ${ov.dataset.face}, ожидалась ${spec.face}`);
    const svg = ov.querySelector('svg.c3d-arrow');
    const heads = ov.querySelectorAll('path.c3d-af:not(.c3d-as)');
    if (!svg || heads.length !== 1) return [...errors, `${move}: нет SVG стрелки`];
    // Видимость: нормаль плоскости стрелки с учётом вида смотрит на зрителя.
    const V = chain(ov, cube._scene);
    const o0 = V.transformPoint(new DOMPoint(ov.offsetWidth / 2, ov.offsetHeight / 2, 0));
    const o1 = V.transformPoint(new DOMPoint(ov.offsetWidth / 2, ov.offsetHeight / 2, 1));
    if (!(o1.z - o0.z > 0.2)) errors.push(`${move}: стрелка на невидимой грани (${(o1.z - o0.z).toFixed(2)})`);
    // Наконечник: «M tip L h1 L h2 Z» в координатах SVG 0…300 → модель через DOM.
    const nums = heads[0].getAttribute('d').match(/-?\d+(\.\d+)?/g).map(Number);
    const tip = [nums[0], nums[1]];
    const mid = [(nums[2] + nums[4]) / 2, (nums[3] + nums[5]) / 2];
    const M = chain(ov, cube._cube);
    const k = ov.offsetWidth / 300;
    const to3 = (q) => toModel(M.transformPoint(new DOMPoint(q[0] * k, q[1] * k, 0)), cube._p);
    const T = to3(tip);
    const B = to3(mid);
    if (T.some((v) => Math.abs(v) > 1.62)) errors.push(`${move}: наконечник за пределами грани`);
    const info = model.moveInfo(move);
    // Скорость точки под наконечником при повороте слоя, спроецированная на плоскость грани.
    const c0 = to3([150, 150]);
    const N = norm(toModel(M.transformPoint(new DOMPoint(150 * k, 150 * k, 1)), 1).map((v, i) => v - c0[i] * cube._p));
    const v3 = cross(AXIS[info.axis], T).map((v) => v * Math.sign(info.quarterTurns));
    const vel = norm(v3.map((v, i) => v - N[i] * dot(v3, N)));
    const dir = norm(T.map((v, i) => v - B[i]));
    if (!(dot(vel, dir) > 0.85)) errors.push(`${move}: стрелка не по направлению поворота (cos=${dot(vel, dir).toFixed(2)})`);
    if (spec.kind === 'strip') {
      // Наклейки полосы уходят на грань, куда смотрит стрелка (по перестановке модели).
      const quarter = move.endsWith('2') ? move[0] : move;
      const perm = model.getPerm(quarter);
      const d = dir.map((v) => Math.round(v));
      const strip = model.FACELETS.filter((f) => f.face === spec.face && info.layers.includes(f.cubie[AI[info.axis]]));
      for (const f of strip) {
        const to = model.FACELETS[perm.indexOf(f.i)];
        if (to.normal.join() !== d.map((v) => v + 0).join()) errors.push(`${move}: наклейка ${f.i} уходит на ${to.face}, а стрелка — в ${d}`);
      }
    }
    const badge = svg.querySelector('.c3d-badge');
    if (Boolean(badge) !== move.endsWith('2')) errors.push(`${move}: метка ×2`);
    return errors;
  }

  window.__rc = {
    sleep, frames, rgb, chain, stickerWorld, positionIndex, domColorsMatch, staticGeometry, waapi,
    checkMoves, checkMid, checkArrow,
  };
  return true;
}

async function shot(page, selector, file, pad = 8) {
  const rect = await page.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
  })()`);
  await page.sleep(120);
  const { data } = await page.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: Math.max(0, rect.x - pad), y: Math.max(0, rect.y - pad), width: rect.w + pad * 2, height: rect.h + pad * 2, scale: 1 },
    captureBeyondViewport: true,
  });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(path.join(TMP, file), Buffer.from(data, 'base64'));
}

async function runViewport(page, vp) {
  const tag = vp.name;
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await page.open(PAGE, vp);
  await page.waitFor('window.__dev && window.__dev.ready');
  await page.eval(`(${pageHelpers.toString()})()`);
  await page.eval('window.__rc.frames(3)');

  // Размер: квадрат по ширине контейнера, без горизонтальной прокрутки.
  const dims = await page.eval(`(() => {
    const c = window.__dev.cube; const r = c._root.getBoundingClientRect();
    const host = document.getElementById('cube').getBoundingClientRect();
    return { w: r.width, h: r.height, host: host.width, sw: document.documentElement.scrollWidth, iw: innerWidth, p: c._p };
  })()`);
  check(Math.abs(dims.w - dims.host) < 1 && Math.abs(dims.w - dims.h) < 1, `${tag}: кубик не квадрат по ширине контейнера ${JSON.stringify(dims)}`);
  check(dims.sw <= dims.iw, `${tag}: горизонтальная прокрутка ${dims.sw} > ${dims.iw}`);

  // Вид по умолчанию: U сверху, F спереди, R справа; D, L, B не видны.
  const view = await page.eval(`(() => {
    const c = window.__dev.cube;
    const box = (i) => c._stickers[i].getBoundingClientRect();
    const z = (i) => { const V = window.__rc.chain(c._stickers[i], c._scene);
      const a = V.transformPoint(new DOMPoint(10, 10, 0)), b = V.transformPoint(new DOMPoint(10, 10, 1)); return b.z - a.z; };
    const U = box(4), F = box(22), R = box(13);
    return { uAbove: U.bottom < F.top + F.height / 2, rRight: R.left > F.left + F.width / 2,
      front: [4, 22, 13].map(z), back: [31, 40, 49].map(z) };
  })()`);
  check(view.uAbove && view.rRight, `${tag}: вид по умолчанию не «U сверху, R справа» ${JSON.stringify(view)}`);
  check(view.front.every((v) => v > 0.3) && view.back.every((v) => v < 0), `${tag}: видимость граней ${JSON.stringify(view)}`);

  // Цвета и статичная геометрия после setState.
  const rs = randomState(mulberry32(5));
  const colorsBad = await page.eval(`(() => { const c = window.__dev.cube; c.setState(${JSON.stringify(rs)});
    return [...window.__rc.domColorsMatch(c, ${JSON.stringify(rs)}), ...window.__rc.staticGeometry(c)]; })()`);
  check(colorsBad.length === 0, `${tag}: цвета/места наклеек после setState: ${colorsBad.slice(0, 6).join(' ')}`);

  // Все ходы: геометрия в конце поворота.
  const moveErrors = await page.eval(`window.__rc.checkMoves(window.__dev.cube, ${JSON.stringify(ALL_MOVES)}, 70)`);
  check(moveErrors.length === 0, `${tag}: ходы:\n  ${moveErrors.slice(0, 12).join('\n  ')}`);
  if (tag === 'mobile') notes.push(`геометрия конца поворота проверена для ${ALL_MOVES.length} ходов`);

  // Середина анимации: направление (важно для полуоборотов, где конец одинаков).
  const mid = await page.eval(`(async () => { const out = []; const angles = {};
    for (const m of ${JSON.stringify(ALL_MOVES)}) { const r = await window.__rc.checkMid(window.__dev.cube, m); out.push(...r.errors); angles[m] = Math.round(r.angle); }
    return { out, angles }; })()`);
  check(mid.out.length === 0, `${tag}: середина анимации:\n  ${mid.out.slice(0, 12).join('\n  ')}`);
  if (tag === 'mobile') notes.push(`угол слоя в середине: R ${mid.angles.R}°, R' ${mid.angles["R'"]}°, R2 ${mid.angles.R2}°, M ${mid.angles.M}°, z ${mid.angles.z}°`);

  // Очередь, playMoves на 20 ходов, onMove, stop() посреди, AbortSignal.
  const seq = await page.eval(`(async () => {
    const { cube, model } = window.__dev; const errs = [];
    const moves = "R U2 M' x E S' r b' y2 z' F D L2 B' u d' l f2 E2 M".split(' ');
    const before = model.randomState(model.mulberry32(3));
    cube.setState(before);
    const p1 = cube.play('R', { duration: 40 }), p2 = cube.play("U'", { duration: 40 });
    await Promise.all([p1, p2]);
    if (cube.state !== model.applyMoves(before, ['R', "U'"])) errs.push('очередь play(): не то состояние');
    cube.setState(before);
    const seen = [];
    const n = await cube.playMoves(moves, { duration: 35, onMove: (i, m) => seen.push(i + m) });
    if (n !== 20) errs.push('playMoves вернул ' + n);
    if (cube.state !== model.applyMoves(before, moves)) errs.push('playMoves: итог ≠ applyMoves');
    if (seen.join() !== moves.map((m, i) => i + m).join()) errs.push('onMove: ' + seen.join());
    if (window.__rc.domColorsMatch(cube, cube.state).length) errs.push('playMoves: цвета DOM ≠ состояния');
    // stop() посреди последовательности
    cube.setState(before); const seen2 = [];
    const t0 = performance.now();
    const pr = cube.playMoves(moves, { duration: 160, onMove: (i) => seen2.push(i) });
    await window.__rc.sleep(520);
    cube.stop();
    const n2 = await pr;
    const stopMs = performance.now() - t0;
    if (!(n2 > 0 && n2 < 20)) errs.push('stop(): сделано ходов ' + n2);
    if (n2 !== seen2.length) errs.push('stop(): onMove ' + seen2.length + ' ≠ ' + n2);
    if (cube.state !== model.applyMoves(before, moves.slice(0, n2))) errs.push('stop(): состояние ≠ первые ' + n2 + ' ходов');
    if (cube.playing || window.__rc.waapi().length || cube._cube.querySelector('.c3d-cap')) errs.push('stop(): анимация не остановлена');
    if (window.__rc.staticGeometry(cube).length) errs.push('stop(): наклейки не на местах');
    await window.__rc.sleep(400);
    if (cube.state !== model.applyMoves(before, moves.slice(0, n2))) errs.push('stop(): после остановки ходы продолжились');
    // AbortSignal
    cube.setState(before); const ac = new AbortController();
    const pa = cube.playMoves(moves, { duration: 120, signal: ac.signal });
    await window.__rc.sleep(300); ac.abort();
    const n3 = await pa;
    if (!(n3 > 0 && n3 < 20) || cube.state !== model.applyMoves(before, moves.slice(0, n3))) errs.push('signal: n=' + n3);
    // После остановки кубик снова работает
    const s0 = cube.state; await cube.play('F', { duration: 40 });
    if (cube.state !== model.applyMove(s0, 'F')) errs.push('после stop() play() не работает');
    return { errs, n2, stopMs: Math.round(stopMs) };
  })()`);
  check(seq.errs.length === 0, `${tag}: последовательности: ${seq.errs.join('; ')}`);
  if (tag === 'mobile') notes.push(`stop() на ${seq.n2}-м ходу из 20 — состояние верное`);

  // Меньше движения: без анимации, ход применяется сразу.
  await page.send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-color-scheme', value: 'light' }] });
  const reduced = await page.eval(`(async () => { const { cube, model } = window.__dev;
    cube.setState(model.SOLVED);
    const p = cube.play('R', { duration: 150 });
    const immediate = cube.state === model.applyMove(model.SOLVED, 'R');
    const anims = window.__rc.waapi().length;
    await p;
    return { mq: matchMedia('(prefers-reduced-motion: reduce)').matches, immediate, anims };
  })()`);
  check(reduced.mq && reduced.immediate && reduced.anims === 0, `${tag}: prefers-reduced-motion ${JSON.stringify(reduced)}`);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  // Стрелки для всех ходов (вид по умолчанию и ещё два вида).
  const arrows = await page.eval(`(async () => {
    const { cube } = window.__dev; const { arrowSpec } = await import('/js/render/cube3d.js');
    const errs = []; const faces = {};
    cube.setState(window.__dev.model.SOLVED);
    for (const view of [{ rx: -28, ry: -38 }, { rx: -25, ry: 40 }, { rx: 35, ry: -30 }]) {
      cube.setView(view);
      for (const m of ${JSON.stringify(ALL_MOVES)}) {
        errs.push(...window.__rc.checkArrow(cube, m, arrowSpec));
        if (view.ry === -38) faces[m] = cube._cube.querySelector('.c3d-overlay.c3d-show').dataset.face;
      }
    }
    cube.showArrow(null);
    const left = cube._cube.querySelectorAll('.c3d-overlay.c3d-show').length;
    cube.setView({ rx: -28, ry: -38 });
    return { errs, faces, left };
  })()`);
  check(arrows.errs.length === 0, `${tag}: стрелки:\n  ${arrows.errs.slice(0, 12).join('\n  ')}`);
  check(arrows.left === 0, `${tag}: showArrow(null) не убрал стрелку`);
  check(arrows.faces.B === 'U' && arrows.faces.F === 'F' && arrows.faces.R === 'F' && arrows.faces.z === 'F',
    `${tag}: грани стрелок ${JSON.stringify(arrows.faces)}`);

  // Подсветка и подписи.
  const hl = await page.eval(`(async () => { const { cube, model, COLOR_INFO } = window.__dev; const errs = [];
    const s = model.randomState(model.mulberry32(9)); cube.setState(s);
    cube.highlight([0, 9, 18]);
    if (!cube._root.classList.contains('c3d-hl')) errs.push('нет c3d-hl');
    for (let i = 0; i < 54; i++) if (cube._stickers[i].classList.contains('c3d-on') !== [0, 9, 18].includes(i)) errs.push('c3d-on ' + i);
    await window.__rc.sleep(300);
    // Затемняются только цветные наклейки вне подсветки: белые и жёлтые не темнеют никогда.
    const colored = [...cube._stickers].findIndex((st, i) => ![0, 9, 18].includes(i) && !['w', 'y'].includes(st.dataset.c));
    const pale = [...cube._stickers].findIndex((st, i) => ![0, 9, 18].includes(i) && ['w', 'y'].includes(st.dataset.c));
    const dim = getComputedStyle(cube._stickers[colored], '::after').opacity, lit = getComputedStyle(cube._stickers[0], '::after').opacity;
    const paleDim = getComputedStyle(cube._stickers[pale], '::after').opacity;
    const ring = getComputedStyle(cube._stickers[0], '::before').content;
    if (!(Number(dim) > 0.9 && Number(lit) < 0.1 && ring !== 'none')) errs.push('подсветка: dim=' + dim + ' (наклейка ' + colored + ') lit=' + lit + ' ring=' + ring);
    if (!(Number(paleDim) < 0.1)) errs.push('подсветка: белая/жёлтая наклейка ' + pale + ' затемнена (' + paleDim + ')');
    // Белый центр U (4) не темнеет.
    if (!(Number(getComputedStyle(cube._stickers[4], '::after').opacity) < 0.1)) errs.push('подсветка: белый центр затемнён');
    cube.clearHighlight();
    if (cube._root.classList.contains('c3d-hl') || cube._root.querySelector('.c3d-on')) errs.push('clearHighlight');
    cube.setLabels(true);
    for (let i = 0; i < 54; i++) { const l = cube._labelEls[i];
      if (getComputedStyle(l).display === 'none' || l.textContent !== COLOR_INFO[s[i]].label) { errs.push('подпись ' + i); break; } }
    cube.setLabels(false);
    if (getComputedStyle(cube._labelEls[0]).display !== 'none') errs.push('подписи не скрылись');
    return errs; })()`);
  check(hl.length === 0, `${tag}: подсветка/подписи: ${hl.join('; ')}`);

  // Касание наклейки на 3D-кубике (настоящим событием мыши/тача).
  await page.eval(`(() => { const { cube, model } = window.__dev; cube.setState(model.SOLVED); cube.resetView();
    window.__dev.taps.length = 0; })()`);
  await page.sleep(650);
  for (const i of [4, 8, 13, 20, 26, 9]) {
    await page.click(`#cube .c3d-face[data-i="${i}"] .c3d-sticker`);
    const last = await page.eval('JSON.stringify(window.__dev.taps[window.__dev.taps.length - 1] || null)');
    check(last === JSON.stringify(['cube', i]), `${tag}: касание наклейки ${i} на 3D дало ${last}`);
  }
  await page.eval(`window.__dev.cube.setState(window.__dev.model.SOLVED); window.__dev.sync()`);

  // Вращение перетаскиванием и сброс двойным касанием (по фону, не по наклейке).
  const box = await page.eval(`(() => { const r = window.__dev.cube._root.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width }; })()`);
  const tapsBefore = await page.eval('window.__dev.taps.length');
  const mouse = (type, x, y, buttons = 1) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  const cx = box.x + box.w / 2;
  const cy = box.y + box.w / 2;
  await mouse('mousePressed', cx, cy);
  for (let s = 1; s <= 8; s++) await mouse('mouseMoved', cx + s * 10, cy + s * 4);
  await mouse('mouseReleased', cx + 80, cy + 32, 0);
  await page.sleep(80);
  const orbit = await page.eval('JSON.stringify({ view: window.__dev.cube.view, taps: window.__dev.taps.length })');
  const o = JSON.parse(orbit);
  check(o.view.ry > -38 + 20 && o.view.rx < -28 - 5 && o.taps === tapsBefore, `${tag}: вращение перетаскиванием ${orbit}`);
  await mouse('mousePressed', box.x + 6, box.y + 6);
  await mouse('mouseReleased', box.x + 6, box.y + 6, 0);
  await page.sleep(60);
  await mouse('mousePressed', box.x + 6, box.y + 6);
  await mouse('mouseReleased', box.x + 6, box.y + 6, 0);
  await page.sleep(80);
  const reset = await page.eval('JSON.stringify(window.__dev.cube.view)');
  check(reset === JSON.stringify({ rx: -28, ry: -38 }), `${tag}: двойное касание не вернуло вид: ${reset}`);
  await page.sleep(600);
  // Сброс после нескольких оборотов — по короткому пути, а не раскруткой назад.
  const spin = await page.eval(`(async () => { const c = window.__dev.cube; c.setView({ rx: -28, ry: 700 }); await window.__rc.frames(2);
    c.resetView(); const ys = [];
    for (let k = 0; k < 6; k++) { await window.__rc.sleep(60); const m = new DOMMatrix(getComputedStyle(c._cube).transform);
      ys.push(Math.round(Math.atan2(m.m31, m.m11) * 180 / Math.PI)); }
    await window.__rc.sleep(500); return { ys, end: c.view }; })()`);
  check(spin.ys.every((y) => y >= -42 && y <= -15) && spin.end.ry === -38, `${tag}: сброс вида после оборотов ${JSON.stringify(spin)}`);

  // Настоящие касания (pointerType touch, неявный захват): тап по наклейке и вращение пальцем.
  if (vp.mobile) {
    const touch = (type, pts) => page.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
    const st = await page.eval(`(() => { const r = window.__dev.cube._stickers[22].getBoundingClientRect(); window.__dev.taps.length = 0;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await touch('touchStart', [[st.x, st.y]]);
    await touch('touchEnd', []);
    await page.sleep(80);
    const tTap = await page.eval('JSON.stringify(window.__dev.taps)');
    check(tTap === JSON.stringify([['cube', 22]]), `${tag}: тап пальцем по наклейке 22 дал ${tTap}`);
    await page.eval(`window.__dev.cube.setState(window.__dev.model.SOLVED); window.__dev.sync(); window.__dev.taps.length = 0`);
    await touch('touchStart', [[st.x, st.y]]);
    for (let s = 1; s <= 8; s++) await touch('touchMove', [[st.x - s * 9, st.y]]);
    await touch('touchEnd', []);
    await page.sleep(80);
    const tDrag = JSON.parse(await page.eval('JSON.stringify({ view: window.__dev.cube.view, taps: window.__dev.taps.length })'));
    check(tDrag.view.ry < -38 - 15 && tDrag.taps === 0, `${tag}: вращение пальцем ${JSON.stringify(tDrag)}`);
    await page.eval('window.__dev.cube.setView({ rx: -28, ry: -38 })');
  }

  // Изменение размера контейнера: ResizeObserver перестраивает кубик.
  const resized = await page.eval(`(async () => { const c = window.__dev.cube; const host = document.getElementById('cube');
    const p0 = c._p; host.style.maxWidth = '240px'; await window.__rc.sleep(150); await window.__rc.frames(2);
    const r = c._root.getBoundingClientRect(); const out = { p0, p1: c._p, w: r.width, h: r.height, geo: window.__rc.staticGeometry(c).length };
    host.style.maxWidth = ''; await window.__rc.sleep(150); out.p2 = c._p; return out; })()`);
  check(resized.p1 < resized.p0 && Math.abs(resized.w - 240) < 1 && Math.abs(resized.h - 240) < 1 && resized.geo === 0 && Math.abs(resized.p2 - resized.p0) < 0.5,
    `${tag}: изменение размера ${JSON.stringify(resized)}`);

  // Развёртка: цвета, подписи, раскладка креста, касания по aria-label, подсветка.
  const ns = randomState(mulberry32(21));
  const netInfo = await page.eval(`(async () => {
    const { CubeNet } = await import('/js/render/net.js'); const { COLOR_INFO } = window.__dev;
    const box = document.createElement('div'); box.id = 'netcheck'; box.style.cssText = 'width:min(358px,100%);margin:12px auto';
    document.querySelector('main').appendChild(box);
    window.__netTaps = [];
    const net = new CubeNet(box, { state: ${JSON.stringify(SOLVED)}, editable: true, onTap: (i) => window.__netTaps.push(i) });
    window.__testNet = net;
    net.setState(${JSON.stringify(ns)});
    const errs = []; const btn = (i) => box.querySelector('[data-i="' + i + '"]');
    for (let i = 0; i < 54; i++) if (getComputedStyle(btn(i)).backgroundColor !== window.__rc.rgb(COLOR_INFO[${JSON.stringify(ns)}[i]].hex)) errs.push('цвет ' + i);
    const c = (i) => { const r = btn(i).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; };
    const U = c(4), F = c(22), R = c(13), B = c(49), L = c(40), D = c(31);
    if (!(U.y < F.y && D.y > F.y && Math.abs(U.x - F.x) < 1 && Math.abs(D.x - F.x) < 1)) errs.push('U/D не над/под F');
    if (!(L.x < F.x && F.x < R.x && R.x < B.x && [L, R, B].every((q) => Math.abs(q.y - F.y) < 1))) errs.push('L F R B не в ряд');
    const f0 = c(18), f2 = c(20), f6 = c(24), f8 = c(26);
    if (!(f0.x < f2.x && f0.y < f6.y && f8.x > f6.x && f8.y > f2.y)) errs.push('порядок клеток внутри грани');
    if (Math.abs(F.w - F.h) > 0.5) errs.push('клетки не квадратные');
    // Стыки соседних граней: нижний ряд U над верхним рядом F и т. п. — одна колонка.
    if (Math.abs(c(6).x - c(18).x) > 1 || Math.abs(c(17).y - c(53).y) > 1) errs.push('стыки граней');
    const wide = box.getBoundingClientRect();
    return { errs, cell: Math.round(F.w), width: Math.round(wide.width), right: wide.right, iw: innerWidth };
  })()`);
  check(netInfo.errs.length === 0 && netInfo.right <= netInfo.iw, `${tag}: развёртка: ${netInfo.errs.join('; ')} ${JSON.stringify(netInfo)}`);
  for (const i of [1, 13, 22, 31, 40, 53, 47]) {
    const label = stickerLabel(i, ns[i]);
    await page.click(`#netcheck [aria-label="${label}"]`);
    const last = await page.eval('window.__netTaps[window.__netTaps.length - 1]');
    check(last === i, `${tag}: нажатие «${label}» дало ${last}`);
  }
  const netHl = await page.eval(`(async () => { const net = window.__testNet; const box = document.getElementById('netcheck'); const errs = [];
    net.setHighlight([1, 2], 'error'); net.setHighlight([22], 'focus');
    if (box.querySelectorAll('.net-error').length !== 2 || box.querySelectorAll('.net-focus').length !== 1) errs.push('классы подсветки');
    if (getComputedStyle(box.querySelector('[data-i="1"]'), '::after').content === 'none') errs.push('нет рамки ошибки');
    net.setLabels(true);
    const lb = box.querySelector('[data-i="0"] .net-label');
    if (getComputedStyle(lb).display === 'none' || lb.textContent !== window.__dev.COLOR_INFO[net.state[0]].label) errs.push('подписи');
    net.setState('w'.repeat(9) + '.'.repeat(45));
    if (!box.querySelector('[data-i="20"]').getAttribute('aria-label').includes('цвет не задан')) errs.push('неизвестный цвет');
    net.setState(${JSON.stringify(ns)});
    return errs; })()`);
  check(netHl.length === 0, `${tag}: развёртка, подсветка: ${netHl.join('; ')}`);

  // ---------- скриншоты ----------
  if (tag === 'mobile') {
    const scr = randomState(mulberry32(42));
    await page.eval(`(() => { const { cube } = window.__dev; cube.setState(${JSON.stringify(SOLVED)}); cube.resetView(); })()`);
    await page.sleep(700);
    await shot(page, '#cube', 'render-solved.png');
    await page.eval(`window.__dev.cube.setState(${JSON.stringify(scr)})`);
    await shot(page, '#cube', 'render-scrambled.png');
    for (const m of ['R', 'B', "F'", 'M2', 'y']) {
      await page.eval(`window.__dev.cube.showArrow(${JSON.stringify(m)})`);
      await shot(page, '#cube', `render-arrow-${m.replace("'", 'i')}.png`);
    }
    await page.eval(`(() => { const c = window.__dev.cube; c.showArrow(null); c.setLabels(true); })()`);
    await shot(page, '#cube', 'render-labels.png');
    await page.eval(`(() => { const c = window.__dev.cube; c.setLabels(false); c.highlight([8, 9, 20]); })()`);
    await page.sleep(300);
    await shot(page, '#cube', 'render-highlight.png');
    await page.eval('window.__dev.cube.clearHighlight()');
    // Кадр посреди поворота: видны крышки среза.
    for (const m of ['R', 'M', "u'"]) {
      await page.eval(`(async () => { const c = window.__dev.cube; c.setState(${JSON.stringify(scr)}); c.play(${JSON.stringify(m)}, { duration: 4000 });
        await window.__rc.frames(2); for (const a of window.__rc.waapi()) { a.pause(); a.currentTime = 1500; } })()`);
      await shot(page, '#cube', `render-mid-${m.replace("'", 'i')}.png`);
      await page.eval('window.__dev.cube.stop()');
    }
    await page.eval(`(() => { const n = window.__testNet; n.setHighlight([1, 2], 'error'); n.setHighlight([22], 'focus'); n.setLabels(false); })()`);
    await shot(page, '#netcheck', 'render-net.png');
    await page.eval(`window.__testNet.setLabels(true)`);
    await shot(page, '#netcheck', 'render-net-labels.png');
    // Тёмная тема.
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    await page.eval(`window.__dev.cube.showArrow('U')`);
    await shot(page, '#cube', 'render-dark.png');
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  } else {
    await page.eval(`(() => { const c = window.__dev.cube; c.setState(${JSON.stringify(randomState(mulberry32(42)))}); c.showArrow("R'"); })()`);
    await page.sleep(200);
    await page.screenshot(path.join(TMP, 'render-desktop.png'));
  }

  check(page.errors.length === 0, `${tag}: ошибки в консоли: ${page.errors.join(' | ')}`);
  page.errors.length = 0;
}

async function main() {
  mkdirSync(TMP, { recursive: true });
  const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  const t0 = Date.now();
  try {
    await withBrowser(async (page) => {
      await runViewport(page, { name: 'mobile', width: 390, height: 844, mobile: true });
      await runViewport(page, { name: 'desktop', width: 1024, height: 768, mobile: false, dpr: 1 });
    });
  } catch (e) {
    failures.push('сбой проверки: ' + (e && e.stack ? e.stack : e));
  } finally {
    server.close();
  }
  for (const n of notes) console.log('  · ' + n);
  if (failures.length) {
    console.log(`✗ render.check: ${failures.length} проблем(ы):`);
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
  console.log(`✓ render.check: 3D-кубик и развёртка в порядке (${((Date.now() - t0) / 1000).toFixed(1)} с), скриншоты в .tmp/render-*.png`);
}

main();
