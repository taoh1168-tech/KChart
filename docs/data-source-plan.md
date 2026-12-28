# KChart 数据源方案：美股优先（第一阶段 · 个人自用）与商用迁移

依据：`docs/data-source-research.md`（2026-12-28）。第一阶段定位：只给本人用、不对外分发、不提供下单。总成本 $0，需注册 Alpaca、Tiingo、Massive、Finnhub 的免费账户。

## 1. 阶段一选型总览

| 市场 | 优先级 | 主源 | 补充 / 回补 | 备份 |
|---|---|---|---|---|
| **美股** | **核心** | **Alpaca Basic** | **Tiingo Starter**（实时补充 + 历史校验）、**Massive Basic**（收盘后回补） | **Finnhub 免费层**（只做报价备份） |
| 加密 | 次要 | Binance 公开 WebSocket | — | Bybit 公开 WebSocket |
| A 股 | 次要 | 腾讯 `qt.gtimg.cn` 快照 + Baostock 历史 | — | 新浪快照、东财 `push2his` |

明确不用：**Yahoo Finance（见 2.5）**、Tushare 免费版分钟数据、雪球、任何绕过封禁的抓取、向他人分享数据或 Key。

## 2. 美股（核心）

### 2.1 组合与预算

| 角色 | 源 | 能拿到 | 免费限额 | 用法 |
|---|---|---|---|---|
| 主源 | **Alpaca Basic** | IEX 实时 WebSocket（K 线、成交、报价）；REST 历史 K 线（2016 起） | 200 次/分；WS 最多 30 个代码；历史最近 15 分钟只限 IEX，SIP 需 15 分钟前 | 自选 ≤30 个代码实时看 1 分钟图；REST 回填历史与指标预热 |
| 补充 | **Tiingo Starter** | IEX 1 分钟历史（2017 起）、IEX 实时 WebSocket、“24x5”多场所衍生实时 K 线 | 50 次/时、1000 次/天、500 个代码/月、1 GB/月 | 补充实时 K 线；分批回补和校验；收盘后与 Massive 比对 |
| 回补 | **Massive Basic**（原 Polygon） | 全市场分钟线（自定义 bars），2 年历史；仅收盘数据 | 5 次/分；无 WebSocket、无快照、无逐笔 | 每个交易日美东 20:15 后用全市场分钟线校正当天数据 |
| 备份 | **Finnhub 免费层** | 实时报价、WebSocket 逐笔（50 个代码、1 条连接） | 60 次/分 | 只做报价/逐笔交叉比对；不画 K 线 |
| 可选 | Twelve Data Basic | 美股实时、1 分钟 `time_series` | 8 积分/分、800/天；WS 试用 8 积分 | 小自选临时备用，不作为主源 |

不用来画 1 分钟 K 线的免费源：Alpha Vantage（25 次/天，仅收盘类数据）、EODHD（20 次/天，仅 EOD 与延迟报价）。

### 2.2 各源 1 分钟 K 线的限制

**Alpaca Basic（主源）**
- 实时只有 IEX 单所。IEX 约占全美股票成交量 2.5%。1 分钟 K 线的成交量远低于合并行情，最高/最低价可能漏掉其他交易所的成交，部分分钟可能没有成交。
- WebSocket 最多 30 个代码。自选超过 30 个必须拆分或升级。
- REST 历史 2016 起，200 次/分。最近 15 分钟的全市场 SIP 数据取不到；`feed=sip` 且结束时间早于 15 分钟前可拿全市场历史，最近 15 分钟用 `feed=iex`。
- 升级参考：Algo Trader Plus $99/月 → 全市场实时 SIP、不限 WS 代码、10000 次/分。

**Tiingo Starter（补充）**
- 限额紧：50 次/时、500 个代码/月。1 分钟历史要分批回补，只适合 30 个以内的自选；重复拉取会很快用完额度。
- IEX 历史是单所数据，同样偏薄；Tiingo 会做价格平滑，不等于交易所原始成交。
- “24x5”实时 K 线是多场所“衍生”参考价，不是原始 SIP 逐笔，也不是合并 NBBO。适合看走势和校验，不能当成交价依据。
- 带宽 1 GB/月，分钟线数据量大，避免重复拉取。

