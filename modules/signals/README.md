# modules/signals

本仓**内部模块**（不是独立 npm 包）：从赔率原始数据中提取「信号」。

## 定位

| 模块 | 职责 |
|------|------|
| `source` | 取数（网易列表 + titan007 欧赔/亚盘） |
| `profiles` | 画像（联赛/球队实证数据） |
| **`signals`** | **信号（从赔率提取共识/走势/评分/三档/组合判定）** |

输入：`source` 模块封装的 titan007 标准化欧赔走势（`NormalizedTrend`）。
输出：结构化信号，供研判、报告、每日自动跑复用。

## 能力

| API | 说明 |
|-----|------|
| `oddsSignals(trend)` | 一键生成单场全部欧赔信号（推荐入口） |
| `consensusSignal(trend)` | 共识信号：最新赔率隐含概率最高端 + spread + 公司离散度 + 一致率 |
| `trendSignal(trend)` | 走势信号：初盘→最新概率移动方向/幅度/同向率/强度/fuzzy |
| `scoreSignal(trend)` | 可信度评分（0~100，信号打架可负）+ 三档判定 |
| `comboSignal(trend)` | 组合方向信号：主不败/客不败/分胜负（可疑档内部挖掘） |
| `comboHit(dir, actual)` | 组合方向命中判定（赛后） |
| `scriptPrediction(sig, crsOdds)` | 剧本预测：按三档派生比分剧本（稳→市场方向 / 可疑→组合方向 / 爆冷→冷门），crs 赔率最低 TOP3 |
| `interpretOdds(trend, sig)` | 大白话解释器：分歧/合理性/走势/组合四段解读 |
| `impliedProb / mean / stddev / dirOf / maxProb` | 共享统计工具（隐含概率去水归一化等） |

## 引用

```ts
import { getTrend } from './modules/source/index.js';
import { oddsSignals, scriptPrediction } from './modules/signals/index.js';

const trend = await getTrend('2026-08-09', '周六001');
const sig = oddsSignals(trend);
// sig.consensus.dir   → 共识方向
// sig.trend.dir       → 走势方向（钱往哪流）
// sig.score.score     → 可信度评分
// sig.score.tier      → 三档：稳/爆冷/可疑
// sig.combo.dir       → 组合判定（可疑档用）

const crs = { '1:0': 6.5, '0:1': 7.0, '1:1': 5.5 /* 竞彩比分赔率 */ };
const script = scriptPrediction(
  { tier: sig.score.tier, cons: sig.score.cons, cons_prob: sig.score.cons_prob,
    score: sig.score.score, combo: { dir: sig.combo.dir, prob: sig.combo.prob } },
  crs,
);
// script.type  → 市场方向剧本 / 组合方向剧本 / 冷门剧本
// script.top   → [{score, odds, p}] TOP3 比分
```

## 算法说明

### 评分公式（共识可信度 0~100，可负）
| 因子 | 条件 | 分值 |
|------|------|------|
| 共识概率 | ≥56% / 45-56% / <45% | +40 / +25 / +10 |
| spread | ≥37 / 17-37 / <17 | +25 / +15 / +5 |
| 走势方向 | 与共识同向：强+20 中+12 弱+5；模糊 +2；背离：强-35 中-20 弱-8 | |
| 临场演化 | 收敛 +8 / 分化 -8 / 平稳 0 | |
| 共识被抬价(凯利>1) | 被抬价 -10 / 无 +5 | |

### 三档判定（阈值可配，默认 45%）
| 档位 | 判定 | 命中口径（赛后） |
|------|------|------------------|
| **稳** | 共识≥45% 且评分≥60 | 共识方向打出 |
| **爆冷** | 共识≥45% 且评分<60 | 共识方向打不出（建议放弃） |
| **可疑** | 共识<45% | 组合判定命中（分胜负/主不败/客不败） |

### 组合方向判定（可疑档内部挖掘）
三端压缩成组合二分：主不败=主+平、客不败=客+平、分胜负=主+客，取概率最高者。

## 验证结论（7 天 · 76 场，2026-08-03~09）

| 档位 | 命中 | 备注 |
|------|------|------|
| 稳 | 19/26 = **73%** | 市场看好且打出 |
| 爆冷 | 11/16 = **69%** | 市场看好打不出，定位=建议放弃 |
| 可疑（组合） | 25/34 = **74%** | 其中"分胜负" 19/24 = 79% 最强 |

> 验证方法：7 天（2026-08-03~09）76 场全量回测，过程文档已归档移除，结论见上表。

## 已放弃的规则

「超高共识(≥80%) + 冷门被抬价≥2家 → 降爆冷」被 08-06 本菲卡（85.2%+13家抬价→6:1大胜）证伪，不采用。

## 数据窗口限制

titan007 欧赔历史仅保留约 4-6 天（实测 08-03 为极限），更早日期无欧赔走势，无法离线验证。

## 目录结构

```
modules/signals/
  index.ts            # 对外入口（oddsSignals 一键调用）
  odds/               # 欧赔(1x2)信号
    consensus.ts      #   共识（隐含概率最高端 + spread + 离散度 + 一致率）
    trend.ts          #   走势（概率移动方向/幅度/同向率/强度/fuzzy）
    score.ts          #   评分 + 三档判定（阈值可配）
    combo.ts          #   组合方向（主不败/客不败/分胜负）+ 命中判定
    script.ts         #   剧本预测（按三档派生 TOP3 比分）
    interpreter.ts    #   大白话解释器（分歧/合理性/走势/组合）
  asian/              # 亚盘信号（预留）
  shared/             # 共享工具：stats.ts（隐含概率/统计）
```

## 依赖

- 运行时：`zod`（仅类型，复用 source 的 schema）
- 输入数据：`modules/source` 的 `getTrend` / `NormalizedTrend`
