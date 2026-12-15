// Урок (/learn/:id): статья из блоков content/lessons.js — текст, 3D-примеры (создаются
// лениво, когда подходят к экрану), карточки формул с демонстрацией, советы, вопросы,
// тренажёр ходов, кнопка тренировки. Внизу — «Урок пройден» и переход к соседним урокам.

import { h, mount, icon, renderMarkup, celebrate } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { markLessonDone } from '../core/storage.js';
import { CubePlayer, createCube, movePad, moveDuration } from '../core/widgets.js';
import {
  SOLVED, FACELETS, applyMove, applyMoves, parseMoves, invertMove, isSolved, isRotation,
} from '../cube/model.js';
import { DEFAULT_VIEW } from '../render/cube3d.js';
import { LESSONS, LESSON_BY_ID, NOTATION, trackHighlight } from '../content/lessons.js';
import { ALGORITHM_BY_ID } from '../content/algorithms.js';
import {
  ensureStyle, lessonGroup, stepNumber, METHOD_LESSONS, lazyCreator, playerSkeleton,
  algCardParts, algDemoStart, createAlgPlayer, lessonForStage, reducedMotion,
  lessonIsDone, tapGuard, guardedNavigate, formatMinutes,
} from './_learn-shared.js';

const NOTATION_BY_MOVE = Object.fromEntries(NOTATION.map((n) => [n.move, n]));
/**
 * Ходы тренажёра сверх стандартной панели (U U' D D' R R' / L L' F F' B B'): двойные,
 * средний слой и повороты всего кубика — у каждой оси все три варианта рядом.
 */
const EXTRA_MOVES = [
  'U2', 'D2', 'R2', 'L2', 'F2', 'B2',
  'M', "M'", 'M2', 'x', "x'", 'x2',
  'y', "y'", 'y2', 'z', "z'", 'z2',
];

/** Вид «снизу»: видны нижняя, передняя и правая грани. */
const VIEW_BELOW_RX = 30;

/**
 * Нужна ли примеру кнопка «Посмотреть снизу». На телефоне кубик в уроке крутится пальцем
 * только вбок (вверх-вниз палец прокручивает страницу), а нижнюю грань с обычного вида не
 * видно. Кнопка нужна, если подсвеченная деталь бывает на нижней грани («белым вниз»,
 * «загляните под кубик») или пример меняет нижнюю грань (белый крест, шахматка).
 */
function wantsBottomView(start, moves, frames) {
  if (frames && frames.some((f) => f.some((i) => FACELETS[i] && FACELETS[i].face === 'D'))) return true;
  if (!moves.length || moves.every(isRotation)) return false;
  return start.slice(27, 36) !== applyMoves(start, moves).slice(27, 36);
}

function own(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

// ---------------------------------------------------------------------------
// Блоки

function textBlock(block) {
  return renderMarkup(block.text);
}

function calloutBlock(block) {
  const warn = block.type === 'warn';
  return h('aside', { class: `callout ${warn ? 'warn' : 'tip'}`, role: 'note', 'aria-label': warn ? 'Внимание' : 'Совет' },
    h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, warn ? '⚠️' : '💡'),
    h('div', { class: 'grow' }, renderMarkup(block.text)));
}

