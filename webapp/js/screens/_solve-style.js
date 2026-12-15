// Стили экрана «Сборка» (/solve). Вставляются один раз: <style id="scr-solve">.
// Цвета — только переменные темы, чтобы светлая и тёмная тема Telegram работали.

const CSS = `
.slv { display: flex; flex-direction: column; gap: 12px; }
.slv-top { display: flex; flex-direction: column; gap: 2px; }

/* Шкала этапов */
.slv-stepper {
  position: relative; display: flex; align-items: center; width: 100%; min-height: 44px;
  margin: 0; padding: 0; border: 0; background: transparent; border-radius: var(--radius-sm);
  touch-action: manipulation;
}
.slv-stepper:active { background: var(--accent-soft); }
.slv-track, .slv-fill {
  position: absolute; left: 6.25%; top: 50%; height: 2px; margin-top: -1px; border-radius: 2px;
}
.slv-track { right: 6.25%; background: var(--separator); }
.slv-fill { background: var(--accent); transition: width 300ms ease; }
.slv-cell { position: relative; z-index: 1; flex: 1 1 0; min-width: 0; display: grid; place-items: center; height: 44px; }
.slv-dot {
  width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center;
  font-size: 12px; font-weight: 800; line-height: 1;
  background: var(--section); color: var(--hint);
  box-shadow: inset 0 0 0 1.5px var(--separator), 0 0 0 3px var(--bg2);
}
.slv-dot svg { width: 14px; height: 14px; stroke-width: 3; }
.slv-cell.done .slv-dot { background: var(--accent); color: var(--accent-text); box-shadow: 0 0 0 3px var(--bg2); }
.slv-cell.current .slv-dot {
  width: 30px; height: 30px; font-size: 14px; background: var(--section); color: var(--accent);
  box-shadow: inset 0 0 0 2.5px var(--accent), 0 0 0 3px var(--bg2);
}
.slv-line { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; min-height: 20px; font-size: 13px; color: var(--hint); }
.slv-line b { color: var(--text); font-weight: 700; }
.slv-line .slv-count { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
.slv-line .slv-stage-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.slv-progress { margin-top: 6px; background: color-mix(in srgb, var(--text) 10%, transparent); }

/* Памятка в нижней панели (до первого «Готово»): над ходом, не отнимает места у кубика */
.slv-note {
  display: flex; align-items: center; gap: 8px; min-height: 44px; margin: 0 0 10px; padding: 0 0 0 12px;
  border-radius: 14px; background: var(--accent-soft); color: var(--text); font-size: 14px; line-height: 1.3;
}
.slv-note .slv-note-ico { flex: 0 0 auto; font-size: 18px; line-height: 1; }
.slv-note .slv-note-text { flex: 1; min-width: 0; padding: 5px 0; }
.slv-note .slv-note-close { flex: 0 0 44px; color: var(--hint); }

/* Карточка шага */
.slv-step { display: flex; flex-direction: column; gap: 10px; }
.slv-step-title {
  font-size: 13px; font-weight: 700; letter-spacing: 0.03em; text-transform: uppercase; color: var(--hint); margin: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* min-height цели ставит экран: по самой длинной цели плана, чтобы карточка не прыгала */
.slv-goal { font-size: 19px; font-weight: 750; line-height: 1.3; margin: 0; letter-spacing: -0.01em; }
.slv-goal-note { margin: 4px 0 0; font-size: 15px; line-height: 1.35; }

/* Как держать кубик: одна строка — значок, «Сверху ●», «К себе ●» */
.slv-hold {
  display: grid; grid-template-columns: 28px minmax(0, 1fr) minmax(0, 1fr); align-items: center; gap: 0 10px;
  padding: 8px 12px; border-radius: var(--radius-sm);
  background: var(--bg2);
}
.slv-hold-ico {
  width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center;
  background: var(--section); color: var(--hint);
}
.slv-hold-ico svg { width: 18px; height: 18px; }
.slv-hold-item { min-width: 0; display: flex; flex-direction: column; }
.slv-hold-item small { font-size: 12px; line-height: 16px; color: var(--hint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.slv-hold-item span { display: inline-flex; align-items: center; gap: 6px; font-weight: 700; font-size: 16px; line-height: 22px; white-space: nowrap; }
.slv-hold.turn { background: color-mix(in srgb, var(--warning) 22%, var(--section)); }
.slv-hold.turn .slv-hold-ico { color: var(--text); box-shadow: inset 0 0 0 2px var(--warning); }
.slv-hold.turn .slv-hold-item small { color: var(--text); font-weight: 600; }
.slv-hold.flash { animation: slv-flash 1.4s ease-out; }
@keyframes slv-flash {
  0%, 35% { box-shadow: 0 0 0 3px var(--warning); }
  100% { box-shadow: 0 0 0 0 transparent; }
}

/* Кубик */
.slv-cube { position: relative; }
.slv-cube .player { gap: 6px; }
/* размер кубика подбирает экран (целиком над нижней панелью); это — до первого замера */
.slv-cube .cube-stage { max-width: min(300px, 34vh); }
.slv-cube .player-strip { min-height: 48px; padding-left: 4px; padding-right: 4px; }
.slv-cube .player-strip .move.slv-part-start { margin-left: 10px; }
.slv.slv-hide-moves .slv-cube .player-strip { visibility: hidden; }
.slv.slv-nostrip .slv-cube .player-strip { display: none; }

/* Кнопки под кубиком */
.slv-tools { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.slv-tools.single { grid-template-columns: 1fr; }
.slv-tools .btn { padding: 0 10px; font-size: 15px; line-height: 1.2; text-align: center; white-space: normal; }
.slv-tools .btn[aria-pressed="true"], .slv-tools .btn[aria-expanded="true"] { background: var(--accent); color: var(--accent-text); }

.slv-explain { display: flex; flex-direction: column; gap: 10px; }
.slv-explain .slv-explain-from { margin: 0; font-size: 15px; color: var(--hint); }
.slv-explain .prose { font-size: 15px; }
.slv-alg { padding: 12px; border-radius: var(--radius-sm); background: var(--bg2); display: flex; flex-direction: column; gap: 6px; }
.slv-alg .alg-text { overflow-wrap: anywhere; }
.slv-alg .small { margin: 0; }
.slv-open .slv-alg { padding: 0; background: transparent; }
.slv-link { align-self: flex-start; min-height: 44px; padding: 0 4px; }

/* Попробую сам */
.slv-hints { display: flex; flex-direction: column; gap: 10px; }
.slv-rung {
  display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; padding: 10px 12px;
  border: 0; border-radius: var(--radius-sm); background: var(--accent-soft); color: var(--accent);
  font-weight: 650; text-align: left; touch-action: manipulation;
}
.slv-rung[disabled] { background: var(--bg2); color: var(--hint); }
.slv-rung .slv-rung-n {
  flex: 0 0 26px; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
  background: var(--section); font-size: 13px; font-weight: 800;
}
.slv-open { padding: 10px 12px; border-radius: var(--radius-sm); background: var(--bg2); font-size: 15px; }
.slv-open .slv-open-title { font-size: 13px; font-weight: 700; color: var(--hint); margin-bottom: 2px; }

.slv-trouble { align-self: center; min-height: 44px; }

/* Нижняя панель: текущий ход и главная кнопка */
.slv-deck {
  position: sticky; bottom: 0; z-index: 15;
  margin: 4px calc(-1 * var(--pad)) calc(-1 * (var(--safe-bottom) + 24px));
  padding: 12px var(--pad) calc(12px + var(--safe-bottom));
  background: var(--section);
  border-radius: 20px 20px 0 0;
  box-shadow: 0 -1px 0 var(--separator), 0 -8px 24px color-mix(in srgb, var(--text) 8%, transparent);
}
@media (min-width: 600px) {
  .slv-deck { margin-left: -24px; margin-right: -24px; padding-left: 24px; padding-right: 24px; }
}
.slv-now { display: flex; align-items: center; gap: 12px; min-height: 80px; }
.slv-big {
  flex: 0 0 auto; min-width: 84px; height: 72px; padding: 0 10px; display: grid; place-items: center;
  border-radius: 18px; background: var(--accent-soft); color: var(--accent);
}
.slv-big.rot { background: color-mix(in srgb, var(--warning) 22%, var(--section)); color: var(--text); font-style: italic; }
.slv-big.try { color: var(--accent); }
.slv-big svg { width: 36px; height: 36px; }
.slv-now-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.slv-part { font-size: 13px; font-weight: 700; color: var(--accent); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-height: 18px; }
.slv-words { font-size: 15px; line-height: 1.32; }
.slv-actions { display: flex; gap: 10px; margin-top: 10px; }
.slv-actions .btn-lg { min-height: 54px; }
.slv-actions .btn { min-width: 0; white-space: nowrap; padding-left: 14px; padding-right: 14px; }
.slv-actions .slv-side { flex: 0 0 auto; }
.slv-actions .slv-main { flex: 1 1 auto; position: relative; overflow: hidden; }
.slv-actions .slv-pause { flex: 0 0 54px; width: 54px; padding: 0; }
.slv-actions .slv-pause svg { width: 24px; height: 24px; }
.slv-actions .slv-pause[aria-pressed="true"] { background: var(--accent); color: var(--accent-text); }
/* Полоска отсчёта до автоматической смены хода */
.slv-main.slv-auto::after {
  content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 4px;
  background: color-mix(in srgb, var(--accent-text) 75%, transparent);
  transform-origin: left center; animation: slv-auto var(--slv-auto-ms, 3000ms) linear forwards;
}
@keyframes slv-auto { from { transform: scaleX(0); } to { transform: scaleX(1); } }
.slv-notice {
  position: absolute; left: var(--pad); right: var(--pad); bottom: calc(100% + 10px);
  display: flex; align-items: flex-start; gap: 8px;
  padding: 10px 14px; border-radius: 14px;
  background: color-mix(in srgb, var(--success) 16%, var(--section)); color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--success) 45%, transparent), var(--shadow);
  font-weight: 600; font-size: 15px; line-height: 1.3;
  opacity: 0; transform: translateY(6px); pointer-events: none;
  transition: opacity 180ms ease, transform 180ms ease;
}
.slv-notice.info { background: color-mix(in srgb, var(--accent) 12%, var(--section)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 40%, transparent), var(--shadow); }
.slv-notice.show { opacity: 1; transform: none; }
.slv-notice svg { flex: 0 0 auto; width: 20px; height: 20px; color: var(--success); }
.slv-notice.info svg { color: var(--accent); }

/* Ожидание и пустые состояния */
.slv-wait { display: grid; place-items: center; gap: 14px; padding: 18vh 8px 0; text-align: center; }
.slv-wait p { margin: 0; }
.slv-empty { display: flex; flex-direction: column; gap: 12px; padding: 24px 4px; text-align: center; }
.slv-empty .slv-emoji { font-size: 48px; line-height: 1; }
.slv-empty .h2, .slv-empty p { margin: 0; }
.slv-empty .slv-errors { text-align: left; }

/* Финал */
.slv-final { display: flex; flex-direction: column; gap: 14px; text-align: center; padding-top: 6px; }
.slv-final .cube-stage { max-width: min(200px, 28vh); }
.slv-final .h1, .slv-final p { margin: 0; }
.slv-final .h1:focus { outline: none; }
.slv-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.slv-stat { background: var(--section); border-radius: var(--radius); padding: 14px 10px; box-shadow: var(--shadow); }
.slv-stat b { display: block; font-size: 24px; font-weight: 800; line-height: 1.2; font-variant-numeric: tabular-nums; }
.slv-stat span { font-size: 13px; color: var(--hint); }

/* Листы */
.slv-sheet { display: flex; flex-direction: column; gap: 12px; }
/* Сверка кубика с картинкой после «Получилось» */
.slv-check-hold { font-size: 15px; line-height: 1.5; }
.slv-check-hold b { white-space: nowrap; }
.slv-check-hold .color-dot { display: inline-block; vertical-align: -2px; margin-right: 5px; }
.slv-check-views { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.slv-check-view { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 0;
  padding: 8px 4px 6px; border-radius: var(--radius-sm); background: var(--bg2); }
.slv-check-view .cube-stage { width: 100%; max-width: 170px; }
.slv-check-view figcaption { font-size: 13px; color: var(--hint); text-align: center; }
.slv-sheet .h2, .slv-sheet p { margin: 0; }
.slv-sheet .lead { font-size: 16px; }
.slv-stage-list .list-item { min-height: 52px; }
.slv-stage-list .list-item[aria-current="true"] { background: var(--accent-soft); }
.slv-stage-list .slv-dot { flex: 0 0 auto; box-shadow: inset 0 0 0 1.5px var(--separator); }
.slv-stage-list .done .slv-dot { box-shadow: none; }
.slv-stage-list .current .slv-dot { width: 24px; height: 24px; font-size: 12px; box-shadow: inset 0 0 0 2.5px var(--accent); }
.slv-badge-now { background: var(--accent-soft); color: var(--accent); }
.slv-badge-next { background: var(--bg2); color: var(--hint); }
.slv-inverse { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.slv-inverse li { display: flex; align-items: center; gap: 10px; }
.slv-inverse .move { flex: 0 0 auto; min-width: 48px; }
.slv-inverse-words { font-size: 15px; line-height: 1.3; }
.slv-ex { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.slv-ex > div { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 8px 4px; border-radius: var(--radius-sm); background: var(--bg2); font-weight: 700; }
.slv-help ol { margin: 0; padding-left: 22px; }
.slv-help li { margin: 6px 0; }

/* Тот же запрос — SMALL_MEDIA в solve.js (по нему пересчитывается высота текстов) */
@media (max-width: 359px), (max-height: 700px) {
  .slv-goal { font-size: 17px; }
  .slv-goal-note { font-size: 14px; margin-top: 2px; }
  .slv-step-title { font-size: 12px; }
  .slv-now { min-height: 72px; }
  .slv-big { height: 64px; border-radius: 16px; }
  .slv-big.big-move { font-size: 38px; }
  .slv-actions .btn-lg { min-height: 50px; font-size: 16px; }
  .slv-actions .btn { padding-left: 12px; padding-right: 12px; }
  .slv-deck { padding-top: 10px; }
  .slv-step { gap: 8px; padding: 14px; }
  .slv-hold { padding: 6px 10px; gap: 0 8px; grid-template-columns: 24px minmax(0, 1fr) minmax(0, 1fr); }
  .slv-hold-ico { width: 24px; height: 24px; }
  .slv-hold-ico svg { width: 16px; height: 16px; }
  .slv-hold-item span { font-size: 15px; gap: 5px; }
  .slv-hold-item .color-dot { width: 14px; height: 14px; }
  .slv-big { min-width: 72px; }
  .slv-words { font-size: 14px; }
  .slv-cube .player-strip { min-height: 42px; }
  .slv-cube .player-strip .move { height: 32px; min-width: 34px; font-size: 15px; }
  .slv-actions .slv-pause { flex-basis: 50px; width: 50px; }
}
/* Низкий экран: заголовок шага прячем — этап и цель видны и так */
@media (max-height: 700px) {
  .slv-step-title { display: none; }
}
/* Узкий экран с паузой: «Назад» — только значок (подпись есть в aria-label) */
@media (max-width: 359px) {
  .slv-auto-on .slv-actions .slv-side span { display: none; }
  .slv-auto-on .slv-actions .slv-side { width: 54px; padding: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .slv-hold.flash { animation: none; box-shadow: 0 0 0 3px var(--warning); }
  .slv-main.slv-auto::after { animation-timing-function: steps(4, end); }
  .slv-notice { transition: none; transform: none; }
  .slv-fill { transition: none; }
}
`;

export function injectSolveStyle() {
  if (document.getElementById('scr-solve')) return;
  const style = document.createElement('style');
  style.id = 'scr-solve';
  style.textContent = CSS;
  document.head.appendChild(style);
}
