import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { ProviderStatus } from './us-market.js';

interface BarPayload {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source: string;
}

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('kchart', {
  getState: () => ipcRenderer.invoke('kchart:get-state'),
  switchMarket: (market: string) => ipcRenderer.invoke('kchart:switch-market', market),
  addSymbol: (symbol: string, name: string) => ipcRenderer.invoke('kchart:add-symbol', { symbol, name }),
  removeSymbol: (symbol: string) => ipcRenderer.invoke('kchart:remove-symbol', symbol),
  getBars: (symbol: string, timeframe: string) => ipcRenderer.invoke('kchart:get-bars', symbol, timeframe),
  reconnectProvider: () => ipcRenderer.invoke('kchart:provider-reconnect'),
  setVisiblePanes: (panes: Array<{ symbol: string; timeframe: string }>) =>
    ipcRenderer.invoke('kchart:set-visible-panes', panes),
  aiStatus: () => ipcRenderer.invoke('kchart:ai-status'),
  translatePine: (pine: string) => ipcRenderer.invoke('kchart:ai-translate', pine),
  onBar: (callback: (payload: { symbol: string; bar: BarPayload }) => void) => subscribe('kchart:bar', callback),
  onBarsRefreshed: (callback: (payload: { symbol: string }) => void) =>
    subscribe('kchart:bars-refreshed', callback),
  onProviderStatus: (callback: (payload: ProviderStatus) => void) =>
    subscribe('kchart:provider-status', callback),
  onSymbolNames: (callback: (payload: Record<string, string>) => void) =>
    subscribe('kchart:symbol-names', callback),
});
