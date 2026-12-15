// Общее для экранов тренировки (/practice/:stage, /play, /timer): стили, «водитель» кубика
// с очередью ходов, лист с расшифровкой нотации, клавиши ходов на компьютере.

import { h, sheet, plural, hasOpenSheet } from '../core/ui.js';
import { applyMove } from '../cube/model.js';
import { NOTATION } from '../content/lessons.js';
import { moveChip } from '../core/widgets.js';

export function reducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function movesWord(n) {
  return `${n} ${plural(n, 'ход', 'хода', 'ходов')}`;
}

/** Прокрутить к элементу, уважая «меньше движения». */
export function reveal(el, block = 'nearest') {
  if (!el || !el.isConnected) return;
  try {
    el.scrollIntoView({ block, behavior: reducedMotion() ? 'auto' : 'smooth' });
  } catch { /* старые браузеры */ }
}

/**
 * Состояние кубика ведётся здесь (логически), а 3D-кубик лишь догоняет его анимацией:
 * каждый ход сразу меняет state и встаёт в очередь Cube3D. Поэтому частые нажатия
 * не рассинхронизируют картинку и модель. setState() мгновенно всё сбрасывает.
 */
export class CubeDriver {
  constructor(cube, state) {
    this.cube = cube;
    this.state = state;
    this.pending = 0;
    this.gen = 0;
  }

  get idle() {
    return this.pending === 0;
  }

  /** Сделать ход; промис → true, когда анимация этого хода закончилась (false — сброшен). */
  move(m, duration) {
    this.state = applyMove(this.state, m);
    this.pending += 1;
    const gen = this.gen;
    const opts = duration === undefined ? {} : { duration };
    return this.cube.play(m, opts).then(
      () => {
        if (gen !== this.gen) return false;
        this.pending -= 1;
        return true;
      },
      () => {
        if (gen === this.gen) this.pending -= 1;
        return false;
      },
    );
  }

  /** Мгновенно поставить состояние (анимации и очередь отменяются). */
  setState(s) {
    this.gen += 1;
    this.pending = 0;
    this.state = s;
    this.cube.setState(s);
  }
}

/**
 * Переход на другой экран один раз: двойное касание кнопки не должно открыть экран дважды
 * (иначе «Назад» пришлось бы нажимать два раза). → go(path, opts)
 */
export function navOnce(ctx) {
  let leaving = false;
  return (path, opts) => {
    if (leaving || (ctx.isActive && !ctx.isActive())) return;
    leaving = true;
    ctx.navigate(path, opts);
  };
}

/** Ход по клавише (на компьютере): U D R L F B X Y Z, Shift — обратный ход. */
export function keyToMove(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const m = /^Key([UDRLFBXYZ])$/.exec(e.code || '');
  if (!m) return null;
  let base = m[1];
  if ('XYZ'.includes(base)) base = base.toLowerCase();
  return e.shiftKey ? base + "'" : base;
}

/** Набирает ли человек текст или открыт ли лист — тогда клавиши-ходы не перехватываем. */
export function keysBusy(e) {
  const t = e.target;
  if (t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName)
    || (t.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|range)$/i.test(t.type || '')))) return true;
  return hasOpenSheet();
}

const PAD_MOVES = ['U', "U'", 'D', "D'", 'R', "R'", 'L', "L'", 'F', "F'", 'B', "B'", 'x', "x'", 'y', "y'", 'z', "z'"];

/**
 * Листы, открытые экраном: closeAll() закрывает их (переход на другой экран и так закрывает
 * все листы — closeAllSheets в оболочке; «Назад» и Escape закрывают верхний лист сами).
 */
export function sheetRegistry() {
  const open = new Set();
  return {
    open(content, opts = {}) {
      let ref = null;
      ref = sheet(content, {
        ...opts,
        onClose: () => {
          open.delete(ref);
          if (opts.onClose) opts.onClose();
        },
      });
      open.add(ref);
      return ref;
    },
    closeAll() {
      for (const ref of [...open]) ref.close();
      open.clear();
    },
  };
}

