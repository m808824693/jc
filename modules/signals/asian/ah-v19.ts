/**
 * ah-v19.ts —— AH-V19「弹性波段」模型（Frequency Boost Edition）
 *
 * 分层交易（Tiered Trading）——频率瓶颈不靠放宽参数（毁胜率），靠引入新维度（欧亚联动）：
 *
 * Tier 1 核武层（80%+，重仓，低频）：
 *   SSR_SNIPER：Bet365 盘口 24h 钉死 + 降水≥0.10 + 临场主水≤0.80 → 买入主队（上盘）
 *
 * Tier 2 战术层（65-70% 目标，跑流水）——欧亚联动互补：
 *   SR_EU_FLOW：亚盘微动（|line 差|≤0.05）+ 欧赔主胜赔率上升≥0.15（概率坍塌）→ 博冷客队
 *   SR_MIRROR：亚盘降盘（line 走低）+ 主水反弹≥1.00（假降盘真诱多）→ 博冷客队
 *
 * 精英名单：用户定稿 15 联赛
 */
import type { AhChange } from '../../source/handicap-detail.js';
import { isEliteMainstream } from './ah-v16.js';

export type AhV19Level =
  | 'SSR_SNIPER'    // Tier1 核武：买入主队
  | 'SR_EU_FLOW'    // Tier2a 欧亚联动：博冷客队
  | 'SR_MIRROR'     // Tier2b 假降盘诱多：博冷客队
  | 'IDLE';

export interface AhV19Result {
  prediction: string;
  level: AhV19Level;
  info?: string;
  waterDrop: number;
  currentWater: number;
  lineDelta: number;
  euHShift: number | null;
  lineFixed: boolean;
}

export interface V19Options {
  windowHours?: number;
  tolerance?: number;
  /** Tier1 降水阈值 */
  sniperDrop?: number;
  /** Tier1 超压红线 */
  sniperMax?: number;
  /** Tier2a 亚盘微动阈值 */
  lineTol?: number;
  /** Tier2a 欧赔主胜升水阈值 */
  euShiftMin?: number;
  /** Tier2b 主水反弹阈值 */
  mirrorMin?: number;
  kickoff?: string | null;
}

const DEFAULTS: Required<Omit<V19Options, 'kickoff'>> & Pick<V19Options, 'kickoff'> = {
  windowHours: 24, tolerance: 2, sniperDrop: 0.10, sniperMax: 0.80,
  lineTol: 0.05, euShiftMin: 0.15, mirrorMin: 1.00, kickoff: null,
};

function ts(s: string): number {
  const t = new Date(String(s).replace(/-/g, '/')).getTime();
  return Number.isFinite(t) ? t : 0;
}

function dayAgoPoint(pre: AhChange[], anchor: number, windowHours: number, tolerance: number): AhChange | null {
  const lo = anchor - (windowHours + tolerance) * 3600 * 1000;
  const hi = anchor - (windowHours - tolerance) * 3600 * 1000;
  const inW = pre.filter((p) => { const t = ts(p.time); return t && t >= lo && t <= hi; });
  if (inW.length) return inW[inW.length - 1];
  return [...pre].reverse().find((p) => { const t = ts(p.time); return t && t <= hi; }) ?? null;
}

/** 欧赔主胜赔率变化均值（升=主队被看衰）；兼容 cleanEu 对象（含 companies）与裸数组 */
export function euHomeShift(euCompanies: { companies?: { init?: { h?: number }; latest?: { h?: number } }[] } | { init?: { h?: number }; latest?: { h?: number } }[] | undefined): number | null {
  const cs = (Array.isArray(euCompanies) ? euCompanies : (euCompanies?.companies ?? [])).filter((c) => c.init?.h != null && c.latest?.h != null);
  if (cs.length < 3) return null;
  let si = 0, sl = 0;
  for (const c of cs) { si += Number(c.init!.h); sl += Number(c.latest!.h); }
  return sl / cs.length - si / cs.length;
}

/**
 * V19 三档判定
 * @param companies 聚合结构 { cid: { pre } }
 * @param euCompanies 该场欧赔 companies（含 init/latest）
 */
export function quantAsianSniperV19(
  companies: Record<string, { pre?: AhChange[] }>,
  euCompanies: { init?: { h?: number }; latest?: { h?: number } }[],
  leagueName: string,
  opts: V19Options = {}
): AhV19Result {
  const o = { ...DEFAULTS, ...opts };
  const base: AhV19Result = { prediction: '观望', level: 'IDLE', waterDrop: 0, currentWater: 0, lineDelta: 0, euHShift: null, lineFixed: false };
  if (!isEliteMainstream(leagueName)) return { ...base, info: '非精英市场跳过' };
  const b365 = companies['8'] ?? companies['281'];
  if (!b365?.pre || b365.pre.length < 5) return { ...base, info: '365 样本不足' };
  const anchor = ts(o.kickoff ?? '') || ts(b365.pre[b365.pre.length - 1].time);
  if (!anchor) return { ...base, info: '时间缺失' };
  const dayAgo = dayAgoPoint(b365.pre, anchor, o.windowHours, o.tolerance);
  if (!dayAgo) return { ...base, info: '24h 锚点缺失' };
  const latest = b365.pre[b365.pre.length - 1];
  const waterDrop = (dayAgo.home ?? 0) - (latest.home ?? 0);
  const currentWater = latest.home ?? 0;
  const lineDelta = Math.abs((latest.line ?? 0) - (dayAgo.line ?? 0));
  const lineFixed = (latest.line ?? null) !== null && latest.line === dayAgo.line;
  const euHShift = euHomeShift(euCompanies);

  // Tier 1 核武层：钉死 + 降水≥0.10 + 水≤0.80 → 买入主队
  if (lineFixed && waterDrop >= o.sniperDrop && currentWater <= o.sniperMax) {
    return {
      prediction: '买入主队（上盘）', level: 'SSR_SNIPER',
      info: `绝对核武：365 钉死(${latest.lineText}) 24h 降水 ${waterDrop.toFixed(2)} 压至 ${currentWater.toFixed(2)}`,
      waterDrop, currentWater, lineDelta, euHShift, lineFixed,
    };
  }
  // Tier 2a：亚盘微动 + 欧赔主胜升水≥0.15（概率坍塌）→ 博冷客队
  if (lineDelta <= o.lineTol && euHShift != null && euHShift >= o.euShiftMin) {
    return {
      prediction: '博冷（客队）', level: 'SR_EU_FLOW',
      info: `欧亚联动：亚盘滞后(线差 ${lineDelta.toFixed(2)})，欧赔主胜升 ${euHShift.toFixed(2)} 已先行崩塌`,
      waterDrop, currentWater, lineDelta, euHShift, lineFixed,
    };
  }
  // Tier 2b：降盘 + 主水反弹≥1.00（假降盘真诱多）→ 博冷客队
  if ((latest.line ?? 0) < (dayAgo.line ?? 0) && currentWater >= o.mirrorMin) {
    return {
      prediction: '博冷（客队）', level: 'SR_MIRROR',
      info: `假降盘真诱多：365 降盘 ${(dayAgo.line ?? 0).toFixed(2)}→${(latest.line ?? 0).toFixed(2)}，主水反升至 ${currentWater.toFixed(2)}`,
      waterDrop, currentWater, lineDelta, euHShift, lineFixed,
    };
  }
  return { ...base, waterDrop, currentWater, lineDelta, euHShift, lineFixed };
}
