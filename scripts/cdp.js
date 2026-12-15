// Мини-обвязка для проверки Mini App в настоящем Chrome без зависимостей.
// Запускает headless Chrome, подключается по DevTools Protocol (встроенный WebSocket Node ≥ 22),
// умеет открывать страницу, выполнять JS, кликать, делать скриншоты и собирать ошибки консоли.
//
// Пример:
//   import { withBrowser } from './scripts/cdp.js';
//   await withBrowser(async (page) => {
//     await page.open('http://127.0.0.1:8790/index.html', { width: 390, height: 844, mobile: true });
//     await page.waitFor('document.querySelector(".app") !== null');
//     await page.screenshot('.tmp/home.png');
//     console.log(page.errors);
//   });
//
// Клавиши. Не посылайте Escape через Input.dispatchKeyEvent: в headless Chrome такое нажатие
// может «спрятать» страницу (document.hidden, visibilitychange), и экраны, которые на это
// реагируют (таймер, камера), ведут себя как при сворачивании приложения. page.key('Escape')
// отправляет keydown/keyup прямо в странице (KeyboardEvent на document.activeElement).

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/opt/pw-browsers/chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

export function findChrome() {
  const found = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome не найден. Укажите путь в переменной CHROME_PATH.');
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFile(file, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8');
      if (text.includes('\n')) return text;
    }
    await sleep(50);
  }
  throw new Error('Chrome не запустился вовремя');
}

