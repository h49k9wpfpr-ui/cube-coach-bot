// Таймер (/timer) по правилам WCA: формула для перемешивания (скрамбл) из 20 ходов
// (с показом на кубике; в интерфейсе — «формула», без жаргона), огромное
// время; удержание → красный → через 0,35 с зелёный → отпустить = старт; любое касание
// или клавиша = стоп (на компьютере — пробел). Осмотр 15 с (если включён): +2 после 15 с,
// DNF после 17 с. После сборки — OK / +2 / DNF / Удалить; статистика (лучшее, среднее из 5
// и 12, среднее всех, число сборок) и история. Пока идёт время, экран не гаснет (Wake Lock).

import {
  h, mount, icon, toast, celebrate, switchRow, plural, hasOpenSheet,
} from '../core/ui.js';
import { haptic, confirmDialog, setClosingConfirmation } from '../core/telegram.js';
import { get, set, onChange, getSettings, setSetting } from '../core/storage.js';
import { createCube } from '../core/widgets.js';
import { CubeNet } from '../render/net.js';
import { SOLVED, applyMoves, randomScramble } from '../cube/model.js';
import {
  summary, formatMs, formatResult, inspectionPenalty, isTimeRecord, addTime, setPenalty, removeTime,
  isNewBest, toRecordMs, INSPECTION_MS, INSPECTION_DNF_MS,
} from './_training-stats.js';
import { ensureTrainingStyle, sheetRegistry } from './_training-common.js';

const HOLD_MS = 350;
/** Палец сдвинулся дальше — это прокрутка страницы, а не касание таймера. */
const MOVE_SLOP = 14;
const HISTORY_SHOWN = 50;
const SCRAMBLE_LEN = 20;

function loadTimes() {
  const raw = get('times', []);
  const list = Array.isArray(raw) ? raw.filter(isTimeRecord) : [];
  return list.slice().sort((a, b) => a.at - b.at);
}

