// Общие виджеты для экранов: проигрыватель ходов с 3D-кубиком и панель ходов.

import { h, icon } from './ui.js';
import { haptic } from './telegram.js';
import { getSettings } from './storage.js';
import { Cube3D } from '../render/cube3d.js';
import { SOLVED, applyMoves, invertMove, isRotation } from '../cube/model.js';

/** Плавная прокрутка — только если в системе не включено «Уменьшение движения». */
function smoothOrAuto() {
  try {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  } catch {
    return 'smooth';
  }
}

/** Длительность четверти оборота с учётом настройки скорости. */
export function moveDuration() {
  const s = getSettings();
  const speed = Number(s.speed) || 1;
  return Math.round(300 / Math.min(3, Math.max(0.3, speed)));
}

/**
 * Создать 3D-кубик в обёртке .cube-stage с учётом настроек (подписи цветов).
 * touchAction — см. Cube3D ('pan-y' — кубик в прокручиваемом тексте).
 */
export function createCube(parent, {
  state = SOLVED, size = '', interactive = true, onStickerTap, view, touchAction,
} = {}) {
  const stage = h('div', { class: `cube-stage ${size}`.trim() });
  parent.appendChild(stage);
  const s = getSettings();
  const cube = new Cube3D(stage, {
    state, interactive, labels: Boolean(s.labels), speed: moveDuration(), onStickerTap, view, touchAction,
  });
  return { stage, cube };
}

/** Одна «фишка» хода. */
export function moveChip(move, extra = {}) {
  return h('span', { class: `move${isRotation(move) ? ' rotation' : ''}`, ...extra }, move);
}

/**
 * Проигрыватель последовательности ходов: кубик + лента ходов + кнопки.
 *   const p = new CubePlayer(el, { start, moves, onStep, onFinish });
 *   p.load({ start, moves, highlight }); await p.next(); p.play(); p.pause();
 * index — сколько ходов уже сделано (0…moves.length).
 * Опции: start, moves, size, view, touchAction (см. Cube3D), interactive (вращение пальцем),
 * arrows (undefined — по настройке), showStrip, showControls, highlight,
 * chipsInteractive (по умолчанию true): фишки ленты — переход к ходу касанием и Enter/пробелом,
 * с tabindex; false — фишки только показывают ходы (без tabindex и обработчиков).
 * onStep(index, player) — после каждого изменения index и ОДИН РАЗ ещё в конструкторе (index 0,
 * экран может ещё не дорисоваться — проверяйте, что нужные элементы уже есть);
 * onFinish() — когда последний ход сыгран.
 */
export class CubePlayer {
  constructor(container, opts = {}) {
    this.opts = {
      start: SOLVED, moves: [], size: '', showStrip: true, showControls: true, chipsInteractive: true,
      interactive: true, arrows: undefined, onStep: null, onFinish: null, ...opts,
    };
    this.root = h('div', { class: 'player stack-sm' });
    container.appendChild(this.root);
    const { cube, stage } = createCube(this.root, {
      state: this.opts.start, size: this.opts.size, interactive: this.opts.interactive, view: this.opts.view,
      touchAction: this.opts.touchAction,
    });
    this.cube = cube;
    this.stage = stage;
    this.strip = h('div', { class: 'player-strip', role: 'list', 'aria-label': 'Ходы' });
    if (this.opts.showStrip) this.root.appendChild(this.strip);
    this.controls = h('div', { class: 'player-controls' });
    if (this.opts.showControls) this.root.appendChild(this.controls);
    this.playing = false;
    this.busy = false;
    this.destroyed = false;
    this._gen = 0; // растёт при load/goTo: ход, начатый раньше, не должен сдвигать index
    this._buildControls();
    this.load({ start: this.opts.start, moves: this.opts.moves, highlight: this.opts.highlight });
  }

  get state() { return this.cube.state; }
  get moves() { return this.list; }
  get done() { return this.index >= this.list.length; }

  _arrowsOn() {
    return this.opts.arrows === undefined ? getSettings().arrows !== false : this.opts.arrows;
  }

  _buildControls() {
    const btn = (name, label, fn, cls = 'icon-btn filled') => h('button', {
      class: cls, type: 'button', 'aria-label': label, title: label, onclick: () => { haptic.light(); fn(); },
    }, icon(name));
    this.btnRestart = btn('first', 'В начало', () => this.restart());
    this.btnPrev = btn('prev', 'Ход назад', () => this.prev());
    this.btnPlay = btn('play', 'Воспроизвести', () => (this.playing ? this.pause() : this.play()), 'icon-btn primary big');
    this.btnNext = btn('next', 'Следующий ход', () => this.next());
    this.btnEnd = btn('last', 'В конец', () => this.goTo(this.list.length));
    this.controls.replaceChildren(this.btnRestart, this.btnPrev, this.btnPlay, this.btnNext, this.btnEnd);
  }

