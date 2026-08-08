// 生成每场比赛复盘 Markdown（不含下注信息）
// 用法：node scripts/gen-match-md.mjs [YYYY-MM-DD]
// 产物：data/<date>/<match_no>.md
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const date = process.argv[2] || new Date().toISOString().slice(0, 10);

const pipeFile = join(ROOT, '.data', `pipeline-${date}.json`);
if (!existsSync(pipeFile)) {
  console.error(`[gen-match-md] 未找到 pipeline 数据：.data/pipeline-${date}.json（先执行 pnpm pipeline）`);
  process.exit(1);
}
const matches = JSON.parse(readFileSync(pipeFile, 'utf8'));
const dataDir = join(ROOT, 'data', date);
if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });

const readJson = (no, suffix) => {
  const p = join(dataDir, `${no}${suffix}`);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
};

const pct = (v) => (v == null ? '—' : `${(+v).toFixed(1)}%`);
const pctF = (v) => (v == null ? '—' : `${(+(v) * 100).toFixed(1)}%`);  // 小数(0-1)→百分比
const num = (v, d = 2) => (v == null ? '—' : (+v).toFixed(d));
/** 比率：已是百分数(>1)则直接格式化，否则按 0-1 小数转换 */
const ratePct = (v, d = 1) => {
  if (v == null || v === '') return '—';
  const x = +v;
  if (Number.isNaN(x)) return '—';
  return `${(x > 1 ? x : x * 100).toFixed(d)}%`;
};
/** 时段分布 map → 0-15: 27.8% · …；空对象返回 null */
const fmtTimeMap = (bt) => {
  if (!bt || typeof bt !== 'object') return null;
  const keys = Object.keys(bt);
  if (!keys.length) return null;
  const order = ['0-15', '16-30', '31-45', '46-60', '61-75', '76-90+'];
  const parts = [];
  for (const k of order) {
    if (bt[k] == null) continue;
    parts.push(`${k}: ${ratePct(bt[k])}`);
  }
  for (const k of keys) {
    if (order.includes(k)) continue;
    parts.push(`${k}: ${ratePct(bt[k])}`);
  }
  return parts.length ? parts.join(' · ') : null;
};
const fmtTags = (tags) => {
  if (!Array.isArray(tags) || !tags.length) return [];
  return tags.map((t) => {
    const label = t.label ?? t.key ?? '—';
    const pol = t.polarity ? `/${t.polarity}` : '';
    const desc = t.description ? `：${t.description}` : '';
    return `- **${label}**${pol}${desc}`;
  });
};

