interface MarketInfo {
  id: string;
  label: string;
  file: string;
}

interface SymbolRow {
  symbol: string;
  name: string;
  addedAt: string;
}

interface ProviderStatus {
  state: string;
  text: string;
  hint: string;
  liveSymbols: string[];
  maxLive: number;
}

interface StoreState {
  activeMarket: string;
  dbPath: string;
  symbols: SymbolRow[];
  markets: MarketInfo[];
  provider: ProviderStatus;
}

interface BarRow {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source: string;
}

type KChartResult = { ok: true; state: StoreState } | { ok: false; error: string };
type BarsResult = { ok: true; bars: BarRow[] } | { ok: false; error: string };

interface BarEvent {
  symbol: string;
  bar: BarRow;
}

interface BarsRefreshedEvent {
  symbol: string;
}

interface AiStatusResult {
  configured: boolean;
  text: string;
}

type AiTranslateResult = { ok: true; code: string; model: string } | { ok: false; error: string };

interface KChartBridge {
  getState(): Promise<KChartResult>;
  switchMarket(market: string): Promise<KChartResult>;
  addSymbol(symbol: string, name: string): Promise<KChartResult>;
  removeSymbol(symbol: string): Promise<KChartResult>;
  getBars(symbol: string, timeframe: string): Promise<BarsResult>;
  reconnectProvider(): Promise<KChartResult>;
  setVisiblePanes(panes: Array<{ symbol: string; timeframe: string }>): Promise<void>;
  aiStatus(): Promise<AiStatusResult>;
  translatePine(pine: string): Promise<AiTranslateResult>;
  onBar(callback: (payload: BarEvent) => void): () => void;
  onBarsRefreshed(callback: (payload: BarsRefreshedEvent) => void): () => void;
  onProviderStatus(callback: (payload: ProviderStatus) => void): () => void;
  onSymbolNames(callback: (payload: Record<string, string>) => void): () => void;
}

interface Window {
  kchart: KChartBridge;
}
