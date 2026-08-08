# 每日报告生成流程（PROCESS）

> 八步流水线：拉数据 → 情报检索(AI) → 市场分析(AI) → 比赛剧本(AI) → 生成比赛复盘md → 操盘手下注(AI) → 本地构建 → 推送 GitHub。
> 赛后另有**结算与下注复盘**步骤，两者放一起、不放在本流水线内：详见 `结算流程.md`（结算 → 复盘，复盘按 `prompts/复盘.md`）。
> 注意区分：本流程步骤 5 的「比赛复盘 md」是单场比赛报告（gen:md，不含下注信息）；「下注复盘」在结算流程.md。
> 在 WorkBuddy 中可直接说「**执行今日流程**」，即按本文档顺序执行。
>
> **2026-08-09**：`football-source` / `football-model` 已改为本仓模块  
> `modules/source`、`modules/profiles` 为仓库内模块。

## 前置条件

- 项目根：`F:\workspace\football-service\football-report`
- 依赖：`pnpm i`（含 `zod`；**无** git 依赖 football-source/model）
- 命令需用托管 Node：`C:/Users/chinj/.workbuddy/binaries/node/versions/22.22.2/node.exe`；
  pnpm 为 shell 脚本需 `bash ".../pnpm"` 包裹；node exe 直接调用（勿加 bash 前缀）
- git 已配置远程仓库与凭据（第 6 步 push 需要）

## 步骤 1：拉比赛 + 赔率走势（脚本）

```bash
cd F:/workspace/football-service/football-report
pnpm pipeline          # 等价：tsx scripts/pipeline.ts（默认取北京时间今日销售日，可传日期参数）
```

产物：
- `.data/pipeline-<date>.json`（比赛列表 + 赔率/隐含概率 + 联赛/球队画像 + 市场剧本比分 + 走势；**不含 DC 比分预测**）
- `data/<date>/<match_no>_trend.json`（每场走势，供市场分析与比赛剧本）

## 步骤 2：情报检索（AI 步骤）

对**每场比赛**逐场执行：读 `prompts/情报检索.md`（联网检索 6 大维度：阵容伤停/交易补强/赛事战意/赛程体能/近期状态/场外天气），
严格遵守其输出 JSON 结构，写入：
`data/<date>/<match_no>_intel.json`（match_no 如 `周五001`；目录用当日日期）

## 步骤 3：分析市场（AI 步骤）

对每场执行：读 `prompts/市场分析.md`，输入为该场的 `_intel.json` + `_trend.json` + `prompts/庄家操盘.md`，
按输出结构写入：`data/<date>/<match_no>_market.json`

## 步骤 4：比赛剧本（AI 步骤）

对每场执行：读 `prompts/比赛剧本.md`（爆冷途径推演，不判胜负），输入为该场在 `.data/pipeline-<date>.json`
中的记录（比赛玩法赔率/隐含概率 + 联赛画像 + 球队画像 + 市场剧本比分）+ `_market.json` + `_trend.json` + `_intel.json`，
按输出结构写入：`data/<date>/<match_no>_script.json`（渲染层按该文件存在与否显示「比赛剧本」模块）

## 步骤 5：生成比赛复盘 Markdown（脚本）

汇总每场比赛的全部分析（不含下注信息）为独立 md，方便后续复盘查询。

```bash
pnpm gen:md [日期]    # 等价：node scripts/gen-match-md.mjs [YYYY-MM-DD]（默认今日）
```

- 读取 `.data/pipeline-<date>.json` + 每场的 `_trend.json` / `_intel.json` / `_market.json` / `_script.json`（缺哪段跳哪段）
- 产物：`data/<date>/<match_no>.md`（每场一个文件）
- 内容：基本信息(联赛/开赛/比分) → 赔率与隐含概率 → 联赛/球队画像 → 赔率走势(主流公司初-即) → 情报检索(按6维度分组) → 市场分析(共识/分歧/倾向/操盘推测/市场故事) → 比赛剧本(过程路径/爆冷路径/过程叙述)
- **不含下注信息**；幂等，可重复执行覆盖
- 赛后重跑 `pnpm pipeline` 刷新赛果后再 `pnpm gen:md` 可补上比分

