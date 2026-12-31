import fs from 'node:fs';
import path from 'node:path';

export interface AlpacaConfig {
  key: string;
  secret: string;
  restUrl: string;
  wsUrl: string;
}

export interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type AlpacaFeed = 'iex' | 'sip';

const DEFAULT_REST = 'https://data.alpaca.markets';
const DEFAULT_WS = 'wss://stream.data.alpaca.markets/v2/iex';

export type AlpacaConfigLoad =
  | { status: 'ok'; config: AlpacaConfig }
  | { status: 'missing' }
  | { status: 'invalid' };

export function loadAlpacaConfigResult(dataDir: string): AlpacaConfigLoad {
  let key = process.env.KCHART_ALPACA_KEY?.trim() ?? '';
  let secret = process.env.KCHART_ALPACA_SECRET?.trim() ?? '';
  if (!key || !secret) {
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(dataDir, 'alpaca.json'), 'utf8');
    } catch {
      // 没有本地配置文件：环境变量也没填全时按未配置处理。
      return { status: 'missing' };
    }
    try {
      const parsed = JSON.parse(raw) as { key?: unknown; secret?: unknown };
      if (typeof parsed.key !== 'string' || typeof parsed.secret !== 'string') {
        return { status: 'invalid' };
      }
      key = parsed.key.trim();
      secret = parsed.secret.trim();
    } catch {
      return { status: 'invalid' };
    }
  }
  if (!key || !secret) {
    return { status: 'invalid' };
  }
  const restUrl = (process.env.KCHART_ALPACA_REST_URL?.trim() || DEFAULT_REST).replace(/\/+$/, '');
  const wsUrl = process.env.KCHART_ALPACA_WS_URL?.trim() || DEFAULT_WS;
  return { status: 'ok', config: { key, secret, restUrl, wsUrl } };
}

export function loadAlpacaConfig(dataDir: string): AlpacaConfig | null {
  const result = loadAlpacaConfigResult(dataDir);
  return result.status === 'ok' ? result.config : null;
}

export class AlpacaRest {
  private readonly config: AlpacaConfig;

  constructor(config: AlpacaConfig) {
    this.config = config;
  }

  async fetchBars(
    symbols: string[],
    feed: AlpacaFeed,
    start: Date,
    end: Date,
    timeframe: '1Min' | '1Day' = '1Min',
  ): Promise<Map<string, AlpacaBar[]>> {
    const result = new Map<string, AlpacaBar[]>();
    if (symbols.length === 0) {
      return result;
    }
    let pageToken: string | null = null;
    for (let page = 0; page < 50; page += 1) {
      const params = new URLSearchParams({
        symbols: symbols.join(','),
        timeframe,
        start: start.toISOString(),
        end: end.toISOString(),
        limit: '10000',
        adjustment: 'raw',
        feed,
        sort: 'asc',
      });
      if (pageToken) {
        params.set('page_token', pageToken);
      }
      const response = await fetch(`${this.config.restUrl}/v2/stocks/bars?${params.toString()}`, {
        headers: {
          'APCA-API-KEY-ID': this.config.key,
          'APCA-API-SECRET-KEY': this.config.secret,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const detail = body.replace(/\s+/g, ' ').trim().slice(0, 160);
        if (response.status === 401) {
          throw new Error('Alpaca Key 无效（401）');
        }
        if (response.status === 403) {
          throw new Error(`Alpaca 无权限或数据受限（403）${detail ? `：${detail}` : ''}`);
        }
        if (response.status === 429) {
          throw new Error('Alpaca 请求太频繁（429）');
        }
        throw new Error(`Alpaca 历史接口失败（${response.status}）${detail ? `：${detail}` : ''}`);
      }
      const payload = (await response.json()) as {
        bars?: Record<string, AlpacaBar[]>;
        next_page_token?: string | null;
      };
      for (const [symbol, bars] of Object.entries(payload.bars ?? {})) {
        if (!Array.isArray(bars) || bars.length === 0) {
          continue;
        }
        const list = result.get(symbol) ?? [];
        list.push(...bars);
        result.set(symbol, list);
      }
      pageToken = payload.next_page_token ?? null;
      if (!pageToken) {
        break;
      }
    }
    return result;
  }
}
