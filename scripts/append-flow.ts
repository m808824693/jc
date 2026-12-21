/**
 * 为已拉取的 data/history/{date}.json 补拉大小球流水（oddskind=1）与亚盘流水（oddskind=0）。
 * 复用 getHandicap（HandicapDataInterface）→ 每家公司 details[]（初盘 first*Odds / 即时 *Odds）。
 *
 * 用法：
 *   pnpm tsx scripts/append-flow.ts --from 2026-08-11 --days 7
 *   pnpm tsx scripts/append-flow.ts --from 2026-08-11 --days 7 --ou-only   # 只补大小球，不补亚盘
 *
 * 输出：原地改写 data/history/{date}.json（matches[].ou_flow / matches[].asian_flow）
 * 断点续拉：已有 ou_flow 的场次跳过。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { getHandicap } from "../modules/source/index.ts";

function parseArgs() {
  const a = process.argv.slice(2);
  const get = (k: string, d?: string) => {
    const i = a.indexOf(k);
    return i >= 0 && a[i + 1] ? a[i + 1] : d;
  };
  return {
    from: get("--from", process.env.FROM_DATE || "2026-08-11") ?? "2026-08-11",
    days: Number(get("--days", "7")),
    ouOnly: a.includes("--ou-only"),
    concurrency: Number(get("--concurrency", "2")),
  };
}

function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** 归一化流水：每家公司一条 {company, first:{line,home,away}, now:{line,home,away}, steps, stopped} */
function flowOf(raw: any): any[] {
  const out: any[] = [];
  for (const c of raw.companies ?? []) {
    const company = c.nameCn || c.nameEn || String(c.companyId);
    if (!company) continue;
    const details = (c.details ?? []).filter((d: any) => d.num != null);
    if (details.length < 2) continue; // 无流水变化 → 跳过
    const sorted = details.slice().sort((a: any, b: any) => +a.modifyTime - +b.modifyTime);
    const firstRec = sorted[0], lastRec = sorted[sorted.length - 1];
    const pick = (rec: any, preferFirst: boolean) => {
      const line = preferFirst ? (rec.firstDrawOdds ?? rec.drawOdds) : (rec.drawOdds ?? rec.firstDrawOdds);
      const home = preferFirst ? (rec.firstHomeOdds ?? rec.homeOdds) : (rec.homeOdds ?? rec.firstHomeOdds);
      const away = preferFirst ? (rec.firstAwayOdds ?? rec.awayOdds) : (rec.awayOdds ?? rec.firstAwayOdds);
      return { line: line ?? 0, home: home ?? null, away: away ?? null };
    };
    out.push({
      company,
      first: pick(firstRec, true),
      now: pick(lastRec, false),
      steps: sorted.length,
      stopped: lastRec.isStopLive,
    });
  }
  return out;
}

const args = parseArgs();
const dates: string[] = [];
for (let i = 0; i < args.days; i++) dates.push(shiftDate(args.from, -i));
console.log(`补拉 ${dates.length} 天流水: ${dates[dates.length - 1]} ~ ${dates[0]}${args.ouOnly ? "（仅大小球）" : "（大小球+亚盘）"}`);

for (const date of dates) {
  const file = `data/history/${date}.json`;
  if (!existsSync(file)) { console.log(`× ${date} 无数据文件，跳过`); continue; }
  const j = JSON.parse(readFileSync(file, "utf8"));
  const need = j.matches.filter((m: any) => m.ou_line != null && !m.ou_flow);
  if (!need.length) { console.log(`✓ ${date} 无需补拉（${j.matches.length} 场均有 ou_flow）`); continue; }
  console.log(`\n=== ${date} 补拉 ${need.length} 场 ===`);

  let done = 0, idx = 0;
  const worker = async () => {
    while (idx < need.length) {
      const i = idx++;
      const m = need[i];
      try {
        // 低并发 + 内部重试：titan 高并发会 443 连接重置
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            if (!args.ouOnly) m.asian_flow = flowOf(await getHandicap(m.id, { timeoutMs: 25000, oddskind: 0 }));
            m.ou_flow = flowOf(await getHandicap(m.id, { timeoutMs: 25000, oddskind: 1 }));
            break;
          } catch (e: any) {
            if (attempt === 3) throw e;
            await new Promise((r) => setTimeout(r, 4000 * (attempt + 1)));
          }
        }
        done++;
        if (done % 20 === 0) console.log(`  ${done}/${need.length} (${m.home}v${m.away})`);
      } catch (e: any) {
        console.log(`  × ${m.home}v${m.away}: ${(e?.message || e).toString().slice(0, 50)}`);
      }
    }
  };
  await Promise.all(Array.from({ length: args.concurrency }, () => worker()));
  j.complete = true;
  j.mode = j.mode.includes("flow") ? j.mode : j.mode + "+flow";
  writeFileSync(file, JSON.stringify(j));
  console.log(`  完成 ${done}/${need.length}，已更新 ${file}`);
}
console.log("\n全部完成");
