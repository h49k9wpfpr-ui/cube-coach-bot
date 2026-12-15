// Плоская развёртка кубика (крест): для просмотра и ручного ввода цветов.
//
//          [U]
//     [L]  [F]  [R]  [B]
//          [D]
//
//   const net = new CubeNet(container, { state, editable, onTap, labels, highlight, unknownMark });
//   net.setState(s); net.setHighlight([5, 10], 'error'); net.setLabels(true); net.destroy();
//
// Каждая наклейка — кнопка с понятной подписью («Верх, ряд 1, клетка 2: белый»); нажатие
// на любую наклейку вызывает onTap(index) — что делать, решает экран. Символы, которых нет
// в палитре (например «.» или «?»), показываются серыми клетками «не задан» со знаком «?»
// (и без подписей цветов; unknownMark: false — без знака).
// Модуль не трогает DOM при импорте (stickerLabel и NET_LAYOUT доступны в Node).

import { SOLVED, FACES } from '../cube/model.js';
import { COLOR_INFO, FACE_NAMES } from '../cube/colors.js';

/** Где стоит каждая грань в кресте: [столбец, ряд] сетки 4 × 3 (с 1). */
export const NET_LAYOUT = { U: [2, 1], L: [1, 2], F: [2, 2], R: [3, 2], B: [4, 2], D: [2, 3] };

const UNKNOWN_COLOR = '#c9ccd1';
const DARK_LABEL = new Set(['r', 'g', 'b']);

/** «Верх», «Правая сторона», … */
export function faceTitle(face) {
  const n = FACE_NAMES[face] || face;
  return n.charAt(0).toUpperCase() + n.slice(1);
}

/** Подпись наклейки для экранного диктора: «Верх, ряд 1, клетка 2: белый». */
export function stickerLabel(i, color) {
  const face = FACES[Math.floor(i / 9)];
  const k = i % 9;
  const info = COLOR_INFO[color];
  const name = info ? info.m : 'цвет не задан';
  return `${faceTitle(face)}, ряд ${Math.floor(k / 3) + 1}, клетка ${(k % 3) + 1}: ${name}${k === 4 ? ', центр' : ''}`;
}

const CSS = `
.net{position:relative;width:100%;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
.net-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--net-face-gap,5px)}
.net-face{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--net-gap,3px);padding:var(--net-gap,3px);
  background:var(--net-body,var(--c3d-body,#15171a));border-radius:var(--net-face-radius,9px);align-self:start}
.net-sticker{position:relative;display:block;width:100%;aspect-ratio:1/1;margin:0;padding:0;border:0;
  border-radius:var(--net-radius,20%);background-color:${UNKNOWN_COLOR};color:#15171a;font:inherit;cursor:default;
  -webkit-appearance:none;appearance:none;outline:none;
  background-image:radial-gradient(farthest-corner at 50% 50%,rgba(255,255,255,.12),rgba(255,255,255,0) 55%,rgba(0,0,0,.10));
  box-shadow:inset 0 0 0 1px rgba(255,255,255,.14);
  transition:transform .12s ease,box-shadow .15s ease}
@supports not (aspect-ratio:1/1){.net-sticker{height:0;padding-bottom:100%}}
.net-unknown{background-image:repeating-linear-gradient(135deg,rgba(0,0,0,.08) 0 4px,rgba(0,0,0,0) 4px 8px);
  box-shadow:inset 0 0 0 1.5px rgba(0,0,0,.22)}
.net-tap .net-sticker{cursor:pointer}
.net-editable .net-sticker:active{transform:scale(.9)}
.net-sticker:focus-visible{box-shadow:0 0 0 2px var(--net-body,#15171a),0 0 0 4px var(--net-accent,var(--accent,#2f7cf6));z-index:2}
.net-label{display:none;position:absolute;left:0;top:0;right:0;bottom:0;align-items:center;justify-content:center;
  font:800 var(--net-font,12px)/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;pointer-events:none}
.net-dark .net-label{color:#fff}
.net-labels .net-label,.net-qmark .net-unknown .net-label{display:flex}
.net-center::before{content:"";position:absolute;left:50%;top:50%;width:22%;height:22%;margin:-11% 0 0 -11%;
  border-radius:50%;background:rgba(0,0,0,.28);box-shadow:0 0 0 1.5px rgba(255,255,255,.35);pointer-events:none}
.net-labels .net-center::before{left:auto;top:7%;right:7%;margin:0;width:16%;height:16%}
.net-focus{box-shadow:0 0 0 2px var(--net-body,#15171a),0 0 0 4.5px var(--net-accent,var(--accent,#2f7cf6));z-index:1}
.net-error{z-index:1}
.net-error::after{content:"";position:absolute;left:-1.5px;top:-1.5px;right:-1.5px;bottom:-1.5px;border-radius:inherit;pointer-events:none;
  box-shadow:0 0 0 1.5px #fff,0 0 0 4px var(--net-error,#ff3b30),0 0 10px 3px rgba(255,59,48,.5);
  animation:net-pulse .9s ease-in-out infinite alternate}
/* Клетка и «в рамке», и с ошибкой: рамка акцента снаружи, красное кольцо — внутри (видно оба). */
.net-focus.net-error::after{left:0;top:0;right:0;bottom:0;box-shadow:inset 0 0 0 1.5px #fff,inset 0 0 0 3.5px var(--net-error,#ff3b30)}
@keyframes net-pulse{from{opacity:.6}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.net-error::after{animation:none}.net-sticker{transition:none}}
`;

function injectStyle(doc) {
  if (doc.getElementById('net-style')) return;
  const st = doc.createElement('style');
  st.id = 'net-style';
  st.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(st);
}

