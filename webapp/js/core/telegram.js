// Интеграция с Telegram Mini Apps. Всё работает и без Telegram (в обычном браузере):
// тогда кнопка «Назад» — своя, вибрации нет, хранилище — только локальное.

const WebApp = (typeof window !== 'undefined' && window.Telegram && window.Telegram.WebApp) || null;

/** Открыто ли приложение внутри Telegram (есть подписанные данные запуска). */
export const inTelegram = Boolean(WebApp && WebApp.initData);

export const tg = WebApp;

function versionAtLeast(v) {
  try {
    return Boolean(WebApp && WebApp.isVersionAtLeast && WebApp.isVersionAtLeast(v));
  } catch {
    return false;
  }
}

/**
 * Есть ли системная кнопка «Назад» Telegram (Bot API 6.1+). В старых клиентах (6.0) её нет —
 * тогда, как и в обычном браузере, работает своя кнопка в шапке (#topbar-back).
 */
export const nativeBackButton = Boolean(inTelegram && WebApp.BackButton && versionAtLeast('6.1'));

let hapticsEnabled = true;
export function setHapticsEnabled(on) {
  hapticsEnabled = Boolean(on);
}

/** Тактильный отклик. Без Telegram — тихо ничего не делает. */
export const haptic = {
  light() { impact('light'); },
  medium() { impact('medium'); },
  heavy() { impact('heavy'); },
  soft() { impact('soft'); },
  select() {
    if (!canHaptic()) return;
    try { WebApp.HapticFeedback.selectionChanged(); } catch { /* ignore */ }
  },
  success() { notify('success'); },
  warning() { notify('warning'); },
  error() { notify('error'); },
};

function canHaptic() {
  return hapticsEnabled && inTelegram && WebApp.HapticFeedback && versionAtLeast('6.1');
}
function impact(kind) {
  if (!canHaptic()) return;
  try { WebApp.HapticFeedback.impactOccurred(kind); } catch { /* ignore */ }
}
function notify(kind) {
  if (!canHaptic()) return;
  try { WebApp.HapticFeedback.notificationOccurred(kind); } catch { /* ignore */ }
}

function syncChrome() {
  if (!inTelegram) return;
  try {
    if (versionAtLeast('6.1')) {
      WebApp.setHeaderColor('secondary_bg_color');
      WebApp.setBackgroundColor('secondary_bg_color');
    }
    if (versionAtLeast('7.10') && WebApp.setBottomBarColor) WebApp.setBottomBarColor('bg_color');
  } catch { /* ignore */ }
}

/** Подготовка: сообщаем Telegram, что готовы, раскрываем окно, подстраиваем тему. */
export function initTelegram() {
  const root = document.documentElement;
  if (!inTelegram) return;
  root.classList.add('tg');
  // Своя кнопка «Назад» в шапке прячется, только если у Telegram есть системная.
  root.classList.toggle('tg-native-back', nativeBackButton);
  root.dataset.platform = WebApp.platform || 'unknown';
  try { WebApp.ready(); } catch { /* ignore */ }
  try { WebApp.expand(); } catch { /* ignore */ }
  // Чтобы вращение кубика пальцем не сворачивало приложение.
  try { if (versionAtLeast('7.7') && WebApp.disableVerticalSwipes) WebApp.disableVerticalSwipes(); } catch { /* ignore */ }
  root.style.colorScheme = WebApp.colorScheme === 'dark' ? 'dark' : 'light';
  syncChrome();
  try {
    WebApp.onEvent('themeChanged', () => {
      root.style.colorScheme = WebApp.colorScheme === 'dark' ? 'dark' : 'light';
      syncChrome();
    });
  } catch { /* ignore */ }
}

/*
 * Кнопка «Назад». Одна на всё приложение: в Telegram — системная (если клиент её умеет,
 * nativeBackButton), иначе — своя в шапке (#topbar-back). Её действие — верхнее из стека:
 *   • базовое действие экрана — setBackButton(visible, onClick) (оболочка ставит его на каждом
 *     переходе, экран может заменить через ctx.setBackHandler);
 *   • поверх — «временные» действия: открытый нижний лист (ui.sheet) кладёт pushBackHandler()
 *     и снимает его при закрытии, и кнопка снова делает то, что делала до листа.
 * Пока стек не пуст, кнопка видна даже на корневом экране.
 */
let baseBack = null; // функция базового действия или null (кнопка скрыта)
const overlays = []; // временные действия, верхнее — последнее

