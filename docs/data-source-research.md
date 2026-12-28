# 交易桌面应用数据源调研（加密 / A 股 / 美股）

调研日期：2026-12-28。以下为公开条款与公开报价的整理，不构成法律意见；商用前请让律师按你的分发模式核对合同原文。

## 0. 一句话结论

- **“公开可连”不等于“可以展示给别人”。** 加密交易所的公开 WebSocket 免费、免 Key，但主要交易所的条款都禁止把数据展示给第三方或商用再分发，除非拿到书面许可。
- **A 股实时行情归交易所所有。** 沪深交易所业务规则写明“未经许可，任何机构和个人不得使用和传播”。免费的东财/新浪/腾讯接口、AKShare、Tushare 免费版等都不能作为商用行情授权。
- **美股没有免费、官方、合并的实时行情。** 免费源大多是单交易所（IEX）、延迟 15 分钟、收盘数据，或仅限个人使用。免费应用展示给用户也属于“再分发”，需要商业授权。
- **个人自用工具**可以低风险使用非官方公开接口；**要发布给别人的应用**必须走交易所许可或持牌数据商。

---

## 1. 加密交易所公开 WebSocket

### 1.1 访问与订单流能力

| 交易所 | 公开 WS 地址（示例） | 需要 Key | 逐笔成交 / 订单流 | 主要限制 |
|---|---|---|---|---|
| Binance 现货 | `wss://stream.binance.com:9443`，纯行情 `wss://data-stream.binance.vision` | 否 | `@trade`、`@aggTrade` | 5 条入站消息/秒，单连接 1024 个流，每 5 分钟每 IP 300 次连接 |
| Binance U 本位合约 | `/public`、`/market` 路由 | 否 | `@aggTrade`（同价同方向每 100ms 聚合） | 同上，另有合约专属限额 |
| Bybit | `wss://stream.bybit.com/v5/public/...` | 否 | `publicTrade.{symbol}`（含 taker 方向） | 5 分钟内不超过 500 连接；每 IP 1000 个行情连接 |
| Coinbase Exchange | `wss://ws-feed.exchange.coinbase.com` | 否 | `matches` / `trade` | 每 IP 8 请求/秒（突发 20），100 条客户端消息/秒，每产品每频道 10 订阅 |
| Coinbase Advanced Trade | `wss://advanced-trade-ws.coinbase.com` | 否（公开频道） | `market_trades`（250ms 批量） | 8 连接/秒，8 条未认证消息/秒；`side` 是 maker 方向，算 delta 要转换 |
| OKX | `wss://ws.okx.com:8443/ws/v5/public` | 否 | `trades` | 3 次连接/秒/IP；每连接每小时 480 次订阅/退订 |
| Hyperliquid | `wss://api.hyperliquid.xyz/ws` | 否 | `trades`（永续与现货） | ≤10 连接、30 新连接/分钟、1000 订阅、2000 消息/分钟 |
| Kraken | `wss://ws.kraken.com/` | 否 | `trade` | 限额随负载浮动；REST 约 1 请求/秒内安全 |

### 1.2 条款要点（决定能不能商用）

