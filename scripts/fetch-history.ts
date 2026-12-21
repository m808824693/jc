/**
 * titan007 历史全量比赛拉取（供本地分析）。
 *
 * 列表：POST https://m.titan007.com/ChangeDate.ashx（date / kind=0 / type=0）
 *   → 当天全部比赛（含竞彩与非竞彩），每条 30 字段：
 *     f[0]=id f[1]=league_id f[3]=开赛(kickoff) f[5]=主 f[6]=客
 *     f[7]/f[8]=全场比分 f[9]/f[10]=半场比分 f[21]=加时/点球说明
 *     f[23]/f[24]/f[25]=亚盘主水/盘口/客水 f[26]=亚盘封盘 f[27]=大小球线 f[28]=大小方向
 * 赔率：
 *   欧赔走势：GET https://txt.titan007.com/1x2/{id}.js（默认拉，--skip-trend 跳过）
 *   亚盘/大小球流水：--with-flow（可选，较慢；复用 modules/source getHandicap）
 *
 * 用法：
 *   pnpm tsx scripts/fetch-history.ts --from 2026-08-11 --days 7
 *   pnpm tsx scripts/fetch-history.ts --from 2026-08-11 --days 7 --skip-trend   # 仅列表快照
 *   pnpm tsx scripts/fetch-history.ts --from 2026-08-11 --days 7 --with-flow    # 列表+欧赔+亚盘/大小球流水
 *
 * 输出：data/history/{date}.json
 * 断点续拉：文件已存在且 complete=true → 跳过；否则重拉。
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { getHandicap } from "../modules/source/index.ts";
import { findFlow, ahChangesForTitanCid } from "../modules/source/odds-flow.ts";
import {
  saveMatchInfo, saveMatchEu, saveMatchAh, saveMatchOu, addToIndex, matchDir,
} from "../modules/source/store.ts";

const LIST_EP = "https://m.titan007.com/ChangeDate.ashx";
const TREND_EP = "https://txt.titan007.com/1x2/";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15";

function parseArgs() {
  const a = process.argv.slice(2);
  const get = (k: string, d?: string) => {
    const i = a.indexOf(k);
    return i >= 0 && a[i + 1] ? a[i + 1] : d;
  };
  return {
    from: get("--from", process.env.FROM_DATE || "2026-08-11") ?? "2026-08-11",
    days: Number(get("--days", "7")),
    skipTrend: a.includes("--skip-trend"),
    withFlow: a.includes("--with-flow"),
    store: a.includes("--store"), // 新模式：按 matchId 目录化存原始数据（data/matches/{id}/）
    only: (get("--only", "") || "").split(",").filter(Boolean), // 仅拉指定 matchId（daily 只拉竞彩场次）
    companies: (get("--companies", "8,47,1,31,48") || "8,47,1,31,48").split(",").map(Number), // Bet365/平博/澳彩/利记/香港马会（V14 欧亚偏差需 ≥3 家）
    concurrency: Number(get("--concurrency", "4")),
  };
}

async function postList(date: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const resp = await fetch(LIST_EP, {
      method: "POST",
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://m.titan007.com/",
        Origin: "https://m.titan007.com",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: new URLSearchParams({ date, kind: "0", type: "0" }).toString(),
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

async function getText(url: string, retries = 3): Promise<string> {
  let lastErr: unknown = null;
  for (let i = 0; i <= retries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
      const resp = await fetch(url, {
        headers: { "User-Agent": UA, Referer: "https://www.titan007.com/" },
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.text();
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise((r) => setTimeout(r, 2500 * (i + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`GET 失败（重试${retries}次）：${(lastErr as Error)?.message}`);
}

/** 解析列表文本 → 快照记录（f[0..28]） */
function parseList(text: string): any[] {
  const out: any[] = [];
  for (const rec of text.split("!")) {
    const f = rec.split("^");
    if (f.length < 29 || !/^\d+$/.test(f[0].trim())) continue;
    const kh = f[3];
    out.push({
      id: f[0].trim(),
      league_id: f[1],
      kickoff: kh.length >= 12 ? `${kh.slice(0, 4)}-${kh.slice(4, 6)}-${kh.slice(6, 8)} ${kh.slice(8, 10)}:${kh.slice(10, 12)}` : kh,
      home: f[5],
      away: f[6],
      score_h: f[7] || null,
      score_a: f[8] || null,
      half_h: f[9] || null,
      half_a: f[10] || null,
      ext: f[21] || null,
      asian_line: f[24] || null,
      asian_home: f[23] || null,
      asian_away: f[25] || null,
      asian_closed: f[26] === "True",
      ou_line: f[27] || null,
      ou_dir: f[28] || null,
    });
  }
  return out;
}

