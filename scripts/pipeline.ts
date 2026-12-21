/**
 * 实操管线：拉取今日比赛 → 联赛/球队画像（展示）→ 欧赔走势 → 市场剧本比分
 * 运行：pnpm pipeline  (tsx scripts/pipeline.ts [日期])
 *
 * 依赖本仓模块：
 *   modules/source   — 网易列表 + titan 走势
 *   modules/profiles — 实证画像查表（汇总进 md）
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getMatches, getTrend, getHandicap, normalizeHandicap, resolveTitanId, titanCompanyName } from '../modules/source/index.js';
import {
  getLeagueProfile,
  getTeamProfile,
  getTeamTags,
  resolveLeagueKey,
  resolveTeamKey,
} from '../modules/profiles/index.js';
import { oddsSignals, evoOf, over1Count, buildHandicapFlow, asianSignals } from '../modules/signals/index.js';
import { scriptPrediction } from '../modules/signals/odds/script.js';
import { findFlow } from '../modules/source/odds-flow.js';
import { lineToText } from '../modules/source/handicap-detail.js';
import { displayNameOf, ZGW_COMPANY_FULL, ZGW_TO_TITAN_CID } from '../modules/source/zgzcw.js';

function todayCn(): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai' })
    .format(new Date())
    .split('/')
    .map((p) => p.padStart(2, '0'))
    .join('-');
}

/** 旧数据回退：normalizeHandicap 的 by_line（按初盘档分桶，桶内 first/now）→ 流水 items */
function flowOfNormalized(hc: any): any[] {
  const items: any[] = [];
  const bl = hc?.by_line ?? {};
  for (const bucket of Object.values(bl) as any[]) {
    for (const it of bucket) {
      items.push({
        company: it.company,
        first: { line: it.first?.line ?? 0, home: it.first?.home ?? null, away: it.first?.away ?? null },
        now: { line: it.now?.line ?? 0, home: it.now?.home ?? null, away: it.now?.away ?? null },
        steps: 2,
        stopped: it.stopped,
      });
    }
  }
  return items;
}

/* ---------- 市场赔率 → 隐含概率（归一） ---------- */
function implied(odds: Record<string, number>): Record<string, number> {
  const inv: Record<string, number> = {};
  let sum = 0;
  for (const [k, v] of Object.entries(odds)) if (v > 0) { inv[k] = 1 / v; sum += 1 / v; }
  const out: Record<string, number> = {};
  for (const k of Object.keys(inv)) out[k] = +(inv[k] / sum * 100).toFixed(1);
  return out;
}

/* ---------- 剧本比分：市场（crs/fjq/hda 反推） ---------- */
const SCRIPTS = [
  { key: 'home_clean', label: '主队零封', cls: 'text-slate-700', cond: (h: number, a: number) => h >= 1 && a === 0 },
  { key: 'away_clean', label: '客队零封', cls: 'text-slate-700', cond: (h: number, a: number) => h === 0 && a >= 1 },
  { key: 'under25', label: '小2.5球', cls: 'text-slate-700', cond: (h: number, a: number) => h + a <= 2 },
  { key: 'over25', label: '大2.5球', cls: 'text-slate-700', cond: (h: number, a: number) => h + a >= 3 },
  { key: 'over35', label: '大3.5球', cls: 'text-slate-700', cond: (h: number, a: number) => h + a >= 4 },
  { key: 'over45', label: '大4.5球', cls: 'text-slate-700', cond: (h: number, a: number) => h + a >= 5 },
  { key: 'home_win', label: '主胜剧本', cls: 'text-emerald-700', cond: (h: number, a: number) => h > a },
  { key: 'draw', label: '平局剧本', cls: 'text-amber-700', cond: (h: number, a: number) => h === a },
  { key: 'away_win', label: '客胜剧本', cls: 'text-sky-700', cond: (h: number, a: number) => h < a },
];

// 市场侧：crs（比分玩法）推零封/Top，fjq（总进球）推大小球，hda（胜平负）推主平客
// 注意：implied() 返回的已是百分比（0~100），此处不要再 ×100
function crsCellsOf(odds: any): { h: number; a: number; p: number }[] {
  const ipCrs = odds.crs ? implied(odds.crs) : null;
  if (!ipCrs) return [];
  return Object.entries(ipCrs)
    .map(([k, v]) => {
      const m2 = k.match(/^(\d+):(\d+)$/);
      return m2 ? { h: +m2[1], a: +m2[2], p: v as number } : null;
    })
    .filter((x): x is { h: number; a: number; p: number } => x != null);
}

