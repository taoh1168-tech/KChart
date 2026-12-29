/**
 * AI 翻译：把 Pine Script 交给 OpenAI 兼容的对话接口，生成 compute(bars, params, ta) 代码。
 * 密钥只在这里（主进程）读取和使用，渲染进程通过 IPC 调用。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface AiConfig {
  key: string;
  baseUrl: string;
  model: string;
}

export type AiConfigLoad =
  | { status: 'ok'; config: AiConfig }
  | { status: 'missing' }
  | { status: 'invalid'; detail: string };

export interface AiStatus {
  configured: boolean;
  /** 给界面看的状态说明；未配置时包含设置方法。 */
  text: string;
}

export type TranslateResult =
  | { ok: true; code: string; model: string }
  | { ok: false; error: string };

const DEFAULT_BASE_URL = 'https://inference.baseten.co/v1';
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_PINE_LENGTH = 40_000;
const MAX_CODE_LENGTH = 60_000;

interface RawAiFile {
  key?: unknown;
  baseUrl?: unknown;
  model?: unknown;
}

/** 依次从环境变量和 <dataDir>/ai.json 读取配置；环境变量优先。 */
export function loadAiConfig(dataDir: string): AiConfigLoad {
  let fileKey = '';
  let fileBaseUrl = '';
  let fileModel = '';
  const filePath = path.join(dataDir, 'ai.json');
  if (fs.existsSync(filePath)) {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      return { status: 'invalid', detail: 'ai.json 读不出来' };
    }
    let parsed: RawAiFile;
    try {
      parsed = JSON.parse(raw) as RawAiFile;
    } catch {
      return { status: 'invalid', detail: 'ai.json 不是合法的 JSON' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'invalid', detail: 'ai.json 需要是 { "key": "...", "model": "...", "baseUrl": "..." }' };
    }
    if (typeof parsed.key === 'string') {
      fileKey = parsed.key.trim();
    }
    if (typeof parsed.baseUrl === 'string') {
      fileBaseUrl = parsed.baseUrl.trim();
    }
    if (typeof parsed.model === 'string') {
      fileModel = parsed.model.trim();
    }
  }
  const key = (process.env.KCHART_AI_API_KEY?.trim() || fileKey).trim();
  const model = (process.env.KCHART_AI_MODEL?.trim() || fileModel).trim();
  const baseUrl = (process.env.KCHART_AI_BASE_URL?.trim() || fileBaseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (!key || !model) {
    return { status: 'missing' };
  }
  return { status: 'ok', config: { key, baseUrl, model } };
}

