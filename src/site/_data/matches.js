/**
 * 数据层：读 .data/pipeline-<date>.json → 预处理成「展示模型」
 * 所有计算都在这里完成（百分比 / 方向 / 分歧 pt / TOP5 / 归一宽度 / 走势方向统计），
 * 模板里只做声明式 {{ }} / {% %} 渲染，不写任何逻辑。
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/* ---------- 日期选择：最新一份 pipeline 数据 ---------- */
function latestDataFile() {
  const dir = '.data';
  if (!existsSync(dir)) throw new Error('缺少 .data 目录，请先运行 pnpm pipeline');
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
const f1 = (v) => v.toFixed(1);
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

const RANK_CLS = (rank) => rank === 1
  ? 'bg-gradient-to-br from-emerald-500 to-green-600 text-[10px] font-black text-white'
  : rank === 2
    ? 'border border-amber-300 bg-amber-50 text-[10px] font-black text-amber-600'
    : rank === 3
      ? 'border border-sky-300 bg-sky-50 text-[10px] font-black text-sky-600'
      : 'border border-slate-200 bg-white text-[10px] font-bold text-slate-500';

/* ---------- 展示模型构建 ---------- */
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
    half: m.half_score,
    has_model: !!(m.model && !m.model.error),
  };

  const md = m.model;
  if (view.has_model) {
    const met = md.metrics;
    // 结论
    const probs = [md.p_home, md.p_draw, md.p_away];
    const favIdx = probs.indexOf(Math.max(...probs));
    view.fav = { name: ['主胜', '平局', '客胜'][favIdx], p: probs[favIdx] };

    // 胜平负对比
    const ipHda = implied(m.odds_hda);
    const HDA_CLS = {
      主胜: { card: 'border-emerald-200 bg-emerald-50/60', tx: 'text-emerald-700', bar: 'from-emerald-600 to-emerald-400', num: 'text-emerald-600' },
      平局: { card: 'border-amber-200 bg-amber-50/50', tx: 'text-amber-700', bar: 'from-amber-500 to-amber-300', num: 'text-amber-500' },
      客胜: { card: 'border-sky-200 bg-sky-50/50', tx: 'text-sky-700', bar: 'from-sky-600 to-sky-400', num: 'text-sky-600' },
    };
    view.hda = ['主胜', '平局', '客胜'].map((label, i) => {
      const mp = probs[i];
      const ipv = ipHda ? ipHda[['主胜', '平', '客胜'][i]] ?? null : null;
      const diff = mp / 100 - (ipv ?? 0);
      const c = HDA_CLS[label];
      return {
        label,
        mp: f1(mp),
        ip: ipv != null ? pct(ipv) : '—',
        ipBarW: ipv != null ? Math.min(100, ipv * 100) : 0,
        barW: Math.min(100, mp),
        odd: m.odds_hda?.[['主胜', '平', '客胜'][i]] ?? '—',
        diff: Math.abs(diff) < 0.02 ? null : (diff * 100).toFixed(1),
        diffPos: diff >= 0,
        align: Math.abs(diff) < 0.02,
        diffBadge: diff >= 0 ? 'bg-amber-100 text-amber-700' : 'bg-slate-200 text-slate-600',
        diffNote: diff >= 0 ? '模型偏高' : '模型偏低',
        diffNoteCls: diff >= 0 ? 'text-amber-600' : 'text-slate-500',
        cardCls: c.card, txCls: c.tx, barCls: c.bar, numCls: c.num,
      };
    });

    // 让球
    const hhad = m.odds_hhad;
    view.handicap = hhad && md.handicap
      ? (() => {
          const gl = hhad.goal_line ?? 0;
          const glText = gl === 0 ? '不让球' : gl < 0 ? `主让 ${-gl} 球` : `主受让 ${gl} 球`;
          const ipH = implied(hhad);
          const rows = [['主胜', md.handicap.pHome * 100, hhad.主胜, '主胜'],
                        ['平局', md.handicap.pDraw * 100, hhad.平, '平局'],
                        ['客胜', md.handicap.pAway * 100, hhad.客胜, '客胜']]
            .map(([label, mp, odd, key]) => {
              const ipv = ipH ? ipH[['主胜', '平', '客胜'][['主胜', '平局', '客胜'].indexOf(key)]] ?? null : null;
              const diff = (mp) / 100 - (ipv ?? 0);
              const c = HDA_CLS[key];
              return {
                label, mp: f1(mp), odd: odd ?? '—',
                ip: ipv != null ? pct(ipv) : '—',
                ipBarW: ipv != null ? Math.min(100, (ipv) * 100) : 0,
                barW: Math.min(100, mp),
                diff: Math.abs(diff) < 0.02 ? null : (diff * 100).toFixed(1),
                diffPos: diff >= 0,
                align: Math.abs(diff) < 0.02,
                diffBadge: diff >= 0 ? 'bg-amber-100 text-amber-700' : 'bg-slate-200 text-slate-600',
                diffNote: diff >= 0 ? '模型偏高' : '模型偏低',
                diffNoteCls: diff >= 0 ? 'text-amber-600' : 'text-slate-500',
                cardCls: c.card, txCls: c.tx, barCls: c.bar, numCls: c.num,
              };
            });
          return { glText, rows };
        })()
      : null;

    // 进球格局
    const OVER_CLS = (hot) => hot
      ? { card: 'border-emerald-200 bg-emerald-50/50', num: 'text-emerald-600', bar: 'bg-gradient-to-r from-emerald-600 to-emerald-400' }
      : { card: 'border-slate-200 bg-white', num: 'text-slate-700', bar: 'bg-slate-400' };
    view.over = [
      { label: '大 1.5', p: f1(met.over15 * 100), w: met.over15 * 100, small: f1(100 - met.over15 * 100), cls: OVER_CLS(true) },
      { label: '大 2.5', p: f1(met.over25 * 100), w: met.over25 * 100, small: f1(100 - met.over25 * 100), cls: OVER_CLS(true) },
      { label: '大 3.5', p: f1(met.over35 * 100), w: met.over35 * 100, small: f1(100 - met.over35 * 100), cls: OVER_CLS(false) },
      { label: '大 4.5', p: f1(met.over45 * 100), w: met.over45 * 100, small: f1(100 - met.over45 * 100), cls: OVER_CLS(false) },
      { label: '大 5.5', p: f1(met.over55 * 100), w: met.over55 * 100, small: f1(100 - met.over55 * 100), cls: OVER_CLS(false) },
    ];
    const DEF_CLS = {
      emerald: { card: 'border-emerald-200 bg-emerald-50/50', num: 'text-emerald-600', bar: 'bg-emerald-500' },
      sky: { card: 'border-sky-200 bg-sky-50/50', num: 'text-sky-600', bar: 'bg-sky-500' },
      amber: { card: 'border-amber-200 bg-amber-50/50', num: 'text-amber-500', bar: 'bg-amber-500' },
    };
    // 防线参考行：优先用球队画像真实统计（本赛季零封率 / 场均进球），无数据则不显示。
    // 注意：club_profile.calibration 的 avg_goals/btts 是校准偏差（多为 0/±0.00x），不是联赛基准统计，不可用作参考。
    const refTp = m.team_profile;
    const bttsRef = [];
    if (refTp?.home) bttsRef.push(`主均进 ${f2(refTp.home.gpg)}`);
    if (refTp?.away) bttsRef.push(`客均进 ${f2(refTp.away.gpg)}`);
    view.defense = [
      { t: '主队零封', p: f1(met.cleanHome * 100), w: met.cleanHome * 100, cls: DEF_CLS.emerald, ref: refTp?.home ? `本赛季零封率 ${pct100(refTp.home.cs_pct)}%` : null },
      { t: '客队零封', p: f1(met.cleanAway * 100), w: met.cleanAway * 100, cls: DEF_CLS.sky, ref: refTp?.away ? `本赛季零封率 ${pct100(refTp.away.cs_pct)}%` : null },
      { t: '双方都进球', p: f1(met.btts * 100), w: met.btts * 100, cls: DEF_CLS.amber, ref: bttsRef.length ? bttsRef.join(' · ') : null },
    ];

    // 进球数双栏
    const gd = [...met.goalDist].sort((a, b) => b.p - a.p).slice(0, 5);
    const maxM = gd[0]?.p ?? 1;
    view.goalModel = gd.map((g, i) => ({ rank: i + 1, rankCls: RANK_CLS(i + 1), label: `${g.goals}球`, p: f1(g.p), w: Math.max(4, g.p / maxM * 100) }));
    const ipFjq = implied(m.odds_fjq);
    const fjqTop = ipFjq ? Object.entries(ipFjq).map(([k, v]) => ({ label: k, p: v, odd: m.odds_fjq?.[k] })).sort((a, b) => b.p - a.p).slice(0, 5) : [];
    const maxF = fjqTop[0]?.p ?? 1;
    view.goalMarket = (fjqTop.length ? fjqTop : [{ label: '—', p: 0 }]).map((g, i) => ({ rank: i + 1, rankCls: RANK_CLS(i + 1), label: g.label, p: f1(g.p * 100), odd: g.odd ?? '', w: Math.max(4, g.p / maxF * 100) }));
    view.goalHeadDiff = gd[0] && fjqTop[0] && gd[0].goals !== Number(String(fjqTop[0].label).replace('球', ''))
      ? { m: `${gd[0].goals}球`, mp: f1(gd[0].p), k: fjqTop[0].label, kp: f1(fjqTop[0].p * 100) }
      : null;
    view.lambdaSum = f1(md.lambda_home + md.lambda_away);

    // DC 详情
    view.lambda = { h: f2(md.lambda_home), a: f2(md.lambda_away), hRaw: md.lambda_home, aRaw: md.lambda_away };
    const maxS = met.scoreTop[0]?.p ?? 1;
    view.scoreModel = met.scoreTop.map((s, i) => ({ rank: i + 1, rankCls: RANK_CLS(i + 1), label: s.score, p: f1(s.p), w: Math.max(4, s.p / maxS * 100) }));
    const ipCrs = implied(m.crs_odds);
    const crsTop = ipCrs ? Object.entries(ipCrs).map(([k, v]) => ({ label: k, p: v, odd: m.crs_odds?.[k] })).sort((a, b) => b.p - a.p).slice(0, 5) : [];
    const maxC = crsTop[0]?.p ?? 1;
    view.scoreMarket = (crsTop.length ? crsTop : [{ label: '—', p: 0 }]).map((s, i) => ({ rank: i + 1, rankCls: RANK_CLS(i + 1), label: s.label, p: f1(s.p * 100), odd: s.odd ?? '', w: Math.max(4, s.p / maxC * 100) }));
  }

  // 仅市场：1X2 赔率卡
  if (!view.has_model) {
    const ipHda = implied(m.odds_hda);
    view.marketHda = m.odds_hda
      ? ['主胜', '平', '客胜'].map((k) => ({ label: k === '平' ? '平局' : k, odd: m.odds_hda[k], ip: ipHda?.[k] != null ? pct(ipHda[k]) : '—' }))
      : [];
  }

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

  // 剧本比分（固定 7 剧本；紧凑表格：每剧本一行，模型/市场左右并排对照）
  view.scripts = (m.scripts ?? []).map((s) => {
    const mo = s.model;
    const mk = s.market;
    const hasM = !!(mo && mo.prior != null);
    const hasK = !!(mk && mk.prior != null);
    return {
      key: s.key, label: s.label, cls: s.cls,
      mPrior: hasM ? { v: mo.prior, w: Math.min(100, mo.prior) } : null,
      mTop: hasM ? mo.top.slice(0, 3) : [],
      kPrior: hasK ? { v: mk.prior, w: Math.min(100, mk.prior) } : null,
      kTop: hasK ? mk.top.slice(0, 3) : [],
    };
  });

  // 情报检索：从 data/<date>/<match_no>_intel.json 读取；文件不存在/读取失败 → null（模板不渲染）
  let intel = null;
  try {
    const intelRaw = JSON.parse(readFileSync(join('data', `${date}/${m.match_no}_intel.json`), 'utf8'));
    // 按影响程度排序：A+ > A > B > C（未知等级排最后）
    const LEVEL_ORDER = { 'A+': 0, A: 1, B: 2, C: 3 };
    const sortedItems = (intelRaw.items ?? []).slice().sort(
      (x, y) => (LEVEL_ORDER[x.impact_level] ?? 9) - (LEVEL_ORDER[y.impact_level] ?? 9),
    );
    intel = {
      match: intelRaw.match ?? null,
      items: sortedItems.map((it) => {
        // 影响行与等级徽章统一按严重程度着色：A+ 红 / A 橙 / B 蓝 / C 灰
        const lv = it.impact_level;
        const impactCls = { 'A+': 'bg-rose-50/70 text-rose-800', A: 'bg-amber-50/70 text-amber-800', B: 'bg-sky-50/70 text-sky-800', C: 'bg-slate-50 text-slate-600' }[lv] ?? 'bg-slate-50 text-slate-600';
        const levelCls = { 'A+': 'bg-rose-100 text-rose-700', A: 'bg-amber-100 text-amber-700', B: 'bg-sky-100 text-sky-700', C: 'bg-slate-200 text-slate-600' }[lv] ?? 'bg-slate-200 text-slate-600';
        // 拆分影响方向与原因：「利好主队/利好客队/中性/不确定」→ 徽章，其余 → 原因文字
        let dir = null;
        let reason = String(it.impact ?? '');
        const dirMatch = reason.match(/^(利好主队|利好客队|中性偏利好主队|中性偏利好客队|中性|不确定)/);
        if (dirMatch) {
          dir = dirMatch[1];
          reason = reason.slice(dirMatch[0].length).replace(/^[——:：。，,;\s]+/, '');
        }
        const dirCls = {
          '利好主队': 'bg-emerald-100 text-emerald-700',
          '利好客队': 'bg-sky-100 text-sky-700',
          '中性偏利好主队': 'bg-emerald-50 text-emerald-700',
          '中性偏利好客队': 'bg-sky-50 text-sky-700',
          '中性': 'bg-slate-200 text-slate-600',
          '不确定': 'bg-amber-100 text-amber-700',
        }[dir] ?? 'bg-slate-200 text-slate-600';
        // 原因文字按影响等级着色（与等级徽章/影响行底色一致）：A+ 红 / A 橙 / B 蓝 / C 灰
        const reasonCls = {
          'A+': 'text-rose-700', A: 'text-amber-700', B: 'text-sky-700', C: 'text-slate-500',
        }[lv] ?? 'text-slate-600';
        return { ...it, impactCls, levelCls, dir, dirCls, reason, reasonCls };
      }),
    };
  } catch {
    intel = null;
  }
  view.intel = intel;

  // 市场故事：从 data/<date>/<match_no>_market.json 读取；文件不存在 → null（模板不渲染）
  let marketStory = null;
  try {
    const ms = JSON.parse(readFileSync(join('data', `${date}/${m.match_no}_market.json`), 'utf8'));
    const leanCls = { '利好主队': 'bg-emerald-100 text-emerald-700', '利好客队': 'bg-sky-100 text-sky-700', '中性': 'bg-slate-200 text-slate-600' }[ms.lean] ?? 'bg-slate-200 text-slate-600';
    const strengthCls = { '强': 'text-rose-600', '中': 'text-amber-600', '弱': 'text-slate-500' }[ms.lean_strength] ?? 'text-slate-500';
    const ip = ms.implied_prob ?? {};
    const ipTotal = (ip.home ?? 0) + (ip.draw ?? 0) + (ip.away ?? 0) || 1;
    const specs = (ms.operation_speculations ?? []).map((obj) => {
      const entry = Object.entries(obj)[0] ?? [];
      const info = entry[1] ?? {};
      const impactCls = { '主队': 'bg-emerald-50/70 text-emerald-800', '客队': 'bg-sky-50/70 text-sky-800', '中性': 'bg-slate-50 text-slate-600' }[info.impact] ?? 'bg-slate-50 text-slate-600';
      return { name: entry[0] ?? '', impact: info.impact ?? '', reason: info.reason ?? '', impactCls };
    });
    marketStory = {
      lean: ms.lean ?? '', leanCls,
      strength: ms.lean_strength ?? '', strengthCls,
      rationality: ms.rationality ?? '',
      story: ms.story ?? '', consensus: ms.consensus ?? '', divergence: ms.divergence ?? '', trend: ms.trend ?? '',
      implied: [
        { label: '主胜', v: ip.home ?? 0, w: Math.min(100, (ip.home ?? 0) / ipTotal * 100), cls: 'text-emerald-600', bar: 'bg-emerald-500' },
        { label: '平局', v: ip.draw ?? 0, w: Math.min(100, (ip.draw ?? 0) / ipTotal * 100), cls: 'text-amber-500', bar: 'bg-amber-500' },
        { label: '客胜', v: ip.away ?? 0, w: Math.min(100, (ip.away ?? 0) / ipTotal * 100), cls: 'text-sky-600', bar: 'bg-sky-500' },
      ],
      specs,
    };
  } catch {
    marketStory = null;
  }
  view.marketStory = marketStory;

  // 爆冷分析：从 data/<date>/<match_no>_script.json 读取；文件不存在 → null（模板不渲染）
  let script = null;
  try {
    const sc = JSON.parse(readFileSync(join('data', `${date}/${m.match_no}_script.json`), 'utf8'));
    // 三档着色：高 绿 / 中 琥珀 / 低 灰
    const lvlCls = { '高': 'bg-emerald-100 text-emerald-700', '中': 'bg-amber-100 text-amber-700', '低': 'bg-slate-100 text-slate-500' };
    const favCls = { '主胜': 'bg-emerald-100 text-emerald-700', '平': 'bg-amber-100 text-amber-700', '客胜': 'bg-sky-100 text-sky-700' }[sc.favorite] ?? 'bg-slate-200 text-slate-600';
    const favSide = sc.favorite === '主胜' ? '主队' : sc.favorite === '客胜' ? '客队' : '平局';
    script = {
      favorite: sc.favorite ?? '', favCls, favSide,
      underdog: sc.underdog ?? '',
      processPaths: (sc.process_paths ?? []).map((p) => ({
        n: p.n ?? 0, desc: p.desc ?? '',
        likelihood: p.likelihood ?? '', cls: lvlCls[p.likelihood] ?? 'bg-slate-100 text-slate-500',
      })),
      upsetPaths: (sc.upset_paths ?? []).map((u) => ({
        path: u.path ?? '', mechanism: u.mechanism ?? '', evidence: u.evidence ?? '', trigger: u.trigger ?? '',
        feasibility: u.feasibility ?? '', cls: lvlCls[u.feasibility] ?? 'bg-slate-100 text-slate-500',
      })),
      narrative: sc.process_narrative ?? '',
      notes: sc.notes ?? '',
    };
  } catch {
    script = null;
  }
  view.script = script;

  // 画像（支持单侧缺失：哪侧有画像就渲染哪侧，避免整块消失）
  const tp = m.team_profile;
  const PROFILE_IND = [
    ['场均进球', 'gpg', 'emerald'],
    ['场均失球', 'gcg', 'slate'],
    ['零封率', 'cs_pct', 'emerald'],
  ];
  const mkRow = (label, hv, av, c) => {
    const hl = c === 'emerald';
    const hasAv = av != null;
    return {
      label, hv, av,
      hw: hasAv ? Math.round((hv) / ((hv) + (av)) * 100) : 100,
      aw: hasAv ? Math.round((av) / ((hv) + (av)) * 100) : 0,
      hpct: label.includes('率') ? '%' : '',
      homeTx: hl ? 'text-emerald-600' : 'text-slate-800',
      homeBar: hl ? 'bg-gradient-to-l from-emerald-500 to-emerald-300' : 'bg-gradient-to-l from-slate-400 to-slate-300',
      awayTx: hl ? 'text-sky-600' : 'text-slate-800',
      awayBar: hl ? 'bg-gradient-to-r from-sky-500 to-sky-300' : 'bg-gradient-to-r from-slate-400 to-slate-300',
    };
  };
  const mkSide = (name, self, other) => (self ? {
    name,
    rows: PROFILE_IND.map(([label, f, c]) => {
      const isGoal = f === 'gpg' || f === 'gcg';
      const hv = isGoal ? self[f] : pct100(self[f]);
      const av = other ? (isGoal ? other[f] : pct100(other[f])) : null;
      return mkRow(label, hv, av, c);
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
  } : null);
  view.profile = tp?.home || tp?.away
    ? {
        hasBoth: !!(tp?.home && tp?.away),
        home: mkSide(m.home, tp?.home, tp?.away),
        away: mkSide(m.away, tp?.away, tp?.home),
      }
    : null;
  view.matchup = (m.matchup ?? []).slice(0, 4);
  view.club = m.club_profile
    ? {
        league: m.league,
        rank_upset: m.club_profile.rank_upset_rate != null ? m.club_profile.rank_upset_rate + '%' : '—',
        cold: m.club_profile.cold_premium != null ? (m.club_profile.cold_premium * 100).toFixed(1) + '%' : '—',
        late: m.club_profile.late_goal_rate != null ? m.club_profile.late_goal_rate + '%' : '—',
        comeback: m.club_profile.comeback_rate != null ? m.club_profile.comeback_rate + '%' : '—',
        entropy: m.club_profile.avg_1x2_entropy,
      }
    : null;

  return view;
}

/* ---------- 导出 ---------- */
const list = raw.map(buildMatch);

/* ---------- 我方预测 data/predictions/{date}_predictions.json（按番号索引） ---------- */
const PRED_DIR_CLS = {
  '主胜': 'bg-emerald-100 text-emerald-700',
  '主不败': 'bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200',
  '客胜': 'bg-sky-100 text-sky-700',
  '客不败': 'bg-sky-50 text-sky-600 ring-1 ring-sky-200',
  '平局': 'bg-amber-100 text-amber-700',
  '分胜负': 'bg-indigo-100 text-indigo-700',
  '大球': 'bg-rose-100 text-rose-700',
  '小球': 'bg-slate-100 text-slate-700',
  '放弃': 'bg-slate-100 text-slate-500',
};
const PRED_CONF_CLS = {
  '高': 'bg-emerald-100 text-emerald-700',
  '中': 'bg-amber-100 text-amber-700',
  '低': 'bg-slate-100 text-slate-500',
};
const PRED_EV_CLS = {
  intel: 'bg-violet-50 text-violet-700 border-violet-200',
  market: 'bg-amber-50 text-amber-700 border-amber-200',
  process: 'bg-sky-50 text-sky-700 border-sky-200',
  league: 'bg-slate-50 text-slate-600 border-slate-200',
  compare: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};
function enrichPrediction(p) {
  if (!p || typeof p !== 'object') return null;
  // 预测师不允许 abandon：历史文件若仍带 abandon，降级展示为「低信心 + 原 direction 或 —」
  const legacyAbandon = p.status === 'abandon' || p.direction == null || p.direction === '';
  const direction = legacyAbandon
    ? (p.direction && p.direction !== '放弃' ? p.direction : '—')
    : (p.direction ?? '—');
  const confidence = legacyAbandon ? (p.confidence || '低') : (p.confidence ?? '—');
  const tl = p.process_timeline && typeof p.process_timeline === 'object' ? p.process_timeline : null;
  return {
    status: 'predict',
    isAbandon: false,
    match_no: p.match_no ?? '',
    match: p.match ?? '',
    league: p.league ?? '',
    process: p.process ?? '—',
    processTimeline: tl ? [
      { label: '上半', text: tl.first_half ?? tl['first_half'] ?? '—' },
      { label: '中段', text: tl.middle ?? '—' },
      { label: '末段', text: tl.late ?? '—' },
    ] : [],
    goalRegime: p.goal_regime ?? '—',
    totalsLean: p.totals_lean ?? '—',
    direction,
    directionCls: PRED_DIR_CLS[direction] ?? 'bg-slate-100 text-slate-600',
    confidence,
    confidenceCls: PRED_CONF_CLS[confidence] ?? 'bg-slate-100 text-slate-500',
    scoreCluster: Array.isArray(p.score_cluster) ? p.score_cluster : [],
    // 半全场标准写法：平胜/胜负…（半场+全场连写）；数据若带 / 则去掉
    htftLean: (Array.isArray(p.htft_lean) ? p.htft_lean : []).map((s) =>
      String(s ?? '').trim().replace(/\s*\/\s*/, '')
    ),
    evidence: (Array.isArray(p.evidence) ? p.evidence : []).map((e) => ({
      type: e.type ?? 'intel',
      typeCls: PRED_EV_CLS[e.type] ?? 'bg-slate-50 text-slate-600 border-slate-200',
      ref: e.ref ?? '',
      note: e.note ?? '',
    })),
    risks: Array.isArray(p.risks) ? p.risks : [],
    notes: p.notes ?? (legacyAbandon ? '（历史 abandon 已按低信心展示，请重跑预测师）' : ''),
  };
}
try {
  const predPath = join('data', 'predictions', `${date}_predictions.json`);
  if (existsSync(predPath)) {
    const predDoc = JSON.parse(readFileSync(predPath, 'utf8'));
    let byNo = {};
    if (predDoc.matches && !Array.isArray(predDoc.matches) && typeof predDoc.matches === 'object') {
      byNo = predDoc.matches;
    } else if (Array.isArray(predDoc.matches)) {
      for (const item of predDoc.matches) {
        if (item?.match_no) byNo[item.match_no] = item;
      }
    }
    for (const m of list) {
      m.prediction = enrichPrediction(byNo[m.match_no] ?? null);
    }
  } else {
    for (const m of list) m.prediction = null;
  }
} catch {
  for (const m of list) m.prediction = null;
}

// 首页分组：按日期 → 日期卡片；月份 → tabs
const WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const byDate = [...new Set(list.map((m) => m.date))].sort().reverse().map((d) => {
  const dt = new Date(d + 'T12:00:00');
  const items = list.filter((m) => m.date === d).map((m) => ({
    no: m.match_no, home: m.home, away: m.away,
    path: `${d}/${m.match_no}_${m.home}_${m.away}.html`,
    has_model: m.has_model,
  }));
  return {
    date: d,
    dayNumPad: String(+d.slice(8)).padStart(2, '0'),
    month: +d.slice(5, 7),
    year: +d.slice(0, 4),
    weekday: WD[dt.getDay()],
    isToday: d === date,
    isLastMonth: d.slice(0, 7) !== date.slice(0, 7),
    items,
    preview: items.slice(0, 3),
  };
});
const months = [...new Set(byDate.map((x) => x.date.slice(0, 7)))].sort().reverse().map((key) => ({
  key,
  active: key === date.slice(0, 7),
}));

/* ---------- 资金账本 bank.json ---------- */
let bank = null;
try {
  bank = JSON.parse(readFileSync('bank.json', 'utf8'));
} catch {
  bank = null;
}

/* ---------- 下注归档 data/bets/*_bets.json ---------- */
// 场次索引：pipeline 数据按场次编号查对阵（串关按 legs 拆出真实场次展示）
const matchMap = {};
for (const m of list) matchMap[m.match_no] = m;
// 方向徽章色：与胜平负/详情页配色一致
const DIR_CLS = {
  '主胜': 'bg-emerald-100 text-emerald-700',
  '主不败': 'bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200',
  '客胜': 'bg-sky-100 text-sky-700',
  '客不败': 'bg-sky-50 text-sky-600 ring-1 ring-sky-200',
  '平局': 'bg-amber-100 text-amber-700',
  '分胜负': 'bg-indigo-100 text-indigo-700',
  '放弃': 'bg-slate-100 text-slate-500',
};
const betsDays = [];
// 组合数 C(n,k)
function comb(n, k) { if (k < 0 || k > n) return 0; let r = 1; for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1); return Math.round(r); }
try {
  const dir = join('data', 'bets');
  if (existsSync(dir)) {
    const files = readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}_bets\.json$/.test(f)).sort().reverse();
    for (const f of files) {
      const bd = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const dayDate = bd.date ?? f.slice(0, 10);
      // 方向索引：优先当日预测文件，其次 bets 内 directions 快照
      const dirMap = {};
      for (const dir of bd.directions ?? []) dirMap[dir.match_no] = dir;
      // 预测汇总表（替换「当日策略」展示；按番号 order，无分组）
      let predictionTable = [];
      let predictionSummary = '';
      try {
        const predPath = join('data', 'predictions', `${dayDate}_predictions.json`);
        if (existsSync(predPath)) {
          const pred = JSON.parse(readFileSync(predPath, 'utf8'));
          predictionSummary = pred.summary ?? '';
          const byNo = (pred.matches && !Array.isArray(pred.matches)) ? { ...pred.matches } : {};
          if (Array.isArray(pred.matches)) {
            for (const item of pred.matches) if (item?.match_no) byNo[item.match_no] = item;
          }
          const order = Array.isArray(pred.order) && pred.order.length
            ? pred.order
            : Object.keys(byNo).sort((a, b) => (+String(a).replace(/\D/g, '')) - (+String(b).replace(/\D/g, '')));
          for (const no of order) {
            const p = byNo[no];
            if (!p) continue;
            if (p.direction) {
              dirMap[no] = {
                match_no: no,
                direction: p.direction,
                confidence: p.confidence ?? '',
              };
            }
            const direction = p.direction ?? '—';
            const confidence = p.confidence ?? '—';
            predictionTable.push({
              no,
              match: p.match ?? (matchMap[no] ? `${matchMap[no].home} vs ${matchMap[no].away}` : ''),
              league: p.league ?? matchMap[no]?.league ?? '—',
              process: p.process ?? '—',
              goalRegime: p.goal_regime ?? '—',
              totalsLean: p.totals_lean ?? '—',
              direction,
              directionCls: PRED_DIR_CLS[direction] ?? DIR_CLS[direction] ?? 'bg-slate-100 text-slate-600',
              confidence,
              confidenceCls: PRED_CONF_CLS[confidence] ?? 'bg-slate-100 text-slate-500',
              scoreCluster: Array.isArray(p.score_cluster) ? p.score_cluster.join(' / ') : (p.score_cluster || '—'),
              // 半全场：竞彩标准写法「平胜」「胜负」…（半场结果+全场结果，无分隔符）
              // 数据里常写「平/胜」，展示时去掉 /，多条拆成独立标签
              htftItems: (() => {
                const raw = Array.isArray(p.htft_lean)
                  ? p.htft_lean
                  : (p.htft_lean ? [p.htft_lean] : []);
                return raw.map((s) => {
                  const str = String(s ?? '').trim();
                  // 「平/胜」「平 / 胜」→「平胜」；已是「平胜」则原样
                  const label = str.replace(/\s*\/\s*/, '') || '—';
                  return { label };
                });
              })(),
              evidenceN: Array.isArray(p.evidence) ? p.evidence.length : 0,
              evidence: Array.isArray(p.evidence) ? p.evidence.map((e) => ({
                type: e?.type ?? '',
                ref: e?.ref ?? '',
                note: e?.note ?? '',
              })) : [],
              notes: p.notes ?? '',
            });
          }
        }
      } catch { /* 无预测文件则表空 */ }
      const bets = (bd.bets ?? []).map((b) => {
        const st = b.status ?? 'pending';
        const statusCls = { won: 'bg-emerald-100 text-emerald-700', lost: 'bg-rose-100 text-rose-600', void: 'bg-slate-100 text-slate-500', pending: 'bg-amber-100 text-amber-700' }[st] ?? 'bg-slate-100 text-slate-500';
        const statusTxt = { won: '中', lost: '未中', void: '取消', pending: '待结算' }[st] ?? st;
        const legs = b.legs ?? [];
        const isParlay = legs.length > 0;
        const mults = b.mults ?? [];
        const multsTxt = mults.length ? `多关[${mults.join(',')}]` : '';
        // 注数 = 组合数：串关 = Σ C(n,m)×各腿选项连乘；单关 = 1（复式时为其选项数，当前单关均为单选项）
        let noteCount;
        if (isParlay) {
          const n = legs.length;
          const optCounts = legs.map((l) => (l.options?.length) || 1);
          if (!mults.length) {
            noteCount = optCounts.reduce((s, v) => s * v, 1);
          } else {
            noteCount = 0;
            // 遍历选 m 条腿的所有组合，累加各腿选项数连乘
            const pick = (start, chosen, m) => {
              if (chosen.length === m) {
                noteCount += chosen.reduce((s, idx) => s * optCounts[idx], 1);
                return;
              }
              for (let i = start; i <= n - (m - chosen.length); i++) pick(i + 1, chosen.concat(i), m);
            };
            for (const m of mults) pick(0, [], m);
          }
        } else {
          noteCount = 1;
        }
        // 倍数 = 投入 / (注数 × 2)；单关 3倍=6元、2倍=4元、1倍=2元；串关通常 1倍
        const multiple = noteCount ? Math.round((b.stake ?? 0) / (noteCount * 2)) : 1;
        // 预计奖金范围：每注 = 2元 × 倍数；串关逐关拆组合，取最低组合赔率×每注=下限，所有组合赔率之和×每注=上限（全中）
        const stakePerNote = multiple * 2;
        let estMin, estMax;
        if (!isParlay) {
          const o = b.odds ?? 0;
          estMin = estMax = +(stakePerNote * o).toFixed(2);
        } else {
          // 预计奖金：有 mults 时按多关子集拆组合；无 mults 的纯 M串1 视为 [n]
          const legOdds = legs.map((l) => {
            const opts = (l.options ?? []).map((o) => Number(o.odds) || 0).filter((x) => x > 0);
            return opts.length ? opts : [0];
          });
          const n = legOdds.length;
          const multList = mults.length ? mults : (n > 0 ? [n] : []);
          const combos = [];
          const pick = (start, chosen, m) => {
            if (chosen.length === m) {
              let lo = 1, hi = 1;
              for (const idx of chosen) {
                const opts = legOdds[idx];
                lo *= Math.min(...opts);
                hi *= Math.max(...opts);
              }
              combos.push([lo, hi]);
              return;
            }
            for (let i = start; i <= n - (m - chosen.length); i++) pick(i + 1, chosen.concat(i), m);
          };
          for (const m of multList) pick(0, [], m);
          const minCombo = combos.length ? Math.min(...combos.map((c) => c[0])) : 0;
          // 多关：各子集可同时中，上限用各子集最高连乘之和；纯 M串1：互斥复式最多中 1 注高赔，上限用 max 而非加总
          const sumHi = combos.reduce((s, c) => s + c[1], 0);
          const maxHi = combos.length ? Math.max(...combos.map((c) => c[1])) : 0;
          const hiBound = mults.length ? sumHi : maxHi;
          estMin = +(stakePerNote * minCombo).toFixed(2);
          estMax = +(stakePerNote * hiBound).toFixed(2);
        }
        // 场次：串关拆出每腿场次；单关用自身场次 —— 注单包含哪些场就展示哪些场
        const matchNos = isParlay ? legs.map((l) => l.match_no) : (b.match_no ? [b.match_no] : []);
        const matchItems = matchNos.map((no) => {
          const mm = matchMap[no];
          return mm ? { no, name: `${mm.home} vs ${mm.away}` } : { no, name: '' };
        });
        // 玩法完整描述：串关优先用注单完整名（如 "3串1 多关[3,2] 冷门串" / "4串1 多关[4,3,2]"），
        // 缺失时按「串数 + 多关」拼接，避免玩法列只显示 "3串1"/"4串1" 丢信息。
        let playFull = b.play ?? '';
        if (isParlay) {
          const raw = (b.match ?? '').trim();
          const isMatchup = / vs /.test(raw) || /^[\u4e00-\u9fa5A-Za-z]+ vs /.test(raw);
          playFull = raw && !isMatchup
            ? raw
            : [b.play, b.play.includes('多关') ? '' : multsTxt].filter(Boolean).join(' ');
        }
        // 串关每腿明细（场次 + 玩法 + 选项）
        const legItems = isParlay
          ? legs.map((l) => {
              const opts = (l.options ?? []).map((o) => o.selection);
              const sel = opts.length ? opts.join(' / ') : (l.selection ?? '');
              return { no: l.match_no, play: l.play ?? '', sel };
            })
          : null;
        // 注单涉及场次的方向标签（方向表反查）：一眼看出这张单基于哪些方向
        const dirTags = matchNos.map((no) => {
          const dir = dirMap[no];
          if (!dir || dir.direction === '放弃') return null;
          return { no, direction: dir.direction, confidence: dir.confidence ?? '', cls: DIR_CLS[dir.direction] ?? 'bg-slate-100 text-slate-600' };
        }).filter(Boolean);
        return {
          id: b.id ?? '', match_no: b.match_no ?? '', match: b.match ?? '',
          isParlay, matchItems, playFull, selection: b.selection ?? '',
          legItems, multsTxt, dirTags,
          odds: b.odds ?? null, stake: b.stake ?? 0, noteCount, multiple, estMin, estMax,
          reason: b.reason ?? '', confidence: b.confidence ?? '',
          confidenceCls: { '高': 'text-emerald-600', '中': 'text-amber-600', '低': 'text-slate-400' }[b.confidence] ?? 'text-slate-400',
          status: st, statusCls, statusTxt, payout: b.payout ?? null,
          payoutTxt: b.payout != null ? `¥${b.payout}` : '—',
          payoutCls: b.payout > 0 ? 'text-emerald-600' : 'text-slate-400',
        };
      });
      const settled = bets.filter((b) => b.status !== 'pending');
      const settledStake = settled.reduce((s, b) => s + (b.stake ?? 0), 0);
      const payed = settled.reduce((s, b) => s + (b.payout ?? 0), 0);
      betsDays.push({
        date: dayDate, generated_at: bd.generated_at ?? '',
        strategy: bd.strategy ?? '', summary: bd.summary ?? '',
        predictionTable,
        predictionSummary,
        hasPredictions: predictionTable.length > 0,
        total_stake: bd.total_stake ?? bets.reduce((s, b) => s + (b.stake ?? 0), 0),
        settled_stake: settledStake,
        payout: +payed.toFixed(2),
        profit: +(payed - settledStake).toFixed(2),
        pending_count: bets.filter((b) => b.status === 'pending').length,
        bets,
      });
    }
  }
} catch { /* 忽略 */ }

export default {
  date,
  list,
  byDate,
  months,
  today: date,
  weekday: WD,
  total: list.length,
  withModel: list.filter((m) => m.has_model).length,
  bank: bank
    ? {
        init: bank.init, balance: bank.balance,
        staked_today: bank.daily?.staked_today ?? 0,
        limit_today: bank.daily?.limit_today ?? 0,
        total_profit: bank.stats?.total_profit ?? 0,
        total_staked: bank.stats?.total_staked ?? 0,
        total_return: bank.stats?.total_return ?? 0,
        strike_rate: bank.stats?.strike_rate ?? 0,
        wins: bank.stats?.wins ?? 0,
        losses: bank.stats?.losses ?? 0,
        voids: bank.stats?.voids ?? 0,
      }
    : null,
  betsDays,
};
