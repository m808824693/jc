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
  git clone --depth 1 https://github.com/chinjiaqing/football-analysis.git "$REPO_DIR" || exit 1
  cd "$REPO_DIR" || exit 1
}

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

# 重新发布到同一个在线页面（app_id 固定，链接不变）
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
