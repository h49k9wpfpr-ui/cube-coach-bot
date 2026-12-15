# Cube Coach — устройство проекта

Telegram-бот с Mini App: учит собирать кубик 3×3 методом для начинающих и помогает
досборать свой кубик. Без сторонних сервисов, API и подписок: всё решение и распознавание
цветов выполняются в браузере, бот работает на компьютере владельца через long polling.

## Принципы

- Ноль npm-зависимостей. Браузер — чистые ES-модули без сборки. Сервер — Node ≥ 20,
  только стандартная библиотека (`node:http`, `fetch`, `node:fs`).
- Mini App — статический сайт (`webapp/`). Ему не нужен свой сервер: можно разместить на
  любом HTTPS-хостинге статики (например, GitHub Pages). Ключей и токенов в браузере нет.
- Все тексты для пользователя — по-русски, простым языком, без жаргона без объяснения.
- Тесты — `node --test` (встроенный раннер), офлайн: никаких настоящих запросов в Telegram.
- Модули `webapp/js/cube/*`, `webapp/js/content/*`, `webapp/js/scan/color-detect.js`
  не трогают DOM и импортируются в Node для тестов.

## Карта файлов

```
server/                     бот + локальная страница настройки (127.0.0.1)
  index.js                  точка входа: `npm start`
  config.js                 чтение/запись data/config.json (права 600)
  telegram.js               клиент Bot API с маскировкой токена
  bot.js                    long polling, команды /start /help /scramble
  http.js                   локальный сервер: /setup, /api/*, /app/* (превью Mini App)
  webapp-check.js           проверка адреса Mini App: открывается ли по нему тренажёр
  setup/                    index.html, setup.css, setup.js — окно ввода токена
webapp/                     Mini App (статический сайт)
  index.html, css/app.css
  js/app.js                 оболочка: роутер, экраны, Telegram-интеграция
  js/core/                  telegram.js, storage.js, router.js, ui.js, widgets.js
  js/cube/model.js          ✅ модель кубика (готово, покрыто тестами)
  js/cube/colors.js         ✅ цвета и русские названия деталей
  js/cube/validate.js       проверка введённого кубика
  js/cube/solver-beginner.js решатель «как учат новичков» с объяснениями
  js/cube/solver-fast.js    короткое решение (двухфазный алгоритм Коцембы)
  js/cube/solver-fast.worker.js, js/cube/fast-client.js
  js/render/cube3d.js       3D-кубик на CSS с анимацией ходов
  js/render/net.js          плоская развёртка (ввод и просмотр)
  js/scan/color-detect.js   распознавание цветов по снимкам
  js/scan/camera.js         камера и загрузка фото
  js/content/algorithms.js  ✅ алгоритмы метода (единый источник)
  js/content/lessons.js     уроки
  js/screens/*.js           экраны
  js/screens/_*.js          общее для группы экранов: _hub-common (главная, тренировка, настройки),
                            _learn-shared и _learn-demos (уроки, шпаргалка), _input-common
                            (ввод кубика), _solve-plan и _solve-style (помощник),
                            _training-common, _training-hints, _training-stats (тренировка, таймер)
tests/                      node --test (*.test.js) и проверки в браузере (browser/*.check.js)
```

## Оболочка и общий интерфейс: `app.js`, `core/ui.js`, `core/telegram.js`

Подробный справочник для экранов — `docs/SCREENS.md`; здесь — как устроено.

- **Запуск** (`index.html`): разметка с «Загружаем…» видна сразу; скрипт Telegram
  (`telegram-web-app.js`) вставляется после загрузки страницы, а `js/app.js` стартует, когда
  он загрузился, не загрузился или через 4 с — тогда без функций Telegram, как в браузере
  (медленный или недоступный telegram.org не оставляет пустой экран). Модули оболочки
  заранее грузятся через `modulepreload`; `window.__appBoot` — промис «приложение
  запущено» (его ждёт `page.open` в проверках). Масштаб страницы не запрещён (увеличение
  двумя пальцами), двойное касание не увеличивает (`html { touch-action: manipulation }`).
- **Адрес**: `router.parseHash` не бросает исключений — испорченная %-последовательность
  остаётся в параметре как есть (экран скажет «Урок не найден»), а если разбор всё же
  упал, открывается главная.
