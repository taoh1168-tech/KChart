import fs from 'node:fs';
import path from 'node:path';
import { AlpacaRest, loadAlpacaConfigResult } from './alpaca.js';
import type { AlpacaBar, AlpacaConfig } from './alpaca.js';
import { TiingoError, TiingoRest, loadTiingoConfigResult } from './tiingo.js';
import type { TiingoBar, TiingoConfig } from './tiingo.js';
import { MassiveError, MassiveRest, loadMassiveConfigResult } from './massive.js';
import type { MassiveBar, MassiveConfig } from './massive.js';
import { isUsTradingDay, previousUsTradingDay } from './us-calendar.js';
import type { BarInput, MarketStore } from './market-store.js';

export type ProviderState = 'unconfigured' | 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface ProviderStatus {
  state: ProviderState;
  /** 状态栏用的一句话状态。 */
  text: string;
  /** 出现问题时的可操作指引；正常时为空字符串。 */
  hint: string;
  /** 能接收实时 K 线的代码（按自选顺序前 30 个）。 */
  liveSymbols: string[];
  /** 实时订阅上限。 */
  maxLive: number;
}

export const MARKET_CHANNELS = {
  bar: 'kchart:bar',
  refreshed: 'kchart:bars-refreshed',
  status: 'kchart:provider-status',
} as const;

const BACKFILL_DAYS = 7;
const DAILY_BACKFILL_DAYS = 5 * 365;
const DAILY_BACKFILL_RETRY_MS = 10 * 60 * 1000;
const SIP_LAG_MS = 16 * 60 * 1000;
const RECONNECT_MAX_MS = 30_000;
const BACKFILL_RETRY_MS = 30_000;
const MAX_STREAM_SYMBOLS = 30;
const SOURCE_SIP = 'alpaca_sip';
const SOURCE_IEX = 'alpaca_iex';
const SOURCE_TIINGO_DERIVED = 'tiingo_24x5';
const SOURCE_TIINGO_IEX = 'tiingo_iex';
// Tiingo Starter 限额（docs/data-source-plan.md）：50 次/时、500 个代码/月。
const TIINGO_HOURLY_LIMIT = 50;
const TIINGO_MONTHLY_SYMBOLS = 500;
// 同一代码在这段时间内不重复拉取，避免浪费额度。
const TIINGO_COOLDOWN_MS = 30 * 60 * 1000;
const SOURCE_MASSIVE = 'massive_sip';
// Massive Basic 限额 5 次/分：每次请求至少间隔 12.5 秒（≤4.8 次/分）。测试可用环境变量缩短。
const MASSIVE_MIN_INTERVAL_MS = (() => {
  const raw = Number(process.env.KCHART_MASSIVE_MIN_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= 0 && process.env.KCHART_MASSIVE_MIN_INTERVAL_MS !== undefined
    ? raw
    : 12_500;
})();
const MASSIVE_RATE_RETRY_MS = 60 * 1000;
const MASSIVE_FORBIDDEN_RETRY_MS = 15 * 60 * 1000;
const MASSIVE_NETWORK_RETRY_MS = 5 * 60 * 1000;
const MASSIVE_MAX_RETRIES = 3;
// 计划回补日返回 0 根（临时休市）时，最多再往前找几个交易日（共 1 + 此数值 次请求）。9·11 连续 4 个交易日休市是最长的临时休市。
const MASSIVE_EMPTY_LOOKBACK_DAYS = 4;
// 美东时间每天 20:15（夏/冬令时由时区自动处理）。
const EASTERN_CUTOFF_MINUTES = 20 * 60 + 15;

type Notify = (channel: string, payload: unknown) => void;

interface TiingoUsage {
  hour: string;
  hourCount: number;
  month: string;
  symbols: string[];
  lastFetch: Record<string, number>;
}

interface MassiveState {
  date: string;
  done: string[];
}

const EASTERN_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function easternClock(now: Date): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const map: Record<string, number> = {};
  for (const part of EASTERN_CLOCK.formatToParts(now)) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: (map.hour ?? 0) % 24,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/**
 * 当前可以回补的美东交易日：美东 20:15 前取上一个交易日，20:15 后取当天。
 * 遇到周末或纽交所休市日（见 us-calendar.ts）继续往前跳过。
 */
export function massiveEligibleDate(now: Date): string {
  const et = easternClock(now);
  let target = Date.UTC(et.year, et.month - 1, et.day);
  // 20:15 前当天数据还没出；20:15 后如果当天休市（周末/节假日），同样回补上一个交易日。
  if (et.hour * 60 + et.minute < EASTERN_CUTOFF_MINUTES || !isUsTradingDay(target)) {
    target = previousUsTradingDay(target);
  }
  return new Date(target).toISOString().slice(0, 10);
}

/** 某个美东交易日（YYYY-MM-DD）的上一个交易日。 */
function previousTradingDate(date: string): string {
  const dayMs = Date.parse(`${date}T00:00:00Z`);
  return new Date(previousUsTradingDay(dayMs)).toISOString().slice(0, 10);
}

/** 距离下一次美东 20:15:30 还有多少毫秒（多留 30 秒余量）。 */
export function msUntilNextMassiveWindow(now: Date): number {
  const et = easternClock(now);
  const dayMs = 24 * 60 * 60 * 1000;
  const nowWall = Date.UTC(et.year, et.month - 1, et.day, et.hour, et.minute, et.second);
  let targetWall = Date.UTC(et.year, et.month - 1, et.day, 20, 15, 30);
  if (nowWall >= targetWall) {
    targetWall += dayMs;
  }
  return Math.max(1000, targetWall - nowWall);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNetworkError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return true;
  }
  const text = errorText(error).toLowerCase();
  return /fetch failed|network|timeout|timed out|econnrefused|enotfound|econnreset|eai_again|getaddrinfo|socket|aborted/.test(
    text,
  );
}

function numberField(value: unknown): number | null {
  const num = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(num) ? num : null;
}

export class UsMarketData {
  private readonly store: MarketStore;
  private readonly dataDir: string;
  private readonly notify: Notify;

  private config: AlpacaConfig | null = null;
  private rest: AlpacaRest | null = null;
  private active = false;
  private ws: WebSocket | null = null;
  private authenticated = false;
  private everAuthenticated = false;
  private haltReconnect = false;
  private symbols: string[] = [];
  private subscribed = new Set<string>();
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private backfillRetryTimer: NodeJS.Timeout | null = null;
  private failedBackfill = new Set<string>();
  private dailyFailed = new Set<string>();
  private dailyRetryTimer: NodeJS.Timeout | null = null;
  private dailyBusy = false;
  private dailyNotice = '';
  private queue: string[] = [];
  private backfilling = false;
  private notice = '';

