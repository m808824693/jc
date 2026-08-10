/**
 * 欧赔走势信号（signals/odds/trend）
 *
 * 输入：NormalizedTrend
 * 输出：初盘→最新 隐含概率移动——"钱往哪边流"。
 *   - 方向：概率上升最多的方向（看好）
 *   - 幅度：ΔP（百分比点）
 *   - 同向率：多少家公司同向移动
 *   - 强度：幅度 × 同向率 分级
 *   - fuzzy：前两方向移动差距过小 = 方向模糊
 */
import type { NormalizedTrend } from "../../source/scheme/trend.schema.js";
import { impliedProb, mean, type Dir3 } from "../shared/stats.js";

export interface TrendSignal {
  /** 概率上升最多的方向（= 市场相对看好的方向） */
  dir: Dir3;
  /** 该方向隐含概率平均移动（百分点，正=上升） */
  delta_p: number;
  /** 该方向概率上升（>0.2pct）的公司占比（0~1） */
  same_rate: number;
  /** 强度：强/中/弱 */
  strength: "强" | "中" | "弱";
  /** 方向模糊：前两方向移动差距 < 0.3pct */
  fuzzy: boolean;
  /** 三方向平均移动（主/平/客，百分点） */
  mov: Record<Dir3, number>;
  /** 头部公司（major）是否同向看好该方向 */
  head_same: boolean;
}

/** 走势强度阈值：ΔP≥3pct 且 同向率≥60% → 强；ΔP<1.2pct 或 同向率<35% → 弱 */
export const STRONG_DP = 3;
export const STRONG_RATE = 0.6;
export const WEAK_DP = 1.2;
export const WEAK_RATE = 0.35;
/** 方向模糊判定：前两方向移动差 < 0.3pct */
export const FUZZY_GAP = 0.3;

/**
 * 计算走势信号。
 * @param trend titan007 标准化欧赔走势
 * @param majorOnly 头部公司口径（默认 true）
 */
export function trendSignal(trend: NormalizedTrend, majorOnly = true): TrendSignal {
  const comps = trend.companies.filter((c) => c.init && c.latest);
  const pool = majorOnly ? comps.filter((c) => c.major) : comps;
  const use = pool.length ? pool : comps;

  const dP: Record<Dir3, number[]> = { 主胜: [], 平: [], 客胜: [] };
  for (const c of use) {
    const pi = impliedProb(c.init);
    const pl = impliedProb(c.latest);
    dP.主胜.push(pl.h - pi.h);
    dP.平.push(pl.d - pi.d);
    dP.客胜.push(pl.a - pi.a);
  }
  const mov: Record<Dir3, number> = {
    主胜: +mean(dP.主胜).toFixed(2),
    平: +mean(dP.平).toFixed(2),
    客胜: +mean(dP.客胜).toFixed(2),
  };
  const ranked = (Object.entries(mov) as [Dir3, number][]).sort((a, b) => b[1] - a[1]);
  const dir = ranked[0][0];
  const deltaP = ranked[0][1];
  const fuzzy = Math.abs(ranked[0][1] - ranked[1][1]) < FUZZY_GAP;

  const upN = dP[dir].filter((v) => v > 0.2).length;
  const sameRate = use.length ? upN / use.length : 0;

  let strength: TrendSignal["strength"];
  const absP = Math.abs(deltaP);
  if (absP >= STRONG_DP && sameRate >= STRONG_RATE) strength = "强";
  else if (absP < WEAK_DP || sameRate < WEAK_RATE) strength = "弱";
  else strength = "中";

  // 头部公司是否同向
  const majPool = comps.filter((c) => c.major);
  const useHead = majPool.length ? majPool : comps;
  let headDelta = 0;
  for (const c of useHead) {
    const pi = impliedProb(c.init);
    const pl = impliedProb(c.latest);
    headDelta += dir === "主胜" ? pl.h - pi.h : dir === "客胜" ? pl.a - pi.a : pl.d - pi.d;
  }
  const headSame = headDelta > 0;

  return {
    dir,
    delta_p: +deltaP.toFixed(2),
    same_rate: +(sameRate * 100).toFixed(0) / 100,
    strength,
    fuzzy,
    mov,
    head_same: headSame,
  };
}