/** Содержимое листа «Как читать ходы». */
export function notationContent(close) {
  const byMove = new Map(NOTATION.map((n) => [n.move, n]));
  return h('div', { class: 'stack trn-notation' },
    h('div', { class: 'h2' }, 'Как читать ходы'),
    h('p', { class: 'muted small' },
      'Буква — какую сторону крутить. Без значка — по часовой стрелке, если смотреть прямо на эту сторону; со штрихом (\') — против. x, y, z — поворот всего кубика в руках.'),
    h('p', { class: 'muted small' }, 'На компьютере: клавиши U D R L F B X Y Z, с Shift — обратный ход.'),
    h('div', { class: 'list' }, PAD_MOVES.filter((m) => byMove.has(m)).map((m) => {
      const n = byMove.get(m);
      return h('div', { class: 'list-item' },
        h('span', { class: 'trn-notation-move' }, moveChip(m)),
        h('span', { class: 'list-text' },
          h('span', { class: 'list-title' }, n.title),
          h('div', { class: 'list-sub' }, n.text)));
    })),
    h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: close }, 'Понятно'));
}

const CSS = `
/* ---------- общее для тренировки ---------- */
.trn-screen{display:flex;flex-direction:column;gap:12px}
.trn-cube.cube-stage{max-width:min(320px,40vh)}
.trn-cube-tip{margin:-6px 0 0;text-align:center;font-size:13px;color:var(--hint)}
.trn-bar{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.trn-count{position:absolute;left:0;top:0;z-index:1;pointer-events:none;display:inline-flex;align-items:center;gap:2px;
  min-height:30px;padding:0 10px;border-radius:999px;background:var(--section);color:var(--text);box-shadow:var(--shadow);
  font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
.trn-count .muted{font-weight:600}
.trn-empty .h2{color:var(--text)}
.trn-btn{min-height:44px;padding:0 12px;font-size:15px;border-radius:12px;min-width:0}
.trn-btn svg{width:18px;height:18px}
.trn-pad[aria-disabled="true"]{pointer-events:none}
.trn-actions{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.trn-actions .btn{min-width:0;padding:0 10px;white-space:normal;line-height:1.2;text-align:center}
.trn-chips{display:flex;flex-wrap:wrap;gap:6px}
.trn-chips .move{min-width:44px;height:40px}
.trn-notation-move{flex:0 0 52px;display:flex;justify-content:center}
.trn-notation .list-item{align-items:flex-start}
.trn-notation .list-item + .list-item::before{left:72px}
/* Две кнопки в ряд: на телефоне без значков, чтобы подпись помещалась в одну строку. */
@media (max-width:429px){
  .trn-actions .btn svg{display:none}
}
@media (max-width:360px){
  .trn-pad.movepad{gap:5px;margin:0 -6px}
  .trn-btn{padding:0 10px;font-size:14px}
  .trn-bar .btn svg{display:none}
  .trn-actions .btn{font-size:15px;padding:0 6px}
}

/* ---------- тренировка этапа ---------- */
.prc-goal{display:flex;flex-direction:column;gap:6px}
.prc-goal-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.prc-goal-name{margin:2px 0 0;font-size:19px;font-weight:800;line-height:1.25;letter-spacing:-.01em}
.prc-goal-text{margin:0;font-size:16px;font-weight:600;line-height:1.35}
/* Полоска «следующий ход» над панелью, пока открыты ходы подсказки. */
.prc-next{display:flex;align-items:center;gap:8px;min-height:52px;padding:6px 10px;border-radius:14px;
  background:var(--section);box-shadow:var(--shadow);min-width:0}
.prc-next .move{flex:0 0 auto}
.prc-next .prc-next-cur{min-width:54px;height:40px;font-size:20px;transform:none}
.prc-next-rest{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;overflow:hidden;color:var(--hint)}
.prc-next-rest .move{min-width:34px;height:30px;padding:0 6px;font-size:14px}
.prc-next-arrow,.prc-next-more{font-size:15px;font-weight:700;color:var(--hint)}
.prc-next-info{margin-left:auto;display:flex;flex-direction:column;align-items:flex-end;flex:0 1 auto;min-width:0;
  text-align:right;font-size:13px;line-height:1.25;color:var(--hint)}
.prc-next-part{max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:700;color:var(--text)}
.prc-next-count{font-variant-numeric:tabular-nums;white-space:nowrap}
@media (max-width:360px){
  .prc-next{gap:6px;padding:6px 8px}
  .prc-next-rest .move:nth-of-type(n+4){display:none}
  .prc-next-part{max-width:92px}
}
.prc-reminder{margin:0;font-size:14px;color:var(--hint)}
.prc-reminder .alg-text{font-size:15px;color:var(--text);white-space:nowrap}
.prc-hint,.prc-success{display:flex;flex-direction:column;gap:10px}
.trn-label{font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--hint)}
.prc-part{display:flex;flex-direction:column;gap:4px}
.prc-part-label{font-size:13px;color:var(--hint);font-weight:600}
.prc-explain{margin:0;font-size:14px;color:var(--hint)}
.prc-replan{margin:0;font-size:14px;font-weight:600;color:var(--accent)}
.prc-done-note{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--success) 15%,transparent);font-size:15px;font-weight:700;color:var(--text)}
.prc-success{background:color-mix(in srgb,var(--success) 14%,var(--section))}
.prc-success .h2{margin:0}
.prc-lesson{align-self:center}
.prc-playing{display:flex;align-items:center;gap:10px}
.prc-playing .progress{flex:1}

/* ---------- виртуальный кубик ---------- */
.ply-status{display:flex;align-items:center;gap:8px;min-height:40px}
.ply-status .badge{white-space:nowrap;flex:0 0 auto}
.ply-status-text{flex:1;min-width:0;font-size:14px;color:var(--hint);line-height:1.3}
.ply-history{display:flex;gap:6px;overflow-x:auto;padding:2px 2px 6px;scrollbar-width:none;min-height:46px;align-items:center}
.ply-history::-webkit-scrollbar{display:none}
.ply-history .move{flex:0 0 auto}
.ply-history-empty{color:var(--hint);font-size:14px;margin:0}
.ply-scramble{font-size:14px;color:var(--hint);margin:0}
.ply-scramble-moves{font-family:var(--mono);word-spacing:2px;color:var(--text)}
.ply-solved{background:color-mix(in srgb,var(--success) 14%,var(--section))}

/* ---------- таймер ---------- */
.tmr-scramble-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:-6px -8px -4px 0}
.tmr-scramble{display:flex;flex-wrap:wrap;gap:4px 12px;font-family:var(--mono);font-weight:700;
  font-size:clamp(19px,5.6vw,24px);line-height:1.35;letter-spacing:.01em}
.tmr-scramble span{white-space:nowrap;min-width:1.6em}
.tmr-pad{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;
  min-height:210px;padding:20px 12px;border-radius:var(--radius);background:var(--section);box-shadow:var(--shadow);
  text-align:center;cursor:pointer;touch-action:none;-webkit-user-select:none;user-select:none;
  -webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;transition:background .12s,color .12s}
.tmr-time{font-family:var(--mono);font-weight:800;font-size:clamp(56px,19vw,92px);line-height:1;
  letter-spacing:-.03em;font-variant-numeric:tabular-nums;color:var(--text)}
/* Главная подсказка таймера — не бледно-серая: её читают на ходу. */
.tmr-status{font-size:15px;color:color-mix(in srgb,var(--text) 74%,var(--section));font-weight:600;min-height:22px}
/* В режиме «коснитесь» (осмотр) страницу можно листать и по таймеру; удержание — без прокрутки. */
.tmr-pad.is-tap{touch-action:pan-y}
.tmr-pad.is-wait{background:color-mix(in srgb,var(--danger) 16%,var(--section))}
.tmr-pad.is-wait .tmr-time,.tmr-full.is-wait .tmr-time{color:var(--danger)}
.tmr-pad.is-ready{background:color-mix(in srgb,var(--success) 18%,var(--section))}
.tmr-pad.is-ready .tmr-time,.tmr-full.is-ready .tmr-time{color:var(--success)}
.tmr-badge-row{display:flex;justify-content:center;gap:6px;min-height:22px}
.tmr-result{display:flex;flex-direction:column;gap:8px;min-height:92px}
.tmr-result-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.tmr-pen{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:6px}
.tmr-pen .btn{min-height:44px;padding:0 8px;font-size:15px}
.tmr-pen .btn[aria-pressed="true"]{background:var(--accent);color:var(--accent-text)}
.tmr-pen .tmr-del{padding:0 12px;min-width:44px}
@media (max-width:360px){.tmr-del-text{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}}
html.tmr-focus,html.tmr-focus body{overflow:hidden}
.tmr-stats{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.tmr-stat{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border-radius:12px;background:var(--bg2);min-width:0}
.tmr-stat b{font-family:var(--mono);font-size:22px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.2;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tmr-stat span{font-size:13px;color:var(--hint);line-height:1.25}
.tmr-stat small{font-size:12px;color:var(--hint)}
.tmr-row-time{font-family:var(--mono);font-weight:800;font-size:19px;font-variant-numeric:tabular-nums}
.tmr-row-num{flex:0 0 auto;min-width:36px;font-size:13px;color:var(--hint);font-variant-numeric:tabular-nums}
.tmr-full{position:fixed;inset:0;z-index:45;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;
  padding:calc(var(--safe-top) + 24px) 20px calc(var(--safe-bottom) + 24px);background:var(--bg);color:var(--text);
  touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;text-align:center;
  transition:background .15s}
.tmr-full .tmr-time{font-size:clamp(72px,24vw,150px)}
/* Во время осмотра смотрят на кубик, а не на телефон: цвет всего экрана заметен боковым зрением. */
.tmr-full.is-warn{background:color-mix(in srgb,var(--warning) 16%,var(--bg))}
.tmr-full.is-warn .tmr-time{color:color-mix(in srgb,var(--warning) 70%,var(--text))}
.tmr-full.is-alert{background:color-mix(in srgb,var(--danger) 14%,var(--bg))}
.tmr-full.is-alert .tmr-time{color:var(--danger)}
.tmr-full.is-wait{background:color-mix(in srgb,var(--danger) 12%,var(--bg))}
.tmr-full.is-ready{background:color-mix(in srgb,var(--success) 16%,var(--bg))}
.tmr-full .tmr-status{font-size:17px;max-width:420px;color:var(--text)}
.tmr-full-cancel{position:absolute;left:50%;bottom:calc(var(--safe-bottom) + 24px);transform:translateX(-50%);
  width:max-content;max-width:calc(100% - 32px);white-space:nowrap}
.tmr-sheet-time{font-family:var(--mono);font-weight:800;font-size:44px;line-height:1.1;font-variant-numeric:tabular-nums}
.tmr-sheet-scramble{font-family:var(--mono);font-weight:700;font-size:17px;line-height:1.45;word-spacing:3px;
  padding:10px 12px;border-radius:12px;background:var(--bg2);overflow-wrap:anywhere}
.tmr-net{max-width:300px;margin:0 auto;width:100%}
@media (prefers-reduced-motion:reduce){
  .tmr-pad,.tmr-full{transition:none}
}
`;

/** Вставить стили экранов тренировки (один раз). */
export function ensureTrainingStyle() {
  if (document.getElementById('scr-training')) return;
  const st = document.createElement('style');
  st.id = 'scr-training';
  st.textContent = CSS;
  document.head.appendChild(st);
}