  /** Загрузить новую последовательность. */
  load({ start = this.opts.start, moves = [], highlight = null } = {}) {
    this.pause();
    this._gen += 1;
    this.busy = false;
    this.start = start;
    this.list = moves.slice();
    this.index = 0;
    this.cube.stop();
    this.cube.setState(start);
    if (highlight && highlight.length) this.cube.highlight(highlight);
    else this.cube.clearHighlight();
    const active = this.opts.chipsInteractive !== false;
    this.strip.replaceChildren(...this.list.map((m, i) => moveChip(m, {
      role: 'listitem', 'aria-label': `Ход ${i + 1}: ${m}`,
      tabindex: active ? '0' : null,
      onclick: active ? () => this.goTo(i + 1) : null,
      onkeydown: active ? (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        e.preventDefault();
        e.stopPropagation(); // пробел на фишке — переход к ходу, а не клавиша экрана
        this.goTo(i + 1);
      } : null,
    })));
    this._sync();
  }

  _sync() {
    const chips = this.strip.children;
    for (let i = 0; i < chips.length; i++) {
      chips[i].classList.toggle('done', i < this.index);
      chips[i].classList.toggle('current', i === this.index);
    }
    const cur = chips[this.index];
    if (cur && this.opts.showStrip) {
      const s = this.strip;
      const left = cur.offsetLeft - s.clientWidth / 2 + cur.clientWidth / 2;
      s.scrollTo({ left, behavior: smoothOrAuto() });
    }
    if (this.btnPrev) {
      this.btnPrev.disabled = this.index === 0;
      this.btnRestart.disabled = this.index === 0;
      this.btnNext.disabled = this.done;
      this.btnEnd.disabled = this.done;
      this.btnPlay.disabled = this.list.length === 0;
      this.btnPlay.replaceChildren(icon(this.playing ? 'pause' : (this.done && this.list.length ? 'replay' : 'play')));
      this.btnPlay.setAttribute('aria-label', this.playing ? 'Пауза' : 'Воспроизвести');
    }
    if (!this.playing && this._arrowsOn() && !this.done) this.cube.showArrow(this.list[this.index]);
    else this.cube.showArrow(null);
    if (this.opts.onStep) this.opts.onStep(this.index, this);
  }

  /** Сделать следующий ход с анимацией. */
  async next() {
    if (this.busy || this.done || this.destroyed) return false;
    this.busy = true;
    this.cube.showArrow(null);
    const gen = this._gen;
    const move = this.list[this.index];
    try {
      await this.cube.play(move, { duration: moveDuration() });
    } finally {
      if (gen === this._gen) this.busy = false;
    }
    if (this.destroyed || gen !== this._gen) return false;
    this.index += 1;
    this._sync();
    if (this.done && this.opts.onFinish) this.opts.onFinish(this);
    return true;
  }

  /** Отменить последний ход (анимация обратного хода). */
  async prev() {
    if (this.busy || this.index === 0 || this.destroyed) return false;
    this.pause();
    this.busy = true;
    this.cube.showArrow(null);
    const gen = this._gen;
    try {
      await this.cube.play(invertMove(this.list[this.index - 1]), { duration: moveDuration() });
    } finally {
      if (gen === this._gen) this.busy = false;
    }
    if (this.destroyed || gen !== this._gen) return false;
    this.index -= 1;
    this._sync();
    return true;
  }

  /** Мгновенно перейти к позиции i (без анимации). */
  goTo(i) {
    this.pause();
    this._gen += 1;
    this.cube.stop();
    this.busy = false;
    this.index = Math.max(0, Math.min(this.list.length, i));
    this.cube.setState(applyMoves(this.start, this.list.slice(0, this.index)));
    this._sync();
    if (this.done && this.list.length && this.opts.onFinish) this.opts.onFinish(this);
  }

  restart() { this.goTo(0); }

  /** Проиграть до конца (или с начала, если уже в конце). */
  async play() {
    if (this.playing || !this.list.length) return;
    if (this.done) this.goTo(0);
    this.playing = true;
    this._sync();
    while (this.playing && !this.done && !this.destroyed) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await this.next();
      if (!ok) break;
      // eslint-disable-next-line no-await-in-loop
      if (this.playing && !this.done) await new Promise((r) => setTimeout(r, 90));
    }
    this.playing = false;
    if (!this.destroyed) this._sync();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this._sync();
  }

  destroy() {
    this.destroyed = true;
    this.playing = false;
    try { this.cube.destroy(); } catch { /* ignore */ }
    this.root.remove();
  }
}

/**
 * Панель кнопок ходов. onMove(move). rotations — добавить x y z.
 * Раскладка: U U' D D' R R' / L L' F F' B B' / x x' y y' z z'.
 */
export function movePad({ onMove, rotations = true, extra = [] }) {
  const rows = [['U', "U'", 'D', "D'", 'R', "R'"], ['L', "L'", 'F', "F'", 'B', "B'"]];
  if (rotations) rows.push(['x', "x'", 'y', "y'", 'z', "z'"]);
  const pad = h('div', { class: 'movepad', role: 'group', 'aria-label': 'Ходы' });
  for (const row of rows) {
    for (const m of row) {
      pad.appendChild(h('button', {
        type: 'button',
        class: isRotation(m) ? 'rot' : '',
        'aria-label': `Ход ${m}`,
        onclick: () => { haptic.light(); onMove(m); },
      }, m));
    }
  }
  for (const node of extra) pad.appendChild(node);
  return pad;
}
