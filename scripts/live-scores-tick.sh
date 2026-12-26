#!/bin/bash
# scripts/live-scores-tick.sh —— 比分直播快照：抓一次 → 有变化才推到 live 分支 → purge jsDelivr
#
# 用法：bash scripts/live-scores-tick.sh
# 退出码：0 = 正常（含无变化）；1 = 抓取或推送失败
#
# 设计要点：
#   - 只有比分/状态真的变了才推送，避免无意义的 commit（安静时段零推送）
#   - 推送到孤儿分支 live（只有 live-scores.json），每次 force push，历史恒定 1 个 commit
#   - 推完调用 jsDelivr purge，前端下一次轮询就能拿到新数据（CDN 默认缓存 12h）
set -uo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR" || exit 1
mkdir -p .data
LOG="$DIR/.data/live.log"
NODE=/opt/nodejs/22/bin/node
[ -x "$NODE" ] || NODE=node

# cron 极简环境缺代理/CA 会导致网易接口静默失败，复用 odds-flow 的运行环境快照
if [ -f "$DIR/.data/tick.env" ]; then
  set -a
  . "$DIR/.data/tick.env"
  set +a
fi

SEED="$DIR/.data/live-seeded"
FORCE=""
[ -f "$SEED" ] || FORCE="--force"
BEFORE=$(md5sum data/live-scores.json 2>/dev/null | awk '{print $1}')
"$NODE" scripts/live-scores.mjs $FORCE >> "$LOG" 2>&1 || { echo "[$(date '+%F %T')] 抓取失败" >> "$LOG"; exit 1; }
AFTER=$(md5sum data/live-scores.json 2>/dev/null | awk '{print $1}')
[ "$BEFORE" = "$AFTER" ] && exit 0

TOKEN=$(cat ~/.github_token 2>/dev/null)
[ -z "${TOKEN:-}" ] && { echo "[$(date '+%F %T')] 缺少 token" >> "$LOG"; exit 1; }

# 推到 main 的 data/live-scores.json（raw / jsDelivr 对 main 引用即时可用）
if ! git -C "$DIR" add -f data/live-scores.json 2>>"$LOG"; then exit 1; fi
if git -C "$DIR" diff --cached --quiet; then exit 0; fi
git -C "$DIR" -c user.name=m808824693 -c user.email=m808824693@users.noreply.github.com commit -qm "live: $(date '+%F %T') 比分快照" >> "$LOG" 2>&1
PUSHED=0
for attempt in 1 2; do
  if git -C "$DIR" push -q "https://x-access-token:${TOKEN}@github.com/m808824693/jc.git" main >> "$LOG" 2>&1; then PUSHED=1; break; fi
  git -C "$DIR" pull -q --rebase "https://x-access-token:${TOKEN}@github.com/m808824693/jc.git" main >> "$LOG" 2>&1 || true
done
[ "$PUSHED" = "1" ] || { echo "[$(date '+%F %T')] 推送失败" >> "$LOG"; exit 1; }

touch "$SEED"
curl -sS --max-time 12 "https://purge.jsdelivr.net/gh/m808824693/jc@main/data/live-scores.json" > /dev/null 2>&1
echo "[$(date '+%F %T')] pushed $(python3 -c "import json;d=json.load(open('data/live-scores.json'));print(len(d['m']),'场已开赛/',d['n'],'场进行中')" 2>/dev/null)" >> "$LOG"
exit 0
