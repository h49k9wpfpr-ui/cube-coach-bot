// Страница настройки: показывает состояние бота (опрос /api/status раз в 3 с),
// принимает токен и адрес Mini App, управляет ботом. Токен уходит только на
// локальный сервер и сразу стирается из поля после успешной проверки.

const TOKEN_RE = /^\d{5,12}:[A-Za-z0-9_-]{30,64}$/;
const TOKEN_IN_TEXT_RE = /(?<![\w-])\d{5,12}:[A-Za-z0-9_-]{30,64}(?![\w-])/;
const USERNAME_RE = /^[A-Za-z0-9_]{3,64}$/;
const POLL_MS = 3000;

const $ = (id) => document.getElementById(id);

const el = {
  status: $('status'),
  statusTitle: $('status-title'),
  label: $('status-label'),
  text: $('status-text'),
  botLine: $('status-bot'),
  avatar: $('bot-avatar'),
  botName: $('bot-name'),
  botUsername: $('bot-username'),
  botLink: $('bot-link'),
  facts: $('status-facts'),
  factToken: $('fact-token'),
  factApp: $('fact-app'),
  error: $('status-error'),
  warning: $('status-warning'),
  webWarning: $('status-webapp'),
  announce: $('status-announce'),
  btnStart: $('btn-start'),
  btnStop: $('btn-stop'),
  btnWebhook: $('btn-webhook'),
  btnReplace: $('btn-replace'),
  btnEditUrl: $('btn-edit-url'),
  btnForget: $('btn-forget'),
  form: $('setup-form'),
  formTitle: $('form-title'),
  formIntro: $('form-intro'),
  token: $('token'),
  toggle: $('toggle-token'),
  paste: $('paste-token'),
  pasteHint: $('paste-hint'),
  tokenMsg: $('token-msg'),
  url: $('webapp-url'),
  urlMsg: $('url-msg'),
  localApp: $('local-app'),
  formError: $('form-error'),
  submit: $('submit'),
  submitLabel: $('submit-label'),
  cancel: $('cancel-edit'),
  dialog: $('forget-dialog'),
};

let current = null;          // последний ответ /api/status
let lastKey = '';            // чтобы не перерисовывать без изменений
let lastState = '';
let formOpen = false;        // форма открыта при настроенном боте
let urlDirty = false;        // пользователь менял адрес — не перетирать опросом
let busy = false;
let lastWebKind = '';        // 'ok' | 'bad' — открывается ли тренажёр по сохранённому адресу

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');

// Токен прячем точками через CSS (поле остаётся текстовым), чтобы браузер не предлагал
// сохранить его как пароль. Если браузер так не умеет — обычное поле пароля.
const CSS_MASK = typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
  && CSS.supports('-webkit-text-security', 'disc');

function setTokenVisible(show) {
  if (CSS_MASK) {
    el.token.type = 'text';
    el.token.classList.toggle('is-masked', !show);
  } else {
    el.token.classList.remove('is-masked');
    el.token.type = show ? 'text' : 'password';
  }
  el.toggle.textContent = show ? 'Скрыть' : 'Показать';
  el.toggle.setAttribute('aria-pressed', String(show));
}

/** Плавная прокрутка — только если человек не просил систему уменьшить движение. */
function scrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function tokenVisible() {
  return el.toggle.getAttribute('aria-pressed') === 'true';
}

// Проверка при уходе из поля показывает текст ошибки и сдвигает кнопки ниже. Если поле
// потеряло фокус из-за нажатия (например, на «Проверить и запустить»), сдвиг между
// нажатием и отпусканием «съел» бы клик — поэтому ждём, пока палец или кнопка мыши отпущены.
let pointerDown = false;
let deferredCheck = null;

function afterPointer(fn) {
  if (pointerDown) deferredCheck = fn;
  else fn();
}

function flushDeferred() {
  pointerDown = false;
  const fn = deferredCheck;
  deferredCheck = null;
  if (fn) setTimeout(fn, 0);                                 // после click
}

// ---------------------------------------------------------------------------
// Запросы к локальному серверу
// ---------------------------------------------------------------------------

