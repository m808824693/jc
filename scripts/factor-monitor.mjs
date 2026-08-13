/**
 * scripts/factor-monitor.mjs —— 因子衰减监控（Factor Decay Monitoring）
 *
 * 量化纪律：因子会失效（Alpha 衰减）。赛后跑本脚本追踪每个因子的滚动胜率。
 * 规则：某因子连续 10 场实战命中率 <50% → 标 DEPRECATED（建议权重降 0），
 *       50-65% → WATCH（观察），≥65% → ACTIVE（健康）。
 *
 * 用法：node scripts/factor-monitor.mjs [--window 10] [--days 8]
 * 输出：各因子滚动命中表 + 健康状态 + 受影响场次列表
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const argOf = (k, d) => {
  const i = process.argv.indexOf(k);
  return i >= 0 && process.argv[i + 1] ? Number(process.argv[i + 1]) : d;
};
const WINDOW = argOf("--window", 10);
const DAYS = argOf("--days", 8);

// 收集所有已完赛且有 alpha 因子的场次
const rows = [];
const files = readdirSync(".data").filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
const recent = files.slice(-DAYS);
for (const f of recent) {
  const pipe = JSON.parse(readFileSync(join(".data", f), "utf8"));
  const ms = pipe.matches ?? pipe;
  for (const m of ms) {
    if (!m.finished || !m.alpha?.factors?.length) continue;
    const h = Number(m.score_h), a = Number(m.score_a);
    if (!Number.isFinite(h) || !Number.isFinite(a)) continue;
    const ns = h - a;
    rows.push({
      date: f.replace(/^pipeline-/, "").slice(5),
      no: m.jc_no, home: m.home, away: m.away, score: `${h}:${a}`,
      ns, alpha: m.alpha,
    });
  }
}
rows.sort((a, b) => (a.date + a.no).localeCompare(b.date + b.no));

// 按因子聚合：正因子命中=主不败（ns>=0）；负因子（PAYOUT_OVERFLOW/SHIFT_RISK）命中=主队输/平（ns<=0，即"拦截正确"）
const NEG = new Set(["PAYOUT_OVERFLOW", "SHIFT_RISK"]);
const factorRows = new Map(); // name -> [{ok, date, match}]
for (const r of rows) {
  for (const fa of r.alpha.factors) {
    if (!fa.hit) continue;
    if (!factorRows.has(fa.name)) factorRows.set(fa.name, []);
    const ok = NEG.has(fa.name) ? r.ns <= 0 : r.ns >= 0;
    factorRows.get(fa.name).push({ ok, date: r.date, match: `${r.home} vs ${r.away} ${r.score}`, w: fa.weight });
  }
}

console.log(`═══ 因子衰减监控（${recent.length} 天 · 滚动窗口 ${WINDOW} 场）═══\n`);
console.log("因子名              触发  滚动最近命中  健康度   明细");
for (const [name, arr] of [...factorRows.entries()].sort((a, b) => b[1].length - a[1].length)) {
  const recentN = arr.slice(-WINDOW);
  const hitN = recentN.filter((x) => x.ok).length;
  const pct = recentN.length ? (hitN / recentN.length * 100) : 0;
  const health = recentN.length < 5 ? "样本不足" : pct < 50 ? "🔴 DEPRECATED" : pct < 65 ? "🟡 WATCH" : "🟢 ACTIVE";
  const detail = recentN.slice(-5).map((x) => `${x.ok ? "√" : "×"}${x.date}${x.match.split(" ").slice(0, 2).join("")}`).join(" ");
  console.log(`${name.padEnd(18)} ${String(arr.length).padStart(4)}  ${String(hitN).padStart(2)}/${String(recentN.length).padStart(2)} ${String(pct.toFixed(0)).padStart(3)}%  ${health}  ${detail}`);
}

// DEPRECATED 汇总
const deprecated = [...factorRows.entries()].filter(([, arr]) => {
  const recentN = arr.slice(-WINDOW);
  return recentN.length >= 5 && recentN.filter((x) => x.ok).length / recentN.length < 0.5;
});
console.log("");
if (deprecated.length) {
  console.log("⚠️ 建议降权（DEPRECATED）因子：");
  for (const [name] of deprecated) console.log(`  - ${name} → 权重降为 0（因子衰减）`);
} else {
  console.log("✅ 无因子触发衰减（全部 ACTIVE/WATCH）");
}
console.log(`\n共 ${rows.length} 场已完赛含因子 · ${factorRows.size} 个因子被追踪`);
