/**
 * source 模块 · 本仓内部模块（非独立 npm 包）
 *
 * 数据访问：网易竞彩比赛列表（唯一数据源）
 *
 *   import { getMatches } from './modules/source/index.js';
 */
export * from "./scheme/match.schema.js";
export { getMatches, parseNeteaseMatches, extractInSale } from "./netease.js";