async function api(path, body) {
  const init = body === undefined
    ? { headers: { Accept: 'application/json' } }
    : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Cube-Coach': '1', Accept: 'application/json' },
      body: JSON.stringify(body),
    };
  let res;
  try {
    res = await fetch(path, { ...init, cache: 'no-store', credentials: 'same-origin' });
  } catch {
    return { ok: false, offline: true, data: null };
  }
  let data = null;
  try {
    data = await res.json();
  } catch { /* пустой ответ */ }
  return { ok: res.ok, status: res.status, data };
}

const OFFLINE_TEXT =
  'Программа Cube Coach не отвечает. Возможно, окно терминала закрыто — запустите её снова '
  + '(двойной клик по «Запустить.command» или команда npm start) и обновите страницу.';

// ---------------------------------------------------------------------------
// Проверка токена и адреса прямо при вводе
// ---------------------------------------------------------------------------

function tokenProblem(raw, { allowEmpty = false } = {}) {
  const token = raw.trim();
  if (!token) return allowEmpty ? null : 'Вставьте токен бота — его присылает @BotFather после команды /newbot.';
  if (TOKEN_RE.test(token)) return null;
  if (/\s/.test(token)) return 'В токене не должно быть пробелов и переносов строк. Скопируйте его ещё раз — только сам токен.';
  if (/^bot/i.test(token)) return 'Уберите слово «bot» в начале: токен начинается с цифр.';
  if (!token.includes(':')) return 'В токене должно быть двоеточие: сначала цифры, потом длинный набор букв и цифр.';
  const [head, tail = ''] = token.split(':');
  if (!/^\d{5,12}$/.test(head)) return 'До двоеточия в токене должны быть только цифры (например, 123456789).';
  if (tail.length < 30) return 'Токен слишком короткий — похоже, он скопировался не целиком.';
  if (tail.length > 64) return 'Токен слишком длинный — похоже, вместе с ним скопировался лишний текст.';
  return 'В токене есть лишние символы. После двоеточия бывают только латинские буквы, цифры, «_» и «-».';
}

function urlProblem(raw) {
  const text = raw.trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return 'Это не похоже на адрес сайта. Пример: https://имя.github.io/cube-coach-bot/';
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  if (local && (url.protocol === 'http:' || url.protocol === 'https:')) {
    return 'Этот адрес открывается только на вашем компьютере — Telegram на телефоне его не увидит. Нужен адрес https:// в интернете или оставьте поле пустым.';
  }
  if (url.protocol !== 'https:') return 'Адрес должен начинаться с https:// — Telegram открывает Mini App только по защищённому соединению.';
  if (!url.hostname.includes('.')) return 'Проверьте адрес: в нём должно быть имя сайта, например имя.github.io.';
  return null;
}

/** kind: 'error' (ошибка ввода), 'ok', 'warn' (сохранить можно, но есть беда), 'pending', null. */
function setMsg(node, input, text, kind) {
  node.textContent = text || '';
  node.classList.toggle('is-error', kind === 'error');
  node.classList.toggle('is-ok', kind === 'ok');
  node.classList.toggle('is-warn', kind === 'warn' && Boolean(text));
  node.classList.toggle('is-pending', kind === 'pending');
  if (input) {
    if (kind === 'error') input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    input.classList.toggle('is-valid', kind === 'ok');
    input.classList.toggle('is-warn', kind === 'warn');
  }
}

function tokenOptional() {
  return Boolean(current?.configured);
}

function checkTokenLive({ strict = false } = {}) {
  const value = el.token.value;
  if (!value.trim()) {
    if (strict && !tokenOptional()) setMsg(el.tokenMsg, el.token, tokenProblem(''), 'error');
    else setMsg(el.tokenMsg, el.token, '', null);
    return true;
  }
  const problem = tokenProblem(value);
  if (!problem) {
    setMsg(el.tokenMsg, el.token, 'Похоже на токен ✓', 'ok');
    return true;
  }
  // Пока человек печатает — не ругаемся; ошибка видна после ухода из поля или отправки.
  if (strict) setMsg(el.tokenMsg, el.token, problem, 'error');
  else setMsg(el.tokenMsg, el.token, '', null);
  return false;
}

/**
 * Адрес при вводе: ошибка формата — после ухода из поля (strict); правильный адрес —
 * известный итог проверки или, если probe, проверка, открывается ли там тренажёр.
 */
