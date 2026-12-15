// Сканирование своего кубика (/cube/scan, ?mode=photo — сразу фото).
// 6 граней по таблице (как держать — цветные чипы и картинка), камера с рамкой 3×3 и живым
// распознаванием или фото с подвижной рамкой; затем проверка: развёртка, сомнительные
// клетки отмечены, исправление тапом с палитрой, validateState с понятными ошибками
// (повёрнутую грань можно повернуть одним касанием или переснять), выбор режима сборки.
// Камера включается только по нажатию; при уходе с экрана всё выключается.

import { h, icon, toast } from '../core/ui.js';
import { haptic, confirmDialog } from '../core/telegram.js';
import { set, getSettings, onChange } from '../core/storage.js';
import { CubeNet } from '../render/net.js';
import { validateState, colorCounts } from '../cube/validate.js';
import { CENTERS } from '../cube/model.js';
import {
  startCamera, isCameraSupported, imageFileToImageData, elementRectInFrame, CameraError, CAMERA_MESSAGES,
} from '../scan/camera.js';
import { sampleFace, classifyFace, classifyStickers, rgbToLab, deltaE } from '../scan/color-detect.js';
import {
  FACE_STEPS, STEP_OF_FACE, UNKNOWN, COLOR_INFO, ensureStyles, createSheets, createPalette, createFaceGrid,
  createFaceChips, holdHint, renderErrors, finishCube, openHoldSheet, suggestFaceFix, setSticker,
  faceIndices, faceBase, faceOf, centerName, pluralRu, withStickerFix, errorCells, cellColorInstr,
} from './_input-common.js';

const LOW_CONFIDENCE = 0.3;
const PREVIEW_MS = 280;
const PREVIEW_SIZE = 96;
const DRAFT_TTL = 60 * 60 * 1000;
const SHOT_COOLDOWN_MS = 700; // второе касание двойного тапа не снимает следующую грань тем же кадром
// Та же грань снята дважды (забыли повернуть кубик): центр и вся грань почти совпадают по цвету.
const SAME_CENTRE_DE = 7;
const SAME_FACE_DE = 9;

/** Похожа ли только что снятая грань на уже снятую: номер той грани или -1. */
function sameAsOther(samples, k, s9) {
  const lab9 = s9.map((c) => rgbToLab(c));
  for (let j = 0; j < 6; j++) {
    if (j === k || !samples[j]) continue;
    const other = samples[j].map((c) => rgbToLab(c));
    if (deltaE(lab9[4], other[4]) > SAME_CENTRE_DE) continue;
    let sum = 0;
    for (let q = 0; q < 9; q++) sum += deltaE(lab9[q], other[q]);
    if (sum / 9 <= SAME_FACE_DE) return j;
  }
  return -1;
}

/** «красный», «оранжевый» … → кубик с этими двумя цветами, поменянными местами везде. */
function swapColours(state, a, b) {
  return [...state].map((c) => (c === a ? b : c === b ? a : c)).join('');
}

const CSS = `
.scn{display:flex;flex-direction:column;gap:12px;padding-top:6px}
.scn-steprow{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:0 2px}
.scn-steprow .h3{font-size:18px}
.scn-hint{padding:12px 14px}
.scn-viewer{position:relative;width:min(100%,380px,max(240px,calc(var(--tg-viewport-stable-height,100vh) - 390px)));aspect-ratio:1/1;
  margin:0 auto;border-radius:22px;overflow:hidden;background:#0b0c0e;isolation:isolate}
.scn-viewer video{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover;background:#0b0c0e}
.scn-guide{position:absolute;left:14%;top:14%;width:72%;height:72%;display:grid;grid-template-columns:repeat(3,1fr);
  grid-template-rows:repeat(3,1fr);gap:4%;border-radius:14px;box-shadow:0 0 0 999px rgba(0,0,0,.38);
  outline:2.5px solid rgba(255,255,255,.92);outline-offset:4px;pointer-events:none}
.scn-guide i,.scn-crop i{display:grid;place-items:center;border:2px solid rgba(255,255,255,.62);border-radius:10px}
.scn-guide b,.scn-crop b{width:36%;height:36%;border-radius:50%;background:transparent;
  box-shadow:0 0 0 2px rgba(255,255,255,.95),0 1px 5px rgba(0,0,0,.55);transition:background-color .2s ease,opacity .2s ease}
.scn-guide b.doubt,.scn-crop b.doubt{opacity:.5}
.scn-flash{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none}
.scn-flash.go{animation:scn-flash .4s ease-out}
@keyframes scn-flash{0%{opacity:.85}100%{opacity:0}}
.scn-over{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;
  padding:24px;text-align:center;color:#fff;background:rgba(0,0,0,.62);font-size:15px;line-height:1.4}
.scn-over .ic-spinner{border-color:rgba(255,255,255,.25);border-top-color:#fff}
.scn-controls{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px;min-height:84px}
.scn-shot{width:76px;height:76px;border:0;border-radius:50%;display:grid;place-items:center;background:var(--accent);
  color:var(--accent-text);box-shadow:0 0 0 6px var(--accent-soft),var(--shadow);touch-action:manipulation;transition:transform var(--dur)}
.scn-shot:active{transform:scale(.92)}
.scn-shot svg{width:34px;height:34px}
.scn-side{display:flex;flex-direction:column;align-items:center;gap:3px;min-width:0;justify-self:center;border:0;background:transparent;
  color:var(--accent);font-size:12px;font-weight:650;line-height:1.1;min-height:60px;min-width:64px;padding:2px 4px;border-radius:14px;
  touch-action:manipulation;text-align:center}
.scn-side .scn-side-ico{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:var(--section);box-shadow:var(--shadow)}
.scn-side[aria-pressed="true"] .scn-side-ico{background:var(--warning);color:#15171a}
.scn-side:disabled{opacity:.35;pointer-events:none}
.scn-status{margin:0;min-height:42px;text-align:center;font-size:15px;line-height:1.4;color:var(--hint)}
.scn-status.ok{color:var(--success);font-weight:650}
.scn-status.warn{color:var(--text);font-weight:600;background:var(--warning-soft);border-radius:12px;padding:8px 12px}
.scn-shot[aria-disabled="true"]{opacity:.55}
.scn-alt{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 8px}
.scn-alt .btn{min-height:44px}
.scn-panel:empty{display:none}
.scn-card{display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center;padding:20px 16px}
.scn-card .h2{margin:0}
.scn-card p{margin:0;color:var(--hint);line-height:1.45}
.scn-card ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px;text-align:left;font-size:15px}
.scn-card li{display:flex;gap:8px;align-items:flex-start}
.scn-card li::before{content:"•";color:var(--accent);font-weight:900}
.scn-bigico{width:64px;height:64px;border-radius:20px;display:grid;place-items:center;background:var(--accent-soft);color:var(--accent)}
.scn-bigico svg{width:34px;height:34px}
.scn-card .btn-block{width:100%}
.scn-card .callout{text-align:left;width:100%}
.scn-file{position:relative;overflow:hidden}
.scn-file:focus-within{outline:3px solid color-mix(in srgb,var(--accent) 60%,transparent);outline-offset:2px}
.scn-photo{position:relative;display:flex;justify-content:center;align-items:center;padding:16px;border-radius:22px;overflow:hidden;
  background:#0b0c0e;isolation:isolate}
.scn-photo-box{position:relative;touch-action:none}
.scn-photo-box canvas{display:block;width:100%;height:100%;border-radius:4px}
.scn-crop{position:absolute;left:0;top:0;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);gap:3%;
  padding:1.5%;border-radius:8px;outline:2.5px solid #fff;box-shadow:0 0 0 9999px rgba(0,0,0,.5);cursor:move;touch-action:none}
.scn-crop:focus-visible{outline:3px solid var(--accent)}
.scn-crop i{border-width:1.5px;border-radius:6px}
.scn-handle{position:absolute;right:-22px;bottom:-22px;width:44px;height:44px;display:grid;place-items:center;cursor:nwse-resize;touch-action:none}
.scn-handle::before{content:"";width:20px;height:20px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 3px #fff,0 2px 6px rgba(0,0,0,.5)}
.scn-size{display:flex;align-items:center;gap:12px;font-size:14px;color:var(--hint)}
.scn-size input{flex:1;min-height:44px}
.scn-btns{display:grid;grid-template-columns:1fr 1.4fr;gap:10px}
.scn-btns .btn{min-height:52px}

.scn-rev{display:flex;flex-direction:column;gap:14px;padding-top:6px}
.scn-rev .h2{margin:0 2px}
.scn-netbox{width:min(100%,400px);margin:0 auto}
.scn-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 18px;font-size:13px;color:var(--hint)}
.scn-legend span{display:inline-flex;align-items:center;gap:8px}
.scn-legend i{width:14px;height:14px;border-radius:4px;background:#c9ccd1}
.scn-legend i.focus{box-shadow:0 0 0 1.5px var(--bg),0 0 0 3.5px var(--accent)}
.scn-legend i.err{box-shadow:0 0 0 1.5px #fff,0 0 0 3.5px var(--danger)}
.scn-sub{margin:0 4px -4px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--hint)}
.scn-more{display:flex;flex-direction:column;gap:2px}
.scn-foot{position:sticky;bottom:0;z-index:5;margin:0 calc(-1 * var(--pad)) calc(-1 * (var(--safe-bottom) + 24px));
  padding:10px var(--pad) calc(10px + var(--safe-bottom));display:flex;flex-direction:column;gap:6px;
  background:color-mix(in srgb,var(--bg2) 92%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);
  border-top:0.5px solid var(--separator)}
.scn-foot-note{margin:0;text-align:center;font-size:13px;color:var(--hint);min-height:18px}
@media (min-width:600px){.scn-foot{margin-left:-24px;margin-right:-24px;padding-left:24px;padding-right:24px}}
.scn-fs .ic-face{width:min(100%,264px)}
.scn-fs-prompt{margin:0;text-align:center;font-weight:650;min-height:22px}
.scn-centres .btn{min-height:44px}
.scn-centres-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
@media (prefers-reduced-motion:reduce){.scn-flash.go{animation:none}}
`;

