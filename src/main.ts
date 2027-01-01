import { CandlestickSeries, ColorType, createChart, CrosshairMode, HistogramSeries } from 'lightweight-charts';
import type { CandlestickData, HistogramData, IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts';
import { layoutIcon, TOOLS, UI_ICONS } from './icons';
import type { LayoutId } from './icons';
import { DrawingController, parseDrawings } from './drawings';
import type { ActiveTool, Drawing } from './drawings';
import { BUILTIN_INDICATORS, barsForTimeframe, defaultParams, resolveParams, timeframeWarnings } from './indicators';
import type { IndicatorConfig, IndicatorParam, IndicatorParams, IndicatorPane } from './indicators';
import { PaneIndicatorView } from './indicator-view';
import {
  buildIndicatorSources,
  indicatorNameFromPine,
  loadCustomIndicators,
  newCustomId,
  saveCustomIndicators,
  skippedNotes,
} from './custom-indicators';
import type { CustomIndicator } from './custom-indicators';
import { openAiTranslateDialog, openIndicatorSourceDialog } from './ai-dialog';

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`缺少界面元素 #${id}`);
  }
  return node as T;
}

const marketSwitchEl = byId<HTMLDivElement>('market-switch');
const layoutBtn = byId<HTMLButtonElement>('layout-btn');
const layoutPopover = byId<HTMLDivElement>('layout-popover');
const sidebarToggle = byId<HTMLButtonElement>('sidebar-toggle');
const sidebar = byId<HTMLElement>('sidebar');
const sidebarClose = byId<HTMLButtonElement>('sidebar-close');
const railEl = byId<HTMLElement>('rail');
const chartGrid = byId<HTMLDivElement>('chart-grid');
const watchlistTitle = byId<HTMLHeadingElement>('watchlist-title');
const symbolCountEl = byId<HTMLSpanElement>('symbol-count');
const dbPathEl = byId<HTMLSpanElement>('db-path');
const statusMarketEl = byId<HTMLSpanElement>('status-market');
const statusLayoutEl = byId<HTMLSpanElement>('status-layout');
const providerStatusEl = byId<HTMLSpanElement>('provider-status');
const providerBanner = byId<HTMLDivElement>('provider-banner');
const providerBannerTitle = byId<HTMLElement>('provider-banner-title');
const providerBannerHint = byId<HTMLSpanElement>('provider-banner-hint');
const providerBannerRetry = byId<HTMLButtonElement>('provider-banner-retry');
const addForm = byId<HTMLFormElement>('add-form');
const symbolInput = byId<HTMLInputElement>('symbol-input');
const nameInput = byId<HTMLInputElement>('name-input');
const addBtn = byId<HTMLButtonElement>('add-btn');
const errorBar = byId<HTMLDivElement>('error-bar');
const watchlistList = byId<HTMLUListElement>('watchlist-list');
const emptyState = byId<HTMLDivElement>('empty-state');
const emptyText = byId<HTMLParagraphElement>('empty-text');

interface LayoutDef {
  id: LayoutId;
  count: 1 | 2 | 3;
  label: string;
  hint: string;
}

const LAYOUTS: LayoutDef[] = [
  { id: 'one', count: 1, label: '单图', hint: '1 个视图' },
  { id: 'two-col', count: 2, label: '两列', hint: '左右并排' },
  { id: 'two-row', count: 2, label: '两行', hint: '上下并排' },
  { id: 'three-col', count: 3, label: '三列', hint: '三列并排' },
  { id: 'three-row', count: 3, label: '三行', hint: '三行并排' },
  { id: 'three-left', count: 3, label: '左大右二', hint: '左侧大图，右侧两小图' },
  { id: 'three-right', count: 3, label: '左二右大', hint: '左侧两小图，右侧大图' },
  { id: 'three-top', count: 3, label: '上大下二', hint: '上方大图，下方两小图' },
  { id: 'three-bottom', count: 3, label: '上二下大', hint: '上方两小图，下方大图' },
];

const TIMEFRAMES = [
  { id: '1m', label: '1分', long: '1 分钟' },
  { id: '5m', label: '5分', long: '5 分钟' },
  { id: '15m', label: '15分', long: '15 分钟' },
  { id: '1h', label: '1时', long: '1 小时' },
  { id: '1D', label: '日线', long: '日线' },
];

const TF_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '1D': 86400,
};

const SLOTS = ['a', 'b', 'c'];
const SYMBOL_PLACEHOLDER: Record<string, string> = {
  us: '代码，如 AAPL',
  cn: '代码，如 600519、399001、SH000001',
  crypto: '代码，如 BTCUSDT',
};

interface PaneSymbol {
  symbol: string;
  name: string;
}

/** 视图的可见 K 线区域：from / to 是相对最后一根 K 线的逻辑位置偏移。 */
interface PaneRange {
  from: number;
  to: number;
  /** 为 true 时表示“显示全部 K 线”（左边从第 0 根开始，右边留默认偏移）。 */
  all?: boolean;
}

/** 一个市场各自记住的内容：各视图的标的、周期、可见 K 线区域和当前视图。 */
interface MarketWorkspace {
  panes: Array<PaneSymbol | null>;
  timeframes: Record<string, string>;
  ranges: Record<string, PaneRange>;
  activeSlot: number;
}

interface UiPrefs {
  layout: LayoutId;
  timeframes: Record<string, string>;
  sidebarOpen: boolean;
  panes: Array<PaneSymbol | null>;
  panesMarket: string | null;
  workspaces: Record<string, MarketWorkspace>;
  drawings: Record<string, Drawing[]>;
  indicators: IndicatorConfig;
  crosshair: boolean;
  magnet: boolean;
}

interface PaneView {
  index: number;
  slot: string;
  el: HTMLElement;
  codeInput: HTMLInputElement;
  nameEl: HTMLSpanElement;
  badgeEl: HTMLSpanElement;
  tfEl: HTMLButtonElement;
  tfMenu: HTMLDivElement;
  indEl: HTMLButtonElement;
  indMenu: HTMLDivElement;
  clearBtn: HTMLButtonElement;
  chartEl: HTMLDivElement;
  coverEl: HTMLDivElement;
  watermarkEl: HTMLDivElement;
  overlayEl: HTMLDivElement;
  overlayTitle: HTMLParagraphElement;
  overlaySub: HTMLParagraphElement;
  scrollBtn: HTMLButtonElement;
}

interface PaneChart {
  symbol: string;
  chart: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  volume: ISeriesApi<'Histogram'>;
  indicators: PaneIndicatorView;
  status: 'loading' | 'ready' | 'empty' | 'error';
  error: string;
  renderedTf: string;
  lastSource: string;
  needsFit: boolean;
}

const PREFS_KEY = 'kchart.ui.v1';
const DEFAULT_PREFS: UiPrefs = {
  layout: 'one',
  timeframes: { a: '1m', b: '1m', c: '1m' },
  sidebarOpen: true,
  panes: [null, null, null],
  panesMarket: null,
  workspaces: {},
  drawings: {},
  indicators: {},
  crosshair: true,
  magnet: false,
};
const SAVED_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.\-^=]{0,19}$/;
const MARKET_ID_PATTERN = /^[a-z0-9_-]{1,24}$/;

function validTimeframe(value: unknown): string | null {
  return typeof value === 'string' && TIMEFRAMES.some((item) => item.id === value) ? value : null;
}

function parseSavedPanes(value: unknown): Array<PaneSymbol | null> {
  const out: Array<PaneSymbol | null> = [null, null, null];
  if (!Array.isArray(value)) {
    return out;
  }
  for (let i = 0; i < SLOTS.length; i += 1) {
    const item = value[i] as { symbol?: unknown; name?: unknown } | null | undefined;
    if (!item || typeof item !== 'object') {
      continue;
    }
    const symbol = typeof item.symbol === 'string' ? item.symbol.trim().toUpperCase() : '';
    if (!SAVED_SYMBOL_PATTERN.test(symbol)) {
      continue;
    }
    const name = typeof item.name === 'string' ? item.name.slice(0, 40) : '';
    out[i] = { symbol, name };
  }
  return out;
}

function snapParam(value: number, step: number): number {
  if (!(step > 0)) {
    return value;
  }
  return Number((Math.round(value / step) * step).toFixed(6));
}

/** 读取保存的指标配置（内置和自定义指标都接受）。旧版本存的是 id 数组，升级后按默认参数开启。 */
function parseIndicatorConfig(value: unknown, customs: CustomIndicator[]): IndicatorConfig {
  const defs: Array<{ id: string; params: IndicatorParam[] }> = [
    ...BUILTIN_INDICATORS.map((def) => ({ id: def.id, params: def.params })),
    ...customs.map((item) => ({ id: item.id, params: item.params })),
  ];
  const out: IndicatorConfig = {};
  if (Array.isArray(value)) {
    const wanted = new Set(value.filter((item): item is string => typeof item === 'string'));
    for (const def of defs) {
      if (wanted.has(def.id)) {
        out[def.id] = {};
      }
    }
    return out;
  }
  if (!value || typeof value !== 'object') {
    return out;
  }
  const raw = value as Record<string, unknown>;
  for (const def of defs) {
    const entry = raw[def.id];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      out[def.id] = resolveParams({ params: def.params }, entry as IndicatorParams);
    }
  }
  return out;
}

function defaultTimeframes(): Record<string, string> {
  return { ...DEFAULT_PREFS.timeframes };
}

function parsePaneRange(value: unknown): PaneRange | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as { from?: unknown; to?: unknown; all?: unknown };
  if (raw.all === true) {
    return { from: 0, to: 5, all: true };
  }
  const from = typeof raw.from === 'number' && Number.isFinite(raw.from) ? raw.from : NaN;
  const to = typeof raw.to === 'number' && Number.isFinite(raw.to) ? raw.to : NaN;
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return null;
  }
  if (to - from < 2 || Math.abs(from) > 1e7 || Math.abs(to) > 1e7) {
    return null;
  }
  return { from, to };
}

function parseWorkspaces(value: unknown): Record<string, MarketWorkspace> {
  const out: Record<string, MarketWorkspace> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return out;
  }
  for (const [market, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!MARKET_ID_PATTERN.test(market) || !entry || typeof entry !== 'object') {
      continue;
    }
    const raw = entry as { panes?: unknown; timeframes?: unknown; ranges?: unknown; activeSlot?: unknown };
    const panes = parseSavedPanes(raw.panes);
    const savedTf = raw.timeframes && typeof raw.timeframes === 'object' ? raw.timeframes : {};
    const timeframes: Record<string, string> = {};
    for (const slot of SLOTS) {
      timeframes[slot] = validTimeframe((savedTf as Record<string, unknown>)[slot]) ?? DEFAULT_PREFS.timeframes.a;
    }
    const ranges: Record<string, PaneRange> = {};
    if (raw.ranges && typeof raw.ranges === 'object' && !Array.isArray(raw.ranges)) {
      let count = 0;
      for (const [key, item] of Object.entries(raw.ranges as Record<string, unknown>)) {
        if (count >= 300) {
          break;
        }
        const range = parsePaneRange(item);
        if (range && key.length <= 80) {
          ranges[key] = range;
          count += 1;
        }
      }
    }
    const slotRaw = typeof raw.activeSlot === 'number' && Number.isFinite(raw.activeSlot) ? Math.trunc(raw.activeSlot) : 0;
    const activeSlot = Math.min(Math.max(0, slotRaw), SLOTS.length - 1);
    out[market] = { panes, timeframes, ranges, activeSlot };
  }
  return out;
}

