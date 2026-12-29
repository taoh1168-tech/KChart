import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { MarketStore, normalizeSymbol } from './market-store.js';
import type { BarRow, StoreState } from './market-store.js';
import { UsMarketData } from './us-market.js';
import type { ProviderStatus } from './us-market.js';

export interface AppState extends StoreState {
  provider: ProviderStatus;
}

type ActionResult = { ok: true; state: AppState } | { ok: false; error: string };
type BarsResult = { ok: true; bars: BarRow[] } | { ok: false; error: string };

let store: MarketStore | null = null;
let usMarket: UsMarketData | null = null;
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
      if (before !== 'us' && next.activeMarket === 'us') {
        usMarket?.start();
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
      }
      return next;
    }),
  );
  ipcMain.handle('kchart:provider-reconnect', () =>
    toResult(() => {
      const current = getStore().state();
      if (current.activeMarket === 'us') {
        usMarket?.reload();
      }
      return getStore().state();
    }),
  );
  ipcMain.handle('kchart:get-bars', (_event, symbol: unknown, timeframe: unknown): BarsResult => {
    try {
      const normalized = normalizeSymbol(symbol);
      const tf = typeof timeframe === 'string' && timeframe ? timeframe : '1m';
      return { ok: true, bars: getStore().getBars(normalized, tf, 5000) };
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
    if (created.state().activeMarket === 'us') {
      usMarket.start();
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
  if (store) {
    store.close();
    store = null;
  }
}
