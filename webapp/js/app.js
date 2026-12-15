// Оболочка Mini App: вкладки, шапка, переходы между экранами.
//
// Экран — модуль js/screens/<имя>.js с экспортом по умолчанию:
//   export default {
//     title: 'Заголовок',                 // можно поменять позже через ctx.setTitle
//     async mount(el, ctx) { ...; return () => { /* уборка при уходе */ } },
//   }
// ctx: { params, query, navigate(path, {replace, query}), back(), setTitle(text),
//        setActions(nodes[]), setBackHandler(fn | null), session, settings(), isActive() }
// Подробно — docs/SCREENS.md.

import { initTelegram, setBackButton, setHapticsEnabled, haptic, inTelegram } from './core/telegram.js';
import { TABS, parseHash, buildHash } from './core/router.js';
import { h, mount, icon, closeAllSheets, announce } from './core/ui.js';
import { getSettings, onChange, syncFromCloud } from './core/storage.js';

const screenEl = document.getElementById('screen');
const titleEl = document.getElementById('topbar-title');
const actionsEl = document.getElementById('topbar-actions');
const tabbarEl = document.getElementById('tabbar');

/** Общие данные между экранами в рамках запуска (например, введённый кубик). */
const session = {};

let current = null; // { cleanup, token }
let navToken = 0;
let depth = 0; // сколько переходов вглубь сделано внутри приложения
let shownHash = null; // адрес экрана, который сейчас на экране (или загружается)
let goingBack = false; // текущий переход — «Назад»: вернуть прокрутку
const scrollMemory = new Map(); // адрес → прокрутка, когда с него ушли (последние 30)
const SCROLL_MEMORY_MAX = 30;
let announceNext = false; // первый экран при запуске не объявляем

function applySettings() {
  const s = getSettings();
  setHapticsEnabled(s.haptics);
  document.documentElement.classList.toggle('labels-on', Boolean(s.labels));
}

function renderTabbar(activeTab, visible) {
  tabbarEl.hidden = !visible;
  screenEl.classList.toggle('no-tabbar', !visible);
  if (!visible) return;
  mount(tabbarEl, h('div', { class: 'tabbar-inner' }, TABS.map((t) => h('button', {
    class: 'tab',
    type: 'button',
    'aria-current': t.id === activeTab ? 'page' : null,
    onclick: () => {
      haptic.select();
      if (t.id === activeTab && location.hash === buildHash(t.path)) return;
      depth = 0;
      location.hash = buildHash(t.path);
    },
  }, icon(t.icon), h('span', {}, t.title)))));
}

/**
 * Перейти на экран. replace — заменить текущий адрес (без новой записи в истории).
 * Повторный переход туда, где мы уже есть (двойное касание кнопки, пока грузится экран),
 * ничего не делает — иначе «Назад» пришлось бы нажимать дважды.
 */
export function navigate(path, { replace = false, query } = {}) {
  const hash = buildHash(path, query);
  if (replace) {
    history.replaceState(null, '', hash);
    route();
  } else {
    if (hash === location.hash) return;
    depth += 1;
    location.hash = hash;
  }
}

export function back(fallback = '/') {
  goingBack = true;
  if (depth > 0) {
    depth -= 1;
    history.back();
  } else {
    navigate(fallback, { replace: true });
  }
}

function showError(err) {
  console.error(err);
  screenEl.inert = false;
  mount(screenEl, h('div', { class: 'card error-card stack' },
    h('div', { class: 'h2' }, 'Что-то пошло не так'),
    h('p', { class: 'muted' }, 'Экран не открылся. Попробуйте ещё раз — ваши данные не пропали.'),
    h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { depth = 0; navigate('/', { replace: true }); } }, 'На главную')));
}

function rememberScroll(hash) {
  if (!hash) return;
  scrollMemory.delete(hash);
  scrollMemory.set(hash, window.scrollY || 0);
  while (scrollMemory.size > SCROLL_MEMORY_MAX) scrollMemory.delete(scrollMemory.keys().next().value);
}

