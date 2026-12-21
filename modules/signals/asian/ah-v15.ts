/**
 * ah-v15.ts —— AH-V15「波动率补偿」亚盘模型（Volatility-Adjusted）
 *
 * 设计背景（用户归因）：V14 用 Shift = End - Start 衡量盘口位移，抹杀了机构
 * 「频繁反复试探（测水赛）」的真实动作——震荡本身是风险而非方向。
 * V15 只抓「机构盘口钉死 + 水位极限下压」的低频共识场次，剔除 90% 试盘干扰。
 *
 * 核心逻辑：
 *   1) 震荡过滤（Volatility Filter）：临场窗口内 line 不同值数 > 2 → TRAP_VOLATILITY（弃权）
 *   2) 最终锚点法（Final Anchor）：只取开赛前 windowHours 内的变化，舍弃陈旧数据
 *   3) 水位斜率检测（Water Slope）：窗口起点→临场 的水位变动
 *   4) 核心判定：盘口钉死（isStubborn）+ 主/客水极限下压（drop≥0.12 且水≤0.88）
 *      → SSS_STUBBORN_STRENGTH 上盘（主胜）/ 下盘（客不败）
 *
 * 多公司共识：优先级 Macau(1) > Bet365(8) > 其他(平博47/利记31/香港马48/威廉希尔9)
 *   ——不取均值（均值抹杀澳彩定盘信号）；按优先级取第一个非 IDLE 信号
 */
import type { AhChange } from '../../source/handicap-detail.js';

export type AhV15Level =
  | 'SSS_STUBBORN_STRENGTH' // 盘口钉死+水位极限下压（上下盘）
  | 'TRAP_VOLATILITY'       // 震荡盘（测水赛），弃权
  | 'IDLE';

export interface AhV15Result {
  prediction: string; // 上盘（主胜）/ 下盘（客不败）/ 观望 / 震荡风险
  level: AhV15Level;
  info?: string;
  /** 窗口内盘口不同值数（震荡率） */
  lineVol: number;
  /** 是否盘口钉死 */
  stubborn: boolean;
  /** 主水变化（窗口起点→临场） */
  homeDrop: number;
  /** 客水变化 */
  awayDrop: number;
}

export interface V15Options {
  /** 临场窗口（小时），默认 12 */
  windowHours?: number;
  /** 震荡阈值：窗口内 line 不同值数超过此值 → TRAP_VOLATILITY，默认 2 */
  lineVolMax?: number;
  /** 水位下压阈值，默认 0.12 */
  dropMin?: number;
  /** 水位上限（判定极限下压），默认 0.88 */
  levelMax?: number;
  /** 开赛时间（ISO/字符串），作窗口锚点；缺省用 pre 最后一条时间 */
  kickoff?: string | null;
}

const DEFAULT: Required<V15Options> = { windowHours: 12, lineVolMax: 2, dropMin: 0.12, levelMax: 0.88, kickoff: null };

