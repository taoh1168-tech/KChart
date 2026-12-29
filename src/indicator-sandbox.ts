/**
 * 自定义指标（AI 生成代码）的沙箱执行入口。
 * 每次计算起一个独立 Worker，带超时；结果回到主线程后再校验输出格式。
 */
import { FORBIDDEN_IN_CODE, validateIndicatorOutput } from './indicators';
import type { IndicatorOutput, IndicatorParam, IndicatorParams } from './indicators';

/** 单次计算的最长等待时间。 */
export const SANDBOX_TIMEOUT_MS = 2500;

export type SandboxRun =
  | { ok: true; output: IndicatorOutput; params: IndicatorParam[] }
  | { ok: false; error: string };

interface WorkerReply {
  ok: boolean;
  output?: unknown;
  params?: unknown;
  error?: string;
}

export function runCustomIndicator(
  code: string,
  params: IndicatorParams,
  bars: ReadonlyArray<BarRow>,
): Promise<SandboxRun> {
  return new Promise((resolve) => {
    if (typeof code !== 'string' || !code.trim()) {
      resolve({ ok: false, error: '没有可执行的指标代码' });
      return;
    }
    const hit = code.match(FORBIDDEN_IN_CODE);
    if (hit) {
      resolve({ ok: false, error: `生成的代码包含不允许的内容：${hit[0]}` });
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(new URL('./indicator-worker.ts', import.meta.url));
    } catch (error) {
      resolve({
        ok: false,
        error: `无法启动计算线程：${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }
    let settled = false;
    const finish = (result: SandboxRun): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      try {
        worker.terminate();
      } catch {
        // 线程已退出时忽略。
      }
      resolve(result);
    };
    const timer = window.setTimeout(() => {
      finish({ ok: false, error: `计算超时（超过 ${SANDBOX_TIMEOUT_MS / 1000} 秒）` });
    }, SANDBOX_TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent): void => {
      const data = event.data as WorkerReply;
      if (!data || typeof data !== 'object') {
        finish({ ok: false, error: '计算线程返回了无效结果' });
        return;
      }
      if (!data.ok) {
        finish({ ok: false, error: typeof data.error === 'string' && data.error ? data.error : '计算失败' });
        return;
      }
      const check = validateIndicatorOutput(data.output, bars);
      if (!check.ok) {
        finish({ ok: false, error: `输出格式不对：${check.error}` });
        return;
      }
      finish({
        ok: true,
        output: check.output,
        params: Array.isArray(data.params) ? (data.params as IndicatorParam[]) : [],
      });
    };
    worker.onerror = (event: ErrorEvent): void => {
      finish({ ok: false, error: event.message ? `计算线程出错：${event.message}` : '计算线程出错' });
    };
    worker.onmessageerror = (): void => {
      finish({ ok: false, error: '计算线程返回的数据无法读取' });
    };
    // 只传纯数据（去掉 source 等多余字段）。
    const payload = bars.map((bar) => ({
      time: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
    }));
    worker.postMessage({ code, bars: payload, params });
  });
}