async function route() {
  const token = ++navToken;
  const hash = location.hash;
  const restoreTo = goingBack ? scrollMemory.get(hash) : undefined;
  goingBack = false;
  if (shownHash !== null && shownHash !== hash) rememberScroll(shownHash);
  shownHash = hash;
  // Испорченный адрес (например, обрезанная ссылка) не должен оставить «Загружаем…» навсегда:
  // такой адрес считаем неизвестным — дальше откроется главная.
  let parsed;
  try {
    parsed = parseHash(hash);
  } catch (e) {
    console.error(e);
    parsed = { params: {}, query: {}, route: null };
  }
  const { params, query, route: r } = parsed;
  // Старый экран больше не принимает касаний, пока грузится новый: второе касание той же
  // кнопки не запустит второй переход и не нажмёт что-то на уходящем экране.
  screenEl.inert = true;
  if (current && current.cleanup) {
    try { current.cleanup(); } catch (e) { console.error(e); }
  }
  current = null;
  closeAllSheets();

  if (!r) {
    navigate('/', { replace: true });
    return;
  }

  const tabRoot = TABS.find((t) => t.id === r.tab);
  const goBack = () => back(tabRoot ? tabRoot.path : '/');
  const defaultBack = () => setBackButton(!r.root, goBack);
  defaultBack();
  renderTabbar(r.tab, r.tabbar !== false);
  actionsEl.replaceChildren();

  let mod;
  try {
    mod = (await import(`./screens/${r.screen}.js`)).default;
  } catch (e) {
    if (token === navToken) showError(e);
    return;
  }
  if (token !== navToken) return; // пользователь уже ушёл на другой экран

  titleEl.textContent = mod.title || 'Кубик';
  document.title = (mod.title ? mod.title + ' · ' : '') + 'Кубик';
  screenEl.replaceChildren();
  screenEl.inert = false;
  screenEl.scrollTop = 0;
  window.scrollTo(0, 0);
  // Перезапуск анимации появления
  screenEl.style.animation = 'none';
  void screenEl.offsetWidth;
  screenEl.style.animation = '';

  const ctx = {
    params,
    query,
    session,
    navigate,
    back: goBack,
    setTitle(text) {
      if (token !== navToken) return;
      titleEl.textContent = text;
      document.title = text + ' · Кубик';
    },
    setActions(nodes) {
      if (token !== navToken) return;
      actionsEl.replaceChildren(...(nodes || []));
    },
    /**
     * Своё действие для «Назад» этого экрана (Telegram и кнопка в шапке — одно и то же):
     * fn — кнопка видна и вызывает fn (даже на корневом экране), null — как обычно для
     * этого адреса. Открытые листы перекрывают его, пока открыты.
     */
    setBackHandler(fn) {
      if (token !== navToken) return;
      if (typeof fn === 'function') setBackButton(true, fn);
      else defaultBack();
    },
    settings: getSettings,
    isActive: () => token === navToken,
  };

  try {
    const cleanup = await mod.mount(screenEl, ctx);
    if (token !== navToken) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    current = { cleanup: typeof cleanup === 'function' ? cleanup : null, token };
    // Диктору — название нового экрана (сам #app не «живая область»: не зачитываем весь экран).
    if (announceNext) announce(titleEl.textContent);
    announceNext = true;
    // «Назад» на экран, где уже были, — на то же место прокрутки (сразу, до первой отрисовки:
    // позже прокрутка сдвинула бы то, во что человек уже целится).
    if (restoreTo > 0) {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(restoreTo, max));
    }
  } catch (e) {
    if (token === navToken) showError(e);
  }
}

function start() {
  // Своя кнопка «Назад» (вне Telegram) — стрелка; подпись «Назад» уже в разметке.
  const ownBack = document.getElementById('topbar-back');
  if (ownBack && !ownBack.querySelector('svg')) ownBack.appendChild(icon('prev'));
  initTelegram();
  applySettings();
  onChange((key) => { if (key === 'settings') applySettings(); });
  window.addEventListener('hashchange', route);
  route();
  // Подтянуть прогресс, историю и настройки из облака Telegram. Экран при этом не открывается
  // заново: это оборвало бы то, что человек делает сейчас (идущий таймер, перемешивание по
  // формуле, место в уроке, открытый лист). Экраны с этими данными (главная, уроки,
  // тренировка, таймер, настройки) сами перерисовываются по storage.onChange.
  syncFromCloud().catch(() => {});
  if (!inTelegram) document.documentElement.classList.add('browser');
}

start();
