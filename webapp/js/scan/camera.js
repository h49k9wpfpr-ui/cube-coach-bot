// Камера телефона и загрузка фото для сканирования кубика. Только для браузера.
// Всё локально: кадры никуда не отправляются, обрабатываются на устройстве.
//
//   isCameraSupported() → boolean
//   startCamera(video, {facingMode = 'environment', onEnded, signal}) →
//       Promise<{stop(), capture() → ImageData, width, height, active, stream, facingMode}>
//   imageFileToImageData(file, maxSize = 900) → Promise<ImageData>
//   elementRectInFrame(video, element) → {x, y, size}  квадрат-рамка на экране → пиксели кадра
//
// Ошибки — CameraError с полями code и message (понятный русский текст для пользователя).
// Видео лучше показать (не display:none) до startCamera: iOS может не отдавать кадры
// скрытому <video>.

export const CAMERA_MESSAGES = Object.freeze({
  insecure: 'Камера работает только на защищённой странице (адрес начинается с https://). '
    + 'Откройте тренажёр через Telegram или загрузите фото.',
  unsupported: 'Этот браузер не даёт доступ к камере. Загрузите фото кубика — так тоже получится.',
  denied: 'Нет доступа к камере. Разрешите камеру для Telegram в настройках телефона и попробуйте снова — или загрузите фото.',
  notFound: 'Камера не найдена — можно загрузить фото.',
  busy: 'Камера занята другим приложением или не отвечает. Закройте его и попробуйте ещё раз — '
    + 'или загрузите фото.',
  notReady: 'Камера ещё включается — подождите секунду и попробуйте снова.',
  stopped: 'Камера выключена. Включите её снова или загрузите фото.',
  failed: 'Не получилось включить камеру. Попробуйте ещё раз или загрузите фото.',
  badImage: 'Не получилось открыть фото. Попробуйте другой снимок (JPG или PNG).',
  notImage: 'Это не похоже на фото. Выберите снимок кубика (JPG или PNG).',
  aborted: 'Включение камеры отменено.',
});

export class CameraError extends Error {
  constructor(code, message, cause) {
    super(message || CAMERA_MESSAGES[code] || CAMERA_MESSAGES.failed);
    this.name = 'CameraError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

/** Есть ли в этом браузере доступ к камере (нужна защищённая страница: https или localhost). */
export function isCameraSupported() {
  return typeof navigator !== 'undefined'
    && !!navigator.mediaDevices
    && typeof navigator.mediaDevices.getUserMedia === 'function';
}

function isInsecure() {
  return typeof window !== 'undefined' && window.isSecureContext === false;
}

/** Перевести ошибку getUserMedia в понятную CameraError. */
export function toCameraError(err) {
  if (err instanceof CameraError) return err;
  const name = (err && err.name) || '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return new CameraError('denied', undefined, err);
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return new CameraError('notFound', undefined, err);
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return new CameraError('busy', undefined, err);
    default:
      return new CameraError('failed', undefined, err);
  }
}

function constraintAttempts(facingMode) {
  return [
    { audio: false, video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } } },
    { audio: false, video: { facingMode: { ideal: facingMode } } },
    { audio: false, video: true },
  ];
}

// Ошибки, после которых стоит попробовать параметры попроще. Отказ в доступе не повторяем.
// NotReadable/Abort бывают на некоторых Android, когда камера не умеет запрошенное разрешение.
const RETRY_SIMPLER = new Set([
  'OverconstrainedError', 'ConstraintNotSatisfiedError', 'TypeError', 'NotReadableError', 'TrackStartError', 'AbortError',
]);

function abortError() {
  return new CameraError('aborted');
}

async function openStream(facingMode, signal) {
  let lastError = null;
  for (const constraints of constraintAttempts(facingMode)) {
    if (signal && signal.aborted) throw abortError();
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      // Экран закрыли, пока человек думал над разрешением: камеру сразу выключаем.
      if (signal && signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        throw abortError();
      }
      return stream;
    } catch (err) {
      if (err instanceof CameraError) throw err;
      lastError = err;
      if (!RETRY_SIMPLER.has(err && err.name)) break;
    }
  }
  throw toCameraError(lastError);
}

