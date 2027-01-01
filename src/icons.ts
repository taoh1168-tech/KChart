function svg(inner: string, size: number, viewBox = '0 0 28 28'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${viewBox}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
}

const FRAME = '<rect x="3.5" y="3.5" width="21" height="21" rx="4"/>';

export type LayoutId =
  | 'one'
  | 'two-col'
  | 'two-row'
  | 'three-col'
  | 'three-row'
  | 'three-left'
  | 'three-right'
  | 'three-top'
  | 'three-bottom';

export function layoutIcon(layout: string, size = 24): string {
  switch (layout) {
    case 'two-col':
      return svg(`${FRAME}<path d="M14 3.5v21"/>`, size);
    case 'two-row':
      return svg(`${FRAME}<path d="M3.5 14h21"/>`, size);
    case 'three-col':
      return svg(`${FRAME}<path d="M10.5 3.5v21M17.5 3.5v21"/>`, size);
    case 'three-row':
      return svg(`${FRAME}<path d="M3.5 10.5h21M3.5 17.5h21"/>`, size);
    case 'three-left':
      return svg(`${FRAME}<path d="M17 3.5v21M17 14h7.5"/>`, size);
    case 'three-right':
      return svg(`${FRAME}<path d="M11 3.5v21M3.5 14H11"/>`, size);
    case 'three-top':
      return svg(`${FRAME}<path d="M3.5 17h21M14 17v7.5"/>`, size);
    case 'three-bottom':
      return svg(`${FRAME}<path d="M3.5 11h21M14 3.5V11"/>`, size);
    default:
      return svg(FRAME, size);
  }
}

export const UI_ICONS = {
  sidebar: svg('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>', 20, '0 0 24 24'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>', 15, '0 0 24 24'),
  trash: svg('<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>', 15, '0 0 24 24'),
  toLatest: svg('<path d="M5 12h13M13 6l6 6-6 6"/>', 18, '0 0 24 24'),
};

export interface ToolDef {
  id: string;
  label: string;
  icon: string;
  enabled: boolean;
}

export const TOOLS: ToolDef[] = [
  {
    id: 'cursor',
    label: '光标',
    enabled: true,
    icon: svg('<path d="M6 3.5l12 8.2-5.3 1.3 2.9 5.4-2.3 1.2-2.9-5.4L6 18.5z"/>', 20, '0 0 24 24'),
  },
  {
    id: 'crosshair',
    label: '十字线',
    enabled: true,
    icon: svg('<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/>', 20, '0 0 24 24'),
  },
  {
    id: 'trend',
    label: '趋势线',
    enabled: true,
    icon: svg('<path d="M3.5 17l5.5-6 4 3.2L20 6"/><circle cx="3.5" cy="17" r="1.2" fill="currentColor"/><circle cx="20" cy="6" r="1.2" fill="currentColor"/>', 20, '0 0 24 24'),
  },
  {
    id: 'hline',
    label: '水平线',
    enabled: true,
    icon: svg('<path d="M3 12h18"/><circle cx="7" cy="12" r="1.6" fill="currentColor"/><circle cx="17" cy="12" r="1.6" fill="currentColor"/>', 20, '0 0 24 24'),
  },
  {
    id: 'rect',
    label: '矩形',
    enabled: true,
    icon: svg('<rect x="4" y="6" width="16" height="12" rx="1.5"/>', 20, '0 0 24 24'),
  },
  {
    id: 'text',
    label: '文字',
    enabled: true,
    icon: svg('<path d="M5 6h14M12 6v13"/>', 20, '0 0 24 24'),
  },
  {
    id: 'ruler',
    label: '测量',
    enabled: true,
    icon: svg('<path d="M4 16.5L16.5 4 20 7.5 7.5 20z"/><path d="M9 14.5l1.8 1.8M12 11.5l1.8 1.8M15 8.5l1.8 1.8"/>', 20, '0 0 24 24'),
  },
  {
    id: 'path',
    label: '路径',
    enabled: true,
    icon: svg('<path d="M4 17l4-6 4 3 4-8 4 5"/><circle cx="4" cy="17" r="1.2" fill="currentColor"/><circle cx="12" cy="14" r="1.2" fill="currentColor"/><circle cx="20" cy="11" r="1.2" fill="currentColor"/>', 20, '0 0 24 24'),
  },
  {
    id: 'fibext',
    label: '趋势斐波那契扩展',
    enabled: true,
    icon: svg('<path d="M3 19l5-7 4 4"/><path d="M13 7h8M13 12h8M13 17h8"/>', 20, '0 0 24 24'),
  },
  {
    id: 'channel',
    label: '平行通道',
    enabled: true,
    icon: svg('<path d="M3 14L14 4M10 20L21 10"/><path d="M3 14l7 6M14 4l7 6"/>', 20, '0 0 24 24'),
  },
  {
    id: 'midbox',
    label: '中线箱体',
    enabled: true,
    icon: svg('<rect x="4" y="5" width="16" height="14" rx="1.5"/><path d="M4 12h16" stroke-dasharray="2.5 2.5"/>', 20, '0 0 24 24'),
  },
  {
    id: 'vwap',
    label: '锚定 VWAP',
    enabled: true,
    icon: svg('<path d="M4 5v15"/><path d="M4 15c3-6 6 3 9-2s5-4 7-6"/>', 20, '0 0 24 24'),
  },
  {
    id: 'magnet',
    label: '磁吸',
    enabled: true,
    icon: svg('<path d="M5 4v8a7 7 0 0014 0V4h-4v8a3 3 0 01-6 0V4z"/>', 20, '0 0 24 24'),
  },
];