function cubeBlock(block, env) {
  const fig = h('figure', { class: 'card lsn-fig lrn-fig', dataset: { block: 'cube', example: block.id || '' } },
    block.caption ? h('figcaption', { class: 'lsn-cap' }, block.caption) : null);
  let start;
  let moves;
  let frames = null;
  try {
    start = applyMoves(SOLVED, block.setup || '');
    moves = parseMoves(block.moves || '');
    if (block.highlight && block.highlight.length) frames = trackHighlight(block.highlight, moves);
  } catch (e) {
    console.warn('Пример урока не разобран:', block.id, e && e.message);
    fig.appendChild(h('p', { class: 'lsn-fig-err' }, 'Этот пример не открылся. Ничего страшного: текст урока объясняет то же самое.'));
    return fig;
  }
  const slot = h('div', { class: 'lsn-slot' }, playerSkeleton({ size: 'sm' }));
  fig.appendChild(slot);
  let player = null;
  let syncView = null;
  if (wantsBottomView(start, moves, frames)) {
    const viewBtn = h('button', {
      class: 'btn btn-ghost lsn-view', type: 'button', 'aria-pressed': 'false', dataset: { act: 'view' },
    });
    let shown = null;
    const label = (below) => {
      if (below === shown) return;
      shown = below;
      viewBtn.replaceChildren(icon('rotate'), below ? 'Посмотреть сверху' : 'Посмотреть снизу');
      viewBtn.setAttribute('aria-pressed', String(below));
    };
    label(false);
    // Подпись — по настоящему виду кубика: его можно повернуть и пальцем (мышью — и
    // вверх-вниз), а двойное касание по кубику возвращает обычный вид.
    syncView = () => { if (player && !player.destroyed) label(player.cube.view.rx > 0); };
    viewBtn.addEventListener('click', () => {
      if (!player || player.destroyed) return;
      const below = !(player.cube.view.rx > 0);
      haptic.light();
      player.cube.setView({ rx: below ? VIEW_BELOW_RX : DEFAULT_VIEW.rx }, { animate: true });
      label(below);
    });
    fig.appendChild(viewBtn);
  }
  if (env.firstFigure) {
    env.firstFigure = false;
    fig.appendChild(h('p', { class: 'lsn-fig-hint' },
      'Нажмите ▶ — кубик покажет ходы. Его можно покрутить пальцем вбок.'));
  }
  env.lazy.observe(slot, () => {
    if (env.dead) return;
    const skel = slot.firstChild;
    player = new CubePlayer(slot, {
      start,
      moves,
      size: 'sm',
      highlight: frames ? frames[0] : null,
      onStep: frames ? (i, p) => p.cube.highlight(frames[i] || []) : null,
    });
    if (skel) skel.remove();
    env.players.add(player);
    if (syncView) {
      const later = () => setTimeout(syncView, 0);
      player.stage.addEventListener('pointerup', later);
      player.stage.addEventListener('pointercancel', later);
    }
  });
  return fig;
}

function algBlock(block, env) {
  const alg = own(ALGORITHM_BY_ID, block.id);
  if (!alg) return null;
  const { head, formula, when, tip, chips } = algCardParts(alg);
  const demo = h('div', { class: 'lrn-alg-demo', hidden: true });
  const btn = h('button', {
    class: 'btn btn-secondary btn-block', type: 'button', 'aria-expanded': 'false', dataset: { act: 'alg-show' },
  });
  let player = null;
  let timer = 0;
  const label = (open) => btn.replaceChildren(icon(open ? 'close' : 'play'), open ? 'Скрыть' : 'Показать на кубике');
  label(false);
  const hide = () => {
    clearTimeout(timer);
    if (player) {
      env.players.delete(player);
      player.destroy();
      player = null;
    }
    chips.sync(null);
    demo.replaceChildren();
    demo.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    label(false);
  };
  const show = () => {
    demo.hidden = false;
    player = createAlgPlayer(demo, { start: algDemoStart(alg), moves: chips.moves, chips, size: 'sm' });
    env.players.add(player);
    demo.appendChild(h('p', { class: 'lrn-alg-demo-note' }, 'Жёлтый центр сверху. В конце формулы кубик собран.'));
    btn.setAttribute('aria-expanded', 'true');
    label(true);
    // Кубик появляется под кнопкой — показать его целиком, а не играть за краем экрана.
    const still = reducedMotion();
    demo.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    if (!still) {
      // Сам запускаем, только если человек ещё не начал листать ходы.
      timer = setTimeout(() => { if (player && !env.dead && player.index === 0 && !player.playing) player.play(); }, 700);
    }
  };
  // Двойное касание не должно открыть и тут же закрыть демонстрацию.
  const toggleOk = tapGuard(450);
  btn.addEventListener('click', () => {
    if (!toggleOk()) return;
    haptic.light();
    if (player) hide();
    else show();
  });
  env.cleanups.push(() => clearTimeout(timer));
  return h('section', {
    class: 'card lrn-alg lrn-pan', 'aria-label': `Формула «${alg.name}»`, dataset: { block: 'alg', alg: alg.id },
  // Кнопка и кубик — сразу под формулой: фишки ходов и кубик видны одновременно.
  }, h('span', { class: 'lrn-kicker' }, 'Формула'), head, formula, btn, demo, when, tip);
}

