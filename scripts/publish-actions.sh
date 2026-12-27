#!/usr/bin/env bash
# GitHub Actions 每日发布：竞彩赛程站 + 预测站 → gh-pages
# 替代豆包机器上的 update-and-publish.sh（不含豆包镜像发布）。
# 状态持久化：历史 pipeline 快照存仓库 data/pipeline/，构建前恢复到 .data/，
# 构建后由 workflow 把新快照提交回 main，历史归档因此连续。
set -uo pipefail
export TZ="Asia/Shanghai"
log() { echo "[$(date '+%F %T')] $*"; }

# 恢复历史 pipeline 快照（归档/昨日汇总/命中统计依赖）
mkdir -p .data data/pipeline
cp -f data/pipeline/pipeline-*.json .data/ 2>/dev/null || true
log "已恢复历史 pipeline 快照 $(ls .data/pipeline-*.json 2>/dev/null | wc -l) 份"

DATES=()
for off in -2 -1 0 1 2; do DATES+=("$(date -d "$off day" +%F)"); done
log "构建销售日: ${DATES[*]}"

rm -rf output
pnpm site:build "${DATES[@]}" || log "构建有日期拉取失败，继续用已拿到数据"
[ -f output/index.html ] || { log "构建失败：没有 output/index.html"; exit 1; }

OUT_FILE="$(mktemp -d)/竞彩赛程.html"
python3 scripts/build-single-file.py "$OUT_FILE" || { log "打包失败"; exit 1; }
log "产物大小: $(du -h "$OUT_FILE" | cut -f1)"

# 预测站：失败只跳过，不影响赛程主站
PRED_DIR="output-prediction"
PRED_OK=0
rm -rf "$PRED_DIR"
log "构建预测站：pipeline"
if timeout 720 pnpm pipeline >/tmp/pred-build.log 2>&1; then
  YDAY="$(date -d 'yesterday' +%F)"
  if [ -f ".data/pipeline-$YDAY.json" ]; then
    timeout 120 ./node_modules/.bin/tsx scripts/refresh-results.mjs "$YDAY" >>/tmp/pred-build.log 2>&1 \
      && log "昨日（$YDAY）赛果已刷新" || log "昨日赛果刷新失败，汇总页保留赛前状态"
  fi
  if timeout 300 pnpm render >>/tmp/pred-build.log 2>&1 && [ -f "$PRED_DIR/index.html" ]; then
    PRED_OK=1
    log "预测站已生成"
  else
    log "eleventy 渲染失败"; tail -5 /tmp/pred-build.log
  fi
else
  log "pipeline 失败，本次不更新预测站"; tail -5 /tmp/pred-build.log
fi

# 保存 pipeline 快照回仓库状态目录（workflow 负责提交）
cp -f .data/pipeline-*.json data/pipeline/ 2>/dev/null || true

# 组装 gh-pages 内容
GH_URL="https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
GH_DIR="$(mktemp -d)"
cp "$OUT_FILE" "$GH_DIR/index.html"
[ -f data/live-scores.json ] && cp -f data/live-scores.json "$GH_DIR/live-scores.json"
touch "$GH_DIR/.nojekyll"
if [ -d site ]; then cp -f site/* "$GH_DIR"/; else
  python3 scripts/make-pwa-assets.py >/dev/null 2>&1 && cp -f site/* "$GH_DIR"/
fi
if [ "$PRED_OK" = "1" ] && [ -d "$PRED_DIR" ]; then
  mkdir -p "$GH_DIR/prediction"
  cp -R "$PRED_DIR"/. "$GH_DIR/prediction"/
  log "已附带预测站: /prediction/"
else
  if ( cd "$GH_DIR" && git init -q -b gh-pages >/dev/null 2>&1 \
       && git fetch -q --depth 1 "$GH_URL" gh-pages >/dev/null 2>&1 \
       && git checkout -q FETCH_HEAD -- prediction >/dev/null 2>&1 && [ -d prediction ] ); then
    log "预测站本次未重建，已沿用线上上一版"
  else
    log "预测站本次未重建，线上无旧版可沿用"
  fi
fi

# force push gh-pages（单提交，不累积历史）；origin 带 Actions token
cd "$GH_DIR"
git init -q -b gh-pages
git remote add origin "$GH_URL"
git add -A
git -c user.name="m808824693" -c user.email="m808824693@users.noreply.github.com" \
    commit -qm "site: $(date +%F) 竞彩赛程 (Actions)"
git push -f origin gh-pages || { log "GitHub Pages 更新失败"; exit 1; }
log "GitHub Pages 已更新: https://m808824693.github.io/jc/"
