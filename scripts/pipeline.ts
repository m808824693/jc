/**
 * 实操管线：拉取今日比赛 → 模型预测 → 欧赔走势 → 进球指标 → 结构化输出
 * 运行：pnpm pipeline  (tsx scripts/pipeline.ts [日期])
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMatches, getTrend } from 'football-source';
import {
  getDcModel,
  getDcBundle,
  predictDc,
  toCanonical,
  getLeagueKey,
  getLeagueKind,
  getTeamProfile,
  getClubProfile,
  getTeamTags,
  matchupTags,
  TAG_BY_KEY,
  type DcPrediction,
} from 'football-model';

function todayCn(): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai' })
    .format(new Date())
    .split('/')
    .map((p) => p.padStart(2, '0'))
    .join('-');
}

/* ---------- 由 score_matrix 推导的进球指标 ---------- */
function scoreMetrics(pred: DcPrediction) {
  const n = pred.score_matrix.length;
  // 比分差分布 P(d)
  const diff: Record<number, number> = {};
  const totalGoals: Record<number, number> = {};
  const btts = { y: 0, n: 0 };
  const cleanSheet = { home: 0, away: 0 }; // home 零封 = 客队不进; away 零封 = 主队不进
  for (let h = 0; h < n; h++) {
    for (let a = 0; a < n; a++) {
      const p = pred.score_matrix[h][a] ?? 0;
      const d = h - a;
      diff[d] = (diff[d] ?? 0) + p;
      totalGoals[h + a] = (totalGoals[h + a] ?? 0) + p;
      if (h >= 1 && a >= 1) btts.y += p;
      else btts.n += p;
      if (a === 0) cleanSheet.home += p;
      if (h === 0) cleanSheet.away += p;
    }
  }
  const over = (line: number) => {
    let s = 0;
    for (const [k, p] of Object.entries(totalGoals)) if (Number(k) >= line + 1) s += p;
    return s;
  };
  // 比分 TOP5
  const scoreTop: { score: string; p: number }[] = [];
  for (let h = 0; h < n; h++)
    for (let a = 0; a < n; a++) scoreTop.push({ score: `${h}:${a}`, p: pred.score_matrix[h][a] ?? 0 });
  scoreTop.sort((x, y) => y.p - x.p);
  // 进球数分布（0..10）
  const goalDist = Object.keys(totalGoals)
    .map(Number)
    .sort((a, b) => a - b)
    .map((k) => ({ goals: k, p: totalGoals[k] }));
  return {
    diff,
    over15: over(1.5), over25: over(2.5), over35: over(3.5), over45: over(4.5), over55: over(5.5),
    btts: btts.y,
    cleanHome: cleanSheet.home,   // 主队零封（客队不进）
    cleanAway: cleanSheet.away,   // 客队零封（主队不进）
    scoreTop: scoreTop.slice(0, 5).map((s) => ({ score: s.score, p: +(s.p * 100).toFixed(1) })),
    goalDist: goalDist.map((g) => ({ goals: g.goals, p: +(g.p * 100).toFixed(1) })),
  };
}

/* ---------- 让球概率（比分差分布推导） ---------- */
function handicapProbs(diff: Record<number, number>, goalLine: number) {
  // goalLine：主让 1 球 = -1（竞彩语义）
  const pHome = Object.entries(diff).filter(([d]) => Number(d) >= goalLine + 1).reduce((s, [, p]) => s + p, 0);
  const pDraw = diff[goalLine] ?? 0;
  const pAway = Object.entries(diff).filter(([d]) => Number(d) <= goalLine - 1).reduce((s, [, p]) => s + p, 0);
  return { pHome: +pHome.toFixed(4), pDraw: +pDraw.toFixed(4), pAway: +pAway.toFixed(4) };
}

/* ---------- 球队风格 tag：thresholds 来自 team_profiles.json 的 meta ---------- */
const TAG_THRESHOLDS: Record<string, number> = JSON.parse(
  readFileSync(join(process.cwd(), 'node_modules/football-model/data/team_profiles.json'), 'utf8'),
).meta.tag_thresholds;

/* ---------- 市场赔率 → 隐含概率（归一） ---------- */
function implied(odds: Record<string, number>): Record<string, number> {
  const inv: Record<string, number> = {};
  let sum = 0;
  for (const [k, v] of Object.entries(odds)) if (v > 0) { inv[k] = 1 / v; sum += 1 / v; }
  const out: Record<string, number> = {};
  for (const k of Object.keys(inv)) out[k] = +(inv[k] / sum * 100).toFixed(1);
  return out;
}

