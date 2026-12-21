/**
 * 验收脚本：自动验收上一日（或指定日）比赛结果（v2：适配 enrich 新 pipeline 结构）
 *
 * 结构兼容：
 *   - 新结构（enrich-signals.mjs）：{ meta, matches:[{jc_no, home, away, finished, score_h, score_a, eu, ou, ah, ref}] }
 *     → 三盘信号命中验收（与 matches.js dailyRowV2 同口径）
 *   - 旧结构（pipeline.ts）：数组 [{match_no, signals, asian, odds_hhad,…}]
 *     → 玩法决策树验收（96%/83%/skip 规则，保留）
 *
 * 流程：
 *   1) 刷新赛果（可选 --no-refresh）：网易接口最新 finished/score 写回 pipeline 快照
 *   2) 单日验收：新结构=欧赔/大小球/亚盘/主判词命中；旧结构=玩法决策树
 *   3) 全量滚动：扫描全部历史 pipeline 已完赛场次，按信号 level 聚合命中
 *
 * 用法：pnpm verify [YYYY-MM-DD] [--no-refresh] [--html]
 *   默认日期 = 北京时间昨日；--html 额外生成 temp/verify-<date>.html
 *   退出码：0 成功；1 无数据/参数错误（CI 据此打非阻断 warning）
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getMatches } from '../modules/source/index.js';

const args = process.argv.slice(2);
const noRefresh = args.includes('--no-refresh');
const withHtml = args.includes('--html');
const date = args.find((a) => !a.startsWith('--')) ?? yesterdayCn();

function yesterdayCn() {
  const d = new Date(Date.now() - 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(d).replace(/\//g, '-');
}
const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + '%' : '—');

/* ---------- 读取 pipeline（兼容新旧结构） ---------- */
const pipeFile = join('.data', `pipeline-${date}.json`);
if (!existsSync(pipeFile)) {
  console.error(`[verify] 缺少 ${pipeFile}，请先跑 pipeline/enrich`);
  process.exit(1);
}
const rawPipe = JSON.parse(readFileSync(pipeFile, 'utf8'));
const pipe = Array.isArray(rawPipe) ? rawPipe : (rawPipe.matches ?? []);

/* ================= 旧结构：玩法决策树（保留） ================= */
const actualOfOld = (row) => (row.finished && row.score ? (row.score.home > row.score.away ? '主胜' : row.score.home < row.score.away ? '客胜' : '平') : null);
const comboHit = (dir, actual) => !dir || !actual ? null
  : dir === '主不败' ? actual !== '客胜' : dir === '客不败' ? actual !== '主胜' : dir === '分胜负' ? actual !== '平' : actual === dir;
function playTreeOf(row) {
  const sig = row.signals && !row.signals.error ? row.signals : null;
  const a = row.asian?.ok ? row.asian : null;
  const actual = actualOfOld(row);
  const glc = row.odds_hhad?.goal_line ?? null;
  if (!sig?.tier) return null;
  let d = { mode: null, rec: null, base: null, level: null, skip: false, skipReason: null, hit: null };
  if (a?.glBuy && a.dom !== 'Q4' && (a.dom === 'Q2' || a.dom === 'Q3' || a.dom == null)) {
    if (glc != null && a.fMain != null && Math.abs(glc) > Math.abs(a.fMain) && (glc < 0) === (a.fMain > 0)) {
      d = { mode: '强规则', rec: `买【${a.glBuy}】`, base: '竞彩深盘96%', level: '强', skip: false, skipReason: null, hit: a.glHit ?? null };
    }
  }
  if (!d.mode && a && (a.dom === 'Q2' || a.dom === 'Q3' || a.dom == null) && a.fMain != null && Math.abs(a.fMain) <= 0.5) {
    const side = a.settleSide === '主' ? '客' : '主';
    const picks = side === '客' ? ['客胜', '平'] : ['主胜', '平'];
    d = { mode: '中规则', rec: `受让方${side}胜或平`, base: '看衰浅盘83%', level: '中', skip: false, skipReason: null, hit: actual ? picks.includes(actual) : null };
  }
  if (!d.mode) {
    if (sig.tier === '稳') {
      const skip = (sig.score ?? 0) >= 70 || a?.dom === 'Q4';
      d = { mode: '稳单选', rec: sig.cons, base: `稳档共识${sig.cons_prob ?? '?'}%`, level: '中', skip, skipReason: skip ? ((sig.score ?? 0) >= 70 ? '评分≥70' : 'Q4场') : null, hit: actual ? actual === sig.cons : null };
    } else if (sig.tier === '可疑') {
      if (a?.glBuy) d = { mode: '胶着让球', rec: `买【${a.glBuy}】`, base: '让球玩法84%', level: '中', skip: false, skipReason: null, hit: a.glHit ?? null };
      else d = { mode: '胶着组合', rec: sig.combo?.dir ?? '—', base: '组合判定74%', level: '中', skip: false, skipReason: null, hit: comboHit(sig.combo?.dir, actual) };
    } else if (sig.tier === '爆冷') {
      if (a?.glBuy) d = { mode: '爆冷让球', rec: `买【${a.glBuy}】`, base: '让球兜底86%', level: '低', skip: false, skipReason: null, hit: a.glHit ?? null };
      else d = { mode: '放弃', rec: '不推', base: '爆冷无让球信号', level: '低', skip: true, skipReason: '无信号', hit: null };
    }
  }
  return d;
}

