// Главная: приветствие, знакомство для нового человека или прогресс для вернувшегося,
// продолжение незаконченной сборки, крупные плитки разделов, статистика и совет дня.

import { h, mount, icon, formatTime, plural } from '../core/ui.js';
import { haptic, userFirstName } from '../core/telegram.js';
import { get, onChange } from '../core/storage.js';
import { createCube } from '../core/widgets.js';
import { invertMoves, SOLVED } from '../cube/model.js';
import { LESSONS, TIPS } from '../content/lessons.js';
import { STAGES } from '../cube/solver-beginner.js';
import {
  ensureHubStyle, getTimes, bestTime, tipOfDay, describeSolveSession, readProgress, lessonDone, practiceTotal,
} from './_hub-common.js';

/** Короткие «запутывания» для кубика-заставки: он медленно запутывается и собирается обратно. */
const HERO_SEQUENCES = [
  ['R', 'U', "R'", "U'"],
  ['F', 'R', 'U', "R'"],
  ["L'", 'U', 'R', "U'"],
  ['R', 'F', "U'", 'L'],
];
const HERO_MOVE_MS = 560;

/** Ключи хранилища, от которых зависит главная. */
const WATCHED = new Set(['progress', 'times', 'solveSession']);

function motionQuery() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return null;
  }
}

/**
 * Медленная петля кубика-заставки. Возвращает функцию остановки.
 * На фоне (вкладка скрыта) — ждёт, не тратит батарею.
 */
function startHeroLoop(cube) {
  const ac = new AbortController();
  const { signal } = ac;
  const sleep = (ms) => new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); resolve(); };
    const t = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
  (async () => {
    let k = 0;
    await sleep(900);
    while (!signal.aborted) {
      if (document.hidden) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(1000);
        continue;
      }
      const seq = HERO_SEQUENCES[k % HERO_SEQUENCES.length];
      k += 1;
      // eslint-disable-next-line no-await-in-loop
      await cube.playMoves(seq, { duration: HERO_MOVE_MS, pause: 160, signal });
      // eslint-disable-next-line no-await-in-loop
      await sleep(900);
      if (signal.aborted) break;
      // eslint-disable-next-line no-await-in-loop
      await cube.playMoves(invertMoves(seq), { duration: HERO_MOVE_MS, pause: 160, signal });
      // eslint-disable-next-line no-await-in-loop
      await sleep(2400);
    }
  })().catch(() => { /* кубик уничтожен — петля просто заканчивается */ });
  return () => ac.abort();
}

function nextLesson(progress) {
  return LESSONS.find((l) => !lessonDone(progress, l.id)) || null;
}

function lessonsDoneCount(progress) {
  return LESSONS.filter((l) => lessonDone(progress, l.id)).length;
}

