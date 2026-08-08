# modules/source

本仓**内部模块**（不是独立 `football-source` 包）：拉取/解析竞彩数据。

## 能力

| API | 说明 |
|-----|------|
| `getMatches(date)` | 网易竞彩在售列表（含赔率、赛况） |
| `getTrend(date, matchNo)` | titan007 欧赔走势 |
| `parseNeteaseMatches` / `parseTrendJs` | 离线解析 |

## 引用

```ts
import { getMatches, getTrend } from './modules/source/index.js';

const matches = await getMatches('2026-08-09');
const trend = await getTrend('2026-08-09', '周六001');
```

## Schema

- zod 契约：`scheme/match.schema.ts`、`trend.schema.ts`
- LLM：`pnpm gen:schema:source`（见仓库 package.json）

## 依赖

- 运行时：`zod`（本仓 `package.json` 声明）
- 网络：网易 / titan 接口可达
