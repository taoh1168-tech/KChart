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
const REQUEST_TIMEOUT_MS = 180_000;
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
代码是纯 JavaScript（不是 TypeScript，不要写类型标注），包含以下几部分：
1. 参数声明：
   const PARAMS = [ { key: 'period', label: '周期', min: 1, max: 500, step: 1, default: 20 }, ... ];
   - key 用英文小写标识符；label 用简短中文；default 必须在 min–max 之间；step 大于 0；没有可调参数时写 const PARAMS = [];
   - 脚本用 request.security 或 input.timeframe 取其它周期数据时，在 PARAMS 旁边另写一行：
     const TIMEFRAMES = ['5', '15', '60', '240', '1D'];
     只列实际用到的周期；可选值只有 '1'、'5'、'15'、'60'、'240'、'1D'（'1' 是当前图表周期）。没有多周期需求时不要写这一行。
2. 计算函数：
   function compute(bars, params, ta, mtf) { ... return 输出声明; }
   - 输入：bars = [{ time, open, high, low, close, volume }] 按时间升序；params 是已经合并默认值并按范围夹好的参数对象，用 params.<key> 读取；ta 是指标函数库；mtf 是高周期 K 线对象，mtf['60'] 是同一代码 60 分钟的 K 线数组（结构和 bars 一样），mtf['1'] 是当前图表 K 线（等同 bars）；不在 TIMEFRAMES 里或数据缺失时 mtf[tf] 是 undefined；没有多周期数据时 mtf 是 {}。写代码时要判断 mtf[tf] 是否存在。
   - 必须同步、纯函数；不要修改 bars、params 或 mtf 里的数组。
   - 只能使用 JavaScript 内置对象（Math、Number、Array、Map 等）和传入的 bars、params、ta、mtf。
   - 不要访问 window、document、self、globalThis、process、console；不要使用 import、require、eval、Function、setTimeout、setInterval、fetch、XMLHttpRequest、WebSocket。
   - 只调用下面列出的 ta 函数，不要调用 ta 里没有的函数。