/* ---------- 剧本比分：模型（score_matrix） + 市场（crs/fjq/hda 反推） ---------- */
const SCRIPTS = [
  { key: 'home_clean', label: '主队零封', cls: 'text-slate-700', cond: (h: number, a: number) => h >= 1 && a === 0 },
  { key: 'away_clean', label: '客队零封', cls: 'text-slate-700', cond: (h: number, a: number) => h === 0 && a >= 1 },
  { key: 'over25', label: '大2.5球', cls: 'text-slate-700', cond: (h: number, a: number) => h + a >= 3 },
  { key: 'under25', label: '小2.5球', cls: 'text-slate-700', cond: (h: number, a: number) => h + a <= 2 },
  { key: 'home_win', label: '主胜剧本', cls: 'text-emerald-700', cond: (h: number, a: number) => h > a },
  { key: 'draw', label: '平局剧本', cls: 'text-amber-700', cond: (h: number, a: number) => h === a },
  { key: 'away_win', label: '客胜剧本', cls: 'text-sky-700', cond: (h: number, a: number) => h < a },
];

// 模型侧：先验 = 条件格子概率和；Top = 剧本成立时条件概率最高的 3 个比分
function scriptsFromMatrix(mat: number[][]) {
  const cells: { h: number; a: number; p: number }[] = [];
  for (let h = 0; h < mat.length; h++)
    for (let a = 0; a < mat.length; a++) cells.push({ h, a, p: mat[h][a] ?? 0 });
  return SCRIPTS.map((s) => {
    const hit = cells.filter((c) => s.cond(c.h, c.a));
    const prior = hit.reduce((sum, c) => sum + c.p, 0);
    const top = [...hit].sort((x, y) => y.p - x.p).slice(0, 3)
      .map((c) => ({ score: `${c.h}:${c.a}`, p: prior > 0 ? +((c.p / prior) * 100).toFixed(1) : 0 }));
    return { key: s.key, prior: +(prior * 100).toFixed(1), top };
  });
}

// 市场侧：crs（比分玩法）推零封/Top，fjq（总进球）推大小球，hda（胜平负）推主平客
// 注意：implied() 返回的已是百分比（0~100），此处不要再 ×100
function scriptsFromMarket(odds: any) {
  const ipCrs = odds.crs ? implied(odds.crs) : null;
  const ipFjq = odds.fjq ? implied(odds.fjq) : null;
  const ipHda = odds.hda ? implied(odds.hda) : null;
  const crsCells = ipCrs
    ? Object.entries(ipCrs).map(([k, v]) => {
        const m2 = k.match(/^(\d+):(\d+)$/);
        return m2 ? { h: +m2[1], a: +m2[2], p: v as number } : null;
      }).filter((x): x is { h: number; a: number; p: number } => x != null)
    : [];
  const fjqRange = (from: number, to: number) => ipFjq
    ? Object.entries(ipFjq).filter(([k]) => {
        const g = k === '7+' ? 7 : Number(k);
        return g >= from && g <= to;
      }).reduce((s, [, v]) => s + (v as number), 0)
    : null;
  return SCRIPTS.map((s) => {
    let prior: number | null = null;
    if (s.key === 'home_clean') prior = crsCells.filter((c) => c.h >= 1 && c.a === 0).reduce((s2, c) => s2 + c.p, 0);
    else if (s.key === 'away_clean') prior = crsCells.filter((c) => c.h === 0 && c.a >= 1).reduce((s2, c) => s2 + c.p, 0);
    else if (s.key === 'over25') prior = fjqRange(3, 99);
    else if (s.key === 'under25') prior = fjqRange(0, 2);
    else if (s.key === 'home_win') prior = ipHda?.主胜 ?? null;
    else if (s.key === 'draw') prior = ipHda?.平 ?? null;
    else if (s.key === 'away_win') prior = ipHda?.客胜 ?? null;
    const top = prior != null
      ? [...crsCells].filter((c) => s.cond(c.h, c.a)).sort((x, y) => y.p - x.p).slice(0, 3)
          .map((c) => ({ score: `${c.h}:${c.a}`, p: +(c.p).toFixed(1) }))
      : null;
    return { key: s.key, prior: prior != null ? +(prior).toFixed(1) : null, top };
  });
}

/* ================== main ================== */
const argv = process.argv.slice(2);
const SKIP_TREND = argv.includes('--skip-trend');
const date = argv.find((a) => !a.startsWith('--')) ?? todayCn();
console.log(`\n=== 实操管线 · 销售日 ${date} ===`);

const rawMatches = await getMatches(date);
console.log(`拉取比赛 ${rawMatches.length} 场`);

