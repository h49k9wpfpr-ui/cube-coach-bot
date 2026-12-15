// Общее для экранов обучения: список уроков, урок, шпаргалка.
// Стили (один <style id="scr-learn">), карточка алгоритма с демонстрацией,
// ленивое создание кубиков, нумерация уроков.

import { h, icon, plural } from '../core/ui.js';
import { haptic } from '../core/telegram.js';
import { getProgress } from '../core/storage.js';
import { CubePlayer, moveChip } from '../core/widgets.js';
import { parseMoves } from '../cube/model.js';
import { facing } from '../render/cube3d.js';
import { LESSONS } from '../content/lessons.js';
import { algDemo, demoPlace, FIGURE_VIEWS } from './_learn-demos.js';

export { algDemo };

// ---------------------------------------------------------------------------
// Прогресс и защита от двойного касания

/**
 * id пройденных уроков. Читает прогресс бережно: в хранилище (в том числе из облака
 * Telegram) может оказаться что угодно, например `lessons: null`, — тогда экран не
 * падает, а просто считает, что пройденных уроков нет.
 */
export function doneLessonIds() {
  let lessons = null;
  try {
    lessons = getProgress().lessons;
  } catch {
    lessons = null;
  }
  const done = new Set();
  if (!lessons || typeof lessons !== 'object') return done;
  for (const l of LESSONS) {
    const rec = Object.prototype.hasOwnProperty.call(lessons, l.id) ? lessons[l.id] : null;
    if (rec && typeof rec === 'object' && rec.done) done.add(l.id);
  }
  return done;
}

export function lessonIsDone(id) {
  return doneLessonIds().has(id);
}

/**
 * Защита от двойного касания: guard() возвращает true не чаще раза в ms. Новичок часто
 * нажимает дважды — второе касание не должно переходить дальше или закрывать то, что
 * только что открылось.
 */
export function tapGuard(ms = 600) {
  let last = -Infinity;
  return () => {
    const now = performance.now();
    if (now - last < ms) return false;
    last = now;
    return true;
  };
}

/** Переход без двойных записей в истории при двойном касании. */
export function guardedNavigate(ctx, ms = 700) {
  const ok = tapGuard(ms);
  return (path, opts) => {
    if (!ok() || !ctx.isActive()) return false;
    ctx.navigate(path, opts);
    return true;
  };
}

// ---------------------------------------------------------------------------
// Уроки: группы и номера этапов

/**
 * Уроки метода (у них есть этап решателя) — «Этап 1…8». Это слово — для восьми этапов
 * везде (уроки, шпаргалка, помощник, тренировка); «шаг» в помощнике — часть этапа.
 */
export const METHOD_LESSONS = LESSONS.filter((l) => l.stage);
const FIRST_METHOD = LESSONS.findIndex((l) => l.stage);

/** Группа урока: basics — до метода, method — этапы, next — после. */
export function lessonGroup(lesson) {
  if (lesson.stage) return 'method';
  return LESSONS.indexOf(lesson) < FIRST_METHOD ? 'basics' : 'next';
}

/** Номер этапа метода (1…8) или 0. */
export function stageNumber(lesson) {
  return METHOD_LESSONS.indexOf(lesson) + 1;
}

export const GROUPS = [
  { id: 'basics', title: 'Основы' },
  { id: 'method', title: 'Метод для начинающих' },
  { id: 'next', title: 'Дальше' },
];

/** Урок, который учит этому этапу. */
export function lessonForStage(stage) {
  return LESSONS.find((l) => l.stage === stage) || null;
}

/**
 * «1 ч 20 мин», «45 мин»; rough — округлить до 5 минут (для «около …»). Число и его
 * единица склеены неразрывным пробелом: «1» не остаётся в конце строки отдельно от «ч».
 */
export function formatMinutes(minutes, rough = false) {
  const total = rough && minutes > 7 ? Math.round(minutes / 5) * 5 : minutes;
  const hrs = Math.floor(total / 60);
  const min = total % 60;
  if (!hrs) return `${min} мин`;
  return min ? `${hrs} ч ${min} мин` : `${hrs} ч`;
}

export function reducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Ленивое создание тяжёлых элементов (3D-кубиков) при приближении к экрану

