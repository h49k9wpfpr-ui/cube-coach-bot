// Небольшие помощники интерфейса: построение элементов, иконки, тосты, нижние листы.

import { pushBackHandler } from './telegram.js';

/**
 * h('div', {class: 'card', onclick: fn}, 'текст', child, [children])
 * Атрибуты: class, style (строка или объект), dataset (объект), on* — обработчики,
 * html — innerHTML (только для доверенных строк из кода), остальное — setAttribute.
 * Значения null/false/undefined пропускаются.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'html') el.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(el, child);
    else if (child instanceof Node) el.appendChild(child);
    else el.appendChild(document.createTextNode(String(child)));
  }
}

/** Очистить элемент и вставить новое содержимое. */
export function mount(el, ...children) {
  el.replaceChildren();
  appendChildren(el, children);
  return el;
}

const ICON_PATHS = {
  home: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/>',
  book: '<path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3"/><path d="M9 7h6"/>',
  cube: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  pause: '<path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none"/>',
  prev: '<path d="M15 6 9 12l6 6"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  first: '<path d="M7 6v12M17 6l-6 6 6 6"/>',
  last: '<path d="M17 6v12M7 6l6 6-6 6"/>',
  replay: '<path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 0 12h-1" transform="translate(0 -6)"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V5a1.5 1.5 0 0 1 3 0v6M14 11V6.5a1.5 1.5 0 0 1 3 0V14a6 6 0 0 1-6 6h-.5a6 6 0 0 1-5-2.7L3.7 15a1.5 1.5 0 0 1 2.5-1.7L8 15"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  bulb: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.5 2M9.5 2.5h5"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/>',
  shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.3L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.3L20 15"/><path d="M20 20v-5h-5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 6h3v1a3 3 0 0 1-3 3M7 6H4v1a3 3 0 0 0 3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v5h-5"/>',
  lightning: '<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>',
};