/** 市场 TOP5：比分（crs 反推）+ 总进球数（fjq 反推），均按去水隐含概率排序 */
function marketTop5(odds: any): { scores: { score: string; p: number }[]; goals: { goals: string; p: number }[] } {
  const crsCells = crsCellsOf(odds);
  const scores = [...crsCells].sort((x, y) => y.p - x.p).slice(0, 5)
    .map((c) => ({ score: `${c.h}:${c.a}`, p: +(c.p).toFixed(1) }));
  const ipFjq = odds.fjq ? implied(odds.fjq) : null;
  const goals = ipFjq
    ? Object.entries(ipFjq).map(([k, v]) => ({ goals: k, p: +(v as number).toFixed(1) }))
        .sort((a, b) => b.p - a.p).slice(0, 5)
    : [];
  return { scores, goals };
}

function scriptsFromMarket(odds: any) {
  const ipFjq = odds.fjq ? implied(odds.fjq) : null;
  const ipHda = odds.hda ? implied(odds.hda) : null;
  const crsCells = crsCellsOf(odds);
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
    else if (s.key === 'over35') prior = fjqRange(4, 99);
    else if (s.key === 'over45') prior = fjqRange(5, 99);
    else if (s.key === 'under25') prior = fjqRange(0, 2);
    else if (s.key === 'home_win') prior = ipHda?.主胜 ?? null;
    else if (s.key === 'draw') prior = ipHda?.平 ?? null;
    else if (s.key === 'away_win') prior = ipHda?.客胜 ?? null;
    const top = prior != null
      ? [...crsCells].filter((c) => s.cond(c.h, c.a)).sort((x, y) => y.p - x.p).slice(0, 5)
          .map((c) => ({ score: `${c.h}:${c.a}`, p: +(c.p).toFixed(1) }))
      : null;
    return { key: s.key, prior: prior != null ? +(prior).toFixed(1) : null, top };
  });
}


/* ---------- 实时赔率变化（zgzcw 5 分钟流水）：展平成模板可直接渲染的字符串 ---------- */
const f2 = (v: number | null | undefined) => (v === null || v === undefined ? '—' : String(Math.round(v * 100) / 100));
function fmtEu(q: { h: number | null; d: number | null; a: number | null } | null): string {
  return q ? `${f2(q.h)} / ${f2(q.d)} / ${f2(q.a)}` : '—';
}
function fmtAh(q: { line: number | null; home: number | null; away: number | null } | null): string {
  if (!q || q.line === null) return '—';
  return `${lineToText(q.line)} ${f2(q.home)}/${f2(q.away)}`;
}
function fmtOu(q: { line: number | null; big: number | null; small: number | null } | null): string {
  if (!q || q.line === null) return '—';
  return `${f2(q.line)} 球 ${f2(q.big)}/${f2(q.small)}`;
}
const hhmm = (iso: string): string => String(iso || '').slice(11, 16);

/** 构造 row.zgw：采样时间 + 覆盖家数 + 重点公司最新报价 + 最近几次变化 */
function buildZgwView(flow: any): any {
  const entries = Object.entries(flow.companies ?? {}) as [string, any][];
  if (!entries.length) return null;
  const rows = entries.map(([cid, c]) => {
    const pts = c.points ?? [];
    const last = pts[pts.length - 1] ?? null;
    return {
      // 展示名：完整公司名只露前 4 字，其余用星号（如 Interwetten → Inte*******）
      name: displayNameOf(Number(cid), c.name ?? ''),
      full: ZGW_COMPANY_FULL[Number(cid)] ?? c.name ?? `c${cid}`,
      isKey: ZGW_TO_TITAN_CID[Number(cid)] !== undefined,
      changes: Math.max(0, pts.length - 1),
      n: pts.length,
      ah: fmtAh(last?.ah ?? null),
      eu: fmtEu(last?.eu ?? null),
      ou: fmtOu(last?.ou ?? null),
      firstAh: fmtAh(c.first?.ah ?? null),
      recent: pts.slice(-3).reverse().map((p: any) => `${hhmm(p.t)} 亚 ${fmtAh(p.ah)} ｜ 欧 ${fmtEu(p.eu)}`),
    };
  });
  rows.sort((a, b) => (Number(b.isKey) - Number(a.isKey)) || (b.changes - a.changes) || (b.n - a.n));
  const maxChanges = rows.reduce((m, r) => Math.max(m, r.changes), 0);
  const maxPoints = rows.reduce((m, r) => Math.max(m, r.n), 0);
  const stamp = String(flow.updatedAt ?? '').replace('T', ' ').slice(0, 16);
  return {
    updatedAt: stamp,
    updatedDate: stamp.slice(0, 10),
    updatedTime: stamp.slice(11, 16),
    kickoff: flow.kickoff ?? '',
    sampled: rows.length,
    maxChanges,
    maxPoints,
    keyRows: rows.filter((r) => r.isKey).slice(0, 6),
    otherRows: rows.filter((r) => !r.isKey),
  };
}

