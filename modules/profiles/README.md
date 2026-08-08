# modules/profiles

本仓**内部模块**（不是独立 npm 包）：联赛 / 球队实证画像的构建、查表、LLM Schema。

**主键 = duckdb 实际名称**（v2，不再使用 club_id / competition_id）：
- 球队：duckdb `games`/`clubs` 实际名称，如 `AC Milan`
- 联赛：可读名 `country + title(name)`，如 `England Premier League`

**中文 → 画像链路**：
```text
中文名 → team_name_map.json / league_name_map.json → duckdb 实际名称 → getTeamProfile/getLeagueProfile
```

## 布局

```text
modules/profiles/
  index.ts           # 模块出口
  load.ts            # data/ 路径
  team.ts / league.ts
  identity.ts        # 中文名 → duckdb 名称（读两个 name_map + aliases.json）
  team_name_map.json # 中文队名 → duckdb 球队名（人工维护真相源）
  league_name_map.json # 中文联赛名 → duckdb 联赛可读名（人工维护真相源）
  scheme/            # JSON Schema + gen
  train/             # Python 重建脚本
data/profiles/       # JSON 数据（by_name/{name}.json）
data/identity/       # 业务 alias → 名称
```

## 引用

```ts
import {
  getTeamProfile,      // getTeamProfile('AC Milan')
  getLeagueProfile,    // getLeagueProfile('England Premier League')
  resolveTeamKey,      // resolveTeamKey('AC米兰') -> 'AC Milan'
  resolveLeagueKey,    // resolveLeagueKey('英超') -> 'England Premier League'
  getProfileJsonSchema,
} from './modules/profiles/index.js';
```

## 重建

```bash
python modules/profiles/train/build_league_profiles.py
python modules/profiles/train/build_team_profiles.py
```

## 备注

- `model-club-dc.json`：旧 DC 模型分组产物，已废弃（不再使用）。
- duckdb 无数据的联赛（如日乙/芬超/德乙）不产出画像，`resolveLeagueKey` 返回 null。
