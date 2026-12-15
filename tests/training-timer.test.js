// Статистика таймера по правилам WCA (webapp/js/screens/_training-stats.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  effectiveMs, roundCs, bestSingle, averageOf, bestAverageOf, meanOf, summary, formatMs, formatResult,
  inspectionPenalty, isTimeRecord, addTime, setPenalty, removeTime, isNewBest, trimCount, TIMES_LIMIT,
  toRecordMs,
} from '../webapp/js/screens/_training-stats.js';

let clock = 1_700_000_000_000;
const t = (ms, penalty = null) => ({ ms, scramble: "R U R' U'", at: clock++, penalty });

test('effectiveMs: +2 добавляет 2000 мс, DNF и испорченные записи — Infinity', () => {
  assert.equal(effectiveMs(t(10000)), 10000);
  assert.equal(effectiveMs(t(10000, '+2')), 12000);
  assert.equal(effectiveMs(t(10000, 'DNF')), Infinity);
  assert.equal(effectiveMs(null), Infinity);
  assert.equal(effectiveMs({ ms: 'x' }), Infinity);
  assert.equal(effectiveMs({ ms: -5 }), Infinity);
});

test('roundCs и formatMs: округление до сотых и формат как у WCA', () => {
  assert.equal(roundCs(12344), 12340);
  assert.equal(roundCs(12345), 12350);
  assert.equal(formatMs(9870), '9.87');
  assert.equal(formatMs(83456), '1:23.45');
  assert.equal(formatMs(60000), '1:00.00');
  assert.equal(formatMs(0), '0.00');
  assert.equal(formatMs(null), '—');
  assert.equal(formatMs(Infinity), 'DNF');
});

test('formatResult: штраф виден', () => {
  assert.equal(formatResult(t(10000)), '10.00');
  assert.equal(formatResult(t(10000, '+2')), '12.00+');
  assert.equal(formatResult(t(10000, 'DNF')), 'DNF');
  assert.equal(formatResult(null), '—');
});

test('bestSingle: лучшая засчитанная, DNF не считается', () => {
  assert.equal(bestSingle([]), null);
  assert.equal(bestSingle([t(5000, 'DNF')]), null);
  assert.equal(bestSingle([t(12000), t(9000, '+2'), t(10500), t(3000, 'DNF')]), 10500);
});

test('trimCount: для 5 и 12 отбрасывается по одной сборке', () => {
  assert.equal(trimCount(5), 1);
  assert.equal(trimCount(12), 1);
  assert.equal(trimCount(50), 3);
  assert.equal(trimCount(100), 5);
});

test('averageOf 5: без лучшей и худшей', () => {
  const list = [t(10000), t(12000), t(8000), t(11000), t(20000)];
  // отбрасываем 8.00 и 20.00 → (10 + 12 + 11) / 3 = 11.00
  assert.equal(averageOf(list, 5), 11000);
  assert.equal(averageOf(list.slice(0, 4), 5), null, 'меньше 5 сборок — среднего нет');
});

test('averageOf 5: округление до сотых', () => {
  const list = [t(10000), t(10010), t(10020), t(1000), t(99999)];
  // (10.00 + 10.01 + 10.02) / 3 = 10.01
  assert.equal(averageOf(list, 5), 10010);
  const odd = [t(10000), t(10000), t(10001), t(1), t(99999)];
  // 30001 / 3 = 10000.33 → 10000
  assert.equal(averageOf(odd, 5), 10000);
});

test('averageOf 5: один DNF — худшая и отбрасывается', () => {
  const list = [t(10000), t(12000, 'DNF'), t(8000), t(11000), t(9000)];
  // отбрасываем 8.00 и DNF → (10 + 11 + 9) / 3 = 10.00
  assert.equal(averageOf(list, 5), 10000);
});

test('averageOf 5: два DNF — среднее DNF', () => {
  const list = [t(10000), t(12000, 'DNF'), t(8000), t(11000, 'DNF'), t(9000)];
  assert.equal(averageOf(list, 5), Infinity);
  assert.equal(formatMs(averageOf(list, 5)), 'DNF');
});

test('averageOf 5: +2 добавляет 2 секунды и может сменить худшую', () => {
  const list = [t(10000), t(11000, '+2'), t(9000), t(12000), t(10500)];
  // эффективно: 10, 13, 9, 12, 10.5 → без 9 и 13 → (10 + 12 + 10.5) / 3 = 10.83
  assert.equal(averageOf(list, 5), 10830);
});

test('averageOf берёт последние n сборок', () => {
  const list = [t(50000), t(10000), t(10000), t(10000), t(10000), t(10000)];
  assert.equal(averageOf(list, 5), 10000);
  assert.equal(averageOf(list, 5, 5), 10000, 'окно 0…4: без 50.00 и одной 10.00');
});

