import fs from 'node:fs';
import path from 'node:path';

export interface MassiveConfig {
  key: string;
  restUrl: string;
}

export type MassiveConfigLoad =
  | { status: 'ok'; config: MassiveConfig }
  | { status: 'missing' }
  | { status: 'invalid' };

export interface MassiveBar {
  /** UTC 秒。 */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const DEFAULT_REST = 'https://api.massive.com';

export function loadMassiveConfigResult(dataDir: string): MassiveConfigLoad {
  let key = process.env.KCHART_MASSIVE_API_KEY?.trim() ?? '';
  if (!key) {
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(dataDir, 'massive.json'), 'utf8');
    } catch {
      // 没有本地配置文件：按未配置处理，Massive 是可选的收盘回补源。
      return { status: 'missing' };
    }
    try {
      const parsed = JSON.parse(raw) as { key?: unknown };
      if (typeof parsed.key !== 'string') {
        return { status: 'invalid' };
      }
      key = parsed.key.trim();
    } catch {
      return { status: 'invalid' };
    }
  }
  if (!key) {
    return { status: 'invalid' };
  }
  const restUrl = (process.env.KCHART_MASSIVE_REST_URL?.trim() || DEFAULT_REST).replace(/\/+$/, '');
  return { status: 'ok', config: { key, restUrl } };
}

export class MassiveError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, message: string, detail = '') {
    super(message);
    this.name = 'MassiveError';
    this.status = status;
    this.detail = detail;
  }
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

/** 拉取某个美东交易日的 1 分钟全市场聚合线（Massive Basic 在美东 20:15 后可取当天数据）。 */
export class MassiveRest {
  private readonly config: MassiveConfig;

  constructor(config: MassiveConfig) {
    this.config = config;
  }

  async fetchDayBars(symbol: string, date: string): Promise<MassiveBar[]> {
    const ticker = encodeURIComponent(symbol);
    const params = new URLSearchParams({
      adjusted: 'false',
      sort: 'asc',
      limit: '50000',
    });
    const url = `${this.config.restUrl}/v2/aggs/ticker/${ticker}/range/1/minute/${date}/${date}?${params.toString()}`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${this.config.key}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      let detail = body.replace(/\s+/g, ' ').trim().slice(0, 160);
      try {
        const parsed = JSON.parse(body) as { message?: unknown; error?: unknown };
        const text = typeof parsed.message === 'string' ? parsed.message : parsed.error;
        if (typeof text === 'string' && text.trim()) {
          detail = text.replace(/\s+/g, ' ').trim().slice(0, 160);
        }
      } catch {
        // 响应不是 JSON 时保留原始文本。
      }
      if (response.status === 401) {
        throw new MassiveError(401, 'Massive API Key 无效（401）');
      }
      if (response.status === 403) {
        throw new MassiveError(403, 'Massive 数据暂不可用（403）', detail);
      }
      if (response.status === 429) {
        throw new MassiveError(429, 'Massive 请求太频繁（429）', detail);
      }
      throw new MassiveError(response.status, `Massive 接口失败（${response.status}）`, detail);
    }
    const payload = (await response.json()) as { results?: unknown; resultsCount?: unknown };
    if (!Array.isArray(payload.results)) {
      if (payload.resultsCount === 0 || typeof payload.resultsCount === 'undefined') {
        return [];
      }
      throw new MassiveError(0, 'Massive 返回的数据格式不对');
    }
    const bars: MassiveBar[] = [];
    for (const item of payload.results) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const row = item as Record<string, unknown>;
      const timeMs = numberField(row.t);
      const open = numberField(row.o);
      const close = numberField(row.c);
      if (timeMs === null || open === null || close === null) {
        continue;
      }
      bars.push({
        time: Math.floor(timeMs / 1000),
        open,
        high: numberField(row.h) ?? Math.max(open, close),
        low: numberField(row.l) ?? Math.min(open, close),
        close,
        volume: numberField(row.v) ?? 0,
      });
    }
    return bars;
  }
}