## 步骤 6：操盘手下注（AI 决策步骤）

读 `prompts/操盘手.md`（含 `prompts/竞彩玩法.md` 玩法知识），输入为当日全部比赛的报告
（`_intel.json` / `_trend.json` / `_market.json` / `_script.json` + pipeline 赔率/画像）+ `bank.json`（资金账本），
独立思考后输出下注单：`data/bets/<date>_bets.json`。
资金纪律：**当日下注总金额 ≤ 剩余本金 10%**；禁止无脑选赔率最大方。

## 步骤 7：本地构建（脚本）

```bash
pnpm render           # 两步构建：先生成比赛 html，再生成首页（node scripts/run-eleventy.mjs detail && ...）
```

产物：`output/index.html` + `output/<date>/*.html`（情报/市场故事/比赛剧本模块按对应 json 存在与否自动显示）

## 步骤 8：推送 GitHub（需确认）

产物推送到**独立仓库** `https://github.com/chinjiaqing/jc-daily-report.git`（专门存放 Pages 产物，`docs/` 为其独立 git 仓库）。

**注意**：GitHub 直连可能超时（网络环境限制），推送前先设置本地代理（在 git bash 中执行）：

```bash
pnpm deploy:pages                                       # output/ → docs/ + .nojekyll，自动 commit（不推）
https_proxy=http://127.0.0.1:7897 pnpm deploy:pages --push   # 经代理 push 到 jc-daily-report
```

- `docs/` 首次执行时自动 `git init -b main` 并配置 remote（后续复用）
- 代理端口 `7897` 是本地代理默认值；若你的代理端口不同，替换环境变量即可
- GitHub Pages 配置：jc-daily-report 仓库 → Settings → Pages → Deploy from a branch → **main / "/"（根目录）**
- 推送后 Pages 自动更新，无需其他操作

## 失败与重跑

- 任一步失败：修复后从该步重跑即可（各步幂等，产物按文件名覆盖）
- 情报/市场/剧本/下注某场失败：只重跑该场，不必全量
- 重新拉取会覆盖当日 trend/intel/market/script 文件；构建总以最新产物为准

## 赛后结算与复盘（详见 结算流程.md）

比赛结束后（次日或当晚）执行，跟踪与归档下注结果，**结算后按 `prompts/复盘.md` 复盘**。
本流水线内不展开复盘细节，完整流程（刷新赛果 → 结算 → 渲染推送 → 复盘）见 `结算流程.md`：

```bash
pnpm settle [日期]    # 等价：tsx scripts/settle.ts [YYYY-MM-DD]
```

- 读 `data/bets/<date>_bets.json`（下注单）→ 对照 pipeline 赛果判定每注（单关/串关 legs）
- 回填每注 `status`（won/lost/void）与 `payout`，更新 `bank.json`（余额/累计投入/回报/命中率）
- 幂等：已结算注单跳过，可重复执行；无下注单则提示跳过
- 当日下注限额：`bank.json.daily.limit_today` = 余额 × 10%，由 settle 每次滚动更新

## 备注

- 提示词中的数据引用与输出路径统一为**相对项目根的路径**（如 `data\{YYYY-MM-DD}\{周五001}_intel.json`），执行时以项目根为工作目录；移动整个项目目录无需改提示词（勿回退为绝对路径）
- 市场分析引用的走势文件是 `_trend.json`（非 `_intel.json`），已修正
- 比赛剧本输出 `_script.json`，渲染层尚未接入（数据就绪后需在 matches.js + 模板中按 `_market.json` 同模式添加）
- **预测**不在本八步内：独立见 `预测流程.md`（`prompts/预测师.md` → `data/predictions/{date}_predictions.json` → 详情页末「我方预测」）；操盘手不得推翻预测
