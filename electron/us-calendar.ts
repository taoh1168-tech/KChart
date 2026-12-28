/**
 * 纽交所（美股）交易日历：周末与全天休市日。
 * 只判断“是不是交易日”：提前收盘日（如感恩节次日、圣诞前夜）仍是交易日。
 * 日期统一用 UTC 零点毫秒表示，避免本机时区影响。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 纽交所临时休市日（非例行节假日，UTC 零点毫秒）。 */
const SPECIAL_CLOSURES = new Set<number>([
  Date.UTC(2001, 8, 11), // 9·11 事件
  Date.UTC(2001, 8, 12),
  Date.UTC(2001, 8, 13),
  Date.UTC(2001, 8, 14),
  Date.UTC(2004, 5, 11), // 里根国葬
  Date.UTC(2007, 0, 2), // 福特国葬
  Date.UTC(2012, 9, 29), // 飓风桑迪
  Date.UTC(2012, 9, 30),
  Date.UTC(2018, 11, 5), // 老布什国葬
  Date.UTC(2025, 0, 9), // 卡特国葬
]);

function utcMidnight(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day);
}

function weekday(dateMs: number): number {
  return new Date(dateMs).getUTCDay();
}

/** 某月第 n 个星期 weekdayIndex（0=周日 … 6=周六）。 */
function nthWeekday(year: number, month: number, weekdayIndex: number, n: number): number {
  const first = utcMidnight(year, month, 1);
  const offset = (weekdayIndex - weekday(first) + 7) % 7;
  return first + (offset + 7 * (n - 1)) * DAY_MS;
}

/** 某月最后一个星期 weekdayIndex（0=周日 … 6=周六）。 */
function lastWeekday(year: number, month: number, weekdayIndex: number): number {
  const last = utcMidnight(year, month + 1, 0);
  return last - ((weekday(last) - weekdayIndex + 7) % 7) * DAY_MS;
}

/** 公历复活节星期日（匿名格里高利算法），用来推算耶稣受难日。 */
function easterSunday(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utcMidnight(year, month, day);
}

/** 节假日落在周六时提前到周五休市、落在周日时顺延到周一休市（纽交所规则）。 */
function observed(dateMs: number): number {
  const wd = weekday(dateMs);
  if (wd === 6) {
    return dateMs - DAY_MS;
  }
  if (wd === 0) {
    return dateMs + DAY_MS;
  }
  return dateMs;
}

/** 某一年纽交所的全部例行全天休市日。 */
function holidaysOf(year: number): Set<number> {
  const days = new Set<number>();
  const newYear = utcMidnight(year, 1, 1);
  // 元旦例外：1 月 1 日是周六时不提前到周五休市，前一天照常交易。
  if (weekday(newYear) !== 6) {
    days.add(observed(newYear));
  }
  if (year >= 1998) {
    days.add(nthWeekday(year, 1, 1, 3)); // 马丁·路德·金日
  }
  days.add(nthWeekday(year, 2, 1, 3)); // 总统日（华盛顿诞辰）
  days.add(easterSunday(year) - 2 * DAY_MS); // 耶稣受难日
  days.add(lastWeekday(year, 5, 1)); // 阵亡将士纪念日
  if (year >= 2022) {
    days.add(observed(utcMidnight(year, 6, 19))); // 六月节
  }
  days.add(observed(utcMidnight(year, 7, 4))); // 独立日
  days.add(nthWeekday(year, 9, 1, 1)); // 劳动节
  days.add(nthWeekday(year, 11, 4, 4)); // 感恩节
  days.add(observed(utcMidnight(year, 12, 25))); // 圣诞节
  return days;
}

/** dateMs（UTC 零点毫秒）是不是美股交易日。 */
export function isUsTradingDay(dateMs: number): boolean {
  const wd = weekday(dateMs);
  if (wd === 0 || wd === 6) {
    return false;
  }
  if (SPECIAL_CLOSURES.has(dateMs)) {
    return false;
  }
  return !holidaysOf(new Date(dateMs).getUTCFullYear()).has(dateMs);
}

/** dateMs（UTC 零点毫秒）之前的上一个交易日，跳过周末与休市日。 */
export function previousUsTradingDay(dateMs: number): number {
  let cursor = dateMs - DAY_MS;
  while (!isUsTradingDay(cursor)) {
    cursor -= DAY_MS;
  }
  return cursor;
}
