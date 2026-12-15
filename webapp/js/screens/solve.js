// Экран «Сборка» (/solve?mode=learn|fast): человек держит свой перемешанный кубик, а
// помощник ведёт его ход за ходом до собранного кубика и по пути объясняет метод.
//
// Откуда кубик: ctx.session.cube = {state, source} (экраны ввода) → ?resume=1 (сохранённая
// сборка 'solveSession') → последний сохранённый кубик (loadCube). Прогресс пишется в
// 'solveSession' после каждого хода, поэтому закрытое приложение продолжает с того же места.

import { h, mount, icon, sheet, celebrate, plural, renderMarkup, switchRow, listButton } from '../core/ui.js';
import { haptic, setClosingConfirmation } from '../core/telegram.js';
import { get, set, loadCube, countSolve, getSettings } from '../core/storage.js';
import { CubePlayer, createCube, moveChip } from '../core/widgets.js';
import { validateState } from '../cube/validate.js';
import { applyMove, applyMoves, invertMove, invertMoves, isRotation, isSolved } from '../cube/model.js';
import { warmUpFast, solveFastAsync } from '../cube/fast-client.js';
import { ALGORITHM_BY_ID } from '../content/algorithms.js';
import {
  SESSION_KEY, IDLE_CAP_MS, STEPPER, stepperIndex, lessonForStage, lessonTitle, makePlan, partInfo,
  focusText, moveWords, holdOf, colorWord, formatDuration, lowerFirst, pickInput, savedFastMoves,
  remainingText, autoDelay, splitGoal, hasProgress, locateInPlan,
} from './_solve-plan.js';
import { injectSolveStyle } from './_solve-style.js';

const TIP_KEY = 'solveTipSeen';
const TRY_WORDS = 'Ходы скрыты. Добейтесь цели шага, а если застрянете — откройте подсказку ниже.';
/** Меньше этого кубик не сжимаем: лучше пусть страница прокручивается. */
const CUBE_MIN = 150;
const CUBE_MAX = 300;
/** Если с лентой ходов кубик выходит меньше этого — ленту прячем (крупный ход и так внизу). */
const CUBE_COMFORT = 180;
const SMALL_MEDIA = '(max-width: 359px), (max-height: 700px)';

