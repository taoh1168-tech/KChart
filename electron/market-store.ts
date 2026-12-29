import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const MARKETS = [
  { id: 'us', label: '美股', file: 'us.db' },
  { id: 'cn', label: 'A股', file: 'cn.db' },
  { id: 'crypto', label: '加密', file: 'crypto.db' },
] as const;

export type MarketId = (typeof MARKETS)[number]['id'];

export interface MarketInfo {
  id: MarketId;
  label: string;
  file: string;
}

export interface SymbolRow {
  symbol: string;
  name: string;
  addedAt: string;
}

export interface StoreState {
  activeMarket: MarketId;
  dbPath: string;
  symbols: SymbolRow[];
  markets: MarketInfo[];
}

export interface BarInput {
  symbol: string;
  timeframe: string;
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source: string;
}

export interface BarRow {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source: string;
}

const SCHEMA_VERSION = '1';
const SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.\-^=]{0,19}$/;

export function isMarketId(value: unknown): value is MarketId {
  return typeof value === 'string' && MARKETS.some((market) => market.id === value);
}

export function normalizeSymbol(raw: unknown): string {
  const symbol = String(raw ?? '').trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new Error('代码格式不对：只允许字母、数字、点、短横线、^、=，长度 1–20 位，例如 AAPL、600519、SH000001、BTCUSDT。');
  }
  return symbol;
}

