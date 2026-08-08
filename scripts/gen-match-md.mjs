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

  // 联赛画像（实证）
  const club = m.club_profile;
  if (club && typeof club === 'object') {
    lines.push('## 联赛画像');
    lines.push('');
    lines.push(`> 样本 ${club.n ?? '—'} 场 · 联赛实证画像`);
    lines.push('');
    if (club.home_win != null || club.draw != null || club.away_win != null) {
      lines.push('**胜平负结构**');
      lines.push(`- 主胜 ${ratePct(club.home_win)} · 平局 ${ratePct(club.draw)} · 客胜 ${ratePct(club.away_win)}`);
      lines.push('');
    }
    if (club.avg_total_goals != null || club.btts != null) {
      lines.push('**进球 · 攻防**');
      lines.push('| 主队场均 | 客队场均 | 场均总进球 | 双方进球率 | 主队零封 | 客队零封 |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      lines.push(`| ${num(club.avg_home_goals, 2)} | ${num(club.avg_away_goals, 2)} | ${num(club.avg_total_goals, 2)} | ${ratePct(club.btts)} | ${ratePct(club.clean_sheet_home)} | ${ratePct(club.clean_sheet_away)} |`);
      lines.push('');
    }
    if (club.over25 != null || club.one_goal_games != null) {
      lines.push('**大小球 · 竞争力**');
      lines.push('| 大2.5 | 大3.5 | 大4.5 | 一球分胜负 | 平均排名差 | 排名冷门率 | 主队场均积分 | 净胜3+球 |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
      lines.push(`| ${ratePct(club.over25)} | ${ratePct(club.over35)} | ${ratePct(club.over45)} | ${ratePct(club.one_goal_games)} | ${num(club.avg_position_gap, 2)} | ${ratePct(club.rank_upset_rate)} | ${num(club.home_points_per_game, 2)} | ${ratePct(club.blowout_ge3)} |`);
      lines.push('');
    }
    if (Array.isArray(club.top_scores) && club.top_scores.length) {
      lines.push(`**常见比分**：${club.top_scores.slice(0, 6).map((s) => `${s.score} ${ratePct(s.share)}`).join(' · ')}`);
      lines.push('');
    }
    const gb = fmtTimeMap(club.goal_share_by_bucket);
    if (gb) {
      lines.push(`**进球时段分布**：${gb}`);
      if (club.first_half_goal_share != null || club.late_goal_match_rate != null) {
        lines.push(`- 上半场进球占比 ${ratePct(club.first_half_goal_share)} · 76+ 进球场次占比 ${ratePct(club.late_goal_match_rate)}`);
      }
      lines.push('');
    }
  }

  // 球队画像（team_profile 主/客，有哪侧写哪侧）
  const tp = m.team_profile;
  const sideBlock = (title, name, side) => {
    if (!side || typeof side !== 'object') return false;
    lines.push(`### ${title}：${name ?? '—'}`);
    lines.push('');
    lines.push('| 阵型 | 胜率 | 场均进球 | 场均失球 | 零封率 | 双方进球 | 大2.5 | 大3.5 | 大4.5 | 样本 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    lines.push(`| ${side.formation ?? '—'} | ${ratePct(side.win_rate)} | ${num(side.gpg, 2)} | ${num(side.gcg, 2)} | ${ratePct(side.cs_pct)} | ${ratePct(side.btts_rate)} | ${ratePct(side.over25)} | ${ratePct(side.over35)} | ${ratePct(side.over45)} | ${side.n ?? '—'} |`);
    lines.push('');
    const att = side.attack;
    const dfn = side.defense;
    if (att || dfn) {
      lines.push('**攻防细节**：');
      if (att) {
        const parts = [`场均 ${num(att.goals_per_game, 2)}`, `上半场 ${ratePct(att.first_half_share)}`, `76+ ${ratePct(att.late_share)}`, `头球 ${ratePct(att.header_share)}`, `点球 ${ratePct(att.penalty_share)}`, `定位球 ${ratePct(att.set_piece_share)}`];
        lines.push(`- 进攻：${parts.filter((x) => !x.endsWith('—')).join(' · ')}`);
      }
      if (dfn) {
        const parts = [`场均 ${num(dfn.conceded_per_game, 2)}`, `76+ ${ratePct(dfn.late_share)}`, `头球 ${ratePct(dfn.header_share)}`];
        lines.push(`- 防守：${parts.filter((x) => !x.endsWith('—')).join(' · ')}`);
      }
      lines.push('');
    }
    const sp = side.splits;
    if (sp && (sp.home || sp.away)) {
      const fmtSplit = (label, s) => (s && s.n ? `${label} ${ratePct(s.win_rate)}胜 · 进/失 ${num(s.avg_gf, 2)}/${num(s.avg_ga, 2)}（${s.n}场）` : null);
      const hm = fmtSplit('主', sp.home);
      const aw = fmtSplit('客', sp.away);
      if (hm || aw) {
        lines.push(`**主客拆分**：${[hm, aw].filter(Boolean).join(' ｜ ')}`);
        lines.push('');
      }
    }
    const top = side.match_shape?.top_scores;
    if (Array.isArray(top) && top.length) {
      lines.push(`**常见比分**：${top.slice(0, 3).map((s) => `${s.score}（${s.n}场 · ${ratePct(s.rate)}）`).join(' · ')}`);
      lines.push('');
    }
    const tags = fmtTags(side.tags);
    if (tags.length) {
      lines.push('**风格标签**：');
      for (const t of tags) lines.push(t);
      lines.push('');
    }
    const at = fmtTimeMap(side.attack_by_time);
    const dt = fmtTimeMap(side.defense_by_time);
    if (at) lines.push(`- **进球时段**：${at}`);
    if (dt) lines.push(`- **失球时段**：${dt}`);
    if (at || dt) lines.push('');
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

  // 亚盘解读（让球盘走势解读，读 _handicap_analysis.json）
  const handicap = readJson(no, '_handicap_analysis.json');
  if (handicap && typeof handicap === 'object') {
    lines.push('## 亚盘解读');
    lines.push('');
    lines.push(`- **共识**：${handicap.consensus ?? '—'}`);
    lines.push(`- **分歧**：${handicap.divergence ?? '—'}`);
    if (handicap.lean) lines.push(`- **变盘指向**：${handicap.lean}（${handicap.lean_strength ?? '—'}）`);
    if (handicap.rationality != null) {
      const r = handicap.rationality === '1' ? '合理（有据）' : handicap.rationality === '0' ? '不合理（查无解释）' : String(handicap.rationality);
      lines.push(`- **定价合理性**：${r}`);
    }
    if (handicap.trend) lines.push(`- **盘口走势**：${handicap.trend}`);
    if (Array.isArray(handicap.operation_speculations) && handicap.operation_speculations.length) {
      lines.push('');
      lines.push('**操盘模式**：');
      for (const obj of handicap.operation_speculations) {
        const entry = Object.entries(obj)[0] ?? [];
        const info = entry[1] ?? {};
        lines.push(`- **${entry[0] ?? '—'}**（利好${info.impact ?? '—'}）：${info.reason ?? ''}`);
      }
    }
    if (handicap.story) { lines.push(''); lines.push(`**解读**：${handicap.story}`); }
    lines.push('');
  }

  // 比赛剧本
  if (script) {
    lines.push('## 比赛剧本');
    lines.push('');
    lines.push(`- **市场方**：${script.favorite ?? '—'}`);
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
