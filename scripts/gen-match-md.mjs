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
