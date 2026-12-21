/**
 * ah-v17.ts —— AH-V17「双轨制 · 机构权重联动」（Double-Engine Consensus）
 *
 * 轨道 A（SSR，死守 81%）：Bet365 盘口钉死 + 24h 降水≥0.10 + 临场主水≤0.80 → 上盘
 * 轨道 B（SR，扩容双庄共识）：Bet365 钉死 + 365 降水≥0.07 + 平博降水≥0.07 + 365 主水<0.88 → 上盘
 *   设计：双庄同步降水的信息熵抵消 0.03 水位让利；目标胜率 70-75%，跌破 65% 弃用
 *
 * 可选欧赔过滤（用户附加任务）：euShift > 0.3（欧赔主胜大幅变动而亚盘不动）→ 欧赔信息含量 > 亚盘，跳过
 *
 * 精英名单：用户定稿 15 联赛（英超/西甲/德甲/意甲/法甲/葡超/巴西甲/俄超/日职/阿甲/比甲/英冠/瑞典超/中超/美职联）
 */
import type { AhChange } from '../../source/handicap-detail.js';
import { ELITE_MAINSTREAM, isEliteMainstream } from './ah-v16.js';

export type AhV17Level =
  | 'SSR_B365_SNIPER'  // 轨道 A：极致精准（81%）
  | 'SR_DUAL_CONSENSUS' // 轨道 B：双庄共识（目标 70-75%）
  | 'IDLE';

export interface AhV17Result {
  prediction: string;
  level: AhV17Level;
  info?: string;
  b365Drop: number;
  pinDrop: number;
  currentWater: number;
  lineFixed: boolean;
  euShift: number | null;
}

export interface V17Options {
  windowHours?: number;
  tolerance?: number;
  /** 轨道 A：降水阈值 */
  sniperDrop?: number;
  /** 轨道 A：超压红线 */
  sniperMax?: number;
  /** 轨道 B：单庄降水阈值 */
  dualDrop?: number;
  /** 轨道 B：水位上限 */
  dualMax?: number;
  /** 轨道 B：双庄所需家数 */
  dualCount?: number;
  /** 欧赔过滤阈值（主胜赔率变化绝对值超过此值 → IDLE；null 关闭） */
  euShiftMax?: number | null;
  /** 欧赔主胜赔率相对初盘的变动（由调用方注入，用于欧赔异动过滤） */
  euShift?: number | null;
  kickoff?: string | null;
}

const DEFAULTS: Required<Omit<V17Options, 'euShiftMax' | 'euShift' | 'kickoff'>> & Pick<V17Options, 'euShiftMax' | 'euShift' | 'kickoff'> = {
  windowHours: 24, tolerance: 2, sniperDrop: 0.10, sniperMax: 0.80,
  dualDrop: 0.07, dualMax: 0.88, dualCount: 2, euShiftMax: null, euShift: null, kickoff: null,
};

function ts(s: string): number {
  const t = new Date(String(s).replace(/-/g, '/')).getTime();
  return Number.isFinite(t) ? t : 0;
}

/** 取 24h 前锚点（窗口内时间最大点；退化取 ≤hi 最大点） */
function dayAgoPoint(pre: AhChange[], anchor: number, windowHours: number, tolerance: number): AhChange | null {
  const lo = anchor - (windowHours + tolerance) * 3600 * 1000;
  const hi = anchor - (windowHours - tolerance) * 3600 * 1000;
  const inW = pre.filter((p) => { const t = ts(p.time); return t && t >= lo && t <= hi; });
  if (inW.length) return inW[inW.length - 1];
  return [...pre].reverse().find((p) => { const t = ts(p.time); return t && t <= hi; }) ?? null;
}

/**
 * V17 双轨判定（companies 为聚合结构 { cid: { pre } }）
 * @param euShift 该场欧赔主胜 shift（可选，> euShiftMax 则跳过）
 */
export function quantAsianSniperV17(
  companies: Record<string, { pre?: AhChange[] }>,
  leagueName: string,
  opts: V17Options = {}
): AhV17Result {
  const o = { ...DEFAULTS, ...opts };
  const base: AhV17Result = { prediction: '观望', level: 'IDLE', b365Drop: 0, pinDrop: 0, currentWater: 0, lineFixed: false, euShift: null };
  if (!isEliteMainstream(leagueName)) return { ...base, info: '非精英市场跳过' };
  // 欧赔过滤：欧赔大幅变动（信息含量 > 亚盘）→ 跳过
  if (o.euShiftMax != null && opts.euShift != null && Math.abs(opts.euShift) > o.euShiftMax) {
    return { ...base, euShift: opts.euShift, info: `欧赔异动 ${opts.euShift.toFixed(2)} > ${o.euShiftMax} 跳过` };
  }
  const b365 = companies['8'] ?? companies['281'];
  const pin = companies['47'];
  if (!b365?.pre || b365.pre.length < 5) return { ...base, info: '365 数据缺失' };

  const anchor = ts(o.kickoff ?? '') || ts(b365.pre[b365.pre.length - 1].time);
  if (!anchor) return { ...base, info: '时间缺失' };
  const bD = dayAgoPoint(b365.pre, anchor, o.windowHours, o.tolerance);
  if (!bD) return { ...base, info: '365 24h 锚点缺失' };
  const bL = b365.pre[b365.pre.length - 1];

  const b365Drop = (bD.home ?? 0) - (bL.home ?? 0);
  const currentWater = bL.home ?? 0;
  const lineFixed = bL.line === bD.line;
  const euShift = opts.euShift ?? null;

  // 轨道 A：SSR 强力狙击（钉死 + 降水≥0.10 + 水≤0.80）——只需 Bet365，不依赖平博
  if (lineFixed && b365Drop >= o.sniperDrop && currentWater <= o.sniperMax) {
    return {
      prediction: '上盘（主胜）', level: 'SSR_B365_SNIPER',
      info: `核心狙击：365 钉死(${bL.lineText}) 24h 降水 ${b365Drop.toFixed(2)} 压至 ${currentWater.toFixed(2)}`,
      b365Drop, pinDrop: 0, currentWater, lineFixed, euShift,
    };
  }
  // 轨道 B：SR 双庄共识（365+平博 同时降水≥0.07，365 水<0.88）——需要平博
  const pD = pin?.pre ? dayAgoPoint(pin.pre, anchor, o.windowHours, o.tolerance) : null;
  if (!pD) return { ...base, b365Drop, pinDrop: 0, currentWater, lineFixed, euShift, info: '平博 24h 锚点缺失' };
  const pL = pin!.pre![pin!.pre!.length - 1];
  const pinDrop = (pD.home ?? 0) - (pL.home ?? 0);
  if (lineFixed && b365Drop >= o.dualDrop && pinDrop >= o.dualDrop && currentWater < o.dualMax) {
    return {
      prediction: '上盘（主胜）', level: 'SR_DUAL_CONSENSUS',
      info: `双庄联动：365 降${b365Drop.toFixed(2)} + 平博降${pinDrop.toFixed(2)}，365 水 ${currentWater.toFixed(2)}`,
      b365Drop, pinDrop, currentWater, lineFixed, euShift,
    };
  }
  return { ...base, b365Drop, pinDrop, currentWater, lineFixed, euShift };
}