function checkState(s) {
  if (typeof s !== 'string' || s.length !== 54) throw new Error('Состояние кубика — строка из 54 символов');
  return s;
}

function toList(indices) {
  return Array.from(indices || [], Number).filter((i) => Number.isInteger(i) && i >= 0 && i < 54);
}

export class CubeNet {
  constructor(container, opts = {}) {
    if (!container) throw new Error('CubeNet: нужен контейнер');
    const {
      state = SOLVED, editable = false, onTap = null, labels = false, highlight = [], unknownMark = true,
    } = opts;
    this.container = container;
    this.doc = container.ownerDocument || document;
    this.win = this.doc.defaultView || window;
    this._state = checkState(state);
    this._onTap = typeof onTap === 'function' ? onTap : null;
    this._editable = Boolean(editable);
    this._hl = { error: new Set(), focus: new Set() };
    this._destroyed = false;
    injectStyle(this.doc);
    this._build();
    this._root.classList.toggle('net-qmark', unknownMark !== false);
    this.setLabels(labels);
    this._paint();
    if (Array.isArray(highlight)) this.setHighlight(highlight, 'error');
    else if (highlight && typeof highlight === 'object') {
      this.setHighlight(highlight.error || [], 'error');
      this.setHighlight(highlight.focus || [], 'focus');
    }
    this._observe();
  }

  get state() {
    return this._state;
  }

  setState(s) {
    this._state = checkState(s);
    this._paint();
  }

  /** Подсветка наклеек: kind 'error' — пульсирующая красная рамка, 'focus' — рамка цвета акцента. */
  setHighlight(indices, kind = 'error') {
    const k = kind === 'focus' ? 'focus' : 'error';
    this._hl[k] = new Set(toList(indices));
    const cls = k === 'focus' ? 'net-focus' : 'net-error';
    for (let i = 0; i < 54; i++) this._buttons[i].classList.toggle(cls, this._hl[k].has(i));
  }

  clearHighlight() {
    this.setHighlight([], 'error');
    this.setHighlight([], 'focus');
  }

  setLabels(on) {
    this._labels = Boolean(on);
    this._root.classList.toggle('net-labels', this._labels);
  }

  setEditable(on) {
    this._editable = Boolean(on);
    this._root.classList.toggle('net-editable', this._editable);
    this._syncTabIndex();
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this._ro) this._ro.disconnect();
    if (this._onWinResize) this.win.removeEventListener('resize', this._onWinResize);
    this._root.remove();
  }

  _build() {
    const d = this.doc;
    const root = d.createElement('div');
    root.className = 'net';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Развёртка кубика');
    root.classList.toggle('net-editable', this._editable);
    root.classList.toggle('net-tap', Boolean(this._onTap));
    const grid = d.createElement('div');
    grid.className = 'net-grid';
    root.appendChild(grid);
    this._buttons = new Array(54);
    this._labelEls = new Array(54);
    // Порядок в DOM — как читается крест (верх, затем ряд Л-П-П-З, затем низ):
    // так же идут Tab и экранный диктор. Номера наклеек — по модели.
    for (const face of ['U', 'L', 'F', 'R', 'B', 'D']) {
      const f = FACES.indexOf(face);
      const fe = d.createElement('div');
      fe.className = `net-face net-face-${face}`;
      fe.setAttribute('role', 'group');
      fe.setAttribute('aria-label', faceTitle(face));
      fe.style.gridColumn = String(NET_LAYOUT[face][0]);
      fe.style.gridRow = String(NET_LAYOUT[face][1]);
      for (let k = 0; k < 9; k++) {
        const i = f * 9 + k;
        const b = d.createElement('button');
        b.type = 'button';
        b.className = k === 4 ? 'net-sticker net-center' : 'net-sticker';
        b.dataset.i = String(i);
        const lb = d.createElement('span');
        lb.className = 'net-label';
        lb.setAttribute('aria-hidden', 'true');
        b.appendChild(lb);
        fe.appendChild(b);
        this._buttons[i] = b;
        this._labelEls[i] = lb;
      }
      grid.appendChild(fe);
    }
    grid.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.net-sticker') : null;
      if (!b || !this._onTap || this._destroyed) return;
      this._onTap(Number(b.dataset.i));
    });
    this._root = root;
    this._syncTabIndex();
    this.container.appendChild(root);
  }

  _syncTabIndex() {
    // Только просмотр без обработчика — наклейки не попадают в обход клавишей Tab.
    const focusable = this._editable || Boolean(this._onTap);
    for (const b of this._buttons) {
      if (focusable) b.removeAttribute('tabindex');
      else b.tabIndex = -1;
    }
  }

  _paint() {
    const s = this._state;
    for (let i = 0; i < 54; i++) {
      const c = s[i];
      const b = this._buttons[i];
      if (b.dataset.c === c) continue;
      const info = COLOR_INFO[c];
      b.dataset.c = c;
      b.style.backgroundColor = info ? info.hex : UNKNOWN_COLOR;
      b.classList.toggle('net-dark', Boolean(info) && DARK_LABEL.has(c));
      b.classList.toggle('net-unknown', !info);
      b.setAttribute('aria-label', stickerLabel(i, c));
      this._labelEls[i].textContent = info ? info.label : '?';
    }
  }

  _observe() {
    const measure = () => {
      if (this._destroyed) return;
      const w = this._root.getBoundingClientRect().width;
      if (w > 0) this._root.style.setProperty('--net-font', `${Math.max(9, Math.round((w / 12) * 0.46))}px`);
    };
    measure();
    if (typeof this.win.ResizeObserver === 'function') {
      this._ro = new this.win.ResizeObserver(measure);
      this._ro.observe(this._root);
    } else {
      this._onWinResize = measure;
      this.win.addEventListener('resize', measure);
    }
  }
}

export default CubeNet;