/* ---------- 欧赔信号：档位&方向（算法在 modules/signals，此处仅展平供模板） ---------- */
function computeSignals(trend: any) {
  const sig = oddsSignals(trend as any);
  const cons = sig.consensus;
  const tr = sig.trend;
  const sc = sig.score;
  const cb = sig.combo;
  const disp = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(2);
  return {
    cons: cons.dir,
    cons_prob: +cons.prob.toFixed(1),
    implied: { h: +cons.implied.h.toFixed(1), d: +cons.implied.d.toFixed(1), a: +cons.implied.a.toFixed(1) },
    spread: +cons.spread.toFixed(1),
    agree_rate: Math.round(cons.agree_rate * 100),
    kelly_std_max: +cons.kelly_std_max.toFixed(3),
    kelly_std_cons: +cons.kelly_std.toFixed(3),
    trend: {
      dir: tr.dir,
      delta_p: tr.delta_p,
      delta_p_disp: disp(tr.delta_p),
      same_rate: Math.round(tr.same_rate * 100),
      strength: tr.strength,
      fuzzy: tr.fuzzy,
      mov: {
        h: tr.mov.主胜, d: tr.mov.平, a: tr.mov.客胜,
        h_disp: disp(tr.mov.主胜), d_disp: disp(tr.mov.平), a_disp: disp(tr.mov.客胜),
      },
    },
    score: sc.score,
    tier: sc.tier,
    evo: evoOf(trend as any),
    over1_n: over1Count(trend as any, sc.cons),
    breakdown: sc.breakdown,
    combo: { dir: cb.dir, prob: cb.prob, combos: cb.combos },
    tierText:
      sc.tier === '稳' ? '市场明确看好且信号一致，共识方向可信任（历史命中 73%）'
      : sc.tier === '爆冷' ? '市场有倾向但信号打架（走势背离/被抬价/临场分化），共识方向不可信，建议放弃'
      : '共识概率不足 45%，市场本身没方向，不下重注；参考组合判定',
  };
}