/* ================= 新结构：三盘信号命中（与 matches.js dailyRowV2 同口径） ================= */
function verifyNew(row) {
  const h = Number(row.score_h), g = Number(row.score_a);
  if (!row.finished || !Number.isFinite(h) || !Number.isFinite(g)) return null;
  const ns = h - g, goals = h + g;
  const hit = { eu: null, ou: null, ah: null, sig: null };
  // 欧赔
  const elv = row.eu?.level, ep = row.eu?.prediction;
  if (elv && !['IDLE', 'NONE'].includes(elv)) {
    if (['SSS_VETO', 'SSS_GLOBAL_DRIFT', 'A_UNDERDOG_QUAKE'].includes(elv)) hit.eu = ns <= 0;
    else if (elv === 'S5_AWAY_CATALYST') hit.eu = g > h;
    else if (elv === 'A_DRAW_MAGNET') hit.eu = ns === 0;
  }
  // 大小球（动态目标）
  const olv = row.ou?.level, op = row.ou?.prediction;
  if (olv && !['IDLE', 'NONE'].includes(olv) && op) {
    const mm = String(op).match(/^<?=?(\d+)/);
    if (mm) hit.ou = goals <= Number(mm[1]);
    else if (olv === 'S_GOAL_BED' || op === '大') hit.ou = goals >= 3;
  }
  // 亚盘（欧亚偏差 / 双轨猎手 / V18——avgLine 缺失时按方向判定）
  const alv = row.ah?.level, ap = row.ah?.prediction, aline = row.ah?.avgLine;
  if (alv && !['IDLE', 'NONE'].includes(alv)) {
    if (ap === '上盘') hit.ah = aline != null ? ns >= Number(aline) : ns > 0;
    else if (ap === '下盘') hit.ah = aline != null ? ns <= Number(aline) : ns <= 0;
  }
  // 主判词（裁判组分层：欧赔 SSS / 亚盘 S23+双轨+V18 / 大小球核武）
  const rv = row.ref?.verdict;
  if (rv && rv !== 'IDLE') {
    if (['SSS_VETO', 'SSS_GLOBAL_DRIFT'].includes(elv)) hit.sig = hit.eu;
    else if (['S23_BLOCKED', 'S22_BAIT', 'S23_WEAK', 'SSR_B365_SNIPER', 'SR_EU_FLOW', 'SSR_S16_PIVOT', 'SR_S1_PURGE'].includes(alv)) hit.sig = hit.ah;
    else if (['S_GOAL_BED', 'SSS_ELITE_SNIPER'].includes(olv)) hit.sig = hit.ou;
  }
  const recs = [];
  if (hit.eu != null) recs.push(`欧赔看${ep ?? elv}（${hit.eu ? '√' : '×'}）`);
  if (hit.ou != null) recs.push(`大小球${op}（${hit.ou ? '√' : '×'}）`);
  if (hit.ah != null) recs.push(`亚盘${ap}（${hit.ah ? '√' : '×'}）`);
  if (hit.sig != null) recs.push(`主判词${hit.sig ? '√' : '×'}`);
  return {
    mode: recs.length ? recs.join(' · ') : '观望',
    rec: recs.length ? recs.join(' · ') : '—',
    base: '三盘信号',
    level: '中',
    skip: false,
    skipReason: null,
    hit: hit.sig, // 主判词优先；无主判词则任一信号
    hitAll: hit,
    actual: ns > 0 ? '主胜' : ns < 0 ? '客胜' : '平',
    score: `${h}:${g}`,
  };
}

