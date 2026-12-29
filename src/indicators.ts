/**
 * 指标运行时：Pine 风格的基础函数（ta.*）和输出声明。
 * 不依赖 DOM 或图表库。内置指标和以后 AI 翻译生成的指标都通过这里计算，
 * 再把输出声明交给图表层绘制。
 */

export interface IndicatorBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** 序列值。null 表示没有足够数据（对应 Pine 的 na）。 */
export type Series = Array<number | null>;

export interface IndicatorPoint {
  time: number;
  /** null 表示预热期，没有值。 */
  value: number | null;
  color?: string;
}

export type IndicatorPane = 'main' | 'sub';

export interface IndicatorSeriesDecl {
  id: string;
  title: string;
  type: 'line' | 'histogram';
  data: IndicatorPoint[];
  color?: string;
  width?: 1 | 2 | 3 | 4;
  dashed?: boolean;
  /** 副图固定价格范围（例如 RSI 固定在 0–100）。 */
  range?: { min: number; max: number };
}

export interface IndicatorLevel {
  price: number;
  color?: string;
  /** 默认虚线。 */
  dashed?: boolean;
  title?: string;
}

/** 指标输出声明：画在主图还是副图，有哪些线或柱，以及辅助水平线。 */
export interface IndicatorOutput {
  pane: IndicatorPane;
  series: IndicatorSeriesDecl[];
  levels?: IndicatorLevel[];
}

export interface IndicatorParam {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export type IndicatorParams = Record<string, number>;

/** 启用的指标及参数：key 是指标 id，值是该指标的参数（缺的项用默认值）。 */
export type IndicatorConfig = Record<string, IndicatorParams>;

export interface IndicatorDef {
  id: string;
  name: string;
  pane: IndicatorPane;
  params: IndicatorParam[];
  compute(bars: IndicatorBar[], params: IndicatorParams): IndicatorOutput;
}

/* ---------- 序列取值 ---------- */

function valueAt(series: Series, index: number): number {
  if (index < 0 || index >= series.length) {
    return NaN;
  }
  const v = series[index];
  return v === null || v === undefined || !Number.isFinite(v) ? NaN : v;
}

/* ---------- ta.* 基础函数 ---------- */

function sma(src: Series, length: number): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1 || n === 0) {
    return out;
  }
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    const add = valueAt(src, i);
    if (!Number.isNaN(add)) {
      sum += add;
      count += 1;
    }
    if (i >= len) {
      const drop = valueAt(src, i - len);
      if (!Number.isNaN(drop)) {
        sum -= drop;
        count -= 1;
      }
    }
    if (i >= len - 1) {
      out[i] = count === len ? sum / len : null;
    }
  }
  return out;
}