/* ================== 玩法决策树（v2 方案B：强规则→中规则→档位；稳单选 评分≥70或Q4 不推） ================== */
function playTreeOf(row: any, m: any): any {
  const sig = row.signals;
  const a = row.asian;
  const glc = row.odds_hhad?.goal_line ?? null;
  if (!sig || sig.error || !sig.tier) return null;
  // ① 强规则：非Q4 + 竞彩让球深于亚盘【初盘线 fMain】+ 方向一致 → 让球玩法买受让方（历史 96%，初盘线版本 95.5%/22场）
  // 用初盘线而非临盘线：临盘降盘/换边是庄家掩饰（初盘线结算整体 +6.3pp，降盘 +9.1pp，换边 +30.8pp）
  if (a?.ok && a.glBuy && a.dom !== 'Q4' && (a.dom === 'Q2' || a.dom === 'Q3' || a.dom == null)) {
    if (glc != null && a.fMain != null && Math.abs(glc) > Math.abs(a.fMain) && (glc < 0) === (a.fMain > 0)) {
      return { mode: '强规则', rec: `买【${a.glBuy}】`, base: '竞彩深盘96%', level: '强', skip: false, skipReason: null };
    }
  }
  // ② 中规则：看衰(Q2/Q3/换边) + |初盘|≤0.5 → 受让方胜或平（历史 83%）
  if (a?.ok && (a.dom === 'Q2' || a.dom === 'Q3' || a.dom == null) && a.fMain != null && Math.abs(a.fMain) <= 0.5) {
    const side = a.settleSide === '主' ? '客' : '主';
    return { mode: '中规则', rec: `受让方${side}胜或平`, base: '看衰浅盘83%', level: '中', skip: false, skipReason: null };
  }
  // ③ 档位基础
  if (sig.tier === '稳') {
    // 稳单选：共识方向推测；方案B：评分≥70 或 Q4 场 → 不推（高评分强队/强撑矛盾区失血重）
    const skip = (sig.score ?? 0) >= 70 || a?.dom === 'Q4';
    return { mode: '稳单选', rec: sig.cons, base: `稳档共识${sig.cons_prob ?? '?'}%`, level: '中', skip, skipReason: skip ? ((sig.score ?? 0) >= 70 ? '评分≥70' : 'Q4场') : null };
  }
  if (sig.tier === '可疑') {
    // 胶着档优先让球玩法（历史 84.2% > 组合判定 73.7%）；无让球信号才用组合判定
    if (a?.ok && a.glBuy) return { mode: '胶着让球', rec: `买【${a.glBuy}】`, base: '让球玩法84%', level: '中', skip: false, skipReason: null };
    return { mode: '胶着组合', rec: sig.combo?.dir ?? '—', base: '组合判定74%', level: '中', skip: false, skipReason: null };
  }
  if (sig.tier === '爆冷') {
    if (a?.ok && a.glBuy) return { mode: '爆冷让球', rec: `买【${a.glBuy}】`, base: '让球兜底86%', level: '低', skip: false, skipReason: null };
    return { mode: '放弃', rec: '不推', base: '爆冷无让球信号', level: '低', skip: true, skipReason: '无信号' };
  }
  return null;
}

/* ================== main ================== */
const argv = process.argv.slice(2);
const SKIP_TREND = argv.includes('--skip-trend');
const date = argv.find((a) => !a.startsWith('--')) ?? todayCn();
console.log(`\n=== 实操管线 · 销售日 ${date} ===`);

const rawMatches = await getMatches(date);
console.log(`拉取比赛 ${rawMatches.length} 场`);

// --- 二次筛选：只保留与销售日星期匹配的番号（如周五 → 「周五*」）---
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

