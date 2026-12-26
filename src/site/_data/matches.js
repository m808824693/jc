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

/* ---------- 亚盘信号视图映射（pipeline 预计算 row.asian → 模板字段） ---------- */
function mapAsian(a) {
  if (!a) return null;
  return {
    ok: !!a.ok,
    error: a.error ?? null,
    fMainTxt: a.fMainTxt ?? '—',
    nMainTxt: a.nMainTxt ?? '—',
    fMain: a.fMain ?? null,
    nMain: a.nMain ?? null,
    fWater: a.fWater,
    nWater: a.nWater,
    fCnt: a.fCnt ?? 0,
    nCnt: a.nCnt ?? 0,
    total: a.total ?? 0,
    mv: a.mv ?? '—',
    dom: a.dom ?? null,
    domLabel: a.domLabel ?? '—',
    domDesc: a.domDesc ?? '',
    settleSide: a.settleSide ?? '—',
    settleLine: a.settleLine ?? 0,
    expText: a.expText ?? null,
    settleRes: a.settleRes ?? null,
    expHit: a.expHit ?? null,
    glTxt: a.glTxt ?? '—',
    glBuy: a.glBuy ?? null,
    glActual: a.glActual ?? null,
    glHit: a.glHit ?? null,
    rel: a.rel ?? null,
    quads: a.quads ?? { Q1: 0, Q2: 0, Q3: 0, Q4: 0, M1: 0, M2: 0, M0: 0 },
    flipN: a.flipN ?? 0,
  };
}