/**
 * Возвращает { observe(el, create), destroy() }. create() вызывается один раз, когда el
 * оказывается ближе 500 px к видимой области. Без IntersectionObserver — сразу.
 */
export function lazyCreator(margin = '500px 0px') {
  const jobs = new Map();
  let io = null;
  if (typeof IntersectionObserver === 'function') {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const fn = jobs.get(e.target);
        jobs.delete(e.target);
        io.unobserve(e.target);
        if (fn) fn();
      }
    }, { rootMargin: margin });
  }
  return {
    observe(el, create) {
      if (!io) { create(); return; }
      jobs.set(el, create);
      io.observe(el);
    },
    destroy() {
      jobs.clear();
      if (io) io.disconnect();
      io = null;
    },
  };
}

/**
 * Заготовка той же высоты, что и CubePlayer (кубик + лента ходов + кнопки), чтобы
 * при появлении настоящего кубика страница не прыгала.
 */
export function playerSkeleton({ size = 'sm', strip = true } = {}) {
  return h('div', { class: 'player stack-sm lrn-skel', 'aria-hidden': 'true' },
    h('div', { class: `cube-stage ${size}`.trim() }, h('div', { class: 'lrn-skel-cube' })),
    strip ? h('div', { class: 'lrn-skel-strip' }) : null,
    h('div', { class: 'lrn-skel-ctrl' }));
}

// ---------------------------------------------------------------------------
// Алгоритмы

/**
 * Крупная формула фишками; sync(i) подсвечивает сделанные и текущий ход (null — сброс).
 * Формулу из 8 ходов показываем двумя половинами по 4 — так её проще читать и запоминать.
 */
export function formulaChips(moves, { label = 'Формула' } = {}) {
  const list = parseMoves(moves);
  const chips = list.map((m) => moveChip(m, { role: 'listitem' }));
  const body = list.length === 8
    ? [h('span', { class: 'lrn-formula-half' }, chips.slice(0, 4)), h('span', { class: 'lrn-formula-half' }, chips.slice(4))]
    : chips;
  const el = h('div', { class: 'lrn-formula', role: 'list', 'aria-label': `${label}: ${list.join(' ')}` }, body);
  return {
    el,
    moves: list,
    sync(index) {
      // В конце формулы фишки снова обычные: ход сделан целиком.
      const at = index === null || index >= chips.length ? null : index;
      chips.forEach((c, i) => {
        c.classList.toggle('done', at !== null && i < at);
        c.classList.toggle('current', at !== null && i === at);
      });
    },
  };
}

/**
 * Кнопка «Посмотреть снизу» / «Посмотреть сзади» (altName — ключ FIGURE_VIEWS) для кубика
 * примера или демонстрации. На телефоне кубик в тексте крутится пальцем только вбок, а с
 * обычного вида видны лишь верх, перед и право. Подпись всегда по настоящему виду: кубик
 * можно повернуть и пальцем, а двойное касание по нему возвращает обычный вид.
 * → { el, attach(player) }: кнопка работает, когда к ней привязан CubePlayer (он может
 * появиться позже — кубики в уроке создаются лениво).
 */
export function viewToggle(altName) {
  const alt = FIGURE_VIEWS[altName];
  const btn = h('button', {
    class: 'btn btn-ghost lrn-view', type: 'button', 'aria-pressed': 'false', dataset: { act: 'view', view: altName },
  });
  let player = null;
  let shown = null;
  const label = (away) => {
    if (away === shown) return;
    shown = away;
    btn.replaceChildren(icon('rotate'), away ? alt.hide : alt.show);
    btn.setAttribute('aria-pressed', String(away));
  };
  const live = () => Boolean(player && !player.destroyed);
  // Нужная грань (низ или зад) смотрит на зрителя — значит, кубик сейчас показан «оттуда».
  const isAway = () => facing(player.cube.view, alt.normal) > 0;
  const sync = () => { if (live()) label(isAway()); };
  label(false);
  btn.addEventListener('click', () => {
    if (!live()) return;
    const away = !isAway();
    haptic.light();
    player.cube.setView(away ? alt.view : alt.home, { animate: true });
    label(away);
  });
  return {
    el: btn,
    attach(p) {
      player = p;
      const later = () => setTimeout(sync, 0);
      p.stage.addEventListener('pointerup', later);
      p.stage.addEventListener('pointercancel', later);
      sync();
    },
  };
}