function defaultPrefs(): UiPrefs {
  return {
    ...DEFAULT_PREFS,
    timeframes: defaultTimeframes(),
    panes: [null, null, null],
    workspaces: {},
    drawings: {},
    indicators: {},
  };
}

function loadPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return defaultPrefs();
    }
    const parsed = JSON.parse(raw) as Partial<UiPrefs> & { timeframe?: unknown };
    const layout = LAYOUTS.find((item) => item.id === parsed.layout)?.id ?? DEFAULT_PREFS.layout;
    // 旧版本只有一个全局周期，升级后让三个视图都沿用它。
    const legacy = validTimeframe(parsed.timeframe) ?? DEFAULT_PREFS.timeframes.a;
    const saved = parsed.timeframes && typeof parsed.timeframes === 'object' ? parsed.timeframes : {};
    const timeframes: Record<string, string> = {};
    for (const slot of SLOTS) {
      timeframes[slot] = validTimeframe((saved as Record<string, unknown>)[slot]) ?? legacy;
    }
    const sidebarOpen = typeof parsed.sidebarOpen === 'boolean' ? parsed.sidebarOpen : DEFAULT_PREFS.sidebarOpen;
    const legacyPanes = parseSavedPanes(parsed.panes);
    const panesMarket =
      typeof parsed.panesMarket === 'string' && MARKET_ID_PATTERN.test(parsed.panesMarket) ? parsed.panesMarket : null;
    const drawings = parseDrawings(parsed.drawings);
    const indicators = parseIndicatorConfig(parsed.indicators, customIndicators);
    const crosshair = typeof parsed.crosshair === 'boolean' ? parsed.crosshair : DEFAULT_PREFS.crosshair;
    const magnet = typeof parsed.magnet === 'boolean' ? parsed.magnet : DEFAULT_PREFS.magnet;
    const workspaces = parseWorkspaces(parsed.workspaces);
    // 旧版本没有工作区：把当前市场的视图和周期迁到工作区里。
    if (panesMarket && !workspaces[panesMarket]) {
      workspaces[panesMarket] = {
        panes: legacyPanes.map((pane) => (pane ? { ...pane } : null)),
        timeframes: { ...timeframes },
        ranges: {},
        activeSlot: 0,
      };
    }
    const current = panesMarket ? workspaces[panesMarket] : null;
    const currentPanes = current ? current.panes.map((pane) => (pane ? { ...pane } : null)) : legacyPanes;
    const currentTf = current ? { ...current.timeframes } : timeframes;
    return {
      layout,
      timeframes: currentTf,
      sidebarOpen,
      panes: currentPanes,
      panesMarket,
      workspaces,
      drawings,
      indicators,
      crosshair,
      magnet,
    };
  } catch {
    return defaultPrefs();
  }
}

let state: StoreState | null = null;
let busy = false;
let customIndicators: CustomIndicator[] = loadCustomIndicators();
let prefs: UiPrefs = loadPrefs();
let panes: Array<PaneSymbol | null> = prefs.panes.map((pane) => (pane ? { ...pane } : null));
let rangeByKey: Record<string, PaneRange> = {
  ...(prefs.panesMarket ? prefs.workspaces[prefs.panesMarket]?.ranges ?? {} : {}),
};
let activeSlot = Math.min(
  Math.max(0, prefs.panesMarket ? prefs.workspaces[prefs.panesMarket]?.activeSlot ?? 0 : 0),
  SLOTS.length - 1,
);
let popoverOpen = false;
let tfMenuOpen = -1;
let indMenuOpen = -1;
let activeTool: ActiveTool = 'cursor';
let crosshairOn = prefs.crosshair;
let magnetOn = prefs.magnet;
let drawingCtl: DrawingController | null = null;
/** 自定义指标运行时的错误信息（按指标 id 记）。 */
const indicatorErrors = new Map<string, string>();

const paneViews: PaneView[] = [];
const paneCharts: Array<PaneChart | null> = [null, null, null];
const loadTokens = [0, 0, 0];
const paneBars: BarRow[][] = [[], [], []];
const barsCache = new Map<string, BarRow[]>();
/** A 股日线历史（东财日线，1D 视图专用），与 1 分钟缓存分开。 */
const dailyCache = new Map<string, BarRow[]>();
/** A 股 5 分钟历史（Baostock 长期 + 东财最近），与 1 分钟缓存分开。 */
const fiveMinCache = new Map<string, BarRow[]>();

function currentWorkspace(): MarketWorkspace {
  return {
    panes: panes.map((pane) => (pane ? { ...pane } : null)),
    timeframes: { ...prefs.timeframes },
    ranges: { ...rangeByKey },
    activeSlot,
  };
}

function savePrefs(): void {
  const market = prefs.panesMarket;
  if (market) {
    const workspace = currentWorkspace();
    prefs.workspaces[market] = workspace;
    prefs.panes = workspace.panes.map((pane) => (pane ? { ...pane } : null));
  }
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 偏好写不进去时只在本次运行内生效。
  }
}

function persistPanes(): void {
  prefs.panes = panes.map((pane) => (pane ? { ...pane } : null));
  savePrefs();
}

/** 切换到某个市场：先把当前市场的视图存进工作区，再取出目标市场的工作区。 */
function enterWorkspace(market: string): void {
  if (prefs.panesMarket) {
    prefs.workspaces[prefs.panesMarket] = currentWorkspace();
  }
  for (let i = 0; i < SLOTS.length; i += 1) {
    destroyPaneChart(i);
  }
  let workspace = prefs.workspaces[market];
  if (!workspace) {
    workspace = { panes: [null, null, null], timeframes: defaultTimeframes(), ranges: {}, activeSlot: 0 };
    prefs.workspaces[market] = workspace;
  }
  panes = workspace.panes.map((pane) => (pane ? { ...pane } : null));
  prefs.timeframes = { ...workspace.timeframes };
  rangeByKey = { ...workspace.ranges };
  activeSlot = Math.min(Math.max(0, workspace.activeSlot), layoutDef().count - 1);
  prefs.panesMarket = market;
  prefs.panes = panes.map((pane) => (pane ? { ...pane } : null));
  savePrefs();
}

// 恢复视图前校验：代码已不在自选里，就把对应视图清空。
function syncPanesWithState(): void {
  if (!state) {
    return;
  }
  const known = new Set(state.symbols.map((row) => row.symbol));
  let changed = false;
  panes = panes.map((pane) => {
    if (pane && !known.has(pane.symbol)) {
      changed = true;
      return null;
    }
    return pane;
  });
  if (changed) {
    persistPanes();
  }
}

function showError(message: string): void {
  errorBar.textContent = message;
  errorBar.hidden = false;
}

function clearError(): void {
  errorBar.textContent = '';
  errorBar.hidden = true;
}

function layoutDef(): LayoutDef {
  return LAYOUTS.find((item) => item.id === prefs.layout) ?? LAYOUTS[0];
}

function paneTimeframe(slot: string): string {
  return prefs.timeframes[slot] ?? DEFAULT_PREFS.timeframes.a;
}

function timeframeLabel(tf: string): string {
  return TIMEFRAMES.find((item) => item.id === tf)?.label ?? tf;
}

function timeframeLongLabel(tf: string): string {
  return TIMEFRAMES.find((item) => item.id === tf)?.long ?? tf;
}

function activeMarketLabel(): string {
  const currentState = state;
  if (!currentState) {
    return '';
  }
  return (
    currentState.markets.find((market) => market.id === currentState.activeMarket)?.label ??
    currentState.activeMarket
  );
}

/* ---------- 静态部件 ---------- */

function buildRail(): void {
  railEl.replaceChildren(
    ...TOOLS.map((tool) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'icon-btn rail-btn';
      button.dataset.tool = tool.id;
      button.innerHTML = tool.icon;
      button.disabled = !tool.enabled;
      button.title = tool.enabled ? tool.label : `${tool.label}（接入图表后可用）`;
      button.setAttribute('aria-label', tool.label);
      button.setAttribute('aria-pressed', 'false');
      if (tool.enabled) {
        button.addEventListener('click', () => handleToolClick(tool.id));
      }
      return button;
    }),
  );
  syncRailUi();
}

function crosshairMode(): CrosshairMode {
  if (magnetOn) {
    return CrosshairMode.Magnet;
  }
  return crosshairOn ? CrosshairMode.Normal : CrosshairMode.Hidden;
}

function applyCrosshairMode(): void {
  for (const paneChart of paneCharts) {
    paneChart?.chart.applyOptions({ crosshair: { mode: crosshairMode() } });
  }
}

function handleToolClick(id: string): void {
  if (id === 'crosshair') {
    crosshairOn = !crosshairOn;
    prefs.crosshair = crosshairOn;
    savePrefs();
    applyCrosshairMode();
    syncRailUi();
    return;
  }
  if (id === 'magnet') {
    magnetOn = !magnetOn;
    prefs.magnet = magnetOn;
    savePrefs();
    applyCrosshairMode();
    syncRailUi();
    return;
  }
  if (id === 'cursor') {
    setActiveTool('cursor');
    return;
  }
  setActiveTool(activeTool === id ? 'cursor' : (id as ActiveTool));
}

function setActiveTool(tool: ActiveTool): void {
  if (activeTool === tool) {
    return;
  }
  activeTool = tool;
  drawingCtl?.cancelTransient();
  syncRailUi();
}

function syncRailUi(): void {
  for (const button of railEl.querySelectorAll<HTMLButtonElement>('.rail-btn')) {
    const id = button.dataset.tool ?? '';
    const pressed =
      id === 'crosshair' ? crosshairOn : id === 'magnet' ? magnetOn : id === activeTool;
    button.setAttribute('aria-pressed', String(pressed));
  }
}

function buildLayoutPopover(): void {
  const rows = [1, 2, 3].map((count) => {
    const row = document.createElement('div');
    row.className = 'layout-row';

    const num = document.createElement('span');
    num.className = 'layout-row-num';
    num.textContent = String(count);

    const icons = document.createElement('div');
    icons.className = 'layout-row-icons';

    for (const def of LAYOUTS.filter((item) => item.count === count)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'layout-option';
      button.dataset.layoutOption = def.id;
      button.innerHTML = layoutIcon(def.id, 26);
      button.title = `${def.label}（${def.hint}）`;
      button.setAttribute('aria-label', `${def.label}：${def.hint}`);
      button.addEventListener('click', () => {
        setLayout(def.id);
        togglePopover(false);
      });
      icons.append(button);
    }

    row.append(num, icons);
    return row;
  });
  layoutPopover.replaceChildren(...rows);
}

