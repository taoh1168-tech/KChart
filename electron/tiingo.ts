import fs from 'node:fs';
import path from 'node:path';

export interface TiingoConfig {
  token: string;
  restUrl: string;
}

export type TiingoConfigLoad =
  | { status: 'ok'; config: TiingoConfig }
  | { status: 'missing' }
  | { status: 'invalid' };

/** derived = “24x5”多场所衍生 K 线；iex = IEX 单所 1 分钟历史。 */
export type TiingoFeed = 'derived' | 'iex';

export interface TiingoBar {
  /** UTC 秒。 */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const DEFAULT_REST = 'https://api.tiingo.com';

export function loadTiingoConfigResult(dataDir: string): TiingoConfigLoad {
  let token = process.env.KCHART_TIINGO_TOKEN?.trim() ?? '';
  if (!token) {
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(dataDir, 'tiingo.json'), 'utf8');
    } catch {
      // 没有本地配置文件：按未配置处理，Tiingo 是可选的补充源。
      return { status: 'missing' };
    }
    try {
      const parsed = JSON.parse(raw) as { token?: unknown };
      if (typeof parsed.token !== 'string') {
        return { status: 'invalid' };
      }
      token = parsed.token.trim();
    } catch {
      return { status: 'invalid' };
    }
  }
  if (!token) {
    return { status: 'invalid' };
  }
  const restUrl = (process.env.KCHART_TIINGO_REST_URL?.trim() || DEFAULT_REST).replace(/\/+$/, '');
  return { status: 'ok', config: { token, restUrl } };
}

export class TiingoError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, message: string, detail = '') {
    super(message);
    this.name = 'TiingoError';
    this.status = status;
    this.detail = detail;
  }
}

function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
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

function parseBar(raw: unknown): TiingoBar | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const item = raw as Record<string, unknown>;
  const time = typeof item.date === 'string' ? Date.parse(item.date) : Number.NaN;
  const open = numberField(item.open);
  const close = numberField(item.close);
  if (!Number.isFinite(time) || open === null || close === null) {
    return null;
  }
  const high = numberField(item.high) ?? Math.max(open, close);
  const low = numberField(item.low) ?? Math.min(open, close);
  const volume = numberField(item.volume) ?? 0;
  return {
    time: Math.floor(time / 1000),
    open,
    high,
    low,
    close,
    volume,
  };
}

export class TiingoRest {
  private readonly config: TiingoConfig;

  constructor(config: TiingoConfig) {
    this.config = config;
  }

  async fetchBars(symbol: string, feed: TiingoFeed, start: Date, end: Date): Promise<TiingoBar[]> {
    const ticker = encodeURIComponent(symbol);
    const base =
      feed === 'derived'
        ? `${this.config.restUrl}/tiingo/equity/intraday/${ticker}/prices`
        : `${this.config.restUrl}/iex/${ticker}/prices`;
    const params = new URLSearchParams({
      startDate: dateOnly(start),
      endDate: dateOnly(end),
      resampleFreq: '1min',
      afterHours: 'true',
      columns: 'open,high,low,close,volume',
    });
    const response = await fetch(`${base}?${params.toString()}`, {
      headers: {
        Authorization: `Token ${this.config.token}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const detail = body.replace(/\s+/g, ' ').trim().slice(0, 160);
      if (response.status === 401) {
        throw new TiingoError(401, 'Tiingo Token 无效（401）');
      }
      if (response.status === 403) {
        throw new TiingoError(403, 'Tiingo 无权限或数据受限（403）', detail);
      }
      if (response.status === 429) {
        throw new TiingoError(429, 'Tiingo 请求太频繁（429）');
      }
      throw new TiingoError(response.status, `Tiingo 接口失败（${response.status}）`, detail);
    }
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      throw new TiingoError(0, 'Tiingo 返回的数据格式不对');
    }
    const bars: TiingoBar[] = [];
    for (const item of payload) {
      const bar = parseBar(item);
      if (bar) {
        bars.push(bar);
      }
    }
    return bars;
  }
}