/** 指数移动平均：先用前 length 个值的简单平均做种子，再按 alpha = 2/(length+1) 递推。 */
function ema(src: Series, length: number): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1 || n === 0) {
    return out;
  }
  const seed = sma(src, len);
  const alpha = 2 / (len + 1);
  let prev = NaN;
  for (let i = 0; i < n; i += 1) {
    if (Number.isNaN(prev)) {
      const s = seed[i];
      if (s === null || s === undefined) {
        continue;
      }
      prev = s;
      out[i] = s;
      continue;
    }
    const v = valueAt(src, i);
    if (Number.isNaN(v)) {
      out[i] = prev;
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

/** Wilder 平滑（Pine 的 ta.rma）：用简单平均做种子，再按 alpha = 1/length 递推。 */
function rma(src: Series, length: number): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1 || n === 0) {
    return out;
  }
  const seed = sma(src, len);
  const alpha = 1 / len;
  let prev = NaN;
  for (let i = 0; i < n; i += 1) {
    if (Number.isNaN(prev)) {
      const s = seed[i];
      if (s === null || s === undefined) {
        continue;
      }
      prev = s;
      out[i] = s;
      continue;
    }
    const v = valueAt(src, i);
    if (Number.isNaN(v)) {
      out[i] = prev;
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

/** 总体标准差（和 Pine 的 ta.stdev 默认 biased=true 一致）。 */
function stdev(src: Series, length: number): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1 || n === 0) {
    return out;
  }
  for (let i = len - 1; i < n; i += 1) {
    let sum = 0;
    let ok = true;
    for (let j = i - len + 1; j <= i; j += 1) {
      const v = valueAt(src, j);
      if (Number.isNaN(v)) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (!ok) {
      continue;
    }
    const mean = sum / len;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j += 1) {
      const d = valueAt(src, j) - mean;
      sq += d * d;
    }
    out[i] = Math.sqrt(sq / len);
  }
  return out;
}

function highest(src: Series, length: number): Series {
  return windowExtreme(src, length, (a, b) => Math.max(a, b));
}

function lowest(src: Series, length: number): Series {
  return windowExtreme(src, length, (a, b) => Math.min(a, b));
}

function windowExtreme(src: Series, length: number, pick: (a: number, b: number) => number): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1 || n === 0) {
    return out;
  }
  for (let i = len - 1; i < n; i += 1) {
    let acc = NaN;
    for (let j = i - len + 1; j <= i; j += 1) {
      const v = valueAt(src, j);
      if (Number.isNaN(v)) {
        acc = NaN;
        break;
      }
      acc = Number.isNaN(acc) ? v : pick(acc, v);
    }
    if (!Number.isNaN(acc)) {
      out[i] = acc;
    }
  }
  return out;
}

function sum(src: Series, length: number): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1 || n === 0) {
    return out;
  }
  let acc = 0;
  let count = 0;
  for (let i = 0; i < n; i += 1) {
    const add = valueAt(src, i);
    if (!Number.isNaN(add)) {
      acc += add;
      count += 1;
    }
    if (i >= len) {
      const drop = valueAt(src, i - len);
      if (!Number.isNaN(drop)) {
        acc -= drop;
        count -= 1;
      }
    }
    if (i >= len - 1) {
      out[i] = count === len ? acc : null;
    }
  }
  return out;
}

/** 当前值减去 length 根之前的值。 */
function change(src: Series, length = 1): Series {
  const n = src.length;
  const out: Series = new Array<number | null>(n).fill(null);
  const len = Math.floor(length);
  if (len < 1) {
    return out;
  }
  for (let i = len; i < n; i += 1) {
    const cur = valueAt(src, i);
    const prev = valueAt(src, i - len);
    if (!Number.isNaN(cur) && !Number.isNaN(prev)) {
      out[i] = cur - prev;
    }
  }
  return out;
}

/** a 从下向上穿过 b。 */
function crossover(a: Series, b: Series): boolean[] {
  const n = Math.max(a.length, b.length);
  const out: boolean[] = new Array<boolean>(n).fill(false);
  for (let i = 1; i < n; i += 1) {
    const a0 = valueAt(a, i - 1);
    const b0 = valueAt(b, i - 1);
    const a1 = valueAt(a, i);
    const b1 = valueAt(b, i);
    out[i] = !Number.isNaN(a0) && !Number.isNaN(b0) && !Number.isNaN(a1) && !Number.isNaN(b1) && a0 <= b0 && a1 > b1;
  }
  return out;
}

/** a 从上向下穿过 b。 */
function crossunder(a: Series, b: Series): boolean[] {
  const n = Math.max(a.length, b.length);
  const out: boolean[] = new Array<boolean>(n).fill(false);
  for (let i = 1; i < n; i += 1) {
    const a0 = valueAt(a, i - 1);
    const b0 = valueAt(b, i - 1);
    const a1 = valueAt(a, i);
    const b1 = valueAt(b, i);
    out[i] = !Number.isNaN(a0) && !Number.isNaN(b0) && !Number.isNaN(a1) && !Number.isNaN(b1) && a0 >= b0 && a1 < b1;
  }
  return out;
}

