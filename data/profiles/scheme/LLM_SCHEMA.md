# profiles 模块 · 画像契约（LLM）

> 仅 **联赛 / 球队实证画像**。不含 DC、赔率、tags。

## 如何给 LLM

1. **Tool / structured output**：传入对应 JSON Schema
   - `data/profiles/scheme/league.profile.schema.json`
   - `data/profiles/scheme/team.profile.schema.json`
   - 或聚合 `profiles.schema.bundle.json`
2. **TS**：`import { getProfileJsonSchema } from "./modules/profiles/index.js"`
3. **数据本体**：`getLeagueProfile(name)` / `getTeamProfile(name)` 应符合 schema

## 主键

| 画像 | 主键 | 中文→英文 |
|------|------|----------|
| league | 联赛可读名（`England Premier League`） | `modules/profiles/league_name_map.json` + `data/identity` |
| team | duckdb 球队名称（`AC Milan`） | `modules/profiles/team_name_map.json` + `data/identity` |

## Schema 一览

### league: LeagueProfile

联赛实证画像（纯 DuckDB 赛果/事件统计）。不含 DC、赔率、tags。主键 competition_id。

- `$id`: `football-model/league-profile`
- 文件: `modules/profiles/scheme/league.profile.schema.json`

| 顶层字段 | 说明 |
|----------|------|
| `schema_version` | 画像 schema 版本，如 1.0.0 |
| `league` | 联赛身份（DuckDB competitions 字段） |
| `meta` | 生成窗口与样本 |
| `results` | 1X2 与进失球结构（比率 0~1） |
| `totals` | 大小球与总进球分布 |
| `scorelines` | 比分形态 |
| `timing` | 进球时段 |
| `discipline` |  |
| `venue` |  |
| `tactics` |  |
| `competitiveness` | 竞争/冷门（赛果定义，非商业竞争力） |

### team: TeamProfile

球队实证画像（纯 DuckDB）。近 N 场完赛统计。不含 DC、赔率、tags。主键 club_id。比分方向 own-opp。

- `$id`: `football-model/team-profile`
- 文件: `modules/profiles/scheme/team.profile.schema.json`

| 顶层字段 | 说明 |
|----------|------|
| `schema_version` |  |
| `team` |  |
| `meta` |  |
| `results` | 队视角战绩与进失球 |
| `attack` | 本队进球事件结构 |
| `defense` | 失球事件结构 |
| `match_shape` | 场面总进球与比分形态 |
| `tactics` |  |
| `splits` | home / away / domestic_league 精简切片 |

## 业务层注意

- tags 由业务推导，不在画像 JSON 内
- 比率多为 0~1；null 表示无覆盖
- 球队 top_scores 为 own-opp