function checkUrlLive({ strict = false, probe = false } = {}) {
  const value = el.url.value.trim();
  const problem = urlProblem(el.url.value);
  if (!problem) {
    const known = value ? knownCheck(value) : null;
    if (known) showProbe(value, known);
    else if (value && probe && !busy) probeUrl(value);
    else if (probing !== value) setMsg(el.urlMsg, el.url, '', null);
    updateSubmitLabel();
    return true;
  }
  if (strict) setMsg(el.urlMsg, el.url, problem, 'error');
  else setMsg(el.urlMsg, el.url, '', null);
  updateSubmitLabel();
  return false;
}

// ---------------------------------------------------------------------------
// Открывается ли тренажёр по адресу. Проверяет локальный сервер (GET с таймаутом 5 с):
// Telegram примет любой https-адрес, и без проверки кнопка тренажёра могла бы вести на 404.
// ---------------------------------------------------------------------------

const probeCache = new Map();  // адрес → { check, at }
let probeSeq = 0;              // устаревший ответ не перетирает свежий
let probing = '';              // адрес, который проверяется сейчас
let confirmUrl = '';           // адрес, про который владелец знает, что тренажёр там не открывается
let suggestedUrl = '';         // адрес GitHub Pages, подставленный автоматически

const SUGGESTED = 'Подставили адрес вашего GitHub Pages';
const ADD_LATER = 'Можно очистить поле и добавить адрес позже.';

/** Итог недавней проверки: удачный помним 5 минут, неудачный — 20 секунд (вдруг уже починили). */
function knownCheck(url) {
  const entry = probeCache.get(url);
  if (!entry) return null;
  const age = Date.now() - entry.at;
  return age < (entry.check.ok ? 5 * 60 * 1000 : 20 * 1000) ? entry.check : null;
}

function rememberCheck(url, check) {
  if (check) probeCache.set(url, { check, at: Date.now() });
}

function probeText(url, check) {
  const suggested = url === suggestedUrl;
  if (!check) {
    return [suggested ? `${SUGGESTED}. Проверяю, открывается ли там тренажёр…`
      : 'Проверяю, открывается ли тренажёр по этому адресу…', 'pending'];
  }
  if (check.ok) return [suggested ? `${SUGGESTED} — тренажёр там открывается ✓` : check.message, 'ok'];
  return [suggested
    ? `${SUGGESTED}, но тренажёр там пока не открывается: ${check.reason}. ${check.advice} ${ADD_LATER}`
    : `${check.message} ${ADD_LATER}`, 'warn'];
}

function showProbe(url, check) {
  const [text, kind] = probeText(url, check);
  setMsg(el.urlMsg, el.url, text, kind);
  // Владелец видит предупреждение — и кнопка честно говорит, что адрес сохранится всё равно.
  if (check && !check.ok) confirmUrl = url;
  else if (confirmUrl === url) confirmUrl = '';
  updateSubmitLabel();
}

async function probeUrl(url) {
  if (!url || probing === url) return;
  const seq = ++probeSeq;
  probing = url;
  showProbe(url, null);
  const r = await api('/api/webapp/check', { url });
  if (probing === url) probing = '';
  if (seq !== probeSeq || el.url.value.trim() !== url) return;
  if (r.ok && r.data?.check) {
    rememberCheck(url, r.data.check);
    showProbe(url, r.data.check);
  } else if (r.data?.field === 'webAppUrl' && r.data.error) {
    setMsg(el.urlMsg, el.url, r.data.error, 'error');
  } else {
    setMsg(el.urlMsg, el.url, '', null);                    // программа не отвечает — это видно в карточке
  }
}

function submitLabel() {
  const url = el.url.value.trim();
  return url && url === confirmUrl ? 'Всё равно сохранить и запустить' : 'Проверить и запустить';
}

function updateSubmitLabel() {
  if (!busy) el.submitLabel.textContent = submitLabel();
}

/** Из скопированного текста (хоть всего сообщения BotFather) оставить только токен. */
function applyPastedText(text) {
  const raw = String(text || '');
  const found = raw.match(TOKEN_IN_TEXT_RE);
  if (found) {
    el.token.value = found[0];
    const extra = raw.trim() !== found[0];
    setMsg(el.tokenMsg, el.token, extra ? 'Нашёл токен в тексте и оставил только его ✓' : 'Похоже на токен ✓', 'ok');
    return true;
  }
  el.token.value = raw.trim();
  checkTokenLive({ strict: true });
  return false;
}