/* ---------- 1. 刷新赛果（可选） ---------- */
if (!noRefresh) {
  try {
    const raw = await getMatches(date);
    const byNo = new Map(raw.map((m) => [m.match_no, m]));
    let upd = 0;
    for (const row of pipe) {
      const no = row.jc_no ?? row.match_no;
      const m = byNo.get(no);
      if (!m) continue;
      const before = row.finished && (row.score ?? (row.score_h != null)) ? `${row.score?.home ?? row.score_h}:${row.score?.away ?? row.score_a}` : '未完赛';
      row.finished = m.finished;
      if (m.score) { row.score_h = m.score.home; row.score_a = m.score.away; row.score = m.score; }
      const after = row.finished && (row.score_h != null) ? `${row.score_h}:${row.score_a}` : '未完赛';
      if (before !== after) upd++;
    }
    writeFileSync(pipeFile, JSON.stringify(rawPipe, null, 1));
    console.log(`[verify] ${date} 赛果刷新完成（更新 ${upd} 场）`);
  } catch (e) {
    console.warn(`[verify] 赛果刷新失败（${e.message}），用现有数据继续`);
  }
}

/* ---------- 2. 单日验收 ---------- */
const dayRows = [];
for (const row of pipe) {
  const oldStyle = !!row.signals?.tier;
  const d = oldStyle ? playTreeOf(row) : verifyNew(row);
  if (!d || d.mode === '放弃') continue;
  dayRows.push({
    no: row.jc_no ?? row.match_no, match: `${row.home} vs ${row.away}`,
    tier: oldStyle ? (row.signals?.tier ?? '?') : '三盘',
    mode: d.mode, rec: d.rec, base: d.base, level: d.level, skip: d.skip, skipReason: d.skipReason,
    hit: d.hit, hitAll: d.hitAll, actual: d.actual ?? '未开', score: d.score ?? '未开',
  });
}
const judged = dayRows.filter((r) => r.hit != null);
const hitN = judged.filter((r) => r.hit).length;
console.log(`\n═══ ${date} 验收 ═══`);
console.log(`已完赛且可判定 ${judged.length} 场：主判词/推荐命中 ${hitN}/${judged.length} = ${pct(hitN, judged.length)}`);
if (judged.length === 0) {
  console.log('（无已完赛可判定场次——若比赛已完赛，请确认 pipeline 结构/赛果字段）');
  process.exit(1);
}
// 分盘命中（新结构）
const disc = { 欧赔: { n: 0, hit: 0 }, 大小球: { n: 0, hit: 0 }, 亚盘: { n: 0, hit: 0 }, 主判词: { n: 0, hit: 0 } };
for (const r of judged) {
  if (r.hitAll?.eu != null) { disc.欧赔.n++; if (r.hitAll.eu) disc.欧赔.hit++; }
  if (r.hitAll?.ou != null) { disc.大小球.n++; if (r.hitAll.ou) disc.大小球.hit++; }
  if (r.hitAll?.ah != null) { disc.亚盘.n++; if (r.hitAll.ah) disc.亚盘.hit++; }
  if (r.hit != null) { disc.主判词.n++; if (r.hit) disc.主判词.hit++; }
}
for (const [k, v] of Object.entries(disc)) if (v.n) console.log(`  ${k}: ${v.hit}/${v.n} = ${pct(v.hit, v.n)}`);
for (const r of judged) {
  console.log(`  ${r.no} ${r.match} | ${r.mode} | ${r.hit == null ? '—' : r.hit ? '√' : '×'} | 实际${r.actual} ${r.score}`);
}