function quizBlock(block, n, total) {
  const fb = h('div', { class: 'lsn-fb', role: 'status', 'aria-live': 'polite' });
  let solved = false;
  let tries = 0;
  const options = (block.options || []).map((text, i) => {
    const mark = h('span', { class: 'lsn-opt-mark', 'aria-hidden': 'true' });
    const btn = h('button', { class: 'lsn-opt', type: 'button', dataset: { i: String(i) } },
      h('span', { class: 'lsn-opt-text' }, text), mark);
    btn.addEventListener('click', () => {
      if (solved || btn.disabled) return;
      if (i === block.answer) {
        solved = true;
        haptic.success();
        btn.classList.add('is-right');
        mark.replaceChildren(icon('check'));
        for (const o of options) {
          o.disabled = true;
          if (o !== btn && !o.classList.contains('is-wrong')) o.classList.add('is-dim');
        }
        fb.className = 'lsn-fb ok';
        mount(fb, h('div', { class: 'lsn-fb-title' }, tries ? 'Верно!' : 'Верно, с первого раза!'),
          block.explain ? h('div', {}, block.explain) : null);
      } else {
        tries += 1;
        haptic.error();
        const hadFocus = document.activeElement === btn;
        btn.classList.add('is-wrong');
        btn.disabled = true;
        mark.replaceChildren(icon('close'));
        fb.className = 'lsn-fb no';
        mount(fb, h('div', { class: 'lsn-fb-title' }, 'Не совсем'),
          h('div', {}, 'Ничего страшного — выберите другой вариант.'));
        // Выключенная кнопка теряет фокус: с клавиатуры продолжаем со следующего варианта.
        if (hadFocus) {
          const nextOpt = options.find((o) => !o.disabled);
          if (nextOpt) nextOpt.focus({ preventScroll: true });
        }
      }
    });
    return btn;
  });
  return h('section', { class: 'card lsn-quiz', 'aria-label': `Вопрос ${n} из ${total}`, dataset: { block: 'quiz', quiz: String(n) } },
    h('span', { class: 'lrn-kicker' }, total > 1 ? `Проверьте себя · ${n} из ${total}` : 'Проверьте себя'),
    h('p', { class: 'lsn-q' }, block.question),
    h('div', { class: 'lsn-opts', role: 'group', 'aria-label': 'Варианты ответа' }, options),
    fb);
}