/** 解析 1x2 JS（精简版，与 modules/source/titan.ts parseTrendJs 同口径） */
function parseTrendJs(js: string): any {
  const v = (name: string) => {
    const m = new RegExp(`var ${name}="([^"]*)";`, "s").exec(js);
    return m ? m[1] : "";
  };
  const arr = (name: string) => {
    const m = new RegExp(`var ${name}=Array\\((.*?)\\);`, "s").exec(js);
    if (!m) return [];
    return m[1].split('","').map((x) => x.trim().replace(/^"|"$/g, ""));
  };
  const game = arr("game");
  const detail = arr("gameDetail");
  const detailMap = new Map<string, any[]>();
  for (const rec of detail) {
    const sep = rec.indexOf("^");
    if (sep <= 0) continue;
    const key = rec.slice(0, sep);
    const points: any[] = [];
    for (const seg of rec.slice(sep + 1).split(";")) {
      const ff = seg.split("|");
      if (ff.length >= 4 && /^\d/.test(ff[0])) points.push({ time: ff[3], h: +ff[0], d: +ff[1], a: +ff[2] });
    }
    detailMap.set(key, points.reverse().slice(-30));
  }
  const companies: any[] = [];
  for (const rec of game) {
    const f = rec.split("|");
    if (f.length < 21) continue;
    companies.push({
      id: f[0],
      name: f[21] || f[2],
      major: f[22] === "1",
      init: { h: +f[3], d: +f[4], a: +f[5] },
      latest: { h: +f[10], d: +f[11], a: +f[12] },
      points: detailMap.get(f[1]) ?? [],
    });
  }
  return {
    league: v("matchname_cn") || v("matchname"),
    home: v("hometeam_cn") || v("hometeam"),
    away: v("guestteam_cn") || v("guestteam"),
    companies: companies.filter((c) => c.major),
  };
}

