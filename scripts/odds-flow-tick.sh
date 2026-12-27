#!/usr/bin/env bash
# odds-flow-tick.sh —— 赔率变化抓取（zgzcw 欧亚指数），供 cron / 定时任务调用
#
# 采样窗口：每天 11:00 ~ 22:00（仅这个区间内真正抓取；窗口外只做定时器自愈）
#
# 用法：
#   bash scripts/odds-flow-tick.sh                 # 窗口内抓一次（静默；窗口外自动跳过）
#   bash scripts/odds-flow-tick.sh --ensure-cron   # 先确保 crontab/cron 进程就绪，再按窗口抓
#   bash scripts/odds-flow-tick.sh --force         # 忽略时间窗强制抓一次（手动补数据用）
#
# 说明：平台级定时任务最小间隔为 1 小时，无法直接表达「每 5 分钟」，
#   因此 5 分钟粒度由云主机内的用户 crontab 提供（cron 守护进程 + 本脚本），
#   平台侧每小时唤醒一次做兜底 + 自愈（重建 crontab、重启 cron、窗口内再抓一次）。
#
# 静默执行：正常无输出；异常只写 .data/odds-flow.log，日志超 1MB 自动截断。
set -uo pipefail

REPO_DIR="/home/user/Doubao/chats/38412898277926949/football-analysis"
TICK="$REPO_DIR/scripts/odds-flow-tick.sh"
LIVE_TICK="$REPO_DIR/scripts/live-scores-tick.sh"
CRON_BLOCK="*/5 11-21 * * * /bin/bash $TICK
0 22 * * * /bin/bash $TICK"

cd "$REPO_DIR" 2>/dev/null || exit 1
export PATH="/opt/nodejs/22/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export TZ="Asia/Shanghai"
mkdir -p .data

# ── 运行环境快照：cron 的极简 env 里没有代理、也没有自签 CA（NODE_EXTRA_CA_CERTS），
#   titan007 直连会 503/解析不到场次。交互执行/平台小时任务时把这几项落盘一次，cron 复用。
if [ -n "${NODE_EXTRA_CA_CERTS:-}${https_proxy:-}${HTTPS_PROXY:-}" ]; then
  ( umask 077; env | grep -E '^(https?_proxy|HTTPS?_PROXY|no_proxy|NO_PROXY|all_proxy|ALL_PROXY|NODE_EXTRA_CA_CERTS|NODE_PATH|SSL_CERT_FILE|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE)=' > .data/tick.env ) 2>/dev/null || true
fi
if [ -f .data/tick.env ]; then
  set -a; . .data/tick.env 2>/dev/null; set +a
fi

LOG=".data/odds-flow.log"
if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG" 2>/dev/null || echo 0)" -gt 1048576 ]; then
  : > "$LOG"
fi

FORCE=0
ENSURE=0
for a in "$@"; do
  case "$a" in
    --ensure-cron) ENSURE=1 ;;
    --force) FORCE=1 ;;
  esac
done

# ── 自愈：保证 cron 守护进程在跑、crontab 条目是当前版本的 11:00~22:00 窗口 ──
if [ "$ENSURE" = "1" ]; then
  if ! pgrep -x cron >/dev/null 2>&1; then
    ( sudo -n /usr/sbin/service cron start >/dev/null 2>&1 \
      || /usr/sbin/service cron start >/dev/null 2>&1 ) || true
  fi
  # 比分直播已迁到 GitHub Actions（.github/workflows/live-scores.yml，每 5 分钟），
  # 本机不再跑 live-scores tick：清掉旧 crontab 条目，避免双写快照
  if crontab -l 2>/dev/null | grep -qF "$LIVE_TICK"; then
    crontab -l 2>/dev/null | grep -vF "$LIVE_TICK" | crontab - 2>/dev/null \
      && echo "[$(date '+%F %T')] 已移除本机比分直播 crontab（迁至 GitHub Actions）" >> "$LOG"
  fi
  if ! crontab -l 2>/dev/null | grep -qF "*/5 11-21 * * * /bin/bash $TICK"; then
    ( crontab -l 2>/dev/null | grep -v "odds-flow-tick.sh"; printf '%s\n' "$CRON_BLOCK" ) | crontab - 2>/dev/null \
      && echo "[$(date '+%F %T')] 已重建 11:00~22:00 采样 crontab" >> "$LOG"
  fi
fi

# ── 采样窗口：11:00 ~ 22:00（22:00 整点为本窗口最后一轮）──
H=$(date +%-H)
M=$(date +%-M)
IN_WINDOW=0
if [ "$H" -ge 11 ] && { [ "$H" -lt 22 ] || { [ "$H" -eq 22 ] && [ "$M" -eq 0 ]; }; }; then
  IN_WINDOW=1
fi
if [ "$IN_WINDOW" = "0" ] && [ "$FORCE" = "0" ]; then
  exit 0
fi

if [ ! -x "node_modules/.bin/tsx" ]; then
  echo "[$(date '+%F %T')] 缺少 node_modules/.bin/tsx，跳过（请先 pnpm install）" >> "$LOG"
  exit 1
fi

# 数据源：titan007（zgzcw 的 odds 子域对本机 IP 长期 418，已弃用）
timeout 240 ./node_modules/.bin/tsx scripts/fetch-odds-flow-titan.mjs --quiet >> "$LOG" 2>&1
code=$?
if [ "$code" -ne 0 ]; then
  echo "[$(date '+%F %T')] fetch-odds-flow-titan 退出码 $code" >> "$LOG"
fi
exit "$code"
