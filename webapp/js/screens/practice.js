// Тренировка одного этапа (/practice/:stage) на виртуальном кубике: прежние этапы уже
// собраны, этот — нет. Панель ходов, «Отменить», «Сначала», лестница подсказок
// (сначала цель шага, потом ходы с показом на кубике), «Показать решение», «Новая задача».
// После каждого хода — проверка stageDone: «Получилось!», засчитываем тренировку один раз —
// только если человек сделал ходы сам (не по «Показать решение» и не в основном показом).
// Пока открыты ходы подсказки, над панелью — полоска «следующий ход», а экран прокручен так,
// чтобы кубик со стрелкой, этот ход и панель были видны вместе.

import { h, mount, icon, toast, celebrate } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { countPractice, getProgress, getSettings, onChange } from '../core/storage.js';
import { createCube, movePad, moveChip, moveDuration } from '../core/widgets.js';
import { practiceState, stageDone } from '../cube/solver-beginner.js';
import { invertMove, countMoves } from '../cube/model.js';
import { LESSONS } from '../content/lessons.js';
import {
  PRACTICE_STAGES, stageInfo, nextStage, stageReminder, planStage, planMoves, statesAlong,
} from './_training-hints.js';
import {
  ensureTrainingStyle, CubeDriver, keyToMove, keysBusy, sheetRegistry, notationContent, movesWord, reveal, navOnce,
  reducedMotion,
} from './_training-common.js';

function notFound(el, ctx, stageId) {
  const orient = stageId === 'orient';
  const go = navOnce(ctx);
  mount(el, h('div', { class: 'empty stack trn-empty', 'data-state': 'not-found' },
    h('div', { class: 'emoji', 'aria-hidden': 'true' }, orient ? '✋' : '🤔'),
    h('div', { class: 'h2' }, orient ? 'Это тренировать не нужно' : 'Такого этапа нет'),
    h('p', { class: 'muted' }, orient
      ? 'Как держать кубик — это не отдельный этап: жёлтый центр сверху, белый снизу. Выберите этап для тренировки.'
      : 'Возможно, ссылка устарела. Выберите этап из списка — их восемь, от ромашки до последних углов.'),
    h('button', {
      class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'to-train',
      onclick: () => { haptic.light(); go('/train', { replace: true }); },
    }, 'К списку этапов')));
  ctx.setTitle('Тренировка');
}