**Massive Basic（收盘后回补）**
- 分钟线覆盖全市场（100% 成交），但**只有收盘数据**：美东 20:15 起才能取当天数据，之前请求返回 403。不能用于实时图。
- 历史只有 2 年。更早的 1 分钟历史用 Alpaca（2016 起）或 Tiingo IEX（2017 起）补。
- 5 次/分。收盘后回补 30 个左右代码够用，最好一次请求取一个代码的整天数据。
- 没有 WebSocket、快照、逐笔，也没有实时数据。

**Finnhub 免费层（只做备份）**
- **没有 K 线接口**：`/stock/candle` 只对付费套餐开放，官方确认免费版从未开放。因此不能用于绘制 1 分钟 K 线。
- 只能用 WebSocket 逐笔自己聚合成 1 分钟 K 线：每个 Key 只能开 1 条连接，最多 50 个代码，一条消息可能包含多笔成交。
- 没有历史 1 分钟线：启动时当前分钟没有历史，指标预热没数据；重启后未落库的当前 K 线会丢。
- 若以后需要它的 K 线：Basic $49.99/月，按季收费 $149.97。

**Yahoo Finance（不可用）**：见 2.5。

### 2.3 免费方案的共同限制

1. **免费实时不是合并行情。** 实时数据来自 IEX 单所或衍生价格。1 分钟图的成交量、最高最低价、均线会和 TradingView 或券商不同。界面必须按来源标注：“IEX 单所”“衍生”“延迟 15 分钟”。
2. **没有免费的全市场实时 1 分钟合并行情。** 升级选项：Alpaca Algo Trader Plus $99/月（全市场实时）；Massive Starter $29/月（全市场，延迟 15 分钟）；Massive Advanced $199/月（全市场实时）。
3. **每根 K 线记录来源和复权方式**，例如 `alpaca_iex`、`tiingo_iex`、`tiingo_24x5`、`massive_sip`。不同来源不混写同一根 K 线；回补时按规则覆盖。
4. **只限个人自用。** 不分享安装包、不共享缓存、不把 Key 放进仓库或日志；放本机环境变量或系统凭据库。
5. **不做下单。** 避开 Reg NMS Rule 603(c) 的合并行情展示义务（下单时必须显示合并 NBBO 和合并最新成交）。
6. **速率护栏。** Alpaca WS ≤30 个代码、REST ≤200 次/分；Tiingo ≤50 次/时、≤500 个代码/月；Massive ≤5 次/分，只在 20:15 ET 后调用；Finnhub ≤60 次/分、1 条 WS 连接。断线用指数退避重连。

### 2.4 每日取数流程

1. 盘中：Alpaca WebSocket 收 IEX 1 分钟 K 线（≤30 个代码）→ 写入本地库；Tiingo “24x5” 衍生 K 线并行校验。
2. 打开软件或重启：Alpaca REST 拉历史。最近 15 分钟用 `feed=iex`，更早用 `feed=sip`。
3. 每天美东 20:15 后：Massive Basic 拉当天全市场分钟线，覆盖盘中的 IEX 版本，`source` 记为 `massive_sip`。
4. 周末：用 Tiingo 和 Alpaca 补历史，检查复权变化（拆股、分红）。

### 2.5 Yahoo Finance（不可用）

- 雅虎只在自己的网站和 App 显示实时数据，覆盖很多市场：纳斯达克交易所、道指、标普、加密、汇率等为实时；A 股延迟 30 分钟，期权 15 分钟，伦敦 20 分钟等。纽交所在延迟表中没有单列，以报价页标注为准。
- 没有官方行情 API。官方 2017 年下线旧 API；现在的开发者页面只有 OAuth、Fantasy Sports 和登录。yfinance 等库使用的是网站内部接口。
- 服务条款禁止自动方式采集数据，也禁止把数据用于制作应用、数据库或数据源；帮助页写明不得再分发。
- 实时价是单一来源的最新成交，不是合并 NBBO。
- 结论：不接入 KChart，也不放进发布包。

## 3. 加密（次要）

