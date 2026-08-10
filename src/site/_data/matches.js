/**
 * 数据层：读 .data/pipeline-<date>.json → 预处理成展示视图
 * 算法（欧赔信号/剧本预测）已在 pipeline 脚本化预计算（modules/signals），
 * 此处仅做字段映射；旧 pipeline 数据无 signals 字段时回退内联计算（与 modules/signals 一致）。
 * 另提供：archive（历史归档，扫描 data/ 日期目录）、dailyPages（每日汇总，读全部 pipeline）。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/* ---------- 日期选择：最新一份 pipeline 数据（可用 REPORT_DATE=YYYY-MM-DD 指定历史日重建） ---------- */
function latestDataFile() {
  const dir = '.data';
  if (!existsSync(dir)) throw new Error('缺少 .data 目录，请先运行 pnpm pipeline');
  const want = process.env.REPORT_DATE;
  if (want && /^\d{4}-\d{2}-\d{2}$/.test(want)) {
    const p = join(dir, `pipeline-${want}.json`);
    if (existsSync(p)) return `pipeline-${want}.json`;
  }
  const files = readdirSync(dir).filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
  if (!files.length) throw new Error('没有 pipeline 数据，请先运行 pnpm pipeline');
  return files[0];
}
const dataFile = join('.data', latestDataFile());
const dm = dataFile.match(/pipeline-(\d{4}-\d{2}-\d{2})\.json/);
const date = dm ? dm[1] : 'unknown';
const raw = JSON.parse(readFileSync(dataFile, 'utf-8'));

/* ---------- 工具 ---------- */
const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`;
const f2 = (v) => v.toFixed(2);
const pct100 = (v) => (v > 1 ? v : v * 100); // 兼容 0~1 与 0~100 两种量纲

/* 进球/失球时段分布：固定 6 时段，恒返回（无数据时 v=null、柱为浅灰底线），柱区高度固定保证两侧对齐 */
const TIME_SLOTS = [['0-15', '0-15'], ['16-30', '16-30'], ['31-45', '31-45'], ['46-60', '46-60'], ['61-75', '61-75'], ['76-90+', '76+']];
function mkTimeRanges(tpSide) {
  const mk = (bt) => TIME_SLOTS.map(([k, label]) => {
    const has = bt && Object.keys(bt).length > 0;
    const v = has ? Math.round((bt[k] ?? 0) * 10) / 10 : null;
    return {
      label, v, has,
      h: has ? Math.min(36, Math.max(3, Math.round((bt[k] ?? 0) * 0.36))) : 0,
      title: has ? `${label} ${v}%` : `${label} 暂无数据`,
    };
  });
  return {
    attack: mk(tpSide.attack_by_time),
    defense: mk(tpSide.defense_by_time),
  };
}

/* 欧赔折线：把 {time,h,d,a}[] 归一为 SVG path（主/平/客三线） */
function mkChart(points) {
  const W = 560, H = 200, PAD = 10;
  let min = Infinity, max = -Infinity;
  for (const p of points) for (const v of [p.h, p.d, p.a]) { if (v < min) min = v; if (v > max) max = v; }
  const span = max - min || 1;
  const x = (i) => PAD + (points.length === 1 ? W / 2 : (i / (points.length - 1)) * (W - PAD * 2));
  const y = (v) => H - PAD - ((v - min) / span) * (H - PAD * 2);
  const line = (f) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(f(p)).toFixed(1)}`).join(' ');
  return {
    pathH: line((p) => p.h),
    pathD: line((p) => p.d),
    pathA: line((p) => p.a),
    min: min.toFixed(2), max: max.toFixed(2), n: points.length,
  };
}

function implied(odds) {
  if (!odds) return null;
  const inv = {};
  let sum = 0;
  for (const [k, v] of Object.entries(odds)) if (v > 0) { inv[k] = 1 / v; sum += 1 / v; }
  if (sum <= 0) return null;
  const out = {};
  for (const k of Object.keys(inv)) out[k] = inv[k] / sum;
  return out;
}