  private tiingoConfig: TiingoConfig | null = null;
  private tiingoRest: TiingoRest | null = null;
  private tiingoQueue: string[] = [];
  private tiingoBusy = false;
  private tiingoHalt = false;
  private tiingoNotice = '';
  private tiingoUsage: TiingoUsage = { hour: '', hourCount: 0, month: '', symbols: [], lastFetch: {} };

  private massiveConfig: MassiveConfig | null = null;
  private massiveRest: MassiveRest | null = null;
  private massiveQueue: string[] = [];
  private massiveBusy = false;
  private massiveHalt = false;
  private massiveNotice = '';
  private massiveStateDate = '';
  private massiveDone = new Set<string>();
  private massiveLastRequestAt = 0;
  private massiveRetries = 0;
  private massiveWindowTimer: NodeJS.Timeout | null = null;
  private massiveRetryTimer: NodeJS.Timeout | null = null;

  private base: ProviderState = 'idle';
  private baseText = 'Alpaca 已就绪';
  private baseHint = '';
  private statusValue: ProviderStatus = {
    state: 'idle',
    text: 'Alpaca 已就绪',
    hint: '',
    liveSymbols: [],
    maxLive: MAX_STREAM_SYMBOLS,
  };
  private statusKey = '';

  constructor(store: MarketStore, dataDir: string, notify: Notify) {
    this.store = store;
    this.dataDir = dataDir;
    this.notify = notify;
  }

  status(): ProviderStatus {
    return this.statusValue;
  }

  /** 重新读取 alpaca.json / tiingo.json / massive.json 或环境变量里的 Key，并重新连接 Alpaca（会重试历史回填、Tiingo 补充和 Massive 收盘回补）。 */
  reload(): void {
    if (!this.active) {
      return;
    }
    this.stop();
    this.start();
  }

  start(): void {
    if (this.active) {
      return;
    }
    this.active = true;
    this.haltReconnect = false;
    this.reconnectAttempts = 0;
    this.everAuthenticated = false;
    this.queue = [];
    this.backfilling = false;
    this.notice = '';
    this.failedBackfill.clear();
    this.dailyFailed.clear();
    this.dailyNotice = '';
    this.dailyBusy = false;
    this.clearDailyRetry();
    this.subscribed.clear();
    this.clearBackfillRetry();
    this.tiingoQueue = [];
    this.tiingoBusy = false;
    this.tiingoHalt = false;
    this.tiingoNotice = '';
    this.massiveQueue = [];
    this.massiveBusy = false;
    this.massiveHalt = false;
    this.massiveNotice = '';
    this.massiveStateDate = '';
    this.massiveDone = new Set();
    this.massiveLastRequestAt = 0;
    this.massiveRetries = 0;
    this.clearMassiveTimers();
    this.symbols = this.readSymbols();

    // Tiingo Starter：可选的补充来源。没配置就不启用；配置格式不对时给出提示。
    const loadedTiingo = loadTiingoConfigResult(this.dataDir);
    if (loadedTiingo.status === 'ok') {
      this.tiingoConfig = loadedTiingo.config;
      this.tiingoRest = new TiingoRest(loadedTiingo.config);
      this.readTiingoUsage();
    } else {
      this.tiingoConfig = null;
      this.tiingoRest = null;
      if (loadedTiingo.status === 'invalid') {
        this.tiingoNotice = `Tiingo 配置格式不对：文件 ${this.tiingoPath()} 需要是 {"token":"你的Token"}，或设置环境变量 KCHART_TIINGO_TOKEN；改好后点「重新读取 Key 并重连」。`;
      }
    }

    // Massive Basic：收盘后回补源（美东 20:15 后拉当天全市场 1 分钟线）。没配置就不启用。
    const loadedMassive = loadMassiveConfigResult(this.dataDir);
    if (loadedMassive.status === 'ok') {
      this.massiveConfig = loadedMassive.config;
      this.massiveRest = new MassiveRest(loadedMassive.config);
      this.readMassiveState();
    } else {
      this.massiveConfig = null;
      this.massiveRest = null;
      if (loadedMassive.status === 'invalid') {
        this.massiveNotice = `Massive 配置格式不对：文件 ${this.massivePath()} 需要是 {"key":"你的API Key"}，或设置环境变量 KCHART_MASSIVE_API_KEY；改好后点「重新读取 Key 并重连」。`;
      }
    }

    const loaded = loadAlpacaConfigResult(this.dataDir);
    if (loaded.status !== 'ok') {
      this.config = null;
      this.rest = null;
      if (loaded.status === 'invalid') {
        this.setBase(
          'unconfigured',
          'Alpaca 配置格式不对',
          `文件 ${this.alpacaPath()} 需要是 {"key":"你的Key","secret":"你的Secret"}，且两项都不能为空；也可以改用环境变量 KCHART_ALPACA_KEY / KCHART_ALPACA_SECRET。改好后点提示条上的「重新读取 Key 并重连」，不用重启。`,
        );
      } else {
        this.setBase(
          'unconfigured',
          'Alpaca 未配置',
          `在 ${this.alpacaPath()} 填入 {"key":"你的Key","secret":"你的Secret"}，或设置环境变量 KCHART_ALPACA_KEY / KCHART_ALPACA_SECRET，然后点提示条上的「重新读取 Key 并重连」。`,
        );
      }
    } else {
      this.config = loaded.config;
      this.rest = new AlpacaRest(this.config);
      if (this.symbols.length > 0) {
        this.enqueueBackfill(this.symbols);
        this.connect();
      } else {
        this.setBase('idle', 'Alpaca 已就绪，等待自选代码', '');
      }
    }
    // Tiingo 独立于 Alpaca：Alpaca 没配置或出错时，Tiingo 仍然补充 1 分钟 K 线。
    if (this.tiingoRest && this.symbols.length > 0) {
      this.enqueueTiingo(this.symbols);
    }
    // Massive 独立于其他来源：到点（美东 20:15 后）或启动时回补最近一个可用交易日。
    if (this.massiveRest && !this.massiveHalt) {
      this.massiveTick();
    }
    this.publishStatus();
  }

  stop(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.authenticated = false;
    this.symbols = [];
    this.queue = [];
    this.notice = '';
    this.failedBackfill.clear();
    this.dailyFailed.clear();
    this.dailyNotice = '';
    this.dailyBusy = false;
    this.clearDailyRetry();
    this.subscribed.clear();
    this.clearBackfillRetry();
    this.tiingoQueue = [];
    this.tiingoBusy = false;
    this.tiingoHalt = false;
    this.tiingoNotice = '';
    this.tiingoRest = null;
    this.tiingoConfig = null;
    this.massiveQueue = [];
    this.massiveBusy = false;
    this.massiveHalt = false;
    this.massiveNotice = '';
    this.massiveStateDate = '';
    this.massiveDone = new Set();
    this.massiveLastRequestAt = 0;
    this.massiveRetries = 0;
    this.massiveRest = null;
    this.massiveConfig = null;
    this.clearMassiveTimers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeSocket();
    this.setBase('idle', 'Alpaca 已停止', '');
  }

