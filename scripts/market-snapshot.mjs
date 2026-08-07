// 市场快照计算：对 data/<date>/<match_no>_trend.json 计算市场指标
// 用法: node scripts/market-snapshot.mjs <date> [match_no...]
import fs from "node:fs";
import path from "node:path";

const date = process.argv[2] || "2026-08-07";
const dataDir = path.join("data", date);
const noArgs = process.argv.slice(3);
const files = noArgs.length
  ? noArgs.map((n) => `${n}_trend.json`)
  : fs.readdirSync(dataDir).filter((f) => f.endsWith("_trend.json")).sort();

// 赔率 -> 隐含概率（去水归一化，返回百分比）
function implied(odds) {
  const inv = 1 / odds.h + 1 / odds.d + 1 / odds.a;
  return {
    home: (1 / odds.h / inv) * 100,
    draw: (1 / odds.d / inv) * 100,
    away: (1 / odds.a / inv) * 100,
  };
}

function avgOdds(list, key) {
  const n = list.length;
  if (!n) return null;
  const s = list.reduce((acc, c) => {
    const o = c[key];
    acc.h += o.h; acc.d += o.d; acc.a += o.a;
    return acc;
  }, { h: 0, d: 0, a: 0 });
  return { h: s.h / n, d: s.d / n, a: s.a / n };
}

function mov(points, key) {
  if (!points || points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  return {
    from: first[key], to: last[key], delta: +(last[key] - first[key]).toFixed(3),
    fromTime: first.time, toTime: last.time, n: points.length,
  };
}

function pct(v) { return (v * 100).toFixed(1) + "%"; }

const out = [];
for (const f of files) {
  const matchNo = f.replace("_trend.json", "");
  const t = JSON.parse(fs.readFileSync(path.join(dataDir, f), "utf8"));
  const comps = t.companies || [];
  const major = comps.filter((c) => c.major);
  const majors = major.length ? major : comps;
  const all = comps;

  const latestAll = avgOdds(all, "latest");
  const initAll = avgOdds(all, "init");
  const latestMaj = avgOdds(majors, "latest");
  const initMaj = avgOdds(majors, "init");

  const impAll = latestAll ? implied(latestAll) : null;
  const impMaj = latestMaj ? implied(latestMaj) : null;
  const impInit = initMaj ? implied(initMaj) : null;

  // 分歧度：主客隐含概率差（越小分歧越大）
  const spread = impMaj ? Math.abs(impMaj.home - impMaj.away) : null;
  const divergence = spread == null ? "未知"
    : spread < 10 ? "大"
    : spread < 25 ? "中"
    : "小";

  // 走势：用全部公司平均 init -> latest 的移动（h/d/a）
  const mAll = { h: mov(comps.map(c=>({...c, points: c.points})).find(c=>c.points)?.points || [], null) };
  const moves = {
    h: movFromComps(comps, "h"),
    d: movFromComps(comps, "d"),
    a: movFromComps(comps, "a"),
  };
  // major 移动
  const movesMaj = {
    h: movFromComps(majors, "h"),
    d: movFromComps(majors, "d"),
    a: movFromComps(majors, "a"),
  };

  out.push({
    match_no: matchNo,
    n_company: comps.length,
    n_major: majors.length,
    odds_latest_all: latestAll,
    odds_latest_major: latestMaj,
    odds_init_major: initMaj,
    implied_all: impAll ? { home: +impAll.home.toFixed(1), draw: +impAll.draw.toFixed(1), away: +impAll.away.toFixed(1) } : null,
    implied_major: impMaj ? { home: +impMaj.home.toFixed(1), draw: +impMaj.draw.toFixed(1), away: +impMaj.away.toFixed(1) } : null,
    implied_init_major: impInit ? { home: +impInit.home.toFixed(1), draw: +impInit.draw.toFixed(1), away: +impInit.away.toFixed(1) } : null,
    spread_major: spread ? +spread.toFixed(1) : null,
    divergence,
    consensus_major: impMaj ? (impMaj.home > impMaj.draw && impMaj.home > impMaj.away ? "主胜" : impMaj.away > impMaj.home && impMaj.away > impMaj.draw ? "客胜" : "平") : "未知",
    moves_all: moves,
    moves_major: movesMaj,
    latest_update: t.latest_update,
  });
}

function movFromComps(comps, key) {
  // 用每家公司 init->latest 的平均移动（更稳健：避免单家 points 不齐）
  const ds = [];
  for (const c of comps) {
    if (c.init && c.latest) ds.push(c.latest[key] - c.init[key]);
  }
  if (!ds.length) return null;
  const avg = ds.reduce((a, b) => a + b, 0) / ds.length;
  const up = ds.filter((d) => d > 0.001).length;
  const down = ds.filter((d) => d < -0.001).length;
  return { avgDelta: +avg.toFixed(3), upN: up, downN: down, n: ds.length };
}

console.log(JSON.stringify(out, null, 2));
