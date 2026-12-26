/**
 * scripts/build-jc-site.mjs —— 竞彩赛程静态站（重构版，无 titan / 无预测）
 * 数据源：网易竞彩接口（getMatches）；画像：transfermarkt 训练产物（profiles）
 * 输出：
 *   output/index.html                    —— 首页：日期 + 当日比赛列表
 *   output/{date}/{no}_{home}_{away}.html —— 详情页：基础信息 + 比分赔率 Top3 + 进球数赔率 Top5 + 球队画像(PK) + 联赛画像
 * 样式：tailwind CDN（https://cdn.tailwindcss.com），画像 PK 参考原 profile.njk
 * 用法：node scripts/build-jc-site.mjs [date...]（缺省=今天+明天，均生成）
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { getMatches } from '../modules/source/netease.ts';
import { resolveTitanId } from '../modules/source/titan.ts';
import { attachProfiles } from '../modules/profiles/attach.ts';

const pad2 = (n) => String(n).padStart(2, '0');
const WD_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const today = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).replace(/\//g, '-');
const shift = (d, n) => { const dt = new Date(d + 'T00:00:00'); dt.setDate(dt.getDate() + n); return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`; };
const args = process.argv.slice(2).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
const saleDates = args.length ? args : [today, shift(today, 1)];

const WD_ORDER = { 周日: 0, 周一: 1, 周二: 2, 周三: 3, 周四: 4, 周五: 5, 周六: 6 };
const jcRank = (no) => { const m = String(no || '').match(/^(周[一二三四五六日])(\d+)$/); return m ? [WD_ORDER[m[1]] ?? 7, Number(m[2])] : [7, 0]; };
const fmt = (v) => (v == null || v === '' ? '—' : String(v));
const scoreStr = (v) => (v == null || v === '' ? '—' : typeof v === 'object' ? `${v.home ?? 0}:${v.away ?? 0}` : String(v));
const money = (o, key) => (o && o[key] != null ? Number(o[key]).toFixed(2) : '—');
const topN = (obj, n) => Object.entries(obj || {}).filter(([, v]) => v != null && Number(v) > 0).sort((a, b) => Number(a[1]) - Number(b[1])).slice(0, n);
const pct = (v) => (v == null ? null : `${Math.round(v * 100)}%`);
const fmtNum = (v) => (v == null ? '—' : Number(v).toFixed(2));
/* 赔率对象 → 归一化隐含概率（%，玩法内完备互斥） */
const implied = (obj) => {
  const ent = Object.entries(obj || {}).filter(([, v]) => v != null && Number(v) > 0);
  if (!ent.length) return {};
  const inv = ent.map(([k, v]) => [k, 1 / Number(v)]);
  const sum = inv.reduce((s, [, p]) => s + p, 0) || 1;
  return Object.fromEntries(inv.map(([k, p]) => [k, (p / sum) * 100]));
};
const sumP = (pMap, keys) => { let s = 0; for (const k of keys) s += pMap[k] || 0; return s; };

/* 拉取（网易）+ 番号去重 */
const matches = [];
const seenNo = new Set();
for (const date of saleDates) {
  try {
    const ms = await getMatches(date);
    let add = 0;
    for (const m of ms) { if (seenNo.has(m.match_no)) continue; seenNo.add(m.match_no); matches.push({ ...m, sale_date: date }); add++; }
    console.log(`${date}: 网易竞彩 ${ms.length} 场（新增 ${add}）`);
  } catch (e) { console.log(`${date}: 拉取失败 ${e?.message ?? e}`); }
}
const bySale = new Map();
for (const m of matches) {
  if (!bySale.has(m.sale_date)) bySale.set(m.sale_date, []);
  bySale.get(m.sale_date).push(m);
}
for (const [d, list] of bySale) list.sort((a, b) => jcRank(a.match_no)[0] - jcRank(b.match_no)[0] || jcRank(a.match_no)[1] - jcRank(b.match_no)[1]);

/* ── 交锋 / 近况：先把网易番号映射到 titan id，交给 python 用浏览器抓一次（有缓存就跳过）── */
const h2hCache = new Map();
/* 抓取用解释器：cron 的 PATH 里 /usr/bin 优先，但 playwright 只装在 /opt/python3.12 */
const PY_BIN = process.env.H2H_PYTHON
  || (existsSync('/opt/python3.12/bin/python3') ? '/opt/python3.12/bin/python3' : 'python3');
if (!process.argv.includes('--no-h2h')) {
  try {
    const jobs = [];
    for (const m of matches) {
      try {
        const { tid } = await resolveTitanId(m.sale_date, m.match_no);
        if (tid) jobs.push({ date: m.sale_date, no: m.match_no, tid: String(tid), home: m.home, away: m.away });
      } catch { /* 映射不到就跳过，详情页出占位 */ }
    }
    if (jobs.length) {
      console.log(`交锋/近况：${jobs.length} 场待抓（zq.titan007.com）`);
      const jobFile = `/tmp/h2h-jobs-${process.pid}.json`;
      writeFileSync(jobFile, JSON.stringify({ jobs, out_dir: 'data/h2h' }));
      try {
        execFileSync(PY_BIN, ['scripts/scrape-h2h.py', jobFile, '--max-age', '6'], { stdio: 'inherit', timeout: 600000 });
      } catch (e) { console.log(`交锋抓取失败（不影响页面）：${e?.message ?? e}`); }
      for (const j of jobs) {
        const f = join('data', 'h2h', `${j.tid}.json`);
        if (existsSync(f)) { try { h2hCache.set(`${j.date}|${j.no}`, JSON.parse(readFileSync(f, 'utf8'))); } catch {} }
      }
    }
  } catch (e) { console.log(`交锋/近况准备失败（不影响页面）：${e?.message ?? e}`); }
}

