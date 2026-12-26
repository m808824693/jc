#!/usr/bin/env bash
# 每日早晨：拉取最新竞彩赛程 → 重新打包单文件 → 重新发布同一个在线页面
# 用法：bash scripts/update-and-publish.sh
set -uo pipefail

REPO_DIR="/home/user/Doubao/chats/38412898277926949/football-analysis"
PROJ_DIR="$(dirname "$REPO_DIR")"
OUT_FILE="$PROJ_DIR/竞彩赛程.html"
APP_ID="app_17mdhys5bdn"

export PATH="/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:$PATH"
export TZ="Asia/Shanghai"
# shellcheck disable=SC1090
[ -f "$HOME/.profile" ] && source "$HOME/.profile" >/dev/null 2>&1

log() { echo "[$(date '+%F %T')] $*"; }

cd "$REPO_DIR" 2>/dev/null || {
  log "项目目录不存在，重新克隆"
  mkdir -p "$REPO_DIR"
  git clone --depth 1 https://github.com/m808824693/jc.git "$REPO_DIR" || exit 1
  cd "$REPO_DIR" || exit 1
}

# ── 自同步：每次发布前先把代码同步到 m808824693/jc 的 main 最新版 ──
# 背景：本目录是外部机器上的长期副本，合并到 jc main 的改动（如预测站新布局）
# 不会自动到达这里；不同步就会一直用旧代码构建。未跟踪的本地数据
# （.data/、data/odds-flow/ 等）不受 reset --hard 影响，会保留。
# 同步后重新执行自身一次（JC_SYNCED 防循环），保证新版脚本逻辑也生效。
if [ -z "${JC_SYNCED:-}" ] && git rev-parse --git-dir >/dev/null 2>&1; then
  git remote get-url jc >/dev/null 2>&1 || git remote add jc https://github.com/m808824693/jc.git
  if git fetch -q jc main && git reset -q --hard FETCH_HEAD; then
    log "代码已同步到 jc main 最新版（$(git rev-parse --short HEAD)），重新执行发布脚本"
    JC_SYNCED=1 exec bash "$REPO_DIR/scripts/update-and-publish.sh" "$@"
  else
    log "同步 jc main 失败，沿用本地代码继续发布"
  fi
fi

# 依赖自检
if [ ! -x "node_modules/.bin/tsx" ]; then
  log "安装依赖"
  pnpm install --prefer-offline || pnpm install || exit 1
fi

# 拉取窗口：今天前 2 天 ~ 后 2 天，覆盖已经开售的跨日场次
DATES=()
for off in -2 -1 0 1 2; do DATES+=("$(date -d "$off day" +%F)"); done
log "构建销售日: ${DATES[*]}"

rm -rf output
pnpm site:build "${DATES[@]}" || log "构建有日期拉取失败，继续用已拿到数据"
[ -f output/index.html ] || { log "构建失败：没有 output/index.html"; exit 1; }

log "打包单文件"
python3 scripts/build-single-file.py || { log "打包失败"; exit 1; }
[ -f "$OUT_FILE" ] || { log "产物不存在: $OUT_FILE"; exit 1; }
log "产物大小: $(du -h "$OUT_FILE" | cut -f1)"

# ── 0.4) 赔率流水：自愈 5 分钟抓取定时器 + 顺带抓一次（zgzcw 源）──
if [ -x scripts/odds-flow-tick.sh ] || [ -f scripts/odds-flow-tick.sh ]; then
  log "赔率流水：自愈 crontab + 抓取一次"
  bash scripts/odds-flow-tick.sh --ensure-cron || log "赔率流水抓取失败（不影响主站）"
else
  log "未找到 scripts/odds-flow-tick.sh，跳过赔率流水"
fi

# ── 0.5) 预测站（titan 三盘 + 信号 + eleventy）：失败只跳过，不影响赛程主站 ──
PRED_DIR="output-prediction"
PRED_OK=0
rm -rf "$PRED_DIR"
log "构建预测站：pipeline（titan 列表/欧赔走势/亚盘/大小球）"
if timeout 720 pnpm pipeline >/tmp/pred-build.log 2>&1; then
  # 昨日汇总页的完赛比分：pipeline 只跑今日，昨日的 pipeline 文件还是赛前状态，
  # 渲染前刷新一次赛果，历史归档/昨日汇总才能显示比分与命中（失败不阻断发布）
  YDAY="$(date -d 'yesterday' +%F)"
  if [ -f ".data/pipeline-$YDAY.json" ]; then
    timeout 120 ./node_modules/.bin/tsx scripts/refresh-results.mjs "$YDAY" >>/tmp/pred-build.log 2>&1 \
      && log "昨日（$YDAY）赛果已刷新" || log "昨日赛果刷新失败，汇总页保留赛前状态"
  fi
  log "pipeline 完成，开始 eleventy 渲染"
  if timeout 300 pnpm render >>/tmp/pred-build.log 2>&1 && [ -f "$PRED_DIR/index.html" ]; then
    PRED_OK=1
    log "预测站已生成: $PRED_DIR ($(du -sh "$PRED_DIR" | cut -f1))"
  else
    log "eleventy 渲染失败（详情见 /tmp/pred-build.log 末尾）"
    tail -5 /tmp/pred-build.log
  fi
