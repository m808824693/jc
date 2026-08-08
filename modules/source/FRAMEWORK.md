# football-source · 设计本质（framework）

> 状态：✅ 已按「回归本质」重构落地。
>
> **一句话**：这是一个**数据访问库**，不是 CLI、不是站点、不是流水线。
> 只做两件事，且每个输出都是标准契约。

## 本质（用户拍板）

1. **导出契约**：全部 TypeScript 类型 + zod Schema（含 LLM 可用的 JSON Schema）。
2. **导出 2 个 API**：
   - `getMatches(date)` —— 比赛列表，**仅网易**（唯一来源，不再考虑竞彩）。
     充分使用网易接口：5 玩法赔率 + 赛况（`matchStatus` 优先 / 全场比分 / 半场比分 / 是否完赛）。
   - `getTrend(date, matchNo)` —— 单场欧赔走势，titan007 底座。
3. **不做**：多源混合、CLI、server、HTML 站点、输出目录、cwd/缓存/配置覆盖——全部删掉。

## 结构（全部源码，仅 7 个文件）

```
src/
├── index.ts           # 唯一出口：types + zod schemes + getMatches + getTrend + 解析函数
├── http.ts            # 极简请求（UA/超时/重试；无缓存无目录）
├── netease.ts         # 比赛列表：getMatches + parseNeteaseMatches（赛况 matchStatus 优先）
├── titan.ts           # 欧赔走势：getTrend + resolveTitanId + parseTrendJs（列表反查 id → 1x2 JS）
└── scheme/
    ├── match.schema.ts   # NormalizedMatch / MatchList（zod v4 + describe + JSON Schema 派生）
    ├── trend.schema.ts   # NormalizedTrend
    ├── gen_llm_schema.ts # pnpm gen:schema → generated/（JSON Schema + LLM 文档）
    └── validate.ts       # pnpm validate 自测
```

## 赛况口径（重要）

- 以网易顶层 `matchStatus` 为准：**1=未开赛，3=完赛**。
- `finished = matchStatus===3`；`score` / `half_score` 仅完赛时有值。
- 未开赛场次 `footballLiveScore` 的 `0:0` 是占位——**不入数据**（为 null）。

## 日期语义

`date` 是**销售日/业务日**：接口按销售日返回可购买场次（开赛可能跨日），**不按开赛日二次过滤**；
只按 `jinCaiStatus===1` 保留在售竞彩场次。

## 分支与发版约定

> 仓库：**GitHub 私有仓库** `https://github.com/chinjiaqing/football-source.git`（**不发布 npm**，分发走 git 安装）。
> 推送/拉取一律用 **HTTPS**（不用 SSH）。

**分支模型**（单人/小团队够用）：
- `master`：主干，稳定可用；小改动直接提交，大功能开 `feat/*` / `fix/*` 分支合回。
- CI（`.github/workflows/build-dist.yml`）：push 到 master 自动 typecheck/test/build，并把 `dist/` 提交回 master（构建同步，**不是发版**）。

**发版 = 打 tag**（不是提交）：
```bash
git pull                          # 先拉回 CI 同步后的 master（含最新 dist）
npm version patch                 # 0.0.1 → 0.0.2（自动 bump package.json + 打 v0.0.2 + 提交）
git push origin master --tags     # HTTPS 推送
# 可选：在 GitHub 上把该 tag 发布成 Release 写 changelog
```
- 版本号语义：0.x 阶段小修 `patch`、加功能 `minor`；稳定后 `major`（1.0.0）。**日常提交不动 version**。
- **没有 npm publish 流程**（私有仓库），不需要 release workflow；tag 即发版入口。

**安装**（消费者侧）：
```bash
npm i github:chinjiaqing/football-source            # master（最新）
npm i github:chinjiaqing/football-source#v0.0.1     # 指定 tag（锁版本）
```
私有仓库需 HTTPS + GitHub 凭据（PAT / 凭据管理器）；安装时 `prepare` 自动构建 dist。

## 演进路线

- 走势当前仅欧赔（1x2）；亚盘/大小球后续在 `titan.ts` 另开函数（`getAsianTrend` / `getOuTrend`），不混入 `getTrend`。
- 比赛列表后续如需第二来源，加适配器并在 `getMatches` 内按 `source` 参数路由，**result 形状不变**（归一约定）。