// ---------------------------------------------------------------------------
// Отрисовка состояния
// ---------------------------------------------------------------------------

const STATE_LABEL = {
  'not-configured': 'Не подключён',
  starting: 'Запускается…',
  running: 'Работает',
  stopped: 'Остановлен',
  error: 'Ошибка',
  offline: 'Нет связи',
  loading: 'Загружаю…',
};

function stateText(s) {
  switch (s.state) {
    case 'not-configured':
      return 'Бот ещё не подключён. Выполните три шага ниже — это займёт пару минут.';
    case 'starting':
      return 'Проверяю токен и подключаюсь к Telegram…';
    case 'running':
      return 'Бот отвечает в Telegram. Откройте его и отправьте /start, чтобы проверить.';
    case 'stopped':
      return 'Бот сейчас не отвечает на сообщения. Нажмите «Запустить», когда будете готовы.';
    case 'error':
      return 'Бот остановился. Что случилось и что сделать — ниже.';
    default:
      return '';
  }
}

function announce(text) {
  el.announce.textContent = '';
  // Небольшая пауза, чтобы экранный диктор заметил смену текста.
  setTimeout(() => { el.announce.textContent = text; }, 50);
}

function showAlert(node, text) {
  node.hidden = !text;
  node.textContent = text || '';
}

function renderOffline() {
  const key = 'offline';
  if (key === lastKey) return;
  lastKey = key;
  el.status.dataset.state = 'offline';
  el.label.textContent = STATE_LABEL.offline;
  el.text.textContent = OFFLINE_TEXT;
  el.botLine.hidden = true;
  el.facts.hidden = true;
  showAlert(el.error, '');
  showAlert(el.warning, '');
  showAlert(el.webWarning, '');
  for (const b of [el.btnStart, el.btnStop, el.btnWebhook, el.btnReplace, el.btnEditUrl, el.btnForget]) b.hidden = true;
  if (lastState !== 'offline') announce('Программа Cube Coach не отвечает.');
  lastState = 'offline';
}

