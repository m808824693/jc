/**
 * 验收脚本：自动验收上一日（或指定日）比赛结果
 *
 * 流程：
 *   1) 刷新赛果（可选 --no-refresh 跳过）：把源数据最新 finished/score 写回 pipeline 快照
 *   2) 玩法决策树验收：对每场生成玩法决策（与 pipeline playTreeOf 同逻辑）+ 命中判定
 *   3) 规则滚动重验：扫描全部历史 pipeline，重算 96%(强规则) / 83%(中规则) / skip 规则的命中
 *
 * 用法：pnpm verify [YYYY-MM-DD] [--no-refresh] [--html]
 *   默认日期 = 北京时间昨日；--html 额外生成 temp/verify-<date>.html
 *   退出码：0 成功；1 无数据/参数错误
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
const actualOf = (m) => (m.finished && m.score ? (m.score.home > m.score.away ? '主胜' : m.score.home < m.score.away ? '客胜' : '平') : null);
const comboHit = (dir, actual) => !dir || !actual ? null
  : dir === '主不败' ? actual !== '客胜' : dir === '客不败' ? actual !== '主胜' : dir === '分胜负' ? actual !== '平' : actual === dir;

/** 玩法决策树（与 pipeline.ts playTreeOf 同逻辑；方案B：稳单选 评分≥70或Q4 → skip） */
function playTreeOf(row, m) {
  const sig = row.signals && !row.signals.error ? row.signals : null;
  const a = row.asian?.ok ? row.asian : null;
  const actual = actualOf(row);
  const glc = row.odds_hhad?.goal_line ?? null;
  if (!sig?.tier) return null;
  let d = { mode: null, rec: null, base: null, level: null, skip: false, skipReason: null, hit: null };
  if (a?.glBuy && a.dom !== 'Q4' && (a.dom === 'Q2' || a.dom === 'Q3' || a.dom == null)) {
    // 用初盘线 fMain（临盘降盘/换边是庄家掩饰，初盘线结算命中更高）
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
      // 稳单选：共识方向推测；方案B：评分≥70 或 Q4 场 → 不推
      const skip = (sig.score ?? 0) >= 70 || a?.dom === 'Q4';
      d = { mode: '稳单选', rec: sig.cons, base: `稳档共识${sig.cons_prob ?? '?'}%`, level: '中', skip, skipReason: skip ? ((sig.score ?? 0) >= 70 ? '评分≥70' : 'Q4场') : null, hit: actual ? actual === sig.cons : null };
    } else if (sig.tier === '可疑') {
      // 胶着档优先让球玩法（历史 84.2% > 组合判定 73.7%）；无让球信号才用组合判定
      if (a?.glBuy) d = { mode: '胶着让球', rec: `买【${a.glBuy}】`, base: '让球玩法84%', level: '中', skip: false, skipReason: null, hit: a.glHit ?? null };
      else d = { mode: '胶着组合', rec: sig.combo?.dir ?? '—', base: '组合判定74%', level: '中', skip: false, skipReason: null, hit: comboHit(sig.combo?.dir, actual) };
    } else if (sig.tier === '爆冷') {
      if (a?.glBuy) d = { mode: '爆冷让球', rec: `买【${a.glBuy}】`, base: '让球兜底86%', level: '低', skip: false, skipReason: null, hit: a.glHit ?? null };
      else d = { mode: '放弃', rec: '不推', base: '爆冷无让球信号', level: '低', skip: true, skipReason: '无信号', hit: null };
    }
  }
  return d;
}

