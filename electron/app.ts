import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { MarketStore, normalizeSymbol } from './market-store.js';
import type { BarRow, StoreState } from './market-store.js';
import { UsMarketData } from './us-market.js';
import type { ProviderStatus } from './us-market.js';
import { CryptoMarketData } from './crypto-market.js';
import { CnMarketData } from './cn-market.js';
import { AiTranslator } from './ai.js';

export interface AppState extends StoreState {
  provider: ProviderStatus;
}

type ActionResult = { ok: true; state: AppState } | { ok: false; error: string };
type BarsResult = { ok: true; bars: BarRow[] } | { ok: false; error: string };

let store: MarketStore | null = null;
let usMarket: UsMarketData | null = null;
let cryptoMarket: CryptoMarketData | null = null;
let cnMarket: CnMarketData | null = null;
let ai: AiTranslator | null = null;
let handlersRegistered = false;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function providerStatus(): ProviderStatus {
  const market = store?.state().activeMarket;
  if (market === 'crypto') {
    return cryptoMarket?.status() ?? { state: 'idle', text: '', hint: '', liveSymbols: [], maxLive: 30 };
  }
  if (market === 'cn') {
    return cnMarket?.status() ?? { state: 'idle', text: '', hint: '', liveSymbols: [], maxLive: 50 };
  }
  return usMarket?.status() ?? { state: 'idle', text: '', hint: '', liveSymbols: [], maxLive: 30 };
}