test('averageOf 12: отбрасывается по одной, 2 DNF → DNF', () => {
  const list = [];
  for (let i = 1; i <= 12; i++) list.push(t(i * 1000));
  // без 1 и 12 → (2 + … + 11) / 10 = 6.5
  assert.equal(averageOf(list, 12), 6500);
  list[3] = { ...list[3], penalty: 'DNF' };
  // DNF (было 4) — худшая, отбрасывается; 12 остаётся: (2+3+5+…+12)/10 = 7.3
  assert.equal(averageOf(list, 12), 7300);
  list[7] = { ...list[7], penalty: 'DNF' };
  assert.equal(averageOf(list, 12), Infinity);
});

test('bestAverageOf: лучшее окно', () => {
  const list = [t(20000), t(20000), t(20000), t(20000), t(20000), t(10000), t(10000), t(10000), t(10000)];
  assert.equal(bestAverageOf(list, 5), 10000);
  assert.equal(bestAverageOf(list.slice(0, 4), 5), null);
  const dnfs = [t(1, 'DNF'), t(1, 'DNF'), t(1, 'DNF'), t(1, 'DNF'), t(1, 'DNF')];
  assert.equal(bestAverageOf(dnfs, 5), Infinity);
});

test('meanOf: среднее всех без DNF', () => {
  assert.equal(meanOf([]), null);
  assert.equal(meanOf([t(1000, 'DNF')]), null);
  assert.equal(meanOf([t(10000), t(11000, '+2'), t(5000, 'DNF')]), 11500);
});

test('summary: всё вместе', () => {
  const list = [t(10000), t(12000), t(8000), t(11000), t(20000, 'DNF')];
  const s = summary(list);
  assert.equal(s.count, 5);
  assert.equal(s.dnf, 1);
  assert.equal(s.best, 8000);
  assert.equal(s.ao5, 11000);
  assert.equal(s.ao12, null);
  assert.equal(s.bestAo5, 11000);
  assert.equal(s.mean, 10250);
  const empty = summary([]);
  assert.deepEqual(empty, { count: 0, dnf: 0, best: null, ao5: null, ao12: null, bestAo5: null, bestAo12: null, mean: null });
});

test('inspectionPenalty: 15 с — без штрафа, до 17 с — +2, дольше — DNF', () => {
  assert.equal(inspectionPenalty(0), null);
  assert.equal(inspectionPenalty(15000), null);
  assert.equal(inspectionPenalty(15001), '+2');
  assert.equal(inspectionPenalty(17000), '+2');
  assert.equal(inspectionPenalty(17001), 'DNF');
  assert.equal(inspectionPenalty(NaN), null);
});

test('список: добавить (не больше 1000), штраф, удалить; записи из облака проверяются', () => {
  let list = [];
  for (let i = 0; i < TIMES_LIMIT + 5; i++) list = addTime(list, t(1000 + i));
  assert.equal(list.length, TIMES_LIMIT);
  assert.equal(list[0].ms, 1005, 'старые сборки уходят первыми');
  const at = list[10].at;
  const withPen = setPenalty(list, at, '+2');
  assert.equal(withPen[10].penalty, '+2');
  assert.equal(list[10].penalty, null, 'исходный список не меняется');
  assert.equal(setPenalty(withPen, at, 'nonsense')[10].penalty, null);
  const removed = removeTime(list, at);
  assert.equal(removed.length, TIMES_LIMIT - 1);
  assert.ok(!removed.some((x) => x.at === at));
  assert.ok(isTimeRecord(t(1)));
  assert.ok(!isTimeRecord({ ms: 1 }));
  assert.ok(!isTimeRecord({ ms: 1, at: 2, penalty: '+3' }));
  assert.ok(!isTimeRecord(null));
  assert.ok(!isTimeRecord({ ms: -5, at: 2 }), 'отрицательное время — испорченная запись');
  assert.ok(!isTimeRecord({ ms: 1, at: NaN }), 'время сборки без даты нельзя ни удалить, ни отметить');
  assert.ok(!isTimeRecord({ ms: 1, at: Infinity }));
  assert.ok(!isTimeRecord([1, 2]));
  assert.ok(isTimeRecord({ ms: 0, at: 5, penalty: 'DNF' }), 'DNF за осмотр (без времени) — нормальная запись');
});

test('toRecordMs: сохраняем сотые (вниз), как на экране — одна сборка и её среднее совпадают', () => {
  assert.equal(toRecordMs(785.4), 780);
  assert.equal(toRecordMs(12349.9), 12340);
  assert.equal(toRecordMs(10), 10);
  assert.equal(toRecordMs(-3), 0);
  assert.equal(toRecordMs(NaN), 0);
  const one = [t(toRecordMs(785.4))];
  assert.equal(formatMs(meanOf(one)), formatMs(bestSingle(one)));
});

test('isNewBest: только если побит прежний рекорд', () => {
  assert.equal(isNewBest([], t(9000)), false, 'первая сборка — не рекорд');
  assert.equal(isNewBest([t(10000)], t(9000)), true);
  assert.equal(isNewBest([t(10000)], t(9000, '+2')), false);
  assert.equal(isNewBest([t(10000)], t(1000, 'DNF')), false);
  assert.equal(isNewBest([t(10000, 'DNF')], t(20000)), false, 'прежних засчитанных нет');
});