| 角色 | 源 | 数据 | 限额 | 用法 |
|---|---|---|---|---|
| 主源 | Binance 公开 WebSocket（现货 + U 本位合约） | `kline_*`、`aggTrade`、深度 | 入站 ≤5 条/秒，单连接 ≤1024 个流，每 5 分钟每 IP ≤300 次连接 | K 线 + 本地聚合 footprint/delta |
| 备源 | Bybit 公开 WebSocket | `publicTrade`（含 taker 方向）、K 线 | 5 分钟 ≤500 连接，每 IP ≤1000 个行情连接 | 只在 Binance 断线时切换，不并行双连 |

- 只订阅当前可见的代码和周期；窗口在后台时减少订阅。
- 个人自用可以；对外分发或商用需要交易所许可。

## 4. A 股（次要）

| 角色 | 源 | 数据 | 用法与限额 |
|---|---|---|---|
| 主源 | 腾讯 `qt.gtimg.cn` 快照 + Baostock 历史 | 五档快照；日线 1990 起、分钟线约 5 年 | 快照每 3–5 秒一次批量请求，自选 ≤50 个代码；后台时暂停；Baostock 收盘后每日同步一次 |
| 备源 | 新浪 `hq.sinajs.cn` 快照、东财 `push2his` | 快照、分钟历史 | 仅在腾讯/ Baostock 失败时低频率使用 |

- 东财 `push2` 可补分时成交明细和排行，但封 IP 风险更高，低频使用。
- 拿不到：Level-2 逐笔委托和逐笔成交（需交易所许可）。
- AKShare、efinance、adata 只是封装层，数据权利仍属于上游，只限个人研究。

## 5. 转商用要替换的部分

| 模块 | 第一阶段 | 商用替换 | 公开起步价（2026-12） |
|---|---|---|---|
| 美股实时展示 | Alpaca Basic（IEX 单所） | Databento Standard + EQUS.MINI（$199/月，可对外再分发、无按用户费用）；或 Tiingo 再分发许可（$250/月起，需署名）；或 Twelve Data Venture（$149/月）；或 Massive Stocks Business（$1,999/月） | $149–$250/月起或 $1,999/月 |
| 美股历史 / EOD | Tiingo Starter、Massive Basic | 商业再分发套餐（Tiingo、Databento、Twelve Data 等） | 见上 |
| 加密实时 + 订单流 | Binance / Bybit 公开 WS | 交易所企业/数据许可，或持牌聚合商 | 需询价 |
| A 股实时快照 | 腾讯/新浪非官方快照 | 上证所信息网络（SSE InfoNet）Level-1 展示许可；深市走深圳证券信息公司（SZSI）；或持牌数据商 | 上交所 Level-1 展示许可约 ¥150,000/年 + 用户费起 |
| A 股历史 | Baostock / 东财 | 合同明确允许再分发的历史数据商 | 需询价 |
| 界面标注 | “IEX 单所 / 衍生 / 个人自用” | 数据归属署名、实时/延迟提示 | — |
| 用户与审计 | 无 | 用户协议、按用户的行情授权记录、审计日志 | — |
| 凭据管理 | 本机 Key | 服务端代理或授权服务，不把商用 Key 放进客户端安装包 | 服务器成本 |
| 法律文本 | 无 | 数据许可合同、隐私政策、免责声明 | 律师费 |

如果以后加下单，还要满足 Rule 603(c)：展示行情时必须同时显示合并 NBBO 与合并最新成交；A 股需要券商/交易许可。第一阶段不做下单，避开这项负担。

## 6. 本地存储与市场总开关

