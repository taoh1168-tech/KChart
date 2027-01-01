import type { IChartApi, ISeriesApi, Logical, UTCTimestamp } from 'lightweight-charts';
import { UI_ICONS } from './icons';

export type ActiveTool =
  | 'cursor'
  | 'trend'
  | 'hline'
  | 'rect'
  | 'text'
  | 'ruler'
  | 'path'
  | 'fibext'
  | 'channel'
  | 'midbox'
  | 'vwap';

export interface DrawingPoint {
  time: number;
  price: number;
}

export type DashStyle = 'solid' | 'dashed' | 'dotted';

export interface TrendDrawing {
  id: string;
  type: 'trend';
  a: DrawingPoint;
  b: DrawingPoint;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface HLineDrawing {
  id: string;
  type: 'hline';
  price: number;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface RectDrawing {
  id: string;
  type: 'rect';
  a: DrawingPoint;
  b: DrawingPoint;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface TextDrawing {
  id: string;
  type: 'text';
  a: DrawingPoint;
  text: string;
  color?: string;
  locked?: boolean;
}

export interface PathDrawing {
  id: string;
  type: 'path';
  points: DrawingPoint[];
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface FibExtDrawing {
  id: string;
  type: 'fibext';
  a: DrawingPoint;
  b: DrawingPoint;
  c: DrawingPoint;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface ChannelDrawing {
  id: string;
  type: 'channel';
  a: DrawingPoint;
  b: DrawingPoint;
  c: DrawingPoint;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface MidBoxDrawing {
  id: string;
  type: 'midbox';
  a: DrawingPoint;
  b: DrawingPoint;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export interface VwapDrawing {
  id: string;
  type: 'vwap';
  a: DrawingPoint;
  color?: string;
  dash?: DashStyle;
  width?: number;
  locked?: boolean;
}

export type Drawing =
  | TrendDrawing
  | HLineDrawing
  | RectDrawing
  | TextDrawing
  | PathDrawing
  | FibExtDrawing
  | ChannelDrawing
  | MidBoxDrawing
  | VwapDrawing;

/** 趋势斐波那契扩展的默认级别。 */
const FIB_LEVELS = [0, 0.382, 0.618, 1, 1.272, 1.618, 2.618];
const MAX_PATH_POINTS = 200;

/** 暗色图表上可读的调色板。 */
export const DRAW_COLORS = [
  '#4c8dff',
  '#f6c453',
  '#26a69a',
  '#ef5350',
  '#c4a8ff',
  '#63d6e8',
  '#ff9f43',
  '#e7edf8',
];

const DEFAULT_COLOR: Record<Drawing['type'], string> = {
  trend: '#4c8dff',
  hline: '#f6c453',
  rect: '#4c8dff',
  text: '#e7edf8',
  path: '#4c8dff',
  fibext: '#4c8dff',
  channel: '#26a69a',
  midbox: '#4c8dff',
  vwap: '#f6c453',
};

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function colorOf(drawing: Drawing): string {
  return isHexColor(drawing.color) ? drawing.color : DEFAULT_COLOR[drawing.type];
}

const DASH_STYLES: Array<{ id: DashStyle; label: string }> = [
  { id: 'solid', label: '实线' },
  { id: 'dashed', label: '虚线' },
  { id: 'dotted', label: '点线' },
];

const STROKE_WIDTHS = [1, 2, 3, 4];

function isDashStyle(value: unknown): value is DashStyle {
  return value === 'solid' || value === 'dashed' || value === 'dotted';
}

function dashOf(drawing: Drawing): DashStyle {
  const dash = (drawing as { dash?: unknown }).dash;
  return isDashStyle(dash) ? dash : 'solid';
}

function widthOf(drawing: Drawing): number {
  const w = (drawing as { width?: unknown }).width;
  return typeof w === 'number' && Number.isFinite(w) ? Math.max(1, Math.min(4, Math.round(w))) : 1;
}

function dashArray(style: DashStyle): string {
  if (style === 'dashed') {
    return '7 5';
  }
  if (style === 'dotted') {
    return '1.5 4';
  }
  return 'none';
}

const ICON_LOCK =
  '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="10" height="7" rx="1.6"/><path d="M6.5 8V6a2.5 2.5 0 015 0v2"/><circle cx="9" cy="11.5" r="1" fill="currentColor" stroke="none"/></svg>';
const ICON_UNLOCK =
  '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="10" height="7" rx="1.6"/><path d="M6.5 8V6a2.5 2.5 0 014.8-1"/><circle cx="9" cy="11.5" r="1" fill="currentColor" stroke="none"/></svg>';
const ICON_DUPLICATE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="8" height="8" rx="1.6"/><path d="M6 6V4.6A1.6 1.6 0 017.6 3h5.8A1.6 1.6 0 0115 4.6v5.8A1.6 1.6 0 0113.4 12H12"/></svg>';

function linePreviewSvg(dash: DashStyle, strokeWidth: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="16" viewBox="0 0 20 16" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" aria-hidden="true"><path d="M3 8h14" stroke-dasharray="${dashArray(dash)}"/></svg>`;
}

/** 亮色背景用深色字，深色背景用浅色字，保证标签看得清。 */
function contrastInk(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? '#0b1424' : '#ffffff';
}

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_TEXT = 120;
const MAX_DRAWINGS_PER_KEY = 400;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parsePoint(value: unknown): DrawingPoint | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as { time?: unknown; price?: unknown };
  if (!isFiniteNumber(raw.time) || !isFiniteNumber(raw.price)) {
    return null;
  }
  return { time: raw.time, price: raw.price };
}

let idCounter = 0;
function newId(): string {
  idCounter += 1;
  return `d${Date.now().toString(36)}${idCounter.toString(36)}`;
}

function parseDrawing(value: unknown): Drawing | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : newId();
  const color = isHexColor(raw.color) ? raw.color : undefined;
  const dash = isDashStyle(raw.dash) ? raw.dash : undefined;
  const width =
    isFiniteNumber(raw.width) && raw.width >= 1 && raw.width <= 4 ? Math.round(raw.width) : undefined;
  const locked = raw.locked === true ? true : undefined;
  if (raw.type === 'hline') {
    if (!isFiniteNumber(raw.price)) {
      return null;
    }
    return { id, type: 'hline', price: raw.price, color, dash, width, locked };
  }
  if (raw.type === 'trend' || raw.type === 'rect') {
    const a = parsePoint(raw.a);
    const b = parsePoint(raw.b);
    if (!a || !b) {
      return null;
    }
    return { id, type: raw.type, a, b, color, dash, width, locked };
  }
  if (raw.type === 'text') {
    const a = parsePoint(raw.a);
    const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, MAX_TEXT) : '';
    if (!a || !text) {
      return null;
    }
    return { id, type: 'text', a, text, color, locked };
  }
  if (raw.type === 'path') {
    if (!Array.isArray(raw.points)) {
      return null;
    }
    const points: DrawingPoint[] = [];
    for (const item of raw.points) {
      const pt = parsePoint(item);
      if (pt) {
        points.push(pt);
      }
      if (points.length >= MAX_PATH_POINTS) {
        break;
      }
    }
    if (points.length < 2) {
      return null;
    }
    return { id, type: 'path', points, color, dash, width, locked };
  }
  if (raw.type === 'fibext' || raw.type === 'channel') {
    const a = parsePoint(raw.a);
    const b = parsePoint(raw.b);
    const c = parsePoint(raw.c);
    if (!a || !b || !c) {
      return null;
    }
    return { id, type: raw.type, a, b, c, color, dash, width, locked };
  }
  if (raw.type === 'midbox') {
    const a = parsePoint(raw.a);
    const b = parsePoint(raw.b);
    if (!a || !b) {
      return null;
    }
    return { id, type: 'midbox', a, b, color, dash, width, locked };
  }
  if (raw.type === 'vwap') {
    const a = parsePoint(raw.a);
    if (!a) {
      return null;
    }
    return { id, type: 'vwap', a, color, dash, width, locked };
  }
  return null;
}

/** 校验从 localStorage 读出的画线数据，丢掉损坏的条目。 */
export function parseDrawings(raw: unknown): Record<string, Drawing[]> {
  const out: Record<string, Drawing[]> = {};
  if (!raw || typeof raw !== 'object') {
    return out;
  }
  for (const [key, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !Array.isArray(list)) {
      continue;
    }
    const clean: Drawing[] = [];
    for (const item of list) {
      const drawing = parseDrawing(item);
      if (drawing) {
        clean.push(drawing);
      }
      if (clean.length >= MAX_DRAWINGS_PER_KEY) {
        break;
      }
    }
    if (clean.length > 0) {
      out[key] = clean;
    }
  }
  return out;
}

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, String(value));
  }
  return node;
}

function num(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function nearestOhlc(bar: BarRow, price: number): number {
  const options = [bar.open, bar.high, bar.low, bar.close];
  let best = options[0];
  let bestDist = Math.abs(best - price);
  for (const option of options) {
    const dist = Math.abs(option - price);
    if (dist < bestDist) {
      best = option;
      bestDist = dist;
    }
  }
  return best;
}

function findBarByTime(bars: BarRow[], time: number): BarRow | null {
  const n = bars.length;
  if (n === 0) {
    return null;
  }
  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = bars[mid].time;
    if (t === time) {
      return bars[mid];
    }
    if (t < time) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (lo >= n) {
    return bars[n - 1];
  }
  if (hi < 0) {
    return bars[0];
  }
  return time - bars[hi].time <= bars[lo].time - time ? bars[hi] : bars[lo];
}

function timeFromLogical(bars: BarRow[], logical: number): number | null {
  const n = bars.length;
  if (n === 0) {
    return null;
  }
  if (logical <= 0) {
    const step = n > 1 ? bars[1].time - bars[0].time || 60 : 60;
    return bars[0].time + logical * step;
  }
  if (logical >= n - 1) {
    const step = n > 1 ? bars[n - 1].time - bars[n - 2].time || 60 : 60;
    return bars[n - 1].time + (logical - (n - 1)) * step;
  }
  const i = Math.floor(logical);
  const frac = logical - i;
  return bars[i].time + (bars[i + 1].time - bars[i].time) * frac;
}

function logicalFromTime(bars: BarRow[], time: number): number | null {
  const n = bars.length;
  if (n === 0) {
    return null;
  }
  if (n === 1) {
    return (time - bars[0].time) / 60;
  }
  if (time <= bars[0].time) {
    const step = bars[1].time - bars[0].time || 60;
    return (time - bars[0].time) / step;
  }
  if (time >= bars[n - 1].time) {
    const step = bars[n - 1].time - bars[n - 2].time || 60;
    return n - 1 + (time - bars[n - 1].time) / step;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].time <= time) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const t0 = bars[lo].time;
  const t1 = bars[hi].time;
  if (t1 === t0) {
    return lo;
  }
  return lo + (time - t0) / (t1 - t0);
}

function formatDuration(seconds: number): string {
  const total = Math.abs(Math.round(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) {
    return `${days}天${hours}小时`;
  }
  if (hours > 0) {
    return `${hours}小时${minutes}分`;
  }
  return `${minutes}分`;
}

function textWidth(text: string, fontSize = 11.5): number {
  let width = 0;
  for (const ch of text) {
    width += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fontSize : fontSize * 0.58;
  }
  return width;
}

interface ScreenPoint {
  x: number;
  y: number;
}

export interface PaneDrawHost {
  getChart(): IChartApi | null;
  getSeries(): ISeriesApi<'Candlestick'> | null;
  getBars(): BarRow[];
  getContainer(): HTMLElement | null;
  getKey(): string;
}

export interface DrawControllerOptions {
  hosts: PaneDrawHost[];
  getActivePane(): number;
  getTool(): ActiveTool;
  isMagnet(): boolean;
  getDrawings(key: string): Drawing[];
  saveDrawings(key: string, list: Drawing[]): void;
  onToolFinished(): void;
}

interface Draft {
  pane: number;
  key: string;
  tool: ActiveTool;
  /** 已点击确定的点。 */
  points: DrawingPoint[];
  /** 当前鼠标位置，用于预览。 */
  b: DrawingPoint;
}

interface Measure {
  pane: number;
  key: string;
  a: DrawingPoint;
  b: DrawingPoint;
}

interface Selection {
  pane: number;
  key: string;
  id: string;
}

interface Drag {
  pane: number;
  key: string;
  id: string;
  /** 拖动的端点下标；-1 表示整体移动。 */
  handle: number;
  drawing: Drawing;
  startMouse: DrawingPoint;
  before: Drawing[];
  preview: Drawing;
  moved: boolean;
  /** 取消拖动，不保存。 */
  stop: () => void;
}

/** 整体平移画线（时间加 dt，价格加 dp）。 */
function withShift(drawing: Drawing, dt: number, dp: number): Drawing {
  const shift = (p: DrawingPoint): DrawingPoint => ({ time: p.time + dt, price: p.price + dp });
  switch (drawing.type) {
    case 'hline':
      return { ...drawing, price: drawing.price + dp };
    case 'trend':
    case 'rect':
    case 'midbox':
      return { ...drawing, a: shift(drawing.a), b: shift(drawing.b) };
    case 'text':
    case 'vwap':
      return { ...drawing, a: shift(drawing.a) };
    case 'path':
      return { ...drawing, points: drawing.points.map(shift) };
    case 'fibext':
    case 'channel':
      return { ...drawing, a: shift(drawing.a), b: shift(drawing.b), c: shift(drawing.c) };
  }
}

/** 只移动一个端点。 */
function withPointAt(drawing: Drawing, index: number, pt: DrawingPoint): Drawing {
  switch (drawing.type) {
    case 'trend':
    case 'rect':
    case 'midbox':
      return index === 0 ? { ...drawing, a: pt } : { ...drawing, b: pt };
    case 'fibext':
    case 'channel':
      if (index === 0) {
        return { ...drawing, a: pt };
      }
      return index === 1 ? { ...drawing, b: pt } : { ...drawing, c: pt };
    case 'path': {
      const points = drawing.points.slice();
      points[index] = pt;
      return { ...drawing, points };
    }
    case 'text':
    case 'vwap':
      return { ...drawing, a: pt };
    default:
      return drawing;
  }
}

interface History {
  undo: Drawing[][];
  redo: Drawing[][];
}

const MAX_HISTORY = 100;

export class DrawingController {
  private readonly opts: DrawControllerOptions;
  private readonly layers: Array<SVGSVGElement | null> = [null, null, null];
  private readonly lastSig = ['', '', ''];
  private draft: Draft | null = null;
  private measure: Measure | null = null;
  private selected: Selection | null = null;
  private input: HTMLInputElement | null = null;
  private readonly history = new Map<string, History>();
  private optionsBar: HTMLDivElement | null = null;
  private openPopover: HTMLElement | null = null;
  private barFor: string | null = null;
  private drag: Drag | null = null;

  constructor(opts: DrawControllerOptions) {
    this.opts = opts;
    document.addEventListener('keydown', this.handleKeydown);
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!this.openPopover) {
          return;
        }
        const target = event.target as Element | null;
        if (target && target.closest('.draw-options')) {
          return;
        }
        this.closePopovers();
      },
      true,
    );
    const tick = (): void => {
      for (let i = 0; i < this.opts.hosts.length; i += 1) {
        this.renderPane(i);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /** 工具或数据变化后强制重画。 */
  invalidate(): void {
    for (let i = 0; i < this.lastSig.length; i += 1) {
      this.lastSig[i] = '';
    }
  }

  /** 取消正在进行的绘制、测量、选中和文字输入（切换工具或市场时调用）。 */
  cancelTransient(): void {
    this.closePopovers();
    if (this.drag) {
      this.drag.stop();
    }
    if (this.input) {
      this.closeInput();
    }
    this.draft = null;
    this.measure = null;
    this.selected = null;
    this.invalidate();
  }

  private handleKeydown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    const typing =
      target !== null &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (event.key === 'Escape') {
      if (typing && this.input) {
        return;
      }
      let changed = false;
      if (this.draft) {
        this.draft = null;
        changed = true;
      }
      if (this.measure) {
        this.measure = null;
        changed = true;
      }
      if (this.selected) {
        this.selected = null;
        changed = true;
      }
      if (this.opts.getTool() !== 'cursor') {
        this.opts.onToolFinished();
        changed = true;
      }
      if (changed) {
        this.invalidate();
      }
      return;
    }
    if (event.key === 'Enter' && !typing) {
      const draft = this.draft;
      if (draft && draft.tool === 'path' && draft.points.length >= 2) {
        event.preventDefault();
        this.draft = null;
        this.addDrawing(draft.pane, draft.key, {
          id: newId(),
          type: 'path',
          points: draft.points.slice(),
          color: DEFAULT_COLOR.path,
        });
        this.finishTool();
      }
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (typing || !this.selected) {
        return;
      }
      const { pane, key, id } = this.selected;
      const target = this.opts.getDrawings(key).find((item) => item.id === id);
      if (!target || target.locked) {
        return;
      }
      event.preventDefault();
      this.removeDrawing(pane, key, id);
      return;
    }
    if (!typing && (event.ctrlKey || event.metaKey) && !event.altKey) {
      const lower = event.key.toLowerCase();
      if (lower === 'z' && !event.shiftKey) {
        event.preventDefault();
        this.undo();
      } else if (lower === 'y' || (lower === 'z' && event.shiftKey)) {
        event.preventDefault();
        this.redo();
      }
    }
  };

  private historyFor(key: string): History {
    let entry = this.history.get(key);
    if (!entry) {
      entry = { undo: [], redo: [] };
      this.history.set(key, entry);
    }
    return entry;
  }

  private recordChange(key: string, before: Drawing[]): void {
    const entry = this.historyFor(key);
    entry.undo.push(before);
    if (entry.undo.length > MAX_HISTORY) {
      entry.undo.shift();
    }
    entry.redo.length = 0;
  }

  private currentKey(): string {
    return this.opts.hosts[this.opts.getActivePane()]?.getKey() ?? '';
  }

  private applyHistory(key: string, list: Drawing[]): void {
    this.opts.saveDrawings(key, list);
    if (this.selected && this.selected.key === key && !list.some((item) => item.id === this.selected?.id)) {
      this.selected = null;
    }
    if (this.measure && this.measure.key === key) {
      this.measure = null;
    }
    this.invalidate();
  }

  /** 撤销当前视图代码的上一笔画线或删除。 */
  undo(): boolean {
    const key = this.currentKey();
    if (!key) {
      return false;
    }
    const entry = this.historyFor(key);
    const prev = entry.undo.pop();
    if (!prev) {
      return false;
    }
    entry.redo.push(this.opts.getDrawings(key));
    this.applyHistory(key, prev);
    return true;
  }

  /** 重做当前视图代码里刚撤销的操作。 */
  redo(): boolean {
    const key = this.currentKey();
    if (!key) {
      return false;
    }
    const entry = this.historyFor(key);
    const next = entry.redo.pop();
    if (!next) {
      return false;
    }
    entry.undo.push(this.opts.getDrawings(key));
    this.applyHistory(key, next);
    return true;
  }

  private ensureLayer(pane: number): SVGSVGElement | null {
    const existing = this.layers[pane];
    if (existing && existing.isConnected) {
      return existing;
    }
    const container = this.opts.hosts[pane]?.getContainer();
    if (!container) {
      return null;
    }
    const layer = document.createElementNS(SVG_NS, 'svg');
    layer.setAttribute('class', 'draw-layer');
    layer.setAttribute('aria-hidden', 'true');
    layer.addEventListener('pointerdown', (event) => this.onPointerDown(pane, event));
    layer.addEventListener('pointermove', (event) => this.onPointerMove(pane, event));
    layer.addEventListener('wheel', (event) => this.forwardWheel(pane, event), { passive: false });
    layer.addEventListener('contextmenu', (event) => {
      if (this.opts.getTool() !== 'cursor') {
        event.preventDefault();
      }
    });
    container.append(layer);
    this.layers[pane] = layer;
    if (!container.dataset.drawOutsideBound) {
      container.dataset.drawOutsideBound = '1';
      container.addEventListener(
        'pointerdown',
        (event) => {
          const target = event.target as Element | null;
          if (!target || target.closest('.draw-options') || target.closest('.draw-layer')) {
            return;
          }
          if (this.selected && this.selected.pane === pane) {
            this.selected = null;
            this.lastSig[pane] = '';
          }
        },
        true,
      );
    }
    return layer;
  }

  private toScreen(pane: number, pt: DrawingPoint): ScreenPoint | null {
    const host = this.opts.hosts[pane];
    const chart = host?.getChart();
    const series = host?.getSeries();
    if (!host || !chart || !series) {
      return null;
    }
    const ts = chart.timeScale();
    let x = num(ts.timeToCoordinate(pt.time as UTCTimestamp));
    if (x === null) {
      // 非 K 线时间的点没有整数逻辑下标，logicalToCoordinate 会返回 0（左边缘），
      // 所以按逻辑位置与横坐标的线性关系换算。
      const logical = logicalFromTime(host.getBars(), pt.time);
      const origin = num(ts.logicalToCoordinate(0 as Logical));
      const spacing = ts.options().barSpacing;
      if (logical === null || origin === null || spacing <= 0) {
        return null;
      }
      x = origin + logical * spacing;
    }
    if (x === null) {
      return null;
    }
    const y = num(series.priceToCoordinate(pt.price));
    if (y === null) {
      return null;
    }
    return { x, y };
  }

  private pointAt(pane: number, event: PointerEvent): DrawingPoint | null {
    const host = this.opts.hosts[pane];
    const chart = host?.getChart();
    const series = host?.getSeries();
    const container = host?.getContainer();
    if (!host || !chart || !series || !container) {
      return null;
    }
    const rect = container.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const ts = chart.timeScale();
    const bars = host.getBars();
    if (this.opts.isMagnet() && bars.length > 0) {
      // 用图表自己的时间坐标找 K 线，再按时间取 OHLC，避免和图表数据错位。
      const barTime = num(ts.coordinateToTime(x));
      const bar = barTime === null ? null : findBarByTime(bars, barTime);
      if (bar) {
        const rawPrice = num(series.coordinateToPrice(y));
        return {
          time: bar.time,
          price: rawPrice === null ? bar.close : nearestOhlc(bar, rawPrice),
        };
      }
    }
    let time = num(ts.coordinateToTime(x));
    if (time === null) {
      const logical = num(ts.coordinateToLogical(x));
      if (logical !== null) {
        time = timeFromLogical(bars, logical);
      }
    }
    const price = num(series.coordinateToPrice(y));
    if (time === null || price === null) {
      return null;
    }
    return { time, price };
  }

  /** 把滚轮事件转发给下面的图表，让缩放和平移在画图工具激活时也能用。 */
  private forwardWheel(pane: number, event: WheelEvent): void {
    const container = this.opts.hosts[pane]?.getContainer();
    const chartEl = container?.querySelector<HTMLElement>('.tv-lightweight-charts');
    if (!chartEl) {
      return;
    }
    const target = chartEl.querySelector<HTMLElement>('canvas') ?? chartEl;
    event.preventDefault();
    target.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaZ: event.deltaZ,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
      }),
    );
  }

  private onPointerDown(pane: number, event: PointerEvent): void {
    const tool = this.opts.getTool();
    if (tool === 'cursor') {
      return;
    }
    if (pane !== this.opts.getActivePane() || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (this.input) {
      this.input.blur();
      return;
    }
    const key = this.opts.hosts[pane]?.getKey() ?? '';
    if (!key) {
      return;
    }
    const pt = this.pointAt(pane, event);
    if (!pt) {
      return;
    }
    this.measure = null;
    this.selected = null;

    if (tool === 'text') {
      this.openTextInput(pane, key, pt);
      return;
    }
    if (tool === 'hline') {
      this.addDrawing(pane, key, {
        id: newId(),
        type: 'hline',
        price: pt.price,
        color: DEFAULT_COLOR.hline,
      });
      this.finishTool();
      return;
    }
    if (tool === 'vwap') {
      this.addDrawing(pane, key, {
        id: newId(),
        type: 'vwap',
        a: pt,
        color: DEFAULT_COLOR.vwap,
      });
      this.finishTool();
      return;
    }
    const active = this.draft;
    if (!active || active.pane !== pane || active.key !== key || active.tool !== tool) {
      this.draft = { pane, key, tool, points: [pt], b: pt };
      return;
    }
    if (tool === 'path') {
      const last = active.points[active.points.length - 1];
      // 双击或点回最后一个点即结束路径。
      if (active.points.length >= 2 && last && this.nearPoint(pane, last, pt)) {
        const points = active.points.slice();
        this.draft = null;
        this.addDrawing(pane, key, {
          id: newId(),
          type: 'path',
          points,
          color: DEFAULT_COLOR.path,
        });
        this.finishTool();
        return;
      }
      if (active.points.length < MAX_PATH_POINTS) {
        active.points.push(pt);
      }
      active.b = pt;
      return;
    }
    active.points.push(pt);
    const need = tool === 'fibext' || tool === 'channel' ? 3 : 2;
    if (active.points.length < need) {
      active.b = pt;
      return;
    }
    const pts = active.points;
    this.draft = null;
    if (tool === 'ruler') {
      this.measure = { pane, key, a: pts[0], b: pts[1] };
    } else if (tool === 'trend' || tool === 'rect' || tool === 'midbox') {
      const samePoint =
        Math.abs(pts[0].time - pts[1].time) < 1e-6 && Math.abs(pts[0].price - pts[1].price) < 1e-9;
      if (!samePoint) {
        this.addDrawing(pane, key, {
          id: newId(),
          type: tool,
          a: pts[0],
          b: pts[1],
          color: DEFAULT_COLOR[tool],
        });
      }
    } else if (tool === 'fibext' || tool === 'channel') {
      this.addDrawing(pane, key, {
        id: newId(),
        type: tool,
        a: pts[0],
        b: pts[1],
        c: pts[2],
        color: DEFAULT_COLOR[tool],
      });
    }
    this.finishTool();
  }

  /** 两个点在屏幕上是否靠得很近。 */
  private nearPoint(pane: number, p: DrawingPoint, q: DrawingPoint): boolean {
    const a = this.toScreen(pane, p);
    const b = this.toScreen(pane, q);
    if (!a || !b) {
      return Math.abs(p.time - q.time) < 1e-6 && Math.abs(p.price - q.price) < 1e-9;
    }
    return Math.abs(a.x - b.x) < 6 && Math.abs(a.y - b.y) < 6;
  }

  private onPointerMove(pane: number, event: PointerEvent): void {
    const tool = this.opts.getTool();
    const draft = this.draft;
    if (!draft || draft.pane !== pane || draft.tool !== tool) {
      return;
    }
    const pt = this.pointAt(pane, event);
    if (!pt) {
      return;
    }
    if (pt.time !== draft.b.time || pt.price !== draft.b.price) {
      draft.b = pt;
    }
  }

  private finishTool(): void {
    this.invalidate();
    this.opts.onToolFinished();
  }

  private addDrawing(pane: number, key: string, drawing: Drawing): void {
    const list = this.opts.getDrawings(key);
    if (list.length >= MAX_DRAWINGS_PER_KEY) {
      return;
    }
    const next = [...list, drawing];
    this.recordChange(key, list);
    this.opts.saveDrawings(key, next);
    this.lastSig[pane] = '';
  }

  private removeDrawing(pane: number, key: string, id: string): void {
    const list = this.opts.getDrawings(key);
    const next = list.filter((item) => item.id !== id);
    if (next.length === list.length) {
      return;
    }
    this.recordChange(key, list);
    this.opts.saveDrawings(key, next);
    if (this.selected && this.selected.id === id) {
      this.selected = null;
    }
    this.lastSig[pane] = '';
  }

  private openTextInput(pane: number, key: string, pt: DrawingPoint): void {
    if (this.input) {
      this.closeInput();
    }
    const container = this.opts.hosts[pane]?.getContainer();
    const screen = this.toScreen(pane, pt);
    if (!container || !screen) {
      this.finishTool();
      return;
    }
    const rect = container.getBoundingClientRect();
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'draw-text-input';
    input.maxLength = MAX_TEXT;
    input.placeholder = '输入文字，回车确认';
    input.setAttribute('aria-label', '文字标注内容');
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.style.left = `${Math.max(4, Math.min(screen.x, rect.width - 170))}px`;
    input.style.top = `${Math.max(4, Math.min(screen.y - 16, rect.height - 34))}px`;
    container.append(input);
    this.input = input;
    input.focus();

    const commit = (): void => {
      if (this.input !== input) {
        return;
      }
      const text = input.value.trim().slice(0, MAX_TEXT);
      this.closeInput();
      if (text) {
        this.addDrawing(pane, key, {
          id: newId(),
          type: 'text',
          a: pt,
          text,
          color: DEFAULT_COLOR.text,
        });
      }
      this.finishTool();
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (this.input === input) {
          this.closeInput();
        }
        this.finishTool();
      }
    });
    input.addEventListener('blur', () => {
      if (this.input === input) {
        commit();
      }
    });
    input.addEventListener('pointerdown', (event) => event.stopPropagation());
  }

  private closeInput(): void {
    const input = this.input;
    this.input = null;
    input?.remove();
  }

  private renderPane(pane: number): void {
    const host = this.opts.hosts[pane];
    if (!host) {
      return;
    }
    const chart = host.getChart();
    const series = host.getSeries();
    const container = host.getContainer();
    if (!chart || !series || !container) {
      // 图表已销毁或视图为空时，移除旧的画线图层，避免残留标记盖在空视图上。
      const stale = this.layers[pane];
      if (stale) {
        if (stale.isConnected) {
          stale.remove();
        }
        this.layers[pane] = null;
        this.lastSig[pane] = '';
      }
      return;
    }
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w <= 0 || h <= 0) {
      return;
    }
    const layer = this.ensureLayer(pane);
    if (!layer) {
      return;
    }
    const key = host.getKey();
    const tool = this.opts.getTool();
    const placing = tool !== 'cursor' && pane === this.opts.getActivePane();
    if (layer.classList.contains('is-placing') !== placing) {
      layer.classList.toggle('is-placing', placing);
    }

    const bars = host.getBars();
    const range = chart.timeScale().getVisibleLogicalRange();
    const rangeKey = range ? `${range.from.toFixed(2)}:${range.to.toFixed(2)}` : '';
    const refPrice = bars.length > 0 ? bars[bars.length - 1].close : 0;
    const refY = num(series.priceToCoordinate(refPrice)) ?? 0;
    const drag = this.drag && this.drag.pane === pane && this.drag.key === key ? this.drag : null;
    const baseDrawings = key ? this.opts.getDrawings(key) : [];
    const drawings = drag
      ? baseDrawings.map((item) => (item.id === drag.id ? drag.preview : item))
      : baseDrawings;
    const draft =
      this.draft && this.draft.pane === pane && this.draft.key === key && this.draft.tool === tool
        ? this.draft
        : null;
    const measure =
      this.measure && this.measure.pane === pane && this.measure.key === key ? this.measure : null;
    const selectedId =
      this.selected && this.selected.pane === pane && this.selected.key === key ? this.selected.id : '';
    const draftSig = draft
      ? `${draft.tool}:${draft.points.map((p) => `${p.time},${p.price}`).join(';')}|${draft.b.time},${draft.b.price}`
      : '';
    const sig = [
      `${w}x${h}`,
      key,
      tool,
      placing ? '1' : '0',
      rangeKey,
      refY.toFixed(2),
      bars.length,
      bars[0]?.time ?? 0,
      bars[bars.length - 1]?.time ?? 0,
      bars[bars.length - 1]?.volume ?? 0,
      drawings.length,
      selectedId,
      draftSig,
      measure ? `${measure.a.time},${measure.a.price},${measure.b.time},${measure.b.price}` : '',
    ].join('|');
    if (sig === this.lastSig[pane]) {
      return;
    }
    this.lastSig[pane] = sig;

    while (layer.firstChild) {
      layer.removeChild(layer.firstChild);
    }
    layer.setAttribute('width', String(w));
    layer.setAttribute('height', String(h));
    layer.setAttribute('viewBox', `0 0 ${w} ${h}`);

    const interactive = tool === 'cursor';
    let selectedDrawing: Drawing | null = null;
    for (const drawing of drawings) {
      const isSelected = selectedId === drawing.id;
      if (isSelected) {
        selectedDrawing = drawing;
      }
      this.drawShape(layer, pane, drawing, isSelected, interactive, w);
    }
    if (draft) {
      this.drawDraft(layer, pane, draft, w, h);
    }
    if (measure) {
      this.drawMeasure(layer, pane, measure.a, measure.b, false, w, h);
    }
    this.syncOptionsBar(pane, container, selectedDrawing, w, h);
  }

  private bindShape(element: SVGElement, pane: number, id: string, locked: boolean): void {
    const select = (event: Event): void => {
      if (this.opts.getTool() !== 'cursor') {
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      const key = this.opts.hosts[pane]?.getKey() ?? '';
      if (!key) {
        return;
      }
      this.selected = { pane, key, id };
      this.lastSig[pane] = '';
    };
    // 锁定的画线只能用右键选中，方便在选项条里解锁。
    element.addEventListener('contextmenu', select);
    if (locked) {
      return;
    }
    element.addEventListener('pointerdown', (event) => {
      if (this.opts.getTool() !== 'cursor' || event.button !== 0) {
        return;
      }
      select(event);
      const key = this.opts.hosts[pane]?.getKey() ?? '';
      const drawing = this.opts.getDrawings(key).find((item) => item.id === id);
      if (drawing) {
        this.startDrag(pane, key, drawing, -1, event);
      }
    });
    element.addEventListener('dblclick', (event) => {
      if (this.opts.getTool() !== 'cursor') {
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      const key = this.opts.hosts[pane]?.getKey() ?? '';
      if (!key) {
        return;
      }
      this.removeDrawing(pane, key, id);
    });
  }

  /** 选中后拖动端点调整形状。 */
  private bindHandle(element: SVGElement, pane: number, id: string, handle: number): void {
    element.addEventListener('pointerdown', (event) => {
      if (this.opts.getTool() !== 'cursor' || event.button !== 0) {
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      const key = this.opts.hosts[pane]?.getKey() ?? '';
      const drawing = this.opts.getDrawings(key).find((item) => item.id === id);
      if (!key || !drawing || drawing.locked) {
        return;
      }
      this.selected = { pane, key, id };
      this.lastSig[pane] = '';
      this.startDrag(pane, key, drawing, handle, event);
    });
  }

  private addHandles(
    layer: SVGSVGElement,
    pane: number,
    id: string,
    color: string,
    points: Array<{ x: number; y: number; index: number }>,
  ): void {
    for (const point of points) {
      const handle = svgEl('circle', {
        class: 'draw-handle',
        cx: point.x,
        cy: point.y,
        r: 5.5,
        fill: color,
      });
      this.bindHandle(handle, pane, id, point.index);
      layer.append(handle);
    }
  }

  /** 开始拖动：handle 为 -1 时整体移动，否则拖动该端点。松手时写入并记入撤销。 */
  private startDrag(
    pane: number,
    key: string,
    drawing: Drawing,
    handle: number,
    event: PointerEvent,
  ): void {
    const container = this.opts.hosts[pane]?.getContainer();
    if (!container || this.drag) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const startMouse = this.screenToPoint(
      pane,
      event.clientX - rect.left,
      event.clientY - rect.top,
    );
    if (!startMouse || (handle >= 0 && !this.handlePoint(drawing, handle))) {
      return;
    }
    this.closePopovers();
    const drag: Drag = {
      pane,
      key,
      id: drawing.id,
      handle,
      drawing,
      startMouse,
      before: this.opts.getDrawings(key),
      preview: drawing,
      moved: false,
      stop: () => finish(false),
    };
    let lastX = event.clientX;
    let lastY = event.clientY;
    // 根据最新的鼠标位置更新预览（拖动事件和边缘自动平移共用）。
    const update = (clientX: number, clientY: number): void => {
      if (this.drag !== drag) {
        return;
      }
      lastX = clientX;
      lastY = clientY;
      const r = container.getBoundingClientRect();
      const target = this.screenToPoint(pane, clientX - r.left, clientY - r.top);
      if (!target) {
        return;
      }
      const dt = target.time - drag.startMouse.time;
      const dp = target.price - drag.startMouse.price;
      if (drag.handle < 0) {
        // 水平线只受价格方向影响。
        drag.moved = drawing.type === 'hline' ? dp !== 0 : dt !== 0 || dp !== 0;
        drag.preview = withShift(drawing, dt, dp);
      } else {
        const base = this.handlePoint(drawing, drag.handle);
        if (!base) {
          return;
        }
        drag.moved = dt !== 0 || dp !== 0;
        drag.preview = withPointAt(drawing, drag.handle, {
          time: base.time + dt,
          price: base.price + dp,
        });
      }
      this.lastSig[pane] = '';
    };
    const onMove = (ev: PointerEvent): void => update(ev.clientX, ev.clientY);
    // 鼠标靠近绘图区左右边缘时自动平移时间轴；速度随深入程度平滑升高，
    // 再做指数平滑，避免突然加速。每帧最多移动 PAN_MAX 像素。
    const PAN_EDGE = 36;
    const PAN_MAX = 6;
    const PAN_RAMP_MS = 120;
    let panFrame = 0;
    let panSpeed = 0;
    let panLast = 0;
    const pan = (now: number): void => {
      if (this.drag !== drag) {
        return;
      }
      const dtMs = panLast > 0 ? Math.min(50, Math.max(1, now - panLast)) : 16;
      panLast = now;
      const ts = this.opts.hosts[pane]?.getChart()?.timeScale();
      const r = container.getBoundingClientRect();
      const x = lastX - r.left;
      const y = lastY - r.top;
      const right = this.plotRight(pane, r.width);
      let target = 0;
      if (ts && y >= 0 && y <= r.height) {
        const t =
          x < PAN_EDGE
            ? -Math.min(1, (PAN_EDGE - x) / PAN_EDGE)
            : x > right - PAN_EDGE
              ? Math.min(1, (x - (right - PAN_EDGE)) / PAN_EDGE)
              : 0;
        // smoothstep：边缘区两端斜率为 0，进出边缘区和到边时不会突变。
        const a = Math.abs(t);
        target = Math.sign(t) * a * a * (3 - 2 * a) * PAN_MAX;
      }
      const k = 1 - Math.exp(-dtMs / PAN_RAMP_MS);
      panSpeed += (target - panSpeed) * k;
      if (target === 0 && Math.abs(panSpeed) < 0.02) {
        panSpeed = 0;
      }
      const spacing = ts?.options().barSpacing ?? 0;
      const range = ts?.getVisibleLogicalRange() ?? null;
      if (ts && panSpeed !== 0 && spacing > 0 && range) {
        const shift = (panSpeed * (dtMs / 16.67)) / spacing;
        ts.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
        update(lastX, lastY);
      }
      panFrame = requestAnimationFrame(pan);
    };
    const finish = (commit: boolean): void => {
      cancelAnimationFrame(panFrame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (this.drag !== drag) {
        return;
      }
      this.drag = null;
      if (commit && drag.moved) {
        const next = drag.before.map((item) => (item.id === drag.id ? drag.preview : item));
        this.recordChange(drag.key, drag.before);
        this.opts.saveDrawings(drag.key, next);
      }
      this.lastSig[pane] = '';
    };
    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);
    this.drag = drag;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    panFrame = requestAnimationFrame(pan);
    this.lastSig[pane] = '';
  }

  private handlePoint(drawing: Drawing, index: number): DrawingPoint | null {
    switch (drawing.type) {
      case 'trend':
      case 'rect':
      case 'midbox':
        return index === 0 ? drawing.a : index === 1 ? drawing.b : null;
      case 'fibext':
      case 'channel':
        return index === 0 ? drawing.a : index === 1 ? drawing.b : index === 2 ? drawing.c : null;
      case 'path':
        return drawing.points[index] ?? null;
      case 'text':
      case 'vwap':
        return index === 0 ? drawing.a : null;
      default:
        return null;
    }
  }

  private closePopovers(): void {
    if (!this.openPopover) {
      return;
    }
    this.openPopover.hidden = true;
    this.openPopover = null;
    if (this.optionsBar) {
      for (const button of this.optionsBar.querySelectorAll<HTMLButtonElement>('.draw-opt-btn')) {
        button.setAttribute('aria-expanded', 'false');
      }
    }
  }

  private togglePopover(button: HTMLButtonElement, popover: HTMLElement): void {
    const open = this.openPopover !== popover;
    this.closePopovers();
    if (!open) {
      return;
    }
    popover.hidden = false;
    this.openPopover = popover;
    button.setAttribute('aria-expanded', 'true');
  }

  private makePopover(className: string): HTMLDivElement {
    const pop = document.createElement('div');
    pop.className = `draw-popover ${className}`;
    pop.hidden = true;
    pop.setAttribute('role', 'menu');
    return pop;
  }

  private ensureOptionsBar(): HTMLDivElement {
    if (this.optionsBar) {
      return this.optionsBar;
    }
    const bar = document.createElement('div');
    bar.className = 'draw-options';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '画线设置');
    bar.hidden = true;
    bar.addEventListener('pointerdown', (event) => event.stopPropagation());
    bar.addEventListener('dblclick', (event) => event.stopPropagation());
    bar.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    const makeWrap = (): HTMLDivElement => {
      const wrap = document.createElement('div');
      wrap.className = 'draw-opt-wrap';
      return wrap;
    };
    const makeButton = (className: string, label: string): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `draw-opt-btn ${className}`;
      button.title = label;
      button.setAttribute('aria-label', label);
      return button;
    };

    // 颜色
    const colorWrap = makeWrap();
    colorWrap.dataset.control = 'color';
    const colorBtn = makeButton('draw-color-btn', '颜色');
    colorBtn.setAttribute('aria-haspopup', 'true');
    colorBtn.setAttribute('aria-expanded', 'false');
    const colorDot = document.createElement('span');
    colorDot.className = 'draw-color-dot';
    colorBtn.append(colorDot);
    const colorPop = this.makePopover('draw-color-pop');
    for (const color of DRAW_COLORS) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.className = 'draw-swatch';
      swatch.dataset.color = color;
      swatch.style.background = color;
      swatch.title = color;
      swatch.setAttribute('aria-label', `颜色 ${color}`);
      swatch.addEventListener('click', () => {
        this.applyColor(color);
        this.closePopovers();
      });
      colorPop.append(swatch);
    }
    colorBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.togglePopover(colorBtn, colorPop);
    });
    colorWrap.append(colorBtn, colorPop);

    // 线条类型
    const dashWrap = makeWrap();
    dashWrap.dataset.control = 'dash';
    const dashBtn = makeButton('draw-dash-btn', '线条类型');
    dashBtn.setAttribute('aria-haspopup', 'true');
    dashBtn.setAttribute('aria-expanded', 'false');
    const dashPop = this.makePopover('draw-dash-pop');
    for (const style of DASH_STYLES) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'draw-pop-option';
      option.dataset.dash = style.id;
      option.title = style.label;
      option.innerHTML = `${linePreviewSvg(style.id, 1.6)}<span>${style.label}</span>`;
      option.addEventListener('click', () => {
        this.applyDash(style.id);
        this.closePopovers();
      });
      dashPop.append(option);
    }
    dashBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.togglePopover(dashBtn, dashPop);
    });
    dashWrap.append(dashBtn, dashPop);

    // 线条粗细
    const widthWrap = makeWrap();
    widthWrap.dataset.control = 'width';
    const widthBtn = makeButton('draw-width-btn', '线条粗细');
    widthBtn.setAttribute('aria-haspopup', 'true');
    widthBtn.setAttribute('aria-expanded', 'false');
    const widthPop = this.makePopover('draw-width-pop');
    for (const width of STROKE_WIDTHS) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'draw-pop-option';
      option.dataset.width = String(width);
      option.title = `${width}px`;
      option.innerHTML = `${linePreviewSvg('solid', width)}<span>${width}px</span>`;
      option.addEventListener('click', () => {
        this.applyWidth(width);
        this.closePopovers();
      });
      widthPop.append(option);
    }
    widthBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.togglePopover(widthBtn, widthPop);
    });
    widthWrap.append(widthBtn, widthPop);

    const sep1 = document.createElement('span');
    sep1.className = 'draw-options-sep';

    const lockBtn = makeButton('draw-lock-btn', '锁定');
    lockBtn.addEventListener('click', () => {
      this.closePopovers();
      this.toggleLock();
    });
    const dupBtn = makeButton('draw-dup-btn', '复制');
    dupBtn.innerHTML = ICON_DUPLICATE;
    dupBtn.addEventListener('click', () => {
      this.closePopovers();
      this.duplicateSelected();
    });

    const sep2 = document.createElement('span');
    sep2.className = 'draw-options-sep';

    const delBtn = makeButton('draw-options-del', '删除画线');
    delBtn.innerHTML = UI_ICONS.trash;
    delBtn.addEventListener('click', () => {
      this.closePopovers();
      this.deleteSelected();
    });

    bar.append(colorWrap, dashWrap, widthWrap, sep1, lockBtn, dupBtn, sep2, delBtn);
    this.optionsBar = bar;
    return bar;
  }

  private updateSelected(patch: { color?: string; dash?: DashStyle; width?: number; locked?: boolean }): void {
    const selection = this.selected;
    if (!selection) {
      return;
    }
    const list = this.opts.getDrawings(selection.key);
    const target = list.find((item) => item.id === selection.id);
    if (!target) {
      return;
    }
    const next = list.map((item) => (item.id === selection.id ? ({ ...item, ...patch } as Drawing) : item));
    this.recordChange(selection.key, list);
    this.opts.saveDrawings(selection.key, next);
    this.invalidate();
  }

  private selectedDrawing(): Drawing | null {
    const selection = this.selected;
    if (!selection) {
      return null;
    }
    return this.opts.getDrawings(selection.key).find((item) => item.id === selection.id) ?? null;
  }

  private applyColor(color: string): void {
    const target = this.selectedDrawing();
    if (!target || !isHexColor(color) || colorOf(target) === color) {
      return;
    }
    this.updateSelected({ color });
  }

  private applyDash(dash: DashStyle): void {
    const target = this.selectedDrawing();
    if (!target || target.type === 'text' || dashOf(target) === dash) {
      return;
    }
    this.updateSelected({ dash });
  }

  private applyWidth(width: number): void {
    const target = this.selectedDrawing();
    if (!target || target.type === 'text' || widthOf(target) === width) {
      return;
    }
    this.updateSelected({ width });
  }

  private toggleLock(): void {
    const target = this.selectedDrawing();
    if (!target) {
      return;
    }
    this.updateSelected({ locked: !target.locked });
  }

  private deleteSelected(): void {
    const selection = this.selected;
    if (!selection) {
      return;
    }
    this.removeDrawing(selection.pane, selection.key, selection.id);
  }

  private screenToPoint(pane: number, x: number, y: number): DrawingPoint | null {
    const host = this.opts.hosts[pane];
    const chart = host?.getChart();
    const series = host?.getSeries();
    if (!host || !chart || !series) {
      return null;
    }
    const ts = chart.timeScale();
    const bars = host.getBars();
    // 横坐标按小数逻辑位置连续换算成时间，避免按整根 K 线跳变；与 toScreen 互为反算。
    const origin = num(ts.logicalToCoordinate(0 as Logical));
    const spacing = ts.options().barSpacing;
    const logical =
      origin !== null && spacing > 0 ? (x - origin) / spacing : num(ts.coordinateToLogical(x));
    const time = logical === null ? null : timeFromLogical(bars, logical);
    const price = num(series.coordinateToPrice(y));
    if (time === null || price === null) {
      return null;
    }
    return { time, price };
  }

  private offsetPoint(pane: number, pt: DrawingPoint, dx: number, dy: number): DrawingPoint | null {
    const screen = this.toScreen(pane, pt);
    if (!screen) {
      return null;
    }
    return this.screenToPoint(pane, screen.x + dx, screen.y + dy);
  }

  private duplicateSelected(): void {
    const selection = this.selected;
    const source = this.selectedDrawing();
    if (!selection || !source) {
      return;
    }
    const list = this.opts.getDrawings(selection.key);
    if (list.length >= MAX_DRAWINGS_PER_KEY) {
      return;
    }
    const dx = 18;
    const dy = 18;
    let copy: Drawing;
    if (source.type === 'hline') {
      const y = this.screenY(selection.pane, source.price);
      const moved = y === null ? null : this.screenToPoint(selection.pane, 0, y + dy);
      const price = moved ? moved.price : source.price;
      copy = { ...source, id: newId(), price, locked: false };
    } else if (source.type === 'text' || source.type === 'vwap') {
      const a = this.offsetPoint(selection.pane, source.a, dx, dy) ?? source.a;
      copy = { ...source, id: newId(), a, locked: false };
    } else if (source.type === 'path') {
      const points = source.points.map(
        (pt) => this.offsetPoint(selection.pane, pt, dx, dy) ?? pt,
      );
      copy = { ...source, id: newId(), points, locked: false };
    } else if (source.type === 'fibext' || source.type === 'channel') {
      const a = this.offsetPoint(selection.pane, source.a, dx, dy) ?? source.a;
      const b = this.offsetPoint(selection.pane, source.b, dx, dy) ?? source.b;
      const c = this.offsetPoint(selection.pane, source.c, dx, dy) ?? source.c;
      copy = { ...source, id: newId(), a, b, c, locked: false };
    } else {
      const a = this.offsetPoint(selection.pane, source.a, dx, dy) ?? source.a;
      const b = this.offsetPoint(selection.pane, source.b, dx, dy) ?? source.b;
      copy = { ...source, id: newId(), a, b, locked: false };
    }
    this.recordChange(selection.key, list);
    this.opts.saveDrawings(selection.key, [...list, copy]);
    this.selected = { pane: selection.pane, key: selection.key, id: copy.id };
    this.invalidate();
  }

  private optionsBounds(
    pane: number,
    drawing: Drawing,
    w: number,
  ): { left: number; right: number; top: number; bottom: number } | null {
    if (drawing.type === 'hline') {
      const y = this.screenY(pane, drawing.price);
      if (y === null) {
        return null;
      }
      return { left: w - 280, right: w, top: y, bottom: y };
    }
    if (drawing.type === 'text') {
      const p = this.toScreen(pane, drawing.a);
      if (!p) {
        return null;
      }
      const left = p.x + 4;
      return { left, right: left + textWidth(drawing.text, 12), top: p.y - 16, bottom: p.y - 2 };
    }
    if (drawing.type === 'path') {
      return this.boundsOf(
        pane,
        drawing.points.map((pt) => ({ pt, screen: this.toScreen(pane, pt) })),
        w,
      );
    }
    if (drawing.type === 'vwap') {
      const pts = this.vwapPoints(pane, drawing.a.time);
      if (pts.length === 0) {
        return null;
      }
      return this.boundsOf(
        pane,
        pts.map((pt) => ({ pt, screen: this.toScreen(pane, pt) })),
        w,
      );
    }
    if (drawing.type === 'fibext') {
      const pa = this.toScreen(pane, drawing.a);
      const pb = this.toScreen(pane, drawing.b);
      const pc = this.toScreen(pane, drawing.c);
      if (!pa || !pb || !pc) {
        return null;
      }
      const left = Math.min(pa.x, pb.x, pc.x);
      let top = Math.min(pa.y, pb.y, pc.y);
      let bottom = Math.max(pa.y, pb.y, pc.y);
      for (const level of FIB_LEVELS) {
        const y = this.screenY(pane, this.fibPrice(drawing.a, drawing.b, drawing.c, level));
        if (y !== null) {
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
      const right = Math.min(w, Math.max(pa.x, pb.x, pc.x) + 160);
      return { left, right, top, bottom };
    }
    if (drawing.type === 'channel') {
      const dt = drawing.b.time - drawing.a.time;
      const dp = drawing.b.price - drawing.a.price;
      const c2 = { time: drawing.c.time + dt, price: drawing.c.price + dp };
      return this.boundsOf(
        pane,
        [drawing.a, drawing.b, drawing.c, c2].map((pt) => ({ pt, screen: this.toScreen(pane, pt) })),
        w,
      );
    }
    const pa = this.toScreen(pane, drawing.a);
    const pb = this.toScreen(pane, drawing.b);
    if (!pa || !pb) {
      return null;
    }
    return {
      left: Math.min(pa.x, pb.x),
      right: Math.max(pa.x, pb.x),
      top: Math.min(pa.y, pb.y),
      bottom: Math.max(pa.y, pb.y),
    };
  }

  private boundsOf(
    pane: number,
    entries: Array<{ pt: DrawingPoint; screen: ScreenPoint | null }>,
    w: number,
  ): { left: number; right: number; top: number; bottom: number } | null {
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (const entry of entries) {
      const s = entry.screen ?? this.toScreen(pane, entry.pt);
      if (!s) {
        continue;
      }
      left = Math.min(left, s.x);
      right = Math.max(right, s.x);
      top = Math.min(top, s.y);
      bottom = Math.max(bottom, s.y);
    }
    if (!Number.isFinite(left) || !Number.isFinite(top)) {
      return null;
    }
    return { left, right: Math.min(right, w), top, bottom };
  }

  private fibPrice(a: DrawingPoint, b: DrawingPoint, c: DrawingPoint, level: number): number {
    return c.price + (b.price - a.price) * level;
  }

  /** 从锚点 K 线开始累计成交量加权均价（典型价 = 高+低+收 / 3）。 */
  private vwapPoints(pane: number, anchorTime: number): DrawingPoint[] {
    const bars = this.opts.hosts[pane]?.getBars() ?? [];
    const n = bars.length;
    if (n === 0) {
      return [];
    }
    let start = 0;
    while (start < n && bars[start].time < anchorTime) {
      start += 1;
    }
    if (start >= n) {
      start = n - 1;
    }
    const step = Math.max(1, Math.floor((n - start) / 600));
    const out: DrawingPoint[] = [];
    let sumPv = 0;
    let sumV = 0;
    for (let i = start; i < n; i += 1) {
      const bar = bars[i];
      const typical = (bar.high + bar.low + bar.close) / 3;
      const volume = bar.volume > 0 ? bar.volume : 0;
      sumPv += typical * volume;
      sumV += volume;
      if ((i - start) % step === 0 || i === n - 1) {
        out.push({ time: bar.time, price: sumV > 0 ? sumPv / sumV : typical });
      }
    }
    return out;
  }

  private syncOptionsBar(pane: number, container: HTMLElement, drawing: Drawing | null, w: number, h: number): void {
    const bar = this.optionsBar;
    if (!drawing) {
      if (bar && bar.parentElement === container) {
        bar.hidden = true;
      }
      if (this.barFor !== null) {
        this.barFor = null;
        this.closePopovers();
      }
      return;
    }
    const host = this.ensureOptionsBar();
    if (host.parentElement !== container) {
      host.style.left = '';
      host.style.top = '';
      container.append(host);
    }
    host.hidden = false;
    const barId = `${pane}|${this.selected?.key ?? ''}|${drawing.id}`;
    if (this.barFor !== barId) {
      this.barFor = barId;
      this.closePopovers();
    }
    const color = colorOf(drawing);
    const dash = dashOf(drawing);
    const width = widthOf(drawing);
    const lineDrawing = drawing.type !== 'text';

    const colorWrap = host.querySelector<HTMLElement>('[data-control="color"]');
    const dashWrap = host.querySelector<HTMLElement>('[data-control="dash"]');
    const widthWrap = host.querySelector<HTMLElement>('[data-control="width"]');
    if (colorWrap) {
      colorWrap.hidden = false;
    }
    if (dashWrap) {
      dashWrap.hidden = !lineDrawing;
    }
    if (widthWrap) {
      widthWrap.hidden = !lineDrawing;
    }

    const colorDot = host.querySelector<HTMLElement>('.draw-color-dot');
    if (colorDot) {
      colorDot.style.background = color;
    }
    for (const swatch of host.querySelectorAll<HTMLButtonElement>('.draw-color-pop .draw-swatch')) {
      const active = swatch.dataset.color === color;
      swatch.classList.toggle('is-active', active);
      swatch.setAttribute('aria-pressed', String(active));
    }
    const dashBtn = host.querySelector<HTMLButtonElement>('.draw-dash-btn');
    if (dashBtn) {
      dashBtn.innerHTML = linePreviewSvg(dash, 1.6);
      dashBtn.title = `线条类型：${DASH_STYLES.find((item) => item.id === dash)?.label ?? '实线'}`;
    }
    for (const option of host.querySelectorAll<HTMLButtonElement>('.draw-dash-pop .draw-pop-option')) {
      const active = option.dataset.dash === dash;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-pressed', String(active));
    }
    const widthBtn = host.querySelector<HTMLButtonElement>('.draw-width-btn');
    if (widthBtn) {
      widthBtn.innerHTML = `${linePreviewSvg('solid', Math.min(4, width))}<span class="draw-width-label">${width}px</span>`;
      widthBtn.title = `线条粗细：${width}px`;
    }
    for (const option of host.querySelectorAll<HTMLButtonElement>('.draw-width-pop .draw-pop-option')) {
      const active = option.dataset.width === String(width);
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-pressed', String(active));
    }
    const locked = drawing.locked === true;
    const lockBtn = host.querySelector<HTMLButtonElement>('.draw-lock-btn');
    if (lockBtn) {
      lockBtn.innerHTML = locked ? ICON_LOCK : ICON_UNLOCK;
      lockBtn.title = locked ? '解锁' : '锁定';
      lockBtn.setAttribute('aria-label', locked ? '解锁画线' : '锁定画线');
      lockBtn.setAttribute('aria-pressed', String(locked));
      lockBtn.classList.toggle('is-on', locked);
    }

    const bounds = this.optionsBounds(pane, drawing, w);
    if (!bounds) {
      host.hidden = true;
      return;
    }
    const barW = host.offsetWidth || 280;
    const barH = host.offsetHeight || 34;
    let top = bounds.top - barH - 10;
    if (top < 4) {
      top = bounds.bottom + 10;
    }
    const left = Math.max(4, Math.min(bounds.right - barW, w - barW - 4));
    host.style.left = `${left}px`;
    host.style.top = `${Math.max(4, Math.min(top, h - barH - 4))}px`;
  }

  private drawShape(
    layer: SVGSVGElement,
    pane: number,
    drawing: Drawing,
    selected: boolean,
    interactive: boolean,
    w: number,
  ): void {
    const mark = (base: string): string => (selected ? `${base} is-selected` : base);
    const color = colorOf(drawing);
    const locked = drawing.locked === true;
    const dash = dashOf(drawing);
    const strokeWidth = Math.min(4, widthOf(drawing)) + (selected ? 0.4 : 0);
    const lineStyle = {
      stroke: color,
      'stroke-width': strokeWidth,
      'stroke-dasharray': dashArray(dash),
    };
    if (drawing.type === 'trend') {
      const a = this.toScreen(pane, drawing.a);
      const b = this.toScreen(pane, drawing.b);
      if (!a || !b) {
        return;
      }
      layer.append(svgEl('line', { class: mark('draw-shape'), x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...lineStyle }));
      layer.append(svgEl('circle', { class: mark('draw-point'), cx: a.x, cy: a.y, r: 4, fill: color }));
      layer.append(svgEl('circle', { class: mark('draw-point'), cx: b.x, cy: b.y, r: 4, fill: color }));
      if (interactive) {
        const hit = svgEl('line', { class: 'draw-hit', x1: a.x, y1: a.y, x2: b.x, y2: b.y });
        this.bindShape(hit, pane, drawing.id, locked);
        layer.append(hit);
      }
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, [
          { x: a.x, y: a.y, index: 0 },
          { x: b.x, y: b.y, index: 1 },
        ]);
      }
      return;
    }
    if (drawing.type === 'rect') {
      const a = this.toScreen(pane, drawing.a);
      const b = this.toScreen(pane, drawing.b);
      if (!a || !b) {
        return;
      }
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const width = Math.abs(a.x - b.x);
      const height = Math.abs(a.y - b.y);
      layer.append(
        svgEl('rect', {
          class: mark('draw-fill'),
          x,
          y,
          width,
          height,
          fill: hexToRgba(color, 0.14),
        }),
      );
      layer.append(svgEl('rect', { class: mark('draw-shape'), x, y, width, height, ...lineStyle }));
      if (interactive) {
        const hit = svgEl('rect', { class: 'draw-hit-rect', x, y, width, height });
        this.bindShape(hit, pane, drawing.id, locked);
        layer.append(hit);
      }
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, [
          { x: a.x, y: a.y, index: 0 },
          { x: b.x, y: b.y, index: 1 },
        ]);
      }
      return;
    }
    if (drawing.type === 'hline') {
      const y = this.screenY(pane, drawing.price);
      if (y === null) {
        return;
      }
      layer.append(svgEl('line', { class: mark('draw-shape'), x1: 0, y1: y, x2: w, y2: y, ...lineStyle }));
      const label = drawing.price.toFixed(2);
      const boxW = textWidth(label, 10.5) + 12;
      const boxX = Math.max(4, w - 70 - boxW);
      const boxY = Math.max(2, y - 9);
      layer.append(
        svgEl('rect', {
          class: mark('draw-price-tag'),
          x: boxX,
          y: boxY,
          width: boxW,
          height: 17,
          rx: 3,
          fill: color,
        }),
      );
      const text = svgEl('text', {
        class: 'draw-price-tag-text',
        x: boxX + 6,
        y: boxY + 12.5,
        fill: contrastInk(color),
      });
      text.textContent = label;
      layer.append(text);
      if (interactive) {
        const hit = svgEl('line', { class: 'draw-hit', x1: 0, y1: y, x2: w, y2: y });
        this.bindShape(hit, pane, drawing.id, locked);
        layer.append(hit);
      }
      return;
    }
    if (drawing.type === 'path') {
      const pts: Array<{ x: number; y: number; index: number }> = [];
      drawing.points.forEach((pt, index) => {
        const s = this.toScreen(pane, pt);
        if (s) {
          pts.push({ x: s.x, y: s.y, index });
        }
      });
      if (pts.length < 2) {
        return;
      }
      const coords = pts.map((p) => `${p.x},${p.y}`).join(' ');
      layer.append(svgEl('polyline', { class: mark('draw-shape'), points: coords, ...lineStyle }));
      for (const p of pts) {
        layer.append(svgEl('circle', { class: mark('draw-point'), cx: p.x, cy: p.y, r: 3, fill: color }));
      }
      if (interactive) {
        const hit = svgEl('polyline', { class: 'draw-hit', points: coords });
        this.bindShape(hit, pane, drawing.id, locked);
        layer.append(hit);
      }
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, pts);
      }
      return;
    }
    if (drawing.type === 'fibext') {
      const a = this.toScreen(pane, drawing.a);
      const b = this.toScreen(pane, drawing.b);
      const c = this.toScreen(pane, drawing.c);
      if (!a || !b || !c) {
        return;
      }
      const guide = {
        class: mark('draw-shape'),
        stroke: color,
        'stroke-width': strokeWidth,
        opacity: 0.75,
      };
      layer.append(
        svgEl('line', { ...guide, x1: a.x, y1: a.y, x2: b.x, y2: b.y, 'stroke-dasharray': '4 4' }),
      );
      layer.append(
        svgEl('line', {
          ...guide,
          x1: b.x,
          y1: b.y,
          x2: c.x,
          y2: c.y,
          'stroke-dasharray': dashArray(dash),
        }),
      );
      layer.append(svgEl('circle', { class: mark('draw-point'), cx: a.x, cy: a.y, r: 3.5, fill: color }));
      layer.append(svgEl('circle', { class: mark('draw-point'), cx: b.x, cy: b.y, r: 3.5, fill: color }));
      layer.append(svgEl('circle', { class: mark('draw-point'), cx: c.x, cy: c.y, r: 3.5, fill: color }));
      const right = this.plotRight(pane, w);
      const x1 = c.x;
      const x2 = Math.max(right, c.x + 80);
      for (const level of FIB_LEVELS) {
        const price = this.fibPrice(drawing.a, drawing.b, drawing.c, level);
        const y = this.screenY(pane, price);
        if (y === null) {
          continue;
        }
        layer.append(svgEl('line', { class: mark('draw-shape'), x1, y1: y, x2, y2: y, ...lineStyle }));
        const label = svgEl('text', {
          class: 'draw-fib-label',
          x: Math.min(right - 6, x2 - 6),
          y: y - 4,
          'text-anchor': 'end',
          fill: color,
        });
        label.textContent = `${level} (${price.toFixed(2)})`;
        layer.append(label);
        if (interactive) {
          const hit = svgEl('line', { class: 'draw-hit', x1, y1: y, x2, y2: y });
          this.bindShape(hit, pane, drawing.id, locked);
          layer.append(hit);
        }
      }
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, [
          { x: a.x, y: a.y, index: 0 },
          { x: b.x, y: b.y, index: 1 },
          { x: c.x, y: c.y, index: 2 },
        ]);
      }
      return;
    }
    if (drawing.type === 'channel') {
      const a = this.toScreen(pane, drawing.a);
      const b = this.toScreen(pane, drawing.b);
      const c = this.toScreen(pane, drawing.c);
      const dt = drawing.b.time - drawing.a.time;
      const dp = drawing.b.price - drawing.a.price;
      const c2 = this.toScreen(pane, { time: drawing.c.time + dt, price: drawing.c.price + dp });
      if (!a || !b || !c || !c2) {
        return;
      }
      const d = `M${a.x} ${a.y}L${b.x} ${b.y}L${c2.x} ${c2.y}L${c.x} ${c.y}Z`;
      layer.append(svgEl('path', { class: mark('draw-fill'), d, fill: hexToRgba(color, 0.12) }));
      layer.append(svgEl('line', { class: mark('draw-shape'), x1: a.x, y1: a.y, x2: b.x, y2: b.y, ...lineStyle }));
      layer.append(svgEl('line', { class: mark('draw-shape'), x1: c.x, y1: c.y, x2: c2.x, y2: c2.y, ...lineStyle }));
      for (const p of [a, b, c, c2]) {
        layer.append(svgEl('circle', { class: mark('draw-point'), cx: p.x, cy: p.y, r: 3.5, fill: color }));
      }
      if (interactive) {
        const hitArea = svgEl('path', { class: 'draw-hit-rect', d });
        this.bindShape(hitArea, pane, drawing.id, locked);
        layer.append(hitArea);
        for (const seg of [
          [a, b],
          [c, c2],
        ]) {
          const hit = svgEl('line', {
            class: 'draw-hit',
            x1: seg[0].x,
            y1: seg[0].y,
            x2: seg[1].x,
            y2: seg[1].y,
          });
          this.bindShape(hit, pane, drawing.id, locked);
          layer.append(hit);
        }
      }
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, [
          { x: a.x, y: a.y, index: 0 },
          { x: b.x, y: b.y, index: 1 },
          { x: c.x, y: c.y, index: 2 },
        ]);
      }
      return;
    }
    if (drawing.type === 'midbox') {
      const a = this.toScreen(pane, drawing.a);
      const b = this.toScreen(pane, drawing.b);
      if (!a || !b) {
        return;
      }
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const width = Math.abs(a.x - b.x);
      const height = Math.abs(a.y - b.y);
      layer.append(
        svgEl('rect', {
          class: mark('draw-fill'),
          x,
          y,
          width,
          height,
          fill: hexToRgba(color, 0.14),
        }),
      );
      layer.append(svgEl('rect', { class: mark('draw-shape'), x, y, width, height, ...lineStyle }));
      const midY = (a.y + b.y) / 2;
      layer.append(
        svgEl('line', {
          class: mark('draw-shape'),
          x1: x,
          y1: midY,
          x2: x + width,
          y2: midY,
          stroke: color,
          'stroke-width': Math.max(1, strokeWidth - 0.3),
          'stroke-dasharray': '6 4',
        }),
      );
      if (interactive) {
        const hit = svgEl('rect', { class: 'draw-hit-rect', x, y, width, height });
        this.bindShape(hit, pane, drawing.id, locked);
        layer.append(hit);
      }
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, [
          { x: a.x, y: a.y, index: 0 },
          { x: b.x, y: b.y, index: 1 },
        ]);
      }
      return;
    }
    if (drawing.type === 'vwap') {
      const raw = this.vwapPoints(pane, drawing.a.time);
      const pts: Array<{ x: number; y: number }> = [];
      for (const pt of raw) {
        const s = this.toScreen(pane, pt);
        if (s) {
          pts.push(s);
        }
      }
      if (pts.length === 0) {
        return;
      }
      const lastPrice = raw[raw.length - 1].price;
      if (pts.length >= 2) {
        const coords = pts.map((p) => `${p.x},${p.y}`).join(' ');
        layer.append(svgEl('polyline', { class: mark('draw-shape'), points: coords, ...lineStyle }));
        if (interactive) {
          const hit = svgEl('polyline', { class: 'draw-hit', points: coords });
          this.bindShape(hit, pane, drawing.id, locked);
          layer.append(hit);
        }
      }
      const first = pts[0];
      const last = pts[pts.length - 1];
      layer.append(svgEl('circle', { class: mark('draw-point'), cx: first.x, cy: first.y, r: 3.5, fill: color }));
      const labelText = `VWAP ${lastPrice.toFixed(2)}`;
      const right = this.plotRight(pane, w);
      const fitsRight = last.x + 6 + textWidth(labelText, 10.5) <= right - 4;
      const label = svgEl('text', {
        class: mark('draw-fib-label'),
        x: fitsRight ? last.x + 6 : Math.max(4, Math.min(last.x - 6, right - 6)),
        y: last.y - 6,
        'text-anchor': fitsRight ? 'start' : 'end',
        fill: color,
      });
      label.textContent = labelText;
      layer.append(label);
      if (selected && interactive && !locked) {
        this.addHandles(layer, pane, drawing.id, color, [
          { x: first.x, y: first.y, index: 0 },
        ]);
      }
      return;
    }
    if (drawing.type === 'text') {
      const a = this.toScreen(pane, drawing.a);
      if (!a) {
        return;
      }
      const text = svgEl('text', {
        class: mark('draw-text'),
        x: a.x + 4,
        y: a.y - 4,
        fill: color,
      });
      text.textContent = drawing.text;
      if (interactive) {
        this.bindShape(text, pane, drawing.id, locked);
      }
      layer.append(text);
    }
  }

  /** 图表绘图区右边界（不含右侧价格轴）。 */
  private plotRight(pane: number, w: number): number {
    const series = this.opts.hosts[pane]?.getSeries();
    const scaleWidth = series ? num(series.priceScale().width()) : null;
    if (scaleWidth === null || scaleWidth <= 0) {
      return w;
    }
    return Math.max(40, w - scaleWidth);
  }

  private screenY(pane: number, price: number): number | null {
    const series = this.opts.hosts[pane]?.getSeries();
    if (!series) {
      return null;
    }
    return num(series.priceToCoordinate(price));
  }

  private drawDraft(layer: SVGSVGElement, pane: number, draft: Draft, w: number, h: number): void {
    const first = draft.points[0];
    if (!first) {
      return;
    }
    if (draft.tool === 'ruler') {
      this.drawMeasure(layer, pane, first, draft.b, true, w, h);
      return;
    }
    if (draft.tool === 'path') {
      const pts: Array<{ x: number; y: number }> = [];
      for (const pt of [...draft.points, draft.b]) {
        const s = this.toScreen(pane, pt);
        if (s) {
          pts.push(s);
        }
      }
      if (pts.length >= 2) {
        layer.append(
          svgEl('polyline', {
            class: 'draw-preview',
            points: pts.map((p) => `${p.x},${p.y}`).join(' '),
          }),
        );
      }
      for (const p of pts.slice(0, -1)) {
        layer.append(svgEl('circle', { class: 'draw-point', cx: p.x, cy: p.y, r: 3 }));
      }
      layer.append(svgEl('circle', { class: 'draw-point', cx: pts[pts.length - 1]?.x, cy: pts[pts.length - 1]?.y, r: 4 }));
      const hint = svgEl('text', { class: 'draw-hint', x: 10, y: h - 10 });
      hint.textContent = `路径：已选 ${draft.points.length} 点，双击或回车结束，Esc 取消`;
      layer.append(hint);
      return;
    }
    if (draft.tool === 'fibext' || draft.tool === 'channel') {
      const a = this.toScreen(pane, first);
      const b = this.toScreen(pane, draft.b);
      if (!a || !b) {
        return;
      }
      const second = draft.points[1];
      if (!second) {
        layer.append(
          svgEl('line', { class: 'draw-preview', x1: a.x, y1: a.y, x2: b.x, y2: b.y }),
        );
        layer.append(svgEl('circle', { class: 'draw-point', cx: a.x, cy: a.y, r: 4 }));
        layer.append(svgEl('circle', { class: 'draw-point', cx: b.x, cy: b.y, r: 4 }));
        return;
      }
      const temp: Drawing =
        draft.tool === 'fibext'
          ? { id: 'draft', type: 'fibext', a: first, b: second, c: draft.b, color: DEFAULT_COLOR.fibext }
          : { id: 'draft', type: 'channel', a: first, b: second, c: draft.b, color: DEFAULT_COLOR.channel };
      this.drawShape(layer, pane, temp, false, false, w);
      const hint = svgEl('text', { class: 'draw-hint', x: 10, y: h - 10 });
      hint.textContent =
        draft.tool === 'fibext'
          ? '趋势斐波那契扩展：点击第三个点确定位置，Esc 取消'
          : '平行通道：点击第三个点确定通道宽度，Esc 取消';
      layer.append(hint);
      return;
    }
    const a = this.toScreen(pane, first);
    const b = this.toScreen(pane, draft.b);
    if (!a || !b) {
      return;
    }
    if (draft.tool === 'trend') {
      layer.append(svgEl('line', { class: 'draw-preview', x1: a.x, y1: a.y, x2: b.x, y2: b.y }));
      layer.append(svgEl('circle', { class: 'draw-point', cx: a.x, cy: a.y, r: 4 }));
      layer.append(svgEl('circle', { class: 'draw-point', cx: b.x, cy: b.y, r: 4 }));
      return;
    }
    if (draft.tool === 'rect' || draft.tool === 'midbox') {
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const width = Math.abs(a.x - b.x);
      const height = Math.abs(a.y - b.y);
      layer.append(svgEl('rect', { class: 'draw-preview-fill', x, y, width, height }));
      layer.append(svgEl('rect', { class: 'draw-preview', x, y, width, height }));
    }
  }

  private drawMeasure(
    layer: SVGSVGElement,
    pane: number,
    a: DrawingPoint,
    b: DrawingPoint,
    preview: boolean,
    w: number,
    h: number,
  ): void {
    const pa = this.toScreen(pane, a);
    const pb = this.toScreen(pane, b);
    if (!pa || !pb) {
      return;
    }
    const diff = b.price - a.price;
    const up = diff >= 0;
    const color = up ? '#26a69a' : '#ef5350';
    layer.append(
      svgEl('line', {
        class: 'draw-measure-line',
        x1: pa.x,
        y1: pa.y,
        x2: pb.x,
        y2: pb.y,
        stroke: color,
        'stroke-width': preview ? 1.3 : 1.7,
        'stroke-dasharray': preview ? '4 3' : 'none',
      }),
    );
    layer.append(svgEl('circle', { cx: pa.x, cy: pa.y, r: 3.6, fill: color }));
    layer.append(svgEl('circle', { cx: pb.x, cy: pb.y, r: 3.6, fill: color }));

    const pct = a.price !== 0 ? (diff / a.price) * 100 : 0;
    const bars = this.opts.hosts[pane]?.getBars() ?? [];
    const la = logicalFromTime(bars, a.time);
    const lb = logicalFromTime(bars, b.time);
    const barCount = la !== null && lb !== null ? Math.round(Math.abs(lb - la)) : 0;
    const lines = [
      `${up ? '+' : '−'}${Math.abs(diff).toFixed(2)} (${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%)`,
      `${barCount} 根 · ${formatDuration(b.time - a.time)}`,
    ];
    const boxW = Math.max(...lines.map((line) => textWidth(line))) + 16;
    const boxH = 37;
    let boxX = (pa.x + pb.x) / 2 + 14;
    let boxY = Math.min(pa.y, pb.y) - boxH - 10;
    boxX = Math.max(4, Math.min(boxX, w - boxW - 4));
    boxY = Math.max(4, Math.min(boxY, h - boxH - 4));
    layer.append(svgEl('rect', { class: 'draw-label-bg', x: boxX, y: boxY, width: boxW, height: boxH, rx: 5 }));
    const text = svgEl('text', { class: 'draw-label', x: boxX + 8, y: boxY + 14 });
    lines.forEach((line, index) => {
      const span = svgEl('tspan', { x: boxX + 8, dy: index === 0 ? 0 : 15 });
      span.textContent = line;
      text.append(span);
    });
    layer.append(text);
  }
}