function buildPanes(): void {
  for (let i = 0; i < SLOTS.length; i += 1) {
    const el = document.createElement('section');
    el.className = 'chart-pane';
    el.dataset.slot = SLOTS[i];
    el.dataset.active = 'false';
    el.tabIndex = 0;
    el.hidden = i > 0;
    el.setAttribute('aria-label', `视图 ${i + 1}`);
    el.addEventListener('click', () => selectPane(i));
    el.addEventListener('keydown', (event) => {
      if (event.target !== el) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectPane(i);
      }
    });

    const head = document.createElement('header');
    head.className = 'pane-head';

    const symbolWrap = document.createElement('div');
    symbolWrap.className = 'pane-symbol';
    const codeInput = document.createElement('input');
    codeInput.type = 'text';
    codeInput.className = 'pane-code';
    codeInput.maxLength = 20;
    codeInput.placeholder = '输入代码';
    codeInput.spellcheck = false;
    codeInput.autocomplete = 'off';
    codeInput.setAttribute('aria-label', `视图 ${i + 1} 的代码，输入后按回车显示`);
    codeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitPaneSymbol(i);
        codeInput.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        codeInput.value = panes[i]?.symbol ?? '';
        codeInput.blur();
      }
    });
    codeInput.addEventListener('blur', () => {
      commitPaneSymbol(i);
    });
    const nameEl = document.createElement('span');
    nameEl.className = 'pane-name';
    nameEl.hidden = true;
    symbolWrap.append(codeInput, nameEl);

    const tools = document.createElement('div');
    tools.className = 'pane-tools';
    const badgeEl = document.createElement('span');
    badgeEl.className = 'source-badge';
    badgeEl.hidden = true;

    const indWrap = document.createElement('div');
    indWrap.className = 'pane-ind-wrap';
    const indEl = document.createElement('button');
    indEl.type = 'button';
    indEl.className = 'pane-ind';
    indEl.textContent = '指标';
    indEl.title = '技术指标（显示或隐藏）';
    indEl.setAttribute('aria-haspopup', 'true');
    indEl.setAttribute('aria-expanded', 'false');
    const indMenu = document.createElement('div');
    indMenu.className = 'pane-ind-menu';
    indMenu.hidden = true;
    indMenu.setAttribute('role', 'group');
    indMenu.setAttribute('aria-label', `视图 ${i + 1} 指标`);
    for (const def of BUILTIN_INDICATORS) {
      indMenu.append(createIndicatorRow({ id: def.id, name: def.name, pane: def.pane, params: def.params }));
    }
    const extraBox = document.createElement('div');
    extraBox.className = 'pane-ind-extra';
    indMenu.append(extraBox);
    indEl.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleIndMenu(i);
    });
    indMenu.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    indWrap.append(indEl, indMenu);

    const tfWrap = document.createElement('div');
    tfWrap.className = 'pane-tf-wrap';
    const tfEl = document.createElement('button');
    tfEl.type = 'button';
    tfEl.className = 'pane-tf';
    tfEl.textContent = timeframeLabel(paneTimeframe(SLOTS[i]));
    tfEl.title = '切换此视图的周期';
    tfEl.setAttribute('aria-haspopup', 'listbox');
    tfEl.setAttribute('aria-expanded', 'false');
    const tfMenu = document.createElement('div');
    tfMenu.className = 'pane-tf-menu';
    tfMenu.hidden = true;
    tfMenu.setAttribute('role', 'listbox');
    tfMenu.setAttribute('aria-label', `视图 ${i + 1} 周期列表`);
    for (const tf of TIMEFRAMES) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'pane-tf-option';
      option.dataset.timeframe = tf.id;
      option.setAttribute('role', 'option');
      option.textContent = tf.long;
      option.addEventListener('click', (event) => {
        event.stopPropagation();
        setPaneTimeframe(i, tf.id);
      });
      tfMenu.append(option);
    }
    tfEl.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleTfMenu(i);
    });
    tfMenu.addEventListener('click', (event) => {
      event.stopPropagation();
    });
    tfWrap.append(tfEl, tfMenu);
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'icon-btn icon-btn-xs pane-clear';
    clearBtn.innerHTML = UI_ICONS.close;
    clearBtn.title = '移除代码';
    clearBtn.hidden = true;
    clearBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      panes[i] = null;
      persistPanes();
      render();
    });
    tools.append(badgeEl, indWrap, tfWrap, clearBtn);
    head.append(symbolWrap, tools);

    const body = document.createElement('div');
    body.className = 'pane-body';
    const chartEl = document.createElement('div');
    chartEl.className = 'pane-chart';
    chartEl.hidden = true;
    const coverEl = document.createElement('div');
    coverEl.className = 'pane-cover';
    const watermarkEl = document.createElement('div');
    watermarkEl.className = 'pane-watermark is-empty';
    watermarkEl.textContent = 'KChart';
    const overlayEl = document.createElement('div');
    overlayEl.className = 'pane-empty';
    const overlayTitle = document.createElement('p');
    overlayTitle.className = 'pane-empty-title';
    overlayTitle.textContent = '选择一个代码';
    const overlaySub = document.createElement('p');
    overlaySub.className = 'pane-empty-sub';
    overlaySub.textContent = '在右侧自选列表点击代码，即可放入当前视图';
    overlayEl.append(overlayTitle, overlaySub);
    coverEl.append(watermarkEl, overlayEl);
    const scrollBtn = document.createElement('button');
    scrollBtn.type = 'button';
    scrollBtn.className = 'pane-scroll-latest';
    scrollBtn.title = 'Scroll to the most recent bar';
    scrollBtn.setAttribute('aria-label', 'Scroll to the most recent bar');
    scrollBtn.innerHTML = UI_ICONS.toLatest;
    scrollBtn.hidden = true;
    scrollBtn.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
    scrollBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      scrollPaneToLatest(i);
    });
    body.append(chartEl, coverEl, scrollBtn);

    el.append(head, body);
    chartGrid.append(el);

    paneViews.push({
      index: i,
      slot: SLOTS[i],
      el,
      codeInput,
      nameEl,
      badgeEl,
      tfEl,
      tfMenu,
      indEl,
      indMenu,
      clearBtn,
      chartEl,
      coverEl,
      watermarkEl,
      overlayEl,
      overlayTitle,
      overlaySub,
      scrollBtn,
    });
  }
}

function syncLayoutUi(): void {
  const def = layoutDef();
  layoutBtn.innerHTML = layoutIcon(def.id, 20);
  statusLayoutEl.textContent = `${def.label} · ${def.count} 视图`;
  for (const button of layoutPopover.querySelectorAll<HTMLButtonElement>('.layout-option')) {
    const isActive = button.dataset.layoutOption === def.id;
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  }
}

function togglePopover(open: boolean): void {
  popoverOpen = open;
  layoutPopover.hidden = !open;
  layoutBtn.setAttribute('aria-expanded', String(open));
}

function closeTfMenu(): void {
  if (tfMenuOpen < 0) {
    return;
  }
  tfMenuOpen = -1;
  for (const view of paneViews) {
    view.tfMenu.hidden = true;
    view.tfEl.setAttribute('aria-expanded', 'false');
  }
}

function closeIndMenu(): void {
  if (indMenuOpen < 0) {
    return;
  }
  indMenuOpen = -1;
  for (const view of paneViews) {
    view.indMenu.hidden = true;
    view.indEl.setAttribute('aria-expanded', 'false');
  }
}

function toggleIndMenu(index: number): void {
  const open = indMenuOpen !== index;
  closeIndMenu();
  if (!open) {
    return;
  }
  closeTfMenu();
  const view = paneViews[index];
  if (!view) {
    return;
  }
  indMenuOpen = index;
  view.indMenu.hidden = false;
  view.indEl.setAttribute('aria-expanded', 'true');
}

/** 把各视图里的指标图层同步到当前的启用列表和参数。 */
function syncPaneIndicators(): void {
  for (let i = 0; i < SLOTS.length; i += 1) {
    const chartState = paneCharts[i];
    if (!chartState) {
      continue;
    }
    chartState.indicators.sync(prefs.indicators, chartState.status === 'ready' ? paneBars[i] : []);
  }
}

/** 同步其他视图菜单里同一个参数框的值（不打扰正在输入的那个）。 */
function setParamInputs(id: string, key: string, value: number): void {
  for (const view of paneViews) {
    const input = view.indMenu.querySelector<HTMLInputElement>(
      `input[data-indicator="${id}"][data-param="${key}"]`,
    );
    if (input && document.activeElement !== input) {
      input.value = String(value);
    }
  }
}

interface IndicatorMeta {
  id: string;
  name: string;
  pane: IndicatorPane;
  params: IndicatorParam[];
  custom?: CustomIndicator;
}

/** 按 id 找内置或自定义指标的静态信息。 */
function indicatorMeta(id: string): IndicatorMeta | null {
  const def = BUILTIN_INDICATORS.find((entry) => entry.id === id);
  if (def) {
    return { id: def.id, name: def.name, pane: def.pane, params: def.params };
  }
  const custom = customIndicators.find((entry) => entry.id === id);
  if (custom) {
    return { id: custom.id, name: custom.name, pane: custom.pane, params: custom.params, custom };
  }
  return null;
}

/** 菜单里的一行指标：开关按钮、参数输入框；自定义指标还有删除按钮和错误提示。 */
function createIndicatorRow(meta: IndicatorMeta): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'pane-ind-row';
  row.dataset.indicator = meta.id;

  const head = document.createElement('div');
  head.className = 'pane-ind-row-head';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'pane-ind-option pane-ind-toggle';
  toggle.setAttribute('aria-pressed', 'false');
  const optionName = document.createElement('span');
  optionName.className = 'pane-ind-name';
  optionName.textContent = meta.name;
  const optionTag = document.createElement('span');
  optionTag.className = 'pane-ind-tag';
  optionTag.textContent = meta.custom
    ? meta.pane === 'main'
      ? 'AI · 主图'
      : 'AI · 副图'
    : meta.pane === 'main'
      ? '主图'
      : '副图';
  toggle.append(optionName, optionTag);
  toggle.title = meta.custom ? `点击显示或隐藏：${meta.name}（AI 生成）` : `点击显示或隐藏：${meta.name}`;
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleIndicator(meta.id);
  });
  head.append(toggle);

  const custom = meta.custom;
  if (custom) {
    const viewSrc = document.createElement('button');
    viewSrc.type = 'button';
    viewSrc.className = 'pane-ind-view';
    viewSrc.textContent = '源码';
    viewSrc.title = `查看原始 Pine 源码和生成的代码：${custom.name}`;
    viewSrc.setAttribute('aria-label', `查看指标源码 ${custom.name}`);
    viewSrc.addEventListener('click', (event) => {
      event.stopPropagation();
      closeIndMenu();
      openIndicatorSourceDialog(custom);
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'pane-ind-del';
    del.textContent = '×';
    del.title = `删除指标：${custom.name}`;
    del.setAttribute('aria-label', `删除指标 ${custom.name}`);
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteCustomIndicator(custom.id);
    });
    head.append(viewSrc, del);
  }
  row.append(head);

  const paramsBox = document.createElement('div');
  paramsBox.className = 'pane-ind-params';
  paramsBox.hidden = true;
  for (const param of meta.params) {
    const field = document.createElement('label');
    field.className = 'pane-ind-field';
    const fieldLabel = document.createElement('span');
    fieldLabel.className = 'pane-ind-field-label';
    fieldLabel.textContent = param.label;
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'pane-ind-param-input';
    input.dataset.indicator = meta.id;
    input.dataset.param = param.key;
    input.min = String(param.min);
    input.max = String(param.max);
    input.step = String(param.step);
    input.value = String(param.default);
    input.inputMode = param.step >= 1 ? 'numeric' : 'decimal';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.title = `${param.label}（${param.min}–${param.max}）`;
    input.setAttribute('aria-label', `${meta.name} ${param.label}`);
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      }
    });
    input.addEventListener('input', () => {
      const raw = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(raw)) {
        return;
      }
      const value = snapParam(raw, param.step);
      // 超出范围或不是 step 的整数倍时先不改，等失焦或回车再修正，避免中途被改写。
      if (value !== raw || value < param.min || value > param.max) {
        return;
      }
      applyIndicatorParam(meta.id, param.key, value);
    });
    input.addEventListener('change', () => {
      const raw = Number(input.value);
      const fallback = resolveParams({ params: meta.params }, prefs.indicators[meta.id])[param.key] ?? param.default;
      const value =
        input.value.trim() === '' || !Number.isFinite(raw)
          ? fallback
          : Math.min(param.max, Math.max(param.min, snapParam(raw, param.step)));
      input.value = String(value);
      setParamInputs(meta.id, param.key, value);
      applyIndicatorParam(meta.id, param.key, value);
    });
    field.append(fieldLabel, input);
    paramsBox.append(field);
  }
  row.append(paramsBox);

  if (meta.custom) {
    const notes = skippedNotes(meta.custom.code);
    const notesText = [
      ...(notes.length > 0 ? [`AI 已跳过：${notes.join('；')}`] : []),
      ...timeframeWarnings(meta.custom.code),
    ];
    if (notesText.length > 0) {
      const noteEl = document.createElement('div');
      noteEl.className = 'pane-ind-note';
      noteEl.textContent = notesText.join('；');
      row.append(noteEl);
    }
    const errorEl = document.createElement('div');
    errorEl.className = 'pane-ind-error';
    errorEl.hidden = true;
    row.append(errorEl);
  }
  return row;
}