  onSymbolAdded(symbol: string): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    this.enqueueTiingo([symbol]);
    if (this.massiveRest && this.massiveStateDate) {
      this.enqueueMassive([symbol]);
    }
    if (!this.config || !this.rest) {
      this.publishStatus();
      return;
    }
    this.enqueueBackfill([symbol]);
    if (this.ws && this.authenticated) {
      if (this.streamSymbols().includes(symbol) && !this.subscribed.has(symbol)) {
        this.send({ action: 'subscribe', bars: [symbol] });
        this.subscribed.add(symbol);
      }
    } else if (!this.ws) {
      this.connect();
    }
    this.publishStatus();
  }

  onSymbolRemoved(symbol: string): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    this.queue = this.queue.filter((item) => item !== symbol);
    this.tiingoQueue = this.tiingoQueue.filter((item) => item !== symbol);
    this.massiveQueue = this.massiveQueue.filter((item) => item !== symbol);
    this.failedBackfill.delete(symbol);
    this.dailyFailed.delete(symbol);
    if (this.dailyFailed.size === 0) {
      this.dailyNotice = '';
      this.clearDailyRetry();
    }
    if (this.ws && this.authenticated) {
      if (this.subscribed.has(symbol)) {
        this.send({ action: 'unsubscribe', bars: [symbol] });
        this.subscribed.delete(symbol);
      }
      const promoted = this.streamSymbols().filter((item) => !this.subscribed.has(item));
      if (promoted.length > 0) {
        this.send({ action: 'subscribe', bars: promoted });
        for (const item of promoted) {
          this.subscribed.add(item);
        }
        void this.fillRecent(promoted);
      }
    }
    this.publishStatus();
  }

  /* ---------- 状态 ---------- */

  private alpacaPath(): string {
    return path.join(this.dataDir, 'alpaca.json');
  }

  private keyHint(): string {
    return `检查 ${this.alpacaPath()} 里的 key 和 secret 是否填对（不要有多余空格），或环境变量 KCHART_ALPACA_KEY / KCHART_ALPACA_SECRET；改好后点提示条上的「重新读取 Key 并重连」，不用重启 KChart。`;
  }

  private networkHint(): string {
    return '检查电脑网络或防火墙；恢复后会自动重连并重试历史回填，也可以点「重新读取 Key 并重连」立即重试。';
  }

  private setBase(state: ProviderState, text: string, hint: string): void {
    this.base = state;
    this.baseText = text;
    this.baseHint = hint;
    this.publishStatus();
  }

  private publishStatus(): void {
    const symbols = this.active && this.config ? this.symbols : [];
    const live = symbols.slice(0, MAX_STREAM_SYMBOLS);
    const over = symbols.length > MAX_STREAM_SYMBOLS;
    const hints: string[] = [];
    if (this.baseHint) {
      hints.push(this.baseHint);
    }
    if (over) {
      hints.push(
        `当前 ${symbols.length} 个代码，超过实时上限 ${MAX_STREAM_SYMBOLS} 个：只有按自选顺序排在前 ${MAX_STREAM_SYMBOLS} 的代码接收实时 K 线，其余 ${symbols.length - MAX_STREAM_SYMBOLS} 个只回填历史 K 线。删除多余代码后，后面的代码会自动开始实时。`,
      );
    }
    if (this.notice) {
      hints.push(this.notice);
    }
    if (this.dailyNotice) {
      hints.push(this.dailyNotice);
    }
    if (this.tiingoNotice) {
      hints.push(this.tiingoNotice);
    }
    if (this.massiveNotice) {
      hints.push(this.massiveNotice);
    }
    let text = this.baseText;
    if (over && this.base === 'connected') {
      text = `Alpaca IEX 实时已连接（${symbols.length} 个代码，仅前 ${MAX_STREAM_SYMBOLS} 个实时）`;
    }
    const next: ProviderStatus = {
      state: this.base,
      text,
      hint: hints.join(' '),
      liveSymbols: live,
      maxLive: MAX_STREAM_SYMBOLS,
    };
    const key = `${next.state}|${next.text}|${next.hint}|${next.liveSymbols.join(',')}`;
    if (key === this.statusKey) {
      return;
    }
    this.statusKey = key;
    this.statusValue = next;
    this.notify(MARKET_CHANNELS.status, next);
  }

  /* ---------- WebSocket ---------- */

  private connect(): void {
    const config = this.config;
    if (!this.active || !config || this.ws || this.haltReconnect) {
      return;
    }
    if (this.reconnectAttempts > 0) {
      this.setBase(
        'reconnecting',
        this.everAuthenticated ? 'Alpaca 已断开，自动重连中…' : 'Alpaca 连不上，自动重试中…',
        this.networkHint(),
      );
    } else {
      this.setBase('connecting', 'Alpaca 连接中…', '');
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(config.wsUrl);
    } catch (error) {
      this.setBase('error', 'Alpaca 实时连接失败', this.networkHint());
      this.notice = `实时连接创建失败：${errorText(error)}`;
      this.publishStatus();
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.authenticated = false;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) {
        return;
      }
      ws.send(JSON.stringify({ action: 'auth', key: config.key, secret: config.secret }));
    });
    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) {
        return;
      }
      this.handleMessage(String(event.data));
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) {
        return;
      }
      this.ws = null;
      this.authenticated = false;
      this.subscribed.clear();
      if (!this.active || this.haltReconnect) {
        return;
      }
      this.setBase(
        'reconnecting',
        this.everAuthenticated ? 'Alpaca 已断开，自动重连中…' : 'Alpaca 连不上，自动重试中…',
        this.networkHint(),
      );
      this.scheduleReconnect();
    });
    ws.addEventListener('error', () => {
      // 错误后浏览器会触发 close，由 close 处理重连。
    });
  }

  private closeSocket(): void {
    const ws = this.ws;
    this.ws = null;
    this.authenticated = false;
    this.subscribed.clear();
    if (ws) {
      try {
        ws.close();
      } catch {
        // 忽略关闭异常。
      }
    }
  }

  private scheduleReconnect(): void {
    if (!this.active || this.reconnectTimer) {
      return;
    }
    this.reconnectAttempts += 1;
    const delay = Math.min(RECONNECT_MAX_MS, 1000 * 2 ** Math.min(this.reconnectAttempts - 1, 5));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.active) {
        return;
      }
      this.connect();
    }, delay);
  }

  private send(payload: Record<string, unknown>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) {
      return;
    }
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // 发送失败由 close 事件兜底。
    }
  }

  private streamSymbols(): string[] {
    return this.symbols.slice(0, MAX_STREAM_SYMBOLS);
  }

  private handleMessage(raw: string): void {
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(decoded)) {
      return;
    }
    for (const item of decoded) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const message = item as Record<string, unknown>;
      const type = message.T;
      if (type === 'success') {
        if (String(message.msg ?? '') === 'authenticated') {
          this.handleAuthenticated();
        }
      } else if (type === 'b') {
        this.handleBar(message);
      } else if (type === 'error') {
        this.handleSocketError(message);
      }
    }
  }

  private handleAuthenticated(): void {
    const recovered = this.everAuthenticated || this.reconnectAttempts > 0 || this.failedBackfill.size > 0;
    this.authenticated = true;
    this.everAuthenticated = true;
    this.reconnectAttempts = 0;
    this.symbols = this.readSymbols();
    this.notice = '';
    this.setBase('connected', 'Alpaca IEX 实时已连接', '');
    const stream = this.streamSymbols();
    if (stream.length > 0) {
      this.send({ action: 'subscribe', bars: stream });
      this.subscribed = new Set(stream);
    }
    if (recovered && this.symbols.length > 0) {
      // 断线重连或启动时回填失败：重试历史回填，并补齐断线期间的最近 IEX K 线。
      this.enqueueBackfill(this.symbols);
      if (stream.length > 0) {
        void this.fillRecent(stream);
      }
    }
  }

  private handleSocketError(message: Record<string, unknown>): void {
    const code = Number(message.code ?? 0);
    const detail = String(message.msg ?? '');
    if (code === 402) {
      this.haltReconnect = true;
      this.setBase('error', 'Alpaca Key 无效：认证失败（402）', this.keyHint());
      this.closeSocket();
      return;
    }
    if (code === 409) {
      this.haltReconnect = true;
      this.setBase(
        'error',
        'Alpaca 实时流权限不足（409）',
        `到 Alpaca 控制台确认这个 Key 已开通 IEX 实时数据权限${detail ? `（${detail}）` : ''}；改好后点提示条上的「重新读取 Key 并重连」。`,
      );
      this.closeSocket();
      return;
    }
    if (code === 406) {
      this.haltReconnect = true;
      this.setBase(
        'error',
        'Alpaca 连接数超限（406）',
        '同一个 Key 同时只能有 1 条实时连接：关闭其他正在运行的 KChart 窗口或程序，然后点「重新读取 Key 并重连」。',
      );
      this.closeSocket();
      return;
    }
    if (code === 405) {
      this.setBase(
        'error',
        `Alpaca 拒绝订阅（405）：实时最多 ${MAX_STREAM_SYMBOLS} 个代码`,
        `实时订阅上限是 ${MAX_STREAM_SYMBOLS} 个代码：把自选删到 ${MAX_STREAM_SYMBOLS} 个以内，然后点「重新读取 Key 并重连」。`,
      );
      return;
    }
    this.setBase(
      'error',
      `Alpaca 实时流报错（${code}）${detail ? `：${detail}` : ''}`,
      '如果 K 线不再实时更新，点提示条上的「重新读取 Key 并重连」。',
    );
  }

  private handleBar(message: Record<string, unknown>): void {
    if (!this.active) {
      return;
    }
    const symbol = typeof message.S === 'string' ? message.S : '';
    const open = numberField(message.o);
    const high = numberField(message.h);
    const low = numberField(message.l);
    const close = numberField(message.c);
    const volume = numberField(message.v) ?? 0;
    const time = typeof message.t === 'string' ? Date.parse(message.t) : Number.NaN;
    if (!symbol || open === null || high === null || low === null || close === null || !Number.isFinite(time)) {
      return;
    }
    const bar: BarInput = {
      symbol,
      timeframe: '1m',
      ts: Math.floor(time / 1000),
      open,
      high,
      low,
      close,
      volume,
      source: SOURCE_IEX,
    };
    try {
      const changed = this.store.upsertBars([bar]);
      if (changed === 0) {
        return;
      }
      this.notify(MARKET_CHANNELS.bar, {
        symbol,
        bar: {
          time: bar.ts,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          source: bar.source,
        },
      });
    } catch {
      // 写库失败时不打断实时流。
    }
  }

  /* ---------- REST 回填 ---------- */

  private enqueueBackfill(symbols: string[]): void {
    const pending = new Set(this.queue);
    for (const symbol of symbols) {
      if (!pending.has(symbol) && this.symbols.includes(symbol)) {
        this.queue.push(symbol);
        pending.add(symbol);
      }
    }
    if (!this.backfilling) {
      void this.runBackfill();
    }
  }

  private async runBackfill(): Promise<void> {
    this.backfilling = true;
    try {
      while (this.active && this.queue.length > 0) {
        const batch = this.queue.splice(0, MAX_STREAM_SYMBOLS);
        await this.backfillBatch(batch);
        if (this.queue.length === 0) {
          // 等待期间可能有新代码入队。
          break;
        }
      }
    } finally {
      this.backfilling = false;
      if (this.active && this.queue.length > 0) {
        void this.runBackfill();
      }
    }
  }

  private async backfillBatch(symbols: string[]): Promise<void> {
    const rest = this.rest;
    if (!rest || symbols.length === 0) {
      return;
    }
    const end = new Date(Date.now() - SIP_LAG_MS);
    const start = new Date(end.getTime() - BACKFILL_DAYS * 24 * 60 * 60 * 1000);
    let firstError: unknown = null;

    try {
      const sip = await rest.fetchBars(symbols, 'sip', start, end);
      if (!this.active) {
        return;
      }
      this.saveBars(sip, symbols, SOURCE_SIP);
    } catch (error) {
      if (!this.active) {
        return;
      }
      firstError = error;
    }

    try {
      const iexStart = new Date(end.getTime() - 60_000);
      const iex = await rest.fetchBars(symbols, 'iex', iexStart, new Date());
      if (!this.active) {
        return;
      }
      this.saveBars(iex, symbols, SOURCE_IEX, true);
    } catch (error) {
      if (!this.active) {
        return;
      }
      firstError = firstError ?? error;
    }

    if (!this.active) {
      return;
    }
    // 日线失败只单独记录和稍后重试，不影响已经成功的 1 分钟回填，也不触发整批 30 秒重试。
    const dailyStart = new Date(end.getTime() - DAILY_BACKFILL_DAYS * 24 * 60 * 60 * 1000);
    const dailyResult = await this.fetchAndSaveDaily(rest, symbols, dailyStart);
    if (!this.active) {
      return;
    }
    this.applyDailyResult(symbols, dailyResult.savedSymbols, dailyResult.error);
    if (firstError) {
      for (const symbol of symbols) {
        this.failedBackfill.add(symbol);
      }
      this.reportBackfillError(firstError);
      this.scheduleBackfillRetry();
      return;
    }
    for (const symbol of symbols) {
      this.failedBackfill.delete(symbol);
    }
    if (this.failedBackfill.size === 0) {
      this.clearBackfillRetry();
      if (this.notice) {
        this.notice = '';
        this.publishStatus();
      }
    }
  }

  /** 拉取并保存日线；SIP 失败或缺少某些代码时，用 IEX 补缺。 */
  private async fetchAndSaveDaily(
    rest: AlpacaRest,
    symbols: string[],
    start: Date,
  ): Promise<{ savedSymbols: string[]; error: unknown }> {
    let remaining = symbols;
    let lastError: unknown = null;
    const saved = new Set<string>();
    for (const [feed, source] of [
      ['sip', SOURCE_SIP],
      ['iex', SOURCE_IEX],
    ] as const) {
      if (remaining.length === 0) {
        break;
      }
      try {
        const daily = await rest.fetchBars(remaining, feed, start, new Date(), '1Day');
        if (!this.active) {
          return { savedSymbols: [], error: null };
        }
        if (daily.size > 0) {
          this.saveBars(daily, remaining, source, false, '1D');
          for (const symbol of remaining) {
            if ((daily.get(symbol)?.length ?? 0) > 0) {
              saved.add(symbol);
            }
          }
          remaining = remaining.filter((symbol) => !saved.has(symbol));
        }
      } catch (error) {
        lastError = error;
      }
    }
    return { savedSymbols: symbols.filter((symbol) => saved.has(symbol)), error: lastError };
  }

  /** 日线结果单独处理：成功清掉对应失败记录；失败单独提示并安排稍后只重试日线。 */
  private applyDailyResult(symbols: string[], savedSymbols: string[], error: unknown): void {
    const saved = new Set(savedSymbols);
    for (const symbol of saved) {
      this.dailyFailed.delete(symbol);
    }
    for (const symbol of symbols) {
      if (!saved.has(symbol)) {
        this.dailyFailed.add(symbol);
      }
    }
    if (this.dailyFailed.size > 0) {
      const failed = [...this.dailyFailed];
      const detail = error ? errorText(error) : '接口没有返回日线数据';
      const names = failed.slice(0, 3).join('、') + (failed.length > 3 ? ` 等 ${failed.length} 个代码` : '');
      this.dailyNotice = `美股日线历史回填失败（${names}）：${detail}。1 分钟历史不受影响，稍后会自动重试日线。`;
      this.scheduleDailyRetry();
      this.publishStatus();
      return;
    }
    this.clearDailyRetry();
    if (this.dailyNotice) {
      this.dailyNotice = '';
      this.publishStatus();
    }
  }

  private scheduleDailyRetry(): void {
    if (!this.active || this.dailyRetryTimer) {
      return;
    }
    this.dailyRetryTimer = setTimeout(() => {
      this.dailyRetryTimer = null;
      if (!this.active) {
        return;
      }
      void this.retryDailyFailed();
    }, DAILY_BACKFILL_RETRY_MS);
  }

  private clearDailyRetry(): void {
    if (this.dailyRetryTimer) {
      clearTimeout(this.dailyRetryTimer);
      this.dailyRetryTimer = null;
    }
  }

  /** 只重试失败的日线，不重新拉取 1 分钟历史。 */
  private async retryDailyFailed(): Promise<void> {
    const rest = this.rest;
    if (!rest || !this.active) {
      return;
    }
    if (this.dailyBusy) {
      this.scheduleDailyRetry();
      return;
    }
    this.symbols = this.readSymbols();
    const symbols = this.symbols.filter((symbol) => this.dailyFailed.has(symbol));
    if (symbols.length === 0) {
      this.dailyFailed.clear();
      if (this.dailyNotice) {
        this.dailyNotice = '';
        this.publishStatus();
      }
      return;
    }
    this.dailyBusy = true;
    try {
      const start = new Date(Date.now() - DAILY_BACKFILL_DAYS * 24 * 60 * 60 * 1000);
      for (let i = 0; i < symbols.length; i += MAX_STREAM_SYMBOLS) {
        if (!this.active) {
          return;
        }
        const batch = symbols.slice(i, i + MAX_STREAM_SYMBOLS);
        const result = await this.fetchAndSaveDaily(rest, batch, start);
        if (!this.active) {
          return;
        }
        this.applyDailyResult(batch, result.savedSymbols, result.error);
      }
    } finally {
      this.dailyBusy = false;
      if (this.active && this.dailyFailed.size > 0 && !this.dailyRetryTimer) {
        this.scheduleDailyRetry();
      }
    }
  }

  private scheduleBackfillRetry(): void {
    if (!this.active || this.backfillRetryTimer) {
      return;
    }
    this.backfillRetryTimer = setTimeout(() => {
      this.backfillRetryTimer = null;
      if (!this.active) {
        return;
      }
      const retry = this.symbols.filter((symbol) => this.failedBackfill.has(symbol));
      if (retry.length > 0) {
        this.enqueueBackfill(retry);
      }
    }, BACKFILL_RETRY_MS);
  }

  private clearBackfillRetry(): void {
    if (this.backfillRetryTimer) {
      clearTimeout(this.backfillRetryTimer);
      this.backfillRetryTimer = null;
    }
  }

  private async fillRecent(symbols: string[]): Promise<void> {
    const rest = this.rest;
    if (!rest || symbols.length === 0) {
      return;
    }
    try {
      const map = await rest.fetchBars(symbols, 'iex', new Date(Date.now() - 20 * 60 * 1000), new Date());
      if (!this.active) {
        return;
      }
      this.saveBars(map, symbols, SOURCE_IEX, true);
    } catch (error) {
      if (!this.active) {
        return;
      }
      for (const symbol of symbols) {
        this.failedBackfill.add(symbol);
      }
      this.reportBackfillError(error);
      this.scheduleBackfillRetry();
    }
  }

  private saveBars(
    map: Map<string, AlpacaBar[]>,
    requested: string[],
    source: string,
    recent = false,
    timeframe = '1m',
  ): void {
    const inputs: BarInput[] = [];
    for (const [symbol, bars] of map) {
      if (!this.symbols.includes(symbol)) {
        continue;
      }
      for (const bar of bars) {
        const time = Date.parse(bar.t);
        if (!Number.isFinite(time)) {
          continue;
        }
        inputs.push({
          symbol,
          timeframe,
          ts: Math.floor(time / 1000),
          open: bar.o,
          high: bar.h,
          low: bar.l,
          close: bar.c,
          volume: bar.v ?? 0,
          source,
        });
      }
    }
    if (inputs.length > 0) {
      try {
        this.store.upsertBars(inputs);
      } catch {
        return;
      }
    }
    const updated = new Set<string>();
    for (const input of inputs) {
      updated.add(input.symbol);
    }
    if (recent) {
      for (const symbol of requested) {
        if (this.symbols.includes(symbol)) {
          updated.add(symbol);
        }
      }
    }
    for (const symbol of updated) {
      this.notify(MARKET_CHANNELS.refreshed, { symbol });
    }
  }

  private reportBackfillError(error: unknown): void {
    const message = errorText(error);
    if (message.includes('401')) {
      // 凭据错误：停止重连，避免网络提示盖住 Key 提示；改好后用提示条按钮重连。
      this.haltReconnect = true;
      this.notice = '';
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.reconnectAttempts = 0;
      }
      this.closeSocket();
      this.setBase('error', 'Alpaca Key 无效（401）', this.keyHint());
      return;
    }
    if (message.includes('403')) {
      if (this.authenticated) {
        this.notice =
          '历史回填失败：数据权限不足（403）。到 Alpaca 控制台确认账号已开通 SIP 历史与 IEX 实时权限；改好后点提示条上的「重新读取 Key 并重连」。';
        this.publishStatus();
      } else {
        this.setBase(
          'error',
          'Alpaca 数据权限不足（403）',
          `到 Alpaca 控制台确认这个 Key 的账号已开通 SIP 历史与 IEX 实时数据权限${message ? `（${message}）` : ''}；改好后点提示条上的「重新读取 Key 并重连」。`,
        );
      }
      return;
    }
    if (isNetworkError(error)) {
      if (this.authenticated) {
        this.notice = '历史回填失败：网络不通，稍后自动重试。';
        this.publishStatus();
      } else {
        this.setBase('error', 'Alpaca 连不上（网络不通）', this.networkHint());
      }
      return;
    }
    if (message.includes('429')) {
      if (this.authenticated) {
        this.notice = '历史回填失败：请求太频繁（429），稍后自动重试。';
        this.publishStatus();
      } else {
        this.setBase('error', 'Alpaca 请求太频繁（429）', '稍等片刻；历史回填会自动重试。');
      }
      return;
    }
    if (this.authenticated) {
      this.notice = `历史回填失败：${message}，稍后自动重试。`;
      this.publishStatus();
    } else {
      this.setBase('error', `历史回填失败：${message}`, '稍后会自动重试；也可以点提示条上的「重新读取 Key 并重连」立即重试。');
    }
  }

  /* ---------- Tiingo Starter 补充源（1 分钟 K 线） ---------- */

  private tiingoPath(): string {
    return path.join(this.dataDir, 'tiingo.json');
  }

  private usagePath(): string {
    return path.join(this.dataDir, 'tiingo-usage.json');
  }

  private readTiingoUsage(): void {
    const now = new Date().toISOString();
    const usage: TiingoUsage = {
      hour: now.slice(0, 13),
      hourCount: 0,
      month: now.slice(0, 7),
      symbols: [],
      lastFetch: {},
    };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.usagePath(), 'utf8')) as Partial<TiingoUsage>;
      if (parsed.hour === usage.hour && typeof parsed.hourCount === 'number' && parsed.hourCount >= 0) {
        usage.hourCount = Math.floor(parsed.hourCount);
      }
      if (parsed.month === usage.month && Array.isArray(parsed.symbols)) {
        usage.symbols = parsed.symbols.filter((item): item is string => typeof item === 'string');
      }
      if (parsed.lastFetch && typeof parsed.lastFetch === 'object') {
        for (const [symbol, at] of Object.entries(parsed.lastFetch)) {
          if (typeof at === 'number' && Number.isFinite(at)) {
            usage.lastFetch[symbol] = at;
          }
        }
      }
    } catch {
      // 第一次使用或文件损坏：从零开始计数。
    }
    this.tiingoUsage = usage;
  }

  private saveTiingoUsage(): void {
    try {
      fs.writeFileSync(this.usagePath(), `${JSON.stringify(this.tiingoUsage)}\n`, 'utf8');
    } catch {
      // 额度记录写不进去时只在本次运行内生效。
    }
  }

  private rollTiingoPeriods(): void {
    const now = new Date().toISOString();
    const hour = now.slice(0, 13);
    const month = now.slice(0, 7);
    if (this.tiingoUsage.hour !== hour) {
      this.tiingoUsage.hour = hour;
      this.tiingoUsage.hourCount = 0;
    }
    if (this.tiingoUsage.month !== month) {
      this.tiingoUsage.month = month;
      this.tiingoUsage.symbols = [];
    }
  }

  private tiingoCooldownActive(symbol: string): boolean {
    const last = this.tiingoUsage.lastFetch[symbol] ?? 0;
    return Date.now() - last < TIINGO_COOLDOWN_MS;
  }

  private takeTiingoQuota(symbol: string): 'ok' | 'hour' | 'month' {
    this.rollTiingoPeriods();
    if (this.tiingoUsage.hourCount >= TIINGO_HOURLY_LIMIT) {
      return 'hour';
    }
    if (
      !this.tiingoUsage.symbols.includes(symbol) &&
      this.tiingoUsage.symbols.length >= TIINGO_MONTHLY_SYMBOLS
    ) {
      return 'month';
    }
    this.tiingoUsage.hourCount += 1;
    if (!this.tiingoUsage.symbols.includes(symbol)) {
      this.tiingoUsage.symbols.push(symbol);
    }
    this.saveTiingoUsage();
    return 'ok';
  }

  private setTiingoNotice(notice: string): void {
    if (this.tiingoNotice === notice) {
      return;
    }
    this.tiingoNotice = notice;
    this.publishStatus();
  }

  private enqueueTiingo(symbols: string[]): void {
    if (!this.active || !this.tiingoRest || this.tiingoHalt) {
      return;
    }
    const pending = new Set(this.tiingoQueue);
    for (const symbol of symbols) {
      if (!pending.has(symbol) && this.symbols.includes(symbol)) {
        this.tiingoQueue.push(symbol);
        pending.add(symbol);
      }
    }
    if (!this.tiingoBusy) {
      void this.runTiingo();
    }
  }

  private async runTiingo(): Promise<void> {
    this.tiingoBusy = true;
    try {
      while (this.active && !this.tiingoHalt && this.tiingoQueue.length > 0) {
        const rest = this.tiingoRest;
        const symbol = this.tiingoQueue.shift() as string;
        if (!rest) {
          break;
        }
        if (this.tiingoCooldownActive(symbol)) {
          continue;
        }
        const gate = this.takeTiingoQuota(symbol);
        if (gate === 'hour') {
          this.setTiingoNotice(
            `Tiingo 补充源：本小时请求已达上限（${TIINGO_HOURLY_LIMIT} 次/时），下个小时再试。`,
          );
          this.tiingoQueue = [];
          break;
        }
        if (gate === 'month') {
          this.setTiingoNotice(
            `Tiingo 补充源：本月代码数已达上限（${TIINGO_MONTHLY_SYMBOLS} 个/月），下个月再试。`,
          );
          this.tiingoQueue = [];
          break;
        }
        await this.fetchTiingoForSymbol(rest, symbol);
      }
    } finally {
      this.tiingoBusy = false;
      if (this.active && !this.tiingoHalt && this.tiingoQueue.length > 0) {
        void this.runTiingo();
      }
    }
  }

  private async fetchTiingoForSymbol(rest: TiingoRest, symbol: string): Promise<void> {
    const end = new Date();
    const start = new Date(end.getTime() - BACKFILL_DAYS * 24 * 60 * 60 * 1000);
    let source = SOURCE_TIINGO_DERIVED;
    let bars: TiingoBar[] = [];
    let failed: unknown = null;
    try {
      bars = await rest.fetchBars(symbol, 'derived', start, end);
    } catch (error) {
      failed = error;
    }
    if (!this.active || this.tiingoRest !== rest) {
      return;
    }
    // “24x5”接口不可用（400/403/404/422）时，退回 Tiingo 的 IEX 1 分钟历史接口。
    const canFallback =
      failed instanceof TiingoError &&
      (failed.status === 400 || failed.status === 403 || failed.status === 404 || failed.status === 422);
    if (canFallback) {
      const gate = this.takeTiingoQuota(symbol);
      if (gate === 'ok') {
        try {
          bars = await rest.fetchBars(symbol, 'iex', start, end);
          source = SOURCE_TIINGO_IEX;
          failed = null;
        } catch (error) {
          failed = error;
        }
        if (!this.active || this.tiingoRest !== rest) {
          return;
        }
      } else if (gate === 'hour') {
        this.setTiingoNotice(
          `Tiingo 补充源：本小时请求已达上限（${TIINGO_HOURLY_LIMIT} 次/时），下个小时再试。`,
        );
        return;
      }
    }
    if (failed) {
      this.handleTiingoError(failed);
      return;
    }
    this.saveTiingoBars(symbol, bars, source);
    // 成功后才记冷却时间：失败（如 Token 写错）时改好后点重连可以立即重试。
    this.tiingoUsage.lastFetch[symbol] = Date.now();
    this.saveTiingoUsage();
    if (this.tiingoNotice && !this.tiingoHalt) {
      this.setTiingoNotice('');
    }
  }

  private saveTiingoBars(symbol: string, bars: TiingoBar[], source: string): void {
    if (!this.symbols.includes(symbol) || bars.length === 0) {
      return;
    }
    const inputs: BarInput[] = bars.map((bar) => ({
      symbol,
      timeframe: '1m',
      ts: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      source,
    }));
    try {
      const changed = this.store.upsertBars(inputs);
      if (changed > 0) {
        this.notify(MARKET_CHANNELS.refreshed, { symbol });
      }
    } catch {
      // 写库失败不打断其他来源。
    }
  }

  private handleTiingoError(error: unknown): void {
    if (error instanceof TiingoError) {
      if (error.status === 401) {
        this.tiingoHalt = true;
        this.setTiingoNotice(
          `Tiingo Token 无效（401）：检查 ${this.tiingoPath()} 里的 token，或环境变量 KCHART_TIINGO_TOKEN；改好后点「重新读取 Key 并重连」。`,
        );
        return;
      }
      if (error.status === 403) {
        this.setTiingoNotice(
          `Tiingo 无法取数（403）${error.detail ? `：${error.detail}` : '：账号套餐或数据权限不足'}。`,
        );
        return;
      }
      if (error.status === 429) {
        this.setTiingoNotice('Tiingo 请求太频繁（429），稍后再试。');
        return;
      }
      this.setTiingoNotice(`Tiingo 补充数据获取失败：${error.message}${error.detail ? `：${error.detail}` : ''}`);
      return;
    }
    if (isNetworkError(error)) {
      // 断网由 Alpaca 的状态提示统一说明，这里不重复。
      return;
    }
    this.setTiingoNotice(`Tiingo 补充数据获取失败：${errorText(error)}`);
  }

  /* ---------- Massive Basic 收盘回补（美东 20:15 后拉当天全市场 1 分钟线） ---------- */

  private massivePath(): string {
    return path.join(this.dataDir, 'massive.json');
  }

  private massiveStatePath(): string {
    return path.join(this.dataDir, 'massive-state.json');
  }

  private readMassiveState(): void {
    this.massiveStateDate = '';
    this.massiveDone = new Set();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.massiveStatePath(), 'utf8')) as Partial<MassiveState>;
      if (typeof parsed.date === 'string' && Array.isArray(parsed.done)) {
        this.massiveStateDate = parsed.date;
        this.massiveDone = new Set(parsed.done.filter((item): item is string => typeof item === 'string'));
      }
    } catch {
      // 第一次使用或文件损坏：从空状态开始。
    }
  }

  private saveMassiveState(): void {
    try {
      const state: MassiveState = { date: this.massiveStateDate, done: [...this.massiveDone] };
      fs.writeFileSync(this.massiveStatePath(), `${JSON.stringify(state)}\n`, 'utf8');
    } catch {
      // 状态写不进去时只在本次运行内生效。
    }
  }

  private clearMassiveTimers(): void {
    if (this.massiveWindowTimer) {
      clearTimeout(this.massiveWindowTimer);
      this.massiveWindowTimer = null;
    }
    if (this.massiveRetryTimer) {
      clearTimeout(this.massiveRetryTimer);
      this.massiveRetryTimer = null;
    }
  }

  private scheduleMassiveWindow(): void {
    if (!this.active || !this.massiveRest || this.massiveHalt || this.massiveWindowTimer) {
      return;
    }
    const delay = msUntilNextMassiveWindow(new Date());
    this.massiveWindowTimer = setTimeout(() => {
      this.massiveWindowTimer = null;
      this.massiveTick();
    }, delay);
  }

  private scheduleMassiveRetry(delay: number): void {
    if (!this.active || this.massiveRetryTimer) {
      return;
    }
    this.massiveRetryTimer = setTimeout(() => {
      this.massiveRetryTimer = null;
      this.massiveTick();
    }, delay);
  }

  /** 到点检查：切到新的可回补交易日时清空完成记录，把还没回补的代码排队，并安排下一次 20:15 检查。 */
  private massiveTick(): void {
    if (!this.active || !this.massiveRest || this.massiveHalt) {
      return;
    }
    const date = massiveEligibleDate(new Date());
    if (this.massiveStateDate !== date) {
      this.massiveStateDate = date;
      this.massiveDone = new Set();
      this.massiveRetries = 0;
      this.saveMassiveState();
    }
    const pending = this.symbols.filter((symbol) => !this.massiveDone.has(symbol));
    this.enqueueMassive(pending);
    this.scheduleMassiveWindow();
  }

  private setMassiveNotice(notice: string): void {
    if (this.massiveNotice === notice) {
      return;
    }
    this.massiveNotice = notice;
    this.publishStatus();
  }

  private enqueueMassive(symbols: string[]): void {
    if (!this.active || !this.massiveRest || this.massiveHalt || !this.massiveStateDate) {
      return;
    }
    const pending = new Set(this.massiveQueue);
    for (const symbol of symbols) {
      if (!pending.has(symbol) && this.symbols.includes(symbol) && !this.massiveDone.has(symbol)) {
        this.massiveQueue.push(symbol);
        pending.add(symbol);
      }
    }
    if (!this.massiveBusy && this.massiveQueue.length > 0) {
      void this.runMassive();
    }
  }

  private async runMassive(): Promise<void> {
    this.massiveBusy = true;
    try {
      while (
        this.active &&
        !this.massiveHalt &&
        this.massiveRetryTimer === null &&
        this.massiveQueue.length > 0
      ) {
        const rest = this.massiveRest;
        const date = this.massiveStateDate;
        const symbol = this.massiveQueue.shift() as string;
        if (!rest || !date) {
          break;
        }
        if (this.massiveDone.has(symbol)) {
          continue;
        }
        let bars: MassiveBar[] = [];
        let aborted = false;
        try {
          // 先拉计划回补的交易日；返回 0 根（如未来临时休市）时不直接标记完成，
          // 继续往前找上一个交易日，最多回看 MASSIVE_EMPTY_LOOKBACK_DAYS 个交易日，找到有数据的交易日为止。
          let fetchDate = date;
          for (let step = 0; step <= MASSIVE_EMPTY_LOOKBACK_DAYS; step += 1) {
            // 限额 5 次/分：两次请求之间至少间隔 12.5 秒。
            if (this.massiveLastRequestAt > 0) {
              const gap = MASSIVE_MIN_INTERVAL_MS - (Date.now() - this.massiveLastRequestAt);
              if (gap > 0) {
                await sleep(gap);
              }
            }
            if (!this.active || this.massiveRest !== rest || this.massiveHalt || this.massiveRetryTimer !== null) {
              aborted = true;
              break;
            }
            this.massiveLastRequestAt = Date.now();
            bars = await rest.fetchDayBars(symbol, fetchDate);
            if (!this.active || this.massiveRest !== rest) {
              aborted = true;
              break;
            }
            if (bars.length > 0) {
              break;
            }
            fetchDate = previousTradingDate(fetchDate);
          }
          if (aborted) {
            break;
          }
          this.saveMassiveBars(symbol, bars);
          this.massiveDone.add(symbol);
          this.massiveRetries = 0;
          this.saveMassiveState();
          if (this.massiveNotice && !this.massiveHalt) {
            this.setMassiveNotice('');
          }
        } catch (error) {
          if (!this.active || this.massiveRest !== rest) {
            break;
          }
          const action = this.handleMassiveError(error);
          if (action === 'requeue') {
            this.massiveQueue.unshift(symbol);
            this.massiveRetries += 1;
            if (this.massiveRetries > MASSIVE_MAX_RETRIES) {
              if (!this.massiveNotice) {
                this.massiveNotice = 'Massive 暂时取不到数据（网络问题）。';
              }
              this.massiveQueue = [];
              this.setMassiveNotice(`${this.massiveNotice} 自动重试多次仍失败，稍后再试或点「重新读取 Key 并重连」。`);
              break;
            }
            let delay = MASSIVE_NETWORK_RETRY_MS;
            if (error instanceof MassiveError && error.status === 429) {
              delay = MASSIVE_RATE_RETRY_MS;
            } else if (error instanceof MassiveError && error.status === 403) {
              delay = MASSIVE_FORBIDDEN_RETRY_MS;
            }
            this.scheduleMassiveRetry(delay);
          }
          break;
        }
      }
    } finally {
      this.massiveBusy = false;
      if (
        this.active &&
        !this.massiveHalt &&
        this.massiveRetryTimer === null &&
        this.massiveQueue.length > 0
      ) {
        void this.runMassive();
      }
    }
  }

  private saveMassiveBars(symbol: string, bars: MassiveBar[]): void {
    if (!this.symbols.includes(symbol) || bars.length === 0) {
      return;
    }
    const inputs: BarInput[] = bars.map((bar) => ({
      symbol,
      timeframe: '1m',
      ts: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      source: SOURCE_MASSIVE,
    }));
    try {
      const changed = this.store.upsertBars(inputs);
      if (changed > 0) {
        this.notify(MARKET_CHANNELS.refreshed, { symbol });
      }
    } catch {
      // 写库失败不打断其他来源。
    }
  }

  private handleMassiveError(error: unknown): 'halt' | 'requeue' | 'stop' {
    if (error instanceof MassiveError) {
      if (error.status === 401) {
        this.massiveHalt = true;
        this.setMassiveNotice(
          `Massive API Key 无效（401）：检查 ${this.massivePath()} 里的 key，或环境变量 KCHART_MASSIVE_API_KEY；改好后点「重新读取 Key 并重连」。`,
        );
        return 'halt';
      }
      if (error.status === 403) {
        this.setMassiveNotice(
          `Massive 数据暂不可用（403）${error.detail ? `：${error.detail}` : '：可能还没到美东 20:15'}。稍后自动重试。`,
        );
        return 'requeue';
      }
      if (error.status === 429) {
        this.setMassiveNotice('Massive 请求太频繁（429）：超过 5 次/分，稍后自动重试。');
        return 'requeue';
      }
      this.setMassiveNotice(`Massive 收盘回补失败：${error.message}${error.detail ? `：${error.detail}` : ''}`);
      return error.status >= 500 || error.status === 0 ? 'requeue' : 'stop';
    }
    if (isNetworkError(error)) {
      return 'requeue';
    }
    this.setMassiveNotice(`Massive 收盘回补失败：${errorText(error)}`);
    return 'stop';
  }

  private readSymbols(): string[] {
    try {
      return this.store.state().symbols.map((row) => row.symbol);
    } catch {
      return [];
    }
  }
}