/** 真实波幅：max(最高-最低, |最高-昨收|, |最低-昨收|)；第一根没有昨收，取最高-最低。 */
function tr(bars: IndicatorBar[]): Series {
  const out: Series = new Array<number | null>(bars.length).fill(null);
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    if (!bar) {
      continue;
    }
    const range = bar.high - bar.low;
    if (i === 0) {
      out[i] = range;
      continue;
    }
    const prevClose = bars[i - 1].close;
    out[i] = Math.max(range, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
  }
  return out;
}

function atr(bars: IndicatorBar[], length: number): Series {
  return rma(tr(bars), length);
}

/** 相对强弱：100 - 100 / (1 + 平均涨幅 / 平均跌幅)。 */
function rsi(src: Series, length: number): Series {
  const n = src.length;
  const gains: Series = new Array<number | null>(n).fill(null);
  const losses: Series = new Array<number | null>(n).fill(null);
  for (let i = 1; i < n; i += 1) {
    const cur = valueAt(src, i);
    const prev = valueAt(src, i - 1);
    if (Number.isNaN(cur) || Number.isNaN(prev)) {
      continue;
    }
    const diff = cur - prev;
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }
  const up = rma(gains, length);
  const down = rma(losses, length);
  const out: Series = new Array<number | null>(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const u = up[i];
    const d = down[i];
    if (u === null || u === undefined || d === null || d === undefined) {
      continue;
    }
    if (d === 0) {
      out[i] = u === 0 ? null : 100;
    } else {
      out[i] = 100 - 100 / (1 + u / d);
    }
  }
  return out;
}

interface MacdResult {
  macd: Series;
  signal: Series;
  hist: Series;
}

function macd(src: Series, fast: number, slow: number, signalLength: number): MacdResult {
  const fastMa = ema(src, fast);
  const slowMa = ema(src, slow);
  const n = src.length;
  const macdLine: Series = new Array<number | null>(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const f = fastMa[i];
    const s = slowMa[i];
    if (f === null || f === undefined || s === null || s === undefined) {
      continue;
    }
    macdLine[i] = f - s;
  }
  const signalLine = ema(macdLine, signalLength);
  const hist: Series = new Array<number | null>(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const m = macdLine[i];
    const s = signalLine[i];
    if (m === null || m === undefined || s === null || s === undefined) {
      continue;
    }
    hist[i] = m - s;
  }
  return { macd: macdLine, signal: signalLine, hist };
}

interface BollingerResult {
  middle: Series;
  upper: Series;
  lower: Series;
}

function bollinger(src: Series, length: number, mult: number): BollingerResult {
  const middle = sma(src, length);
  const dev = stdev(src, length);
  const n = src.length;
  const upper: Series = new Array<number | null>(n).fill(null);
  const lower: Series = new Array<number | null>(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const m = middle[i];
    const d = dev[i];
    if (m === null || m === undefined || d === null || d === undefined) {
      continue;
    }
    upper[i] = m + mult * d;
    lower[i] = m - mult * d;
  }
  return { middle, upper, lower };
}

/* ---------- 价格序列 ---------- */

function pickSeries(bars: IndicatorBar[], pick: (bar: IndicatorBar) => number): Series {
  return bars.map((bar) => {
    const v = pick(bar);
    return Number.isFinite(v) ? v : null;
  });
}

function close(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => bar.close);
}

function open(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => bar.open);
}

function high(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => bar.high);
}

function low(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => bar.low);
}

function volume(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => bar.volume);
}

function hl2(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => (bar.high + bar.low) / 2);
}

function hlc3(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => (bar.high + bar.low + bar.close) / 3);
}

function ohlc4(bars: IndicatorBar[]): Series {
  return pickSeries(bars, (bar) => (bar.open + bar.high + bar.low + bar.close) / 4);
}