/* ---------- 3. 全量滚动重验（按信号 level 聚合） ---------- */
console.log('\n═══ 全量历史 pipeline 已完赛 · 信号命中（按 level）═══');
const files = readdirSync('.data').filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
const lvlStats = {};
for (const f of files) {
  const data = JSON.parse(readFileSync(join('.data', f), 'utf8'));
  const ms = Array.isArray(data) ? data : (data.matches ?? []);
  for (const row of ms) {
    const d = verifyNew(row);
    if (!d) continue;
    const push = (key, hit) => {
      if (hit == null) return;
      if (!lvlStats[key]) lvlStats[key] = { n: 0, hit: 0 };
      lvlStats[key].n++;
      if (hit) lvlStats[key].hit++;
    };
    if (row.eu?.level && !['IDLE', 'NONE'].includes(row.eu.level)) push(`欧赔:${row.eu.level}`, d.hitAll?.eu);
    if (row.ou?.level && !['IDLE', 'NONE'].includes(row.ou.level)) push(`大小球:${row.ou.level}`, d.hitAll?.ou);
    if (row.ah?.level && !['IDLE', 'NONE'].includes(row.ah.level)) push(`亚盘:${row.ah.level}`, d.hitAll?.ah);
  }
}
for (const [k, v] of Object.entries(lvlStats).sort()) {
  console.log(`  ${k.padEnd(24)}: ${String(v.hit).padStart(3)}/${String(v.n).padStart(3)} = ${pct(v.hit, v.n)}`);
}

/* ---------- 4. 可选 HTML 报告 ---------- */
if (withHtml) {
  const rowsHtml = dayRows.map((r) => `<tr><td class="tnum">${r.no}</td><td>${r.match}<div class="sub">${r.tier}</div></td><td>${r.mode}<div class="sub">${r.base}</div></td><td>${r.rec}${r.skip ? `<span class="skip">不推·${r.skipReason}</span>` : ''}</td><td>${r.actual ?? '—'}</td><td class="tnum">${r.score}</td><td class="tnum ${r.hit == null ? '' : r.hit ? 'ok' : 'bad'}">${r.hit == null ? '—' : r.hit ? '√' : '×'}</td></tr>`).join('');
  const html = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>${date} 验收报告</title><style>
body{font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;background:#f6f7f9;color:#1f2937;margin:0;padding:24px}
.wrap{max-width:1000px;margin:0 auto}h1{font-size:21px}table{border-collapse:collapse;width:100%;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08);font-size:12.5px;margin:12px 0}
th{background:#f3f4f6;padding:8px 10px;text-align:left;border-bottom:2px solid #e5e7eb}td{padding:7px 10px;border-bottom:1px solid #f0f1f3;vertical-align:middle}
.sub{font-size:10.5px;color:#9ca3af}.tnum{font-family:Consolas,monospace}.ok{color:#059669;font-weight:700}.bad{color:#dc2626;font-weight:700}
.skip{background:#f1f5f9;color:#64748b;border-radius:4px;padding:0 5px;font-size:10px;margin-left:4px}
.kpi{display:flex;gap:12px;margin:12px 0}.kpi .box{background:#fff;border-radius:8px;padding:12px 18px;box-shadow:0 1px 3px rgba(0,0,0,.08);flex:1;text-align:center}
.kpi .v{font-size:20px;font-weight:800}.kpi .k{font-size:12px;color:#6b7280}</style></head><body><div class="wrap">
<h1>${date} 三盘信号验收</h1>
<div class="kpi">
<div class="box"><div class="v">${pct(hitN, judged.length)}</div><div class="k">主判词命中 ${hitN}/${judged.length}</div></div>
<div class="box"><div class="v">${disc.欧赔.n ? pct(disc.欧赔.hit, disc.欧赔.n) : '—'}</div><div class="k">欧赔 ${disc.欧赔.hit}/${disc.欧赔.n}</div></div>
<div class="box"><div class="v">${disc.大小球.n ? pct(disc.大小球.hit, disc.大小球.n) : '—'}</div><div class="k">大小球 ${disc.大小球.hit}/${disc.大小球.n}</div></div>
<div class="box"><div class="v">${disc.亚盘.n ? pct(disc.亚盘.hit, disc.亚盘.n) : '—'}</div><div class="k">亚盘 ${disc.亚盘.hit}/${disc.亚盘.n}</div></div>
</div>
<table><tr><th>番号</th><th>对阵</th><th>判定</th><th>明细</th><th>赛果</th><th>比分</th><th>主判词</th></tr>${rowsHtml}</table>
</div></body></html>`;
  writeFileSync(`temp/verify-${date}.html`, html);
  console.log(`\n[verify] HTML 报告已生成 temp/verify-${date}.html`);
}