- **Облако**: `syncFromCloud()` при запуске не открывает экран заново — это оборвало бы
  идущий таймер, перемешивание, место в уроке или открытый лист. Экраны с данными из
  облака (главная, уроки, урок — отметка «Пройден», тренировка, тренировка этапа — «тренировок:
  N», таймер, настройки) перерисовываются сами по `storage.onChange`; настройки оболочка
  применяет тоже по `onChange`.
- **Кнопка «Назад»** одна (`core/telegram.js`): в Telegram (Bot API 6.1+, `nativeBackButton`,
  класс `html.tg-native-back`) — системная, иначе (вне Telegram и в старых клиентах 6.0) —
  `#topbar-back` в шапке, 44×44 (стрелка `icon('prev')` ставится один раз при запуске). Действие —
  верхнее из стека: базовое (`setBackButton(visible, onClick)`, ставит оболочка на каждом
  переходе; экран меняет его через `ctx.setBackHandler(fn | null)`) и временные поверх
  (`pushBackHandler(fn) → pop()`; так открытый лист перехватывает «Назад» и отдаёт обратно).
- **Переход** (`app.js route()`): старый экран — `inert`, пока грузится новый; уборка
  экрана, затем `closeAllSheets()`; обычное «Назад» для адреса; повторный `navigate()` на
  текущий адрес ничего не делает; при «Назад» прокрутка экрана восстанавливается (память
  на 30 адресов); после монтирования диктору объявляется название экрана (`announce`).
- **Листы** (`ui.sheet`): реестр открытых листов (`closeAllSheets`, `hasOpenSheet`),
  класс `html.sheet-open`; «Назад» и Escape (перехват на `document` в фазе захвата, только
  пока листы открыты) закрывают верхний лист; касание фона первые `SHEET_GUARD_MS` = 350 мс
  не закрывает (`guardContent` — не нажимаются и кнопки листа); закрытый лист ~200 мс ловит
  касания с классом `.sheet-closing` (оформление — `.sheet-layer`/`.sheet-box`), классы
  `.sheet-backdrop`/`.sheet` снимаются сразу; фокус возвращается к элементу, с которого лист
  открыли.
- **Тост** — `pointer-events: none`, ширина по тексту; при открытом листе — сверху.
  Для диктора — постоянный невидимый `#app-status` (`role="status"`); сам `#app` не
  `aria-live`.

## Хранилище: `webapp/js/core/storage.js`

`localStorage` (префикс `cubecoach.`, запись `{v, t}`) + облако Telegram (`CloudStorage`,
`cc_<ключ>`, ≤ 4000 символов; `times` урезается до последних сборок с `partial: true`) для
`settings`, `progress`, `times`. Запись в облако — через 0,8 с (`flushCloud()` — сразу).

Удаление переживает синхронизацию между устройствами:
- `clearTimes()` — пустая история и `cleared` (время очистки) в записи `times`, сразу в
  облако; `set('times', list)` сам добавляет в `deleted` (последние 60) `at` сборок, которых
  больше нет в списке, и переносит надгробия прежней записи;
- `resetProgress()` — `progress = {…пусто, resetAt}`, сразу в облако;
- `syncFromCloud()`: `times` — `mergeTimes(local, remote)` (объединение по `at` без
  очищенного и удалённого ни на одном устройстве); `progress` — `mergeProgress(a, b)`
  (больший `resetAt`; уроки с `at ≤ resetAt` и счётчики устройства, не знавшего о сбросе,
  отбрасываются; иначе уроки объединяются, счётчики — максимум, `firstVisit` — минимум);
  `settings` — более свежая запись. Если облако отстало (там нет надгробия или новых
  сборок), объединённая запись отправляется обратно.
- `getProgress()` = `normaliseProgress(raw)`: `lessons` `{id: {done: true, at}}`,
  `practice` `{stage: n ≥ 1}`, `solves`/`guided` — целые ≥ 0, `resetAt`; ключи вроде
  `__proto__` отбрасываются. Тесты — `tests/storage.test.js` (два «устройства», общее облако).

## Модель (готово): `webapp/js/cube/model.js`