function renderStatus(s) {
  current = s;
  const key = JSON.stringify([s, formOpen]);
  if (key === lastKey) return;
  lastKey = key;

  const state = s.state || (s.configured ? 'stopped' : 'not-configured');
  el.status.dataset.state = state;
  el.label.textContent = STATE_LABEL[state] || state;
  el.text.textContent = stateText(s);

  // Бот: имя, @username, ссылка.
  const bot = s.bot;
  const username = bot && USERNAME_RE.test(bot.username || '') ? bot.username : '';
  el.botLine.hidden = !(s.configured && bot);
  if (bot) {
    const name = bot.first_name || username || 'Бот';
    el.botName.textContent = name;
    el.avatar.textContent = name.trim().charAt(0).toUpperCase() || '🤖';
    el.botUsername.textContent = username ? '@' + username : '';
    el.botLink.hidden = !username;
    if (username) el.botLink.href = 'https://t.me/' + username;
  }

  // Факты: токен и адрес.
  el.facts.hidden = !s.configured;
  if (s.configured) {
    el.factToken.textContent = s.tokenHint ? `сохранён, заканчивается на ${s.tokenHint.replace('…', '')}` : 'сохранён';
    el.factApp.replaceChildren();
    if (s.webAppUrl) {
      el.factApp.append(document.createTextNode(s.webAppUrl));
      const note = document.createElement('span');
      note.className = 'fact-note';
      if (s.webAppCheck?.ok) {
        note.textContent = 'Тренажёр открывается ✓';
        note.classList.add('is-ok');
      } else if (s.webAppCheck) {
        note.textContent = 'Тренажёр по этому адресу не открывается';
        note.classList.add('is-warn');
      } else if (s.webAppChecking) {
        note.textContent = 'Проверяю, открывается ли тренажёр…';
      }
      if (note.textContent) el.factApp.append(note);
    } else {
      el.factApp.textContent = 'не указан — бот отвечает, но кнопки тренажёра в Telegram нет';
    }
  }

  showAlert(el.error, s.lastError || '');
  showAlert(el.warning, s.state !== 'error' ? (s.warning || '') : '');
  showAlert(el.webWarning, s.configured && s.webAppUrl ? (s.webAppWarning || '') : '');
  if (s.configured && s.webAppUrl && s.webAppCheck) rememberCheck(s.webAppUrl, s.webAppCheck);
  const webKind = s.configured && s.webAppCheck ? (s.webAppCheck.ok ? 'ok' : 'bad') : '';
  if (webKind && lastWebKind && webKind !== lastWebKind) {
    announce(webKind === 'ok' ? 'Тренажёр по адресу Mini App открывается.' : 'Тренажёр по адресу Mini App не открывается.');
  }
  lastWebKind = webKind;

  // Кнопки. Главное действие — первым и синим: при конфликте «Отключить webhook»,
  // при отозванном токене «Заменить токен», иначе «Запустить».
  const active = state === 'running' || state === 'starting';
  const conflict = Boolean(s.conflict);
  const rejected = !conflict && Boolean(s.tokenRejected) && state === 'error';
  el.btnStart.hidden = !s.configured || active;
  el.btnStop.hidden = !s.configured || !active;
  el.btnWebhook.hidden = !(s.configured && conflict);
  setPrimary(el.btnWebhook, conflict);
  setPrimary(el.btnReplace, rejected);
  setPrimary(el.btnStart, !conflict && !rejected);
  orderActions(conflict ? el.btnWebhook : rejected ? el.btnReplace : el.btnStart);
  el.btnReplace.hidden = !s.configured;
  el.btnEditUrl.hidden = !s.configured;
  el.btnForget.hidden = !s.configured;

  // Форма: всегда видна, пока бот не подключён; иначе — по кнопке.
  const showForm = !s.configured || formOpen;
  el.form.hidden = !showForm;
  el.cancel.hidden = !s.configured;
  if (s.configured) {
    el.formTitle.textContent = 'Новые настройки';
    el.formIntro.textContent = s.tokenHint
      ? `Вставьте новый токен или оставьте поле пустым, чтобы сохранить текущий (заканчивается на ${s.tokenHint.replace('…', '')}).`
      : 'Вставьте новый токен или оставьте поле пустым, чтобы сохранить текущий.';
    el.token.placeholder = 'Оставьте пустым, чтобы не менять';
  } else {
    el.formTitle.textContent = 'Подключение бота';
    el.formIntro.textContent = 'Три шага. Ничего платить и устанавливать не нужно.';
    el.token.placeholder = '123456789:AA…';
  }
  if (!urlDirty && document.activeElement !== el.url) {
    const value = s.webAppUrl || s.suggestedWebAppUrl || '';
    suggestedUrl = !s.webAppUrl && s.suggestedWebAppUrl ? s.suggestedWebAppUrl : '';
    el.url.value = value;
    // Подставленный адрес — не обещание: сразу проверяем, открывается ли там тренажёр.
    const known = value ? knownCheck(value) : null;
    if (known) showProbe(value, known);
    else if (value && showForm) probeUrl(value);
    else if (!value) setMsg(el.urlMsg, el.url, '', null);
    updateSubmitLabel();
  }

  if (state !== lastState) {
    const who = username ? ` @${username}` : '';
    const phrase = {
      running: `Бот${who} работает.`,
      stopped: 'Бот остановлен.',
      error: `Ошибка: ${s.lastError || 'бот остановился.'}`,
      'not-configured': 'Бот не подключён.',
      starting: 'Бот запускается.',
    }[state];
    if (phrase && lastState) announce(phrase);
    lastState = state;
  }
}

function setPrimary(button, on) {
  button.classList.toggle('btn-primary', on);
  button.classList.toggle('btn-secondary', !on);
}

const ACTION_ORDER = () => [el.btnStart, el.btnStop, el.btnWebhook, el.btnReplace, el.btnEditUrl, el.btnForget];

/** Главную кнопку — первой и в разметке (не только визуально), чтобы Tab шёл в том же порядке. */
function orderActions(first) {
  const box = el.btnStart.parentElement;
  const wanted = [first, ...ACTION_ORDER().filter((b) => b !== first)];
  const now = [...box.children].filter((n) => n.tagName === 'BUTTON');
  if (wanted.every((b, i) => now[i] === b)) return;
  const focused = document.activeElement;
  box.prepend(...wanted);
  if (focused && box.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true });
}