/** 重新生成各视图菜单里的自定义指标行和“AI 翻译”按钮。 */
function renderCustomIndicatorRows(): void {
  for (const view of paneViews) {
    const box = view.indMenu.querySelector<HTMLElement>('.pane-ind-extra');
    if (!box) {
      continue;
    }
    box.replaceChildren();
    if (customIndicators.length > 0) {
      const sep = document.createElement('div');
      sep.className = 'pane-ind-sep';
      box.append(sep);
      for (const item of customIndicators) {
        box.append(
          createIndicatorRow({ id: item.id, name: item.name, pane: item.pane, params: item.params, custom: item }),
        );
      }
    }
    const sep = document.createElement('div');
    sep.className = 'pane-ind-sep';
    box.append(sep);
    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'pane-ind-ai';
    aiBtn.textContent = 'AI 翻译 Pine 脚本…';
    aiBtn.title = '粘贴 Pine Script，由 AI 转成指标代码；原始源码和生成代码保存在本机';
    aiBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      openAiDialog();
    });
    box.append(aiBtn);
  }
  syncIndicatorUi();
}

/** 当前活动视图的 K 线，用来试算 AI 生成的指标。 */
function activePaneBars(): BarRow[] {
  const chartState = paneCharts[activeSlot];
  if (!chartState || chartState.status !== 'ready') {
    return [];
  }
  return paneBars[activeSlot];
}

/** 打开 AI 翻译对话框；通过沙箱试算后保存为自定义指标并立即显示。 */
function openAiDialog(): void {
  closeIndMenu();
  void openAiTranslateDialog({
    getBars: activePaneBars,
    getMtfBars: (pineTf) => {
      const pane = panes[activeSlot];
      const raw = pane ? barsCache.get(pane.symbol) ?? [] : [];
      return barsForTimeframe(raw, activePaneBars(), pineTf);
    },
  }).then((result) => {
    if (!result) {
      return;
    }
    const record: CustomIndicator = {
      id: newCustomId(customIndicators),
      name: indicatorNameFromPine(result.pine, `AI 指标 ${customIndicators.length + 1}`),
      pane: result.output.pane,
      params: result.params,
      pine: result.pine,
      code: result.code,
      createdAt: new Date().toISOString(),
      model: result.model,
    };
    customIndicators = [...customIndicators, record];
    saveCustomIndicators(customIndicators);
    prefs.indicators[record.id] = defaultParams({ params: record.params });
    savePrefs();
    renderCustomIndicatorRows();
    syncPaneIndicators();
  });
}

/** 删除一个自定义指标（原始 Pine 源码和生成代码一起删）。 */
function deleteCustomIndicator(id: string): void {
  if (!customIndicators.some((item) => item.id === id)) {
    return;
  }
  customIndicators = customIndicators.filter((item) => item.id !== id);
  saveCustomIndicators(customIndicators);
  delete prefs.indicators[id];
  indicatorErrors.delete(id);
  savePrefs();
  renderCustomIndicatorRows();
  syncPaneIndicators();
}

/** 指标图层汇报自定义指标的错误（空字符串表示恢复正常）。 */
function handleIndicatorError(id: string, message: string): void {
  if (message) {
    if (indicatorErrors.get(id) === message) {
      return;
    }
    indicatorErrors.set(id, message);
  } else {
    if (!indicatorErrors.has(id)) {
      return;
    }
    indicatorErrors.delete(id);
  }
  syncIndicatorUi();
}

/** 从菜单输入框读取某个指标的参数，输入无效时用默认值。 */
function readParamInputs(id: string): IndicatorParams {
  const meta = indicatorMeta(id);
  const out: IndicatorParams = {};
  if (!meta) {
    return out;
  }
  const view = paneViews[0];
  for (const param of meta.params) {
    const input = view?.indMenu.querySelector<HTMLInputElement>(
      `input[data-indicator="${id}"][data-param="${param.key}"]`,
    );
    const raw = input ? Number(input.value) : NaN;
    out[param.key] =
      input && input.value.trim() !== '' && Number.isFinite(raw)
        ? Math.min(param.max, Math.max(param.min, snapParam(raw, param.step)))
        : param.default;
  }
  return out;
}

/** 改一个参数：写入偏好并让所有视图立即按新参数重算。 */
function applyIndicatorParam(id: string, key: string, value: number): void {
  const current = prefs.indicators[id];
  if (!current || current[key] === value) {
    return;
  }
  prefs.indicators[id] = { ...current, [key]: value };
  savePrefs();
  syncPaneIndicators();
}

/** 打开或关闭一个指标；启用列表和参数对所有视图生效，并写入偏好。 */
function toggleIndicator(id: string): void {
  const meta = indicatorMeta(id);
  if (!meta) {
    return;
  }
  if (Object.prototype.hasOwnProperty.call(prefs.indicators, id)) {
    delete prefs.indicators[id];
  } else {
    prefs.indicators[id] = readParamInputs(id);
  }
  savePrefs();
  syncPaneIndicators();
  syncIndicatorUi();
}

/** 刷新各视图的指标按钮、菜单选中状态、参数输入框和错误提示。 */
function syncIndicatorUi(): void {
  const config = prefs.indicators;
  const count = Object.keys(config).length;
  for (const view of paneViews) {
    view.indEl.textContent = count > 0 ? `指标 ${count}` : '指标';
    view.indEl.classList.toggle('is-active', count > 0);
    view.indEl.setAttribute('aria-label', count > 0 ? `技术指标，已开启 ${count} 个` : '技术指标');
    for (const row of view.indMenu.querySelectorAll<HTMLElement>('.pane-ind-row')) {
      const id = row.dataset.indicator ?? '';
      const meta = indicatorMeta(id);
      const on = Object.prototype.hasOwnProperty.call(config, id);
      row.classList.toggle('is-active', on);
      row.querySelector('.pane-ind-toggle')?.setAttribute('aria-pressed', String(on));
      const paramsBox = row.querySelector<HTMLElement>('.pane-ind-params');
      if (paramsBox) {
        paramsBox.hidden = !on;
      }
      const errorEl = row.querySelector<HTMLElement>('.pane-ind-error');
      if (errorEl) {
        const message = indicatorErrors.get(id) ?? '';
        errorEl.textContent = message;
        errorEl.hidden = !message;
      }
      if (!meta) {
        continue;
      }
      const resolved = resolveParams({ params: meta.params }, config[id]);
      for (const input of row.querySelectorAll<HTMLInputElement>('.pane-ind-param-input')) {
        const key = input.dataset.param ?? '';
        if (document.activeElement !== input && key in resolved) {
          input.value = String(resolved[key]);
        }
      }
    }
  }
}

function toggleTfMenu(index: number): void {
  const open = tfMenuOpen !== index;
  closeTfMenu();
  if (!open) {
    return;
  }
  closeIndMenu();
  const view = paneViews[index];
  if (!view) {
    return;
  }
  tfMenuOpen = index;
  view.tfMenu.hidden = false;
  view.tfEl.setAttribute('aria-expanded', 'true');
}

function setPaneTimeframe(index: number, tfId: string): void {
  const view = paneViews[index];
  if (!view) {
    return;
  }
  const slot = view.slot;
  if (paneTimeframe(slot) === tfId) {
    closeTfMenu();
    return;
  }
  prefs.timeframes[slot] = tfId;
  savePrefs();
  closeTfMenu();
  render();
}

/* ---------- 图表 ---------- */

const EASTERN_DATE = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// 把 UTC 秒换成美东（纽约）日历日：key 用来分组，start 是该日期对应的 UTC 零点（图表日线时间戳）。
function easternDayOf(time: number): { key: string; start: number } {
  const parts = EASTERN_DATE.formatToParts(new Date(time * 1000));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') {
      year = part.value;
    } else if (part.type === 'month') {
      month = part.value;
    } else if (part.type === 'day') {
      day = part.value;
    }
  }
  return {
    key: `${year}-${month}-${day}`,
    start: Date.UTC(Number(year), Number(month) - 1, Number(day)) / 1000,
  };
}

/** 加密日线按 UTC 自然日分组（交易所日线以 UTC 00:00 开盘）。 */
function utcDayOf(time: number): { key: string; start: number } {
  const start = Math.floor(time / 86400) * 86400;
  return { key: String(start), start };
}

function aggregateUtcDailyBars(bars: BarRow[]): BarRow[] {
  const out: BarRow[] = [];
  for (const bar of bars) {
    const bucket = Math.floor(bar.time / 86400) * 86400;
    const last = out[out.length - 1];
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
      last.volume += bar.volume;
      last.source = bar.source;
    } else {
      out.push({ ...bar, time: bucket });
    }
  }
  return out;
}

function aggregateBars(bars: BarRow[], tf: string): BarRow[] {
  const size = TF_SECONDS[tf] ?? 60;
  if (size === 60) {
    return bars;
  }
  const out: BarRow[] = [];
  let lastDayKey = '';
  let lastDayStart = 0;
  for (const bar of bars) {
    let bucket: number;
    if (tf === '1D') {
      // 日线按美东交易日分组，避免 UTC 跨日把盘后和次日盘前分错天。
      const day = easternDayOf(bar.time);
      if (day.key !== lastDayKey) {
        lastDayKey = day.key;
        lastDayStart = day.start;
      }
      bucket = lastDayStart;
    } else {
      bucket = Math.floor(bar.time / size) * size;
    }
    const last = out[out.length - 1];
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
      last.volume += bar.volume;
      last.source = bar.source;
    } else {
      out.push({ ...bar, time: bucket });
    }
  }
  return out;
}