/** SVG-иконка (24×24, обводка currentColor). */
export function icon(name, size = 24) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ''}</svg>`;
  return span.firstElementChild;
}

export const ICONS = Object.keys(ICON_PATHS);

/** Цветной квадратик наклейки. */
export function colorDot(color, large = false) {
  return h('span', { class: `color-dot ${color}${large ? ' lg' : ''}`, 'aria-hidden': 'true' });
}

/**
 * Сказать экранному диктору короткую фразу (без показа на экране): пишет в постоянный
 * невидимый #app-status (role="status"). Без такого элемента — ничего не делает.
 */
export function announce(text) {
  const el = document.getElementById('app-status');
  if (!el) return;
  // Та же фраза подряд тоже должна прозвучать: сначала очищаем, потом пишем.
  el.textContent = '';
  setTimeout(() => { el.textContent = String(text || ''); }, 30);
}

let toastTimer = null;
/**
 * Короткое всплывающее сообщение внизу экрана. Ширина — по тексту, касания проходят сквозь
 * него (pointer-events: none), а пока открыт нижний лист, сообщение показывается сверху и не
 * закрывает кнопки листа. Для диктора фраза уходит в #app-status (announce).
 */
export function toast(text, ms = 2200) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const live = Boolean(document.getElementById('app-status'));
  const el = h('div', { class: 'toast', role: live ? null : 'status', 'aria-hidden': live ? 'true' : null }, text);
  document.body.appendChild(el);
  if (live) announce(text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), ms);
}

/* ---------- Нижние листы ---------- */

/** Сколько первых миллисекунд после открытия касания фона листа не закрывают его. */
export const SHEET_GUARD_MS = 350;
/** Сколько длится уход листа (анимация); всё это время фон ловит касания. */
const SHEET_CLOSE_MS = 200;
const openSheets = []; // открытые листы по порядку, верхний — последний

function syncSheetState() {
  document.documentElement.classList.toggle('sheet-open', openSheets.length > 0);
  if (openSheets.length) document.addEventListener('keydown', onSheetKey, true);
  else document.removeEventListener('keydown', onSheetKey, true);
}

/** Escape закрывает только верхний лист, и дальше клавиша не идёт (экран её не увидит). */
function onSheetKey(e) {
  if (e.key !== 'Escape' && e.key !== 'Esc') return;
  const top = openSheets[openSheets.length - 1];
  if (!top) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  top.close();
}

/** Открыт ли сейчас хотя бы один нижний лист. */
export function hasOpenSheet() {
  return openSheets.length > 0;
}

/** Закрыть все открытые листы (оболочка зовёт это при каждом переходе между экранами). */
export function closeAllSheets() {
  for (const s of openSheets.slice().reverse()) s.close();
}

/**
 * Нижний лист (модальное окно). content — элемент или функция (close) => элемент.
 * Возвращает { close, el }. Закрывается:
 *   • касанием фона (кроме первых SHEET_GUARD_MS после открытия — второе касание двойного
 *     тапа, открывшего лист, не закрывает его сразу);
 *   • Escape — только верхний лист, клавиша дальше не идёт;
 *   • кнопкой «Назад» (Telegram или своя в шапке): пока лист открыт, она закрывает его,
 *     а потом снова делает то, что делала до листа;
 *   • переходом на другой экран (closeAllSheets).
 * При закрытии фон ещё SHEET_CLOSE_MS ловит касания (лист уходит с анимацией и тап «насквозь»
 * не нажмёт кнопку под ним), классы .sheet-backdrop/.sheet сразу снимаются (уходящий лист —
 * .sheet-closing), фокус возвращается туда, где был до открытия.
 * guardContent: true — первые SHEET_GUARD_MS не срабатывают и кнопки внутри листа.
 */
export function sheet(content, { onClose, label = 'Окно', guardContent = false } = {}) {
  const active = document.activeElement;
  const opener = active && active !== document.body && active instanceof HTMLElement ? active : null;
  const openedAt = performance.now();
  const backdrop = h('div', { class: 'sheet-layer sheet-backdrop' });
  const box = h('div', { class: 'sheet-box sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label },
    h('div', { class: 'sheet-grip', 'aria-hidden': 'true' }));
  let closed = false;
  let popBack = null;
  const entry = { close: () => close(), box };

  const close = () => {
    if (closed) return;
    closed = true;
    const i = openSheets.indexOf(entry);
    if (i >= 0) openSheets.splice(i, 1);
    if (popBack) popBack();
    syncSheetState();
    backdrop.classList.remove('sheet-backdrop');
    backdrop.classList.add('sheet-closing');
    box.classList.remove('sheet');
    box.removeAttribute('aria-modal');
    box.setAttribute('aria-hidden', 'true');
    box.inert = true;
    setTimeout(() => backdrop.remove(), SHEET_CLOSE_MS);
    if (onClose) {
      try { onClose(); } catch (e) { console.error(e); }
    }
    // Фокус — туда, где был до листа, если его никто не забрал (новый лист, переход,
    // onClose сам поставил фокус).
    const now = document.activeElement;
    const lost = !now || now === document.body || box.contains(now);
    const top = openSheets[openSheets.length - 1];
    if (lost && opener && opener.isConnected && !opener.closest('[inert]') && (!top || top.box.contains(opener))) {
      try { opener.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  };

  box.appendChild(typeof content === 'function' ? content(close) : content);
  backdrop.appendChild(box);
  backdrop.addEventListener('click', (e) => {
    if (e.target !== backdrop || closed) return;
    if (performance.now() - openedAt < SHEET_GUARD_MS) return;
    close();
  });
  if (guardContent) {
    backdrop.addEventListener('click', (e) => {
      if (closed || performance.now() - openedAt >= SHEET_GUARD_MS) return;
      e.stopPropagation();
      e.preventDefault();
    }, true);
  }
  openSheets.push(entry);
  syncSheetState();
  popBack = pushBackHandler(close);
  document.body.appendChild(backdrop);
  const focusable = box.querySelector('button, [href], input, select, textarea');
  if (focusable) {
    setTimeout(() => {
      if (!closed && !box.contains(document.activeElement)) focusable.focus({ preventScroll: true });
    }, 50);
  }
  return { close, el: box };
}

/** Немного конфетти (праздник после сборки). */
export function celebrate() {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#ffd500', '#00a651', '#d0202e', '#1460d6', '#ff7a00', '#ffffff'];
  const wrap = h('div', { class: 'confetti', 'aria-hidden': 'true' });
  for (let i = 0; i < 70; i++) {
    wrap.appendChild(h('i', {
      style: {
        left: Math.random() * 100 + 'vw',
        background: colors[i % colors.length],
        animationDelay: Math.random() * 0.6 + 's',
        animationDuration: 1.4 + Math.random() * 1.2 + 's',
        transform: `rotate(${Math.random() * 360}deg)`,
      },
    }));
  }
  document.body.appendChild(wrap);
  setTimeout(() => wrap.remove(), 3200);
}

/** 83456 → «1:23.45», 9870 → «9.87». */
export function formatTime(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  const total = Math.max(0, Math.floor(ms / 10));
  const cs = total % 100;
  const s = Math.floor(total / 100) % 60;
  const m = Math.floor(total / 6000);
  const cc = String(cs).padStart(2, '0');
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}.${cc}` : `${s}.${cc}`;
}