/* ── 交锋 / 近期战绩（titan007 分析页 → data/h2h/{tid}.json） ── */
const sameTeam = (a, b) => {
  const x = String(a || '').trim(), y = String(b || '').trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.includes(y) || y.includes(x)) return true;
  return x.slice(0, 2) === y.slice(0, 2);
};
const H2H_PALETTE = [
  ['#fdf2f8', '#be185d'], ['#fff7ed', '#c2410c'], ['#f5f3ff', '#6d28d9'], ['#f0fdfa', '#0f766e'],
  ['#fefce8', '#a16207'], ['#eef2ff', '#4338ca'], ['#fef2f2', '#b91c1c'], ['#ecfeff', '#0e7490'],
  ['#f7fee7', '#4d7c0f'], ['#fdf4ff', '#a21caf'], ['#f1f5f9', '#334155'], ['#fef9c3', '#854d0e'],
];
const RES_META = { W: ['胜', 'text-emerald-600'], D: ['平', 'text-amber-500'], L: ['负', 'text-rose-500'] };

/**
 * 交锋 + 近况卡片。
 * @param m 网易场次（用于标题/队名）
 * @param d data/h2h/{tid}.json（缺失则出占位）
 */
const h2hCard = (m, d) => {
  const shell = (inner, note) => `
  <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <div class="flex items-baseline justify-between"><h2 class="text-sm font-black text-slate-700">交锋 · 近况</h2><span class="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-400">历史数据 · 非预测</span></div>
    ${inner}
    <p class="mt-3 text-[10px] leading-relaxed text-slate-400">${note}</p>
  </div>`;
  if (!d || (!d.h2h?.length && !d.recent?.home?.rows?.length)) {
    return shell('<div class="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-xs text-slate-400">该场暂未抓到交锋记录（数据源未覆盖或序号未映射）</div>', '数据来源：球探数据（对赛往绩 / 近期战绩）');
  }

  let ci = 0;
  const colorMap = new Map();
  const colorOf = (name) => {
    const k = String(name || '').trim();
    if (!colorMap.has(k)) colorMap.set(k, H2H_PALETTE[ci++ % H2H_PALETTE.length]);
    return colorMap.get(k);
  };
  const chip = (name, fixed) => {
    const [bg, fg] = fixed || colorOf(name);
    return `<span class="rounded px-1.5 py-[1px] text-[10px] font-bold" style="background:${bg};color:${fg}">${fmt(name)}</span>`;
  };
  const chipText = (name, colors, extra = '') => {
    const [bg, fg] = colors;
    return `<span class="rounded px-1.5 py-[1px] ${extra}" style="background:${bg};color:${fg}">${name}</span>`;
  };
  const resTxt = (r) => {
    const [txt, cls] = RES_META[r] || ['—', 'text-slate-400'];
    return `<span class="font-black ${cls}">${txt}</span>`;
  };
  /* 与赛程列表同一套排版：主队在左（右对齐贴中线）、客队在右（左对齐贴中线）、比分固定中间列上下对齐 */
  const scoreCell = (txt) => `<div class="text-center font-mono text-[11.5px] font-bold tabular-nums text-slate-700">${fmt(txt)}</div>`;
  const teamCell = (name, cls, side) => `<div class="truncate ${side === 'L' ? 'text-right' : 'text-left'} text-[12.5px] leading-[1.3] ${cls}">${name}</div>`;
  const metaLine = (parts) => `<div class="mt-0.5 flex items-center justify-center gap-1 text-[9.5px] text-slate-400">${parts.filter(Boolean).join('<span class="text-slate-300">·</span>')}</div>`;
  const matchRow = (hName, hCls, sc, aName, aCls, meta) => `
    <div class="border-b border-slate-100 py-1.5 last:border-0">
      <div class="grid grid-cols-[1fr_40px_1fr] items-center gap-1.5">${teamCell(hName, hCls, 'L')}${scoreCell(sc)}${teamCell(aName, aCls, 'R')}</div>
      ${metaLine(meta)}
    </div>`;
  const homeFixed = ['#ecfdf5', '#047857'];
  const awayFixed = ['#eff6ff', '#1d4ed8'];
  const srcHome = d.teams?.src_home || m.home;
  const srcAway = d.teams?.src_away || m.away;

  /* ① 两队交锋 */
  const h2h = d.h2h || [];
  let w = 0, dr = 0, l = 0, gf = 0, ga = 0;
  const h2hRows = h2h.map((r) => {
    const mineHome = sameTeam(r.home, srcHome);
    const myG = mineHome ? r.hg : r.ag;
    const opG = mineHome ? r.ag : r.hg;
    gf += myG; ga += opG;
    const res = myG > opG ? 'W' : myG < opG ? 'L' : 'D';
    if (res === 'W') w++; else if (res === 'D') dr++; else l++;
    /* 本场主队=绿、本场客队=蓝，与下方两块的头一致 */
    const cHome = sameTeam(r.home, m.home) ? homeFixed : awayFixed;
    const cAway = sameTeam(r.away, m.home) ? homeFixed : awayFixed;
    const hCls = mineHome ? 'font-bold' : 'font-semibold';
    const aCls = mineHome ? 'font-semibold' : 'font-bold';
    return matchRow(chipText(fmt(r.home), cHome, hCls), '', `${r.hg}:${r.ag}`, chipText(fmt(r.away), cAway, aCls), '', [fmt(r.date), fmt(r.league), resTxt(res)]);
  }).join('');
  const h2hBlock = h2h.length ? `
    <div class="mt-4 rounded-xl border border-slate-100 bg-slate-50/60 p-3">
      <div class="flex flex-wrap items-baseline justify-between gap-1">
        <span class="text-[11px] font-bold text-slate-600">两队交锋 · 近 ${h2h.length} 场</span>
        <span class="text-[11px] text-slate-500">${fmt(m.home)} <b class="text-emerald-700">${w}胜${dr}平${l}负</b> · 进 ${gf} 失 ${ga}</span>
      </div>
      <div class="mt-1.5">${h2hRows}</div>
    </div>` : '';

  /* ② 双方近期战绩（对手着色区分） */
  const recentBlock = (title, block, fixedTeam) => {
    const rows = block?.rows || [];
    const myTeam = block?.team || title;
    let rw = 0, rd = 0, rl = 0, rgf = 0, rga = 0;
    const html = rows.map((r) => {
      if (r.res === 'W') rw++; else if (r.res === 'D') rd++; else rl++;
      rgf += r.gf ?? 0; rga += r.ga ?? 0;
      /* 真实主客还原：主场在左、客场在右；我方用固定色高亮，对手用彩色底区分 */
      const mineHome = sameTeam(r.home, myTeam);
      const oppName = mineHome ? r.away : r.home;
      const myName = mineHome ? r.home : r.away;
      const oppSpan = chipText(fmt(oppName), colorOf(oppName), 'font-semibold');
      const meSpan = chipText(fmt(myName), fixedTeam, 'font-bold');
      return matchRow(
        mineHome ? meSpan : oppSpan, '', `${r.hg}:${r.ag}`,
        mineHome ? oppSpan : meSpan, '',
        [fmt(r.date), fmt(r.league), r.venue === 'H' ? '主' : '客', resTxt(r.res)],
      );
    }).join('');
    return `
    <div class="rounded-xl border border-slate-100 bg-slate-50/60 p-3">
      <div class="flex flex-wrap items-baseline justify-between gap-1">
        <span class="flex min-w-0 items-center gap-1.5 text-[11px] font-bold text-slate-600">${chip(block?.team || title, fixedTeam)}<span class="text-slate-400">近 ${rows.length} 场</span></span>
        <span class="shrink-0 text-[11px] text-slate-500"><b class="text-emerald-700">${rw}胜${rd}平${rl}负</b> · 进 ${rgf} 失 ${rga}<span class="ml-1 text-[9px] text-slate-400">（我方视角）</span></span>
      </div>
      <div class="mt-1.5">${rows.length ? html : '<div class="py-3 text-center text-[11px] text-slate-400">暂无近期战绩</div>'}</div>
    </div>`;
  };
  const twoBlocks = `<div class="mt-3 grid gap-3 md:grid-cols-2">
    ${recentBlock(m.home, d.recent?.home, homeFixed)}
    ${recentBlock(m.away, d.recent?.away, awayFixed)}
  </div>`;

  const inner = `${h2hBlock}${twoBlocks}`;
  return shell(inner, '数据来源：球探数据（对赛往绩 / 近期战绩，均取最近 10 场）· 主队在左、客队在右、比分居中 · 本方球队加粗高亮、对手用不同颜色区分 · 仅供参考');
};

