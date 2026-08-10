/**
 * 欧赔可信度评分 + 三档判定（signals/odds/score）
 *
 * 评分 = 市场共识方向的"可信度"打分（0~100，极端信号打架可到负值）：
 *   共识概率 pCons：≥56% +40 | 45-56% +25 | <45% +10
 *   spread：≥37 +25 | 17-37 +15 | <17 +5
 *   走势方向：与共识同向 强+20/中+12/弱+5；模糊 +2；背离 强-35/中-20/弱-8
 *   临场演化：收敛 +8 | 分化 -8 | 平稳 0
 *   共识方向被抬价（凯利>1）：-10 | 无 +5
 *
 * 三档判定（阈值可配）：
 *   共识 < CONS_THRESHOLD（默认 45%）→ 可疑（市场无方向）
 *   共识 ≥ 阈值 且 评分 ≥ 60 → 稳（市场看好且打出）
 *   共识 ≥ 阈值 且 评分 < 60 → 爆冷（市场看好但打不出概率高，建议放弃）
 */
import type { NormalizedTrend } from "../../source/scheme/trend.schema.js";
import { consensusSignal } from "./consensus.js";
import { trendSignal } from "./trend.js";
import { impliedProb, stddev, type Dir3 } from "../shared/stats.js";

export type Tier = "稳" | "爆冷" | "可疑";

export interface ScoreSignal {
  /** 评分（-∞~100+） */
  score: number;
  /** 三档 */
  tier: Tier;
  /** 共识方向 */
  cons: Dir3;
  /** 共识方向隐含概率（%） */
  cons_prob: number;
  /** 判定阈值（当前 45%） */
  cons_threshold: number;
  /** 评分明细（各因子贡献） */
  breakdown: {
    prob: number;
    spread: number;
    trend: number;
    evo: number;
    over1: number;
  };
}

/** 三档判定共识阈值（%） */
export const CONS_THRESHOLD = 45;
/** 稳档评分线 */
export const STABLE_SCORE = 60;

/** 临场演化类型 */
export type Evo = "分化" | "收敛" | "平稳";

/** 临场演化：初盘→最新 公司间主胜赔率离散度变化 */
export function evoOf(trend: NormalizedTrend): Evo {
  const comps = trend.companies.filter((c) => c.init && c.latest);
  if (comps.length < 2) return "平稳";
  const sdInit = stddev(comps.map((c) => c.init.h));
  const sdLat = stddev(comps.map((c) => c.latest.h));
  if (sdLat > sdInit + 0.02) return "分化";
  if (sdLat < sdInit - 0.02) return "收敛";
  return "平稳";
}

/** 共识方向是否被凯利>1 抬价（返回抬价公司数） */
export function over1Count(trend: NormalizedTrend, cons: Dir3): number {
  const idx = cons === "主胜" ? 0 : cons === "平" ? 1 : 2;
  return trend.companies.filter((c) => c.keilly && c.keilly[idx] > 1).length;
}

/**
 * 计算评分 + 三档。
 * @param trend titan007 标准化欧赔走势
 * @param opts 可调阈值
 */
export function scoreSignal(
  trend: NormalizedTrend,
  opts: { consThreshold?: number; stableScore?: number; majorOnly?: boolean } = {}
): ScoreSignal {
  const consTh = opts.consThreshold ?? CONS_THRESHOLD;
  const stable = opts.stableScore ?? STABLE_SCORE;
  const majorOnly = opts.majorOnly ?? true;

  const cons = consensusSignal(trend, majorOnly);
  const tr = trendSignal(trend, majorOnly);
  const evo = evoOf(trend);
  const over1 = over1Count(trend, cons.dir);
  const same = tr.dir === cons.dir;

  // 1. 共识概率
  let sProb;
  if (cons.prob >= 56) sProb = 40;
  else if (cons.prob >= 45) sProb = 25;
  else sProb = 10;
  // 2. spread
  let sSpread;
  if (cons.spread >= 37) sSpread = 25;
  else if (cons.spread >= 17) sSpread = 15;
  else sSpread = 5;
  // 3. 走势
  let sTrend;
  if (tr.fuzzy) sTrend = 2;
  else if (same && tr.strength === "强") sTrend = 20;
  else if (same && tr.strength === "中") sTrend = 12;
  else if (same && tr.strength === "弱") sTrend = 5;
  else if (!same && tr.strength === "强") sTrend = -35;
  else if (!same && tr.strength === "中") sTrend = -20;
  else sTrend = -8;
  // 4. 演化
  const sEvo = evo === "收敛" ? 8 : evo === "分化" ? -8 : 0;
  // 5. 抬价
  const sOver1 = over1 > 0 ? -10 : 5;

  const score = sProb + sSpread + sTrend + sEvo + sOver1;

  let tier: Tier;
  if (cons.prob < consTh) tier = "可疑";
  else tier = score >= stable ? "稳" : "爆冷";

  return {
    score,
    tier,
    cons: cons.dir,
    cons_prob: cons.prob,
    cons_threshold: consTh,
    breakdown: { prob: sProb, spread: sSpread, trend: sTrend, evo: sEvo, over1: sOver1 },
  };
}
