// Настройки: как показывать кубик (скорость с живым превью, буквы на наклейках, стрелки),
// помощник и таймер, вибрация, данные (сброс с подтверждением) и «О приложении».
// Каждая настройка применяется сразу: setSetting → оболочка и другие экраны видят новое значение.

import { h, mount, icon, plural, formatTime } from '../core/ui.js';
import { haptic, confirmDialog, inTelegram } from '../core/telegram.js';
import {
  remove, getSettings, setSetting, resetProgress, onChange,
} from '../core/storage.js';
import { createCube, moveDuration } from '../core/widgets.js';
import { LESSONS } from '../content/lessons.js';
import {
  ensureHubStyle, getTimes, bestTime, readProgress, lessonDone, practiceTotal, hubToast, ensureTopbarBackIcon,
} from './_hub-common.js';

const APP_VERSION = '0.1.0';

/** Варианты скорости анимации (множитель). */
const SPEEDS = [
  { value: 0.6, label: 'Медленно' },
  { value: 1, label: 'Обычно' },
  { value: 1.7, label: 'Быстро' },
  { value: 2.6, label: 'Очень быстро' },
];

/** Ход, который показывает превью: туда и обратно, чтобы кубик не запутывался. */
const PREVIEW_MOVES = ['R', "R'", 'U', "U'"];

function nearestSpeed(v) {
  const x = Number(v) || 1;
  let best = SPEEDS[1];
  for (const s of SPEEDS) if (Math.abs(s.value - x) < Math.abs(best.value - x)) best = s;
  return best.value;
}