/* ── 画像渲染（profile.njk 移植，tailwind） ── */
const PROFILE_IND = [
  ['胜率', 'win_rate', true], ['场均进球', 'gpg', false], ['场均失球', 'gcg', false],
  ['零封率', 'cs_pct', true], ['双方进球', 'btts_rate', true],
  ['大2.5', 'over25', true], ['大3.5', 'over35', true], ['大4.5', 'over45', true],
  ['场均积分', 'ppg', false],
];
const pkSide = (name, t, side) => {
  if (!t) {
    return `<div class="p-5 flex flex-col justify-center"><div class="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center text-xs text-slate-400">${fmt(name)} 暂无画像（数据源未覆盖）</div></div>`;
  }
  const isHome = side !== 'away';
  /* 中间镜像：主队条贴中间（右）向左延伸 / 客队条贴中间（左）向右延伸，圆角在外端，中间端平直对切 */
  const barAlign = isHome ? 'justify-end' : 'justify-start';
  const barGrad = isHome ? 'rounded-l-full bg-gradient-to-l from-emerald-500 to-emerald-300' : 'rounded-r-full bg-gradient-to-r from-sky-500 to-sky-300';
  const rowsHtml = PROFILE_IND.map(([label, f, isPct]) => {
    const hv = t[f];
    const v = hv == null ? '—' : isPct ? `${Math.round(hv)}%` : Number(hv).toFixed(2);
    const w = hv == null ? 0 : Math.min(isPct ? hv : hv * 25, 100);
    const labelSpan = `<span class="text-[11px] text-slate-400">${label}</span>`;
    const valSpan = `<span class="font-mono text-lg font-black text-slate-800">${v}</span>`;
    const head = isHome
      ? `<div class="flex items-baseline justify-between">${labelSpan}${valSpan}</div>` // 值靠中间（右）
      : `<div class="flex items-baseline justify-between">${valSpan}${labelSpan}</div>`; // 值靠中间（左）
    return `<div class="mt-3">${head}<div class="mt-1 flex h-1.5 ${barAlign}"><div class="${barGrad}" style="width:${w}%"></div></div></div>`;
  }).join('');
  const att = t.attack || {}, dfn = t.defense || {};
  const detailCell = (k, v, cls) => `<div class="rounded-lg ${cls} px-2.5 py-2"><div class="text-[9px] text-slate-400">${k}</div><div class="mt-0.5 font-mono text-xs font-black">${v ?? '—'}</div></div>`;
  const details = `<div class="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3">
    ${detailCell('场均进球', att.goals_per_game, 'bg-emerald-50/60 text-emerald-700')}
    ${detailCell('上半场占比', att.first_half_share != null ? att.first_half_share + '%' : '—', 'bg-emerald-50/60 text-emerald-700')}
    ${detailCell('76+ 进球占比', att.late_share != null ? att.late_share + '%' : '—', 'bg-emerald-50/60 text-emerald-700')}
    ${detailCell('场均失球', dfn.conceded_per_game, 'bg-rose-50/60 text-rose-600')}
    ${detailCell('76+ 失球占比', dfn.late_share != null ? dfn.late_share + '%' : '—', 'bg-rose-50/60 text-rose-600')}
    ${detailCell('头球失球占比', dfn.header_share != null ? dfn.header_share + '%' : '—', 'bg-rose-50/60 text-rose-600')}
  </div>`;
  const barChart = (by, color, label) => {
    const ks = Object.keys(by || {});
    if (!ks.length) return '';
    const max = Math.max(...ks.map((k) => by[k] ?? 0), 1);
    return `<div class="mt-4 border-t border-slate-100 pt-3">
      <div class="text-[11px] font-bold text-slate-500">${label}</div>
      <div class="mt-2 flex h-12 items-end gap-1">
        ${ks.map((k) => `<div class="flex flex-1 flex-col items-center justify-end gap-0.5"><span class="text-[9px] leading-none text-slate-400">${by[k]}%</span><div class="w-full rounded-t" style="height:${Math.max(4, (by[k] / max) * 44)}px;background:${color}"></div></div>`).join('')}
      </div>
      <div class="mt-1 flex gap-1 text-[9px] text-slate-400">${ks.map((k) => `<span class="flex-1 text-center">${k}</span>`).join('')}</div>
    </div>`;
  };
  const tags = (t.tags || []).filter((x) => x && x.label).map((x) =>
    `<span class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] text-slate-500" title="${fmt(x.description || x.desc)}"><span class="h-1.5 w-1.5 rounded-full" style="background:${x.color || x.dot || '#94a3b8'}"></span>${fmt(x.label)}</span>`).join('');
  return `<div class="p-6">
    <div class="text-base font-black text-slate-800">${fmt(name)}</div>
    <div class="mt-1 text-[10px] tracking-widest text-slate-400">${t.n || '—'} 场样本 · 阵型 ${fmt(t.formation)}</div>
    ${rowsHtml}${details}
    ${barChart(t.attack_by_time, '#34d399', '进球时段分布')}
    ${barChart(t.defense_by_time, '#fb7185', '失球时段分布')}
    ${tags ? `<div class="mt-4 flex flex-wrap justify-end gap-1.5">${tags}</div>` : ''}
  </div>`;
};
/* 联赛画像 —— 移植原 profile.njk 双卡片网格结构 */
const leagueHtml = (cp, leagueCn) => {
  if (!cp) return '<div class="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-xs text-slate-400">联赛暂无画像（数据源未覆盖）</div>';
  const p100 = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
  const bar = (label, v, cls, txt) => `<div><div class="flex items-baseline justify-between text-[11px]"><span class="text-slate-400">${label}</span><span class="tnum font-black ${txt}">${p100(v)}</span></div><div class="mt-1 flex h-1.5 overflow-hidden rounded-full bg-slate-100"><div class="h-full rounded-full ${cls}" style="width:${p100(v) === '—' ? 0 : p100(v)}"></div></div></div>`;
  const stat = (label, v, cls = 'text-slate-700') => `<div class="rounded-lg bg-slate-50 px-2 py-2"><div class="text-[10px] text-slate-400">${label}</div><div class="tnum mt-0.5 text-base font-black ${cls}">${v ?? '—'}</div></div>`;
  const statLg = (label, v, cls = 'text-slate-700') => `<div class="rounded-lg bg-slate-50 px-2 py-2.5"><div class="text-[10px] text-slate-400">${label}</div><div class="tnum mt-0.5 text-lg font-black ${cls}">${v ?? '—'}</div></div>`;
  // 进球时段柱状图（最高段归一化到 48px）
  const buckets = cp.goal_buckets ?? [];
  const maxV = Math.max(...buckets.map((b) => b.v ?? 0), 1);
  const bars = buckets.length
    ? `<div class="mt-3 flex h-16 items-end gap-1.5">${buckets.map((b) => `<div class="flex flex-1 flex-col items-center justify-end gap-1" title="${b.label} ${b.v}%"><span class="tnum text-[9px] leading-none text-slate-400">${b.v ?? 0}</span><div class="w-full rounded-t bg-emerald-400/80" style="height:${Math.round((b.v ?? 0) / maxV * 48)}px"></div></div>`).join('')}</div><div class="mt-1 flex gap-1.5 text-[9px] text-slate-400">${buckets.map((b) => `<span class="flex-1 text-center">${b.label}</span>`).join('')}</div>`
    : '<div class="mt-2 text-xs text-slate-400">—</div>';
  const topScores = (cp.top_scores ?? []).length
    ? `<div class="mt-3"><div class="text-[10px] font-bold tracking-wider text-slate-500">常见比分</div><div class="mt-1.5 flex items-center justify-between gap-1">${cp.top_scores.map((s) => `<span class="flex-1 rounded-md bg-slate-50 px-1 py-1 text-center text-[11px]"><span class="tnum font-bold text-slate-700">${s.score}</span> <span class="text-slate-400">${s.share ?? 0}%</span></span>`).join('')}</div></div>`
    : '';
  const timingPills = (cp.first_half_goal_share != null || cp.late_goal_match_rate != null)
    ? `<div class="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-500">${cp.first_half_goal_share != null ? `<span class="rounded-md bg-slate-50 px-2 py-1">上半场进球占比 <b class="tnum text-slate-700">${cp.first_half_goal_share}%</b></span>` : ''}${cp.late_goal_match_rate != null ? `<span class="rounded-md bg-slate-50 px-2 py-1">76+ 进球场次 <b class="tnum text-slate-700">${cp.late_goal_match_rate}%</b></span>` : ''}</div>`
    : '';
  return `
  <div class="flex items-baseline justify-between">
    <p class="mt-1 text-xs text-slate-400">样本 ${cp.n ?? '—'} 场</p>
    <span class="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">联赛</span>
  </div>
  <div class="mt-4 grid gap-4 md:grid-cols-2">
    <div class="rounded-2xl border border-slate-200 bg-white p-5">
      <div class="text-[11px] font-bold text-slate-500">胜平负结构 · 竞争力</div>
      <div class="mt-3 space-y-2.5">
        ${bar('主胜', cp.home_win, 'bg-emerald-400', 'text-emerald-600')}
        ${bar('平局', cp.draw, 'bg-amber-300', 'text-amber-500')}
        ${bar('客胜', cp.away_win, 'bg-sky-400', 'text-sky-600')}
      </div>
      <div class="mt-3 grid grid-cols-2 gap-2 text-center">
        ${stat('平均排名差', cp.avg_position_gap != null ? cp.avg_position_gap.toFixed(1) : null)}
        ${stat('排名冷门率', cp.upset_rate != null ? cp.upset_rate + '%' : null, 'text-amber-600')}
        ${stat('主队场均积分', cp.home_points_per_game != null ? cp.home_points_per_game.toFixed(2) : null, 'text-emerald-600')}
        ${stat('净胜 3+ 球', cp.blowout_ge3 != null ? cp.blowout_ge3 + '%' : null)}
      </div>
    </div>
    <div class="rounded-2xl border border-slate-200 bg-white p-5">
      <div class="text-[11px] font-bold text-slate-500">进球 · 攻防</div>
      <div class="mt-3 grid grid-cols-2 gap-2.5 text-center">
        ${statLg('主队场均', fmtNum(cp.avg_home_goals), 'text-emerald-700')}
        ${statLg('客队场均', fmtNum(cp.avg_away_goals), 'text-sky-700')}
        ${statLg('场均总进球', fmtNum(cp.avg_total_goals), 'text-slate-800')}
        ${statLg('双方进球率', cp.btts != null ? p100(cp.btts) : null, 'text-amber-600')}
        ${statLg('主队零封率', cp.clean_sheet_home != null ? p100(cp.clean_sheet_home) : null, 'text-emerald-600')}
        ${statLg('客队零封率', cp.clean_sheet_away != null ? p100(cp.clean_sheet_away) : null, 'text-sky-600')}
      </div>
    </div>
  </div>
  <div class="mt-4 grid gap-4 md:grid-cols-2">
    <div class="rounded-2xl border border-slate-200 bg-white p-5">
      <div class="text-[11px] font-bold text-slate-500">大小球</div>
      <div class="mt-3 grid grid-cols-4 gap-2 text-center">
        ${stat('大2.5', cp.over25 != null ? p100(cp.over25) : null, 'text-sky-600')}
        ${stat('大3.5', cp.over35 != null ? p100(cp.over35) : null, 'text-sky-600')}
        ${stat('大4.5', cp.over45 != null ? p100(cp.over45) : null, 'text-sky-600')}
        ${stat('一球分胜负', cp.one_goal_games != null ? p100(cp.one_goal_games) : null)}
      </div>
      ${topScores}
    </div>
    <div class="rounded-2xl border border-slate-200 bg-white p-5">
      <div class="text-[11px] font-bold text-slate-500">进球时段分布</div>
      ${bars}
      ${timingPills}
    </div>
  </div>`;
};