/* ---------- 展示视图构建 ---------- */
function buildMatch(m) {
  const view = {
    date,
    match_no: m.match_no,
    league: m.league,
    home: m.home,
    away: m.away,
    kickoff_cn: m.kickoff_cn,
    finished: !!m.finished,
    score: m.score,
    half: m.half,
  };

  // 胜平负 · 市场（隐含概率最高项作热门）
  const ipHda = implied(m.odds_hda);
  view.marketHda = m.odds_hda
    ? ['主胜', '平', '客胜'].map((k) => ({
        label: k === '平' ? '平局' : k,
        odd: m.odds_hda[k],
        ip: ipHda?.[k] != null ? pct(ipHda[k]) : '—',
        ipRaw: ipHda?.[k] != null ? ipHda[k] : 0,
        ipBar: ipHda?.[k] != null ? Math.min(100, Math.round(ipHda[k] * 100)) : 0,
      }))
    : [];
  if (view.marketHda.length) {
    let fav = view.marketHda[0];
    for (const row of view.marketHda) {
      if ((row.ipRaw ?? 0) > (fav.ipRaw ?? 0)) fav = row;
    }
    view.fav = { name: fav.label, p: fav.ip, odd: fav.odd };
  }

  // 市场 TOP5：比分（crs）+ 总进球数（fjq）
  const mt = m.market_top || {};
  view.marketTop = {
    scores: (mt.scores ?? []).map((s) => ({ score: s.score, p: `${s.p}%` })),
    goals: (mt.goals ?? []).map((g) => ({ goals: g.goals, p: `${g.p}%` })),
  };

  // ===== 欧赔信号（pipeline 脚本化预计算；旧数据回退内联计算，算法与 modules/signals 一致）=====
  // trend 源：pipeline.trend 优先，缺失时回退读 data/<date>/<match_no>_trend.json
  let trendSrc = m.trend && !m.trend.error && m.trend.companies?.length ? m.trend : null;
  if (!trendSrc) {
    try {
      const tf = join('data', `${date}/${m.match_no}_trend.json`);
      if (existsSync(tf)) trendSrc = JSON.parse(readFileSync(tf, 'utf8'));
    } catch { trendSrc = null; }
  }
  view.signals = m.signals && !m.signals.error ? m.signals : (trendSrc ? buildOddsSignals(trendSrc, m.crs_odds) : null);
  // 信号计算时间（pipeline 新字段；旧数据回退 trend.fetched_at）
  if (view.signals) {
    view.signals.updated_at = m.signal_updated_at
      || (m.trend?.fetched_at ? m.trend.fetched_at.slice(0, 16) : '')
      || (trendSrc?.fetched_at ? trendSrc.fetched_at.slice(0, 16) : '')
      || '';
  }
  view.scriptPrediction = m.script_pred ?? buildScriptPrediction(view.signals, m.crs_odds);

  // 走势（公司 tab + 解读 + 共识）
  const t = m.trend;
  if (t && !t.error && t.companies?.length) {
    const companies = t.companies.map((c, i) => {
      const dH = +(c.latest.h - c.init.h).toFixed(2);
      const dD = +(c.latest.d - c.init.d).toFixed(2);
      const dA = +(c.latest.a - c.init.a).toFixed(2);
      const max = Math.max(Math.abs(dH), Math.abs(dD), Math.abs(dA), 0.01);
      const dirCell = (label, init, latest, d, c2) => {
        const tx = { emerald: 'text-emerald-700', amber: 'text-amber-700', sky: 'text-sky-700' }[c2];
        const bar = { emerald: 'bg-emerald-500', amber: 'bg-amber-500', sky: 'bg-sky-500' }[c2];
        return {
          label, init, latest,
          d: d > 0.001 ? `▲ ${d.toFixed(2)}` : d < -0.001 ? `▼ ${Math.abs(d).toFixed(2)}` : '—',
          tx, bar, w: Math.min(100, Math.abs(d) / max * 100),
        };
      };
      const cells = [dirCell('主胜', c.init.h, c.latest.h, dH, 'emerald'), dirCell('平局', c.init.d, c.latest.d, dD, 'amber'), dirCell('客胜', c.init.a, c.latest.a, dA, 'sky')];
      const parts = [];
      if (dH < -0.001) parts.push('主胜赔付下调'); else if (dH > 0.001) parts.push('主胜赔付上调');
      if (dD > 0.001) parts.push('平局走高'); else if (dD < -0.001) parts.push('平局下调');
      if (dA > 0.001) parts.push('客胜走高'); else if (dA < -0.001) parts.push('客胜下调');
      return {
        id: `co-${i}`, name: c.name, major: !!c.major,
        init: c.init, latest: c.latest,
        points_n: c.points?.length ?? 0, keilly: c.keilly?.[0] ?? '—',
        chart: c.points?.length >= 2 ? mkChart(c.points) : null,
        cells, summary: parts.join('，') || '各方向均无变化',
      };
    });
    const stats = { downH: 0, upH: 0, downD: 0, upD: 0, downA: 0, upA: 0 };
    for (const c of t.companies) {
      if (c.latest.h < c.init.h) stats.downH++; else if (c.latest.h > c.init.h) stats.upH++;
      if (c.latest.d < c.init.d) stats.downD++; else if (c.latest.d > c.init.d) stats.upD++;
      if (c.latest.a < c.init.a) stats.downA++; else if (c.latest.a > c.init.a) stats.upA++;
    }
    const n = companies.length;
    view.trend = {
      companies,
      n,
      fetched_at: t.fetched_at ?? null,
      statH: { dir: stats.downH >= stats.upH ? '↓' : '↑', cnt: Math.max(stats.downH, stats.upH) },
      statD: { dir: stats.upD >= stats.downD ? '↑' : '↓', cnt: Math.max(stats.upD, stats.downD) },
      statA: { dir: stats.upA >= stats.downA ? '↑' : '↓', cnt: Math.max(stats.upA, stats.downA) },
      consensusH: `${stats.downH >= stats.upH ? '主胜整体下调' : '主胜整体上调'}（${Math.max(stats.downH, stats.upH)}/${n} 家）`,
      consensusA: `${stats.upA >= stats.downA ? '客胜整体上调' : '客胜整体下调'}（${Math.max(stats.upA, stats.downA)}/${n} 家）`,
    };
  }

  // 剧本比分（固定 7 剧本；仅市场先验与 Top 比分）
  view.scripts = (m.scripts ?? []).map((s) => {
    const mk = s.market;
    const hasK = !!(mk && mk.prior != null);
    return {
      key: s.key, label: s.label, cls: s.cls,
      kPrior: hasK ? { v: mk.prior, w: Math.min(100, mk.prior) } : null,
      kTop: hasK && Array.isArray(mk.top) ? mk.top.slice(0, 5) : [],
    };
  });


  // 画像（支持单侧缺失：哪侧有画像就渲染哪侧，避免整块消失）
  const tp = m.team_profile;
  // [label, field, color, isPct] —— 显式声明是否百分号，避免靠 label 猜
  const PROFILE_IND = [
    ['胜率', 'win_rate', 'emerald', true],
    ['场均进球', 'gpg', 'emerald', false],
    ['场均失球', 'gcg', 'slate', false],
    ['零封率', 'cs_pct', 'emerald', true],
    ['双方进球', 'btts_rate', 'amber', true],
    ['大2.5 (总)', 'over25', 'sky', true],
    ['大3.5 (总)', 'over35', 'sky', true],
    ['大4.5 (总)', 'over45', 'sky', true],
  ];
  const mkRow = (label, hv, av, c, isPct) => {
    const hl = c === 'emerald';
    const hasAv = av != null && hv != null;
    return {
      label, hv, av,
      hw: hasAv ? Math.round((hv) / ((hv) + (av)) * 100) : (hv != null ? 100 : 0),
      aw: hasAv ? Math.round((av) / ((hv) + (av)) * 100) : (av != null ? 100 : 0),
      hpct: isPct ? '%' : '',
      homeTx: hl ? 'text-emerald-600' : 'text-slate-800',
      homeBar: hl ? 'bg-gradient-to-l from-emerald-500 to-emerald-300' : 'bg-gradient-to-l from-slate-400 to-slate-300',
      awayTx: hl ? 'text-sky-600' : 'text-slate-800',
      awayBar: hl ? 'bg-gradient-to-r from-sky-500 to-sky-300' : 'bg-gradient-to-r from-slate-400 to-slate-300',
    };
  };
  const mkSide = (name, self, other) => (self ? {
    name,
    rows: PROFILE_IND.map(([label, f, c, isPct]) => {
      const hv = self[f] ?? null;
      const av = other ? (other[f] ?? null) : null;
      return mkRow(label, hv, av, c, isPct);
    }),
    tags: (self.tags ?? []).map((t) => {
      // 按 polarity 统一色系（正向绿 / 负向红 / 中性灰），色点保留 tag 专属色
      const chip = t.polarity === 'positive' ? 'bg-emerald-50/70 text-emerald-700 border-emerald-200'
        : t.polarity === 'negative' ? 'bg-rose-50/70 text-rose-600 border-rose-200'
        : 'bg-slate-50 text-slate-500 border-slate-200';
      const dot = t.polarity === 'neutral' ? '#94a3b8' : (t.color ?? '#94a3b8');
      return { label: t.label, desc: t.description ?? '', dot, chip };
    }),
    timeRanges: mkTimeRanges(self),
    detail: {
      n: self.n,
      ppg: self.ppg,
      fts_rate: self.fts_rate,
      attack: self.attack,
      defense: self.defense,
      match_shape: self.match_shape,
      splits: self.splits,
      back5_pct: self.back5_pct != null ? Math.round(self.back5_pct * 100) : null,
    },
  } : null);
  view.profile = tp?.home || tp?.away
    ? {
        hasBoth: !!(tp?.home && tp?.away),
        home: mkSide(m.home, tp?.home, tp?.away),
        away: mkSide(m.away, tp?.away, tp?.home),
      }
    : null;
  view.matchup = (m.matchup ?? []).slice(0, 4);
  // 联赛画像：实证字段（胜负/大小球/时段/纪律/阵型/竞争力）
  const cp = m.club_profile;
  view.club = cp
    ? {
        league: m.league,
        league_name: cp.league_name ?? m.league,
        n: cp.n,
        // 胜负结构（0~1 → %）
        home_win: cp.home_win != null ? (cp.home_win * 100).toFixed(1) : null,
        draw: cp.draw != null ? (cp.draw * 100).toFixed(1) : null,
        away_win: cp.away_win != null ? (cp.away_win * 100).toFixed(1) : null,
        home_points_per_game: cp.home_points_per_game,
        // 进球
        avg_home_goals: cp.avg_home_goals != null ? (+cp.avg_home_goals).toFixed(2) : null,
        avg_away_goals: cp.avg_away_goals != null ? (+cp.avg_away_goals).toFixed(2) : null,
        avg_total_goals: cp.avg_total_goals != null ? (+cp.avg_total_goals).toFixed(2) : null,
        clean_sheet_home: cp.clean_sheet_home != null ? (cp.clean_sheet_home * 100).toFixed(1) : null,
        clean_sheet_away: cp.clean_sheet_away != null ? (cp.clean_sheet_away * 100).toFixed(1) : null,
        btts: cp.btts != null ? (cp.btts * 100).toFixed(1) : null,
        // 大小球
        over: {
          '2.5': cp.over25 != null ? (cp.over25 * 100).toFixed(1) : null,
          '3.5': cp.over35 != null ? (cp.over35 * 100).toFixed(1) : null,
          '4.5': cp.over45 != null ? (cp.over45 * 100).toFixed(1) : null,
        },
        exact_total_share: cp.exact_total_share,
        // 比分形态
        top_scores: cp.top_scores ?? [],
        mode_score: cp.mode_score,
        one_goal_games: cp.one_goal_games != null ? (cp.one_goal_games * 100).toFixed(1) : null,
        blowout_ge3: cp.blowout_ge3 != null ? (cp.blowout_ge3 * 100).toFixed(1) : null,
        entropy: cp.entropy,
        // 进球时段（share 0~1 → %；预生成柱状数组避免模板算数）
        goal_buckets: cp.goal_share_by_bucket
          ? Object.entries(cp.goal_share_by_bucket).map(([k, v]) => ({
              label: k, v: v != null ? +(v * 100).toFixed(1) : null,
              h: v != null ? Math.min(32, Math.max(3, Math.round(v * 100 * 0.32))) : 0,
            }))
          : null,
        first_half_goal_share: cp.first_half_goal_share != null ? (cp.first_half_goal_share * 100).toFixed(1) : null,
        late_goal_match_rate: cp.late_goal_match_rate != null ? (cp.late_goal_match_rate * 100).toFixed(1) : null,
        // 纪律
        yellow_per_game: cp.yellow_per_game,
        red_per_game: cp.red_per_game,
        // 上座
        avg_attendance: cp.avg_attendance != null ? Math.round(cp.avg_attendance).toLocaleString() : null,
        // 阵型
        top_formations: cp.top_formations ?? [],
        back3_or_5_share: cp.back3_or_5_share != null ? (cp.back3_or_5_share * 100).toFixed(1) : null,
        // 竞争力
        upset_rate: cp.rank_upset_rate != null ? cp.rank_upset_rate + '%'
          : (cp.upset_rate != null ? (cp.upset_rate * 100).toFixed(1) + '%' : '—'),
        avg_position_gap: cp.avg_position_gap,
        // 兼容旧字段（部分模板仍引用）
        rank_upset: cp.rank_upset_rate != null ? cp.rank_upset_rate + '%'
          : (cp.upset_rate != null ? (cp.upset_rate * 100).toFixed(1) + '%' : '—'),
        cold: cp.btts != null ? (cp.btts * 100).toFixed(1) + '%' : '—',
        late: cp.late_goal_rate != null ? cp.late_goal_rate + '%'
          : (cp.late_goal_share != null ? (cp.late_goal_share * 100).toFixed(1) + '%' : '—'),
        comeback: cp.over25 != null ? (cp.over25 * 100).toFixed(1) + '%' : '—',
        entropy_legacy: cp.avg_total_goals != null ? cp.avg_total_goals
          : (cp.avg_1x2_entropy ?? '—'),
      }
    : null;

  return view;
}

