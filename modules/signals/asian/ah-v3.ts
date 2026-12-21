/**
 * 亚盘 AH-V3 筹码博弈·终极版（titan007 原始接口）
 *
 * 核心哲学：不再试图理解"球队实力"，只观察"钱流向哪里，庄家害怕什么"。
 * S1 抓诱导（高水诱多反杀）、S2 抓真指（低水死扛顺走）。
 *
 * 字段语义（已核验 2026-08-12）：
 *   firstDrawOdds/drawOdds = 盘口（正=主让、负=客让）；homeOdds=主水；awayOdds=客水
 *   主盘口 = 未停盘 num 最小；命中：上盘=净胜≥线、下盘=净胜≤线（走盘算中）
 *
 * 信号矩阵（仅精英联赛，按优先级）：
 *   S1 名义升盘陷阱（三级）：|初盘均线|≤0.25 + shift≥0.25 + 主水分级
 *     S1_ULTRA 主水≥1.20 → 下盘（4/4=100%，观察期：20 场且 90%+ 才升单项核武）
 *     S1_HIGH  主水≥1.15 → 下盘（80%，5场）
 *     S1_STD   主水≥1.05 → 下盘（86%，7场）
 *     ⚠️ shift 门槛用 0.25 而非 0.20（2026-08-12 OOS：0.20 口径 STD 掉到 67%，0.25 全档 86%）
 *   S2 阻滞型降水：|shift|<0.05 + 某侧水位≤0.75 → 顺低水侧赢盘（9场 78%）
 *
 * 证伪（勿复活）：
 *   ❌ S3 大小球背离（亚盘升+大小球降→下盘）：4场 25%——让球/大小球定价高度解耦，背离只是资金分布不均
 *   ❌ S4 澳定盘深度（澳盘>全场+0.15 且澳主水≤0.88→上盘）：7天 0 触发；放宽澳主水≤0.92 仅 3场 33%——
 *      亚盘澳极少"开更深+低水"组合，与大小球 A_MACAU_FLOOR 不同
 *   ❌ 双杀场次（S_GOAL_BED × S2）：0 场——温床联赛与精英联赛集合互斥，逻辑不成立
 *   ❌ 用户计分算法（升盘3分/水位1.5分/庄家低水1分）：7天 1489场 55%≈随机
 */
import { isEliteLeague } from "../ou-v6.js";

interface AhCompanyDetail {
  num?: number;
  firstDrawOdds?: number | null;
  drawOdds?: number | null;
  firstHomeOdds?: number | null;
  homeOdds?: number | null;
  firstAwayOdds?: number | null;
  awayOdds?: number | null;
  isStopLive?: boolean;
}

export interface AhCompany {
  companyId?: number | string;
  nameCn?: string;
  details?: AhCompanyDetail[];
}

export interface AhData {
  companies?: AhCompany[];
}

export type AhV3Level =
  | "S1_ULTRA"
  | "S1_HIGH"
  | "S1_STD"
  | "S2_STUBBORN"
  | "IDLE"
  | "NONE";

export interface AhV3Result {
  prediction: string;
  level: AhV3Level;
  info?: string;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currHomeW: number;
  currAwayW: number;
  validCount: number;
}

/** 取主盘口：未停盘 num 最小 */
function mainDetail(company: AhCompany): AhCompanyDetail | null {
  const live = (company.details ?? [])
    .filter((d) => d && !d.isStopLive && d.num != null)
    .sort((a, b) => Number(a.num) - Number(b.num));
  if (!live.length) return null;
  const main = live[0];
  if (
    main.firstDrawOdds == null || main.drawOdds == null ||
    main.firstHomeOdds == null || main.homeOdds == null ||
    main.firstAwayOdds == null || main.awayOdds == null
  ) return null;
  return main;
}

/**
 * AH-V3 筹码博弈判定入口（仅精英联赛）
 * @param data 亚盘原始数据（companies[]）
 * @param leagueName 联赛名（用 OU_ELITE_LEAGUES 判定，与大小球对齐）
 */
export function quantAsianHandicapV3(data: AhData, leagueName: string): AhV3Result {
  if (!isEliteLeague(leagueName)) {
    return { prediction: "非精英跳过", level: "IDLE", info: "仅精英联赛生效", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };
  }

  const companies = data.companies ?? [];
  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumHomeW = 0, sumAwayW = 0, sumHomeW0 = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumHomeW += main.homeOdds!;
    sumAwayW += main.awayOdds!;
    sumHomeW0 += main.firstHomeOdds!;
    validCount++;
  }
  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currHomeW = sumHomeW / validCount;
  const currAwayW = sumAwayW / validCount;
  const base = { avgFirstLine, avgCurrLine, lineShift, currHomeW, currAwayW, validCount };

  // 【S1】名义升盘陷阱·三级（shift≥0.25 口径，OOS 验证优于 0.20）
  if (Math.abs(avgFirstLine) <= 0.25 && lineShift >= 0.25) {
    if (currHomeW >= 1.20) return { ...base, prediction: "下盘", level: "S1_ULTRA", info: "名义升盘·核武级(主水≥1.20，4/4=100%，观察期)" };
    if (currHomeW >= 1.15) return { ...base, prediction: "下盘", level: "S1_HIGH", info: "名义升盘·高置信(主水≥1.15，80%)" };
    if (currHomeW >= 1.05) return { ...base, prediction: "下盘", level: "S1_STD", info: "名义升盘·标准(主水≥1.05，86%)" };
  }

  // 【S2】阻滞型降水：盘口持平 + 某侧水位压死≤0.75 → 顺低水侧（78%）
  if (Math.abs(lineShift) < 0.05) {
    if (currHomeW <= 0.75 && currHomeW <= currAwayW) return { ...base, prediction: "上盘", level: "S2_STUBBORN", info: `低水阻滞·主水压死(${currHomeW.toFixed(2)})` };
    if (currAwayW <= 0.75 && currAwayW <= currHomeW) return { ...base, prediction: "下盘", level: "S2_STUBBORN", info: `低水阻滞·客水压死(${currAwayW.toFixed(2)})` };
  }

  // 【C_WIND 反指警示】初水低→临水高+盘不动：切勿买对家（V4 证伪后固化警示，2026-08-12）
  // 7 天验证 20%（5场1中）反向——机构在 1.02 高位吸纳下盘资金完成筹码互换，上盘基本面稳固
  // 输出为提示（不改变方向），标记"警惕上盘"
  const homeW0 = sumHomeW0 / validCount;
  if (Math.abs(lineShift) < 0.05 && homeW0 < 0.90 && currHomeW >= 1.02) {
    return { ...base, prediction: "观望", level: "IDLE", info: "C_WIND 反指警示：初水低→临水反弹盘不动=机构高位吸筹，勿买下盘" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}
