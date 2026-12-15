// Тренировка: восемь этапов метода по отдельности (с числом тренировок) и другие тренажёры —
// виртуальный кубик, таймер, шпаргалка алгоритмов.

import { h, mount, icon, listButton } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { onChange } from '../core/storage.js';
import { STAGES } from '../cube/solver-beginner.js';
import { LESSONS } from '../content/lessons.js';
import { ensureHubStyle, readProgress, practiceCount } from './_hub-common.js';

/** Этапы для тренировки: всё, кроме «как держать кубик». */
export const TRAIN_STAGES = STAGES.filter((s) => s.id !== 'orient');

function stageEmoji(id) {
  return LESSONS.find((l) => l.stage === id)?.emoji || '🧩';
}

export default {
  title: 'Тренировка',

  async mount(el, ctx) {
    ensureHubStyle();

    // Двойное касание не должно открыть экран дважды (иначе «Назад» придётся жать два раза).
    let leaving = false;
    const go = (path) => {
      if (leaving || !ctx.isActive()) return;
      leaving = true;
      haptic.light();
      ctx.navigate(path);
    };

    function stageRow(stage, n, count, isNext) {
      const meta = count > 0 || isNext
        ? h('span', { class: 'train-stage-meta' },
          count > 0 ? h('span', { class: 'badge success', 'data-count': String(count) }, `тренировок: ${count}`) : null,
          isNext ? h('span', { class: 'badge', 'data-next': '1' }, n === 1 ? 'Начните с этого' : 'Следующий') : null)
        : null;
      return h('button', {
        class: `list-item train-stage${isNext ? ' is-next' : ''}`,
        type: 'button',
        'data-stage': stage.id,
        'data-count': String(count),
        'aria-label': `Этап ${n}: ${stage.title}. ${stage.goal}. ${count > 0 ? `Тренировок: ${count}` : 'Ещё не тренировались'}`
          + (isNext ? `. ${n === 1 ? 'Начните с этого' : 'Следующий'}` : ''),
        onclick: () => go(`/practice/${stage.id}`),
      },
      h('span', { class: 'list-icon', 'aria-hidden': 'true' }, stageEmoji(stage.id)),
      h('span', { class: 'list-text' },
        h('span', { class: 'train-stage-title' }, `${n}. ${stage.title}`),
        h('span', { class: 'list-sub' }, stage.goal),
        meta),
      h('span', { class: 'list-end', 'aria-hidden': 'true' }, icon('next', 18)));
    }

    function moreItem(act, opts) {
      const item = listButton(opts);
      item.dataset.act = act;
      return item;
    }

    function render() {
      const progress = readProgress();
      const counts = TRAIN_STAGES.map((s) => practiceCount(progress, s.id));
      // Подсказка, с чего продолжить: первый этап, который ещё не тренировали.
      const nextIdx = counts.findIndex((c) => c === 0);

      mount(el, h('div', { class: 'train' },
        h('p', { class: 'train-intro' }, 'Отработайте каждый этап отдельно: мы запутаем только нужную часть кубика, а вы соберёте её на экране.'),
        h('section', { class: 'section', 'aria-labelledby': 'train-stages-title' },
          h('h2', { class: 'section-title', id: 'train-stages-title' }, 'Тренировка этапов'),
          h('div', { class: 'list', 'data-list': 'stages' },
            TRAIN_STAGES.map((s, i) => stageRow(s, i + 1, counts[i], i === nextIdx)))),
        h('section', { class: 'section', 'aria-labelledby': 'train-more-title' },
          h('h2', { class: 'section-title', id: 'train-more-title' }, 'Ещё'),
          h('div', { class: 'list', 'data-list': 'more' },
            moreItem('play', {
              icon: 'cube', title: 'Виртуальный кубик', subtitle: 'Крутите, запутывайте и собирайте на экране',
              onClick: () => go('/play'),
            }),
            moreItem('timer', {
              icon: 'timer', title: 'Таймер', subtitle: 'Засеките время сборки и следите за успехами',
              onClick: () => go('/timer'),
            }),
            moreItem('algs', {
              icon: 'list', title: 'Шпаргалка алгоритмов', subtitle: 'Все формулы метода в одном месте',
              onClick: () => go('/algs'),
            })))));
    }

    render();

    let pending = 0;
    const offChange = onChange((key) => {
      if (key !== 'progress' || !ctx.isActive()) return;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        pending = 0;
        if (ctx.isActive()) render();
      });
    });

    return () => {
      offChange();
      cancelAnimationFrame(pending);
    };
  },
};