/* ---------- 导出 ---------- */
const list = raw.map(buildMatch);


// 首页分组：按日期 → 日期卡片；月份 → tabs
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/* ============================================================
 * 欧赔信号计算（内联版，算法与 modules/signals 完全一致）
 * 输入：pipeline 的 trend（titan007 标准化欧赔）+ crs_odds（竞彩比分赔率）
 * ============================================================ */

/** 单键去水归一化：odds 三键 {主胜,平,客胜} → 隐含概率 {主胜,平,客胜}（0~1） */
function impliedKeyed(odds) {
  if (!odds) return null;
  const inv = {};
  let sum = 0;
  for (const [k, v] of Object.entries(odds)) if (v > 0) { inv[k] = 1 / v; sum += 1 / v; }
  if (sum <= 0) return null;
  const out = {};
  for (const k of Object.keys(inv)) out[k] = inv[k] / sum;
  return out;
}

/** h/d/a 三键均值 */
function avgTriple(list, pick) {
  const n = list.length || 1;
  const s = list.reduce((a, c) => a + pick(c), 0);
  return s / n;
}

/** 方向：三键隐含概率（{h,d,a}）最高端 */
function dirOfIp(ip) {
  return ip.h > ip.d && ip.h > ip.a ? '主胜' : ip.a > ip.h && ip.a > ip.d ? '客胜' : '平';
}

