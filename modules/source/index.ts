/**
 * source 模块 · 本仓内部模块（非独立 npm 包）
 *
 * 数据访问：
 *   - 网易竞彩比赛列表：竞彩赛程页（site:build）的唯一数据源
 *   - titan007：欧赔走势 / 亚盘让球 / 大小球流水（预测链路的数据源）
 *
 *   import { getMatches, getTrend, getHandicap } from './modules/source/index.js';
 */
export * from "./scheme/match.schema.js";
export * from "./scheme/trend.schema.js";
export { getMatches, parseNeteaseMatches, extractInSale } from "./netease.js";
export {
  getTrend,
  resolveTitanId,
  parseTitanList,
  parseTrendJs,
  titanCompanyName,
  TITAN_1X2_CN,
  type TitanListMatch,
} from "./titan.js";
export {
  getHandicap,
  parseHandicapJson,
  normalizeHandicap,
  type HandicapData,
  type HandicapCompany,
  type HandicapDetail,
  type HandicapNormalized,
  type HandicapLineItem,
} from "./handicap.js";
// 赔率流水：zgzcw 欧亚指数 + 5 分钟轮询累积（替代 vip.titan007.com）
export {
  fetchZgzcwOdds,
  parseZgzcwOdds,
  todayCn,
  tomorrowCn,
  ZGW_COMPANY_IDS,
  ZGW_COMPANY_NAMES,
  ZGW_TO_TITAN_CID,
  TITAN_TO_ZGW_CID,
  type ZgwType,
  type ZgwMatch,
  type ZgwQuote,
  type ZgwEu,
  type ZgwAh,
  type ZgwOu,
} from "./zgzcw.js";
export {
  appendSnapshot,
  loadFlow,
  listFlows,
  listFlowDates,
  findFlow,
  flowToAhChanges,
  ahChangesForTitanCid,
  flowDir,
  flowFile,
  type MatchFlow,
  type FlowCompany,
  type FlowPoint,
  type AppendStat,
} from "./odds-flow.js";
export { lineToText, parseAhLine, type AhChange } from "./handicap-detail.js";
