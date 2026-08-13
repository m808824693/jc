# 足球信号系统 · 企业化 Node.js Server 版架构设计

> 版本：v0.1（草案）｜ 日期：2026-08-13 ｜ 状态：待评审
> 决策背景：信号算法层已封板（2026-08-13），系统由"脚本 + 静态站"转型为"稳定 Node.js Server"，面向大众用户。

---

## 1. 背景与目标

### 1.1 现状

| 维度 | 现状 |
| --- | --- |
| 形态 | 纯脚本流水线 + Eleventy 静态站（GitHub Pages 部署），每日一键 `pnpm daily` |
| 数据源 | titan007（欧赔/亚盘/大小球）+ 网易竞彩（列表/番号/赛果） |
| 信号 | 欧赔 V4 / 大小球 V12 / 亚盘双轨猎手→V18→V14 兜底 / 分层门控 V18 / V20 因子库，已验证命中 71-87% |
| 存储 | `data/matches/{matchId}/` 目录化 JSON（原始数据）+ `.data/pipeline-{date}.json`（信号产物）+ `.train/titan/`（训练库） |
| 部署 | GitHub Actions 每日构建 → `jc-daily-report` Pages 仓库 |

### 1.2 本次转型目标

1. **信号算法封板**：`modules/signals/`（含 referee/factor/ou-v6/ah-final/eu-v4）逻辑冻结，只做 bug 修复，不再迭代参数。
2. **稳定 Node.js Server**：常驻服务替代"每日手动跑脚本"，采集/信号/展示自动化、可观测、可运维。
3. **titan007 唯一数据源**：完全抛弃网易（jc）源，番号、联赛、赛果全部以 titan007 为准。
4. **面向大众用户**：公开访问、体验友好、脱敏合规、防滥用。

### 1.3 硬约束

- 抛弃：`modules/source/netease.ts`、`getMatches`、`temp/jc-map.json`、网易赛果刷新路径。
- 保留：全部封板信号算法（TS 源码可直接被 Node 服务复用）。
- 脱敏红线（既有约定，大众场景升级为强制）：UI/API 对外输出**禁止出现 titan007 / 网易 / 竞彩**等来源敏感词。

---

## 2. 现状盘点（事实基线）

### 2.1 现有模块清单

| 模块 | 职责 | 外部依赖 | 需要的数据 |
| --- | --- | --- | --- |
| `modules/source/http.ts` | 极简 HTTP（UA/超时/重试） | 无 | — |
| `modules/source/titan.ts` | titan 列表（kind=0/2）+ 欧赔走势 1x2.js + 番号反查 | titan007 接口 | 比赛列表、欧赔 companies(init/latest/points) |
| `modules/source/netease.ts` | **网易竞彩列表（待抛弃）** | 网易接口 | 番号/联赛/开赛时间/赛果 |
| `modules/source/handicap.ts` | 亚盘/大小球即时 JSON（HandicapDataInterface） | titan007 接口 | 15 家公司 details[]（num/水位/盘口/modifyTime） |
| `modules/source/handicap-detail.ts` | 亚盘历史逐次流水（PC 页 HTML，gb2312） | titan007 接口 | 单公司 pre[]（time/home/line/away） |
| `modules/source/store.ts` | 目录化存储消费函数 | 文件系统 | data/matches/{matchId}/ |
| `modules/profiles/*` | 实证画像（联赛/球队，duckdb 训练） | duckdb.exe + transfermarkt-datasets | 历史战绩库、人工映射表（team_name_map/league_name_map） |
| `modules/signals/eu/eu-v4.ts` | 欧赔 V4 信号（SSS_GLOBAL_DRIFT/SSS_VETO） | 无 | 欧赔 companies |
| `modules/signals/asian/ah-final.ts` | 双轨猎手（SSR_B365_SNIPER/SR_EU_FLOW） | 无 | Bet365 亚盘流水 + 欧赔 init/latest |
| `modules/signals/asian/ah-v18.ts` | V18（SSR_S16_PIVOT/SR_S1_PURGE） | 无 | 亚盘流水 |
| `modules/signals/asian/ah-v14.ts` | V14 兜底（S23/S22） | 无 | 亚盘即时（≥3 家公司） |
| `modules/signals/ou-v6.ts` | 大小球 V12（quantFinalV12 唯一入口） | 无 | 大小球流水 |
| `modules/signals/referee.ts` | 分层门控 V18（Tier1 CORE / Tier2 FALLBACK / 异常标记 + 仲裁） | 无 | 三盘信号结果 |
| `modules/signals/factor.ts` | V20 因子库（calculateFactorAlpha + kellyUnits） | 无 | 欧亚偏差等六因子 |
| `modules/signals/readable.ts` | 标签字典/执行指令/中文名/脱敏文案 | 无 | — |
| `src/site/_data/matches.js` + njk | 视图层（映射 → HTML） | Eleventy | pipeline json |