async function refresh() {
  const r = await api('/api/status');
  if (r.offline || !r.data) return renderOffline();
  renderStatus(r.data);
}

// ---------------------------------------------------------------------------
// Действия
// ---------------------------------------------------------------------------

function setBusy(on, button, label) {
  busy = on;
  for (const b of [el.btnStart, el.btnStop, el.btnWebhook, el.btnReplace, el.btnEditUrl, el.btnForget, el.submit, el.cancel]) {
    b.disabled = on;
  }
  if (button) {
    button.classList.toggle('is-busy', on);
    button.setAttribute('aria-busy', on ? 'true' : 'false');
  }
  if (button === el.submit) el.submitLabel.textContent = on ? (label || 'Проверяю…') : submitLabel();
}

async function runAction(button, path, busyText) {
  if (busy) return;
  const original = button.textContent;
  setBusy(true, button);
  if (busyText) button.textContent = busyText;
  showAlert(el.error, '');
  const r = await api(path, {});
  setBusy(false, button);
  button.textContent = original;
  lastKey = '';
  if (r.offline) return renderOffline();
  if (r.data && r.ok) {
    renderStatus(r.data);
  } else {
    await refresh();
    showAlert(el.error, r.data?.error || 'Не получилось. Попробуйте ещё раз.');
  }
}

function openForm(focus) {
  formOpen = true;
  lastKey = '';
  if (current) renderStatus(current);
  el.form.hidden = false;
  showAlert(el.formError, '');
  focus.focus();
  el.form.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
}

function closeForm() {
  formOpen = false;
  urlDirty = false;
  confirmUrl = '';
  probeSeq += 1;
  probing = '';
  el.token.value = '';
  setTokenVisible(false);
  setMsg(el.tokenMsg, el.token, '', null);
  setMsg(el.urlMsg, el.url, '', null);
  showAlert(el.formError, '');
  lastKey = '';
  if (current) renderStatus(current);
  el.statusTitle.focus();
}

async function submitForm(event) {
  event.preventDefault();
  if (busy) return;
  showAlert(el.formError, '');
  const tokenOk = checkTokenLive({ strict: true });
  const urlOk = checkUrlLive({ strict: true });
  if (!tokenOk || (!el.token.value.trim() && !tokenOptional())) {
    if (!el.token.value.trim()) setMsg(el.tokenMsg, el.token, tokenProblem(''), 'error');
    el.token.focus();
    return;
  }
  if (!urlOk) {
    el.url.focus();
    return;
  }
  const url = el.url.value.trim();
  // Предупреждение «тренажёр не открывается» владелец уже видел — сохраняем без повторной проверки.
  const allowUnreachable = Boolean(url) && url === confirmUrl;
  probeSeq += 1;                                             // поздний ответ проверки поля не перетрёт итог
  probing = '';
  if (el.urlMsg.classList.contains('is-pending')) setMsg(el.urlMsg, el.url, '', null);
  setBusy(true, el.submit, url && !allowUnreachable ? 'Проверяю токен и адрес…' : 'Проверяю токен в Telegram…');
  const r = await api('/api/setup', {
    token: el.token.value.trim(),
    webAppUrl: url,
    ...(allowUnreachable ? { allowUnreachable: true } : {}),
  });
  setBusy(false, el.submit);
  if (r.offline) {
    showAlert(el.formError, OFFLINE_TEXT);
    return renderOffline();
  }
  if (r.ok && r.data) {
    el.token.value = '';
    setTokenVisible(false);
    setMsg(el.tokenMsg, el.token, '', null);
    setMsg(el.urlMsg, el.url, '', null);
    formOpen = false;
    urlDirty = false;
    confirmUrl = '';
    lastKey = '';
    renderStatus(r.data);
    const name = r.data.bot?.username ? ` @${r.data.bot.username}` : '';
    announce(r.data.running ? `Готово! Бот${name} работает.` : `Настройки сохранены. ${stateText(r.data)}`);
    el.status.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    el.statusTitle.focus({ preventScroll: true });
    return;
  }
  const message = r.data?.error || 'Не получилось. Попробуйте ещё раз.';
  if (r.data?.unreachable) {
    // Токен подошёл, но тренажёр по адресу не открывается: ничего не сохранено, решает владелец.
    if (r.data.webAppCheck) {
      rememberCheck(url, r.data.webAppCheck);
      showProbe(url, r.data.webAppCheck);
    } else {
      setMsg(el.urlMsg, el.url, message, 'warn');
      confirmUrl = url;
      updateSubmitLabel();
    }
    el.url.focus();
    return;
  }
  if (r.data?.field === 'token') {
    setMsg(el.tokenMsg, el.token, message, 'error');
    el.token.focus();
  } else if (r.data?.field === 'webAppUrl') {
    setMsg(el.urlMsg, el.url, message, 'error');
    el.url.focus();
  } else {
    showAlert(el.formError, message);
  }
}

