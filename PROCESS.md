# 每日报告生成流程（PROCESS · 纯脚本版）

> **2026-08-10 重构**：移除全部 AI 步骤（情报检索 / 市场分析 / 比赛剧本 / 操盘手下注 / 赛后复盘），
> 本项目为**纯脚本化流水线**，不依赖 AI：拉数据 → 计算欧赔信号 → 构建站点。
> 旧 AI 产物（prompts/、data/bets、data/predictions、data/reviews、下注页面）已全部移除。

## 概念：售卖日（购买日）≠ 开赛日

- 竞彩番号按**售卖日**编号：`周日001` = 售卖日期为周日（即 08-09），序号 001。
- 参数日期就是**售卖日**（购买日）：`pnpm daily 2026-08-09` → 拉取「周日*」全部场次（周日001~024）。
- 售卖日场次**可能包含次日开赛**的比赛（如周日售卖、周一凌晨开踢）；pipeline 按番号前缀筛选（`周日*`），
  同一售卖日列表里混入的其它日番号（如周六末班场）会被剔除。
- 一场比赛的完整链路：售卖日拉数据 → 欧赔走势在开赛前持续可刷新（`pnpm refresh:trend`）→ 赛后 `pnpm results` 更新赛果。

## 一键流程

```bash
pnpm daily [YYYY-MM-DD]    # 参数 = 售卖日（购买日，默认北京时间今日）
```

等价于依次执行（新版 daily.mjs，2026-08-13 起）：

| 步骤 | 命令（daily 内部） | 说明 |
| --- | --- | --- |
| 1. 竞彩列表 | `tsx scripts/fetch-jc-store.mjs <date>` | 网易 getMatches → temp/jc-map.json（跨 date-1/date/date+1 三天） |
| 2. 竞彩场次原始数据 | 同上（内部 `fetch-history --store --only <tids>`） | **只拉竞彩场次**（titan 番号反查 tid）→ data/matches/{tid}/（info/eu_raw/ah_raw 亚盘真走势/ou_raw） |
| 3. 三盘信号 | `tsx scripts/enrich-signals.mjs <date>` | 双轨猎手/V18/V14 + 分层门控 + 仲裁执行指令 → .data/pipeline-<date>.json |
| 4. build 构建 html | `node scripts/run-eleventy.mjs detail && node scripts/run-eleventy.mjs` | 两步构建：详情页 → 首页/每日汇总 |

## 分步命令

```bash
pnpm pipeline [date]                 # 拉数据 + 计算信号（数据层）
pnpm render                          # 构建 html（详情页 + 首页 + 每日汇总）
REPORT_DATE=YYYY-MM-DD pnpm render   # 指定历史日期构建
pnpm results [date]                  # 赛后刷新赛果（只更新 finished/score/half）
pnpm refresh:trend [date]            # 刷新未开赛比赛的欧赔走势
pnpm deploy:pages [--push]           # 部署 GitHub Pages
```

## 数据流

```
titan 列表(kind=0 全量/kind=2 竞彩番号) ─┐
titan 欧赔走势 1x2.js ─────────────────┤→ data/matches/{matchId}/（原始 JSON：info/eu_raw/ah_raw/ou_raw）
titan 亚盘流水 按公司ID(vip) × 5家 ─────┤
titan 大小球走势 (oddskind=1) ──────────┘
        ↓ scripts/enrich-signals.mjs（三盘信号：欧赔V4 + 大小球V12 + 亚盘 双轨→V18→V14，统一 pre 数据源）
        ↓ 分层门控 V18 + V20 因子 + 仲裁执行指令
.data/pipeline-<date>.json → src/site/_data/matches.js（视图层，只做映射不做算法）→ eleventy → output/
```

> **2026-08-13 数据源统一**：第三方依赖仅 4 类 titan 接口（比赛列表 / 欧赔走势 / 亚盘按公司 ID 流水 / 大小球走势）。
> 网易竞彩已移除；亚盘（双轨猎手 / V18 / V14）统一消费 5 家公司（Bet365/平博/澳彩/利记/香港马会）pre 流水，无兜底。

## 产出

- `.data/pipeline-<date>.json`：每场含 `signals`（三档/评分/组合/走势）+ `script_pred`（剧本 TOP3）+ `asian`（亚盘信号）
- `data/<date>/*_trend.json`、`*_handicap.json`、`*_ou.json`：原始数据
- `output/<date>/<no>_<home>_<away>.html`：比赛详情页（画像 / 欧赔走势 / 欧赔信号 / **亚盘分析** / 剧本预测）
- `output/daily/<date>.html`：每日汇总页（逐场信号 + **让球预测列** + 赛后命中/让球命中验证）
- `output/index.html`：首页（当日汇总入口 + 历史归档）

