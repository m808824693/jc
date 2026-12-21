/**
 * 亚盘 AH-V2 机构虚假意图模型（titan007 原始接口）
 *
 * 核心哲学：亚盘是"反向思维"战场——大小球顺着机构的恐惧走，亚盘要逆着机构的诱惑走。
 * 亚盘水位是均衡价格，找规律无效（V1 全因子 46-57%≈随机），只能识别"言行不一"的异常。
 *
 * 字段语义（已核验 2026-08-12）：
 *   firstDrawOdds/drawOdds = 盘口（正=主让、负=客让）
 *   firstHomeOdds/homeOdds = 主队（上盘）水位；firstAwayOdds/awayOdds = 客队（下盘）水位
 *   主盘口 = 未停盘 num 最小；命中：上盘=净胜≥线、下盘=净胜≤线（走盘算中）
 *
 * 信号矩阵（按优先级）：
 *   S1 名义升盘陷阱（已验证）：精英 + |初盘均线|≤0.25 + shift≥0.25 + 主水≥1.05 → 下盘（7场 86%）
 *     水位分级：主水≥1.15 → 80%（5场）；≥1.20 → 100%（4场）——水位越高信号越强
 *     本质：机构用升盘制造主队大热假象 + 高水位超额回报诱惑（赔付过载），主队难以赢球
 *   S2 阻滞型降水（已验证）：精英 + |shift|<0.05 + 某侧水位≤0.75 → 顺低水侧赢盘（9场 78%）
 *     本质：机构"硬扛着"不调盘，低水侧被压死=真指向（诱导反向）
 *   ❌ S3 大小球背离【2026-08-12 证伪】：亚盘升+大小球降 → 下盘仅 25%（4场1中），
 *     亚盘升+大小球降的场次反而上盘/大球打出，移除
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

export type AhV2Level = "S1_NOMINAL_RISE" | "S2_STUBBORN_LOW" | "IDLE" | "NONE";

export interface AhV2Result {
  prediction: string;
  level: AhV2Level;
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
 * AH-V2 机构虚假意图判定入口
 * @param data 亚盘原始数据（companies[]）
 * @param leagueName 联赛名（仅精英生效）
 */
export function quantAsianHandicapV2(data: AhData, leagueName: string): AhV2Result {
  const isElite = isEliteLeague(leagueName);
  if (!isElite) return { prediction: "非精英跳过", level: "IDLE", info: "仅精英联赛生效", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };

  const companies = data.companies ?? [];
  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumHomeW = 0, sumAwayW = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumHomeW += main.homeOdds!;
    sumAwayW += main.awayOdds!;
    validCount++;
  }
  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currHomeW = sumHomeW / validCount;
  const currAwayW = sumAwayW / validCount;
  const base = { avgFirstLine, avgCurrLine, lineShift, currHomeW, currAwayW, validCount };

  // 【S1】名义升盘陷阱：初盘平手附近 + 强升盘 + 主水超高 → 下盘（86%）
  // 水位分级：≥1.05 标准信号 / ≥1.15 高置信 / ≥1.20 超高置信（4/4=100%）
  if (Math.abs(avgFirstLine) <= 0.25 && lineShift >= 0.25 && currHomeW >= 1.05) {
    const tier = currHomeW >= 1.20 ? "超高置信" : currHomeW >= 1.15 ? "高置信" : "标准";
    return { ...base, prediction: "下盘", level: "S1_NOMINAL_RISE", info: `名义升盘陷阱(${tier} 主水${currHomeW.toFixed(2)})` };
  }

  // 【S2】阻滞型降水：盘口持平 + 某侧水位压死≤0.75 → 顺低水侧（78%）
  if (Math.abs(lineShift) < 0.05 && (currHomeW <= 0.75 || currAwayW <= 0.75)) {
    if (currHomeW <= currAwayW) {
      return { ...base, prediction: "上盘", level: "S2_STUBBORN_LOW", info: `低水阻滞·主水压死(${currHomeW.toFixed(2)})` };
    }
    return { ...base, prediction: "下盘", level: "S2_STUBBORN_LOW", info: `低水阻滞·客水压死(${currAwayW.toFixed(2)})` };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}
