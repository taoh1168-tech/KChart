import { HistogramSeries, LineSeries, LineStyle } from 'lightweight-charts';
import type {
  AutoscaleInfo,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  LineData,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
  WhitespaceData,
} from 'lightweight-charts';
import { barsForTimeframe, computeIndicator, parseTimeframes, resolveParams } from './indicators';
import type {
  IndicatorBar,
  IndicatorBox,
  IndicatorConfig,
  IndicatorMarker,
  IndicatorOutput,
  IndicatorSeriesDecl,
  IndicatorTable,
} from './indicators';
import { runCustomIndicator } from './indicator-sandbox';
import type { IndicatorSource } from './custom-indicators';

type AnySeries = ISeriesApi<SeriesType>;

interface AppliedSeries {
  declId: string;
  kind: 'line' | 'histogram';
  series: AnySeries;
}

interface CustomState {
  code: string;
  /** 已经画出来的数据对应的 K 线指纹。 */
  dataKey: string;
  /** 最近一次请求的 K 线指纹（成功后等于 dataKey）。 */
  requestKey: string;
  inFlight: boolean;
  failed: boolean;
  /** 代码里 TIMEFRAMES 声明的周期（request.security 用）。 */
  timeframes: string[];
}

interface PaneIndicatorHooks {
  /** 取当前代码的 1 分钟原始 K 线，用来合成高周期数据。 */
  getRawBars?: () => BarRow[];
  /** 表格浮层挂在哪个元素上（窗格主体）。 */
  getTableHost?: () => HTMLElement | null;
}

