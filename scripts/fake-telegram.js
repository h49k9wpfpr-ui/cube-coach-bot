// Имитация Telegram WebApp SDK для проверок в headless Chrome (офлайн).
// Подменяет https://telegram.org/js/telegram-web-app.js через page.interceptTelegram(...).
// Все вызовы пишутся в window.__tg.calls — по ним проверяют вибрацию, кнопку «Назад» и т. п.
//
//   await page.interceptTelegram(fakeTelegramScript({ colorScheme: 'dark' }));
//   await page.open(url);
//   await page.eval('window.__tg.backButton.visible');
//   await page.eval('window.__tg.pressBack()');
//
// Облако: cloud — что уже лежит в CloudStorage ({ cc_progress: '…' }, как с другого устройства),
// cloudDelayMs — через сколько приходят ответы на чтение (медленный Telegram).

const LIGHT = {
  bg_color: '#ffffff', text_color: '#000000', hint_color: '#999999', link_color: '#2481cc',
  button_color: '#2481cc', button_text_color: '#ffffff', secondary_bg_color: '#efeff3',
  header_bg_color: '#ffffff', accent_text_color: '#2481cc', section_bg_color: '#ffffff',
  section_header_text_color: '#6d6d72', subtitle_text_color: '#999999', destructive_text_color: '#ff3b30',
  section_separator_color: '#c8c7cc', bottom_bar_bg_color: '#f2f2f7',
};
const DARK = {
  bg_color: '#212121', text_color: '#ffffff', hint_color: '#aaaaaa', link_color: '#8774e1',
  button_color: '#8774e1', button_text_color: '#ffffff', secondary_bg_color: '#181818',
  header_bg_color: '#212121', accent_text_color: '#8774e1', section_bg_color: '#212121',
  section_header_text_color: '#aaaaaa', subtitle_text_color: '#aaaaaa', destructive_text_color: '#e53935',
  section_separator_color: '#000000', bottom_bar_bg_color: '#181818',
};

/** Исходный код подменного SDK. confirm — что отвечает showConfirm (true/false). */
export function fakeTelegramScript({
  colorScheme = 'light', firstName = 'Аня', platform = 'ios', version = '8.0', confirm = true,
  cloud = {}, cloudDelayMs = 0,
} = {}) {
  const theme = colorScheme === 'dark' ? DARK : LIGHT;
  const readDelay = Math.max(0, Number(cloudDelayMs) || 0);
  return `(() => {
  const theme = ${JSON.stringify(theme)};
  const calls = [];
  const log = (name, ...args) => calls.push([name, ...args]);
  const handlers = {};
  const back = { visible: false, cbs: new Set() };
  const store = new Map(Object.entries(${JSON.stringify(cloud || {})}));
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme)) root.style.setProperty('--tg-theme-' + k.replace(/_/g, '-'), v);
  root.style.setProperty('--tg-viewport-height', window.innerHeight + 'px');
  root.style.setProperty('--tg-viewport-stable-height', window.innerHeight + 'px');
  const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  const user = { id: 1000001, first_name: ${JSON.stringify(firstName)}, language_code: 'ru' };
  const WebApp = {
    initData: 'query_id=TEST&user=' + encodeURIComponent(JSON.stringify(user)) + '&auth_date=1700000000&hash=fake',
    initDataUnsafe: { user, auth_date: 1700000000, hash: 'fake' },
    version: ${JSON.stringify(version)}, platform: ${JSON.stringify(platform)},
    colorScheme: ${JSON.stringify(colorScheme)}, themeParams: theme,
    isExpanded: false, viewportHeight: window.innerHeight, viewportStableHeight: window.innerHeight,
    isVersionAtLeast: (v) => cmp(${JSON.stringify(version)}, String(v)) >= 0,
    ready: () => log('ready'), expand: () => { WebApp.isExpanded = true; log('expand'); }, close: () => log('close'),
    setHeaderColor: (c) => log('setHeaderColor', c), setBackgroundColor: (c) => log('setBackgroundColor', c),
    setBottomBarColor: (c) => log('setBottomBarColor', c),
    disableVerticalSwipes: () => log('disableVerticalSwipes'), enableVerticalSwipes: () => log('enableVerticalSwipes'),
    enableClosingConfirmation: () => log('enableClosingConfirmation'), disableClosingConfirmation: () => log('disableClosingConfirmation'),
    onEvent: (e, fn) => { (handlers[e] = handlers[e] || new Set()).add(fn); }, offEvent: (e, fn) => handlers[e] && handlers[e].delete(fn),
    openLink: (u) => log('openLink', u), openTelegramLink: (u) => log('openTelegramLink', u),
    showConfirm: (msg, cb) => { log('showConfirm', msg); setTimeout(() => cb && cb(window.__tg.confirmAnswer), 0); },
    showAlert: (msg, cb) => { log('showAlert', msg); setTimeout(() => cb && cb(), 0); },
    showPopup: (p, cb) => { log('showPopup', p); setTimeout(() => cb && cb(null), 0); },
    sendData: (d) => log('sendData', d),
    BackButton: {
      get isVisible() { return back.visible; },
      show() { back.visible = true; log('BackButton.show'); return this; },
      hide() { back.visible = false; log('BackButton.hide'); return this; },
      onClick(fn) { back.cbs.add(fn); return this; }, offClick(fn) { back.cbs.delete(fn); return this; },
    },
    MainButton: { show() { log('MainButton.show'); return this; }, hide() { log('MainButton.hide'); return this; },
      setText() { return this; }, setParams() { return this; }, onClick() { return this; }, offClick() { return this; } },
    HapticFeedback: {
      impactOccurred: (s) => { log('haptic.impact', s); return WebApp.HapticFeedback; },
      notificationOccurred: (s) => { log('haptic.notify', s); return WebApp.HapticFeedback; },
      selectionChanged: () => { log('haptic.select'); return WebApp.HapticFeedback; },
    },
    CloudStorage: {
      setItem: (k, v, cb) => { store.set(k, String(v)); log('cloud.set', k); setTimeout(() => cb && cb(null, true), 0); },
      getItem: (k, cb) => setTimeout(() => cb && cb(null, store.has(k) ? store.get(k) : ''), ${readDelay}),
      getItems: (ks, cb) => setTimeout(() => cb && cb(null, Object.fromEntries(ks.map((k) => [k, store.has(k) ? store.get(k) : '']))), ${readDelay}),
      getKeys: (cb) => setTimeout(() => cb && cb(null, [...store.keys()]), 0),
      removeItem: (k, cb) => { store.delete(k); setTimeout(() => cb && cb(null, true), 0); },
      removeItems: (ks, cb) => { ks.forEach((k) => store.delete(k)); setTimeout(() => cb && cb(null, true), 0); },
    },
  };
  window.Telegram = { WebApp };
  window.__tg = {
    calls, store, confirmAnswer: ${confirm ? 'true' : 'false'},
    get backButton() { return { visible: back.visible, handlers: back.cbs.size }; },
    pressBack() { for (const fn of [...back.cbs]) fn(); },
    count(name) { return calls.filter((c) => c[0] === name).length; },
    emit(e) { for (const fn of handlers[e] || []) fn(); },
  };
})();`;
}
