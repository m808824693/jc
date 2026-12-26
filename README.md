# 竞彩赛程 · jc

每日自动更新的竞彩赛程静态页：**网易竞彩赔率** + **transfermarkt 球队/联赛画像** + **Dixon-Coles 模型输出**，
打包成一个自包含 HTML（零外部请求，手机浏览器离线可看）。

- 🌐 **主入口（GitHub Pages）**：https://m808824693.github.io/jc/
- 🟢 **只看今天（可装到桌面）**：https://m808824693.github.io/jc/today.html
- 🔵 **只看明天（可装到桌面）**：https://m808824693.github.io/jc/tomorrow.html
- 📊 **预测站（titan 三盘 · 走势图 · 球队画像 · 信号）**：https://m808824693.github.io/jc/prediction/
- 📱 备用镜像（豆包托管）：https://4msmgj1qcxzvg.doubao.link/app/app_17mdhys5bdn

三个链接各自有独立的 manifest / 图标：在手机上「添加到主屏幕」会得到三个互相独立的名片（`竞彩赛程`、`今天`、`明天`），
点「今天」进来默认停在今天，点「明天」默认停在明天；当天还没开售时页面会给出提示而不是空白。

## 结构

| 路径 | 说明 |
| --- | --- |
| `modules/source` | 数据源（网易竞彩接口）与数据结构校验 |
| `modules/profiles` | 球队/联赛画像挂载与 schema |
| `data/profiles` | 离线训练好的画像产物（duckdb → json），构建时直接读取 |
| `scripts/build-jc-site.mjs` | 上游构建脚本：拉取销售日 → 生成 `output/` 多页静态站 |
| `scripts/build-single-file.py` | 打包脚本：把 `output/` 合成单个 HTML（内联 Tailwind、日期切换、搜索、hash 路由） |
| `scripts/update-and-publish.sh` | 每日自动任务：构建 → 打包 → 更新 GitHub Pages → 更新豆包镜像 |
| `scripts/make-pwa-assets.py` | 生成 PWA 图标（512/192/180/maskable）、`manifest.webmanifest`、`sw.js`，输出到 `site/` |

## 命令

```bash
pnpm install
pnpm site:build 2026-12-19 2026-12-20 2026-12-21 2026-12-22   # 指定销售日，缺省=今天+明天
python3 scripts/build-single-file.py                          # 输出 ../竞彩赛程.html
bash scripts/update-and-publish.sh                            # 一条命令完成每日更新与发布
```

## 重建方式

| 方式 | 说明 |
| --- | --- |
| 自动 | 每天 07:45（北京时间）由外部定时任务执行 `scripts/update-and-publish.sh`：先自同步代码到本仓 `main` 最新版 → 拉数据 → 打包赛程站 → 跑 `pipeline` + `render` 建预测站 → 一起推 `gh-pages`（`/` 与 `/prediction/`）→ 更新豆包镜像 |
| 手动（网页/手机） | 仓库 → **Actions** → 「手动重建并发布」→ *Run workflow*（可填销售日，留空=今天前后各 2 天）；赛程站与预测站一起重建发布，预测站构建失败时沿用线上上一版 |
| 本地 | `bash scripts/update-and-publish.sh` |

> `gh-pages` 每次 force push，仓库只保留最新一版单页，不会随天数膨胀。
> 预测站构建失败时（titan 接口异常等）会沿用线上上一版 `/prediction/`，不会因 force push 变成 404。
> GitHub Actions 的 runner 在境外，实测可访问网易竞彩接口；若某天接口抖动导致失败，等自动任务或手动重跑即可。
> 注意：外部机器上的旧副本没有自同步逻辑，需先在那台机器上手动把代码同步到本仓 `main` 最新版一次；之后每次发布脚本会先自同步，合并到 `main` 的改动（如预测站布局）次日发布即生效。

## 页面说明

- **预测站入口**：标题下方一个胶囊按钮直跳 `/prediction/`；在 Pages 上会自动指向当天「每日汇总」（当天还没构建则回落预测站首页），本地文件与豆包镜像下指向线上绝对地址
- **日期胶囊**：全部 / 前天 / 昨天 / 今天，默认停在今天；按「番号 + 开赛时间」重算竞彩日，凌晨场归前一天
- **搜索**：球队 / 联赛 / 番号即时过滤，跨日期
- **详情**：胜平负与让球赔率、比分/进球数赔率 Top、DC 模型期望进球与概率分布、球队画像 PK、联赛画像
- **离线**：单文件不引用任何 CDN，飞行模式可打开
- **可安装（PWA）**：`manifest.webmanifest` + `sw.js` + 多尺寸图标；手机浏览器「添加到主屏幕」后像 App 一样全屏打开，断网也能看最近一次的内容（network-first，有网时永远是最新）

## 预测与赔率分析链路（titan007）

赛程站只做「看比赛」，这一套做「读赔率」：titan007 的三盘接口 → 信号计算 → 管线落盘 → eleventy 渲染成带走势图/画像/剧本的详情站。

**接口（`modules/source/`）**