### 2.2 现有数据流

```
titan 列表(kind=2 竞彩/kind=0 全量) ─┐
titan 1x2.js 欧赔走势 ──────────────┤
titan HandicapData 亚盘/大小球 ──────┤→ data/matches/{matchId}/（原始 JSON）
titan vip 历史亚盘流水 ──────────────┘
        ↓ enrich-signals.mjs（三盘信号 + 分层门控 + 因子 + 仲裁）
.data/pipeline-{date}.json → matches.js → Eleventy → output/ → docs/ → GitHub Pages
网易 getMatches ────────────────────（提供番号/联赛/赛果，即将移除）
```

### 2.3 外部依赖总清单（统一后 = 4 类 titan 接口，2026-08-13 定稿）

> 亚盘统一为「按公司 ID 拉取流水」（5 家 8/47/1/31/48），**不再依赖 HandicapDataInterface oddskind=0 即时亚盘**；V14/双轨/V18 全部消费同一份 pre 流水，无兜底。

**运行期第三方依赖（titan007，唯一数据源）**：

| # | 依赖 | 接口 | 用途 | 关键字段 |
| --- | --- | --- | --- | --- |
| 1 | **比赛列表** | `POST m.titan007.com/ChangeDate.ashx`（kind=0 全量 / kind=2 竞彩含番号） | 比赛主表 + 番号 + 赛果 | f[0]=id、f[3]=kickoff、f[5]/f[6]=主客、**f[7]/f[8]=全场比分**、`周X###` 番号 |
| 2 | **欧赔走势** | `GET txt.titan007.com/1x2/{id}.js` | 欧赔信号（SSS/因子） | companies[]：init/latest/points[]（time,h,d,a） |
| 3 | **亚盘流水（按公司 ID）** | `GET vip.titan007.com/changeDetail/handicap.aspx?id={id}&companyID={cid}` | 双轨猎手/V18/V14（5 家同源） | pre[]（time/home/line/away/state），gb2312 |
| 4 | **大小球走势** | `GET m.titan007.com/HandicapDataInterface.ashx?scheid={id}&oddskind=1` | 大小球 V12 | companies details[]（num/first*/当前/modifyTime） |

**已移除的依赖**：网易竞彩（列表/番号/赛果）、HandicapDataInterface oddskind=0 即时亚盘（raw 快照路径，仅历史回测残留，P1 退役）。

**运行期（基础设施）**：Node.js ≥ 20、SQLite（建议）、日志/监控组件（可选）。
**构建/训练期**：TypeScript、tsx、duckdb.exe + transfermarkt-datasets.duckdb（画像训练，离线）。
**废弃**：网易 sports.163.com 竞彩接口（全部）。

### 2.4 网易依赖面（抛弃影响清单）

| 文件 | 用途 | titan 替代方案 |
| --- | --- | --- |
| `modules/source/netease.ts` | 竞彩列表 | titan kind=2 列表（含番号/主客/开赛，**删除该文件**） |
| `scripts/fetch-jc-store.mjs` 步骤1 | jc-map.json（番号/联赛/开赛） | 直接用 titan kind=2 解析结果（联赛名可后续从 profiles 映射补） |
| `scripts/enrich-signals.mjs` | 读 jc-map.json 过滤竞彩场次 | 改读 titan kind=2 的 jc_no 过滤 |
| `scripts/refresh-results.mjs` | 网易刷新赛果 | titan kind=0 列表 f[7]/f[8] 比分回填（同 temp/refresh-raw-results.mjs 已实现路径） |
| `scripts/verify-results.mjs` | 验收（读网易字段） | 改用 titan 赛果字段 |
| `scripts/daily.mjs` | 编排 | 移除 fetch-jc 步骤，改 titan-only 采集 |
| `src/site/_data/matches.js` | 展示字段（match_no 等） | jc_no 来自 titan kind=2 |

