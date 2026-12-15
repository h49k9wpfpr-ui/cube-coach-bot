// Список уроков (/learn): общий прогресс, группы «Основы», «Метод для начинающих»,
// «Дальше», рекомендуемый следующий урок, ссылки на шпаргалку и словарик.

import { h, mount, icon } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { onChange } from '../core/storage.js';
import { LESSONS } from '../content/lessons.js';
import {
  ensureStyle, headButton, lessonGroup, stageNumber, GROUPS, formatMinutes, doneLessonIds, guardedNavigate,
} from './_learn-shared.js';

function lessonRow(lesson, { done, next, onOpen }) {
  const stage = stageNumber(lesson);
  const meta = [stage ? `Этап ${stage}` : null, formatMinutes(lesson.minutes)].filter(Boolean).join(' · ');
  const end = done
    ? h('span', { class: 'lsl-check', title: 'Урок пройден' }, icon('check'), h('span', { class: 'visually-hidden' }, 'Пройден'))
    : h('span', { class: 'lsl-chev' }, icon('next', 18));
  return h('button', {
    class: `list-item lsl-row${next ? ' is-next' : ''}${done ? ' is-done' : ''}`,
    type: 'button',
    dataset: { lesson: lesson.id },
    'aria-current': next ? 'step' : null,
    onclick: () => onOpen(lesson),
  },
  h('span', { class: 'list-icon', 'aria-hidden': 'true' }, lesson.emoji),
  h('span', { class: 'list-text' },
    h('span', { class: 'list-title' }, lesson.title),
    h('span', { class: 'list-sub' }, lesson.subtitle),
    h('span', { class: 'lsl-meta' },
      next ? h('span', { class: 'badge lsl-next-badge' }, 'Следующий') : null,
      h('span', {}, meta))),
  h('span', { class: 'list-end' }, end));
}

function heroCard(go, { done, nextLesson }) {
  const total = LESSONS.length;
  const doneCount = done.size;
  const pct = Math.round((doneCount / total) * 100);
  const bar = h('div', {
    class: 'progress', role: 'progressbar', 'aria-label': 'Пройдено уроков',
    'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(doneCount),
    'aria-valuetext': `${doneCount} из ${total}`,
  }, h('i', { style: { width: `${pct}%` } }));
  const open = (lesson) => { if (go(`/learn/${lesson.id}`)) haptic.medium(); };

  if (!nextLesson) {
    return h('section', { class: 'card lsl-hero', 'aria-label': 'Прогресс' },
      h('h2', { class: 'lsl-hero-title' }, 'Все уроки пройдены! 🎉'),
      h('p', { class: 'lsl-hero-sub' }, 'Вы знаете весь метод. Закрепите его на тренировке — с каждым разом будет быстрее.'),
      bar,
      h('button', {
        class: 'btn btn-primary btn-lg btn-block', type: 'button', dataset: { act: 'primary' },
        onclick: () => { if (go('/train')) haptic.medium(); },
      }, icon('target'), 'Перейти к тренировке'));
  }

  const notDone = LESSONS.filter((l) => !done.has(l.id));
  const left = notDone.reduce((s, l) => s + (l.minutes || 0), 0);
  if (doneCount === 0) {
    return h('section', { class: 'card lsl-hero', 'aria-label': 'Прогресс' },
      h('h2', { class: 'lsl-hero-title' }, 'Научитесь собирать кубик'),
      h('p', { class: 'lsl-hero-sub' },
        `${total} коротких уроков — от первого знакомства до полной сборки. Всего около\u00a0${formatMinutes(left, true)}.`),
      bar,
      h('button', {
        class: 'btn btn-primary btn-lg btn-block', type: 'button', dataset: { act: 'primary' },
        onclick: () => open(nextLesson),
      }, icon('play'), `Начать: ${nextLesson.title}`));
  }
  let cheer;
  if (notDone.length === 1) cheer = `Остался последний урок — около\u00a0${formatMinutes(left, true)}.`;
  else if (doneCount * 2 > total) cheer = `Больше половины позади! Осталось около\u00a0${formatMinutes(left, true)}.`;
  else cheer = `Хорошее начало! Осталось около\u00a0${formatMinutes(left, true)}.`;
  return h('section', { class: 'card lsl-hero', 'aria-label': 'Прогресс' },
    h('h2', { class: 'lsl-hero-title' }, `Пройдено ${doneCount} из ${total}`),
    h('p', { class: 'lsl-hero-sub' }, cheer),
    bar,
    h('button', {
      class: 'btn btn-primary btn-lg btn-block', type: 'button', dataset: { act: 'primary' },
      onclick: () => open(nextLesson),
    }, icon('play'), `Продолжить: ${nextLesson.title}`));
}

export default {
  title: 'Уроки',

  async mount(el, ctx) {
    ensureStyle();
    // Двойное касание строки или кнопки не должно записывать переход в историю дважды.
    const go = guardedNavigate(ctx);
    const goSelect = (path, opts) => { if (go(path, opts)) haptic.select(); };
    ctx.setActions([headButton('Шпаргалка', 'list', () => goSelect('/algs'))]);

    const openLesson = (lesson) => goSelect(`/learn/${lesson.id}`);

    const render = () => {
      const done = doneLessonIds();
      const nextLesson = LESSONS.find((l) => !done.has(l.id)) || null;

      const groups = GROUPS.map((g) => {
        const items = LESSONS.filter((l) => lessonGroup(l) === g.id);
        if (!items.length) return null;
        const doneHere = items.filter((l) => done.has(l.id)).length;
        const headId = `lsl-g-${g.id}`;
        const count = `${doneHere} из ${items.length}`;
        return h('section', { class: 'section', 'aria-labelledby': headId },
          h('div', { class: 'lsl-group-head' },
            h('h2', { class: 'section-title', id: headId }, g.title),
            h('span', { class: 'lsl-group-count' }, count)),
          h('div', { class: 'list' }, items.map((l) => lessonRow(l, {
            done: done.has(l.id), next: nextLesson === l, onOpen: openLesson,
          }))));
      });

      const help = h('section', { class: 'section', 'aria-labelledby': 'lsl-g-help' },
        h('div', { class: 'lsl-group-head' }, h('h2', { class: 'section-title', id: 'lsl-g-help' }, 'Справка')),
        h('div', { class: 'list' },
          h('button', {
            class: 'list-item', type: 'button', dataset: { act: 'algs' },
            onclick: () => goSelect('/algs'),
          },
          h('span', { class: 'list-icon' }, icon('list')),
          h('span', { class: 'list-text' },
            h('span', { class: 'list-title' }, 'Шпаргалка формул'),
            h('div', { class: 'list-sub' }, 'Все формулы метода и нотация')),
          h('span', { class: 'list-end' }, icon('next', 18))),
          h('button', {
            class: 'list-item', type: 'button', dataset: { act: 'glossary' },
            onclick: () => goSelect('/algs', { query: { section: 'glossary' } }),
          },
          h('span', { class: 'list-icon' }, icon('book')),
          h('span', { class: 'list-text' },
            h('span', { class: 'list-title' }, 'Словарик'),
            h('div', { class: 'list-sub' }, 'Что значат «ребро», «слой», «формула»')),
          h('span', { class: 'list-end' }, icon('next', 18)))));

      mount(el, heroCard(go, { done, nextLesson }), groups, help);
    };

    render();
    // Прогресс мог прийти из облака Telegram или измениться на другом экране.
    const off = onChange((key) => { if (key === 'progress' && ctx.isActive()) render(); });
    return () => { off(); };
  },
};