function toResult(action: () => StoreState): ActionResult {
  try {
    return { ok: true, state: { ...action(), provider: providerStatus() } };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

function getStore(): MarketStore {
  if (!store) {
    throw new Error('数据存储还没有初始化。');
  }
  return store;
}

function registerIpc(): void {
  if (handlersRegistered) {
    return;
  }
  handlersRegistered = true;
  ipcMain.handle('kchart:get-state', () => toResult(() => getStore().state()));
  ipcMain.handle('kchart:switch-market', (_event, market: unknown) =>
    toResult(() => {
      const before = getStore().state().activeMarket;
      const next = getStore().switchMarket(market);
      if (before === 'us' && next.activeMarket !== 'us') {
        usMarket?.stop();
      }
      if (before === 'crypto' && next.activeMarket !== 'crypto') {
        cryptoMarket?.stop();
      }
      if (before === 'cn' && next.activeMarket !== 'cn') {
        cnMarket?.stop();
      }
      if (before !== 'us' && next.activeMarket === 'us') {
        usMarket?.start();
      }
      if (before !== 'crypto' && next.activeMarket === 'crypto') {
        cryptoMarket?.start();
      }
      if (before !== 'cn' && next.activeMarket === 'cn') {
        cnMarket?.start();
      }
      return next;
    }),
  );
  ipcMain.handle('kchart:add-symbol', (_event, payload: unknown) => {
    const data = (payload ?? {}) as { symbol?: unknown; name?: unknown };
    return toResult(() => {
      const symbol = normalizeSymbol(data.symbol);
      const next = getStore().addSymbol(symbol, data.name);
      if (next.activeMarket === 'us') {
        usMarket?.onSymbolAdded(symbol);
      } else if (next.activeMarket === 'crypto') {
        cryptoMarket?.onSymbolAdded(symbol);
      } else if (next.activeMarket === 'cn') {
        cnMarket?.onSymbolAdded(symbol);
      }
      return next;
    });
  });
  ipcMain.handle('kchart:remove-symbol', (_event, symbol: unknown) =>
    toResult(() => {
      const normalized = normalizeSymbol(symbol);
      const next = getStore().removeSymbol(normalized);
      if (next.activeMarket === 'us') {
        usMarket?.onSymbolRemoved(normalized);
      } else if (next.activeMarket === 'crypto') {
        cryptoMarket?.onSymbolRemoved(normalized);
      } else if (next.activeMarket === 'cn') {
        cnMarket?.onSymbolRemoved(normalized);
      }
      return next;
    }),
  );
  ipcMain.handle('kchart:set-visible-panes', (_event, panes: unknown) => {
    const list: Array<{ symbol: string; timeframe: string }> = [];
    if (Array.isArray(panes)) {
      for (const item of panes.slice(0, 50)) {
        const pane = (item ?? {}) as { symbol?: unknown; timeframe?: unknown };
        if (typeof pane.symbol === 'string' && typeof pane.timeframe === 'string') {
          list.push({ symbol: pane.symbol, timeframe: pane.timeframe });
        }
      }
    }
    const symbols = [...new Set(list.map((pane) => pane.symbol))];
    const market = getStore().state().activeMarket;
    if (market === 'crypto') {
      cryptoMarket?.setVisibleSymbols(symbols);
    } else if (market === 'cn') {
      cnMarket?.setVisiblePanes(list);
    }
  });
  ipcMain.handle('kchart:provider-reconnect', () =>
    toResult(() => {
      const current = getStore().state();
      if (current.activeMarket === 'us') {
        usMarket?.reload();
      } else if (current.activeMarket === 'crypto') {
        cryptoMarket?.reload();
      } else if (current.activeMarket === 'cn') {
        cnMarket?.reload();
      }
      return getStore().state();
    }),
  );
  ipcMain.handle('kchart:ai-status', () => ai?.status() ?? { configured: false, text: '还没有配置 AI 接口' });
  ipcMain.handle('kchart:ai-translate', (_event, pine: unknown) => {
    if (!ai) {
      return { ok: false, error: 'AI 翻译还没有初始化。' };
    }
    if (typeof pine !== 'string') {
      return { ok: false, error: 'Pine 代码格式不对。' };
    }
    return ai.translate(pine);
  });
  ipcMain.handle('kchart:get-bars', (_event, symbol: unknown, timeframe: unknown): BarsResult => {
    try {
      const normalized = normalizeSymbol(symbol);
      const tf = typeof timeframe === 'string' && timeframe ? timeframe : '1m';
      // A 股 5 分钟图包含 Baostock 长期历史，最多返回 6 万根；其他周期仍为 5000 根。
      const limit = tf === '5m' ? 60_000 : 5000;
      return { ok: true, bars: getStore().getBars(normalized, tf, limit) };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  });
}

export interface StartOptions {
  show?: boolean;
}

export function startApp(options: StartOptions = {}): BrowserWindow {
  if (!store) {
    const dataDir = process.env.KCHART_DATA_DIR || path.join(app.getPath('userData'), 'data');
    const created = new MarketStore(dataDir);
    created.init();
    store = created;
    usMarket = new UsMarketData(created, dataDir, broadcast);
    cryptoMarket = new CryptoMarketData(created, broadcast);
    cnMarket = new CnMarketData(created, broadcast);
    ai = new AiTranslator(dataDir);
    if (created.state().activeMarket === 'us') {
      usMarket.start();
    } else if (created.state().activeMarket === 'crypto') {
      cryptoMarket.start();
    } else if (created.state().activeMarket === 'cn') {
      cnMarket.start();
    }
  }
  registerIpc();

  const win = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 1024,
    minHeight: 640,
    show: options.show ?? true,
    backgroundColor: '#0b1220',
    autoHideMenuBar: true,
    title: 'KChart',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  // 窗口最小化或隐藏时停掉加密和 A 股实时订阅，恢复后再订阅。
  const setWindowVisible = (visible: boolean): void => {
    cryptoMarket?.setWindowVisible(visible);
    cnMarket?.setWindowVisible(visible);
  };
  win.on('minimize', () => setWindowVisible(false));
  win.on('hide', () => setWindowVisible(false));
  win.on('restore', () => setWindowVisible(true));
  win.on('show', () => setWindowVisible(true));

  const devUrl = process.env.KCHART_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
  return win;
}

export function closeStore(): void {
  usMarket?.stop();
  usMarket = null;
  cryptoMarket?.stop();
  cryptoMarket = null;
  cnMarket?.stop();
  cnMarket = null;
  if (store) {
    store.close();
    store = null;
  }
}
