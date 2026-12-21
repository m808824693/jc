# 竞彩赛程 · jc

每日自动更新的竞彩赛程静态页：**网易竞彩赔率** + **transfermarkt 球队/联赛画像** + **Dixon-Coles 模型输出**，
打包成一个自包含 HTML（零外部请求，手机浏览器离线可看）。

- 🌐 **主入口（GitHub Pages）**：https://m808824693.github.io/jc/
- 🟢 **只看今天（可装到桌面）**：https://m808824693.github.io/jc/today.html
- 🔵 **只看明天（可装到桌面）**：https://m808824693.github.io/jc/tomorrow.html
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
| 自动 | 每天 07:45（北京时间）由外部定时任务执行 `scripts/update-and-publish.sh`：拉数据 → 打包 → 推 `gh-pages` → 更新豆包镜像 |
| 手动（网页/手机） | 仓库 → **Actions** → 「手动重建并发布」→ *Run workflow*（可填销售日，留空=今天前后各 2 天）；跑完自动更新页面 |
| 本地 | `bash scripts/update-and-publish.sh` |

> `gh-pages` 每次 force push，仓库只保留最新一版单页，不会随天数膨胀。
> GitHub Actions 的 runner 在境外，实测可访问网易竞彩接口；若某天接口抖动导致失败，等自动任务或手动重跑即可。

## 页面说明

- **日期胶囊**：全部 / 前天 / 昨天 / 今天，默认停在今天；按「番号 + 开赛时间」重算竞彩日，凌晨场归前一天
- **搜索**：球队 / 联赛 / 番号即时过滤，跨日期
- **详情**：胜平负与让球赔率、比分/进球数赔率 Top、DC 模型期望进球与概率分布、球队画像 PK、联赛画像
- **离线**：单文件不引用任何 CDN，飞行模式可打开
- **可安装（PWA）**：`manifest.webmanifest` + `sw.js` + 多尺寸图标；手机浏览器「添加到主屏幕」后像 App 一样全屏打开，断网也能看最近一次的内容（network-first，有网时永远是最新）

## 数据来源与限制

- 比赛与赔率：网易竞彩接口（唯一数据源）
- 画像：`transfermarkt-datasets` 离线训练产物，仅覆盖 31 个联赛；未覆盖联赛显示占位
- 页面为信息展示用途，不构成任何投注建议