## 模块

| 模块 | 职责 |
| --- | --- |
| `modules/source` | 取数：网易比赛列表、titan 欧赔走势/亚盘（`NormalizedTrend` 标准化） |
| `modules/profiles` | 实证画像：联赛画像 + 球队画像（duckdb 训练产物） |
| `modules/signals` | 欧赔信号算法：`odds/` 共识/走势/评分/三档/组合/剧本 + 解释器；`asian/` 亚盘信号（流水建模 + 主流判定 + 竞彩让球买卖） |

## 亚盘信号口径（modules/signals/asian）

- **流水建模**：按公司 ID 拉取 titan 赛前逐次流水 `pre[]`（time/home/line/away/state，只存早/即，滚球丢弃）；初盘=pre 首条、临盘=pre 末条（同一盘口线首末对比）
- **数据源统一**：双轨猎手（Bet365）/ V18（Bet365+平博）/ V14（5 家）共用同一份 pre 流水；V14 输入由 pre 首末条构造（等价 HandicapData 主盘口临盘 drawOdds/homeOdds），无 pre 时直接 NONE，不回退即时接口
- **主流判定**：初盘市场主流档 → 临盘市场主流档（众数档位 + 平均水位），不数各象限家数
- **命中口径**：Q1 强看好=预期让球方赢盘；Q2 以退为进/Q3 明确看淡/Q4 强撑矛盾/换边=预期让球方输盘（换边=初盘让球方被抛弃）
- **竞彩让球买卖**：亚盘判定推导主队态度 → 看好主队买【让主胜/让平】、看衰主队买【让平/让负】（不读官方让球赔率，那等于复读盘口）
- **强力信号规则**：官方让球数 > 临盘主流深度 = 官方高估强队 → 买受让方不败（历史 7 天 ~90%）；官方与亚盘同向 ~91%
- 历史验证（08-03~08-09，76 场）：亚盘判定 64%、竞彩让球买卖 78%、强力信号 90%

## 组合预测方案（最优策略，08-10 定稿）

多策略对比（76 场）后选定：**稳档信欧赔、胶着爆冷一律信让球（含 Q4）**，组合命中 **79%**（60/76）。

| 场景 | 预测方向 | 剧本类型 | 历史命中 |
| --- | --- | --- | --- |
| 欧赔**稳**档 | 欧赔共识方向（单点） | 市场方向剧本 | 67% |
| 胶着/爆冷（**含 Q4 强撑矛盾**） | 让球方向（主不败/客不败） | 让球方向剧本 | 胶着 84% / 爆冷 91% |
| 无亚盘判定（回退） | 组合判定 / 冷门剧本 | 旧逻辑 | — |

**Q4 修正（08-10 晚）**：原规则「Q4 切回欧赔方向」被周六024（爆冷+Q4，推客胜未中、让球命中）证伪。细分验证 Q4 17 场：**Q4+稳 欧赔70%>让球50%（稳档信欧赔）；Q4+爆冷 让球83%>欧赔50%** → 非稳档一律让球方向。修正后爆冷档命中 64%→91%、总命中 76%→79%。

关键对比数据（76 场）：
- 全欧赔方向 53%（单点）vs 全让球方向 76%（区间）——**单点/区间口径不同，不能直接比命中率**
- 按档位：稳档 欧赔67%>让球58%；爆冷档 欧赔36%/让球91%；胶着档 欧赔47%/让球83%
- 按象限：Q2 让球84%>欧赔49%；**Q4 细分：稳档欧赔70%>让球50%、爆冷档让球83%>欧赔50%**；换边 让球62%>欧赔54%
- **官方与亚盘同向场 让球90% vs 欧赔45%；背离场 欧赔62% vs 让球55%**（官方同向/背离是比档位更强的分流维度，候选策略未启用）

实现：`modules/signals/odds/script.ts`（scriptPrediction 增加 asian 参数）+ `scripts/pipeline.ts`（复用场重算 script_pred）+ `src/site/_data/matches.js`（buildScriptPrediction/hitOf/scriptNameOf 同步组合方案）。验证列口径：稳/Q4=欧赔方向命中；胶着爆冷=让球方向命中（主不败/客不败）。

## 三档口径（modules/signals/odds/score.ts）

- **稳**：共识概率 ≥45% 且评分 ≥60 → 市场看好，共识方向可信任（历史命中约 73%）
- **爆冷**：共识概率 ≥45% 但评分 <60 → 有倾向但信号打架，**建议放弃**（不预测必冷）
- **可疑**：共识概率 <45% → 市场无方向，参考**组合判定**（主不败/客不败/分胜负，历史命中约 74%）
