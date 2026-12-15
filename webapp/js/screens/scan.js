// Сканирование своего кубика (/cube/scan, ?mode=photo — сразу фото).
// 6 граней по таблице (как держать — цветные чипы и картинка), камера с рамкой 3×3 и живым
// распознаванием или фото с подвижной рамкой; затем проверка: развёртка, сомнительные
// клетки отмечены, исправление тапом с палитрой, validateState с понятными ошибками
// (повёрнутую грань можно повернуть одним касанием или переснять), выбор режима сборки.
// Камера включается только по нажатию; при уходе с экрана всё выключается.

import { h, icon, toast } from '../core/ui.js';
import { haptic, confirmDialog, setClosingConfirmation } from '../core/telegram.js';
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
  suggestRecognitionFix, suggestFacePairFix, colorChip, scrollBehavior, loadScanDraft, saveScanDraft, clearScanDraft,
} from './_input-common.js';

const LOW_CONFIDENCE = 0.3;
const PREVIEW_MS = 280;
const PREVIEW_SIZE = 96;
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
.scn-viewer{position:relative;width:min(100%,380px,max(240px,calc(var(--tg-viewport-stable-height,100vh) - 390px)));max-width:100%;
  aspect-ratio:1/1;margin:0 auto;border-radius:22px;overflow:hidden;background:#0b0c0e;isolation:isolate}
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
.scn-photo-box{position:relative;touch-action:manipulation}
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
/* Шаг «совместите рамку»: кнопки всегда внизу экрана, даже если снимок не поместился. */
.scn-btns.scn-stick{position:sticky;bottom:0;z-index:5;margin:0 calc(-1 * var(--pad)) calc(-1 * (var(--safe-bottom) + 24px));
  padding:10px var(--pad) calc(10px + var(--safe-bottom));background:color-mix(in srgb,var(--bg2) 92%,transparent);
  -webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border-top:0.5px solid var(--separator)}
@media (min-width:600px){.scn-btns.scn-stick{margin-left:-24px;margin-right:-24px;padding-left:24px;padding-right:24px}}
.scn-align-tip{margin:0;display:flex;flex-direction:column;gap:6px;font-size:14px;line-height:1.35;color:var(--hint);text-align:center}
.scn-align-tip .ic-hold-row{justify-content:center;color:var(--text)}
.scn-pick-top{justify-content:center}
/* Низкий экран: камера, рамка, кнопка съёмки и строка состояния — без прокрутки. Ряд граней уходит
   вниз (он нужен реже), подсказка — компактнее. Класс ставит fitCamera(). */
.scn.scn-compact{gap:8px}
.scn.scn-compact > .ic-chips{order:10}
.scn.scn-compact > .scn-alt{order:11}
.scn-compact .scn-steprow .h3{font-size:16px}
.scn-compact .scn-hint{padding:8px 12px}
.scn-compact .scn-hint .ic-hold{gap:10px}
.scn-compact .scn-hint .ic-hold-pic{width:46px}
.scn-compact .scn-hint .ic-hold-lines{gap:3px}
.scn-compact .scn-hint .ic-hold-row{font-size:14px}
.scn-compact .scn-hint .ic-cchip{min-height:24px;font-size:13px;padding:1px 8px 1px 3px}
.scn-compact .scn-hint .ic-cchip .ic-dot{width:17px;height:17px}
.scn-compact .scn-hint .ic-c-word{display:none}
.scn-compact .scn-hint .ic-hold-how{font-size:13px;line-height:1.3}
.scn-compact .scn-controls{min-height:70px}
.scn-compact .scn-shot{width:66px;height:66px}
.scn-compact .scn-status{min-height:20px;font-size:14px;line-height:1.35}
.scn-compact .scn-status.warn{padding:6px 10px}

.scn-rev{display:flex;flex-direction:column;gap:14px;padding-top:6px}
.scn-rev .h2{margin:0 2px}
.scn-netbox{width:min(100%,400px);margin:0 auto}
.scn-legend{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 18px;font-size:13px;color:var(--hint)}
.scn-legend span{display:inline-flex;align-items:center;gap:8px}
.scn-legend i{width:14px;height:14px;border-radius:4px;background:#c9ccd1}
.scn-legend i.focus{box-shadow:0 0 0 1.5px var(--bg),0 0 0 3.5px var(--accent)}
.scn-legend i.err{box-shadow:0 0 0 1.5px #fff,0 0 0 3.5px var(--danger)}
/* Клетка и «в рамке», и с ошибкой: рамка акцента снаружи, красное кольцо — внутри (видно оба). */
.scn-netbox .net-focus.net-error::after{left:0;top:0;right:0;bottom:0;box-shadow:inset 0 0 0 1.5px #fff,inset 0 0 0 3.5px var(--danger)}
.scn-sub{margin:0 4px -4px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--hint)}
.scn-more{display:flex;flex-direction:column;gap:2px}
.scn-foot{position:sticky;bottom:0;z-index:5;margin:0 calc(-1 * var(--pad)) calc(-1 * (var(--safe-bottom) + 24px));
  padding:10px var(--pad) calc(10px + var(--safe-bottom));display:flex;flex-direction:column;gap:6px;
  background:color-mix(in srgb,var(--bg2) 92%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);
  border-top:0.5px solid var(--separator)}
.scn-foot-note{margin:0;text-align:center;font-size:13px;color:var(--hint);min-height:18px}
@media (min-width:600px){.scn-foot{margin-left:-24px;margin-right:-24px;padding-left:24px;padding-right:24px}}
.scn-fs .ic-face{width:min(100%,264px,max(168px,calc(var(--tg-viewport-stable-height,100vh) - 400px)))}
/* Низкий экран: в листе грани — без картинки «как держать» (название грани уже в заголовке). */
@media (max-height:720px){.scn-fs .ic-hold{display:none}.scn-fs.stack{gap:10px}.scn-fs .ic-pal-btn{min-height:60px;gap:3px}}
.scn-fs-prompt{margin:0;text-align:center;font-weight:650;min-height:22px}
.scn-centres .btn{min-height:44px}
.scn-centres-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.scn-centres-actions .btn{min-height:44px}
.scn-howto{margin:0;padding-left:20px;text-align:left;font-size:14px;line-height:1.45;color:var(--text)}
.scn-howto li{display:list-item}
.scn-howto li::before{content:none}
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
    // review: { state, low: Set — сомнительные клетки, overrides: Map — правки человека,
    //          nearest / alternative — цвета клеток «как на снимке» и что предложить вместо }
    let review = null;
    let reviewErrors = [];
    let shownErr = null;
    let reviewNet = null;
    let reviewEls = null;
    let errorsOpen = false; // список замечаний развёрнут (когда он свёрнут под главной подсказкой)
    let pairCache = { state: null, swap: false, fix: null };
    let lastRect = null; // где стояла рамка на прошлом фото (доли снимка) — для похожих снимков

    // Черновик (память сессии + localStorage, живёт час): случайно ушли со съёмки или Telegram
    // пересоздал окно — вернёмся к ней.
    const saved = loadScanDraft(ctx.session);
    let restoredCount = 0;
    if (saved) {
      samples = saved.samples.slice();
      thumbs = saved.thumbs.slice();
      sources = saved.sources.slice();
      lastRect = saved.rect;
      restoredCount = samples.filter(Boolean).length;
      if (saved.review) {
        review = {
          state: saved.review.state,
          low: new Set(saved.review.low),
          overrides: new Map(saved.review.overrides),
          nearest: Array.isArray(saved.review.nearest) ? saved.review.nearest : null,
          alternative: Array.isArray(saved.review.alternative) ? saved.review.alternative : null,
        };
      }
      if (restoredCount < 6) step = Math.max(0, samples.findIndex((s) => !s));
    }
    function saveDraft() {
      guardClosing();
      if (!samples.some(Boolean)) { clearScanDraft(ctx.session); return; }
      saveScanDraft(ctx.session, {
        at: Date.now(), samples, thumbs, sources, rect: lastRect,
        review: review ? {
          state: review.state, low: [...review.low], overrides: [...review.overrides],
          nearest: review.nearest, alternative: review.alternative,
        } : null,
      });
    }
    // Пока есть снятые грани, закрыть приложение можно только с подтверждением (Telegram).
    function guardClosing() {
      setClosingConfirmation(!disposed && samples.some(Boolean));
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
        delete ctx.session.cameraTrouble; // камера заработала — «Мой кубик» снова предложит её первой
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
        photo = { img, rect: { x: (img.width - size) / 2, y: (img.height - size) / 2, size }, scale: 1, els: null, fresh: true };
        // Снимки обычно делают с одного места: рамка встаёт туда же, где была на прошлом фото.
        if (lastRect) photo.rect = clampRect({ x: lastRect.x * img.width, y: lastRect.y * img.height, size: lastRect.size * m });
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

    /** Видимая высота окна Mini App (в Telegram — устойчивая высота области просмотра). */
    function viewportH() {
      let v = NaN;
      try { v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tg-viewport-stable-height')); } catch { /* ignore */ }
      return Math.min(window.innerHeight, Number.isFinite(v) && v > 0 ? v : Infinity);
    }
    const topbarH = () => {
      const t = document.querySelector('.topbar');
      return t ? t.getBoundingClientRect().height : 0;
    };

    function layoutPhoto() {
      if (!photo || !photo.els) return;
      const { wrap, box, tip, sizeRow, btns } = photo.els;
      const { width: w, height: hh } = photo.img;
      const availW = Math.max(120, wrap.clientWidth - 32);
      // Снимок, подсказка, ползунок и «Готово» — на одном экране: высота снимка — что осталось.
      const others = tip.offsetHeight + sizeRow.offsetHeight + btns.offsetHeight + 3 * 12 + 32 + 16;
      const availH = Math.max(150, Math.min(560, viewportH() - topbarH() - others));
      const scale = Math.min(availW / w, availH / hh);
      photo.scale = scale;
      box.style.width = `${Math.round(w * scale)}px`;
      box.style.height = `${Math.round(hh * scale)}px`;
      positionCrop();
    }

    /** Шаг «совместите рамку» только открылся: прокрутить к нему (подсказка — уже над снимком). */
    function revealAlign() {
      const top = tipTop();
      if (top === null) return;
      window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    }
    function tipTop() {
      if (!photo || !photo.els) return null;
      return photo.els.tip.getBoundingClientRect().top + window.scrollY - topbarH() - 8;
    }

    // ── Камера: рамка, кнопка «Снять» и строка состояния — на одном экране ──
    let fitRaf = 0;
    function fitCamera() {
      if (fitRaf) cancelAnimationFrame(fitRaf);
      fitRaf = requestAnimationFrame(() => {
        fitRaf = 0;
        fitCameraNow();
      });
    }
    function fitCameraNow() {
      if (!alive() || viewer.hidden || root.firstChild !== captureRoot) {
        captureRoot.classList.remove('scn-compact');
        return;
      }
      // Сколько места остаётся под видео: от его верха (в документе) до низа окна, без кнопок и
      // строки состояния под ним. Размер видео на эти величины не влияет.
      const room = () => {
        const v = viewer.getBoundingClientRect();
        const lastEl = status.hidden ? controls : status;
        const below = lastEl.getBoundingClientRect().bottom - v.bottom;
        return viewportH() - (v.top + window.scrollY) - below - 8;
      };
      captureRoot.classList.remove('scn-compact');
      let avail = room();
      if (avail < 280) {
        captureRoot.classList.add('scn-compact');
        avail = room();
      }
      const maxW = Math.min(380, captureRoot.clientWidth || 380);
      viewer.style.width = `${Math.round(Math.max(150, Math.min(maxW, avail)))}px`;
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
      const done = h('button', {
        class: 'btn btn-primary btn-lg', type: 'button', 'data-act': 'photo-done',
        onclick: () => {
          if (!photo || !photo.img) return;
          shotAt = performance.now();
          const { width: w, height: hh } = photo.img;
          const r = photo.rect;
          lastRect = { x: r.x / w, y: r.y / hh, size: r.size / Math.min(w, hh) };
          const s9 = sampleFace(photo.img, photo.rect);
          storeFace(s9, 'photo');
        },
      }, icon('check'), 'Готово');
      const st = FACE_STEPS[step];
      const tip = h('div', { class: 'scn-align-tip' },
        h('span', {}, 'Перетащите рамку на грань — по наклейке в каждой клетке. Уголок рамки меняет размер.'),
        h('div', { class: 'ic-hold-row' }, h('span', {}, 'Вверху снимка —'), colorChip(st.top, `${COLOR_INFO[st.top].m} центр`)));
      const sizeRow = h('label', { class: 'scn-size' }, h('span', {}, 'Размер рамки'), range);
      const btns = h('div', { class: 'scn-btns scn-stick' }, fileButton('Другое фото', 'btn btn-secondary', 'refresh'), done);
      photo.els = { wrap, box, crop, range, dots, tip, sizeRow, btns };
      return [tip, wrap, sizeRow, btns];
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
        // Кнопку называем её словами («Переснять» под камерой), а не «Назад»: так называется и
        // кнопка Telegram, которая уводит с экрана.
        const how = !nearby ? 'переснимите её'
          : mode === 'photo' ? `нажмите «Переснять грань ${done + 1}»` : 'нажмите «Переснять» под камерой и снимите её заново';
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
      // Переснимаем другую грань, чем собирались: правки человека сбросятся только на ней.
      if (retake) retakeFace = FACE_STEPS[k].face;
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
      clearScanDraft(ctx.session);
      guardClosing();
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
        // Выбор способа («Мой кубик») запомнит: камера здесь не работает — первым предложит фото.
        if (hard) ctx.session.cameraTrouble = code;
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
          code === 'denied' ? h('div', { class: 'callout tip', 'data-role': 'camera-howto' },
            h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '🔧'),
            h('div', {},
              h('span', {}, 'Где разрешить камеру:'),
              h('ol', { class: 'scn-howto' },
                h('li', {}, 'iPhone: Настройки → Telegram → Камера.'),
                h('li', {}, 'Android: Настройки → Приложения → Telegram → Разрешения → Камера.'),
                h('li', {}, 'Вернитесь сюда и нажмите «Попробовать снова».')))) : null,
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
          h('div', { class: 'ic-hold-row scn-pick-top' }, h('span', {}, 'Вверху снимка —'),
            colorChip(FACE_STEPS[step].top, `${COLOR_INFO[FACE_STEPS[step].top].m} центр`)),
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
      }, h('span', { class: 'scn-side-ico' }, icon('undo')), h('span', { 'aria-hidden': 'true' }, 'Переснять'));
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
      if (phase === 'align') {
        layoutPhoto();
        if (photo && photo.fresh) {
          photo.fresh = false;
          revealAlign();
        }
      }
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
      if (camPhase) {
        // Камера включается: подсказка грани, видео и кнопка — с верха экрана.
        if (phase === 'starting' && window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'auto' });
        fitCamera();
      } else {
        captureRoot.classList.remove('scn-compact');
      }
    }

    // ── Распознавание ──
    /**
     * Распознать все 54 клетки по снимкам; keep — правки человека (поверх распознанного).
     * → { state, low, overrides, nearest, alternative } (бросает, если распознать не вышло).
     */
    function classifyAll(keep) {
      const s54 = new Array(54);
      FACE_STEPS.forEach((st, k) => {
        const base = faceBase(st.face);
        for (let j = 0; j < 9; j++) s54[base + j] = samples[k][j];
      });
      const res = classifyStickers(s54);
      let state = res.state;
      for (const [i, c] of keep) state = setSticker(state, i, c);
      const low = new Set();
      res.confidence.forEach((c, i) => { if (c < LOW_CONFIDENCE && !keep.has(i)) low.add(i); });
      // Клетка выглядит на снимке другим цветом, чем вышло в итоге («по 9 каждого цвета»
      // или детали поменяли её цвет) — её тоже стоит сверить с кубиком.
      res.nearest.forEach((c, i) => { if (i % 9 !== 4 && c !== res.state[i] && !keep.has(i)) low.add(i); });
      return { state, low, overrides: keep, nearest: res.nearest, alternative: res.alternative };
    }

    function recognize() {
      stopCamera();
      phase = 'recognizing';
      renderCapture();
      later(() => {
        const keep = review ? new Map(review.overrides) : new Map();
        if (retakeFace) for (const i of [...keep.keys()]) if (faceOf(i) === retakeFace) keep.delete(i);
        let next;
        try {
          next = classifyAll(keep);
        } catch {
          haptic.error();
          camError = new CameraError('failed', 'Не получилось распознать цвета. Переснимите грани при ровном свете или введите кубик вручную.');
          phase = 'cam-error';
          renderCapture();
          return;
        }
        retakeFace = null;
        review = next;
        shownErr = null;
        errorsOpen = false;
        saveDraft();
        showReview();
      }, 60);
    }

    /**
     * Грани сняты повёрнутыми, зеркально или не по порядку: переставить снимки (и правки
     * человека) так, как их надо было снять. moves — [{face, from, perm}]: клетка q грани face
     * берётся из клетки perm[q] грани from. Потом распознать заново — сомнения, которые
     * появились из-за неверно снятой грани, уходят. expected — кубик, который должен выйти.
     */
    function applyFaceMoves(moves, expected) {
      const old = { samples: samples.slice(), thumbs: thumbs.slice(), sources: sources.slice(), overrides: new Map(review.overrides) };
      const keep = new Map(old.overrides);
      for (const m of moves) for (const i of faceIndices(m.face)) keep.delete(i);
      for (const m of moves) {
        const to = STEP_OF_FACE[m.face];
        const from = STEP_OF_FACE[m.from];
        samples[to] = m.perm.map((q) => old.samples[from][q]);
        thumbs[to] = old.thumbs[from] ? m.perm.map((q) => old.thumbs[from][q]) : null;
        sources[to] = old.sources[from];
        const base = faceBase(m.face);
        const src = faceBase(m.from);
        m.perm.forEach((q, j) => { if (old.overrides.has(src + q)) keep.set(base + j, old.overrides.get(src + q)); });
      }
      let next = null;
      try { next = classifyAll(keep); } catch { next = null; }
      if (next && next.state !== expected) {
        // Распознавание с новыми снимками вышло чуть иначе: оставим исправленный кубик, а клетки,
        // где они расходятся, отметим — пусть человек сверит.
        for (let i = 0; i < 54; i++) {
          if (next.state[i] === expected[i] || keep.has(i)) continue;
          next.overrides.set(i, expected[i]);
          next.low.add(i);
        }
        next.state = expected;
      }
      if (next) {
        review = next;
      } else {
        applyReviewState(expected);
        return;
      }
      shownErr = null;
      errorsOpen = false;
      saveDraft();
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
      errorsOpen = false;
      saveDraft();
    }

    /** Центры, которые распознались не так, как грани снимали по подсказке. */
    function oddCentres() {
      return FACE_STEPS.map((st, k) => ({ k, got: review.state[CENTERS[st.face]], want: st.front }))
        .filter((x) => x.got !== x.want);
    }

    /**
     * Центры распознались не так, как снимали по подсказке. Если кубик при этом верный и
     * перепутаны ровно два цвета (обычно красный и оранжевый) — поменять их одним касанием;
     * если кубик не сходится — скорее всего, грани сняты не по порядку: переснять их.
     */
    function centresHint(ok, odd) {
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
          : 'Возможно, грани сняты не по порядку или не той стороной. Переснимите их по подсказке — замечания ниже, скорее всего, из-за этого.';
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

    /** Две грани сняты не так (повёрнуты, зеркально, не по порядку) — ответ запоминаем. */
    function pairFixFor(state, swap) {
      if (pairCache.state !== state || pairCache.swap !== swap) {
        let fix = null;
        try { fix = suggestFacePairFix(state, { swap }); } catch { fix = null; }
        pairCache = { state, swap, fix };
      }
      return pairCache.fix;
    }

    function pairFixCard(fix) {
      const ks = fix.faces.map((f) => STEP_OF_FACE[f]).sort((x, y) => x - y);
      const [n1, n2] = ks.map((k) => k + 1);
      const names = `${n1} («${FACE_STEPS[ks[0]].place}») и ${n2} («${FACE_STEPS[ks[1]].place}»)`;
      const rotateOnly = fix.kinds.every((x) => x === 'rotate' || x === 'same');
      let text;
      let label;
      if (fix.swap) {
        text = `Похоже, грани ${names} сняты не в том порядке. Цвета распознаны верно — грани в рамке.`;
        label = `Поменять грани ${n1} и ${n2} местами`;
      } else {
        text = rotateOnly
          ? `Похоже, грани ${names} сняты повёрнутыми. Цвета распознаны верно — грани в рамке.`
          : `Похоже, грани ${names} сняты повёрнутыми или зеркально. Цвета распознаны верно — грани в рамке.`;
        label = rotateOnly ? `Повернуть грани ${n1} и ${n2}` : `Исправить грани ${n1} и ${n2}`;
        // Как держать кубик при съёмке: вверху кадра — сторона из подсказки.
        const k0 = ks[0];
        if (sources[k0] === 'photo') text += ' На фото вверху должна быть сторона из подсказки «Вверху снимка».';
        else text += ' Снимая, держите вверху сторону из подсказки «Сверху».';
      }
      const checked = review.state;
      return h('div', { class: 'callout warn scn-pairfix', 'data-role': 'pair-fix' },
        h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '🧭'),
        h('div', {},
          h('span', {}, text),
          h('div', { class: 'scn-centres-actions' },
            h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': fix.swap ? 'pair-swap' : 'pair',
              onclick: () => {
                if (review.state !== checked) return;
                applyFaceMoves(fix.moves, fix.state);
                haptic.success();
                toast(fix.swap ? 'Грани поменялись местами.' : 'Грани исправлены.');
                updateReview();
              },
            }, icon(fix.swap ? 'refresh' : 'rotate', 18), label),
            ks.map((k) => h('button', {
              class: 'btn btn-secondary btn-sm', type: 'button', 'data-act': 'retake-face', 'data-step': String(k),
              onclick: () => { haptic.light(); startRetake(k); },
            }, icon('camera', 18), `Переснять грань ${k + 1}`)))));
    }

    /** Одна грань снята повёрнутой или зеркально: исправить снимок и распознать заново. */
    function applyFaceFix(fix) {
      applyFaceMoves([{ face: fix.face, from: fix.face, perm: fix.perm }], fix.state);
    }

    let errSetNow = new Set(); // какие клетки сейчас отмечены как ошибки (для листа грани)

    function updateReview(first = false) {
      if (!review || !reviewEls) return;
      const res = validateState(review.state);
      reviewErrors = res.ok ? [] : withStickerFix(res.errors, review.state);
      const all = new Set(reviewErrors.flatMap((e) => errorCells(e)));
      // Кубик не сходится, а на снимке клетки выглядят иначе, чем в итоге: если вернуть
      // увиденный цвет (и поправить ещё одну клетку) достаточно — предложим одним касанием.
      const recFix = res.ok ? null : suggestRecognitionFix(review.state, review.nearest, review.overrides);
      const odd = oddCentres();
      // Есть простое исправление одной клетки или одной грани — пары граней не ищем.
      const simple = recFix || reviewErrors.some((e) => e.stickerFix || suggestFaceFix(review.state, e));
      const pairFix = res.ok || simple ? null : pairFixFor(review.state, odd.length > 0);
      // Если понятно, в чём дело (две клетки, две грани, порядок граней), остальные замечания —
      // следствие: на развёртке их не обводим и список сворачиваем, пока человек не попросит.
      const collapse = !res.ok && Boolean(recFix || pairFix || odd.length);
      const errSet = shownErr || (collapse && !errorsOpen ? new Set() : all);
      errSetNow = errSet;
      let focus;
      if (recFix) focus = recFix.cells.map((c) => c.i);
      else if (pairFix) focus = pairFix.faces.flatMap((f) => faceIndices(f));
      else focus = [...review.low, ...(!res.ok ? odd.map((x) => CENTERS[FACE_STEPS[x.k].face]) : [])];
      reviewNet.setState(review.state);
      reviewNet.setHighlight(focus, 'focus');
      reviewNet.setHighlight([...errSet], 'error');
      const { statusBox, centresBox, faceChips, errBox, footNote, btnGo, legend, legendFocus, legendErr } = reviewEls;
      const low = review.low.size;
      // Легенда — только для того, что сейчас отмечено на развёртке.
      legendFocus.hidden = !focus.length;
      legendErr.hidden = !errSet.size;
      legend.hidden = legendFocus.hidden && !errSet.size;
      let callout;
      if (res.ok && low) {
        callout = h('div', { class: 'callout warn' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '👀'),
          h('span', {}, `Проверьте отмеченные клетки (${low}): в них распознавание сомневается. `
            + 'Нажмите на клетку, если цвет не тот.'));
      } else if (res.ok) {
        callout = h('div', { class: 'callout tip' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '✓'),
          h('span', {}, 'Всё сходится! Сверьте развёртку с кубиком и нажмите «Всё верно».'));
      } else if (recFix) {
        const n = recFix.cells.length;
        const checked = review.state;
        const [a, b] = recFix.cells;
        callout = h('div', { class: 'callout warn scn-recfix', 'data-role': 'recognition-fix' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '🔎'),
          h('div', {},
            h('span', {}, n === 1
              ? `Похоже, одна клетка распознана неверно: на снимке она ${COLOR_INFO[a.to].f}, а не ${COLOR_INFO[a.from].f}. Она в рамке — сверьте с кубиком.`
              : `Похоже, распознавание перепутало две клетки: одна на самом деле ${COLOR_INFO[a.to].f}, другая — ${COLOR_INFO[b.to].f}. Они в рамке — сверьте с кубиком.`),
            h('div', { class: 'scn-centres-actions' }, h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': 'recognition',
              onclick: () => {
                if (review.state !== checked) return;
                applyReviewState(recFix.state);
                haptic.success();
                toast(n === 1 ? 'Клетка исправлена.' : 'Обе клетки исправлены.');
                updateReview();
              },
            }, icon('check', 18), n === 1 ? 'Исправить клетку' : 'Исправить обе клетки'))));
      } else if (pairFix) {
        callout = pairFixCard(pairFix);
      } else if (odd.length) {
        callout = h('div', { class: 'callout danger' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
          h('span', {}, 'Кубик пока не сходится. Сначала проверьте порядок граней — подсказка ниже.'));
      } else if (reviewErrors.length >= 4 && low >= 4) {
        // «Свет» — только когда распознавание и правда сомневается во многих клетках.
        callout = h('div', { class: 'callout danger' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
          h('span', {}, 'Цвета распознались неточно — ошибок много. Проще переснять грани при ровном свете, '
            + 'без бликов, или поправить клетки в редакторе граней.'));
      } else {
        callout = h('div', { class: 'callout danger' }, h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
          h('span', {}, 'Кубик пока не сходится. Ниже — что поправить. Нажмите на клетку, чтобы сменить цвет.'));
      }
      statusBox.replaceChildren(callout);
      const hint = pairFix && pairFix.swap ? null : centresHint(res.ok, odd);
      centresBox.replaceChildren(...(hint ? [hint] : []));
      const marks = {};
      const focusSet = new Set(focus);
      FACE_STEPS.forEach((st, k) => {
        const idx = faceIndices(st.face);
        if (idx.some((i) => errSet.has(i))) marks[k] = 'warn';
        else if (idx.some((i) => focusSet.has(i))) marks[k] = 'check';
      });
      faceChips.update(review.state, -1, { marks });
      const errorList = () => renderErrors(reviewErrors, {
        title: reviewErrors.length > 1 ? `Нужно поправить (${reviewErrors.length})` : 'Нужно поправить',
        limit: 3,
        onShow: (err) => {
          shownErr = new Set(errorCells(err));
          updateReview();
          root.querySelector('.scn-netbox').scrollIntoView({ block: 'center', behavior: scrollBehavior() });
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
                applyFaceFix(fix);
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
      });
      if (!reviewErrors.length) errBox.replaceChildren();
      else if (collapse && !errorsOpen) {
        const n = reviewErrors.length;
        errBox.replaceChildren(h('button', {
          class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'show-errors', 'aria-expanded': 'false',
          onclick: () => { haptic.light(); errorsOpen = true; updateReview(); },
        }, icon('list', 18), `Все замечания проверки (${n})`));
      } else {
        errBox.replaceChildren(errorList());
      }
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
        onChosen: () => {
          clearScanDraft(ctx.session);
          setClosingConfirmation(false);
        },
      });
    }

    /**
     * Сомнительная клетка: между какими цветами выбирало распознавание — «Это жёлтая или
     * оранжевая? Сверьте с кубиком». Для обычной клетки — null.
     */
    function doubtPrompt(i) {
      if (!review || !review.low.has(i)) return null;
      const cur = review.state[i];
      const seen = review.nearest && review.nearest[i];
      const alt = seen && seen !== cur ? seen : review.alternative && review.alternative[i];
      if (!COLOR_INFO[cur] || !COLOR_INFO[alt] || alt === cur) return null;
      return `Распознавание сомневается: эта клетка ${COLOR_INFO[cur].f} или ${COLOR_INFO[alt].f}? Сверьте с кубиком и выберите цвет ниже.`;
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
        // Те же ошибки, что обведены на развёртке.
        const errs = new Set(faceIndices(face).filter((i) => errSetNow.has(i)).map((i) => i - base));
        grid.render(faceIndices(face).map((i) => review.state[i]), { selected: sel, doubts: doubtsOf(), errors: errs });
        pal.update({ counts: colorCounts(review.state), selected: sel >= 0 ? review.state[base + sel] : undefined });
        prompt.textContent = sel === 4 ? 'Это центр грани. Меняйте его, только если цвет распознан неверно.'
          : sel >= 0 ? doubtPrompt(base + sel) || 'Какого цвета выделенная клетка? Выберите ниже.'
            : 'Нажмите на клетку, которую нужно поправить.';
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
    const onResize = () => {
      if (phase === 'align') layoutPhoto();
      else if (phase === 'live' || phase === 'starting') fitCamera();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', onResize);
    const offSettings = onChange((key) => {
      if (key === 'settings' && reviewNet) reviewNet.setLabels(Boolean(getSettings().labels));
    });

    // ── Старт ──
    guardClosing();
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
      if (fitRaf) cancelAnimationFrame(fitRaf);
      setClosingConfirmation(false);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      offSettings();
      sheets.closeAll();
      destroyReview();
      video.srcObject = null;
    };
  },
};