function topBack() {
  return overlays.length ? overlays[overlays.length - 1] : baseBack;
}
const nativeBack = () => {
  const fn = topBack();
  if (fn) fn();
};

function applyBack() {
  const visible = Boolean(topBack());
  if (nativeBackButton) {
    try {
      WebApp.BackButton.offClick(nativeBack);
      if (visible) {
        WebApp.BackButton.onClick(nativeBack);
        WebApp.BackButton.show();
      } else {
        WebApp.BackButton.hide();
      }
    } catch { /* ignore */ }
  }
  const own = typeof document !== 'undefined' ? document.getElementById('topbar-back') : null;
  if (own) {
    own.hidden = !visible;
    own.onclick = visible ? nativeBack : null;
  }
}

/**
 * Базовое действие кнопки «Назад» (в Telegram — системная, иначе — своя в шапке):
 * visible=false — скрыть. Временные действия (открытые листы) остаются поверх.
 */
export function setBackButton(visible, onClick) {
  baseBack = visible && typeof onClick === 'function' ? onClick : null;
  applyBack();
}

/**
 * Временно перехватить «Назад» (например, пока открыт лист: «Назад» закрывает его).
 * → pop(): снять перехват, кнопка снова делает прежнее. pop() можно звать сколько угодно раз.
 */
export function pushBackHandler(fn) {
  const entry = () => fn();
  overlays.push(entry);
  applyBack();
  let popped = false;
  return () => {
    if (popped) return;
    popped = true;
    const i = overlays.lastIndexOf(entry);
    if (i >= 0) overlays.splice(i, 1);
    applyBack();
  };
}

/** Просить подтверждение перед закрытием (например, во время сборки). */
export function setClosingConfirmation(on) {
  if (!inTelegram || !versionAtLeast('6.2')) return;
  try {
    if (on) WebApp.enableClosingConfirmation();
    else WebApp.disableClosingConfirmation();
  } catch { /* ignore */ }
}

/** Диалог подтверждения: в Telegram — нативный, иначе — window.confirm. */
export function confirmDialog(message) {
  return new Promise((resolve) => {
    if (inTelegram && versionAtLeast('6.2') && WebApp.showConfirm) {
      try {
        WebApp.showConfirm(message, (ok) => resolve(Boolean(ok)));
        return;
      } catch { /* fall through */ }
    }
    resolve(window.confirm(message));
  });
}

export function alertDialog(message) {
  return new Promise((resolve) => {
    if (inTelegram && versionAtLeast('6.2') && WebApp.showAlert) {
      try {
        WebApp.showAlert(message, () => resolve());
        return;
      } catch { /* fall through */ }
    }
    window.alert(message);
    resolve();
  });
}

/** Имя пользователя только для приветствия (не для авторизации). */
export function userFirstName() {
  try {
    return (inTelegram && WebApp.initDataUnsafe && WebApp.initDataUnsafe.user && WebApp.initDataUnsafe.user.first_name) || '';
  } catch {
    return '';
  }
}

export function openLink(url) {
  if (inTelegram && WebApp.openLink) {
    try { WebApp.openLink(url); return; } catch { /* fall through */ }
  }
  window.open(url, '_blank', 'noopener');
}

/** Облачное хранилище Telegram (если есть): обёртки на промисах. */
export const cloud = {
  available: Boolean(inTelegram && WebApp.CloudStorage && versionAtLeast('6.9')),
  getKeys() {
    return new Promise((resolve) => {
      if (!this.available) return resolve([]);
      try { WebApp.CloudStorage.getKeys((err, keys) => resolve(err ? [] : keys || [])); } catch { resolve([]); }
    });
  },
  getItems(keys) {
    return new Promise((resolve) => {
      if (!this.available || !keys.length) return resolve({});
      try { WebApp.CloudStorage.getItems(keys, (err, values) => resolve(err ? {} : values || {})); } catch { resolve({}); }
    });
  },
  setItem(key, value) {
    return new Promise((resolve) => {
      if (!this.available) return resolve(false);
      try { WebApp.CloudStorage.setItem(key, value, (err, ok) => resolve(!err && ok)); } catch { resolve(false); }
    });
  },
  removeItem(key) {
    return new Promise((resolve) => {
      if (!this.available) return resolve(false);
      try { WebApp.CloudStorage.removeItem(key, (err, ok) => resolve(!err && ok)); } catch { resolve(false); }
    });
  },
};