let count = 0;
for (const m of matches) {
  const no = m.match_no;
  const trend = readJson(no, '_trend.json');
  const intel = readJson(no, '_intel.json');
  const market = readJson(no, '_market.json');
  const script = readJson(no, '_script.json');

  const lines = [];
  lines.push(`# ${no} ${m.home} vs ${m.away}`);
  lines.push('');
  lines.push(`| 项目 | 内容 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 联赛 | ${m.league ?? '—'} |`);
  lines.push(`| 开赛(北京) | ${m.kickoff_cn ?? '—'} |`);
  if (m.finished && m.score) lines.push(`| 比分 | ${m.score.home} : ${m.score.away} |`);
  lines.push('');

  // 赔率 + 隐含概率
  const hda = m.odds_hda || {};
  const imp = m.implied?.hda || {};
  lines.push('## 赔率与隐含概率');
  lines.push('');
  lines.push('| 主胜 | 平 | 客胜 |');
  lines.push('| --- | --- | --- |');
  lines.push(`| ${hda['主胜'] ?? '—'} (${pct(imp['主胜'])}) | ${hda['平'] ?? '—'} (${pct(imp['平'])}) | ${hda['客胜'] ?? '—'} (${pct(imp['客胜'])}) |`);
  lines.push('');

  // 模型预测
  const md = m.model || {};
  if (md && !md.error) {
    lines.push('## 模型预测');
    lines.push('');
    lines.push(`| 主胜 | 平 | 客胜 | λ主 | λ客 |`);
    lines.push(`| --- | --- | --- | --- | --- |`);
    lines.push(`| ${pct(md.p_home)} | ${pct(md.p_draw)} | ${pct(md.p_away)} | ${num(md.lambda_home)} | ${num(md.lambda_away)} |`);
    if (md.handicap) {
      const h = md.handicap;
      lines.push(`\n> 让球概率：主 ${pctF(h.pHome)} / 平 ${pctF(h.pDraw)} / 客 ${pctF(h.pAway)}`);
    }
    if (md.metrics) {
      const mt = md.metrics;
      const parts = [];
      if (mt.over15 != null) parts.push(`大1.5球 ${pctF(mt.over15)}`);
      if (mt.over25 != null) parts.push(`大2.5球 ${pctF(mt.over25)}`);
      if (mt.over35 != null) parts.push(`大3.5球 ${pctF(mt.over35)}`);
      if (mt.btts != null) parts.push(`双方进球 ${pctF(mt.btts)}`);
      if (mt.cleanHome != null) parts.push(`主零封 ${pctF(mt.cleanHome)}`);
      if (mt.cleanAway != null) parts.push(`客零封 ${pctF(mt.cleanAway)}`);
      if (parts.length) lines.push(`\n> ${parts.join(' · ')}`);
      if (mt.scoreTop?.length) {
        lines.push(`\n> 预测比分 TOP：${mt.scoreTop.map((s) => `${s.score}(${pct(s.p)})`).join('、')}`);
      }
    }
    lines.push('');
  } else if (md?.error) {
    lines.push('## 模型预测');
    lines.push('');
    lines.push(`> ⚠️ ${md.error}`);
    lines.push('');
  }

  // 联赛画像（club_profile，有则写；无画像联赛跳过）
  const club = m.club_profile;
  if (club && typeof club === 'object') {
    lines.push('## 联赛画像');
    lines.push('');
    lines.push('> 背景参考：实力均衡度 / 爆冷 / 进球风格；**不直接推出本场赛果**。');
    lines.push('');
    lines.push('| 指标 | 值 |');
    lines.push('| --- | --- |');
    if (club.avg_1x2_entropy != null) lines.push(`| 熵（实力均衡度） | ${num(club.avg_1x2_entropy, 2)} |`);
    if (club.rank_upset_rate != null) lines.push(`| 爆冷率 | ${ratePct(club.rank_upset_rate, 0)} |`);
    if (club.cold_premium != null) {
      const cp = +club.cold_premium;
      lines.push(`| 冷门溢价 | ${Number.isNaN(cp) ? '—' : `${(cp * 100).toFixed(1)}%`} |`);
    }
    if (club.late_goal_rate != null) lines.push(`| 晚进球率 | ${ratePct(club.late_goal_rate, 1)} |`);
    if (club.comeback_rate != null) lines.push(`| 逆转率 | ${ratePct(club.comeback_rate, 1)} |`);
    if (club.goal_scale) {
      const gs = club.goal_scale;
      lines.push(`| 进球缩放 主/客 | ${num(gs.home, 3)} / ${num(gs.away, 3)} |`);
    }
    if (club.n != null) lines.push(`| 样本 n | ${club.n} |`);
    if (club.corr_over25 != null) lines.push(`| corr over2.5 | ${num(club.corr_over25, 3)} |`);
    if (club.corr_btts != null) lines.push(`| corr BTTS | ${num(club.corr_btts, 3)} |`);
    if (club.corr_avg_goals != null) lines.push(`| corr 场均进球 | ${num(club.corr_avg_goals, 3)} |`);
    lines.push('');
  }

  // 球队画像（team_profile 主/客，有哪侧写哪侧）
  const tp = m.team_profile;
  const sideBlock = (title, name, side) => {
    if (!side || typeof side !== 'object') return false;
    lines.push(`### ${title}：${name ?? '—'}`);
    lines.push('');
    lines.push('| 阵型 | 场均进球 | 场均失球 | 零封率 | 五后卫占比 | 样本 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    lines.push(`| ${side.formation ?? '—'} | ${side.gpg != null ? num(side.gpg, 2) : '—'} | ${side.gcg != null ? num(side.gcg, 2) : '—'} | ${ratePct(side.cs_pct)} | ${ratePct(side.back5_pct)} | ${side.n ?? '—'} |`);
    lines.push('');
    const tags = fmtTags(side.tags);
    if (tags.length) {
      lines.push('**风格标签**：');
      for (const t of tags) lines.push(t);
      lines.push('');
    }
    const att = fmtTimeMap(side.attack_by_time);
    const def = fmtTimeMap(side.defense_by_time);
    if (att) lines.push(`- **进球时段**：${att}`);
    if (def) lines.push(`- **失球时段**：${def}`);
    if (att || def) lines.push('');
    return true;
  };
  if (tp && (tp.home || tp.away)) {
    lines.push('## 球队画像');
    lines.push('');
    const hasH = sideBlock('主队', m.home, tp.home);
    const hasA = sideBlock('客队', m.away, tp.away);
    if (!hasH && !hasA) {
      // 理论不会进：两侧都空则不写章节头——已由 if 挡住
    }
  }

  // 走势（主流公司 init→latest）
  if (trend && trend.companies?.length) {
    lines.push('## 赔率走势（主流公司）');
    lines.push('');
    lines.push('| 公司 | 初-主 | 初-平 | 初-客 | 即-主 | 即-平 | 即-客 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    // 精选主流公司（按名称关键字匹配），未命中则取前 8 家
    const KEY = ['竞彩', '36', '澳', '立', 'Pinna', 'BetVic', '易', '伟', '12', '18', 'Bwi', 'Cora', '利', '明', '盈', 'IBC', '博天', '10', 'Interwet', 'Crow'];
    let picks = trend.companies.filter((c) => KEY.some((k) => (c.name || '').includes(k)));
    if (!picks.length) picks = trend.companies.slice(0, 8);
    for (const c of picks) {
      const i = c.init || {}, l = c.latest || {};
      lines.push(`| ${c.name} | ${i.h ?? '—'} | ${i.d ?? '—'} | ${i.a ?? '—'} | ${l.h ?? '—'} | ${l.d ?? '—'} | ${l.a ?? '—'} |`);
    }
    if (trend.latest_update) lines.push(`\n> 最新更新：${trend.latest_update}`);
    lines.push('');
  }

  // 情报（按维度分组）
  if (intel && intel.items?.length) {
    lines.push('## 情报检索');
    lines.push('');
    const byDim = {};
    for (const it of intel.items) {
      const k = `${it.dim}. ${it.dim_name ?? '—'}`;
      (byDim[k] ||= []).push(it);
    }
    for (const [k, items] of Object.entries(byDim)) {
      lines.push(`### ${k}`);
      lines.push('');
      for (const it of items) {
        lines.push(`- **${it.title ?? '—'}** [${it.impact_level ?? '—'}] ${it.impact ?? ''}`);
        if (it.fact) lines.push(`  - ${it.fact}`);
        if (it.source) lines.push(`  - 来源：${it.source}${it.time ? ` · ${it.time}` : ''}`);
      }
      lines.push('');
    }
  }

  // 市场分析
  if (market) {
    lines.push('## 市场分析');
    lines.push('');
    lines.push(`- **共识**：${market.consensus ?? '—'}`);
    lines.push(`- **分歧**：${market.divergence ?? '—'}`);
    lines.push(`- **倾向**：${market.lean ?? '—'}（${market.lean_strength ?? '—'}）`);
    if (market.implied_prob) {
      lines.push(`- **隐含概率**：主 ${pct(market.implied_prob.home)} / 平 ${pct(market.implied_prob.draw)} / 客 ${pct(market.implied_prob.away)}`);
    }
    if (market.rationality != null) lines.push(`- **合理性评分**：${market.rationality}`);
    if (market.operation_speculations?.length) {
      lines.push('');
      lines.push('**操盘推测**：');
      for (const s of market.operation_speculations) {
        for (const [k, v] of Object.entries(s)) {
          lines.push(`- ${k}：${v?.reason ?? ''}（影响：${v?.impact ?? '—'}）`);
        }
      }
    }
    if (market.story) { lines.push(''); lines.push(`**市场故事**：${market.story}`); }
    lines.push('');
  }

  // 比赛剧本
  if (script) {
    lines.push('## 比赛剧本');
    lines.push('');
    lines.push(`- **热门方**：${script.favorite ?? '—'}`);
    lines.push(`- **冷门方**：${script.underdog ?? '—'}`);
    if (script.process_paths?.length) {
      lines.push('');
      lines.push('**过程路径**：');
      for (const p of script.process_paths) {
        lines.push(`${p.n}. ${p.desc}（${p.likelihood ?? '—'}）`);
      }
    }
    if (script.upset_paths?.length) {
      lines.push('');
      lines.push('**爆冷路径**：');
      for (const u of script.upset_paths) {
        lines.push(`- **${u.path}**`);
        if (u.mechanism) lines.push(`  - 机制：${u.mechanism}`);
        if (u.evidence) lines.push(`  - 依据：${u.evidence}`);
        if (u.trigger) lines.push(`  - 触发：${u.trigger}`);
        if (u.feasibility) lines.push(`  - 可行性：${u.feasibility}`);
      }
    }
    if (script.process_narrative) { lines.push(''); lines.push(`**过程叙述**：${script.process_narrative}`); }
    if (script.notes) { lines.push(''); lines.push(`**备注**：${script.notes}`); }
    lines.push('');
  }

  lines.push('---');
  lines.push(`*生成时间：${new Date().toISOString()} · 数据日期：${date} · 不含下注信息*`);

  writeFileSync(join(dataDir, `${no}.md`), lines.join('\n'), 'utf8');
  count++;
}
console.log(`[gen-match-md] 已生成 ${count} 场比赛复盘 → data/${date}/*.md`);
