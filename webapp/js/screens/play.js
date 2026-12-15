// Свободный виртуальный кубик (/play): панель ходов, «Перемешать» (быстрая анимация),
// «Отменить», «Собрать заново», история ходов и «Помочь собрать» — переход в помощник
// с этим кубиком. Собрал сам после перемешивания — праздник и засчитанная сборка.
// Положение кубика сохраняется на устройстве (ключ 'playCube', без облака). Помощник довёл
// сборку этого кубика до конца ('solveSession' finished, source 'virtual', тот же state) —
// здесь кубик тоже собран (помощник сам засчитал сборку).
// /play?scramble=1 («Ещё раз на виртуальном кубике» в финале помощника): собранный кубик
// сразу перемешивается — повтор в одно касание; начатый (не собранный) кубик не трогаем.

import { h, mount, icon, toast, celebrate } from '../core/ui.js';
import { haptic, confirmDialog } from '../core/telegram.js';
import { get, set, countSolve } from '../core/storage.js';
import { createCube, movePad, moveChip } from '../core/widgets.js';
import {
  SOLVED, applyMoves, invertMove, isSolved, isWellFormed, randomScramble, countMoves,
} from '../cube/model.js';
import { validateState } from '../cube/validate.js';
import {
  ensureTrainingStyle, CubeDriver, keyToMove, keysBusy, sheetRegistry, notationContent, movesWord, reducedMotion,
  navOnce,
} from './_training-common.js';

const HISTORY_SHOWN = 30;
const SCRAMBLE_LEN = 20;
const SCRAMBLE_MS = 75;

/** Настоящий ли это кубик (сохранение могло испортиться): иначе «Помочь собрать» не сможет помочь. */
function realCube(state) {
  if (!isWellFormed(state)) return false;
  try {
    return validateState(state).ok;
  } catch {
    return false;
  }
}

/** Помощник собрал именно этот виртуальный кубик до конца? */
function solvedByHelper(state) {
  const s = get('solveSession', null);
  return Boolean(s && typeof s === 'object' && s.finished === true && s.source === 'virtual'
    && typeof state === 'string' && s.state === state && !isSolved(state));
}

function loadSaved(session) {
  const cand = session.play || get('playCube', null);
  if (!cand || typeof cand !== 'object' || !realCube(cand.state) || !Array.isArray(cand.history)) return null;
  return {
    state: cand.state,
    history: cand.history.filter((m) => typeof m === 'string').slice(-500),
    scrambled: Boolean(cand.scrambled),
    scramble: Array.isArray(cand.scramble) ? cand.scramble.filter((m) => typeof m === 'string') : [],
  };
}