/**
 * Подсказка над демонстрацией формулы, которую делают не один раз или с ходами после неё:
 * «Повтор 1 из 2», «Затем U — верх влево». sync(i) — сколько ходов демонстрации сделано
 * (null — сброс); ведёт и фишки формулы (chips): на втором повторе они загораются заново.
 * el — null, если формулу делают один раз и после неё ничего нет.
 */
export function algDemoTrack(demo, chips) {
  const rep = demo.times > 1
    ? h('span', { class: 'badge lrn-demo-rep', dataset: { demo: 'rep' } })
    : null;
  const afterChips = demo.after.map((m) => moveChip(m, { role: 'listitem' }));
  const after = afterChips.length
    ? h('span', { class: 'lrn-demo-after', dataset: { demo: 'after' } },
      h('span', { class: 'lrn-demo-then' }, 'Затем'),
      h('span', { class: 'lrn-formula', role: 'list', 'aria-label': `Затем: ${demo.after.join(' ')}` }, afterChips),
      demo.afterHint ? h('span', { class: 'lrn-demo-then' }, `— ${demo.afterHint}`) : null)
    : null;
  // role listitem: в шпаргалке подсказка стоит в списке фишек формулы, сразу за ними.
  const el = rep || after ? h('div', { class: 'lrn-demo-plan', role: 'listitem' }, rep, after) : null;
  return {
    el,
    sync(i) {
      const place = i === null ? null : demoPlace(demo, i);
      chips.sync(place && place.chip !== null ? place.chip : null);
      if (rep) {
        rep.textContent = `Повтор ${place ? place.rep : 1} из ${demo.times}`;
        rep.classList.toggle('success', Boolean(place && place.done));
      }
      // Как и у формулы: в конце фишки снова обычные — всё сделано.
      afterChips.forEach((c, k) => {
        c.classList.toggle('done', Boolean(place) && place.after !== null && k < place.after);
        c.classList.toggle('current', Boolean(place) && place.after === k);
      });
    },
  };
}

/**
 * Проигрыватель-демонстрация алгоритма (кубик жёлтым вверх, в конце собран).
 * Лента ходов — сами фишки формулы (chips) или подсказка track (algDemoTrack), если формулу
 * делают не один раз. touchAction — см. Cube3D ('pan-y' в тексте урока). Возвращает CubePlayer.
 */
export function createAlgPlayer(container, { start, moves, chips, track, size = 'sm', touchAction }) {
  const lead = track || chips;
  return new CubePlayer(container, {
    start,
    moves,
    size,
    touchAction,
    showStrip: false,
    onStep: (i, p) => { if (lead) lead.sync(p.list.length ? i : null); },
    onFinish: () => haptic.light(),
  });
}

/**
 * Части карточки алгоритма: head (название и число ходов), formula (фишки), when (когда
 * применять), tip (как запомнить). parts — всё по порядку; chips — управление фишками.
 */
export function algCardParts(alg, { headingTag = 'h3' } = {}) {
  const chips = formulaChips(alg.moves);
  const count = chips.moves.length;
  const head = h('div', { class: 'lrn-alg-head' },
    h(headingTag, { class: 'lrn-alg-name' }, alg.name),
    h('span', { class: 'lrn-alg-count' }, `${count} ${plural(count, 'ход', 'хода', 'ходов')}`));
  const when = h('p', { class: 'lrn-alg-when' }, h('b', {}, 'Когда: '), alg.when);
  const tip = alg.mnemonic ? h('div', { class: 'lrn-alg-tip' },
    h('span', { class: 'lrn-alg-tip-icon', 'aria-hidden': 'true' }, '💡'),
    h('div', {}, h('b', {}, 'Как запомнить: '), alg.mnemonic)) : null;
  return { head, formula: chips.el, when, tip, parts: [head, chips.el, when, tip], chips };
}

// ---------------------------------------------------------------------------
// Стили