export default {
  title: 'Настройки',

  async mount(el, ctx) {
    ensureHubStyle();
    ensureTopbarBackIcon();

    let selfWrite = false;
    /** Записать настройку, не перерисовывая экран из-за собственного изменения. */
    const write = (key, value) => {
      selfWrite = true;
      try { setSetting(key, value); } finally { selfWrite = false; }
    };

    /* ---------- Превью кубика ---------- */
    const previewBox = h('div', { class: 'settings-preview', 'aria-hidden': 'true' });
    const { cube, stage } = createCube(previewBox, { interactive: false });
    let previewStep = 0;
    let previewTimer = 0;
    let previewGen = 0; // растёт с каждым показом: старый показ не рисует стрелку поверх нового хода

    /** Стрелка следующего хода; пока слой поворачивается, стрелки нет (её покажет конец хода). */
    function arrowForNext() {
      const s = getSettings();
      const move = PREVIEW_MOVES[previewStep % PREVIEW_MOVES.length];
      cube.showArrow(s.arrows !== false && !cube.playing ? move : null);
    }

    async function playPreview() {
      if (!ctx.isActive()) return;
      // Человек уже сам смотрит ход — показ «для знакомства» при открытии больше не нужен
      // (иначе он оборвал бы только что начатый медленный ход).
      clearTimeout(previewTimer);
      previewTimer = 0;
      const gen = ++previewGen;
      cube.stop(); // предыдущий ход доигрывается мгновенно — сразу видна новая скорость
      const move = PREVIEW_MOVES[previewStep % PREVIEW_MOVES.length];
      previewStep += 1;
      cube.showArrow(null);
      try {
        await cube.play(move, { duration: moveDuration() });
      } catch { /* кубик уже уничтожен */ }
      if (ctx.isActive() && gen === previewGen) arrowForNext();
    }

    /* ---------- Строки-переключатели ---------- */
    const switches = {};
    function toggleRow({ key, title, subtitle, emoji, disabled = false, onToggle }) {
      const input = h('input', {
        type: 'checkbox', role: 'switch', 'aria-label': title, 'data-setting': key,
      });
      input.checked = Boolean(getSettings()[key]);
      if (disabled) {
        input.disabled = true;
        input.checked = false;
      }
      input.addEventListener('change', () => {
        write(key, input.checked);
        if (onToggle) onToggle(input.checked);
        else haptic.select();
      });
      switches[key] = { input, disabled };
      return h('label', { class: `list-item${disabled ? ' settings-off' : ''}`, 'data-row': key },
        h('span', { class: 'list-icon', 'aria-hidden': 'true' }, emoji),
        h('span', { class: 'list-text' },
          h('span', { class: 'list-title' }, title),
          h('div', { class: 'list-sub' }, subtitle)),
        h('span', { class: 'switch' }, input, h('span')));
    }

    /* ---------- Скорость ---------- */
    // Свой сегментированный переключатель: общий segmented() пересоздаёт кнопки при каждом
    // нажатии, и фокус (клавиатура, экранный диктор) теряется. Здесь кнопки живут всё время.
    const speedButtons = SPEEDS.map((sp) => h('button', {
      type: 'button',
      'data-speed': String(sp.value),
      'aria-pressed': 'false',
      onclick: () => {
        const was = nearestSpeed(getSettings().speed);
        write('speed', sp.value);
        markSpeed(sp.value);
        haptic.select();
        if (was !== sp.value || !cube.playing) playPreview();
      },
    }, sp.label));
    function markSpeed(value) {
      for (const b of speedButtons) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === value));
    }
    const speedControl = h('div', {
      class: 'segmented settings-speed', role: 'group', 'aria-labelledby': 'settings-speed-title',
    }, speedButtons);
    markSpeed(nearestSpeed(getSettings().speed));

    const lookCard = h('div', { class: 'card settings-look', 'data-card': 'look' },
      h('div', { class: 'settings-look-top' },
        previewBox,
        h('div', { class: 'settings-look-text' },
          h('div', { class: 'settings-look-title', id: 'settings-speed-title' }, 'Скорость анимации'),
          h('div', { class: 'settings-look-sub' }, 'Как быстро кубик поворачивается в уроках и подсказках.'),
          h('button', {
            class: 'btn btn-ghost btn-sm settings-replay', type: 'button', 'data-act': 'replay',
            onclick: () => { haptic.light(); playPreview(); },
          }, icon('replay'), 'Показать ход'))),
      speedControl);

    const lookList = h('div', { class: 'list settings-list' },
      toggleRow({
        key: 'labels', emoji: h('span', { class: 'settings-letter' }, 'Б'), title: 'Буквы на наклейках',
        subtitle: 'Б, Ж, К, О, З, С — помогают, если трудно различать цвета.',
        onToggle: (on) => { haptic.select(); cube.setLabels(on); },
      }),
      toggleRow({
        key: 'arrows', emoji: '↪️', title: 'Стрелки-подсказки',
        subtitle: 'Показывают на кубике, куда повернуть слой.',
        onToggle: () => { haptic.select(); arrowForNext(); },
      }));

    /* ---------- Помощник, таймер, вибрация ---------- */
    const helperList = h('div', { class: 'list settings-list' },
      toggleRow({
        key: 'autoAdvance', emoji: '⏭️', title: 'Сразу показывать следующий ход',
        subtitle: 'В сборке с помощником ходы сменяются сами, без нажатия «Сделал».',
      }),
      toggleRow({
        key: 'inspection', emoji: '⏱️', title: 'Осмотр 15 секунд в таймере',
        subtitle: 'Как на соревнованиях: время, чтобы рассмотреть кубик перед стартом.',
      }),
      toggleRow({
        key: 'haptics', emoji: '📳', title: 'Вибрация',
        subtitle: inTelegram
          ? 'Лёгкий отклик на нажатия и успехи.'
          : 'Работает только в приложении Telegram на телефоне.',
        disabled: !inTelegram,
        // Включили — сразу даём почувствовать, как это работает.
        onToggle: (on) => { if (on) haptic.success(); },
      }));

    /* ---------- Данные ---------- */
    const dataBox = h('div', { class: 'card settings-data', 'data-card': 'data' });

    function renderData() {
      const p = readProgress();
      const times = getTimes();
      const lessons = LESSONS.filter((l) => lessonDone(p, l.id)).length;
      const practice = practiceTotal(p);
      const solves = p.solves;
      const best = bestTime(times);
      const hasProgress = lessons > 0 || practice > 0 || solves > 0 || p.guided > 0
        || Object.keys(p.lessons).length > 0;
      const row = (label, value, key) => h('div', { class: 'settings-row', 'data-row': key },
        h('span', { class: 'settings-row-label' }, label),
        h('span', { class: 'settings-row-value' }, value));
      mount(dataBox,
        h('div', { class: 'settings-rows' },
          row('Пройдено уроков', `${lessons} из ${LESSONS.length}`, 'lessons'),
          row('Тренировок этапов', String(practice), 'practice'),
          row('Собрано кубиков', String(solves), 'solves'),
          row('Сборок в таймере', times.length ? String(times.length) : 'пока нет', 'times'),
          best !== null ? row('Лучшее время', formatTime(best), 'best') : null),
        h('div', { class: 'settings-actions' },
          h('button', {
            class: 'btn btn-danger btn-block', type: 'button', 'data-act': 'reset-progress',
            disabled: !hasProgress,
            onclick: onResetProgress,
          }, icon('refresh'), 'Сбросить прогресс'),
          h('button', {
            class: 'btn btn-danger btn-block', type: 'button', 'data-act': 'clear-times',
            disabled: times.length === 0,
            onclick: onClearTimes,
          }, icon('timer'), 'Очистить историю таймера')),
        !hasProgress && times.length === 0
          ? h('p', { class: 'muted small center', 'data-note': 'empty' }, 'Пока сбрасывать нечего — сначала пройдите урок или соберите кубик.')
          : h('p', { class: 'muted small' }, 'Настройки при сбросе не меняются.'));
    }

    let busy = false;
    async function onResetProgress() {
      if (busy) return;
      busy = true;
      haptic.warning();
      try {
        const ok = await confirmDialog('Сбросить прогресс? Пройденные уроки, тренировки и счётчик собранных кубиков обнулятся. Отменить это будет нельзя.');
        if (!ok || !ctx.isActive()) return;
        resetProgress();
        haptic.success();
        hubToast('Прогресс сброшен. Можно начать заново!');
      } finally {
        busy = false;
        if (ctx.isActive()) renderData();
      }
    }

    async function onClearTimes() {
      if (busy) return;
      busy = true;
      haptic.warning();
      try {
        const n = getTimes().length;
        const ok = await confirmDialog(`Удалить историю таймера (${n} ${plural(n, 'сборка', 'сборки', 'сборок')})? Отменить это будет нельзя.`);
        if (!ok || !ctx.isActive()) return;
        // remove(), а не set([]): копия в облаке Telegram удаляется сразу. Пустой список ушёл бы
        // туда только через 0,8 с, и при быстром закрытии старые сборки вернулись бы при запуске
        // (история таймера при синхронизации объединяется).
        remove('times');
        haptic.success();
        hubToast('История таймера очищена');
      } finally {
        busy = false;
        if (ctx.isActive()) renderData();
      }
    }

    /* ---------- О приложении ---------- */
    const about = h('div', { class: 'card settings-about', 'data-card': 'about' },
      h('div', { class: 'settings-about-head' },
        h('span', { class: 'settings-about-logo', 'aria-hidden': 'true' }, icon('cube')),
        h('div', {},
          h('div', { class: 'h3' }, 'Кубик: учимся собирать'),
          h('div', { class: 'muted small', 'data-version': APP_VERSION }, `Версия ${APP_VERSION}`))),
      h('div', { class: 'settings-about-item' },
        h('span', { 'aria-hidden': 'true' }, '📱'),
        h('span', {}, 'Всё считается на вашем телефоне — без сторонних сервисов и подписок.')),
      h('div', { class: 'settings-about-item' },
        h('span', { 'aria-hidden': 'true' }, '☁️'),
        h('span', {}, inTelegram
          ? 'Прогресс хранится в Telegram и виден на всех ваших устройствах.'
          : 'Прогресс хранится в Telegram и виден на всех ваших устройствах. Сейчас приложение открыто не в Telegram, поэтому данные сохраняются только в этом браузере.')));

    const section = (title, ...children) => h('section', { class: 'section' },
      h('h2', { class: 'section-title' }, title), ...children);

    mount(el, h('div', { class: 'settings' },
      section('Кубик на экране', h('div', { class: 'stack' }, lookCard, lookList)),
      section('Помощник и таймер', helperList),
      section('Ваши данные', dataBox),
      section('О приложении', about)));

    renderData();
    cube.setLabels(Boolean(getSettings().labels));
    arrowForNext();
    // Небольшая демонстрация при открытии — чтобы было понятно, что это за кубик.
    previewTimer = setTimeout(() => { previewTimer = 0; playPreview(); }, 700);

    /* ---------- Изменения извне (облако Telegram, другой экран) ---------- */
    const offChange = onChange((key) => {
      if (!ctx.isActive()) return;
      if (key === 'progress' || key === 'times') {
        if (!busy) renderData();
        return;
      }
      if (key !== 'settings' || selfWrite) return;
      const s = getSettings();
      for (const [k, { input, disabled }] of Object.entries(switches)) {
        if (!disabled) input.checked = Boolean(s[k]);
      }
      markSpeed(nearestSpeed(s.speed));
      cube.setLabels(Boolean(s.labels));
      arrowForNext();
    });

    return () => {
      offChange();
      clearTimeout(previewTimer);
      cube.destroy();
      stage.remove();
    };
  },
};