export default {
  title: 'Виртуальный кубик',

  async mount(el, ctx) {
    ensureTrainingStyle();
    const sheets = sheetRegistry();
    const go = navOnce(ctx);
    let destroyed = false;

    let data = loadSaved(ctx.session) || { state: SOLVED, history: [], scrambled: false, scramble: [] };
    // Вернулись из помощника, который собрал этот кубик: показываем собранный, а не прежний
    // перемешанный (иначе «Помочь собрать» ответил бы «этот кубик вы уже собрали»).
    let helped = solvedByHelper(data.state);
    if (helped) data = { state: SOLVED, history: [], scrambled: false, scramble: [] };
    // Адрес без ?scramble: перезагрузка или «Назад» сюда не перемешают кубик ещё раз.
    const scrambleNow = ctx.query.scramble === '1';
    if (scrambleNow) {
      try { history.replaceState(null, '', '#/play'); } catch { /* ignore */ }
    }
    let scrambling = null; // { stop }
    let justSolved = false;
    let confirming = false; // открыт вопрос «точно?» — повторные нажатия не задают его снова

    const root = h('div', { class: 'trn-screen ply' });
    mount(el, root);

    const statusEl = h('div', { class: 'ply-status', 'aria-live': 'polite', 'data-role': 'status' });
    root.appendChild(statusEl);

    const { stage: cubeStage, cube } = createCube(root, { state: data.state, interactive: true });
    cubeStage.classList.add('trn-cube');
    const driver = new CubeDriver(cube, data.state);
    root.appendChild(h('p', { class: 'trn-cube-tip' }, 'Кубик можно поворачивать пальцем'));

    const countEl = h('div', { class: 'trn-count', 'data-role': 'count' });
    cubeStage.appendChild(countEl);
    const undoBtn = h('button', {
      class: 'btn btn-secondary trn-btn', type: 'button', 'data-act': 'undo', onclick: () => undo(),
    }, icon('undo'), 'Отменить');
    const resetBtn = h('button', {
      class: 'btn btn-secondary trn-btn', type: 'button', 'data-act': 'reset', onclick: () => resetCube(),
    }, icon('refresh'), 'Собрать заново');
    root.appendChild(h('div', { class: 'trn-bar' }, undoBtn, resetBtn));

    const pad = movePad({ onMove: (m) => userMove(m), rotations: true });
    pad.classList.add('trn-pad');
    root.appendChild(pad);

    const doneSlot = h('div', { 'data-role': 'done' });
    root.appendChild(doneSlot);

    const scrambleBtn = h('button', {
      class: 'btn', type: 'button', 'data-act': 'scramble', onclick: () => scramble(),
    }, icon('shuffle'), 'Перемешать');
    const helpBtn = h('button', {
      class: 'btn', type: 'button', 'data-act': 'help', onclick: () => helpSolve(),
    }, icon('sparkle'), 'Помочь собрать');
    root.appendChild(h('div', { class: 'trn-actions' }, scrambleBtn, helpBtn));

    const historyEl = h('div', { class: 'ply-history', role: 'list', 'aria-label': 'Последние ходы', 'data-role': 'history' });
    const scrambleLine = h('p', { class: 'ply-scramble', 'data-role': 'scramble-line' });
    root.appendChild(h('section', { class: 'section', style: { marginTop: '8px' } },
      h('h2', { class: 'section-title' }, 'История ходов'),
      h('div', { class: 'card-flat stack-sm' }, historyEl, scrambleLine)));

    ctx.setActions([h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Как читать ходы', title: 'Как читать ходы',
      'data-act': 'notation',
      onclick: () => { haptic.light(); sheets.open((close) => notationContent(close), { label: 'Как читать ходы' }); },
    }, icon('info'))]);

    // ---------- отрисовка ----------
    function persist() {
      const snap = {
        state: driver.state, history: data.history.slice(-500), scrambled: data.scrambled, scramble: data.scramble,
      };
      ctx.session.play = snap;
      set('playCube', snap);
    }

    function render() {
      if (destroyed) return;
      const solved = isSolved(driver.state);
      const busy = Boolean(scrambling);
      statusEl.replaceChildren(
        busy
          ? h('span', { class: 'badge', 'data-status': 'scrambling' }, 'Перемешиваю…')
          : solved
            ? h('span', { class: 'badge success', 'data-status': 'solved' }, icon('check', 14), 'Кубик собран')
            : h('span', { class: 'badge warn', 'data-status': 'mixed' }, 'Кубик перемешан'),
        h('span', { class: 'ply-status-text', 'data-role': 'status-text' }, busy ? ''
          : solved
            ? (helped ? 'Собран вместе с помощником. Теперь перемешайте и попробуйте сами' : 'Перемешайте и соберите')
            : 'Соберите сами или попросите помощь'));

      const n = countMoves(data.history);
      countEl.replaceChildren(h('span', { class: 'muted' }, 'Ходов: '), String(n));
      countEl.setAttribute('aria-label', `Сделано ${movesWord(n)}`);

      for (const b of pad.querySelectorAll('button')) b.disabled = busy;
      pad.setAttribute('aria-disabled', busy ? 'true' : 'false');
      undoBtn.disabled = busy || data.history.length === 0;
      resetBtn.disabled = busy || (solved && data.history.length === 0);
      scrambleBtn.disabled = busy;
      helpBtn.disabled = busy || solved;
      scrambleBtn.className = `btn ${solved ? 'btn-primary' : 'btn-secondary'}`;
      helpBtn.className = `btn ${solved ? 'btn-secondary' : 'btn-primary'}`;
      helpBtn.setAttribute('aria-disabled', helpBtn.disabled ? 'true' : 'false');

      const shown = data.history.slice(-HISTORY_SHOWN);
      const offset = data.history.length - shown.length;
      if (shown.length) {
        historyEl.setAttribute('role', 'list');
        historyEl.replaceChildren(...shown.map((m, i) => moveChip(m, {
          role: 'listitem', 'aria-label': `Ход ${offset + i + 1}: ${m}`,
        })));
        const lastChip = historyEl.lastElementChild;
        if (lastChip) lastChip.classList.add('current');
        historyEl.scrollLeft = historyEl.scrollWidth;
      } else {
        historyEl.removeAttribute('role');
        historyEl.replaceChildren(h('p', { class: 'ply-history-empty' }, solved
          ? 'Здесь появятся ваши ходы. Нажмите любую кнопку на панели.'
          : 'После перемешивания ходов пока нет — попробуйте собрать!'));
      }
      scrambleLine.hidden = !(data.scramble.length && !solved);
      scrambleLine.replaceChildren(...(data.scramble.length
        ? ['Перемешано по формуле: ', h('span', { class: 'ply-scramble-moves' }, data.scramble.join(' '))]
        : []));

      if (justSolved) {
        mount(doneSlot, h('section', { class: 'card ply-solved stack-sm', 'data-state': 'solved' },
          h('div', { class: 'h2', style: { margin: 0 } }, 'Собрано! 🎉'),
          h('p', { class: 'muted', style: { margin: 0 } }, `Вы собрали кубик сами — ${movesWord(justSolved)} после перемешивания.`),
          h('div', { class: 'trn-actions' },
            h('button', { class: 'btn btn-secondary', type: 'button', 'data-act': 'again', onclick: () => scramble() }, icon('shuffle'), 'Ещё раз'),
            h('button', {
              class: 'btn btn-secondary', type: 'button', 'data-act': 'timer',
              onclick: () => { haptic.light(); go('/timer'); },
            }, icon('timer'), 'Засечь время'))));
      } else {
        doneSlot.replaceChildren();
      }
    }

    // ---------- действия ----------
    function afterAnimation(ok) {
      if (destroyed || !ok || !driver.idle || scrambling) return;
      if (isSolved(driver.state) && data.scrambled) {
        data.scrambled = false;
        justSolved = countMoves(data.history) || 1;
        countSolve('solve');
        haptic.success();
        celebrate();
        persist();
        render();
      }
    }

    function userMove(m) {
      if (scrambling || destroyed) return;
      justSolved = false;
      helped = false;
      data.history.push(m);
      const fast = driver.pending >= 2 ? 110 : undefined;
      driver.move(m, fast).then(afterAnimation);
      persist();
      render();
    }

    function undo() {
      if (scrambling || destroyed) return;
      if (!data.history.length) {
        toast('Отменять пока нечего');
        return;
      }
      haptic.light();
      justSolved = false;
      helped = false;
      const m = data.history.pop();
      const fast = driver.pending >= 2 ? 110 : undefined;
      driver.move(invertMove(m), fast).then(afterAnimation);
      persist();
      render();
    }

    async function scramble() {
      if (scrambling || destroyed || confirming) return;
      haptic.medium();
      // Кнопка — сразу под панелью ходов: случайное нажатие не должно стереть начатую сборку.
      if (!isSolved(driver.state) && data.history.length) {
        confirming = true;
        const ok = await confirmDialog('Перемешать кубик заново? Текущее положение и история ходов пропадут.');
        confirming = false;
        if (!ok || destroyed || scrambling) return;
      }
      justSolved = false;
      helped = false;
      const moves = randomScramble(SCRAMBLE_LEN);
      // Формулу показываем, только если мешали собранный кубик: её можно повторить на своём.
      const fromSolved = isSolved(driver.state);
      data.history = [];
      data.scramble = fromSolved ? moves : [];
      data.scrambled = true;
      if (reducedMotion()) {
        driver.setState(applyMoves(driver.state, moves));
        persist();
        render();
        toast('Перемешано');
        return;
      }
      scrambling = { stop: false, applied: 0 };
      render();
      for (const m of moves) {
        if (destroyed || scrambling.stop) break;
        scrambling.applied += 1;
        if (fromSolved) data.scramble = moves.slice(0, scrambling.applied);
        // eslint-disable-next-line no-await-in-loop
        const ok = await driver.move(m, SCRAMBLE_MS);
        if (!ok) break;
      }
      if (destroyed) return;
      scrambling = null;
      haptic.light();
      persist();
      render();
    }

    async function resetCube() {
      if (scrambling || confirming) return;
      const solved = isSolved(driver.state);
      if (solved && !data.history.length) return;
      haptic.light();
      // Кубик уже собран — терять нечего, кроме списка ходов: не спрашиваем.
      if (!solved) {
        confirming = true;
        const ok = await confirmDialog('Вернуть кубик в собранное положение? Текущее положение и история ходов пропадут.');
        confirming = false;
        if (!ok || destroyed || scrambling) return;
      }
      driver.setState(SOLVED);
      data.history = [];
      data.scramble = [];
      data.scrambled = false;
      justSolved = false;
      helped = false;
      persist();
      render();
      toast(solved ? 'История ходов очищена' : 'Кубик снова собран');
    }

    function helpSolve() {
      if (scrambling || isSolved(driver.state)) return;
      haptic.medium();
      ctx.session.cube = { state: driver.state, source: 'virtual' };
      go('/solve', { query: { mode: 'learn' } });
    }

    const onKey = (e) => {
      if (!ctx.isActive() || keysBusy(e) || e.repeat) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        undo();
        return;
      }
      const m = keyToMove(e);
      if (!m) return;
      e.preventDefault();
      if (scrambling) return;
      haptic.light();
      userMove(m);
    };
    document.addEventListener('keydown', onKey);

    if (helped) persist();
    render();
    if (scrambleNow && isSolved(driver.state)) scramble();

    return () => {
      destroyed = true;
      if (scrambling) scrambling.stop = true;
      document.removeEventListener('keydown', onKey);
      sheets.closeAll();
      // Если ушли посреди перемешивания — сохраняем то, что уже применено к модели.
      persist();
      cube.destroy();
    };
  },
};
