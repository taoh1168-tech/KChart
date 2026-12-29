/**
 * 自定义指标的执行线程：隐藏网络和存储接口，再运行 AI 生成的 compute 代码。
 * 调用方（indicator-sandbox.ts）负责超时和强制终止，这里只跑一次计算并回传结果。
 */
import { FORBIDDEN_IN_CODE, resolveParams, sanitizeParamDefs, ta } from './indicators';
import type { IndicatorBar, IndicatorParams } from './indicators';

interface WorkerRequest {
  code: string;
  bars: IndicatorBar[];
  params: IndicatorParams;
  /** 高周期 K 线：周期字符串 → K 线数组（request.security 用）。 */
  mtf?: Record<string, IndicatorBar[]>;
}

type WorkerReply =
  | { ok: true; output: unknown; params: unknown }
  | { ok: false; error: string };

const scope = globalThis as unknown as {
  postMessage(message: WorkerReply): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

// 隐藏网络、存储和其他线程接口。
for (const key of [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'navigator',
  'localStorage',
  'sessionStorage',
]) {
  try {
    Object.defineProperty(globalThis, key, { value: undefined, configurable: false, writable: false });
  } catch {
    // 不可配置时忽略；网络请求还有 CSP 兜底。
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}

scope.onmessage = (event: MessageEvent): void => {
  const data = event.data as WorkerRequest;
  if (!data || typeof data !== 'object' || typeof data.code !== 'string' || !Array.isArray(data.bars)) {
    scope.postMessage({ ok: false, error: '执行线程收到无效请求' });
    return;
  }
  const hit = data.code.match(FORBIDDEN_IN_CODE);
  if (hit) {
    scope.postMessage({ ok: false, error: `生成的代码包含不允许的内容：${hit[0]}` });
    return;
  }
  try {
    const factory = new Function(
      `${data.code}\n;\nreturn { compute: typeof compute === 'function' ? compute : undefined, PARAMS: typeof PARAMS !== 'undefined' ? PARAMS : undefined };`,
    ) as () => { compute?: unknown; PARAMS?: unknown };
    const loaded = factory();
    if (typeof loaded.compute !== 'function') {
      scope.postMessage({ ok: false, error: '代码里没有定义函数 compute(bars, params, ta)' });
      return;
    }
    const paramDefs = sanitizeParamDefs(loaded.PARAMS);
    const params = resolveParams({ params: paramDefs }, data.params);
    const mtf = data.mtf && typeof data.mtf === 'object' && !Array.isArray(data.mtf) ? data.mtf : {};
    const compute = loaded.compute as (
      bars: IndicatorBar[],
      p: IndicatorParams,
      lib: typeof ta,
      mtf: Record<string, IndicatorBar[]>,
    ) => unknown;
    const output = compute(data.bars, params, ta, mtf);
    scope.postMessage({ ok: true, output, params: paramDefs });
  } catch (error) {
    scope.postMessage({ ok: false, error: errorText(error) });
  }
};