Состояние — строка из 54 символов `w y r o g b`. Порядок наклеек — как у Коцембы:
U(0–8) R(9–17) F(18–26) D(27–35) L(36–44) B(45–53); внутри грани — по строкам, если смотреть
на грань (U: задняя сторона вверху картинки; D: передняя вверху; боковые: U вверху).
`SOLVED` — белый сверху, зелёный спереди, красный справа.

Экспорт: `FACES, COLORS, SOLVED, CENTERS, OPPOSITE_FACE, idx(face,row,col), CORNERS,
CORNER_NAMES, EDGES, EDGE_NAMES, FACELETS ({i,face,row,col,cubie:[x,y,z],normal}),
BASE_MOVES, FACE_MOVES, ROTATIONS, ALL_FACE_TURNS, splitMove, moveInfo(move) →
{base, axis, layers, quarterTurns, amount}, getPerm, applyMove, applyMoves, parseMoves,
normalizeMove, invertMove, invertMoves, simplifyMoves, isRotation, countMoves, movesToString,
centerColors, colorToFace, toFaceletString, fromFaceletString, isSolved, cornerColors,
edgeColors, mulberry32(seed), randomScramble(len, rng), randomState(rng), isWellFormed`.

Ходы: `U R F D L B` (грани), `M E S` (средние слои: M как L, E как D, S как F),
`x y z` (повороты всего кубика: x как R, y как U, z как F), `u r f d l b` (два слоя),
суффиксы `'` и `2`. Геометрия: x вправо, y вверх, z на зрителя.
`moveInfo().quarterTurns` — число четвертей **против** часовой стрелки, если смотреть с
конца оси (правая система координат, y вверх). Пример: `R` → axis x, quarterTurns −1.
Внимание рендеру: в CSS ось Y направлена вниз — знаки нужно пересчитать.

Цвета (`colors.js`): `COLOR_INFO[c] = {hex, label (буква для дальтоников), m, n, f, gen,
prefix}`, `pieceName(colors)` → «бело-красное ребро», `compoundColorName`, `colorName`.

Алгоритмы (`content/algorithms.js`): `ALGORITHMS` с `id`: `sexy` (Пиф-паф, R U R' U'),
`middle-right`, `middle-left`, `yellow-cross`, `yellow-edges`, `yellow-corners-pos`,
`yellow-corners-orient`; поля `name, moves, stage, when, mnemonic`. Кубик держат жёлтым
вверх, белым вниз.

## Проверка ввода: `webapp/js/cube/validate.js`

```js
validateState(state) → { ok, errors: [{ code, message, facelets: number[] }] }
identifyPieces(state) → { corners: [{slot, piece, twist}], edges: [{slot, piece, flip}] }
```
Коды (`ERROR_CODES`): `format`, `centers`, `count`, `face-rotated` (одна грань введена
повёрнутой — одна ошибка с подсветкой всей грани; предлагается, даже если кубик сошёлся бы
и после обмена двух наклеек, и когда грань дала только ошибку чётности — если поворот
одной грани, меняющий не меньше трёх клеток, единственный), `face-mirrored` (грань введена
зеркально; если сходится и обмен двух наклеек, — обычные ошибки деталей),
`piece-impossible`, `piece-duplicate`, `piece-mirror` (при отражении всех граней сразу —
одна ошибка без подсветки), `twist`, `flip`, `parity`. `colorCounts(state)` → `{w, y, r, o, g, b}`. Если есть `format`/`count`/`centers` — возвращаются только они
(дальше проверять бессмысленно). `message` — понятный новичку русский текст с советом,
что проверить; `facelets` — какие наклейки подсветить. Цветовая схема берётся из центров
(кубики с нестандартной схемой тоже поддерживаются). Корректность детали определяется
относительно центров: угол с «зеркальным» порядком цветов невозможен.

## Решатель для обучения: `webapp/js/cube/solver-beginner.js`

Метод для начинающих (как в популярных русских самоучителях): ромашка → белый крест →
белые углы (пиф-паф) → второй слой → жёлтый крест → жёлтые рёбра → расстановка жёлтых
углов → разворот жёлтых углов.

