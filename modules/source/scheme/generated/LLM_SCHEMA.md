# 比赛列表 · LLM Schema 文档

> **单一事实源**：`src/scheme/match.schema.ts`（zod v4）。本文件由其自动派生，请勿手改。
> 配套机器契约：`src/scheme/generated/match.schema.json`（JSON Schema draft-7）。
>
> **用途**：把这段直接贴进 LLM 的 system prompt，作为「比赛列表」结构化输入 / 输出的契约说明；
> 或把 `match.schema.json` 交给支持 structured-output / function-calling 的模型当参数 schema。

## 顶层结构

比赛列表 = **NormalizedMatch 数组**（可为空数组 `[]`）。每条是一场**网易竞彩**归一化后的标准记录（当前唯一数据来源）。

## 字段约定（全局）

- 赔率均为欧赔 decimal（如 1.85 表示投 1 元赢 0.85 元）。
- 玩法全部可选：某玩法**未开盘则对应键不存在**（空 `odds={}` 合法），下游需自行处理缺失。
- **赛况以 `match_status` 为准**：1=未开赛，3=完赛；`score` / `half_score` 只在完赛时有值，未开赛的 0:0 占位**不入数据**（为 null）。

## NormalizedMatch 字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| match_no | string | ✅ | 竞彩编号（如 "周三002"） |
| source | "netease" | ✅ | 数据来源（当前唯一来源：网易） |
| source_id | string | ✅ | 网易 matchInfoId（源内唯一 id，去重 / 回溯用） |
| league | string | ✅ | 联赛名称（中文） |
| home | string | ✅ | 主队名（中文） |
| away | string | ✅ | 客队名（中文） |
| kickoff_ms | integer / null | ✅ | 开赛时间，UTC+8 毫秒时间戳（Date.now() 同基准）；未知时为 null |
| kickoff_cn | string | ✅ | 开赛时间可读串（冗余展示用，如 "2026-08-06 19:35"）；未知为 "" |
| match_status | integer | ✅ | 网易 matchStatus：1=未开赛，3=完赛（赛况判断以本字段为准） |
| finished | boolean | ✅ | 是否完赛（matchStatus===3） |
| score | object / null | ✅ | 全场比分 {home,away}；未完赛为 null |
| half_score | object / null | ✅ | 半场比分 {home,away}；未完赛为 null |
| odds | object | ✅ | 五玩法赔率集合（见 odds 定义） |

### odds（嵌套对象）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| hda | object | 可选 | 胜平负（不让球）；该玩法未开盘时缺失 |
| hhad | object | 可选 | 让球胜平负；未开盘时缺失 |
| crs | object(key→number) | 可选 | 比分；未开盘时缺失 |
| fjq | object(key→number) | 可选 | 总进球；未开盘时缺失 |
| fbqc | object(key→number) | 可选 | 半全场；未开盘时缺失 |

#### hda（嵌套对象）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| 主胜 | number | ✅ | 主队获胜的赔率（欧赔 decimal） |
| 平 | number | ✅ | 双方战平的赔率 |
| 客胜 | number | ✅ | 客队获胜的赔率 |



#### hhad（嵌套对象）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| 主胜 | number | ✅ | 让球后主队获胜的赔率 |
| 平 | number | ✅ | 让球后双方战平的赔率 |
| 客胜 | number | ✅ | 让球后客队获胜的赔率 |
| goal_line | integer | 可选 | 让球数：+n=主受让 n 球（如 +1 表示主队+1球后判胜负），-n=主让 n 球；可正可负，负数不代表「无让球」 |






## ⚠️ 键格式约束（JSON Schema 无法表达，请严格遵守）

以下三个玩法的**键**有固定格式（值一律为 number 赔率），由运行时 zod 校验强约束：

| 玩法 | 键格式 | 示例 |
|---|---|---|
| `odds.crs` 比分 | `"主:客"`（主队进球:客队进球，如 `"1:0"`）或 `"胜其他"/"平其他"/"负其他"` | `{"1:0":7.5,"胜其他":25}` |
| `odds.fjq` 总进球 | `"0"~"6"` 或 `"7+"`（7 球及以上） | `{"2":3.5,"7+":15}` |
| `odds.fbqc` 半全场 | 半场结果+全场结果两字组合（胜/平/负），共 9 种 | `{"胜胜":2.1,"负负":3.0}` |

`odds.hhad.goal_line`：让球数，`+n`=主受让 n 球，`-n`=主让 n 球；可正可负，**负数不代表「无让球」**。

## 完整示例 JSON

```json
[
  {
    "match_no": "周三002",
    "source": "netease",
    "source_id": "5478246",
    "league": "欧冠",
    "home": "奥胡斯",
    "away": "萨巴赫",
    "kickoff_ms": 1785949800000,
    "kickoff_cn": "2026-08-06 23:30",
    "match_status": 3,
    "finished": true,
    "score": { "home": 2, "away": 1 },
    "half_score": { "home": 1, "away": 0 },
    "odds": {
      "hda":  { "主胜": 1.85, "平": 3.40, "客胜": 3.90 },
      "hhad": { "主胜": 3.10, "平": 3.55, "客胜": 1.95, "goal_line": -1 },
      "crs":  { "1:0": 7.5, "0:0": 9.0, "2:1": 9.0, "胜其他": 25, "平其他": 30, "负其他": 60 },
      "fjq":  { "0": 8.0, "1": 3.8, "2": 3.5, "3": 5.5, "7+": 15 },
      "fbqc": { "胜胜": 2.1, "平胜": 4.5, "胜负": 18, "负负": 3.0 }
    }
  },
  {
    "match_no": "周四005",
    "source": "netease",
    "source_id": "5499001",
    "league": "欧罗巴",
    "home": "本菲卡",
    "away": "哈茨",
    "kickoff_ms": null,
    "kickoff_cn": "",
    "match_status": 1,
    "finished": false,
    "score": null,
    "half_score": null,
    "odds": {}
  }
]
```

示例含两类边界：第 1 条为完赛（`match_status=3`）且全玩法齐全（含 hhad 让球 -1、全场/半场比分）；
第 2 条为未开赛（`match_status=1`）——`finished=false`、`score=null`、`half_score=null`、无赔率(`odds={}`)，均合法。
