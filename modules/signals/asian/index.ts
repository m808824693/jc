/**
 * 亚盘信号（modules/signals/asian）
 *
 * 职责：从 titan 亚盘原始数据构建「流水」→ 计算初盘/临盘市场主流 → 四象限判定
 * → 预期方向（看好/看衰让球方）→ 竞彩让球玩法买卖方向（亚盘推导，非读官方赔率）。
 *
 * 口径（与全历史验证一致）：
 *   - titan details[] = 每家公司盘口变化流水（num 是流水槽位，非档位）：
 *     初盘 = modify_time 最早的记录、临盘 = modify_time 最新的记录；单条流水（无变化）源头过滤
 *   - 主流判定 = 初盘市场主流档 → 临盘市场主流档（众数档位 + 平均水位），不再数各象限家数
 *   - 命中：Q1=预期让球方赢盘；Q2/Q3/Q4/换边=预期让球方输盘（换边=初盘让球方被抛弃）
 *   - 竞彩让球买卖 = 亚盘判定推导主队态度 → 看好主队买【让主胜/让平】，看衰主队买【让平/让负】
 *
 * 运行：pipeline 内调用（scripts/pipeline.ts），结果存 row.asian
 */
import type { HandicapData } from '../../source/handicap.js';

/* ---------- 常量 ---------- */
const WATER_MIN = 0.2;
const WATER_MAX = 3;
const isBad = (v: number | null | undefined): boolean =>
  typeof v !== 'number' || Number.isNaN(v) || v < WATER_MIN || v > WATER_MAX;

const CN_LINE: Record<number, string> = {
  0: '平手', 0.25: '平半', 0.5: '半球', 0.75: '半一', 1: '一球', 1.25: '一球/球半',
  1.5: '球半', 1.75: '球半/两球', 2: '两球', 2.25: '两球/两球半', 2.5: '两球半',
  2.75: '两球半/三球', 3: '三球', 3.5: '三球半', 3.75: '三球半/四球', 4: '四球',
};
const lineTxt = (l: number): string => {
  const a = Math.abs(l);
  const t = CN_LINE[a] ?? `${a}`;
  return l > 0 ? `主让${t}` : l < 0 ? `客让${t}` : '平手';
};

const QUAD_MAP: Record<string, string> = {
  '升盘|降水': 'Q1', '降盘|降水': 'Q2', '降盘|升水': 'Q3', '升盘|升水': 'Q4',
  '稳盘|降水': 'M1', '稳盘|升水': 'M2', '稳盘|平': 'M0',
};
export const QLABEL: Record<string, string> = {
  Q1: '强看好', Q2: '以退为进', Q3: '明确看淡', Q4: '强撑矛盾',
  M1: '温和流入', M2: '温和流出', M0: '无态度',
};

/* ---------- 类型 ---------- */
export interface FlowItem {
  company: string;
  first: { line: number; home: number | null; away: number | null };
  now: { line: number; home: number | null; away: number | null };
  steps: number;
  stopped: boolean;
}