```js
STAGES = [{ id, title, short, goal }]   // id: orient, daisy, cross, corners, middle,
                                        // yellowCross, yellowEdges, yellowCornersPos,
                                        // yellowCornersOrient
solveBeginner(state, { firstColor = 'w' } = {}) → { ok, error?, steps: Step[], moveCount }
solveStage(state, stageId) → Step[]      // только этот этап (прежние уже собраны)
stageDone(state, stageId) → boolean      // не зависит от того, как повёрнут кубик
currentStage(state) → stageId | 'done'
practiceState(stageId, rng = Math.random) → { state, scramble }  // кубик в начале этапа
```
`Step`:
```js
{
  stage, title, goal, explain,           // русские тексты (заголовок, цель, «почему так»)
  moves: string[],                       // повороты кубика x/y/z только в начале шага
  hold: { U: color, F: color },          // как держать кубик для ходов этого шага
  alg: { id, times } | null,             // если шаг — применение алгоритма из ALGORITHMS
  parts: [{ label, from, to }],          // смысловые куски moves (to — не включая)
  before, after,                         // состояние до и после шага
  focus: { colors: string[], before: number[], after: number[] }  // деталь шага и её наклейки
}
```
Первый шаг (`orient`) — как держать кубик: жёлтый центр вверх. Шаг с пустыми `moves`
не выдаётся. Ход за ходом применение `steps` к `state` обязано дать собранный кубик.

## Короткое решение: `webapp/js/cube/solver-fast.js`

```js
initFast()                 // строит таблицы (синхронно, идемпотентно)
isFastReady() → boolean
solveFast(state, { maxLength = 22, timeoutMs = 4000 } = {}) → string[]  // только грани
```
Ошибка ввода — `Error` с русским текстом (`FAST_INPUT_ERROR`) и `err.code` (`piece-mirror` и др.);
внутренний сбой — «Не получилось найти решение. Попробуйте ещё раз.».
`fast-client.js`: `solveFastAsync(state, {maxLength, timeoutMs, improveMs}) → Promise<string[]>`
через модульный Web Worker (`solver-fast.worker.js`), запасной вариант — в основном потоке;
`warmUpFast()` — заранее построить таблицы (~0,3 с на компьютере); `fastClientStats()`.

## 3D-кубик: `webapp/js/render/cube3d.js`

```js
new Cube3D(container, { state, interactive = true, labels = false, view, speed = 280,
                        onStickerTap, touchAction })
.state; setState(s); play(move, {duration}) → Promise; playMoves(moves, {duration, onMove,
signal}) → Promise; stop(); setSpeed(ms); highlight(indices); clearHighlight();
setLabels(on); setView({rx, ry}); resetView(); showArrow(move | null); destroy()
```
`playMoves` вызывает `onMove(i, move)` в момент реального начала хода и возвращает число
сделанных ходов. `highlight` — подсвеченные наклейки мерцают, остальные цветные чуть темнеют
(вуаль 25 %), белые и жёлтые не темнеют никогда: затемнённый белый выглядит серым, а по белым
и жёлтым новичок узнаёт ромашку, крест и жёлтый слой. Корень `.c3d` квадратный через CSS; `touch-action: none` — только у
интерактивного кубика (над демонстрационными страница прокручивается); `touchAction` —
своё значение для корня (`'pan-y'`: вертикальный свайп листает страницу, вращение — вбок;
так кубики в тексте уроков).

`core/widgets.js` `CubePlayer(container, {start, moves, size, view, touchAction, interactive,
arrows, showStrip, showControls, highlight, chipsInteractive = true, onStep, onFinish})`:
`chipsInteractive` — фишки ленты переходят к ходу по касанию и Enter/пробелу (с `tabindex`);
`false` — только показ. `onStep(index, player)` вызывается и один раз в конструкторе. Лента
прокручивается к текущему ходу плавно, а при `prefers-reduced-motion` — сразу.
Чистый CSS 3D (без WebGL и библиотек). Наклейки окрашиваются по `state`; во время анимации
крутится слой, после — состояние перерисовывается. Стрелка `showArrow` показывает,
куда повернуть слой. `prefers-reduced-motion` — без анимации. Стили компонента — внутри
модуля (вставляет свой `<style>` один раз), классы с префиксом `c3d-`.