// --- 本次运行时刻（北京时间，到分）——作为新算场次的「信号计算时间」；已完赛复用场保留历史时间 ---
const runAt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hour12: false,
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(new Date()).replace(/\//g, '-');

// --- 幂等：读历史分析；已完赛且已分析过的场次跳过重拉走势/亚盘/重算信号（赛果仍用最新列表值）---
const existing = new Map<string, any>();
const existingFile = join('.data', `pipeline-${date}.json`);
if (existsSync(existingFile)) {
  for (const r of JSON.parse(readFileSync(existingFile, 'utf8')) as any[]) {
    existing.set(r.match_no, r);
  }
  console.log(`已读取历史分析 ${existing.size} 场（幂等复用基础）`);
}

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

  // 画像：identity 有映射才挂球队；联赛用中文名 resolve
  // v2：主键 = duckdb 实际名称（联赛可读名 / 球队名）
  const leagueKey = resolveLeagueKey(m.league);
  row.league_name = leagueKey;
  row.competition_id = leagueKey; // 兼容旧字段名（值=可读名）
  const leagueProf = leagueKey ? (getLeagueProfile(leagueKey) as any) : null;

  const toTeamSide = (name: string) => {
    const key = resolveTeamKey(name);
    if (!key) return null;
    const p = getTeamProfile(key) as any;
    if (!p?.results) return null;
    const r = p.results;
    const tac = p.tactics || {};
    const formRate = tac.formation_rate || {};
    let formation = '—';
    let best = -1;
    for (const [f, rate] of Object.entries(formRate)) {
      if (typeof rate === 'number' && rate > best) {
        best = rate;
        formation = f;
      }
    }
    // tags：基于 v2 画像推导（联赛基线来自联赛画像）
    const lr = leagueProf?.results;
    const leagueBase = lr ? { gpg: lr.avg_home_goals ?? null, gcg: lr.avg_away_goals ?? null } : undefined;
    const tags = getTeamTags(p, leagueBase);
    const bucketPct = (by: Record<string, { share?: number }> | undefined) => {
      if (!by) return {};
      const o: Record<string, number> = {};
      for (const [k, v] of Object.entries(by)) {
        if (v?.share != null) o[k] = +(v.share * 100).toFixed(1);
      }
      return o;
    };
    const att = p.attack || {};
    const dfn = p.defense || {};
    const ms = p.match_shape || {};
    const sp = p.splits || {};
    const homeSplit = sp.home || {};
    const awaySplit = sp.away || {};
    const pct100 = (v: number | null | undefined) => (v == null ? null : +(v * 100).toFixed(1));
    return {
      team_name: key, // 主键 = duckdb 实际名称
      club_id: key,   // 兼容旧字段名
      name,
      formation,
      gpg: r.avg_gf,
      gcg: r.avg_ga,
      cs_pct: pct100(r.clean_sheet_rate), // 0~100
      back5_pct: tac.back3_or_5_rate ?? null,
      n: p.meta?.n_games ?? r.n,
      attack_by_time: bucketPct(att.by_bucket),
      defense_by_time: bucketPct(dfn.by_bucket),
      tags, // v2 画像推导（tags.ts）
      // ── v2 新增详情 ──
      win_rate: pct100(r.win_rate),
      draw_rate: pct100(r.draw_rate),
      loss_rate: pct100(r.loss_rate),
      ppg: r.ppg,
      fts_rate: pct100(r.failed_to_score_rate),
      btts_rate: pct100(r.btts_rate),
      over25: ms.over_rate?.over25 != null ? +(ms.over_rate.over25 * 100).toFixed(1) : null,
      over35: ms.over_rate?.over35 != null ? +(ms.over_rate.over35 * 100).toFixed(1) : null,
      over45: ms.over_rate?.over45 != null ? +(ms.over_rate.over45 * 100).toFixed(1) : null,
      attack: {
        goals_per_game: att.goals_per_game ?? null,
        first_half_share: pct100(att.first_half_share),
        late_share: pct100(att.late_share),
        header_share: pct100(att.header_share),
        penalty_share: pct100(att.penalty_share),
        set_piece_share: pct100(att.set_piece_share),
        top1_share: pct100(att.goals_top1_share),
        top_scorers: (att.top_scorers ?? []).slice(0, 3).map((s: any) => ({
          name: s?.name ?? '—', goals: s?.goals ?? 0, share: pct100(s?.share),
        })),
      },
      defense: {
        conceded_per_game: dfn.conceded_per_game ?? null,
        late_share: pct100(dfn.late_share),
        header_share: pct100(dfn.header_share),
        penalty_share: pct100(dfn.penalty_share),
      },
      match_shape: {
        avg_total_goals: ms.avg_total_goals ?? null,
        over25: ms.over_rate?.over25 != null ? +(ms.over_rate.over25 * 100).toFixed(1) : null,
        over35: ms.over_rate?.over35 != null ? +(ms.over_rate.over35 * 100).toFixed(1) : null,
        one_goal_rate: pct100(ms.one_goal_games_rate),
        blowout_win_rate: pct100(ms.blowout_win_rate),
        top_scores: (ms.top_scores ?? []).slice(0, 3).map((s: any) => ({
          score: s?.score ?? '—', n: s?.n ?? 0, rate: pct100(s?.rate),
        })),
      },
      splits: {
        home: {
          n: homeSplit.n ?? null, ppg: homeSplit.ppg ?? null,
          win_rate: homeSplit.win_rate != null ? pct100(homeSplit.win_rate)
            : (homeSplit.n ? +((homeSplit.wins ?? 0) / homeSplit.n * 100).toFixed(1) : null),
          avg_gf: homeSplit.avg_gf ?? null, avg_ga: homeSplit.avg_ga ?? null,
        },
        away: {
          n: awaySplit.n ?? null, ppg: awaySplit.ppg ?? null,
          win_rate: awaySplit.win_rate != null ? pct100(awaySplit.win_rate)
            : (awaySplit.n ? +((awaySplit.wins ?? 0) / awaySplit.n * 100).toFixed(1) : null),
          avg_gf: awaySplit.avg_gf ?? null, avg_ga: awaySplit.avg_ga ?? null,
        },
      },
    };
  };
  row.home_c = resolveTeamKey(m.home);
  row.away_c = resolveTeamKey(m.away);
  row.team_profile = { home: toTeamSide(m.home), away: toTeamSide(m.away) };
  row.matchup = [];

  const lr = leagueProf?.results;
  const lt = leagueProf?.totals;
  const lc = leagueProf?.competitiveness;
  const ltiming = leagueProf?.timing;
  const ld = leagueProf?.discipline;
  const lv = leagueProf?.venue;
  const ltac = leagueProf?.tactics;
  const ls = leagueProf?.scorelines;
  row.club_profile = leagueProf && lr
    ? {
        league_name: leagueKey,
        competition_id: leagueKey, // 兼容旧字段名
        n: leagueProf.meta?.n_games ?? null,
        // 胜负结构
        home_win: lr.home_win ?? null,
        draw: lr.draw ?? null,
        away_win: lr.away_win ?? null,
        home_points_per_game: lr.home_points_per_game ?? null,
        // 进球
        avg_home_goals: lr.avg_home_goals ?? null,
        avg_away_goals: lr.avg_away_goals ?? null,
        avg_total_goals: lr.avg_total_goals ?? null,
        clean_sheet_home: lr.clean_sheet_home ?? null,
        clean_sheet_away: lr.clean_sheet_away ?? null,
        btts: lr.btts ?? null,
        // 大小球
        over05: lt?.over05 ?? null,
        over15: lt?.over15 ?? null,
        over25: lt?.over25 ?? null,
        over35: lt?.over35 ?? null,
        over45: lt?.over45 ?? null,
        exact_total_share: lt?.exact_total_share ?? null,
        // 比分形态
        top_scores: (ls?.top ?? []).slice(0, 6).map((s: any) => ({
          score: s?.score ?? '—', share: s?.share != null ? +(s.share * 100).toFixed(1) : null,
        })),
        mode_score: ls?.mode_score ?? null,
        one_goal_games: ls?.one_goal_games ?? null,
        blowout_ge3: ls?.blowout_ge3 ?? null,
        entropy: ls?.entropy ?? null,
        // 进球时段
        goal_share_by_bucket: ltiming?.goal_share_by_bucket ?? null,
        late_goal_share: ltiming?.late_goal_share ?? ltiming?.goal_share_by_bucket?.['76-90+'] ?? null,
        late_goal_match_rate: ltiming?.late_goal_match_rate ?? null,
        first_half_goal_share: ltiming?.first_half_goal_share ?? null,
        // 纪律
        yellow_per_game: ld?.yellow_per_game ?? null,
        red_per_game: ld?.red_per_game ?? null,
        // 上座
        avg_attendance: lv?.avg_attendance ?? null,
        // 阵型
        top_formations: (ltac?.top_formations ?? []).slice(0, 3).map((f: any) => ({
          formation: f?.formation ?? '—', share: f?.share != null ? +(f.share * 100).toFixed(1) : null,
        })),
        back3_or_5_share: ltac?.back3_or_5_share ?? null,
        // 竞争力
        upset_rate: lc?.upset_rate ?? null,
        rank_upset_rate: lc?.upset_rate != null ? +(lc.upset_rate * 100).toFixed(1) : null,
        avg_position_gap: lc?.avg_position_gap ?? null,
        // 兼容旧字段
        late_goal_rate: (() => {
          const x = ltiming?.late_goal_share ?? ltiming?.goal_share_by_bucket?.['76-90+'];
          return x != null ? +(x * 100).toFixed(1) : null;
        })(),
        cold_premium: null,
        comeback_rate: null,
        avg_1x2_entropy: lr.avg_total_goals != null ? +Number(lr.avg_total_goals).toFixed(2) : null,
      }
    : null;

  // --- 市场反推 ---
  row.implied = { hda: m.odds.hda ? implied(m.odds.hda) : null };
  row.market_top = marketTop5(m.odds);

  // --- 剧本比分（仅市场）---
  const scriptsMarket = scriptsFromMarket(m.odds);
  row.scripts = SCRIPTS.map((s, i) => ({
    key: s.key, label: s.label, cls: s.cls,
    market: scriptsMarket[i],
  }));

  // --- 幂等跳过：已完赛 && 已有分析 → 复用历史（不重拉走势/亚盘/信号）---
  const prev = existing.get(m.match_no);
  const reuse = m.finished && !!prev && !!prev.signals && !prev.signals.error;
  // 有 quads（四象限图数据）才算完整；版本 v3（expText 箭头格式）；M1/M2 档还需有 glBuy（让球方向），否则重算
  const asianOk = !!prev?.asian?.ok && prev?.asian?.v === 3 && !!prev?.asian?.quads &&
    (prev?.asian?.glBuy != null || !['M1', 'M2'].includes(prev?.asian?.dom));
  if (reuse) {
    row.trend = prev.trend;
    // 历史快照里的公司名可能还是源站遮罩名（36*/澳*/威*），复用时就地补回真实全名
    if (row.trend?.companies?.length) {
      row.trend.companies = row.trend.companies.map((c: any) => ({
        ...c, name: titanCompanyName(c.id, c.name_en, c.name),
      }));
    }
    row.signals = prev.signals;
    row.reused = true;
    // 亚盘：复用场且有正常 asian（流水口径）→ 整体复用；否则下方重拉原始数据（by_line 分桶口径不可用于 asian 判定）
    if (asianOk) {
      row.handicap = prev.handicap;
      row.ou = prev.ou;
      row.asian = prev.asian;
    }
  } else {
  // --- 欧赔走势 ---
  if (SKIP_TREND) {
    row.trend = { skipped: true };
  } else {
    try {
      const trend = await getTrend(date, m.match_no, { timeoutMs: 15000 });
      row.trend = {
        source: 'titan',
        source_id: trend.source_id ?? '',
        match_no: m.match_no,
        match: { league: m.league, home: m.home, away: m.away, kickoff_cn: m.kickoff_cn },
        companies: trend.companies.map((c) => ({
          id: c.id, name: titanCompanyName(c.id, c.name_en, c.name), name_en: c.name_en, major: !!c.major,
          init: c.init, latest: c.latest, keilly: c.keilly.slice(0, 3),
          update: c.update ?? '', points: c.points.map((p) => ({ time: p.time, h: p.h, d: p.d, a: p.a })),
        })),
        kept_n: trend.companies.length,
        passed_n: 0,
        latest_update: trend.latest_update,
        fetched_at: new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai', hour12: false,
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).format(new Date()).replace(/\//g, '-'),
      };
      mkdirSync(join('data', date), { recursive: true });
      writeFileSync(join('data', date, `${m.match_no}_trend.json`), JSON.stringify(row.trend, null, 2));
    } catch (e: any) {
      row.trend = { error: e?.message ?? String(e) };
    }
  }
  }

  // --- 亚盘让球 + 大小球（oddskind 0/1，归一化后落盘）+ 亚盘信号（流水建模）---
  // 复用场且 asian 正常 → 上面已复用；否则（新场/复用但缺 asian）此处重拉原始数据 → 流水口径判定
  if (!row.asian?.ok) {
    try {
      const { tid } = await resolveTitanId(date, m.match_no);
      const [hc, ou] = await Promise.all([
        getHandicap(tid, { timeoutMs: 15000, oddskind: 0 }),
        getHandicap(tid, { timeoutMs: 15000, oddskind: 1 }),
      ]);
      const meta = { match_no: m.match_no, home: m.home, away: m.away, league: m.league };
      row.handicap = normalizeHandicap(hc, meta);
      row.ou = normalizeHandicap(ou, meta);
      // 亚盘信号：流水建模 → 主流判定 → 竞彩让球买卖（纯脚本）
      const flow = buildHandicapFlow(hc);
      row.asian = asianSignals(flow, {
        home: m.home, away: m.away,
        goalLine: m.odds.hhad?.goal_line ?? null,
        score: m.score ?? null,
      });
      mkdirSync(join('data', date), { recursive: true });
      writeFileSync(join('data', date, `${m.match_no}_handicap.json`), JSON.stringify(row.handicap, null, 2));
      writeFileSync(join('data', date, `${m.match_no}_ou.json`), JSON.stringify(row.ou, null, 2));
    } catch (e: any) {
      row.handicap = { error: e?.message ?? String(e) };
      row.ou = { error: e?.message ?? String(e) };
      row.asian = { ok: false, error: e?.message ?? String(e) };
    }
  }

  // --- 欧赔信号：脚本化档位&方向（新品场计算，复用场已就绪）---
  if (!reuse) {
    try {
      if (row.trend && !row.trend.error && row.trend.companies?.length) {
        row.signals = computeSignals(row.trend);
      }
    } catch (e: any) {
      row.signals = { error: e?.message ?? String(e) };
    }
  }
  // --- Q4 强撑矛盾：欧赔走势二次判定（真支撑→倾向赢盘 / 假支撑→看衰输盘），覆盖裸输出"看衰输盘" ---
  if (row.asian?.ok && row.asian.dom === 'Q4' && row.asian.settleSide && row.signals?.trend?.dir) {
    const favHome = row.asian.settleSide === '主';
    const favName = favHome ? m.home : m.away;
    const trSide = row.signals.trend.dir === '主胜' ? '主' : row.signals.trend.dir === '客胜' ? '客' : null;
    const same = trSide === (favHome ? '主' : '客');
    row.asian.expText = same ? `Q4真支撑：欧赔同向，倾向${favName}赢盘` : `Q4假支撑：看衰${favName} → 输盘`;
    row.asian.expWin = same ? '赢' : '输';
    if (row.asian.settleRes) row.asian.expHit = row.asian.settleRes === '走' ? null : row.asian.settleRes === row.asian.expWin;
  }
  // --- 剧本预测（组合方案：稳=欧赔方向；胶着爆冷=让球方向；Q4=欧赔方向）---
  // 复用场与新品场统一重算（复用场 signals/asian 已就绪：asianOk 复用 / 否则上方已重拉）
  if (row.signals && !row.signals.error) {
    try {
      row.script_pred = scriptPrediction(row.signals, row.crs_odds, row.asian?.ok ? row.asian : null);
    } catch (e: any) {
      row.script_pred = prev?.script_pred ?? null;
    }
  }
  // --- 玩法决策树（v2 方案B）落盘 ---
  row.playtree = null;
  try {
    if (row.signals && !row.signals.error) row.playtree = playTreeOf(row, m);
  } catch {
    row.playtree = null;
  }

  // --- 实时赔率变化（zgzcw 5 分钟流水，替代 vip.titan007.com）---
  try {
    const flow = findFlow({ date, jcNo: m.match_no, home: m.home, away: m.away });
    row.zgw = flow ? buildZgwView(flow) : null;
  } catch {
    row.zgw = null;
  }

  // 信号计算时间：复用场保持历史（回填 trend.fetched_at），新算场用本次 runAt
  row.signal_updated_at = reuse
    ? (prev.signal_updated_at ?? (prev.trend?.fetched_at ? prev.trend.fetched_at.slice(0, 16) : runAt))
    : runAt;

  // --- 摘要打印 ---
  const imp = row.implied?.hda;
  const p = imp
    ? `市场 主${imp['主胜'] ?? '—'}% 平${imp['平'] ?? '—'}% 客${imp['客胜'] ?? '—'}%`
    : '市场 —';
  const hasTp = !!(row.team_profile?.home || row.team_profile?.away);
  const t = row.trend?.error ? `走势 ✗` : `走势 ${row.trend?.companies?.length ?? 0}家`;
  const h = row.handicap?.error ? `亚盘 ✗` : `亚盘 ${row.handicap?.by_line ? Object.keys(row.handicap.by_line).length + '档' : '—'}`;
  const o = row.ou?.error ? `大小球 ✗` : `大小球 ${row.ou?.by_line ? Object.keys(row.ou.by_line).length + '线' : '—'}`;
  const a = row.asian?.ok ? `亚盘信号 ${row.asian.domLabel}${row.asian.glBuy ? `·${row.asian.glBuy}` : ''}` : `亚盘信号 ✗`;
  console.log(`${m.match_no} ${m.league} ${m.home} vs ${m.away} | ${m.finished ? `已赛 ${m.score?.home}:${m.score?.away}` : m.kickoff_cn} | ${p} | 画像${hasTp ? '✓' : '—'} | ${t} | ${h} | ${o} | ${a}${row.reused ? ' ⏭复用' : ''}`);
  report.push(row);
}

const withProfile = report.filter((r) => r.team_profile?.home || r.team_profile?.away || r.club_profile).length;
console.log(`\n有画像 ${withProfile}/${report.length} 场`);
const trendOk = report.filter((r) => r.trend && !r.trend.error && !r.trend.skipped).length;
console.log(`走势拉取成功 ${trendOk}/${report.length} 场`);

mkdirSync('.data', { recursive: true });
const outFile = join('.data', `pipeline-${date}.json`);
writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\n完整数据已写入 ${outFile}`);