export default {
  title: 'Тренировка',

  async mount(el, ctx) {
    ensureTrainingStyle();
    const stageId = ctx.params.stage;
    const info = stageInfo(stageId);
    if (!info) {
      notFound(el, ctx, stageId);
      return () => {};
    }
    ctx.setTitle(`Тренировка: ${info.title}`);

    const number = PRACTICE_STAGES.findIndex((s) => s.id === stageId) + 1;
    const next = nextStage(stageId);
    const lesson = LESSONS.find((l) => l.stage === stageId) || null;
    const sheets = sheetRegistry();
    const timers = new Set();
    const go = navOnce(ctx);
    let destroyed = false;

    // ---------- задача (сохраняется в сессии: можно сходить в урок и вернуться) ----------
    const store = (ctx.session.practice = ctx.session.practice || {});
    function newTask() {
      const p = practiceState(stageId);
      // by[i] — кто сделал i-й ход: 'self' (человек) или 'shown' (показал кубик).
      const task = { start: p.state, history: [], by: [], counted: false, known: [] };
      const first = planStage(task.start, stageId);
      if (first.steps.length) task.known.push({ start: task.start, steps: first.steps, kind: first.kind, message: first.message });
      return task;
    }
    let task = store[stageId];
    // Вернулись к уже выполненной задаче — сразу новая, чтобы было что тренировать.
    const finished = task && Array.isArray(task.history) && typeof task.start === 'string'
      && stageDone(statesAlong(task.start, task.history).pop(), stageId);
    if (!task || finished || typeof task.start !== 'string' || !Array.isArray(task.history)) {
      task = newTask();
      store[stageId] = task;
    }
    if (!Array.isArray(task.by) || task.by.length !== task.history.length) task.by = task.history.map(() => 'self');
    if (!Array.isArray(task.known)) task.known = [];
    let states = statesAlong(task.start, task.history);

    // ---------- состояние экрана ----------
    let hint = null; // { level, plan, track: { states, moves, pos, half } }
    let playing = null; // { stop, i, n, label }
    let done = false;
    let solvedBy = 'self'; // 'shown' — запущено «Показать решение»
    let doneHow = 'self'; // как выполнен этап: 'self' | 'shown' (решение) | 'helped' (больше половины ходов показано)

    // ---------- разметка ----------
    const root = h('div', { class: 'trn-screen prc', 'data-stage': stageId });
    mount(el, root);

    const reminder = stageReminder(stageId);
    const practicedEl = h('span', { class: 'tiny muted', 'data-role': 'practiced' });
    function renderPracticed() {
      const n = Number(getProgress().practice?.[stageId]) || 0;
      practicedEl.textContent = n > 0 ? `тренировок: ${n}` : '';
      practicedEl.dataset.practiced = String(n);
    }
    renderPracticed();
    root.appendChild(h('section', { class: 'card prc-goal', 'aria-label': 'Цель этапа' },
      h('div', { class: 'prc-goal-head' },
        h('span', { class: 'badge' }, `Этап ${number} из ${PRACTICE_STAGES.length}`),
        practicedEl),
      // Название этапа — и здесь: в шапке на узком экране (своя кнопка «Назад») оно обрезается.
      h('h2', { class: 'prc-goal-name', 'data-role': 'stage-name' }, info.title),
      h('p', { class: 'prc-goal-text' }, info.goal),
      reminder && reminder.algs ? reminder.algs.map((a) => h('p', { class: 'prc-reminder' },
        `${a.name}: `, h('span', { class: 'alg-text' }, a.moves))) : null,
      reminder && reminder.text ? h('p', { class: 'prc-reminder' }, reminder.text) : null));

    const { stage: cubeStage, cube } = createCube(root, { state: states[states.length - 1], interactive: true });
    cubeStage.classList.add('trn-cube');
    const driver = new CubeDriver(cube, states[states.length - 1]);
    const tipEl = h('p', { class: 'trn-cube-tip' }, 'Кубик можно поворачивать пальцем');
    root.appendChild(tipEl);

    const countEl = h('div', { class: 'trn-count', 'aria-live': 'polite', 'data-role': 'count' });
    cubeStage.appendChild(countEl);
    const undoBtn = h('button', {
      class: 'btn btn-secondary trn-btn', type: 'button', 'data-act': 'undo', onclick: () => undo(),
    }, icon('undo'), 'Отменить');
    const resetBtn = h('button', {
      class: 'btn btn-secondary trn-btn', type: 'button', 'data-act': 'reset', onclick: () => restart(),
    }, icon('replay'), 'Сначала');
    root.appendChild(h('div', { class: 'trn-bar' }, undoBtn, resetBtn));

    // Следующий ход подсказки — прямо над панелью: не нужно листать к карточке и обратно.
    const nextEl = h('div', { class: 'prc-next', 'data-role': 'next-move', role: 'group', hidden: true });
    root.appendChild(nextEl);

    const pad = movePad({ onMove: (m) => userMove(m), rotations: true });
    pad.classList.add('trn-pad');
    root.appendChild(pad);

    const bottom = h('div', { class: 'stack-sm', 'data-role': 'bottom' });
    root.appendChild(bottom);

    const solutionBtn = h('button', {
      class: 'btn btn-secondary', type: 'button', 'data-act': 'solution', onclick: () => showSolution(),
    }, icon('eye'), 'Показать решение');
    const newBtn = h('button', {
      class: 'btn btn-secondary', type: 'button', 'data-act': 'new', onclick: () => newTaskClick(),
    }, icon('shuffle'), 'Новая задача');
    const actions = h('div', { class: 'trn-actions', 'data-role': 'actions' }, solutionBtn, newBtn);
    root.appendChild(actions);
    const lessonBtn = lesson ? h('button', {
      class: 'btn btn-ghost prc-lesson', type: 'button', 'data-act': 'lesson',
      onclick: () => { haptic.light(); go(`/learn/${lesson.id}`); },
    }, icon('book'), `Урок «${lesson.title}»`) : null;
    if (lessonBtn) root.appendChild(lessonBtn);

    ctx.setActions([h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Как читать ходы', title: 'Как читать ходы',
      'data-act': 'notation',
      onclick: () => { haptic.light(); sheets.open((close) => notationContent(close), { label: 'Как читать ходы' }); },
    }, icon('info'))]);

    // ---------- отрисовка ----------
    function current() {
      return states[states.length - 1];
    }

    function setBusy(on) {
      for (const b of pad.querySelectorAll('button')) b.disabled = on;
      pad.setAttribute('aria-disabled', on ? 'true' : 'false');
      undoBtn.disabled = on || task.history.length === 0;
      resetBtn.disabled = on || task.history.length === 0;
      solutionBtn.disabled = on || done;
      newBtn.disabled = on;
    }

    function renderCount() {
      const n = countMoves(task.history);
      countEl.replaceChildren(h('span', { class: 'muted' }, 'Ходов: '), String(n));
      countEl.setAttribute('aria-label', `Сделано ${movesWord(n)}`);
      undoBtn.disabled = Boolean(playing) || task.history.length === 0;
      resetBtn.disabled = Boolean(playing) || task.history.length === 0;
    }

    function arrowsOn() {
      return getSettings().arrows !== false;
    }

    function renderArrow() {
      if (hint && hint.level === 2 && !playing && arrowsOn()) {
        const t = hint.track;
        const m = t.half || t.moves[t.pos];
        cube.showArrow(m || null);
      } else {
        cube.showArrow(null);
      }
    }

    function stepMovesLeft() {
      const t = hint.track;
      const rest = t.moves.slice(t.pos);
      if (t.half && rest.length) rest[0] = t.half;
      return rest;
    }

    function chipsFor(step) {
      const t = hint.track;
      // Части шага (например, «Подведите угол» и «Пиф-паф ×1») — с подписями.
      const parts = step.parts && step.parts.length ? step.parts : [{ label: '', from: 0, to: step.moves.length }];
      return parts.map((p) => h('div', { class: 'prc-part' },
        p.label ? h('span', { class: 'prc-part-label' }, p.label) : null,
        h('div', { class: 'trn-chips', role: 'list' }, step.moves.slice(p.from, p.to).map((m, k) => {
          const i = p.from + k;
          const chip = moveChip(m, { role: 'listitem', 'aria-label': `Ход ${i + 1}: ${m}` });
          if (i < t.pos) chip.classList.add('done');
          if (i === t.pos) chip.classList.add('current');
          return chip;
        }))));
    }

    /** Подпись части шага, в которой сейчас ход pos («Ребро влево», «Пиф-паф ×3»…). */
    function partLabel(step, pos) {
      const p = (step.parts || []).find((x) => pos >= x.from && pos < x.to);
      return p && p.label ? p.label : '';
    }

    /** Полоска над панелью: текущий ход подсказки крупно, за ним — ещё до трёх. */
    function renderNext() {
      const t = hint && hint.level === 2 && !playing && !done ? hint.track : null;
      const step = t ? hint.plan.steps[0] : null;
      const left = step ? stepMovesLeft() : [];
      if (!left.length) {
        nextEl.hidden = true;
        nextEl.replaceChildren();
        nextEl.removeAttribute('aria-label');
        tipEl.hidden = false;
        return;
      }
      nextEl.hidden = false;
      // Подсказка «кубик можно поворачивать пальцем» уступает место: на маленьком экране
      // кубик, ход и панель должны поместиться вместе.
      tipEl.hidden = true;
      const cur = moveChip(left[0], { 'data-role': 'next-chip' });
      cur.classList.add('current', 'prc-next-cur');
      const after = left.slice(1, 4);
      const pos = Math.min(t.pos + 1, t.moves.length);
      const top = t.half ? 'ещё раз' : partLabel(step, t.pos);
      mount(nextEl,
        cur,
        after.length ? h('span', { class: 'prc-next-rest', 'aria-hidden': 'true' },
          h('span', { class: 'prc-next-arrow' }, '→'),
          ...after.map((m) => moveChip(m)),
          left.length > 4 ? h('span', { class: 'prc-next-more' }, '…') : null) : null,
        h('span', { class: 'prc-next-info' },
          top ? h('span', { class: 'prc-next-part' }, top) : null,
          h('span', { class: 'prc-next-count', 'data-role': 'next-count' }, `${pos} из ${t.moves.length}`)));
      nextEl.setAttribute('aria-label', `Следующий ход подсказки: ${left[0]}${t.half ? ', ещё раз' : ''}. Ход ${pos} из ${t.moves.length}`);
    }

    function renderBottom() {
      if (destroyed) return;
      renderNext();
      actions.hidden = done && !playing;
      // После успеха урок предлагает карточка «Получилось!» — второй такой кнопки не нужно.
      if (lessonBtn) lessonBtn.hidden = done && !playing;
      if (playing) {
        const pct = Math.round((playing.i / Math.max(1, playing.n)) * 100);
        mount(bottom, h('div', { class: 'card prc-hint', 'data-state': 'playing' },
          h('div', { class: 'trn-label' }, playing.label),
          h('div', { class: 'prc-playing' },
            h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(playing.n), 'aria-valuenow': String(playing.i) },
              h('i', { style: { width: pct + '%' } })),
            h('span', { class: 'small muted', 'data-role': 'play-count' }, `${playing.i} из ${playing.n}`)),
          h('button', {
            class: 'btn btn-secondary btn-block', type: 'button', 'data-act': 'stop',
            onclick: () => { if (playing) { playing.stop = true; haptic.light(); } },
          }, icon('pause'), 'Остановить')));
        renderArrow();
        return;
      }
      if (done) {
        const n = countMoves(task.history);
        const last = !next;
        const heading = doneHow === 'shown' ? 'Решение показано 👀' : doneHow === 'helped' ? 'Готово, с подсказкой 👍' : 'Получилось! 🎉';
        const text = doneHow === 'shown'
          ? `Этап «${info.title}» выполнен по показу, поэтому в тренировки не засчитан. Теперь попробуйте сами — на новой задаче.`
          : doneHow === 'helped'
            ? `Этап «${info.title}» выполнен, но большую часть ходов показала подсказка — в тренировки не засчитан. Попробуйте сами на новой задаче.`
            : `Этап «${info.title}» выполнен: ${movesWord(n)}.${last ? ' Это был последний этап — кубик собран!' : ''}`;
        mount(bottom, h('section', { class: 'card prc-success', 'data-state': 'success', 'data-how': doneHow, 'aria-live': 'polite' },
          h('div', { class: 'h2' }, heading),
          h('p', { class: 'muted', style: { margin: 0 } }, text),
          h('button', {
            class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'again', onclick: () => newTaskClick(),
          }, icon('shuffle'), 'Ещё задачу'),
          h('div', { class: 'trn-actions' },
            next
              ? h('button', {
                class: 'btn btn-secondary', type: 'button', 'data-act': 'next',
                onclick: () => { haptic.light(); go(`/practice/${next.id}`, { replace: true }); },
              }, 'Следующий этап', icon('next'))
              : h('button', {
                class: 'btn btn-secondary', type: 'button', 'data-act': 'play',
                onclick: () => { haptic.light(); go('/play', { replace: true }); },
              }, icon('cube'), 'Собрать целиком'),
            lesson
              ? h('button', {
                class: 'btn btn-secondary', type: 'button', 'data-act': 'lesson-success',
                onclick: () => { haptic.light(); go(`/learn/${lesson.id}`); },
              }, icon('book'), 'Урок по этапу')
              : null)));
        renderArrow();
        return;
      }
      if (!hint || hint.level === 0) {
        mount(bottom, h('button', {
          class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'hint', onclick: () => showHint(),
        }, icon('bulb'), 'Подсказка'));
        renderArrow();
        return;
      }
      const { plan } = hint;
      const step = plan.steps[0];
      const card = h('section', { class: 'card prc-hint', 'data-state': `hint-${hint.level}`, 'data-kind': plan.kind, 'aria-live': 'polite' });
      const afterStep = Boolean(step) && (hint.replanned === 'step' || hint.replanned === 'shown');
      // После пройденного шага «всё идёт как надо» — одной строкой вместе с «Шаг сделан 👍»,
      // а не вторым сообщением «вы в середине шага» над ней.
      const calm = afterStep && plan.brief && (plan.kind === 'continue' || plan.kind === 'corners');
      if (plan.message && !calm) {
        const warn = plan.kind === 'repair' || plan.kind === 'error' || plan.kind === 'turned';
        card.appendChild(h('div', { class: `callout ${warn ? 'warn' : 'tip'}`, 'data-role': 'plan-message' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, plan.kind === 'turned' ? '🔄' : warn ? '🛠️' : '💡'),
          h('div', { class: 'small' }, plan.message)));
      }
      if (afterStep) {
        card.appendChild(h('p', { class: 'prc-done-note', 'data-role': 'step-done' },
          hint.replanned === 'step' ? 'Шаг сделан 👍' : 'Шаг показан 👍',
          calm ? ` ${plan.brief}` : '',
          ' Вот что дальше.'));
      }
      const replanText = {
        move: 'Вы сделали другой ход — подсказка пересчитана.',
        undo: 'Ход отменён — подсказка пересчитана.',
        'undo-many': 'Ходы отменены — подсказка пересчитана.',
      }[hint.replanned];
      if (step && replanText && !plan.message) {
        card.appendChild(h('p', { class: 'prc-replan', 'data-role': 'replanned' }, replanText));
      }
      if (step) {
        card.appendChild(h('div', { class: 'trn-label' }, 'Следующий шаг'));
        card.appendChild(h('div', { class: 'h3', 'data-role': 'step-title' }, step.title));
        card.appendChild(h('p', { class: 'muted', style: { margin: 0 } }, step.goal));
      }
      if (step && hint.level === 1) {
        card.appendChild(h('button', {
          class: 'btn btn-primary btn-block', type: 'button', 'data-act': 'hint-moves', onclick: () => showHintMoves(),
        }, icon('eye'), 'Показать ходы'));
      }
      if (step && hint.level === 2) {
        card.appendChild(h('div', { class: 'stack-sm', 'data-role': 'hint-moves' }, chipsFor(step)));
        const t = hint.track;
        if (t.half && t.moves[t.pos]) {
          // На панели только четверти: R2 — это два нажатия R (или два R').
          card.appendChild(h('p', { class: 'prc-replan', 'data-role': 'half' },
            `Половина хода ${t.moves[t.pos]} сделана — нажмите ${t.half} ещё раз.`));
        }
        if (step.explain) card.appendChild(h('p', { class: 'prc-explain' }, step.explain));
        card.appendChild(h('button', {
          class: 'btn btn-primary btn-block', type: 'button', 'data-act': 'hint-play', onclick: () => playHint(),
        }, icon('play'), 'Показать на кубике'));
      }
      if (plan.undo > 0) {
        card.appendChild(h('button', {
          class: 'btn btn-secondary btn-block', type: 'button', 'data-act': 'undo-k',
          onclick: () => undoMany(plan.undo),
        }, icon('undo'), plan.undo === 1 ? 'Отменить последний ход' : `Отменить последние ${movesWord(plan.undo)}`));
      }
      card.appendChild(h('button', {
        class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'hint-hide',
        onclick: () => { hint = null; haptic.light(); renderBottom(); },
      }, 'Скрыть подсказку'));
      mount(bottom, card);
      renderArrow();
    }

    function renderAll() {
      renderCount();
      setBusy(Boolean(playing));
      renderBottom();
    }

    // ---------- ходы ----------
    function makeTrack(plan) {
      const step = plan.steps[0];
      const moves = step ? step.moves.slice() : [];
      return { moves, states: statesAlong(current(), moves), pos: 0, half: null };
    }

    /**
     * Человек пошёл своим путём (или отменил ход): подсказка не исчезает, а пересчитывается
     * для нового положения на той же ступени лестницы. Этап уже выполнен — подсказка не нужна.
     */
    function replan(reason = 'move', level = hint && hint.level, force = false) {
      if (!hint && !force) return;
      const plan = computePlan();
      if (plan.kind === 'done' || (!plan.steps.length && plan.kind !== 'error')) {
        hint = null;
        return;
      }
      hint = { level, plan, track: makeTrack(plan), replanned: reason };
    }

    /** Человек сделал ход: идёт ли он по подсказке? → 'step', если этим ходом шаг пройден. */
    function followHint(m) {
      if (!hint) return null;
      const t = hint.track;
      const now = current();
      const planned = t.moves[t.pos];
      let onTrack = false;
      if (t.half) {
        if (m === t.half && now === t.states[t.pos + 1]) {
          t.half = null;
          t.pos += 1;
          onTrack = true;
        }
      } else if (planned && now === t.states[t.pos + 1]) {
        t.pos += 1;
        onTrack = true;
      } else if (planned && planned.endsWith('2') && (m === planned[0] || m === planned[0] + "'")) {
        t.half = m;
        onTrack = true;
      }
      if (!onTrack) {
        replan('move');
        return null;
      }
      hint.replanned = false;
      if (t.pos >= t.moves.length) {
        // Шаг пройден: лестница начинается заново со следующего шага — сначала только цель.
        if (stageDone(now, stageId)) hint = null;
        else replan('step', 1);
        return 'step';
      }
      return null;
    }

    /** Отменили ход: если это был ход по подсказке — шаг назад по ней, иначе пересчёт. */
    function unfollowHint() {
      if (!hint) return;
      const t = hint.track;
      const now = current();
      if (t.half && now === t.states[t.pos]) t.half = null;
      else if (!t.half && t.pos > 0 && now === t.states[t.pos - 1]) t.pos -= 1;
      else replan('undo');
    }

    function applyMoveNow(m, duration, by = 'self') {
      task.history.push(m);
      task.by.push(by);
      const p = driver.move(m, duration);
      states.push(driver.state);
      return p;
    }

    function afterAnimation(ok) {
      if (destroyed || !ok) return;
      if (driver.idle && !playing) checkDone();
    }

    function userMove(m) {
      if (playing || destroyed) return;
      solvedBy = 'self';
      // Много нажатий подряд — ускоряем анимацию, чтобы кубик не отставал.
      const fast = driver.pending >= 2 ? 110 : undefined;
      applyMoveNow(m, fast).then(afterAnimation);
      if (done && !stageDone(current(), stageId)) done = false;
      const stepped = followHint(m);
      renderCount();
      renderBottom();
      // Шаг пройден — карточка с «Шаг сделан 👍» и целью следующего шага должна быть видна.
      if (stepped && hint) reveal(bottom.firstElementChild);
    }

    function undo() {
      if (playing || destroyed) return;
      if (!task.history.length) {
        toast('Отменять пока нечего');
        return;
      }
      haptic.light();
      const m = task.history.pop();
      task.by.pop();
      states.pop();
      const fast = driver.pending >= 2 ? 110 : undefined;
      driver.move(invertMove(m), fast).then(afterAnimation);
      if (done && !stageDone(current(), stageId)) done = false;
      unfollowHint();
      renderCount();
      renderBottom();
    }

    function undoMany(k) {
      if (playing || destroyed) return;
      haptic.medium();
      let undone = 0;
      for (let i = 0; i < k && task.history.length; i++) {
        const m = task.history.pop();
        task.by.pop();
        states.pop();
        driver.move(invertMove(m), 160).then(afterAnimation);
        undone += 1;
      }
      // Кубик снова «целый» — подсказка сразу показывает, что делать дальше.
      replan(undone > 1 ? 'undo-many' : 'undo');
      renderCount();
      renderBottom();
    }

    function restart() {
      if (playing) return;
      haptic.medium();
      task.history = [];
      task.by = [];
      states = [task.start];
      driver.setState(task.start);
      hint = null;
      done = false;
      renderAll();
      toast('Кубик вернулся к началу задачи');
    }

    function newTaskClick() {
      if (playing) return;
      haptic.medium();
      task = newTask();
      store[stageId] = task;
      states = [task.start];
      driver.setState(task.start);
      hint = null;
      done = false;
      solvedBy = 'self';
      renderAll();
      reveal(cubeStage, 'center');
    }

    /**
     * Как выполнен этап: 'shown' — «Показать решение», 'helped' — больше половины ходов задачи
     * сделал показ («Показать на кубике»), иначе 'self'. В тренировки засчитывается только 'self'.
     */
    function solvedHow() {
      if (solvedBy === 'shown') return 'shown';
      const shown = task.by.filter((b) => b === 'shown').length;
      return shown * 2 > task.by.length ? 'helped' : 'self';
    }

    function checkDone() {
      if (destroyed || playing || !driver.idle) return;
      const now = stageDone(current(), stageId);
      if (now && !done) {
        done = true;
        hint = null;
        doneHow = solvedHow();
        if (doneHow === 'self') {
          haptic.success();
          if (!task.counted) {
            task.counted = true;
            countPractice(stageId);
            renderPracticed();
          }
          celebrate();
        } else {
          haptic.light();
        }
        renderAll();
        reveal(bottom.firstElementChild);
      } else if (!now && done) {
        done = false;
        renderAll();
      } else {
        setBusy(false);
      }
    }

    // ---------- подсказки ----------
    function computePlan() {
      const plan = planStage(current(), stageId, {
        history: { states, moves: task.history },
        known: task.known,
      });
      if (plan.steps.length) {
        task.known.push({ start: current(), steps: plan.steps, kind: plan.kind, message: plan.message });
        if (task.known.length > 6) task.known.splice(0, task.known.length - 6);
      }
      return plan;
    }

    function showHint() {
      if (playing) return;
      haptic.light();
      const plan = computePlan();
      if (plan.kind === 'done') {
        checkDone();
        return;
      }
      hint = { level: 1, plan, track: makeTrack(plan) };
      renderBottom();
      reveal(bottom.firstElementChild);
    }

    function showHintMoves() {
      if (!hint) return;
      haptic.light();
      hint.level = 2;
      hint.replanned = false;
      renderBottom();
      // Кубик со стрелкой, полоска со следующим ходом и панель — вместе на экране.
      showRange(cubeStage, pad, 'end');
    }

    /**
     * Прокрутить страницу так, чтобы было видно от верха first до низа last (под шапкой).
     * Не помещается — прижимаем к низу экрана низ last (prefer 'end') или к шапке верх first.
     */
    function showRange(first, last, prefer = 'end') {
      if (!first || !last || !first.isConnected || !last.isConnected) return;
      const top = first.getBoundingClientRect().top;
      const bottomEdge = last.getBoundingClientRect().bottom;
      const bar = document.querySelector('.topbar');
      const head = (bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0) + 6;
      const foot = window.innerHeight - 8;
      let dy = 0;
      if (bottomEdge - top <= foot - head) {
        if (bottomEdge > foot) dy = bottomEdge - foot;
        else if (top < head) dy = top - head;
      } else {
        dy = prefer === 'end' ? bottomEdge - foot : top - head;
      }
      if (Math.abs(dy) < 2) return;
      try {
        window.scrollBy({ top: dy, behavior: reducedMotion() ? 'auto' : 'smooth' });
      } catch {
        window.scrollBy(0, dy);
      }
    }

    function sleep(ms) {
      return new Promise((resolve) => {
        const t = setTimeout(() => { timers.delete(t); resolve(); }, ms);
        timers.add(t);
      });
    }

    function showProgress(i, n) {
      const counter = bottom.querySelector('[data-role="play-count"]');
      if (counter) counter.textContent = `${i} из ${n}`;
      const bar = bottom.querySelector('.progress');
      if (bar) {
        bar.setAttribute('aria-valuenow', String(i));
        bar.firstElementChild.style.width = Math.round((i / n) * 100) + '%';
      }
    }

    /** Проиграть ходы на кубике. nextHint — после показа шага сразу цель следующего шага. */
    async function play(list, label, { nextHint = false } = {}) {
      if (!list.length || playing) return;
      playing = { stop: false, i: 0, n: list.length, label };
      setBusy(true);
      renderBottom();
      // Показ смотрят на кубике: он должен быть на экране (кнопку нажали внизу, под панелью).
      showRange(cubeStage, bottom, 'start');
      const dur = moveDuration();
      let finished = false;
      for (let i = 0; i < list.length; i++) {
        if (!playing || playing.stop || destroyed) break;
        playing.i = i;
        // eslint-disable-next-line no-await-in-loop
        const ok = await applyMoveNow(list[i], dur, 'shown');
        renderCount();
        if (!ok || destroyed) break;
        playing.i = i + 1;
        showProgress(i + 1, list.length);
        if (i === list.length - 1) finished = true;
        // eslint-disable-next-line no-await-in-loop
        else await sleep(70);
      }
      if (destroyed) return;
      playing = null;
      hint = null;
      if (nextHint && finished && !stageDone(current(), stageId)) replan('shown', 1, true);
      setBusy(false);
      renderAll();
      checkDone();
    }

    function playHint() {
      if (!hint || playing) return;
      haptic.light();
      const rest = stepMovesLeft();
      play(rest, `Показываю шаг «${hint.plan.steps[0].title}»`, { nextHint: true });
    }

    function showSolution() {
      if (playing || done) return;
      haptic.light();
      const plan = computePlan();
      if (plan.kind === 'done') {
        checkDone();
        return;
      }
      if (!plan.steps.length) {
        toast(plan.message || 'Не получилось подобрать решение. Нажмите «Сначала».');
        return;
      }
      solvedBy = 'shown';
      play(planMoves(plan.steps), 'Показываю решение этапа');
    }

    // ---------- клавиатура на компьютере ----------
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
      if (playing) return;
      haptic.light();
      userMove(m);
    };
    document.addEventListener('keydown', onKey);

    // Облако Telegram синхронизируется позже открытия экрана: «тренировок: N» — по нему.
    const offProgress = onChange((key) => {
      if (key === 'progress' && !destroyed && ctx.isActive()) renderPracticed();
    });

    renderAll();
    if (stageDone(current(), stageId)) {
      done = true;
      doneHow = solvedHow();
      renderAll();
    }

    return () => {
      destroyed = true;
      offProgress();
      if (playing) playing.stop = true;
      document.removeEventListener('keydown', onKey);
      for (const t of timers) clearTimeout(t);
      timers.clear();
      sheets.closeAll();
      cube.destroy();
    };
  },
};