`webapp/js/render/net.js`:
```js
new CubeNet(container, { state, editable = false, onTap, labels = false, highlight = [],
                         unknownMark = true })
setState(s); setHighlight(indices, kind = 'error' | 'focus'); setLabels(on); destroy()
```
Развёртка-крест: U над F; L F R B в ряд; D под F. Префикс классов `net-`. Клетка без цвета —
серая со знаком «?» и при выключенных подписях (`unknownMark: false` — без знака). Клетка и в
рамке (`focus`), и с ошибкой (`error`) показывает обе отметки: рамка акцента снаружи, красное
кольцо внутри.

## Сканер: `webapp/js/scan/color-detect.js`, `camera.js`

```js
rgbToLab(rgb) → [L, a, b]; deltaE(lab1, lab2) → number
sampleFace(imageData, rect = {x, y, size}) → [[r,g,b] × 9]
classifyFace(samples9, refs?) → { colors: string[9], confidence: number[9] }
classifyStickers(samples54, {pieces = true}) → { state, confidence: number[54], pieces, whiteBalance,
                                                  nearest: string[54], alternative: string[54] }
    // ровно по 9 каждого цвета; confidence < 0,3 — «проверьте эту наклейку»;
    // pieces = false — цвета не сложились в настоящие детали (часто грань снята повёрнутой);
    // nearest — цвет каждой наклейки самой по себе (у центров — их название): nearest[i] ≠ state[i]
    // — правило «по 9» или детали поменяли увиденный цвет; alternative — ближайший цвет ≠ state[i]
refsFromCenters(samples54, state) → refs для classifyFace
startCamera(video, { facingMode = 'environment', onEnded, signal }) →
    Promise<{ stop(), capture() → ImageData, width, height }>   // ошибки — CameraError с .code и
                                                                // русским .message (CAMERA_MESSAGES)
elementRectInFrame(video, element) → {x, y, size} — рамка-подсказка в координатах кадра
isCameraSupported() → boolean
imageFileToImageData(file, maxSize = 900) → Promise<ImageData>
```
Экран сканирования (`screens/scan.js`) отмечает сомнительными и клетки с `nearest ≠ state`,
спрашивает в листе грани «эта клетка жёлтая или оранжевая?», а если кубик не сходится —
`suggestRecognitionFix(state, nearest, locked)` (`screens/_input-common.js`) ищет, не
достаточно ли вернуть увиденный цвет одной клетке (и, если нужно, единственной второй),
и предлагает «Исправить клетку» одним касанием (тесты — `tests/scan-review.test.js`).

Уроки (`content/lessons.js`): `LESSONS`, `LESSON_BY_ID`, `NOTATION` (описание каждого хода
словами, включая `x2 y2 z2 M2`), `TIPS`, `GLOSSARY`, `trackHighlight(highlight, moves)` →
кадры подсветки по ходу примера (чтобы подсветка двигалась вместе с деталью).

Порядок съёмки граней и как держать кубик — в экране сканирования: U (белый, зелёный к
себе… см. экран), образцы передаются в порядке наклеек модели.

## Ввод кубика: `screens/_input-common.js`

Общее для `/cube`, `/cube/scan`, `/cube/manual` (кроме разметки — без состояния экрана):
- `finishCube(ctx, sheets, state, source, {onScramble, onChosen})` — проверка, сохранение
  (`saveCube`, `ctx.session.cube = {state, source}`) и лист выбора режима помощника;
- подсказки исправлений: `suggestFaceFix(state, err)` (грань введена повёрнутой —
  «Повернуть грань»), `suggestFacePairFix(state, {swap})` (две грани сняты повёрнутыми,
  зеркально или перепутаны местами — ответ, только если он единственный),
  `suggestStickerFix(state)` (одна клетка не того цвета), `suggestRecognitionFix(state,
  nearest, locked)` (вернуть увиденный цвет одной-двум клеткам);
- черновик сканера: `loadScanDraft(session)`, `saveScanDraft(session, d)`,
  `clearScanDraft(session)`, `cleanScanDraft(d)` — ключ `scanDraft` (живёт `SCAN_DRAFT_TTL` =
  1 час) и копия в `ctx.session.scanDraft`, форма — в `docs/SCREENS.md`;
