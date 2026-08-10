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

等价于依次执行：

| 步骤 | 命令（daily 内部） | 说明 |
| --- | --- | --- |
| 1. 拉取该日比赛 | `tsx scripts/pipeline.ts <date>` | 网易列表 → 竞彩番号筛选（剔除跨日场次） |
| 2. 拉取该日欧赔走势 | 同上（pipeline 内 `getTrend`） | 逐场 titan 欧赔走势存 `data/<date>/<no>_trend.json` |
| 3. 脚本化计算档位&方向 | 同上（pipeline 内 `modules/signals`） | 共识/走势/评分/三档/组合 + 剧本预测，写入 `signals`/`script_pred` |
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
网易 getMatches ─┐
titan getTrend ──┤→ pipeline.ts（画像/市场赔率/走势/亚盘）→ modules/signals（档位&方向）
                 └→ .data/pipeline-<date>.json（每场含 signals + script_pred）
                       → src/site/_data/matches.js（视图层，只做映射不做算法）
                       → eleventy → output/
```

## 产出

- `.data/pipeline-<date>.json`：每场含 `signals`（三档/评分/组合/走势）+ `script_pred`（剧本 TOP3）
- `data/<date>/*_trend.json`、`*_handicap.json`、`*_ou.json`：原始数据
- `output/<date>/<no>_<home>_<away>.html`：比赛详情页（画像 / 欧赔走势 / 欧赔信号 / 剧本预测）
- `output/daily/<date>.html`：每日汇总页（逐场信号 + 赛后命中验证）
- `output/index.html`：首页（当日汇总入口 + 历史归档）

## 模块

| 模块 | 职责 |
| --- | --- |
| `modules/source` | 取数：网易比赛列表、titan 欧赔走势/亚盘（`NormalizedTrend` 标准化） |
| `modules/profiles` | 实证画像：联赛画像 + 球队画像（duckdb 训练产物） |
| `modules/signals` | 欧赔信号算法：`odds/` 共识/走势/评分/三档/组合/剧本 + 解释器；`asian/` 预留亚盘信号 |

## 三档口径（modules/signals/odds/score.ts）

- **稳**：共识概率 ≥45% 且评分 ≥60 → 市场看好，共识方向可信任（历史命中约 73%）
- **爆冷**：共识概率 ≥45% 但评分 <60 → 有倾向但信号打架，**建议放弃**（不预测必冷）
- **可疑**：共识概率 <45% → 市场无方向，参考**组合判定**（主不败/客不败/分胜负，历史命中约 74%）