/** 样本标准差（n-1） */
function stddevArr(arr) {
  if (arr.length < 2) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
}

/** 从 trend.companies 计算欧赔信号（共识/走势/评分/三档/组合） */
function buildOddsSignals(trend, crsOdds) {
  if (!trend || trend.error || !trend.companies?.length) return null;
  const comps = trend.companies.filter((c) => c.latest);
  if (!comps.length) return null;

  // ---- 共识（major 优先，缺则全部）----
  const maj = comps.filter((c) => c.major);
  const pool = maj.length ? maj : comps;
  const latAvg = {
    h: avgTriple(pool, (c) => c.latest.h),
    d: avgTriple(pool, (c) => c.latest.d),
    a: avgTriple(pool, (c) => c.latest.a),
  };
  const invSum = 1 / latAvg.h + 1 / latAvg.d + 1 / latAvg.a;
  const ip = { h: 1 / latAvg.h / invSum, d: 1 / latAvg.d / invSum, a: 1 / latAvg.a / invSum };
  const cons = dirOfIp(ip);
  const pCons = Math.max(ip.h, ip.d, ip.a) * 100;
  const spread = Math.abs(ip.h - ip.a) * 100;
  const ipPct = { h: +(ip.h * 100).toFixed(1), d: +(ip.d * 100).toFixed(1), a: +(ip.a * 100).toFixed(1) };

  // 个体一致率 + 离散度
  const KIDX = { 主胜: 0, 平: 1, 客胜: 2 };
  const indivDir = pool.map((c) => {
    const s = 1 / c.latest.h + 1 / c.latest.d + 1 / c.latest.a;
    const cip = { h: 1 / c.latest.h / s, d: 1 / c.latest.d / s, a: 1 / c.latest.a / s };
    return dirOfIp(cip);
  });
  const agreeRate = indivDir.filter((d) => d === cons).length / pool.length;
  const kellyStd = (k) => stddevArr(pool.map((c) => c.keilly?.[k] ?? 0));
  const kstdMax = Math.max(kellyStd(0), kellyStd(1), kellyStd(2));
  const kstdCons = kellyStd(KIDX[cons]);

  // ---- 走势（初盘→最新 概率移动）----
  const valid = comps.filter((c) => c.init && c.latest);
  const dP = { 主胜: [], 平: [], 客胜: [] };
  for (const c of valid) {
    const s0 = 1 / c.init.h + 1 / c.init.d + 1 / c.init.a;
    const s1 = 1 / c.latest.h + 1 / c.latest.d + 1 / c.latest.a;
    const p0 = { h: 1 / c.init.h / s0, d: 1 / c.init.d / s0, a: 1 / c.init.a / s0 };
    const p1 = { h: 1 / c.latest.h / s1, d: 1 / c.latest.d / s1, a: 1 / c.latest.a / s1 };
    dP.主胜.push(p1.h - p0.h);
    dP.平.push(p1.d - p0.d);
    dP.客胜.push(p1.a - p0.a);
  }
  const mov = {
    主胜: avgTriple(dP.主胜, (v) => v) * 100,
    平: avgTriple(dP.平, (v) => v) * 100,
    客胜: avgTriple(dP.客胜, (v) => v) * 100,
  };
  const ranked = Object.entries(mov).sort((a, b) => b[1] - a[1]);
  const tDir = ranked[0][0];
  const tDelta = ranked[0][1];
  const fuzzy = Math.abs(ranked[0][1] - ranked[1][1]) < 0.3;
  const upN = dP[tDir].filter((v) => v * 100 > 0.2).length;
  const sameRate = valid.length ? upN / valid.length : 0;
  let tStrength;
  if (Math.abs(tDelta) >= 3 && sameRate >= 0.6) tStrength = '强';
  else if (Math.abs(tDelta) < 1.2 || sameRate < 0.35) tStrength = '弱';
  else tStrength = '中';

  // ---- 评分 ----
  let sProb = pCons >= 56 ? 40 : pCons >= 45 ? 25 : 10;
  let sSpread = spread >= 37 ? 25 : spread >= 17 ? 15 : 5;
  let sTrend;
  if (fuzzy) sTrend = 2;
  else if (tDir === cons && tStrength === '强') sTrend = 20;
  else if (tDir === cons && tStrength === '中') sTrend = 12;
  else if (tDir === cons && tStrength === '弱') sTrend = 5;
  else if (tDir !== cons && tStrength === '强') sTrend = -35;
  else if (tDir !== cons && tStrength === '中') sTrend = -20;
  else sTrend = -8;
  // 临场演化：公司间主胜赔率离散度 初盘→最新
  const sdInit = stddevArr(valid.map((c) => c.init.h));
  const sdLat = stddevArr(valid.map((c) => c.latest.h));
  const evo = sdLat > sdInit + 0.02 ? '分化' : sdLat < sdInit - 0.02 ? '收敛' : '平稳';
  const sEvo = evo === '收敛' ? 8 : evo === '分化' ? -8 : 0;
  const over1N = pool.filter((c) => c.keilly && c.keilly[KIDX[cons]] > 1).length;
  const sOver1 = over1N > 0 ? -10 : 5;
  const score = sProb + sSpread + sTrend + sEvo + sOver1;

  // ---- 三档（阈值 45%）----
  let tier;
  if (pCons < 45) tier = '可疑';
  else tier = score >= 60 ? '稳' : '爆冷';

  // ---- 组合方向 ----
  const combos = {
    主不败: +(ipPct.h + ipPct.d).toFixed(1),
    客不败: +(ipPct.a + ipPct.d).toFixed(1),
    分胜负: +(ipPct.h + ipPct.a).toFixed(1),
  };
  const comboBest = Object.entries(combos).sort((a, b) => b[1] - a[1])[0];

  return {
    cons, cons_prob: +pCons.toFixed(1),
    implied: ipPct, spread: +spread.toFixed(1),
    agree_rate: +(agreeRate * 100).toFixed(0),
    kelly_std_max: +kstdMax.toFixed(3),
    kelly_std_cons: +kstdCons.toFixed(3),
    trend: { dir: tDir, delta_p: +tDelta.toFixed(2), delta_p_disp: (tDelta >= 0 ? '+' : '') + tDelta.toFixed(2), same_rate: +(sameRate * 100).toFixed(0), strength: tStrength, fuzzy, mov: { h: +mov.主胜.toFixed(2), d: +mov.平.toFixed(2), a: +mov.客胜.toFixed(2), h_disp: (mov.主胜 >= 0 ? '+' : '') + mov.主胜.toFixed(2), d_disp: (mov.平 >= 0 ? '+' : '') + mov.平.toFixed(2), a_disp: (mov.客胜 >= 0 ? '+' : '') + mov.客胜.toFixed(2) } },
    score, tier, evo, over1_n: over1N,
    breakdown: { prob: sProb, spread: sSpread, trend: sTrend, evo: sEvo, over1: sOver1 },
    combo: { dir: comboBest[0], prob: comboBest[1], combos },
    tierText: tier === '稳' ? '市场明确看好且信号一致，共识方向可信任（历史命中 73%）'
      : tier === '爆冷' ? '市场有倾向但信号打架（走势背离/被抬价/临场分化），共识方向不可信，建议放弃'
      : '共识概率不足 45%，市场本身没方向，不下重注；参考组合判定',
  };
}

