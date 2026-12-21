/**
 * daily.mjs —— 一键每日流程（数据拉取 + 信号 + 渲染）
 * =====================================================
 * 用户定稿（2026-08-13）：目录化拉取（data/matches/{matchId}/ 原始数据 + 亚盘真走势）接入 daily
 *
 * 流程（date = 竞彩售卖日，默认北京时间今天）：
 *   1. 拉取 titan 全量 → data/matches/{matchId}/（store 目录化，info/eu_raw/ah_raw/ou_raw，亚盘真走势流水）
 *      tsx scripts/fetch-history.ts --from <date> --days 3 --store   ← 跨 date-1/date/date+1 覆盖竞彩凌晨场
 *   2. 拉取竞彩列表 → 重建 temp/jc-map.json（网易 getMatches，供 enrich 使用）
 *   3. enrich 三盘信号 → .data/pipeline-<date>.json（双轨猎手/V18/V14 + 分层门控 + 仲裁执行指令）
 *   4. eleventy 渲染（detail + main）
 *
 * 用法：pnpm daily [YYYY-MM-DD]   （与旧 pipeline.ts 版 daily 同签名，内部已切 enrich 链路）
 */
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const arg = process.argv.slice(2).find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
const date = arg ?? new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai" }).format(new Date()).split("/").map((p) => p.padStart(2, "0")).join("-");
console.log(`\n═══════════ daily 一键流程 ═══════════`);
console.log(`目标售卖日: ${date}\n`);

const step = (name) => console.log(`\n── ${name} ──`);
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) { console.error(`✗ 失败: ${cmd} ${args.join(" ")} (exit ${r.status})`); process.exit(r.status ?? 1); }
  return r;
};
// Windows 下脚本统一走 node（tsx 用 cli.mjs 直入，避免 .bin sh 脚本不可执行）
const node = process.execPath;
const tsxCli = join("node_modules", "tsx", "dist", "cli.mjs");
const runTsx = (script, args) => run(node, [tsxCli, script, ...args]);
const runNode = (script, args) => run(node, [script, ...args]);

// 日期运算（纯字符串，避免时区偏移）
function shiftDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
const dPrev = shiftDate(date, -1), dNext = shiftDate(date, 1);

// ── 1+2. 竞彩列表 + 竞彩场次原始数据（只拉竞彩，不拉全量） ──
step(`1-2/4 竞彩列表 + 竞彩场次 store（${dPrev} ~ ${dNext}，亚盘真走势流水）`);
runTsx("scripts/fetch-jc-store.mjs", [date]);

// ── 3. enrich 三盘信号 ──
step(`3/4 enrich 三盘信号 → .data/pipeline-${date}.json`);
runTsx("scripts/enrich-signals.mjs", [date]);

// ── 4. eleventy 渲染 ──
step("4/4 eleventy 渲染（detail + main）");
runNode("scripts/run-eleventy.mjs", ["detail"]);
runNode("scripts/run-eleventy.mjs", []);

console.log(`\n═══════════ daily 完成：${date} ═══════════`);
console.log("查看: output/daily/<date>.html（本地服务器 8931 可直接预览）");
