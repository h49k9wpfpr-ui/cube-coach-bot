// «Мой кубик» (/cube): как показать приложению свой кубик — камерой, фото, вручную или
// «кубик собран — перемешать по формуле» (без сканирования и без ошибок ввода).
// Если сборка с помощником начата — «Начатая сборка» (кубик таким, каким он должен быть сейчас),
// иначе, если есть сохранённый кубик, — «Последний кубик» с мини-развёрткой.

import { h, icon, toast } from '../core/ui.js';
import { haptic, confirmDialog, setClosingConfirmation } from '../core/telegram.js';
import { get, set, remove, loadCube } from '../core/storage.js';
import { CubePlayer } from '../core/widgets.js';
import { CubeNet } from '../render/net.js';
import { validateState } from '../cube/validate.js';
import { SOLVED, randomScramble, applyMoves, invertMove, isSolved, parseMoves } from '../cube/model.js';
import { isCameraSupported } from '../scan/camera.js';
import { NOTATION } from '../content/lessons.js';
import {
  ensureStyles, createSheets, finishCube, openHoldSheet, holdDiagram, colorChip, whenText, oncePer,
  isDraftState, unknownIndices, pluralRu, isColor, loadScanDraft, unfinishedSolve,
} from './_input-common.js';

const SCRAMBLE_LENGTH = 20;
// Перемешивание по формуле переживает «Назад», закрытие и перезагрузку: формула и сколько ходов
// уже сделано (кубик в руках уже наполовину перемешан — новая формула ему не подходит).
const SCRAMBLE_KEY = 'scrambleFlow';
const SCRAMBLE_TTL = 7 * 24 * 60 * 60 * 1000;

/**
 * Формула из ссылки бота (кнопка под /scramble: #/cube?flow=scramble&s=R+U'+F2…): 1–40 ходов
 * граней с ' или 2 через пробел. Иначе null — тогда новая случайная формула.
 */
