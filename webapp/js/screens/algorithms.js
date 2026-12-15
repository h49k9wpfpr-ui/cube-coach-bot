// Шпаргалка (/algs): все формулы метода по этапам (название, крупная формула, когда
// применять, как запомнить, «Показать» — лист с 3D-демонстрацией, которая приходит к
// собранному кубику жёлтым вверх), расшифровка нотации и словарик.
// ?section=notation|glossary — сразу прокрутить к разделу.

import { h, mount, icon, sheet } from '../core/ui.js';
import { haptic, setBackButton } from '../core/telegram.js';
import { SOLVED, isRotation } from '../cube/model.js';
import { ALGORITHMS } from '../content/algorithms.js';
import { NOTATION, GLOSSARY } from '../content/lessons.js';
import { STAGES } from '../cube/solver-beginner.js';
import {
  ensureStyle, algCardParts, algDemoStart, createAlgPlayer, formulaChips, lessonForStage, reducedMotion,
  guardedNavigate,
} from './_learn-shared.js';

/** Этапы метода по порядку (без «как держать»), с номером шага. */
const METHOD_STAGES = STAGES.filter((s) => s.id !== 'orient').map((s, i) => ({ ...s, step: i + 1 }));

const NOTATION_GROUPS = [
  { title: 'Грани', test: (m) => /^[RLUDFB]/.test(m) },
  { title: 'Средний слой', test: (m) => /^M/.test(m) },
  { title: 'Весь кубик', test: (m) => isRotation(m) },
];