/* 页面骨架（tailwind CDN） */

/* ── 比分直播：前端只读快照（后端 scripts/live-scores-tick.sh 每分钟更新，落 live 分支 + jsDelivr） ── */
const LIVE_SRC = [
  'https://raw.githubusercontent.com/m808824693/jc/main/data/live-scores.json',
  'https://cdn.jsdelivr.net/gh/m808824693/jc@main/data/live-scores.json',
  'https://cdn.jsdelivr.net/gh/m808824693/jc@live/live-scores.json',
  'https://m808824693.github.io/jc/live-scores.json',
];
const LIVE_JS = `
(function(){
  var SRC=${JSON.stringify(LIVE_SRC)};
  var prev={},data=null,lastOk=0,busy=false;
  function flash(n){try{n.animate([{background:'#fef08a'},{background:'rgba(254,240,138,0)'}],{duration:1500,easing:'ease-out'})}catch(e){}}
  function paint(root){
    if(!data)return 0;
    var map=data.m||{},live=0,ns=(root||document).querySelectorAll('[data-no]');
    for(var i=0;i<ns.length;i++){
      var el=ns[i],no=el.getAttribute('data-no'),s=map[no];
      if(!s)continue;
      var sc=el.querySelector('[data-score]'),mn=el.querySelector('[data-min]'),dl=el.querySelector('[data-detail-live]');
      if(sc){
        var t=s.h+':'+s.a;
        if(prev[no]&&prev[no]!==t)flash(sc);
        prev[no]=t;sc.textContent=t;
        sc.style.color=s.f?'#b45309':'#dc2626';
      }
      if(mn){
        mn.hidden=false;
        mn.textContent=s.f?'完':(s.mi>=0?s.mi+"'":'进行');
        mn.style.color=s.f?'#94a3b8':'#e11d48';
      }
      if(dl){
        if(s.f&&el.querySelector('[data-static-final]')){dl.hidden=true;continue;}
        var sig=s.h+':'+s.a+'|'+s.f+'|'+s.mi;
        if(dl.getAttribute('data-sig')!==sig){
          dl.setAttribute('data-sig',sig);dl.hidden=false;
          dl.innerHTML='<span style="display:inline-flex;align-items:center;gap:6px"><span style="width:6px;height:6px;border-radius:999px;background:'+(s.f?'#94a3b8':'#10b981')+'"></span><span>'
            +(s.f?'完场 ':'进行中 ')+s.h+':'+s.a+(s.f?'':' · '+(s.mi>=0?s.mi+"'":'进行中'))+'</span></span>';
        }
      }
      if(!s.f)live++;
    }
    return live;
  }
  function status(ok,live,msg){
    var dot=document.getElementById('liveDot'),t=document.getElementById('liveTxt');
    if(!dot||!t)return;
    if(msg){dot.style.background='#f59e0b';t.style.color='#b45309';t.removeAttribute('data-at');t.textContent=msg;}
    else if(ok){dot.style.background='#10b981';t.style.color='#475569';t.setAttribute('data-at',String(Date.now()));
      t.textContent='比分直播 · '+(live>0?live+' 场进行中 · ':'')+'已同步';}
    else{dot.style.background='#cbd5e1';t.style.color='#94a3b8';t.textContent='比分直播连接失败 · 显示最近数据';}
  }
  function tick(){
    var t=document.getElementById('liveTxt');
    if(!t||!t.getAttribute('data-at'))return;
    var d=Math.round((Date.now()-Number(t.getAttribute('data-at')))/1000);
    var base=t.textContent.replace(/ · \\d+ 秒前$/,'');
    t.textContent=base+' · '+d+' 秒前';
  }
  var lastU='';
  function delay(live){return live>0?30000:180000}
  function run(i){
    if(busy||document.hidden)return;
    if(i>=SRC.length){status(false);setTimeout(function(){run(0)},180000);return;}
    busy=true;
    fetch(SRC[i]+(SRC[i].indexOf('?')<0?'?':'&')+'t='+Date.now(),{cache:'no-store'})
      .then(function(r){if(!r.ok)throw 0;return r.json()})
      .then(function(d){
        busy=false;
        if(!d||!d.u){run(i+1);return}
        if(lastU&&String(d.u)<lastU&&i<SRC.length-1){run(i+1);return} /* 比上次还旧：换下一个源 */
        /* 过期保护：快照只在比分变化时更新，u 旧几小时正常；但超过 2 天说明后端停更，
           编号会与新销售日重叠、旧比分会串到新场次，此时宁可不显示。先换下一个源试。 */
        var age=Date.now()-Date.parse(d.u);
        if((isNaN(age)||age>2*24*3600*1000)&&i<SRC.length-1){run(i+1);return}
        if(isNaN(age)||age>2*24*3600*1000){
          data=null;status(false,0,'比分直播数据过期 · 不显示旧比分');
          setTimeout(function(){run(0)},180000);return;
        }
        lastU=String(d.u);data=d;
        var live=paint();
        /* 有进行中场次但快照 15 分钟没更新：比分可能冻结，明确标注延迟而非假装实时 */
        if(d.n>0&&age>15*60*1000)status(false,live,'比分直播可能延迟 · 显示最近数据');
        else status(true,live);
        setTimeout(function(){run(0)},delay(live));
      })
      .catch(function(){busy=false;run(i+1)});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){run(0)});
  else run(0);
  setInterval(tick,1000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)run(0)});
  window.addEventListener('hashchange',function(){paint()});
  setInterval(function(){paint()},5000);
})();
`;