/** 旧数据回退：handicap.by_line → asian 信号（与 pipeline 内联口径一致） */
function computeAsianFallback(m) {
  const items = [];
  const bl = m.handicap?.by_line ?? {};
  for (const bucket of Object.values(bl)) {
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
  return asianInline(items, {
    home: m.home, away: m.away,
    goalLine: m.odds_hhad?.goal_line ?? null,
    score: m.score ?? null,
  });
}

/** 内联版亚盘信号（算法与 modules/signals/asian 一致，供旧 pipeline 数据回退） */
function asianInline(flow, opts) {
  const isBad = (v) => typeof v !== 'number' || Number.isNaN(v) || v < 0.2 || v > 3;
  const CN_LINE = { 0: '平手', 0.25: '平半', 0.5: '半球', 0.75: '半一', 1: '一球', 1.25: '一球/球半', 1.5: '球半', 1.75: '球半/两球', 2: '两球', 2.25: '两球/两球半', 2.5: '两球半', 2.75: '两球半/三球', 3: '三球', 3.5: '三球半', 3.75: '三球半/四球', 4: '四球' };
  const lineTxt = (l) => { const a = Math.abs(l); const t = CN_LINE[a] ?? `${a}`; return l > 0 ? `主让${t}` : l < 0 ? `客让${t}` : '平手'; };
  const QUAD_MAP = { '升盘|降水': 'Q1', '降盘|降水': 'Q2', '降盘|升水': 'Q3', '升盘|升水': 'Q4', '稳盘|降水': 'M1', '稳盘|升水': 'M2', '稳盘|平': 'M0' };
  const QLABEL = { Q1: '强看好', Q2: '以退为进', Q3: '明确看淡', Q4: '强撑矛盾', M1: '温和流入', M2: '温和流出', M0: '无态度' };
  const out = { ok: false, error: '无有效流水' };
  if (!flow.length) return out;
  const fCnt = {}, nCnt = {}, fW = {}, nW = {};
  for (const it of flow) {
    const fl = String(it.first.line ?? 0), nl = String(it.now.line ?? 0);
    fCnt[fl] = (fCnt[fl] ?? 0) + 1; nCnt[nl] = (nCnt[nl] ?? 0) + 1;
    (fW[fl] ??= { h: 0, a: 0, hn: 0, an: 0 }); (nW[nl] ??= { h: 0, a: 0, hn: 0, an: 0 });
    if (!isBad(it.first.home)) { fW[fl].h += it.first.home; fW[fl].hn++; }
    if (!isBad(it.first.away)) { fW[fl].a += it.first.away; fW[fl].an++; }
    if (!isBad(it.now.home)) { nW[nl].h += it.now.home; nW[nl].hn++; }
    if (!isBad(it.now.away)) { nW[nl].a += it.now.away; nW[nl].an++; }
  }
  const fMain = +Object.entries(fCnt).sort((a, b) => b[1] - a[1])[0][0];
  const nMain = +Object.entries(nCnt).sort((a, b) => b[1] - a[1])[0][0];
  const avg = (w) => ({ h: w.hn ? +(w.h / w.hn).toFixed(2) : null, a: w.an ? +(w.a / w.an).toFixed(2) : null });
  const fMainW = avg(fW[String(fMain)]), nMainW = avg(nW[String(nMain)]);
  // 四象限家数分布（SVG 图用）
  const QUAD_DIST = { Q1: 0, Q2: 0, Q3: 0, Q4: 0, M1: 0, M2: 0, M0: 0 };
  let flipN = 0;
  for (const it of flow) {
    const f = it.first.line ?? 0, nw = it.now.line ?? 0;
    const fA = Math.abs(f), nA = Math.abs(nw);
    let m2;
    if (fA !== nA) m2 = nA > fA ? '升盘' : '降盘';
    else if (f !== nw) m2 = '换边';
    else m2 = '稳盘';
    if (m2 === '换边') { flipN++; continue; }
    const dir = f !== 0 ? f : nw;
    const side = dir > 0 ? 'home' : 'away';
    const w0 = it.first[side], w1 = it.now[side];
    let wv = '平';
    if (w0 != null && w1 != null && !isBad(w0) && !isBad(w1)) { const dw = w1 - w0; if (dw <= -0.02) wv = '降水'; else if (dw >= 0.02) wv = '升水'; }
    const q = QUAD_MAP[`${m2}|${wv}`] ?? 'M0';
    QUAD_DIST[q] = (QUAD_DIST[q] ?? 0) + 1;
  }
  const fa = Math.abs(fMain), na = Math.abs(nMain);
  let mv;
  if (fMain * nMain < 0) mv = '换边';
  else if (fa !== na) mv = na > fa ? '升盘' : '降盘';
  else mv = '稳盘';
  let dom = null;
  if (mv !== '换边') {
    const side = fMain !== 0 ? (fMain > 0 ? 'home' : 'away') : (nMain > 0 ? 'home' : 'away');
    const w0 = side === 'home' ? fMainW.h : fMainW.a;
    const w1 = side === 'home' ? nMainW.h : nMainW.a;
    let wv = '平';
    if (w0 != null && w1 != null && !isBad(w0) && !isBad(w1)) { const dw = w1 - w0; if (dw <= -0.02) wv = '降水'; else if (dw >= 0.02) wv = '升水'; }
    dom = QUAD_MAP[`${mv}|${wv}`] ?? 'M0';
  }
  const domDesc = mv === '换边' ? `${lineTxt(fMain)} → ${lineTxt(nMain)}（换边·让球方易主）` : `${lineTxt(fMain)} → ${lineTxt(nMain)}（${mv}）`;
  const settleLine = !dom ? fMain : (nMain !== 0 ? nMain : fMain);
  const d = opts.score ? opts.score.home - opts.score.away : null;
  const settleRes = d == null ? null : (() => {
    if (settleLine > 0) { if (d > settleLine) return '赢'; if (d === settleLine) return '走'; return '输'; }
    if (settleLine < 0) { if (d < settleLine) return '赢'; if (d === settleLine) return '走'; return '输'; }
    return d > 0 ? '主胜' : d < 0 ? '客胜' : '平';
  })();
  const favIsHome = settleLine > 0;
  const favName = favIsHome ? opts.home : opts.away;
  let expText = null, expWin = null, expHit = null;
  // 预期方向：只看判定（未开赛也给方向）；格式「态度 → 结果」
  if (dom === 'Q1') { expText = `看好${favName} → 赢盘`; expWin = '赢'; }
  else if (dom && ['Q2', 'Q3', 'Q4'].includes(dom)) { expText = `看衰${favName} → 输盘`; expWin = '输'; }
  else if (!dom) { expText = `换边：看衰初盘让球方${favName} → 输盘`; expWin = '输'; }
  else if (dom === 'M1') { expText = `温和流入：资金小步买${favName}，盘口未动（弱信号，偏${favName}赢盘）`; expWin = '赢'; }
  else if (dom === 'M2') { expText = `温和流出：资金小步撤${favName}，盘口未动（弱信号，偏${favName}输盘）`; expWin = '输'; }
  else if (dom === 'M0') { expText = '盘口水位平稳，市场无态度'; }
  // 命中验证：需要赛果
  if (expWin && d != null) expHit = settleRes === '走' ? null : settleRes === expWin;
  const gl = opts.goalLine ?? null;
  const glTxt = gl == null ? '—' : gl > 0 ? `主受让${gl}` : gl < 0 ? `主让${-gl}` : '平手';
  let homeStrong = null;
  if (dom === null) homeStrong = favIsHome ? false : true;
  else if (dom === 'Q1') homeStrong = favIsHome;
  else if (['Q2', 'Q3', 'Q4'].includes(dom)) homeStrong = favIsHome ? false : true;
  else if (dom === 'M1') homeStrong = favIsHome;
  else if (dom === 'M2') homeStrong = favIsHome ? false : true;
  let glBuy = null, glActual = null, glHit = null;
  if (gl != null && homeStrong != null) {
    glBuy = homeStrong ? '让主胜/让平' : '让平/让负';
    if (d != null) {   // 让球后实际与命中：需要赛果
      const dg = d + gl;
      glActual = dg > 0 ? '主胜' : dg < 0 ? '客胜' : '平';
      glHit = homeStrong ? glActual !== '客胜' : glActual !== '主胜';
    }
  }
  const asSide = settleLine > 0 ? '主' : settleLine < 0 ? '客' : null;
  const glSide = gl != null ? (gl < 0 ? '主' : gl > 0 ? '客' : null) : null;
  let rel = null;
  if (asSide && glSide && asSide === glSide) {
    const gd = Math.abs(gl), ad = Math.abs(settleLine);
    if (Math.abs(gd - ad) < 0.01) rel = '持平';
    else rel = gd > ad ? '强力信号' : '一般信号';
  } else if (asSide && glSide) rel = '方向相反';
  return {
    ok: true, error: null,
    ok: true, v: 3,
    fMain, nMain, fMainTxt: lineTxt(fMain), nMainTxt: lineTxt(nMain),
    fWater: fMainW, nWater: nMainW,
    fCnt: fCnt[String(fMain)], nCnt: nCnt[String(nMain)], total: flow.length,
    mv, dom, domLabel: dom ? QLABEL[dom] : '换边', domDesc,
    settleLine, settleSide: favIsHome ? '主' : '客',
    expText, settleRes, expHit,
    gl, glTxt, glBuy, glActual, glHit,
    rel, officialDir: null,
    quads: QUAD_DIST, flipN,
  };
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
    // 让球括号：正=主受让(+N)，负=主让球(-N)，0/无=空
    glSuffix: m.odds_hhad?.goal_line ? (m.odds_hhad.goal_line > 0 ? `(+${m.odds_hhad.goal_line})` : `(${m.odds_hhad.goal_line})`) : '',
    glType: m.odds_hhad?.goal_line ? (m.odds_hhad.goal_line > 0 ? '受让' : '让球') : '',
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
  view.scriptPrediction = m.script_pred ?? (() => {
    // 组合方案：亚盘信号（回退内联）传入剧本预测
    const as = m.asian && m.asian.ok ? mapAsian(m.asian) : (m.handicap?.by_line ? mapAsian(computeAsianFallback(m)) : null);
    return buildScriptPrediction(view.signals, m.crs_odds, as);
  })();

  // ===== 亚盘信号（pipeline 脚本化预计算 row.asian；旧数据回退内联计算）=====
  view.asian = m.asian && m.asian.ok ? mapAsian(m.asian) : (m.handicap?.by_line ? mapAsian(computeAsianFallback(m)) : null);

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
        id: `co-${i}`, name: c.name, name_en: c.name_en, major: !!c.major,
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

  // 实时赔率变化（zgzcw 5 分钟流水）：pipeline 已展平，直接透传
  view.zgw = m.zgw ?? null;

  return view;
}

/* ---------- 导出 ---------- */
const list = (Array.isArray(raw) ? raw : (raw.matches ?? [])).map(buildMatch);

/* Q4 强撑矛盾：用欧赔走势二次判定修正方向（真支撑→倾向赢盘 / 假支撑→看衰输盘），详情页共用，避免裸输出"看衰输盘" */
for (const m of list) {
  const a = m.asian;
  const sig = m.signals && !m.signals.error ? m.signals : null;
  if (!a || !a.ok || a.dom !== 'Q4' || !a.settleSide || !sig?.trend?.dir) continue;
  const favHome = a.settleSide === '主';
  const favName = favHome ? m.home : m.away;
  const trSide = sig.trend.dir === '主胜' ? '主' : sig.trend.dir === '客胜' ? '客' : null;
  const same = trSide === (favHome ? '主' : '客');
  a.expText = same ? `Q4真支撑：欧赔同向，倾向${favName}赢盘` : `Q4假支撑：看衰${favName} → 输盘`;
  a.expWin = same ? '赢' : '输';
  if (a.settleRes) a.expHit = a.settleRes === '走' ? null : a.settleRes === a.expWin;
}


// 首页分组：按日期 → 日期卡片；月份 → tabs
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
/** enrichedAt(ISO UTC) → 北京时间 YYYY-MM-DD HH:mm:ss；无效返回 '' */
function bjTime(iso) {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  try {
    const s = t.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    return s.replace(/\//g, '-');
  } catch { return ''; }
}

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

/** 让球玩法结算条件过滤 topN 比分（方案 A，与 script.ts 同构）：
 *  让主胜/让平 → 主净胜 ≥ -goalLine；让平/让负 → 主净胜 ≤ -goalLine；候选不足补方向内其余 */
function topScoresByGl(crsOdds, glBuy, goalLine, dirSet, n = 3) {
  if (!crsOdds || typeof crsOdds !== 'object') return [];
  const inv = {};
  let sum = 0;
  for (const [k, v] of Object.entries(crsOdds)) {
    if (typeof v === 'number' && v > 0 && /^\d+:\d+$/.test(k)) { inv[k] = 1 / v; sum += 1 / v; }
  }
  if (!sum) return [];
  const entries = Object.entries(inv).filter(([k]) => dirSet.includes(scoreDir(k)));
  let ok = entries, rest = [];
  if (goalLine != null) {
    const cond = (k) => {
      const [h, a] = k.split(':').map(Number);
      const net = h - a;
      return glBuy === '让主胜/让平' ? net >= -goalLine : net <= -goalLine;
    };
    ok = entries.filter(([k]) => cond(k));
    rest = entries.filter(([k]) => !cond(k));
  }
  const mk = ([k, iv]) => ({ score: k, odds: crsOdds[k], p: +(iv / sum * 100).toFixed(1) });
  return [...ok.sort((a, b) => b[1] - a[1]), ...rest.sort((a, b) => b[1] - a[1])].slice(0, n).map(mk);
}

/** 生成剧本预测（组合方案：稳=欧赔方向；胶着爆冷=让球方向，含 Q4） */
function buildScriptPrediction(sig, crsOdds, asian) {
  if (!sig) return null;
  const glBuy = asian?.glBuy ?? null;
  let type, label, dirSet, desc;
  if (sig.tier === '稳') {
    type = '市场方向剧本';
    label = `市场看好${sig.cons}（共识概率 ${sig.cons_prob}%）`;
    dirSet = [sig.cons];
    desc = '稳档：评分 ≥60 且共识概率 ≥45%，市场信号一致，按欧赔共识方向给出比分剧本（历史命中 67%）';
  } else if (sig.tier === '可疑' || sig.tier === '爆冷') {
    // 胶着/爆冷（含 Q4）→ 让球方向（亚盘推导买卖）；细分验证：Q4+稳 欧赔70%>让球50%、Q4+爆冷 让球83%>欧赔50%
    if (glBuy === '让主胜/让平') {
      type = '让球方向剧本';
      label = `让球看主不败（亚盘推导：${glBuy}）`;
      dirSet = ['主胜', '平'];
      desc = '胶着/爆冷档欧赔信号打架，切换亚盘让球方向（历史 85%）：看主不败，给出比分剧本';
    } else if (glBuy === '让平/让负') {
      type = '让球方向剧本';
      label = `让球看客不败（亚盘推导：${glBuy}）`;
      dirSet = ['客胜', '平'];
      desc = '胶着/爆冷档欧赔信号打架，切换亚盘让球方向（历史 85%）：看客不败，给出比分剧本';
    } else if (sig.tier === '可疑') {
      type = '组合方向剧本';
      label = `组合判定：${sig.combo.dir}（组合概率 ${sig.combo.prob}%）`;
      dirSet = comboDirSet(sig.combo.dir);
      desc = '单方向无法判定，用组合方向（主不败/客不败/分胜负）给出比分剧本（历史命中 74%）';
    } else {
      const reverse = sig.cons === '主胜' ? '客不败' : sig.cons === '客胜' ? '主不败' : '分胜负';
      type = '冷门剧本';
      label = `冷门剧本：市场看好${sig.cons}但信号打架，看${reverse}（${sig.cons}难出）`;
      dirSet = comboDirSet(reverse);
      desc = '评分 <60，市场看好方向打不出概率高（历史 69%），按非市场方向的组合（反向补集，含平局）给出比分剧本';
    }
  } else {
    type = '市场方向剧本';
    label = `市场看好${sig.cons}（共识概率 ${sig.cons_prob}%）`;
    dirSet = [sig.cons];
    desc = '按欧赔共识方向给出比分剧本';
  }
  const top = glBuy ? topScoresByGl(crsOdds, glBuy, asian?.gl ?? null, dirSet, 3) : topScoresByDir(crsOdds, dirSet, 3);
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
  if (pick) return { h: pick.latest.h, d: pick.latest.d, a: pick.latest.a, src: jc ? '官方' : '香港马会' };
  const s = withLat.reduce((a, c) => { a.h += c.latest.h; a.d += c.latest.d; a.a += c.latest.a; return a; }, { h: 0, d: 0, a: 0 });
  return { h: +(s.h / withLat.length).toFixed(2), d: +(s.d / withLat.length).toFixed(2), a: +(s.a / withLat.length).toFixed(2), src: '均值' };
}

/** 赛果 → 方向（平局统一为 '平'，与 signals.cons / combo 方向枚举一致） */
function actualOf(m) {
  if (!m || !m.score) return null;
  return m.score.home > m.score.away ? '主胜' : m.score.home < m.score.away ? '客胜' : '平';
}

/** 大小球主流线：初盘/临盘各线家数众数 + 主流线内水位均值（home=小球、away=大球），与 temp/ou-quadrant 同口径 */
function ouLinesOf(byLine, key) {
  const cnt = {}, w = {};
  for (const [line, list] of Object.entries(byLine)) {
    const arr = (list || []).filter((c) => c && c[key] && !c.stopped);
    if (!arr.length) continue;
    cnt[line] = arr.length;
    (w[line] ??= { home: [], away: [] });
    for (const c of arr) {
      if (c[key].home != null) w[line].home.push(c[key].home);
      if (c[key].away != null) w[line].away.push(c[key].away);
    }
  }
  if (!Object.keys(cnt).length) return null;
  const line = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0];
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  return { line: +line, home: avg(w[line].home), away: avg(w[line].away), cnt: cnt[line] };
}

/** 组合方案命中判定：稳=欧赔方向 / 胶着爆冷+Q4=欧赔方向 / 胶着爆冷+非Q4=让球方向 */
function hitOf(sig, actual, asian) {
  if (!sig || !actual) return null;
  const glBuy = asian?.glBuy ?? null;
  // 稳 → 欧赔方向（含 Q4+稳）
  if (sig.tier === '稳') {
    const hit = actual === sig.cons;
    return { hit, txt: hit ? '√ 看好打出' : '× 看好未打出' };
  }
  // 胶着/爆冷（含 Q4）→ 让球方向（用让球后结算 glHit，非胜平负 actual！）
  if (glBuy === '让主胜/让平' || glBuy === '让平/让负') {
    const side = glBuy === '让主胜/让平' ? '主不败' : '客不败';
    if (asian?.glHit === true) return { hit: true, txt: `√ 让球命中(${side})` };
    if (asian?.glHit === false) return { hit: false, txt: '× 让球未中' };
    return null; // 未开赛/走盘无让球结算
  }
  // 无亚盘判定 → 回退旧逻辑
  if (sig.tier === '稳') return { hit: actual === sig.cons, txt: actual === sig.cons ? '√ 看好打出' : '× 看好未打出' };
  if (sig.tier === '爆冷') return { hit: actual !== sig.cons, txt: actual !== sig.cons ? '√ 爆冷' : '× 未爆冷' };
  const cdir = sig.combo ? sig.combo.dir : null;
  const ok = cdir === '主不败' ? actual !== '客胜' : cdir === '客不败' ? actual !== '主胜' : actual !== '平';
  return { hit: ok, txt: ok ? '√ 方向命中' : '× 方向未中' };
}

/** 剧本方向（组合方案）：稳→欧赔方向 / 胶着爆冷（含Q4）→让球方向（纯方向词） */
function scriptNameOf(sig, asian) {
  if (!sig) return '—';
  const DIR_NAME = { 主胜: '主胜', 平: '平局', 客胜: '客胜' };
  const glBuy = asian?.glBuy ?? null;
  if (sig.tier === '稳') return DIR_NAME[sig.cons] ?? sig.cons;
  if (glBuy === '让主胜/让平') return '主不败';
  if (glBuy === '让平/让负') return '客不败';
  if (sig.tier === '可疑') return sig.combo?.dir ?? '';
  return sig.cons === '主胜' ? '客不败' : sig.cons === '客胜' ? '主不败' : '分胜负';
}

/** 玩法决策树（v2 方案B）：强规则→中规则→档位；稳单选 评分≥70或Q4 不推（与 pipeline playTreeOf 同逻辑；hit 按玩法口径判定） */
function playTreeOfView(sig, asian, m) {
  if (!sig || !sig.tier) return null;
  const actual = actualOf(m);
  const glc = m.odds_hhad?.goal_line ?? null;
  const comboHitOf = (dir) => (!dir || !actual) ? null : dir === '主不败' ? actual !== '客胜' : dir === '客不败' ? actual !== '主胜' : dir === '分胜负' ? actual !== '平' : actual === dir;
  if (asian?.ok && asian.glBuy && asian.dom !== 'Q4' && (asian.dom === 'Q2' || asian.dom === 'Q3' || asian.dom == null)) {
    // 用初盘线 fMain（临盘降盘/换边是庄家掩饰，初盘线结算命中更高）
    if (glc != null && asian.fMain != null && Math.abs(glc) > Math.abs(asian.fMain) && (glc < 0) === (asian.fMain > 0)) {
      return { mode: '强规则', rec: `买【${asian.glBuy}】`, base: '竞彩深盘96%', level: '强', skip: false, skipReason: null, hit: asian.glHit ?? null };
    }
  }
  if (asian?.ok && (asian.dom === 'Q2' || asian.dom === 'Q3' || asian.dom == null) && asian.fMain != null && Math.abs(asian.fMain) <= 0.5) {
    const side = asian.settleSide === '主' ? '客' : '主';
    const picks = side === '客' ? ['客胜', '平'] : ['主胜', '平'];
    return { mode: '中规则', rec: `受让方${side}胜或平`, base: '看衰浅盘83%', level: '中', skip: false, skipReason: null, hit: actual ? picks.includes(actual) : null };
  }
  if (sig.tier === '稳') {
    // 稳单选：共识方向推测；方案B：评分≥70 或 Q4 场 → 不推
    const skip = (sig.score ?? 0) >= 70 || asian?.dom === 'Q4';
    return { mode: '稳单选', rec: sig.cons, base: `稳档共识${sig.cons_prob ?? '?'}%`, level: '中', skip, skipReason: skip ? ((sig.score ?? 0) >= 70 ? '评分≥70' : 'Q4场') : null, hit: actual ? actual === sig.cons : null };
  }
  if (sig.tier === '可疑') {
    // 胶着档优先让球玩法（历史 84.2% > 组合判定 73.7%）；无让球信号才用组合判定
    if (asian?.ok && asian.glBuy) return { mode: '胶着让球', rec: `买【${asian.glBuy}】`, base: '让球玩法84%', level: '中', skip: false, skipReason: null, hit: asian.glHit ?? null };
    return { mode: '胶着组合', rec: sig.combo?.dir ?? '—', base: '组合判定74%', level: '中', skip: false, skipReason: null, hit: comboHitOf(sig.combo?.dir) };
  }
  if (sig.tier === '爆冷') {
    if (asian?.ok && asian.glBuy) return { mode: '爆冷让球', rec: `买【${asian.glBuy}】`, base: '让球兜底86%', level: '低', skip: false, skipReason: null, hit: asian.glHit ?? null };
    return { mode: '放弃', rec: '不推', base: '爆冷无让球信号', level: '低', skip: true, skipReason: '无信号', hit: null };
  }
  return null;
}

/** 共振信号分级（含具体方向）：Q4 场二次判定——欧赔走势与升盘同向=真支撑（倾向让球方赢盘）、背离/平局=假支撑（看衰输盘） */
function resoInfoOf(sig, asian) {
  if (!((sig.tier === '可疑' || sig.tier === '爆冷') && asian?.glBuy)) return null;
  if (!sig.trend?.dir) return null;
  const asSide = asian.glBuy === '让平/让负' ? '客不败' : '主不败';
  const trDir = sig.trend.dir;
  let trSide = null;
  if (trDir === '主胜') trSide = '主不败';
  else if (trDir === '客胜') trSide = '客不败';
  const r = trSide ? (trSide === asSide ? '共振' : '背离') : '走势平局';
  if (asian.dom === 'Q4') {
    // 强撑矛盾二次判定：欧赔走势买让球方（r=背离）=升盘有真实资金支撑 → 倾向赢盘；否则=假支撑 → 看衰输盘
    const favSide = asian.settleSide === '主' ? '主不败' : '客不败';
    if (r === '背离') return { tier: 'Q4真支撑', dir: favSide };
    return { tier: 'Q4假支撑', dir: asSide };
  }
  if (r === '共振') return { tier: asian.rel === '强力信号' ? '最高置信' : '增信', dir: asSide };
  if (r === '走势平局') return { tier: '亚盘独立', dir: asSide };
  if (r === '背离') return { tier: '减信', dir: asSide };
  return null;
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
  // 亚盘信号：pipeline 预计算优先，旧数据回退内联（组合方案剧本/验证依赖）
  const asian = m.asian && m.asian.ok ? mapAsian(m.asian) : (m.handicap?.by_line ? mapAsian(computeAsianFallback(m)) : null);
  const script = m.script_pred ?? buildScriptPrediction(sig, m.crs_odds, asian);
  const ip = sig.implied;
  const odds = liveOddsOf(trendSrc ? trendSrc.companies : (m.trend?.companies || []));
  const glHitTxt = asian?.glHit === true ? '√ 让球命中' : asian?.glHit === false ? '× 让球未命中' : null;
  // 对阵列：主队后加让球括号（正=主受让(+N)，负=主让球(-N)）
  const gl = m.odds_hhad?.goal_line ?? null;
  const match = gl ? `${m.home}(${gl > 0 ? '+' + gl : gl}) vs ${m.away}` : `${m.home} vs ${m.away}`;
  return {
    no: m.match_no,
    match,
    league: m.league,
    kickoff: m.kickoff_cn ?? '',
    ip: ip ? `${ip.h}% / ${ip.d}% / ${ip.a}%` : '—',
    ipH: ip ? ip.h : null, ipD: ip ? ip.d : null, ipA: ip ? ip.a : null,
    tier: sig.tier,
    // 欧赔趋势（参考亚盘趋势展示）：走势方向 + 概率变化 + 强度（主行）；同向占比（次行）
    trendTxt: (() => {
      const t = sig.trend;
      if (!t || !t.dir) return null;
      const dirName = { 主胜: '主胜', 平: '平局', 客胜: '客胜' }[t.dir] ?? t.dir;
      return `走势${dirName}${t.delta_p_disp ? ' ' + t.delta_p_disp : ''}pp${t.strength ? ' · ' + t.strength : ''}`;
    })(),
    trendSame: (() => {
      const t = sig.trend;
      if (!t || !t.dir || t.same_rate == null) return null;
      return `同向 ${t.same_rate}%`;
    })(),
    score: sig.score,
    combo: sig.combo ? `${sig.combo.dir} ${sig.combo.prob}%` : '—',
    scriptName: scriptNameOf(sig, asian),
    scriptTop: script && script.top && script.top.length ? script.top.map((t) => t.score).join(' / ') : '—',
    // 胜平负推测（v2 主推测）：T1 单选（平局<22% + 最高隐含≥50%，历史 77.8%）/ 亚盘看衰场 → 受让方胜或平（非Q4）
    euPred: (() => {
      const imp = sig.implied;
      if (imp) {
        const top = [['主胜', imp.h], ['平', imp.d], ['客胜', imp.a]].sort((a, b) => b[1] - a[1]);
        if (imp.d < 22 && top[0][1] >= 50) return { type: '单选', dir: top[0][0], prob: Math.round(top[0][1]) };
      }
      if (asian && asian.ok && asian.glBuy && asian.dom !== 'Q4' && (asian.dom === 'Q2' || asian.dom === 'Q3' || asian.dom == null)) {
        const side = asian.glBuy === '让平/让负' ? '客' : '主';
        return { type: '双选', dir: `受让方${side}胜/平`, side };
      }
      return null;
    })(),
    // 推测列是否走「让球玩法」：胶着/爆冷（含 Q4）+ 有让球买卖（稳仍走欧赔方向）
    scriptIsGl: !!((sig.tier === '可疑' || sig.tier === '爆冷') && asian?.glBuy),
    // 玩法决策树（v2 方案B）：强规则→中规则→档位；稳单选 评分≥70或Q4 → skip 不推
    playtree: playTreeOfView(sig, asian, m),
    // 走势共振：让球玩法方向 × 欧赔走势方向（trend.dir）同向/背离/平局（仅让球玩法场）
    reso: (() => {
      if (!((sig.tier === '可疑' || sig.tier === '爆冷') && asian?.glBuy)) return null;
      if (!sig.trend?.dir) return null;
      const asSide = asian.glBuy === '让平/让负' ? '客不败' : '主不败';
      const trDir = sig.trend.dir;
      let trSide = null;
      if (trDir === '主胜') trSide = '主不败';
      else if (trDir === '客胜') trSide = '客不败';
      if (!trSide) return '走势平局';
      return trSide === asSide ? '共振' : '背离';
    })(),
    // 共振信号分级：最高置信(共振+强力) / 增信(共振) / 亚盘独立(走势平局) / 减信(背离)；Q4 场归纳为 偏支撑/偏诱导（dir=具体方向）
    resoTier: (() => { const ri = resoInfoOf(sig, asian); return ri ? ri.tier : null; })(),
    resoDir: (() => { const ri = resoInfoOf(sig, asian); return ri ? ri.dir : null; })(),
    // 大小球走势：主流线 初盘→临盘 + 结论（象限口径：Q1/M1 看好大 ≥ceil(初线)；Q3/M2 看好小 ≤ceil(初线)-1；Q2/Q4 两可）
    ou: (() => {
      const byLine = m.ou?.by_line;
      if (!byLine || !Object.keys(byLine).length) return null;
      const f = ouLinesOf(byLine, 'first'), n = ouLinesOf(byLine, 'now');
      if (!f || !n || f.line == null) return null;
      const move = n.line > f.line + 0.001 ? '升盘' : n.line < f.line - 0.001 ? '降盘' : '稳';
      const dw = f.away != null && n.away != null ? n.away - f.away : null;
      const wm = dw == null ? '稳' : dw < -0.01 ? '大球被买' : dw > 0.01 ? '大球被抛' : '稳';
      const y = Math.ceil(f.line);
      let concl = null, conclDir = null;
      if (wm === '大球被买' && (move === '升盘' || move === '稳')) { concl = `看好 ≥${Math.floor(f.line)} 球`; conclDir = '大'; }        // Q1 / M1：≥ 用 floor
      else if (wm === '大球被抛' && (move === '降盘' || move === '稳')) { concl = `看好 ≤${Math.ceil(f.line) - 1} 球`; conclDir = '小'; }  // Q3 / M2：≤ 改回 ceil-1
      // 小球高信心（03-11 验证 85.7%/14场）：初盘线≤2.75 + 大球被抛 + 初盘大球水位 0.60~0.70
      // 注：不加临盘水位过滤——临水≥0.85 的 9 场中 7 场命中（77.8%），未中 2 场与命中场次临水高度重叠，无干净分界线
      let conf = null;
      if (conclDir === '小' && f.line <= 2.75 && f.away != null && f.away >= 0.60 && f.away < 0.70) conf = '高';
      return {
        fLine: f.line, nLine: n.line,
        fHome: f.home != null ? f.home.toFixed(2) : null, fAway: f.away != null ? f.away.toFixed(2) : null,
        nHome: n.home != null ? n.home.toFixed(2) : null, nAway: n.away != null ? n.away.toFixed(2) : null,
        move, wm, concl, conclDir, conf,
      };
    })(),
    odds: odds ? `${odds.h} / ${odds.d} / ${odds.a}` : '—',
    oddsSrc: odds ? odds.src : '',
    result: m.finished && m.score ? `${m.score.home}:${m.score.away}` : '',
    hit: hitOf(sig, actualOf(m), asian),
    updated_at: m.signal_updated_at || (m.trend?.fetched_at ? m.trend.fetched_at.slice(0, 16) : ''),
    path: `${dateStr}/${m.match_no}_${m.home}_${m.away}.html`,
    // 亚盘 / 让球预测
    asian: asian ? {
      domLabel: asian.domLabel,
      domDesc: asian.domDesc,
      fMainTxt: asian.fMainTxt,
      nMainTxt: asian.nMainTxt,
      expText: (() => {
        // Q4 强撑矛盾：用欧赔走势二次判定覆盖方向（真支撑→倾向赢盘 / 假支撑→看衰输盘），覆盖全部档位，不再裸输出"看衰输盘"
        if (asian?.dom === 'Q4' && asian.settleSide && sig.trend?.dir) {
          const favHome = asian.settleSide === '主';
          const favName = favHome ? m.home : m.away;
          const trSide = sig.trend.dir === '主胜' ? '主' : sig.trend.dir === '客胜' ? '客' : null;
          const same = trSide === (favHome ? '主' : '客');
          return same ? `Q4真支撑：欧赔同向，倾向${favName}赢盘` : `Q4假支撑：看衰${favName} → 输盘`;
        }
        return asian.expText;
      })(),
      settleRes: asian.settleRes,
      expHit: asian.expHit,
      glTxt: asian.glTxt,
      glBuy: asian.glBuy,
      glActual: asian.glActual,
      glHit: asian.glHit,
      rel: asian.rel,
      quads: asian.quads,
      flipN: asian.flipN,
    } : null,
    glHitTxt,
  };
}

/* 历史归档：扫描 data/ 日期目录（存在 *_trend.json 视为有数据） */
const archive = [];
try {
  // 历史归档数据源：.data/pipeline-{date}.json（enrich 新结构权威快照）
  // 旧实现扫 data/{date}/ 的 _trend.json（存储层重构后该目录已不存在 → 归档丢失）
  const pipeFiles = readdirSync('.data').filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const pf of pipeFiles) {
    const entry = pf.replace(/^pipeline-/, '').replace(/\.json$/, '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry)) continue;
    const pipe = JSON.parse(readFileSync(join('.data', pf), 'utf8'));
    const ms = pipe.matches ?? pipe;
    // pipeline 原生格式用 match_no，enrich 格式用 jc_no，两种都要认（只认 jc_no 会让归档恒为空）
    const noOf = (m) => m.jc_no ?? m.match_no;
    const nos = ms.filter((m) => noOf(m)).map((m) => noOf(m)).sort();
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
      hasDaily: true,
      items: ms.filter((m) => noOf(m)).map((m) => ({
        no: noOf(m),
        home: m.home,
        away: m.away,
        path: m.league ? `${entry}/${noOf(m)}_${m.home}_${m.away}.html` : `${entry}/${noOf(m)}`,
      })),
    });
  }
  archive.sort((a, b) => b.date.localeCompare(a.date));
} catch { /* 忽略 */ }