const SYSTEM_PROMPT = `你是 Pine Script 到 KChart 指标代码的翻译器。把用户给的 Pine Script 翻译成 KChart 能执行的 JavaScript 代码。

## 目标代码约定
代码是纯 JavaScript（不是 TypeScript，不要写类型标注），只包含两部分：
1. 参数声明：
   const PARAMS = [ { key: 'period', label: '周期', min: 1, max: 500, step: 1, default: 20 }, ... ];
   - key 用英文小写标识符；label 用简短中文；default 必须在 min–max 之间；step 大于 0；没有可调参数时写 const PARAMS = [];
2. 计算函数：
   function compute(bars, params, ta) { ... return 输出声明; }
   - 输入：bars = [{ time, open, high, low, close, volume }] 按时间升序；params 是已经合并默认值并按范围夹好的参数对象，用 params.<key> 读取；ta 是指标函数库。
   - 必须同步、纯函数；不要修改 bars 或 params。
   - 只能使用 JavaScript 内置对象（Math、Number、Array、Map 等）和传入的 bars、params、ta。
   - 不要访问 window、document、self、globalThis、process、console；不要使用 import、require、eval、Function、setTimeout、setInterval、fetch、XMLHttpRequest、WebSocket。
   - 只调用下面列出的 ta 函数，不要调用 ta 里没有的函数。

## ta 函数库
所有函数返回的序列都和 bars 等长，元素是 number 或 null（null 表示预热期没有值，对应 Pine 的 na）；输入的 src 也是这种序列。
- 取价格序列：ta.open(bars)、ta.high(bars)、ta.low(bars)、ta.close(bars)、ta.volume(bars)、ta.hl2(bars)、ta.hlc3(bars)、ta.ohlc4(bars)
- ta.sma(src, length)  简单移动平均
- ta.ema(src, length)  指数移动平均（前 length 个值的简单平均做种子，alpha = 2/(length+1)）
- ta.rma(src, length)  Wilder 平滑（简单平均做种子，alpha = 1/length）
- ta.stdev(src, length)  总体标准差
- ta.highest(src, length)、ta.lowest(src, length)、ta.sum(src, length)
- ta.change(src, length)  当前值减 length 根之前的值（length 默认 1）
- ta.crossover(a, b)、ta.crossunder(a, b)  返回 boolean[]
- ta.tr(bars)、ta.atr(bars, length)
- ta.rsi(src, length)
- ta.macd(src, fast, slow, signal)  返回 { macd, signal, hist }（都是序列，hist = macd - signal）
- ta.bollinger(src, length, mult)  返回 { middle, upper, lower }

## 输出声明（compute 的返回值）
{
  pane: 'main' | 'sub',   // Pine 里 overlay=true 用 'main'，否则用 'sub'
  series: [               // 1–8 条
    {
      id: 'ema',          // 英文小写标识
      title: 'EMA 20',    // 图例名
      type: 'line' | 'histogram',
      data: [ { time: bars[i].time, value: number | null, color?: string }, ... ],  // 必须和 bars 等长、逐根 time 一致
      color?: '#4c8dff', width?: 1 | 2 | 3 | 4, dashed?: boolean,
      range?: { min: 0, max: 100 }   // 可选：固定副图范围（振荡指标用，如 RSI 用 0–100）
    }
  ],
  levels?: [ { price: 70, color?: '#ef5350', dashed?: true } ]   // 可选：副图水平参考线
}
颜色用 #rrggbb 形式；line 和 histogram 都可以用逐点 color（例如同一根线按条件变色、柱子画红绿）。同一组数据点里颜色尽量一致，混用 rgba 也可以。

## 写法示例
function points(bars, series) { return bars.map((b, i) => ({ time: b.time, value: series[i] })); }
const PARAMS = [{ key: 'period', label: '周期', min: 1, max: 500, step: 1, default: 20 }];
function compute(bars, params, ta) {
  const line = ta.ema(ta.close(bars), params.period);
  return {
    pane: 'main',
    series: [{ id: 'ema', title: 'EMA ' + params.period, type: 'line', data: points(bars, line), color: '#4c8dff', width: 1 }],
  };
}

## 翻译规则
- 忠实翻译原脚本的计算逻辑、参数默认值和显示位置；颜色尽量沿用脚本里的颜色，没有就用清晰的颜色。
- plot(series, title=..., color=..., linewidth=...) 转为一条 line；histogram 样式转成 histogram 并用逐点 color 表示红绿柱。
- input.int / input.float 转为 PARAMS 项，并在 compute 里用 params.<key> 读取；input.source 只支持 close/open/high/low/hl2/hlc3/ohlc4，可以用字符串参数值 0/1/2/3/4/5/6 约定并用注释说明；input.color 和 input.bool 不做成参数，直接写固定颜色或按默认值处理。
- Pine 的历史引用（如 close[5]、ema[1]）写成序列数组下标：当前第 i 根用 arr[i]，第 k 根之前用 arr[i - k]（下标小于 0 时按 null 处理）。nz(x, y) 写成 x ?? y（注意 0 不是 null）。
- 常用内置函数直接对应：math.max / math.min / math.abs / math.round / math.floor / math.ceil / math.sqrt / math.pow → Math.*；syminfo.mintick 用 0.01 近似（美股最小价位）；na 用 null。
- 多段逻辑（如几个 helper 函数各自算一条序列再做 EMA）直接在 compute 里用循环或数组 map 实现，不要依赖 ta 里没有的函数。
- 不支持的功能：request.security / request.*（多周期）、strategy() 与所有策略函数、alert / alertcondition、plotshape / plotchar / plotarrow、label / box / table、line.new / box.new、fill / bgcolor / barcolor，以及无法用给定 ta 精确实现的写法。遇到这些时不要硬写，整段只输出一行：UNSUPPORTED: 简短原因
- 除 UNSUPPORTED 外，只输出 JavaScript 代码，不要解释，不要输出 markdown 代码块。

## 其他
- 不要伪造功能；宁可输出 UNSUPPORTED 也不要给出算错的代码。`;

function configHint(dataDir: string): string {
  return `请设置环境变量 KCHART_AI_API_KEY、KCHART_AI_MODEL（可选 KCHART_AI_BASE_URL），或在数据目录（${dataDir}）放 ai.json：{ "key": "...", "model": "...", "baseUrl": "..." }。改完后重新打开翻译窗口即可。`;
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}