const liveBar = `
    <div class="mt-3 flex items-center justify-center gap-1.5">
      <span id="liveDot" class="h-1.5 w-1.5 rounded-full bg-slate-300" style="background:#cbd5e1"></span>
      <span id="liveTxt" class="text-[11px] text-slate-400" style="color:#94a3b8">比分直播 · 连接中…</span>
    </div>`;

const HEAD = `<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>竞彩赛程</title><script src="https://cdn.tailwindcss.com"></script>`;
const page = (title, body) => `<!DOCTYPE html><html lang="zh-CN"><head>${HEAD}</head><body class="min-h-screen bg-slate-100 text-slate-800 antialiased">${body}</body></html>`;

/* ── 详情页 ── */
for (const [date, list] of bySale) {
  mkdirSync(join('output', date), { recursive: true });
  for (const m of list) {
    const hda = m.odds?.hda ?? {};
    const hhad = m.odds?.hhad ?? {};
    const glNum = hhad.goal_line != null ? Number(hhad.goal_line) : null;
    // 网易 HHDA concede：负=主队让球 / 正=主队受让 / 0=平手（与 titan fMain 符号语义相反）
    const gl = glNum == null ? '' : glNum < 0 ? `主队-${Math.abs(glNum)}` : glNum > 0 ? `主队+${glNum}` : '平手';
    const crs5 = topN(m.odds?.crs, 5);
    const fjq5 = topN(m.odds?.fjq, 5);
    const h2c = h2hCache.get(`${date}|${m.match_no}`) ?? null;
    const pf = attachProfiles({}, m.home, m.away, m.league);
    const tp = pf.team_profile || {};
    /* 隐含概率（玩法内归一化） */
    const hdaP = implied(m.odds?.hda);
    const hhadP = implied(m.odds?.hhad);
    const crsP = implied(m.odds?.crs);
    const fjqP = implied(m.odds?.fjq);
    let homeCS = null, awayCS = null;
    if (Object.keys(crsP).length) {
      homeCS = 0; awayCS = 0;
      for (const [k, p] of Object.entries(crsP)) {
        const mm = k.split(':').map(Number);
        if (mm.length === 2 && Number.isFinite(mm[0]) && Number.isFinite(mm[1])) {
          if (mm[1] === 0) homeCS += p; // 客队 0 → 主队零封
          if (mm[0] === 0) awayCS += p; // 主队 0 → 客队零封
        }
      }
    }
    const le2 = Object.keys(fjqP).length ? sumP(fjqP, ['0', '1', '2']) : null;
    const le3 = Object.keys(fjqP).length ? sumP(fjqP, ['0', '1', '2', '3']) : null;
    const ge4 = Object.keys(fjqP).length ? sumP(fjqP, ['4', '5', '6', '7+']) : null;
    const cell = (o, p) => `<div class="font-mono font-bold text-emerald-700">${o ?? '—'}</div>${p != null ? `<div class="mt-0.5 text-[10px] font-semibold text-slate-400">${Math.round(p)}%</div>` : ''}`;
    const oddsCell = (label, a, b, c) => `<tr class="border-b border-slate-100"><td class="py-2 text-left font-bold text-slate-600">${label}</td><td class="py-2 text-center">${a}</td><td class="py-2 text-center">${b}</td><td class="py-2 text-center">${c}</td></tr>`;
    const topList = (items) => items.length
      ? `<ol class="mt-3 space-y-1.5">${items.map(([k, v]) => `<li class="flex items-center justify-between text-[13px]"><span class="text-slate-500">${k}</span><span class="font-mono font-bold text-emerald-700">${Number(v).toFixed(2)}</span></li>`).join('')}</ol>`
      : '<div class="mt-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-5 text-center text-xs text-slate-400">该场暂无此玩法赔率</div>';
    /* 剧本比分：每个剧本带对应比分 Top5（crs 隐含概率分组） */
    const scoreRows = Object.entries(crsP).map(([k, p]) => {
      const mm = k.split(':').map(Number);
      if (mm.length !== 2 || !Number.isFinite(mm[0]) || !Number.isFinite(mm[1])) return null; // 排除胜/平/负其他
      const [h, a] = mm;
      return { k, p, h, a, t: h + a };
    }).filter(Boolean);
    const pickTop = (pred, n = 5) => scoreRows.filter(pred).sort((x, y) => y.p - x.p).slice(0, n);
    const scriptGroups = [
      ['主胜', hdaP['主胜'], 'text-emerald-600', pickTop((r) => r.h > r.a)],
      ['平局', hdaP['平'], 'text-amber-600', pickTop((r) => r.h === r.a)],
      ['客胜', hdaP['客胜'], 'text-sky-600', pickTop((r) => r.h < r.a)],
      ['主队零封', homeCS, 'text-indigo-600', pickTop((r) => r.a === 0)],
      ['客队零封', awayCS, 'text-indigo-600', pickTop((r) => r.h === 0)],
      ['≤2 球', le2, 'text-violet-600', pickTop((r) => r.t <= 2)],
      ['≤3 球', le3, 'text-violet-600', pickTop((r) => r.t <= 3)],
      ['≥4 球', ge4, 'text-violet-600', pickTop((r) => r.t >= 4)],
    ];
    /* 剧本卡片：4×2 网格，每卡固定 5 个比分槽位（不足补空），完全等高 */
    const scriptCard = `
  <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <div class="flex items-baseline justify-between"><h2 class="text-sm font-black text-slate-700">剧本比分</h2><span class="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-400">赔率隐含 · 非预测</span></div>
    <div class="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-4">
      ${scriptGroups.map(([label, p, textCls, scores]) => {
        const list = [...scores];
        while (list.length < 5) list.push(null);
        return `
      <div class="rounded-xl border border-slate-100 bg-slate-50/60 p-3">
        <div class="flex items-baseline justify-between gap-2"><span class="text-[11px] font-medium text-slate-500">${label}</span><span class="tnum text-base font-black ${textCls}">${p != null ? Math.round(p) + '%' : '—'}</span></div>
        <div class="mt-2 space-y-1">${list.map((s) => s
          ? `<div class="flex items-center justify-between rounded-md bg-white px-2 py-1 ring-1 ring-slate-200"><span class="font-mono text-[11px] font-bold text-slate-600">${s.k}</span><span class="tnum text-[11px] font-bold text-emerald-600">${Math.round(s.p)}%</span></div>`
          : '<div class="h-[26px] rounded-md bg-white/40"></div>').join('')}</div>
      </div>`;
      }).join('')}
    </div>
  </div>`;
    /* DC 模型卡（Dixon-Coles 模型输出，置于剧本比分上方） */
    const dc = pf.dc_model;
    const dcGauge = (label, p, textCls, barCls) => `<div class="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2"><div class="flex items-baseline justify-between"><span class="text-[11px] text-slate-500">${label}</span><span class="tnum text-base font-black ${textCls}">${Math.round(p * 100)}%</span></div><div class="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-200/70"><div class="h-full rounded-full ${barCls}" style="width:${Math.min(Math.round(p * 100), 100)}%"></div></div></div>`;
    const dcTop5 = (title, items, fmtItem) => `<div class="rounded-xl border border-slate-100 bg-slate-50/60 p-3"><div class="text-[10px] font-bold tracking-wider text-slate-500">${title}</div><div class="mt-1.5 space-y-1">${items.map(fmtItem).join('')}</div></div>`;
    const dcCard = dc ? `
  <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <div class="flex items-baseline justify-between"><h2 class="text-sm font-black text-slate-700">DC 模型 · Dixon-Coles</h2><span class="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-400">模型输出 · 非市场赔率</span></div>
    <div class="mt-3 flex items-baseline gap-2 text-[12px] text-slate-500">期望进球 <b class="tnum text-lg font-black text-emerald-700">${dc.lh.toFixed(2)}</b><span class="text-slate-300">vs</span><b class="tnum text-lg font-black text-sky-700">${dc.la.toFixed(2)}</b><span class="ml-auto text-[10px] text-slate-400">${fmt(dc.leagueName)} · 样本 ${dc.n} 场</span></div>
    <div class="mt-3 grid grid-cols-3 gap-2">${dcGauge('主胜', dc.homeWin, 'text-emerald-600', 'bg-emerald-500')}${dcGauge('平局', dc.draw, 'text-amber-600', 'bg-amber-400')}${dcGauge('客胜', dc.awayWin, 'text-sky-600', 'bg-sky-400')}</div>
    <div class="mt-3 grid grid-cols-2 gap-2.5">
      ${dcTop5('模型比分 Top5', dc.scores, (s) => `<div class="flex items-center justify-between rounded-md bg-white px-2 py-1 ring-1 ring-slate-200"><span class="font-mono text-[11px] font-bold text-slate-600">${s.score}</span><span class="tnum text-[11px] font-bold text-emerald-600">${Math.round(s.p * 100)}%</span></div>`)}
      ${dcTop5('模型进球数 Top5', dc.goals, (g) => `<div class="flex items-center justify-between rounded-md bg-white px-2 py-1 ring-1 ring-slate-200"><span class="font-mono text-[11px] font-bold text-slate-600">${g.goals} 球</span><span class="tnum text-[11px] font-bold text-emerald-600">${Math.round(g.p * 100)}%</span></div>`)}
    </div>
  </div>` : '';
    const body = `
<div class="mx-auto max-w-4xl px-4 pb-16 pt-6">
  <a href="../index.html" class="mb-4 inline-block text-xs font-medium text-slate-400 transition hover:text-emerald-600">← 返回列表</a>
  <div class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm" data-no="${fmt(m.match_no)}">
    <div class="text-[11px] font-bold tracking-[0.25em] text-emerald-600">${fmt(m.match_no)} · ${fmt(m.league)} · 开赛 ${fmt(m.kickoff_cn)} · 让球 ${gl || '—'}</div>
    <div class="mt-3 flex flex-wrap items-end justify-between gap-4">
      <h1 class="text-2xl font-black tracking-tight text-slate-800 md:text-3xl">${fmt(m.home)} <span class="mx-1 text-slate-300">vs</span> ${fmt(m.away)}</h1>
      ${m.finished ? `<div data-static-final class="text-lg font-black text-amber-700">${scoreStr(m.score)}<div class="text-[10px] font-medium text-slate-400">半场 ${scoreStr(m.half_score)}</div></div>` : '<span class="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-500">赛前</span>'}
    </div>
    <div data-detail-live hidden class="mt-3 text-sm font-black"></div>
  </div>

  <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <h2 class="text-sm font-black text-slate-700">胜平负 / 让球</h2>
    <table class="mt-2 w-full text-[13px]">
      <thead><tr class="text-[11px] text-slate-400"><th class="py-1.5 text-left font-semibold">玩法</th><th class="font-semibold">主</th><th class="font-semibold">平</th><th class="font-semibold">客</th></tr></thead>
      <tbody>
        ${oddsCell('胜平负', cell(money(hda, '主胜'), hdaP['主胜']), cell(money(hda, '平'), hdaP['平']), cell(money(hda, '客胜'), hdaP['客胜']))}
        ${oddsCell('让球（' + (gl || '—') + '）', cell(money(hhad, '主胜'), hhadP['主胜']), cell(money(hhad, '平'), hhadP['平']), cell(money(hhad, '客胜'), hhadP['客胜']))}
      </tbody>
    </table>
  </div>

  ${dcCard}
  ${scriptCard}

  <div class="mt-4 grid gap-4 md:grid-cols-2">
    <div class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h2 class="text-sm font-black text-slate-700">比分赔率 Top5</h2>${topList(crs5)}</div>
    <div class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h2 class="text-sm font-black text-slate-700">进球数赔率 Top5</h2>${topList(fjq5)}</div>
  </div>

  ${h2hCard(m, h2c)}

  <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <div class="flex items-baseline justify-between"><h2 class="text-sm font-black text-slate-700">球队画像 · 对比</h2><span class="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">画像</span></div>
    <div class="relative mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white/70">
      <div class="pointer-events-none absolute left-1/2 top-1/2 z-10 hidden h-12 w-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-emerald-300 bg-white text-sm font-black tracking-widest text-emerald-600 shadow-lg md:grid">VS</div>
      <div class="grid md:grid-cols-2">
        <div class="${tp.home && tp.away ? 'md:pr-8' : ''}">${pkSide(m.home, tp.home, 'home')}</div>
        <div class="${tp.home && tp.away ? 'border-l border-slate-100 md:pl-8' : ''}">${pkSide(m.away, tp.away, 'away')}</div>
      </div>
    </div>
  </div>

  <div class="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <h2 class="text-sm font-black text-slate-700">联赛画像 · ${fmt(m.league)}</h2>
    <div class="mt-2">${leagueHtml(pf.club_profile, m.league)}</div>
  </div>

  <p class="mt-6 text-center text-[11px] text-slate-400">竞彩官方玩法赔率 + 实证画像（transfermarkt 训练）· 比分实时刷新 · 仅供参考</p>
</div>
<script>${LIVE_JS}</script>`;
    writeFileSync(join('output', date, `${m.match_no}_${m.home}_${m.away}.html`), page(`${m.home} vs ${m.away} · 竞彩详情`, body));
  }
}