function formulaFromLink(s) {
  if (typeof s !== 'string') return null;
  const moves = s.trim().split(/\s+/).filter(Boolean);
  if (moves.length < 1 || moves.length > 40) return null;
  return moves.every((m) => /^[URFDLB]['2]?$/.test(m)) ? moves : null;
}

/** Сохранённое перемешивание { moves, index, at } или null (нет, испорчено, устарело, уже введён другой кубик). */
function loadScramble() {
  const r = get(SCRAMBLE_KEY, null);
  if (!r || typeof r !== 'object' || !Array.isArray(r.moves) || !r.moves.length || r.moves.length > 40) return null;
  if (!Number.isInteger(r.index) || r.index < 1 || r.index > r.moves.length || !Number.isFinite(r.at)) return null;
  if (Date.now() - r.at > SCRAMBLE_TTL) return null;
  let moves;
  try {
    moves = parseMoves(r.moves);
  } catch {
    return null;
  }
  if (moves.length !== r.moves.length || moves.some((m) => /^[xyz]/.test(m))) return null;
  const cube = loadCube();
  if (cube && Number.isFinite(cube.at) && cube.at > r.at) return null; // после него уже показали другой кубик
  return { moves, index: r.index, at: r.at };
}

const CSS = `
.hub{display:flex;flex-direction:column;gap:14px;padding-top:6px}
.hub-lead{margin:0 2px;color:var(--hint);font-size:16px;line-height:1.4}
.hub-opts{display:flex;flex-direction:column;gap:10px}
.hub-opt{display:flex;align-items:center;gap:14px;width:100%;min-height:76px;padding:14px;border:0;border-radius:var(--radius);
  background:var(--section);color:var(--text);box-shadow:var(--shadow);text-align:left;touch-action:manipulation;
  transition:transform var(--dur)}
.hub-opt:active{transform:scale(.98)}
.hub-opt.main{background:var(--accent);color:var(--accent-text)}
.hub-ico{flex:0 0 48px;height:48px;border-radius:14px;display:grid;place-items:center;background:var(--accent-soft);color:var(--accent)}
.hub-ico svg{width:26px;height:26px}
.hub-opt.main .hub-ico{background:color-mix(in srgb,var(--accent-text) 20%,transparent);color:var(--accent-text)}
.hub-txt{flex:1;min-width:0}
.hub-title{display:block;font-weight:700;font-size:17px;line-height:1.25}
.hub-sub{display:block;margin-top:2px;font-size:14px;line-height:1.35;color:var(--hint)}
.hub-opt.main .hub-sub{color:color-mix(in srgb,var(--accent-text) 82%,transparent)}
.hub-chev{flex:0 0 auto;color:var(--hint);opacity:.7}
.hub-opt.main .hub-chev{color:var(--accent-text)}
.hub-last{display:flex;flex-direction:column;gap:10px;padding:12px 14px}
.hub-last-row{display:flex;gap:14px;align-items:center}
.hub-last-net{flex:0 0 104px;width:104px;--net-face-gap:2px;--net-gap:1.5px;--net-face-radius:4px;--net-radius:2px}
.hub-last-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;align-items:flex-start}
.hub-last .btn{min-height:44px}
.hub-resume .btn-ghost{margin-top:-4px}
@media (max-width:360px){.hub-last-net{flex-basis:88px;width:88px}}
.hub-help{display:flex;flex-direction:column;gap:8px}
.hub-note{display:flex;gap:8px;align-items:flex-start;margin:2px 4px 0;font-size:13px;color:var(--hint);line-height:1.4}
.hub-note svg{flex:0 0 auto;width:16px;height:16px;margin-top:2px}

.scr{display:flex;flex-direction:column;gap:12px;padding-top:6px}
.scr-hold{display:flex;gap:12px;align-items:center;padding:12px 14px}
.scr-hold .ic-hold-pic{flex:0 0 64px;width:64px}
.scr-hold-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;font-size:15px;line-height:1.35}
.scr-hold-txt .ic-hold-row{font-size:15px}
.scr-top{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px}
.scr-top .btn[hidden]{display:inline-flex!important;visibility:hidden}
.scr-count{font-weight:700;font-variant-numeric:tabular-nums}
.scr-cube .cube-stage{max-width:min(240px,calc(var(--tg-viewport-stable-height,100vh) - 470px));min-width:min(170px,max(120px,calc(var(--tg-viewport-stable-height,100vh) - 430px)))}
.scr-move{display:flex;align-items:center;gap:14px;padding:12px 16px;min-height:92px}
.scr-move .big-move{flex:0 0 auto;min-width:76px;text-align:center;color:var(--accent)}
.scr-move-txt{flex:1;min-width:0}
.scr-move-title{font-weight:700;font-size:16px}
.scr-move-desc{margin:2px 0 0;font-size:15px;color:var(--hint);line-height:1.35}
.scr-undo-note{margin:6px 0 0;font-size:14px;line-height:1.35;color:var(--text);font-weight:600}
.scr-strip{display:flex;flex-wrap:wrap;gap:5px;justify-content:center}
.scr-strip .move{min-width:34px;height:30px;font-size:14px;padding:0 6px;border-radius:8px}
/* «Назад / Готово ✓» — всегда внизу экрана (нижняя панель на это время спрятана). */
.scr-actions{display:grid;grid-template-columns:auto 1fr;gap:10px;position:sticky;bottom:0;z-index:5;
  margin:0 calc(-1 * var(--pad));padding:10px var(--pad) calc(10px + var(--safe-bottom));
  background:color-mix(in srgb,var(--bg2) 92%,transparent);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);
  border-top:0.5px solid var(--separator)}
@media (min-width:600px){.scr-actions{margin-left:-24px;margin-right:-24px;padding-left:24px;padding-right:24px}}
@media (max-height:640px){.scr{gap:8px}.scr-hold{padding:8px 12px}.scr-hold .ic-hold-pic{flex-basis:48px;width:48px}
  .scr-hold-txt{gap:3px}.scr-move{min-height:76px;padding:10px 14px}.scr-done{min-height:76px}}
.scr-actions .btn-lg{font-size:18px}
.scr-done{display:flex;align-items:center;gap:12px;padding:14px 16px;min-height:92px}
.scr-done-emoji{font-size:36px;line-height:1}
.scr-links{display:flex;flex-wrap:wrap;justify-content:center;gap:4px}
`;

/** Сборку этого кубика уже закончили с помощником (ключ экрана сборки 'solveSession'). */
function alreadySolvedWithHelper(state) {
  const s = get('solveSession', null);
  return Boolean(s && typeof s === 'object' && s.state === state && s.finished === true);
}

/** Черновик ручного ввода, который начали, но не довели до проверки: сколько закрашено. */
function manualDraftProgress() {
  const d = get('cubeDraft', null);
  if (!d || typeof d !== 'object' || d.done || !isDraftState(d.state)) return 0;
  const painted = [...d.state].filter((c, i) => i % 9 !== 4 && isColor(c)).length;
  return painted > 0 ? 54 - unknownIndices(d.state).length : 0;
}

/** Описание хода словами (из NOTATION). */
function moveWords(move) {
  return NOTATION.find((n) => n.move === move) || { move, title: 'Ход', text: '' };
}

export default {
  title: 'Мой кубик',

  async mount(el, ctx) {
    ensureStyles('hub', CSS);
    const sheets = createSheets();
    let net = null;
    let player = null;
    const root = h('div', { class: 'ic-screen' });
    el.replaceChildren(root);

    function teardown() {
      if (net) { net.destroy(); net = null; }
      if (player) { player.destroy(); player = null; }
      sheets.closeAll();
    }

    function helpAction() {
      ctx.setActions([h('button', {
        class: 'icon-btn', type: 'button', 'aria-label': 'Как держать кубик', title: 'Как держать кубик',
        onclick: () => { haptic.light(); openHoldSheet(sheets); },
      }, icon('info'))]);
    }

    // ───────────── Выбор способа ─────────────
    function showHub() {
      teardown();
      showTabbar(true);
      setClosingConfirmation(false);
      ctx.setBackHandler(null); // корень вкладки — без «Назад»
      ctx.setTitle('Мой кубик');
      helpAction();
      // Двойной тап по варианту не должен открыть экран дважды.
      const leave = oncePer((path, opts) => ctx.navigate(path, opts), 1500);
      const option = ({ id, iconName, title, sub, main = false, onclick }) => h('button', {
        class: `hub-opt${main ? ' main' : ''}`, type: 'button', 'data-opt': id,
        onclick: () => { haptic.light(); onclick(); },
      },
      h('span', { class: 'hub-ico', 'aria-hidden': 'true' }, icon(iconName)),
      h('span', { class: 'hub-txt' }, h('span', { class: 'hub-title' }, title), h('span', { class: 'hub-sub' }, sub)),
      h('span', { class: 'hub-chev', 'aria-hidden': 'true' }, icon('next', 20)));

      const saved = loadCube();
      const savedOk = Boolean(saved && typeof saved.state === 'string' && validateState(saved.state).ok
        && !isSolved(saved.state) && !alreadySolvedWithHelper(saved.state));
      const solving = unfinishedSolve();
      // Начатая сборка — того же кубика, или после неё другой кубик ещё не показывали.
      const savedNewer = Boolean(saved && typeof saved.state === 'string' && saved.state !== (solving && solving.state)
        && Number.isFinite(saved.at) && solving && saved.at > solving.updatedAt);
      const resume = solving && !savedNewer ? solving : null;
      let topCard = null;
      if (resume) topCard = resumeCard(resume);
      else if (savedOk) topCard = lastCubeCard(saved);

      const scan = loadScanDraft(ctx.session);
      const shot = scan ? scan.samples.filter(Boolean).length : 0;
      const painted = manualDraftProgress();
      const scr = loadScramble();
      // Камеры здесь нет (или она не включилась) — первым предлагаем фото: его можно и снять.
      const camOk = isCameraSupported() && window.isSecureContext !== false;
      const camTrouble = !camOk || Boolean(ctx.session.cameraTrouble);
      const camSub = shot > 0 && shot < 6 ? `Продолжить: ${shot} из 6 ${pluralRu(shot, 'грань снята', 'грани сняты', 'граней снято')}.`
        : 'Покажите 6 граней по очереди — это около минуты.';
      const camOpt = camOk ? option({
        id: 'scan', iconName: 'camera', main: !camTrouble, title: 'Сканировать камерой',
        sub: camTrouble ? 'Камера не включилась — попробуйте ещё раз или загрузите фото.' : camSub,
        onclick: () => leave('/cube/scan'),
      }) : null;
      const photoOpt = option({
        id: 'photo', iconName: 'image', main: camTrouble, title: 'Загрузить фото',
        sub: camTrouble
          ? (shot > 0 && shot < 6 ? `Продолжить: ${shot} из 6 ${pluralRu(shot, 'грань снята', 'грани сняты', 'граней снято')}.`
            : 'Сфотографируйте 6 граней или выберите снимки из галереи.')
          : 'Шесть снимков граней из галереи.',
        onclick: () => leave('/cube/scan', { query: { mode: 'photo' } }),
      });

      root.replaceChildren(h('div', { class: 'hub' },
        h('p', { class: 'hub-lead' }, 'Покажите мне свой кубик — и соберём его вместе, шаг за шагом.'),
        topCard,
        h('div', { class: 'hub-opts' },
          ...(camTrouble ? [photoOpt, camOpt] : [camOpt, photoOpt]),
          option({
            id: 'manual', iconName: 'edit', title: 'Ввести вручную',
            sub: painted ? `Продолжить: закрашено ${painted} из 54.`
              : resume && resume.moved && resume.now ? 'Откроется кубик таким, каким он должен быть сейчас.'
                : 'Закрасьте клетки сами, как на вашем кубике.',
            onclick: () => leave('/cube/manual'),
          }),
          option({
            id: 'scramble', iconName: 'shuffle', title: 'Кубик собран — перемешать по формуле',
            sub: scr
              ? (scr.index >= scr.moves.length ? 'Все ходы сделаны — осталось нажать «Перемешал!».'
                : `Продолжить: сделано ${scr.index} из ${scr.moves.length} ходов.`)
              : 'Повторите 20 ходов, и ошибок ввода не будет.',
            onclick: () => showScramble({ resume: true }),
          })),
        h('div', { class: 'list hub-help' },
          h('button', {
            class: 'list-item', type: 'button', 'data-act': 'hold',
            onclick: () => { haptic.light(); openHoldSheet(sheets); },
          },
          h('span', { class: 'list-icon', 'aria-hidden': 'true' }, icon('hand')),
          h('span', { class: 'list-text' },
            h('span', { class: 'list-title' }, 'Как держать кубик'),
            h('div', { class: 'list-sub' }, 'Какая грань к себе, какая сверху')),
          h('span', { class: 'list-end' }, icon('next', 18)))),
        h('p', { class: 'hub-note' }, icon('eye', 16),
          'Всё считается на телефоне: снимки и кубик никуда не отправляются.')));
    }

    /** «Последний кубик»: сохранённый, ещё не собранный с помощником. */
    function lastCubeCard(saved) {
      const netBox = h('div', { class: 'hub-last-net', 'aria-hidden': 'true' });
      const when = Number.isFinite(saved.at) ? whenText(saved.at) : '';
      const card = h('section', { class: 'card hub-last', 'aria-label': 'Последний кубик' },
        h('div', { class: 'hub-last-row' },
          netBox,
          h('div', { class: 'hub-last-txt' },
            h('span', { class: 'h3' }, 'Последний кубик'),
            h('span', { class: 'small muted' }, when ? `Сохранён ${when}.` : 'Сохранён раньше.'))),
        h('button', {
          class: 'btn btn-secondary btn-block', type: 'button', 'data-act': 'continue',
          onclick: () => { haptic.light(); finishCube(ctx, sheets, saved.state, 'saved', { onScramble: () => showScramble() }); },
        }, icon('play', 18), 'Собрать этот кубик'));
      net = new CubeNet(netBox, { state: saved.state, labels: false });
      return card;
    }

    /**
     * «Начатая сборка»: кубик таким, каким он должен быть сейчас (а не каким его ввели), и
     * «Продолжить сборку» — с того же хода. Собрать по-другому можно только с этого положения
     * и после вопроса: начатая сборка заменится новой.
     */
    function resumeCard(sv) {
      const netBox = h('div', { class: 'hub-last-net', 'aria-hidden': 'true' });
      const modeText = sv.mode === 'fast' ? 'Быстрая сборка' : 'Сборка с обучением';
      const where = Number.isFinite(sv.index) && sv.total ? `ход ${Math.min(sv.index + 1, sv.total)} из ${sv.total}` : 'начатая сборка ждёт вас';
      const card = h('section', { class: 'card hub-last hub-resume', 'aria-label': 'Начатая сборка' },
        h('div', { class: 'hub-last-row' },
          netBox,
          h('div', { class: 'hub-last-txt' },
            h('span', { class: 'h3' }, 'Начатая сборка'),
            h('span', { class: 'small muted', 'data-role': 'resume-where' }, `${modeText} · ${where}.`),
            sv.moved && sv.now ? h('span', { class: 'small muted' }, 'Так кубик должен выглядеть сейчас.') : null)),
        h('button', {
          class: 'btn btn-primary btn-block', type: 'button', 'data-act': 'resume',
          'aria-label': `Продолжить сборку: ${modeText.toLowerCase()}, ${where}`,
          onclick: () => { haptic.light(); ctx.navigate('/solve', { query: { resume: '1', mode: sv.mode } }); },
        }, icon('play', 18), 'Продолжить сборку'),
        // Где кубик сейчас, неизвестно — собрать «по-другому» не с чего: только продолжить.
        sv.now ? h('button', {
          class: 'btn btn-ghost btn-block', type: 'button', 'data-act': 'restart-solve',
          onclick: () => restartSolve(sv),
        }, icon('refresh', 18), 'Собрать по-другому') : null);
      net = new CubeNet(netBox, { state: sv.now || sv.state, labels: false });
      return card;
    }

    let asking = false;
    async function restartSolve(sv) {
      if (asking) return;
      haptic.light();
      if (sv.moved) {
        asking = true;
        let ok = false;
        try {
          ok = await confirmDialog('Начать сборку заново с того места, где кубик сейчас? Начатая сборка будет заменена новой.');
        } finally {
          asking = false;
        }
        if (!ok || !ctx.isActive()) return;
      }
      finishCube(ctx, sheets, sv.now, 'saved', { onScramble: () => showScramble() });
    }

    /** Нижняя панель вкладок мешает перемешиванию (кнопки на маленьком экране) — прячем на это время. */
    function showTabbar(on) {
      const bar = document.getElementById('tabbar');
      if (bar && bar.childElementCount) bar.hidden = !on;
      el.classList.toggle('no-tabbar', !on);
    }

    // ───────────── Перемешать по формуле ─────────────
    // resume — продолжить сохранённое перемешивание (с «Мой кубик»); preset — формула из чата
    // бота (та же, что в сообщении); иначе — новая формула.
    function showScramble({ resume = false, preset = null } = {}) {
      teardown();
      showTabbar(false);
      ctx.setTitle('Перемешиваем');
      const close = () => {
        haptic.light();
        const n = player ? player.index : 0;
        if (n > 0 && n < moves.length) toast(`Перемешивание сохранено: сделано ${n} из ${moves.length}. Продолжить можно здесь же.`);
        showHub();
      };
      ctx.setActions([h('button', {
        class: 'icon-btn', type: 'button', 'aria-label': 'Закрыть перемешивание', title: 'Закрыть',
        onclick: close,
      }, icon('close'))]);
      // Кнопка «Назад» Telegram (и своя в браузере) возвращает к выбору способа, а не закрывает приложение.
      ctx.setBackHandler(close);
      const saved = resume || preset ? loadScramble() : null;
      // По той же ссылке из чата вернулись посреди перемешивания — продолжаем с того же хода.
      const kept = saved && (!preset || saved.moves.join(' ') === preset.join(' ')) ? saved : null;
      let moves = kept ? kept.moves : (preset ? preset.slice() : randomScramble(SCRAMBLE_LENGTH));
      let fromChat = Boolean(preset); // формулу уже видели в чате — может быть, уже перемешали
      // Второе касание двойного тапа по карточке «Перемешать» не должно нажать кнопку на новом экране.
      const openedAt = performance.now();
      const settled = () => performance.now() - openedAt > 400;

      const countEl = h('span', { class: 'scr-count', 'aria-live': 'polite' });
      const bar = h('i', { style: { width: '0%' } });
      const cubeBox = h('div', { class: 'scr-cube' });
      const moveCard = h('div', { class: 'card scr-move', 'aria-live': 'polite' });
      const strip = h('div', { class: 'scr-strip', 'aria-label': 'Вся формула' });
      const btnBack = h('button', {
        class: 'btn btn-secondary btn-lg', type: 'button', 'aria-label': 'Назад: отменить последний ход',
        onclick: () => onBack(),
      }, icon('undo'), 'Назад');
      const btnDone = h('button', {
        class: 'btn btn-primary btn-lg', type: 'button', 'data-act': 'did',
        onclick: () => onDone(),
      });
      // Кубик уже перемешан по формуле из чата — не нужно 20 раз нажимать «Готово ✓».
      const btnMixed = h('button', {
        class: 'btn btn-secondary btn-block', type: 'button', 'data-act': 'already-scrambled',
        'aria-label': 'Кубик уже перемешан по этой формуле: перейти к сборке',
        onclick: () => alreadyMixed(),
      }, icon('check', 18), 'Кубик уже перемешан');
      // Новая формула начинается с собранного кубика: после первого хода — только с вопросом.
      const btnNew = h('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', 'data-act': 'new-scramble',
        onclick: () => newFormula(),
      }, icon('refresh', 18), 'Другая формула');

      const s = { front: 'g', top: 'w', right: 'r' };
      root.replaceChildren(h('div', { class: 'scr' },
        h('section', { class: 'card scr-hold', 'aria-label': 'Как держать кубик' },
          h('div', { class: 'ic-hold-pic' }, holdDiagram({ ...s, solved: !kept, highlight: true })),
          h('div', { class: 'scr-hold-txt' },
            h('span', { class: 'h3' }, kept ? 'Продолжаем перемешивать' : 'Возьмите собранный кубик'),
            h('div', { class: 'ic-hold-row' }, h('span', {}, 'Сверху —'), colorChip('w', 'белый центр')),
            h('div', { class: 'ic-hold-row' }, h('span', {}, 'К себе —'), colorChip('g', 'зелёный')))),
        h('div', { class: 'stack-sm' },
          h('div', { class: 'scr-top' }, countEl, btnNew),
          h('div', { class: 'progress', 'aria-hidden': 'true' }, bar),
          btnMixed),
        cubeBox,
        moveCard,
        h('div', { class: 'scr-actions' }, btnBack, btnDone),
        strip));

      // Сколько ходов сделано — в хранилище: «Назад», закрытие и перезагрузка его не теряют.
      const remember = (i) => {
        if (i > 0) set(SCRAMBLE_KEY, { moves: moves.slice(), index: i, at: Date.now() });
        else remove(SCRAMBLE_KEY);
        // Кубик в руках уже не собран: закрыть приложение — только с подтверждением.
        setClosingConfirmation(i > 0);
      };

      let undoNote = null; // «Если уже сделали R — верните его ходом R'» после «Назад»
      const update = (i) => {
        const total = moves.length;
        const finished = i >= total;
        countEl.textContent = finished ? `Все ${total} ходов сделаны` : `Ход ${i + 1} из ${total}`;
        bar.style.width = `${Math.round((i / total) * 100)}%`;
        btnBack.disabled = i === 0;
        btnNew.replaceChildren(icon('refresh', 18), i > 0 ? 'Начать заново' : 'Другая формула');
        btnNew.setAttribute('aria-label', i > 0 ? 'Начать перемешивание заново с собранного кубика' : 'Другая формула');
        btnMixed.hidden = !fromChat || i > 0;
        if (finished) {
          moveCard.className = 'card scr-done';
          moveCard.removeAttribute('aria-label');
          moveCard.replaceChildren(h('span', { class: 'scr-done-emoji', 'aria-hidden': 'true' }, '🎉'),
            h('div', { class: 'scr-move-txt' },
              h('div', { class: 'scr-move-title' }, 'Готово! Кубик перемешан.'),
              h('p', { class: 'scr-move-desc' }, 'Сравните его с картинкой. Если всё похоже — нажмите «Перемешал!».')));
          btnDone.replaceChildren(icon('check'), 'Перемешал!');
          btnDone.setAttribute('aria-label', 'Перемешал: перейти к сборке');
        } else {
          const m = moves[i];
          const w = moveWords(m);
          moveCard.className = 'card scr-move';
          const note = undoNote && undoNote.move === m && undoNote.index === i
            ? `Уже сделали ${m} на кубике? Верните его ходом ${invertMove(m)}.` : '';
          moveCard.replaceChildren(h('span', { class: 'big-move', 'aria-hidden': 'true' }, m),
            h('div', { class: 'scr-move-txt' },
              h('div', { class: 'scr-move-title' }, w.title),
              h('p', { class: 'scr-move-desc' }, w.text),
              note ? h('p', { class: 'scr-undo-note' }, note) : null));
          moveCard.setAttribute('aria-label', `Ход ${m}: ${w.title}. ${w.text}${note ? ` ${note}` : ''}`);
          btnDone.replaceChildren('Готово ✓');
          btnDone.setAttribute('aria-label', `Готово: ход ${m} сделан`);
        }
        strip.replaceChildren(...moves.map((mv, k) => h('span', {
          class: `move${k < i ? ' done' : ''}${k === i ? ' current' : ''}`, 'aria-hidden': 'true',
        }, mv)));
      };

      player = new CubePlayer(cubeBox, {
        start: SOLVED, moves, size: 'sm', showStrip: false, showControls: false, interactive: false,
        onStep: (i) => update(i),
      });
      if (kept) player.goTo(kept.index); // заголовок карточки: «Продолжаем перемешивать»
      update(player.index);
      remember(player.index);

      async function newFormula() {
        if (!player || player.busy || !settled() || asking) return;
        haptic.light();
        if (player.index > 0) {
          asking = true;
          let ok = false;
          try {
            ok = await confirmDialog('Начать перемешивание заново? Для новой формулы кубик должен быть снова собран.');
          } finally {
            asking = false;
          }
          if (!ok || !player || !ctx.isActive()) return;
        }
        moves = randomScramble(SCRAMBLE_LENGTH);
        fromChat = false;
        undoNote = null;
        player.load({ start: SOLVED, moves });
        update(player.index);
        remember(0);
      }

      async function onBack() {
        if (!player || player.busy || player.index === 0) return;
        haptic.light();
        // Подсказка, как вернуть ход на настоящем кубике, — прямо в карточке хода (не всплывающая:
        // та закрывала бы кнопки внизу).
        undoNote = { move: moves[player.index - 1], index: player.index - 1 };
        if (!(await player.prev())) undoNote = null;
        if (player) remember(player.index);
      }

      /** Перемешали по формуле из чата ещё до тренажёра: сразу к сборке. */
      function alreadyMixed() {
        if (!player || player.busy || !settled() || player.index > 0) return;
        haptic.light();
        remove(SCRAMBLE_KEY);
        setClosingConfirmation(false);
        finishCube(ctx, sheets, applyMoves(SOLVED, moves), 'scramble');
      }

      async function onDone() {
        if (!player || player.busy || !settled()) return;
        if (player.done) {
          const state = applyMoves(SOLVED, moves);
          // Кубик сохранён как «последний» (finishCube) — перемешивание больше не нужно.
          remove(SCRAMBLE_KEY);
          setClosingConfirmation(false);
          finishCube(ctx, sheets, state, 'scramble');
          return;
        }
        haptic.light();
        undoNote = null;
        await player.next();
        if (!player) return;
        remember(player.index);
        if (player.done) haptic.success();
      }
    }

    if (ctx.query.flow === 'scramble') {
      // Пришли «перемешать по формуле» с другого экрана или из чата бота (s — формула из
      // сообщения /scramble): адрес без ?flow, чтобы перезагрузка вела к выбору (заодно уходят
      // параметры запуска Telegram tgWebApp…, которые он дописывает после #).
      const preset = formulaFromLink(ctx.query.s);
      try { history.replaceState(null, '', '#/cube'); } catch { /* ignore */ }
      showScramble({ preset });
    } else {
      showHub();
    }
    // Пока грузится следующий экран, старая разметка неактивна — это делает оболочка (inert).
    return () => {
      teardown();
      setClosingConfirmation(false);
    };
  },
};