export interface AsianSignal {
  ok: boolean;
  /** 判定版本号（当前取 3） */
  v?: number;
  error?: string;
  /* 市场主流 */
  fMain: number | null;          // 初盘市场主流档（让球数，正=主让/负=客让/0=平手）
  nMain: number | null;          // 临盘市场主流档
  fMainTxt: string;              // 中文盘口
  nMainTxt: string;
  fWater: { h: number | null; a: number | null } | null;  // 初盘主流档平均水位
  nWater: { h: number | null; a: number | null } | null;
  fCnt: number;                  // 初盘主流档家数
  nCnt: number;
  total: number;                 // 参与家数
  /* 主流判定 */
  mv: string;                    // 升盘/降盘/稳盘/换边
  dom: string | null;            // Q1..Q4 / M0..M2 / null=换边
  domLabel: string;              // 中文标签（换边=让球方易主）
  domDesc: string;               // 如「客让半一 → 客让平半（降盘·降水）」
  settleLine: number;            // 结算盘口（换边用初盘，否则临盘主流）
  settleSide: string;            // 主/客/—
  /* 预期 + 命中（亚盘） */
  expText: string | null;        // 如「看衰川崎前锋输盘」
  settleRes: string | null;      // 赢/输/走/主胜/客胜/平
  expHit: boolean | null;        // true=命中 false=未中 null=走盘/无预期
  /* 竞彩让球玩法 */
  gl: number | null;             // 竞彩让球数（正=主受让/负=主让球）
  glTxt: string;                 // 主让1 / 主受让1 / 平手
  glBuy: string | null;          // 让主胜/让平 | 让平/让负 | null=无判定
  glActual: string | null;       // 让球后实际：主胜/平/客胜
  glHit: boolean | null;         // true=命中 false=未中 null=未开赛/无判定
  /* 官方 vs 市场 */
  rel: string | null;            // 强力信号/一般信号/持平/方向相反
  officialDir: string | null;    // 官方让球盘隐含方向（去水最高项）
  /* 四象限家数分布（SVG 图） */
  quads: Record<string, number>; // Q1..Q4/M0..M2 家数
  flipN: number;                 // 换边公司数
}

/* ---------- 构建流水（复刻 fetch-flow：modify_time 最早=初盘、最新=临盘） ---------- */
export function buildHandicapFlow(data: HandicapData): FlowItem[] {
  const items: FlowItem[] = [];
  for (const c of data.companies) {
    const company = c.nameCn || c.nameEn || String(c.companyId);
    if (!company) continue;
    const details = (c.details || []).filter((d) => d.num != null && d.modifyTime);
    if (details.length < 2) continue; // 单条流水=全程无盘口变化，无趋势意义 → 过滤
    const sorted = details.slice().sort((a, b) => +a.modifyTime - +b.modifyTime);
    const firstRec = sorted[0];
    const lastRec = sorted[sorted.length - 1];
    const pick = (rec: (typeof details)[number], preferFirst: boolean) => {
      const line = preferFirst
        ? (rec.firstDrawOdds ?? rec.drawOdds ?? 0)
        : (rec.drawOdds ?? rec.firstDrawOdds ?? 0);
      const home = preferFirst
        ? (rec.firstHomeOdds ?? rec.homeOdds)
        : (rec.homeOdds ?? rec.firstHomeOdds);
      const away = preferFirst
        ? (rec.firstAwayOdds ?? rec.awayOdds)
        : (rec.awayOdds ?? rec.firstAwayOdds);
      return { line, home, away };
    };
    items.push({
      company,
      first: pick(firstRec, true),
      now: pick(lastRec, false),
      steps: sorted.length,
      stopped: lastRec.isStopLive,
    });
  }
  return items;
}