/* 月份 tabs（基于归档） */
const months = [...new Set(archive.map((x) => x.date.slice(0, 7)))].sort().reverse().map((key) => ({
  key,
  active: key === date.slice(0, 7),
}));

/* ===== 每日汇总页 v2：读 enrich 重建的 pipeline（精英三盘信号）===== */
/** 实际开赛日 fallback：pipeline actual_date 优先；kickoff 日期次之；番号推断兜底
 *  竞彩番号「周X」= 开售日，实际开赛 = 番号周的次一自然日（X 当天晚 ~ X+1 凌晨） */
function actualDateFallback(m, buyDate) {
  if (m.actual_date) return m.actual_date;
  const km = String(m.kickoff || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (km) return `${km[1]}-${km[2]}-${km[3]}`;
  const prefix = String(m.jc_no || '').slice(0, 2);
  const wi = WD.indexOf(prefix);
  if (wi < 0) return buyDate;
  const d = new Date(buyDate + 'T12:00:00');
  let diff = (wi + 1 - d.getDay() + 7) % 7;
  if (diff > 3) diff -= 7;
  d.setDate(d.getDate() + diff);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function dailyRowV2(m, date) {
  const finished = !!m.finished;
  // enrich 格式 score_h/score_a，pipeline 原生格式 score:{home,away}，两种都要认
  const h = Number(m.score_h ?? m.score?.home), g = Number(m.score_a ?? m.score?.away);
  const goals = h + g, ns = h - g;
  const f2 = (v) => (v == null ? null : Number(v).toFixed(2));

  /* ---- 三盘结论：新版 pipeline 只写 signals / asian（旧版写 eu / ah / ou 结论对象），
     缺结论时按事实回填（走势方向、亚盘买卖、大小球线位势），避免每日汇总整列显示「观望」 ---- */
  const sigSig = m.signals && !m.signals.error ? m.signals : null;
  const asianV = m.asian && m.asian.ok ? mapAsian(m.asian) : null;
  const trendComps = m.trend && !m.trend.error && m.trend.companies?.length ? m.trend.companies : null;
  const liveOdds = trendComps ? liveOddsOf(trendComps) : null;

  const ou = (() => {
    const base = { ...(m.ou ?? {}), f: { fl: f2(m.ou?.avgFirstLine), cl: f2(m.ou?.avgCurrLine) } };
    if (m.ou?.prediction) return base;
    const byLine = m.ou?.by_line ?? m.handicap?.by_line ?? null; // 大小球优先，亚盘 by_line 是让球线
    if (!byLine) return base;
    const f = ouLinesOf(byLine, 'first'), n = ouLinesOf(byLine, 'now');
    if (!f || f.line == null) return base;
    const move = n && n.line != null ? (n.line > f.line + 0.001 ? '升盘' : n.line < f.line - 0.001 ? '降盘' : '稳') : '稳';
    const dw = f.away != null && n?.away != null ? n.away - f.away : null;
    const wm = dw == null ? '稳' : dw < -0.01 ? '大球被买' : dw > 0.01 ? '大球被抛' : '稳';
    let prediction = null;
    if (wm === '大球被买' && (move === '升盘' || move === '稳')) prediction = `>=${Math.floor(f.line)}`;
    else if (wm === '大球被抛' && (move === '降盘' || move === '稳')) prediction = `<=${Math.ceil(f.line) - 1}`;
    return { prediction, avgFirstLine: f.line, avgCurrLine: n?.line ?? null, move, wm, f: { fl: f2(f.line), cl: f2(n?.line) } };
  })();

  const eu = (() => {
    const base = { ...(m.eu ?? {}), f: { h: f2(m.eu?.avgH), d: f2(m.eu?.avgD), a: f2(m.eu?.avgA), hs: f2(m.eu?.hShift) } };
    if (m.eu?.prediction || !sigSig) return base;
    const cons = sigSig.cons ?? null;
    const t = sigSig.trend;
    return {
      prediction: cons === '平' ? '平局倾向' : cons,
      level: sigSig.level ?? null,
      rk: null,
      score: sigSig.score ?? null,
      info: sigSig.tierText ?? (t?.dir ? `走势${t.dir}${t.strength ? '·' + t.strength : ''}` : ''),
      avgH: liveOdds?.h ?? null, avgD: liveOdds?.d ?? null, avgA: liveOdds?.a ?? null,
      f: { h: f2(liveOdds?.h), d: f2(liveOdds?.d), a: f2(liveOdds?.a), hs: null },
    };
  })();

  const ah = (() => {
    const base = { ...(m.ah ?? {}), f: { line: f2(m.ah?.avgLine), w: f2(m.ah?.homeW), d: f2(m.ah?.diff) } };
    if (m.ah?.prediction || !asianV) return base;
    const buy = asianV.glBuy ? String(asianV.glBuy) : '';
    return {
      prediction: buy ? (buy.includes('让负') ? '下盘' : '上盘') : null,
      rk: null,
      info: [asianV.domLabel && asianV.domLabel !== '—' ? asianV.domLabel : null,
             asianV.glTxt && asianV.glTxt !== '—' ? `让球 ${asianV.glTxt}` : null,
             asianV.domDesc || null].filter(Boolean).join(' · '),
      avgLine: asianV.fMain ?? null,
      f: { line: f2(asianV.fMain), w: asianV.fWater?.h != null ? f2(asianV.fWater.h) : null, d: null },
    };
  })();

  let ouHit = null;
  if (finished && ou.prediction === '>=3') ouHit = goals >= 3;
  else if (finished && ou.prediction?.startsWith('<=')) ouHit = goals <= Number(ou.prediction.slice(2));
  let euHit = null;
  if (finished && eu.prediction === '客不败') euHit = h <= g;
  else if (finished && eu.prediction === '客胜') euHit = h < g;
  else if (finished && eu.prediction === '平局倾向') euHit = h === g;
  else if (finished && eu.prediction === '主胜') euHit = h > g;
  let ahHit = null;
  // avgLine 存在（V14 S23 系列：市场均盘线）→ 按线判定；avgLine 缺失（双轨猎手/V18：仅方向）→ 按方向判定
  if (finished && ah.prediction === '上盘') ahHit = ah.avgLine != null ? ns >= ah.avgLine : ns > 0;
  else if (finished && ah.prediction === '下盘') ahHit = ah.avgLine != null ? ns <= ah.avgLine : ns <= 0;
  let signalHit = null;
  if (finished && m.ref?.verdict !== 'IDLE') {
    // 分层裁判组命中：CORE 核武 / FALLBACK 兜底（按裁判组选定的主信号判定）
    const top = m.topRarity?.level ?? m.ref?.rejectLevel;
    if (top === 'SSS_VETO' || top === 'SSS_GLOBAL_DRIFT' || top === 'A_UNDERDOG_QUAKE' || top === 'S5_AWAY_CATALYST') signalHit = euHit;
    else if (top === 'A_DRAW_MAGNET') signalHit = euHit; // 平局倾向
    else if (['S23_BLOCKED', 'S22_BAIT', 'S23_WEAK', 'SSR_B365_SNIPER', 'SR_EU_FLOW', 'SSR_S16_PIVOT', 'SR_S1_PURGE'].includes(top)) signalHit = ahHit;
    else if (['S_GOAL_BED', 'SSS_ELITE_SNIPER'].includes(top)) signalHit = ouHit;
    else if (m.eu?.level === 'SSS_VETO' || m.eu?.level === 'SSS_GLOBAL_DRIFT') signalHit = euHit;
    else if (['S23_BLOCKED', 'S22_BAIT', 'S23_WEAK'].includes(m.ah?.level)) signalHit = ahHit;
  }
  return {
    date, actual_date: actualDateFallback(m, date), league: m.league, home: m.home, away: m.away, kickoff: m.kickoff ?? '', jc_no: m.jc_no ?? m.match_no ?? null, noOdds: !!m.noOdds,
    finished, score: finished ? `${h}:${g}` : '', score_h: h, score_a: g, goals: finished ? goals : null, ns,
    path: `${date}/${m.match_no}_${m.home}_${m.away}.html`,
    ou, eu, ah,
    ref: m.ref, refHuman: m.refHuman, finalAction: m.finalAction ?? [], topRarity: m.topRarity,
    alpha: m.alpha ? { ...m.alpha, factorNames: m.alpha.factorNamesCn || (m.alpha.factors ?? []).filter((f) => f.hit).map((f) => f.name).join("+") } : null,
    refVerdict: m.ref?.verdict ?? 'IDLE',
    ouHit, euHit, ahHit, signalHit,
  };
}

const dailyPages = [];
const totalStats = { hitN: 0, judged: 0 };
try {
  const files = readdirSync('.data').filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
  for (const f of files) {
    const dStr = f.replace('pipeline-', '').replace('.json', '');
    const data = JSON.parse(readFileSync(join('.data', f), 'utf8'));
    const ms = Array.isArray(data) ? data : (data.matches ?? []);
    const rows = ms.map((m) => dailyRowV2(m, dStr)).filter(Boolean);
    if (!rows.length) continue;
    let hitN = 0, judged = 0;
    for (const r of rows) if (r.finished && r.signalHit != null) { judged++; if (r.signalHit) hitN++; }
    totalStats.hitN += hitN; totalStats.judged += judged;
    // 当日标签语义字典：聚合当日出现过的信号标签（按分层 + 盘分组，去重）
    const tagMap = new Map();
    for (const r of rows) {
      const push = (lv, grp, obj, tierSrc) => {
        if (lv && lv !== 'IDLE' && lv !== 'NONE' && obj?.rk && !tagMap.has(lv)) {
          tagMap.set(lv, { lv, grp, rk: obj.rk, note: obj.human?.note || '', tier: obj.tier ?? 0, source: obj.source ?? '' });
        }
      };
      push(r.eu?.level, '欧赔', r.eu);
      push(r.ah?.level, '欧亚偏差', r.ah);
      push(r.ou?.level, '大小球', r.ou);
    }
    // 按 核武T1 → 兜底T2 分组（Tier3 驳回 / 0 无分层放最后）
    const tierRank = (t) => (t === 1 ? 0 : t === 2 ? 1 : 2);
    const GRP_ORDER = ['欧赔', '欧亚偏差', '大小球'];
    const tags = [...tagMap.values()].sort((a, b) => tierRank(a.tier) - tierRank(b.tier) || GRP_ORDER.indexOf(a.grp) - GRP_ORDER.indexOf(b.grp) || a.lv.localeCompare(b.lv));
    const tier1Tags = tags.filter((t) => t.tier === 1);
    const tier2Tags = tags.filter((t) => t.tier === 2);
    dailyPages.push({
      date: dStr,
      weekday: WD[new Date(dStr + 'T12:00:00').getDay()],
      rows,
      tags,
      tier1Tags,
      tier2Tags,
      n: rows.length,
      sigN: rows.filter((r) => r.refVerdict !== 'IDLE').length,
      hitN, judged,
      updated: rows.map((r) => r.kickoff).filter(Boolean).sort().pop() || '',
      updatedAt: bjTime(data?.meta?.enrichedAt),
    });
  }
} catch { /* 忽略 */ }

export default {
  date,
  list,
  archive,
  months,
  dailyPages,
  totalStats,
  today: date,
  weekday: WD,
  total: list.length,
  withProfile: list.filter((m) => m.profile || m.club).length,
};