> 结论：titan kind=2 列表是番号的**权威来源**（现有 resolveTitanIdMap 已用 kind=2 反查 tid），kind=0 是赛果的权威来源。网易仅提供更友好的联赛中文名与半场比分，均可降级/映射替代，**不影响任何信号算法**（信号只消费 titan 三盘数据）。

---

## 3. 目标架构（Server 版）

### 3.1 架构总览

```
┌─────────────────────────────────────────────────────────────┐
│                        接入层 (API/Web)                       │
│  REST API（Hono） · 服务端渲染页面 · 静态资源 · 限流/鉴权/脱敏   │
└──────────────────────────┬──────────────────────────────────┘
┌──────────────────────────▼──────────────────────────────────┐
│                        应用层 (Application)                   │
│  采集编排 · 信号执行 · 赛果回填 · 验收监控 · 因子衰减 · 用户订阅  │
└──────────────────────────┬──────────────────────────────────┘
┌──────────────────────────▼──────────────────────────────────┐
│             领域层 (Domain · 封板只读引用)                     │
│  signals(欧赔V4/大小球V12/亚盘双轨-V18-V14/referee/factor)      │
│  profiles(画像) · source(titan 解析/存储访问)                  │
└──────────────────────────┬──────────────────────────────────┘
┌──────────────────────────▼──────────────────────────────────┐
│                        数据层 (Data)                          │
│  SQLite(索引/信号/用户) · data/matches/ 原始JSON(文件存储)       │
│  .data/pipeline 快照 · .train 训练库(离线)                     │
└──────────────────────────┬──────────────────────────────────┘
┌──────────────────────────▼──────────────────────────────────┐
│                    基础设施 (Infrastructure)                  │
│  定时调度(采集/结算) · 日志 · 指标 · 健康检查 · 配置中心 · CI/CD  │
└─────────────────────────────────────────────────────────────┘
```

### 3.2 目录结构（目标，单仓分层）

```
football-report/
├─ apps/
│  ├─ server/                 # Node.js 服务（API + SSR + 调度）
│  │  ├─ src/
│  │  │  ├─ api/              # REST 路由（matches/daily/history/health...）
│  │  │  ├─ web/              # 服务端渲染页面（首页/每日/详情/归档/关于）
│  │  │  ├─ jobs/             # 定时任务（采集/结算/验收/因子监控）
│  │  │  ├─ app.ts / server.ts
│  │  │  └─ config/           # 环境配置（zod 校验）
│  │  ├─ test/
│  │  └─ package.json
│  └─ web/                    # （可选）独立前端，MVP 默认 SSR 不单拆
├─ packages/
│  ├─ collector/              # titan 采集器（唯一数据源入口）
│  │  ├─ src/                 # list/eu/ah/ou/vip-flow 四类拉取 + 风控 + 断点
│  │  └─ test/
│  ├─ domain/                 # 封板算法域（从 modules/ 迁移，逻辑零改动）
│  │  ├─ signals/             # eu/asian/ou-v6/referee/factor/readable
│  │  ├─ profiles/            # 画像（duckdb 训练产物只读引用）
│  │  └─ source/              # titan 解析器 + store 访问
│  ├─ store/                  # SQLite schema + DAO（matches/signals/users）
│  └─ shared/                 # 类型、工具、脱敏文案、常量
├─ scripts/                   # 运维脚本（backfill/迁移/训练）
├─ data/                      # 原始 JSON + SQLite（.gitignore）
├─ .train/                    # 训练库（.gitignore）
├─ design/                    # 设计文档
└─ package.json               # pnpm workspace
```

> 迁移策略：**先包后拆**。`packages/domain` 直接从现有 `modules/` 拷贝（tsc 同构），保持封板信号零改动；`packages/collector` 从 `scripts/fetch-*` + `modules/source` 提炼；存储层渐进式从"纯文件"切到"SQLite 索引 + 文件原始"。