| 接口 | 端点 | 模块 | 产出 |
| --- | --- | --- | --- |
| 列表 | `POST m.titan007.com/ChangeDate.ashx` | `titan.ts` `parseTitanList` / `resolveTitanId` | 比赛 id、联赛、开赛时间、主客队、竞彩编号 |
| 欧赔走势 | `txt.titan007.com/1x2/{id}.js` | `titan.ts` `parseTrendJs` / `getTrend` | 逐家公司 1x2 初盘/即时/变化点序列（`NormalizedTrend`） |
| 亚盘让球 | `m.titan007.com/HandicapDataInterface.ashx?oddskind=0` | `handicap.ts` `getHandicap` / `normalizeHandicap` | 15 家公司多档让球线 + 水位，归一化按线分桶 |
| 大小球 | 同上 `oddskind=1` | `handicap.ts` | 各公司大小球线 + 大/小球水位 |
| 赔率变化流水 | `POST odds.zgzcw.com/odds/oyzs_ajax.action`（页面 `odds.zgzcw.com/odds/oyzs/`） | `zgzcw.ts` `fetchZgzcwOdds` + `odds-flow.ts` `appendSnapshot` | 17 家公司 × 欧赔/亚盘/大小球的「初盘 + 即时」；由 5 分钟轮询累积成逐次变化流水 |
| 落盘 | — | `store.ts` | `data/matches/{id}/{info,eu_raw,ah_raw,ou_raw}.json` + 日期索引 |

> `resolveTitanId` 会按 `date → date-1 → date-2` 回查：titan 列表按「比赛日（跨夜场归前一日）」分组，而竞彩编号的星期是销售日口径，两者常差 1~2 天，只查当天会大面积找不到 id。
>
> **流水为什么换成 zgzcw**：原 `vip.titan007.com/changeDetail/handicap.aspx` 对机房出口做了 TLS 指纹级反爬——curl 报 `unexpected eof`、Node fetch 报 `UND_ERR_SOCKET`，只有完整浏览器上下文能拿 200，线上跑不动。`odds.zgzcw.com` 的 ajax 接口在任何网络下都稳定返回 JSON，且一次请求就能拿到**全部场次 × 17 家公司**的欧赔/亚盘/大小球，比原接口（单场单公司一次请求）效率高两个数量级。zgzcw 只给「初盘 + 即时」两档，所以逐次流水改为**每 5 分钟轮询 + 变化去重**生成：数值没动就不记，动了才追加一个点。
>
> **欧赔走势的公司名**：`txt.titan007.com/1x2/{id}.js` 里中文名同样是遮罩（`36*(英国)`、`澳*`、`威*(英国)`、`香港马*(中国香港)`），但**英文名那一列是完整的**（`Bet 365`/`Macauslot`/`William Hill`）。所以 `TITAN_1X2_CN` 表按 1x2 公司 id 补回中文名，`titanCompanyName()` 兜底用英文全名 —— 注意 1x2 与亚盘接口是两套 id（亚盘 1=澳彩、8=Bet365；1x2 80=澳门、281=Bet365），不要混用。
>
> **公司名显示（zgzcw 17 家）**：源站把 17 家公司的名字做了遮罩（`36*`、`ＳＢ/*`、`平*`…）。`modules/source/zgzcw.ts` 里的 `ZGW_COMPANY_FULL` 补回了业内通用称谓，`maskCompanyName()` 再按「前 4 字 + 星号」输出展示名（`Bet365 → Bet3**`、`Interwetten → Inte*******`、`威廉希尔` 正好 4 字不打码）。要改某个称谓，只动这张表一处，全站生效。
>
> 公司 id 对应关系（`ZGW_TO_TITAN_CID`）：`2(36*)→8 Bet365`、`22(平*)→47 平博`、`7(澳*)→1 澳彩`、`15(利*)→31 利记`、`136(香港马*)→48 香港马会`、`9(威*)→9 威廉希尔`；其余（立博/易胜博/韦德/Interwetten/12bet/10bet/18bet/盈禾/SBOBET）在 titan 亚盘体系无同名档，保留 zgzcw 自有 id。

**信号（`modules/signals/`）**

- 欧赔：`eu/eu-v1|v3|v4`、`odds/`（共识、组合、比分、剧本、走势、解释器）、`referee.ts` 裁判组判词
- 亚盘：`asian/`（v2~v19 各版本 + `ah-final.ts` 收敛版），输出档位/水位/主流判定/Q1-Q4 象限/让球买卖
- 大小球：`ou-v6.ts`（温床/精英狙击等）
- 共用：`factor.ts` 因子打分、`shared/predictive.ts` 时间与概率工具、`readable.ts` 中文指令生成

**线上**：https://m808824693.github.io/jc/prediction/ —— 首页是日期归档，点日期进「每日汇总」（三盘结论 + 玩法决策），点队名进单场详情（欧赔走势折线、亚盘变化、球队画像 PK、比分剧本）。

**命令**

