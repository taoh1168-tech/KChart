import { HistogramSeries, LineSeries, LineStyle } from 'lightweight-charts';
import type {
  AutoscaleInfo,
  IChartApi,
  ISeriesApi,
  LineData,
  SeriesType,
  UTCTimestamp,
} from 'lightweight-charts';
import { computeIndicator, resolveParams } from './indicators';
import type { IndicatorConfig, IndicatorOutput, IndicatorSeriesDecl } from './indicators';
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
}

interface Slot {
  source: IndicatorSource;
  params: Record<string, number>;
  paneIndex: number;
  series: AppliedSeries[];
  custom?: CustomState;
}

/** 数据变化时自定义指标合并计算的间隔，避免每个实时 tick 都起线程。 */
const CUSTOM_COALESCE_MS = 80;

/** 把输出声明里的点转成图表库的数据，跳过预热期的空值。 */
function plotData(decl: IndicatorSeriesDecl): LineData<UTCTimestamp>[] {
  const out: LineData<UTCTimestamp>[] = [];
  for (const point of decl.data) {
    if (point.value === null || !Number.isFinite(point.value)) {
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

  constructor(
    chart: IChartApi,
    getSources: (config: IndicatorConfig) => IndicatorSource[],
    onError?: (id: string, message: string) => void,
  ) {
    this.chart = chart;
    this.getSources = getSources;
    this.onError = onError ?? (() => undefined);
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
      this.applySubScale(slot, output.series.some((decl) => decl.range !== undefined));
      return;
    }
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
    this.applySubScale(slot, output.series.some((decl) => decl.range !== undefined));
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
      void runCustomIndicator(state.code, slot.params, bars).then((result) => {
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