/** A 股 5 分钟 K 线时间：用结束时间标记，例如 09:35、09:40 … 11:30、13:05 … 15:00（北京时间）。 */
function cn5mBucket(time: number): number {
  const minute = Math.floor(time / 60);
  const beijingMinute = ((minute + 8 * 60) % 1440 + 1440) % 1440;
  let bucketMinute = Math.ceil(beijingMinute / 5) * 5;
  if (bucketMinute <= 9 * 60 + 30) {
    bucketMinute = 9 * 60 + 35;
  }
  if (bucketMinute > 11 * 60 + 30 && bucketMinute < 13 * 60 + 5) {
    bucketMinute = 13 * 60 + 5;
  }
  const dayStartMinute = minute - beijingMinute;
  return (dayStartMinute + bucketMinute - 8 * 60) * 60;
}

/** 把 A 股 1 分钟 K 线（最近 5 日 + 腾讯实时）合成为 5 分钟 K 线。 */
function aggregateCn5mFromMinutes(bars: BarRow[]): BarRow[] {
  const out: BarRow[] = [];
  for (const bar of bars) {
    const bucket = cn5mBucket(bar.time);
    // 东财 1 分钟合成后在 5 分钟图上统一标为东财 5 分钟来源。
    const source = bar.source === 'eastmoney_1m' ? 'eastmoney_5m' : bar.source;
    const last = out[out.length - 1];
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
      last.volume += bar.volume;
      last.source = source;
    } else {
      out.push({ ...bar, time: bucket, source });
    }
  }
  return out;
}

/** 把最近 1 分钟合成的 5 分钟 K 线覆盖到长期 5 分钟历史上。 */
function mergeCn5mBars(history: BarRow[], recent: BarRow[]): BarRow[] {
  if (recent.length === 0) {
    return history;
  }
  const map = new Map<number, BarRow>();
  for (const bar of history) {
    map.set(bar.time, bar);
  }
  for (const bar of recent) {
    map.set(bar.time, bar);
  }
  return [...map.values()].sort((a, b) => a.time - b.time);
}

function candlePoint(bar: BarRow): CandlestickData<UTCTimestamp> {
  return {
    time: bar.time as UTCTimestamp,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
  };
}

function volumePoint(bar: BarRow): HistogramData<UTCTimestamp> {
  return {
    time: bar.time as UTCTimestamp,
    value: bar.volume,
    color: bar.close >= bar.open ? 'rgba(38, 166, 154, 0.4)' : 'rgba(239, 83, 80, 0.4)',
  };
}

function destroyPaneChart(index: number): void {
  loadTokens[index] += 1;
  if (fitTimers[index]) {
    window.clearTimeout(fitTimers[index]);
    fitTimers[index] = 0;
  }
  paneBars[index] = [];
  const chartState = paneCharts[index];
  if (chartState) {
    chartState.indicators.dispose();
    try {
      chartState.chart.remove();
    } catch {
      // 图表已销毁时忽略。
    }
    paneCharts[index] = null;
  }
}

function createPaneChart(index: number, symbol: string): PaneChart {
  const view = paneViews[index];
  const chart = createChart(view.chartEl, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: '#0b1424' },
      textColor: '#8b9bb8',
      fontSize: 11,
      attributionLogo: false,
    },
    grid: {
      vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
      horzLines: { color: 'rgba(255, 255, 255, 0.04)' },
    },
    rightPriceScale: { borderColor: '#1c2942', minimumWidth: 62 },
    // 允许极小柱间距：A 股 5 分钟约 6 万根，默认最小柱间距会让 fitContent 和最大缩小只能看到最近约 2 个月。
    timeScale: { borderColor: '#1c2942', timeVisible: true, secondsVisible: false, rightOffset: 5, minBarSpacing: 0.001 },
    crosshair: { mode: crosshairMode() },
  });
  const candles = chart.addSeries(CandlestickSeries, {
    upColor: '#26a69a',
    downColor: '#ef5350',
    borderVisible: false,
    wickUpColor: '#26a69a',
    wickDownColor: '#ef5350',
  });
  const volume = chart.addSeries(HistogramSeries, {
    priceFormat: { type: 'volume' },
    priceScaleId: 'volume',
    lastValueVisible: false,
    priceLineVisible: false,
  });
  chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
  const chartState: PaneChart = {
    symbol,
    chart,
    candles,
    volume,
    indicators: new PaneIndicatorView(
      chart,
      (config) => buildIndicatorSources(config, customIndicators),
      handleIndicatorError,
      {
        getRawBars: () => barsCache.get(symbol) ?? [],
        getTableHost: () => paneViews[index]?.chartEl.parentElement ?? null,
      },
    ),
    status: 'loading',
    error: '',
    renderedTf: paneTimeframe(SLOTS[index]),
    lastSource: '',
    needsFit: false,
  };
  paneCharts[index] = chartState;
  chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
    syncScrollLatest(index);
    scheduleRangeCapture();
  });
  return chartState;
}

let prefsSaveTimer: number | null = null;
let rangeCaptureTimer: number | null = null;

/** 事件触发时图表可能还在重算（如 fitContent），稍后再读当前可见区域。 */
function scheduleRangeCapture(): void {
  if (rangeCaptureTimer !== null) {
    return;
  }
  rangeCaptureTimer = window.setTimeout(() => {
    rangeCaptureTimer = null;
    captureAllRanges();
  }, 60);
}

function schedulePrefsSave(): void {
  if (prefsSaveTimer !== null) {
    return;
  }
  prefsSaveTimer = window.setTimeout(() => {
    prefsSaveTimer = null;
    savePrefs();
  }, 250);
}

/** 当前视图可见区域的保存键：槽位 + 代码 + 周期。 */
function paneRangeKey(index: number): string {
  const pane = panes[index];
  const chartState = paneCharts[index];
  if (!pane || !chartState) {
    return '';
  }
  const tf = chartState.renderedTf || paneTimeframe(SLOTS[index]);
  return `${SLOTS[index]}:${pane.symbol}:${tf}`;
}

/** 记住视图当前可见的 K 线区域（相对最后一根 K 线的偏移）。 */
function recordPaneRange(index: number): void {
  const chartState = paneCharts[index];
  if (!chartState || chartState.status !== 'ready' || chartState.needsFit) {
    return;
  }
  const bars = paneBars[index];
  const n = bars.length;
  if (n === 0) {
    return;
  }
  const key = paneRangeKey(index);
  if (!key) {
    return;
  }
  const range = chartState.chart.timeScale().getVisibleLogicalRange();
  if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) {
    return;
  }
  const last = n - 1;
  // 显示全部 K 线时只记“全部”，这样以后新增或回填历史仍能看到完整区间。
  if (range.from <= 0.5 && range.to >= last + 4) {
    const prevAll = rangeByKey[key];
    if (prevAll?.all) {
      return;
    }
    rangeByKey[key] = { from: 0, to: 5, all: true };
    schedulePrefsSave();
    return;
  }
  const from = Math.max(range.from - last, -(n + 50));
  const to = Math.min(range.to - last, 200);
  if (to - from < 2) {
    return;
  }
  const prev = rangeByKey[key];
  if (prev && !prev.all && Math.abs(prev.from - from) < 0.01 && Math.abs(prev.to - to) < 0.01) {
    return;
  }
  rangeByKey[key] = { from, to };
  schedulePrefsSave();
}

function captureAllRanges(): void {
  for (let i = 0; i < SLOTS.length; i += 1) {
    recordPaneRange(i);
  }
}

/** 把保存的可见区域换算成当前图表的逻辑位置；没有保存或无效时返回 null。 */
function savedRangeFor(index: number, n: number): { from: number; to: number } | null {
  if (n === 0) {
    return null;
  }
  const key = paneRangeKey(index);
  const saved = key ? rangeByKey[key] : undefined;
  if (!saved) {
    return null;
  }
  if (saved.all) {
    return { from: 0, to: n - 1 + 5 };
  }
  const last = n - 1;
  const from = Math.max(last + saved.from, -(n + 50));
  const to = Math.min(last + saved.to, n + 199);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to - from < 2 || from > last + 50) {
    return null;
  }
  return { from, to };
}

function paneUsesDailyHistory(tf: string): boolean {
  return state !== null && tf === '1D';
}

function paneUsesCn5m(tf: string): boolean {
  return state?.activeMarket === 'cn' && tf === '5m';
}

function applyChartData(index: number, symbol: string): void {
  const chartState = paneCharts[index];
  if (!chartState || chartState.symbol !== symbol) {
    return;
  }
  const tf = paneTimeframe(SLOTS[index]);
  const cn5m = paneUsesCn5m(tf);
  const raw = paneUsesDailyHistory(tf)
    ? dailyCache.get(symbol) ?? []
    : cn5m
      ? mergeCn5mBars(fiveMinCache.get(symbol) ?? [], aggregateCn5mFromMinutes(barsCache.get(symbol) ?? []))
      : barsCache.get(symbol) ?? [];
  chartState.renderedTf = tf;
  // 重设数据和恢复区域期间不记录可见区域，避免把中间状态写进保存值。
  chartState.needsFit = true;
  const bars =
    cn5m || (tf === '1D' && state?.activeMarket === 'crypto') ? raw : aggregateBars(raw, tf);
  paneBars[index] = bars;
  if (bars.length === 0) {
    chartState.status = 'empty';
    chartState.lastSource = '';
    chartState.candles.setData([]);
    chartState.volume.setData([]);
    chartState.indicators.sync(prefs.indicators, []);
    return;
  }
  chartState.candles.setData(bars.map(candlePoint));
  chartState.volume.setData(bars.map(volumePoint));
  chartState.indicators.sync(prefs.indicators, bars);
  chartState.status = 'ready';
  chartState.error = '';
  chartState.lastSource = raw[raw.length - 1]?.source ?? '';
  scheduleFitPane(index);
}

let fitTimers = [0, 0, 0];

/** setData 之后图表要过一帧才重算坐标，稍等再恢复区域或适应内容。 */
function scheduleFitPane(index: number): void {
  const chartState = paneCharts[index];
  if (!chartState) {
    return;
  }
  chartState.needsFit = true;
  if (fitTimers[index]) {
    window.clearTimeout(fitTimers[index]);
  }
  fitTimers[index] = window.setTimeout(() => {
    fitTimers[index] = 0;
    fitPaneChart(index);
  }, 50);
}

function fitPaneChart(index: number, attempt = 0): void {
  const chartState = paneCharts[index];
  const view = paneViews[index];
  if (!chartState || chartState.status !== 'ready' || view.el.hidden) {
    return;
  }
  const n = paneBars[index].length;
  chartState.needsFit = true;
  const ts = chartState.chart.timeScale();
  const saved = savedRangeFor(index, n);
  // 没有保存的区域时显示全部 K 线（与 fitContent 的结果一致：从第 0 根到最后一根加右侧偏移）。
  const target = saved ?? (n > 0 ? { from: 0, to: n - 1 + 5 } : null);
  if (target) {
    try {
      ts.setVisibleLogicalRange(target);
    } catch {
      // 图表尺寸异常时退回 fitContent。
      chartState.chart.timeScale().fitContent();
    }
  } else {
    chartState.chart.timeScale().fitContent();
  }
  if (fitTimers[index]) {
    window.clearTimeout(fitTimers[index]);
  }
  fitTimers[index] = window.setTimeout(() => {
    fitTimers[index] = 0;
    const current = paneCharts[index];
    if (!current || current.status !== 'ready') {
      return;
    }
    const range = current.chart.timeScale().getVisibleLogicalRange();
    const off =
      target !== null &&
      range !== null &&
      (Math.abs(range.from - target.from) > 2 || Math.abs(range.to - target.to) > 2);
    if (off && attempt < 8) {
      fitPaneChart(index, attempt + 1);
      return;
    }
    current.needsFit = false;
    syncScrollLatest(index);
    recordPaneRange(index);
  }, 120);
}