const CSS = `
/* ---------- общее ---------- */
.lrn-head-btn{min-height:44px;padding:0 10px;gap:6px;font-size:15px;border-radius:12px}
.lrn-head-btn svg{width:20px;height:20px}
.lrn-kicker{font-size:12px;font-weight:750;letter-spacing:.06em;text-transform:uppercase;color:var(--hint)}
.lrn-formula{display:flex;flex-wrap:wrap;gap:6px}
.lrn-formula-half{display:flex;flex-wrap:wrap;gap:6px;margin-right:14px}
.lrn-formula-half:last-child{margin-right:0}
.lrn-formula .move{min-width:46px;height:46px;padding:0 10px;border-radius:12px;font-size:20px}
/* В тёмной теме --bg2 темнее карточки, и фишки почти сливаются с ней: берём фон светлее. */
.lrn-formula .move:not(.current):not(.rotation){background:color-mix(in srgb,var(--text) 8%,var(--section))}
.lrn-formula .move.current{transform:scale(1.06)}
.lrn-alg{display:flex;flex-direction:column;gap:12px}
.lrn-alg-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.lrn-alg-name{margin:0;font-size:19px;font-weight:750;letter-spacing:-.01em;line-height:1.25}
.lrn-alg-count{flex:0 0 auto;font-size:13px;font-weight:650;color:var(--hint)}
.lrn-alg-when{margin:0;font-size:15px;line-height:1.5}
.lrn-alg-tip{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border-radius:12px;
  background:var(--bg2);font-size:15px;line-height:1.5}
.lrn-alg-tip-icon{flex:0 0 auto;line-height:1.4}
.lrn-alg-demo{display:flex;flex-direction:column;gap:10px;scroll-margin-bottom:calc(var(--tabbar-h) + var(--safe-bottom) + 12px);scroll-margin-top:calc(var(--topbar-h) + var(--safe-top) + 8px)}
.lrn-alg-demo .player{padding-top:4px}
.lrn-alg-demo-note{margin:0;text-align:center;font-size:14px;color:var(--hint)}
.lrn-view{align-self:center;min-height:44px;padding:0 14px;font-size:15px;margin-top:-4px}
.lrn-view svg{width:18px;height:18px}
.lrn-demo-plan{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px 12px;min-height:46px}
.lrn-demo-rep{font-size:14px;padding:6px 12px}
.lrn-demo-after{display:inline-flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:15px;color:var(--hint)}
.lrn-demo-after .lrn-formula{display:inline-flex}
.lrn-skel .cube-stage{display:grid;place-items:center}
.lrn-skel-cube{width:62%;height:62%;border-radius:22%;transform:rotate(45deg) scaleY(.8);
  background:color-mix(in srgb,var(--hint) 16%,transparent)}
.lrn-skel-strip{height:48px}
.lrn-skel-ctrl{height:60px}

/* ---------- список уроков ---------- */
.lsl-hero{display:flex;flex-direction:column;gap:12px}
.lsl-hero-title{margin:0;font-size:20px;font-weight:750;letter-spacing:-.01em;line-height:1.25}
.lsl-hero-sub{margin:0;font-size:15px;color:var(--hint)}
.lsl-hero .progress{height:10px}
.lsl-hero .btn{white-space:normal;text-align:center;line-height:1.25;padding-top:8px;padding-bottom:8px}
.lsl-group-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:0 4px 8px}
.lsl-group-head .section-title{margin:0}
.lsl-group-count{font-size:13px;font-weight:650;color:var(--hint);white-space:nowrap}
.lsl-row{min-height:72px;align-items:center;color:var(--text)}
.lsl-row .list-icon{width:42px;height:42px;flex-basis:42px;font-size:22px;border-radius:12px}
.list-item.lsl-row + .list-item::before,.list-item + .list-item.lsl-row::before{left:68px}
.lsl-row .list-title{display:block;line-height:1.3}
.lsl-row .list-sub{display:block;line-height:1.35;margin-top:1px}
.lsl-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:4px;font-size:13px;font-weight:600;color:var(--hint)}
.lsl-row.is-next{background:color-mix(in srgb,var(--accent) 9%,var(--section))}
.lsl-row.is-next::after{content:"";position:absolute;left:0;top:12px;bottom:12px;width:4px;border-radius:0 4px 4px 0;background:var(--accent)}
.lsl-row.is-next .lsl-meta{color:var(--accent)}
.lsl-row .list-end{flex:0 0 auto}
.lsl-check{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;
  background:var(--success);color:var(--accent-text)}
.lsl-check svg{width:17px;height:17px;stroke-width:3}
.lsl-chev{color:var(--hint);opacity:.7}
.lsl-next-badge{white-space:nowrap}

/* ---------- урок ---------- */
.lsn-article{display:flex;flex-direction:column;gap:20px}
.lsn-hero{display:flex;flex-direction:column;gap:8px;padding-top:6px}
.lsn-hero-top{display:flex;align-items:center;justify-content:space-between;gap:12px}
.lsn-hero-emoji{width:56px;height:56px;border-radius:16px;display:grid;place-items:center;font-size:30px;
  background:var(--section);box-shadow:var(--shadow)}
.lsn-hero-title{margin:4px 0 0;font-size:27px;font-weight:800;letter-spacing:-.02em;line-height:1.18}
.lsn-hero-sub{margin:0;font-size:17px;line-height:1.4;color:var(--hint)}
.lsn-article .prose{font-size:17px;line-height:1.58}
.lsn-article .prose p{margin:0 0 14px}
.lsn-article .prose p:last-child,.lsn-article .prose ul:last-child{margin-bottom:0}
.lsn-article .prose ul{margin:0 0 14px;padding-left:22px}
.lsn-article .prose li{margin:6px 0;padding-left:2px}
.lsn-article .prose li::marker{color:var(--hint)}
.lsn-article .callout{padding:14px;gap:12px;border-radius:14px}
.lsn-article .callout .prose{font-size:16px;line-height:1.5}
.lsn-article .callout .prose p,.lsn-article .callout .prose ul{margin-bottom:8px}
.lsn-article .callout .prose p:last-child,.lsn-article .callout .prose ul:last-child{margin-bottom:0}
.lsn-article .callout .callout-icon{font-size:20px;line-height:1.25}
.lsn-fig{display:flex;flex-direction:column;gap:12px;margin:0}
.lsn-cap{margin:0;font-size:15px;line-height:1.5}
.lsn-fig-hint{margin:0;text-align:center;font-size:13px;color:var(--hint)}
.lsn-fig-err{margin:0;font-size:15px;color:var(--hint)}
.lsn-quiz{display:flex;flex-direction:column;gap:12px}
.lsn-q{margin:0;font-size:17px;font-weight:650;line-height:1.4}
.lsn-opts{display:flex;flex-direction:column;gap:8px}
.lsn-opt{display:flex;align-items:center;gap:10px;width:100%;min-height:52px;padding:11px 14px;
  border:2px solid transparent;border-radius:14px;background:var(--bg2);color:var(--text);
  text-align:left;font-size:16px;line-height:1.35;touch-action:manipulation;
  transition:background-color var(--dur),border-color var(--dur),opacity var(--dur)}
.lsn-opt:active{background:var(--accent-soft)}
.lsn-opt-text{flex:1;min-width:0}
.lsn-opt-mark{flex:0 0 26px;width:26px;height:26px;border-radius:50%;display:grid;place-items:center}
.lsn-opt-mark svg{width:16px;height:16px;stroke-width:3}
.lsn-opt.is-right{border-color:var(--success);background:color-mix(in srgb,var(--success) 13%,var(--section))}
.lsn-opt.is-right .lsn-opt-mark{background:var(--success);color:var(--accent-text)}
.lsn-opt.is-wrong{border-color:var(--danger);background:color-mix(in srgb,var(--danger) 10%,var(--section))}
.lsn-opt.is-wrong .lsn-opt-mark{background:var(--danger);color:var(--accent-text)}
.lsn-opt.is-dim{opacity:.55}
.lsn-opt[disabled]{cursor:default}
.lsn-fb{padding:12px 14px;border-radius:12px;font-size:15px;line-height:1.5}
.lsn-fb:empty{display:none}
.lsn-fb.ok{background:color-mix(in srgb,var(--success) 12%,transparent)}
.lsn-fb.no{background:color-mix(in srgb,var(--danger) 9%,transparent)}
.lsn-fb-title{font-weight:750}
.lsn-play{display:flex;flex-direction:column;gap:12px}
.lsn-play-head{display:flex;flex-direction:column;gap:2px}
.lsn-play-stage{position:relative}
.lsn-play-move{position:absolute;left:0;top:0;z-index:2;min-width:64px;padding:8px 12px;border-radius:16px;
  background:var(--section);box-shadow:var(--shadow);color:var(--accent);font-size:36px;text-align:center;pointer-events:none}
.lsn-play-move.rot{font-style:italic}
.lsn-play-skel{display:grid;place-items:center}
.lsn-play-now{display:flex;flex-direction:column;justify-content:center;min-height:76px;padding:12px 14px;box-sizing:border-box}
.lsn-play-title{margin:0 0 2px;font-size:16px;font-weight:700}
.lsn-play-text{margin:0;font-size:14px;line-height:1.45;color:var(--hint)}
.lsn-play .movepad{gap:6px}
.lsn-play .cube-stage.sm{max-width:min(220px,30vh)}
.lsn-play .movepad button{color:var(--text)}
.lsn-play .movepad button.half{background:color-mix(in srgb,var(--accent) 10%,var(--section))}
.lsn-play-hist{margin:0;min-height:21px;font-size:14px;color:var(--hint);text-align:center;
  overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.lsn-play-hist.ok{color:var(--success);font-weight:650}
.lsn-practice{display:flex;flex-direction:column;gap:12px}
.lsn-practice-top{display:flex;gap:12px;align-items:flex-start}
.lsn-practice-emoji{flex:0 0 auto;font-size:28px;line-height:1.1}
.lsn-practice h3{margin:0 0 2px}
.lsn-end{display:flex;flex-direction:column;gap:12px;text-align:center}
.lsn-end-title{margin:0;font-size:19px;font-weight:750}
.lsn-end-sub{margin:0;font-size:15px;color:var(--hint)}
.lsn-end .btn{white-space:normal;line-height:1.25;padding-top:8px;padding-bottom:8px}
.lsn-end-done{display:inline-flex;align-items:center;justify-content:center;gap:8px;font-weight:750;font-size:18px}
.lsn-end-done .lsl-check{width:30px;height:30px}
.lsn-nav{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.lsn-nav-btn{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;
  min-height:64px;padding:10px 12px;border:0;border-radius:var(--radius-sm);background:var(--section);
  color:var(--text);text-align:left;box-shadow:var(--shadow);touch-action:manipulation}
.lsn-nav-btn:active{background:var(--accent-soft)}
.lsn-nav-btn.next{grid-column:2;align-items:flex-end;text-align:right}
.lsn-nav-dir{display:inline-flex;align-items:center;gap:2px;font-size:13px;font-weight:650;color:var(--accent)}
.lsn-nav-dir svg{width:16px;height:16px}
.lsn-nav-title{font-size:15px;font-weight:650;line-height:1.3}
.lsn-empty .btn{margin-top:16px}
.lsn-empty .h2{color:var(--text)}

/* ---------- шпаргалка ---------- */
.algs-intro{margin:4px 0 0;font-size:16px;line-height:1.5;color:var(--hint)}
.algs-jump{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.algs-jump .chip{min-height:44px;padding:0 16px;font-size:15px;background:var(--section);color:var(--text);box-shadow:var(--shadow);touch-action:manipulation}
.algs-jump .chip:active{background:var(--accent-soft)}
.algs-jump .chip svg{transform:rotate(90deg);color:var(--accent)}
.algs-sec{scroll-margin-top:calc(var(--topbar-h) + var(--safe-top) + 8px)}
.algs-stage{scroll-margin-top:calc(var(--topbar-h) + var(--safe-top) + 8px)}
.algs-stage-head{display:flex;align-items:baseline;gap:8px;margin:0 4px 8px}
.algs-stage-head .section-title{margin:0}
.algs-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.algs-actions .btn-secondary{flex:1 1 180px}
.algs-lesson{min-height:44px;padding:0 8px;font-size:15px}
.algs-nof{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;
  border-radius:var(--radius);background:var(--section);font-size:15px;color:var(--hint)}
.algs-nof .btn{flex:0 0 auto}
.algs-nota-intro{margin:0 4px 12px;font-size:15px;line-height:1.5;color:var(--hint)}
.algs-nota-group{margin:16px 4px 8px;font-size:14px;font-weight:700;color:var(--text)}
.algs-nota .list-item{min-height:58px;gap:12px}
.algs-nota .list-item + .list-item::before{left:78px}
.algs-nota-move{flex:0 0 52px;min-width:52px;height:40px;font-size:17px}
.algs-nota-title{font-weight:650}
.algs-nota-text{font-size:14px;line-height:1.4;color:var(--hint)}
.algs-gloss .list-item{display:block;min-height:0;padding:12px 14px}
.algs-gloss .list-item + .list-item::before{left:14px}
.algs-gloss-term{font-weight:700}
.algs-gloss-text{margin-top:2px;font-size:14px;line-height:1.45;color:var(--hint)}
.algs-sheet{display:flex;flex-direction:column;gap:10px}
.algs-sheet-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.algs-sheet-head .h2{margin:0}
.algs-sheet-head .icon-btn{margin:-6px -8px 0 0}
.algs-sheet .cube-stage{max-width:min(300px,28vh)}
.algs-sheet-note{margin:0;font-size:15px;line-height:1.5}
.algs-sheet .lrn-demo-plan{min-height:0;justify-content:flex-start;margin-left:6px}
.algs-sheet-foot{display:flex;align-items:center;gap:8px}
.algs-sheet-foot .btn-secondary{flex:1 1 auto;width:auto;min-width:0}
.algs-sheet-foot .lrn-view{flex:0 0 auto;margin:0;padding:0 10px}
/* Невысокий экран: лист с демонстрацией помещается целиком, вместе с «Готово». У формул с
   повтором или ходом после них («Повтор 1 из 2», «Затем U») кубик чуть меньше. */
@media (max-height:700px){
  .algs-sheet.has-plan .cube-stage{max-width:min(300px,24vh)}
}
/* Фишки в листе — не кнопки; на узком экране чуть меньше, чтобы «Затем U» встало рядом. */
@media (max-width:359px){
  .algs-sheet .lrn-formula .move{min-width:40px;height:40px;font-size:18px;border-radius:10px}
}
@media (max-height:620px){
  .algs-sheet{gap:8px}
  .algs-sheet .lrn-formula .move{min-width:40px;height:40px;font-size:18px;border-radius:10px}
  .algs-sheet .cube-stage{max-width:min(300px,26vh)}
  .algs-sheet.has-plan .cube-stage{max-width:min(300px,22vh)}
}

@media (max-width:359px){
  .lsn-article .card{padding:14px 12px}
  /* Общий зазор clamp(6px, 2.5vw, 10px) на 320 px — 8 px: в карточке урока с узкими полями
     пять кнопок проигрывателя тогда не помещаются. */
  .lsn-article .player-controls{gap:6px}
  .lsn-hero-title{font-size:24px}
  .lrn-formula .move{min-width:44px;height:44px;font-size:18px}
  .lsn-play-now{padding:10px 12px}
  .lsn-play-move{min-width:52px;padding:6px 8px;font-size:28px;border-radius:12px}
  .lsn-play .movepad{gap:4px}
}
/* Невысокий экран: кубик, пояснение и все кнопки тренажёра — на одном экране, без прокрутки. */
@media (max-height:700px){
  .lsn-play{gap:8px}
  .lsn-play .cube-stage.sm{max-width:min(220px,24vh)}
  .lsn-play .movepad{gap:5px}
  .lsn-play .movepad button{min-height:44px}
}
@media (prefers-reduced-motion:reduce){
  .lsn-opt,.lrn-formula .move{transition:none}
  .lrn-formula .move.current{transform:none}
}
`;

/** Вставить стили экранов обучения один раз. */
export function ensureStyle() {
  if (document.getElementById('scr-learn')) return;
  const st = document.createElement('style');
  st.id = 'scr-learn';
  st.textContent = CSS;
  document.head.appendChild(st);
}

/** Кнопка в шапке со значком и подписью. */
export function headButton(label, iconName, onClick) {
  return h('button', {
    class: 'btn btn-ghost lrn-head-btn', type: 'button', onclick: onClick,
  }, icon(iconName), label);
}
