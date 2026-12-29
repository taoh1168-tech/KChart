/**
 * 自定义指标（AI 翻译生成）的数据模型、本机存储和排序。
 * 每条记录同时保存原始 Pine 源码和生成的 compute 代码。
 */
import { BUILTIN_INDICATORS, sanitizeParamDefs } from './indicators';
import type {
  IndicatorConfig,
  IndicatorDef,
  IndicatorParam,
  IndicatorPane,
} from './indicators';

export const CUSTOM_STORAGE_KEY = 'kchart.indicators.v1';
export const MAX_CUSTOM_INDICATORS = 20;
const MAX_PINE_LENGTH = 40_000;
const MAX_CODE_LENGTH = 60_000;
const MAX_NAME_LENGTH = 40;
const ID_RE = /^custom_[a-z0-9]{4,24}$/;

export interface CustomIndicator {
  id: string;
  name: string;
  /** 由第一次试算的输出决定：'main' 或 'sub'。 */
  pane: IndicatorPane;
  params: IndicatorParam[];
  /** 原始 Pine 源码。 */
  pine: string;
  /** AI 生成的 compute(bars, params, ta) 代码。 */
  code: string;
  createdAt: string;
  model: string;
}

/** 数据层给指标图层用的统一描述（内置或自定义）。 */
export interface IndicatorSource {
  id: string;
  pane: IndicatorPane;
  params: IndicatorParam[];
  /** 自定义指标的代码版本（代码+参数摘要），内置为空。 */
  rev: string;
  builtin?: IndicatorDef;
  custom?: CustomIndicator;
}

function textHash(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

/** 代码或参数变化后版本会变，指标图层据此决定是否重建。 */
/** 从生成代码的注释里取出 AI 标记的“已跳过”说明。 */
export function skippedNotes(code: string): string[] {
  const out: string[] = [];
  for (const line of code.split(/\r?\n/)) {
    const m = line.match(/^\s*\/\/\s*已跳过\s*[:：]\s*(.+)$/);
    if (m && m[1].trim()) {
      out.push(m[1].trim());
    }
  }
  return out;
}

export function customRev(item: CustomIndicator): string {
  const paramText = item.params.map((p) => `${p.key}:${p.min}:${p.max}:${p.step}:${p.default}`).join(',');
  return `${item.code.length}-${textHash(item.code)}-${textHash(paramText)}`;
}

export function parseCustomIndicators(raw: unknown): CustomIndicator[] {
  const out: CustomIndicator[] = [];
  if (!Array.isArray(raw)) {
    return out;
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_INDICATORS) {
      break;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    if (!ID_RE.test(id) || seen.has(id)) {
      continue;
    }
    const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, MAX_NAME_LENGTH) : '';
    const pane = r.pane === 'main' || r.pane === 'sub' ? r.pane : null;
    const pine = typeof r.pine === 'string' ? r.pine : '';
    const code = typeof r.code === 'string' ? r.code : '';
    if (!name || !pane || !code.trim() || code.length > MAX_CODE_LENGTH || pine.length > MAX_PINE_LENGTH) {
      continue;
    }
    seen.add(id);
    out.push({
      id,
      name,
      pane,
      params: sanitizeParamDefs(r.params),
      pine,
      code,
      createdAt: typeof r.createdAt === 'string' ? r.createdAt.slice(0, 40) : '',
      model: typeof r.model === 'string' ? r.model.slice(0, 60) : '',
    });
  }
  return out;
}

export function loadCustomIndicators(): CustomIndicator[] {
  try {
    const raw = localStorage.getItem(CUSTOM_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    return parseCustomIndicators(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveCustomIndicators(list: CustomIndicator[]): void {
  try {
    localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM_INDICATORS)));
  } catch {
    // 写不进去时只在本次运行内生效。
  }
}

export function newCustomId(existing: CustomIndicator[]): string {
  const used = new Set(existing.map((item) => item.id));
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let suffix = '';
    for (let i = 0; i < 4; i += 1) {
      suffix += chars[Math.floor(Math.random() * chars.length)];
    }
    const id = `custom_${Date.now().toString(36)}${suffix}`;
    if (!used.has(id)) {
      return id;
    }
  }
  return `custom_${Date.now().toString(36)}`;
}

/** 从 Pine 的 indicator("名字") 或 strategy("名字") 里取指标名，取不到时用 fallback。 */
export function indicatorNameFromPine(pine: string, fallback: string): string {
  const match = pine.match(/^\s*(?:indicator|strategy)\s*\(\s*["']([^"'\r\n]{1,40})["']/m);
  const name = match ? match[1].trim() : '';
  return name ? name.slice(0, MAX_NAME_LENGTH) : fallback.slice(0, MAX_NAME_LENGTH);
}

/** 按显示顺序列出当前开启的指标：先内置，后自定义。 */
export function buildIndicatorSources(
  config: IndicatorConfig,
  customs: CustomIndicator[],
): IndicatorSource[] {
  const out: IndicatorSource[] = [];
  for (const def of BUILTIN_INDICATORS) {
    if (Object.prototype.hasOwnProperty.call(config, def.id)) {
      out.push({ id: def.id, pane: def.pane, params: def.params, rev: '', builtin: def });
    }
  }
  for (const item of customs) {
    if (Object.prototype.hasOwnProperty.call(config, item.id)) {
      out.push({
        id: item.id,
        pane: item.pane,
        params: item.params,
        rev: customRev(item),
        custom: item,
      });
    }
  }
  return out;
}
