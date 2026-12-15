// Проверка общих механизмов оболочки и интерфейса (core/ui.js, app.js, core/telegram.js,
// общие стили) — то, что раньше каждый экран чинил сам. Headless Chrome, офлайн
// (scripts/fake-telegram.js).
//   node tests/browser/shell.extra.check.js
// Порт 8816. Скриншоты — .tmp/shell-extra-*.png. Код выхода 1 при любой ошибке.
//
// Что проверяется:
//  - нижний лист: «Назад» Telegram, кнопка в шапке и Escape закрывают только верхний лист,
//    потом «Назад» снова делает прежнее; касание фона в первые 350 мс не закрывает лист;
//    закрытый лист ещё ловит касания и уходит; фокус возвращается; переход закрывает все листы;
//  - тост не перехватывает касания и при открытом листе — над листом, а не над его кнопками;
//    для диктора — #app-status, #app не «живая область»;
//  - двойной переход на тот же экран — одна запись в истории; «Назад» возвращает прокрутку;
//  - ctx.setBackHandler: своё действие «Назад» и возврат обычного;
//  - стили: текущий поворот в ленте, недоступная кнопка панели ходов, дорожка прогресса,
//    выбранный сегмент, длинный заголовок на 320 px;
//  - CubePlayer chipsInteractive, Cube3D touchAction, CubeNet «?» без подписей, switchRow disabled,
//    segmented (кнопки не пересоздаются, фокус остаётся).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { withBrowser } from '../../scripts/cdp.js';
import { serveStatic } from '../../scripts/static-server.js';
import { fakeTelegramScript } from '../../scripts/fake-telegram.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = path.join(ROOT, '.tmp');
const PORT = 8816;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const failures = [];
let checks = 0;
function check(cond, msg) {
  checks += 1;
  if (!cond) {
    failures.push(msg);
    console.log('  ✗ ' + msg);
  }
}
const shot = (name) => path.join(TMP, `shell-extra-${name}.png`);

mkdirSync(TMP, { recursive: true });
const server = await serveStatic(path.join(ROOT, 'webapp'), PORT);

