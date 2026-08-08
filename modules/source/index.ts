/**
 * source 模块 · 本仓内部模块（非独立 npm 包）
 *
 * 数据访问：网易比赛列表 + titan007 欧赔走势 + titan007 亚盘让球赔率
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