// ── 主流程 ──
const args = parseArgs();
// 纯字符串日期运算（避免 toISOString 时区偏移减一天）
function shiftDate(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
const dates: string[] = [];
for (let i = 0; i < args.days; i++) dates.push(shiftDate(args.from, -i));
console.log(`拉取 ${dates.length} 天: ${dates[dates.length - 1]} ~ ${dates[0]}`);
if (args.skipTrend) console.log("[模式] 仅列表快照（skip-trend）");
if (args.withFlow) console.log("[模式] 附带亚盘/大小球流水（with-flow）");

mkdirSync("data/history", { recursive: true });
if (args.store) console.log("[模式] 目录化原始存储（data/matches/{matchId}/，含亚盘真走势流水）");
for (const date of dates) {
  if (!args.store) {
    const file = `data/history/${date}.json`;
    if (existsSync(file)) {
      const prev = JSON.parse(readFileSync(file, "utf8"));
      if (prev.complete) { console.log(`✓ ${date} 已有完整数据，跳过`); continue; }
    }
  }
  console.log(`\n=== ${date} ===`);
  const text = await postList(date);
  let matches = parseList(text);
  // --only：只处理指定 matchId（daily 只拉竞彩场次，避免全量 1000+ 场）
  if (args.only.length) {
    const want = new Set(args.only);
    matches = matches.filter((m) => want.has(m.id));
    console.log(`  列表 ${text.split("!").length - 1} 场 → --only 过滤后 ${matches.length} 场（竞彩）`);
  } else {
    console.log(`  列表 ${matches.length} 场`);
  }

  // ── 目录化存储模式（--store）：每场按 matchId 写 data/matches/{id}/，含亚盘真走势流水 ──
  if (args.store) {
    let ok = 0;
    let idx = 0;
    const worker = async () => {
      while (idx < matches.length) {
        const i = idx++;
        const m = matches[i];
        try {
          // 1) info.json：列表原始字段
          saveMatchInfo(m.id, {
            ...m, date, fetched_at: new Date().toISOString(),
            // 去掉已合并的大字段（避免重复，消费方按需加载）
            trend: undefined, asian: undefined, ou: undefined,
          });
          // 2) eu_raw.json：欧赔走势（companies 原始）
          if (!args.skipTrend) {
            const js = await getText(`${TREND_EP}${m.id}.js`);
            saveMatchEu(m.id, parseTrendJs(js));
          }
          // 3) ah_raw.json：亚盘逐次变化流水（来源 zgzcw 5 分钟轮询快照，替代 vip.titan007.com）
          const AH_COMPANY_NAMES: Record<number, string> = { 8: "Bet365", 47: "平博", 1: "澳彩", 31: "利记", 48: "香港马会", 9: "威廉希尔" };
          const ahRaw: Record<string, any> = {
            matchId: m.id, companies: {}, source: "zgzcw", fetched_at: new Date().toISOString(),
          };
          const flow = findFlow({ date, jcNo: m.jc_no, home: m.home, away: m.away });
          for (const cid of args.companies) {
            try {
              const pre = flow ? ahChangesForTitanCid(flow, cid) : null;
              if (!pre || !pre.length) throw new Error("zgzcw 流水中暂无该公司（快照不足 1 点）");
              ahRaw.companies[String(cid)] = {
                companyId: cid, company: AH_COMPANY_NAMES[cid] ?? `c${cid}`,
                home: flow?.home, away: flow?.away, source: "zgzcw",
                pre, liveCount: 0, closed: null, totalRows: pre.length,
              };
            } catch {
              ahRaw.companies[String(cid)] = { companyId: cid, company: AH_COMPANY_NAMES[cid] ?? `c${cid}`, error: "fetch failed" };
            }
          }
          saveMatchAh(m.id, ahRaw);
          // 4) ou_raw.json：大小球流水（oddskind=1 快照，备用）
          try {
            saveMatchOu(m.id, { matchId: m.id, companies: (await getHandicap(m.id, { timeoutMs: 20000, oddskind: 1 })).companies });
          } catch {
            saveMatchOu(m.id, { matchId: m.id, companies: [], error: "fetch failed" });
          }
          addToIndex(date, m.id);
          ok++;
          if (ok % 20 === 0) console.log(`  ${ok}/${matches.length} (${m.home}v${m.away})`);
        } catch (e: any) {
          console.log(`  × ${m.home}v${m.away}: ${(e?.message || e).toString().slice(0, 50)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: args.concurrency }, () => worker()));
    console.log(`  ${date} 目录化完成 ${ok}/${matches.length} → data/matches/{id}/`);
    continue;
  }

  // ── 旧模式（揉一文件，兼容） ──
  let done = matches.length;
  if (!args.skipTrend) {
    done = 0;
    let idx = 0;
    const worker = async () => {
      while (idx < matches.length) {
        const i = idx++;
        const m = matches[i];
        try {
          const js = await getText(`${TREND_EP}${m.id}.js`);
          m.trend = parseTrendJs(js);
          if (args.withFlow) {
            m.asian = (await getHandicap(m.id, { timeoutMs: 25000, oddskind: 0 })).companies;
            m.ou = (await getHandicap(m.id, { timeoutMs: 25000, oddskind: 1 })).companies;
          }
          done++;
          if (done % 25 === 0) console.log(`  ${done}/${matches.length} (${m.home}v${m.away})`);
        } catch (e: any) {
          console.log(`  × ${m.home}v${m.away}: ${(e?.message || e).toString().slice(0, 50)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: args.concurrency }, () => worker()));
  }

  const payload = {
    date,
    fetched_at: new Date().toISOString(),
    total: matches.length,
    mode: args.skipTrend ? "list-only" : args.withFlow ? "list+trend+flow" : "list+trend",
    complete: true,
    matches,
  };
  writeFileSync(`data/history/${date}.json`, JSON.stringify(payload));
  console.log(`  完成 ${done}/${matches.length}，已存 data/history/${date}.json`);
}
console.log("\n全部完成");