else
  log "pipeline 失败（titan 接口或网络异常），本次不更新预测站"
  tail -5 /tmp/pred-build.log
fi

# ── 1) GitHub Pages：把单页覆盖推到 gh-pages 分支（force push，不累积历史）──
GH_REPO="m808824693/jc"
GH_DIR="$(mktemp -d)"
TOKEN="$(cat "$HOME/.github_token" 2>/dev/null || true)"
if [ -n "${TOKEN:-}" ]; then
  GH_URL="https://x-access-token:${TOKEN}@github.com/${GH_REPO}.git"
else
  GH_URL="https://github.com/${GH_REPO}.git"
fi
cp "$OUT_FILE" "$GH_DIR/index.html"
# 比分直播兜底快照（前端第三/四源，主源是 jsDelivr/raw 上的 main 分支）
[ -f data/live-scores.json ] && cp -f data/live-scores.json "$GH_DIR/live-scores.json"
touch "$GH_DIR/.nojekyll"
# PWA 附属资源（图标 / manifest / service worker）
if [ -d site ]; then cp -f site/* "$GH_DIR"/; else
  python3 scripts/make-pwa-assets.py >/dev/null 2>&1 && cp -f site/* "$GH_DIR"/
fi
# 预测站挂在 /prediction/ 子路径（产物内部全是相对链接，子目录可直接访问）
if [ "$PRED_OK" = "1" ] && [ -d "$PRED_DIR" ]; then
  mkdir -p "$GH_DIR/prediction"
  cp -R "$PRED_DIR"/. "$GH_DIR/prediction"/
  log "已附带预测站: /prediction/"
else
  # 本次没生成：从 gh-pages 取回上一版 prediction/，避免 force push 把线上预测站冲成 404
  if ( cd "$GH_DIR" && git init -q -b gh-pages >/dev/null 2>&1 \
       && git fetch -q --depth 1 "$GH_URL" gh-pages >/dev/null 2>&1 \
       && git checkout -q FETCH_HEAD -- prediction >/dev/null 2>&1 && [ -d prediction ] ); then
    log "预测站本次未重建，已沿用线上上一版"
  else
    log "预测站本次未重建，线上无旧版可沿用（/prediction/ 暂不可用）"
  fi
fi
if ( cd "$GH_DIR" && git init -q -b gh-pages && git add -A && \
     git -c user.name="m808824693" -c user.email="m808824693@users.noreply.github.com" \
         commit -qm "site: $(date +%F) 竞彩赛程" && \
     git push -f "$GH_URL" gh-pages >/dev/null 2>&1 ); then
  log "GitHub Pages 已更新: https://m808824693.github.io/jc/"
  [ "$PRED_OK" = "1" ] && log "预测站: https://m808824693.github.io/jc/prediction/"
else
  log "GitHub Pages 更新失败（本地文件已更新）"
fi
rm -rf "$GH_DIR"

# ── 2) 豆包镜像：重新发布到同一个在线页面（app_id 固定，链接不变）──
cd "$PROJ_DIR" || exit 1
RESP="$(lark-cli apps +deploy --file-path ./竞彩赛程.html --app-id "$APP_ID" 2>&1 | tail -40)"
echo "$RESP"
if echo "$RESP" | grep -q '"ok": *true'; then
  RID="$(echo "$RESP" | sed -n 's/.*"release_id": *"\([0-9]*\)".*/\1/p' | head -1)"
  log "已提交发布 release_id=$RID"
else
  log "发布提交失败（本地文件已更新）"
  exit 1
fi

# 等发布完成（最多约 90 秒），失败不影响本地文件
for _ in $(seq 1 15); do
  sleep 6
  ST="$(lark-cli apps +release-get --app-id "$APP_ID" --release-id "$RID" 2>/dev/null | sed -n 's/.*"status": *"\([a-z]*\)".*/\1/p' | tail -1)"
  log "发布状态: ${ST:-unknown}"
  case "$ST" in
    finished|published|success) log "发布完成"; exit 0 ;;
    failed|error) log "发布失败"; exit 1 ;;
  esac
done
log "发布状态轮询超时，稍后可手动复查"
exit 0
