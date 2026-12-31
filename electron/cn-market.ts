import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { BarInput, MarketStore } from './market-store.js';
import { MARKET_CHANNELS } from './us-market.js';
import type { ProviderState, ProviderStatus } from './us-market.js';

type Notify = (channel: string, payload: unknown) => void;

const TENCENT_URL = 'https://qt.gtimg.cn/q=';
const SINA_URL = 'https://hq.sinajs.cn/list=';
const EASTMONEY_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
// 东财多日分时（1 分钟）：最多返回最近 5 个交易日。
const EASTMONEY_TRENDS_URL = 'https://push2his.eastmoney.com/api/qt/stock/trends2/get';
const TRENDS_DAYS = 5;
// 收盘后自动回填最近 5 日 1 分钟 K 线的时间（北京时间 15:05 后）。
const CLOSE_BACKFILL_AFTER_MINUTES = 15 * 60 + 5;
const CLOSE_BACKFILL_CHECK_MS = 60_000;
// 同一代码短时间重复请求时跳过 1 分钟回填，避免启动回填和可见代码回填重复请求。
const MINUTE_BACKFILL_REFRESH_MS = 10 * 60 * 1000;
// 快照轮询间隔（docs/data-source-plan.md：每 3–5 秒一次批量请求）。
const POLL_MS = 3000;
// 快照时间比当前时间早超过这个值就视为休市旧数据，不合成实时 K 线。
const LIVE_STALE_MS = 5 * 60 * 1000;
const MAX_POLL_SYMBOLS = 50;
const SOURCE_TENCENT = 'tencent_snapshot';
const SOURCE_SINA = 'sina_snapshot';
const SOURCE_EASTMONEY = 'eastmoney_1m';
const SOURCE_EASTMONEY_DAILY = 'eastmoney_1d';
const SOURCE_EASTMONEY_5M = 'eastmoney_5m';
const SOURCE_BAOSTOCK_5M = 'baostock_5m';
// 同一代码短时间重复请求时跳过 5 分钟回填。
const FIVE_MIN_REFRESH_MS = 10 * 60 * 1000;
// Baostock 通过本机 Python 库调用：首次取约 5 年 5 分钟历史，之后只补最近变化。
const BAOSTOCK_LOOKBACK_MS = 5 * 365 * 24 * 3600 * 1000;
const BAOSTOCK_TIMEOUT_MS = 120_000;
const BAOSTOCK_MARKER = '__KCHART_JSON__';
const BAOSTOCK_SCRIPT = `
import sys, json
import baostock as bs
code, start, end = sys.argv[1], sys.argv[2], sys.argv[3]
login = bs.login()
if login.error_code != '0':
    print('${BAOSTOCK_MARKER}' + json.dumps({'ok': False, 'error': login.error_msg}))
    sys.exit(0)
try:
    fields = 'date,time,open,high,low,close,volume,amount'
    result = bs.query_history_k_data_plus(code, fields, start_date=start, end_date=end, frequency='5', adjustflag='2')
    if result.error_code != '0':
        # 个别账号/代码不支持分钟前复权时，退回不复权。
        result = bs.query_history_k_data_plus(code, fields, start_date=start, end_date=end, frequency='5', adjustflag='3')
    if result.error_code != '0':
        print('${BAOSTOCK_MARKER}' + json.dumps({'ok': False, 'error': result.error_msg}))
    else:
        rows = []
        while result.next():
            rows.append(result.get_row_data())
        print('${BAOSTOCK_MARKER}' + json.dumps({'ok': True, 'rows': rows}))
finally:
    bs.logout()
`;
const execFileAsync = promisify(execFile);
// 6 位代码（600519、399001），或带交易所前缀的指数代码（SH000001、SZ399001）。
const SYMBOL_PATTERN = /^(SH|SZ|BJ)?\d{6}$/;

interface ParsedBar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface Snapshot {
  /** 接口返回的中文名称（如「贵州茅台」「上证指数」）。 */
  name: string;
  price: number;
  /** 当日累计成交量，单位：手。 */
  cumVolume: number;
  /** 快照时间（秒，UTC）。 */
  ts: number;
}