- начатая сборка: `unfinishedSolve()` → `{mode, index, total, state, now, moved, updatedAt}` |
  `null` (читает `solveSession`; `now` — каким кубик должен быть сейчас, из `current`, в
  положении ввода; `null`, если старая запись без `current` — тогда только «Продолжить»);
  `holdLike(state, like)` — тот же кубик, повёрнутый целиком, чтобы центры стояли как у `like`;
- `scrollBehavior()` — `'auto'` при `prefers-reduced-motion`, иначе `'smooth'`.

«Мой кубик» показывает карточку «Начатая сборка» (кубик таким, каким он должен быть сейчас,
«Продолжить сборку», «Собрать по-другому»), а ручной ввод открывает кубик таким, каким он
должен быть сейчас (`solveSession.current`), если сборку этого кубика уже начали.

## Экраны обучения: `screens/_learn-demos.js`

Без DOM, проверяется в Node (`tests/learn.review.test.js`):
- `YELLOW_UP` — собранный кубик жёлтым вверх (так держат кубик во всех формулах метода);
- `algDemo(alg)` → `{start, moves, formula, times, after, afterHint, view, note}` — с какого кубика
  показать формулу, чтобы начало совпало с её «Когда», сколько раз повторить и какие ходы
  сделать после неё (например, `U`), чтобы в конце кубик был собран;
- `demoPlace(demo, i)` — где демонстрация после `i` ходов: какой повтор, какая фишка формулы
  или хода «Затем»;
- `FIGURE_VIEWS` (`below`, `backRight`, `backLeft`) и `figureView(start, moves, frames)` — какой
  вид нужен примеру урока, чтобы увидеть подсвеченную деталь: кнопка «Посмотреть снизу» /
  «Посмотреть сзади» рядом с кубиком (с обычного вида видны только верх, перед и право).

## Помощник: `screens/_solve-plan.js`

Логика без разметки (разметка — `solve.js`, стили — `_solve-style.js`): `makePlan(mode,
state, fastMoves)`, `pickInput({sessionCube, query, saved, savedCube})`, `locateInPlan`,
`savedFastMoves`, `hasProgress`, `partInfo`, `focusText`, `autoDelay`, `STEPPER`,
`SESSION_KEY` = `'solveSession'` и др.; повороты всего кубика:
- `leadRotations(step)` — сколько поворотов `x/y/z` в начале шага (в «Попробую сам» картинку
  рисуем уже после них);
- `orientLike(state, ref)` — тот же кубик, повёрнутый целиком так, чтобы центры стояли как у
  `ref` (как его вводили), `null` — другой кубик;
- `orientWords(step)` — шаг «как держать кубик» словами: каким кубик должен стать.

Главная кнопка помощника — «Готово ✓» (без рода: «Сделал» не говорим). Пока человек не нажал
её первый раз, в нижней панели над ходом — памятка (`solveTipSeen` — больше не показывать).
В «Попробую сам» после «Получилось» — лист «Ваш кубик такой же?» с картинкой: «Да, такой же»
или «Нет — поправить картинку». Правка картинки (и «Что-то пошло не так → Кубик не похож на
картинку») помечает незаконченный черновик ручного ввода (`cubeDraft`) как `done`, кладёт
`ctx.session.cube = {state, source: 'manual', resumeOf: <state сборки>}` и
`ctx.session.solveFix = {tryMode, at}` и открывает `/cube/manual`: новая сборка с исправленного
кубика продолжается в том же «Попробую сам» (одноразово, в течение часа). Время и число ходов при
этом начинаются заново — переносится только «Попробую сам». Финал виртуального кубика
(`source: 'virtual'`) — «Ещё раз на виртуальном кубике» → `/play?scramble=1` (кубик сразу
перемешан — повтор в одно касание) и «Собрать настоящий кубик».

## Тренировка: `screens/_training-hints.js`