/* ============================================================
 * 剧本预测：根据欧赔信号生成比分剧本
 *   稳 → 市场方向剧本（共识方向内 top3 比分）
 *   可疑 → 组合方向剧本（组合方向内 top3 比分）
 *   爆冷 → 冷门剧本（非市场方向 top3 比分）
 * 比分来源：竞彩 crs_odds（赔率最低的 3 个 = 市场最看好的比分）
 * ============================================================ */

/** 比分方向归类：主胜比分 / 平局比分 / 客胜比分 */
function scoreDir(score) {
  const [h, a] = score.split(':').map((x) => +x);
  if (h > a) return '主胜';
  if (h < a) return '客胜';
  return '平局';
}

/** 组合方向 → 允许的比分方向集合 */
function comboDirSet(comboDir) {
  if (comboDir === '主不败') return ['主胜', '平局'];
  if (comboDir === '客不败') return ['客胜', '平局'];
  return ['主胜', '客胜']; // 分胜负
}

/**
 * 从 crs_odds（{比分:赔率}）取指定方向集合内赔率最低的 top3 比分。
 * 返回 [{score, odds, p}]，p 为去水隐含概率百分比。
 */
function topScoresByDir(crsOdds, dirSet, n = 3) {
  if (!crsOdds || typeof crsOdds !== 'object') return [];
  const inv = {};
  let sum = 0;
  for (const [k, v] of Object.entries(crsOdds)) {
    if (typeof v === 'number' && v > 0 && /^\d+:\d+$/.test(k)) { inv[k] = 1 / v; sum += 1 / v; }
  }
  if (!sum) return [];
  const pool = Object.entries(inv)
    .filter(([k]) => dirSet.includes(scoreDir(k)))
    .map(([k, iv]) => ({ score: k, odds: crsOdds[k], p: +(iv / sum * 100).toFixed(1) }))
    .sort((a, b) => a.odds - b.odds);
  return pool.slice(0, n);
}

