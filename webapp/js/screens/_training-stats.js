// Статистика таймера по правилам WCA. Чистые функции без DOM: их импортирует экран
// таймера и тесты в Node (tests/training-timer.test.js).
//
// Сборка — { ms, scramble, at, penalty: null | '+2' | 'DNF' } (ключ хранилища 'times',
// массив от старых к новым). '+2' добавляет 2000 мс, 'DNF' — сборка не засчитана.
// Значение статистики: null — данных не хватает, Infinity — DNF, иначе миллисекунды.

/** Сколько сборок храним (самые новые). */
export const TIMES_LIMIT = 1000;
/** Осмотр по правилам WCA: до 15 с — без штрафа, до 17 с — +2, дольше — DNF. */
export const INSPECTION_MS = 15000;
export const INSPECTION_DNF_MS = 17000;

/** Время сборки с учётом штрафа: мс или Infinity для DNF (и для испорченной записи). */
export function effectiveMs(t) {
  if (!t || typeof t.ms !== 'number' || !Number.isFinite(t.ms) || t.ms < 0) return Infinity;
  if (t.penalty === 'DNF') return Infinity;
  if (t.penalty === '+2') return t.ms + 2000;
  return t.ms;
}

/** Округление до сотых секунды, как в протоколах WCA. */
export function roundCs(ms) {
  return Math.round(ms / 10) * 10;
}

/** Лучшая сборка (мс) или null, если засчитанных сборок нет. */
export function bestSingle(times) {
  let best = Infinity;
  for (const t of times || []) best = Math.min(best, effectiveMs(t));
  return Number.isFinite(best) ? best : null;
}

/** Сколько сборок отбрасывается с каждой стороны: 1 для 5 и 12 (5 % с округлением вверх). */
export function trimCount(n) {
  return Math.max(1, Math.ceil(n / 20));
}

/**
 * Среднее из n сборок, заканчивающихся перед индексом end (по умолчанию — последние n).
 * По правилам WCA: лучшая и худшая отбрасываются, DNF считается худшей; если DNF
 * больше, чем отбрасывается, — среднее тоже DNF (Infinity). Сборок меньше n → null.
 */
export function averageOf(times, n, end = (times || []).length) {
  const list = times || [];
  if (!Number.isInteger(n) || n < 3 || end < n || end > list.length) return null;
  const values = list.slice(end - n, end).map(effectiveMs).sort((a, b) => a - b);
  const trim = trimCount(n);
  const kept = values.slice(trim, n - trim);
  if (kept.some((v) => !Number.isFinite(v))) return Infinity;
  return roundCs(kept.reduce((s, v) => s + v, 0) / kept.length);
}

/** Лучшее среднее из n по всем окнам подряд: null — сборок меньше n, Infinity — все DNF. */
export function bestAverageOf(times, n) {
  const list = times || [];
  if (list.length < n) return null;
  let best = Infinity;
  for (let end = n; end <= list.length; end++) best = Math.min(best, averageOf(list, n, end));
  return best;
}

/** Среднее всех засчитанных сборок (DNF не участвуют) или null. */
export function meanOf(times) {
  const vals = (times || []).map(effectiveMs).filter(Number.isFinite);
  if (!vals.length) return null;
  return roundCs(vals.reduce((s, v) => s + v, 0) / vals.length);
}

/** Сводка для карточки статистики. */
export function summary(times) {
  const list = times || [];
  return {
    count: list.length,
    dnf: list.filter((t) => !Number.isFinite(effectiveMs(t))).length,
    best: bestSingle(list),
    ao5: averageOf(list, 5),
    ao12: averageOf(list, 12),
    bestAo5: bestAverageOf(list, 5),
    bestAo12: bestAverageOf(list, 12),
    mean: meanOf(list),
  };
}

/** 83456 → «1:23.45», 9870 → «9.87» (сотые отбрасываются, как у формата WCA для сборок). */
export function formatMs(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (!Number.isFinite(ms)) return 'DNF';
  const total = Math.max(0, Math.floor(ms / 10));
  const cs = total % 100;
  const s = Math.floor(total / 100) % 60;
  const m = Math.floor(total / 6000);
  const cc = String(cs).padStart(2, '0');
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}.${cc}` : `${s}.${cc}`;
}

/** Как показать одну сборку: «12.34», «14.34+» (со штрафом), «DNF». */
export function formatResult(t) {
  if (!t) return '—';
  if (t.penalty === 'DNF' || !Number.isFinite(effectiveMs(t))) return 'DNF';
  return formatMs(effectiveMs(t)) + (t.penalty === '+2' ? '+' : '');
}

/** Штраф за осмотр по его длительности: null, '+2' или 'DNF'. */
export function inspectionPenalty(elapsedMs) {
  if (!(elapsedMs > INSPECTION_MS)) return null;
  if (elapsedMs > INSPECTION_DNF_MS) return 'DNF';
  return '+2';
}

/** Проверка записи из хранилища (облако может прислать что угодно). */
export function isTimeRecord(t) {
  return Boolean(t) && typeof t === 'object' && !Array.isArray(t)
    && typeof t.ms === 'number' && Number.isFinite(t.ms) && t.ms >= 0
    && typeof t.at === 'number' && Number.isFinite(t.at)
    && (t.penalty === null || t.penalty === undefined || t.penalty === '+2' || t.penalty === 'DNF');
}

/** Время для записи: с точностью до сотых (вниз), как показывает таймер. */
export function toRecordMs(ms) {
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 10) * 10 : 0;
}

/** Новый список с добавленной сборкой (храним последние limit). */
export function addTime(times, rec, limit = TIMES_LIMIT) {
  return [...(times || []), rec].slice(-limit);
}

/** Новый список, где у сборки с отметкой at другой штраф. */
export function setPenalty(times, at, penalty) {
  const p = penalty === '+2' || penalty === 'DNF' ? penalty : null;
  return (times || []).map((t) => (t && t.at === at ? { ...t, penalty: p } : t));
}

/** Новый список без сборки с отметкой at. */
export function removeTime(times, at) {
  return (times || []).filter((t) => !(t && t.at === at));
}

/** Побит ли рекорд: rec — новая сборка, before — список до неё. */
export function isNewBest(before, rec) {
  const prev = bestSingle(before);
  const cur = effectiveMs(rec);
  return Number.isFinite(cur) && prev !== null && cur < prev;
}