try {
  await withBrowser(async (page) => {
    let n = 0;
    async function boot(route, { tg = true, width = 390, height = 844 } = {}) {
      await page.interceptTelegram(tg ? fakeTelegramScript({ colorScheme: 'light' }) : '');
      await page.colorScheme('light');
      await page.open(`${ORIGIN}/icon.svg`, { width, height, mobile: true });
      await page.eval('localStorage.clear(); true');
      n += 1;
      await page.open(`${ORIGIN}/index.html?r=${n}#${route}`, { width, height, mobile: true });
      await page.waitFor('document.querySelector("#screen > *:not(.boot)")', 10000);
      await page.waitFor("getComputedStyle(document.getElementById('screen')).transform === 'none'", 3000).catch(() => {});
    }
    const ev = (code) => page.eval(`(async () => { ${code} })()`);
    const UI = "const ui = await import('/js/core/ui.js');";
    const openTest = (id, extra = '') => ev(`${UI}
      const b = document.createElement('button'); b.textContent = 'кнопка ${id}'; b.id = 'in-${id}';
      window.__s = window.__s || {};
      window.__closed = window.__closed || [];
      window.__s[${JSON.stringify(id)}] = ui.sheet(() => { const d = document.createElement('div'); d.append(b); return d; },
        { label: 'Лист ${id}', onClose: () => window.__closed.push(${JSON.stringify(id)}) ${extra} });
      return true;`);
    const count = (sel) => page.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
    const backVisible = () => page.eval('window.__tg.backButton.visible');

    console.log('▶ Нижние листы: «Назад», Escape, фон, фокус');
    await boot('/');
    check(!(await backVisible()), 'на главной кнопка «Назад» скрыта');
    // Открываем из кнопки в странице (для возврата фокуса).
    await page.eval(`(() => { const b = document.createElement('button'); b.id = 'opener'; b.textContent = 'открыть';
      document.getElementById('screen').prepend(b); b.focus(); return true; })()`);
    await openTest('A');
    await page.sleep(80);
    check(await backVisible(), 'при открытом листе на корневом экране «Назад» видна');
    check(await page.eval('document.documentElement.classList.contains("sheet-open")'), 'нет класса html.sheet-open');
    // Касание фона сразу после открытия не закрывает лист.
    await page.eval(`(document.querySelector('.sheet-backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true })), true)`);
    check(await count('.sheet-backdrop') === 1, 'касание фона в первые 350 мс закрыло лист');
    await openTest('B');
    await page.sleep(400);
    check(await count('.sheet-backdrop') === 2, 'второй лист не открылся');
    // Escape — только верхний лист, и экран клавишу не видит.
    await page.eval(`(() => { window.__screenKeys = 0; document.addEventListener('keydown', window.__k = () => { window.__screenKeys += 1; }); return true; })()`);
    await page.key('Escape');
    check(await count('.sheet-backdrop') === 1 && await page.eval('window.__closed.join()') === 'B', `Escape закрыл не только верхний лист: ${await page.eval('window.__closed.join()')}`);
    check(await page.eval('window.__screenKeys') === 0, 'Escape при открытом листе дошёл до экрана');
    check(await count('.sheet-closing') === 1, 'закрытый лист сразу исчез (нет .sheet-closing)');
    const closingPe = await page.eval(`getComputedStyle(document.querySelector('.sheet-closing')).pointerEvents`);
    check(closingPe !== 'none', 'уходящий лист не ловит касания');
    await page.sleep(400);
    check(await count('.sheet-closing') === 0, 'уходящий лист не удалился');
    // «Назад» Telegram закрывает оставшийся лист и не уходит с экрана.
    await page.eval('(window.__tg.pressBack(), true)');
    await page.sleep(80);
    check(await count('.sheet-backdrop') === 0, '«Назад» не закрыл лист');
    check(await page.eval('location.hash') === '#/', '«Назад» при листе ушёл с экрана');
    check(!(await backVisible()), 'после листа «Назад» на корневом экране не скрылась');
    check(!(await page.eval('document.documentElement.classList.contains("sheet-open")')), 'html.sheet-open остался');
    check(await page.eval('document.activeElement && document.activeElement.id') === 'opener', `фокус не вернулся: ${await page.eval('document.activeElement && (document.activeElement.id || document.activeElement.tagName)')}`);
    await page.eval('(document.removeEventListener("keydown", window.__k), true)');
    // Касание фона позже — закрывает.
    await openTest('C');
    await page.sleep(400);
    await page.eval(`(document.querySelector('.sheet-backdrop').dispatchEvent(new MouseEvent('click', { bubbles: true })), true)`);
    check(await count('.sheet-backdrop') === 0, 'касание фона после 350 мс не закрыло лист');
    // guardContent: кнопки листа первые 350 мс не нажимаются.
    await page.sleep(300);
    await ev(`${UI} window.__taps = 0;
      const b = document.createElement('button'); b.id = 'guarded'; b.textContent = 'нажми'; b.onclick = () => { window.__taps += 1; };
      ui.sheet(b, { guardContent: true }); return true;`);
    await page.eval('(document.getElementById("guarded").click(), true)');
    await page.sleep(400);
    await page.eval('(document.getElementById("guarded").click(), true)');
    check(await page.eval('window.__taps') === 1, `guardContent: нажатий ${await page.eval('window.__taps')} вместо 1`);
    // Тост при открытом листе: сверху, касания насквозь.
    await ev(`${UI} ui.toast('Проверка тоста'); return true;`);
    await page.sleep(250);
    const t = await page.eval(`(() => { const t = document.querySelector('.toast'), s = document.querySelector('.sheet');
      const a = t.getBoundingClientRect(), b = s.getBoundingClientRect();
      return { pe: getComputedStyle(t).pointerEvents, bottom: a.bottom, sheetTop: b.top, h: a.height,
        status: document.getElementById('app-status').textContent, live: document.getElementById('app').getAttribute('aria-live') }; })()`);
    check(t.pe === 'none', 'тост перехватывает касания');
    check(t.bottom <= t.sheetTop, `тост при открытом листе закрывает лист (${Math.round(t.bottom)} > ${Math.round(t.sheetTop)})`);
    check(t.h < 60, `короткий тост не в одну строку (${Math.round(t.h)} px)`);
    check(t.status === 'Проверка тоста', `#app-status не получил текст тоста: «${t.status}»`);
    check(t.live === null, '#app — «живая область»');
    await page.screenshot(shot('toast-over-sheet'));
    // Переход закрывает все листы.
    await openTest('D');
    await page.eval(`(location.hash = '#/settings', true)`);
    await page.waitFor('document.querySelector("#screen > .settings")', 8000);
    check(await count('.sheet-backdrop') === 0, 'переход не закрыл листы');
    await page.sleep(400);
    check(await count('.sheet-closing, .sheet') === 0, 'после перехода остались листы');
    check(await backVisible(), 'на настройках нет «Назад»');

    console.log('▶ Переходы: двойное касание, прокрутка, своё «Назад»');
    await boot('/');
    await page.eval(`(async () => { const app = await import('/js/app.js'); app.navigate('/learn/intro'); app.navigate('/learn/intro'); return true; })()`);
    await page.waitFor('location.hash === "#/learn/intro" && document.querySelector("#screen > *:not(.boot)")', 8000);
    await page.eval('(window.__tg.pressBack(), true)');
    await page.waitFor('location.hash === "#/"', 5000).catch(() => {});
    check(await page.eval('location.hash') === '#/', `двойной переход: одно «Назад» не вернуло на главную (${await page.eval('location.hash')})`);
    // Прокрутка: ушли со списка уроков в урок и вернулись «Назад».
    await boot('/learn');
    await page.waitFor('document.querySelectorAll("#screen a, #screen button").length > 5', 8000);
    const want = await page.eval('(window.scrollTo(0, 700), window.scrollY)');
    check(want > 300, `список уроков слишком короткий для проверки прокрутки (${want})`);
    await page.eval(`(async () => (await import('/js/app.js')).navigate('/learn/notation'))()`);
    await page.waitFor('location.hash === "#/learn/notation"', 5000);
    await page.sleep(300);
    await page.eval('(window.__tg.pressBack(), true)');
    await page.waitFor('location.hash === "#/learn"', 5000);
    await page.sleep(100);
    const got = await page.eval('window.scrollY');
    check(Math.abs(got - want) < 4, `«Назад» не вернул прокрутку: было ${want}, стало ${got}`);
    // Своё «Назад» экрана: перемешивание на /cube и возврат к выбору.
    await boot('/cube?flow=scramble');
    await page.waitFor('document.querySelector(".scr")', 8000).catch(() => {});
    check(await backVisible(), 'перемешивание: на корне вкладки нет своего «Назад»');
    await page.eval('(window.__tg.pressBack(), true)');
    await page.sleep(300);
    check(await page.eval('location.hash') === '#/cube', 'перемешивание: «Назад» ушёл с экрана');
    check(!(await backVisible()), 'выбор способа: «Назад» не скрылась (обычное действие корня)');

    console.log('▶ Общие стили и виджеты');
    await boot('/play', { width: 320, height: 640 });
    const st = await ev(`
      const w = await import('/js/core/widgets.js');
      const host = document.createElement('div'); document.getElementById('screen').append(host);
      const chip = w.moveChip('y'); chip.classList.add('current'); host.append(chip);
      const acc = getComputedStyle(document.querySelector('.tabbar .tab[aria-current] , #topbar-back') || document.body).color;
      const btn = document.createElement('button'); btn.className = 'btn btn-primary'; host.append(btn);
      const pad = w.movePad({ onMove: () => {} }); host.append(pad); pad.querySelector('button').disabled = true;
      const pr = document.createElement('div'); pr.className = 'progress'; host.append(pr);
      const r = { chipBg: getComputedStyle(chip).backgroundColor, accent: getComputedStyle(btn).backgroundColor,
        padOpacity: Number(getComputedStyle(pad.querySelector('button')).opacity),
        track: getComputedStyle(pr).backgroundColor, bg2: getComputedStyle(document.body).backgroundColor };
      host.remove(); return r;`);
    check(st.chipBg === st.accent, `текущий поворот в ленте не выделен цветом акцента: ${st.chipBg} / ${st.accent}`);
    check(st.padOpacity < 0.6, `недоступная кнопка панели ходов не приглушена (${st.padOpacity})`);
    check(st.track !== st.bg2 && st.track !== 'rgba(0, 0, 0, 0)', `дорожка прогресса сливается с фоном: ${st.track}`);
    const wd = await ev(`
      const w = await import('/js/core/widgets.js');
      const { CubeNet } = await import('/js/render/net.js');
      const ui = await import('/js/core/ui.js');
      const host = document.createElement('div'); host.style.width = '300px'; document.getElementById('screen').append(host);
      let steps = 0;
      const p1 = new w.CubePlayer(host, { moves: ['R', 'U'], showControls: false, onStep: () => { steps += 1; } });
      const ctorSteps = steps;
      const p2 = new w.CubePlayer(host, { moves: ['R', 'U'], showControls: false, chipsInteractive: false, touchAction: 'pan-y' });
      const chips1 = [...p1.strip.children], chips2 = [...p2.strip.children];
      chips1[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
      const r = {
        ctorSteps, tab1: chips1.every((c) => c.getAttribute('tabindex') === '0'),
        tab2: chips2.every((c) => !c.hasAttribute('tabindex')), index1: p1.index,
        touch1: getComputedStyle(p1.cube._root).touchAction, touch2: getComputedStyle(p2.cube._root).touchAction,
      };
      chips2[1].click();
      await new Promise((r) => setTimeout(r, 50));
      r.index2 = p2.index;
      p1.destroy(); p2.destroy();
      const net = new CubeNet(host, { state: 'w'.repeat(9) + '?'.repeat(45) });
      const q = host.querySelector('[data-i="20"] .net-label');
      r.qmark = q.textContent + ':' + getComputedStyle(q).display;
      r.whiteLabel = getComputedStyle(host.querySelector('[data-i="0"] .net-label')).display;
      net.destroy();
      const row = ui.switchRow({ title: 'Вибрация', subtitle: 'Только в Telegram', disabled: true, hint: 'Почему', checked: true, attrs: { 'data-row': 'x' }, inputAttrs: { 'data-setting': 'x' } });
      host.append(row);
      const inp = row.querySelector('input');
      r.sw = { disabled: inp.disabled, cls: row.classList.contains('is-disabled'), row: row.dataset.row, set: inp.dataset.setting,
        hint: row.textContent.includes('Почему'), op: Number(getComputedStyle(row.querySelector('.list-title')).opacity) };
      let picked = null;
      const seg = ui.segmented([{ value: 1, label: 'Один', attrs: { 'data-v': '1' } }, { value: 2, label: 'Два' }], 1, (v) => { picked = v; }, { class: 'x-seg', 'aria-label': 'Проба' });
      host.append(seg);
      const b2 = seg.querySelectorAll('button')[1];
      b2.focus(); b2.click();
      r.seg = { same: seg.querySelectorAll('button')[1] === b2, focus: document.activeElement === b2, picked,
        pressed: [...seg.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')).join(),
        cls: seg.className, attr: seg.querySelector('[data-v]') !== null,
        bg: getComputedStyle(b2).backgroundColor };
      seg.setValue(1);
      r.seg.after = [...seg.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')).join();
      host.remove();
      return r;`);
    check(wd.ctorSteps === 1, `onStep в конструкторе вызван ${wd.ctorSteps} раз (ожидали 1)`);
    check(wd.tab1 && wd.index1 === 2, `фишки ленты: Enter не переходит к ходу или нет tabindex ${JSON.stringify(wd)}`);
    check(wd.tab2 && wd.index2 === 0, `chipsInteractive: false — фишки всё ещё нажимаются или в tabindex ${JSON.stringify(wd)}`);
    check(wd.touch1 === 'none' && wd.touch2 === 'pan-y', `touch-action кубиков: ${wd.touch1}, ${wd.touch2}`);
    check(wd.qmark === '?:flex', `«?» на клетке без цвета не виден без подписей (${wd.qmark})`);
    check(wd.whiteLabel === 'none', 'подписи цветов видны без настройки');
    check(wd.sw.disabled && wd.sw.cls && wd.sw.row === 'x' && wd.sw.set === 'x' && wd.sw.hint && wd.sw.op < 0.7, `switchRow disabled: ${JSON.stringify(wd.sw)}`);
    check(wd.seg.same && wd.seg.focus && wd.seg.picked === 2 && wd.seg.pressed === 'false,true' && wd.seg.after === 'true,false'
      && wd.seg.cls === 'segmented x-seg' && wd.seg.attr, `segmented: ${JSON.stringify(wd.seg)}`);
    check(wd.seg.bg === st.accent, `выбранный сегмент не цвета акцента: ${wd.seg.bg}`);

    // Самый длинный заголовок приложения на 320 px — целиком (до двух строк, без обрезки).
    await boot('/practice/yellowCornersPos', { width: 320, height: 640 });
    await page.waitFor(`document.getElementById('topbar-title').textContent.includes('жёлтых')`, 5000).catch(() => {});
    const ttl = await page.eval(`(() => { const t = document.getElementById('topbar-title');
      return { text: t.textContent, sh: t.scrollHeight, ch: t.clientHeight, fs: parseFloat(getComputedStyle(t).fontSize),
        lines: Math.round(t.clientHeight / parseFloat(getComputedStyle(t).lineHeight)) }; })()`);
    check(ttl.text === 'Тренировка: Расстановка жёлтых углов' && ttl.sh <= ttl.ch + 1 && ttl.fs <= 17 && ttl.lines <= 2,
      `длинный заголовок на 320 px обрезан: ${JSON.stringify(ttl)}`);
    await page.screenshot(shot('title-320'));

    console.log('▶ Обычный браузер: своя кнопка «Назад»');
    await boot('/settings', { tg: false });
    check(await page.eval('document.querySelectorAll("#topbar-back svg").length') === 1, 'у своей кнопки «Назад» нет стрелки');
    await openTest('E');
    await page.sleep(400);
    await page.click('#topbar-back');
    await page.sleep(100);
    check(await count('.sheet-backdrop') === 0 && await page.eval('location.hash') === '#/settings', 'кнопка «Назад» в шапке не закрыла лист');
    await page.click('#topbar-back');
    await page.waitFor('location.hash === "#/"', 5000).catch(() => {});
    check(await page.eval('location.hash') === '#/', 'кнопка «Назад» в шапке после листа не ведёт назад');

    const errs = page.errors.filter((e) => !/favicon/.test(e));
    check(errs.length === 0, `ошибки в странице: ${errs.join(' | ').slice(0, 400)}`);
  });
} finally {
  server.close();
}

if (failures.length) {
  console.log(`\n✗ Оболочка: ${failures.length} из ${checks} проверок не прошли`);
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log(`\n✓ Оболочка: ${checks} проверок пройдены`);