/* ── 首页（仅日期 + 比赛列表） ── */
const dayCards = [...bySale.entries()].map(([date, list]) => {
  const wd = WD_CN[new Date(date + 'T12:00:00').getDay()];
  const rowsHtml = list.map((m) => {
    const hda = m.odds?.hda ?? {};
    const hhad = m.odds?.hhad ?? {};
    const glNum = hhad.goal_line != null ? Number(hhad.goal_line) : null;
    // 网易 HHDA concede：负=主队让球 / 正=主队受让 / 0=平手
    const gl = glNum == null ? '' : glNum < 0 ? `主队-${Math.abs(glNum)}` : glNum > 0 ? `主队+${glNum}` : '平手';
    /* 主队在左、客队在右，比分固定在中间一列（各行等宽 → 比分天然上下对齐） */
    return `<a href="${date}/${m.match_no}_${m.home}_${m.away}.html" data-no="${fmt(m.match_no)}" class="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 transition hover:border-emerald-300 hover:shadow-md">
      <span class="w-[52px] shrink-0 font-mono text-[11px] font-black leading-tight text-emerald-600">${fmt(m.match_no)}</span>
      <div class="min-w-0 flex-1">
        <div class="grid grid-cols-[1fr_52px_1fr] items-center gap-1.5">
          <span class="truncate text-right text-[13px] font-bold text-slate-700">${fmt(m.home)}</span>
          <span class="flex min-w-0 flex-col items-center justify-center leading-none">
            <span data-score class="tnum font-mono text-[13px] font-black ${m.finished ? 'text-amber-700' : 'text-slate-300'}">${m.finished ? scoreStr(m.score) : 'VS'}</span>
            <i data-min hidden class="mt-0.5 text-[9px] font-bold not-italic"></i>
          </span>
          <span class="truncate text-left text-[13px] font-bold text-slate-700">${fmt(m.away)}</span>
        </div>
        <div class="mt-1 flex items-center justify-center gap-1.5 text-[10px] text-slate-400">
          <span class="truncate">${fmt(m.league)}</span><span class="text-slate-200">·</span><span class="tnum shrink-0">${fmt(m.kickoff_cn)}</span>${gl ? `<span class="text-slate-200">·</span><span class="shrink-0">${gl}</span>` : ''}
        </div>
      </div>
      <span class="hidden w-28 shrink-0 gap-1 sm:flex">${['主胜', '平', '客胜'].map((k, i) => `<span class="flex-1 rounded-md bg-slate-50 py-1 text-center"><span class="block text-[9px] text-slate-400">${k}</span><span class="font-mono text-[11px] font-bold text-slate-600">${money(hda, k)}</span></span>`).join('')}</span>
    </a>`;
  }).join('\n');
  return `<section class="mt-8">
    <div class="flex items-baseline gap-3"><h2 class="text-lg font-black text-slate-800">${date} · ${wd}</h2><span class="text-xs text-slate-400">${list.length} 场</span></div>
    <div class="mt-3 space-y-2">${rowsHtml}</div>
  </section>`;
}).join('\n');

