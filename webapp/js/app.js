// Оболочка Mini App: вкладки, шапка, переходы между экранами.
//
// Экран — модуль js/screens/<имя>.js с экспортом по умолчанию:
//   export default {
//     title: 'Заголовок',                 // можно поменять позже через ctx.setTitle
//     async mount(el, ctx) { ...; return () => { /* уборка при уходе */ } },
//   }
// ctx: { params, query, navigate(path, {replace, query}), back(), setTitle(text),
//        setActions(nodes[]), session, settings() }

import { initTelegram, setBackButton, setHapticsEnabled, haptic, inTelegram } from './core/telegram.js';
import { TABS, parseHash, buildHash } from './core/router.js';
import { h, mount, icon } from './core/ui.js';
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

export function navigate(path, { replace = false, query } = {}) {
  const hash = buildHash(path, query);
  if (replace) {
    history.replaceState(null, '', hash);
    route();
  } else {
    depth += 1;
    location.hash = hash;
  }
}

export function back(fallback = '/') {
  if (depth > 0) {
    depth -= 1;
    history.back();
  } else {
    navigate(fallback, { replace: true });
  }
}

function showError(err) {
  console.error(err);
  mount(screenEl, h('div', { class: 'card error-card stack' },
    h('div', { class: 'h2' }, 'Что-то пошло не так'),
    h('p', { class: 'muted' }, 'Экран не открылся. Попробуйте ещё раз — ваши данные не пропали.'),
    h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { depth = 0; navigate('/', { replace: true }); } }, 'На главную')));
}

async function route() {
  const token = ++navToken;
  const { params, query, route: r } = parseHash(location.hash);
  if (current && current.cleanup) {
    try { current.cleanup(); } catch (e) { console.error(e); }
  }
  current = null;

  if (!r) {
    navigate('/', { replace: true });
    return;
  }

  const tabRoot = TABS.find((t) => t.id === r.tab);
  setBackButton(!r.root, () => back(tabRoot ? tabRoot.path : '/'));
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
    back: () => back(tabRoot ? tabRoot.path : '/'),
    setTitle(text) {
      if (token !== navToken) return;
      titleEl.textContent = text;
      document.title = text + ' · Кубик';
    },
    setActions(nodes) {
      if (token !== navToken) return;
      actionsEl.replaceChildren(...(nodes || []));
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
  } catch (e) {
    if (token === navToken) showError(e);
  }
}

function start() {
  initTelegram();
  applySettings();
  onChange((key) => { if (key === 'settings') applySettings(); });
  window.addEventListener('hashchange', route);
  route();
  // Подтянуть прогресс из облака Telegram; если что-то изменилось — перерисовать экран.
  syncFromCloud().then((changed) => { if (changed) route(); }).catch(() => {});
  if (!inTelegram) document.documentElement.classList.add('browser');
}

start();
