# football-report · 竞彩赛程静态站（重构版 2026-08-15）

> 项目重构：移除全部 titan007 接口与预测/赔率分析链路；唯一数据源 = 网易竞彩接口；输出 = 静态站（首页 + 详情页）。

## 一键构建

```bash
pnpm site:build            # 拉取今日竞彩（网易）→ 画像挂载 → 生成 output/
pnpm site:build 2026-08-16 # 指定销售日
```

产物：
- `output/index.html` —— 首页：按日期分组展示当日竞彩比赛列表（番号/对阵/联赛/开赛/胜平负/让球/赛果），点击进详情
- `output/{销售日}/{番号}_{主}_{客}.html` —— 详情页：
  - 基础比赛信息（番号/联赛/开赛/让球/比分）
  - 胜平负 + 让球玩法赔率
  - 比分赔率 Top3（FBF）+ 进球数赔率 Top5（FJQ）
  - 球队画像 · 对比（PK 样式：左右双列 + VS 徽章 + 指标条形 + 攻防细节 + 时段分布 + 标签）
  - 联赛画像（胜负结构/场均进球/大小球等标签）
- 样式：tailwind CDN（https://cdn.tailwindcss.com/）

## 数据流

```
网易竞彩接口 getMatches(销售日) ──┐
                                  ├→ scripts/build-jc-site.mjs
transfermarkt 画像（离线训练） ────┘     ↓（attachProfiles 挂球队/联赛画像）
        output/index.html + output/{date}/{no}_{home}_{away}.html
```

## 数据源

| 数据 | 来源 | 说明 |
| --- | --- | --- |
| 竞彩列表/玩法赔率 | 网易竞彩接口（modules/source/netease.ts） | match_no 番号 / hda 胜平负 / hhad 让球 / crs 比分 / fjq 进球数 |
| 球队画像 | transfermarkt-datasets.duckdb（离线训练） | modules/profiles/train/build_team_profiles.py |
| 联赛画像 | 同上 | modules/profiles/train/build_league_profiles.py |

- 画像主键 = duckdb 实际名称；中文名 → `team_name_map.json` / `league_name_map.json`（人工维护）
- **数据源覆盖限制**：transfermarkt 数据集仅 31 个联赛，日乙/德乙/英冠/瑞超/芬超/沙职等不在覆盖内 → 该联赛/球队无画像（页面显示"数据源未覆盖"占位）

## 训练画像

```bash
python modules/profiles/train/build_team_profiles.py --db .data/transfermarkt-datasets.duckdb
python modules/profiles/train/build_league_profiles.py --db .data/transfermarkt-datasets.duckdb
```

## 已移除（2026-08-15 重构）

- titan007 全部接口：列表/欧赔走势/亚盘流水/大小球（modules/source/titan.ts、handicap.ts、store.ts、handicap-detail.ts）
- 预测与赔率分析链路：modules/signals/（欧赔/亚盘/大小球信号、裁判组、因子）、scripts/fetch-history、fetch-jc-store、enrich-signals、pipeline、verify/results、eleventy 渲染（src/、.eleventy.js）
- 网易竞彩之外不再有任何第三方数据源