/** 某代码当前分钟的本地聚合状态。 */
interface LiveBar {
  ts: number;
  /** 本分钟开始前的当日累计成交量（手）。 */
  baseCum: number;
  /** 本分钟最近一次看到的当日累计成交量（手）。 */
  lastCum: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scalePrice(price: number, factor: number): number {
  const scaled = Math.round(price * factor * 100) / 100;
  return scaled > 0 ? scaled : 0.01;
}

function numberField(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/** 去掉 SH/SZ/BJ 前缀后的 6 位代码。 */
function rawCode(symbol: string): string {
  return /^(SH|SZ|BJ)\d{6}$/.test(symbol) ? symbol.slice(2) : symbol;
}

/** 腾讯/新浪的交易所前缀：带前缀的代码以前缀为准；否则沪市 sh、深市 sz、北交所 bj。 */
function exchangePrefix(symbol: string): 'sh' | 'sz' | 'bj' {
  const prefixed = /^(SH|SZ|BJ)\d{6}$/.exec(symbol);
  if (prefixed) {
    return prefixed[1].toLowerCase() as 'sh' | 'sz' | 'bj';
  }
  const code = rawCode(symbol);
  if (code.startsWith('92') || code.startsWith('4') || code.startsWith('8')) {
    return 'bj';
  }
  if (code.startsWith('6') || code.startsWith('5') || code.startsWith('9')) {
    return 'sh';
  }
  return 'sz';
}

/** 腾讯/新浪接口里的代码，例如 sh600519、sh000001、sz399001。 */
function apiKey(symbol: string): string {
  return `${exchangePrefix(symbol)}${rawCode(symbol)}`;
}

/** Baostock 代码，例如 sh.600519、sh.000001、sz.399001；北交所暂不支持，返回 null。 */
function baostockCode(symbol: string): string | null {
  const prefix = exchangePrefix(symbol);
  if (prefix === 'bj') {
    return null;
  }
  return `${prefix}.${rawCode(symbol)}`;
}

/** 东财 secid：沪市 1.，深市和北交所 0.。 */
function eastmoneySecid(symbol: string): string {
  return `${exchangePrefix(symbol) === 'sh' ? '1' : '0'}.${rawCode(symbol)}`;
}

/** 北京时间 YYYY-MM-DD HH:MM 或 YYYYMMDDHHMMSS 转为 UTC 秒。 */
function beijingTime(date: string, time: string): number | null {
  const compact = date.includes('-') ? date : `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const parts = /^(\d{2}):?(\d{2}):?(\d{2})?$/.exec(time.trim());
  if (!parts) {
    return null;
  }
  const ms = Date.parse(`${compact}T${parts[1]}:${parts[2]}:${parts[3] ?? '00'}+08:00`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** 北京时间的日期、星期（0=周日）和当天分钟数。 */
function beijingClock(nowMs: number): { dateKey: string; weekday: number; minutes: number } {
  const beijing = new Date(nowMs + 8 * 3600 * 1000);
  const dateKey = `${beijing.getUTCFullYear()}-${String(beijing.getUTCMonth() + 1).padStart(2, '0')}-${String(beijing.getUTCDate()).padStart(2, '0')}`;
  return {
    dateKey,
    weekday: beijing.getUTCDay(),
    minutes: beijing.getUTCHours() * 60 + beijing.getUTCMinutes(),
  };
}

/** 是否已过 A 股工作日收盘时间（北京时间 15:05）。 */
function isAfterSessionClose(nowMs: number): boolean {
  const clock = beijingClock(nowMs);
  return clock.weekday >= 1 && clock.weekday <= 5 && clock.minutes >= CLOSE_BACKFILL_AFTER_MINUTES;
}

function parseTencentSnapshot(text: string): Map<string, Snapshot> {
  const out = new Map<string, Snapshot>();
  for (const line of text.split(';')) {
    const match = /v_(\w+)="([^"]*)"/.exec(line);
    if (!match) {
      continue;
    }
    const fields = match[2].split('~');
    // 用接口里的完整代码（sh600519 / sh000001 / sz399001）做键，股票的 000001 和上证指数不会混。
    const key = match[1].toLowerCase();
    const price = numberField(fields[3]);
    const cumVolume = numberField(fields[6]);
    const rawTime = fields[30] ?? '';
    if (!key || price === null || price <= 0 || cumVolume === null || rawTime.length < 14) {
      continue;
    }
    const ts = beijingTime(rawTime.slice(0, 8), rawTime.slice(8, 14));
    if (ts === null) {
      continue;
    }
    out.set(key, { name: (fields[1] ?? '').trim(), price, cumVolume, ts });
  }
  return out;
}

/** 只取腾讯快照里的名称，不要求行情价格和时间有效。 */
function parseTencentNames(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(';')) {
    const match = /v_(\w+)="([^"]*)"/.exec(line);
    if (!match) {
      continue;
    }
    const name = (match[2].split('~')[1] ?? '').trim();
    if (name) {
      out.set(match[1].toLowerCase(), name);
    }
  }
  return out;
}

/** 只取新浪快照里的名称。 */
function parseSinaNames(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(';')) {
    const match = /hq_str_(\w+)="([^"]*)"/.exec(line);
    if (!match) {
      continue;
    }
    const name = (match[2].split(',')[0] ?? '').trim();
    if (name) {
      out.set(match[1].toLowerCase(), name);
    }
  }
  return out;
}

function parseSinaSnapshot(text: string): Map<string, Snapshot> {
  const out = new Map<string, Snapshot>();
  for (const line of text.split(';')) {
    const match = /hq_str_(\w+)="([^"]*)"/.exec(line);
    if (!match) {
      continue;
    }
    const fields = match[2].split(',');
    if (fields.length < 32) {
      continue;
    }
    const key = match[1].toLowerCase();
    const price = numberField(fields[3]);
    const volumeShares = numberField(fields[8]);
    const ts = beijingTime(fields[30], fields[31]);
    if (!key || price === null || price <= 0 || volumeShares === null || ts === null) {
      continue;
    }
    out.set(key, { name: (fields[0] ?? '').trim(), price, cumVolume: volumeShares / 100, ts });
  }
  return out;
}

/**
 * A 股行情：腾讯 qt.gtimg.cn 快照每 3 秒轮询当前图表可见的代码，本地合成 1 分钟 K 线；
 * 腾讯失败时用新浪快照备份。历史 1 分钟 K 线用东财 push2his 回填，数据持久化在 cn.db。
 */
export class CnMarketData {
  private readonly store: MarketStore;
  private readonly notify: Notify;

  private active = false;
  private windowVisible = true;
  private symbols: string[] = [];
  private visibleSymbols: string[] = [];
  private visibleFiveMin: string[] = [];
  private live = new Map<string, LiveBar>();

  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private notice = '';

  private queue: Array<{ symbol: string; includeDaily: boolean; include5m: boolean }> = [];
  private historyBusy = false;
  private minuteFetchedAt = new Map<string, number>();
  private fiveMinFetchedAt = new Map<string, number>();
  private closeTimer: NodeJS.Timeout | null = null;
  private lastCloseBackfillDate = '';
  private namesBusy = false;
  private namesQueued = false;

  private base: ProviderState = 'idle';
  private baseText = 'A 股行情待连接';
  private baseHint = '';
  private statusValue: ProviderStatus = {
    state: 'idle',
    text: 'A 股行情待连接',
    hint: '',
    liveSymbols: [],
    maxLive: MAX_POLL_SYMBOLS,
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
    // 保留当前可见代码和周期重新连接：界面列表没变时不会再发一次可见代码。
    const panes = this.visibleSymbols.map((symbol) => ({
      symbol,
      timeframe: this.visibleFiveMin.includes(symbol) ? '5m' : '',
    }));
    const windowVisible = this.windowVisible;
    this.stop();
    this.start();
    this.windowVisible = windowVisible;
    this.setVisiblePanes(panes);
  }

  start(): void {
    if (this.active) {
      return;
    }
    this.active = true;
    this.windowVisible = true;
    this.notice = '';
    this.visibleSymbols = [];
    this.visibleFiveMin = [];
    this.live.clear();
    this.queue = [];
    this.historyBusy = false;
    this.minuteFetchedAt.clear();
    this.fiveMinFetchedAt.clear();
    this.lastCloseBackfillDate = '';
    this.stopPolling();
    this.symbols = this.readSymbols();
    // 不直接轮询自选：等界面报告当前图表里可见的代码和周期（见 setVisiblePanes）。
    this.setBase('idle', '等待图表显示代码', '');
    void this.refreshNames();
    // 每次启动回填自选全部代码的历史：最近 5 个交易日的 1 分钟 K 线和日线；已有数据不会重复写入。
    const now = Date.now();
    if (isAfterSessionClose(now)) {
      // 启动时已经回填过，今天收盘后不再重复触发。
      this.lastCloseBackfillDate = beijingClock(now).dateKey;
    }
    this.enqueueHistory(this.symbols, true);
    this.closeTimer = setInterval(() => this.checkCloseBackfill(), CLOSE_BACKFILL_CHECK_MS);
  }

  stop(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.symbols = [];
    this.visibleSymbols = [];
    this.visibleFiveMin = [];
    this.live.clear();
    this.queue = [];
    this.minuteFetchedAt.clear();
    this.fiveMinFetchedAt.clear();
    this.lastCloseBackfillDate = '';
    if (this.closeTimer) {
      clearInterval(this.closeTimer);
      this.closeTimer = null;
    }
    this.notice = '';
    this.stopPolling();
    this.setBase('idle', 'A 股行情已停止', '');
  }

  /** 界面报告当前图表里可见的代码和周期；只轮询这些代码，只在 5 分钟图可见时回填 5 分钟历史。 */
  setVisiblePanes(raw: Array<{ symbol: string; timeframe: string }>): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    const wanted: string[] = [];
    const fiveMin: string[] = [];
    for (const item of raw) {
      const symbol = String(item?.symbol ?? '').trim().toUpperCase();
      const timeframe = String(item?.timeframe ?? '');
      if (!SYMBOL_PATTERN.test(symbol) || !this.symbols.includes(symbol)) {
        continue;
      }
      if (!wanted.includes(symbol)) {
        wanted.push(symbol);
      }
      if (timeframe === '5m' && !fiveMin.includes(symbol)) {
        fiveMin.push(symbol);
      }
    }
    this.visibleSymbols = wanted.slice(0, MAX_POLL_SYMBOLS);
    this.visibleFiveMin = fiveMin.filter((symbol) => this.visibleSymbols.includes(symbol));
    for (const symbol of this.live.keys()) {
      if (!this.visibleSymbols.includes(symbol)) {
        this.live.delete(symbol);
      }
    }
    this.enqueueHistory(this.visibleSymbols, true, this.visibleFiveMin);
    this.reconcile();
  }

  /** 窗口最小化或隐藏时停止轮询，恢复后再开始。 */
  setWindowVisible(visible: boolean): void {
    if (this.windowVisible === visible) {
      return;
    }
    this.windowVisible = visible;
    if (visible && this.visibleFiveMin.length > 0) {
      this.enqueueHistory(this.visibleFiveMin, false, this.visibleFiveMin);
    }
    this.reconcile();
  }

  onSymbolAdded(symbol: string): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    // 新加入自选的代码立即回填 1 分钟和日线历史，不必等到它显示在图表里。
    this.enqueueHistory([symbol], true);
    this.reconcile();
    void this.refreshNames();
  }

  onSymbolRemoved(symbol: string): void {
    if (!this.active) {
      return;
    }
    this.symbols = this.readSymbols();
    this.visibleSymbols = this.visibleSymbols.filter((item) => item !== symbol);
    this.visibleFiveMin = this.visibleFiveMin.filter((item) => item !== symbol);
    this.queue = this.queue.filter((item) => item.symbol !== symbol);
    this.minuteFetchedAt.delete(symbol);
    this.fiveMinFetchedAt.delete(symbol);
    this.live.delete(symbol);
    this.reconcile();
  }

  private reconcile(): void {
    if (!this.active) {
      return;
    }
    if (this.streamSymbols().length === 0) {
      this.stopPolling();
      const text = this.windowVisible ? '等待图表显示代码' : '窗口已隐藏，已暂停行情轮询';
      this.setBase('idle', text, '');
      return;
    }
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        void this.poll();
      }, POLL_MS);
      void this.poll();
    }
    this.publishStatus();
  }

  private streamSymbols(): string[] {
    return this.windowVisible ? this.visibleSymbols : [];
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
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
      maxLive: MAX_POLL_SYMBOLS,
    };
    const key = `${next.state}|${next.text}|${next.hint}|${next.liveSymbols.join(',')}`;
    if (key === this.statusKey) {
      return;
    }
    this.statusKey = key;
    this.statusValue = next;
    this.notify(MARKET_CHANNELS.status, next);
  }

  /* ---------- 快照轮询 ---------- */

  private async poll(): Promise<void> {
    const symbols = this.streamSymbols();
    if (!this.active || this.polling || symbols.length === 0) {
      return;
    }
    this.polling = true;
    try {
      if (await this.pollTencent(symbols)) {
        return;
      }
      if (!this.active || this.streamSymbols().length === 0) {
        return;
      }
      if (await this.pollSina(symbols)) {
        return;
      }
      if (!this.active) {
        return;
      }
      this.setBase(
        'error',
        'A 股快照获取失败（腾讯、新浪都不可用）',
        '检查电脑网络或防火墙；恢复后会自动继续轮询。',
      );
    } finally {
      this.polling = false;
    }
  }

  private async pollTencent(symbols: string[]): Promise<boolean> {
    try {
      const query = symbols.map(apiKey).join(',');
      const response = await fetch(`${TENCENT_URL}${query}`, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) {
        return false;
      }
      const text = new TextDecoder('gbk').decode(await response.arrayBuffer());
      const snapshots = parseTencentSnapshot(text);
      if (snapshots.size === 0) {
        return false;
      }
      this.applySnapshotNames(snapshots);
      this.applySnapshots(snapshots);
      this.setBase('connected', '腾讯快照已连接（每 3 秒轮询）', '');
      return true;
    } catch {
      return false;
    }
  }

  private async pollSina(symbols: string[]): Promise<boolean> {
    try {
      const query = symbols.map(apiKey).join(',');
      const response = await fetch(`${SINA_URL}${query}`, {
        headers: { Referer: 'https://finance.sina.com.cn' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        return false;
      }
      const text = new TextDecoder('gbk').decode(await response.arrayBuffer());
      const snapshots = parseSinaSnapshot(text);
      if (snapshots.size === 0) {
        return false;
      }
      this.applySnapshotNames(snapshots);
      this.applySnapshots(snapshots, SOURCE_SINA);
      this.setBase('connected', '新浪快照已连接（备份，每 3 秒轮询）', '');
      return true;
    } catch {
      return false;
    }
  }

  /* ---------- 自选名称 ---------- */

  /** 从快照里取出名称，补到还没有名称的自选代码上。 */
  private applySnapshotNames(snapshots: Map<string, Snapshot>): void {
    const updates: Record<string, string> = {};
    for (const symbol of this.streamSymbols()) {
      const name = snapshots.get(apiKey(symbol))?.name;
      if (name) {
        updates[symbol] = name;
      }
    }
    this.saveNames(updates);
  }

  private saveNames(updates: Record<string, string>): void {
    if (Object.keys(updates).length === 0) {
      return;
    }
    try {
      if (this.store.updateSymbolNames(updates)) {
        this.notify('kchart:symbol-names', updates);
      }
    } catch {
      // 名称写库失败不影响行情。
    }
  }

  /** 给自选里所有还没有名称的代码查名称（腾讯优先，新浪备份）。 */
  private async refreshNames(): Promise<void> {
    if (!this.active) {
      return;
    }
    if (this.namesBusy) {
      this.namesQueued = true;
      return;
    }
    this.namesBusy = true;
    try {
      do {
        this.namesQueued = false;
        const missing = this.readMissingNames();
        if (missing.length === 0) {
          break;
        }
        const names = await this.fetchNames(missing);
        if (!this.active) {
          break;
        }
        const updates: Record<string, string> = {};
        for (const symbol of missing) {
          const name = names.get(apiKey(symbol));
          if (name) {
            updates[symbol] = name;
          }
        }
        this.saveNames(updates);
      } while (this.namesQueued && this.active);
    } finally {
      this.namesBusy = false;
    }
  }

  private readMissingNames(): string[] {
    try {
      return this.store
        .state()
        .symbols.filter((row) => !row.name.trim() && SYMBOL_PATTERN.test(row.symbol))
        .map((row) => row.symbol);
    } catch {
      return [];
    }
  }

  private async fetchNames(symbols: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (let i = 0; i < symbols.length; i += MAX_POLL_SYMBOLS) {
      const chunk = symbols.slice(i, i + MAX_POLL_SYMBOLS);
      const query = chunk.map(apiKey).join(',');
      try {
        const response = await fetch(`${TENCENT_URL}${query}`, { signal: AbortSignal.timeout(10_000) });
        if (response.ok) {
          const text = new TextDecoder('gbk').decode(await response.arrayBuffer());
          for (const [key, name] of parseTencentNames(text)) {
            out.set(key, name);
          }
        }
      } catch {
        // 腾讯失败时下面用新浪补。
      }
      const still = chunk.filter((symbol) => !out.has(apiKey(symbol)));
      if (still.length === 0) {
        continue;
      }
      try {
        const response = await fetch(`${SINA_URL}${still.map(apiKey).join(',')}`, {
          headers: { Referer: 'https://finance.sina.com.cn' },
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) {
          const text = new TextDecoder('gbk').decode(await response.arrayBuffer());
          for (const [key, name] of parseSinaNames(text)) {
            out.set(key, name);
          }
        }
      } catch {
        // 名称查不到时保持为空，下次再加入或启动时重试。
      }
    }
    return out;
  }

  private applySnapshots(snapshots: Map<string, Snapshot>, source = SOURCE_TENCENT): void {
    const now = Date.now();
    for (const symbol of this.streamSymbols()) {
      const snapshot = snapshots.get(apiKey(symbol));
      if (!snapshot) {
        continue;
      }
      if (now - snapshot.ts * 1000 > LIVE_STALE_MS) {
        // 休市或停牌：快照时间太旧，不合成 K 线。
        continue;
      }
      this.applySnapshot(symbol, snapshot, source);
    }
  }

  /** 把一条快照并入当前分钟的本地 K 线；跨分钟时自动开新的一分钟。 */
  private applySnapshot(symbol: string, snapshot: Snapshot, source: string): void {
    if (!this.active || !this.streamSymbols().includes(symbol)) {
      return;
    }
    const minute = Math.floor(snapshot.ts / 60) * 60;
    const cum = Math.max(0, snapshot.cumVolume);
    let bar = this.live.get(symbol);
    if (bar && minute < bar.ts) {
      return;
    }
    if (!bar || minute > bar.ts) {
      // 跨分钟：同一交易日的累计量继续增加，就用上一分钟最后的累计量作为新一分钟的起点；
      // 跨日或累计量变小时（新交易日重新计数）从 0 开始。
      const baseCum = bar && cum >= bar.lastCum ? bar.lastCum : 0;
      bar = {
        ts: minute,
        baseCum,
        lastCum: Math.max(cum, baseCum),
        open: snapshot.price,
        high: snapshot.price,
        low: snapshot.price,
        close: snapshot.price,
      };
      this.live.set(symbol, bar);
    } else {
      bar.high = Math.max(bar.high, snapshot.price);
      bar.low = Math.min(bar.low, snapshot.price);
      bar.close = snapshot.price;
      bar.lastCum = Math.max(bar.lastCum, cum);
    }
    const input: BarInput = {
      symbol,
      timeframe: '1m',
      ts: bar.ts,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: Math.max(0, cum - bar.baseCum),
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
      // 写库失败时不打断轮询。
    }
  }

  /* ---------- 东财历史回填 ---------- */

  private enqueueHistory(symbols: string[], includeDaily = true, fiveMinSymbols: string[] = []): void {
    const pending = new Map(this.queue.map((item) => [item.symbol, item]));
    for (const symbol of symbols) {
      if (!this.symbols.includes(symbol)) {
        continue;
      }
      const include5m = fiveMinSymbols.includes(symbol);
      const existing = pending.get(symbol);
      if (existing) {
        if (includeDaily) {
          existing.includeDaily = true;
        }
        if (include5m) {
          existing.include5m = true;
        }
        continue;
      }
      const item = { symbol, includeDaily, include5m };
      this.queue.push(item);
      pending.set(symbol, item);
    }
    if (!this.historyBusy) {
      void this.runHistory();
    }
  }

  /** 工作日收盘后（北京时间 15:05 起）回填自选全部代码最近 5 日的 1 分钟 K 线和日线，每天一次。 */
  private checkCloseBackfill(): void {
    if (!this.active) {
      return;
    }
    const now = Date.now();
    const dateKey = beijingClock(now).dateKey;
    if (!isAfterSessionClose(now) || this.lastCloseBackfillDate === dateKey) {
      return;
    }
    this.lastCloseBackfillDate = dateKey;
    this.symbols = this.readSymbols();
    // 收盘回填必须取到收盘后的最新 5 日数据：清掉 10 分钟去重记录，启动或可见代码刚取过也再取一次。
    this.minuteFetchedAt.clear();
    this.enqueueHistory(this.symbols, true);
  }

  private async runHistory(): Promise<void> {
    this.historyBusy = true;
    try {
      while (this.active && this.queue.length > 0) {
        const item = this.queue.shift();
        if (!item || !this.symbols.includes(item.symbol)) {
          continue;
        }
        await this.fetchHistory(item.symbol, item.includeDaily, item.include5m);
        if (this.queue.length > 0) {
          await sleep(150);
        }
      }
    } finally {
      this.historyBusy = false;
      if (this.active && this.queue.length > 0) {
        void this.runHistory();
      }
    }
  }

  private async fetchHistory(symbol: string, includeDaily = true, include5m = false): Promise<void> {
    let minuteAdded = false;
    let dailyAdded = false;
    let fiveMinAdded = false;
    let failed: unknown = null;
    let baostockFailed: unknown = null;
    const now = Date.now();
    const lastMinute = this.minuteFetchedAt.get(symbol) ?? 0;
    if (now - lastMinute >= MINUTE_BACKFILL_REFRESH_MS) {
      this.minuteFetchedAt.set(symbol, now);
      try {
        const bars = await this.fetchMinuteHistory(symbol);
        if (!this.active) {
          return;
        }
        if (bars.length > 0) {
          minuteAdded = this.saveBars(symbol, bars, '1m', SOURCE_EASTMONEY);
        }
      } catch (error) {
        failed = error;
      }
    }
    if (includeDaily) {
      try {
        const bars = await this.fetchDailyHistory(symbol);
        if (!this.active) {
          return;
        }
        if (bars.length > 0) {
          dailyAdded = this.saveBars(symbol, bars, '1D', SOURCE_EASTMONEY_DAILY);
        }
      } catch (error) {
        failed = failed ?? error;
      }
    }
    if (!this.active) {
      return;
    }
    if (include5m && this.windowVisible) {
      const last5 = this.fiveMinFetchedAt.get(symbol) ?? 0;
      if (now - last5 >= FIVE_MIN_REFRESH_MS) {
        this.fiveMinFetchedAt.set(symbol, now);
        // 最近一段 5 分钟历史用东财，长期历史用 Baostock。
        try {
          const bars = await this.fetchEastmoney5m(symbol);
          if (!this.active) {
            return;
          }
          if (bars.length > 0) {
            fiveMinAdded = this.saveBars(symbol, bars, '5m', SOURCE_EASTMONEY_5M) || fiveMinAdded;
          }
        } catch (error) {
          failed = failed ?? error;
        }
        if (!this.active) {
          return;
        }
        try {
          const bars = await this.fetchBaostock5m(symbol);
          if (!this.active) {
            return;
          }
          if (bars.length > 0) {
            fiveMinAdded = this.saveBars(symbol, bars, '5m', SOURCE_BAOSTOCK_5M) || fiveMinAdded;
          }
        } catch (error) {
          baostockFailed = error;
        }
      }
    }
    if (!this.active) {
      return;
    }
    if (minuteAdded || dailyAdded || fiveMinAdded) {
      this.notify(MARKET_CHANNELS.refreshed, { symbol });
    }
    if (failed) {
      this.setNotice(
        `A 股历史 K 线获取失败（${symbol}）：${failed instanceof Error ? failed.message : String(failed)}`,
      );
    } else if (baostockFailed) {
      this.setNotice(
        `Baostock 5 分钟历史获取失败（${symbol}）：${baostockFailed instanceof Error ? baostockFailed.message : String(baostockFailed)}；5 分钟图暂用东财最近数据`,
      );
    } else if (this.notice) {
      this.setNotice('');
    }
  }

  /** 东财 5 分钟 K 线（最近一段，约 1–2 个月，前复权）。 */
  private async fetchEastmoney5m(symbol: string): Promise<ParsedBar[]> {
    const url =
      `${EASTMONEY_URL}?secid=${eastmoneySecid(symbol)}&ut=fa5fd1943c7b386f172d6893dbfba10b` +
      '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57' +
      '&klt=5&fqt=1&beg=0&end=20500101&lmt=1000000';
    const rows = await this.fetchEastmoneyRows(url, 'klines');
    const bars: ParsedBar[] = [];
    for (const row of rows) {
      if (typeof row !== 'string') {
        continue;
      }
      const fields = row.split(',');
      if (fields.length < 6) {
        continue;
      }
      const [day, hm] = fields[0].split(' ');
      const ts = day && hm ? beijingTime(day, hm) : null;
      const open = numberField(fields[1]);
      const close = numberField(fields[2]);
      const high = numberField(fields[3]);
      const low = numberField(fields[4]);
      const volume = numberField(fields[5]) ?? 0;
      if (ts === null || open === null || close === null || high === null || low === null || close <= 0) {
        continue;
      }
      bars.push({ ts, open, high, low, close, volume });
    }
    return bars;
  }

  /** Baostock 5 分钟历史（前复权，约 5 年）：首次取 5 年，之后从已有最后一天前 3 天补起。 */
  private async fetchBaostock5m(symbol: string): Promise<ParsedBar[]> {
    const code = baostockCode(symbol);
    if (!code) {
      return [];
    }
    const now = Date.now();
    const range = this.store.sourceRange(symbol, '5m', SOURCE_BAOSTOCK_5M);
    const start = beijingClock(
      range.lastTs > 0 ? (range.lastTs - 3 * 24 * 3600) * 1000 : now - BAOSTOCK_LOOKBACK_MS,
    ).dateKey;
    const end = beijingClock(now).dateKey;
    const python = process.env.KCHART_PYTHON || 'python';
    let stdout = '';
    try {
      const result = await execFileAsync(python, ['-X', 'utf8', '-c', BAOSTOCK_SCRIPT, code, start, end], {
        timeout: BAOSTOCK_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
      stdout = String(result.stdout ?? '');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const stderr = (error as { stderr?: unknown }).stderr;
      const extra = typeof stderr === 'string' && stderr.trim() ? `：${stderr.trim().slice(0, 200)}` : '';
      throw new Error(`调用 Baostock 失败（${detail.slice(0, 120)}${extra}）`);
    }
    const line = stdout.split(/\r?\n/).find((item) => item.startsWith(BAOSTOCK_MARKER));
    if (!line) {
      throw new Error('Baostock 返回格式不对');
    }
    const payload = JSON.parse(line.slice(BAOSTOCK_MARKER.length)) as {
      ok?: unknown;
      error?: unknown;
      rows?: unknown;
    };
    if (!payload.ok) {
      throw new Error(String(payload.error ?? 'Baostock 登录或查询失败'));
    }
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const bars: ParsedBar[] = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 7) {
        continue;
      }
      const date = String(row[0] ?? '');
      const rawTime = String(row[1] ?? '');
      if (rawTime.length < 12) {
        continue;
      }
      const day = date.length >= 8 ? date : rawTime.slice(0, 8);
      const ts = beijingTime(day, `${rawTime.slice(8, 10)}:${rawTime.slice(10, 12)}`);
      const open = numberField(row[2]);
      const high = numberField(row[3]);
      const low = numberField(row[4]);
      const close = numberField(row[5]);
      // Baostock 成交量单位是股，这里换成手，和东财/腾讯一致。
      const volume = (numberField(row[6]) ?? 0) / 100;
      if (ts === null || open === null || high === null || low === null || close === null || close <= 0) {
        continue;
      }
      bars.push({ ts, open, high, low, close, volume });
    }
    return bars;
  }

  private saveBars(symbol: string, bars: ParsedBar[], timeframe: string, source: string): boolean {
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
      return this.store.upsertBars(inputs) > 0;
    } catch {
      // 写库失败不打断其他来源。
      return false;
    }
  }

  /** 东财多日分时（最近 5 个交易日，约 1200 根 1 分钟 K 线）。 */
  private async fetchMinuteHistory(symbol: string): Promise<ParsedBar[]> {
    const url =
      `${EASTMONEY_TRENDS_URL}?secid=${eastmoneySecid(symbol)}` +
      '&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58' +
      `&ndays=${TRENDS_DAYS}&iscr=0`;
    const rows = await this.fetchEastmoneyRows(url, 'trends');
    const bars: ParsedBar[] = [];
    let prevDay = '';
    let prevClose = 0;
    for (const row of rows) {
      // 每行格式："YYYY-MM-DD HH:MM,开,收,高,低,量(手),额,均价"
      if (typeof row !== 'string') {
        continue;
      }
      const fields = row.split(',');
      if (fields.length < 6) {
        continue;
      }
      const [day, hm] = fields[0].split(' ');
      const ts = day && hm ? beijingTime(day, hm) : null;
      const rawOpen = numberField(fields[1]) ?? 0;
      const close = numberField(fields[2]);
      const high = numberField(fields[3]);
      const low = numberField(fields[4]);
      const volume = numberField(fields[5]) ?? 0;
      if (ts === null || close === null || high === null || low === null || close <= 0) {
        continue;
      }
      // 东财多日分时里，只有当天的开盘价有效；以前各天的开盘价是 0，
      // 这时用同一交易日上一分钟的收盘价当开盘价（当天第一根用收盘价）。
      const open = rawOpen > 0 ? rawOpen : day === prevDay ? prevClose : close;
      bars.push({ ts, open, high, low, close, volume });
      prevDay = day;
      prevClose = close;
    }
    return bars;
  }

  /**
   * 东财日线（等比前复权）：东财自带的 fqt=1（等差前复权）对高分红股早期会出现负价，
   * 所以改用 fqt=2（后复权，始终为正）再按最新一天的实际收盘价等比缩放，
   * 这样最新价格与实际价一致、除权日不跳空、历史也不会出现负数。
   */
  private async fetchDailyHistory(symbol: string): Promise<ParsedBar[]> {
    const secid = eastmoneySecid(symbol);
    const adjustedRows = await this.fetchEastmoneyRows(this.dailyKlineUrl(secid, 2), 'klines');
    const rawRows = await this.fetchEastmoneyRows(this.dailyKlineUrl(secid, 0), 'klines');
    const adjusted = this.parseDailyRows(adjustedRows);
    const raw = this.parseDailyRows(rawRows);
    if (adjusted.length === 0) {
      return [];
    }
    // 用两个序列最后一个相同交易日的收盘价求等比缩放系数。
    let factor = 1;
    const actualByTs = new Map(raw.map((bar) => [bar.ts, bar.close]));
    for (let i = adjusted.length - 1; i >= 0; i -= 1) {
      const actual = actualByTs.get(adjusted[i].ts);
      if (actual !== undefined && actual > 0 && adjusted[i].close > 0) {
        factor = actual / adjusted[i].close;
        break;
      }
    }
    return adjusted.map((bar) => ({
      ts: bar.ts,
      open: scalePrice(bar.open, factor),
      high: scalePrice(bar.high, factor),
      low: scalePrice(bar.low, factor),
      close: scalePrice(bar.close, factor),
      volume: bar.volume,
    }));
  }

  private dailyKlineUrl(secid: string, fqt: 0 | 1 | 2): string {
    return (
      `${EASTMONEY_URL}?secid=${secid}&ut=fa5fd1943c7b386f172d6893dbfba10b` +
      `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=${fqt}&beg=0&end=20500101&lmt=10000`
    );
  }

  private parseDailyRows(rows: unknown[]): ParsedBar[] {
    const bars: ParsedBar[] = [];
    for (const row of rows) {
      // 每行格式："YYYY-MM-DD,开,收,高,低,量(手),额"。
      const parsed = this.parseHistoryRow(row);
      if (parsed && parsed.open > 0 && parsed.close > 0 && parsed.high > 0 && parsed.low > 0) {
        bars.push(parsed);
      }
    }
    return bars;
  }

  private async fetchEastmoneyRows(url: string, field: 'klines' | 'trends'): Promise<unknown[]> {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      rc?: unknown;
      data?: Record<string, unknown> | null;
    };
    if (Number(payload.rc ?? -1) !== 0) {
      throw new Error('返回错误');
    }
    const rows = payload.data?.[field];
    return Array.isArray(rows) ? rows : [];
  }

  /** 解析东财日线一行："YYYY-MM-DD,开,收,高,低,量(手),额"。 */
  private parseHistoryRow(row: unknown): ParsedBar | null {
    if (typeof row !== 'string') {
      return null;
    }
    const fields = row.split(',');
    if (fields.length < 6) {
      return null;
    }
    // 日线时间存为当天 UTC 中午（北京时间 20:00），按美东交易日分组时不会掉到前一天。
    const day = fields[0].trim();
    const ms = Date.parse(`${day}T12:00:00Z`);
    const ts = Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
    const open = numberField(fields[1]);
    const close = numberField(fields[2]);
    const high = numberField(fields[3]);
    const low = numberField(fields[4]);
    const volume = numberField(fields[5]) ?? 0;
    if (ts === null || open === null || close === null || high === null || low === null) {
      return null;
    }
    return { ts, open, high, low, close, volume };
  }

  private readSymbols(): string[] {
    try {
      return this.store.state().symbols.map((row) => row.symbol);
    } catch {
      return [];
    }
  }
}
