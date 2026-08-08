# 比赛列表 Schema · 实现说明

> Schema：`src/scheme/match.schema.ts`（zod v4，单一事实源）
> 状态：✅ 用真实数据验证（网易 8 场：3 完赛 / 5 未开赛；含全部 5 玩法赔率 + 赛况）
>
> 配套：`trend.schema.ts`（欧赔走势）、`validate.ts`（`pnpm validate` 自测）、
> `gen_llm_schema.ts`（`pnpm gen:schema` 派生 `generated/` 的 JSON Schema + LLM 文档）。

## 数据来源（当前唯一：网易竞彩）

| 统一字段 | 网易字段 |
|---|---|
| `match_no` | `jcNum` |
| `source_id` | `matchInfoId` |
| `league` | `leagueMatch.leagueName` |
| `home` / `away` | `homeTeam.teamName` / `guestTeam.teamName` |
| `kickoff_ms` | `matchTime`（ms 时间戳，UTC+8 基准） |
| `match_status` | `matchStatus`（**1=未开赛，3=完赛**，赛况判断以此为准） |
| `finished` | `matchStatus===3` |
| `score` / `half_score` | `footballLiveScore` 的 homeScore/guestScore 与 homeHalfScore/guestHalfScore（**仅完赛时有值**） |
| `odds.hda` | `playMap.HDA.playItemList`（主胜/平/客胜） |
| `odds.hhad` | `playMap.HHDA`（concede=让球数） |
| `odds.crs` | `playMap.FBF`（键即 "1:0"、"胜其他"…） |
| `odds.fjq` | `playMap.FJQ`（"0".."7+"） |
| `odds.fbqc` | `playMap.FBQC`（胜胜..负负） |

## 关键决策与踩坑

1. **赛况以 `matchStatus` 为准**：未开赛场次 `footballLiveScore` 也会返回 `0:0` 占位——绝不能看比分判断完赛。`score` / `half_score` 只在 `matchStatus===3` 时写入，否则为 `null`。
2. **`goal_line` 可正可负**：`-1`=主让 1 球，`+1`=主受让 1 球（网易 `concede` 是字符串）。负数不能当"无让球"过滤。
3. **玩法允许缺失**：某玩法未开盘则 `odds` 里对应键不存在（空 `{}` 合法），下游自行处理缺失。
4. **在售过滤**：只保留 `jinCaiStatus===1` 的在售竞彩场次；`days`/`date` 是销售日，**不按开赛日二次过滤**（开赛可能跨日）。
5. **欧赔走势（titan007）**：`getTrend(date, matchNo)` 先用 titan 列表按编号反查 id，再拉 `1x2/{id}.js` 解析，输出 `NormalizedTrend`——`companies` 是大数组（每家公司一条，含 `init/latest/keilly` 快照 + 完整 `points` 时间序列，早盘→当前正序）。三条规则：① 只保留主要公司（接口自带标记 `f[22]==="1"`，约 23 家，非本地名单）；② 以所有公司最新更新记录为准，落后 1 天以上的剔除；③ `maxPoints` 控制每家公司保留最新 N 条变动（默认 20，`0`/`null` 全量不截断）。

## LLM 友好 Schema（v4 派生 · 给 LLM 用）

zod v4 原生 `z.toJSONSchema` 把单一事实源派生出两种 LLM 可消费产物（`pnpm gen:schema`）：

- **`generated/match.schema.json`** —— JSON Schema (draft-7)，structured-output / function-calling 契约。
- **`generated/LLM_SCHEMA.md`** —— 人 / LLM 可读字段文档，可直接贴进 system prompt。

每个字段 `.describe()` 中文语义（单位/边界/枚举），crs/fjq/fbqc 的「键格式」约束无法进 JSON Schema，
由 describe 文本 + LLM 文档显式说明，运行时仍由 zod 强约束。

## 用法

```ts
import { getMatches, getTrend } from "football-source";

const list = await getMatches("2026-08-06");          // 比赛列表（网易）：NormalizedMatch[]
const trend = await getTrend("2026-08-06", "周四002"); // 欧赔走势（titan007）：NormalizedTrend
```