```bash
pnpm pipeline                 # 拉今日场次 → 欧赔走势/亚盘/大小球 → 信号 → .data/pipeline-<date>.json
pnpm render                   # eleventy 两步构建 → output-prediction/（首页 + daily/ + 每场详情）
pnpm enrich                   # 给已有历史数据补三盘信号
pnpm fetch:history --from 2026-12-01 --days 7   # 历史列表 + 走势快照 → data/history/
pnpm fetch:store              # 按 matchId 目录化存原始数据 → data/matches/
pnpm fetch:odds-flow          # 抓一次赔率变化（zgzcw，今天+明天 × 17 家），5 分钟定时任务调的就是它
pnpm export:ah-history        # 把已累积的流水导出成 .train 训练集（亚盘 AhChange 结构）
pnpm verify                   # 赛后回测：命中率统计
pnpm typecheck && pnpm test    # 类型检查 + 三个冒烟测试
```

**目录约定**

| 路径 | 说明 |
| --- | --- |
| `.data/pipeline-<date>.json` | 管线快照（渲染唯一输入，gitignore） |
| `data/matches/{id}/` | 单场原始三盘数据（gitignore） |
| `data/history/<date>.json` | 历史列表快照（gitignore） |
| `data/odds-flow/<开赛日>/<竞彩编号>.json` | 赔率变化流水：每家公司 `first`（初盘）+ `points[]`（只在变化时追加的采样点） |
| `.train/zgzcw/<竞彩编号>/` | `pnpm export:ah-history` 导出的训练集（gitignore） |
| `output-prediction/` | eleventy 产物：`index.html`、`daily/<date>.html`、`<date>/<番号>_<主>_<客>.html` |
| `output/` | 竞彩赛程站产物（`pnpm site:build`），**与上面分开，避免互相覆盖** |

每日汇总页（`daily/<date>.html`）的三盘结论列在新版管线里由 `signals/asian` 反推（`src/site/_data/matches.js` 的 `dailyRowV2`），旧版 `eu/ah/ou` 结论对象仍优先使用。

**已知限制**

- 流水已全部换到 `odds.zgzcw.com`，不再依赖 `vip.titan007.com`（该域名在本机被 TLS 层拦截）。
- zgzcw 只提供「初盘 + 即时」，**无法回补历史日期的逐次流水**：`data/odds-flow/` 的深度随 5 分钟任务运行天数增长。历史训练集（`.train/titan*`）仍是老源留下的存量数据。
- 「每 5 分钟」的落地方式：平台级定时任务最小间隔为 1 小时，所以真正的 5 分钟粒度由**云主机内的用户 crontab** 提供：

  ```cron
  */5 11-21 * * * /bin/bash <repo>/scripts/odds-flow-tick.sh   # 11:00–21:55 每 5 分钟
  0 22 * * *      /bin/bash <repo>/scripts/odds-flow-tick.sh   # 22:00 最后一轮
  ```

  平台侧每小时唤醒一次做兜底 + 自愈（`--ensure-cron` 会重建 crontab、拉起 cron 守护进程，窗口内再抓一次）。每日 07:45 的发布脚本也会调用 `--ensure-cron`，避免容器重建后定时器丢失。
- **采样时段**：每天 11:00–22:00。窗口外 `odds-flow-tick.sh` 直接以 0 退出（只保留自愈动作），不会产生夜间空采样；手动补数据用 `bash scripts/odds-flow-tick.sh --force`。
- 页面为信息展示与复盘用途，不构成任何投注建议。

## 交锋 / 近况卡片（竞彩赛程详情页）

每个详情页有「交锋 · 近况」卡片：

- **两队交锋**：最近 10 次交手（日期 / 赛事 / 比分 / 主队视角胜平负、进失球）
- **双方近 10 场**：主队、客队各自最近 10 场（主客、对手、比分、胜平负），**对手用不同颜色区分**

数据源 `https://zq.titan007.com/analysis/{titanId}cn.htm`（对赛往绩 + 近期战绩）。该域名在 TLS 指纹层拦截 curl / node fetch，**只能用浏览器抓**，因此由 `scripts/scrape-h2h.py`（playwright）负责：
`build-jc-site.mjs` 先把网易番号 → titan id，写 jobs 文件交给它抓，缓存到 `data/h2h/{tid}.json`（默认 6 小时有效），抓不到就出占位，不影响页面构建。

```bash
pnpm site:build 2026-12-21        # 自动带上交锋数据
python3 scripts/scrape-h2h.py jobs.json --force   # 手动重抓
```

注意：源站限流很敏感（并发一高就 `ERR_HTTP2_PROTOCOL_ERROR`），脚本已改为**串行 + 1s 间隔 + 最多 4 次退避重试**；解释器固定优先 `/opt/python3.12/bin/python3`（cron 的 PATH 里 `/usr/bin/python3` 没装 playwright）。

## 数据来源与限制

- 竞彩赛程站：网易竞彩接口（唯一数据源）
- 预测链路：titan007（列表 / 欧赔走势 / 亚盘 / 大小球）+ 中国足彩网 zgzcw（赔率变化流水，5 分钟轮询）
- 画像：`transfermarkt-datasets` 离线训练产物，仅覆盖 31 个联赛；未覆盖联赛显示占位
- 页面为信息展示用途，不构成任何投注建议
