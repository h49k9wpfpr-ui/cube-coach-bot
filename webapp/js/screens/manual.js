// Ручной ввод своего кубика (/cube/manual): крупная грань 3×3, палитра со счётчиками,
// чипы граней и мини-развёртка, отмена, черновик в хранилище ('cubeDraft'), проверка
// validateState с понятными ошибками и выбор режима сборки.

import { h, icon, toast, switchRow, listButton } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { get, set, onChange, getSettings } from '../core/storage.js';
import { CubeNet } from '../render/net.js';
import { validateState, colorCounts } from '../cube/validate.js';
import { CENTERS, FACES, isWellFormed } from '../cube/model.js';
import {
  FACE_STEPS, STEP_OF_FACE, UNKNOWN, CENTER_COLOR, COLOR_INFO, ensureStyles, createSheets, createPalette,
  createFaceGrid, createFaceChips, holdHint, stepFor, renderErrors, finishCube, openHoldSheet, suggestFaceFix,
  withStickerFix, cellColorInstr, errorCells, stepForCells, centresOk, centresStandard, withStandardCentres,
  emptyState, solvedLike, setSticker, unknownIndices, faceFilled, faceIndices, faceBase, faceOf,
  isDraftState, isColor, pluralRu, scrollBehavior, loadScanDraft, saveScanDraft, unfinishedSolve,
} from './_input-common.js';

const DRAFT_KEY = 'cubeDraft';
const PREFS_KEY = 'cubeInputPrefs';
const UNDO_LIMIT = 300;
const ADVANCE_MS = 450; // пауза перед переходом к следующей грани
const LOCK_MS = 1000; // касание, начатое до автоперехода, не красит новую грань (в этих пределах)

const CSS = `
.man{display:flex;flex-direction:column;gap:14px;padding-top:6px}
.man-banner{align-items:center}
.man-banner .grow{font-size:14px;line-height:1.35}
.man-banner .btn{flex:0 0 auto}
.man-facecard{display:flex;flex-direction:column;gap:10px;padding:12px 14px}
.man-facehead{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.man-facehead .h3{font-size:17px}
.man-filled{font-size:14px;color:var(--hint);font-variant-numeric:tabular-nums;white-space:nowrap}
.man-filled.full{color:var(--success);font-weight:700}
.man-editor .ic-face{width:min(100%,300px,max(200px,calc(var(--tg-viewport-stable-height,100vh) - 400px)))}
@media (max-height:720px){.man-facecard .ic-hold-how{display:none}.man-facecard .ic-hold-pic{width:54px}.man-facecard{gap:8px}}
.man-hint{margin:-4px 0 0;text-align:center;font-size:14px;color:var(--hint);line-height:1.35;min-height:19px}
.man-tools{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.man-tool{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:56px;padding:6px 4px;
  border:0;border-radius:14px;background:var(--section);color:var(--accent);box-shadow:var(--shadow);font-size:13px;font-weight:650;
  line-height:1.15;touch-action:manipulation;text-align:center}
.man-tool svg{width:22px;height:22px}
.man-tool:active{background:var(--accent-soft)}
.man-tool[disabled]{opacity:.4;pointer-events:none}
.man-notice{display:flex;align-items:center;gap:10px;min-height:0}
.man-notice:empty{display:none}
.man-notice .callout{flex:1;align-items:center}
.man-notice .callout .grow{font-size:14px;line-height:1.35}
.man-notice .btn{flex:0 0 auto}
.man-msg:empty{display:none}
.man-stale{margin:10px 0 0;font-size:14px;color:var(--hint)}
.man-netwrap{display:flex;flex-direction:column;gap:8px;align-items:center}
.man-net{width:min(100%,300px)}
.man-net .net-face{opacity:.5;transition:opacity var(--dur),outline-color var(--dur);outline:2px solid transparent;outline-offset:2px}
.man-net .net-face.man-cur{opacity:1;outline-color:var(--accent)}
.man-foot{position:sticky;bottom:0;z-index:5;margin:0 calc(-1 * var(--pad)) calc(-1 * (var(--safe-bottom) + 24px));
  padding:10px var(--pad) calc(10px + var(--safe-bottom));display:flex;align-items:center;gap:12px;
  background:color-mix(in srgb,var(--bg2) 92%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);
  border-top:0.5px solid var(--separator)}
.man-progress{flex:0 0 auto;display:flex;flex-direction:column;gap:5px;width:86px}
.man-progress b{font-size:15px;font-variant-numeric:tabular-nums}
.man-progress span{font-size:12px;color:var(--hint);line-height:1.1}
.man-foot .btn{flex:1}
.man-foot .btn.pulse{animation:man-pulse 1.2s ease-in-out 2}
@keyframes man-pulse{50%{transform:scale(1.04);box-shadow:0 0 0 6px var(--accent-soft)}}
@media (min-width:600px){.man-foot{margin-left:-24px;margin-right:-24px;padding-left:24px;padding-right:24px}}
`;