/* ---------- 1. 刷新赛果 + 重算竞彩让球结算 ---------- */
const pipeFile = join('.data', `pipeline-${date}.json`);
if (!existsSync(pipeFile)) {
  console.error(`[verify] 缺少 ${pipeFile}，请先跑 pnpm pipeline ${date}`);
  process.exit(1);
}
let pipe = JSON.parse(readFileSync(pipeFile, 'utf8'));
/** 重算竞彩让球结算（glHit/glActual）：refresh-results 只更新赛果，不重算结算字段 */
function recalcGl(row) {
  const a = row.asian;
  const glc = row.odds_hhad?.goal_line;
  if (!a?.ok || glc == null || !row.finished || !row.score || !a.glBuy) return;
  const d = row.score.home + glc - row.score.away; // glc>0=主受让
  const out = d > 0 ? '主胜' : d < 0 ? '客胜' : '平';
  a.glActual = out;
  a.glHit = a.glBuy === '让主胜/让平' ? out !== '客胜' : out !== '主胜';
}
if (!noRefresh) {
  try {
    const raw = await getMatches(date);
    const byNo = new Map(raw.map((m) => [m.match_no, m]));
    let upd = 0;
    for (const row of pipe) {
      const m = byNo.get(row.match_no);
      if (!m) continue;
      const before = row.finished && row.score ? `${row.score.home}:${row.score.away}` : '未完赛';
      row.finished = m.finished; row.score = m.score ?? null; row.half = m.half_score ?? null;
      const after = row.finished && row.score ? `${row.score.home}:${row.score.away}` : '未完赛';
      if (before !== after) upd++;
      recalcGl(row); // 赛果变化后重算让球结算
    }
    writeFileSync(pipeFile, JSON.stringify(pipe, null, 2));
    console.log(`[verify] ${date} 赛果刷新完成（更新 ${upd} 场，含让球结算重算）`);
  } catch (e) {
    console.warn(`[verify] 赛果刷新失败（${e.message}），用现有数据继续`);
  }
} else {
  for (const row of pipe) recalcGl(row);
  writeFileSync(pipeFile, JSON.stringify(pipe, null, 2));
}

/* ---------- 2. 单日验收 ---------- */
const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + '%' : '—');
const dayRows = [];
for (const row of pipe) {
  const d = playTreeOf(row);
  if (!d || d.mode === '放弃') continue;
  dayRows.push({
    no: row.match_no, match: `${row.home} vs ${row.away}`, tier: row.signals?.tier ?? '?',
    mode: d.mode, rec: d.rec, base: d.base, level: d.level, skip: d.skip, skipReason: d.skipReason,
    hit: d.hit, actual: actualOf(row), score: row.finished && row.score ? `${row.score.home}:${row.score.away}` : '未开',
  });
}
const judged = dayRows.filter((r) => r.hit != null);
const hitN = judged.filter((r) => r.hit).length;
const recRows = judged.filter((r) => !r.skip);
const recHit = recRows.filter((r) => r.hit).length;
const skipRows = judged.filter((r) => r.skip);
console.log(`\n═══ ${date} 验收（玩法决策树）═══`);
console.log(`全部已完赛判定 ${judged.length} 场：命中 ${hitN}/${judged.length} = ${pct(hitN, judged.length)}`);
console.log(`推荐场次（含稳单选，不含 skip）${recRows.length} 场：命中 ${recHit}/${recRows.length} = ${pct(recHit, recRows.length)}`);
if (skipRows.length) {
  const skMiss = skipRows.filter((r) => !r.hit).length;
  console.log(`skip 场次 ${skipRows.length} 场：其中 ${skMiss} 场本会未命中（有效止损）`);
}
for (const r of judged) {
  console.log(`  ${r.no} ${r.match} | ${r.mode}${r.level === '强' ? '★' : ''} ${r.rec}${r.skip ? ` [不推:${r.skipReason}]` : ''} | ${r.hit == null ? '—' : r.hit ? '√' : '×'} | 实际${r.actual} ${r.score}`);
}