/** 最新一根 K 线不在可见范围内时，显示右下角的“回到最新”箭头。 */
function syncScrollLatest(index: number): void {
  const view = paneViews[index];
  if (!view) {
    return;
  }
  const chartState = paneCharts[index];
  const n = paneBars[index]?.length ?? 0;
  let show = false;
  if (chartState && chartState.status === 'ready' && !chartState.needsFit && !view.el.hidden && n > 0) {
    const range = chartState.chart.timeScale().getVisibleLogicalRange();
    if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
      show = range.to < n - 1 - 0.5;
    }
  }
  view.scrollBtn.hidden = !show;
}

/** 回到最新一根 K 线：保持当前显示的 K 线根数，把最后一根放到右侧留白之前。 */
function scrollPaneToLatest(index: number): void {
  const chartState = paneCharts[index];
  const n = paneBars[index]?.length ?? 0;
  if (!chartState || chartState.status !== 'ready' || n === 0) {
    return;
  }
  const ts = chartState.chart.timeScale();
  const range = ts.getVisibleLogicalRange();
  const span = range && range.to - range.from >= 2 ? range.to - range.from : Math.min(n, 120);
  const to = n - 1 + 5;
  const from = Math.max(to - span, -(n + 50));
  try {
    ts.setVisibleLogicalRange({ from, to });
  } catch {
    ts.scrollToRealTime();
  }
  // 可见区域变化的订阅会刷新按钮并记录新区域，这里不用再调用。
}

/** 同时读取主周期和 1 分钟历史：5 分钟两者都必须成功；美股 / 加密日线的 1 分钟历史可缺省。 */
function requestPaneWithMinute(
  index: number,
  symbol: string,
  token: number,
  primaryTf: string,
  primaryCache: Map<string, BarRow[]>,
  requireMinute: boolean,
): void {
  Promise.all([window.kchart.getBars(symbol, primaryTf), window.kchart.getBars(symbol, '1m')])
    .then(([primaryResult, oneResult]) => {
      if (loadTokens[index] !== token) {
        return;
      }
      const current = paneCharts[index];
      if (!current || current.symbol !== symbol) {
        return;
      }
      if (!primaryResult.ok || (requireMinute && !oneResult.ok)) {
        if (current.status !== 'ready') {
          current.status = 'error';
          current.error = !primaryResult.ok ? primaryResult.error : !oneResult.ok ? oneResult.error : '';
          renderPanes();
        }
        return;
      }
      primaryCache.set(symbol, primaryResult.bars);
      if (oneResult.ok) {
        barsCache.set(symbol, oneResult.bars);
      }
      applyChartData(index, symbol);
      renderPanes();
    })
    .catch((error: unknown) => {
      if (loadTokens[index] !== token) {
        return;
      }
      const current = paneCharts[index];
      if (!current || current.symbol !== symbol) {
        return;
      }
      current.status = 'error';
      current.error = error instanceof Error ? error.message : String(error);
      renderPanes();
    });
}

function requestPaneBars(index: number, symbol: string, showLoading: boolean): void {
  const chartState = paneCharts[index];
  if (!chartState || chartState.symbol !== symbol) {
    return;
  }
  loadTokens[index] += 1;
  const token = loadTokens[index];
  if (showLoading) {
    chartState.status = 'loading';
    chartState.error = '';
  }
  const viewTf = paneTimeframe(SLOTS[index]);
  if (paneUsesDailyHistory(viewTf) && (state?.activeMarket === 'us' || state?.activeMarket === 'crypto')) {
    // 美股 / 加密日线：同时取 1 分钟历史，实时 1 分钟数据更新时用它同步最新一根日线。
    requestPaneWithMinute(index, symbol, token, '1D', dailyCache, false);
    return;
  }
  if (paneUsesCn5m(viewTf)) {
    // A 股 5 分钟：长期历史取 5m（Baostock + 东财），同时取 1m 用于腾讯实时和最近 5 日合成。
    requestPaneWithMinute(index, symbol, token, '5m', fiveMinCache, true);
    return;
  }
  const fetchTf = paneUsesDailyHistory(viewTf) ? '1D' : '1m';
  window.kchart
    .getBars(symbol, fetchTf)
    .then((result) => {
      if (loadTokens[index] !== token) {
        return;
      }
      const current = paneCharts[index];
      if (!current || current.symbol !== symbol) {
        return;
      }
      if (!result.ok) {
        if (current.status !== 'ready') {
          current.status = 'error';
          current.error = result.error;
          renderPanes();
        }
        return;
      }
      if (fetchTf === '1D') {
        dailyCache.set(symbol, result.bars);
      } else {
        barsCache.set(symbol, result.bars);
      }
      applyChartData(index, symbol);
      renderPanes();
    })
    .catch((error: unknown) => {
      if (loadTokens[index] !== token) {
        return;
      }
      const current = paneCharts[index];
      if (!current || current.symbol !== symbol) {
        return;
      }
      current.status = 'error';
      current.error = error instanceof Error ? error.message : String(error);
      renderPanes();
    });
}

function emptyHint(provider: ProviderStatus): string {
  if (
    provider.state === 'unconfigured' ||
    provider.state === 'error' ||
    provider.state === 'reconnecting' ||
    provider.state === 'connecting'
  ) {
    return provider.hint ? `${provider.text} · 处理办法见上方提示` : provider.text;
  }
  if (provider.hint) {
    return '处理办法见上方提示';
  }
  return '回填完成后会显示在这里；休市时没有实时 K 线';
}

interface SourceBadge {
  cls: string;
  text: string;
  title: string;
}

function sourceBadge(source: string): SourceBadge {
  switch (source) {
    case 'alpaca_iex':
      return {
        cls: 'is-live',
        text: 'Alpaca · IEX 实时',
        title: '来源：Alpaca Basic / IEX 单所的实时 1 分钟 K 线',
      };
    case 'alpaca_sip':
      return {
        cls: 'is-delayed',
        text: 'Alpaca · SIP（15 分钟延迟）',
        title: '来源：Alpaca Basic / 全市场 SIP 历史 K 线（免费层延迟 15 分钟可取）',
      };
    case 'tiingo_24x5':
      return {
        cls: 'is-tiingo',
        text: 'Tiingo · 24x5 衍生',
        title: '来源：Tiingo Starter / 24x5 多场所衍生 1 分钟 K 线（参考价，不是合并 NBBO，不能当成交价依据）',
      };
    case 'tiingo_iex':
      return {
        cls: 'is-tiingo',
        text: 'Tiingo · IEX',
        title: '来源：Tiingo Starter / IEX 单所 1 分钟历史 K 线',
      };
    case 'massive_sip':
      return {
        cls: 'is-massive',
        text: 'Massive · 全市场收盘',
        title: '来源：Massive Basic / 全市场 SIP 1 分钟 K 线（美东 20:15 后的收盘回补数据）',
      };
    case 'binance_ws':
      return {
        cls: 'is-live',
        text: 'Binance · 现货实时',
        title: '来源：Binance 公开 WebSocket / 现货 1 分钟 K 线',
      };
    case 'binance_rest':
      return {
        cls: 'is-massive',
        text: 'Binance · 历史',
        title: '来源：Binance 公开 REST / 现货 1 分钟历史 K 线',
      };
    case 'bybit_ws':
      return {
        cls: 'is-tiingo',
        text: 'Bybit · 备份实时',
        title: '来源：Bybit 公开 WebSocket（Binance 断线时的备份源）/ 现货 1 分钟 K 线',
      };
    case 'bybit_rest':
      return {
        cls: 'is-delayed',
        text: 'Bybit · 备份历史',
        title: '来源：Bybit 公开 REST（Binance 历史获取失败时的备份源）/ 现货 1 分钟 K 线',
      };
    case 'tencent_snapshot':
      return {
        cls: 'is-live',
        text: '腾讯 · 快照轮询',
        title: '来源：腾讯 qt.gtimg.cn 快照（每 3 秒轮询），本地合成为 1 分钟 K 线',
      };
    case 'sina_snapshot':
      return {
        cls: 'is-tiingo',
        text: '新浪 · 快照备份',
        title: '来源：新浪 hq.sinajs.cn 快照（腾讯不可用时的备份源），本地合成为 1 分钟 K 线',
      };
    case 'eastmoney_1m':
      return {
        cls: 'is-delayed',
        text: '东财 · 1 分钟历史',
        title: '来源：东方财富 push2his 多日分时 / 最近 5 个交易日 1 分钟历史 K 线（非官方接口，仅个人研究）',
      };
    case 'eastmoney_1d':
      return {
        cls: 'is-delayed',
        text: '东财 · 日线历史',
        title: '来源：东方财富 push2his 日线（等比前复权，非官方接口，仅个人研究）',
      };
    case 'eastmoney_5m':
      return {
        cls: 'is-delayed',
        text: '东财 · 5 分钟历史',
        title: '来源：东方财富 push2his 5 分钟 K 线（最近一段，前复权，非官方接口，仅个人研究）',
      };
    case 'baostock_5m':
      return {
        cls: 'is-delayed',
        text: 'Baostock · 5 分钟历史',
        title: '来源：Baostock 5 分钟 K 线（前复权，约 5 年；个人研究使用）',
      };
    default:
      return { cls: 'is-delayed', text: source, title: `来源：${source}` };
  }
}

function renderProviderBanner(market: string, provider: ProviderStatus): void {
  const failing =
    provider.state === 'error' ||
    provider.state === 'reconnecting' ||
    provider.state === 'connecting';
  const show =
    market === 'us'
      ? provider.state === 'unconfigured' || failing || provider.hint !== ''
      : (market === 'crypto' || market === 'cn') && (failing || provider.hint !== '');
  if (!show) {
    providerBanner.hidden = true;
    return;
  }
  const tone = provider.state === 'error' || provider.state === 'unconfigured' ? 'error' : 'warn';
  providerBanner.hidden = false;
  providerBanner.dataset.tone = tone;
  providerBannerTitle.textContent = provider.text;
  providerBannerHint.textContent = provider.hint;
  providerBannerHint.hidden = !provider.hint;
  providerBannerRetry.disabled = busy;
  const retryLabel = market === 'us' ? '重新读取 Key 并重连' : '重新连接';
  providerBannerRetry.textContent = busy ? '重连中…' : retryLabel;
}