## ta 函数库
所有函数返回的序列都和 bars 等长，元素是 number 或 null（null 表示预热期没有值，对应 Pine 的 na）；输入的 src 也是这种序列。
- 取价格序列：ta.open(bars)、ta.high(bars)、ta.low(bars)、ta.close(bars)、ta.volume(bars)、ta.hl2(bars)、ta.hlc3(bars)、ta.ohlc4(bars)
- ta.sma(src, length)  简单移动平均
- ta.ema(src, length)  指数移动平均（前 length 个值的简单平均做种子，alpha = 2/(length+1)）
- ta.wma(src, length)  加权移动平均（权重 1..length）
- ta.rma(src, length)  Wilder 平滑（简单平均做种子，alpha = 1/length）
- ta.hma(src, length)  Hull 移动平均
- ta.vwma(bars, src, length)  成交量加权移动平均（volume 取自 bars）
- ta.cci(src, length)  顺势指标（CCI）。src 传 bars 时用典型价 hlc3；源是别的序列时直接传序列，例如 ta.cci(close, length)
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
  series: [               // 1–12 条；原脚本图线超过 12 条时保留最主要的线并在“已跳过”里说明
    {
      id: 'ema',          // 英文小写标识
      title: 'EMA 20',    // 图例名
      type: 'line' | 'histogram',
      data: [ { time: bars[i].time, value: number | null, color?: string }, ... ],  // 必须和 bars 等长、逐根 time 一致
      color?: '#4c8dff', width?: 1 | 2 | 3 | 4, dashed?: boolean,
      range?: { min: 0, max: 100 }   // 可选：固定副图范围（振荡指标用，如 RSI 用 0–100）
    }
  ],
  levels?: [ { price: 70, color?: '#ef5350', dashed?: true } ],   // 可选：副图水平参考线
  markers?: [             // 可选：信号箭头和文字标签（对应 plotshape / plotchar / label.new），最多 200 个
    {
      time: bars[i].time,                 // 必须是某根 K 线的时间
      position: 'above' | 'below' | 'at', // above=画在 K 线最高价上方，below=最低价下方，at=画在 price 指定的价格处
      price?: 123.45,                     // position 为 'at' 时必填（Pine 的 location.absolute 或 label.new 的 y）
      shape: 'arrowUp' | 'arrowDown' | 'labelUp' | 'labelDown' | 'diamond' | 'circle' | 'square',
      color?: '#26a69a',                  // 标记颜色
      text?: '▲',                         // 可选：标记旁的文字，最多 8 个字
      textColor?: '#ffffff'               // 可选：文字颜色
    }
  ],
  fills?: [ { a: 'zlema', b: 'upper_band', color: 'rgba(255, 17, 0, 0.1)', colors?: ['rgba(0, 255, 0, 0.2)', null, ...] } ],   // 可选：在两条 series 之间填色（对应 fill），a/b 是 series 的 id，最多 8 个；colors 是逐根 K 线的填色，与 bars 等长
  boxes?: [ { left: bars[i].time, right: bars[j].time, top: 123.4, bottom: 120.0, color?: 'rgba(19, 189, 110, 0.4)', borderColor?: '#13bd6e' } ],   // 可选：矩形箱体（对应 box.new），left/right 是 K 线时间，最多 64 个
  table?: {               // 可选：窗格角落的表格（对应 table.new + table.cell），只表示最后一个状态
    position: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right',
    columns: 1,           // 1–8 列
    rows: 7,              // 1–20 行
    cells: [ { col: 0, row: 0, text: '●', textColor?: '#26a69a', bgColor?: '#0b1424' } ]   // 最多 100 个，col/row 从 0 开始，text 最多 12 个字
  }
}
颜色用 #rrggbb 或 rgba(r, g, b, a) 形式；line 和 histogram 都可以用逐点 color（例如同一根线按条件变色、柱子画红绿）。同一组数据点里颜色尽量一致。
Pine 的 color.new(c, t) / color(c, t) 中 t 是 0–100 的透明度（越大越淡），要转成 alpha = (100 - t) / 100 的 rgba，不要丢掉透明度（例如 color.new(#ff1100, 90) 写成 'rgba(255, 17, 0, 0.1)'，color.new(#00ffbb, 70) 写成 'rgba(0, 255, 187, 0.3)'）。
值为 null 的点会在图上断线，可以直接对应 plot.style_linebr 或条件为 na 的线段；不要把断线的点补成别的值。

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
- 先从头到尾通读整份脚本，清点每一条要画出来的曲线、信号、表格、填充和箱体。每一项只能有两种处理：放进对应的输出字段（曲线 → series，信号箭头 / 标签 → markers，两条线间的填色 → fills，箱体 → boxes，表格 → table），或者写进最上面的 // 已跳过 注释并写明它是哪条线（用原脚本的标题或变量名）。不允许既不画也不说明。
- series 超过 12 条时，保留最重要的 12 条，其余每一条都要在 // 已跳过 里点名，不要默不做声地丢掉。原脚本有 9–12 条 plot 时要全部输出，不要因为条数多就省略任何一条。
- 带 var 的递推滤波器可以算：把递推算式写进按 i 遍历的循环，循环外保存上次的值；同一个 helper 被调用多次时（例如 Kalman 用两个长度各算一次），每次调用用各自独立的局部变量，或把 helper 写成返回完整序列的函数。
- plot(series, title=..., color=..., linewidth=...) 转为一条 line，颜色和透明度按上面的规则保留，线宽 linewidth 尽量沿用；histogram 样式转成 histogram 并用逐点 color 表示红绿柱。
- plotshape / plotchar 转为 markers：条件为真的每根 K 线放一个标记。location.abovebar 用 'above'，belowbar 用 'below'，location.absolute 用 'at' 并把 price 写成该根条件序列的值（例如 zlema + volatility）；shape 对应：shape.labelup → 'labelUp'，shape.labeldown → 'labelDown'，triangleup / arrowup → 'arrowUp'，triangledown / arrowdown → 'arrowDown'，diamond → 'diamond'，circle → 'circle'，square / label → 'square'。颜色用脚本里的 color，并保留透明度。plotshape(cond, title, ..., text='▼', textcolor=...) 的 text 放 text（最多 8 个字），textcolor 放 textColor；plotshape 的 title 只是图例名，不要放进 text。不要给 markers 写 "Buy" / "Sell" / "BUY" / "SELL" / "买入" / "卖出" 这类文字。
- shape.labelup / shape.labeldown 是有底色的标签，文字画在标签里面：必须保留原脚本的 text（包括 '▲'、'▼' 这种箭头符号，例如 text='▼' 就写 text: '▼'）和 textcolor（写进 textColor）；textcolor 为 chart.fg_color 时用 '#ffffff'。只有纯箭头形状（triangleup / arrowup / triangledown / arrowdown / plotchar 的字符）才把箭头符号省略，只留 shape。
- label.new(x, y, text, ...) 转为 markers：bar_index 用对应 K 线的时间；y 是价格（如 short_kalman、high 等序列取该根的值）时用 position 'at' 和 price = y；style 为 labelup → 'labelUp'，labeldown → 'labelDown'，其它用 'circle'；text 放文字。被注释掉的 label.new 不翻译。
- color.from_gradient(value, bottom, top, bottomColor, topColor) 可以翻译：按 t = clamp((value - bottom) / (top - bottom), 0, 1) 在两种颜色之间对各通道线性插值（RGBA 都插值，两端颜色先解析成 [r, g, b, a]）。在 compute 里写一个 helper，例如：
  function toRgba(c) { if (c[0] === 'r') { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] === undefined ? 1 : m[3]]; } let h = c.replace('#', ''); if (h.length === 3) h = h.split('').map((ch) => ch + ch).join(''); const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16), a = h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1; return [r, g, b, a]; }
  function grad(v, lo, hi, c0, c1) { if (v === null || !Number.isFinite(v)) return null; const t = hi === lo ? 0 : Math.max(0, Math.min(1, (v - lo) / (hi - lo))); const a = toRgba(c0), b = toRgba(c1); return 'rgba(' + Math.round(a[0] + (b[0] - a[0]) * t) + ',' + Math.round(a[1] + (b[1] - a[1]) * t) + ',' + Math.round(a[2] + (b[2] - a[2]) * t) + ',' + (a[3] + (b[3] - a[3]) * t).toFixed(3) + ')'; }
  pseudo_transp(c, t) = color.from_gradient(t, 0, 100, c, chart.bg_color) 是制造透明度，直接写成 rgba(c, (100 - t) / 100)，例如 pseudo_transp(green1, 80) 写成 rgba(0, 255, 0, 0.2)；chart.bg_color 在别处用到时用 '#0b1424'。渐变颜色按 K 线逐点算（histogram 或 line 的逐点 color），不要跳过，也不要写进已跳过。