| 交易所 | 条款原文要点 | 商用结论 |
|---|---|---|
| **Binance** | [API Market Data Terms](https://bin.bnbstatic.com/static/cms/cg08ou2ak0tn7mcplvfg/file/357e770240217327e18cb0709bffb5012253c00efaa7b52eb96add4d2fdb99c9.pdf) §2.3 数据“免费提供”；§3–4：没有单独书面企业许可时，商业授权“严格排除”，禁止“出售、托管或商业利用”数据集或衍生的实时/历史行情；§4.4 个人使用例外**不**允许把数据提供给他人；§4.5 再分发衍生作品需署名并沿用 CC BY-NC-SA 4.0（非商用）。 | 个人研究可用；商用需企业许可。 |
| **Bybit** | [API Terms](https://www.bybit.com/en/help-center/article/API-Terms?category=ae1012f19fad1c184e) §7 禁止重新打包/转售 API 或服务数据、“商业利用 API”、复制或竞争 Bybit 的产品体验；§8 只授权开发、测试、支持自身使用。 | 商用高风险；未明确给再分发许可。 |
| **Coinbase** | [Market Data Terms](https://www.coinbase.com/legal/market_data)（2026-08-07 更新）§2–3：许可仅限“你本人和/或你实体的管理人员与员工”，仅限“个人或研究目的”；数据“不得用于构建面向上述人员以外最终用户的应用”；未经书面同意不得向组织外第三方再分发、展示或传播数据或衍生作品。 | 连免费应用展示给他人都不行；需书面同意。 |
| **OKX** | [API Agreement](https://www.okx.com/help/okx-api-agreement) §3.2(a) 公开行情接口免 Key；§9.4 数据仅限“个人、非商业的交易与账户管理”，未经书面同意禁止转售、再分发、发布、展示或以任何方式提供给任何第三方（“无论是否以商业获利为目的”），也禁止用于竞争性数据产品、聚合器、行情源或分析平台；明确适用于公开接口和未注册用户。 | 条款最严格明确；商用需单独数据许可。 |
| **Hyperliquid** | [WS 文档](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket) 公开 `trades` 免 Key；[Terms of Use](https://app.hyperliquid.xyz/terms) 针对官方界面，未找到针对 API 行情再分发的明确条款。界面条款排除美国、加拿大安大略等“Restricted Persons”。 | 未明确授权；不要因“能连”推定可以再分发。 |
| **Kraken** | [Global Terms](https://www.kraken.com/legal/global-terms) §8 内容只能“为你自身利益”使用，其他用途需事先许可；§9 禁止商业利用、向第三方提供内容、用于竞争产品、抓取，以及未经书面同意的第三方应用交互。 | 属于“未明确但偏禁止”；再分发需 Kraken 许可。 |

**要点：** Binance、OKX、Coinbase、Bybit 的条款都明确覆盖“免费向他人展示”的场景。如果 KChart 是免费分发的桌面应用，只要用户不是“你本人”，就落入再分发/第三方展示限制。

---

## 2. A 股

### 2.1 交易所与官方渠道

| 来源 | 能拿到什么 | 条款与费用 |
|---|---|---|
| 上交所官网 / 交易规则 | 实时行情、公开交易信息、网站公开数据 | [2026 交易规则](https://www.sse.com.cn/lawandrules/sselawsrules2025/stocks/exchange/c/c_20260424_10816482.shtml)（2026-07-06 生效）：交易信息归交易所，**“未经许可，任何机构和个人不得使用和传播”**；获许可者不得未经同意向他人提供或传播。[法律声明](http://www.sse.com.cn/home/legal) 允许非商业浏览下载，禁止未经书面许可复制、抓取、转载、出售等。 |
| 上证所信息网络有限公司（SSE InfoNet） | Level-1（3 秒快照、五档）、Level-2（逐笔委托/成交、十档等） | 只有合格供应商可再分发。[Level-1 许可说明](https://bsp.sseinfo.com/business?id=1671080829401092098)；[2026 Level-1 价目](https://www.sseinfo.com/services/assortment/level1/price/c/10836721/files/d82cb39ab6904ffe922592f3b4e5a2d1.pdf) 列明展示许可费 ¥150,000/年 + 用户费（以现行价目为准）。 |
| 深交所 / 深圳证券信息有限公司（SZSI） | Level-1、Level-2、延迟/历史数据 | [2026 交易规则](https://www.szse.cn/lawrules/rule/allrules/bussiness/W020260424690713155663.pdf) 同样写“未经许可，任何机构和个人不得使用和传播”。[SZSI 行情授权](http://www.szsi.cn/cpfw/fwsq/hq/index.htm)、[Level-1 收费](http://www.szsi.cn/cpfw/fwsq/hq/sfbz.htm)、[Level-2 收费](http://www.szsi.cn/cpfw/fwsq/hq/sfbz-2.htm)。 |
| 巨潮资讯 CNINFO | 公告、披露、部分统计信息 | [网站声明](http://www.cninfo.com.cn/new/snapshot/companyListCn) 仅限非商业；商用需书面许可。不是实时行情源。 |

### 2.2 常见免费/非官方接口

| 来源 | 数据 | 限制与条款 |
|---|---|---|
| 东方财富 `push2` / `push2his` | 快照、排行、日线到分钟线 | 非官方接口，无 SLA；频繁请求会被临时封 IP（约 5 分钟或更久）。[法律声明](https://about.eastmoney.com/home/legal) 禁止未经书面同意复制、转发、展示行情信息。 |
| 新浪 `hq.sinajs.cn` | 实时快照（含五档）、分钟/日线 | 旧接口一般免 Token，访问行为可能变化；IP 会被临时封。新浪官方 API/MCP 平台明确**非商用**（[FAQ](https://github.com/sinafinance/mcpserver)），不能推定旧接口可商用。 |
| 腾讯 `qt.gtimg.cn` | 实时快照（五档）、日线、最近一个交易日分笔 | 免 Token；无公开限额与再分发许可。 |
| 雪球 | 行情、组合等 | [服务协议](https://www.xueqiu.com/about/terms) 禁止爬虫抓取、缓存、提取原始数据、未经许可向第三方提供；部分接口需 `xq_a_token`。 |
| Baostock | 日/周/月线（1990 起）、约 5 年分钟线；**无实时** | 免费、需 `bs.login()`；[免责声明](https://baostock.com/disclaimer) 禁止未经书面许可复制、分发或商用；未找到明确再分发授权。 |
| Tushare Pro（免费 120 积分） | 日线（50 次/分、8000 次/天）、分钟线需另行权限 | [数据服务协议](https://tushare.pro/document/1?doc_id=405)：**个人、不可转让、非商业**，仅限个人查看；分钟数据仅限研究学习（[说明](https://tushare.pro/document/1?doc_id=234)）。署名不等于授权。 |
| AKShare | 对以上来源的 Python 封装 | 代码 MIT，但[项目声明](https://akshare.akfamily.xyz/special.html) 数据接口仅供学术研究、**不得商用**；限额随上游，频繁调用东财/新浪会封 IP。 |
| efinance | 东财封装 | 代码 MIT，但 [README](https://github.com/Micro-sheep/efinance) 写明“仅供学习交流使用，不得用于商业用途”。 |
| adata | 多源封装（新浪/腾讯/百度等） | Apache-2.0，定位个人量化；不带来上游数据权利。 |

### 2.3 案例与执法

- 未找到直接判决“个人低量抓取 A 股行情是否合法”的案例。
- 最接近的交易所数据案例：上证所信息网络 vs 新华富时（2014 年分析），法院按合同限制约束行情用于编制衍生指数，说明许可范围会被执行。
- **雪球 vs 深圳航宇**，案号 (2023) 粤03民初6844号：抓取雪球组合/调仓数据并出售“克隆交易”服务，构成不正当竞争，判赔约 1950 万元（二审撤诉后一审生效）。
- **新浪微博 vs 简亦迅**：绕过反爬批量抓取并转卖 API 数据，广东高院维持 2000 万元赔偿（2024-01）。
- 这些案件针对的是大规模抓取和转售平台数据，不是简单画 K 线，但提示“绕过技术措施 + 再卖”风险最高。

### 2.4 结论

- **个人自用**：低调用频率使用东财/新浪/腾讯快照、Baostock 历史数据，实践中常见；不要公开缓存、不要做成共享接口、不要绕过封禁。
- **商用/面向用户**：必须联系 SSE InfoNet、SZSI 申请 Level-1/Level-2 展示许可，或采购持牌数据商产品，并确认合同覆盖“桌面应用展示、用户类型与数量、地域、存储、延迟数据、衍生数据”。

---

## 3. 美股

### 3.1 供应商对比（2026-12 公开页面）

| 供应商 | 免费层 | 实时入门价 | 个人/内部使用条款 | 展示给应用用户 / 再分发 |
|---|---|---|---|---|
| **Yahoo Finance**（`query1.finance.yahoo.com`） | 无官方 API | — | [服务条款](https://legal.yahoo.com/us/en/yahoo/terms/otos) 禁止未经许可的自动采集、商业再利用，禁止用其数据做应用、数据库、数据源；[帮助页](https://help.yahoo.com/kb/SLN2310.html) 写明“不得再分发 Yahoo Finance 信息”；`query1` 在 robots.txt 中被禁止。 | **不要放进发布的应用。** |
| **Tiingo** | Starter $0：50 次/时、1000 次/天、500 个代码/月、1GB/月；30 年+ EOD；含 IEX 与“24x5 合并实时衍生”数据 | $30/月 Power（个人）；$50/月 Commercial（内部商用） | Basic/Power 仅内部与个人使用，[ToS](https://www.tiingo.com/tos) 禁止再分发；Self-serve 套餐不授权外部展示。 | 需再分发许可：Base Equities Redistribution **$250/月（初创）或 $500/月（企业）**，需署名 “Data sourced by Tiingo”。 |
| **Alpha Vantage** | 25 次/天；无实时、无 15 分钟延迟美股 | $49.99/月 仅 15 分钟延迟；$99.99/月 实时，均限个人 | [ToS](https://www.alphavantage.co/terms_of_service) 仅“个人、非商业”；商业使用（含提供给他人）需联系销售。 | 仅书面协议，无公开价。 |
| **Twelve Data** | 8 积分/分、800/天、8 次 WS 试用；明确“非商用” | Grow $29/月（个人/内部）；WebSocket 需 Pro $99/月 | Basic/Grow/Pro 仅个人或内部使用，数据不得展示给外部。 | **Venture $149/月** 带外部展示商用许可；分发/白标需 Enterprise $1,099+/Enterprise+。ToS §2.2(e) 只有再分发附加协议才可外部展示。 |
| **Finnhub** | 60 次/分、美股实时报价、WS 50 个代码；无 OHLC K 线、无逐笔历史 | $49.99/月起（按季度计费），所有套餐标注 “Personal Use” | [ToS](https://www.finnhub.io/terms-of-service)：所有套餐“严格限个人使用”，未经书面批准企业连内部使用都不行；禁止再分发或分享数据及衍生结果。 | 需 Enterprise，价格面议。 |
| **Massive（原 Polygon.io，2025-10-30 更名）** | Basic $0：5 次/分、2 年 EOD、仅 REST、个人使用 | $29/月 15 分钟延迟；$199/月 Advanced 实时（仅非专业个人） | [Market Data ToS](https://massive.com/legal/market-data-terms-of-service)：仅“个人、非商业、非业务”使用；个人计划限非专业订阅者。 | 数据到达任何其他人（客户、图表读者、其他企业）即属再分发。**Stocks Business $1,999/月**（宣称无交易所费用/审批）；企业版定制。 |
| **Alpaca** | Basic $0：200 次/分历史、WS 30 个代码、近 15 分钟被屏蔽、实时仅 IEX | Algo Trader Plus $99/月：实时 SIP + OPRA，限自然人账户 | [MSLA](https://files.alpaca.markets/disclosures/library/Alpaca+-+Market+Data+-+Master+Services+Agreement.pdf)：个人仅限个人非商业，实体仅限内部业务，**不得再分发**（含衍生、延迟、改格式数据）。 | 标准计划明确禁止向第三方展示（公开网站、多用户工具、付费扫描器）。向自己的用户展示需另谈 Broker API。 |
| **IEX Cloud** | **已于 2024-08-31 关停**（2024-05-31 宣布），资产被前高管收购后以 Blue Sky Data / BlueSkyAPI 名义重启，与 IEX 无关。IEX 交易所仍在运营，其数据仍通过 Tiingo、Alpaca Basic、Databento 等分发。 | — | — | — |
| **EODHD** | 20 次/天、1 年 EOD、延迟报价 | $29.99/月 EOD+Intraday（含 WS） | [条款](https://eodhd.com/financial-apis/terms-conditions)：个人计划的任何非个人用途（含在应用、网站、产品中向他人展示或分发）都需商业许可；即使不赚钱也必须换。 | 商用 $499/月内部使用；Enterprise $2,499/月；外部展示向销售询价。官网注明其数据不是交易所直连，而是 100+ 来源聚合的 VWAP。 |
| **Databento** | 无免费实时；注册送 $125 额度（6 个月）用于历史按量 | US Equities Standard $199/月（含实时，无交易所许可费，厂商作为登记方）；另有 Plus $1,500/月、Unlimited $4,000/月（年付） | Standard 支持自服务许可、商业使用；外部再分发/白标需 Plus 或 Unlimited。 | **EQUS.MINI**（直接行情的派生匿名混合）可外部再分发、用于非展示交易，无额外许可限制、无按用户费用；其他数据集按交易所要求办许可。 |
| **Nasdaq Data Link** | 免费 Key 限额 300 次/10 秒、5 万次/天；免费内容几乎为零；WIKI 股票数据 2018 年后停更 | 实时美股为付费产品，多为联系销售 | [ToS](https://data.nasdaq.com/terms)（2026-11-01 生效）：仅限内部业务使用；禁止用于 SaaS/云端/分发平台；禁止再分发与对外提供衍生数据。 | 不适合直接做面向用户的应用行情源。 |

### 3.2 15 分钟延迟与“非专业订阅者”

- **15 分钟是交易所数据政策定的，不是 SEC 规则。** Nasdaq、NYSE、Cboe 政策与 2026-06-26 获批、2027-04-01 生效的 CT Plan 都规定延迟数据/延迟再分发“不收费”，但要求显著标注延迟提示，并保留用户资格审计记录。
- **但供应商实践上仍要求商业许可。** 所有供应商都把 15 分钟延迟数据视为受监管的交易所数据： Alpha Vantage 只给个人；Massive 延迟数据只在个人非专业层；Tiingo、Twelve Data、Finnhub、EODHD 的自动套餐一律禁止外部展示；Alpaca 免费层直接屏蔽最近 15 分钟。
- **非专业订阅者**是交易所设定的合同身份：仅为自己个人、非业务用途的自然人；专业用户包括为实体使用数据或向第三方提供服务的人。NYSE 要求供应商对每个非专业用户签署并留存 Exhibit B，否则默认按专业用户处理。费用仍按人头收：旧 CTA/UTP 非专业每 Tape $1.00/人/月，专业 $45/$27/$23/$19；CT Plan 改为非专业 $0.90→$0.25 滑降，专业 Tape A $26、B $23、C $24，另有实时再分发商月费（如每 Tape $1,155）。公开应用无法自己完成逐个用户资格审查，所以只能买 Business/Enterprise/再分发层。
- **Reg NMS Rule 603(c)（Vendor Display Rule）**：应用如果在展示行情的同时允许下单或路由订单，必须显示合并的 NBBO 和合并最新成交；单交易所（IEX）或派生数据不能满足。FINRA 2025 年因此罚 Interactive Brokers $150,000。

### 3.3 近期执法与诉讼

| 事项 | 时间 | 内容 |
|---|---|---|
| **Nasdaq v. Twelve Data**（N.D. Ill. 1:24-cv-07296） | 2024-08-15 起诉，2024-09 临时禁令，2024-10 约定禁令继续，2025-09-05 有初步禁令裁定（内容未公开） | 指控未经授权获取并低价转售 Nasdaq 实时行情，援引 DTSA、CFAA、DMCA §1202 等；最终是否和解未能核实。 |
| **SEC v. Bloomberg Tradebook** | 2025-09-18 | $500 万和解：向客户宣称期权行情“零点几秒”，实际高峰延迟约 23 秒且未披露。提示：应用里宣称“实时”却给延迟数据有风险。 |
| **FINRA 处罚 Interactive Brokers** | 2025 | $150,000：违反 Rule 603(c)，下单时未展示完整合并行情。 |
| **Nasdaq 数据盗版举报通道** | 2026 仍有效 | 交易所日常审计与投诉机制。 |
| **Yahoo Finance 抓取** | — | 未找到 2024–2026 专门针对抓取雅虎财经的诉讼或执法；约束主要来自合同条款与封禁。 |

---

## 4. 对 KChart 的建议路线

### 4.1 个人/自用版本（不对外分发）
- 加密：Binance、Bybit、OKX、Coinbase、Hyperliquid 公开 WebSocket 均可；低调、低频、不复用数据给他人。
- A 股：东财/新浪/腾讯快照 + Baostock 历史，控制频率，不绕过封禁。
- 美股：Tiingo Starter、Alpha Vantage 免费层、Alpaca Basic（自有账户）、Twelve Data Basic、Massive Basic 等个人层；不要把 Yahoo 接口写进发布包。

### 4.2 对外发布的免费/收费应用（商用）
- **加密**：向 Binance、OKX、Coinbase、Bybit 申请数据/企业许可；或接入持牌聚合商（如 CoinAPI、Kaiko、CCData 等，需单独核对合同）。
- **A 股**：联系 SSE InfoNet 与 SZSI 申请 Level-1（约 ¥15 万/年展示许可 + 用户费起）或找持牌数据商转授权；免费应用同样需要。
- **美股**：
  - 展示自有行情的最省事路线：Databento Standard $199/月 + EQUS.MINI（可外部再分发，无按用户费用），或 Tiingo Base Equities Redistribution $250/月起、Twelve Data Venture $149/月、Massive Business $1,999/月。
  - 若只做收盘/延迟数据：仍要买商业展示层，并明确标注延迟。
  - 若应用内要下单：必须满足 Rule 603(c) 合并行情展示，并另办券商/路由相关许可。
- 合同中确认：桌面应用、免费或付费、用户数量与类型、地域、缓存与本地存储、历史数据、衍生指标/回测结果、归属标识（如 “Data sourced by Tiingo”）。

### 4.3 风险清单
- 把“公开免 Key 接口”当成授权 —— 最大的坑。
- 免费应用以为“不赚钱就不算商用” —— 多家条款明确：展示给他人即属外部展示/再分发。
- 用非官方抓取接口做收费产品 —— 条款违约 + 不正当竞争 + 封禁风险。
- 只显示单交易所实时行情却提供下单 —— Rule 603(c) 风险。
- 把延迟数据标成实时 —— 参考 Bloomberg Tradebook 处罚。

## 5. 未能核实的事项
- Nasdaq v. Twelve Data 2025-09-05 裁定内容及是否和解。
- Finnhub 免费实时报价是否来自合并 SIP，及 Twelve Data 免费层历史深度与数据交易所。
- Alpha Vantage、Finnhub、EODHD、Nasdaq Data Link 的商用展示价格（均需询价）。
- Baostock、adata 的明确再分发授权；东财/新浪/腾讯旧接口的官方商用条款。
- 中国法院针对个人低量抓取 A 股行情的直接判例。
- 加密交易所除 Binance/OKX/Coinbase/Bybit 外，Hyperliquid、Kraken 的 API 数据再分发条款不够明确。

*价格与条款以 2026-12-28 公开页面为准，签约前请向供应商确认最新版本。*