function notationBlock(env) {
  let state = SOLVED;
  let cube = null;
  const history = [];

  // Порядок сверху вниз: кубик (последний ход — крупно в его углу) → что значит этот ход →
  // кнопки ходов. На маленьком экране, когда видны кнопки, над ними видны и пояснение,
  // и кубик: не нужно прокручивать туда-обратно после каждого нажатия.
  const letter = h('div', { class: 'lsn-play-move big-move', 'aria-hidden': 'true', hidden: true });
  const now = h('div', { class: 'card-flat lsn-play-now', 'aria-live': 'polite' });
  const hist = h('p', { class: 'lsn-play-hist' });
  const undoBtn = h('button', { class: 'btn btn-secondary', type: 'button', dataset: { act: 'undo' } }, icon('undo'), 'Отменить');
  const resetBtn = h('button', { class: 'btn btn-ghost', type: 'button', dataset: { act: 'reset' } }, icon('refresh'), 'Сбросить');

  let shown = { move: null, note: '' };
  const showMove = (move, note = '') => {
    shown = { move, note };
    if (!move) {
      letter.hidden = true;
      letter.textContent = '';
      mount(now,
        h('p', { class: 'lsn-play-title' }, 'Нажмите на любой ход'),
        h('p', { class: 'lsn-play-text' }, 'Кубик повернётся, а здесь появится, что значит этот ход.'));
      return;
    }
    const info = NOTATION_BY_MOVE[move];
    letter.hidden = false;
    letter.textContent = move;
    letter.classList.toggle('rot', isRotation(move));
    mount(now,
      h('span', { class: 'visually-hidden' }, `Ход ${move}. `),
      h('p', { class: 'lsn-play-title' }, note || (info ? info.title : move)),
      h('p', { class: 'lsn-play-text' }, info ? info.text : ''));
  };

  const sync = () => {
    undoBtn.disabled = history.length === 0;
    resetBtn.disabled = history.length === 0;
    hist.classList.remove('ok');
    if (!history.length) {
      hist.textContent = 'Кубик собран. Попробуйте R, а затем R\'.';
      return;
    }
    const tail = history.length > 10 ? '… ' + history.slice(-10).join(' ') : history.join(' ');
    if (history.some((m) => !isRotation(m)) && isSolved(state)) {
      hist.classList.add('ok');
      hist.textContent = `Кубик снова собран! 👍 Ходы: ${tail}`;
    } else {
      hist.textContent = `Ходы (${history.length}): ${tail}`;
    }
  };

  const play = (move) => {
    const before = state;
    state = applyMove(state, move);
    if (!cube) return;
    // Нажали, пока кубик ещё крутит прошлый ход: прошлые ходы — сразу, анимация — только
    // у нового. Иначе при быстрых нажатиях кубик отстаёт от крупной подписи и потом
    // долго доигрывает очередь.
    if (cube.playing) cube.setState(before);
    cube.play(move, { duration: moveDuration() }).catch(() => {});
  };

  const doMove = (move) => {
    history.push(move);
    play(move);
    showMove(move);
    sync();
  };

  undoBtn.addEventListener('click', () => {
    if (!history.length) return;
    haptic.light();
    const last = history.pop();
    const inv = invertMove(last);
    play(inv);
    showMove(inv, `Отменили ${last}`);
    sync();
  });
  resetBtn.addEventListener('click', () => {
    haptic.light();
    history.length = 0;
    state = SOLVED;
    if (cube) {
      cube.setState(SOLVED);
      cube.resetView();
    }
    showMove(null);
    sync();
  });

  const extra = EXTRA_MOVES.map((m) => h('button', {
    type: 'button',
    class: isRotation(m) ? 'rot' : 'half',
    'aria-label': `Ход ${m}`,
    onclick: () => { haptic.light(); doMove(m); },
  }, m));
  const pad = movePad({ onMove: doMove, rotations: false, extra });

  const cubeSlot = h('div', { class: 'lsn-play-cube' },
    h('div', { class: 'cube-stage sm lsn-play-skel' }, h('div', { class: 'lrn-skel-cube' })));
  env.lazy.observe(cubeSlot, () => {
    if (env.dead) return;
    const placeholder = cubeSlot.firstChild;
    cube = createCube(cubeSlot, { state, size: 'sm', interactive: true }).cube;
    if (placeholder) placeholder.remove();
    env.cubes.add(cube);
  });

  // Высота пояснения — по самому длинному описанию хода при текущей ширине, чтобы кнопки
  // под ним не прыгали при нажатиях.
  let lastWidth = 0;
  const fitNow = () => {
    const w = now.clientWidth;
    if (!w || w === lastWidth) return;
    lastWidth = w;
    const keep = shown;
    now.setAttribute('aria-live', 'off'); // замеры не зачитываются вслух
    now.style.minHeight = '';
    let max = 0;
    for (const m of [null, ...NOTATION.map((n) => n.move)]) {
      showMove(m);
      max = Math.max(max, now.offsetHeight);
    }
    showMove(keep.move, keep.note);
    now.style.minHeight = `${Math.ceil(max)}px`;
    now.setAttribute('aria-live', 'polite');
  };
  if (typeof ResizeObserver === 'function') {
    // Меряем в следующем кадре: менять высоту прямо в обработчике ResizeObserver нельзя.
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!env.dead) fitNow(); });
    });
    ro.observe(now);
    env.cleanups.push(() => { ro.disconnect(); if (raf) cancelAnimationFrame(raf); });
  }

  showMove(null);
  sync();
  return h('section', { class: 'lsn-play lrn-pan', 'aria-label': 'Тренажёр ходов', dataset: { block: 'notation' } },
    h('div', { class: 'lsn-play-head' },
      h('span', { class: 'lrn-kicker' }, 'Тренажёр'),
      h('h3', { class: 'h3' }, 'Покрутите сами')),
    h('div', { class: 'lsn-play-stage' }, cubeSlot, letter),
    now, pad,
    h('div', { class: 'grid-2' }, undoBtn, resetBtn),
    hist);
}