// Ждём первый настоящий кадр (readyState ≥ 2), а не только размеры: иначе первый снимок —
// чёрный прямоугольник.
function waitForVideo(video, timeoutMs = 6000, signal = null) {
  const ready = () => video.readyState >= 2 && video.videoWidth > 0;
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      if (ready()) {
        cleanup();
        resolve();
      }
    };
    const fail = () => {
      cleanup();
      reject(new CameraError('busy'));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(fail, timeoutMs);
    // Запасной опрос: некоторые WebView не присылают событий для потока камеры.
    const poll = setInterval(done, 200);
    const events = ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'resize', 'timeupdate'];
    function cleanup() {
      clearTimeout(timer);
      clearInterval(poll);
      for (const e of events) video.removeEventListener(e, done);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    for (const e of events) video.addEventListener(e, done);
    if (signal) signal.addEventListener('abort', onAbort);
    done();
  });
}

// Холст для чтения пикселей. OffscreenCanvas есть не везде с 2D-контекстом (старые iOS
// отдают null) — тогда обычный <canvas>.
function makeContext(width, height) {
  if (typeof OffscreenCanvas === 'function') {
    try {
      const off = new OffscreenCanvas(width, height);
      const ctx = off.getContext('2d', { willReadFrequently: true });
      if (ctx) return ctx;
    } catch { /* пробуем обычный холст */ }
  }
  if (typeof document === 'undefined') throw new CameraError('failed');
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new CameraError('failed');
  return ctx;
}

// Один <video> — одна камера: повторный startCamera выключает прежнюю.
const ACTIVE = new WeakMap();

/**
 * Включить камеру и показать её в <video>.
 * facingMode: 'environment' — основная (задняя) камера, 'user' — фронтальная.
 * onEnded — вызовется, если камеру отключили извне (другое приложение, система).
 * signal — AbortSignal экрана: когда он срабатывает, камера выключается. Если это случилось,
 * пока камера включалась (например, пока человек отвечал на запрос разрешения), промис
 * отклоняется с code 'aborted', а камера не остаётся включённой.
 */
export async function startCamera(video, { facingMode = 'environment', onEnded, signal } = {}) {
  if (!video) throw new TypeError('startCamera: нужен элемент <video>');
  if (isInsecure()) throw new CameraError('insecure');
  if (!isCameraSupported()) throw new CameraError('unsupported');
  if (signal && signal.aborted) throw abortError();

  const previous = ACTIVE.get(video);
  if (previous) previous.stop();

  const stream = await openStream(facingMode, signal);
  let stopped = false;
  // Пока ждали разрешения, на этом же <video> могли включить другую камеру.
  const other = ACTIVE.get(video);
  if (other) other.stop();

  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('muted', '');
  video.setAttribute('autoplay', '');
  video.playsInline = true;
  video.muted = true;
  video.autoplay = true;
  video.srcObject = stream;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const track of stream.getTracks()) track.stop();
    if (video.srcObject === stream) video.srcObject = null;
    if (ACTIVE.get(video) === handle) ACTIVE.delete(video);
  };
  const handle = { stop };
  ACTIVE.set(video, handle);
  if (signal) signal.addEventListener('abort', stop, { once: true });

  for (const track of stream.getVideoTracks()) {
    track.addEventListener('ended', () => {
      if (stopped) return;
      stop();
      if (typeof onEnded === 'function') onEnded(new CameraError('stopped'));
    });
  }

  try {
    const playing = video.play();
    if (playing && typeof playing.catch === 'function') {
      // Автозапуск без звука разрешён везде; если браузер всё же отказал — кадры
      // появятся после первого касания, ждём их ниже.
      playing.catch(() => {});
    }
    await waitForVideo(video, 6000, signal);
  } catch (err) {
    stop();
    throw toCameraError(err);
  }
  // Пока ждали первый кадр, камеру выключили (stop, signal или новый запуск на этом <video>).
  if (stopped) throw abortError();

  let ctx = null;
  const capture = () => {
    if (stopped) throw new CameraError('stopped');
    // Автозапуск могли запретить — снимок обычно делают по нажатию, тогда play() разрешён.
    if (video.paused && typeof video.play === 'function') {
      try {
        const p = video.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* кадр всё равно попробуем взять */ }
    }
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h || video.readyState < 2) throw new CameraError('notReady');
    if (!ctx || ctx.canvas.width !== w || ctx.canvas.height !== h) ctx = makeContext(w, h);
    ctx.drawImage(video, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };

  const track = stream.getVideoTracks()[0];
  const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};

  return {
    stop,
    capture,
    stream,
    facingMode: settings.facingMode || facingMode,
    get width() { return video.videoWidth; },
    get height() { return video.videoHeight; },
    get active() { return !stopped; },
  };
}