### 3.3 核心模块设计

#### 3.3.1 collector —— titan 采集器（唯一数据源）

| 项 | 设计 |
| --- | --- |
| 职责 | 拉取 titan 四类数据 → 目录化落盘（延续 `data/matches/{matchId}/` 约定），提供增量/全量/断点 |
| 接口 | `collectMatches(date)` / `collectMatch(tid)` / `refreshResults(date)` / `collectVipFlow(tid, cids)` |
| 数据 | info.json（列表原始字段）/ eu_raw.json / ah_raw.json / ou_raw.json / 赛果回填 |
| 外部依赖 | titan007 五类接口（见 2.3） |
| 关键点 | ①番号唯一来源=titan kind=2；②赛果=titan kind=0 f[7]/f[8]；③风控：UA 轮换/Referer/间隔/重试/指数退避；④幂等：按 tid+日期 upsert；⑤采集与展示解耦（先落盘后算信号） |

#### 3.3.2 domain/signals —— 封板算法域

- 从 `modules/signals/` 原样迁移（tsc 同构，**逻辑零改动**，只改 import 路径）。
- 唯一对外入口保持：`refereeV8/gateSignal/getFinalAction`（分层裁决）+ `quantFinalV12`（大小球）+ `quantAsianFinal`（双轨猎手）+ `calculateFactorAlpha`（因子）。
- 输入契约：cleanEu（清洗后欧赔）/ 亚盘聚合结构 / 大小球聚合结构 —— 与现 enrich 完全一致，保证回测与线上同口径。

#### 3.3.3 store —— 存储层

| 项 | 设计 |
| --- | --- |
| 原始数据 | 延续 `data/matches/{matchId}/` JSON 文件（titan 原样，利于增量/调试），SQLite 只存索引 |
| SQLite 表 | `matches`（tid/date/jc_no/主客/联赛/开赛/赛果）、`signals`（matchId→三盘信号 JSON 引用）、`daily_snapshots`（每日汇总）、`users/subscriptions`（大众用户，MVP 可后置）、`collector_runs`（采集任务审计） |
| 访问 | better-sqlite3（同步、零依赖链短），DAO 层封装，schema 用迁移脚本管理 |
| 保留策略 | 原始 JSON 按比赛归档；SQLite 索引保留 N 年（待决策） |

#### 3.3.4 API + Web —— 接入层

- **框架建议**：Hono（轻量、TS 优先、中间件生态：cors/ratelimit/logger/jwt，Node 20+ 原生支持）。
- **API 面（MVP）**：
  - `GET /api/matches?date=` 当日比赛+信号（脱敏）
  - `GET /api/matches/:tid` 单场详情（画像/走势/信号/命中）
  - `GET /api/daily/:date` 每日汇总（含历史命中统计）
  - `GET /api/archive?month=` 历史归档
  - `GET /api/stats` 全站命中率/信号分布（透明度=大众信任基础）
  - `GET /healthz` 健康检查
- **页面**：服务端渲染（模板复用现有 njk 结构或迁 TSX），MVP 不拆 SPA，降低复杂度与 SEO 成本。
- **脱敏中间件**：对外输出强制走文案映射（titan→无赔率信息/竞彩→赛事 等既有约定），禁止源敏感词泄漏。

#### 3.3.5 jobs —— 调度

| 任务 | 频率 | 说明 |
| --- | --- | --- |
| 采集 | 每日 3 次（早/午/晚）+ 开赛前 1h 刷新 | titan 列表 + 竞彩场次三盘 |
| 信号执行 | 采集后 | enrich 同逻辑 → signals 表 |
| 赛果回填 | 每日凌晨 + 手动触发 | titan kind=0 比分 → matches 表 |
| 验收监控 | 赛果后 | verify 同逻辑，失败告警（替代现有 Git Action 验收） |
| 因子衰减 | 每日 | factor-monitor 同逻辑 |
| 数据清理 | 每周 | 临时文件/重复数据清理 |

#### 3.3.6 可观测性 & 运维