/** Склонение: plural(5, 'ход', 'хода', 'ходов') → «ходов». */
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function inline(s) {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/`(.+?)`/g, '<code class="alg-text small">$1</code>');
}

/**
 * Простая разметка уроков: абзацы через пустую строку, **жирный**, *курсив*, `формула`,
 * строки «- » — список. Возвращает элемент .prose.
 */
export function renderMarkup(text) {
  const out = h('div', { class: 'prose' });
  const blocks = String(text || '').split(/\n\s*\n/);
  let html = '';
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() !== '');
    if (!lines.length) continue;
    if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
      html += '<ul>' + lines.map((l) => `<li>${inline(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('') + '</ul>';
    } else {
      html += lines.map((l) => (/^\s*[-•]\s+/.test(l) ? `<ul><li>${inline(l.replace(/^\s*[-•]\s+/, ''))}</li></ul>` : `<p>${inline(l)}</p>`)).join('');
    }
  }
  out.innerHTML = html;
  return out;
}

/**
 * Переключатель-«тумблер» с подписью; onChange(bool).
 * icon — имя иконки, emoji — значок-строка или элемент вместо иконки; attrs — атрибуты строки
 * (label), inputAttrs — атрибуты самого переключателя. disabled — переключатель недоступен:
 * input.disabled, строка приглушена (.is-disabled), hint — пояснение почему (строка под подписью).
 */
export function switchRow({
  title, subtitle, checked, onChange, icon: iconName, emoji, disabled = false, hint, attrs, inputAttrs,
}) {
  const input = h('input', { type: 'checkbox', role: 'switch', 'aria-label': title, ...(inputAttrs || {}) });
  input.checked = Boolean(checked);
  input.disabled = Boolean(disabled);
  input.addEventListener('change', () => { if (onChange) onChange(input.checked); });
  const mark = iconName ? icon(iconName) : emoji;
  return h('label', {
    ...(attrs || {}),
    class: `list-item${disabled ? ' is-disabled' : ''}${attrs && attrs.class ? ' ' + attrs.class : ''}`,
    'aria-disabled': disabled ? 'true' : null,
  },
    mark ? h('span', { class: 'list-icon', 'aria-hidden': 'true' }, mark) : null,
    h('span', { class: 'list-text' },
      h('span', { class: 'list-title' }, title),
      subtitle ? h('div', { class: 'list-sub' }, subtitle) : null,
      disabled && hint ? h('div', { class: 'list-sub list-hint' }, hint) : null),
    h('span', { class: 'switch' }, input, h('span')));
}

/** Строка списка-кнопки. */
export function listButton({ title, subtitle, icon: iconName, emoji, end, onClick, href }) {
  const tag = href ? 'a' : 'button';
  return h(tag, { class: 'list-item', type: href ? null : 'button', href, onclick: onClick },
    iconName || emoji ? h('span', { class: 'list-icon' }, iconName ? icon(iconName) : emoji) : null,
    h('span', { class: 'list-text' },
      h('span', { class: 'list-title' }, title),
      subtitle ? h('div', { class: 'list-sub' }, subtitle) : null),
    h('span', { class: 'list-end' }, end || null, icon('next', 18)));
}

/**
 * Сегментированный переключатель. options: [{value, label, attrs?}] (attrs — атрибуты кнопки).
 * Кнопки создаются один раз: при выборе меняется только aria-pressed, фокус остаётся на месте.
 * onChange(value) — после каждого нажатия. wrap.setValue(v) — отметить значение снаружи
 * (без onChange). extra — атрибуты обёртки (class добавляется к segmented, aria-label…).
 */
export function segmented(options, value, onChange, extra = {}) {
  let current = value;
  const buttons = options.map((o) => h('button', {
    ...(o.attrs || {}),
    type: 'button',
    'aria-pressed': String(o.value === current),
    onclick: () => {
      current = o.value;
      paint();
      if (onChange) onChange(o.value);
    },
  }, o.label));
  const paint = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].value === current)));
  const wrap = h('div', { role: 'group', ...extra, class: `segmented${extra.class ? ' ' + extra.class : ''}` }, buttons);
  wrap.setValue = (v) => { current = v; paint(); };
  return wrap;
}