export default {
  title: 'Собираем кубик',

  async mount(el, ctx) {
    injectSolveStyle();
    const root = h('div', { class: 'slv' });
    mount(el, root);

    // ---------- жизненный цикл ----------
    const life = {
      destroyed: false, timers: new Set(), sheet: null, player: null, cubes: [], wake: null, listeners: [],
    };
    const alive = () => !life.destroyed && ctx.isActive();
    const later = (fn, ms) => {
      const t = setTimeout(() => {
        life.timers.delete(t);
        if (!life.destroyed) fn();
      }, ms);
      life.timers.add(t);
      return t;
    };
    const cancel = (t) => {
      if (!t) return;
      clearTimeout(t);
      life.timers.delete(t);
    };
    const wait = (ms) => new Promise((resolve) => later(resolve, ms));
    const listen = (target, type, fn, opts) => {
      target.addEventListener(type, fn, opts);
      life.listeners.push(() => target.removeEventListener(type, fn, opts));
    };
    let onCleanup = null; // уборка активного режима сборки (дописать время и т. п.)

    function openSheet(content, label) {
      closeSheet();
      haptic.select();
      const s = sheet(content, {
        label,
        onClose: () => {
          if (life.sheet === s) life.sheet = null;
          if (!life.destroyed && life.onSheet) life.onSheet(false);
        },
      });
      life.sheet = s;
      if (life.onSheet) life.onSheet(true);
      return s;
    }
    function closeSheet() {
      if (life.sheet) {
        const s = life.sheet;
        life.sheet = null;
        s.close();
      }
    }
    function destroyCubes() {
      if (life.player) {
        life.player.destroy();
        life.player = null;
      }
      for (const c of life.cubes.splice(0)) {
        try { c.destroy(); } catch { /* уже убран */ }
      }
    }

    const cleanup = () => {
      if (life.destroyed) return;
      if (onCleanup) {
        try { onCleanup(); } catch (e) { console.error(e); }
      }
      life.destroyed = true;
      for (const t of life.timers) clearTimeout(t);
      life.timers.clear();
      for (const off of life.listeners.splice(0)) off();
      closeSheet();
      destroyCubes();
      releaseWake();
      setClosingConfirmation(false);
      delete root.__slv;
    };

    // ---------- экран не гаснет, пока человек крутит кубик ----------
    async function keepAwake() {
      if (life.wake || life.destroyed || document.visibilityState !== 'visible') return;
      try {
        if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
        const lock = await navigator.wakeLock.request('screen');
        if (life.destroyed) { lock.release().catch(() => {}); return; }
        life.wake = lock;
        lock.addEventListener('release', () => { if (life.wake === lock) life.wake = null; });
      } catch { /* нет разрешения или не поддерживается — не страшно */ }
    }
    function releaseWake() {
      const lock = life.wake;
      life.wake = null;
      if (lock) lock.release().catch(() => {});
    }

    const go = (path, query) => {
      haptic.light();
      closeSheet();
      ctx.navigate(path, query ? { query } : undefined);
    };

    // ---------- простые состояния: нет кубика, ошибка, ожидание ----------
    function showMessage({ emoji, title, text, extra = null, buttons = [] }) {
      destroyCubes();
      ctx.setActions([]);
      mount(root, h('div', { class: 'slv-empty', role: 'region', 'aria-label': title },
        h('div', { class: 'slv-emoji', 'aria-hidden': 'true' }, emoji),
        h('h2', { class: 'h2' }, title),
        text ? h('p', { class: 'muted' }, text) : null,
        extra,
        h('div', { class: 'stack-sm mt' }, buttons.map((b, i) => h('button', {
          class: `btn btn-block ${i === 0 ? 'btn-primary btn-lg' : (b.ghost ? 'btn-ghost' : 'btn-secondary')}`,
          type: 'button',
          'data-action': b.id || null,
          onclick: b.onClick,
        }, b.label)))));
    }

    const choice = pickInput({
      sessionCube: ctx.session && ctx.session.cube,
      query: ctx.query || {},
      saved: get(SESSION_KEY, null),
      savedCube: loadCube(),
    });

    if (!choice) {
      ctx.setTitle('Сборка');
      showMessage({
        emoji: '🧩',
        title: 'Сначала покажите кубик',
        text: 'Чтобы подсказывать ходы, мне нужно знать, как сейчас выглядит ваш кубик. Это займёт пару минут.',
        buttons: [
          { id: 'to-cube', label: 'Показать мой кубик', onClick: () => go('/cube') },
          { id: 'to-learn', label: 'Сначала посмотреть уроки', ghost: true, onClick: () => go('/learn') },
        ],
      });
      return cleanup;
    }

    const mode = choice.mode;
    ctx.setTitle(mode === 'fast' ? 'Быстрая сборка' : 'Собираем кубик');

    const check = validateState(choice.state);
    if (!check.ok) {
      haptic.warning();
      const errors = check.errors || [];
      showMessage({
        emoji: '🔍',
        title: 'В кубике есть ошибка',
        text: 'Так собрать не получится: похоже, какой-то цвет введён неточно.',
        extra: errors.length ? h('div', { class: 'callout warn slv-errors' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '⚠️'),
          h('span', {}, errors[0].message,
            errors.length > 1 ? h('span', { class: 'muted' }, ` И ещё ${errors.length - 1} ${plural(errors.length - 1, 'замечание', 'замечания', 'замечаний')}.`) : null)) : null,
        buttons: [
          { id: 'fix', label: 'Исправить цвета', onClick: () => go('/cube/manual') },
          { id: 'to-cube', label: 'Показать кубик заново', onClick: () => go('/cube') },
        ],
      });
      return cleanup;
    }

    if (isSolved(choice.state)) {
      showMessage({
        emoji: '🎉',
        title: 'Кубик уже собран',
        text: 'Перемешайте его и покажите мне снова — и соберём вместе.',
        buttons: [
          { id: 'to-cube', label: 'Показать кубик', onClick: () => go('/cube') },
          { id: 'to-timer', label: 'Засечь время', onClick: () => go('/timer') },
        ],
      });
      return cleanup;
    }

    if (choice.saved && choice.saved.finished) {
      showMessage({
        emoji: '✅',
        title: 'Этот кубик вы уже собрали',
        text: 'Последняя сборка закончена. Перемешайте кубик и покажите его снова — соберём ещё раз.',
        buttons: [
          { id: 'to-cube', label: 'Показать новый кубик', onClick: () => go('/cube') },
          { id: 'again', label: 'Пройти эту сборку ещё раз', onClick: () => { haptic.light(); prepare(true); } },
        ],
      });
      return cleanup;
    }

    prepare(false);
    return cleanup;

    // ---------- подготовка плана ----------
    function prepare(fresh) {
      const saved = fresh ? null : choice.saved;
      if (mode === 'learn') {
        const plan = makePlan('learn', choice.state);
        if (!plan.ok) return showPlanError(plan.error);
        if (!plan.steps.length) return showMessage({ emoji: '🎉', title: 'Кубик уже собран', text: 'Здесь нечего крутить — всё на своих местах.', buttons: [{ id: 'to-cube', label: 'Показать кубик', onClick: () => go('/cube') }] });
        return resumeOrStart(plan, saved);
      }
      const known = savedFastMoves(saved, choice.state);
      if (known) return resumeOrStart(makePlan('fast', choice.state, known), saved);
      // Ходы прежнего решения потерялись, а человек уже крутил кубик: новое решение начнётся
      // с другого места, чем его кубик. Честно говорим об этом.
      if (hasProgress(saved)) return showResumeLost();
      runFast(saved);
      return null;
    }

    /**
     * Продолжить с сохранённого хода, только если он ведёт к тому же положению кубика, что
     * было у человека (план мог измениться после обновления приложения).
     */
    function resumeOrStart(plan, saved) {
      if (!hasProgress(saved) || typeof saved.current !== 'string') return startGuide(plan, saved);
      const at = locateInPlan(plan, saved.current, saved);
      if (!at) return showResumeLost();
      return startGuide(plan, { ...saved, ...at });
    }

    function showResumeLost() {
      haptic.warning();
      showMessage({
        emoji: '🧭',
        title: 'Не получилось продолжить с того же места',
        text: 'Сохранённая сборка не сходится с подсказками. Если вы уже крутили кубик — покажите его заново, и соберём с нового положения.',
        buttons: [
          { id: 'to-cube', label: 'Показать кубик заново', onClick: () => go('/cube') },
          { id: 'restart-all', label: 'Я не крутил — начать сначала', onClick: () => { haptic.light(); prepare(true); } },
        ],
      });
    }

    function showPlanError(error) {
      haptic.warning();
      showMessage({
        emoji: '🔍',
        title: 'Не получилось найти решение',
        text: error || 'Похоже, цвета введены неточно. Проверьте кубик ещё раз.',
        buttons: [
          { id: 'fix', label: 'Проверить ввод', onClick: () => go('/cube/manual') },
          { id: 'to-cube', label: 'Показать кубик заново', onClick: () => go('/cube') },
        ],
      });
    }

    async function runFast(saved) {
      destroyCubes();
      const slow = h('p', { class: 'small muted' }, 'Обычно это меньше секунды.');
      mount(root, h('div', { class: 'slv-wait', role: 'status', 'aria-live': 'polite' },
        h('div', { class: 'boot-cube', 'aria-hidden': 'true' }),
        h('p', { class: 'h3' }, 'Считаем короткое решение…'),
        slow));
      const slowTimer = later(() => { slow.textContent = 'В первый раз это занимает чуть дольше. Ещё немного…'; }, 2500);
      let moves;
      try {
        warmUpFast();
        moves = await solveFastAsync(choice.state);
      } catch (err) {
        cancel(slowTimer);
        if (!alive()) return;
        haptic.warning();
        const inputError = Boolean(err && err.code);
        showMessage({
          emoji: inputError ? '🔍' : '😕',
          title: inputError ? 'Кубик введён с ошибкой' : 'Не получилось посчитать решение',
          text: (err && err.message) || 'Попробуйте ещё раз.',
          buttons: inputError ? [
            { id: 'fix', label: 'Проверить ввод', onClick: () => go('/cube/manual') },
            { id: 'to-cube', label: 'Показать кубик заново', onClick: () => go('/cube') },
          ] : [
            { id: 'retry', label: 'Попробовать ещё раз', onClick: () => { haptic.light(); runFast(saved); } },
            { id: 'fix', label: 'Проверить ввод', onClick: () => go('/cube/manual') },
            { id: 'to-learn-mode', label: 'Собрать по шагам для начинающих', ghost: true, onClick: () => { haptic.light(); ctx.navigate('/solve', { replace: true, query: { mode: 'learn' } }); } },
          ],
        });
        return;
      }
      cancel(slowTimer);
      if (!alive()) return;
      const plan = makePlan('fast', choice.state, moves);
      if (!plan.ok) { showPlanError(plan.error); return; }
      if (!plan.steps.length) {
        showMessage({ emoji: '🎉', title: 'Кубик уже собран', text: 'Здесь нечего крутить — всё на своих местах.', buttons: [{ id: 'to-cube', label: 'Показать кубик', onClick: () => go('/cube') }] });
        return;
      }
      startGuide(plan, saved);
    }

    // ---------- помощник ----------
    function startGuide(plan, saved) {
      const steps = plan.steps;
      const lastStep = steps.length - 1;
      const learn = mode === 'learn';
      root.classList.toggle('slv-fast', !learn);

      let si = 0;
      let mi = 0;
      if (saved && !saved.finished) {
        si = Math.max(0, Math.min(lastStep, Math.floor(Number(saved.stepIndex) || 0)));
        mi = Math.max(0, Math.min(steps[si].moves.length - 1, Math.floor(Number(saved.moveIndex) || 0)));
      }
      const resumedAt = saved && !saved.finished ? plan.offsets[si] + mi : 0;

      const sess = {
        state: plan.state,
        mode,
        source: choice.source,
        startedAt: (saved && Number(saved.startedAt)) || Date.now(),
        activeMs: Math.max(0, (saved && Number(saved.activeMs)) || 0),
        finished: false,
        counted: false,
        tryMode: Boolean(saved && saved.tryMode) && learn,
      };
      let lastTick = Date.now();
      const tick = () => {
        const now = Date.now();
        sess.activeMs += Math.max(0, Math.min(now - lastTick, IDLE_CAP_MS));
        lastTick = now;
      };
      const pos = () => plan.offsets[si] + mi;
      function persist() {
        const record = {
          state: sess.state, mode, stepIndex: si, moveIndex: mi, startedAt: sess.startedAt, source: sess.source,
          current: currentState(), // каким кубик должен быть сейчас — проверка при продолжении
          finished: sess.finished, counted: sess.counted, activeMs: Math.round(sess.activeMs), tryMode: sess.tryMode,
          // Для карточки «Продолжить сборку» на главной: index — сколько ходов сделано всего.
          index: sess.finished ? plan.total : pos(), total: plan.total, stage: steps[si].stage, updatedAt: Date.now(),
        };
        if (mode === 'fast') record.moves = steps[0].moves.slice();
        set(SESSION_KEY, record);
      }
      persist();
      setClosingConfirmation(true);
      keepAwake();

      // «Сразу показывать следующий ход» (настройки): ходы сменяются сами, без нажатия
      // «Сделал» после каждого. Есть пауза; «Назад», листы, «Почему так?» и показ шага её ставят.
      const settings = getSettings();
      const autoOn = Boolean(settings.autoAdvance);
      let autoPaused = false;
      let autoTimer = null;
      let fitRaf = 0;
      let stableKey = ''; // ширина, «маленький экран» и этап, для которых уже замерены тексты
      let fittedGroup = null;

      listen(document, 'visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          lastTick = Date.now();
          if (!sess.finished) keepAwake();
        } else if (!sess.finished) {
          tick();
          persist();
        }
        scheduleAuto();
      });
      onCleanup = () => {
        if (fitRaf) cancelAnimationFrame(fitRaf);
        fitRaf = 0;
        life.onSheet = null;
        if (!sess.finished) {
          tick();
          persist();
        }
      };
      life.onSheet = () => scheduleAuto();

      // Режим «Попробую сам»
      let revealed = -1; // шаг, для которого человек попросил показать ходы
      let hintLevel = 0;
      let explainOpen = false;
      let previewing = false;
      let previewTimer = null;
      let noticeTimer = null;
      let flashTimer = null;
      let lastHoldKey = null;
      const inTry = () => learn && sess.tryMode && revealed !== si;

      // ---------- построение ----------
      const ui = {};
      ctx.setActions([h('button', {
        class: 'icon-btn', type: 'button', 'aria-label': 'Как пользоваться помощником', title: 'Как пользоваться',
        'data-action': 'help', onclick: showHelp,
      }, icon('info'))]);

      // Сверху: этапы (learn) или полоса прогресса (fast)
      if (learn) {
        ui.cells = STEPPER.map(() => h('span', { class: 'slv-cell' }, h('span', { class: 'slv-dot' })));
        ui.fill = h('span', { class: 'slv-fill', 'aria-hidden': 'true' });
        ui.stepper = h('button', {
          class: 'slv-stepper', type: 'button', 'data-action': 'stages',
          onclick: (e) => {
            let k = stepperIndex(steps[si].stage);
            if (e && e.detail > 0 && Number.isFinite(e.clientX)) {
              const r = ui.stepper.getBoundingClientRect();
              if (r.width > 0) k = Math.max(0, Math.min(STEPPER.length - 1, Math.floor(((e.clientX - r.left) / r.width) * STEPPER.length)));
            }
            showStages(k);
          },
        }, h('span', { class: 'slv-track', 'aria-hidden': 'true' }), ui.fill, ui.cells);
        ui.stageName = h('span', { class: 'slv-stage-name' });
        ui.count = h('span', { class: 'slv-count' });
        ui.top = h('div', { class: 'slv-top' }, ui.stepper, h('div', { class: 'slv-line' }, ui.stageName, ui.count));
      } else {
        ui.bar = h('i', { style: { width: '0%' } });
        ui.count = h('span', { class: 'slv-count' });
        ui.top = h('div', { class: 'slv-top' },
          h('div', { class: 'slv-line' }, h('span', {}, 'Короткое решение'), ui.count),
          h('div', { class: 'progress slv-progress', role: 'progressbar', 'aria-label': 'Сколько ходов сделано' }, ui.bar));
      }

      // Памятки. Обе уходят после первого «Сделал» (человек уже понял, что делать), чтобы
      // освободить место кубику; памятку можно закрыть и раньше.
      const notes = [];
      function dropNote(note, remember) {
        if (!note || !note.isConnected) return;
        if (remember) set(TIP_KEY, true);
        note.remove();
        requestFit();
      }
      const noteClose = (label, action, fn) => h('button', {
        class: 'icon-btn slv-note-close', type: 'button', 'data-action': action, 'aria-label': label,
        onclick: () => { haptic.light(); fn(); },
      }, icon('close', 20));
      if (!get(TIP_KEY, false)) {
        ui.tip = h('div', { class: 'callout tip slv-note', 'data-note': 'tip' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '👋'),
          h('div', { class: 'slv-note-text' }, autoOn
            ? 'Повторяйте на своём кубике ход внизу. Ходы сменяются сами; не успеваете — нажмите паузу.'
            : 'Делайте на своём кубике ход, показанный внизу, и нажимайте «Сделал».'),
          noteClose('Понятно, скрыть подсказку', 'tip-ok', () => dropNote(ui.tip, true)));
        notes.push(ui.tip);
      }
      if (choice.source === 'virtual') {
        ui.virtualNote = h('div', { class: 'callout slv-note', 'data-note': 'virtual' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '🎮'),
          h('div', { class: 'slv-note-text' }, 'Собираем виртуальный кубик. Повторяйте ходы на настоящем кубике или просто смотрите.'),
          noteClose('Понятно, скрыть', 'virtual-ok', () => dropNote(ui.virtualNote, false)));
        notes.push(ui.virtualNote);
      }

      // Карточка шага: заголовок, цель и одна строка «как держать кубик».
      ui.stepTitle = h('p', { class: 'slv-step-title' });
      ui.goal = h('h2', { class: 'slv-goal' });
      ui.goalNote = h('p', { class: 'slv-goal-note' });
      ui.goalBox = h('div', { class: 'slv-goal-box' }, ui.goal, ui.goalNote);
      ui.holdIcon = h('span', { class: 'slv-hold-ico', 'aria-hidden': 'true' });
      ui.holdULabel = h('small');
      ui.holdFLabel = h('small');
      ui.holdU = h('span');
      ui.holdF = h('span');
      ui.hold = h('div', { class: 'slv-hold', role: 'group', 'aria-label': 'Как держать кубик' },
        ui.holdIcon,
        h('div', { class: 'slv-hold-item' }, ui.holdULabel, ui.holdU),
        h('div', { class: 'slv-hold-item' }, ui.holdFLabel, ui.holdF));
      ui.card = h('section', { class: 'card slv-step', 'aria-label': 'Текущий шаг' }, ui.stepTitle, ui.goalBox, ui.hold);

      // Кубик
      ui.cube = h('div', { class: 'slv-cube' });

      // Кнопки под кубиком
      ui.previewBtn = h('button', { class: 'btn btn-secondary', type: 'button', 'data-action': 'preview', 'aria-pressed': 'false', onclick: togglePreview });
      ui.whyBtn = learn ? h('button', {
        class: 'btn btn-secondary', type: 'button', 'data-action': 'why', 'aria-expanded': 'false', 'aria-controls': 'slv-explain',
        onclick: () => {
          haptic.select();
          explainOpen = !explainOpen;
          if (explainOpen && autoOn) autoPaused = true; // читать объяснение, пока ходы бегут, неудобно
          renderExplain();
          scheduleAuto();
        },
      }, 'Почему так?') : null;
      ui.tools = h('div', { class: `slv-tools${learn ? '' : ' single'}` }, ui.previewBtn, ui.whyBtn);
      ui.explain = h('div', { class: 'card-flat slv-explain', id: 'slv-explain', hidden: true });
      ui.hints = h('div', { class: 'card slv-hints', hidden: true, 'aria-label': 'Подсказки' });

      ui.trySwitch = learn ? h('div', { class: 'list' }, switchRow({
        title: 'Попробую сам',
        subtitle: 'Ходы скрыты: только цель шага и подсказки',
        icon: 'hand',
        checked: sess.tryMode,
        onChange: (v) => setTry(v),
      })) : null;
      if (ui.trySwitch) ui.trySwitch.querySelector('input').dataset.action = 'try';

      ui.trouble = h('button', { class: 'btn btn-ghost slv-trouble', type: 'button', 'data-action': 'trouble', onclick: showTrouble }, 'Что-то пошло не так?');

      // Нижняя панель
      ui.notice = h('div', { class: 'slv-notice', role: 'status', 'aria-live': 'polite' });
      ui.big = h('div', { class: 'slv-big big-move' });
      ui.part = h('div', { class: 'slv-part' });
      ui.words = h('div', { class: 'slv-words' });
      ui.now = h('div', { class: 'slv-now', 'aria-live': 'polite' }, ui.big, h('div', { class: 'slv-now-text' }, ui.part, ui.words));
      ui.back = h('button', { class: 'btn btn-secondary btn-lg slv-side', type: 'button', 'data-action': 'back', onclick: sideAction });
      ui.pause = autoOn ? h('button', {
        class: 'btn btn-secondary btn-lg slv-pause', type: 'button', 'data-action': 'pause', 'aria-pressed': 'false', onclick: togglePause,
      }) : null;
      ui.main = h('button', { class: 'btn btn-primary btn-lg slv-main', type: 'button', 'data-action': 'done', onclick: mainAction });
      ui.deck = h('div', { class: 'slv-deck' }, ui.notice, ui.now, h('div', { class: 'slv-actions' }, ui.back, ui.pause, ui.main));
      root.classList.toggle('slv-auto-on', autoOn);

      mount(root, ui.top, notes, ui.card, ui.cube, ui.tools, ui.explain, ui.hints, ui.trySwitch, ui.trouble, ui.deck);

      // 3D-кубик: ходы шага, лента ходов видна, свои кнопки скрыты — ведёт этот экран.
      let shownStep = -1;
      const player = new CubePlayer(ui.cube, {
        start: steps[si].before, moves: [], showControls: false, showStrip: true, interactive: true,
        onStep: () => applyHighlight(),
      });
      life.player = player;
      loadStep(si, mi);

      // Для проверок: состояние экрана без глобальных переменных.
      Object.defineProperty(root, '__slv', {
        configurable: true,
        value: {
          get stepIndex() { return si; },
          get moveIndex() { return mi; },
          get pos() { return pos(); },
          get total() { return plan.total; },
          get steps() { return steps.length; },
          get shownStep() { return shownStep; },
          get playerIndex() { return life.player ? life.player.index : -1; },
          get busy() { return life.player ? life.player.busy || life.player.playing : false; },
          get cubeState() { return life.player ? life.player.state : null; },
          get finished() { return sess.finished; },
          get previewing() { return previewing; },
          get tryActive() { return inTry(); },
          get hintLevel() { return hintLevel; },
          get autoOn() { return autoOn; },
          get autoPaused() { return autoPaused; },
          get autoArmed() { return Boolean(autoTimer); },
          get cubeSize() { return life.player ? Math.round(life.player.stage.getBoundingClientRect().width) : 0; },
          get stripShown() { return !root.classList.contains('slv-nostrip'); },
          fit: () => fit(),
          mode,
        },
      });

      render({ first: true });
      fit();
      if (resumedAt > 0) notify(`Продолжаем с хода ${resumedAt + 1} из ${plan.total}`, 'info');

      listen(document, 'keydown', onKey);
      listen(window, 'resize', requestFit);

      // ---------- размер кубика: целиком между карточкой шага и нижней панелью ----------
      /** Группа шагов с общей высотой текстов: этап метода («как держать» — отдельно). */
      function groupOf(k) { return learn ? steps[k].stage : 'fast'; }

      function setGoal(goal) {
        const g = splitGoal(goal);
        ui.goal.textContent = g.main;
        ui.goalNote.textContent = g.note;
        ui.goalNote.hidden = !g.note;
      }

      /**
       * Высоту цели и нижней панели берём по самому длинному тексту этапа: тогда карточка и
       * панель не прыгают от хода к ходу, а кубик помещается над панелью. Меняется высота
       * только на границе этапов (вместе с похвалой «Этап готов!»).
       */
      function stabilize() {
        const small = window.matchMedia ? window.matchMedia(SMALL_MEDIA).matches : false;
        const group = groupOf(si);
        const key = `${root.clientWidth}:${small}:${group}`;
        if (key === stableKey || !root.clientWidth) return;
        stableKey = key;
        const inGroup = steps.filter((x, k) => groupOf(k) === group);
        const keepGoal = steps[si].goal;
        ui.goalBox.style.minHeight = '';
        let goalMax = 0;
        for (const g of new Set(inGroup.map((x) => x.goal))) {
          setGoal(g);
          goalMax = Math.max(goalMax, ui.goalBox.offsetHeight);
        }
        setGoal(keepGoal);
        ui.goalBox.style.minHeight = goalMax ? `${goalMax}px` : '';
        const texts = new Set();
        if (group === groupOf(lastStep)) texts.add('Кубик собран!');
        if (learn) texts.add(TRY_WORDS);
        for (const x of inGroup) for (const m of x.moves) texts.add(moveWords(m));
        const keepWords = ui.words.textContent;
        ui.now.style.minHeight = '';
        let nowMax = 0;
        for (const t of texts) {
          ui.words.textContent = t;
          nowMax = Math.max(nowMax, ui.now.offsetHeight);
        }
        ui.words.textContent = keepWords;
        ui.now.style.minHeight = nowMax ? `${nowMax}px` : '';
      }

      function fit() {
        if (life.destroyed || !life.player || !root.isConnected) return;
        fittedGroup = groupOf(si);
        stabilize();
        const p = life.player;
        const vh = window.innerHeight || document.documentElement.clientHeight || 0;
        const width = ui.cube.clientWidth;
        if (!vh || !width) return;
        root.classList.remove('slv-nostrip');
        const stripH = p.strip.offsetHeight + 6;
        let top = 0;
        for (let e = ui.cube; e; e = e.offsetParent) top += e.offsetTop;
        const room = vh - ui.deck.offsetHeight - top - 10;
        let size = Math.min(CUBE_MAX, width, room - stripH);
        if (size < CUBE_COMFORT && room > size) {
          root.classList.add('slv-nostrip');
          size = Math.min(CUBE_MAX, width, room);
        }
        p.stage.style.maxWidth = `${Math.max(CUBE_MIN, Math.floor(size))}px`;
      }

      function requestFit() {
        if (fitRaf || life.destroyed) return;
        fitRaf = requestAnimationFrame(() => {
          fitRaf = 0;
          fit();
        });
      }

      // ---------- синхронизация кубика ----------
      function loadStep(k, index) {
        if (!life.player) return;
        const step = steps[k];
        shownStep = k;
        player.load({ start: step.before, moves: step.moves, highlight: null });
        decorateStrip(step);
        if (index) player.goTo(index);
        applyArrows();
        applyHighlight();
      }

      function decorateStrip(step) {
        const chips = player.strip.children;
        for (const chip of chips) chip.removeAttribute('tabindex');
        for (const p of step.parts || []) if (p.from > 0 && chips[p.from]) chips[p.from].classList.add('slv-part-start');
      }

      function applyHighlight() {
        if (!life.player || shownStep < 0) return;
        const frames = plan.frames[shownStep];
        const on = learn && frames && (!inTry() || hintLevel >= 1);
        if (on) life.player.cube.highlight(frames[Math.min(life.player.index, frames.length - 1)] || []);
        else life.player.cube.clearHighlight();
      }

      function applyArrows() {
        if (!life.player) return;
        const hide = inTry() || sess.finished;
        life.player.opts.arrows = hide ? false : undefined;
        const show = !hide && getSettings().arrows !== false && !life.player.playing && !life.player.done;
        life.player.cube.showArrow(show ? life.player.list[life.player.index] : null);
      }

      let syncGen = 0;
      async function syncCube(hint) {
        const gen = ++syncGen;
        if (!life.player) return;
        if (previewing) stopPreview(false);
        const target = si;
        const idx = mi;
        if (shownStep === target) {
          if (!player.busy) {
            if (hint === 'next' && player.index === idx - 1) { await player.next(); return; }
            if (hint === 'prev' && player.index === idx + 1) { await player.prev(); return; }
          }
          if (player.index !== idx || player.busy) player.goTo(idx);
          applyArrows();
          return;
        }
        if (hint === 'next' && shownStep === target - 1 && idx === 0 && !player.busy
          && player.index === player.list.length - 1) {
          // Доиграть последний ход шага, дать на него посмотреть — и показать новый шаг.
          await player.next();
          if (life.destroyed || gen !== syncGen) return;
          await wait(260);
          if (life.destroyed || gen !== syncGen) return;
        } else if (hint === 'prev' && shownStep === target + 1 && player.index === 0 && !player.busy
          && idx === steps[target].moves.length - 1) {
          loadStep(target, idx + 1);
          await player.prev();
          return;
        }
        if (gen !== syncGen) return;
        loadStep(si, mi);
      }

      // ---------- действия ----------
      function mainAction() {
        if (inTry()) tryDone();
        else doneMove();
      }

      function sideAction() {
        if (inTry()) revealMoves();
        else undoMove();
      }

      function doneMove({ auto = false } = {}) {
        if (sess.finished || inTry()) return;
        const step = steps[si];
        haptic.light();
        tick();
        if (!auto) {
          dropNote(ui.tip, true);
          dropNote(ui.virtualNote, false);
        }
        if (mi + 1 < step.moves.length) {
          mi += 1;
          persist();
          render();
          syncCube('next');
          return;
        }
        if (si === lastStep) {
          mi = step.moves.length;
          finishSolve('next');
          return;
        }
        si += 1;
        mi = 0;
        hintLevel = 0;
        persist();
        render({ stepChanged: true });
        stepFeedback(step);
        syncCube('next');
      }

      function undoMove() {
        if (sess.finished) return;
        if (si === 0 && mi === 0) {
          haptic.warning();
          notify('Это самый первый ход — назад некуда.', 'info');
          return;
        }
        haptic.light();
        tick();
        let changed = false;
        if (mi > 0) {
          mi -= 1;
        } else {
          si -= 1;
          mi = steps[si].moves.length - 1;
          hintLevel = 0;
          changed = true;
        }
        const undone = steps[si].moves[mi];
        if (autoOn) autoPaused = true; // человек что-то исправляет — не торопим его
        persist();
        render({ stepChanged: changed });
        syncCube('prev');
        notify(isRotation(undone)
          ? `Ход назад. Если уже повернули кубик (${undone}), поверните обратно: ${invertMove(undone)}.`
          : `Ход назад. Если уже сделали ${undone}, верните его: ${invertMove(undone)}.`, 'info', 3200);
      }

      function tryDone() {
        if (sess.finished) return;
        const step = steps[si];
        tick();
        syncGen += 1; // начатая анимация прежнего хода больше не нужна
        if (previewing) stopPreview(false);
        if (si === lastStep) {
          mi = step.moves.length;
          if (shownStep !== si) loadStep(si, 0);
          life.player.goTo(step.moves.length);
          finishSolve(null);
          return;
        }
        haptic.light();
        si += 1;
        mi = 0;
        hintLevel = 0;
        persist();
        loadStep(si, 0);
        render({ stepChanged: true });
        // Дальше подсказки считают, что кубик — как на картинке: пусть человек сверит.
        stepFeedback(step, { prefix: 'Отлично! ', suffix: ' Сверьте свой кубик с картинкой.', ms: 4200 });
      }

      function stepFeedback(step, { prefix = '', suffix = '', ms = 0 } = {}) {
        const next = steps[si];
        if (learn && step.stage !== 'orient' && next && next.stage !== step.stage) {
          const stage = STEPPER[stepperIndex(step.stage)];
          haptic.success();
          notify(`${prefix}Этап «${stage.title}» готов! Дальше — «${STEPPER[stepperIndex(next.stage)].title}».${suffix}`, 'success', ms || 3200);
        } else {
          haptic.medium();
          notify(`${prefix}Готово: «${step.title}».${suffix}`, 'success', ms || 2600);
        }
      }

      function setTry(on) {
        haptic.select();
        sess.tryMode = Boolean(on);
        revealed = -1;
        hintLevel = 0;
        if (previewing) stopPreview(true);
        persist();
        render();
        applyArrows();
        applyHighlight();
      }

      function revealMoves() {
        haptic.select();
        revealed = si;
        render();
        applyArrows();
        applyHighlight();
        notify('Показываю ходы этого шага. Следующий шаг снова попробуете сами.', 'info');
      }

      function restartStep() {
        if (sess.finished) return;
        haptic.light();
        tick();
        mi = 0;
        hintLevel = 0;
        syncGen += 1;
        if (previewing) stopPreview(false);
        persist();
        loadStep(si, 0);
        render();
        notify(learn ? 'Шаг начат заново.' : 'Начали сначала.', 'info');
      }

      async function togglePreview() {
        if (previewing) {
          haptic.light();
          stopPreview(true);
          return;
        }
        if (sess.finished || !life.player) return;
        haptic.light();
        syncGen += 1; // прежняя синхронизация больше не нужна
        if (shownStep !== si) loadStep(si, mi);
        else if (player.busy || player.index !== mi) player.goTo(mi);
        previewing = true;
        renderTools();
        scheduleAuto();
        await player.play();
        if (!previewing || life.destroyed) return;
        previewTimer = later(() => {
          previewTimer = null;
          stopPreview(true);
          notify('Вернул кубик к вашему ходу.', 'info');
        }, 900);
      }

      function stopPreview(rewind) {
        if (!previewing) return;
        previewing = false;
        cancel(previewTimer);
        previewTimer = null;
        if (life.player) {
          life.player.pause();
          if (rewind) {
            if (shownStep !== si) loadStep(si, mi);
            else life.player.goTo(mi);
            applyArrows();
            applyHighlight();
          }
        }
        renderTools();
        scheduleAuto();
      }

      // ---------- автопоказ ходов ----------
      function scheduleAuto() {
        cancel(autoTimer);
        autoTimer = null;
        if (!ui.main) return;
        const active = autoOn && !autoPaused && !sess.finished && !inTry() && !previewing && !life.sheet
          && !life.destroyed && document.visibilityState !== 'hidden';
        ui.main.classList.remove('slv-auto');
        renderPause();
        if (!active) return;
        const move = steps[si].moves[mi];
        const ms = autoDelay(move, { speed: getSettings().speed, stepStart: mi === 0 && pos() > 0 });
        ui.main.style.setProperty('--slv-auto-ms', `${ms}ms`);
        void ui.main.offsetWidth; // перезапустить полоску отсчёта
        ui.main.classList.add('slv-auto');
        autoTimer = later(() => {
          autoTimer = null;
          if (!sess.finished && !inTry() && !previewing && !life.sheet && !autoPaused) doneMove({ auto: true });
        }, ms);
      }

      function renderPause() {
        if (!ui.pause) return;
        const off = sess.finished || inTry();
        ui.pause.hidden = off;
        ui.pause.replaceChildren(icon(autoPaused ? 'play' : 'pause'));
        ui.pause.setAttribute('aria-pressed', String(autoPaused));
        ui.pause.setAttribute('aria-label', autoPaused ? 'Продолжить автопоказ ходов' : 'Пауза: ходы не будут сменяться сами');
        ui.pause.title = autoPaused ? 'Продолжить' : 'Пауза';
      }

      function togglePause() {
        haptic.select();
        autoPaused = !autoPaused;
        notify(autoPaused ? 'Пауза. Нажмите ▶, когда будете готовы.' : 'Продолжаем: ходы снова сменяются сами.', 'info', 2200);
        scheduleAuto();
      }

      async function finishSolve(hint) {
        if (sess.finished) return;
        sess.finished = true;
        tick();
        if (!sess.counted) {
          countSolve(learn ? 'guided' : 'solve');
          sess.counted = true;
        }
        persist();
        setClosingConfirmation(false);
        releaseWake();
        if (previewing) stopPreview(false);
        render();
        if (hint === 'next' && life.player) {
          if (shownStep !== si) loadStep(si, steps[si].moves.length - 1);
          if (!life.player.busy && life.player.index === steps[si].moves.length - 1) await life.player.next();
          else life.player.goTo(steps[si].moves.length);
          if (life.destroyed) return;
          await wait(450);
          if (life.destroyed) return;
        }
        showFinale({ fresh: true, moves: plan.total, ms: sess.activeMs, state: steps[lastStep].after, mode, source: sess.source });
      }

      // ---------- клавиатура ----------
      function onKey(e) {
        if (sess.finished || e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
        if (life.sheet || document.querySelector('.sheet-backdrop')) return;
        const t = e.target;
        const tag = t && t.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
        const onControl = t && t.closest && t.closest('button, a[href], [role="button"], summary, label');
        if (e.key === ' ' || e.key === 'Enter') {
          if (onControl || inTry()) return;
          e.preventDefault();
          doneMove();
        } else if (e.key === 'ArrowRight') {
          if (inTry()) return;
          e.preventDefault();
          doneMove();
        } else if (e.key === 'ArrowLeft') {
          if (inTry()) return;
          e.preventDefault();
          undoMove();
        }
      }

      // ---------- отрисовка ----------
      function notify(text, kind = 'success', ms = 2400) {
        if (!ui.notice) return;
        cancel(noticeTimer);
        ui.notice.className = `slv-notice ${kind}`;
        ui.notice.replaceChildren(icon(kind === 'success' ? 'check' : 'info'), h('span', {}, text));
        // кадр, чтобы сработал переход появления
        requestAnimationFrame(() => { if (!life.destroyed) ui.notice.classList.add('show'); });
        noticeTimer = later(() => { ui.notice.classList.remove('show'); }, ms);
      }

      function currentState() {
        const step = steps[si];
        return applyMoves(step.before, step.moves.slice(0, Math.min(mi, step.moves.length)));
      }

      function render({ first = false, stepChanged = false } = {}) {
        const step = steps[si];
        const tryNow = inTry();
        const p = Math.min(pos(), plan.total);
        const shownNumber = sess.finished ? plan.total : p + 1;
        root.classList.toggle('slv-hide-moves', tryNow);
        root.dataset.step = String(si);
        root.dataset.move = String(mi);

        // Верх
        if (learn) {
          const cur = stepperIndex(step.stage);
          ui.cells.forEach((cell, k) => {
            const state = k < cur || sess.finished ? 'done' : (k === cur ? 'current' : 'next');
            cell.className = `slv-cell ${state}`;
            cell.firstChild.replaceChildren(state === 'done' ? icon('check', 14) : String(k + 1));
          });
          ui.fill.style.width = `${(Math.min(cur, STEPPER.length - 1) / STEPPER.length) * 100}%`;
          ui.stageName.replaceChildren(`Этап ${cur + 1} из ${STEPPER.length} · `, h('b', {}, STEPPER[cur].title));
          ui.stepper.setAttribute('aria-label', `Этапы сборки. Сейчас этап ${cur + 1} из ${STEPPER.length}: ${STEPPER[cur].title}. Открыть описание этапов`);
        } else {
          ui.bar.style.width = `${Math.round((p / plan.total) * 100)}%`;
          ui.bar.parentElement.setAttribute('aria-valuenow', String(p));
          ui.bar.parentElement.setAttribute('aria-valuemin', '0');
          ui.bar.parentElement.setAttribute('aria-valuemax', String(plan.total));
        }
        ui.count.textContent = `Ход ${shownNumber} из ${plan.total}`;

        // Карточка шага
        ui.stepTitle.textContent = step.title;
        setGoal(step.goal);
        if (!first && groupOf(si) !== fittedGroup) fit(); // новый этап — тексты другой длины
        renderHold(first);

        // Ход крупно
        const move = step.moves[mi];
        if (tryNow) {
          ui.big.className = 'slv-big try';
          ui.big.replaceChildren(icon('hand'));
          ui.part.textContent = 'Попробуйте сами';
          ui.words.textContent = TRY_WORDS;
          ui.back.hidden = false;
          ui.back.replaceChildren('Покажи ходы');
          ui.back.dataset.action = 'reveal';
          ui.back.disabled = sess.finished;
          ui.back.removeAttribute('aria-label');
          ui.main.replaceChildren('Получилось ✓');
          ui.main.dataset.action = 'got-it';
          ui.main.setAttribute('aria-label', 'Получилось: цель шага выполнена');
        } else {
          const rot = move && isRotation(move);
          ui.big.className = `slv-big big-move${rot ? ' rot' : ''}`;
          ui.big.textContent = move || '✓';
          const part = learn ? partInfo(step, mi) : null;
          ui.part.textContent = rot ? 'Поверните весь кубик'
            : (part ? part.text : (move ? remainingText(plan.total - p) : 'Готово'));
          ui.words.textContent = move ? moveWords(move) : 'Кубик собран!';
          ui.back.replaceChildren(icon('undo'), h('span', {}, 'Назад'));
          ui.back.dataset.action = 'back';
          ui.back.setAttribute('aria-label', 'Назад: вернуть прошлый ход');
          ui.back.disabled = sess.finished || (si === 0 && mi === 0);
          ui.main.replaceChildren('Сделал ✓');
          ui.main.dataset.action = 'done';
          ui.main.setAttribute('aria-label', move ? `Сделал ход ${move}` : 'Сделал');
        }
        ui.main.disabled = sess.finished;

        renderTools();
        renderExplain();
        renderHints();
        scheduleAuto();
      }

      function renderHold(first) {
        const step = steps[si];
        const cur = currentState();
        const curHold = holdOf(cur);
        const move = step.moves[mi];
        let target;
        let turning;
        if (inTry()) {
          target = step.hold;
          turning = target.U !== curHold.U || target.F !== curHold.F;
        } else if (move && isRotation(move)) {
          target = holdOf(applyMove(cur, move));
          turning = true;
        } else {
          target = curHold;
          turning = false;
        }
        const chip = (c) => [h('span', { class: `color-dot ${c}`, 'aria-hidden': 'true' }), colorWord(c)];
        ui.holdIcon.replaceChildren(icon(turning ? 'rotate' : 'hand', 22));
        ui.holdULabel.textContent = turning ? 'Теперь сверху' : 'Сверху';
        ui.holdFLabel.textContent = turning ? 'Теперь к себе' : 'К себе';
        ui.holdU.replaceChildren(...chip(target.U));
        ui.holdF.replaceChildren(...chip(target.F));
        ui.hold.classList.toggle('turn', turning);
        ui.hold.title = turning ? 'Поверните весь кубик так' : 'Держите кубик так';
        ui.hold.setAttribute('aria-label', `${turning ? 'Поверните весь кубик так' : 'Держите кубик так'}: сверху ${colorWord(target.U)}, к себе ${colorWord(target.F)}`);
        const key = `${turning ? 'turn' : 'hold'}:${target.U}${target.F}`;
        if (!first && lastHoldKey !== null && key !== lastHoldKey && turning) {
          ui.hold.classList.remove('flash');
          void ui.hold.offsetWidth;
          ui.hold.classList.add('flash');
          cancel(flashTimer);
          flashTimer = later(() => ui.hold.classList.remove('flash'), 1500);
        }
        lastHoldKey = key;
      }

      function renderTools() {
        const tryNow = inTry();
        ui.tools.hidden = tryNow || sess.finished;
        ui.previewBtn.textContent = previewing ? 'Остановить показ' : (learn ? 'Показать весь шаг' : 'Показать всё');
        ui.previewBtn.setAttribute('aria-pressed', String(previewing));
        if (ui.whyBtn) ui.whyBtn.setAttribute('aria-expanded', String(explainOpen && !tryNow));
      }

      function algCard(step) {
        if (!step.alg || !ALGORITHM_BY_ID[step.alg.id]) return null;
        const alg = ALGORITHM_BY_ID[step.alg.id];
        const times = Number(step.alg.times) || 1;
        return h('div', { class: 'slv-alg' },
          h('div', { class: 'h3' }, `Приём «${alg.name}»`, times > 1 ? h('span', { class: 'muted' }, ` × ${times}`) : null),
          h('div', { class: 'alg-text' }, alg.moves),
          h('p', { class: 'small' }, alg.when),
          alg.mnemonic ? h('p', { class: 'small muted' }, 'Как запомнить: ', alg.mnemonic) : null);
      }

      function lessonLink(step) {
        const id = lessonForStage(step.stage);
        if (!id) return null;
        return h('button', {
          class: 'btn btn-ghost btn-sm slv-link', type: 'button', 'data-action': 'lesson',
          onclick: () => go(`/learn/${id}`),
        }, icon('book'), h('span', {}, `Урок «${lessonTitle(id)}»`));
      }

      function renderExplain() {
        if (!learn) { ui.explain.hidden = true; return; }
        const show = explainOpen && !inTry() && !sess.finished;
        ui.explain.hidden = !show;
        if (ui.whyBtn) ui.whyBtn.setAttribute('aria-expanded', String(show));
        if (!show) return;
        const step = steps[si];
        mount(ui.explain,
          h('div', { class: 'h3' }, 'Почему так'),
          step.explain ? renderMarkup(step.explain) : h('p', { class: 'muted' }, 'Просто повторяйте ходы — кубик подойдёт к цели шага.'),
          algCard(step),
          lessonLink(step));
      }

      function renderHints() {
        if (!learn) { ui.hints.hidden = true; return; }
        const show = inTry() && !sess.finished;
        ui.hints.hidden = !show;
        if (!show) return;
        const step = steps[si];
        const rung = (n, label, enabled, onClick, action) => h('button', {
          class: 'slv-rung', type: 'button', disabled: !enabled, 'data-action': action, onclick: onClick,
        }, h('span', { class: 'slv-rung-n', 'aria-hidden': 'true' }, String(n)), h('span', {}, label));
        const piece = focusText(step);
        const first = hintLevel >= 1
          ? h('div', { class: 'slv-open', 'data-hint': '1' },
            h('div', { class: 'slv-open-title' }, '1. Какая деталь'),
            piece ? [h('div', {}, 'В этом шаге важно: ', h('b', {}, piece), '.'),
              h('div', { class: 'small muted' }, 'Нужные наклейки подсвечены на кубике.')]
              : h('div', {}, 'Посмотрите на цель шага: ', h('b', {}, lowerFirst(step.goal)), '.'))
          : rung(1, 'Какая деталь нужна?', true, () => { haptic.select(); hintLevel = 1; renderHints(); applyHighlight(); }, 'hint-1');
        const plan2 = (step.parts || []).map((x) => x.label).join(' → ');
        const second = hintLevel >= 2
          ? h('div', { class: 'slv-open stack-sm', 'data-hint': '2' },
            h('div', { class: 'slv-open-title' }, '2. Какой приём'),
            plan2 ? h('div', {}, 'План: ', h('b', {}, plan2)) : null,
            algCard(step) || (step.explain ? renderMarkup(step.explain) : null))
          : rung(2, 'Какой приём подойдёт?', hintLevel >= 1, () => { haptic.select(); hintLevel = 2; renderHints(); }, 'hint-2');
        mount(ui.hints,
          h('div', {}, h('div', { class: 'h3' }, 'Подсказки'), h('p', { class: 'small muted' }, 'Открывайте по одной, если застряли.')),
          first, second,
          rung(3, 'Покажи ходы', hintLevel >= 2, revealMoves, 'hint-3'));
      }

      // ---------- листы ----------
      function showStages(selected) {
        let sel = selected;
        const cur = stepperIndex(steps[si].stage);
        const status = (k) => (sess.finished || k < cur ? 'done' : (k === cur ? 'current' : 'next'));
        const statusText = { done: 'Готово', current: 'Сейчас вы здесь', next: 'Впереди' };
        const badgeClass = { done: 'badge success', current: 'badge slv-badge-now', next: 'badge slv-badge-next' };
        openSheet((close) => {
          const box = h('div', { class: 'slv-sheet' });
          const draw = () => {
            const st = STEPPER[sel];
            const s = status(sel);
            mount(box,
              h('div', { class: 'spread' },
                h('span', { class: 'small muted' }, `Этап ${sel + 1} из ${STEPPER.length}`),
                h('span', { class: badgeClass[s] }, statusText[s])),
              h('h2', { class: 'h2' }, st.title),
              h('p', { class: 'lead' }, st.goal),
              st.lesson ? h('button', {
                class: 'btn btn-primary btn-block', type: 'button', 'data-action': 'open-lesson',
                onclick: () => { close(); go(`/learn/${st.lesson}`); },
              }, icon('book'), 'Открыть урок') : null,
              h('div', { class: 'section-title mt' }, 'Все этапы'),
              h('div', { class: 'list slv-stage-list' }, STEPPER.map((x, k) => {
                const ks = status(k);
                return h('button', {
                  class: `list-item ${ks}`, type: 'button', 'aria-current': k === sel ? 'true' : null,
                  'data-stage': x.id,
                  onclick: () => { haptic.select(); sel = k; draw(); },
                },
                h('span', { class: 'slv-dot', 'aria-hidden': 'true' }, ks === 'done' ? icon('check', 14) : String(k + 1)),
                h('span', { class: 'list-text' }, h('span', { class: 'list-title' }, x.title),
                  h('div', { class: 'list-sub' }, statusText[ks])));
              })),
              h('button', { class: 'btn btn-secondary btn-block', type: 'button', 'data-action': 'close', onclick: close }, 'Закрыть'));
          };
          draw();
          return box;
        }, 'Этапы сборки');
      }

      function showTrouble() {
        const step = steps[si];
        const done = steps[si].moves.slice(0, mi);
        const lastMove = mi > 0 ? step.moves[mi - 1] : (si > 0 ? steps[si - 1].moves[steps[si - 1].moves.length - 1] : null);
        openSheet((close) => {
          const box = h('div', { class: 'slv-sheet' });
          const backToList = h('button', { class: 'btn btn-ghost btn-block', type: 'button', 'data-action': 'trouble-back', onclick: () => { haptic.select(); list(); } }, 'Назад к списку');
          const list = () => mount(box,
            h('h2', { class: 'h2' }, 'Что случилось?'),
            h('p', { class: 'muted' }, 'Выберите, и я помогу вернуться на верный путь.'),
            h('div', { class: 'list' },
              listButton({ title: 'Я сделал лишний ход', subtitle: 'Как его отменить', icon: 'undo', onClick: () => { haptic.select(); extra(); } }),
              listButton({ title: 'Кубик не похож на картинку', subtitle: 'Покажите кубик заново — продолжим с нового положения', icon: 'camera', onClick: () => { haptic.select(); reenter(); } }),
              listButton({ title: learn ? 'Начать этот шаг заново' : 'Начать сначала', subtitle: learn ? 'Вернуться к началу шага' : 'Вернуться к первому ходу', icon: 'replay', onClick: () => { haptic.select(); restart(); } })),
            h('button', { class: 'btn btn-secondary btn-block', type: 'button', 'data-action': 'close', onclick: close }, 'Закрыть'));
          const extra = () => mount(box,
            h('h2', { class: 'h2' }, 'Лишний ход — не беда'),
            h('p', {}, 'Любой ход отменяется обратным: поверните ту же сторону в другую сторону. Сделали лишний R — сделайте R\', и всё вернётся.'),
            h('div', { class: 'slv-ex', 'aria-label': 'Примеры обратных ходов' },
              [['R', "R'"], ["U'", 'U'], ['F2', 'F2']].map(([a, b]) => h('div', {}, moveChip(a), '→', moveChip(b)))),
            lastMove ? h('div', { class: 'callout', 'data-info': 'last-move' },
              h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '💡'),
              h('span', {}, 'Последний ход по подсказке — ', h('b', { class: 'mono' }, lastMove),
                '. Если сделали его лишний раз, верните: ', h('b', { class: 'mono' }, invertMove(lastMove)), '.')) : null,
            h('p', { class: 'small muted' }, 'Не помните, что крутили? Тогда покажите кубик заново — так надёжнее.'),
            h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-action': 'ok', onclick: close }, 'Понятно'),
            backToList);
          const reenter = () => mount(box,
            h('h2', { class: 'h2' }, 'Покажем кубик заново'),
            h('p', {}, 'Так бывает: один лишний поворот — и картинка уже не совпадает. Отсканируйте или введите кубик ещё раз, а я продолжу с того положения, которое получится.'),
            h('p', { class: 'small muted' }, 'Ничего не крутите, пока вводите кубик.'),
            h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-action': 'reenter', onclick: () => { close(); go('/cube'); } }, icon('camera'), 'Показать кубик заново'),
            backToList);
          const restart = () => mount(box,
            h('h2', { class: 'h2' }, learn ? 'Начать шаг заново' : 'Начать сначала'),
            done.length
              ? [h('p', {}, 'Сначала верните кубик туда, где он был в начале', learn ? ' шага' : '', '. Сделайте эти ходы по порядку:'),
                h('ol', { class: 'slv-inverse', 'data-info': 'inverse' }, invertMoves(done).map((m) => h('li', {},
                  moveChip(m), h('span', { class: 'slv-inverse-words' }, moveWords(m)))))]
              : h('p', {}, learn ? 'Вы и так в начале шага — можно начинать.' : 'Вы и так в самом начале.'),
            h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-action': 'restart', onclick: () => { close(); restartStep(); } }, learn ? 'Начать шаг заново' : 'Начать сначала'),
            backToList);
          list();
          return box;
        }, 'Что-то пошло не так');
      }

      function showHelp() {
        openSheet((close) => h('div', { class: 'slv-sheet slv-help' },
          h('h2', { class: 'h2' }, 'Как это работает'),
          h('ol', {},
            h('li', {}, 'Держите кубик так, как написано в карточке: какой цвет сверху и какой к себе.'),
            h('li', {}, 'Сделайте на своём кубике ход, который показан внизу крупно. Стрелка на картинке подскажет направление.'),
            autoOn
              ? h('li', {}, 'Ходы сменяются сами. Не успеваете — нажмите паузу, а «Сделал ✓» сразу покажет следующий ход.')
              : h('li', {}, 'Нажмите «Сделал ✓» — появится следующий ход.')),
          h('div', { class: 'callout tip' },
            h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '💡'),
            h('span', {}, learn
              ? 'Ошиблись? «Назад» вернёт прошлый ход. Под кубиком — «Почему так?», «Попробую сам» и помощь, если что-то пошло не так.'
              : 'Ошиблись? «Назад» вернёт прошлый ход, а «Что-то пошло не так?» под кубиком поможет всё исправить.')),
          h('p', { class: 'small muted' }, 'Прогресс сохраняется сам: можно закрыть приложение и продолжить позже. На компьютере: пробел или → — «Сделал», ← — «Назад».'),
          h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-action': 'close', onclick: close }, 'Понятно'),
          h('button', {
            class: 'btn btn-ghost btn-block', type: 'button', 'data-action': 'help-trouble',
            onclick: () => { close(); showTrouble(); },
          }, 'Что-то пошло не так?')),
        'Как пользоваться');
      }
    }

    // ---------- финал ----------
    function showFinale({ fresh, moves, ms, state, source }) {
      destroyCubes();
      closeSheet();
      ctx.setActions([]);
      const learn = mode === 'learn';
      const heading = h('h2', { class: 'h1', tabindex: '-1' }, 'Кубик собран! 🎉');
      const cubeBox = h('div', {});
      const lead = source === 'virtual'
        ? 'Виртуальный кубик собран. Теперь попробуйте так же на настоящем!'
        : (learn ? 'Вы собрали его своими руками, шаг за шагом. Так метод и запоминается.' : 'Готово — коротким путём, ход за ходом.');
      mount(root, h('div', { class: 'slv-final', 'data-final': 'true' },
        cubeBox,
        heading,
        h('p', { class: 'lead' }, lead),
        h('div', { class: 'slv-stats' },
          h('div', { class: 'slv-stat', 'data-stat': 'moves' }, h('b', {}, String(moves)), h('span', {}, plural(moves, 'ход', 'хода', 'ходов'))),
          h('div', { class: 'slv-stat', 'data-stat': 'time' }, h('b', {}, formatDuration(ms)), h('span', {}, 'время'))),
        h('div', { class: 'stack-sm mt' },
          h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-action': 'again', onclick: () => go('/cube') }, icon('shuffle'), 'Перемешать и собрать снова'),
          h('button', { class: 'btn btn-secondary btn-block', type: 'button', 'data-action': 'timer', onclick: () => go('/timer') }, icon('timer'), 'Засечь время'),
          h('button', { class: 'btn btn-secondary btn-block', type: 'button', 'data-action': 'learn', onclick: () => go('/learn') }, icon('book'), 'Пройти урок'))));
      const { cube } = createCube(cubeBox, { state, size: 'sm', interactive: true });
      life.cubes.push(cube);
      Object.defineProperty(root, '__slv', {
        configurable: true,
        value: { finished: true, final: true, mode, moves, get cubeState() { return cube.state; } },
      });
      if (fresh) {
        celebrate();
        haptic.success();
      }
      try { heading.focus({ preventScroll: true }); } catch { /* ignore */ }
      window.scrollTo(0, 0);
    }
  },
};