function renderPanes(): void {
  const def = layoutDef();
  chartGrid.dataset.layout = def.id;
  const provider: ProviderStatus = state?.provider ?? {
    state: 'idle',
    text: '',
    hint: '',
    liveSymbols: [],
    maxLive: 30,
  };

  for (let i = 0; i < paneViews.length; i += 1) {
    const view = paneViews[i];
    const visible = i < def.count;
    const wasHidden = view.el.hidden;
    view.el.hidden = !visible;
    view.el.dataset.active = String(i === activeSlot);
    const pane = panes[i] ?? null;
    const viewTf = paneTimeframe(view.slot);

    if (!pane) {
      destroyPaneChart(i);
    } else if (paneCharts[i]?.symbol !== pane.symbol) {
      destroyPaneChart(i);
      createPaneChart(i, pane.symbol);
      requestPaneBars(i, pane.symbol, true);
    } else {
      const chartState = paneCharts[i];
      if (chartState && chartState.status === 'ready' && chartState.renderedTf !== viewTf) {
        const needsDaily = paneUsesDailyHistory(viewTf) && !dailyCache.has(pane.symbol);
        const needs5m = paneUsesCn5m(viewTf) && (!fiveMinCache.has(pane.symbol) || !barsCache.has(pane.symbol));
        if (needsDaily || needs5m) {
          requestPaneBars(i, pane.symbol, true);
        } else {
          applyChartData(i, pane.symbol);
        }
      }
    }

    const chartState = paneCharts[i];

    if (document.activeElement !== view.codeInput) {
      view.codeInput.value = pane ? pane.symbol : '';
    }
    view.codeInput.style.width = `${Math.max(pane ? pane.symbol.length : 0, view.codeInput.value.length, 8) + 2}ch`;
    view.codeInput.title = pane
      ? `${pane.name ? `${pane.name} · ` : ''}输入代码后按回车，切换到其他标的`
      : '输入代码后按回车，在这个视图里显示';
    view.nameEl.textContent = pane?.name ?? '';
    view.nameEl.hidden = !pane?.name;
    view.tfEl.textContent = timeframeLabel(viewTf);
    view.tfEl.title = `切换视图 ${i + 1} 的周期（当前：${timeframeLongLabel(viewTf)}）`;
    view.tfEl.setAttribute('aria-label', `视图 ${i + 1} 周期：${timeframeLongLabel(viewTf)}，点击切换`);
    if (tfMenuOpen === i && (!visible || !pane)) {
      closeTfMenu();
    }
    if (indMenuOpen === i && (!visible || !pane)) {
      closeIndMenu();
    }
    for (const option of view.tfMenu.querySelectorAll<HTMLButtonElement>('.pane-tf-option')) {
      const selected = option.dataset.timeframe === viewTf;
      option.classList.toggle('is-active', selected);
      option.setAttribute('aria-selected', String(selected));
    }
    view.clearBtn.hidden = !pane;
    view.clearBtn.setAttribute('aria-label', `从视图 ${i + 1} 移除 ${pane?.symbol ?? ''}`);
    view.el.setAttribute('aria-label', `视图 ${i + 1}${pane ? `：${pane.symbol}` : ''}`);

    const source = chartState?.status === 'ready' ? chartState.lastSource : '';
    const overLimit =
      pane !== null &&
      state?.activeMarket === 'us' &&
      provider.liveSymbols.length > 0 &&
      !provider.liveSymbols.includes(pane.symbol);
    if (pane && overLimit) {
      view.badgeEl.hidden = false;
      view.badgeEl.className = 'source-badge is-warn';
      view.badgeEl.textContent = '超出实时上限 · 仅历史';
      view.badgeEl.title = `「${pane.symbol}」不在前 ${provider.maxLive} 个实时代码里，只回填历史 K 线，不接收实时行情。删除部分自选代码后，后面的代码会自动开始实时。`;
    } else if (source) {
      const badge = sourceBadge(source);
      view.badgeEl.hidden = false;
      view.badgeEl.className = `source-badge ${badge.cls}`;
      view.badgeEl.textContent = badge.text;
      view.badgeEl.title = badge.title;
    } else {
      view.badgeEl.hidden = true;
      view.badgeEl.textContent = '';
      view.badgeEl.title = '';
    }

    const showChart = chartState !== null && chartState.status === 'ready';
    view.chartEl.hidden = chartState === null;
    view.coverEl.hidden = showChart || !visible;
    view.watermarkEl.hidden = showChart;
    view.overlayEl.hidden = showChart;
    view.watermarkEl.className = pane ? 'pane-watermark' : 'pane-watermark is-empty';
    view.watermarkEl.textContent = pane ? pane.symbol : 'KChart';
    syncScrollLatest(i);
    if (showChart && chartState) {
      if (wasHidden && visible) {
        chartState.needsFit = true;
      }
      if (chartState.needsFit) {
        const target = chartState;
        window.setTimeout(() => {
          if (paneCharts[i] === target) {
            fitPaneChart(i);
          }
        }, 80);
      }
    }

    if (!pane) {
      view.overlayTitle.textContent = '选择一个代码';
      view.overlaySub.textContent = '在视图顶部输入代码后按回车，或在右侧自选列表点击代码';
    } else if (chartState === null || chartState.status === 'loading') {
      view.overlayTitle.textContent = '加载中…';
      view.overlaySub.textContent = `${pane.symbol} · ${timeframeLongLabel(viewTf)} · 正在回填历史`;
    } else if (chartState.status === 'error') {
      view.overlayTitle.textContent = '加载 K 线失败';
      view.overlaySub.textContent = chartState.error;
    } else if (chartState.status === 'empty') {
      view.overlayTitle.textContent = `还没有 ${timeframeLongLabel(viewTf)} K 线`;
      view.overlaySub.textContent = emptyHint(provider);
    }
  }
}

function handleLiveBar(payload: BarEvent): void {
  const { symbol, bar } = payload;
  const cached = barsCache.get(symbol);
  if (!cached) {
    return;
  }
  const last = cached[cached.length - 1];
  if (!last || bar.time > last.time) {
    cached.push(bar);
  } else if (bar.time === last.time) {
    cached[cached.length - 1] = bar;
  } else {
    const index = cached.findIndex((item) => item.time === bar.time);
    if (index < 0) {
      return;
    }
    cached[index] = bar;
  }

  let touched = false;
  for (let i = 0; i < SLOTS.length; i += 1) {
    const pane = panes[i];
    const chartState = paneCharts[i];
    if (!pane || pane.symbol !== symbol || !chartState || chartState.status !== 'ready') {
      continue;
    }
    const liveTf = paneTimeframe(SLOTS[i]);
    // 美股 / 加密日线：用实时 1 分钟数据重算当日日线并更新最后一根；A 股日线仍只用东财日线历史。
    if (paneUsesDailyHistory(liveTf)) {
      const market = state?.activeMarket;
      if (market !== 'us' && market !== 'crypto') {
        continue;
      }
      const dayOf = market === 'crypto' ? utcDayOf : easternDayOf;
      const liveDay = dayOf(bar.time);
      const liveDaily =
        market === 'crypto'
          ? aggregateUtcDailyBars(cached).find((item) => item.time === liveDay.start)
          : aggregateBars(cached, '1D').find((item) => item.time === liveDay.start);
      if (!liveDaily) {
        continue;
      }
      const stored = dailyCache.get(symbol);
      if (stored) {
        const storedIndex = stored.findIndex((item) => dayOf(item.time).key === liveDay.key);
        // 美股历史日线时间戳在盘中（约 05:00 UTC），不能用 UTC 零点覆盖，否则会被美东分组算到前一天。
        const storedBar =
          market === 'crypto' ? liveDaily : { ...liveDaily, time: liveDay.start + 12 * 3600 };
        if (storedIndex >= 0) {
          stored[storedIndex] = { ...stored[storedIndex], ...storedBar, time: stored[storedIndex].time };
        } else {
          stored.push(storedBar);
        }
        stored.sort((a, b) => a.time - b.time);
        dailyCache.set(symbol, stored);
      }
      const paneList = paneBars[i];
      const paneLast = paneList[paneList.length - 1];
      if (!paneLast) {
        continue;
      }
      if (liveDaily.time === paneLast.time) {
        paneList[paneList.length - 1] = liveDaily;
      } else if (liveDaily.time > paneLast.time) {
        paneList.push(liveDaily);
      } else {
        const paneIndex = paneList.findIndex((item) => item.time === liveDaily.time);
        if (paneIndex < 0) {
          continue;
        }
        paneList[paneIndex] = liveDaily;
      }
      chartState.candles.update(candlePoint(liveDaily));
      chartState.volume.update(volumePoint(liveDaily));
      chartState.indicators.sync(prefs.indicators, paneList);
      chartState.lastSource = liveDaily.source;
      touched = true;
      continue;
    }
    const bars = paneUsesCn5m(liveTf) ? aggregateCn5mFromMinutes(cached) : aggregateBars(cached, liveTf);
    const lastBar = bars[bars.length - 1];
    if (!lastBar) {
      continue;
    }
    // 只改最后一根，和 chart.update 保持一致；不能整段替换，否则会和图表已有的数据错位。
    const paneList = paneBars[i];
    const paneLast = paneList[paneList.length - 1];
    if (!paneLast) {
      continue;
    }
    if (lastBar.time === paneLast.time) {
      paneList[paneList.length - 1] = lastBar;
    } else if (lastBar.time > paneLast.time) {
      paneList.push(lastBar);
    } else {
      continue;
    }
    chartState.candles.update(candlePoint(lastBar));
    chartState.volume.update(volumePoint(lastBar));
    chartState.indicators.sync(prefs.indicators, paneList);
    chartState.lastSource = bar.source;
    touched = true;
  }
  if (touched) {
    renderPanes();
  }
}

function handleBarsRefreshed(payload: BarsRefreshedEvent): void {
  const { symbol } = payload;
  for (let i = 0; i < SLOTS.length; i += 1) {
    const pane = panes[i];
    const chartState = paneCharts[i];
    if (!pane || pane.symbol !== symbol || !chartState) {
      continue;
    }
    requestPaneBars(i, symbol, chartState.status !== 'ready');
  }
}

/* ---------- 渲染 ---------- */