/** 给 AI 翻译和自定义指标用的函数集合，命名与 Pine 的 ta.* 对应。 */
export const ta = {
  sma,
  ema,
  rma,
  stdev,
  highest,
  lowest,
  sum,
  change,
  crossover,
  crossunder,
  tr,
  atr,
  rsi,
  macd,
  bollinger,
  close,
  open,
  high,
  low,
  volume,
  hl2,
  hlc3,
  ohlc4,
};

/* ---------- 输出转换 ---------- */

function toPoints(
  bars: IndicatorBar[],
  values: Series,
  colorOf?: (index: number, value: number) => string | undefined,
): IndicatorPoint[] {
  const count = Math.min(bars.length, values.length);
  const out: IndicatorPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const value = values[i];
    if (value === null || value === undefined || !Number.isFinite(value)) {
      out.push({ time: bars[i].time, value: null });
      continue;
    }
    const color = colorOf ? colorOf(i, value) : undefined;
    out.push(color ? { time: bars[i].time, value, color } : { time: bars[i].time, value });
  }
  return out;
}

/* ---------- 内置指标 ---------- */

const COLOR_MA = '#f6c453';
const COLOR_EMA = '#4c8dff';
const COLOR_BOLL_MID = '#c4a8ff';
const COLOR_BOLL_BAND = '#63d6e8';
const COLOR_RSI = '#c4a8ff';
const COLOR_MACD = '#4c8dff';
const COLOR_MACD_SIGNAL = '#f6c453';
const COLOR_ATR = '#ff9f43';

const HIST_UP_STRONG = 'rgba(38, 166, 154, 0.9)';
const HIST_UP_WEAK = 'rgba(38, 166, 154, 0.45)';
const HIST_DOWN_STRONG = 'rgba(239, 83, 80, 0.9)';
const HIST_DOWN_WEAK = 'rgba(239, 83, 80, 0.45)';

/** MACD 柱颜色：零轴上方为绿、下方为红；柱子变长用深色，变短用浅色。 */
function macdHistColor(index: number, value: number, hist: Series): string {
  let prev: number | null = null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const v = hist[i];
    if (v !== null && v !== undefined && Number.isFinite(v)) {
      prev = v;
      break;
    }
  }
  if (value >= 0) {
    return prev !== null && value < prev ? HIST_UP_WEAK : HIST_UP_STRONG;
  }
  return prev !== null && value > prev ? HIST_DOWN_WEAK : HIST_DOWN_STRONG;
}

const DEF_MA: IndicatorDef = {
  id: 'ma',
  name: 'MA 移动平均',
  pane: 'main',
  params: [{ key: 'period', label: '周期', min: 1, max: 500, step: 1, default: 20 }],
  compute(bars, params) {
    const period = params.period;
    const line = sma(close(bars), period);
    return {
      pane: 'main',
      series: [
        {
          id: 'ma',
          title: `MA ${period}`,
          type: 'line',
          color: COLOR_MA,
          width: 1,
          data: toPoints(bars, line),
        },
      ],
    };
  },
};

const DEF_EMA: IndicatorDef = {
  id: 'ema',
  name: 'EMA 指数移动平均',
  pane: 'main',
  params: [{ key: 'period', label: '周期', min: 1, max: 500, step: 1, default: 20 }],
  compute(bars, params) {
    const period = params.period;
    const line = ema(close(bars), period);
    return {
      pane: 'main',
      series: [
        {
          id: 'ema',
          title: `EMA ${period}`,
          type: 'line',
          color: COLOR_EMA,
          width: 1,
          data: toPoints(bars, line),
        },
      ],
    };
  },
};

