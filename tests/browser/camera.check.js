// Проверка сканера в настоящем headless Chrome (без зависимостей и без сети).
//   node tests/browser/camera.check.js
// Порт 8793. Chrome запускается с поддельной камерой (--use-fake-device-for-media-stream),
// поэтому getUserMedia работает без настоящего устройства. Скриншоты — в .tmp/scan/.
// Код выхода 1 при любой ошибке.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp', 'scan');
const PORT = 8793;
const PAGE = `http://127.0.0.1:${PORT}/dev/scan.html`;

const failures = [];
const notes = [];
function check(cond, msg) {
  if (!cond) failures.push(msg);
}

// Картинка грани для проверки загрузки фото: 1200×800, грань 480 px по центру.
const FACE_JS = `
  const FACE = ['w','y','r','o','g','b','r','w','b'];
  async function makeFaceFile(type = 'image/png') {
    const { PALETTE } = window.scanDev.cd;
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 800;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#2a2c31'; ctx.fillRect(0, 0, 1200, 800);
    const x0 = 360, y0 = 160, size = 480, cell = size / 3;
    ctx.fillStyle = '#111'; ctx.fillRect(x0, y0, size, size);
    FACE.forEach((col, k) => {
      const [r, g, b] = PALETTE[col];
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
      ctx.fillRect(x0 + (k % 3) * cell + 8, y0 + Math.floor(k / 3) * cell + 8, cell - 16, cell - 16);
    });
    // Блик на жёлтой наклейке.
    const grd = ctx.createRadialGradient(x0 + cell * 1.5, y0 + cell * 0.45, 2, x0 + cell * 1.5, y0 + cell * 0.45, 40);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.6, 'rgba(255,255,255,0.9)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grd; ctx.fillRect(x0 + cell, y0, cell, cell);
    const blob = await new Promise((r) => c.toBlob(r, type, 0.92));
    return new File([blob], 'face' + (type === 'image/png' ? '.png' : '.jpg'), { type });
  }
`;