export default {
  title: 'Шпаргалка',

  async mount(el, ctx) {
    ensureStyle();
    let openSheet = null; // { close }
    const go = guardedNavigate(ctx);

    /** Лист с демонстрацией: кубик проигрывает ходы и приходит к цели. */
    const showDemo = ({ title, subtitle, start, moves, note }) => {
      if (openSheet) openSheet.close();
      haptic.light();
      // После закрытия фокус возвращается на кнопку, которая открыла лист (для клавиатуры
      // и экранного диктора — чтобы не начинать страницу сначала).
      const opener = document.activeElement;
      let player = null;
      let timer = 0;
      const chips = formulaChips(moves);
      const s = sheet((close) => {
        const box = h('div', { class: 'algs-sheet' },
          h('div', { class: 'algs-sheet-head' },
            h('div', {},
              h('h2', { class: 'h2' }, title),
              subtitle ? h('div', { class: 'muted small' }, subtitle) : null),
            h('button', {
              class: 'icon-btn filled', type: 'button', 'aria-label': 'Закрыть', dataset: { act: 'sheet-close' },
              onclick: () => { haptic.light(); close(); },
            }, icon('close'))),
          chips.el);
        const slot = h('div', { class: 'algs-sheet-player' });
        box.appendChild(slot);
        player = createAlgPlayer(slot, { start, moves: chips.moves, chips, size: '' });
        if (note) box.appendChild(h('p', { class: 'algs-sheet-note' }, note));
        box.appendChild(h('button', {
          class: 'btn btn-secondary btn-block', type: 'button', dataset: { act: 'sheet-done' },
          onclick: () => { haptic.light(); close(); },
        }, 'Готово'));
        return box;
      }, {
        label: title,
        onClose: () => {
          clearTimeout(timer);
          if (player) player.destroy();
          player = null;
          if (openSheet === s) openSheet = null;
          // Кнопка «Назад» Telegram снова ведёт назад по экранам.
          if (ctx.isActive()) {
            setBackButton(true, ctx.back);
            if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === 'function') {
              opener.focus({ preventScroll: true });
            }
          }
        },
      });
      s.el.dataset.sheet = 'algs-demo';
      // Второе касание двойного нажатия «Показать» попадает на затемнённый фон над листом —
      // лист не должен тут же закрыться. Обработчик фона из ui.sheet() стоит на том же
      // элементе; наш, с захватом, срабатывает раньше и гасит такой клик.
      const openedAt = performance.now();
      const backdrop = s.el.parentElement;
      if (backdrop) {
        backdrop.addEventListener('click', (e) => {
          if (e.target === backdrop && performance.now() - openedAt < 500) e.stopImmediatePropagation();
        }, true);
      }
      openSheet = s;
      // Пока лист открыт, «Назад» в Telegram закрывает лист, а не уходит с экрана.
      setBackButton(true, () => s.close());
      // Сам запускаем, только если человек ещё не начал листать ходы.
      if (!reducedMotion()) timer = setTimeout(() => { if (player && player.index === 0 && !player.playing) player.play(); }, 450);
    };

    // ---------- Формулы по этапам ----------
    const stageSections = METHOD_STAGES.map((stage) => {
      const algs = ALGORITHMS.filter((a) => a.stage === stage.id);
      const lesson = lessonForStage(stage.id);
      const lessonBtn = () => (lesson ? h('button', {
        class: 'btn btn-ghost algs-lesson', type: 'button', dataset: { act: 'lesson', lesson: lesson.id },
        'aria-label': `Урок «${lesson.title}»`,
        onclick: () => { if (go(`/learn/${lesson.id}`)) haptic.select(); },
      }, icon('book'), 'Урок') : null);
      const headId = `algs-st-${stage.id}`;
      const head = h('div', { class: 'algs-stage-head' },
        h('h2', { class: 'section-title', id: headId }, `Шаг ${stage.step} · ${stage.title}`));
      if (!algs.length) {
        return h('section', { class: 'section algs-stage', 'aria-labelledby': headId, dataset: { stage: stage.id } },
          head,
          h('div', { class: 'algs-nof' },
            h('span', {}, 'Формул нет — только внимательность.'),
            lessonBtn()));
      }
      const cards = algs.map((alg) => {
        const { parts } = algCardParts(alg);
        return h('article', { class: 'card lrn-alg', dataset: { alg: alg.id }, 'aria-label': `Формула «${alg.name}»` },
          parts,
          h('div', { class: 'algs-actions' },
            h('button', {
              class: 'btn btn-secondary', type: 'button', dataset: { act: 'show', alg: alg.id },
              onclick: () => showDemo({
                title: alg.name,
                subtitle: `Шаг ${stage.step} · ${stage.title}`,
                start: algDemoStart(alg),
                moves: alg.moves,
                note: 'В конце кубик собран, жёлтый сверху.',
              }),
            }, icon('play'), 'Показать'),
            lessonBtn()));
      });
      return h('section', { class: 'section algs-stage', 'aria-labelledby': headId, dataset: { stage: stage.id } },
        head, h('div', { class: 'stack' }, cards));
    });

    // ---------- Нотация ----------
    const notationSec = h('section', { class: 'section algs-sec', id: 'algs-notation', 'aria-labelledby': 'algs-notation-h' },
      h('h2', { class: 'section-title', id: 'algs-notation-h' }, 'Как читать формулы'),
      h('p', { class: 'algs-nota-intro' },
        'Буква — какую грань повернуть по часовой стрелке, если смотреть прямо на неё. Штрих (\') — в обратную сторону, двойка — на пол-оборота. Нажмите на ход, чтобы увидеть его на кубике.'),
      NOTATION_GROUPS.map((g) => {
        const items = NOTATION.filter((n) => g.test(n.move));
        if (!items.length) return null;
        return [
          h('h3', { class: 'algs-nota-group' }, g.title),
          h('div', { class: 'list algs-nota' }, items.map((n) => h('button', {
            class: 'list-item', type: 'button', dataset: { move: n.move },
            'aria-label': `${n.move} — ${n.title}. ${n.text} Показать на кубике`,
            onclick: () => showDemo({ title: `${n.move} — ${n.title}`, start: SOLVED, moves: n.move, note: n.text }),
          },
          h('span', { class: `move algs-nota-move${isRotation(n.move) ? ' rotation' : ''}`, 'aria-hidden': 'true' }, n.move),
          h('span', { class: 'list-text' },
            h('span', { class: 'algs-nota-title', style: { display: 'block' } }, n.title),
            h('span', { class: 'algs-nota-text', style: { display: 'block' } }, n.text)),
          h('span', { class: 'list-end' }, icon('play', 18))))),
        ];
      }));

    // ---------- Словарик ----------
    const glossarySec = h('section', { class: 'section algs-sec', id: 'algs-glossary', 'aria-labelledby': 'algs-glossary-h' },
      h('h2', { class: 'section-title', id: 'algs-glossary-h' }, 'Словарик'),
      h('dl', { class: 'list algs-gloss', style: { margin: '0' } }, GLOSSARY.map((g) => h('div', { class: 'list-item' },
        h('dt', { class: 'algs-gloss-term' }, g.term),
        h('dd', { class: 'algs-gloss-text', style: { margin: '2px 0 0' } }, g.text)))));

    // ---------- Быстрые переходы ----------
    const jumpTo = (target) => {
      haptic.select();
      target.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    };
    const jump = h('nav', { class: 'algs-jump', 'aria-label': 'Разделы шпаргалки' },
      h('button', { class: 'chip', type: 'button', dataset: { jump: 'notation' }, onclick: () => jumpTo(notationSec) },
        icon('next', 16), 'Как читать формулы'),
      h('button', { class: 'chip', type: 'button', dataset: { jump: 'glossary' }, onclick: () => jumpTo(glossarySec) },
        icon('next', 16), 'Словарик'));

    mount(el,
      h('p', { class: 'algs-intro' }, 'Все формулы метода в одном месте. Держите кубик жёлтым центром вверх, белым — вниз.'),
      jump,
      stageSections,
      notationSec,
      glossarySec);

    // Переход сразу к разделу (например, из списка уроков → «Словарик»).
    let raf = 0;
    const section = ctx.query && ctx.query.section;
    const target = section === 'glossary' ? glossarySec : (section === 'notation' ? notationSec : null);
    if (target) raf = requestAnimationFrame(() => { raf = 0; target.scrollIntoView({ block: 'start' }); });

    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (openSheet) openSheet.close();
      openSheet = null;
    };
  },
};