`planStage(state, stageId, {history, known})` → `{kind, message, brief, steps, undo}`:
- `kind`: `'done' | 'stage' | 'rotated' | 'continue' | 'turned' | 'corners' | 'repair' | 'error'`;
  `'turned'` — кубик повернули целиком посреди шага: первый шаг подсказки — «Поверните кубик
  обратно»; `'rotated'` — кубик перевёрнут (жёлтый не сверху);
- `brief` — короткое «так и задумано» для карточки «Шаг сделан 👍» (у `continue` и `corners`);
- `undo` — сколько последних ходов достаточно отменить, чтобы вернуться к «целому» кубику.

`/practice/:stage` засчитывает этап (`countPractice`, «тренировок: N» и отметка «Следующий» в
`/train`) только если его собрали своими руками. «Показать решение» — карточка
`data-how="shown"` («Решение показано 👀»), больше половины ходов через «Показать на кубике» —
`data-how="helped"` («Готово, с подсказкой 👍»); ни то, ни другое тренировкой не считается.
Пока открыты ходы подсказки, над панелью ходов — полоска «следующий ход»
(`data-role="next-move"`); название этапа есть и в карточке цели (`data-role="stage-name"`).
Таймер говорит «формула», а не «скрамбл». `/play` показывает кубик собранным, если помощник
довёл до конца сборку этого же виртуального кубика (`solveSession` `finished`, `source:
'virtual'`, тот же `state`).

## Сервер и окно настройки

`npm start` (или двойной клик по `Запустить.command` на macOS) запускает локальный сервер
на `127.0.0.1:8877` и открывает `http://127.0.0.1:8877/setup` — страницу, куда владелец
вставляет токен бота от @BotFather и адрес Mini App (HTTPS). Токен проверяется через
`getMe`, хранится только в `data/config.json` (права 600, в .gitignore) и никогда не
отдаётся браузеру и не пишется в логи. Сервер слушает только 127.0.0.1, проверяет Host и
Origin, POST принимает только JSON с заголовком `X-Cube-Coach: 1`.

`GET /api/status` → `{configured, running, bot, webAppUrl, tokenHint, lastError, warning,
tokenRejected, webAppCheck, webAppChecking, webAppWarning}`. Если Telegram не принял адрес
Mini App, бот отвечает без кнопки, а на странице настройки — понятное предупреждение.

Проверка адреса Mini App (`server/webapp-check.js`): `probeWebApp(url, {fetchImpl, timeoutMs,
titles})` → `{ok, kind, status, url, checkedAt, reason, advice, message, warning}` — один GET с
таймаутом 5 с, редиректы вручную и только на `https://` в интернете; `kind`: `ok`,
`not-found`, `http-error`, `other-site`, `timeout`, `dns`, `tls`, `network`,
`insecure-redirect`, `too-many-redirects`. Тренажёр узнаётся по `<title>` (как в
`webapp/index.html`), по `<meta name="application-name" content="cube-coach">` или по
загрузчику (`js/app.js` + `telegram-web-app.js`). Исключений не бросает, тело страницы наружу
не отдаёт.
- `GET /api/status`: `webAppCheck` — последняя проверка сохранённого адреса (`publicCheck`),
  `webAppChecking` — проверка идёт, `webAppWarning` — текст для страницы, если тренажёр по
  адресу не открывается;
- `POST /api/webapp/check {url}` → `{ok: true, check}` (адрес проверяется, пока его вводят);
- `POST /api/setup {token, webAppUrl, allowUnreachable}`: без `allowUnreachable: true` адрес,
  по которому тренажёр не открывается, не сохраняется — `422 {ok: false, field: 'webAppUrl',
  unreachable: true, error, webAppCheck}` (владелец может сохранить его осознанно);
- `startServer({…, webAppProbe})` / `createBotManager({…, webAppProbe})`: `webAppProbe =
  {fetchImpl, timeoutMs, titles, recheckOkMs (10 мин), recheckBadMs (30 с)}` — в тестах
  подменяется, настоящих запросов нет.

Бот: long polling (`getUpdates`), команды `/start` (кнопка «Открыть тренажёр» — web_app),
`/help`, `/scramble`; кнопка меню чата → Mini App. Кнопка под формулой `/scramble` открывает
`<адрес Mini App>#/cube?flow=scramble&s=<формула>` (`scrambleAppUrl`): экран «Мой кубик» сразу
ведёт по этой же формуле. Ошибки 401/409 — понятное сообщение на странице настройки, бот
останавливается.

