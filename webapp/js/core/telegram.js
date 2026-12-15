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

let backHandler = null;
const nativeBack = () => { if (backHandler) backHandler(); };

/** Показать/скрыть кнопку «Назад» (в Telegram — системную, иначе — свою в шапке). */
export function setBackButton(visible, onClick) {
  backHandler = visible ? onClick : null;
  const own = document.getElementById('topbar-back');
  if (inTelegram && WebApp.BackButton && versionAtLeast('6.1')) {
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
  if (own) {
    own.hidden = !visible;
    own.onclick = visible ? onClick : null;
  }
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