const pad2 = (n) => String(n).padStart(2, '0');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function dateText(at, full = false) {
  const d = new Date(at);
  const now = new Date();
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `сегодня, ${time}`;
  if (diff === 1) return `вчера, ${time}`;
  const opts = { day: 'numeric', month: full ? 'long' : 'short' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  let date;
  try {
    date = d.toLocaleDateString('ru-RU', opts).replace(/\.$/, '').replace(/ г\.?$/, '');
  } catch {
    date = `${d.getDate()}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
  }
  return `${date}, ${time}`;
}

function finePointer() {
  try {
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  } catch {
    return false;
  }
}

function penaltyBadge(t) {
  if (!t) return null;
  if (t.penalty === 'DNF') return h('span', { class: 'badge danger' }, 'DNF');
  if (t.penalty === '+2') return h('span', { class: 'badge warn' }, '+2');
  return null;
}

export default {
  title: 'Таймер',

  async mount(el, ctx) {
    ensureTrainingStyle();
    const sheets = sheetRegistry();
    let destroyed = false;

    let times = loadTimes();
    let scramble = randomScramble(SCRAMBLE_LEN);

    let phase = 'idle'; // idle | inspect | running
    let hold = null; // null | 'wait' | 'ready'
    let holdTimer = 0;
    let tapArmed = false; // осмотр начинается, когда палец отпустили
    let spaceTap = false;
    let ignoreUp = false; // отпускание пальца, который остановил время
    let ignoreKeyUp = false;
    let closeOnUp = false;
    let closeTimer = 0;
    let inspectStart = 0;
    let inspectTimer = 0;
    let warned = 0;
    let runStart = 0;
    let runPenalty = null;
    let raf = 0;
    let shortHoldTimer = 0;
    let shortHold = false;
    let display = { text: '0.00', badges: [] };
    let message = null; // { kind, text }
    let wakeLock = null;
    let wakeWanted = false;
    let wakePending = false;
    let closingOn = false;
    let keyboardNav = false; // человек ходит по кнопкам клавишей Tab
    let downAt = null; // { id, x, y } — где палец коснулся таймера
    let backGuard = false; // кнопка «Назад» Telegram сейчас останавливает таймер, а не уводит с экрана

    const inspectionOn = () => getSettings().inspection !== false;

    // ---------- разметка ----------
    const root = h('div', { class: 'trn-screen tmr' });
    mount(el, root);

    const scrambleEl = h('div', { class: 'tmr-scramble', 'data-role': 'scramble', 'aria-label': 'Формула для перемешивания' });
    root.appendChild(h('section', { class: 'card stack-sm', 'aria-label': 'Формула для перемешивания' },
      h('div', { class: 'tmr-scramble-head' },
        h('span', { class: 'trn-label' }, 'Формула'),
        h('button', {
          class: 'btn btn-ghost trn-btn', type: 'button', 'data-act': 'new-scramble', onclick: () => newScramble(true),
        }, icon('refresh'), 'Другая формула')),
      scrambleEl,
      h('p', { class: 'tiny muted', style: { margin: 0 } }, 'Возьмите собранный кубик белым центром вверх, зелёным к\u00a0себе, и сделайте эти ходы по порядку.'),
      h('button', {
        class: 'btn btn-secondary btn-block', type: 'button', 'data-act': 'show-scramble', onclick: () => showScrambleSheet(),
      }, icon('cube'), 'Показать на кубике')));

    const padBadges = h('div', { class: 'tmr-badge-row', 'data-role': 'pad-badges' });
    const padTime = h('div', { class: 'tmr-time', 'data-role': 'pad-time' }, '0.00');
    const padStatus = h('div', { class: 'tmr-status', 'data-role': 'pad-status' });
    const padExtra = h('div', { class: 'tiny muted', 'data-role': 'pad-extra' });
    const pad = h('div', {
      class: 'tmr-pad', role: 'button', tabindex: '0', 'data-role': 'pad',
      'aria-label': 'Таймер. Удерживайте и отпустите, чтобы начать',
    }, padBadges, padTime, padStatus, padExtra);
    root.appendChild(pad);

    const msgSlot = h('div', { 'data-role': 'message' });
    root.appendChild(msgSlot);

    const resultEl = h('section', { class: 'card tmr-result', 'data-role': 'result', 'aria-label': 'Последняя сборка' });
    root.appendChild(resultEl);

    const statsEl = h('div', { 'data-role': 'stats' });
    root.appendChild(h('section', { class: 'section', style: { marginTop: '8px' } },
      h('h2', { class: 'section-title' }, 'Статистика'), statsEl));

    const historyEl = h('div', { 'data-role': 'history' });
    root.appendChild(h('section', { class: 'section', style: { marginTop: '8px' } },
      h('h2', { class: 'section-title' }, 'История'), historyEl));

    root.appendChild(h('section', { class: 'section', style: { marginTop: '8px' } },
      h('h2', { class: 'section-title' }, 'Настройка'),
      h('div', { class: 'list', 'data-role': 'inspection-setting' }, switchRow({
        title: 'Осмотр 15 секунд',
        subtitle: 'После 15\u00a0с — штраф\u00a0+2, после 17\u00a0с — DNF',
        checked: inspectionOn(),
        icon: 'eye',
        onChange: (v) => { haptic.select(); setSetting('inspection', v); renderPad(); },
      }))));

    // Полноэкранный режим: осмотр и сборка — только время.
    const fullBadges = h('div', { class: 'tmr-badge-row' });
    const fullTime = h('div', { class: 'tmr-time', 'data-role': 'full-time' }, '0.00');
    const fullStatus = h('div', { class: 'tmr-status', 'data-role': 'full-status' });
    const fullCancel = h('button', {
      class: 'btn btn-secondary tmr-full-cancel', type: 'button', 'data-act': 'cancel-inspection',
      onclick: () => cancelInspection(),
    }, icon('close'), 'Отменить осмотр');
    const full = h('div', {
      class: 'tmr-full', hidden: true, 'data-role': 'full', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Таймер',
    }, fullBadges, fullTime, fullStatus, fullCancel);
    root.appendChild(full);

    ctx.setActions([h('button', {
      class: 'icon-btn', type: 'button', 'aria-label': 'Как пользоваться таймером', title: 'Как пользоваться таймером',
      'data-act': 'help', onclick: () => { haptic.light(); showHelp(); },
    }, icon('info'))]);

    // ---------- отрисовка ----------
    function renderScramble() {
      scrambleEl.replaceChildren(...scramble.map((m) => h('span', {}, m)));
      scrambleEl.setAttribute('aria-label', `Формула для перемешивания: ${scramble.join(' ')}`);
    }

    function idleStatus() {
      if (shortHold) return 'Держите чуть дольше — до зелёного цвета';
      return inspectionOn()
        ? 'Коснитесь, чтобы начать осмотр (15\u00a0с)'
        : 'Удерживайте, пока цифры не станут зелёными, и отпустите';
    }

    function renderPad() {
      if (destroyed) return;
      pad.classList.toggle('is-wait', phase === 'idle' && hold === 'wait');
      pad.classList.toggle('is-ready', phase === 'idle' && hold === 'ready');
      if (phase === 'idle' && hold === 'wait') {
        padTime.textContent = '0.00';
        padStatus.textContent = 'Держите…';
      } else if (phase === 'idle' && hold === 'ready') {
        padTime.textContent = '0.00';
        padStatus.textContent = 'Отпускайте!';
      } else {
        padTime.textContent = display.text;
        padStatus.textContent = idleStatus();
      }
      padBadges.replaceChildren(...display.badges);
      padExtra.textContent = finePointer() ? 'На компьютере — пробел' : '';
      pad.setAttribute('data-phase', phase);
      pad.setAttribute('data-hold', hold || '');
      pad.classList.toggle('is-tap', phase === 'idle' && inspectionOn());
    }

    function renderFull() {
      if (destroyed) return;
      full.classList.toggle('is-wait', hold === 'wait');
      full.classList.toggle('is-ready', hold === 'ready');
      full.setAttribute('data-phase', phase);
      fullCancel.hidden = phase !== 'inspect';
      if (phase === 'inspect') {
        const elapsed = performance.now() - inspectStart;
        full.classList.toggle('is-warn', !hold && elapsed >= 8000 && elapsed < 12000);
        full.classList.toggle('is-alert', !hold && elapsed >= 12000);
        fullTime.textContent = elapsed < INSPECTION_MS ? String(Math.max(1, Math.ceil((INSPECTION_MS - elapsed) / 1000))) : '+2';
        let status;
        if (hold === 'wait') status = 'Держите…';
        else if (hold === 'ready') status = 'Отпускайте — время пойдёт!';
        else if (shortHold) status = 'Держите чуть дольше — до зелёного цвета';
        else if (elapsed >= INSPECTION_MS) status = 'Штраф +2 — начинайте скорее!';
        else if (elapsed >= 12000) status = '12 секунд! Пора начинать.';
        else if (elapsed >= 8000) status = '8 секунд!';
        else status = 'Осмотрите кубик. Готовы — удерживайте экран до зелёного цвета и отпустите.';
        fullStatus.textContent = status;
        fullBadges.replaceChildren();
      } else {
        full.classList.remove('is-warn', 'is-alert');
        if (phase === 'running') fullStatus.textContent = 'Коснитесь экрана, чтобы остановить';
        fullBadges.replaceChildren(...(runPenalty === '+2' && phase === 'running' ? [h('span', { class: 'badge warn' }, '+2 за осмотр')] : []));
      }
    }

    function renderMessage() {
      if (!message) {
        msgSlot.replaceChildren();
        return;
      }
      mount(msgSlot, h('div', { class: `callout ${message.kind}`, 'data-kind': message.kind },
        h('span', { class: 'callout-icon', 'aria-hidden': 'true' }, message.emoji || '💡'),
        h('div', { class: 'small' }, message.text)));
    }

    function penaltyButtons(t, after) {
      const noTime = t.ms === 0;
      const btn = (value, label, act) => h('button', {
        class: 'btn btn-secondary', type: 'button', 'data-act': act,
        'aria-pressed': String((t.penalty || null) === value),
        disabled: noTime && value !== 'DNF',
        onclick: () => changePenalty(t.at, value, after),
      }, label);
      return [btn(null, 'OK', 'pen-ok'), btn('+2', '+2', 'pen-plus2'), btn('DNF', 'DNF', 'pen-dnf')];
    }

    function renderResult() {
      const last = times[times.length - 1];
      if (!last) {
        mount(resultEl, h('div', { class: 'trn-label' }, 'Последняя сборка'),
          h('p', { class: 'small muted', style: { margin: 0 } }, 'Здесь можно будет отметить штраф +2 или DNF для последней сборки.'));
        return;
      }
      mount(resultEl,
        h('div', { class: 'tmr-result-head' },
          h('span', { class: 'trn-label' }, 'Последняя сборка'),
          h('span', { class: 'tmr-row-time', 'data-role': 'last-time' }, formatResult(last))),
        h('div', { class: 'tmr-pen', role: 'group', 'aria-label': 'Штраф для последней сборки' },
          ...penaltyButtons(last),
          h('button', {
            class: 'btn btn-danger tmr-del', type: 'button', 'data-act': 'delete-last',
            'aria-label': 'Удалить последнюю сборку', title: 'Удалить',
            onclick: () => deleteTime(last.at),
          }, icon('close'), h('span', { class: 'tmr-del-text' }, 'Удалить'))));
    }

    function statTile(label, value, sub, key) {
      return h('div', { class: 'tmr-stat', 'data-stat': key },
        h('b', {}, value),
        h('span', {}, label),
        sub ? h('small', {}, sub) : null);
    }

    function renderStats() {
      const s = summary(times);
      if (!s.count) {
        mount(statsEl, h('div', { class: 'card-flat empty', style: { padding: '20px 16px' }, 'data-empty': 'stats' },
          h('div', { class: 'emoji', 'aria-hidden': 'true' }, '⏱️'),
          h('p', { style: { margin: 0 } }, 'Соберите кубик на время — здесь появятся лучшее время и средние.')));
        return;
      }
      const need = (n) => (s.count < n ? `ещё ${n - s.count} ${s.count === n - 1 ? 'сборка' : n - s.count < 5 ? 'сборки' : 'сборок'}` : null);
      mount(statsEl, h('div', { class: 'card-flat stack-sm' },
        h('div', { class: 'tmr-stats' },
          statTile('Лучшее', formatMs(s.best), null, 'best'),
          statTile(cap(plural(s.count, 'сборка', 'сборки', 'сборок')), String(s.count), s.dnf ? `из них DNF: ${s.dnf}` : null, 'count'),
          statTile('Среднее из\u00a05', formatMs(s.ao5), need(5), 'ao5'),
          statTile('Среднее из\u00a012', formatMs(s.ao12), need(12), 'ao12'),
          statTile('Среднее всех', formatMs(s.mean), s.dnf ? 'без DNF' : null, 'mean'),
          statTile('Лучшее среднее из\u00a05', formatMs(s.bestAo5), need(5), 'best-ao5')),
        h('p', { class: 'tiny muted', style: { margin: '2px 2px 0' } },
          'Средние — как на соревнованиях: лучшая и худшая сборки не считаются, DNF — худшая, два DNF — среднее тоже DNF. «+2» добавляет 2 секунды.')));
    }

    function renderHistory() {
      if (!times.length) {
        mount(historyEl, h('div', { class: 'card-flat empty', style: { padding: '20px 16px' }, 'data-empty': 'history' },
          h('p', { style: { margin: 0 } }, 'Пока пусто. Каждая сборка сохранится здесь вместе с формулой, по которой мешали кубик.')));
        return;
      }
      const shown = times.slice(-HISTORY_SHOWN).reverse();
      const total = times.length;
      mount(historyEl,
        h('div', { class: 'list', role: 'list' }, shown.map((t, i) => {
          const n = total - i;
          return h('button', {
            class: 'list-item', type: 'button', role: 'listitem', 'data-at': String(t.at),
            'aria-label': `Сборка ${n}: ${formatResult(t)}, ${dateText(t.at)}`,
            onclick: () => { haptic.light(); showTimeSheet(t.at); },
          },
          h('span', { class: 'tmr-row-num' }, `#${n}`),
          h('span', { class: 'list-text' },
            h('span', { class: 'tmr-row-time' }, formatResult(t)),
            h('div', { class: 'list-sub' }, dateText(t.at))),
          h('span', { class: 'list-end' }, penaltyBadge(t), icon('next', 18)));
        })),
        total > HISTORY_SHOWN
          ? h('p', { class: 'tiny muted center', style: { margin: '8px 0 0' } }, `Показаны последние ${HISTORY_SHOWN} из ${total}`)
          : null);
    }

    function renderData() {
      renderResult();
      renderStats();
      renderHistory();
    }

    // ---------- данные ----------
    function save(list) {
      times = list;
      set('times', list);
    }

    function changePenalty(at, value, after) {
      haptic.select();
      save(setPenalty(times, at, value));
      const last = times[times.length - 1];
      if (last && last.at === at && phase === 'idle' && !hold) {
        display = { text: formatResult(last), badges: [] };
        renderPad();
      }
      renderData();
      if (after) after();
    }

    async function deleteTime(at, after) {
      haptic.warning();
      const ok = await confirmDialog('Удалить эту сборку? Её нельзя будет вернуть.');
      if (!ok || destroyed) return;
      const wasLast = times.length && times[times.length - 1].at === at;
      save(removeTime(times, at));
      if (wasLast && phase === 'idle') {
        // Как при запуске экрана: на табло — время новой последней сборки (или 0.00).
        const last = times[times.length - 1];
        display = { text: last ? formatResult(last) : '0.00', badges: [] };
        renderPad();
      }
      renderData();
      toast('Сборка удалена');
      if (after) after();
    }

    function newScramble(byUser = false) {
      scramble = randomScramble(SCRAMBLE_LEN);
      renderScramble();
      if (byUser) {
        haptic.light();
        toast('Новая формула готова');
      }
    }

    // ---------- экран не гаснет ----------
    async function requestWake() {
      wakeWanted = true;
      if (wakeLock || wakePending || !('wakeLock' in navigator)) return;
      wakePending = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        wakePending = false;
        if (!wakeWanted || destroyed) {
          lock.release().catch(() => {});
          return;
        }
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      } catch {
        wakePending = false; // нет разрешения или не поддерживается — ничего страшного
      }
    }

    function releaseWake() {
      wakeWanted = false;
      const lock = wakeLock;
      wakeLock = null;
      if (lock) lock.release().catch(() => {});
    }

    function setClosing(on) {
      if (on === closingOn) return;
      closingOn = on;
      setClosingConfirmation(on);
    }

    // Кнопка «Назад» Telegram (и системная «Назад» на Android) вне страницы: касание по ней не
    // останавливает время. Пока идут осмотр или сборка, она отменяет осмотр или останавливает
    // время — сборка не пропадёт молча.
    const onTimerBack = () => {
      if (destroyed || !ctx.isActive()) return;
      if (phase === 'running') stopRun(performance.now(), false);
      else if (phase === 'inspect') cancelInspection();
      else {
        guardBack(false);
        ctx.back();
      }
    };
    function guardBack(on) {
      if (on === backGuard || destroyed || !ctx.isActive()) return;
      backGuard = on;
      // Своё действие «Назад» (Telegram и кнопка в шапке) или обычное для экрана.
      ctx.setBackHandler(on ? onTimerBack : null);
    }

    // ---------- полный экран ----------
    function openFull() {
      clearTimeout(closeTimer);
      closeOnUp = false;
      full.hidden = false;
      document.documentElement.classList.add('tmr-focus');
      renderFull();
    }

    function closeFull() {
      clearTimeout(closeTimer);
      closeOnUp = false;
      full.hidden = true;
      document.documentElement.classList.remove('tmr-focus');
    }

    // ---------- удержание ----------
    function beginHold() {
      clearTimeout(holdTimer);
      clearTimeout(shortHoldTimer);
      shortHold = false;
      hold = 'wait';
      holdTimer = setTimeout(() => {
        if (destroyed || hold !== 'wait') return;
        hold = 'ready';
        haptic.light();
        renderPad();
        if (!full.hidden) renderFull();
      }, HOLD_MS);
      renderPad();
      if (!full.hidden) renderFull();
    }

    function cancelHold() {
      clearTimeout(holdTimer);
      hold = null;
      renderPad();
      if (!full.hidden) renderFull();
    }

    function releaseHold(ts) {
      clearTimeout(holdTimer);
      const ready = hold === 'ready';
      hold = null;
      if (ready) {
        startRun(ts);
        return;
      }
      // Отпустили рано: подсказываем и возвращаемся к прежнему состоянию.
      shortHold = true;
      clearTimeout(shortHoldTimer);
      shortHoldTimer = setTimeout(() => {
        shortHold = false;
        renderPad();
        if (!full.hidden) renderFull();
      }, 2200);
      renderPad();
      if (!full.hidden) renderFull();
    }

    // ---------- осмотр ----------
    function startInspection() {
      if (phase !== 'idle') return;
      haptic.light();
      message = null;
      renderMessage();
      phase = 'inspect';
      warned = 0;
      inspectStart = performance.now();
      openFull();
      requestWake();
      setClosing(true);
      guardBack(true);
      clearInterval(inspectTimer);
      inspectTimer = setInterval(inspectTick, 100);
      renderPad();
    }

    function inspectTick() {
      if (destroyed || phase !== 'inspect') return;
      const elapsed = performance.now() - inspectStart;
      if (elapsed > INSPECTION_DNF_MS) {
        autoDnf();
        return;
      }
      const level = elapsed >= INSPECTION_MS ? 3 : elapsed >= 12000 ? 2 : elapsed >= 8000 ? 1 : 0;
      if (level > warned) {
        warned = level;
        haptic.warning();
      }
      renderFull();
    }

    function stopInspection() {
      clearInterval(inspectTimer);
      inspectTimer = 0;
    }

    function cancelInspection() {
      if (phase !== 'inspect') return;
      haptic.light();
      stopInspection();
      clearTimeout(holdTimer);
      hold = null;
      phase = 'idle';
      closeFull();
      releaseWake();
      setClosing(false);
      guardBack(false);
      renderPad();
    }

    function autoDnf() {
      stopInspection();
      clearTimeout(holdTimer);
      hold = null;
      phase = 'idle';
      const rec = { ms: 0, scramble: scramble.join(' '), at: Date.now(), penalty: 'DNF' };
      save(addTime(times, rec));
      closeFull();
      releaseWake();
      setClosing(false);
      guardBack(false);
      haptic.error();
      display = { text: 'DNF', badges: [] };
      message = {
        kind: 'warn',
        emoji: '⏰',
        text: 'Осмотр длился дольше 17 секунд — по правилам это DNF (сборка не засчитана). Нужно больше времени? Выключите осмотр внизу экрана.',
      };
      newScramble();
      renderMessage();
      renderPad();
      renderData();
    }

    // ---------- сборка ----------
    function validTs(ts) {
      const now = performance.now();
      return Number.isFinite(ts) && ts > 0 && ts <= now + 50 && ts >= now - 1000 ? ts : now;
    }

    function startRun(ts) {
      const t0 = validTs(ts);
      runPenalty = phase === 'inspect' ? inspectionPenalty(t0 - inspectStart) : null;
      stopInspection();
      phase = 'running';
      runStart = t0;
      message = null;
      renderMessage();
      openFull();
      requestWake();
      setClosing(true);
      guardBack(true);
      haptic.medium();
      cancelAnimationFrame(raf);
      const tick = () => {
        if (destroyed || phase !== 'running') return;
        fullTime.textContent = formatMs(performance.now() - runStart);
        raf = requestAnimationFrame(tick);
      };
      tick();
      renderFull();
      renderPad();
    }

    function stopRun(ts, viaPointer) {
      if (phase !== 'running') return;
      const t1 = validTs(ts);
      cancelAnimationFrame(raf);
      raf = 0;
      phase = 'idle';
      // Сотые — вниз, как на экране: иначе «лучшее» 0.78 и «среднее» 0.79 из одной сборки.
      const ms = toRecordMs(t1 - runStart);
      const rec = { ms, scramble: scramble.join(' '), at: Date.now(), penalty: runPenalty || null };
      const before = times;
      const record = isNewBest(before, rec);
      const first = before.length === 0;
      save(addTime(before, rec));
      releaseWake();
      setClosing(false);
      guardBack(false);
      haptic.heavy();
      fullTime.textContent = formatResult(rec);
      fullStatus.textContent = rec.penalty === '+2' ? 'Со штрафом +2 за долгий осмотр' : 'Готово!';
      display = {
        text: formatResult(rec),
        badges: record ? [h('span', { class: 'badge success', 'data-badge': 'record' }, '🏆 Новый рекорд!')]
          : rec.penalty === '+2' ? [h('span', { class: 'badge warn' }, '+2 за осмотр')] : [],
      };
      if (record) {
        haptic.success();
        celebrate();
      }
      if (first) {
        message = { kind: 'tip', emoji: '🎉', text: 'Первая сборка на время! Дальше здесь появятся рекорды и средние.' };
      }
      newScramble();
      if (viaPointer) {
        // Время уже остановлено; окно закроется, когда палец отпустят.
        closeOnUp = true;
        clearTimeout(closeTimer);
        closeTimer = setTimeout(() => { if (closeOnUp) closeFull(); }, 700);
      } else {
        closeFull();
      }
      renderMessage();
      renderPad();
      renderData();
    }

    // ---------- события ----------
    const onPadDown = (e) => {
      if (phase !== 'idle' || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      downAt = { id: e.pointerId, x: e.clientX, y: e.clientY };
      if (inspectionOn()) tapArmed = true;
      else beginHold();
    };
    // Провели пальцем по таймеру (листали страницу) — это не касание: осмотр не начинаем,
    // удержание отменяем, чтобы время не пошло само.
    const onPadMove = (e) => {
      if (!downAt || e.pointerId !== downAt.id || phase !== 'idle') return;
      if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) <= MOVE_SLOP) return;
      downAt = null;
      tapArmed = false;
      if (hold) cancelHold();
    };
    const onPadUp = (e) => {
      downAt = null;
      if (ignoreUp) {
        ignoreUp = false;
        return;
      }
      if (phase === 'idle' && tapArmed) {
        tapArmed = false;
        startInspection();
        return;
      }
      if (hold) releaseHold(e.timeStamp);
    };
    const onPadCancel = () => {
      downAt = null;
      tapArmed = false;
      if (hold && phase === 'idle') cancelHold();
    };
    const onFullDown = (e) => {
      if (phase !== 'inspect' || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (e.target.closest && e.target.closest('[data-act="cancel-inspection"]')) return;
      e.preventDefault();
      try { full.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      beginHold();
    };
    const onFullUp = (e) => {
      if (closeOnUp) {
        closeFull();
        ignoreUp = false;
        return;
      }
      if (ignoreUp) {
        ignoreUp = false;
        return;
      }
      if (phase === 'inspect' && hold) releaseHold(e.timeStamp);
    };
    const onFullCancel = () => {
      if (closeOnUp) closeFull();
      if (phase === 'inspect' && hold) cancelHold();
    };
    // Любое касание во время сборки останавливает время (раньше всех остальных обработчиков).
    const onDocDown = (e) => {
      keyboardNav = false;
      if (phase !== 'running') return;
      e.preventDefault();
      e.stopPropagation();
      ignoreUp = true;
      stopRun(e.timeStamp, true);
    };
    // Пробел нужен таймеру, кроме полей для текста и кнопок, выбранных клавишей Tab:
    // после щелчка мышью по переключателю или кнопке пробел всё равно запускает таймер.
    const textTarget = (t) => {
      if (!t || t === pad || t === document.body || t === document.documentElement) return false;
      if (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName)) return true;
      if (t.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|range)$/i.test(t.type || '')) return true;
      return keyboardNav && /^(INPUT|BUTTON|A)$/.test(t.tagName);
    };
    const onKeyDown = (e) => {
      if (!ctx.isActive()) return;
      if (e.key === 'Tab') keyboardNav = true;
      if (phase === 'running') {
        if (e.repeat) return;
        e.preventDefault();
        ignoreKeyUp = true;
        stopRun(e.timeStamp, false);
        return;
      }
      if (e.key === 'Escape') {
        if (phase === 'inspect') cancelInspection();
        else if (hold) cancelHold();
        return;
      }
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (hasOpenSheet() || textTarget(e.target)) return;
      e.preventDefault();
      if (e.repeat) return;
      if (phase === 'idle') {
        if (hold) return;
        if (inspectionOn()) spaceTap = true;
        else beginHold();
      } else if (phase === 'inspect' && !hold) {
        beginHold();
      }
    };
    const onKeyUp = (e) => {
      if (!ctx.isActive()) return;
      if (ignoreKeyUp) {
        ignoreKeyUp = false;
        if (e.code === 'Space' || e.key === ' ') e.preventDefault();
        return;
      }
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (hasOpenSheet() || textTarget(e.target)) return;
      e.preventDefault();
      if (phase === 'idle' && spaceTap) {
        spaceTap = false;
        startInspection();
        return;
      }
      if (hold) releaseHold(e.timeStamp);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && wakeWanted && !wakeLock) requestWake();
    };
    const noMenu = (e) => e.preventDefault();

    pad.addEventListener('pointerdown', onPadDown);
    pad.addEventListener('pointermove', onPadMove);
    pad.addEventListener('pointerup', onPadUp);
    pad.addEventListener('pointercancel', onPadCancel);
    pad.addEventListener('contextmenu', noMenu);
    full.addEventListener('pointerdown', onFullDown);
    full.addEventListener('pointerup', onFullUp);
    full.addEventListener('pointercancel', onFullCancel);
    full.addEventListener('contextmenu', noMenu);
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('visibilitychange', onVisibility);

    const offChange = onChange((key) => {
      if (destroyed) return;
      if (key === 'times') {
        const fresh = loadTimes();
        // Своё сохранение уже учтено; перерисовываем только изменения из облака.
        if (fresh.length !== times.length || fresh.some((t, i) => t.at !== times[i].at || t.penalty !== times[i].penalty)) {
          times = fresh;
          renderData();
        }
      } else if (key === 'settings' && phase === 'idle') {
        renderPad();
      }
    });

    // ---------- листы ----------
    function showScrambleSheet() {
      haptic.light();
      const moves = scramble.slice();
      const state = applyMoves(SOLVED, moves);
      let cube = null;
      let net = null;
      sheets.open((close) => {
        const cubeHolder = h('div', { 'data-role': 'scramble-cube' });
        const netHolder = h('div', { class: 'tmr-net', 'data-role': 'scramble-net' });
        const box = h('div', { class: 'stack' },
          h('div', { class: 'h2' }, 'Каким станет кубик'),
          h('p', { class: 'muted small', style: { margin: 0 } },
            'Возьмите собранный кубик белым центром вверх и зелёным к себе и сделайте ходы по порядку. Должно получиться так:'),
          h('div', { class: 'tmr-sheet-scramble' }, moves.join(' ')),
          cubeHolder,
          h('div', { class: 'trn-label' }, 'Все шесть сторон'),
          netHolder,
          h('button', { class: 'btn btn-primary btn-block', type: 'button', 'data-act': 'sheet-close', onclick: close }, 'Понятно'));
        ({ cube } = createCube(cubeHolder, { state, size: 'sm', interactive: false }));
        net = new CubeNet(netHolder, { state, labels: Boolean(getSettings().labels) });
        return box;
      }, {
        label: 'Формула на кубике',
        onClose: () => {
          try { if (cube) cube.destroy(); } catch { /* ignore */ }
          try { if (net) net.destroy(); } catch { /* ignore */ }
          cube = null;
          net = null;
        },
      });
    }

    function showTimeSheet(at) {
      const ref = sheets.open((close) => {
        const box = h('div', { class: 'stack', 'data-role': 'time-sheet' });
        const fill = () => {
          const i = times.findIndex((t) => t.at === at);
          if (i < 0) {
            close();
            return;
          }
          const t = times[i];
          mount(box,
            h('div', { class: 'spread' },
              h('div', { class: 'h2', style: { margin: 0 } }, `Сборка №${i + 1}`),
              penaltyBadge(t)),
            h('div', { class: 'tmr-sheet-time', 'data-role': 'sheet-time' }, formatResult(t)),
            h('p', { class: 'muted small', style: { margin: 0 } }, t.ms === 0 && t.penalty === 'DNF'
              ? `${dateText(t.at, true)} · время осмотра вышло`
              : `${dateText(t.at, true)}${t.penalty === '+2' ? ` · без штрафа ${formatMs(t.ms)}` : ''}`),
            h('div', { class: 'trn-label' }, 'Формула для перемешивания'),
            h('div', { class: 'tmr-sheet-scramble' }, typeof t.scramble === 'string' && t.scramble.trim() ? t.scramble : 'не сохранилась'),
            h('div', { class: 'trn-label' }, 'Штраф'),
            h('div', { class: 'tmr-pen', style: { gridTemplateColumns: 'repeat(3, 1fr)' }, role: 'group', 'aria-label': 'Штраф' },
              ...penaltyButtons(t, fill)),
            h('button', {
              class: 'btn btn-danger btn-block', type: 'button', 'data-act': 'sheet-delete',
              onclick: () => deleteTime(at, close),
            }, icon('close'), 'Удалить сборку'),
            h('button', { class: 'btn btn-primary btn-block', type: 'button', 'data-act': 'sheet-close', onclick: close }, 'Готово'));
        };
        fill();
        return box;
      }, { label: 'Сборка' });
      return ref;
    }

    function showHelp() {
      sheets.open((close) => h('div', { class: 'stack' },
        h('div', { class: 'h2' }, 'Как пользоваться таймером'),
        h('ol', { class: 'small', style: { margin: 0, paddingLeft: '20px', display: 'grid', gap: '6px' } },
          h('li', {}, 'Перемешайте собранный кубик по формуле вверху экрана: белый центр сверху, зелёный к себе.'),
          h('li', {}, 'Если осмотр включён — коснитесь таймера: есть 15 секунд, чтобы рассмотреть кубик.'),
          h('li', {}, 'Удерживайте экран: цифры станут красными, потом зелёными. Отпустите — время пошло.'),
          h('li', {}, 'Собрали — коснитесь экрана в любом месте (на компьютере — любая клавиша).')),
        h('p', { class: 'small muted', style: { margin: 0 } },
          'Правила как на соревнованиях: осмотр дольше 15 секунд — штраф +2, дольше 17 — DNF (не засчитано). Штраф можно поставить и вручную, если кубик остался несобранным на один ход (+2) или не собран (DNF).'),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: close }, 'Понятно')), { label: 'Как пользоваться таймером' });
    }

    // ---------- старт ----------
    const last = times[times.length - 1];
    if (last) display = { text: formatResult(last), badges: [] };
    renderScramble();
    renderPad();
    renderMessage();
    renderData();

    return () => {
      destroyed = true;
      clearTimeout(holdTimer);
      clearTimeout(shortHoldTimer);
      clearTimeout(closeTimer);
      stopInspection();
      cancelAnimationFrame(raf);
      pad.removeEventListener('pointerdown', onPadDown);
      full.removeEventListener('pointerdown', onFullDown);
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('visibilitychange', onVisibility);
      document.documentElement.classList.remove('tmr-focus');
      offChange();
      releaseWake();
      setClosing(false);
      // Обработчик «Назад» вернёт сам роутер при переходе; здесь — только не оставить свой.
      backGuard = false;
      sheets.closeAll();
    };
  },
};
