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
  setup/                    index.html, setup.css, setup.js — окно ввода токена
webapp/                     Mini App (статический сайт)
  index.html, css/app.css
  js/app.js                 оболочка: роутер, экраны, Telegram-интеграция
  js/core/                  telegram.js, storage.js, router.js, ui.js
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
tests/                      node --test
```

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
повёрнутой — одна ошибка с подсветкой всей грани), `face-mirrored` (грань введена зеркально),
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
                        onStickerTap })
.state; setState(s); play(move, {duration}) → Promise; playMoves(moves, {duration, onMove,
signal}) → Promise; stop(); setSpeed(ms); highlight(indices); clearHighlight();
setLabels(on); setView({rx, ry}); resetView(); showArrow(move | null); destroy()
```
`playMoves` вызывает `onMove(i, move)` в момент реального начала хода и возвращает число
сделанных ходов. Корень `.c3d` квадратный через CSS; `touch-action: none` — только у
интерактивного кубика (над демонстрационными страница прокручивается).
Чистый CSS 3D (без WebGL и библиотек). Наклейки окрашиваются по `state`; во время анимации
крутится слой, после — состояние перерисовывается. Стрелка `showArrow` показывает,
куда повернуть слой. `prefers-reduced-motion` — без анимации. Стили компонента — внутри
модуля (вставляет свой `<style>` один раз), классы с префиксом `c3d-`.

`webapp/js/render/net.js`:
```js
new CubeNet(container, { state, editable = false, onTap, labels = false, highlight = [] })
setState(s); setHighlight(indices, kind = 'error' | 'focus'); setLabels(on); destroy()
```
Развёртка-крест: U над F; L F R B в ряд; D под F. Префикс классов `net-`.

## Сканер: `webapp/js/scan/color-detect.js`, `camera.js`

```js
rgbToLab(rgb) → [L, a, b]; deltaE(lab1, lab2) → number
sampleFace(imageData, rect = {x, y, size}) → [[r,g,b] × 9]
classifyFace(samples9, refs?) → { colors: string[9], confidence: number[9] }
classifyStickers(samples54, {pieces = true}) → { state, confidence: number[54], pieces, whiteBalance }
    // ровно по 9 каждого цвета; confidence < 0,3 — «проверьте эту наклейку»;
    // pieces = false — цвета не сложились в настоящие детали (часто грань снята повёрнутой)
refsFromCenters(samples54, state) → refs для classifyFace
startCamera(video, { facingMode = 'environment', onEnded, signal }) →
    Promise<{ stop(), capture() → ImageData, width, height }>   // ошибки — CameraError с .code и
                                                                // русским .message (CAMERA_MESSAGES)
elementRectInFrame(video, element) → {x, y, size} — рамка-подсказка в координатах кадра
isCameraSupported() → boolean
imageFileToImageData(file, maxSize = 900) → Promise<ImageData>
```
Уроки (`content/lessons.js`): `LESSONS`, `LESSON_BY_ID`, `NOTATION` (описание каждого хода
словами, включая `x2 y2 z2 M2`), `TIPS`, `GLOSSARY`, `trackHighlight(highlight, moves)` →
кадры подсветки по ходу примера (чтобы подсветка двигалась вместе с деталью).

Порядок съёмки граней и как держать кубик — в экране сканирования: U (белый, зелёный к
себе… см. экран), образцы передаются в порядке наклеек модели.

## Сервер и окно настройки

`npm start` (или двойной клик по `Запустить.command` на macOS) запускает локальный сервер
на `127.0.0.1:8877` и открывает `http://127.0.0.1:8877/setup` — страницу, куда владелец
вставляет токен бота от @BotFather и адрес Mini App (HTTPS). Токен проверяется через
`getMe`, хранится только в `data/config.json` (права 600, в .gitignore) и никогда не
отдаётся браузеру и не пишется в логи. Сервер слушает только 127.0.0.1, проверяет Host и
Origin, POST принимает только JSON с заголовком `X-Cube-Coach: 1`.

`GET /api/status` → `{configured, running, bot, webAppUrl, tokenHint, lastError, warning,
tokenRejected}`. Если Telegram не принял адрес Mini App, бот отвечает без кнопки, а на странице
настройки — понятное предупреждение.

Бот: long polling (`getUpdates`), команды `/start` (кнопка «Открыть тренажёр» — web_app),
`/help`, `/scramble`; кнопка меню чата → Mini App. Ошибки 401/409 — понятное сообщение на
странице настройки, бот останавливается.

## Хостинг Mini App

Telegram открывает Mini App только по HTTPS. Сайт статический, поэтому подходит бесплатный
GitHub Pages (workflow `.github/workflows/pages.yml` публикует папку `webapp/`). Локально
Mini App можно посмотреть в браузере: `http://127.0.0.1:8877/app/`.
