/**
 * signals 模块 · 本仓内部模块（非独立 npm 包）
 *
 *   import { oddsSignals, type OddsSignals } from './modules/signals/index.js';
 *
 * 职责：从赔率原始数据中提取"信号"（共识/走势/评分/三档/组合），
 * 输入是 source 模块封装好的 titan007 标准化数据（NormalizedTrend），
 * 输出是可直接用于研判/报告的结构化信号。
 *
 * 目录层级（后续扩展）：
 *   signals/
 *     index.ts      # 对外入口
 *     odds/         # 欧赔（1x2）信号  ← 当前
 *     asian/        # 亚盘信号（预留，后续实现）
 *     shared/       # 共享工具（隐含概率/统计）
 */
export { consensusSignal, type ConsensusSignal } from "./odds/consensus.js";
export { trendSignal, type TrendSignal } from "./odds/trend.js";
export {
  scoreSignal,
  evoOf,
  over1Count,
  type ScoreSignal,
  type Tier,
  type Evo,
  CONS_THRESHOLD,
  STABLE_SCORE,
} from "./odds/score.js";
export { comboSignal, comboHit, type ComboSignal, type ComboDir } from "./odds/combo.js";
export {
  interpretOdds,
  divergenceText,
  trendText,
  comboText,
  rationalityText,
  type InterpretedOdds,
} from "./odds/interpreter.js";
export { impliedProb, mean, stddev, dirOf, maxProb, type Dir3 } from "./shared/stats.js";

// 亚盘信号（流水建模 + 主流判定 + 竞彩让球买卖方向）
export {
  buildHandicapFlow,
  asianSignals,
  QLABEL as AsianQLabel,
  type FlowItem,
  type AsianSignal,
} from "./asian/index.js";

import { consensusSignal } from "./odds/consensus.js";
import { trendSignal } from "./odds/trend.js";
import { scoreSignal } from "./odds/score.js";
import { comboSignal } from "./odds/combo.js";
import type { NormalizedTrend } from "../source/scheme/trend.schema.js";

/** 欧赔信号汇总（一次算齐全部信号） */
export interface OddsSignals {
  consensus: ReturnType<typeof consensusSignal>;
  trend: ReturnType<typeof trendSignal>;
  score: ReturnType<typeof scoreSignal>;
  combo: ReturnType<typeof comboSignal>;
}

/**
 * 一键生成单场欧赔全部信号。
 * @param trend titan007 标准化欧赔走势（source.getTrend 产出）
 */
export function oddsSignals(trend: NormalizedTrend): OddsSignals {
  return {
    consensus: consensusSignal(trend),
    trend: trendSignal(trend),
    score: scoreSignal(trend),
    combo: comboSignal(trend),
  };
}
