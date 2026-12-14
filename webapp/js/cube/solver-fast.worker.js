// Модульный Web Worker для короткого решения: таблицы строятся и решение ищется в фоне,
// интерфейс не подвисает. Таблицы строятся один раз — при первом задании.
//
// Сообщения:
//   → { id, state, options }   ← { id, moves } | { id, error, code }
//   → { id, warmup: true }     ← { id, ready: true }   (заранее построить таблицы)

import { initFast, solveFast } from './solver-fast.js';

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const { id } = data;
  try {
    if (data.warmup) {
      initFast();
      self.postMessage({ id, ready: true });
      return;
    }
    const moves = solveFast(data.state, data.options || {});
    self.postMessage({ id, moves });
  } catch (err) {
    self.postMessage({
      id,
      error: (err && err.message) || 'Не получилось найти решение. Попробуйте ещё раз.',
      code: (err && err.code) || null,
    });
  }
});