class Page {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    this.errors = [];
    this.logs = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        this.errors.push((d.exception && d.exception.description) || d.text);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
        this.logs.push(`[${msg.params.type}] ${text}`);
        if (msg.params.type === 'error') this.errors.push(text);
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params.entry;
        if (e.level === 'error' && !String(e.url || '').endsWith('/favicon.ico')) {
          this.errors.push(`${e.text} ${e.url || ''}`.trim());
        }
      }
      for (const l of this.listeners) l(msg);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async init() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
  }

  /**
   * Подменить скрипт Telegram (https://telegram.org/js/telegram-web-app.js) офлайн:
   * scriptText — код имитации (scripts/fake-telegram.js) или '' — «обычный браузер без Telegram».
   * delayMs — ответить с задержкой (медленный telegram.org); Infinity — не отвечать вовсе
   * (запрос «повис»). Вызывать до open(); действует до следующего вызова.
   */
  async interceptTelegram(scriptText = '', { delayMs = 0 } = {}) {
    this.telegramScript = scriptText;
    this.telegramDelay = delayMs;
    if (this.fetchEnabled) return;
    this.fetchEnabled = true;
    this.listeners.push((msg) => {
      if (msg.method !== 'Fetch.requestPaused') return;
      const body = Buffer.from(this.telegramScript || '', 'utf8').toString('base64');
      const fulfil = () => this.send('Fetch.fulfillRequest', {
        requestId: msg.params.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }],
        body,
      }).catch(() => {});
      const delay = Number(this.telegramDelay) || 0;
      if (delay === Infinity) return; // запрос так и висит, пока страница не уйдёт
      if (delay > 0) setTimeout(fulfil, delay);
      else fulfil();
    });
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*telegram-web-app.js*', requestStage: 'Request' }] });
  }

  /** Эмулировать светлую или тёмную тему системы. */
  async colorScheme(scheme) {
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  }

  /**
   * Открыть URL с заданным размером окна; mobile — эмуляция телефона (тач, DPR 2).
   * Всегда настоящая загрузка страницы: если открыт тот же документ и отличается только
   * #хеш (или адрес тот же), Page.navigate сделал бы лишь переход по якорю без загрузки —
   * тогда страница перезагружается (как будто человек заново открыл ссылку).
   * Mini App (index.html) запускает js/app.js уже после загрузки страницы, когда пришёл скрипт
   * Telegram, — open() дожидается и этого (window.__appBoot, не дольше bootTimeoutMs).
   */
  async open(url, { width = 390, height = 844, mobile = true, dpr = 2, bootTimeoutMs = 8000 } = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: dpr, mobile,
    });
    if (mobile) await this.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const waitLoad = () => new Promise((resolve) => {
      const l = (msg) => {
        if (msg.method === 'Page.loadEventFired') {
          this.listeners = this.listeners.filter((x) => x !== l);
          resolve();
        }
      };
      this.listeners.push(l);
    });
    let current = '';
    try {
      const r = await this.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true });
      current = String((r.result && r.result.value) || '');
    } catch { /* страница ещё не готова — обычная загрузка */ }
    const base = (u) => u.split('#')[0];
    const sameDocument = /^https?:/.test(current) && base(current) === base(url) && (url.includes('#') || current.includes('#'));
    let loaded = waitLoad();
    await this.send('Page.navigate', { url });
    if (sameDocument) {
      // Переход только по якорю: загрузки не будет — перезагружаем с новым адресом
      // (ожидание первой загрузки тоже закончится на этой перезагрузке).
      loaded = waitLoad();
      await this.send('Page.reload', { ignoreCache: false });
    }
    await Promise.race([loaded, sleep(15000)]);
    if (bootTimeoutMs > 0) {
      await Promise.race([
        this.eval('window.__appBoot ? window.__appBoot.then(() => true) : true').catch(() => true),
        sleep(bootTimeoutMs),
      ]);
    }
  }

  /**
   * Нажать клавишу внутри страницы: keydown и keyup (KeyboardEvent, всплывают) на
   * document.activeElement. name — значение key ('Escape', 'Enter', ' ', 'ArrowLeft', 'r'…);
   * opts — { shiftKey, ctrlKey, altKey, metaKey, code }. Безопасно для Escape (см. выше).
   */
  async key(name, opts = {}) {
    await this.eval(`(() => {
      const t = document.activeElement || document.body || document;
      const init = Object.assign({ key: ${JSON.stringify(name)}, bubbles: true, cancelable: true, composed: true }, ${JSON.stringify(opts)});
      if (!init.code) init.code = init.key === ' ' ? 'Space' : init.key.length === 1 ? 'Key' + init.key.toUpperCase() : init.key;
      t.dispatchEvent(new KeyboardEvent('keydown', init));
      t.dispatchEvent(new KeyboardEvent('keyup', init));
      return true;
    })()`);
    await sleep(30);
  }

  /** Выполнить выражение в странице и вернуть значение (JSON-совместимое). */
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error('Ошибка в странице: ' + ((d.exception && d.exception.description) || d.text));
    }
    return res.result.value;
  }

  /** Ждать, пока выражение станет истинным. */
  async waitFor(expression, timeoutMs = 8000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try {
        if (await this.eval(`Boolean(${expression})`)) return true;
      } catch { /* страница ещё грузится */ }
      await sleep(80);
    }
    throw new Error('Не дождались: ' + expression);
  }

  /**
   * Центр элемента, когда он перестал двигаться: { x, y, w, h, hit, over } или null (нет элемента).
   * Прокручивает к элементу и снимает координаты, пока два замера подряд (через ~2 кадра) не
   * совпадут: экран мог только что начать плавную прокрутку (scrollBy с behavior 'smooth'),
   * и координаты, снятые сразу, к нажатию указывали бы на соседнюю кнопку. Замеры — без
   * таймеров страницы (работает и при Emulation.setScriptExecutionDisabled).
   * hit — в этой точке сверху именно этот элемент (его не закрывает другой); over — класс
   * (или тег) того, что в этой точке сверху.
   */
  async steadyPoint(selector) {
    let prev = null;
    for (let i = 0; i < 60; i++) {
      const p = await this.eval(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const top = document.elementFromPoint(x, y);
        return {
          x, y, w: r.width, h: r.height, hit: Boolean(top && (top === el || el.contains(top))),
          over: top ? (typeof top.className === 'string' && top.className ? top.className : top.tagName) : null,
        };
      })()`);
      if (!p) return null;
      if (prev && Math.abs(p.x - prev.x) < 0.5 && Math.abs(p.y - prev.y) < 0.5) return p;
      prev = p;
      await sleep(35);
    }
    return prev;
  }

  /**
   * Клик по элементу (CSS-селектор) настоящим событием мыши/тача в центр элемента.
   * Как человек, сначала дожидается, пока уйдёт закрывающийся нижний лист (.sheet-closing
   * ~0,2 с ловит касания, чтобы тап не прошёл «насквозь»). Координаты снимаются один раз
   * (быстро); если экран перед этим начал плавную прокрутку — нажимайте через steadyPoint.
   */
  async click(selector) {
    for (let i = 0; i < 40; i++) {
      if (!(await this.eval("Boolean(document.querySelector('.sheet-closing'))"))) break;
      await sleep(25);
    }
    const box = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!box) throw new Error('Нет элемента: ' + selector);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    }
    await sleep(60);
  }

  async type(text) {
    await this.send('Input.insertText', { text });
  }

  async screenshot(file, { fullPage = false } = {}) {
    const params = { format: 'png' };
    if (fullPage) {
      const m = await this.send('Page.getLayoutMetrics');
      const { width, height } = m.cssContentSize || m.contentSize;
      params.clip = { x: 0, y: 0, width, height, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const { data } = await this.send('Page.captureScreenshot', params);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  sleep(ms) { return sleep(ms); }
}

/** Запустить Chrome, выполнить fn(page), закрыть всё. */
export async function withBrowser(fn, { headless = true } = {}) {
  const chrome = findChrome();
  const profile = mkdtempSync(path.join(tmpdir(), 'cube-coach-chrome-'));
  const args = [
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--mute-audio',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    // Проверки офлайн: Chrome не узнаёт ни одного адреса, кроме 127.0.0.1 (заранее
    // открываемое соединение с telegram.org из <link rel="preconnect"> тоже не уходит);
    // скрипт Telegram подменяет interceptTelegram ещё до сети.
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    'about:blank',
  ];
  if (headless) args.unshift('--headless=new');
  const proc = spawn(chrome, args, { stdio: 'ignore' });
  // Проверку остановили (тайм-аут в scripts/check.js, Ctrl+C) — finally ниже не выполнится,
  // поэтому Chrome закрываем здесь, иначе он остался бы висеть.
  const onSignal = (sig) => {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  try {
    const portFile = await waitForFile(path.join(profile, 'DevToolsActivePort'), 15000);
    const port = portFile.split('\n')[0].trim();
    let target;
    for (let i = 0; i < 50 && !target; i++) {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      target = list.find((t) => t.type === 'page');
      if (!target) await sleep(100);
    }
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const page = new Page(ws);
    await page.init();
    try {
      return await fn(page);
    } finally {
      ws.close();
    }
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    proc.kill('SIGKILL');
    await sleep(200);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
