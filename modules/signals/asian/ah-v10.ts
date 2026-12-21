/**
 * 亚盘 AH-V10 精算隔离轨（titan007 原始接口）
 *
 * 演进：V7 三支柱（S1/S2/S11）确立后，V8（S13 利差）证伪、V9（S14/S15）样本不足，
 * V10 新增 S16 先行者背离——V 系列第二个通过排他验证的扩容信号（独占 71%/28场）。
 *
 * 信号矩阵（仅精英联赛，按优先级）：
 *   S1 名义升盘陷阱（三级）：|初盘均线|≤0.25 + shift≥0.25 + 主水分级
 *     ULTRA ≥1.20（100%/4场 观察期）/ HIGH ≥1.15（80%）/ STD ≥1.05（86%）
 *   S2 阻滞型降水：|shift|<0.05 + 某侧≤0.75 → 顺低水侧（78%）；≤0.70 极限档（3/3）
 *   S11 降盘价值镜像：shift≤-0.20 + 高水侧≥1.05 → 选高水侧（63%/16场）
 *   S16 先行者背离（V10 新增 ✅）：|shift|<0.05 + 平博(47)/利记(31)某侧水位下调≥0.10
 *     至 0.80-0.90 → 顺职业下调侧（独占 71%/28场，4.0/天）
 *     逻辑：均势僵局中职业公司悄悄降赔付、大众公司未反应 = 内部信息溢出
 *     独占性：均盘不动排 S1/S11；水位 0.80+ 排 S2（0.75 档）
 *
 * 观察信号（样本不足，未固化）：
 *   S14 平博否决：全场升≥0.20 + 平博守初盘 + 平博主水0.92-1.05 → 下盘（2/2=100%，待 9 月扩样）
 *   S17 升盘镜像：|fLine|>0.55 + 升≥0.20 + 高水侧≥1.10 → 投高水侧（1/1，8 月样本=1）
 *
 * 证伪/归档（勿复活）：S3-S10、S13、S15、B_FAVORITE_TRAP、B_SHARP、C_WIND、
 *   用户计分算法、双杀设想、深盘收割家族——详见亚盘解析.md §4.5-4.9
 *
 * C_WIND 反指警示：初水低→临水反弹+盘不动 = 机构高位吸筹，勿买下盘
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

export type AhV10Level =
  | "S1_ULTRA"
  | "S1_HIGH"
  | "S1_STD"
  | "S2_STUBBORN"
  | "S2_EXTREME"
  | "S11_MIRROR"
  | "S16_SHARP_PIVOT"
  | "IDLE"
  | "NONE";

export interface AhV10Result {
  prediction: string;
  level: AhV10Level;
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
 * AH-V10 判定入口（仅精英联赛）
 * @param data 亚盘原始数据（companies[]）
 * @param leagueName 联赛名（OU_ELITE_LEAGUES，与大小球对齐）
 */
export function quantAsianHandicapV10(data: AhData, leagueName: string): AhV10Result {
  if (!isEliteLeague(leagueName)) {
    return { prediction: "非精英跳过", level: "IDLE", info: "仅精英联赛生效", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };
  }

  const companies = data.companies ?? [];
  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumHomeW = 0, sumAwayW = 0, sumHomeW0 = 0;
  const sharp = []; // 职业公司（平博47/利记31）

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumHomeW += main.homeOdds!;
    sumAwayW += main.awayOdds!;
    sumHomeW0 += main.firstHomeOdds!;
    const cid = Number(c.companyId);
    if (cid === 47 || cid === 31) {
      sharp.push({ id: cid, firstH: Number(main.firstHomeOdds!), currH: Number(main.homeOdds!), firstA: Number(main.firstAwayOdds!), currA: Number(main.awayOdds!) });
    }
    validCount++;
  }
  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currHomeW = sumHomeW / validCount;
  const currAwayW = sumAwayW / validCount;
  const base = { avgFirstLine, avgCurrLine, lineShift, currHomeW, currAwayW, validCount };

  // 【S1】名义升盘陷阱·三级
  if (Math.abs(avgFirstLine) <= 0.25 && lineShift >= 0.25) {
    if (currHomeW >= 1.20) return { ...base, prediction: "下盘", level: "S1_ULTRA", info: "名义升盘·核武级(主水≥1.20，4/4=100%，观察期)" };
    if (currHomeW >= 1.15) return { ...base, prediction: "下盘", level: "S1_HIGH", info: "名义升盘·高置信(主水≥1.15，80%)" };
    if (currHomeW >= 1.05) return { ...base, prediction: "下盘", level: "S1_STD", info: "名义升盘·标准(主水≥1.05，86%)" };
  }

  // 【S2】阻滞型降水（含极限档 ≤0.70）
  if (Math.abs(lineShift) < 0.05) {
    if (currHomeW <= 0.75 && currHomeW <= currAwayW) {
      const lv = currHomeW <= 0.70 ? "S2_EXTREME" : "S2_STUBBORN";
      return { ...base, prediction: "上盘", level: lv, info: `低水阻滞·主水${currHomeW <= 0.70 ? "极限压制" : "死扛"}(${currHomeW.toFixed(2)})` };
    }
    if (currAwayW <= 0.75 && currAwayW <= currHomeW) {
      const lv = currAwayW <= 0.70 ? "S2_EXTREME" : "S2_STUBBORN";
      return { ...base, prediction: "下盘", level: lv, info: `低水阻滞·客水${currAwayW <= 0.70 ? "极限压制" : "死扛"}(${currAwayW.toFixed(2)})` };
    }
  }

  // 【S11】降盘价值镜像
  if (lineShift <= -0.20) {
    if (currAwayW >= 1.05 && currAwayW > currHomeW) return { ...base, prediction: "下盘", level: "S11_MIRROR", info: `降盘+客高水(${currAwayW.toFixed(2)})=客打出(镜像)` };
    if (currHomeW >= 1.05 && currHomeW > currAwayW) return { ...base, prediction: "上盘", level: "S11_MIRROR", info: `降盘+主高水(${currHomeW.toFixed(2)})=主打出(镜像)` };
  }

  // 【S16】先行者背离：均盘不动 + 职业公司（平博/利记）某侧水位下调≥0.10 至 0.80-0.90 → 顺该侧
  if (Math.abs(lineShift) < 0.05 && sharp.length) {
    for (const s of sharp) {
      if (s.currH < s.firstH - 0.09 && s.currH >= 0.80 && s.currH <= 0.90) {
        return { ...base, prediction: "上盘", level: "S16_SHARP_PIVOT", info: `职业庄${s.id === 47 ? "平博" : "利记"}偷跑主水→${s.currH.toFixed(2)}` };
      }
      if (s.currA < s.firstA - 0.09 && s.currA >= 0.80 && s.currA <= 0.90) {
        return { ...base, prediction: "下盘", level: "S16_SHARP_PIVOT", info: `职业庄${s.id === 47 ? "平博" : "利记"}偷跑客水→${s.currA.toFixed(2)}` };
      }
    }
  }

  // 【C_WIND 反指警示】初水低→临水反弹+盘不动 = 机构高位吸筹，勿买下盘
  const homeW0 = sumHomeW0 / validCount;
  if (Math.abs(lineShift) < 0.05 && homeW0 < 0.90 && currHomeW >= 1.02) {
    return { ...base, prediction: "观望", level: "IDLE", info: "C_WIND 反指警示：初水低→临水反弹盘不动=机构高位吸筹，勿买下盘" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}
