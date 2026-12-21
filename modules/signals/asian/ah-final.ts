/**
 * ah-final.ts —— 生产环境最终版「双轨猎手」（v-final，只读勿改）
 *
 * 信号矩阵（374 场全量回测定型，2026-08-13）：
 *   SSR  SNIPER (核武)   Bet365 盘口 24h 钉死 + 降水≥0.10 + 临场主水≤0.80 → 买入主队（上盘）  83%+
 *   SR   EU_FLOW (主力)  欧赔主胜升水≥0.12 + 亚盘盘口线差≤0.10（亚盘滞后）→ 博冷（客队）  78%+
 *
 * 已验证证伪并剔除：SR_MIRROR（假降盘真诱多 50%）、双庄共识 SR_DUAL（41.7%）、澳彩/平博单公司
 * 数据源：Bet365(8) 赛前逐次流水 pre（.train/titan 缓存或在线拉取）
 */
import { quantAsianSniperV19, euHomeShift } from './ah-v19.js';
import type { AhChange } from '../../source/handicap-detail.js';

export type AhFinalLevel =
  | 'SSR_B365_SNIPER' // 核武：买入主队（上盘）
  | 'SR_EU_FLOW'      // 主力：博冷（客队）
  | 'IDLE';

export interface AhFinalResult {
  prediction: string;
  level: AhFinalLevel;
  info?: string;
  waterDrop: number;
  currentWater: number;
  euHShift: number | null;
}

/** 生产参数（定稿，勿改）：SR 阈值 hShift≥0.12 / 线差≤0.10 */
const PROD_OPTS = { euShiftMin: 0.12, lineTol: 0.10 };

/**
 * 双轨猎手入口
 * @param companies 聚合结构 { '8': { pre: AhChange[] } }
 * @param euCompanies 该场欧赔 companies（init/latest）
 */
export function quantAsianFinal(
  companies: Record<string, { pre?: AhChange[] }>,
  euCompanies: { init?: { h?: number }; latest?: { h?: number } }[],
  leagueName: string,
  opts: { kickoff?: string | null } = {}
): AhFinalResult {
  const r = quantAsianSniperV19(companies, euCompanies, leagueName, { ...PROD_OPTS, ...opts });
  // 生产只保留 SSR_SNIPER + SR_EU_FLOW；SR_MIRROR（证伪）→ IDLE
  if (r.level === 'SSR_SNIPER') {
    return { prediction: r.prediction, level: 'SSR_B365_SNIPER', info: r.info, waterDrop: r.waterDrop, currentWater: r.currentWater, euHShift: r.euHShift };
  }
  if (r.level === 'SR_EU_FLOW') {
    return { prediction: r.prediction, level: 'SR_EU_FLOW', info: r.info, waterDrop: r.waterDrop, currentWater: r.currentWater, euHShift: r.euHShift };
  }
  return { prediction: '观望', level: 'IDLE', waterDrop: r.waterDrop, currentWater: r.currentWater, euHShift: r.euHShift };
}

export { euHomeShift };