function renderSidebar(currentState: StoreState): void {
  const activeLabel = activeMarketLabel();

  sidebar.hidden = !prefs.sidebarOpen;
  sidebarToggle.setAttribute('aria-pressed', String(prefs.sidebarOpen));

  watchlistTitle.textContent = `${activeLabel}自选`;
  symbolCountEl.textContent = String(currentState.symbols.length);
  dbPathEl.textContent = currentState.dbPath;
  dbPathEl.title = currentState.dbPath;
  statusMarketEl.textContent = activeLabel;
  symbolInput.placeholder = SYMBOL_PLACEHOLDER[currentState.activeMarket] ?? '代码';

  const assigned = new Set(
    panes.filter((pane): pane is PaneSymbol => pane !== null).map((pane) => pane.symbol),
  );

  watchlistList.replaceChildren(
    ...currentState.symbols.map((row) => {
      const li = document.createElement('li');
      li.className = 'wl-row';
      li.dataset.symbol = row.symbol;

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'wl-main';
      main.title = `放入视图 ${activeSlot + 1}`;
      const code = document.createElement('span');
      code.className = 'wl-code';
      code.textContent = row.symbol;
      const name = document.createElement('span');
      name.className = 'wl-name';
      name.textContent = row.name || '';
      main.append(code, name);
      if (assigned.has(row.symbol)) {
        const dot = document.createElement('span');
        dot.className = 'wl-dot';
        dot.title = '已在视图中';
        main.append(dot);
      }
      main.addEventListener('click', () => {
        panes[activeSlot] = { symbol: row.symbol, name: row.name };
        persistPanes();
        render();
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn icon-btn-xs wl-del';
      del.innerHTML = UI_ICONS.trash;
      del.title = `删除 ${row.symbol}`;
      del.setAttribute('aria-label', `删除 ${row.symbol}`);
      del.disabled = busy;
      del.addEventListener('click', () => {
        void run(() => window.kchart.removeSymbol(row.symbol)).then((ok) => {
          if (!ok) {
            return;
          }
          let changed = false;
          panes = panes.map((pane) => {
            if (pane && pane.symbol === row.symbol) {
              changed = true;
              return null;
            }
            return pane;
          });
          if (changed) {
            persistPanes();
            render();
          }
        });
      });

      li.append(main, del);
      return li;
    }),
  );

  emptyState.hidden = currentState.symbols.length > 0;
  emptyText.textContent = `${activeLabel}的数据库还是空的`;

  addBtn.disabled = busy;
  symbolInput.disabled = busy;
  nameInput.disabled = busy;
  document.body.classList.toggle('busy', busy);
}

function render(): void {
  if (!state) {
    return;
  }
  const currentState = state;
  document.body.dataset.market = currentState.activeMarket;

  marketSwitchEl.replaceChildren(
    ...currentState.markets.map((market) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'market-btn';
      button.dataset.market = market.id;
      button.textContent = market.label;
      button.setAttribute('aria-pressed', String(market.id === currentState.activeMarket));
      button.disabled = busy;
      button.addEventListener('click', () => {
        if (market.id === currentState.activeMarket) {
          return;
        }
        captureAllRanges();
        barsCache.clear();
        dailyCache.clear();
        fiveMinCache.clear();
        drawingCtl?.cancelTransient();
        void run(() => window.kchart.switchMarket(market.id));
      });
      return button;
    }),
  );

  const provider = currentState.provider;
  if (
    currentState.activeMarket === 'us' ||
    currentState.activeMarket === 'crypto' ||
    currentState.activeMarket === 'cn'
  ) {
    const idleText =
      currentState.activeMarket === 'us'
        ? 'Alpaca 待连接'
        : currentState.activeMarket === 'crypto'
          ? '加密行情待连接'
          : 'A 股行情待连接';
    providerStatusEl.textContent = `个人自用 · ${provider.text || idleText}`;
    providerStatusEl.dataset.state = provider.state;
    providerStatusEl.title = provider.hint ? `${provider.text}。${provider.hint}` : provider.text;
  } else {
    providerStatusEl.textContent = '个人自用 · 行情数据未接入';
    providerStatusEl.dataset.state = 'idle';
    providerStatusEl.title = '';
  }
  renderProviderBanner(currentState.activeMarket, provider);

  renderPanes();
  renderSidebar(currentState);
  syncLayoutUi();
  syncRailUi();
  syncIndicatorUi();
  syncVisibleSymbols();
}

let lastVisibleKey = '';

/** 把当前图表里可见的代码和周期告诉主进程：只订阅这些代码，只在 5 分钟图可见时回填 5 分钟历史。 */
function syncVisibleSymbols(): void {
  const market = state?.activeMarket ?? '';
  const visiblePanes: Array<{ symbol: string; timeframe: string }> = [];
  if (market === 'crypto' || market === 'cn') {
    const count = layoutDef().count;
    for (let i = 0; i < count; i += 1) {
      const symbol = panes[i]?.symbol;
      if (!symbol) {
        continue;
      }
      const timeframe = market === 'cn' ? paneTimeframe(SLOTS[i]) : '';
      if (!visiblePanes.some((pane) => pane.symbol === symbol && pane.timeframe === timeframe)) {
        visiblePanes.push({ symbol, timeframe });
      }
    }
  }
  const key = `${market}|${visiblePanes.map((pane) => `${pane.symbol}:${pane.timeframe}`).join(',')}`;
  if (key === lastVisibleKey) {
    return;
  }
  lastVisibleKey = key;
  void window.kchart.setVisiblePanes(visiblePanes);
}

function selectPane(index: number): void {
  if (activeSlot === index) {
    return;
  }
  activeSlot = index;
  render();
}

/** 提交视图里的代码输入框：已在自选里就直接显示；不在自选里就先加入自选再显示。 */
function commitPaneSymbol(index: number): void {
  const view = paneViews[index];
  if (!view || busy) {
    return;
  }
  const current = panes[index]?.symbol ?? '';
  const symbol = view.codeInput.value.trim().toUpperCase();
  if (symbol === current) {
    view.codeInput.value = current;
    return;
  }
  if (!SAVED_SYMBOL_PATTERN.test(symbol)) {
    if (symbol) {
      showError('代码格式不对：只允许字母、数字、点、短横线、^、=，长度 1–20 位，例如 AAPL、600519、BTCUSDT。');
    }
    view.codeInput.value = current;
    return;
  }
  clearError();
  const known = state?.symbols.find((row) => row.symbol === symbol);
  if (known) {
    panes[index] = { symbol: known.symbol, name: known.name };
    persistPanes();
    render();
    return;
  }
  // 不在自选里：先加入自选（会触发历史回填与实时订阅），成功后再放进这个视图。
  const before = panes[index];
  void run(() => window.kchart.addSymbol(symbol, defaultSymbolName(symbol))).then((ok) => {
    if (!ok) {
      renderPanes();
      return;
    }
    if (panes[index] === before) {
      const added = state?.symbols.find((row) => row.symbol === symbol);
      panes[index] = { symbol, name: added?.name ?? defaultSymbolName(symbol) };
      persistPanes();
      render();
    }
  });
}

function setLayout(id: LayoutId): void {
  const def = LAYOUTS.find((item) => item.id === id);
  if (!def) {
    return;
  }
  prefs.layout = id;
  activeSlot = Math.min(activeSlot, def.count - 1);
  savePrefs();
  render();
}

/* ---------- 与主进程交互 ---------- */

async function run(action: () => Promise<KChartResult>): Promise<boolean> {
  if (busy) {
    return false;
  }
  busy = true;
  render();
  let ok = false;
  try {
    const result = await action();
    if (result.ok) {
      clearError();
      state = result.state;
      if (!prefs.panesMarket) {
        prefs.panesMarket = state.activeMarket;
        if (!prefs.workspaces[state.activeMarket]) {
          prefs.workspaces[state.activeMarket] = {
            panes: panes.map((pane) => (pane ? { ...pane } : null)),
            timeframes: { ...prefs.timeframes },
            ranges: { ...rangeByKey },
            activeSlot,
          };
        }
        savePrefs();
      } else if (prefs.panesMarket !== state.activeMarket) {
        enterWorkspace(state.activeMarket);
      }
      syncPanesWithState();
      ok = true;
    } else {
      showError(result.error);
    }
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
  }
  busy = false;
  render();
  return ok;
}

// 常见 A 股指数代码的固定中文名称。
const CN_INDEX_NAMES: Record<string, string> = {
  SH000001: '上证指数',
  SH000016: '上证50',
  SH000300: '沪深300',
  SH000688: '科创50',
  SH000905: '中证500',
  '399001': '深证成指',
  SZ399001: '深证成指',
  '399006': '创业板指',
  SZ399006: '创业板指',
};

/** A 股指数代码的默认名称；其他代码返回空字符串。 */
function defaultSymbolName(symbol: string): string {
  if (state?.activeMarket !== 'cn') {
    return '';
  }
  return CN_INDEX_NAMES[symbol.trim().toUpperCase()] ?? '';
}

// 代码输入框变化时，名称框为空（或还是上次自动填的名称）就自动填上指数名称。
let lastAutoName = '';
function syncIndexName(): void {
  if (nameInput.value.trim() !== '' && nameInput.value !== lastAutoName) {
    return;
  }
  const auto = defaultSymbolName(symbolInput.value);
  nameInput.value = auto;
  lastAutoName = auto;
}

symbolInput.addEventListener('input', syncIndexName);

addForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const symbol = symbolInput.value.trim();
  if (!symbol) {
    showError('请先输入代码。');
    symbolInput.focus();
    return;
  }
  const name = nameInput.value.trim() || defaultSymbolName(symbol);
  void run(() => window.kchart.addSymbol(symbol, name)).then((ok) => {
    if (ok) {
      symbolInput.value = '';
      nameInput.value = '';
      lastAutoName = '';
      symbolInput.focus();
    }
  });
});

providerBannerRetry.addEventListener('click', () => {
  void run(() => window.kchart.reconnectProvider());
});

layoutBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  closeTfMenu();
  closeIndMenu();
  togglePopover(!popoverOpen);
});

document.addEventListener('click', (event) => {
  closeTfMenu();
  closeIndMenu();
  if (!popoverOpen) {
    return;
  }
  const target = event.target as Node | null;
  if (target && (layoutPopover.contains(target) || layoutBtn.contains(target))) {
    return;
  }
  togglePopover(false);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') {
    return;
  }
  if (popoverOpen) {
    togglePopover(false);
  }
  closeTfMenu();
  closeIndMenu();
});

sidebarToggle.addEventListener('click', () => {
  prefs.sidebarOpen = !prefs.sidebarOpen;
  savePrefs();
  render();
});

sidebarClose.addEventListener('click', () => {
  prefs.sidebarOpen = false;
  savePrefs();
  render();
});

buildRail();
buildLayoutPopover();
buildPanes();
renderCustomIndicatorRows();
drawingCtl = new DrawingController({
  hosts: [0, 1, 2].map((index) => ({
    getChart: () => paneCharts[index]?.chart ?? null,
    getSeries: () => paneCharts[index]?.candles ?? null,
    getBars: () => paneBars[index],
    getContainer: () => paneViews[index]?.chartEl.parentElement ?? null,
    getKey: () => {
      const pane = panes[index];
      const market = state?.activeMarket;
      return pane && market ? `${market}:${pane.symbol}` : '';
    },
  })),
  getActivePane: () => activeSlot,
  getTool: () => activeTool,
  isMagnet: () => magnetOn,
  getDrawings: (key) => prefs.drawings[key] ?? [],
  saveDrawings: (key, list) => {
    prefs.drawings[key] = list;
    savePrefs();
  },
  onToolFinished: () => {
    activeTool = 'cursor';
    syncRailUi();
  },
});
sidebarToggle.innerHTML = UI_ICONS.sidebar;
sidebarClose.innerHTML = UI_ICONS.close;

// 关闭应用或窗口隐藏前，把各视图的可见区域和视图内容同步写入本地。
function flushPrefs(): void {
  if (prefsSaveTimer !== null) {
    window.clearTimeout(prefsSaveTimer);
    prefsSaveTimer = null;
  }
  if (rangeCaptureTimer !== null) {
    window.clearTimeout(rangeCaptureTimer);
    rangeCaptureTimer = null;
  }
  captureAllRanges();
  savePrefs();
}
window.addEventListener('beforeunload', flushPrefs);
window.addEventListener('pagehide', flushPrefs);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushPrefs();
  }
});

window.kchart.onBar(handleLiveBar);
window.kchart.onBarsRefreshed(handleBarsRefreshed);
window.kchart.onProviderStatus((status) => {
  if (state) {
    state.provider = status;
    render();
  }
});

// 主进程查到自选代码的名称后更新自选列表和视图标题。
window.kchart.onSymbolNames((names) => {
  if (!state) {
    return;
  }
  let changed = false;
  let panesChanged = false;
  const symbols = state.symbols.map((row) => {
    const found = names[row.symbol];
    if (found && !row.name) {
      changed = true;
      return { ...row, name: found };
    }
    return row;
  });
  panes = panes.map((pane) => {
    if (!pane) {
      return pane;
    }
    const found = names[pane.symbol];
    if (found && !pane.name) {
      panesChanged = true;
      return { ...pane, name: found };
    }
    return pane;
  });
  if (changed) {
    state = { ...state, symbols };
  }
  if (panesChanged) {
    persistPanes();
  }
  if (changed || panesChanged) {
    render();
  }
});

void run(() => window.kchart.getState());