function loadPrefs() {
  const p = get(PREFS_KEY, null);
  return { autoNext: true, ...(p && typeof p === 'object' ? p : {}) };
}

export default {
  title: 'Ввести вручную',

  async mount(el, ctx) {
    ensureStyles('manual', CSS);
    const sheets = createSheets();
    const timers = new Set();
    const later = (fn, ms) => {
      const t = setTimeout(() => { timers.delete(t); fn(); }, ms);
      timers.add(t);
      return t;
    };
    const cancel = (t) => { if (t) { clearTimeout(t); timers.delete(t); } };

    // ── Состояние ──
    // Что открыть: распознанный кубик (из сканера) → незаконченный черновик → кубик, который
    // показали последним (например, «Исправить цвета» с экрана сборки) → пустой кубик.
    // Если этот кубик уже начали собирать с помощником, он сейчас выглядит иначе, чем на вводе:
    // открываем его таким, каким он должен быть сейчас (поправить останется несколько клеток).
    const fromScan = ctx.session && ctx.session.manualFrom === 'scan';
    if (ctx.session) delete ctx.session.manualFrom;
    const draft = get(DRAFT_KEY, null);
    const draftOk = Boolean(draft && typeof draft === 'object' && isDraftState(draft.state));
    const lastShown = ctx.session && ctx.session.cube && isWellFormed(ctx.session.cube.state) ? ctx.session.cube.state : null;
    let origin = 'new';
    let state = emptyState();
    let step = 0;
    if (draftOk && (fromScan || !draft.done || !lastShown || draft.state === lastShown)) {
      state = draft.state;
      origin = fromScan ? 'scan' : (draft.done ? 'done' : 'draft');
      if (Number.isInteger(draft.face) && draft.face >= 0 && draft.face < 6) step = draft.face;
    } else if (lastShown) {
      state = lastShown;
      origin = 'session';
    }
    const solving = !fromScan && origin !== 'draft' ? unfinishedSolve() : null;
    if (solving && solving.moved && solving.now && (origin === 'new' || state === solving.state)) {
      state = solving.now;
      origin = 'solve';
      step = 0;
    }
    // Картинку правят по просьбе помощника («Нет — поправить картинку»): здесь кубик таким,
    // каким он должен быть по подсказкам, а не «показанный последним».
    if (origin === 'session' && ctx.session.cube && typeof ctx.session.cube.resumeOf === 'string') origin = 'fix';
    // Из проверки сканера: клетки, в которых распознавание сомневалось, и ошибки — сразу видно,
    // куда смотреть (а правки отсюда видны и там).
    const scanDraft = fromScan ? loadScanDraft(ctx.session) : null;
    const doubts = new Set(scanDraft && scanDraft.review && scanDraft.review.state === state ? scanDraft.review.low : []);
    const confirmed = new Set(); // сомнительные клетки, которые человек подтвердил тем же цветом
    // Центры в редакторе не меняются, поэтому испорченные центры (пустые или повторяющиеся)
    // сразу ставим как на обычном кубике — иначе ввод не закончить.
    const centresFixed = !centresOk(state);
    if (centresFixed) state = withStandardCentres(state);
    let selected = stepFor(step, state).front;
    const undo = [];
    let prefs = loadPrefs();
    let errors = null; // последние ошибки проверки
    let stale = false; // после ошибок что-то поменяли
    let shown = new Set(); // наклейки, подсвеченные как ошибочные
    if (fromScan && isWellFormed(state)) {
      const first = validateState(state);
      if (!first.ok) shown = new Set(withStickerFix(first.errors, state).flatMap((e) => errorCells(e)));
    }
    let advanceTimer = null;
    let noticeTimer = null;
    let advancedAt = -Infinity; // когда грань сменилась сама
    let pressedAt = -Infinity; // когда началось последнее касание сетки

    const painted = (s) => [...s].some((c, i) => i % 9 !== 4 && isColor(c));

    // ── Разметка ──
    const banner = h('div');
    const chips = createFaceChips({ onSelect: (k) => { haptic.select(); goTo(k); }, label: 'Выбор грани' });
    const headTitle = h('span', { class: 'h3' });
    const headFilled = h('span', { class: 'man-filled' });
    const holdBox = h('div');
    const faceCard = h('section', { class: 'card man-facecard', 'aria-label': 'Как держать кубик для этой грани' },
      h('div', { class: 'man-facehead' }, headTitle, headFilled), holdBox);
    const grid = createFaceGrid({ onTap: tapCell, label: 'Текущая грань' });
    const markPress = () => { pressedAt = performance.now(); };
    grid.el.addEventListener('pointerdown', markPress, true);
    grid.el.addEventListener('keydown', markPress, true);
    const editor = h('div', { class: 'man-editor' }, grid.el);
    const hint = h('p', { class: 'man-hint' }, 'Выберите цвет внизу и нажимайте на клетки. Ошиблись — просто закрасьте клетку заново.');
    const palette = createPalette({ selected, onSelect: (c) => { selected = c; } });

    const tool = (name, label, onclick, extra = {}) => h('button', {
      class: 'man-tool', type: 'button', onclick, ...extra,
    }, icon(name), h('span', {}, label));
    const btnUndo = tool('undo', 'Отменить', () => doUndo(), { 'aria-label': 'Отменить последнее действие' });
    const btnClearFace = tool('close', 'Стереть грань', () => clearFace(), { 'aria-label': 'Стереть эту грань' });
    const btnMore = tool('list', 'Ещё', () => openMore(), { 'aria-label': 'Ещё действия', 'aria-haspopup': 'dialog' });
    const tools = h('div', { class: 'man-tools' }, btnUndo, btnClearFace, btnMore);

    const notice = h('div', { class: 'man-notice', 'aria-live': 'polite' });
    const msg = h('div', { class: 'man-msg', 'aria-live': 'polite' });

    const netBox = h('div', { class: 'man-net' });
    const net = new CubeNet(netBox, {
      state, editable: false, labels: Boolean(getSettings().labels),
      onTap: (i) => { haptic.select(); goTo(STEP_OF_FACE[faceOf(i)]); editor.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() }); },
    });
    const netSection = h('section', { class: 'man-netwrap', 'aria-label': 'Весь кубик' },
      h('div', { class: 'section-title', style: { alignSelf: 'flex-start', margin: '0 4px' } }, 'Весь кубик'),
      netBox,
      h('p', { class: 'small muted center', style: { margin: 0 } }, 'Нажмите на грань, чтобы перейти к ней.'));

    const progCount = h('b');
    const progBar = h('i', { style: { width: '0%' } });
    const btnCheck = h('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: () => check() }, icon('check'), 'Проверить');
    const foot = h('div', { class: 'man-foot' },
      h('div', { class: 'man-progress', 'aria-live': 'polite' }, progCount, h('div', { class: 'progress', 'aria-hidden': 'true' }, progBar),
        h('span', {}, 'закрашено')),
      btnCheck);

    const page = h('div', { class: 'man ic-screen' },
      banner, chips.el, faceCard, editor, hint, palette.el, tools, notice, msg, netSection, foot);
    el.replaceChildren(page);

    ctx.setActions([h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Как держать кубик', title: 'Как держать кубик',
      onclick: () => { haptic.light(); openHoldSheet(sheets); },
    }, icon('info'))]);

    // ── Баннер: откуда этот кубик ──
    function showBanner() {
      if (origin === 'new' || !painted(state)) {
        if (centresFixed) {
          banner.replaceChildren(h('div', { class: 'callout warn man-banner' },
            h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, 'ℹ️'),
            h('span', { class: 'grow' }, 'Центры поставлены как на обычном кубике.')));
        }
        return;
      }
      const filled = 54 - unknownIndices(state).length;
      const solveMoves = solving && origin === 'solve' && Number.isFinite(solving.index) ? solving.index : 0;
      const texts = {
        scan: doubts.size || shown.size
          ? `Распознанный кубик открыт здесь. ${[
            doubts.size ? 'Пунктиром отмечены клетки, в которых распознавание сомневается' : '',
            shown.size ? `${doubts.size ? 'к' : 'К'}расным — ошибки` : '',
          ].filter(Boolean).join(', ')}. Сверьте их с кубиком и нажмите «Проверить».`
          : 'Распознанный кубик открыт здесь. Поправьте клетки и нажмите «Проверить».',
        solve: solveMoves
          ? `Так кубик должен выглядеть сейчас — после ${solveMoves} ${pluralRu(solveMoves, 'хода', 'ходов', 'ходов')} сборки. Поправьте клетки, которые отличаются, и нажмите «Проверить».`
          : 'Так кубик должен выглядеть сейчас. Поправьте клетки, которые отличаются, и нажмите «Проверить».',
        fix: 'Так кубик должен выглядеть по подсказкам. Перекрасьте клетки, которые у вас другие, и нажмите «Проверить» — продолжим с вашего положения.',
        draft: `Продолжаем с того места, где вы остановились: закрашено ${filled} из 54.`,
        done: 'Здесь кубик, который вы ввели раньше. Чтобы ввести новый, нажмите «Начать заново».',
        session: 'Здесь кубик, который вы показали последним. Поправьте его или начните заново.',
      };
      const text = texts[origin] + (centresFixed ? ' Центры поставлены как на обычном кубике.' : '');
      banner.replaceChildren(h('div', { class: 'callout man-banner', 'data-origin': origin },
        h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, origin === 'scan' ? '📷' : origin === 'solve' || origin === 'fix' ? '🧩' : '📝'),
        h('span', { class: 'grow' }, text),
        origin === 'scan' ? null : h('button', {
          class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'restart',
          onclick: () => { banner.replaceChildren(); clearAll(); },
        }, 'Начать заново')));
    }

    // ── Отрисовка ──
    function render() {
      const s = stepFor(step, state);
      const face = s.face;
      const filled = faceFilled(state, face);
      const errFaces = new Set([...shown].map((i) => STEP_OF_FACE[faceOf(i)]));
      const doubtFaces = new Set([...doubts].map((i) => STEP_OF_FACE[faceOf(i)]));
      const marks = {};
      FACE_STEPS.forEach((st, k) => {
        if (!stale && errFaces.has(k)) marks[k] = 'warn';
        else if (doubtFaces.has(k)) marks[k] = 'check';
        else if (faceFilled(state, st.face) === 9) marks[k] = 'done';
      });
      chips.update(state, step, { marks });
      headTitle.textContent = `Грань ${step + 1} из 6`;
      headFilled.textContent = filled === 9 ? 'готово ✓' : `закрашено ${filled} из 9`;
      headFilled.classList.toggle('full', filled === 9);
      holdBox.replaceChildren(holdHint(s));
      const base = faceBase(face);
      const errs = new Set([...shown].filter((i) => faceOf(i) === face).map((i) => i - base));
      const faceDoubts = new Set([...doubts].filter((i) => faceOf(i) === face).map((i) => i - base));
      grid.render(faceIndices(face).map((i) => state[i]), { errors: errs, doubts: faceDoubts, lockedCenter: true });
      grid.el.setAttribute('aria-label', `Грань ${step + 1}: ${s.place.toLowerCase()}`);
      const counts = colorCounts(state);
      palette.update({ counts, selected });
      btnUndo.disabled = undo.length === 0;
      btnClearFace.disabled = faceIndices(face).every((i) => i - base === 4 || !isColor(state[i]));
      net.setState(state);
      net.setHighlight([...doubts], 'focus');
      net.setHighlight([...shown], 'error');
      for (const fe of netBox.querySelectorAll('.net-face')) fe.classList.toggle('man-cur', fe.classList.contains(`net-face-${face}`));
      const total = 54 - unknownIndices(state).length;
      progCount.textContent = `${total} из 54`;
      progBar.style.width = `${Math.round((total / 54) * 100)}%`;
    }

    function saveDraft(extra = {}) {
      set(DRAFT_KEY, { state, face: step, at: Date.now(), ...extra });
      syncScan();
    }

    // Пришли из проверки сканера: правки видны и там, если вернуться «Назад».
    function syncScan() {
      const d = fromScan ? loadScanDraft(ctx.session) : null;
      if (!d || !d.review || !isWellFormed(state)) return;
      const overrides = new Map(d.review.overrides);
      for (let i = 0; i < 54; i++) if (state[i] !== d.review.state[i] || confirmed.has(i)) overrides.set(i, state[i]);
      // Подсказки распознавания (как клетка выглядела на снимке) остаются — проверка ими пользуется.
      d.review = { ...d.review, state, low: [...doubts], overrides: [...overrides] };
      d.at = Date.now();
      saveScanDraft(ctx.session, d);
    }

    function markStale() {
      if (!errors || stale) return;
      stale = true;
      const box = msg.querySelector('.ic-errors');
      if (box) {
        box.classList.add('stale');
        box.appendChild(h('p', { class: 'man-stale' }, 'Вы что-то изменили — нажмите «Проверить» ещё раз.'));
      }
    }

    function commit(next) {
      if (next === state) return;
      undo.push({ state, step });
      if (undo.length > UNDO_LIMIT) undo.shift();
      state = next;
      // Изменённые наклейки больше не подсвечиваем как ошибочные (и как сомнительные).
      const prev = undo[undo.length - 1].state;
      for (const i of [...shown]) if (state[i] !== prev[i]) shown.delete(i);
      for (const i of [...doubts]) if (state[i] !== prev[i]) doubts.delete(i);
      if (!msg.querySelector('.ic-errors')) msg.replaceChildren();
      markStale();
      saveDraft();
      render();
    }

    function goTo(k, { back = null } = {}) {
      if (k === step) return;
      const forward = back === null ? k > step : !back;
      cancel(advanceTimer);
      step = k;
      saveDraft();
      render();
      grid.animateIn(!forward);
    }

    // ── Действия ──
    // Касание закрашивает клетку выбранным цветом. Повторное касание тем же цветом ничего не
    // стирает: случайный двойной тап не должен портить ввод (ошибку чинят другим цветом или «Отменить»).
    function tapCell(k) {
      // Палец коснулся ещё старой грани, а отпустил уже на новой (автопереход) — не красим.
      if (pressedAt < advancedAt && performance.now() - advancedAt < LOCK_MS) return;
      const face = FACE_STEPS[step].face;
      const i = faceBase(face) + k;
      if (k === 4) {
        haptic.warning();
        toast('Центр не меняется — по нему видно, какая это грань.');
        return;
      }
      if (state[i] === selected) {
        haptic.select();
        if (doubts.delete(i)) {
          // Сомнительную клетку подтвердили тем же цветом — больше не отмечаем.
          confirmed.add(i);
          saveDraft();
          render();
        }
        return;
      }
      const wasComplete = faceFilled(state, face) === 9;
      haptic.light();
      commit(setSticker(state, i, selected));
      if (!wasComplete && faceFilled(state, face) === 9) faceCompleted();
    }

    function faceCompleted() {
      const from = step;
      if (unknownIndices(state).length === 0) {
        haptic.success();
        showNotice('Все грани закрашены! Нажмите «Проверить».', null);
        btnCheck.classList.remove('pulse');
        void btnCheck.offsetWidth;
        btnCheck.classList.add('pulse');
        return;
      }
      if (!prefs.autoNext) return;
      cancel(advanceTimer);
      advanceTimer = later(() => {
        advanceTimer = null;
        if (step !== from || faceFilled(state, FACE_STEPS[from].face) !== 9) return;
        let next = -1;
        for (let d = 1; d < 6; d++) {
          const k = (from + d) % 6;
          if (faceFilled(state, FACE_STEPS[k].face) < 9) { next = k; break; }
        }
        if (next < 0) return;
        haptic.select();
        advancedAt = performance.now();
        goTo(next, { back: false });
        showNotice(`Грань «${FACE_STEPS[from].place}» готова — дальше грань ${next + 1}.`, () => goTo(from, { back: true }));
      }, ADVANCE_MS);
    }

    function showNotice(text, onBack) {
      cancel(noticeTimer);
      notice.replaceChildren(h('div', { class: 'callout tip' },
        h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '✓'),
        h('span', { class: 'grow' }, text),
        onBack ? h('button', {
          class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'return',
          onclick: () => { haptic.light(); notice.replaceChildren(); onBack(); },
        }, icon('prev', 18), 'Вернуться') : null));
      noticeTimer = later(() => notice.replaceChildren(), 6000);
    }

    function doUndo() {
      const last = undo.pop();
      if (!last) return;
      haptic.light();
      cancel(advanceTimer);
      state = last.state;
      const target = last.step;
      saveDraft();
      markStale();
      if (target !== step) {
        step = target;
        render();
        grid.animateIn(true);
      } else {
        render();
      }
    }

    function clearFace() {
      const face = FACE_STEPS[step].face;
      let next = state;
      for (const i of faceIndices(face)) if (i % 9 !== 4) next = setSticker(next, i, UNKNOWN);
      if (next === state) return;
      haptic.medium();
      commit(next);
      toast('Грань стёрта. Можно отменить.');
    }

    function clearAll() {
      const next = emptyState(state);
      if (next === state) return;
      haptic.medium();
      commit(next);
      step = 0;
      saveDraft();
      render();
      grid.animateIn(true);
      toast('Кубик очищен. Можно отменить.');
    }

    function fillSolved() {
      haptic.medium();
      commit(solvedLike(state));
      toast('Готово. Теперь поправьте клетки, которые отличаются.');
    }

    function openMore() {
      haptic.light();
      sheets.open((close) => h('div', { class: 'stack' },
        h('h2', { class: 'ic-sheet-title' }, 'Ещё действия'),
        h('div', { class: 'list' },
          listButton({
            title: 'Заполнить как собранный', icon: 'sparkle',
            subtitle: 'Если кубик почти собран: останется поправить несколько клеток.',
            onClick: () => { close(); fillSolved(); },
          }),
          listButton({
            title: 'Очистить весь кубик', icon: 'refresh',
            subtitle: 'Все клетки станут серыми. Это можно отменить.',
            onClick: () => { close(); clearAll(); },
          }),
          listButton({
            title: 'Как держать кубик', icon: 'hand',
            subtitle: 'Какая грань к себе и какая сверху.',
            onClick: () => { close(); openHoldSheet(sheets); },
          })),
        h('div', { class: 'list' }, switchRow({
          title: 'Сразу к следующей грани',
          subtitle: 'Когда грань закрашена, перейти к следующей.',
          checked: prefs.autoNext,
          onChange: (on) => { prefs = { ...prefs, autoNext: on }; set(PREFS_KEY, prefs); haptic.select(); },
        })),
        h('button', { class: 'btn btn-secondary btn-lg btn-block', type: 'button', onclick: close }, 'Закрыть')),
      { label: 'Ещё действия' });
    }

    function showRemaining(unknown) {
      const n = unknown.length;
      const steps = [...new Set(unknown.map((i) => STEP_OF_FACE[faceOf(i)]))].sort((a, b) => a - b);
      const names = steps.map((k) => `«${FACE_STEPS[k].place}»`);
      const where = names.length === 1 ? `на грани ${names[0]}` : `на гранях ${names.slice(0, -1).join(', ')} и ${names[names.length - 1]}`;
      msg.replaceChildren(h('div', { class: 'callout warn' },
        h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '✏️'),
        h('span', {}, `Осталось закрасить ${n} ${pluralRu(n, 'клетку', 'клетки', 'клеток')} ${where}. `
          + 'Они серые, со знаком «?». Открыли первую такую грань.')));
      goTo(steps[0]);
    }

    function check() {
      cancel(advanceTimer);
      const unknown = unknownIndices(state);
      if (unknown.length) {
        haptic.warning();
        errors = null;
        shown = new Set();
        showRemaining(unknown);
        render();
        editor.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
        return;
      }
      const res = validateState(state);
      if (res.ok) {
        errors = null;
        stale = false;
        shown = new Set();
        msg.replaceChildren(h('div', { class: 'callout tip' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '✓'),
          h('span', {}, 'Всё сходится — кубик введён верно.')));
        render();
        finishCube(ctx, sheets, state, 'manual', {
          onScramble: () => ctx.navigate('/cube', { query: { flow: 'scramble' } }),
          onChosen: () => {
            saveDraft({ done: true });
            if (fromScan) delete ctx.session.scanDraft;
          },
        });
        return;
      }
      haptic.error();
      errors = res.errors.slice();
      // Центры в редакторе не меняются: если они стоят не как на обычном кубике (так бывает
      // после распознавания), предложим поставить их одним касанием.
      if (!centresStandard(state)) {
        const odd = FACES.filter((f) => state[CENTERS[f]] !== CENTER_COLOR[f]);
        errors.unshift({
          code: 'centres-standard',
          message: 'Центры стоят не как на обычном кубике: '
            + odd.map((f) => `«${FACE_STEPS[STEP_OF_FACE[f]].place}» — ${COLOR_INFO[state[CENTERS[f]]].m}, а обычно ${COLOR_INFO[CENTER_COLOR[f]].m}`).join('; ')
            + '. Если ваш кубик обычный, поставьте центры как положено.',
          facelets: odd.map((f) => CENTERS[f]),
        });
      }
      errors = withStickerFix(errors, state);
      stale = false;
      shown = new Set(errors.flatMap((e) => errorCells(e)));
      msg.replaceChildren(renderErrors(errors, {
        title: errors.length > 1 ? `Нужно поправить (${errors.length})` : 'Нужно поправить',
        limit: 3,
        onShow: (err) => {
          const cells = errorCells(err);
          shown = new Set(cells);
          const k = stepForCells(cells, step);
          if (k >= 0 && k !== step) goTo(k);
          else render();
          editor.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
        },
        actions: (err) => {
          const checked = state;
          // Кнопки исправления считаны для кубика на момент проверки: если с тех пор что-то
          // поменяли, не затираем правки старым вариантом.
          const fresh = () => {
            if (state === checked) return true;
            haptic.warning();
            toast('Вы уже что-то поменяли — нажмите «Проверить» ещё раз.');
            return false;
          };
          if (err.code === 'centres-standard') {
            return [h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': 'centres',
              onclick: () => {
                if (!fresh()) return;
                commit(withStandardCentres(state));
                toast('Центры поставлены как на обычном кубике.');
                check();
              },
            }, icon('check', 18), 'Поставить обычные центры')];
          }
          if (err.stickerFix) {
            const fix = err.stickerFix;
            const k = STEP_OF_FACE[faceOf(fix.i)];
            return [h('button', {
              class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': 'sticker',
              onclick: () => {
                if (!fresh()) return;
                goTo(k);
                commit(setSticker(state, fix.i, fix.to));
                toast(`Клетка стала ${cellColorInstr(fix.to)}.`);
                check();
              },
            }, icon('check', 18), `Сделать клетку ${cellColorInstr(fix.to)}`)];
          }
          const faceFix = suggestFaceFix(state, err);
          if (!faceFix) return [];
          const k = STEP_OF_FACE[faceFix.face];
          return [h('button', {
            class: 'btn btn-primary btn-sm', type: 'button', 'data-fix': faceFix.kind,
            onclick: () => {
              if (!fresh()) return;
              goTo(k);
              commit(faceFix.state);
              toast(faceFix.kind === 'rotate' ? 'Грань повёрнута.' : 'Грань отражена.');
              check();
            },
          }, icon(faceFix.kind === 'rotate' ? 'rotate' : 'refresh', 18), faceFix.kind === 'rotate' ? 'Повернуть грань' : 'Отразить грань')];
        },
      }));
      render();
      msg.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    }

    const offSettings = onChange((key) => {
      if (key === 'settings') net.setLabels(Boolean(getSettings().labels));
    });

    showBanner();
    render();

    return () => {
      sheets.closeAll();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      offSettings();
      net.destroy();
    };
  },
};