/** 从模型回复里取出代码；处理 UNSUPPORTED 和 markdown 代码块。 */
export function extractGeneratedCode(
  content: string,
): { kind: 'code'; code: string } | { kind: 'unsupported'; reason: string } | { kind: 'bad'; error: string } {
  const trimmed = content.trim();
  const unsupported = trimmed.match(/^\s*UNSUPPORTED\s*[:：]\s*(.+)$/im);
  if (unsupported) {
    return { kind: 'unsupported', reason: unsupported[1].trim().slice(0, 200) };
  }
  // 优先取 markdown 代码块里最长的一段。
  let body = trimmed;
  const fences = [...trimmed.matchAll(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/g)];
  if (fences.length > 0) {
    let best = '';
    for (const fence of fences) {
      if (fence[1].length > best.length) {
        best = fence[1];
      }
    }
    body = best;
  }
  const lines = body.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(?:const|let|var)\s+PARAMS\b/.test(lines[i]) || /\bfunction\s+compute\b/.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) {
    return { kind: 'bad', error: 'AI 回复里没有找到 PARAMS 或 compute 代码' };
  }
  let code = lines.slice(start).join('\n').trim();
  // 去掉代码后面可能跟的 markdown 结束标记或说明文字以外的 fence。
  const closeFence = code.lastIndexOf('```');
  if (closeFence >= 0) {
    code = code.slice(0, closeFence).trim();
  }
  if (!/\bfunction\s+compute\b/.test(code)) {
    return { kind: 'bad', error: 'AI 回复里没有找到 function compute(bars, params, ta)' };
  }
  if (code.length > MAX_CODE_LENGTH) {
    return { kind: 'bad', error: `生成的代码太长（超过 ${MAX_CODE_LENGTH} 字符）` };
  }
  return { kind: 'code', code };
}

export class AiTranslator {
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  status(): AiStatus {
    const load = loadAiConfig(this.dataDir);
    if (load.status === 'ok') {
      return { configured: true, text: `接口已配置：模型 ${load.config.model}` };
    }
    if (load.status === 'invalid') {
      return { configured: false, text: `AI 配置格式不对：${load.detail}。${configHint(this.dataDir)}` };
    }
    return { configured: false, text: `还没有配置 AI 接口。${configHint(this.dataDir)}` };
  }

  async translate(pineRaw: string): Promise<TranslateResult> {
    const pine = typeof pineRaw === 'string' ? pineRaw.trim() : '';
    if (!pine) {
      return { ok: false, error: '请先粘贴 Pine 代码。' };
    }
    if (pine.length > MAX_PINE_LENGTH) {
      return { ok: false, error: `Pine 代码太长（超过 ${MAX_PINE_LENGTH} 字符）。` };
    }
    const load = loadAiConfig(this.dataDir);
    if (load.status === 'invalid') {
      return { ok: false, error: `AI 配置格式不对：${load.detail}。${configHint(this.dataDir)}` };
    }
    if (load.status === 'missing') {
      return { ok: false, error: `还没有配置 AI 接口。${configHint(this.dataDir)}` };
    }
    const { key, baseUrl, model } = load.config;
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: pine },
          ],
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        return { ok: false, error: `AI 接口超时（超过 ${REQUEST_TIMEOUT_MS / 1000} 秒），请稍后重试。` };
      }
      return { ok: false, error: `请求 AI 接口失败：${errorText(error)}` };
    }
    let rawText = '';
    try {
      rawText = await response.text();
    } catch {
      rawText = '';
    }
    if (!response.ok) {
      const detail = rawText.replace(/\s+/g, ' ').trim().slice(0, 300);
      return {
        ok: false,
        error: `AI 接口返回 ${response.status}${detail ? `：${detail}` : ''}`,
      };
    }
    let content = '';
    try {
      const data = JSON.parse(rawText) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      const message = data.choices?.[0]?.message?.content;
      if (typeof message === 'string') {
        content = message;
      }
    } catch {
      return { ok: false, error: 'AI 接口返回的内容不是合法 JSON。' };
    }
    if (!content.trim()) {
      return { ok: false, error: 'AI 接口没有返回内容。' };
    }
    const extracted = extractGeneratedCode(content);
    if (extracted.kind === 'unsupported') {
      return { ok: false, error: `AI 判断这个脚本暂不支持：${extracted.reason}` };
    }
    if (extracted.kind === 'bad') {
      return { ok: false, error: extracted.error };
    }
    return { ok: true, code: extracted.code, model };
  }
}