const DEF_BOLL: IndicatorDef = {
  id: 'boll',
  name: 'BOLL 布林带',
  pane: 'main',
  params: [
    { key: 'period', label: '周期', min: 2, max: 500, step: 1, default: 20 },
    { key: 'mult', label: '倍数', min: 0.1, max: 10, step: 0.1, default: 2 },
  ],
  compute(bars, params) {
    const period = params.period;
    const mult = params.mult;
    const src = close(bars);
    const { middle, upper, lower } = bollinger(src, period, mult);
    return {
      pane: 'main',
      series: [
        {
          id: 'boll-mid',
          title: `BOLL ${period} 中轨`,
          type: 'line',
          color: COLOR_BOLL_MID,
          width: 1,
          dashed: true,
          data: toPoints(bars, middle),
        },
        {
          id: 'boll-upper',
          title: '上轨',
          type: 'line',
          color: COLOR_BOLL_BAND,
          width: 1,
          data: toPoints(bars, upper),
        },
        {
          id: 'boll-lower',
          title: '下轨',
          type: 'line',
          color: COLOR_BOLL_BAND,
          width: 1,
          data: toPoints(bars, lower),
        },
      ],
    };
  },
};

const DEF_RSI: IndicatorDef = {
  id: 'rsi',
  name: 'RSI 相对强弱',
  pane: 'sub',
  params: [{ key: 'period', label: '周期', min: 1, max: 200, step: 1, default: 14 }],
  compute(bars, params) {
    const period = params.period;
    const line = rsi(close(bars), period);
    return {
      pane: 'sub',
      series: [
        {
          id: 'rsi',
          title: `RSI ${period}`,
          type: 'line',
          color: COLOR_RSI,
          width: 1,
          range: { min: 0, max: 100 },
          data: toPoints(bars, line),
        },
      ],
      levels: [
        { price: 70, color: 'rgba(239, 83, 80, 0.6)', dashed: true },
        { price: 50, color: 'rgba(139, 155, 184, 0.35)', dashed: true },
        { price: 30, color: 'rgba(38, 166, 154, 0.6)', dashed: true },
      ],
    };
  },
};

const DEF_MACD: IndicatorDef = {
  id: 'macd',
  name: 'MACD',
  pane: 'sub',
  params: [
    { key: 'fast', label: '快线', min: 1, max: 200, step: 1, default: 12 },
    { key: 'slow', label: '慢线', min: 1, max: 200, step: 1, default: 26 },
    { key: 'signal', label: '信号', min: 1, max: 100, step: 1, default: 9 },
  ],
  compute(bars, params) {
    const { macd: macdLine, signal, hist } = macd(close(bars), params.fast, params.slow, params.signal);
    return {
      pane: 'sub',
      series: [
        {
          id: 'macd-hist',
          title: 'MACD 柱',
          type: 'histogram',
          data: toPoints(bars, hist, (index, value) => macdHistColor(index, value, hist)),
        },
        {
          id: 'macd',
          title: 'MACD',
          type: 'line',
          color: COLOR_MACD,
          width: 1,
          data: toPoints(bars, macdLine),
        },
        {
          id: 'macd-signal',
          title: '信号线',
          type: 'line',
          color: COLOR_MACD_SIGNAL,
          width: 1,
          data: toPoints(bars, signal),
        },
      ],
    };
  },
};

const DEF_ATR: IndicatorDef = {
  id: 'atr',
  name: 'ATR 平均真实波幅',
  pane: 'sub',
  params: [{ key: 'period', label: '周期', min: 1, max: 200, step: 1, default: 14 }],
  compute(bars, params) {
    const period = params.period;
    const line = atr(bars, period);
    return {
      pane: 'sub',
      series: [
        {
          id: 'atr',
          title: `ATR ${period}`,
          type: 'line',
          color: COLOR_ATR,
          width: 1,
          data: toPoints(bars, line),
        },
      ],
    };
  },
};

export const BUILTIN_INDICATORS: IndicatorDef[] = [DEF_MA, DEF_EMA, DEF_BOLL, DEF_RSI, DEF_MACD, DEF_ATR];

export function indicatorDef(id: string): IndicatorDef | undefined {
  return BUILTIN_INDICATORS.find((def) => def.id === id);
}