function practiceBlock(block, go) {
  const stageLesson = lessonForStage(block.stage);
  const name = stageLesson ? stageLesson.title : '';
  return h('section', { class: 'card lsn-practice', dataset: { block: 'practice' } },
    h('div', { class: 'lsn-practice-top' },
      h('span', { class: 'lsn-practice-emoji', 'aria-hidden': 'true' }, '🎯'),
      h('div', { class: 'grow' },
        h('h3', { class: 'h3' }, 'Попробуйте сами'),
        h('p', { class: 'muted small' }, name
          ? `Виртуальный кубик будет ждать в начале этапа «${name}». Застрянете — есть подсказка.`
          : 'Потренируйтесь на виртуальном кубике. Застрянете — есть подсказка.'))),
    h('button', {
      class: 'btn btn-secondary btn-block', type: 'button', dataset: { act: 'practice' },
      onclick: () => { if (go(`/practice/${encodeURIComponent(block.stage)}`)) haptic.medium(); },
    }, icon('target'), 'Тренироваться'));
}

// ---------------------------------------------------------------------------
// Экран

function notFound(el, ctx) {
  ctx.setTitle('Урок не найден');
  mount(el, h('div', { class: 'empty lsn-empty' },
    h('div', { class: 'emoji', 'aria-hidden': 'true' }, '🤔'),
    h('h2', { class: 'h2' }, 'Такого урока нет'),
    h('p', {}, 'Возможно, ссылка устарела. Все уроки — по порядку в списке.'),
    h('button', {
      class: 'btn btn-primary btn-lg', type: 'button', dataset: { act: 'to-list' },
      onclick: () => { haptic.light(); ctx.navigate('/learn', { replace: true }); },
    }, icon('book'), 'Ко всем урокам')));
}

