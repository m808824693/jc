/**
 * ah-v16.ts —— AH-V16「Bet365 狙击手」模型（生产定稿版）
 *
 * 设计来源（用户 374 场回测结论）：
 *   - 多源共识在亚盘是噪音；Bet365 独立水位演变 = 全球最大资金池的真实风险对冲
 *   - 短线（12h 内）盘口处于波动状态，只有拉长到 24h 才能看到「机构从怀疑到坚定」
 *   - 只抓「Bet365 24h 降水 + 极限水位」的低频足迹；0.85-0.95 水位全是噪声
 *   - 开赛前 2h 降水多为平仓假信号 → 锚定 24h 窗口，不被临盘污染
 *
 * 决策层：
 *   SSR_B365_SNIPER  (80%) 24h 降水 ≥0.08 且临场主水 ≤0.80 → 上盘（主胜）
 *   SR_B365_COUNTER  (67%) 24h 主水不降反升 ≤-0.05 且临场主水 ≥1.05 → 下盘（客不败）
 *
 * 精英名单（用户给定，精简版）：
 *   英超/西甲/德甲/意甲/法甲/葡超/巴西甲/俄超/日职/阿甲/比甲/英冠/瑞典超/中超/美职联
 */
import type { AhChange } from '../../source/handicap-detail.js';

export type AhV16Level =
  | 'SSR_B365_SNIPER'  // 精英降水狙击（上盘/主胜）
  | 'SR_B365_COUNTER'  // 高水防守（下盘/客不败）
  | 'IDLE';

export interface AhV16Result {
  prediction: string;
  level: AhV16Level;
  info?: string;
  /** 24h 窗口降水幅度（主水） */
  waterDrop: number;
  /** 临场主水 */
  currentWater: number;
}

/** 精英主流联赛（用户定稿名单；includes 匹配，日职=日职联/日职乙） */
export const ELITE_MAINSTREAM = [
  '英超', '西甲', '德甲', '意甲', '法甲', '葡超', '巴西甲', '俄超', '日职',
  '阿甲', '比甲', '英冠', '瑞典超', '中超', '美职联',
];

export function isEliteMainstream(leagueName: string): boolean {
  return ELITE_MAINSTREAM.some((l) => String(leagueName || '').includes(l));
}

export interface V16Options {
  /** 找「24h 前」的容差（小时）：anchor - windowHours ± tolerance */
  windowHours?: number;
  tolerance?: number;
  /** 降水阈值（SSR），默认 0.08 */
  dropMin?: number;
  /** 超压红线（SSR），默认 0.80 */
  sniperMax?: number;
  /** 反升阈值（SR），默认 -0.05 */
  counterDrop?: number;
  /** 超诱红线（SR），默认 1.05 */
  counterMin?: number;
  /** pre 最小条数，默认 5 */
  minPoints?: number;
  /** 开赛时间（窗口锚点；缺省用 pre 末条） */
  kickoff?: string | null;
}

const DEFAULTS: Required<Omit<V16Options, 'kickoff'>> & Pick<V16Options, 'kickoff'> = {
  windowHours: 24, tolerance: 2, dropMin: 0.08, sniperMax: 0.80,
  counterDrop: -0.05, counterMin: 1.05, minPoints: 5, kickoff: null,
};

function ts(s: string): number {
  const t = new Date(String(s).replace(/-/g, '/')).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * 单公司（Bet365）V16 判定
 * @param pre Bet365 赛前流水（正序：初盘→临场）
 */
export function quantAsianSniperV16(pre: AhChange[], opts: V16Options = {}): AhV16Result {
  const o = { ...DEFAULTS, ...opts };
  const base: AhV16Result = { prediction: '观望', level: 'IDLE', waterDrop: 0, currentWater: 0 };
  if (!pre || pre.length < o.minPoints) return { ...base, info: `样本不足(${pre?.length ?? 0})` };
  const anchor = ts(o.kickoff ?? '') || ts(pre[pre.length - 1].time);
  if (!anchor) return { ...base, info: '时间缺失' };

  // 找「24h 前」的基准点：窗口 [anchor-(24+tol)h, anchor-(24-tol)h] 内取时间最大的点（最接近 24h 前）
  const lo = anchor - (o.windowHours + o.tolerance) * 3600 * 1000;
  const hi = anchor - (o.windowHours - o.tolerance) * 3600 * 1000;
  const inWindow = pre.filter((p) => { const t = ts(p.time); return t && t >= lo && t <= hi; });
  // 窗口无点则退化：取「24h 前最早」= 最后一个 ≤ hi 的点
  const dayAgo = inWindow.length
    ? inWindow[inWindow.length - 1]
    : [...pre].reverse().find((p) => { const t = ts(p.time); return t && t <= hi; }) ?? null;
  if (!dayAgo) return { ...base, info: '24h 窗口缺失' };
  const latest = pre[pre.length - 1];
  const waterDrop = (dayAgo.home ?? 0) - (latest.home ?? 0);
  const currentWater = latest.home ?? 0;

  // [SSR] 精英降水狙击：盘口钉死（24h 内 line 不变）+ 24h 降水 ≥0.08 且临场主水 ≤0.80 → 上盘（主胜）
  // 盘口钉死是必要前提（V15 验证：无钉死仅 41.9%，有钉死 80%）
  const stubborn = latest.line === dayAgo.line;
  if (stubborn && waterDrop >= o.dropMin && currentWater <= o.sniperMax) {
    return {
      prediction: '上盘（主胜）', level: 'SSR_B365_SNIPER',
      info: `Bet365 24h 盘口钉死(${latest.lineText}) 降水 ${waterDrop.toFixed(2)}（${(dayAgo.home ?? 0).toFixed(2)}→${currentWater.toFixed(2)}），压制至 ${currentWater.toFixed(2)} 超压区`,
      waterDrop, currentWater,
    };
  }
  // [SR] 高水防守：盘口钉死 + 主水不降反升且 ≥1.05 → 下盘（客不败）
  if (stubborn && waterDrop <= o.counterDrop && currentWater >= o.counterMin) {
    return {
      prediction: '下盘（客不败）', level: 'SR_B365_COUNTER',
      info: `Bet365 盘口钉死(${latest.lineText}) 主水反升 ${waterDrop.toFixed(2)} 至 ${currentWater.toFixed(2)} 超诱区`,
      waterDrop, currentWater,
    };
  }
  return { ...base, waterDrop, currentWater };
}

/** Bet365 亚盘 companyId=8；兼容欧赔体系 id=281 */
export function pickBet365(companies: Record<string, { pre?: AhChange[] }>): { pre?: AhChange[] } | null {
  return companies['8'] ?? companies['281'] ?? null;
}

/**
 * V16 入口：精英过滤 → Bet365 → 判定
 * @param companies .train/titan 聚合结构 { cid: { pre } }
 */
export function quantAsianV16(
  companies: Record<string, { pre?: AhChange[] }>,
  leagueName: string,
  opts: V16Options = {}
): AhV16Result {
  if (!isEliteMainstream(leagueName)) return { prediction: '非精英市场跳过', level: 'IDLE', waterDrop: 0, currentWater: 0 };
  const b365 = pickBet365(companies);
  if (!b365?.pre) return { prediction: '无 Bet365 数据', level: 'IDLE', waterDrop: 0, currentWater: 0 };
  return quantAsianSniperV16(b365.pre, opts);
}