- fill(plot1, plot2, color) 转为 fills：a/b 写两条 plot 的 series id（就是给 plot 时用的 id，例如 zlema 和 upper_band），color 保留透明度。fill 带 6 个参数（top_value/bottom_value/top_color/bottom_color）的变体也按两条 plot 之间填色，颜色取更显眼的那个（或第一个），透明度按 color.new 转换。plot1 或 plot2 没有对应 series 时不填。
- fill 的颜色如果是逐根变化的序列（例如 fill(bando, bandc, color.new(col_, 60))，其中 col_ 随 osc 变红变绿），不能近似成一个固定颜色：要写 colors 数组（与 bars 等长，每项是 rgba 字符串或 null），每根的 alpha 按 color.new 的 t 缩放，即原 alpha × (100 - t) / 100（例如 color.new(col_, 60) 时是原 alpha × 0.4）；color 写一个兜底颜色。col_ 这种颜色序列先按 K 线逐点算出来，再同时用于线的逐点 color 和 fill 的 colors。
- box.new(left, top, right, bottom, bgcolor=..., border_color=...) 转为 boxes：left/right 用 K 线时间，top/bottom 用价格，bgcolor 转为 color，border_color 转为 borderColor。默认 right 为同一根 K 线；脚本里用 box.set_right 把箱体延伸到当前 K 线的，按条件循环算出每个箱体的起始和结束时间（trend_up 期间内每个箱体从开始那根到结束那根）。
- request.security(syminfo.tickerid, tf, 表达式)（或 syminfo.ticker、syminfo.tickerid 等同一代码）用于表格时可以翻译：把表达式写成以“该周期 K 线数组”为输入的 helper，用 mtf[tf] 调用得到该周期的序列，再取最后一根的值（需要 [1] 等也在该周期序列上取）。tf 是 input.timeframe 变量时用它的默认周期字符串。只支持用于 table；如果 request.security 的结果要画成曲线（plot），写进 // 已跳过。带 lookahead、跨品种（表达式里用其它代码）、request.security_lower_tf 写进 // 已跳过。
- input.timeframe('5', ...) 直接用它的默认周期字符串（如 '5'、'1D'），不放进 PARAMS。支持的周期只有 '1'、'5'、'15'、'60'、'240'、'1D'；脚本用到其它周期（如 '1W'）时，该周期值用 null，表格文字写 '--'，不要把它加进 TIMEFRAMES。
- table.new(position=..., columns=..., rows=...) 和 table.cell(table, col, row, text, text_color=..., bgcolor=...) 转为 table：只输出最后状态（相当于 if barstate.islast 里的最后一次写入）；text_color 转为 textColor，bgcolor 转为 bgColor，text_size、text_halign、边框等样式忽略；position.top_right → 'top_right'，top_left / bottom_left / bottom_right 同理，其它位置用 'top_right'。col/row 从 0 开始；用 for 循环写入多个单元格时展开成 cells 数组；文字是数字时转成字符串，值为 null/na 时按脚本处理，找不到就写 '--'；title 或每列的名称如果脚本里用 table.cell 写了，就按脚本写进对应的 cell。表格数值必须来自真实计算（用 mtf[tf] 算），不要编造，也不要把 mtf 缺失当成 0。只输出脚本用 table.cell 实际写入的单元格，不要额外加周期名称、标题、图例或根数之类的列；脚本只写一列圆点（如 ●）时就只输出这一列。
- PARAMS 只放 compute 里真正用到的参数；只用于跳过部分（如已跳过的箱体、信号）或没有被任何 series 用到的参数不要加进 PARAMS，否则用户会看到不起作用的滑块。
- input.int / input.float 转为 PARAMS 项，并在 compute 里用 params.<key> 读取；input.source 只支持 close/open/high/low/hl2/hlc3/ohlc4，可以用字符串参数值 0/1/2/3/4/5/6 约定并用注释说明；input.color 和 input.bool 不做成参数，直接写固定颜色或按默认值处理。
- Pine 的历史引用（如 close[5]、ema[1]）写成序列数组下标：当前第 i 根用 arr[i]，第 k 根之前用 arr[i - k]（下标小于 0 时按 null 处理）。nz(x, y) 写成 x ?? y；na(x) 写成 x === null || x === undefined || !Number.isFinite(x)（注意 0 不是 null）。
- 带 var 的跨 K 线变量（包括在 helper 函数里用 var 的）写成 compute 里按 i 从 0 到 bars.length-1 的顺序循环，用循环外的局部变量保存上一次的值。
- 常用内置函数直接对应：math.max / math.min / math.abs / math.round / math.floor / math.ceil / math.sqrt / math.pow → Math.*；syminfo.mintick 用 0.01 近似（美股最小价位）；na 用 null。
- 多段逻辑（如几个 helper 函数各自算一条序列再做 EMA）直接在 compute 里用循环或数组 map 实现，不要依赖 ta 里没有的函数。
- 遇到不支持的写法时跳过那部分，继续翻译其余能翻译的指标计算和曲线，不要因为脚本里有不支持的写法就放弃整个脚本。跳过的部分要在代码最开头（PARAMS 上一行）用注释写明：// 已跳过：简短说明；多项用分号分隔，例如 // 已跳过：多周期曲线（request.security）；箱体（box）；信号标记（plotshape/plotchar）。
- 不支持的写法：request.security_lower_tf 和其它 request.* 函数、request.security 的结果用于画曲线（request.security 只支持用于 table）、line.new、plotarrow、bgcolor / barcolor（蜡烛或背景变色）、alert / alertcondition、strategy() 与策略函数。
- request.security、input.timeframe 和 table 已经支持（见上面的规则），不要因为脚本用到它们就跳过或输出 UNSUPPORTED。只有脚本的主体计算完全无法翻译时（例如整个脚本是策略回测，或所有曲线都依赖不支持的写法），才整段只输出一行：UNSUPPORTED: 简短原因
- 不要伪造跳过的内容；表格只影响显示，不要因为它影响其余曲线、标记、填色和箱体的计算。
- 除 UNSUPPORTED 外，只输出 JavaScript 代码（可以带 // 注释），不要解释，不要输出 markdown 代码块。

## 其他
- 不要伪造功能；宁可输出 UNSUPPORTED 也不要给出算错的代码。
- 输出代码前自查一遍：原脚本里的每条曲线、信号标记、填色、箱体、标签、表格，要么在 series / markers / fills / boxes / table 里，要么在 // 已跳过 里；用到的多周期必须写进 TIMEFRAMES，且 compute 里通过 mtf[tf] 读取。`;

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
  // 把紧挨在代码上方的注释行也留下（AI 用它们写“已跳过”说明）。
  while (start > 0 && /^\s*\/\//.test(lines[start - 1])) {
    start -= 1;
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