interface Slot {
  source: IndicatorSource;
  params: Record<string, number>;
  paneIndex: number;
  series: AppliedSeries[];
  custom?: CustomState;
  /** 填色、箱体、信号标记的绘制层，挂在第一条线上。 */
  overlay?: { primitive: OverlayPrimitive; series: AnySeries };
  /** 多周期表格的浮层元素。 */
  tableEl?: HTMLElement;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

interface OverlayFill {
  a: Array<number | null>;
  b: Array<number | null>;
  color: string;
  /** 逐根 K 线的填色，优先于 color。 */
  colors?: Array<string | null>;
}

interface OverlayData {
  /** 每根 K 线的时间，和 fills 的数组下标一致。 */
  times: number[];
  /** 每根 K 线的最高最低价，给 above/below 标记定位；没有就为 null。 */
  bars: Array<{ high: number; low: number } | null>;
  fills: OverlayFill[];
  boxes: IndicatorBox[];
  markers: IndicatorMarker[];
}

const EMPTY_OVERLAY: OverlayData = { times: [], bars: [], fills: [], boxes: [], markers: [] };

/**
 * 指标的自定义绘制层：在两条线之间填色（fill）、画矩形箱体（box）、画箭头和文字标记（plotshape/plotchar/label）。
 * 时间到下标的索引表在数据变化时只建一次；时间到坐标只在绘制时按可见范围换算，跟随缩放和滚动。
 */
class OverlayPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private data: OverlayData = EMPTY_OVERLAY;
  /** 时间 → 下标；只在 setData 时重建。 */
  private indexByTime = new Map<number, number>();
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const self = this;
    this.views = [
      {
        zOrder: (): PrimitivePaneViewZOrder => 'bottom',
        renderer: (): IPrimitivePaneRenderer => ({ draw: (target) => self.draw(target, 'bottom') }),
      },
      {
        zOrder: (): PrimitivePaneViewZOrder => 'top',
        renderer: (): IPrimitivePaneRenderer => ({ draw: (target) => self.draw(target, 'top') }),
      },
    ];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<SeriesType>;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  updateAllViews(): void {
    // 每次绘制都按当前时间轴和价格轴换算坐标，不需要缓存。
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  setData(data: OverlayData): void {
    this.data = data;
    this.indexByTime = new Map<number, number>();
    for (let i = 0; i < data.times.length; i += 1) {
      this.indexByTime.set(data.times[i] as number, i);
    }
    this.requestUpdate?.();
  }

  private draw(target: DrawTarget, layer: 'bottom' | 'top'): void {
    const chart = this.chart;
    const series = this.series;
    const data = this.data;
    if (!chart || !series) {
      return;
    }
    const timeScale = chart.timeScale();
    const yOf = (price: number): number | null => {
      const y = series.priceToCoordinate(price);
      return y === null ? null : (y as number);
    };
    // 只在需要时换算：可见的 K 线和当前绘制的箱体、标记才会调到 timeToCoordinate。
    const coords = new Map<number, number | null>();
    const xAt = (index: number): number | null => {
      if (index < 0 || index >= data.times.length) {
        return null;
      }
      const cached = coords.get(index);
      if (cached !== undefined) {
        return cached;
      }
      const raw = timeScale.timeToCoordinate(data.times[index] as UTCTimestamp);
      const x = raw === null || raw === undefined ? null : (raw as number);
      coords.set(index, x);
      return x;
    };
    /** 某根 K 线左右半格的宽度，用来把箱体的左右边界从中心线扩到整根柱。 */
    const halfWidth = (index: number): number => {
      const x = xAt(index);
      if (x === null) {
        return 0;
      }
      const next = xAt(index + 1);
      if (next !== null && next !== x) {
        return Math.abs(next - x) / 2;
      }
      const prev = xAt(index - 1);
      if (prev !== null && prev !== x) {
        return Math.abs(x - prev) / 2;
      }
      return 0;
    };
    const visible = timeScale.getVisibleLogicalRange();
    const from = visible ? Math.max(0, Math.floor(visible.from) - 1) : 0;
    const to = visible ? Math.min(data.times.length - 1, Math.ceil(visible.to) + 1) : data.times.length - 1;
    const indexByTime = this.indexByTime;

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      if (layer === 'bottom') {
        this.drawFills(ctx, data, xAt, from, to, yOf);
        this.drawBoxes(ctx, data, indexByTime, xAt, halfWidth, yOf, from, to);
      } else {
        this.drawMarkers(ctx, data, indexByTime, xAt, yOf, from, to);
      }
    });
  }

  private drawFills(
    ctx: CanvasRenderingContext2D,
    data: OverlayData,
    xAt: (index: number) => number | null,
    from: number,
    to: number,
    yOf: (price: number) => number | null,
  ): void {
    for (const fill of data.fills) {
      for (let i = from; i < to; i += 1) {
        const a0 = fill.a[i];
        const b0 = fill.b[i];
        const a1 = fill.a[i + 1];
        const b1 = fill.b[i + 1];
        if (a0 === null || a0 === undefined || b0 === null || b0 === undefined || a1 === null || a1 === undefined || b1 === null || b1 === undefined) {
          continue;
        }
        const x0 = xAt(i);
        const x1 = xAt(i + 1);
        if (x0 === null || x1 === null) {
          continue;
        }
        const ya0 = yOf(a0);
        const yb0 = yOf(b0);
        const ya1 = yOf(a1);
        const yb1 = yOf(b1);
        if (ya0 === null || yb0 === null || ya1 === null || yb1 === null) {
          continue;
        }
        // 逐根颜色缺失时退回单色 fill.color。
        const segmentColor = fill.colors ? fill.colors[i] ?? fill.colors[i + 1] ?? fill.color : fill.color;
        ctx.fillStyle = segmentColor;
        ctx.beginPath();
        ctx.moveTo(x0, ya0);
        ctx.lineTo(x1, ya1);
        ctx.lineTo(x1, yb1);
        ctx.lineTo(x0, yb0);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  private drawBoxes(
    ctx: CanvasRenderingContext2D,
    data: OverlayData,
    indexByTime: Map<number, number>,
    xAt: (index: number) => number | null,
    halfWidth: (index: number) => number,
    yOf: (price: number) => number | null,
    from: number,
    to: number,
  ): void {
    for (const box of data.boxes) {
      const li = indexByTime.get(box.left);
      const ri = indexByTime.get(box.right);
      if (li === undefined || ri === undefined || ri < from || li > to) {
        continue;
      }
      const xl = xAt(li);
      const xr = xAt(ri);
      const yt = yOf(box.top);
      const yb = yOf(box.bottom);
      if (xl === null || xr === null || yt === null || yb === null) {
        continue;
      }
      const x0 = xl - halfWidth(li);
      const x1 = xr + halfWidth(ri);
      const y0 = Math.min(yt, yb);
      const y1 = Math.max(yt, yb);
      if (box.color) {
        ctx.fillStyle = box.color;
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
      if (box.borderColor) {
        ctx.strokeStyle = box.borderColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
  }

  private drawMarkers(
    ctx: CanvasRenderingContext2D,
    data: OverlayData,
    indexByTime: Map<number, number>,
    xAt: (index: number) => number | null,
    yOf: (price: number) => number | null,
    from: number,
    to: number,
  ): void {
    const R = 5;
    /** 箭头和菱形比圆点、方块小一号。 */
    const RS = 4;
    const GAP = 10;
    for (const marker of data.markers) {
      const index = indexByTime.get(marker.time);
      if (index === undefined || index < from || index > to) {
        continue;
      }
      const x = xAt(index);
      if (x === null) {
        continue;
      }
      let y: number | null = null;
      if (marker.position === 'at') {
        if (marker.price !== undefined) {
          y = yOf(marker.price);
        }
      } else {
        const bar = data.bars[index];
        if (bar) {
          const edge = yOf(marker.position === 'above' ? bar.high : bar.low);
          if (edge !== null) {
            y = marker.position === 'above' ? edge - GAP : edge + GAP;
          }
        }
      }
      if (y === null) {
        continue;
      }
      if (marker.shape === 'labelUp' || marker.shape === 'labelDown') {
        this.drawLabelMarker(ctx, marker, x, y);
        continue;
      }
      ctx.fillStyle = marker.color ?? '#4c8dff';
      ctx.beginPath();
      if (marker.shape === 'arrowUp') {
        ctx.moveTo(x, y - RS - 2);
        ctx.lineTo(x - RS - 1, y + RS - 1);
        ctx.lineTo(x + RS + 1, y + RS - 1);
      } else if (marker.shape === 'arrowDown') {
        ctx.moveTo(x, y + RS + 2);
        ctx.lineTo(x - RS - 1, y - RS + 1);
        ctx.lineTo(x + RS + 1, y - RS + 1);
      } else if (marker.shape === 'diamond') {
        ctx.moveTo(x, y - RS - 1);
        ctx.lineTo(x + RS + 1, y);
        ctx.lineTo(x, y + RS + 1);
        ctx.lineTo(x - RS - 1, y);
      } else if (marker.shape === 'square') {
        ctx.rect(x - R, y - R, R * 2, R * 2);
      } else {
        ctx.arc(x, y, R, 0, Math.PI * 2);
      }
      ctx.closePath();
      ctx.fill();
      if (marker.text) {
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = marker.textColor ?? marker.color ?? '#d5deee';
        const ty = marker.position === 'below' ? y + R + 18 : y - R - 4;
        ctx.fillText(marker.text, x, ty);
      }
    }
  }

  /** 画 TradingView 风格的标签（shape.labelup / labeldown）：圆角小标签加一个尖角，文字写在标签里面。 */
  private drawLabelMarker(ctx: CanvasRenderingContext2D, marker: IndicatorMarker, x: number, y: number): void {
    const up = marker.shape === 'labelUp';
    const text = marker.text || (up ? '▲' : '▼');
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const bw = Math.max(11, Math.ceil(ctx.measureText(text).width) + 8);
    const bh = 14;
    const tip = 4;
    const total = bh + tip;
    const left = x - bw / 2;
    const boxTop = up ? y - total / 2 + tip : y - total / 2;
    const boxBottom = boxTop + bh;
    ctx.fillStyle = marker.color ?? '#4c8dff';
    ctx.beginPath();
    ctx.roundRect(left, boxTop, bw, bh, 3);
    ctx.fill();
    ctx.beginPath();
    if (up) {
      ctx.moveTo(x, y - total / 2);
      ctx.lineTo(x - 4, boxTop + 1);
      ctx.lineTo(x + 4, boxTop + 1);
    } else {
      ctx.moveTo(x, y + total / 2);
      ctx.lineTo(x - 4, boxBottom - 1);
      ctx.lineTo(x + 4, boxBottom - 1);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = marker.textColor ?? '#ffffff';
    ctx.fillText(text, x, boxTop + bh / 2 + 0.5);
  }
}

/** 数据变化时自定义指标合并计算的间隔，避免每个实时 tick 都起线程。 */
const CUSTOM_COALESCE_MS = 80;

/** 把输出声明里的点转成图表库的数据；空值写成只有时间的空点，让线在 na 处断开（Pine 的 style_linebr）。 */
function plotData(decl: IndicatorSeriesDecl): (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] {
  const out: (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] = [];
  for (const point of decl.data) {
    if (point.value === null || !Number.isFinite(point.value)) {
      out.push({ time: point.time as UTCTimestamp });
      continue;
    }
    const item: LineData<UTCTimestamp> = { time: point.time as UTCTimestamp, value: point.value };
    if (point.color) {
      item.color = point.color;
    }
    out.push(item);
  }
  return out;
}

/** 用 K 线首尾和最后一根的数值做指纹，实时更新最后一根时指纹会变。 */
function barsKey(bars: BarRow[]): string {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last) {
    return '0';
  }
  return `${bars.length}:${first.time}:${last.time}:${last.open}:${last.high}:${last.low}:${last.close}:${last.volume}`;
}

/**
 * 一个视图里的指标图层。主图指标画在第 0 个窗格，副图指标每个占一个新窗格。
 * 内置指标同步计算；自定义指标（AI 生成代码）在 Worker 里异步计算。
 * 启用列表、参数或自定义代码变化时重建；K 线变化时只刷新数据。
 */
export class PaneIndicatorView {
  private readonly chart: IChartApi;
  private readonly getSources: (config: IndicatorConfig) => IndicatorSource[];
  private readonly onError: (id: string, message: string) => void;
  /** 当前已创建的指标及其参数和代码版本的签名。 */
  private signature = '';
  /** 每次重建加一，用来丢弃过期的异步结果。 */
  private generation = 0;
  private slots: Slot[] = [];
  private lastBars: BarRow[] = [];
  private config: IndicatorConfig = {};
  private customTimer = 0;
  private readonly hooks: PaneIndicatorHooks;

  constructor(
    chart: IChartApi,
    getSources: (config: IndicatorConfig) => IndicatorSource[],
    onError?: (id: string, message: string) => void,
    hooks?: PaneIndicatorHooks,
  ) {
    this.chart = chart;
    this.getSources = getSources;
    this.onError = onError ?? (() => undefined);
    this.hooks = hooks ?? {};
  }

  /** config 是启用的指标及参数（key 是指标 id），bars 是该视图当前的 K 线。 */
  sync(config: IndicatorConfig, bars: BarRow[]): void {
    this.config = config;
    this.lastBars = bars;
    const sources = this.getSources(config);
    const signature = sources
      .map((src) => {
        const params = resolveParams({ params: src.params }, config[src.id]);
        return `${src.id}:${src.params.map((param) => params[param.key] ?? '').join(',')}:${src.rev}`;
      })
      .join(';');
    if (signature !== this.signature) {
      this.rebuild(sources, config, bars, signature);
      return;
    }
    this.refresh(bars);
  }

  /** 图表销毁前调用：停掉待执行的定时器和异步结果。 */
  dispose(): void {
    this.generation += 1;
    this.clearTimer();
    for (const slot of this.slots) {
      slot.tableEl?.remove();
    }
    this.slots = [];
  }

  private clearTimer(): void {
    if (this.customTimer) {
      window.clearTimeout(this.customTimer);
      this.customTimer = 0;
    }
  }

  private rebuild(
    sources: IndicatorSource[],
    config: IndicatorConfig,
    bars: BarRow[],
    signature: string,
  ): void {
    this.removeAll();
    this.generation += 1;
    this.signature = signature;
    let nextSubPane = 1;
    for (const src of sources) {
      const params = resolveParams({ params: src.params }, config[src.id]);
      const paneIndex = src.pane === 'sub' ? nextSubPane++ : 0;
      while (paneIndex > 0 && this.chart.panes().length <= paneIndex) {
        this.chart.addPane();
      }
      const slot: Slot = { source: src, params, paneIndex, series: [] };
      if (src.custom) {
        slot.custom = {
          code: src.custom.code,
          dataKey: '',
          requestKey: '',
          inFlight: false,
          failed: false,
          timeframes: parseTimeframes(src.custom.code),
        };
      }
      this.slots.push(slot);
      if (src.builtin) {
        try {
          const output = computeIndicator(src.builtin.id, bars, params);
          if (output) {
            this.applyOutput(slot, output);
          }
        } catch {
          // 单个指标算错时不影响 K 线和其他指标。
        }
      } else if (paneIndex > 0) {
        this.applySubScale(slot, false);
      }
    }
    this.applyLayout();
    if (this.slots.some((slot) => slot.custom)) {
      this.scheduleCustom(0);
    }
  }

  /** 只刷新数据：内置指标立即重算，自定义指标合并后交给 Worker。 */
  private refresh(bars: BarRow[]): void {
    for (const slot of this.slots) {
      if (!slot.source.builtin) {
        continue;
      }
      try {
        const output = computeIndicator(slot.source.builtin.id, bars, slot.params);
        if (output) {
          this.applyOutput(slot, output);
        }
      } catch {
        // 单个指标算错时不影响其他指标。
      }
    }
    if (this.slots.some((slot) => slot.custom)) {
      this.scheduleCustom(CUSTOM_COALESCE_MS);
    }
  }

  private createSeries(decl: IndicatorSeriesDecl, paneIndex: number): AnySeries {
    const common = {
      priceLineVisible: false,
      lastValueVisible: paneIndex > 0,
      crosshairMarkerVisible: false,
    };
    if (decl.type === 'histogram') {
      return this.chart.addSeries(
        HistogramSeries,
        {
          ...common,
          base: 0,
        },
        paneIndex,
      ) as AnySeries;
    }
    const range = decl.range;
    return this.chart.addSeries(
      LineSeries,
      {
        ...common,
        color: decl.color ?? '#4c8dff',
        lineWidth: decl.width ?? 1,
        lineStyle: decl.dashed ? LineStyle.Dashed : LineStyle.Solid,
        ...(range
          ? {
              autoscaleInfoProvider: (): AutoscaleInfo => ({
                priceRange: { minValue: range.min, maxValue: range.max },
              }),
            }
          : {}),
      },
      paneIndex,
    ) as AnySeries;
  }

  /** 固定范围的副图（如 RSI 0–100）只留很窄的边距，顶部和底部的刻度字才不会被边界裁掉。 */
  private applySubScale(slot: Slot, fixed: boolean): void {
    if (slot.paneIndex <= 0) {
      return;
    }
    try {
      this.chart.priceScale('right', slot.paneIndex).applyOptions({
        scaleMargins: fixed ? { top: 0.04, bottom: 0.04 } : { top: 0.1, bottom: 0.1 },
      });
    } catch {
      // 窗格刚被移除时忽略。
    }
  }

  /** 把一个指标的计算结果画出来：结构变了重建该指标的系列，否则只刷新数据。 */
  private applyOutput(slot: Slot, output: IndicatorOutput): void {
    const existing = slot.series;
    const sameShape =
      existing.length === output.series.length &&
      existing.every((item, i) => item.declId === output.series[i].id && item.kind === output.series[i].type);
    if (sameShape) {
      for (let i = 0; i < output.series.length; i += 1) {
        (existing[i].series as ISeriesApi<'Line'>).setData(plotData(output.series[i]));
      }
      this.applyOverlay(slot, output);
      this.applyTable(slot, output.table);
      this.applySubScale(slot, output.series.some((decl) => decl.range !== undefined));
      return;
    }
    this.detachOverlay(slot);
    for (const item of existing) {
      try {
        this.chart.removeSeries(item.series);
      } catch {
        // 系列已经不在了。
      }
    }
    const created: AppliedSeries[] = [];
    let firstLine: AnySeries | null = null;
    for (const decl of output.series) {
      const series = this.createSeries(decl, slot.paneIndex);
      created.push({ declId: decl.id, kind: decl.type, series });
      (series as ISeriesApi<'Line'>).setData(plotData(decl));
      if (decl.type === 'line' && !firstLine) {
        firstLine = series;
      }
    }
    if (firstLine && output.levels && output.levels.length > 0) {
      for (const level of output.levels) {
        firstLine.createPriceLine({
          price: level.price,
          color: level.color ?? '#8b9bb8',
          lineWidth: 1,
          lineStyle: level.dashed === false ? LineStyle.Solid : LineStyle.Dashed,
          axisLabelVisible: false,
          title: level.title ?? '',
        });
      }
    }
    slot.series = created;
    this.applyOverlay(slot, output);
    this.applyTable(slot, output.table);
    this.applySubScale(slot, output.series.some((decl) => decl.range !== undefined));
  }

  /** 画出多周期表格；没有表格时移除旧的浮层。 */
  private applyTable(slot: Slot, table: IndicatorTable | undefined): void {
    if (!table || table.cells.length === 0) {
      slot.tableEl?.remove();
      slot.tableEl = undefined;
      return;
    }
    const host = this.hooks.getTableHost?.();
    if (!host) {
      return;
    }
    let el = slot.tableEl;
    if (!el || el.parentElement !== host) {
      el?.remove();
      el = document.createElement('div');
      host.append(el);
      slot.tableEl = el;
    }
    el.className = `pane-ind-table pos-${table.position}`;
    el.style.gridTemplateColumns = `repeat(${table.columns}, auto)`;
    el.replaceChildren();
    for (const cell of table.cells) {
      const span = document.createElement('span');
      span.className = 'pane-ind-cell';
      span.textContent = cell.text;
      if (cell.textColor) {
        span.style.color = cell.textColor;
      }
      if (cell.bgColor) {
        span.style.background = cell.bgColor;
      }
      span.style.gridColumn = String(cell.col + 1);
      span.style.gridRow = String(cell.row + 1);
      el.append(span);
    }
  }

  /** 把填色、箱体、信号标记重新挂到第一条线上；没有这些内容时只拆掉旧的绘制层。 */
  private applyOverlay(slot: Slot, output: IndicatorOutput): void {
    this.detachOverlay(slot);
    const markers = output.markers ?? [];
    const boxes = output.boxes ?? [];
    const fillDecls = (output.fills ?? [])
      .map((fill) => {
        const a = output.series.find((s) => s.id === fill.a);
        const b = output.series.find((s) => s.id === fill.b);
        if (!a || !b) {
          return null;
        }
        const mapped: OverlayFill = {
          a: a.data.map((p) => p.value),
          b: b.data.map((p) => p.value),
          color: fill.color ?? 'rgba(76, 141, 255, 0.15)',
        };
        if (fill.colors) {
          mapped.colors = a.data.map((p, i) => fill.colors?.[i] ?? null);
        }
        return mapped;
      })
      .filter((item): item is OverlayFill => item !== null);
    const anchor = slot.series[0];
    if (!anchor || (markers.length === 0 && boxes.length === 0 && fillDecls.length === 0)) {
      return;
    }
    const times = output.series[0]?.data.map((p) => p.time) ?? [];
    const barByTime = new Map<number, { high: number; low: number }>();
    for (const bar of this.lastBars) {
      barByTime.set(bar.time, { high: bar.high, low: bar.low });
    }
    const primitive = new OverlayPrimitive();
    slot.overlay = { primitive, series: anchor.series };
    anchor.series.attachPrimitive(primitive);
    primitive.setData({
      times,
      bars: times.map((t) => barByTime.get(t) ?? null),
      fills: fillDecls,
      boxes,
      markers,
    });
  }

  private detachOverlay(slot: Slot): void {
    if (!slot.overlay) {
      return;
    }
    try {
      slot.overlay.series.detachPrimitive(slot.overlay.primitive);
    } catch {
      // 系列已经不在了。
    }
    slot.overlay = undefined;
  }

  private scheduleCustom(delay: number): void {
    if (this.customTimer) {
      if (delay > 0) {
        return;
      }
      this.clearTimer();
    }
    if (delay <= 0) {
      this.runCustoms();
      return;
    }
    this.customTimer = window.setTimeout(() => {
      this.customTimer = 0;
      this.runCustoms();
    }, delay);
  }

  /** 对每个还没有最新结果的自定义指标起一次 Worker 计算。 */
  private runCustoms(): void {
    const bars = this.lastBars;
    const key = barsKey(bars);
    const generation = this.generation;
    for (const slot of this.slots) {
      const state = slot.custom;
      if (!state) {
        continue;
      }
      if (state.dataKey === key && !state.failed) {
        continue;
      }
      if (state.inFlight) {
        continue;
      }
      if (state.failed && state.requestKey === key) {
        // 同一份数据失败过，等 K 线或参数变化后再试。
        continue;
      }
      const id = slot.source.id;
      state.inFlight = true;
      state.requestKey = key;
      let mtf: Record<string, IndicatorBar[]> | undefined;
      if (state.timeframes.length > 0) {
        mtf = {};
        const raw = this.hooks.getRawBars?.() ?? [];
        for (const tf of state.timeframes) {
          const list = barsForTimeframe(raw, bars, tf);
          if (list && list.length > 0) {
            mtf[tf] = list;
          }
        }
      }
      void runCustomIndicator(state.code, slot.params, bars, mtf).then((result) => {
        if (generation !== this.generation) {
          return;
        }
        state.inFlight = false;
        if (!result.ok) {
          state.failed = true;
          this.onError(id, result.error);
          return;
        }
        state.failed = false;
        state.dataKey = key;
        this.onError(id, '');
        this.applyOutput(slot, result.output);
        // 计算期间 K 线又变了：稍后再算一次。
        if (barsKey(this.lastBars) !== key) {
          this.scheduleCustom(CUSTOM_COALESCE_MS);
        }
      });
    }
  }

  private removeAll(): void {
    this.clearTimer();
    for (const slot of this.slots) {
      slot.tableEl?.remove();
      slot.tableEl = undefined;
      this.detachOverlay(slot);
      for (const item of slot.series) {
        try {
          this.chart.removeSeries(item.series);
        } catch {
          // 系列已经不在了。
        }
      }
    }
    this.slots = [];
    // removeSeries 一般会自动移除空副图，这里再清理一次残留的空窗格。
    for (let i = this.chart.panes().length - 1; i >= 1; i -= 1) {
      const pane = this.chart.panes()[i];
      if (pane && pane.getSeries().length === 0) {
        this.chart.removePane(i);
      }
    }
    this.chart.panes()[0]?.setStretchFactor(1);
  }

  /** 主图占大头，每个副图占一份。 */
  private applyLayout(): void {
    const panes = this.chart.panes();
    if (panes.length <= 1) {
      return;
    }
    panes[0]?.setStretchFactor(2.8);
    for (let i = 1; i < panes.length; i += 1) {
      panes[i]?.setStretchFactor(1);
    }
  }
}
