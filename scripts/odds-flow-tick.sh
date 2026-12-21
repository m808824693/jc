#!/usr/bin/env bash
# odds-flow-tick.sh —— 赔率变化抓取（zgzcw 欧亚指数），供 cron / 定时任务调用
#
# 用法：
#   bash scripts/odds-flow-tick.sh                 # 只抓一次（静默）
#   bash scripts/odds-flow-tick.sh --ensure-cron   # 先确保「每 5 分钟」crontab 存在与 cron 进程在跑，再抓一次
#
# 说明：平台级定时任务最小间隔为 1 小时，无法直接表达「每 5 分钟」，
#   因此 5 分钟粒度由云主机内的用户 crontab 提供（cron 守护进程 + 本脚本），
#   平台侧每小时唤醒一次做兜底 + 自愈（重建 crontab、重启 cron、抓一次）。
#
# 静默执行：正常无输出；异常只写 .data/odds-flow.log，日志超 1MB 自动截断。
set -uo pipefail

REPO_DIR="/home/user/Doubao/chats/38412898277926949/football-analysis"
CRON_LINE="*/5 * * * * /bin/bash $REPO_DIR/scripts/odds-flow-tick.sh"

cd "$REPO_DIR" 2>/dev/null || exit 1
export PATH="/opt/nodejs/22/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export TZ="Asia/Shanghai"
mkdir -p .data

LOG=".data/odds-flow.log"
if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  : > "$LOG"
fi

# ── 自愈：保证 cron 守护进程在跑、crontab 条目存在（容器重启后可能丢）──
if [ "${1:-}" = "--ensure-cron" ]; then
  if ! pgrep -x cron >/dev/null 2>&1; then
    ( sudo -n /usr/sbin/service cron start >/dev/null 2>&1 \
      || /usr/sbin/service cron start >/dev/null 2>&1 ) || true
  fi
  if ! crontab -l 2>/dev/null | grep -q "odds-flow-tick.sh"; then
    ( crontab -l 2>/dev/null | grep -v "odds-flow-tick.sh"; echo "$CRON_LINE" ) | crontab - 2>/dev/null \
      && echo "[$(date '+%F %T')] 已重建 5 分钟 crontab" >> "$LOG"
  fi
fi

if [ ! -x "node_modules/.bin/tsx" ]; then
  echo "[$(date '+%F %T')] 缺少 node_modules/.bin/tsx，跳过（请先 pnpm install）" >> "$LOG"
  exit 1
fi

timeout 150 ./node_modules/.bin/tsx scripts/fetch-odds-flow.mjs --quiet >> "$LOG" 2>&1
code=$?
if [ "$code" -ne 0 ]; then
  echo "[$(date '+%F %T')] fetch-odds-flow 退出码 $code" >> "$LOG"
fi
exit "$code"