const cameraAvailable = () => isCameraSupported() && window.isSecureContext !== false;
const centreOnly = (c) => Array.from({ length: 9 }, (_, k) => (k === 4 ? c : UNKNOWN));

export default {
  title: 'Сканировать кубик',

  async mount(el, ctx) {
    ensureStyles('scan', CSS);
    const sheets = createSheets();
    const abort = new AbortController();
    const timers = new Set();
    let disposed = false;
    const alive = () => !disposed && ctx.isActive();
    const later = (fn, ms) => {
      const t = setTimeout(() => { timers.delete(t); if (alive()) fn(); }, ms);
      timers.add(t);
      return t;
    };

    let mode = ctx.query.mode === 'photo' ? 'photo' : 'camera';
    const setModeTitle = () => ctx.setTitle(mode === 'photo' ? 'Фото кубика' : 'Сканировать кубик');
    setModeTitle();

    // ── Состояние съёмки ──
    let samples = Array(6).fill(null); // по шагам таблицы: [[r,g,b] × 9]
    let thumbs = Array(6).fill(null); // быстрые цвета грани (для миниатюр)
    let sources = Array(6).fill(null); // 'camera' | 'photo'
    let step = 0;
    let lastDone = -1;
    let phase = 'intro';
    let camError = null;
    let photoError = null;
    let statusNote = '';
    let cam = null;
    let camGen = 0;
    let loopTimer = null;
    let torch = { supported: false, on: false, track: null };
    let photo = null; // { img, rect, scale, els }
    let photoRaf = 0;
    let retake = false;
    let retakeFace = null;
    let shotAt = -Infinity;
    let statusWarn = false;
    let statusRetake = -1; // какую грань предложить переснять в предупреждении
    let review = null; // { state, low: Set, overrides: Map }
    let reviewErrors = [];
    let shownErr = null;
    let reviewNet = null;
    let reviewEls = null;

    // Черновик в памяти сессии: случайно ушли со съёмки — вернёмся к ней.
    const saved = ctx.session.scanDraft;
    let restoredCount = 0;
    if (saved && Date.now() - saved.at < DRAFT_TTL && Array.isArray(saved.samples) && saved.samples.length === 6) {
      samples = saved.samples.slice();
      thumbs = saved.thumbs.slice();
      sources = saved.sources.slice();
      restoredCount = samples.filter(Boolean).length;
      if (saved.review) review = { state: saved.review.state, low: new Set(saved.review.low), overrides: new Map(saved.review.overrides) };
      if (restoredCount < 6) step = Math.max(0, samples.findIndex((s) => !s));
    }
    function saveDraft() {
      if (!samples.some(Boolean)) { delete ctx.session.scanDraft; return; }
      ctx.session.scanDraft = {
        at: Date.now(), samples, thumbs, sources,
        review: review ? { state: review.state, low: [...review.low], overrides: [...review.overrides] } : null,
      };
    }

    const doneCount = () => samples.filter(Boolean).length;
    const nextMissing = (from) => {
      for (let d = 1; d <= 6; d++) {
        const k = (from + d) % 6;
        if (!samples[k]) return k;
      }
      return -1;
    };
    function refsFor(k, s9) {
      const refs = {};
      samples.forEach((s, j) => { if (s && j !== k) refs[FACE_STEPS[j].front] = s[4]; });
      if (s9) refs[FACE_STEPS[k].front] = s9[4];
      return refs;
    }

    // ── Постоянная разметка съёмки ──
    const chips = createFaceChips({ labels: 'number', label: 'Грани кубика', onSelect: (k) => jumpTo(k) });
    const stepTitle = h('span', { class: 'h3' });
    const stepMeta = h('span', { class: 'small muted' });
    const hintBox = h('section', { class: 'card scn-hint', 'aria-label': 'Как держать кубик' });
    const video = h('video', { playsinline: '', muted: '', autoplay: '', 'aria-label': 'Изображение с камеры' });
    video.muted = true;
    video.playsInline = true;
    const guideDots = [];
    const guide = h('div', { class: 'scn-guide', 'aria-hidden': 'true' }, Array.from({ length: 9 }, () => {
      const b = h('b');
      guideDots.push(b);
      return h('i', {}, b);
    }));
    const flash = h('div', { class: 'scn-flash', 'aria-hidden': 'true' });
    const over = h('div', { class: 'scn-over' });
    const viewer = h('div', { class: 'scn-viewer' }, video, guide, flash, over);
    const panel = h('div', { class: 'scn-panel' });
    const controls = h('div', { class: 'scn-controls' });
    const status = h('p', { class: 'scn-status', role: 'status', 'aria-live': 'polite' });
    const alt = h('div', { class: 'scn-alt' });
    const captureRoot = h('div', { class: 'scn' },
      chips.el, h('div', { class: 'scn-steprow' }, stepTitle, stepMeta), hintBox, viewer, panel, controls, status, alt);
    const root = h('div', { class: 'ic-screen' });
    el.replaceChildren(root);

    ctx.setActions([h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Как держать кубик', title: 'Как держать кубик',
      onclick: () => { haptic.light(); openHoldSheet(sheets); },
    }, icon('info'))]);

    // ── Камера ──
    function stopCamera() {
      camGen += 1;
      clearTimeout(loopTimer);
      loopTimer = null;
      if (torch.on && torch.track) {
        try { torch.track.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {}); } catch { /* ignore */ }
      }
      torch = { supported: false, on: false, track: null };
      if (cam) {
        try { cam.stop(); } catch { /* ignore */ }
        cam = null;
      }
    }

    async function startCam() {
      if (!cameraAvailable()) {
        camError = new CameraError(window.isSecureContext === false ? 'insecure' : 'unsupported');
        phase = 'cam-error';
        renderCapture();
        return;
      }
      stopCamera();
      const gen = camGen;
      phase = 'starting';
      camError = null;
      renderCapture();
      try {
        const handle = await startCamera(video, {
          signal: abort.signal,
          onEnded: (err) => {
            if (cam !== handle || !alive()) return;
            cam = null;
            camError = err;
            phase = 'cam-error';
            renderCapture();
          },
        });
        if (gen !== camGen || !alive() || phase !== 'starting') {
          handle.stop();
          return;
        }
        cam = handle;
        const track = handle.stream && handle.stream.getVideoTracks()[0];
        let caps = {};
        try { caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}; } catch { caps = {}; }
        torch = { supported: Boolean(caps && caps.torch), on: false, track };
        phase = 'live';
        statusNote = '';
        renderCapture();
        loop();
      } catch (e) {
        if (gen !== camGen || !alive()) return;
        if (e && e.code === 'aborted') return;
        camError = e instanceof CameraError ? e : new CameraError('failed');
        phase = 'cam-error';
        haptic.error();
        renderCapture();
      }
    }

    const pvCanvas = document.createElement('canvas');
    pvCanvas.width = PREVIEW_SIZE;
    pvCanvas.height = PREVIEW_SIZE;
    let pvCtx = null;
    function paintDots(dots, res) {
      dots.forEach((b, k) => {
        const c = res ? res.colors[k] : null;
        b.style.backgroundColor = c ? COLOR_INFO[c].hex : 'transparent';
        b.dataset.color = c || '';
        b.classList.toggle('doubt', Boolean(res) && res.confidence[k] < LOW_CONFIDENCE);
      });
    }
    function loop() {
      clearTimeout(loopTimer);
      loopTimer = null;
      if (!alive() || phase !== 'live' || !cam || !cam.active) return;
      if (!document.hidden && video.readyState >= 2 && video.videoWidth > 0) {
        try {
          const r = elementRectInFrame(video, guide);
          if (r.size > 0) {
            if (!pvCtx) pvCtx = pvCanvas.getContext('2d', { willReadFrequently: true });
            pvCtx.drawImage(video, r.x, r.y, r.size, r.size, 0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
            const img = pvCtx.getImageData(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
            const s9 = sampleFace(img, { x: 0, y: 0, size: PREVIEW_SIZE });
            paintDots(guideDots, classifyFace(s9, refsFor(step, s9)));
          }
        } catch { /* кадр не готов — попробуем в следующий раз */ }
      }
      loopTimer = setTimeout(loop, PREVIEW_MS);
    }

    function capture() {
      if (!cam || !cam.active) return;
      const now = performance.now();
      if (now - shotAt < SHOT_COOLDOWN_MS) return;
      shotAt = now;
      let frame;
      try {
        frame = cam.capture();
      } catch (e) {
        haptic.warning();
        toast(e && e.message ? e.message : CAMERA_MESSAGES.notReady);
        return;
      }
      const rect = elementRectInFrame(video, guide);
      flash.classList.remove('go');
      void flash.offsetWidth;
      flash.classList.add('go');
      storeFace(sampleFace(frame, rect), 'camera');
    }

    async function toggleTorch() {
      if (!torch.supported || !torch.track) return;
      const on = !torch.on;
      try {
        await torch.track.applyConstraints({ advanced: [{ torch: on }] });
        torch.on = on;
        haptic.light();
      } catch {
        torch.on = false;
        toast('Фонарик не включился. Попробуйте добавить света лампой.');
      }
      renderCapture();
    }

    // ── Фото ──
    async function onFile(file, input) {
      if (!file) return;
      photoError = null;
      phase = 'decoding';
      renderCapture();
      try {
        const img = await imageFileToImageData(file);
        if (!alive()) return;
        const m = Math.min(img.width, img.height);
        const size = m * 0.7;
        photo = { img, rect: { x: (img.width - size) / 2, y: (img.height - size) / 2, size }, scale: 1, els: null };
        phase = 'align';
        renderCapture();
      } catch (e) {
        if (!alive()) return;
        haptic.error();
        photoError = (e && e.message) || CAMERA_MESSAGES.badImage;
        phase = 'pick';
        renderCapture();
      } finally {
        if (input) input.value = '';
      }
    }

    function fileButton(label, cls, iconName = 'image') {
      const input = h('input', {
        type: 'file', accept: 'image/*', class: 'visually-hidden', 'data-step': String(step), 'aria-label': label,
        onchange: (e) => onFile(e.target.files && e.target.files[0], e.target),
      });
      return h('label', {
        class: `${cls} scn-file`,
        onclick: (e) => {
          // Второе касание двойного тапа по «Готово» не должно сразу открыть выбор следующего фото.
          if (performance.now() - shotAt < SHOT_COOLDOWN_MS) {
            e.preventDefault();
            return;
          }
          haptic.light();
        },
      }, icon(iconName), h('span', {}, label), input);
    }

    function clampRect(r) {
      const { width: w, height: hh } = photo.img;
      const m = Math.min(w, hh);
      const size = Math.max(m * 0.12, Math.min(m, r.size));
      return {
        size,
        x: Math.max(0, Math.min(w - size, r.x)),
        y: Math.max(0, Math.min(hh - size, r.y)),
      };
    }

    function layoutPhoto() {
      if (!photo || !photo.els) return;
      const { wrap, box } = photo.els;
      const { width: w, height: hh } = photo.img;
      const availW = Math.max(120, wrap.clientWidth - 32);
      const availH = Math.max(180, Math.min(window.innerHeight * 0.5, 460));
      const scale = Math.min(availW / w, availH / hh);
      photo.scale = scale;
      box.style.width = `${Math.round(w * scale)}px`;
      box.style.height = `${Math.round(hh * scale)}px`;
      positionCrop();
    }

    function positionCrop() {
      if (!photo || !photo.els) return;
      const { crop, range } = photo.els;
      const { rect, scale } = photo;
      crop.style.left = `${rect.x * scale}px`;
      crop.style.top = `${rect.y * scale}px`;
      crop.style.width = `${rect.size * scale}px`;
      crop.style.height = `${rect.size * scale}px`;
      range.value = String(Math.round((rect.size / Math.min(photo.img.width, photo.img.height)) * 100));
      if (!photoRaf) {
        photoRaf = requestAnimationFrame(() => {
          photoRaf = 0;
          if (!photo || !photo.els || !alive()) return;
          try {
            const s9 = sampleFace(photo.img, photo.rect);
            paintDots(photo.els.dots, classifyFace(s9, refsFor(step, s9)));
          } catch { /* ignore */ }
        });
      }
    }

    function setRect(r) {
      photo.rect = clampRect(r);
      positionCrop();
    }

    function buildAlign() {
      const { img } = photo;
      const canvas = h('canvas', { width: img.width, height: img.height, 'aria-hidden': 'true' });
      canvas.getContext('2d').putImageData(img, 0, 0);
      const dots = [];
      const cells = Array.from({ length: 9 }, () => {
        const b = h('b');
        dots.push(b);
        return h('i', { 'aria-hidden': 'true' }, b);
      });
      const handle = h('span', { class: 'scn-handle', 'data-handle': '1', 'aria-hidden': 'true' });
      const crop = h('div', {
        class: 'scn-crop', tabindex: '0', role: 'group',
        'aria-label': 'Рамка грани. Перетащите её на грань кубика. Стрелки двигают рамку, плюс и минус меняют размер.',
      }, cells, handle);
      const box = h('div', { class: 'scn-photo-box' }, canvas, crop);
      const wrap = h('div', { class: 'scn-photo' }, box);
      const range = h('input', {
        type: 'range', min: '12', max: '100', step: '1', 'aria-label': 'Размер рамки',
        oninput: (e) => {
          const m = Math.min(img.width, img.height);
          const size = (Number(e.target.value) / 100) * m;
          const c = photo.rect;
          setRect({ size, x: c.x + c.size / 2 - size / 2, y: c.y + c.size / 2 - size / 2 });
        },
      });
      let drag = null;
      crop.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        drag = {
          id: e.pointerId, resize: Boolean(e.target.closest && e.target.closest('[data-handle]')),
          sx: e.clientX, sy: e.clientY, r0: { ...photo.rect },
        };
        try { crop.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      });
      crop.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = (e.clientX - drag.sx) / photo.scale;
        const dy = (e.clientY - drag.sy) / photo.scale;
        const r0 = drag.r0;
        if (drag.resize) setRect({ x: r0.x, y: r0.y, size: r0.size + Math.max(dx, dy) });
        else setRect({ x: r0.x + dx, y: r0.y + dy, size: r0.size });
      });
      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        drag = null;
        try { crop.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      };
      crop.addEventListener('pointerup', end);
      crop.addEventListener('pointercancel', end);
      crop.addEventListener('keydown', (e) => {
        const m = Math.min(img.width, img.height) * 0.02;
        const r = photo.rect;
        const moves = { ArrowLeft: [-m, 0], ArrowRight: [m, 0], ArrowUp: [0, -m], ArrowDown: [0, m] };
        if (moves[e.key]) {
          e.preventDefault();
          setRect({ x: r.x + moves[e.key][0], y: r.y + moves[e.key][1], size: r.size });
        } else if (e.key === '+' || e.key === '=' || e.key === '-') {
          e.preventDefault();
          const d = e.key === '-' ? -2 * m : 2 * m;
          setRect({ x: r.x - d / 2, y: r.y - d / 2, size: r.size + d });
        }
      });
      photo.els = { wrap, box, crop, range, dots };
      const done = h('button', {
        class: 'btn btn-primary btn-lg', type: 'button', 'data-act': 'photo-done',
        onclick: () => {
          if (!photo || !photo.img) return;
          shotAt = performance.now();
          const s9 = sampleFace(photo.img, photo.rect);
          storeFace(s9, 'photo');
        },
      }, icon('check'), 'Готово');
      return [
        wrap,
        h('label', { class: 'scn-size' }, h('span', {}, 'Размер рамки'), range),
        h('p', { class: 'small muted center', style: { margin: 0 } },
          'Совместите рамку с гранью: по наклейке в каждой клетке. Рамку можно двигать пальцем, а уголок — тянуть.'),
        h('div', { class: 'scn-btns' }, fileButton('Другое фото', 'btn btn-secondary', 'refresh'), done),
      ];
    }

    // ── Сохранение грани и переходы ──
    function storeFace(s9, src) {
      const twin = sameAsOther(samples, step, s9);
      samples[step] = s9.map((c) => [c[0], c[1], c[2]]);
      thumbs[step] = classifyFace(s9, refsFor(step, s9)).colors;
      sources[step] = src;
      lastDone = step;
      haptic.medium();
      const done = step;
      photo = null;
      saveDraft();
      if (retake) {
        retake = false;
        recognize();
        return;
      }
      const next = nextMissing(step);
      if (next < 0) {
        recognize();
        return;
      }
      step = next;
      if (twin >= 0) {
        // Не останавливаем съёмку (сходство — лишь подсказка), но предупреждаем сразу.
        haptic.warning();
        statusWarn = true;
        // Кнопка «Переснять» есть рядом (на предыдущую грань), если сняли подряд; иначе — своя.
        const nearby = next === done + 1;
        statusRetake = nearby ? -1 : done;
        const how = !nearby ? 'переснимите её'
          : mode === 'photo' ? `нажмите «Переснять грань ${done + 1}»` : 'нажмите «Назад» и снимите её заново';
        statusNote = `Грань ${done + 1} очень похожа на грань ${twin + 1} — может, кубик забыли повернуть? Если так, ${how}.`;
      } else {
        statusWarn = false;
        statusNote = `Грань ${done + 1} снята ✓ Теперь — грань ${step + 1}.`;
      }
      if (mode === 'photo') phase = 'pick';
      renderCapture();
    }

    function jumpTo(k) {
      if (phase === 'recognizing' || phase === 'review' || phase === 'decoding') return;
      haptic.select();
      step = k;
      statusWarn = false;
      statusNote = samples[k] ? `Переснимаем грань ${k + 1}.` : '';
      if (mode === 'photo') {
        photo = null;
        phase = 'pick';
      }
      renderCapture();
    }

    function toPhoto() {
      stopCamera();
      mode = 'photo';
      setModeTitle();
      photo = null;
      phase = 'pick';
      statusNote = '';
      statusWarn = false;
      renderCapture();
    }

    function toCamera() {
      mode = 'camera';
      setModeTitle();
      photo = null;
      startCam();
    }

    function toManual() {
      stopCamera();
      ctx.navigate('/cube/manual');
    }

    let asking = false;
    async function askRestart() {
      if (asking) return; // двойной тап не открывает два вопроса
      haptic.light();
      if (doneCount() > 0) {
        asking = true;
        let ok = false;
        try {
          ok = await confirmDialog('Удалить снятые грани и начать съёмку заново?');
        } finally {
          asking = false;
        }
        if (!ok) return;
      }
      if (alive()) restartAll();
    }

    function restartAll() {
      stopCamera();
      samples = Array(6).fill(null);
      thumbs = Array(6).fill(null);
      sources = Array(6).fill(null);
      step = 0;
      lastDone = -1;
      review = null;
      retake = false;
      retakeFace = null;
      photo = null;
      statusNote = '';
      statusWarn = false;
      destroyReview();
      delete ctx.session.scanDraft;
      phase = mode === 'photo' ? 'pick' : 'intro';
      renderCapture();
    }

    // ── Отрисовка съёмки ──
    function busy(text) {
      return h('div', { class: 'card ic-busy', role: 'status' }, h('div', { class: 'ic-spinner', 'aria-hidden': 'true' }), h('span', {}, text));
    }

    function panelFor() {
      if (phase === 'intro') {
        return [h('div', { class: 'card scn-card' },
          h('div', { class: 'scn-bigico', 'aria-hidden': 'true' }, icon('camera')),
          h('div', { class: 'h2' }, restoredCount ? 'Продолжим съёмку' : 'Включим камеру'),
          h('p', {}, 'Камера нужна, чтобы увидеть цвета наклеек. Снимки остаются на телефоне и никуда не отправляются.'),
          h('ul', {},
            h('li', {}, restoredCount
              ? `Уже снято ${restoredCount} из 6 — продолжим с грани ${step + 1}.`
              : 'Снимите 6 граней по очереди — я подскажу, как повернуть кубик.'),
            h('li', {}, 'Нужен ровный свет, без бликов.')),
          h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'camera-on', onclick: () => { haptic.light(); startCam(); } },
            icon('camera'), 'Включить камеру'))];
      }
      if (phase === 'cam-error') {
        const code = camError ? camError.code : 'failed';
        const hard = ['denied', 'notFound', 'unsupported', 'insecure'].includes(code);
        const retry = cameraAvailable() && code !== 'unsupported' && code !== 'insecure'
          ? h('button', {
            class: `btn ${hard ? 'btn-secondary' : 'btn-primary'} btn-lg btn-block`, type: 'button', 'data-act': 'camera-retry',
            onclick: () => { haptic.light(); startCam(); },
          }, icon('refresh'), code === 'stopped' ? 'Включить камеру' : 'Попробовать снова')
          : null;
        return [h('div', { class: 'card scn-card', role: 'alert' },
          h('div', { class: 'scn-bigico', 'aria-hidden': 'true' }, icon('camera')),
          h('div', { class: 'h2' }, code === 'stopped' ? 'Камера выключена' : 'Камера не включилась'),
          h('div', { class: 'callout danger' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
            h('span', {}, camError ? camError.message : CAMERA_MESSAGES.failed)),
          hard ? null : retry,
          h('button', {
            class: `btn ${hard ? 'btn-primary' : 'btn-secondary'} btn-lg btn-block`, type: 'button', 'data-act': 'to-photo',
            onclick: () => { haptic.light(); toPhoto(); },
          }, icon('image'), 'Загрузить фото'),
          hard ? retry : null,
          h('button', { class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'to-manual', onclick: () => toManual() },
            icon('edit'), 'Ввести вручную'))];
      }
      if (phase === 'pick') {
        return [h('div', { class: 'card scn-card' },
          h('div', { class: 'scn-bigico', 'aria-hidden': 'true' }, icon('image')),
          h('div', { class: 'h2' }, `Фото грани ${step + 1}`),
          h('p', {}, 'Сфотографируйте грань или выберите снимок из галереи. Грань должна быть видна целиком, прямо и без бликов.'),
          photoError ? h('div', { class: 'callout danger', role: 'alert' },
            h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'), h('span', {}, photoError)) : null,
          fileButton('Выбрать фото', 'btn btn-primary btn-lg btn-block'),
          step > 0 && samples[step - 1] && !retake ? h('button', {
            class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'prev',
            onclick: () => jumpTo(step - 1),
          }, icon('undo'), `Переснять грань ${step}`) : null)];
      }
      if (phase === 'decoding') return [busy('Открываем фото…')];
      if (phase === 'align') return buildAlign();
      if (phase === 'recognizing') return [busy('Распознаём цвета…')];
      return [];
    }

    function controlsFor() {
      if (phase !== 'live') return [];
      const canPrev = step > 0 && samples[step - 1] && !retake;
      const prev = h('button', {
        class: 'scn-side', type: 'button', 'data-act': 'prev', disabled: !canPrev,
        'aria-label': canPrev ? `Переснять предыдущую грань ${step}` : 'Переснять предыдущую грань',
        onclick: () => jumpTo(step - 1),
      }, h('span', { class: 'scn-side-ico' }, icon('undo')), h('span', { 'aria-hidden': 'true' }, 'Назад'));
      const cooling = performance.now() - shotAt < SHOT_COOLDOWN_MS;
      const shot = h('button', {
        class: 'scn-shot', type: 'button', 'data-act': 'shot', 'aria-label': `Снять грань ${step + 1}`,
        'aria-disabled': cooling ? 'true' : null,
        onclick: () => capture(),
      }, icon('camera'));
      if (cooling) {
        later(() => { if (shot.isConnected) shot.removeAttribute('aria-disabled'); }, SHOT_COOLDOWN_MS - (performance.now() - shotAt));
      }
      const right = torch.supported
        ? h('button', {
          class: 'scn-side', type: 'button', 'data-act': 'torch', 'aria-pressed': String(torch.on),
          'aria-label': torch.on ? 'Выключить фонарик' : 'Включить фонарик', onclick: () => toggleTorch(),
        }, h('span', { class: 'scn-side-ico' }, icon('bulb')), h('span', { 'aria-hidden': 'true' }, 'Фонарик'))
        : h('button', {
          class: 'scn-side', type: 'button', 'data-act': 'to-photo', 'aria-label': 'Загрузить фото вместо камеры',
          onclick: () => { haptic.light(); toPhoto(); },
        }, h('span', { class: 'scn-side-ico' }, icon('image')), h('span', { 'aria-hidden': 'true' }, 'Фото'));
      return [prev, shot, right];
    }

    function altFor() {
      const out = [];
      if (retake) {
        out.push(h('button', {
          class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'cancel-retake',
          onclick: () => { stopCamera(); retake = false; retakeFace = null; showReview(); },
        }, icon('prev', 18), 'Вернуться к проверке'));
        return out;
      }
      if (mode === 'camera' && (phase === 'live' || phase === 'starting' || phase === 'intro')) {
        out.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'to-photo', onclick: () => { haptic.light(); toPhoto(); } },
          icon('image', 18), 'Загрузить фото'));
      }
      if (mode === 'photo' && cameraAvailable() && phase !== 'decoding') {
        out.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'to-camera', onclick: () => { haptic.light(); toCamera(); } },
          icon('camera', 18), 'Снимать камерой'));
      }
      if (phase !== 'cam-error' && phase !== 'recognizing') {
        out.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'to-manual', onclick: () => toManual() },
          icon('edit', 18), 'Ввести вручную'));
      }
      if (doneCount() > 0 && phase !== 'recognizing' && phase !== 'decoding') {
        out.push(h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'restart', onclick: () => askRestart() },
          icon('refresh', 18), 'Начать заново'));
      }
      return out;
    }

    function statusFor() {
      if (phase === 'live') return statusNote || 'Совместите грань с рамкой и нажмите на кнопку.';
      if (phase === 'starting') return 'Включаем камеру…';
      if (phase === 'pick' || phase === 'align') return statusNote;
      return '';
    }

    function renderCapture() {
      if (!alive()) return;
      if (root.firstChild !== captureRoot) {
        destroyReview();
        root.replaceChildren(captureRoot);
      }
      const marks = {};
      samples.forEach((s, k) => { if (s) marks[k] = 'done'; });
      chips.update(null, step, {
        marks,
        faceColors: FACE_STEPS.map((st, k) => thumbs[k] || centreOnly(st.front)),
      });
      const n = doneCount();
      stepTitle.textContent = retake ? `Переснимаем грань ${step + 1}` : `Грань ${step + 1} из 6`;
      stepMeta.textContent = `${n} из 6 ${pluralRu(n, 'снята', 'сняты', 'снято')}`;
      const sequential = !retake && step === lastDone + 1;
      hintBox.replaceChildren(holdHint(step, { sequential, toward: 'В камеру' }));
      const camPhase = phase === 'starting' || phase === 'live';
      viewer.hidden = !camPhase;
      guide.hidden = phase !== 'live';
      over.hidden = phase !== 'starting';
      if (phase === 'starting') {
        over.replaceChildren(h('div', { class: 'ic-spinner', 'aria-hidden': 'true' }),
          h('span', {}, 'Включаем камеру…'),
          h('span', { class: 'small' }, 'Если телефон спросит разрешение — нажмите «Разрешить».'));
      }
      if (phase !== 'live') paintDots(guideDots, null);
      panel.replaceChildren(...panelFor());
      if (phase === 'align') layoutPhoto();
      controls.hidden = phase !== 'live';
      controls.replaceChildren(...controlsFor());
      const st = statusFor();
      const warn = statusWarn && Boolean(st) && st === statusNote;
      if (warn && statusRetake >= 0) {
        const k = statusRetake;
        status.replaceChildren(h('span', {}, st), h('br'), h('button', {
          class: 'btn btn-secondary btn-sm', type: 'button', 'data-act': 'retake-twin', style: { marginTop: '8px' },
          onclick: () => jumpTo(k),
        }, icon('camera', 18), `Переснять грань ${k + 1}`));
      } else {
        status.textContent = st;
      }
      status.classList.toggle('ok', !warn && /✓/.test(st));
      status.classList.toggle('warn', warn);
      status.hidden = !camPhase && !st;
      alt.replaceChildren(...altFor());
    }

    // ── Распознавание ──
    function recognize() {
      stopCamera();
      phase = 'recognizing';
      renderCapture();
      later(() => {
        const s54 = new Array(54);
        FACE_STEPS.forEach((st, k) => {
          const base = faceBase(st.face);
          for (let j = 0; j < 9; j++) s54[base + j] = samples[k][j];
        });
        let res;
        try {
          res = classifyStickers(s54);
        } catch {
          haptic.error();
          camError = new CameraError('failed', 'Не получилось распознать цвета. Переснимите грани при ровном свете или введите кубик вручную.');
          phase = 'cam-error';
          renderCapture();
          return;
        }
        const keep = review ? new Map(review.overrides) : new Map();
        if (retakeFace) for (const i of [...keep.keys()]) if (faceOf(i) === retakeFace) keep.delete(i);
        retakeFace = null;
        let state = res.state;
        for (const [i, c] of keep) state = setSticker(state, i, c);
        const low = new Set();
        res.confidence.forEach((c, i) => { if (c < LOW_CONFIDENCE && !keep.has(i)) low.add(i); });
        review = { state, low, overrides: keep };
        shownErr = null;
        saveDraft();
        showReview();
      }, 60);
    }

    // ── Проверка ──
    function destroyReview() {
      if (reviewNet) { reviewNet.destroy(); reviewNet = null; }
      reviewEls = null;
    }

    function showReview() {
      if (!alive()) return;
      phase = 'review';
      destroyReview();
      sheets.closeAll();
      const netBox = h('div', { class: 'scn-netbox' });
      const statusBox = h('div', { 'aria-live': 'polite' });
      const centresBox = h('div');
      const faceChips = createFaceChips({ labels: 'place', label: 'Открыть грань', onSelect: (k) => { haptic.light(); openFaceSheet(k); } });
      const errBox = h('div');
      const footNote = h('p', { class: 'scn-foot-note' });
      const legendFocus = h('span', {}, h('i', { class: 'focus' }), 'в рамке — проверьте');
      const legendErr = h('span', {}, h('i', { class: 'err' }), 'красная — ошибка');
      const legend = h('div', { class: 'scn-legend', 'aria-hidden': 'true' }, legendFocus, legendErr);
      const btnGo = h('button', {
        class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'confirm',
        onclick: () => confirm(),
      }, icon('check'), 'Всё верно — дальше');
      const reviewRoot = h('div', { class: 'scn-rev' },
        h('div', { class: 'h2' }, 'Проверьте, всё ли совпадает'),
        statusBox,
        netBox,
        legend,
        centresBox,
        h('p', { class: 'scn-sub' }, 'Исправить грань'),
        faceChips.el,
        errBox,
        h('div', { class: 'scn-more' },
          h('button', {
            class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'edit-manual',
            onclick: () => {
              set('cubeDraft', { state: review.state, face: 0, at: Date.now() });
              ctx.session.manualFrom = 'scan';
              ctx.navigate('/cube/manual');
            },
          }, icon('edit', 20), 'Исправить в редакторе граней'),
          h('button', {
            class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'restart',
            onclick: () => askRestart(),
          }, icon('refresh', 20), 'Снять всё заново')),
        h('div', { class: 'scn-foot' }, footNote, btnGo));
      root.replaceChildren(reviewRoot);
      reviewNet = new CubeNet(netBox, {
        state: review.state, editable: true, labels: Boolean(getSettings().labels),
        onTap: (i) => { haptic.light(); openFaceSheet(STEP_OF_FACE[faceOf(i)], i % 9); },
      });
      reviewEls = { statusBox, centresBox, faceChips, errBox, footNote, btnGo, legend, legendFocus, legendErr };
      updateReview(true);
    }

    /** Применить правку ко всему кубику (запомнить ручные правки, снять сомнения). */
    function applyReviewState(next) {
      for (let i = 0; i < 54; i++) {
        if (next[i] === review.state[i]) continue;
        review.overrides.set(i, next[i]);
        review.low.delete(i);
      }
      review.state = next;
      shownErr = null;
      saveDraft();
    }

    /**
     * Центры распознались не так, как снимали по подсказке. Если кубик при этом верный и
     * перепутаны ровно два цвета (обычно красный и оранжевый) — поменять их одним касанием;
     * если кубик не сходится — скорее всего, грани сняты не по порядку: переснять их.
     */
    function centresHint(ok) {
      const odd = FACE_STEPS.map((st, k) => ({ k, got: review.state[CENTERS[st.face]], want: st.front }))
        .filter((x) => x.got !== x.want);
      if (!odd.length) return null;
      const where = odd.map((x) => `на грани ${x.k + 1} («${FACE_STEPS[x.k].place}») ждали ${COLOR_INFO[x.want].m}, а вышел ${COLOR_INFO[x.got].m}`);
      const pair = odd.length === 2 && odd[0].got === odd[1].want && odd[1].got === odd[0].want ? [odd[0].got, odd[1].got] : null;
      const actions = [];
      let advice;
      if (ok && pair) {
        const [a, b] = pair;
        advice = `Похоже, перепутаны ${COLOR_INFO[a].m} и ${COLOR_INFO[b].m} цвета. Сверьте развёртку с кубиком.`;
        actions.push(h('button', {
          class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': 'swap',
          onclick: () => {
            applyReviewState(swapColours(review.state, a, b));
            haptic.success();
            toast(`Поменяли местами ${COLOR_INFO[a].m} и ${COLOR_INFO[b].m}.`);
            updateReview();
          },
        }, icon('refresh', 18), `Поменять ${COLOR_INFO[a].m} и ${COLOR_INFO[b].m}`));
      } else {
        advice = ok
          ? 'Если ваш кубик раскрашен обычно, сверьте развёртку с ним и поправьте цвета.'
          : 'Возможно, грани сняты не по порядку или не той стороной. Переснимите их по подсказке.';
        if (!ok) {
          for (const x of odd.slice(0, 3)) {
            actions.push(h('button', {
              class: 'btn btn-secondary btn-sm', type: 'button', 'data-act': 'retake-face', 'data-step': String(x.k),
              onclick: () => { haptic.light(); startRetake(x.k); },
            }, icon('camera', 18), `Переснять грань ${x.k + 1}`));
          }
        }
      }
      return h('div', { class: 'callout warn scn-centres', role: 'note' },
        h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '🧭'),
        h('div', {},
          h('span', {}, `Центры не как на обычном кубике: ${where.join('; ')}. ${advice}`),
          actions.length ? h('div', { class: 'scn-centres-actions' }, actions) : null));
    }

    function updateReview(first = false) {
      if (!review || !reviewEls) return;
      const res = validateState(review.state);
      reviewErrors = res.ok ? [] : withStickerFix(res.errors, review.state);
      const all = new Set(reviewErrors.flatMap((e) => errorCells(e)));
      const errSet = shownErr || all;
      reviewNet.setState(review.state);
      reviewNet.setHighlight([...review.low], 'focus');
      reviewNet.setHighlight([...errSet], 'error');
      const { statusBox, centresBox, faceChips, errBox, footNote, btnGo, legend, legendFocus, legendErr } = reviewEls;
      const low = review.low.size;
      // Легенда — только для того, что сейчас отмечено на развёртке.
      legendFocus.hidden = !low;
      legendErr.hidden = !errSet.size;
      legend.hidden = !low && !errSet.size;
      let callout;
      if (res.ok && low) {
        callout = h('div', { class: 'callout warn' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '👀'),
          h('span', {}, `Проверьте отмеченные клетки (${low}): в них распознавание сомневается. `
            + 'Нажмите на клетку, если цвет не тот.'));
      } else if (res.ok) {
        callout = h('div', { class: 'callout tip' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '✓'),
          h('span', {}, 'Всё сходится! Сверьте развёртку с кубиком и нажмите «Всё верно».'));
      } else if (reviewErrors.length >= 4) {
        callout = h('div', { class: 'callout danger' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
          h('span', {}, 'Цвета распознались неточно — ошибок много. Проще переснять грани при ровном свете, '
            + 'без бликов, или поправить клетки в редакторе граней.'));
      } else {
        callout = h('div', { class: 'callout danger' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
          h('span', {}, 'Кубик пока не сходится. Ниже — что поправить. Нажмите на клетку, чтобы сменить цвет.'));
      }
      statusBox.replaceChildren(callout);
      const hint = centresHint(res.ok);
      centresBox.replaceChildren(...(hint ? [hint] : []));
      const marks = {};
      FACE_STEPS.forEach((st, k) => {
        const idx = faceIndices(st.face);
        if (idx.some((i) => all.has(i))) marks[k] = 'warn';
      });
      faceChips.update(review.state, -1, { marks });
      errBox.replaceChildren(...(reviewErrors.length ? [renderErrors(reviewErrors, {
        title: reviewErrors.length > 1 ? `Нужно поправить (${reviewErrors.length})` : 'Нужно поправить',
        limit: 3,
        onShow: (err) => {
          shownErr = new Set(errorCells(err));
          updateReview();
          root.querySelector('.scn-netbox').scrollIntoView({ block: 'center', behavior: 'smooth' });
        },
        actions: (err) => {
          const out = [];
          const checked = review.state;
          if (err.stickerFix) {
            const fix = err.stickerFix;
            out.push(h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': 'sticker',
              onclick: () => {
                if (review.state !== checked) return;
                applyReviewState(setSticker(review.state, fix.i, fix.to));
                haptic.success();
                toast(`Клетка стала ${cellColorInstr(fix.to)}.`);
                updateReview();
              },
            }, icon('check', 18), `Сделать клетку ${cellColorInstr(fix.to)}`));
          }
          const fix = suggestFaceFix(review.state, err);
          if (fix) {
            out.push(h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': fix.kind,
              onclick: () => {
                if (review.state !== checked) return;
                applyReviewState(fix.state);
                haptic.success();
                toast(fix.kind === 'rotate' ? 'Грань повёрнута.' : 'Грань отражена.');
                updateReview();
              },
            }, icon(fix.kind === 'rotate' ? 'rotate' : 'refresh', 18), fix.kind === 'rotate' ? 'Повернуть грань' : 'Отразить грань'));
          }
          if (err.code === 'face-rotated' || err.code === 'face-mirrored') {
            const k = STEP_OF_FACE[faceOf(err.facelets[0])];
            out.push(h('button', {
              class: 'btn btn-secondary btn-sm', type: 'button', 'data-act': 'retake-face',
              onclick: () => { haptic.light(); startRetake(k); },
            }, icon('camera', 18), 'Переснять'));
          }
          return out;
        },
      })] : []));
      btnGo.disabled = !res.ok;
      footNote.textContent = res.ok
        ? (low ? 'Если отмеченные клетки совпадают с кубиком — можно дальше.' : 'Кубик введён верно.')
        : 'Сначала поправьте ошибки выше.';
      if (first) {
        if (res.ok) haptic.success();
        else haptic.warning();
      }
    }

    function confirm() {
      if (!review) return;
      const res = validateState(review.state);
      if (!res.ok) {
        haptic.warning();
        updateReview();
        return;
      }
      const source = sources.every((s) => s === 'camera') ? 'scan' : 'photo';
      finishCube(ctx, sheets, review.state, source, {
        onScramble: () => ctx.navigate('/cube', { query: { flow: 'scramble' } }),
        onChosen: () => { delete ctx.session.scanDraft; },
      });
    }

    function openFaceSheet(k, cell = -1) {
      if (!review) return;
      // Подсказка — как эту грань снимали (по таблице), а не как её назвало распознавание.
      const st = FACE_STEPS[k];
      const face = st.face;
      const base = faceBase(face);
      const doubtsOf = () => new Set(faceIndices(face).filter((i) => review.low.has(i)).map((i) => i - base));
      let sel = cell;
      if (sel < 0) {
        const d = [...doubtsOf()];
        sel = d.length ? d[0] : -1;
      }
      const prompt = h('p', { class: 'scn-fs-prompt', 'aria-live': 'polite' });
      const grid = createFaceGrid({
        label: `Грань ${k + 1}`,
        onTap: (j) => { haptic.select(); sel = j; paint(); },
      });
      const pal = createPalette({
        selected: sel >= 0 ? review.state[base + sel] : 'w',
        label: 'Цвет выбранной клетки',
        onSelect: (c) => applyColor(c),
      });
      function paint() {
        const all = new Set(reviewErrors.flatMap((e) => errorCells(e)));
        const errs = new Set(faceIndices(face).filter((i) => (shownErr || all).has(i)).map((i) => i - base));
        grid.render(faceIndices(face).map((i) => review.state[i]), { selected: sel, doubts: doubtsOf(), errors: errs });
        pal.update({ counts: colorCounts(review.state), selected: sel >= 0 ? review.state[base + sel] : undefined });
        prompt.textContent = sel === 4 ? 'Это центр грани. Меняйте его, только если цвет распознан неверно.'
          : sel >= 0 ? 'Какого цвета выделенная клетка? Выберите ниже.' : 'Нажмите на клетку, которую нужно поправить.';
      }
      function applyColor(c) {
        if (sel < 0) {
          toast('Сначала нажмите на клетку грани.');
          return;
        }
        const i = base + sel;
        if (review.state[i] !== c) applyReviewState(setSticker(review.state, i, c));
        else {
          // Подтвердили сомнительную клетку тем же цветом — запомним, чтобы не спрашивать снова.
          review.overrides.set(i, c);
          review.low.delete(i);
          saveDraft();
        }
        haptic.light();
        const rest = [...doubtsOf()].filter((j) => j !== sel);
        if (rest.length) sel = rest.find((j) => j > sel) ?? rest[0];
        updateReview();
        paint();
      }
      sheets.open((close) => h('div', { class: 'stack scn-fs' },
        h('h2', { class: 'ic-sheet-title' }, `Грань ${k + 1}: ${centerName(st.front)}`),
        holdHint(st, { showHow: false, toward: 'В камеру' }),
        grid.el,
        prompt,
        pal.el,
        h('div', { class: 'grid-2' },
          h('button', {
            class: 'btn btn-secondary btn-lg', type: 'button', 'data-act': 'retake-face',
            onclick: () => { close(); startRetake(k); },
          }, icon('camera'), 'Переснять'),
          h('button', { class: 'btn btn-primary btn-lg', type: 'button', 'data-act': 'sheet-done', onclick: close }, 'Готово'))),
      { label: `Грань ${k + 1}` });
      paint();
    }

    function startRetake(k) {
      sheets.closeAll();
      retake = true;
      retakeFace = FACE_STEPS[k].face;
      step = k;
      statusNote = '';
      statusWarn = false;
      photo = null;
      destroyReview();
      root.replaceChildren(captureRoot);
      if (mode === 'camera' && cameraAvailable()) startCam();
      else {
        phase = 'pick';
        renderCapture();
      }
    }

    // ── События окна ──
    const onVisibility = () => {
      if (document.hidden && cam && (phase === 'live' || phase === 'starting')) {
        stopCamera();
        camError = new CameraError('stopped');
        phase = 'cam-error';
        renderCapture();
      }
    };
    const onResize = () => { if (phase === 'align') layoutPhoto(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', onResize);
    const offSettings = onChange((key) => {
      if (key === 'settings' && reviewNet) reviewNet.setLabels(Boolean(getSettings().labels));
    });

    // ── Старт ──
    if (restoredCount === 6 && review) {
      showReview();
    } else if (restoredCount === 6) {
      recognize();
    } else if (mode === 'photo') {
      phase = 'pick';
      if (restoredCount) statusNote = `Уже снято ${restoredCount} из 6 — продолжим.`;
      renderCapture();
    } else if (!cameraAvailable()) {
      camError = new CameraError(window.isSecureContext === false ? 'insecure' : 'unsupported');
      phase = 'cam-error';
      renderCapture();
    } else {
      phase = 'intro';
      renderCapture();
    }

    return () => {
      disposed = true;
      abort.abort();
      stopCamera();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      if (photoRaf) cancelAnimationFrame(photoRaf);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      offSettings();
      sheets.closeAll();
      destroyReview();
      video.srcObject = null;
      // Пока грузится следующий экран, старая разметка ещё видна: касания по ней не должны срабатывать.
      root.inert = true;
    };
  },
};
