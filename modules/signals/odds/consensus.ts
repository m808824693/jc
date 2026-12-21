/**
 * 欧赔共识信号（signals/odds/consensus）
 *
 * 输入：NormalizedTrend（titan007 标准化欧赔走势，source 模块产出）
 * 输出：市场共识方向 = 最新赔率去水归一化后隐含概率最高的一端。
 * 附带：各公司个体方向一致率、公司间离散度（凯利标准差）、三端概率结构。
 */
import type { NormalizedTrend, TrendCompany } from "../../source/scheme/trend.schema.js";
import { impliedProb, mean, meanTriple, stddev, dirOf, maxProb, type Dir3 } from "../shared/stats.js";

export interface ConsensusSignal {
  /** 共识方向（最新赔率隐含概率最高端） */
  dir: Dir3;
  /** 共识方向隐含概率（%） */
  prob: number;
  /** 三端隐含概率（主/平/客，%），major 公司均值口径 */
  implied: { h: number; d: number; a: number };
  /** 主客概率差 spread（%，越大方向越明确） */
  spread: number;
  /** 公司间凯利标准差（共识方向对应键；越大公司间定价越散） */
  kelly_std: number;
  /** 公司间凯利标准差（三向最大值，用于分歧分级） */
  kelly_std_max: number;
  /** 个体方向与共识方向一致的公司占比（0~1） */
  agree_rate: number;
  /** 与共识方向不一致的公司名列表 */
  dissent: string[];
  /** 使用公司数（major ∩ 非陈旧） */
  n_company: number;
}

const KIDX: Record<Dir3, 0 | 1 | 2> = { 主胜: 0, 平: 1, 客胜: 2 };

/**
 * 计算共识信号。
 * @param trend titan007 标准化欧赔走势
 * @param majorOnly 是否只用 major 公司（默认 true；false 用全部公司）
 */
export function consensusSignal(trend: NormalizedTrend, majorOnly = true): ConsensusSignal {
  const comps = trend.companies.filter((c) => c.latest);
  const pool = majorOnly ? comps.filter((c) => c.major) : comps;
  const use = pool.length ? pool : comps; // 无 major 时退回全部

  // 最新赔率均值 → 隐含概率
  const latAvg = {
    h: mean(use.map((c) => c.latest.h)),
    d: mean(use.map((c) => c.latest.d)),
    a: mean(use.map((c) => c.latest.a)),
  };
  const ip = impliedProb(latAvg);
  const dir = dirOf(ip);
  const spread = Math.abs(ip.h - ip.a);

  // 个体方向一致性
  const indivDir = use.map((c) => dirOf(impliedProb(c.latest)));
  const agreeRate = indivDir.filter((d) => d === dir).length / use.length;
  const dissent = use
    .filter((c) => dirOf(impliedProb(c.latest)) !== dir)
    .map((c) => c.name.replace("*", ""));

  // 公司间凯利标准差（三个方向）
  const kellyStd = (k: number) => stddev(use.map((c) => c.keilly?.[k] ?? 0));
  const kstdH = kellyStd(0);
  const kstdD = kellyStd(1);
  const kstdA = kellyStd(2);
  const kstdMax = Math.max(kstdH, kstdD, kstdA);
  const kstdCons = KIDX[dir] === 0 ? kstdH : KIDX[dir] === 1 ? kstdD : kstdA;

  return {
    dir,
    prob: +maxProb(ip).toFixed(1),
    implied: meanTriple([ip]),
    spread: +spread.toFixed(1),
    kelly_std: +kstdCons.toFixed(3),
    kelly_std_max: +kstdMax.toFixed(3),
    agree_rate: +agreeRate.toFixed(2),
    dissent,
    n_company: use.length,
  };
}

export type { TrendCompany };