export class MarketStore {
  private readonly dataDir: string;
  private readonly settingsPath: string;
  private db: DatabaseSync | null = null;
  private active: MarketId | null = null;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.settingsPath = path.join(dataDir, 'settings.json');
  }

  init(): StoreState {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const saved = this.readSettings();
    this.open(isMarketId(saved) ? saved : 'us');
    return this.state();
  }

  switchMarket(raw: unknown): StoreState {
    if (!isMarketId(raw)) {
      throw new Error('未知的市场。');
    }
    if (raw === this.active && this.db) {
      return this.state();
    }
    const previous = this.active;
    this.close();
    try {
      this.open(raw);
    } catch (error) {
      if (previous) {
        this.open(previous);
      }
      throw error;
    }
    this.writeSettings(raw);
    return this.state();
  }

  addSymbol(rawSymbol: unknown, rawName: unknown): StoreState {
    const db = this.requireDb();
    const symbol = normalizeSymbol(rawSymbol);
    const name = String(rawName ?? '').trim().slice(0, 40);
    const result = db
      .prepare('INSERT OR IGNORE INTO watchlist (symbol, name, added_at) VALUES (?, ?, ?)')
      .run(symbol, name, new Date().toISOString());
    if (Number(result.changes) === 0) {
      throw new Error(`「${symbol}」已经在${this.activeLabel()}自选里。`);
    }
    return this.state();
  }

  /** 给自选里还没有名称的代码补上名称；返回是否有更新。 */
  updateSymbolNames(names: Record<string, string>): boolean {
    const db = this.requireDb();
    const statement = db.prepare("UPDATE watchlist SET name = ? WHERE symbol = ? AND name = ''");
    let changed = false;
    for (const [rawSymbol, rawName] of Object.entries(names)) {
      const symbol = String(rawSymbol ?? '').trim().toUpperCase();
      const name = String(rawName ?? '').trim().slice(0, 40);
      if (!symbol || !name) {
        continue;
      }
      const result = statement.run(name, symbol);
      if (Number(result.changes) > 0) {
        changed = true;
      }
    }
    return changed;
  }

  removeSymbol(rawSymbol: unknown): StoreState {
    const db = this.requireDb();
    const symbol = normalizeSymbol(rawSymbol);
    const result = db.prepare('DELETE FROM watchlist WHERE symbol = ?').run(symbol);
    if (Number(result.changes) === 0) {
      throw new Error(`${this.activeLabel()}自选里没有「${symbol}」。`);
    }
    if (this.active === 'us' || this.active === 'crypto' || this.active === 'cn') {
      db.prepare('DELETE FROM bars WHERE symbol = ?').run(symbol);
    }
    return this.state();
  }

  state(): StoreState {
    const db = this.requireDb();
    if (!this.active) {
      throw new Error('还没有打开任何市场数据库。');
    }
    const rows = db
      .prepare('SELECT symbol, name, added_at FROM watchlist ORDER BY added_at ASC, symbol ASC')
      .all() as unknown as Array<{ symbol: string; name: string; added_at: string }>;
    return {
      activeMarket: this.active,
      dbPath: this.activeDbPath(),
      symbols: rows.map((row) => ({
        symbol: row.symbol,
        name: row.name,
        addedAt: row.added_at,
      })),
      markets: MARKETS.map((market) => ({ id: market.id, label: market.label, file: market.file })),
    };
  }

  upsertBars(bars: BarInput[]): number {
    const db = this.requireBarsDb();
    if (bars.length === 0) {
      return 0;
    }
    // 同一分钟只存一个来源。优先级（高到低）：
    // 加密：binance_ws（Binance 实时） > bybit_ws（Bybit 备份实时） > binance_rest（Binance 历史） > bybit_rest（Bybit 历史）。
    // 实时流必须高于历史回填，否则备份源实时 K 线会被回填的同一分钟数据挡住。
    // A 股：tencent_snapshot（腾讯快照合成） > sina_snapshot（新浪快照备份） > eastmoney_1m / eastmoney_1d / eastmoney_5m（东财历史） > baostock_5m（Baostock 长期 5 分钟历史）。
    // 美股：massive_sip（Massive 收盘全市场） > alpaca_sip（Alpaca 全市场 SIP） > alpaca_iex（IEX 实时）
    // > tiingo_24x5（Tiingo 24x5 衍生） > tiingo_iex（Tiingo IEX）。
    // 同级覆盖（同一来源刷新）；低优先级不覆盖高优先级。Massive 收盘回补用于校正当天数据，Tiingo 只填空缺。
    const statement = db.prepare(`
      INSERT INTO bars (symbol, timeframe, ts, open, high, low, close, volume, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol, timeframe, ts) DO UPDATE SET
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        source = excluded.source
      WHERE (CASE excluded.source
               WHEN 'tencent_snapshot' THEN 13
               WHEN 'sina_snapshot' THEN 12
               WHEN 'eastmoney_1m' THEN 11
               WHEN 'eastmoney_1d' THEN 11
               WHEN 'eastmoney_5m' THEN 11
               WHEN 'binance_ws' THEN 10
               WHEN 'bybit_ws' THEN 9
               WHEN 'binance_rest' THEN 8
               WHEN 'bybit_rest' THEN 7
               WHEN 'massive_sip' THEN 6
               WHEN 'alpaca_sip' THEN 5
               WHEN 'alpaca_iex' THEN 4
               WHEN 'tiingo_24x5' THEN 3
               WHEN 'baostock_5m' THEN 3
               WHEN 'tiingo_iex' THEN 2
               ELSE 1
             END)
            >=
            (CASE bars.source
               WHEN 'tencent_snapshot' THEN 13
               WHEN 'sina_snapshot' THEN 12
               WHEN 'eastmoney_1m' THEN 11
               WHEN 'eastmoney_1d' THEN 11
               WHEN 'eastmoney_5m' THEN 11
               WHEN 'binance_ws' THEN 10
               WHEN 'bybit_ws' THEN 9
               WHEN 'binance_rest' THEN 8
               WHEN 'bybit_rest' THEN 7
               WHEN 'massive_sip' THEN 6
               WHEN 'alpaca_sip' THEN 5
               WHEN 'alpaca_iex' THEN 4
               WHEN 'tiingo_24x5' THEN 3
               WHEN 'baostock_5m' THEN 3
               WHEN 'tiingo_iex' THEN 2
               ELSE 1
             END)
    `);
    let changed = 0;
    db.exec('BEGIN');
    try {
      for (const bar of bars) {
        const result = statement.run(
          bar.symbol,
          bar.timeframe,
          Math.trunc(bar.ts),
          bar.open,
          bar.high,
          bar.low,
          bar.close,
          bar.volume,
          bar.source,
        );
        changed += Number(result.changes);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return changed;
  }

  /** 某代码某周期已存 K 线的数量和最早时间（秒）；没有数据时 firstTs 为 0。 */
  barStats(symbol: string, timeframe = '1m'): { count: number; firstTs: number } {
    const db = this.requireBarsDb();
    const row = db
      .prepare('SELECT COUNT(*) AS count, MIN(ts) AS first FROM bars WHERE symbol = ? AND timeframe = ?')
      .get(symbol, timeframe) as unknown as { count?: number; first?: number | null } | undefined;
    return { count: Number(row?.count ?? 0), firstTs: Number(row?.first ?? 0) };
  }

  /** 某来源在某代码某周期里的最早和最晚时间（秒）；没有数据时都为 0。 */
  sourceRange(symbol: string, timeframe: string, source: string): { firstTs: number; lastTs: number } {
    const db = this.requireBarsDb();
    const row = db
      .prepare(
        'SELECT MIN(ts) AS first, MAX(ts) AS last FROM bars WHERE symbol = ? AND timeframe = ? AND source = ?',
      )
      .get(symbol, timeframe, source) as unknown as
      | { first?: number | null; last?: number | null }
      | undefined;
    return { firstTs: Number(row?.first ?? 0), lastTs: Number(row?.last ?? 0) };
  }

  getBars(symbol: string, timeframe = '1m', limit = 5000): BarRow[] {
    const db = this.requireBarsDb();
    const rows = db
      .prepare(
        'SELECT ts, open, high, low, close, volume, source FROM bars WHERE symbol = ? AND timeframe = ? ORDER BY ts DESC LIMIT ?',
      )
      .all(symbol, timeframe, limit) as unknown as Array<{
      ts: number;
      open: number;
      high: number;
      low: number;
      close: number;
      volume: number;
      source: string;
    }>;
    return rows.reverse().map((row) => ({
      time: Number(row.ts),
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
      source: row.source,
    }));
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.active = null;
  }

  private open(market: MarketId): void {
    const info = MARKETS.find((item) => item.id === market);
    if (!info) {
      throw new Error('未知的市场。');
    }
    const db = new DatabaseSync(path.join(this.dataDir, info.file));
    try {
      db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
      db.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS watchlist (
          symbol TEXT PRIMARY KEY,
          name TEXT NOT NULL DEFAULT '',
          added_at TEXT NOT NULL
        );
      `);
      if (market === 'us' || market === 'crypto' || market === 'cn') {
        db.exec(`
          CREATE TABLE IF NOT EXISTS bars (
            symbol TEXT NOT NULL,
            timeframe TEXT NOT NULL,
            ts INTEGER NOT NULL,
            open REAL NOT NULL,
            high REAL NOT NULL,
            low REAL NOT NULL,
            close REAL NOT NULL,
            volume REAL NOT NULL,
            source TEXT NOT NULL,
            PRIMARY KEY (symbol, timeframe, ts)
          ) WITHOUT ROWID;
        `);
      }
      const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('market') as unknown as
        | { value?: string }
        | undefined;
      const recorded = row?.value;
      if (recorded !== undefined && recorded !== market) {
        throw new Error(`数据库 ${info.file} 属于市场「${recorded}」，不能当作「${market}」打开。`);
      }
      const setMeta = db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
      setMeta.run('market', market);
      setMeta.run('schema_version', SCHEMA_VERSION);
    } catch (error) {
      db.close();
      throw error;
    }
    this.db = db;
    this.active = market;
  }

  private requireDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('还没有打开任何市场数据库。');
    }
    return this.db;
  }

  private requireBarsDb(): DatabaseSync {
    const db = this.requireDb();
    if (this.active !== 'us' && this.active !== 'crypto' && this.active !== 'cn') {
      throw new Error('只有美股、加密和 A 股数据库保存 K 线。');
    }
    return db;
  }

  private activeLabel(): string {
    const info = MARKETS.find((item) => item.id === this.active);
    return info ? `「${info.label}」` : '';
  }

  private activeDbPath(): string {
    const info = MARKETS.find((item) => item.id === this.active);
    return info ? path.join(this.dataDir, info.file) : '';
  }

  private readSettings(): unknown {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && 'activeMarket' in parsed) {
        return (parsed as { activeMarket: unknown }).activeMarket;
      }
    } catch {
      // 第一次启动或文件损坏时回到默认市场。
    }
    return null;
  }

  private writeSettings(market: MarketId): void {
    try {
      fs.writeFileSync(this.settingsPath, `${JSON.stringify({ activeMarket: market }, null, 2)}\n`, 'utf8');
    } catch {
      // 设置写不进去不影响本次切换。
    }
  }
}