async function decodeWithBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return createImageBitmap(file);
  }
}

function decodeWithImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new CameraError('badImage'));
    };
    img.src = url;
  });
}

/**
 * Прочитать фото (File/Blob) в ImageData, уменьшив до maxSize по большей стороне.
 * Поворот из EXIF учитывается (снимки с телефона не лягут боком).
 */
export async function imageFileToImageData(file, maxSize = 900) {
  if (!file || typeof file.size !== 'number') throw new CameraError('notImage');
  if (file.type && !file.type.startsWith('image/')) throw new CameraError('notImage');
  let source = null;
  let width = 0;
  let height = 0;
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        source = await decodeWithBitmap(file);
        width = source.width;
        height = source.height;
      } catch {
        source = null;
      }
    }
    if (!source) {
      source = await decodeWithImage(file);
      width = source.naturalWidth;
      height = source.naturalHeight;
    }
    if (!width || !height) throw new CameraError('badImage');
    const limit = Math.max(1, Number(maxSize) || 900);
    const scale = Math.min(1, limit / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const ctx = makeContext(w, h);
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  } catch (err) {
    // Любая беда при чтении фото — понятное «не получилось открыть фото» (не про камеру).
    if (err instanceof CameraError && (err.code === 'badImage' || err.code === 'notImage')) throw err;
    throw new CameraError('badImage', undefined, err);
  } finally {
    if (source && typeof source.close === 'function') source.close();
  }
}

/**
 * Где в пикселях кадра находится квадрат-рамка, нарисованная поверх <video>.
 * Учитывает object-fit (cover, contain, fill) и зеркальное отображение (scaleX(-1)).
 * Возвращает {x, y, size} для sampleFace().
 */
export function elementRectInFrame(video, element) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const box = video.getBoundingClientRect();
  const el = element.getBoundingClientRect();
  if (!vw || !vh || !box.width || !box.height || !el.width || !el.height) {
    // Видео или рамка не на экране — берём центральный квадрат кадра.
    const size = Math.min(vw, vh) || 0;
    return { x: ((vw || 0) - size) / 2, y: ((vh || 0) - size) / 2, size };
  }
  const style = getComputedStyle(video);
  const fit = style.objectFit || 'contain';
  let sx = box.width / vw;
  let sy = box.height / vh;
  if (fit === 'cover') sx = sy = Math.max(sx, sy);
  else if (fit === 'contain') sx = sy = Math.min(sx, sy);
  else if (fit === 'scale-down') sx = sy = Math.min(1, sx, sy);
  else if (fit === 'none') sx = sy = 1;
  // Положение картинки внутри элемента (object-position по умолчанию — по центру).
  const offX = (box.width - vw * sx) / 2;
  const offY = (box.height - vh * sy) / 2;
  const mirrored = /matrix\(\s*-1/.test(style.transform || '');
  let left = el.left - box.left;
  if (mirrored) left = box.width - (left + el.width);
  const w = el.width / sx;
  const h = el.height / sy;
  const size = Math.min(w, h);
  // Если рамка не квадратная — квадрат по её центру.
  const x = (left - offX) / sx + (w - size) / 2;
  const y = (el.top - box.top - offY) / sy + (h - size) / 2;
  return { x, y, size };
}