/* ---------- 3. 全量滚动重验（96% / 83% / skip 规则） ---------- */
console.log('\n═══ 全量规则滚动重验（全部历史 pipeline 已完赛）═══');
const files = readdirSync('.data').filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
const rules = { '强规则(96%)': { n: 0, hit: 0 }, '中规则(83%)': { n: 0, hit: 0 }, '稳单选': { n: 0, hit: 0 }, '推荐整体(不含skip)': { n: 0, hit: 0 }, 'skip有效性': { n: 0, hit: 0 } };
for (const f of files) {
  for (const row of JSON.parse(readFileSync(join('.data', f), 'utf8'))) {
    const d = playTreeOf(row);
    if (!d || d.hit == null) continue;
    if (d.mode === '强规则') { rules['强规则(96%)'].n++; if (d.hit) rules['强规则(96%)'].hit++; }
    if (d.mode === '中规则') { rules['中规则(83%)'].n++; if (d.hit) rules['中规则(83%)'].hit++; }
    if (d.mode === '稳单选') { rules['稳单选'].n++; if (d.hit) rules['稳单选'].hit++; }
    if (d.skip) { rules['skip有效性'].n++; if (!d.hit) rules['skip有效性'].hit++; }
    if (!d.skip) { rules['推荐整体(不含skip)'].n++; if (d.hit) rules['推荐整体(不含skip)'].hit++; }
  }
}
for (const [k, v] of Object.entries(rules)) {
  console.log(`  ${k.padEnd(18)}: ${String(v.n).padStart(4)} 场 | ${k === 'skip有效性' ? '有效止损率' : '命中'} ${pct(v.hit, v.n)} (${v.hit}/${v.n})`);
}

/* ---------- 4. 可选 HTML 报告 ---------- */
if (withHtml) {
  const rowsHtml = dayRows.map((r) => `<tr><td class="tnum">${r.no}</td><td>${r.match}<div class="sub">${r.tier}</div></td><td>${r.mode}${r.level === '强' ? '★' : ''}<div class="sub">${r.base}</div></td><td>${r.rec}${r.skip ? `<span class="skip">不推·${r.skipReason}</span>` : ''}</td><td>${r.actual ?? '—'}</td><td class="tnum">${r.score}</td><td class="tnum ${r.hit == null ? '' : r.hit ? 'ok' : 'bad'}">${r.hit == null ? '—' : r.hit ? '√' : '×'}</td></tr>`).join('');
  const html = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>${date} 验收报告</title><style>
body{font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;background:#f6f7f9;color:#1f2937;margin:0;padding:24px}
.wrap{max-width:1000px;margin:0 auto}h1{font-size:21px}table{border-collapse:collapse;width:100%;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08);font-size:12.5px;margin:12px 0}
th{background:#f3f4f6;padding:8px 10px;text-align:left;border-bottom:2px solid #e5e7eb}td{padding:7px 10px;border-bottom:1px solid #f0f1f3;vertical-align:middle}
.sub{font-size:10.5px;color:#9ca3af}.tnum{font-family:Consolas,monospace}.ok{color:#059669;font-weight:700}.bad{color:#dc2626;font-weight:700}
.skip{background:#f1f5f9;color:#64748b;border-radius:4px;padding:0 5px;font-size:10px;margin-left:4px}
.kpi{display:flex;gap:12px;margin:12px 0}.kpi .box{background:#fff;border-radius:8px;padding:12px 18px;box-shadow:0 1px 3px rgba(0,0,0,.08);flex:1;text-align:center}
.kpi .v{font-size:20px;font-weight:800}.kpi .k{font-size:12px;color:#6b7280}</style></head><body><div class="wrap">
<h1>${date} 玩法决策树验收</h1>
<div class="kpi">
<div class="box"><div class="v">${pct(hitN, judged.length)}</div><div class="k">全部判定 ${hitN}/${judged.length}</div></div>
<div class="box"><div class="v">${pct(recHit, recRows.length)}</div><div class="k">推荐场次 ${recHit}/${recRows.length}</div></div>
<div class="box"><div class="v">${skipRows.length}</div><div class="k">skip（不推）场次</div></div>
</div>
<table><tr><th>番号</th><th>对阵</th><th>玩法</th><th>推荐</th><th>赛果</th><th>比分</th><th>命中</th></tr>${rowsHtml}</table>
</div></body></html>`;
  const out = `temp/verify-${date}.html`;
  writeFileSync(out, html);
  console.log(`\n[verify] HTML 报告已生成 ${out}`);
}
