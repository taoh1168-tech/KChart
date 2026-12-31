import type { BarInput, MarketStore } from './market-store.js';
import { MARKET_CHANNELS } from './us-market.js';
import type { ProviderState, ProviderStatus } from './us-market.js';

type Notify = (channel: string, payload: unknown) => void;
type StreamKind = 'binance' | 'bybit';

const BINANCE_WS_URL = 'wss://data-stream.binance.vision/ws';
const BYBIT_WS_URL = 'wss://stream.bybit.com/v5/public/spot';
const BINANCE_KLINES_URL = 'https://api.binance.com/api/v3/klines';
const BYBIT_KLINES_URL = 'https://api.bybit.com/v5/market/kline';
const HISTORY_LIMIT = 1000;
// 每个代码至少保留的 1 分钟 K 线数量：启动后不足时向前翻页补齐。
const TARGET_HISTORY_BARS = 5000;
// 每个代码至少保留的日线数量（约 13 年，实际以交易所已有历史为准）。
const TARGET_DAILY_BARS = 5000;
const HISTORY_PAGE_GAP_MS = 250;
const MAX_STREAM_SYMBOLS = 30;
const RECONNECT_MAX_MS = 30_000;
const BYBIT_PING_MS = 20_000;
const HISTORY_GAP_MS = 120;
const SOURCE_BINANCE_WS = 'binance_ws';
const SOURCE_BINANCE_REST = 'binance_rest';
const SOURCE_BYBIT_WS = 'bybit_ws';
const SOURCE_BYBIT_REST = 'bybit_rest';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function numberField(value: unknown): number | null {
  // Binance 和 Bybit 把价格、成交量以字符串发送。
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

interface ParsedBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** 解析 Binance / Bybit REST 返回的一行 K 线： [开盘毫秒, 开, 高, 低, 收, 量, ...]。 */
function parseBarRow(row: unknown): ParsedBar | null {
  if (!Array.isArray(row)) {
    return null;
  }
  const ms = numberField(row[0]);
  const open = numberField(row[1]);
  const high = numberField(row[2]);
  const low = numberField(row[3]);
  const close = numberField(row[4]);
  if (ms === null || open === null || high === null || low === null || close === null) {
    return null;
  }
  return {
    ts: Math.floor(ms / 1000),
    open,
    high,
    low,
    close,
    volume: numberField(row[5]) ?? 0,
  };
}

/**
 * 加密行情：Binance 公开 WebSocket 为主源，断线时切换到 Bybit 公开 WebSocket 备份源（不并行双连）。
 * 历史 1 分钟 K 线用 Binance 公开 REST 回填，失败时退回 Bybit 公开 REST。
 */
export class CryptoMarketData {
  private readonly store: MarketStore;
  private readonly notify: Notify;

  private active = false;
  private windowVisible = true;
  /** 自选列表（只用于校验代码是否在自选里）。 */
  private symbols: string[] = [];
  /** 当前图表里可见的代码；只订阅这些代码。 */
  private visibleSymbols: string[] = [];
  private subscribed = new Set<string>();

  private ws: WebSocket | null = null;
  private wsKind: StreamKind | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;

  private queue: string[] = [];
  private backfilling = false;
  private notice = '';

  private base: ProviderState = 'idle';
  private baseText = '加密行情待连接';
  private baseHint = '';
  private statusValue: ProviderStatus = {
    state: 'idle',
    text: '加密行情待连接',
    hint: '',
    liveSymbols: [],
    maxLive: MAX_STREAM_SYMBOLS,
  };
  private statusKey = '';

  constructor(store: MarketStore, notify: Notify) {
    this.store = store;
    this.notify = notify;
  }

  status(): ProviderStatus {
    return this.statusValue;
  }

  reload(): void {
    if (!this.active) {
      return;
    }
    // 保留当前可见代码重新连接：界面代码列表没变时不会再发一次可见代码。
    const visible = this.visibleSymbols;
    const windowVisible = this.windowVisible;
    this.stop();
    this.start();
    this.windowVisible = windowVisible;
    this.setVisibleSymbols(visible);
  }

  start(): void {
    if (this.active) {
      return;
    }
    this.active = true;
    this.windowVisible = true;
    this.reconnectAttempts = 0;
    this.notice = '';
    this.queue = [];
    this.backfilling = false;
    this.visibleSymbols = [];
    this.subscribed.clear();
    this.clearTimers();
    this.symbols = this.readSymbols();
    // 不直接订阅自选：等界面报告当前图表里可见的代码（见 setVisibleSymbols）。
    // 但历史数据要回填自选里的全部代码，不只回填当前图表显示的代码。
    this.enqueueHistory(this.symbols);
    this.setBase('idle', '等待图表显示代码', '');
  }

  stop(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.symbols = [];
    this.visibleSymbols = [];
    this.queue = [];
    this.notice = '';
    this.subscribed.clear();
    this.clearTimers();
    this.closeSocket();
    this.setBase('idle', '加密行情已停止', '');
  }

  /** 界面报告当前图表里可见的代码；只订阅这些代码。 */
  setVisibleSymbols(raw: string[]): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    const wanted: string[] = [];
    for (const item of raw) {
      const symbol = item.trim().toUpperCase();
      if (symbol && this.symbols.includes(symbol) && !wanted.includes(symbol)) {
        wanted.push(symbol);
      }
    }
    this.visibleSymbols = wanted.slice(0, MAX_STREAM_SYMBOLS);
    this.enqueueHistory(this.visibleSymbols);
    this.reconcile();
  }

  /** 窗口最小化或隐藏时停掉订阅和连接，恢复后再订阅。 */
  setWindowVisible(visible: boolean): void {
    if (this.windowVisible === visible) {
      return;
    }
    this.windowVisible = visible;
    this.reconcile();
  }

  /** 让当前订阅/连接与“窗口可见时的可见代码”保持一致。 */
  private reconcile(): void {
    if (!this.active) {
      return;
    }
    const desired = this.streamSymbols();
    if (desired.length === 0) {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempts = 0;
      if (this.ws) {
        this.closeSocket();
      }
      const text = this.windowVisible ? '等待图表显示代码' : '窗口已隐藏，已暂停实时订阅';
      this.setBase('idle', text, '');
      return;
    }
    const ws = this.ws;
    if (ws && ws.readyState === 1) {
      const removed = [...this.subscribed].filter((item) => !desired.includes(item));
      const added = desired.filter((item) => !this.subscribed.has(item));
      if (removed.length > 0) {
        this.sendUnsubscribe(this.wsKind ?? 'binance', removed);
        for (const item of removed) {
          this.subscribed.delete(item);
        }
      }
      if (added.length > 0) {
        this.sendSubscribe(this.wsKind ?? 'binance', added);
        for (const item of added) {
          this.subscribed.add(item);
        }
      }
    } else if (!ws && !this.reconnectTimer) {
      this.connect('binance');
    }
    this.publishStatus();
  }

  onSymbolAdded(symbol: string): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    // 新加入自选的代码立即回填历史，不必等到它显示在图表里。
    this.enqueueHistory([symbol]);
    this.reconcile();
  }

  onSymbolRemoved(symbol: string): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    this.visibleSymbols = this.visibleSymbols.filter((item) => item !== symbol);
    this.queue = this.queue.filter((item) => item !== symbol);
    this.reconcile();
  }

  /* ---------- 状态 ---------- */

  private setBase(state: ProviderState, text: string, hint: string): void {
    this.base = state;
    this.baseText = text;
    this.baseHint = hint;
    this.publishStatus();
  }

  private setNotice(notice: string): void {
    if (this.notice === notice) {
      return;
    }
    this.notice = notice;
    this.publishStatus();
  }

  private publishStatus(): void {
    const live = this.active ? this.streamSymbols() : [];
    const hints: string[] = [];
    if (this.baseHint) {
      hints.push(this.baseHint);
    }
    if (this.notice) {
      hints.push(this.notice);
    }
    const next: ProviderStatus = {
      state: this.base,
      text: this.baseText,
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

  /** 需要实时订阅的代码：窗口可见时只取图表里可见的代码，隐藏时为空。 */
  private streamSymbols(): string[] {
    return this.windowVisible ? this.visibleSymbols : [];
  }

  private clearTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.wsKind = null;
    this.subscribed.clear();
    if (ws) {
      try {
        ws.close();
      } catch {
        // 忽略关闭异常。
      }
    }
  }

  private connect(kind: StreamKind): void {
    const live = this.streamSymbols();
    if (!this.active || this.ws || live.length === 0) {
      return;
    }
    if (this.reconnectAttempts > 0) {
      this.setBase(
        'reconnecting',
        kind === 'binance' ? 'Bybit 备份源已断开，重连 Binance 中…' : 'Binance 已断开，连接 Bybit 备份源中…',
        '检查电脑网络或防火墙；恢复后会自动重连。',
      );
    } else {
      this.setBase('connecting', 'Binance 连接中…', '');
    }
    const url = kind === 'binance' ? BINANCE_WS_URL : BYBIT_WS_URL;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (error) {
      this.setNotice(`实时连接创建失败：${errorText(error)}`);
      this.scheduleFailover(kind);
      return;
    }
    this.ws = ws;
    this.wsKind = kind;
    this.subscribed = new Set();

    ws.addEventListener('open', () => {
      if (this.ws !== ws) {
        return;
      }
      const current = this.streamSymbols();
      this.subscribed = new Set(current);
      if (current.length > 0) {
        this.sendSubscribe(kind, current);
      }
      if (kind === 'bybit') {
        this.pingTimer = setInterval(() => {
          if (this.ws === ws) {
            try {
              ws.send(JSON.stringify({ op: 'ping' }));
            } catch {
              // 由 close 事件处理重连。
            }
          }
        }, BYBIT_PING_MS);
      }
      this.reconnectAttempts = 0;
      this.notice = '';
      this.setBase(
        'connected',
        kind === 'binance' ? 'Binance 现货实时已连接' : 'Bybit 备份源实时已连接',
        '',
      );
    });
    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) {
        return;
      }
      this.handleMessage(kind, String(event.data));
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) {
        return;
      }
      this.closeSocket();
      if (!this.active) {
        return;
      }
      this.scheduleFailover(kind);
    });
    ws.addEventListener('error', () => {
      // 错误后浏览器会触发 close，由 close 处理切换。
    });
  }

  /** Binance 失败时立即试 Bybit 备份源；Bybit 也失败时指数退避后重试 Binance。 */
  private scheduleFailover(failed: StreamKind): void {
    if (!this.active || this.reconnectTimer) {
      return;
    }
    this.reconnectAttempts += 1;
    const next: StreamKind = failed === 'binance' ? 'bybit' : 'binance';
    const delay =
      failed === 'binance'
        ? 1000
        : Math.min(RECONNECT_MAX_MS, 1000 * 2 ** Math.min(this.reconnectAttempts - 1, 5));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.active) {
        return;
      }
      this.connect(next);
    }, delay);
  }

  private sendSubscribe(kind: StreamKind, symbols: string[]): void {
    if (kind === 'binance') {
      this.send({
        method: 'SUBSCRIBE',
        params: symbols.map((symbol) => `${symbol.toLowerCase()}@kline_1m`),
        id: 1,
      });
    } else {
      this.send({ op: 'subscribe', args: symbols.map((symbol) => `kline.1.${symbol}`) });
    }
  }

  private sendUnsubscribe(kind: StreamKind, symbols: string[]): void {
    if (kind === 'binance') {
      this.send({
        method: 'UNSUBSCRIBE',
        params: symbols.map((symbol) => `${symbol.toLowerCase()}@kline_1m`),
        id: 2,
      });
    } else {
      this.send({ op: 'unsubscribe', args: symbols.map((symbol) => `kline.1.${symbol}`) });
    }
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

  private handleMessage(kind: StreamKind, raw: string): void {
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return;
    }
    if (!decoded || typeof decoded !== 'object') {
      return;
    }
    const message = decoded as Record<string, unknown>;
    if (kind === 'binance') {
      const payload = (message.data && typeof message.data === 'object'
        ? (message.data as Record<string, unknown>)
        : message);
      if (payload.e !== 'kline' || !payload.k || typeof payload.k !== 'object') {
        return;
      }
      const symbol = typeof payload.s === 'string' ? payload.s : '';
      const k = payload.k as Record<string, unknown>;
      const closeTime = numberField(k.t);
      if (!symbol || closeTime === null) {
        return;
      }
      this.saveLiveBar(symbol, {
        ts: Math.floor(closeTime / 1000),
        open: numberField(k.o),
        high: numberField(k.h),
        low: numberField(k.l),
        close: numberField(k.c),
        volume: numberField(k.v) ?? 0,
      }, SOURCE_BINANCE_WS);
      return;
    }
    if (typeof message.topic !== 'string' || !Array.isArray(message.data)) {
      return;
    }
    const parts = message.topic.split('.');
    const symbol = parts[2] ?? '';
    if (!symbol) {
      return;
    }
    for (const item of message.data) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const row = item as Record<string, unknown>;
      const start = numberField(row.start);
      if (start === null) {
        continue;
      }
      this.saveLiveBar(symbol, {
        ts: Math.floor(start / 1000),
        open: numberField(row.open),
        high: numberField(row.high),
        low: numberField(row.low),
        close: numberField(row.close),
        volume: numberField(row.volume) ?? 0,
      }, SOURCE_BYBIT_WS);
    }
  }

  private saveLiveBar(
    symbol: string,
    bar: { ts: number; open: number | null; high: number | null; low: number | null; close: number | null; volume: number },
    source: string,
  ): void {
    if (!this.active || !this.symbols.includes(symbol)) {
      return;
    }
    const { ts, open, high, low, close, volume } = bar;
    if (open === null || high === null || low === null || close === null || ts <= 0) {
      return;
    }
    const input: BarInput = {
      symbol,
      timeframe: '1m',
      ts,
      open,
      high,
      low,
      close,
      volume,
      source,
    };
    try {
      const changed = this.store.upsertBars([input]);
      if (changed === 0) {
        return;
      }
      this.notify(MARKET_CHANNELS.bar, {
        symbol,
        bar: {
          time: input.ts,
          open: input.open,
          high: input.high,
          low: input.low,
          close: input.close,
          volume: input.volume,
          source: input.source,
        },
      });
    } catch {
      // 写库失败时不打断实时流。
    }
  }

  /* ---------- REST 历史回填 ---------- */

  private enqueueHistory(symbols: string[]): void {
    const pending = new Set(this.queue);
    for (const symbol of symbols) {
      if (!pending.has(symbol) && this.symbols.includes(symbol)) {
        this.queue.push(symbol);
        pending.add(symbol);
      }
    }
    if (!this.backfilling) {
      void this.runHistory();
    }
  }

  private async runHistory(): Promise<void> {
    this.backfilling = true;
    try {
      while (this.active && this.queue.length > 0) {
        const symbol = this.queue.shift() as string;
        if (!this.symbols.includes(symbol)) {
          continue;
        }
        await this.fetchHistory(symbol);
        if (this.queue.length > 0) {
          await sleep(HISTORY_GAP_MS);
        }
      }
    } finally {
      this.backfilling = false;
      if (this.active && this.queue.length > 0) {
        void this.runHistory();
      }
    }
  }

  private async fetchHistory(symbol: string): Promise<void> {
    let binanceError: unknown = null;
    let minuteSaved = false;
    try {
      const latest = await this.fetchBinanceHistory(symbol);
      if (!this.active) {
        return;
      }
      this.saveHistory(symbol, latest, SOURCE_BINANCE_REST);
      await this.fillOlder(symbol, SOURCE_BINANCE_REST, (s, end) => this.fetchBinanceHistory(s, end));
      minuteSaved = true;
    } catch (error) {
      binanceError = error;
    }
    if (!this.active) {
      return;
    }
    if (!minuteSaved) {
      try {
        const latest = await this.fetchBybitHistory(symbol);
        if (!this.active) {
          return;
        }
        this.saveHistory(symbol, latest, SOURCE_BYBIT_REST);
        await this.fillOlder(symbol, SOURCE_BYBIT_REST, (s, end) => this.fetchBybitHistory(s, end));
        minuteSaved = true;
      } catch (bybitError) {
        if (!this.active) {
          return;
        }
        this.setNotice(
          `历史 K 线获取失败（${symbol}）：Binance：${errorText(binanceError)}；Bybit：${errorText(bybitError)}`,
        );
      }
    }
    if (!this.active) {
      return;
    }
    // 日线单独拉取；失败不影响已经成功的 1 分钟历史，也不覆盖 1 分钟的失败提示。
    try {
      await this.fetchDailyHistory(symbol);
    } catch (dailyError) {
      if (!this.active) {
        return;
      }
      if (minuteSaved) {
        this.setNotice(`日线历史获取失败（${symbol}）：${errorText(dailyError)}`);
      }
    }
  }

  /** 拉取日线历史：Binance 为主，失败时退回 Bybit，并向前翻页补齐更早的日线。 */
  private async fetchDailyHistory(symbol: string): Promise<void> {
    let binanceError: unknown = null;
    try {
      const latest = await this.fetchBinanceHistory(symbol, undefined, '1d');
      if (!this.active) {
        return;
      }
      this.saveHistory(symbol, latest, SOURCE_BINANCE_REST, true, '1D');
      await this.fillOlderDaily(symbol, SOURCE_BINANCE_REST, (s, end) => this.fetchBinanceHistory(s, end, '1d'));
      return;
    } catch (error) {
      binanceError = error;
    }
    if (!this.active) {
      return;
    }
    try {
      const latest = await this.fetchBybitHistory(symbol, undefined, 'D');
      if (!this.active) {
        return;
      }
      this.saveHistory(symbol, latest, SOURCE_BYBIT_REST, true, '1D');
      await this.fillOlderDaily(symbol, SOURCE_BYBIT_REST, (s, end) => this.fetchBybitHistory(s, end, 'D'));
    } catch (bybitError) {
      throw new Error(`Binance：${errorText(binanceError)}；Bybit：${errorText(bybitError)}`);
    }
  }

  /** 启动后库里的 K 线不足 TARGET_HISTORY_BARS 根时，用 endTime 参数向前翻页补齐更早的数据。 */
  private async fillOlder(
    symbol: string,
    source: string,
    fetchPage: (symbol: string, endTime: number) => Promise<ParsedBar[]>,
  ): Promise<void> {
    await this.fillOlderBars(symbol, source, fetchPage, '1m', TARGET_HISTORY_BARS);
  }

  private async fillOlderDaily(
    symbol: string,
    source: string,
    fetchPage: (symbol: string, endTime: number) => Promise<ParsedBar[]>,
  ): Promise<void> {
    await this.fillOlderBars(symbol, source, fetchPage, '1D', TARGET_DAILY_BARS);
  }

  private async fillOlderBars(
    symbol: string,
    source: string,
    fetchPage: (symbol: string, endTime: number) => Promise<ParsedBar[]>,
    timeframe: string,
    targetBars: number,
  ): Promise<void> {
    let stats = this.store.barStats(symbol, timeframe);
    let added = false;
    while (this.active && this.symbols.includes(symbol) && stats.count < targetBars && stats.firstTs > 0) {
      await sleep(HISTORY_PAGE_GAP_MS);
      if (!this.active) {
        return;
      }
      let page: ParsedBar[];
      try {
        page = await fetchPage(symbol, stats.firstTs * 1000 - 1);
      } catch {
        // 翻页中途失败只停止补旧数据，下次启动再继续；最新的 K 线已经补过了。
        break;
      }
      if (!this.active) {
        return;
      }
      if (page.length === 0) {
        break;
      }
      if (this.saveHistory(symbol, page, source, false, timeframe) > 0) {
        added = true;
      }
      const next = this.store.barStats(symbol, timeframe);
      // 页面没有让最早时间继续往前推（返回了重复数据）时停止，避免死循环。
      if (next.firstTs >= stats.firstTs) {
        break;
      }
      stats = next;
      if (page.length < HISTORY_LIMIT) {
        break;
      }
    }
    if (added) {
      this.notify(MARKET_CHANNELS.refreshed, { symbol });
    }
  }

  private async fetchBinanceHistory(symbol: string, endTime?: number, interval = '1m'): Promise<ParsedBar[]> {
    const endPart = endTime !== undefined ? `&endTime=${Math.floor(endTime)}` : '';
    const url = `${BINANCE_KLINES_URL}?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${HISTORY_LIMIT}${endPart}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const rows = (await response.json()) as unknown;
    if (!Array.isArray(rows)) {
      throw new Error('返回格式不对');
    }
    const out: ParsedBar[] = [];
    for (const row of rows) {
      const bar = parseBarRow(row);
      if (bar) {
        out.push(bar);
      }
    }
    if (out.length === 0 && endTime === undefined) {
      throw new Error('没有数据（代码可能不存在）');
    }
    return out;
  }

  private async fetchBybitHistory(symbol: string, endTime?: number, interval = '1'): Promise<ParsedBar[]> {
    const endPart = endTime !== undefined ? `&end=${Math.floor(endTime)}` : '';
    const url = `${BYBIT_KLINES_URL}?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${HISTORY_LIMIT}${endPart}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = (await response.json()) as { retCode?: unknown; retMsg?: unknown; result?: { list?: unknown } };
    if (Number(payload.retCode ?? -1) !== 0) {
      throw new Error(String(payload.retMsg ?? '返回错误'));
    }
    const rows = payload.result?.list;
    if (!Array.isArray(rows) || rows.length === 0) {
      if (endTime === undefined) {
        throw new Error('没有数据（代码可能不存在）');
      }
      return [];
    }
    const out: ParsedBar[] = [];
    for (const row of rows) {
      const bar = parseBarRow(row);
      if (bar) {
        out.push(bar);
      }
    }
    // Bybit 返回按时间倒序，这里改为升序。
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  private saveHistory(
    symbol: string,
    bars: ParsedBar[],
    source: string,
    notify = true,
    timeframe = '1m',
  ): number {
    if (!this.symbols.includes(symbol) || bars.length === 0) {
      return 0;
    }
    const inputs: BarInput[] = bars.map((bar) => ({
      symbol,
      timeframe,
      ts: bar.ts,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      source,
    }));
    try {
      const changed = this.store.upsertBars(inputs);
      if (notify && changed > 0) {
        this.notify(MARKET_CHANNELS.refreshed, { symbol });
      }
      return changed;
    } catch {
      // 写库失败不打断其他来源。
      return 0;
    }
  }

  private readSymbols(): string[] {
    try {
      return this.store.state().symbols.map((row) => row.symbol);
    } catch {
      return [];
    }
  }
}