export function defaultParams(def: Pick<IndicatorDef, 'params'>): IndicatorParams {
  const out: IndicatorParams = {};
  for (const param of def.params) {
    out[param.key] = param.default;
  }
  return out;
}

/** 合并用户给的参数：缺省用默认值，超出范围的夹到上下限，非数字回退到默认值。 */
export function resolveParams(def: Pick<IndicatorDef, 'params'>, given?: IndicatorParams): IndicatorParams {
  const out = defaultParams(def);
  if (!given) {
    return out;
  }
  for (const param of def.params) {
    const raw = given[param.key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      continue;
    }
    out[param.key] = Math.min(param.max, Math.max(param.min, raw));
  }
  return out;
}

/** 计算一个内置指标。找不到 id 时返回 null。 */
export function computeIndicator(
  id: string,
  bars: IndicatorBar[],
  params?: IndicatorParams,
): IndicatorOutput | null {
  const def = indicatorDef(id);
  if (!def) {
    return null;
  }
  return def.compute(bars, resolveParams(def, params));
}

/* ---------- 外部指标（AI 生成）的参数和输出校验 ---------- */

/** 外部（AI 生成）指标代码里不允许出现的全局接口和关键字。计算线程和主线程共用这份名单。 */
export const FORBIDDEN_IN_CODE =
  /\b(fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|indexedDB|caches|require|import|eval|Function|setTimeout|setInterval|setImmediate|postMessage|window|document|process|globalThis|self|localStorage|sessionStorage|navigator|WebAssembly|SharedWorker|Worker)\b/;

const MAX_PARAM_DEFS = 8;
const MAX_OUTPUT_SERIES = 8;
const MAX_OUTPUT_LEVELS = 10;
const PARAM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,30}$/;
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|[a-zA-Z]{3,20})$/;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 把外部（AI 生成）的参数定义清洗成可用结构，不合法的条目直接丢掉。 */
export function sanitizeParamDefs(raw: unknown): IndicatorParam[] {
  const out: IndicatorParam[] = [];
  if (!Array.isArray(raw)) {
    return out;
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_PARAM_DEFS) {
      break;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const p = item as Record<string, unknown>;
    const key = typeof p.key === 'string' ? p.key.trim() : '';
    if (!PARAM_KEY_RE.test(key) || seen.has(key)) {
      continue;
    }
    let min = finite(p.min) ? p.min : 0;
    let max = finite(p.max) ? p.max : 1_000_000_000;
    if (max < min) {
      const swap = min;
      min = max;
      max = swap;
    }
    if (max - min > 1_000_000_000) {
      max = min + 1_000_000_000;
    }
    const step = finite(p.step) && p.step > 0 ? p.step : 1;
    const rawDefault = finite(p.default) ? p.default : min;
    const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim().slice(0, 24) : key;
    seen.add(key);
    out.push({
      key,
      label,
      min,
      max,
      step,
      default: Math.min(max, Math.max(min, rawDefault)),
    });
  }
  return out;
}

export type OutputValidation =
  | { ok: true; output: IndicatorOutput }
  | { ok: false; error: string };

/**
 * 校验并清洗外部指标（AI 生成）的运行结果：
 * 只接受合法的 pane、series、levels 字段，数据必须和 K 线逐根对齐，数值必须是有限数字或 null。
 */