async function main() {
  mkdirSync(TMP, { recursive: true });
  const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);
  try {
    await withBrowser(async (page) => {
      await page.open(PAGE, { width: 390, height: 844, mobile: true });
      await page.waitFor('window.scanDev && window.scanDev.ready');
      check(await page.eval('window.isSecureContext'), 'страница не считается защищённой');

      // --- 1. Камера: включение, кадр, замер рамки --------------------------------
      await page.click('#btn-camera');
      await page.waitFor('scanDev.camera && scanDev.camera.active && scanDev.camera.width > 0', 12000);
      const cam = await page.eval(`(() => {
        const v = document.getElementById('video');
        const frame = scanDev.camera.capture();
        return {
          w: frame.width, h: frame.height, len: frame.data.length,
          camW: scanDev.camera.width, camH: scanDev.camera.height,
          attrs: { playsinline: v.hasAttribute('playsinline'), muted: v.muted, autoplay: v.autoplay },
          facing: scanDev.camera.facingMode,
        };
      })()`);
      notes.push(`камера: кадр ${cam.w}×${cam.h}, facingMode ${cam.facing}`);
      check(cam.w > 0 && cam.h > 0 && cam.len === cam.w * cam.h * 4, 'capture() вернул неверный ImageData: ' + JSON.stringify(cam));
      check(cam.camW === cam.w && cam.camH === cam.h, 'width/height камеры не совпадают с кадром');
      check(cam.attrs.playsinline && cam.attrs.muted && cam.attrs.autoplay, 'у video нет playsinline/muted/autoplay');

      const sampled = await page.eval(`(async () => {
        const { elementRectInFrame } = await import('/js/scan/camera.js');
        const frame = scanDev.camera.capture();
        const rect = elementRectInFrame(document.getElementById('video'), document.getElementById('guide'));
        const samples = scanDev.cd.sampleFace(frame, rect);
        const preview = scanDev.cd.classifyFace(samples);
        return { rect, samples, preview, w: frame.width, h: frame.height };
      })()`);
      const { rect } = sampled;
      check(rect.size > 0 && rect.x >= -1 && rect.y >= -1 && rect.x + rect.size <= sampled.w + 1
        && rect.y + rect.size <= sampled.h + 1, 'рамка вне кадра: ' + JSON.stringify(rect));
      check(sampled.samples.length === 9 && sampled.samples.every((s) => s.length === 3
        && s.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)), 'sampleFace по кадру камеры: ' + JSON.stringify(sampled.samples));
      check(sampled.preview.colors.length === 9 && sampled.preview.confidence.every((c) => c >= 0 && c <= 1),
        'classifyFace по кадру камеры');
      notes.push(`рамка в кадре: x=${rect.x.toFixed(0)} y=${rect.y.toFixed(0)} size=${rect.size.toFixed(0)}; `
        + `образцы: ${sampled.samples.map((s) => s.join(',')).join(' ')}`);

      // Живое превью обновляет сетку в рамке.
      await page.waitFor('scanDev.lastPreview && document.querySelectorAll("#guide i[data-color]").length === 9', 5000);
      await page.screenshot(path.join(TMP, 'camera-live.png'));

      // Снять грань.
      await page.click('#btn-capture');
      const afterCapture = await page.eval(`({ F: scanDev.faces.F, current: scanDev.current,
        status: document.getElementById('status').textContent,
        error: document.getElementById('status').classList.contains('error') })`);
      check(Array.isArray(afterCapture.F) && afterCapture.F.length === 9, 'грань F не записана после «Снять грань»');
      check(afterCapture.current === 1 && !afterCapture.error, 'после съёмки не перешли к следующей грани: ' + afterCapture.status);

      // --- 2. Понятные ошибки камеры ---------------------------------------------
      const errs = await page.eval(`(async () => {
        const { startCamera, toCameraError } = await import('/js/scan/camera.js');
        const md = navigator.mediaDevices;
        const orig = md.getUserMedia;
        const out = {};
        const tryWith = async (name) => {
          md.getUserMedia = () => Promise.reject(new DOMException('x', name));
          try { await startCamera(document.createElement('video')); return 'нет ошибки'; }
          catch (e) { return e.code + ': ' + e.message; }
        };
        try {
          out.denied = await tryWith('NotAllowedError');
          out.notFound = await tryWith('NotFoundError');
          out.busy = await tryWith('NotReadableError');
          // Не подошли параметры — повтор с простыми параметрами.
          let calls = 0;
          md.getUserMedia = (c) => { calls++; return calls === 1 ? Promise.reject(new DOMException('x', 'OverconstrainedError')) : orig.call(md, c); };
          const v = document.createElement('video');
          const cam = await startCamera(v, { facingMode: 'user' });
          out.retry = { calls, w: cam.width, active: cam.active };
          cam.stop();
          out.retryStopped = { active: cam.active, ended: cam.stream.getTracks().every((t) => t.readyState === 'ended'), src: v.srcObject };
          try { cam.capture(); out.afterStop = 'нет ошибки'; } catch (e) { out.afterStop = e.code; }
        } finally {
          md.getUserMedia = orig;
        }
        // Запрет политикой страницы (Telegram Desktop во фрейме) — тоже «нет доступа».
        out.security = toCameraError({ name: 'SecurityError' }).code;
        out.unknown = toCameraError(new Error('x')).code;
        return out;
      })()`);
      check(errs.security === 'denied' && errs.unknown === 'failed', 'toCameraError: ' + errs.security + ', ' + errs.unknown);
      check(errs.denied === 'denied: Нет доступа к камере. Разрешите камеру для Telegram в настройках телефона и попробуйте снова — или загрузите фото.', 'NotAllowedError: ' + errs.denied);
      check(errs.notFound === 'notFound: Камера не найдена — можно загрузить фото.', 'NotFoundError: ' + errs.notFound);
      check(errs.busy.startsWith('busy: '), 'NotReadableError: ' + errs.busy);
      check(errs.retry.calls === 2 && errs.retry.w > 0 && errs.retry.active, 'повтор после OverconstrainedError: ' + JSON.stringify(errs.retry));
      check(!errs.retryStopped.active && errs.retryStopped.ended && errs.retryStopped.src === null, 'stop() не выключил камеру: ' + JSON.stringify(errs.retryStopped));
      check(errs.afterStop === 'stopped', 'capture() после stop(): ' + errs.afterStop);

      // Выключить камеру кнопкой.
      await page.click('#btn-camera');
      const stopped = await page.eval(`({ active: scanDev.camera.active,
        ended: scanDev.camera.stream.getTracks().every((t) => t.readyState === 'ended') })`);
      check(!stopped.active && stopped.ended, 'кнопка не выключила камеру');

      // --- 3. Фото: imageFileToImageData -----------------------------------------
      const photo = await page.eval(`(async () => {
        ${FACE_JS}
        const { imageFileToImageData } = await import('/js/scan/camera.js');
        const out = {};
        const png = await makeFaceFile('image/png');
        const img = await imageFileToImageData(png);
        out.size = [img.width, img.height, img.data.length];
        const s = 480 * img.width / 1200;
        const rect = { x: (img.width - s) / 2, y: (img.height - s) / 2, size: s };
        const samples = scanDev.cd.sampleFace(img, rect);
        out.colors = scanDev.cd.classifyFace(samples).colors.join('');
        const small = await imageFileToImageData(png, 300);
        out.small = [small.width, small.height];
        const jpg = await imageFileToImageData(await makeFaceFile('image/jpeg'), 600);
        out.jpg = [jpg.width, jpg.height];
        const jpgSamples = scanDev.cd.sampleFace(jpg, { x: 180, y: 80, size: 240 });
        out.jpgColors = scanDev.cd.classifyFace(jpgSamples).colors.join('');
        try { await imageFileToImageData(new File(['hello'], 'a.txt', { type: 'text/plain' })); out.text = 'нет ошибки'; }
        catch (e) { out.text = e.code; }
        try { await imageFileToImageData(new File([new Uint8Array([1, 2, 3])], 'broken.png', { type: 'image/png' })); out.broken = 'нет ошибки'; }
        catch (e) { out.broken = e.code + ': ' + e.message; }
        return out;
      })()`);
      check(photo.size[0] === 900 && photo.size[1] === 600 && photo.size[2] === 900 * 600 * 4, 'уменьшение до 900: ' + photo.size);
      check(photo.colors === 'wyrogbrwb', 'цвета грани с PNG: ' + photo.colors);
      check(photo.small[0] === 300 && photo.small[1] === 200, 'maxSize=300: ' + photo.small);
      check(photo.jpg[0] === 600 && photo.jpg[1] === 400 && photo.jpgColors === 'wyrogbrwb', 'JPEG: ' + JSON.stringify(photo));
      check(photo.text === 'notImage', 'текстовый файл: ' + photo.text);
      check(photo.broken.startsWith('badImage: Не получилось открыть фото'), 'битый файл: ' + photo.broken);

      // Загрузка через кнопку страницы (выбор файла).
      await page.eval(`(async () => {
        ${FACE_JS}
        const dt = new DataTransfer();
        dt.items.add(await makeFaceFile('image/png'));
        const input = document.getElementById('file');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.waitFor('scanDev.faces.R && !document.getElementById("photo").hidden', 5000);
      const uploaded = await page.eval(`({ colors: scanDev.lastPreview.colors.join(''), w: scanDev.lastFrame.width,
        error: document.getElementById('status').classList.contains('error'),
        status: document.getElementById('status').textContent })`);
      check(uploaded.colors === 'wyrogbrwb' && uploaded.w === 900 && !uploaded.error, 'загрузка фото через страницу: ' + JSON.stringify(uploaded));
      await page.screenshot(path.join(TMP, 'camera-photo.png'));

      // --- 4. Демо: весь кубик -----------------------------------------------------
      await page.click('#btn-demo');
      const demo = await page.eval(`(() => {
        const r = scanDev.result, t = scanDev.demoTruth;
        const counts = {};
        for (const c of r.state) counts[c] = (counts[c] || 0) + 1;
        return { counts, wrong: [...t].filter((c, i) => c !== r.state[i]).length,
          cells: document.querySelectorAll('#net i[data-i]').length,
          text: document.getElementById('result').textContent };
      })()`);
      check(Object.values(demo.counts).length === 6 && Object.values(demo.counts).every((n) => n === 9), 'демо: не по 9 каждого цвета');
      check(demo.wrong <= 2, 'демо: ошибок ' + demo.wrong);
      check(demo.cells === 54, 'развёртка: клеток ' + demo.cells);
      notes.push('демо: ' + demo.text.replace(/\n/g, ' | '));
      await page.screenshot(path.join(TMP, 'camera-demo.png'), { fullPage: true });

      // --- 5. Запрос камеры, отмена, повторный запуск, небезопасная страница -------
      const more = await page.eval(`(async () => {
        const { startCamera } = await import('/js/scan/camera.js');
        const md = navigator.mediaDevices;
        const orig = md.getUserMedia;
        const out = {};
        try {
          // Какие параметры просим: основная камера, 1280×720.
          let first = null;
          md.getUserMedia = (c) => { if (!first) first = c; return orig.call(md, c); };
          const v1 = document.createElement('video');
          const cam1 = await startCamera(v1);
          out.constraints = first;
          // Повторный запуск на том же <video> выключает прежнюю камеру.
          const cam2 = await startCamera(v1);
          out.restart = { firstActive: cam1.active, firstEnded: cam1.stream.getTracks().every((t) => t.readyState === 'ended'),
            secondActive: cam2.active, src: v1.srcObject === cam2.stream };
          cam2.stop();

          // NotReadableError (бывает на Android при неподходящем разрешении) — повтор попроще.
          let calls = 0;
          md.getUserMedia = (c) => { calls++; return calls === 1 ? Promise.reject(new DOMException('x', 'NotReadableError')) : orig.call(md, c); };
          const cam3 = await startCamera(document.createElement('video'));
          out.notReadableRetry = { calls, active: cam3.active };
          cam3.stop();

          // Экран закрыли, пока человек отвечал на запрос: камера не должна остаться включённой.
          let granted = null;
          md.getUserMedia = (c) => new Promise((r) => setTimeout(r, 300)).then(() => orig.call(md, c)).then((s) => { granted = s; return s; });
          const ctrl = new AbortController();
          const pending = startCamera(document.createElement('video'), { signal: ctrl.signal });
          setTimeout(() => ctrl.abort(), 50);
          try { await pending; out.abort = 'нет ошибки'; } catch (e) { out.abort = e.code; }
          await new Promise((r) => setTimeout(r, 100));
          out.abortStreamEnded = !!granted && granted.getTracks().every((t) => t.readyState === 'ended');
          // Сработавший позже signal экрана выключает уже работающую камеру.
          md.getUserMedia = orig;
          const live = new AbortController();
          const cam4 = await startCamera(document.createElement('video'), { signal: live.signal });
          live.abort();
          out.abortLater = { active: cam4.active, ended: cam4.stream.getTracks().every((t) => t.readyState === 'ended') };
          // Два запуска на одном <video> одновременно: остаётся включённой только одна камера.
          const shared = document.createElement('video');
          const both = await Promise.allSettled([startCamera(shared), startCamera(shared)]);
          const won = both.filter((r) => r.status === 'fulfilled').map((r) => r.value);
          out.concurrent = { fulfilled: won.length, active: won.filter((c) => c.active).length,
            src: won.length > 0 && shared.srcObject === won[won.length - 1].stream,
            rejected: both.filter((r) => r.status === 'rejected').map((r) => r.reason.code) };
          for (const c of won) c.stop();
          const pre = new AbortController(); pre.abort();
          try { await startCamera(document.createElement('video'), { signal: pre.signal }); out.preAborted = 'нет ошибки'; }
          catch (e) { out.preAborted = e.code; }
        } finally {
          md.getUserMedia = orig;
        }
        // Небезопасная страница (http:// не на localhost): понятное объяснение про https.
        const desc = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
        Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
        try { await startCamera(document.createElement('video')); out.insecure = 'нет ошибки'; }
        catch (e) { out.insecure = e.code + ': ' + e.message; }
        finally {
          if (desc) Object.defineProperty(window, 'isSecureContext', desc); else delete window.isSecureContext;
        }
        out.secureRestored = window.isSecureContext;
        return out;
      })()`);
      const vc = more.constraints && more.constraints.video;
      check(vc && vc.facingMode && vc.facingMode.ideal === 'environment' && vc.width.ideal === 1280 && vc.height.ideal === 720
        && more.constraints.audio === false, 'параметры камеры: ' + JSON.stringify(more.constraints));
      check(!more.restart.firstActive && more.restart.firstEnded && more.restart.secondActive && more.restart.src,
        'повторный запуск на том же video: ' + JSON.stringify(more.restart));
      check(more.notReadableRetry.calls === 2 && more.notReadableRetry.active, 'повтор после NotReadableError: ' + JSON.stringify(more.notReadableRetry));
      check(more.abort === 'aborted' && more.abortStreamEnded, `отмена во время запроса: ${more.abort}, камера выключена: ${more.abortStreamEnded}`);
      check(more.preAborted === 'aborted', 'уже отменённый signal: ' + more.preAborted);
      check(!more.abortLater.active && more.abortLater.ended, 'signal после запуска не выключил камеру: ' + JSON.stringify(more.abortLater));
      notes.push('два запуска на одном video: ' + JSON.stringify(more.concurrent));
      check(more.concurrent.active === 1 && more.concurrent.src
        && more.concurrent.rejected.every((c) => c === 'aborted'), 'два запуска сразу: ' + JSON.stringify(more.concurrent));
      check(more.insecure.startsWith('insecure: ') && more.insecure.includes('https://'), 'небезопасная страница: ' + more.insecure);
      check(more.secureRestored === true, 'isSecureContext не восстановлен');

      // --- 6. Рамка на экране → пиксели кадра при разных object-fit -----------------
      const fits = await page.eval(`(async () => {
        const { startCamera, elementRectInFrame } = await import('/js/scan/camera.js');
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:400px;z-index:99';
        const v = document.createElement('video');
        v.style.cssText = 'position:absolute;inset:0;width:400px;height:400px';
        const g = document.createElement('div');
        g.style.cssText = 'position:absolute;left:100px;top:100px;width:200px;height:200px';
        box.append(v, g);
        document.body.append(box);
        const cam = await startCamera(v);
        const out = { vw: v.videoWidth, vh: v.videoHeight, cases: {} };
        const run = (name, fit, guide, extra = '') => {
          v.style.objectFit = fit;
          v.style.transform = extra;
          Object.assign(g.style, guide);
          out.cases[name] = elementRectInFrame(v, g);
        };
        const sq = { left: '100px', top: '100px', width: '200px', height: '200px' };
        run('cover', 'cover', sq);
        run('contain', 'contain', sq);
        run('fill', 'fill', sq);
        run('none', 'none', sq);
        run('scaleDown', 'scale-down', sq);
        run('mirrored', 'cover', { left: '50px', top: '100px', width: '200px', height: '200px' }, 'scaleX(-1)');
        run('wide', 'cover', { left: '50px', top: '100px', width: '300px', height: '200px' });
        v.style.transform = '';
        v.style.display = 'none';
        out.cases.hidden = elementRectInFrame(v, g);
        cam.stop();
        box.remove();
        return out;
      })()`);
      {
        const { vw, vh, cases } = fits;
        const W = 400;
        const cover = Math.max(W / vw, W / vh);
        const contain = Math.min(W / vw, W / vh);
        const expect = {
          cover: { x: (100 + (vw * cover - W) / 2) / cover, y: (100 + (vh * cover - W) / 2) / cover, size: 200 / cover },
          contain: { x: (100 - (W - vw * contain) / 2) / contain, y: (100 - (W - vh * contain) / 2) / contain, size: 200 / contain },
          fill: (() => {
            const w = 200 / (W / vw);
            const h = 200 / (W / vh);
            const s = Math.min(w, h);
            return { x: 100 / (W / vw) + (w - s) / 2, y: 100 / (W / vh) + (h - s) / 2, size: s };
          })(),
          none: { x: 100 + (vw - W) / 2, y: 100 + (vh - W) / 2, size: 200 },
          scaleDown: { x: (100 - (W - vw * contain) / 2) / contain, y: (100 - (W - vh * contain) / 2) / contain, size: 200 / contain },
          // Зеркально: рамка 50…250 на экране — это 150…350 в несзеркаленном кадре.
          mirrored: { x: (150 + (vw * cover - W) / 2) / cover, y: (100 + (vh * cover - W) / 2) / cover, size: 200 / cover },
          // Не квадратная рамка 300×200 — квадрат 200×200 по её центру (100…300).
          wide: { x: (100 + (vw * cover - W) / 2) / cover, y: (100 + (vh * cover - W) / 2) / cover, size: 200 / cover },
          hidden: { x: (vw - Math.min(vw, vh)) / 2, y: (vh - Math.min(vw, vh)) / 2, size: Math.min(vw, vh) },
        };
        for (const [name, want] of Object.entries(expect)) {
          const got = cases[name];
          const ok = got && ['x', 'y', 'size'].every((k) => Math.abs(got[k] - want[k]) < 1.5);
          check(ok, `elementRectInFrame ${name}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
        }
      }

      // --- 7. Фото: поворот из EXIF и запасной холст --------------------------------
      const exif = await page.eval(`(async () => {
        const { imageFileToImageData } = await import('/js/scan/camera.js');
        // JPEG 600×400: левая половина красная, правая синяя; EXIF Orientation = 6 (повернуть на 90° по часовой).
        const c = document.createElement('canvas');
        c.width = 600; c.height = 400;
        const ctx = c.getContext('2d');
        ctx.fillStyle = 'rgb(220,20,30)'; ctx.fillRect(0, 0, 300, 400);
        ctx.fillStyle = 'rgb(20,60,220)'; ctx.fillRect(300, 0, 300, 400);
        const jpg = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
        const app1 = new Uint8Array([0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
          0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01,
          0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
          0x00, 0x00, 0x00, 0x00]);
        const bytes = new Uint8Array(jpg.length + app1.length);
        bytes.set(jpg.subarray(0, 2), 0);
        bytes.set(app1, 2);
        bytes.set(jpg.subarray(2), 2 + app1.length);
        const file = new File([bytes], 'phone.jpg', { type: 'image/jpeg' });
        const img = await imageFileToImageData(file);
        const px = (x, y) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
        const out = { size: [img.width, img.height], top: px(200, 100), bottom: px(200, 500) };
        // Старый iOS: OffscreenCanvas без 2D-контекста — должен сработать обычный <canvas>.
        const proto = typeof OffscreenCanvas === 'function' ? OffscreenCanvas.prototype : null;
        const origGet = proto && proto.getContext;
        if (proto) proto.getContext = function () { return null; };
        try {
          const png = await new Promise((r) => c.toBlob(r, 'image/png'));
          const fallback = await imageFileToImageData(new File([png], 'a.png', { type: 'image/png' }), 300);
          out.fallback = [fallback.width, fallback.height, Array.from(fallback.data.slice(0, 3))];
        } catch (e) { out.fallback = e.code + ': ' + e.message; }
        finally { if (proto) proto.getContext = origGet; }
        // Пустой файл и не-файл — понятные ошибки про фото, а не про камеру.
        try { await imageFileToImageData(new File([], 'empty.jpg', { type: 'image/jpeg' })); out.empty = 'нет ошибки'; }
        catch (e) { out.empty = e.code; }
        try { await imageFileToImageData(null); out.none = 'нет ошибки'; } catch (e) { out.none = e.code; }
        return out;
      })()`);
      check(exif.size[0] === 400 && exif.size[1] === 600, 'EXIF-поворот: размер ' + exif.size);
      check(exif.top[0] > 150 && exif.top[2] < 100 && exif.bottom[2] > 150 && exif.bottom[0] < 100,
        'EXIF-поворот: левая (красная) половина должна оказаться сверху: ' + JSON.stringify(exif));
      check(Array.isArray(exif.fallback) && exif.fallback[0] === 300 && exif.fallback[1] === 200 && exif.fallback[2][0] > 150,
        'запасной холст без OffscreenCanvas 2D: ' + JSON.stringify(exif.fallback));
      check(exif.empty === 'badImage', 'пустой файл: ' + exif.empty);
      check(exif.none === 'notImage', 'не файл: ' + exif.none);

      // --- 8. Страница: ползунок рамки перезаписывает грань этого фото --------------
      await page.click('#btn-reset');
      await page.eval(`(async () => {
        ${FACE_JS}
        const dt = new DataTransfer();
        dt.items.add(await makeFaceFile('image/png'));
        const input = document.getElementById('file');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await page.waitFor('scanDev.faces.F && !document.getElementById("photo").hidden', 5000);
      const slider = await page.eval(`(() => {
        const before = JSON.stringify(scanDev.faces.F);
        const range = document.getElementById('photo-range');
        // Рамка на весь кадр — в клетки попадает фон: грань должна перезаписаться.
        range.value = '100';
        range.dispatchEvent(new Event('input', { bubbles: true }));
        const wide = JSON.stringify(scanDev.faces.F);
        // Рамка 60 % от 600 px = 360 px — ровно грань на картинке (480 из 1200 px → 360 из 900).
        range.value = '60';
        range.dispatchEvent(new Event('input', { bubbles: true }));
        return { changed: before !== wide, stored: JSON.stringify(scanDev.faces.F) === JSON.stringify(scanDev.lastSamples),
          current: scanDev.current, R: !!scanDev.faces.R, preview: scanDev.lastPreview.colors.join('') };
      })()`);
      check(slider.changed && slider.stored && slider.current === 1 && !slider.R && slider.preview === 'wyrogbrwb',
        'ползунок рамки фото: ' + JSON.stringify(slider));

      check(page.errors.length === 0, 'ошибки в консоли: ' + page.errors.join(' | '));
    });
  } finally {
    server.close();
  }
}

main().then(() => {
  for (const n of notes) console.log('  ' + n);
  if (failures.length) {
    console.error('ПРОВАЛ camera.check:');
    for (const f of failures) console.error('  ✖ ' + f);
    process.exit(1);
  }
  console.log('camera.check: всё в порядке (скриншоты в .tmp/scan/)');
}).catch((err) => {
  console.error('ПРОВАЛ camera.check:', err && err.stack ? err.stack : err);
  process.exit(1);
});