export default {
  title: 'Урок',

  async mount(el, ctx) {
    ensureStyle();
    const lesson = own(LESSON_BY_ID, String(ctx.params.id || ''));
    if (!lesson) {
      notFound(el, ctx);
      return () => {};
    }
    ctx.setTitle(lesson.title);

    const index = LESSONS.indexOf(lesson);
    const prev = LESSONS[index - 1] || null;
    const next = LESSONS[index + 1] || null;
    const env = {
      lazy: lazyCreator(), players: new Set(), cubes: new Set(), cleanups: [], firstFigure: true, dead: false,
    };
    // Двойное касание любой кнопки перехода — один переход.
    const go = guardedNavigate(ctx);
    const goLesson = (l) => go(`/learn/${l.id}`, { replace: true });

    // Шапка статьи
    const group = lessonGroup(lesson);
    const where = group === 'method'
      ? `Шаг ${stepNumber(lesson)} из ${METHOD_LESSONS.length}`
      : (group === 'basics' ? 'Основы' : 'Дальше');
    const doneBadge = h('span', { class: 'badge success', hidden: !lessonIsDone(lesson.id) }, icon('check', 14), 'Пройден');
    const hero = h('header', { class: 'lsn-hero' },
      h('div', { class: 'lsn-hero-top' },
        h('div', { class: 'lsn-hero-emoji', 'aria-hidden': 'true' }, lesson.emoji),
        doneBadge),
      h('span', { class: 'lrn-kicker' }, `${where} · ${formatMinutes(lesson.minutes)}`),
      h('h2', { class: 'lsn-hero-title' }, lesson.title),
      lesson.subtitle ? h('p', { class: 'lsn-hero-sub' }, lesson.subtitle) : null);

    // Блоки
    const quizTotal = lesson.blocks.filter((b) => b.type === 'quiz').length;
    let quizN = 0;
    const blocks = [];
    for (const block of lesson.blocks) {
      let node = null;
      try {
        switch (block.type) {
          case 'text': node = textBlock(block); break;
          case 'tip':
          case 'warn': node = calloutBlock(block); break;
          case 'cube': node = cubeBlock(block, env); break;
          case 'alg': node = algBlock(block, env); break;
          case 'quiz': quizN += 1; node = quizBlock(block, quizN, quizTotal); break;
          case 'notation': node = notationBlock(env); break;
          case 'practice': node = block.stage ? practiceBlock(block, go) : null; break;
          default: node = null;
        }
      } catch (e) {
        console.warn('Блок урока не показан:', block.type, e && e.message);
        node = null;
      }
      if (node) blocks.push(node);
    }

    // Конец урока
    const end = h('section', { class: 'card lsn-end', 'aria-label': 'Конец урока' });
    // «Урок пройден» сменяется кнопкой «Следующий урок» на том же месте: второе касание
    // двойного нажатия не должно сразу увести на следующий урок.
    const endTap = tapGuard(700);
    const renderEnd = (focus = false) => {
      const done = lessonIsDone(lesson.id);
      doneBadge.hidden = !done;
      if (!done) {
        mount(end,
          h('p', { class: 'lsn-end-title' }, 'Дочитали до конца?'),
          h('p', { class: 'lsn-end-sub' }, 'Отметьте урок — так легче видеть, сколько уже пройдено.'),
          h('button', {
            class: 'btn btn-primary btn-lg btn-block', type: 'button', dataset: { act: 'done' },
            onclick: () => {
              if (!endTap()) return;
              markLessonDone(lesson.id);
              haptic.success();
              celebrate();
              renderEnd(true);
            },
          }, icon('check'), 'Урок пройден'));
        return;
      }
      // Последний урок: именно к списку уроков (ctx.back() мог бы увести на главную,
      // если урок открыли оттуда).
      const action = next
        ? h('button', {
          class: 'btn btn-primary btn-lg btn-block', type: 'button', dataset: { act: 'next' },
          onclick: () => { if (endTap() && goLesson(next)) haptic.medium(); },
        }, `Следующий урок: ${next.title}`, icon('next'))
        : h('button', {
          class: 'btn btn-primary btn-lg btn-block', type: 'button', dataset: { act: 'list' },
          onclick: () => { if (endTap() && go('/learn', { replace: true })) haptic.medium(); },
        }, icon('book'), 'Ко всем урокам');
      mount(end,
        h('div', { class: 'lsn-end-done' }, h('span', { class: 'lsl-check', 'aria-hidden': 'true' }, icon('check')), 'Урок пройден'),
        h('p', { class: 'lsn-end-sub' }, next
          ? `Дальше — «${next.title}», ${formatMinutes(next.minutes)}.`
          : 'Это был последний урок. Вы знаете весь метод — осталось набить руку!'),
        action);
      if (focus) action.focus({ preventScroll: true });
    };
    renderEnd();

    // «Предыдущий» / «Следующий», а не «Назад»: кнопка «Назад» в шапке ведёт к списку.
    const navBtn = (l, dir) => h('button', {
      class: `lsn-nav-btn ${dir}`, type: 'button', dataset: { act: `nav-${dir}` },
      'aria-label': `${dir === 'prev' ? 'Предыдущий' : 'Следующий'} урок: ${l.title}`,
      onclick: () => { if (goLesson(l)) haptic.select(); },
    },
    h('span', { class: 'lsn-nav-dir' }, dir === 'prev' ? icon('prev') : null, dir === 'prev' ? 'Предыдущий' : 'Следующий', dir === 'next' ? icon('next') : null),
    h('span', { class: 'lsn-nav-title' }, l.title));
    const nav = (prev || next)
      ? h('nav', { class: 'lsn-nav', 'aria-label': 'Другие уроки' }, prev ? navBtn(prev, 'prev') : null, next ? navBtn(next, 'next') : null)
      : null;

    mount(el, h('article', { class: 'lsn-article', dataset: { lesson: lesson.id } }, hero, blocks, end, nav));

    return () => {
      env.dead = true;
      for (const fn of env.cleanups.splice(0)) {
        try { fn(); } catch (e) { console.warn(e); }
      }
      env.lazy.destroy();
      for (const p of env.players) {
        try { p.destroy(); } catch (e) { console.warn(e); }
      }
      env.players.clear();
      for (const c of env.cubes) {
        try { c.destroy(); } catch (e) { console.warn(e); }
      }
      env.cubes.clear();
    };
  },
};