const indexHtml = page('竞彩赛程', `
<div class="mx-auto max-w-3xl px-4 pb-16 pt-10">
  <header class="text-center">
    <div class="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-gradient-to-br from-emerald-500 to-green-600 text-xl text-white shadow-lg shadow-emerald-500/25">⚽</div>
    <h1 class="mt-4 text-2xl font-black tracking-tight text-slate-800">竞彩赛程</h1>
    <p class="mt-2 text-xs text-slate-400">每日竞彩比赛 · 点击查看详情（赔率 / 球队·联赛画像）</p>
    <a id="predLink" href="./prediction/" target="_blank" rel="noopener"
       class="mt-4 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-4 py-2 text-[12px] font-bold text-emerald-700 shadow-sm shadow-emerald-500/10 transition hover:bg-emerald-100 active:scale-95">
      <svg viewBox="0 0 16 16" class="h-3.5 w-3.5" fill="currentColor" aria-hidden="true"><rect x="1" y="9" width="3.2" height="6" rx="1"/><rect x="6.4" y="5" width="3.2" height="10" rx="1"/><rect x="11.8" y="2" width="3.2" height="13" rx="1"/></svg>
      <span>预测站</span>
      <span class="font-normal text-emerald-500/80">欧赔走势 · 亚盘 · 大小球</span>
      <span class="text-emerald-400">→</span>
    </a>${liveBar}
  </header>
  ${dayCards}
  <footer class="mt-12 text-center text-[11px] text-slate-400">竞彩官方玩法数据 + 实证画像 · 比分直播来自同源接口 · 生成于 ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</footer>
</div>
<script>${LIVE_JS}</script>`);
writeFileSync('output/index.html', indexHtml);

console.log(`生成完成: output/index.html（${bySale.size} 个日期）+ 详情页 × ${matches.length}`);