/* ---------- 主流判定 + 让球买卖 ---------- */
export function asianSignals(
  flow: FlowItem[],
  opts: {
    home: string;
    away: string;
    goalLine?: number | null;
    score?: { home: number; away: number } | null;
  } = { home: '', away: '' }
): AsianSignal {
  const base: AsianSignal = {
    ok: true, v: 3, fMain: null, nMain: null, fMainTxt: '—', nMainTxt: '—',
    fWater: null, nWater: null, fCnt: 0, nCnt: 0, total: flow.length,
    mv: '—', dom: null, domLabel: '—', domDesc: '', settleLine: 0, settleSide: '—',
    expText: null, settleRes: null, expHit: null,
    gl: opts.goalLine ?? null, glTxt: '—', glBuy: null, glActual: null, glHit: null,
    rel: null, officialDir: null,
    quads: { Q1: 0, Q2: 0, Q3: 0, Q4: 0, M1: 0, M2: 0, M0: 0 }, flipN: 0,
  };
  if (!flow.length) return { ...base, ok: false, error: '无有效流水（全部公司无盘口变化或数据缺失）' };

  /* 1. 初盘/临盘市场主流：档位众数 + 水位均值 + 家数 */
  const fCnt: Record<string, number> = {}, nCnt: Record<string, number> = {};
  const fW: Record<string, { h: number; a: number; hn: number; an: number }> = {};
  const nW: Record<string, { h: number; a: number; hn: number; an: number }> = {};
  for (const it of flow) {
    const fl = String(it.first.line ?? 0), nl = String(it.now.line ?? 0);
    fCnt[fl] = (fCnt[fl] ?? 0) + 1;
    nCnt[nl] = (nCnt[nl] ?? 0) + 1;
    (fW[fl] ??= { h: 0, a: 0, hn: 0, an: 0 });
    (nW[nl] ??= { h: 0, a: 0, hn: 0, an: 0 });
    if (!isBad(it.first.home)) { fW[fl].h += it.first.home!; fW[fl].hn++; }
    if (!isBad(it.first.away)) { fW[fl].a += it.first.away!; fW[fl].an++; }
    if (!isBad(it.now.home)) { nW[nl].h += it.now.home!; nW[nl].hn++; }
    if (!isBad(it.now.away)) { nW[nl].a += it.now.away!; nW[nl].an++; }
  }
  const fMain = +Object.entries(fCnt).sort((a, b) => b[1] - a[1])[0][0];
  const nMain = +Object.entries(nCnt).sort((a, b) => b[1] - a[1])[0][0];
  const avg = (w: typeof fW[string]) => ({
    h: w.hn ? +(w.h / w.hn).toFixed(2) : null,
    a: w.an ? +(w.a / w.an).toFixed(2) : null,
  });
  const fMainW = avg(fW[String(fMain)]);
  const nMainW = avg(nW[String(nMain)]);

  /* 1.5 每家公司行为 → 四象限家数分布（SVG 图用：升/降/稳 × 让球方水位降/升/平） */
  const QUAD_DIST: Record<string, number> = { Q1: 0, Q2: 0, Q3: 0, Q4: 0, M1: 0, M2: 0, M0: 0 };
  let flipN = 0;
  for (const it of flow) {
    const f = it.first.line ?? 0, nw = it.now.line ?? 0;
    const fA = Math.abs(f), nA = Math.abs(nw);
    let m2: string;
    if (fA !== nA) m2 = nA > fA ? '升盘' : '降盘';
    else if (f !== nw) m2 = '换边';
    else m2 = '稳盘';
    if (m2 === '换边') { flipN++; continue; }
    const dir = f !== 0 ? f : nw;
    const side = dir > 0 ? 'home' : 'away';
    const w0 = it.first[side], w1 = it.now[side];
    let wv = '平';
    if (w0 != null && w1 != null && !isBad(w0) && !isBad(w1)) {
      const dw = w1 - w0;
      if (dw <= -0.02) wv = '降水';
      else if (dw >= 0.02) wv = '升水';
    }
    const q = QUAD_MAP[`${m2}|${wv}`] ?? 'M0';
    QUAD_DIST[q] = (QUAD_DIST[q] ?? 0) + 1;
  }

  /* 2. 主流判定：初盘主流 → 临盘主流（升/降/稳/换边 + 让球方水位降/升/平 → 象限） */
  const fa = Math.abs(fMain), na = Math.abs(nMain);
  let mv: string;
  if (fMain * nMain < 0) mv = '换边';
  else if (fa !== na) mv = na > fa ? '升盘' : '降盘';
  else mv = '稳盘';
  let dom: string | null = null;
  if (mv !== '换边') {
    const side = fMain !== 0 ? (fMain > 0 ? 'home' : 'away') : (nMain > 0 ? 'home' : 'away');
    const w0 = side === 'home' ? fMainW.h : fMainW.a;
    const w1 = side === 'home' ? nMainW.h : nMainW.a;
    let wv = '平';
    if (w0 != null && w1 != null && !isBad(w0) && !isBad(w1)) {
      const dw = w1 - w0;
      if (dw <= -0.02) wv = '降水';
      else if (dw >= 0.02) wv = '升水';
    }
    dom = QUAD_MAP[`${mv}|${wv}`] ?? 'M0';
  }
  const domDesc = mv === '换边'
    ? `${lineTxt(fMain)} → ${lineTxt(nMain)}（换边·让球方易主）`
    : `${lineTxt(fMain)} → ${lineTxt(nMain)}（${mv}${dom === 'M0' ? '' : ''}）`;

  /* 3. 结算盘口 + 亚盘预期（方向不依赖赛果；命中验证依赖赛果） */
  const settleLine = !dom ? fMain : (nMain !== 0 ? nMain : fMain);
  const d = opts.score ? opts.score.home - opts.score.away : null;
  const settleRes = d == null ? null : (() => {
    if (settleLine > 0) { if (d > settleLine) return '赢'; if (d === settleLine) return '走'; return '输'; }
    if (settleLine < 0) { if (d < settleLine) return '赢'; if (d === settleLine) return '走'; return '输'; }
    return d > 0 ? '主胜' : d < 0 ? '客胜' : '平';
  })();
  const favIsHome = settleLine > 0;
  const favName = favIsHome ? opts.home : opts.away;
  let expText: string | null = null;
  let expWin: string | null = null;
  let expHit: boolean | null = null;
  // 预期方向：只看判定（未开赛也给方向）；格式「态度 → 结果」
  if (dom === 'Q1') { expText = `看好${favName} → 赢盘`; expWin = '赢'; }
  else if (dom && ['Q2', 'Q3', 'Q4'].includes(dom)) { expText = `看衰${favName} → 输盘`; expWin = '输'; }
  else if (!dom) { expText = `换边：看衰初盘让球方${favName} → 输盘`; expWin = '输'; }
  else if (dom === 'M1') { expText = `温和流入：资金小步买${favName}，盘口未动（弱信号，偏${favName}赢盘）`; expWin = '赢'; }
  else if (dom === 'M2') { expText = `温和流出：资金小步撤${favName}，盘口未动（弱信号，偏${favName}输盘）`; expWin = '输'; }
  else if (dom === 'M0') { expText = '盘口水位平稳，市场无态度'; }
  // 命中验证：需要赛果
  if (expWin && d != null) expHit = settleRes === '走' ? null : settleRes === expWin;

  /* 4. 竞彩让球玩法：亚盘推导主队态度 → 买卖方向（不读官方赔率概率；买卖不依赖赛果） */
  const gl = opts.goalLine ?? null;
  const glTxt = gl == null ? '—' : gl > 0 ? `主受让${gl}` : gl < 0 ? `主让${-gl}` : '平手';
  let homeStrong: boolean | null = null;
  if (dom === null) homeStrong = favIsHome ? false : true;          // 换边=看衰初盘让球方
  else if (dom === 'Q1') homeStrong = favIsHome;                    // 强看好让球方
  else if (['Q2', 'Q3', 'Q4'].includes(dom)) homeStrong = favIsHome ? false : true; // 看衰让球方
  else if (dom === 'M1') homeStrong = favIsHome;                    // 稳盘+让球方降水=资金小步买让球方（弱看好）
  else if (dom === 'M2') homeStrong = favIsHome ? false : true;     // 稳盘+让球方升水=资金小步撤让球方（弱看衰）
  let glBuy: string | null = null, glActual: string | null = null, glHit: boolean | null = null;
  if (gl != null && homeStrong != null) {
    glBuy = homeStrong ? '让主胜/让平' : '让平/让负';
    if (d != null) {   // 让球后实际与命中：需要赛果
      const dg = d + gl;
      glActual = dg > 0 ? '主胜' : dg < 0 ? '客胜' : '平';
      glHit = homeStrong ? glActual !== '客胜' : glActual !== '主胜';
    }
  }

  /* 5. 官方 vs 市场深度关系 */
  const asSide = settleLine > 0 ? '主' : settleLine < 0 ? '客' : null;
  const glSide = gl != null ? (gl < 0 ? '主' : gl > 0 ? '客' : null) : null;
  let rel: string | null = null;
  if (asSide && glSide && asSide === glSide) {
    const gd = Math.abs(gl!), ad = Math.abs(settleLine);
    if (Math.abs(gd - ad) < 0.01) rel = '持平';
    else rel = gd > ad ? '强力信号' : '一般信号';
  } else if (asSide && glSide) rel = '方向相反';

  return {
    ...base,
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