/** 生成剧本预测 */
function buildScriptPrediction(sig, crsOdds) {
  if (!sig) return null;
  let type, label, dirSet, desc;
  if (sig.tier === '稳') {
    type = '市场方向剧本';
    label = `市场看好${sig.cons}（共识概率 ${sig.cons_prob}%）`;
    dirSet = [sig.cons];
    desc = '评分 ≥60 且共识概率 ≥45%，市场信号一致，按共识方向给出比分剧本';
  } else if (sig.tier === '可疑') {
    type = '组合方向剧本';
    label = `组合判定：${sig.combo.dir}（组合概率 ${sig.combo.prob}%）`;
    dirSet = comboDirSet(sig.combo.dir);
    desc = '单方向无法判定，用组合方向（主不败/客不败/分胜负）给出比分剧本（历史命中 74%）';
  } else {
    type = '冷门剧本';
    // 反向组合 = 非共识方向的补集（含平局），避免只给反向单点与组合判定矛盾
    const reverse = sig.cons === '主胜' ? '客不败' : sig.cons === '客胜' ? '主不败' : '分胜负';
    label = `冷门剧本：市场看好${sig.cons}但信号打架，看${reverse}（${sig.cons}难出）`;
    dirSet = comboDirSet(reverse);
    desc = '评分 <60，市场看好方向打不出概率高（历史 69%），按非市场方向的组合（反向补集，含平局）给出比分剧本';
  }
  const top = topScoresByDir(crsOdds, dirSet, 3);
  return {
    type, label, desc, tier: sig.tier,
    top: top.map((t) => ({ ...t, odds: t.odds.toFixed(2) })),
    cons: sig.cons, cons_prob: sig.cons_prob,
    score: sig.score,
  };
}

