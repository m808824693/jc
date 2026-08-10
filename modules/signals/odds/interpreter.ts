/**
 * 欧赔信号解释器（signals/odds/interpreter）
 *
 * 把结构化信号翻译成大白话解释（中文，面向研判/报告）：
 *   - 三档判定解读（稳=可信任 / 爆冷=建议放弃 / 可疑=组合判定）
 *   - 分歧结构解读（主平贴近/平客贴近/主客接近/三端梯度清晰）
 *   - 合理性解读（凯利>1 抬价点名）
 *   - 走势解读（看好方向 + 强度，不用"利好"避免过度解读）
 *   - 组合判定解读（可疑档：市场看淡平局等）
 */
import type { NormalizedTrend } from "../../source/scheme/trend.schema.js";
import type { ConsensusSignal } from "./consensus.js";
import type { TrendSignal } from "./trend.js";
import type { ScoreSignal } from "./score.js";
import type { ComboSignal } from "./combo.js";

export interface InterpretedOdds {
  /** 一句话结论 */
  summary: string;
  /** 三档解读 */
  tier: string;
  /** 分歧解读 */
  divergence: string;
  /** 合理性解读 */
  rationality: string;
  /** 走势解读 */
  trend: string;
  /** 组合解读（可疑档时） */
  combo: string;
}

const TIER_TEXT: Record<string, string> = {
  稳: "市场明确看好且信号一致，共识方向可信任（历史命中 73%）",
  爆冷: "市场有倾向但信号打架（走势背离/被抬价/临场分化），共识方向不可信，建议放弃",
  可疑: "共识概率不足 45%，市场本身没方向，不下重注；参考组合判定",
};

/** 分歧结构：三端哪两端贴近 */
export function divergenceText(cons: ConsensusSignal): string {
  const ip = cons.implied;
  const dh = Math.abs(ip.h - ip.d);
  const da = Math.abs(ip.d - ip.a);
  const spread = cons.spread;
  let where;
  if (spread < 10) where = `主客接近(${ip.h}%/${ip.a}%)，胜负难分`;
  else if (dh < 8) where = `主平贴近(${ip.h}%/${ip.d}%)，主胜/平归属不清`;
  else if (da < 8) where = `平客贴近(${ip.d}%/${ip.a}%)，平/客归属不清`;
  else where = "三端梯度清晰";
  const kellyTxt = cons.kelly_std_max >= 0.045 ? "公司间离散度大" : cons.kelly_std_max >= 0.035 ? "公司间离散度中" : "公司间离散度低";
  return `${where}；${kellyTxt}（Kstd=${cons.kelly_std_max}）；个体一致率 ${Math.round(cons.agree_rate * 100)}%`;
}

/** 走势解读：用"看好/看淡"表达（避免"利好"过度解读） */
export function trendText(tr: TrendSignal): string {
  if (tr.fuzzy) return `方向模糊（前两方向移动接近），赔率在动但无明显指向`;
  const dir = tr.dir;
  const who = dir === "主胜" ? "主胜" : dir === "客胜" ? "客胜" : "平局";
  const strength = tr.strength;
  return `市场${strength === "强" ? "明显" : strength === "中" ? "温和" : "轻微"}看好${who}（概率 +${tr.delta_p}pct，${Math.round(tr.same_rate * 100)}% 公司同向）${tr.head_same ? "" : "，但头部公司方向保留"}`;
}

/** 组合解读（可疑档） */
export function comboText(cb: ComboSignal): string {
  const map: Record<string, string> = {
    分胜负: `市场看淡平局（平局概率仅 ${(100 - cb.prob).toFixed(1)}%），倾向分胜负`,
    主不败: `市场看淡客胜，倾向主队不败`,
    客不败: `市场看淡主胜，倾向客队不败`,
  };
  return `${map[cb.dir]}（组合概率 ${cb.prob}%）`;
}

/** 合理性解读：凯利>1 抬价点名 */
export function rationalityText(trend: NormalizedTrend, cons: ConsensusSignal): string {
  const idx = cons.dir === "主胜" ? 0 : cons.dir === "平" ? 1 : 2;
  const over1 = trend.companies
    .filter((c) => c.keilly && c.keilly[idx] > 1)
    .map((c) => `${c.name.replace("*", "")}(K=${c.keilly![idx].toFixed(3)})`);
  if (!over1.length) return "定价正常，无凯利>1 抬价";
  return `异常抬价：共识方向被 ${over1.length} 家公司开高价（${over1.join("、")}），说明这些公司对共识方向态度保留`;
}

/** 完整解释器：输入全部信号 → 大白话解读 */
export function interpretOdds(
  trend: NormalizedTrend,
  sig: { consensus: ConsensusSignal; trend: TrendSignal; score: ScoreSignal; combo: ComboSignal }
): InterpretedOdds {
  const tier = sig.score.tier;
  const div = divergenceText(sig.consensus);
  const rat = rationalityText(trend, sig.consensus);
  const tr = trendText(sig.trend);
  const cb = comboText(sig.combo);

  let summary: string;
  if (tier === "稳") summary = `${sig.consensus.dir}（评分 ${sig.score.score}）→ 可信，参考共识方向`;
  else if (tier === "爆冷") summary = `${sig.consensus.dir}（评分 ${sig.score.score}）→ 建议放弃`;
  else summary = `可疑（评分 ${sig.score.score}）→ 组合判定：${cb}`;

  return {
    summary,
    tier: TIER_TEXT[tier],
    divergence: div,
    rationality: rat,
    trend: tr,
    combo: tier === "可疑" ? cb : `非可疑档（${tier}），组合判定仅供参考`,
  };
}