export function validateIndicatorOutput(raw: unknown, bars: readonly IndicatorBar[]): OutputValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'compute 没有返回输出对象' };
  }
  if (typeof (raw as { then?: unknown }).then === 'function') {
    return { ok: false, error: 'compute 必须是同步函数，不能返回 Promise' };
  }
  const obj = raw as Record<string, unknown>;
  const pane = obj.pane === 'main' || obj.pane === 'sub' ? obj.pane : null;
  if (!pane) {
    return { ok: false, error: 'pane 必须是 "main" 或 "sub"' };
  }
  if (!Array.isArray(obj.series) || obj.series.length === 0) {
    return { ok: false, error: 'series 必须是非空数组' };
  }
  if (obj.series.length > MAX_OUTPUT_SERIES) {
    return { ok: false, error: `series 最多 ${MAX_OUTPUT_SERIES} 条，实际 ${obj.series.length} 条` };
  }
  const series: IndicatorSeriesDecl[] = [];
  const usedIds = new Set<string>();
  for (let si = 0; si < obj.series.length; si += 1) {
    const item = obj.series[si];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `series[${si}] 不是对象` };
    }
    const r = item as Record<string, unknown>;
    const type = r.type === 'line' || r.type === 'histogram' ? r.type : null;
    if (!type) {
      return { ok: false, error: `series[${si}].type 必须是 "line" 或 "histogram"` };
    }
    let id = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 40) : `s${si + 1}`;
    while (usedIds.has(id)) {
      id = `${id}_${si + 1}`;
    }
    usedIds.add(id);
    if (!Array.isArray(r.data)) {
      return { ok: false, error: `series[${si}].data 必须是数组` };
    }
    if (r.data.length !== bars.length) {
      return {
        ok: false,
        error: `series[${si}].data 长度 ${r.data.length} 与 K 线数量 ${bars.length} 不一致`,
      };
    }
    const data: IndicatorPoint[] = new Array<IndicatorPoint>(bars.length);
    for (let i = 0; i < bars.length; i += 1) {
      const point = r.data[i];
      if (!point || typeof point !== 'object' || Array.isArray(point)) {
        return { ok: false, error: `series[${si}].data[${i}] 不是对象` };
      }
      const pr = point as Record<string, unknown>;
      if (pr.time !== bars[i].time) {
        return { ok: false, error: `series[${si}].data[${i}].time 与 K 线时间不一致` };
      }
      const value = pr.value;
      if (value === null || value === undefined) {
        data[i] = { time: bars[i].time, value: null };
        continue;
      }
      if (!finite(value)) {
        return { ok: false, error: `series[${si}].data[${i}].value 必须是有限数字或 null` };
      }
      if (typeof pr.color === 'string' && COLOR_RE.test(pr.color)) {
        data[i] = { time: bars[i].time, value, color: pr.color };
      } else {
        data[i] = { time: bars[i].time, value };
      }
    }
    const decl: IndicatorSeriesDecl = {
      id,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 40) : id,
      type,
      data,
    };
    if (typeof r.color === 'string' && COLOR_RE.test(r.color)) {
      decl.color = r.color;
    }
    if (finite(r.width) && r.width >= 1 && r.width <= 4) {
      decl.width = Math.round(r.width) as 1 | 2 | 3 | 4;
    }
    if (r.dashed === true) {
      decl.dashed = true;
    }
    if (r.range && typeof r.range === 'object' && !Array.isArray(r.range)) {
      const range = r.range as Record<string, unknown>;
      if (finite(range.min) && finite(range.max) && range.max > range.min && range.max - range.min <= 1_000_000_000) {
        decl.range = { min: range.min, max: range.max };
      }
    }
    series.push(decl);
  }
  const levels: IndicatorLevel[] = [];
  if (Array.isArray(obj.levels)) {
    for (const item of obj.levels.slice(0, MAX_OUTPUT_LEVELS)) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        continue;
      }
      const lr = item as Record<string, unknown>;
      if (!finite(lr.price)) {
        continue;
      }
      const level: IndicatorLevel = { price: lr.price };
      if (typeof lr.color === 'string' && COLOR_RE.test(lr.color)) {
        level.color = lr.color;
      }
      if (lr.dashed === false) {
        level.dashed = false;
      }
      if (typeof lr.title === 'string' && lr.title.trim()) {
        level.title = lr.title.trim().slice(0, 24);
      }
      levels.push(level);
    }
  }
  const output: IndicatorOutput = { pane, series };
  if (levels.length > 0) {
    output.levels = levels;
  }
  return { ok: true, output };
}