function ts(s: string): number {
  const t = new Date(String(s).replace(/-/g, '/')).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * 单公司 V15 判定
 * @param pre 赛前流水（正序：初盘→临场）
 */
export function quantAsianSniperV15(pre: AhChange[], opts: V15Options = {}): AhV15Result {
  const o = { ...DEFAULT, ...opts };
  const empty = { prediction: '观望', level: 'IDLE' as AhV15Level, lineVol: 0, stubborn: false, homeDrop: 0, awayDrop: 0 };
  if (!pre || pre.length < 3) return empty;
  // 窗口锚点：开赛时间优先，否则最后一条 pre 时间
  const anchor = ts(o.kickoff ?? '') || ts(pre[pre.length - 1].time);
  if (!anchor) return empty;
  const start = anchor - o.windowHours * 3600 * 1000;
  const recent = pre.filter((p) => { const t = ts(p.time); return t >= start && t <= anchor; });
  if (recent.length < 2) return empty;

  // 震荡过滤：窗口内 line 不同值数
  const uniqueLines = [...new Set(recent.map((p) => p.line))];
  const lineVol = uniqueLines.length;
  if (lineVol > o.lineVolMax) {
    return {
      prediction: '震荡风险', level: 'TRAP_VOLATILITY', info: `临场 ${o.windowHours}h 盘口跳动 ${lineVol} 档（测水赛，弃权）`,
      lineVol, stubborn: false, homeDrop: 0, awayDrop: 0,
    };
  }

  // 最终锚点：窗口起点 vs 临场
  const first = recent[0];
  const latest = recent[recent.length - 1];
  const stubborn = latest.line === first.line;
  const homeDrop = (first.home ?? 0) - (latest.home ?? 0);
  const awayDrop = (first.away ?? 0) - (latest.away ?? 0);
  const lh = latest.home ?? 0, la = latest.away ?? 0;

  // 盘口钉死 + 主水极限下压 → 上盘（主胜）
  if (stubborn && homeDrop >= o.dropMin && lh <= o.levelMax) {
    return {
      prediction: '上盘（主胜）', level: 'SSS_STUBBORN_STRENGTH',
      info: `盘口持平(${latest.lineText})，主水 ${(first.home ?? 0).toFixed(2)}→${lh.toFixed(2)}（-${homeDrop.toFixed(2)}）极限下压`,
      lineVol, stubborn, homeDrop, awayDrop,
    };
  }
  // 盘口钉死 + 客水极限下压 → 下盘（客不败）
  if (stubborn && awayDrop >= o.dropMin && la <= o.levelMax) {
    return {
      prediction: '下盘（客不败）', level: 'SSS_STUBBORN_STRENGTH',
      info: `盘口持平(${latest.lineText})，客水 ${(first.away ?? 0).toFixed(2)}→${la.toFixed(2)}（-${awayDrop.toFixed(2)}）极限下压`,
      lineVol, stubborn, homeDrop, awayDrop,
    };
  }
  return { ...empty, lineVol, stubborn, homeDrop, awayDrop };
}

/** 多公司优先级（Macau > Bet365 > 其他） */
export const V15_PRIORITY = [1, 8, 47, 31, 48, 9];

/**
 * 多公司共识入口：按优先级取第一个非 IDLE 信号（不取均值）
 * @param companies .train/titan 聚合结构 { cid: { pre, ... } }
 * @returns { result, companyId, company } 无信号返回 IDLE
 */
export function consensusV15(
  companies: Record<string, { pre: AhChange[] }>,
  opts: V15Options = {}
): { result: AhV15Result; companyId: number; company: string } | { result: AhV15Result; companyId: null; company: string } {
  const NAMES = { 1: '澳彩', 8: 'Bet365', 47: '平博', 31: '利记', 48: '香港马会', 9: '威廉希尔' };
  // 先看整体震荡：任一家 TRAP_VOLATILITY 且其余无信号 → 整体震荡风险
  const results: { cid: number; r: AhV15Result }[] = [];
  for (const cid of V15_PRIORITY) {
    const c = companies[String(cid)];
    if (!c?.pre?.length) continue;
    const r = quantAsianSniperV15(c.pre, opts);
    results.push({ cid, r });
  }
  // 优先级取第一个非 IDLE（TRAP_VOLATILITY 视为"有观点"的弃权——若高优先级公司震荡，低优先级钉死，以钉死为准）
  for (const { cid, r } of results) {
    if (r.level === 'SSS_STUBBORN_STRENGTH') {
      return { result: r, companyId: cid, company: (NAMES as Record<number, string>)[cid] ?? String(cid) };
    }
  }
  for (const { cid, r } of results) {
    if (r.level === 'TRAP_VOLATILITY') {
      return { result: r, companyId: cid, company: (NAMES as Record<number, string>)[cid] ?? String(cid) };
    }
  }
  return { result: { prediction: '观望', level: 'IDLE', lineVol: 0, stubborn: false, homeDrop: 0, awayDrop: 0 }, companyId: null, company: '—' };
}