- 结构化日志（pino）+ 请求 ID；关键动作埋点（采集量/失败率/信号触发数/API QPS）。
- 指标：`/metrics`（可选 Prometheus）——采集成功率、titan 接口延迟、信号触发/命中滚动。
- 健康检查：进程存活 + 最近采集时间新鲜度 + DB 可写。
- 优雅退出 / 进程守护（PM2 或 systemd）/ 容器化（Dockerfile 提供，部署形态待决策）。

---

## 4. 面向大众用户的设计要点

| 主题 | 设计 |
| --- | --- |
| 内容边界 | 只展示"分析/信号/画像/历史战绩"，**不提供任何下注引导、不涉资**；页面含免责声明（信息仅供参考） |
| 脱敏合规 | titan/网易/竞彩/庄家/让利等来源与内部术语全量映射为中性词；公司名（Bet365/澳彩等）对外用通用名或隐藏 |
| 防滥用 | 全局限流（IP）→ 路径级限流 → 可选账户配额；缓存热点查询；静态资源 CDN |
| 用户体系 | MVP 可无（公开只读）；若需订阅/收藏，加 `users/subscriptions`（邮箱+验证码，无密码存储） |
| 安全 | HTTPS、安全头（CSP/HSTS）、输入校验（zod）、SQL 参数化、无用户输入直接进 SQL |
| 透明度 | 公开历史命中统计（按信号/按日），信号标注"历史样本 N 场命中 X%"——大众信任来自可查证 |
| 性能 | 信号计算 <100ms/场（纯 TS），热点日渲染走缓存；预估 QPS 低，单机即可 |

---

## 5. 企业化规范（工程基线）

- **TS 工程**：ESM + strict + noUncheckedIndexedAccess；ESLint(typescript-eslint) + Prettier；Vitest 单测。
- **配置**：`.env` + zod schema 校验（端口/DB 路径/titan 参数/限流阈值/脱敏开关），启动即校验失败即退出。
- **错误处理**：统一 AppError 层次（采集失败/解析失败/信号缺失/上游 4xx-5xx），失败可重试、不静默。
- **测试**：单测（解析器/信号纯函数）+ 集成（titan mock + 全链路冒烟）+ 回测回归（用 .train 固定样本，封板信号每次改动跑回归）。
- **CI/CD**：GitHub Actions：lint → typecheck → unit → 回测回归 → 构建镜像 → 部署（形态待决策）。
- **版本与文档**：semver；每个核心模块 README；架构文档随实现更新。

---

## 6. 迁移路线

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| **P0 封板基线** | ✅ 已达成（算法冻结 + 时序归因验证完成） | 信号算法不再变更 |
| **P1 titan 唯一源** | 删 netease.ts；daily/enrich/refresh/verify 全部切 titan（kind=2 番号 + kind=0 赛果）；跑通 3 天回归（与网易口径对比一致） | 网易依赖 0；竞彩 3 天信号与旧口径一致 |
| **P2 服务化骨架** | pnpm workspace 拆分（collector/domain/store/server）；SQLite 落库；REST API + /healthz；定时任务（采集/结算）；日志/配置/错误规范 | API 可查当日信号；无手动脚本可完成每日闭环；`pnpm daily` 命令退役 |
| **P3 大众化** | SSR 页面（首页/每日/详情/归档/统计）；限流/缓存/安全头；脱敏全量校验；免责声明 | 外网可访问；无敏感词泄漏；压测 QPS 达标 |
| **P4 运维强化** | 监控告警、备份、优雅部署（蓝绿/滚动）、用户体系（可选） | 无人值守 30 天稳定运行 |

---

## 7. 风险与待决策点