// --- 二次筛选：只保留与销售日星期匹配的番号（如周五 → 「周五*」）---
// 竞彩番号形如「周五001」，销售日通常对应当天星期；跨日场次（如周五销售日里的
// 周四001~005，多为凌晨完赛）不是当日目标比赛，剔除。
const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const targetWeekday = WEEKDAY_CN[new Date(date + 'T12:00:00').getDay()];
const matches = rawMatches.filter((m) => m.match_no.startsWith(targetWeekday));
const dropped = rawMatches.filter((m) => !m.match_no.startsWith(targetWeekday));
if (dropped.length) {
  console.log(`按番号二次筛选：保留「${targetWeekday}*」场次，剔除跨日场次 ${dropped.length} 场：`);
  for (const d of dropped) {
    console.log(`  ✗ ${d.match_no} ${d.league} ${d.home} vs ${d.away}（${d.finished ? '已完赛' : d.kickoff_cn}）`);
  }
}
console.log(`目标比赛 ${matches.length} 场（番号 ${targetWeekday}*）\n`);
if (matches.length === 0) {
  console.error(`!! 销售日 ${date} 无「${targetWeekday}*」场次，终止流程`);
  process.exit(1);
}

const dcModels = { club: getDcModel('club'), uefa: getDcModel('uefa'), national: getDcModel('national') } as const;

