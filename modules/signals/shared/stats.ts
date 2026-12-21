/**
 * signals/shared 共享工具：赔率 → 隐含概率、统计函数
 * 仅供 signals 模块内部使用（欧赔/亚盘信号共用）。
 */
import type { Odds3 } from "../../source/scheme/trend.schema.js";

/** 赔率三键 → 去水归一化隐含概率（百分比，合计 100） */
export function impliedProb(odds: Odds3): { h: number; d: number; a: number } {
  const inv = 1 / odds.h + 1 / odds.d + 1 / odds.a;
  return {
    h: (1 / odds.h / inv) * 100,
    d: (1 / odds.d / inv) * 100,
    a: (1 / odds.a / inv) * 100,
  };
}

/** 均值 */
export function mean(arr: number[]): number {
  if (!arr.length) return NaN;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

/** 样本标准差（n-1），n<2 时返回 0 */
export function stddev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
}

/** 三键对象均值 */
export function meanOdds(list: Odds3[]): Odds3 | null {
  if (!list.length) return null;
  return {
    h: +mean(list.map((c) => c.h)).toFixed(2),
    d: +mean(list.map((c) => c.d)).toFixed(2),
    a: +mean(list.map((c) => c.a)).toFixed(2),
  };
}

/** 三向对象均值（隐含概率用，保留 1 位小数） */
export function meanTriple(list: { h: number; d: number; a: number }[]): { h: number; d: number; a: number } {
  const n = list.length || 1;
  const s = list.reduce((acc, c) => ({ h: acc.h + c.h, d: acc.d + c.d, a: acc.a + c.a }), { h: 0, d: 0, a: 0 });
  return { h: +(s.h / n).toFixed(1), d: +(s.d / n).toFixed(1), a: +(s.a / n).toFixed(1) };
}

/** 方向常量：主胜 / 平 / 客胜 */
export type Dir3 = "主胜" | "平" | "客胜";

/** 隐含概率 → 最高方向 */
export function dirOf(ip: { h: number; d: number; a: number }): Dir3 {
  return ip.h > ip.d && ip.h > ip.a ? "主胜" : ip.a > ip.h && ip.a > ip.d ? "客胜" : "平";
}

/** 最高隐含概率（百分比） */
export function maxProb(ip: { h: number; d: number; a: number }): number {
  return Math.max(ip.h, ip.d, ip.a);
}