| # | 事项 | 现状/建议 | 需要决策 |
| --- | --- | --- | --- |
| 1 | 存储选型 | 建议 SQLite（单机够用、零运维）；原始 JSON 保留 | Postgres？ |
| 2 | 部署形态 | 建议单机 Node 服务 + systemd/PM2；可选 Docker | 云主机/容器？ |
| 3 | 用户体系 | MVP 建议无账户公开访问 | 是否一期就要订阅/收藏？ |
| 4 | Web 框架 | 建议 Hono（轻量）+ SSR | Express/NestJS/Next？ |
| 5 | 前端形态 | 建议 SSR（SEO + 简单），不拆 SPA | 是否要独立前端？ |
| 6 | titan 风控 | 现 UA 轮换+重试已可用；server 常驻需控制频率 | 采集频率上限？ |
| 7 | 数据保留 | 原始 JSON 无限期 vs 定期归档 | 保留窗口？ |
| 8 | 半场比分 | 网易有半场比分，titan 列表无 → 命中口径只用全场 | 可接受？ |
| 9 | 画像模块 | duckdb 训练离线产物（teams.json），server 只读引用 | 训练何时刷新？ |

---

## 附录 0：封板基线 · 亚盘信号定稿（2026-08-13 下午更新）

> 本节为封板期记录，不落地代码；解封时按此规格实施。

### 0.1 9 月策略优先级（用户最终确认）

| 优先级 | 信号 | 定位 | 依据 |
| --- | --- | --- | --- |
| NO.1 核武 | S_GOAL_BED 温床大球 | 账户底座 | 98%（374 场） |
| NO.2 定盘 | SSR_B365_SNIPER 钉死+降水 | 战胜市场的 Alpha | 83%（双轨猎手全量 80%） |
| NO.3 熔断 | S_REDBAN_GUARD 退盘红线 | 保命符（禁止博弈区） | 100% 公司共识退盘 → 主胜 28.6% |

### 0.2 S_REDBAN_GUARD（红线熔断）设计规格

- **触发**：≥80%（建议 100%）有流水公司发生"平半→平手"（0.25→0）退盘。
- **验证依据**（4475 场全量回测，temp/ah-line-drop-audit*.mjs）：
  - 共识 ≥50%：让胜 46.2% ≈ 基线（无效，阈值太松）；
  - 共识 ≥80%：让胜 30.6%、主胜 30.6%、平局 33.3%；
  - **共识 100%：让胜 28.6%（<30%）、主胜 28.6%（基线 46.4% 的一半）、平局 34.3%（基线 2 倍）**；
  - 0-0 完场仅 ~3% → 定位是"主不胜"防御，不是"买平"。
- **定位**：系统级熔断（禁入），非方向信号——挂 referee 禁区层（与 TRAP 同构，无条件优先），执行口径 = 无论模型多看好主队，一律禁止买入主胜/让胜、仓位归零；**不反向买客队**。
- **数据源一致性要求**：检测必须与信号计算同源（统一用 pre 流水首末条，见 3.3.1 采集器设计）；若用 HandicapData details 的 firstDrawOdds/drawOdds，需先回测确认与 pre 口径触发一致，禁止两套数据混用。
- **案例**：2940111 累西腓航海（巴西乙）365/利记/平博三家 0.25→0、澳彩未退，1:1（让胜未打出）。

### 0.3 封板期审计结论（已记录，供解封决策）

| 项 | 结论 |
| --- | --- |
| V18（S16 宣称 88.9%） | 全量 57.1% → 按 <70% 纪律应剔除；弃 V18 后全链命中 67.3%→76.7%（-42% 触发量） |
| S22_BAIT（宣称 71%） | 15 家全量 54.5% → 不合格，且公司扩容只补产能不补质量 |
| V14 S23（宣称 80%） | 独立触发全量 55.6%（83% 为抢占后幸存者偏差）→ 需更大样本重标定 |
| V14 数据源 | 可改 pre 5 家流水（命中持平 68.4% vs 70.0%，NONE 46%→2%）→ P1 采集统一 |
| 双轨猎手 | 全量 80% 站得住（SNIPER 100% 小样本 / EU_FLOW 66.7% 小样本）→ 主信号保留 |

---

## 附录 A：脱敏映射表（对外强制）

| 内部词 | 对外 |
| --- | --- |
| titan007 / titan | 无赔率信息 / 赔率覆盖（按语境） |
| 网易 / jc / 竞彩 | 赛事 / 官方（按语境） |
| Bet365 / 澳彩 / 平博… | 公司 A/B/C 或隐藏 |
| 让球玩法 | 让球玩法（保留，无敏感） |
| 庄家 / 诱多 / 收割 | 中性表述 |