const report: any[] = [];
for (const m of matches) {
  const row: any = {
    match_no: m.match_no, league: m.league, home: m.home, away: m.away,
    kickoff_cn: m.kickoff_cn, finished: m.finished,
    score: m.score, half: m.half_score,
    odds_hda: m.odds.hda ?? null,
    odds_hhad: m.odds.hhad ?? null,
    odds_fjq: m.odds.fjq ?? null,
    crs_odds: m.odds.crs ?? null,
  };

  // --- 模型预测 ---
  const leagueKey = getLeagueKey(m.league);
  const kind = getLeagueKind(m.league); // 期望中文名
  let bundle = null;
  let modelKind: string | null = null;
  if (leagueKey && kind && kind in dcModels) {
    bundle = getDcBundle(dcModels[kind as keyof typeof dcModels], leagueKey);
    modelKind = kind;
  }
  const hC = toCanonical(m.home);
  const aC = toCanonical(m.away);
  // uefa 兜底：欧战类（欧罗巴等）leagueKey 常为 null，用 uefa 单合并 bundle 尝试
  if (!bundle && hC && aC) {
    const uefaBundle = getDcBundle(dcModels.uefa, 'uefa');
    if (uefaBundle) {
      bundle = uefaBundle;
      modelKind = 'uefa';
    }
  }
  row.home_c = hC;
  row.away_c = aC;

  // 球队画像 / 联赛画像（真实数据，供详情页展示）
  const tp = (name: string | null) => {
    if (!name) return null;
    const p = getTeamProfile(name);
    if (!p) return null;
    const tags = getTeamTags(p, { thresholds: TAG_THRESHOLDS });
    return {
      formation: p.formation,
      gpg: +p.attack.gpg.toFixed(2),
      gcg: +p.defense.gcg.toFixed(2),
      back5_pct: +(+p.back5_pct).toFixed(1),   // 源数据已是百分比（0~100），勿再 ×100
      cs_pct: +(+p.cs_pct).toFixed(1),
      n: p.n,
      attack_by_time: { ...(p.attack.by_time ?? {}) },
      defense_by_time: { ...(p.defense.by_time ?? {}) },
      tags: tags.map((k) => {
        const t = TAG_BY_KEY[k];
        return {
          key: k,
          label: t?.label ?? k,
          color: t?.color ?? '#94a3b8',
          polarity: t?.polarity ?? 'neutral',
          description: t?.description ?? '',
        };
      }),
    };
  };
  row.team_profile = { home: tp(hC), away: tp(aC) };
  // 对阵克制分析（主队 tag 克制客队 tag 的边）
  const homeTagKeys = row.team_profile?.home?.tags?.map((t: any) => t.key) ?? [];
  const awayTagKeys = row.team_profile?.away?.tags?.map((t: any) => t.key) ?? [];
  row.matchup = homeTagKeys.length && awayTagKeys.length
    ? matchupTags(homeTagKeys, awayTagKeys).map((e) => ({ tag: e.tag, label: e.label, counteredLabel: e.counteredLabel }))
    : [];
  const club = leagueKey ? getClubProfile(leagueKey) : null;
  row.club_profile = club
    ? {
        // 以下 corr_* 是模型校准偏差（calibration correction，多为 0/±0.0x），不是联赛基准统计，勿当均值使用
        corr_avg_goals: +club.calibration.avg_goals.toFixed(3),
        corr_btts: +club.calibration.btts.toFixed(3),
        corr_over25: +club.calibration.over25.toFixed(3),
        // 主客进球缩放：模型在该联赛的主/客进球校正系数（>1 模型低估、<1 高估），联赛进攻风格参考
        goal_scale: club.calibration.goal_scale
          ? { home: +club.calibration.goal_scale.home.toFixed(3), away: +club.calibration.goal_scale.away.toFixed(3) }
          : null,
        rank_upset_rate: club.upset.rank_upset_rate == null ? null : +(club.upset.rank_upset_rate * 100).toFixed(1),
        cold_premium: club.upset.cold_premium == null ? null : +club.upset.cold_premium.toFixed(3),
        late_goal_rate: club.chaos.late_goal_rate == null ? null : +(club.chaos.late_goal_rate * 100).toFixed(1),
        comeback_rate: club.chaos.comeback_rate == null ? null : +(club.chaos.comeback_rate * 100).toFixed(1),
        avg_1x2_entropy: +club.chaos.avg_1x2_entropy.toFixed(2),
        n: club.n,
      }
    : null;
  if (bundle && hC && aC) {
    const pred = predictDc(bundle, hC, aC);
    if (pred) {
      const met = scoreMetrics(pred);
      row.model = {
        model_kind: modelKind,
        p_home: +(pred.p_home * 100).toFixed(1), p_draw: +(pred.p_draw * 100).toFixed(1), p_away: +(pred.p_away * 100).toFixed(1),
        lambda_home: +pred.lambda_home.toFixed(2), lambda_away: +pred.lambda_away.toFixed(2),
        pred_matrix: pred.score_matrix,
        metrics: met,
        handicap: m.odds.hhad ? handicapProbs(met.diff, m.odds.hhad.goal_line ?? 0) : null,
      };
    } else {
      row.model = { error: 'predictDc 返回 null（球队不在启用名单）', homeC: hC, awayC: aC };
    }
  } else {
    row.model = { error: '无法解析（leagueKey/bundle/队名）', leagueKey, kind, homeC: hC, awayC: aC };
  }

  // --- 市场反推 ---
  row.implied = { hda: m.odds.hda ? implied(m.odds.hda) : null };

  // --- 剧本比分（模型 + 市场）---
  const scriptsModel = row.model && !row.model.error && row.model.pred_matrix
    ? scriptsFromMatrix(row.model.pred_matrix)
    : null;
  const scriptsMarket = scriptsFromMarket(m.odds);
  row.scripts = SCRIPTS.map((s, i) => ({
    key: s.key, label: s.label, cls: s.cls,
    model: scriptsModel?.[i] ?? null,
    market: scriptsMarket[i],
  }));

  // --- 欧赔走势 ---
  if (SKIP_TREND) {
    row.trend = { skipped: true };
  } else {
    try {
      const trend = await getTrend(date, m.match_no, { timeoutMs: 15000 });
      row.trend = {
        companies: trend.companies.map((c) => ({
          name: c.name, major: c.major,
          init: c.init, latest: c.latest, keilly: c.keilly.slice(0, 3),
          points: c.points.map((p) => ({ time: p.time, h: p.h, d: p.d, a: p.a })),
        })),
        latest_update: trend.latest_update,
        // 实际调用赔率接口的时刻（北京时间）
        fetched_at: new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai', hour12: false,
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).format(new Date()).replace(/\//g, '-'),
      };
      // 按场次落盘：data/<date>/<match_no>_trend.json（与情报 intel.json 同目录结构）
      mkdirSync(join('data', date), { recursive: true });
      writeFileSync(join('data', date, `${m.match_no}_trend.json`), JSON.stringify(row.trend, null, 2));
    } catch (e: any) {
      row.trend = { error: e?.message ?? String(e) };
    }
  }

  // --- 摘要打印 ---
  const md = row.model;
  const p = md && !md.error
    ? `模型 主${md.p_home}% 平${md.p_draw}% 客${md.p_away}% | λ ${md.lambda_home}:${md.lambda_away} | 大2.5 ${md.metrics.over25 * 100}%`
    : `模型 ${md?.error ?? '无'}`;
  const t = row.trend?.error ? `走势 ✗` : `走势 ${row.trend?.companies?.length ?? 0}家`;
  console.log(`${m.match_no} ${m.league} ${m.home} vs ${m.away} | ${m.finished ? `已赛 ${m.score?.home}:${m.score?.away}` : m.kickoff_cn} | ${p} | ${t}`);
  report.push(row);
}

// 输出统计
const ok = report.filter((r) => r.model && !r.model.error).length;
console.log(`\n模型可预测 ${ok}/${report.length} 场`);
const trendOk = report.filter((r) => r.trend && !r.trend.error).length;
console.log(`走势拉取成功 ${trendOk}/${report.length} 场`);

mkdirSync('.data', { recursive: true });
const outFile = join('.data', `pipeline-${date}.json`);
writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\n完整数据已写入 ${outFile}`);