function confirmForget() {
  if (typeof el.dialog.showModal !== 'function') {
    // Старый браузер без <dialog>.
    // eslint-disable-next-line no-alert
    if (window.confirm('Забыть токен? Бот остановится, а токен удалится с этого компьютера.')) {
      runAction(el.btnForget, '/api/config/forget');
    }
    return;
  }
  el.dialog.returnValue = '';
  el.dialog.showModal();
}

// ---------------------------------------------------------------------------
// Подключение обработчиков
// ---------------------------------------------------------------------------

function init() {
  el.localApp.href = `${location.origin}/app/`;
  el.localApp.textContent = `${location.origin}/app/`;
  el.pasteHint.textContent = isMac ? 'или щёлкните в поле и нажмите ⌘V' : 'или щёлкните в поле и нажмите Ctrl+V';

  if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
    el.paste.hidden = true;
    el.pasteHint.textContent = isMac ? 'Щёлкните в поле и нажмите ⌘V.' : 'Щёлкните в поле и нажмите Ctrl+V.';
  }

  setTokenVisible(false);
  el.toggle.addEventListener('click', () => setTokenVisible(!tokenVisible()));

  el.paste.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setMsg(el.tokenMsg, el.token, 'Буфер обмена пуст. Скопируйте токен в сообщении от @BotFather.', 'error');
      } else {
        applyPastedText(text);
      }
    } catch {
      setMsg(el.tokenMsg, el.token,
        `Браузер не разрешил прочитать буфер обмена. Щёлкните в поле и нажмите ${isMac ? '⌘V' : 'Ctrl+V'}.`, 'error');
    }
    el.token.focus();
  });

  el.token.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text') || '';
    if (TOKEN_IN_TEXT_RE.test(text) && text.trim() !== el.token.value) {
      event.preventDefault();
      applyPastedText(text);
    }
  });
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  document.addEventListener('pointerup', flushDeferred, true);
  document.addEventListener('pointercancel', flushDeferred, true);

  el.token.addEventListener('input', () => checkTokenLive());
  el.token.addEventListener('blur', () => afterPointer(() => {
    if (el.token.value.trim() && document.activeElement !== el.token) checkTokenLive({ strict: true });
  }));

  el.url.addEventListener('input', () => {
    urlDirty = true;
    checkUrlLive();
  });
  el.url.addEventListener('blur', () => afterPointer(() => {
    if (document.activeElement !== el.url) checkUrlLive({ strict: true, probe: true });
  }));

  el.form.addEventListener('submit', submitForm);
  el.cancel.addEventListener('click', closeForm);

  el.btnStart.addEventListener('click', () => runAction(el.btnStart, '/api/bot/start', 'Запускаю…'));
  el.btnStop.addEventListener('click', () => runAction(el.btnStop, '/api/bot/stop', 'Останавливаю…'));
  el.btnWebhook.addEventListener('click', () => runAction(el.btnWebhook, '/api/bot/delete-webhook', 'Отключаю…'));
  el.btnReplace.addEventListener('click', () => openForm(el.token));
  el.btnEditUrl.addEventListener('click', () => openForm(el.url));
  el.btnForget.addEventListener('click', confirmForget);

  el.dialog.addEventListener('close', () => {
    if (el.dialog.returnValue === 'confirm') {
      formOpen = false;
      runAction(el.btnForget, '/api/config/forget', 'Удаляю…');
    } else {
      el.btnForget.focus();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });

  refresh();
  setInterval(() => {
    if (!busy && !document.hidden) refresh();
  }, POLL_MS);
}

init();