/* ============================================================
 * 历史归档 + 每日汇总（脚本化，无 AI）
 * 归档扫描 data/<date>/*_trend.json；每日汇总读 .data/pipeline-<date>.json
 * ============================================================ */

/** 对阵元信息（详情页文件名需要队名）：handicap 优先，其次 trend.match */
function matchMeta(dateStr, no) {
  try {
    const h = JSON.parse(readFileSync(join('data', dateStr, no + '_handicap.json'), 'utf8'));
    if (h && h.home) return { home: h.home, away: h.away, league: h.league ?? '' };
  } catch { /* 忽略 */ }
  try {
    const t = JSON.parse(readFileSync(join('data', dateStr, no + '_trend.json'), 'utf8'));
    if (t && t.match && t.match.home) return { home: t.match.home, away: t.match.away, league: t.match.league ?? '' };
  } catch { /* 忽略 */ }
  return null;
}

/** 临场赔率：竞彩官 → 香港马会 → 全公司均值（三级兜底） */
function liveOddsOf(comps) {
  const withLat = (comps || []).filter((c) => c.latest);
  if (!withLat.length) return null;
  const jc = withLat.find((c) => c.name && c.name.includes('竞彩'));
  const hk = withLat.find((c) => c.name && c.name.includes('香港马'));
  const pick = jc || hk;
  if (pick) return { h: pick.latest.h, d: pick.latest.d, a: pick.latest.a, src: jc ? '竞彩' : '香港马' };
  const s = withLat.reduce((a, c) => { a.h += c.latest.h; a.d += c.latest.d; a.a += c.latest.a; return a; }, { h: 0, d: 0, a: 0 });
  return { h: +(s.h / withLat.length).toFixed(2), d: +(s.d / withLat.length).toFixed(2), a: +(s.a / withLat.length).toFixed(2), src: '均值' };
}

/** 赛果 → 方向 */
function actualOf(m) {
  if (!m || !m.score) return null;
  return m.score.home > m.score.away ? '主胜' : m.score.home < m.score.away ? '客胜' : '平局';
}

/** 三档命中判定：稳=看好打出 / 爆冷=看好打不出 / 可疑=组合方向命中 */
function hitOf(sig, actual) {
  if (!sig || !actual) return null;
  if (sig.tier === '稳') return { hit: actual === sig.cons, txt: actual === sig.cons ? '✔ 看好打出' : '✘ 看好未打出' };
  if (sig.tier === '爆冷') return { hit: actual !== sig.cons, txt: actual !== sig.cons ? '✔ 看好未打出' : '✘ 看好了居然打出' };
  const cdir = sig.combo ? sig.combo.dir : null;
  const ok = cdir === '主不败' ? actual !== '客胜' : cdir === '客不败' ? actual !== '主胜' : actual !== '平局';
  return { hit: ok, txt: ok ? '✔ 组合命中' : '✘ 组合未中' };
}

/** 剧本方向：稳→共识方向 / 胶着→组合方向 / 爆冷→共识打不出的替代组合（纯方向词，无包装） */
function scriptNameOf(sig) {
  if (!sig) return '—';
  const DIR_NAME = { 主胜: '主胜', 平: '平局', 客胜: '客胜' };
  if (sig.tier === '稳') return DIR_NAME[sig.cons] ?? sig.cons;
  if (sig.tier === '可疑') return sig.combo?.dir ?? '';
  return sig.cons === '主胜' ? '客不败' : sig.cons === '客胜' ? '主不败' : '分胜负';
}