## Проверки в браузере: `scripts/cdp.js`

`withBrowser(fn)` — headless Chrome по DevTools Protocol, офлайн (`--host-resolver-rules`:
Chrome не узнаёт ни одного адреса, кроме 127.0.0.1); `page.open(url, {width, height,
mobile, bootTimeoutMs = 8000})` — всегда настоящая загрузка (если отличается только `#хеш`,
страница перезагружается, а не переходит по якорю), затем ждёт запуска Mini App
(`window.__appBoot`); `page.interceptTelegram(script, {delayMs})` — подменный скрипт Telegram
(`scripts/fake-telegram.js`, `''` — обычный браузер), `delayMs` — ответ с задержкой,
`Infinity` — запрос «висит». `fakeTelegramScript({colorScheme, version, confirm, cloud,
cloudDelayMs})`: `cloud` — что уже лежит в CloudStorage (как с другого устройства),
`cloudDelayMs` — медленное чтение облака. `page.click(selector)` — настоящее касание в центр
элемента, сначала ждёт, пока уйдёт закрывающийся лист (`.sheet-closing`); координаты снимает
один раз. `page.steadyPoint(selector)` → `{x, y, w, h, hit, over}` — центр элемента, когда он
перестал двигаться (два замера подряд совпали): для нажатий сразу после того, как экран начал
плавную прокрутку (тренировка этапа: «Показать ходы», «Ещё задачу»), иначе координаты к
нажатию указывали бы на соседнюю кнопку. Остановленная сигналом проверка (тайм-аут
`scripts/check.js`, Ctrl+C) закрывает свой Chrome. `page.key(name,
opts)` — keydown/keyup внутри страницы. Escape через `Input.dispatchKeyEvent` в headless
Chrome может «спрятать» страницу (`visibilitychange`) — для Escape используйте `page.key`.

Общие механизмы оболочки (листы, «Назад», тост, прокрутка, общие стили и опции виджетов)
проверяет `tests/browser/shell.extra.check.js` (порт 8816); запуск при медленном
telegram.org, испорченные адреса, фоновую синхронизацию облака, «Назад» в Telegram 6.0,
масштаб, подсветку белых наклеек, тексты уроков и ввод с повёрнутой гранью —
`tests/browser/screens-shared.review.check.js` (порт 8830). Замечания проверки экранов
стерегут `*.review.check.js` своих групп: главная, настройки, тренировка (значки этапов на
плитках в тёмной теме) — `screens-hub.review.check.js` (порт 8831); уроки и шпаргалка
(демонстрации формул, виды «снизу/сзади») — `screens-learn.review.check.js` (порт 8832,
логика — `tests/learn.review.test.js`); ввод — `screens-input.review.check.js` (8833);
помощник — `screens-solve.review.check.js` (8834); тренировка этапа, виртуальный кубик и
таймер — `screens-training.review.check.js` (8835); проверка адреса Mini App в окне
настройки — `server.review.check.js` (8836).

Публикация на GitHub Pages (адрес с подпапкой `/<репозиторий>/`) — `pages-subpath.check.js`
(порт 8840): копия `webapp/` в `.tmp/…/cube-coach-bot/`, в подменном Telegram главная, урок,
ввод кубика, быстрая сборка (Web Worker), тренировка этапа и таймер — без ошибок и без 404.
`scripts/check.js` находит все `tests/browser/*.check.js` сам.

## Хостинг Mini App

Telegram открывает Mini App только по HTTPS. Сайт статический, поэтому подходит бесплатный
GitHub Pages: workflow `.github/workflows/pages.yml` при push в `main` публикует папку
`webapp/` как есть, без сборки — адрес `https://h49k9wpfpr-ui.github.io/cube-coach-bot/`.
Сайт живёт в подпапке, поэтому все адреса внутри `webapp/` относительные (`js/…`, `css/…`,
`new URL('…', import.meta.url)` для Web Worker), а маршруты — после `#`. Локально Mini App
можно посмотреть в браузере: `http://127.0.0.1:8877/app/` (или `npm run preview`).