- **每个市场一个独立数据库**：`data/us.db`（美股）、`data/cn.db`（A股）、`data/crypto.db`（加密），放在应用数据目录下（开发时为 `KCHART_DATA_DIR` 指定的目录）。各库表结构独立，不共用表，不靠 `market` 列区分。
- **同一时间只打开当前市场的一个数据库**：切换时关闭旧库、打开目标库；每个库的 `meta` 表记录所属市场，打开时校验，防止文件放错。
- **总开关**：界面顶部切换 美股 / A股 / 加密。选择记在 `data/settings.json` 的 `activeMarket`，下次启动沿用；默认 `us`。
- 每个市场数据库启用 WAL 模式；切换失败时回到上一个市场的数据库，界面给出错误提示。
- 美股 K 线：`us.db` 的 `bars` 表按 `(symbol, timeframe, ts)` 存 1 分钟 K 线，记录 `source`：`massive_sip`、`alpaca_sip`、`alpaca_iex`、`tiingo_24x5`、`tiingo_iex`。同一分钟只存一个来源；覆盖优先级从高到低为 `massive_sip` > `alpaca_sip` > `alpaca_iex` > `tiingo_24x5` > `tiingo_iex`（同级覆盖，低优先级不覆盖高优先级）。Massive 收盘回补用于校正当天数据（覆盖盘中的 IEX/Tiingo 版本）；Tiingo 作为补充源，只填补缺失的分钟；Alpaca 未配置或出错时，图表显示 Tiingo 的 K 线，来源角标标出 `Tiingo · 24x5 衍生` 或 `Tiingo · IEX`；最新一根 K 线来自 Massive 时，来源角标标出 `Massive · 全市场收盘`。
- Massive 凭据：环境变量 `KCHART_MASSIVE_API_KEY`，或 `data/massive.json`（`{ "key": "..." }`）。Massive Basic 是可选的收盘回补源：每个交易日美东 20:15 后拉取自选代码当天的全市场 1 分钟线（`GET {rest}/v2/aggs/ticker/{ticker}/range/1/minute/{date}/{date}?adjusted=false&sort=asc&limit=50000`，`Authorization: Bearer <key>`；`adjusted=false` 不复权，与 Alpaca 一致，包含盘前盘后）。Basic 限额 5 次/分：每次请求间隔 12.5 秒，回补进度记在 `data/massive-state.json`（同一交易日已回补的代码不重复拉）。回补日期按纽交所交易日历（`electron/us-calendar.ts`）判断：美东 20:15 前回补上一个交易日；20:15 后当天休市（周末或节假日）也回补上一个交易日。遇到周末与全天休市日（元旦、马丁·路德·金日、总统日、耶稣受难日、阵亡将士纪念日、六月节、独立日、劳动节、感恩节、圣诞节，以及纽交所临时休市日）会一直往前跳过，找到真正的上一交易日（例如 2026-12-28 周一 20:15 前回补的是 2026-12-24，跳过圣诞休市的 12-25）；提前收盘日仍是交易日。如果 Massive 对计划回补的日期返回 0 根（例如未来临时休市、日历里还没记录），不直接标记完成，而是继续往前找上一个交易日的 1 分钟线：最多回看 4 个交易日（加上计划日共 5 次请求，按同样的 12.5 秒间隔），找到有数据的交易日为止；都为空时才标记完成。Basic 只含收盘数据、2 年历史：当天数据美东 20:15 前请求会返回 403，此时不用于实时图。
- Alpaca 凭据：环境变量 `KCHART_ALPACA_KEY` / `KCHART_ALPACA_SECRET`，或 `data/alpaca.json`（`{ "key": "...", "secret": "..." }`）。Key 不进日志、不进仓库。
- Tiingo 凭据：环境变量 `KCHART_TIINGO_TOKEN`，或 `data/tiingo.json`（`{ "token": "..." }`）。Tiingo 是可选的补充源：启动、添加代码或点提示条「重新读取 Key 并重连」时拉取最近 7 天的 1 分钟线；同一代码 30 分钟内不重复拉取，用量记录在 `data/tiingo-usage.json`（每小时 50 次、每月 500 个代码）。`24x5` 接口失败时退回 IEX 1 分钟历史接口。

## 7. 不需要换的部分

- Provider 接口（`listInstruments`、`getBars`、`subscribeQuotes`、`subscribeTrades`、`capabilities`）、符号映射、规范化数据模型、每个市场各自的 SQLite 数据库、图表/指标/回测引擎。
- 商用只是新增或替换适配器与配置，不改上层。

## 8. 落地顺序（美股优先）

1. 写 `Provider` 接口 + Alpaca 适配器：IEX WebSocket 实时 K 线 + REST 历史，1 分钟图跑通，界面显示来源角标。
2. 加 Massive Basic 收盘后回补 + Tiingo Starter 补充与校验（注意 Tiingo 每小时 50 次分批）。
3. 加 Finnhub 免费层报价备份（可选 Twelve Data Basic）。
4. 美股稳定后，再加加密与 A 股适配器。
5. 配置里留 `commercial` 预设占位：只列出需要替换的源，不接真实商用 Key。