/** 每日汇总一行（单场）：信号优先读 pipeline 预计算，旧数据回退内联 */
function dailyRow(m, dateStr) {
  let trendSrc = m.trend && !m.trend.error && m.trend.companies?.length ? m.trend : null;
  if (!trendSrc) {
    try {
      const tf = join('data', `${dateStr}/${m.match_no}_trend.json`);
      if (existsSync(tf)) trendSrc = JSON.parse(readFileSync(tf, 'utf8'));
    } catch { trendSrc = null; }
  }
  const sig = m.signals && !m.signals.error ? m.signals : (trendSrc ? buildOddsSignals(trendSrc, m.crs_odds) : null);
  if (!sig) return null;
  const script = m.script_pred ?? buildScriptPrediction(sig, m.crs_odds);
  const ip = sig.implied;
  const odds = liveOddsOf(trendSrc ? trendSrc.companies : (m.trend?.companies || []));
  return {
    no: m.match_no,
    match: `${m.home} vs ${m.away}`,
    league: m.league,
    kickoff: m.kickoff_cn ?? '',
    ip: ip ? `${ip.h}% / ${ip.d}% / ${ip.a}%` : '—',
    ipH: ip ? ip.h : null, ipD: ip ? ip.d : null, ipA: ip ? ip.a : null,
    tier: sig.tier,
    score: sig.score,
    combo: sig.combo ? `${sig.combo.dir} ${sig.combo.prob}%` : '—',
    scriptName: scriptNameOf(sig),
    scriptTop: script && script.top && script.top.length ? script.top.map((t) => t.score).join(' / ') : '—',
    odds: odds ? `${odds.h} / ${odds.d} / ${odds.a}` : '—',
    oddsSrc: odds ? odds.src : '',
    result: m.finished && m.score ? `${m.score.home}:${m.score.away}` : '',
    hit: hitOf(sig, actualOf(m)),
    updated_at: m.signal_updated_at || (m.trend?.fetched_at ? m.trend.fetched_at.slice(0, 16) : ''),
    path: `${dateStr}/${m.match_no}_${m.home}_${m.away}.html`,
  };
}

/* 历史归档：扫描 data/ 日期目录（存在 *_trend.json 视为有数据） */
const archive = [];
try {
  for (const entry of readdirSync('data')) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry)) continue;
    let nos = [];
    try {
      nos = readdirSync(join('data', entry)).filter((f) => f.endsWith('_trend.json')).map((f) => f.replace('_trend.json', '')).sort();
    } catch { continue; }
    if (!nos.length) continue;
    const dt = new Date(entry + 'T12:00:00');
    archive.push({
      date: entry,
      dayNumPad: String(+entry.slice(8)).padStart(2, '0'),
      month: +entry.slice(5, 7),
      year: +entry.slice(0, 4),
      weekday: WD[dt.getDay()],
      isToday: entry === date,
      isLastMonth: entry.slice(0, 7) !== date.slice(0, 7),
      n: nos.length,
      hasDaily: existsSync(join('.data', `pipeline-${entry}.json`)),
      items: nos.map((no) => {
        const meta = matchMeta(entry, no);
        return {
          no,
          home: meta ? meta.home : '',
          away: meta ? meta.away : '',
          path: meta ? `${entry}/${no}_${meta.home}_${meta.away}.html` : `${entry}/${no}`,
        };
      }),
    });
  }
  archive.sort((a, b) => b.date.localeCompare(a.date));
} catch { /* 忽略 */ }

/* 月份 tabs（基于归档） */
const months = [...new Set(archive.map((x) => x.date.slice(0, 7)))].sort().reverse().map((key) => ({
  key,
  active: key === date.slice(0, 7),
}));

/* 每日汇总页数据：读全部 .data/pipeline-*.json */
const dailyPages = [];
try {
  const files = readdirSync('.data').filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
  for (const f of files) {
    const dStr = f.replace('pipeline-', '').replace('.json', '');
    const data = JSON.parse(readFileSync(join('.data', f), 'utf8'));
    const rows = data.map((m) => dailyRow(m, dStr)).filter(Boolean);
    if (!rows.length) continue;
    const stat = { 稳: 0, 爆冷: 0, 可疑: 0 };
    let hitN = 0, judged = 0;
    for (const r of rows) {
      stat[r.tier] = (stat[r.tier] || 0) + 1;
      if (r.hit) { judged++; if (r.hit.hit) hitN++; }
    }
    dailyPages.push({
      date: dStr,
      weekday: WD[new Date(dStr + 'T12:00:00').getDay()],
      rows,
      n: rows.length,
      stat,
      hitN, judged,
      // 当日最新信号计算时间（各场 updated_at 取最大；已完赛复用场保持历史时间）
      updated: rows.map((r) => r.updated_at).filter(Boolean).sort().pop() || '',
    });
  }
} catch { /* 忽略 */ }

export default {
  date,
  list,
  archive,
  months,
  dailyPages,
  today: date,
  weekday: WD,
  total: list.length,
  withProfile: list.filter((m) => m.profile || m.club).length,
};
