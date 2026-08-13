/**
 * fetch-jc-store.mjs —— 拉取竞彩场次原始数据（供 daily 使用，tsx 运行）
 * =================================================================
 * 1. 拉竞彩列表（网易 getMatches）→ 写 temp/jc-map.json
 * 2. titan 竞彩列表（kind=2）按番号反查 tid → 只拉竞彩场次的 store（data/matches/{tid}/）
 * 用法：tsx scripts/fetch-jc-store.mjs <date>
 *   （date = 售卖日；内部处理 date-1/date/date+1 三天）
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { getMatches } from "../modules/source/index.ts";
import { post } from "../modules/source/http.ts";
import { parseTitanList } from "../modules/source/titan.ts";
import { spawnSync } from "node:child_process";

const TITAN_LIST_EP = "https://m.titan007.com/ChangeDate.ashx";
const date = process.argv[2] ?? new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai" }).format(new Date()).split("/").map((p) => p.padStart(2, "0")).join("-");

function shiftDate(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
const dPrev = shiftDate(date, -1), dNext = shiftDate(date, 1);

// ── 1. 竞彩列表 → jc-map.json ──
console.log("── 1/2 竞彩列表 → temp/jc-map.json ──");
mkdirSync("temp", { recursive: true });
const jcByDate = {};
for (const d of [dPrev, date, dNext]) {
  try {
    const list = await getMatches(d);
    jcByDate[d] = list.map((m) => ({
      no: m.match_no, home: m.home, away: m.away, league: m.league,
      kickoff: m.kickoff_cn ?? m.kickoff ?? "",
    }));
    console.log(`  ${d}: 竞彩 ${jcByDate[d].length} 场`);
  } catch (e) {
    console.log(`  ${d}: 网易接口失败（${e?.message ?? e}）`);
    jcByDate[d] = [];
  }
}
writeFileSync(join("temp", "jc-map.json"), JSON.stringify(jcByDate, null, 1));

// ── 2. 反查竞彩 tid → 只拉竞彩场次 store ──
console.log("── 2/2 竞彩场次原始数据 → data/matches/{tid}/ ──");
const jcTids = new Set();
for (const d of [dPrev, date, dNext]) {
  try {
    const body = new URLSearchParams({ date: d, kind: "2", type: "1" }).toString();
    const text = await post(TITAN_LIST_EP, body, {
      headers: {
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15",
        Referer: "https://m.titan007.com/", Origin: "https://m.titan007.com",
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    const list = parseTitanList(text);
    for (const m of list) if (m.id) jcTids.add(String(m.id));
  } catch (e) { console.log(`  ${d}: titan 竞彩反查失败（${e?.message ?? e}）`); }
}
console.log(`  竞彩 titan id 共 ${jcTids.size} 个`);
if (jcTids.size) {
  const node = process.execPath;
  const tsxCli = join("node_modules", "tsx", "dist", "cli.mjs");
  // 起点用 dNext（最大日期）往前 3 天：覆盖 [dPrev, date, dNext] 全部——
  // 若用 dPrev 起点则漏掉 date 当天（竞彩新番号 tid 只在当天列表存在 → --only 过滤后为 0）
  const r = spawnSync(node, [tsxCli, "scripts/fetch-history.ts", "--from", dNext, "--days", "3", "--store", "--only", [...jcTids].join(","), "--concurrency", "5"], { stdio: "inherit" });
  if (r.status !== 0) { console.error(`✗ store 拉取失败 (exit ${r.status})`); process.exit(r.status ?? 1); }
} else {
  console.log("  ⚠️ 无竞彩 tid，跳过 store 拉取");
}
console.log("\nfetch-jc-store 完成");
