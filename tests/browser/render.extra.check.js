// Дополнительная проверка 3D-кубика и развёртки (ревью) в headless Chrome.
//   node tests/browser/render.extra.check.js
// Порт 18792. Код выхода 1 при любой ошибке. Ловит то, чего не видит основная проверка:
// ошибки ResizeObserver (они не пишутся в консоль, а приходят событием error в window),
// предков с transform, скрытые контейнеры, запасную анимацию без Web Animations API,
// момент вызова onMove, stop()/ошибку внутри onMove, уничтожение посреди хода, «зависший»
// указатель, неинтерактивный кубик с касаниями, меньше движения, клавиатуру в развёртке.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 18792;
const PAGE = `http://127.0.0.1:${PORT}/dev/render.html`;

const failures = [];
function check(cond, msg) {
  if (!cond) failures.push(msg);
}

// ---------- выполняется в странице ----------
function pageSetup() {
  const { model } = window.__dev;
  const KEY = new Map(model.FACELETS.map((f) => [f.cubie.map((c, k) => 2 * c + f.normal[k]).join(','), f.i]));
  window.__winErrors = [];
  window.addEventListener('error', (e) => window.__winErrors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => window.__winErrors.push('rejection: ' + (e.reason && e.reason.message)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = (n = 2) => new Promise((r) => {
    const step = () => (n-- <= 0 ? r() : requestAnimationFrame(step));
    step();
  });
  function localMatrix(node) {
    const cs = getComputedStyle(node);
    const t = cs.transform && cs.transform !== 'none' ? new DOMMatrix(cs.transform) : new DOMMatrix();
    const o = cs.transformOrigin.split(' ').map(parseFloat);
    return new DOMMatrix().translate(parseFloat(cs.left) || 0, parseFloat(cs.top) || 0).translate(o[0], o[1], o[2] || 0)
      .multiply(t).translate(-o[0], -o[1], -(o[2] || 0));
  }
  function chain(el, stop) {
    let m = new DOMMatrix();
    for (let n = el; n && n !== stop; n = n.parentElement) m = localMatrix(n).multiply(m);
    return m;
  }
  function stickerWorld(cube, i) {
    const st = cube._stickers[i];
    const M = chain(st, cube._cube);
    const c = M.transformPoint(new DOMPoint(st.offsetWidth / 2, st.offsetHeight / 2, 0));
    const c1 = M.transformPoint(new DOMPoint(st.offsetWidth / 2, st.offsetHeight / 2, 1));
    return { pos: [c.x / cube._p, -c.y / cube._p, c.z / cube._p], n: [c1.x - c.x, -(c1.y - c.y), c1.z - c.z] };
  }
  function positionIndex(w) {
    const n = w.n.map((v) => Math.round(v));
    if (Math.abs(Math.hypot(...w.n) - 1) > 0.02 || n.reduce((s, v) => s + Math.abs(v), 0) !== 1) return -1;
    const c = w.pos.map((v, k) => Math.round(v - n[k] * 0.5));
    if (Math.hypot(...w.pos.map((v, k) => v - (c[k] + n[k] * 0.5))) > 0.05) return -1;
    const j = KEY.get(c.map((v, k) => 2 * v + n[k]).join(','));
    return j === undefined ? -1 : j;
  }
  function staticBad(cube) {
    const bad = [];
    for (let i = 0; i < 54; i++) if (positionIndex(stickerWorld(cube, i)) !== i) bad.push(i);
    return bad;
  }
  function waapi() {
    return document.getAnimations().filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
  }
  function host(width, css = '') {
    const d = document.createElement('div');
    d.style.cssText = `width:${width}px;${css}`;
    document.querySelector('main').appendChild(d);
    return d;
  }
  async function until(fn, ms = 1500) {
    const end = performance.now() + ms;
    while (!fn() && performance.now() < end) await sleep(20);
    return fn();
  }
  window.__rx = { sleep, frames, until, chain, stickerWorld, positionIndex, staticBad, waapi, host };
  return true;
}

async function main() {
  const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  const t0 = Date.now();
  try {
    await withBrowser(async (page) => {
      await page.open(PAGE, { width: 390, height: 844, mobile: true });
      await page.waitFor('window.__dev && window.__dev.ready');
      await page.eval(`(${pageSetup.toString()})()`);
      const mod = "const { Cube3D, arrowSpec } = await import('/js/render/cube3d.js'); const { CubeNet } = await import('/js/render/net.js'); const { model } = window.__dev; const X = window.__rx;";

      // 1. Изменение ширины, скрытый и отсоединённый контейнер — без ошибок ResizeObserver.
      const sizing = await page.eval(`(async () => { ${mod}
        const out = {};
        const devHost = document.getElementById('cube');
        const c = window.__dev.cube;
        // ResizeObserver срабатывает к следующему кадру: ждём, пока шаг кубика догонит ширину.
        const fits = (cube) => Math.abs(cube._p - cube._root.getBoundingClientRect().width / 5.5) < 0.05;
        for (const w of ['250px', '310px', '']) { devHost.style.maxWidth = w; await X.until(() => fits(c)); }
        const r = c._root.getBoundingClientRect();
        out.square = Math.abs(r.width - r.height) < 1 && Math.abs(r.width - devHost.getBoundingClientRect().width) < 1;
        out.pitch = fits(c); out.dbg = [c._p, r.width, c._size];
        // Предок со scale(.5): размер берётся по раскладке, а не по экранному прямоугольнику.
        const sh = X.host(300, 'transform:scale(.5);transform-origin:0 0');
        const cs = new Cube3D(sh, {}); await X.sleep(80);
        out.scaledP0 = cs._p; sh.style.transform = 'none'; await X.sleep(250);
        out.scaledP1 = cs._p; out.scaledBad = X.staticBad(cs).length; cs.destroy(); sh.remove();
        // Скрытый контейнер: ход применяется сразу, после показа кубик раскладывается.
        const hh = X.host(260, 'display:none'); const ch = new Cube3D(hh, {});
        const s1 = await ch.play("R'", { duration: 200 });
        hh.style.display = 'block'; await X.until(() => ch._p > 0);
        out.hidden = { ok: s1 === model.applyMove(model.SOLVED, "R'"), p: ch._p, bad: X.staticBad(ch).length };
        ch.destroy(); hh.remove();
        // Отсоединённый контейнер, вставленный позже.
        const dh = document.createElement('div'); dh.style.width = '220px'; const cd = new Cube3D(dh, {});
        document.querySelector('main').appendChild(dh); await X.until(() => cd._p > 0);
        out.detached = { p: cd._p, bad: X.staticBad(cd).length };
        // Изменение размера посреди хода: ход доигрывается, наклейки на местах.
        cd.setState(model.SOLVED); const pm = cd.play('U', { duration: 300 }); await X.sleep(60);
        dh.style.width = '300px'; const sm = await pm; await X.until(() => Math.abs(cd._p - 300 / 5.5) < 0.05);
        out.midResize = { ok: sm === model.applyMove(model.SOLVED, 'U'), p: cd._p, bad: X.staticBad(cd).length };
        cd.destroy(); dh.remove();
        // Развёртка: тоже без ошибок ResizeObserver.
        const nh = X.host(300); const net = new CubeNet(nh, {});
        const font = () => nh.querySelector('.net').style.getPropertyValue('--net-font');
        for (const w of [200, 340, 260]) { nh.style.width = w + 'px'; const want = Math.max(9, Math.round((w / 12) * 0.46)) + 'px'; await X.until(() => font() === want); }
        out.netFont = font();
        net.destroy(); nh.remove();
        out.errors = window.__winErrors.splice(0);
        return out; })()`);
      check(sizing.square && sizing.pitch, `размер: кубик не квадрат по ширине ${JSON.stringify(sizing)}`);
      check(Math.abs(sizing.scaledP1 - 300 / 5.5) < 0.05 && Math.abs(sizing.scaledP0 - 300 / 5.5) < 0.05 && sizing.scaledBad === 0,
        `предок с transform: шаг ${sizing.scaledP0} → ${sizing.scaledP1}, ожидалось ${(300 / 5.5).toFixed(2)}`);
      check(sizing.hidden.ok && Math.abs(sizing.hidden.p - 260 / 5.5) < 0.05 && sizing.hidden.bad === 0, `скрытый контейнер ${JSON.stringify(sizing.hidden)}`);
      check(Math.abs(sizing.detached.p - 220 / 5.5) < 0.05 && sizing.detached.bad === 0, `отсоединённый контейнер ${JSON.stringify(sizing.detached)}`);
      check(sizing.midResize.ok && Math.abs(sizing.midResize.p - 300 / 5.5) < 0.05 && sizing.midResize.bad === 0, `размер посреди хода ${JSON.stringify(sizing.midResize)}`);
      check(sizing.netFont === '10px', `развёртка: размер подписей ${sizing.netFont} (ожидалось 10px при ширине 260)`);
      check(sizing.errors.length === 0, `ошибки window при изменении размера: ${sizing.errors.join(' | ')}`);

      // 2. Запасная анимация без Web Animations API (requestAnimationFrame): геометрия конца
      //    хода и направление посреди хода для ходов разных видов.
      const raf = await page.eval(`(async () => { ${mod}
        const saved = Element.prototype.animate; Element.prototype.animate = undefined;
        const h = X.host(300); const cube = new Cube3D(h, {}); await X.frames(2);
        const errs = []; const rng = model.mulberry32(17);
        try {
          for (const move of ['R', "U'", 'F2', 'M', "E'", 'S2', 'x', "y'", 'z2', 'r', "d'", 'b2', 'L', 'D', "B'"]) {
            const before = model.randomState(rng); cube.setState(before);
            const perm = model.getPerm(move); let geo = null;
            cube._beforeCommit = () => { geo = []; for (let i = 0; i < 54; i++) geo.push(X.positionIndex(X.stickerWorld(cube, i))); };
            const res = await cube.play(move, { duration: 90 });
            if (res !== model.applyMove(before, move)) errs.push(move + ': состояние');
            if (!geo) { errs.push(move + ': конец не наблюдался'); continue; }
            for (let i = 0; i < 54; i++) if (perm[geo[i]] !== i) { errs.push(move + ': наклейка ' + i + ' → ' + geo[i]); break; }
            if (X.staticBad(cube).length) errs.push(move + ': не вернулись на места');
          }
          // Направление посреди хода: верхняя передняя наклейка при U уходит влево (−x).
          cube._beforeCommit = null; cube.setState(model.SOLVED);
          const p = cube.play('U', { duration: 600 }); await X.sleep(250);
          const w = X.stickerWorld(cube, 19).pos; cube.stop(); await p;
          if (!(w[0] < -0.2 && w[2] > 0.3)) errs.push('U посреди хода: наклейка 19 в ' + w.map((v) => v.toFixed(2)));
        } finally { Element.prototype.animate = saved; }
        cube.destroy(); h.remove();
        return errs; })()`);
      check(raf.length === 0, `анимация через requestAnimationFrame: ${raf.slice(0, 6).join('; ')}`);

      // 3. onMove: вызывается, когда ход реально начинается; вызван ⇔ ход применён.
      const seq = await page.eval(`(async () => { ${mod}
        const h = X.host(240); const cube = new Cube3D(h, {}); await X.frames(2);
        const errs = []; const moves = ['R', 'U', "R'", "U'", 'F2'];
        // а) Перед последовательностью уже идёт долгий ход.
        cube.setState(model.SOLVED);
        const long = cube.play('L', { duration: 400 }); const seen = []; let firstAt = 0; const t0 = performance.now();
        const pm = cube.playMoves(moves, { duration: 40, onMove: (i) => { seen.push(i); if (i === 0) firstAt = performance.now() - t0; } });
        await X.sleep(20);
        if (seen.length) errs.push('onMove сработал, пока шёл чужой ход');
        await long; const n = await pm;
        if (!(firstAt >= 380)) errs.push('onMove(0) через ' + Math.round(firstAt) + ' мс — раньше начала хода');
        if (n !== 5 || cube.state !== model.applyMoves(model.SOLVED, ['L', ...moves])) errs.push('итог с очередью');
        // б) stop(), пока ход последовательности ждёт в очереди: onMove не вызывался — ход не применён.
        cube.setState(model.SOLVED); const seen2 = [];
        cube.play('D', { duration: 300 });
        const pm2 = cube.playMoves(moves, { duration: 40, onMove: (i) => seen2.push(i) });
        await X.sleep(60); cube.stop(); const n2 = await pm2;
        if (n2 !== 0 || seen2.length !== 0 || cube.state !== model.applyMove(model.SOLVED, 'D')) errs.push('stop в очереди: n=' + n2 + ' onMove=' + seen2.length);
        // в) stop() из самого onMove: этот ход применён, дальше — ничего.
        cube.setState(model.SOLVED); const seen3 = [];
        const n3 = await cube.playMoves(moves, { duration: 40, onMove: (i) => { seen3.push(i); if (i === 2) cube.stop(); } });
        await X.sleep(120);
        if (n3 !== 3 || seen3.length !== 3 || cube.state !== model.applyMoves(model.SOLVED, moves.slice(0, 3)) || cube.playing) errs.push('stop из onMove: n=' + n3 + ' onMove=' + seen3.length);
        // г) setState из onMove: новое состояние не испорчено продолжением.
        const target = model.randomState(model.mulberry32(8));
        await cube.playMoves(moves, { duration: 40, onMove: (i) => { if (i === 1) cube.setState(target); } });
        await X.sleep(120);
        if (cube.state !== target) errs.push('setState из onMove: ходы продолжились поверх нового состояния');
        // д) Ошибка в onMove: промис отклонён, ход применён, кубик дальше работает.
        cube.setState(model.SOLVED); let caught = null;
        try { await cube.playMoves(moves, { duration: 30, onMove: (i) => { if (i === 1) throw new Error('boom'); } }); } catch (e) { caught = e.message; }
        if (caught !== 'boom') errs.push('ошибка onMove не дошла до вызывающего: ' + caught);
        if (cube.state !== model.applyMoves(model.SOLVED, moves.slice(0, 2))) errs.push('ошибка onMove: состояние');
        const s0 = cube.state; await cube.play('B', { duration: 30 });
        if (cube.state !== model.applyMove(s0, 'B') || cube.playing) errs.push('после ошибки onMove кубик не работает');
        // е) 40 ходов подряд через play(): итог верный, крышек не осталось.
        cube.setState(model.SOLVED); const many = model.randomScramble(40, model.mulberry32(2));
        const res = await Promise.all(many.map((m) => cube.play(m, { duration: 18 })));
        if (cube.state !== model.applyMoves(model.SOLVED, many) || res[res.length - 1] !== cube.state) errs.push('40 ходов подряд');
        if (cube._cube.querySelector('.c3d-cap') || X.waapi().length || X.staticBad(cube).length) errs.push('после 40 ходов остались следы анимации');
        // ж) AbortSignal, отменённый заранее, и пустая последовательность.
        const ac = new AbortController(); ac.abort();
        if ((await cube.playMoves(moves, { signal: ac.signal })) !== 0) errs.push('отменённый signal');
        if ((await cube.playMoves([], {})) !== 0 || (await cube.playMoves('', {})) !== 0) errs.push('пустая последовательность');
        let bad = null; try { await cube.playMoves(['R', 'Q']); } catch (e) { bad = e.message; }
        if (!bad || !/Не понял/.test(bad)) errs.push('неверная запись не отклонена: ' + bad);
        cube.destroy(); h.remove();
        return errs; })()`);
      check(seq.length === 0, `последовательности и onMove: ${seq.join('; ')}`);

      // 4. Уничтожение посреди хода и вызовы после destroy().
      const des = await page.eval(`(async () => { ${mod}
        const h = X.host(240); const cube = new Cube3D(h, {}); await X.frames(2); const errs = [];
        const p = cube.play('R', { duration: 3000 }); const pm = cube.playMoves('U F', { duration: 3000 });
        await X.sleep(40); cube.destroy();
        const r = await Promise.race([Promise.all([p, pm]), X.sleep(400).then(() => 'timeout')]);
        if (r === 'timeout') errs.push('промисы не разрешились');
        if (X.waapi().length) errs.push('остались анимации');
        if (h.querySelector('.c3d')) errs.push('корень не удалён');
        try {
          cube.setState(model.SOLVED); cube.highlight([1]); cube.setLabels(true); cube.showArrow('R');
          cube.setView({ rx: 10 }, { animate: true }); cube.resetView(); cube.stop(); cube.destroy();
          const s = await cube.play('R'); if (typeof s !== 'string') errs.push('play после destroy');
          if ((await cube.playMoves('R U')) !== 0) errs.push('playMoves после destroy');
        } catch (e) { errs.push('исключение после destroy: ' + e.message); }
        h.remove(); return errs; })()`);
      check(des.length === 0, `destroy: ${des.join('; ')}`);

      // 5. Вид: setView с пропусками/мусором не сбрасывает другие углы; стрелка x при взгляде на L.
      const view = await page.eval(`(async () => { ${mod}
        const h = X.host(280); const cube = new Cube3D(h, { view: { rx: -20, ry: 30 } }); await X.frames(2); const errs = [];
        cube.setView({ ry: 50 }); if (JSON.stringify(cube.view) !== '{"rx":-20,"ry":50}') errs.push('setView({ry}) ' + JSON.stringify(cube.view));
        cube.setView({ rx: NaN, ry: null }); if (JSON.stringify(cube.view) !== '{"rx":-20,"ry":50}') errs.push('setView(мусор) ' + JSON.stringify(cube.view));
        cube.setView({ rx: -200 }); if (cube.view.rx !== -85) errs.push('зажим rx');
        cube.setView({ rx: 0, ry: 90 }); cube.showArrow('x');
        const ov = cube._cube.querySelector('.c3d-overlay.c3d-show');
        if (!ov || ov.dataset.face !== 'L') errs.push('x при взгляде на L: стрелка на ' + (ov && ov.dataset.face));
        else {
          const V = X.chain(ov, cube._scene);
          const a = V.transformPoint(new DOMPoint(ov.offsetWidth / 2, ov.offsetHeight / 2, 0));
          const b = V.transformPoint(new DOMPoint(ov.offsetWidth / 2, ov.offsetHeight / 2, 1));
          if (!(b.z - a.z > 0.8)) errs.push('стрелка x не смотрит на зрителя: ' + (b.z - a.z).toFixed(2));
        }
        cube.showArrow('не ход'); if (cube._cube.querySelector('.c3d-overlay.c3d-show')) errs.push('неверный ход не спрятал стрелку');
        cube.resetView(); await X.sleep(650);
        if (JSON.stringify(cube.view) !== '{"rx":-20,"ry":30}') errs.push('resetView к виду из конструктора ' + JSON.stringify(cube.view));
        // Подсветка затемняет остальные «слегка»: цвета остаются узнаваемыми.
        cube.highlight([4]); await X.sleep(260);
        const bg = getComputedStyle(cube._stickers[5], '::after').backgroundColor;
        const alpha = Number((bg.match(/[\\d.]+(?=\\))/) || [1])[0]);
        if (!(alpha > 0.2 && alpha <= 0.45)) errs.push('затемнение остальных наклеек ' + bg);
        cube.clearHighlight();
        // Неизвестные цвета — серые с «?».
        cube.setState('w'.repeat(9) + '.'.repeat(45));
        if (cube._labelEls[20].textContent !== '?' || cube._stickers[20].style.backgroundColor === '') errs.push('неизвестный цвет');
        let thrown = 0; for (const s of [null, 'abc', 'w'.repeat(55), 42]) { try { cube.setState(s); } catch { thrown++; } }
        if (thrown !== 4) errs.push('неверное состояние не отклонено');
        // Два кубика на странице: один <style>, независимые состояния.
        const h2 = X.host(200); const c2 = new Cube3D(h2, { state: model.applyMove(model.SOLVED, 'R') });
        if (document.querySelectorAll('#c3d-style').length !== 1) errs.push('стили вставлены не один раз');
        if (c2.state === cube.state) errs.push('кубики делят состояние');
        c2.destroy(); h2.remove(); cube.destroy(); h.remove();
        return errs; })()`);
      check(view.length === 0, `вид/стрелка/подсветка: ${view.join('; ')}`);

      // 6. Касания: «зависший» указатель не блокирует кубик; неинтерактивный кубик с onStickerTap.
      const prep = await page.eval(`(async () => { ${mod}
        const h = X.host(300); h.id = 'rx-ni'; window.__niTaps = [];
        window.__ni = new Cube3D(h, { interactive: false, onStickerTap: (i) => window.__niTaps.push(i) });
        const c = window.__dev.cube; c.setState(model.SOLVED); c.setView({ rx: -28, ry: -38 }); window.__dev.taps.length = 0;
        // pointerdown без pointerup (например, потерянный при смене окна).
        c._root.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 77, isPrimary: true, pointerType: 'touch', clientX: 5, clientY: 5, bubbles: true }));
        await X.frames(2);
        return { ta: getComputedStyle(window.__ni._root).touchAction, orbit: window.__ni._root.classList.contains('c3d-orbit') }; })()`);
      check(prep.ta !== 'none' && !prep.orbit, `неинтерактивный кубик блокирует прокрутку: touch-action ${prep.ta}`);
      await page.click('#cube .c3d-face[data-i="22"] .c3d-sticker');
      const stuck = await page.eval('JSON.stringify(window.__dev.taps)');
      check(stuck === JSON.stringify([['cube', 22]]), `после потерянного pointerup касание не сработало: ${stuck}`);
      await page.eval('window.__dev.cube.setState(window.__dev.model.SOLVED); window.__dev.sync()');
      await page.click('#rx-ni .c3d-face[data-i="13"] .c3d-sticker');
      const ni = await page.eval('JSON.stringify({ taps: window.__niTaps, view: window.__ni.view })');
      check(ni === JSON.stringify({ taps: [13], view: { rx: -28, ry: -38 } }), `неинтерактивный кубик: касание ${ni}`);
      // Перетаскивание по неинтерактивному кубику не вращает его и не считается касанием.
      const nb = await page.eval(`(() => { const r = window.__ni._root.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const mouse = (type, x, y, buttons = 1) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
      await mouse('mousePressed', nb.x, nb.y);
      for (let s = 1; s <= 6; s++) await mouse('mouseMoved', nb.x + s * 12, nb.y);
      await mouse('mouseReleased', nb.x + 72, nb.y, 0);
      await page.sleep(60);
      const nd = await page.eval('JSON.stringify({ taps: window.__niTaps.length, view: window.__ni.view })');
      check(nd === JSON.stringify({ taps: 1, view: { rx: -28, ry: -38 } }), `неинтерактивный кубик: перетаскивание ${nd}`);
      await page.eval('window.__ni.destroy(); document.getElementById("rx-ni").remove()');

      // 7. Меньше движения: ходы сразу, последовательность всё равно с паузами; вид без анимации.
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      const reduced = await page.eval(`(async () => { ${mod}
        const h = X.host(240); const cube = new Cube3D(h, {}); await X.frames(2); const errs = [];
        const t0 = performance.now(); const seen = [];
        const n = await cube.playMoves('R U F', { duration: 120, onMove: (i) => seen.push(cube.state) });
        const ms = performance.now() - t0;
        if (n !== 3 || cube.state !== model.applyMoves(model.SOLVED, 'R U F')) errs.push('состояние');
        if (!(ms >= 330)) errs.push('без пауз между ходами: ' + Math.round(ms) + ' мс');
        if (X.waapi().length) errs.push('есть анимации');
        const p = cube.play('D', { duration: 2000 }); cube.stop();
        const r = await Promise.race([p, X.sleep(200).then(() => 'timeout')]);
        if (r === 'timeout') errs.push('stop() не отпустил паузу хода');
        cube.showArrow('R');
        if (cube._cube.querySelector('[class*="c3d-nudge"]')) errs.push('стрелка покачивается');
        cube.setView({ rx: 10, ry: 10 }, { animate: true });
        if (cube._root.classList.contains('c3d-ease')) errs.push('вид меняется с анимацией');
        cube.destroy(); h.remove(); return errs; })()`);
      check(reduced.length === 0, `меньше движения: ${reduced.join('; ')}`);
      await page.send('Emulation.setEmulatedMedia', { features: [] });

      // 8. Развёртка: Tab-доступность, клавиатура, подсветка из конструктора, только просмотр.
      const netPrep = await page.eval(`(async () => { ${mod}
        const h = X.host(330); h.id = 'rx-net'; window.__nTaps = [];
        window.__n = new CubeNet(h, { onTap: (i) => window.__nTaps.push(i), highlight: { error: [3], focus: [7, 8] } });
        const h2 = X.host(330); const view = new CubeNet(h2, {});
        const out = {
          err: h.querySelectorAll('.net-error').length, focus: h.querySelectorAll('.net-focus').length,
          tabbable: [...h.querySelectorAll('.net-sticker')].every((b) => b.tabIndex === 0),
          viewOnly: [...h2.querySelectorAll('.net-sticker')].every((b) => b.tabIndex === -1),
          order: [...h.querySelectorAll('.net-sticker')].map((b) => Number(b.dataset.i)).filter((_, k) => k % 9 === 0),
        };
        view.destroy(); h2.remove();
        h.querySelector('[data-i="40"]').focus(); out.focused = document.activeElement.dataset.i;
        return out; })()`);
      check(netPrep.err === 1 && netPrep.focus === 2, `развёртка: подсветка из конструктора ${JSON.stringify(netPrep)}`);
      check(netPrep.tabbable && netPrep.viewOnly, `развёртка: доступность с клавиатуры ${JSON.stringify(netPrep)}`);
      check(JSON.stringify(netPrep.order) === JSON.stringify([0, 36, 18, 9, 45, 27]), `развёртка: порядок граней в DOM ${netPrep.order}`);
      for (const [key, code] of [['Enter', 13], [' ', 32]]) {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === ' ' ? 'Space' : 'Enter', windowsVirtualKeyCode: code, text: key === 'Enter' ? '\r' : ' ' });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key === ' ' ? 'Space' : 'Enter', windowsVirtualKeyCode: code });
      }
      await page.sleep(80);
      const keys = await page.eval('JSON.stringify(window.__nTaps)');
      check(keys === '[40,40]', `развёртка: Enter/пробел на наклейке ${keys}`);
      await page.eval('window.__n.destroy(); document.getElementById("rx-net").remove()');

      const errs = await page.eval('window.__winErrors.splice(0)');
      check(errs.length === 0, `ошибки window: ${errs.join(' | ')}`);
      check(page.errors.length === 0, `ошибки в консоли: ${page.errors.join(' | ')}`);
    });
  } catch (e) {
    failures.push('сбой проверки: ' + (e && e.stack ? e.stack : e));
  } finally {
    server.close();
  }
  if (failures.length) {
    console.log(`✗ render.extra.check: ${failures.length} проблем(ы):`);
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
  console.log(`✓ render.extra.check: крайние случаи 3D-кубика и развёртки в порядке (${((Date.now() - t0) / 1000).toFixed(1)} с)`);
}

main();