export default {
  title: 'Главная',

  async mount(el, ctx) {
    ensureHubStyle();

    // Двойное касание не должно открыть экран дважды (иначе «Назад» придётся жать два раза).
    let leaving = false;
    const go = (path, opts) => {
      if (leaving || !ctx.isActive()) return;
      leaving = true;
      haptic.light();
      ctx.navigate(path, opts);
    };

    ctx.setActions([
      h('button', {
        class: 'icon-btn', type: 'button', 'aria-label': 'Настройки', title: 'Настройки',
        onclick: () => go('/settings'),
      }, icon('gear')),
    ]);

    let stopHero = null;
    let heroCube = null;
    const motion = motionQuery();
    const reducedMotion = () => Boolean(motion && motion.matches);

    function teardownHero() {
      if (stopHero) { stopHero(); stopHero = null; }
      if (heroCube) { heroCube.destroy(); heroCube = null; }
    }

    // «Уменьшить движение» включили или выключили, пока экран открыт: кубик-заставка слушается сразу.
    function onMotionChange() {
      if (!heroCube) return;
      if (reducedMotion()) {
        if (stopHero) { stopHero(); stopHero = null; }
        heroCube.cube.setState(SOLVED);
      } else if (!stopHero) {
        stopHero = startHeroLoop(heroCube.cube);
      }
    }
    if (motion && motion.addEventListener) motion.addEventListener('change', onMotionChange);

    function greeting() {
      const name = userFirstName().trim();
      return name ? `Привет, ${name}!` : 'Привет!';
    }

    /* ---------- Новый человек ---------- */
    function renderNewcomer() {
      const cubeBox = h('div', { class: 'home-hero-cube', 'aria-hidden': 'true' });
      const card = h('section', { class: 'card home-hero', 'aria-labelledby': 'home-hero-title' },
        h('div', { class: 'home-hero-top' },
          cubeBox,
          h('div', { class: 'grow' },
            h('h2', { class: 'home-hero-title', id: 'home-hero-title' }, 'Научим собирать кубик 3×3 с\u00a0нуля'),
            h('p', { class: 'home-hero-lead' }, 'Шаг за шагом, с\u00a0подсказками — даже если вы ни\u00a0разу не\u00a0пробовали.'))),
        // Кнопки — сразу под заголовком: в Telegram на телефоне с небольшим экраном (360×584)
        // они иначе уходят под нижнюю панель. Преимущества — ниже, как пояснение.
        h('div', { class: 'home-hero-actions' },
          h('button', {
            class: 'btn btn-primary btn-lg btn-block', type: 'button', 'data-act': 'first-lesson',
            onclick: () => go(`/learn/${LESSONS[0].id}`),
          }, 'Начать первый урок'),
          h('button', {
            class: 'btn btn-secondary btn-block', type: 'button', 'data-act': 'solve-mine',
            onclick: () => go('/cube'),
          }, icon('cube'), 'Сразу собрать мой кубик')),
        h('ul', { class: 'home-benefits' },
          h('li', {},
            h('span', { class: 'home-benefit-icon', 'aria-hidden': 'true' }, '📚'),
            h('span', {}, `${LESSONS.length} коротких уроков — от первого поворота до сборки`)),
          h('li', {},
            h('span', { class: 'home-benefit-icon', 'aria-hidden': 'true' }, '🧩'),
            h('span', {}, 'Покажите свой кубик — подскажем каждый ход')),
          h('li', {},
            h('span', { class: 'home-benefit-icon', 'aria-hidden': 'true' }, '🎯'),
            h('span', {}, 'Тренажёр этапов и таймер'))));

      const view = [
        h('div', { class: 'home-hello' },
          h('h2', { class: 'h1' }, greeting()),
          h('p', { class: 'muted' }, 'Рады знакомству!')),
        card,
      ];
      return { view, cubeBox };
    }

    /* ---------- Вернувшийся человек ---------- */
    function progressCard(progress) {
      const total = LESSONS.length;
      const done = lessonsDoneCount(progress);
      const next = nextLesson(progress);
      const pct = Math.round((done / total) * 100);
      const bar = h('div', {
        class: 'progress', role: 'progressbar', 'aria-label': 'Пройдено уроков',
        'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done),
      }, h('i', { style: { width: `${pct}%` } }));

      if (!next) {
        return h('section', { class: 'card card-accent home-progress', 'data-card': 'progress' },
          h('div', { class: 'home-progress-head' },
            h('span', { class: 'home-progress-label' }, 'Обучение'),
            h('span', { class: 'home-progress-count' }, `${done} из ${total}`)),
          bar,
          h('p', { class: 'home-progress-title' }, 'Все уроки пройдены! 🎉'),
          h('p', { class: 'muted small' }, 'Теперь соберите кубик на время или отработайте трудный этап.'),
          h('button', {
            class: 'btn btn-lg btn-block btn-on-accent', type: 'button', 'data-act': 'continue',
            onclick: () => go('/timer'),
          }, h('span', { class: 'home-next-text' }, 'Засечь время'), icon('next')));
      }

      const verb = done === 0 ? 'Начать' : 'Продолжить';
      return h('section', { class: 'card card-accent home-progress', 'data-card': 'progress' },
        h('div', { class: 'home-progress-head' },
          h('span', { class: 'home-progress-label' }, 'Обучение'),
          h('span', { class: 'home-progress-count' }, `${done} из ${total} ${plural(total, 'урока', 'уроков', 'уроков')}`)),
        bar,
        h('button', {
          class: 'btn btn-lg btn-block btn-on-accent', type: 'button', 'data-act': 'continue',
          'aria-label': `${verb}: ${next.title}`,
          onclick: () => go(`/learn/${next.id}`),
        }, h('span', { class: 'home-next-text' }, `${verb}: ${next.emoji ? `${next.emoji}\u00a0` : ''}${next.title}`), icon('next')));
    }

    function resumeCard() {
      const info = describeSolveSession(get('solveSession', null));
      if (!info) return null;
      const modeText = info.mode === 'fast' ? 'Быстрая сборка' : 'Сборка с обучением';
      let sub = 'Начатая сборка ждёт вас';
      let bar = null;
      if (info.total && info.done !== null) {
        sub = `ход ${Math.min(info.done + 1, info.total)} из ${info.total}`;
        const pct = Math.round((info.done / info.total) * 100);
        bar = h('span', { class: 'home-resume-bar' },
          h('span', { class: 'progress grow', 'aria-hidden': 'true' }, h('i', { style: { width: `${pct}%` } })),
          h('span', { class: 'home-resume-count' }, sub));
      } else if (info.stage) {
        const st = STAGES.find((x) => x.id === info.stage);
        if (st) sub = `этап «${st.title}»`;
      }
      return h('button', {
        class: 'card card-tap home-resume', type: 'button', 'data-card': 'resume',
        'aria-label': `Продолжить сборку. ${modeText}, ${sub}`,
        // Режим — явно: экран сборки открывает сохранённую сборку в её же режиме, а не
        // «с обучением» с нуля, даже если за этот запуск вводили кубик (ctx.session.cube).
        onclick: () => go('/solve', { query: { resume: '1', mode: info.mode } }),
      },
      h('span', { class: 'home-resume-icon', 'aria-hidden': 'true' }, icon('cube')),
      h('span', { class: 'home-resume-body' },
        h('span', { class: 'home-resume-title' }, 'Продолжить сборку'),
        h('span', { class: 'home-resume-sub' }, bar ? modeText : `${modeText} · ${sub}`),
        bar),
      h('span', { class: 'home-resume-end', 'aria-hidden': 'true' }, icon('next', 20)));
    }

    function tile({ act, iconName, title, sub, path }) {
      return h('button', {
        class: 'home-tile', type: 'button', 'data-act': act, onclick: () => go(path),
      },
      h('span', { class: 'home-tile-icon', 'aria-hidden': 'true' }, icon(iconName)),
      h('span', { class: 'home-tile-title' }, title),
      h('span', { class: 'home-tile-sub' }, sub));
    }

    function stat(value, label, key) {
      return h('div', { class: 'home-stat', 'data-stat': key },
        h('div', { class: 'home-stat-value' }, value),
        h('div', { class: 'home-stat-label' }, label));
    }

    function renderReturning(progress, times) {
      const done = lessonsDoneCount(progress);
      const best = bestTime(times);
      const solves = progress.solves;
      const tip = tipOfDay(TIPS);
      // Незаконченная сборка — первой: у человека в руках наполовину собранный кубик.
      // Цифры (уроки, лучшее время) — в карточке прогресса и в «Ваших успехах», на плитках
      // их не повторяем, там — что делает раздел.
      return [
        h('div', { class: 'home-hello' },
          h('h2', { class: 'h1' }, greeting()),
          h('p', { class: 'muted' }, 'Рады снова вас видеть. Продолжим?')),
        resumeCard(),
        progressCard(progress),
        h('div', { class: 'home-tiles', role: 'group', 'aria-label': 'Разделы' },
          tile({ act: 'tile-cube', iconName: 'cube', title: 'Собрать мой кубик', sub: 'Подскажем каждый ход', path: '/cube' }),
          tile({ act: 'tile-learn', iconName: 'book', title: 'Уроки', sub: 'Метод по шагам, с\u00a0нуля', path: '/learn' }),
          tile({ act: 'tile-train', iconName: 'target', title: 'Тренировка', sub: 'Каждый этап отдельно', path: '/train' }),
          tile({ act: 'tile-timer', iconName: 'timer', title: 'Таймер', sub: 'Засеките время сборки', path: '/timer' })),
        h('section', { class: 'section', 'aria-labelledby': 'home-stats-title' },
          h('h2', { class: 'section-title', id: 'home-stats-title' }, 'Ваши успехи'),
          h('div', { class: 'home-stats' },
            stat(String(solves), plural(solves, 'кубик собран', 'кубика собрано', 'кубиков собрано'), 'solves'),
            stat(best !== null ? formatTime(best) : '—', best !== null ? 'лучшее время' : 'лучшего времени пока нет', 'best'),
            stat(String(done), plural(done, 'урок пройден', 'урока пройдено', 'уроков пройдено'), 'lessons'))),
        tip ? h('div', { class: 'callout tip home-tip', 'data-card': 'tip' },
          h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, '💡'),
          h('div', {},
            h('div', { class: 'home-tip-title' }, 'Совет дня'),
            h('div', { class: 'home-tip-text' }, tip))) : null,
      ];
    }

    /**
     * Новый человек — ещё ничего не делал: ни уроков, ни сборок, ни тренировок, ни времени в
     * таймере и нет начатой сборки (иначе он не увидел бы карточку «Продолжить сборку»).
     */
    function isNewcomer(progress, times) {
      const lessonsDone = Object.values(progress.lessons).some((l) => l && typeof l === 'object' && l.done);
      return !lessonsDone && progress.solves === 0 && progress.guided === 0 && practiceTotal(progress) === 0
        && times.length === 0 && !describeSolveSession(get('solveSession', null));
    }

    let mode = null; // 'new' | 'back'
    function render() {
      const progress = readProgress();
      const times = getTimes();
      const nextMode = isNewcomer(progress, times) ? 'new' : 'back';
      const wrap = h('div', { class: 'stack home', 'data-mode': nextMode });
      if (nextMode === 'new') {
        const { view, cubeBox } = renderNewcomer();
        if (mode === 'new' && heroCube) {
          // Кубик-заставку не пересоздаём: просто переносим в новую разметку.
          cubeBox.appendChild(heroCube.stage);
        } else {
          teardownHero();
          const made = createCube(cubeBox, { interactive: false });
          heroCube = {
            cube: made.cube,
            stage: made.stage,
            destroy() { made.cube.destroy(); made.stage.remove(); },
          };
          if (!reducedMotion()) stopHero = startHeroLoop(made.cube);
        }
        mount(wrap, view);
      } else {
        teardownHero();
        mount(wrap, renderReturning(progress, times));
      }
      mode = nextMode;
      mount(el, wrap);
    }

    render();

    // Данные могли прийти из облака Telegram или с другого экрана — перерисовываем.
    let pending = 0;
    const offChange = onChange((key) => {
      if (!WATCHED.has(key) || !ctx.isActive()) return;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        pending = 0;
        if (ctx.isActive()) render();
      });
    });

    return () => {
      offChange();
      cancelAnimationFrame(pending);
      if (motion && motion.removeEventListener) motion.removeEventListener('change', onMotionChange);
      teardownHero();
    };
  },
};
