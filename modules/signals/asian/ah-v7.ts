/**
 * 亚盘 AH-V7 精英极值与锚点（titan007 原始接口）
 *
 * 演进：V4~V6 八连证伪后，扩容回到"初始定价锚点偏差"与"极值水位挤压"。
 * V7 新增 S11 降盘价值镜像（V6 验证通过的唯一扩容信号，63%/16场）。
 *
 * 信号矩阵（仅精英联赛，按优先级）：
 *   S1 名义升盘陷阱（三级）：|初盘均线|≤0.25 + shift≥0.25 + 主水分级
 *     ULTRA 主水≥1.20 → 下盘（100%/4场 观察期）/ HIGH ≥1.15（80%）/ STD ≥1.05（86%）
 *   S2 阻滞型降水：|shift|<0.05 + 某侧≤0.75 → 顺低水侧（78%）
 *     极限档：某侧≤0.70 = 止损红线（3/3=100%，样本小）
 *   S11 降盘价值镜像（V7 新增 ✅）：shift≤-0.20 + 高水侧≥1.05 → 选高水侧（63%/16场）
 *     逻辑（S6/S8 镜像规律工程化）：降盘后机构不敢给低水的一侧（怕赔付）打不出，
 *     给高回报诱惑的一侧（有资金缓冲）反而赢盘
 *     - 客水≥1.05（且高于主水）→ 下盘（63%）
 *     - 主水≥1.05（且高于客水）→ 上盘（63%）
 *
 * 证伪（勿复活）：
 *   ❌ S10 初盘锚点偏离（平博初盘领先全场+升盘→上盘）：50%（4场）/不限升盘 33%（21场）
 *   ❌ V4/V5/V6 全部：S3 大小球背离 25%、S4 澳定盘 0触发、S5 强力破位 58%、S6 下盘高压墙 38%、
 *      S7 澳极致离群 0%、S8 滑坡 44%、S9 浅盘破位 50%、B_FAVORITE_TRAP 0触发、B_SHARP 56%、C_WIND 20%
 *   ❌ 用户计分算法 55%≈随机
 *
 * C_WIND 反指警示：初水低→临水反弹+盘不动 = 机构高位吸筹，勿买下盘（V4 证伪固化）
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

export type AhV7Level =
  | "S1_ULTRA"
  | "S1_HIGH"
  | "S1_STD"
  | "S2_STUBBORN"
  | "S2_EXTREME"
  | "S11_MIRROR"
  | "IDLE"
  | "NONE";

export interface AhV7Result {
  prediction: string;
  level: AhV7Level;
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
 * AH-V7 判定入口（仅精英联赛）
 * @param data 亚盘原始数据（companies[]）
 * @param leagueName 联赛名（OU_ELITE_LEAGUES，与大小球对齐）
 */
export function quantAsianHandicapV7(data: AhData, leagueName: string): AhV7Result {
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
      const tag = currHomeW <= 0.70 ? "极限压制(止损红线)" : "低水死扛";
      return { ...base, prediction: "上盘", level: lv, info: `低水阻滞·主水${tag}(${currHomeW.toFixed(2)})` };
    }
    if (currAwayW <= 0.75 && currAwayW <= currHomeW) {
      const lv = currAwayW <= 0.70 ? "S2_EXTREME" : "S2_STUBBORN";
      const tag = currAwayW <= 0.70 ? "极限压制(止损红线)" : "低水死扛";
      return { ...base, prediction: "下盘", level: lv, info: `低水阻滞·客水${tag}(${currAwayW.toFixed(2)})` };
    }
  }

  // 【S11】降盘价值镜像：降盘 + 高水侧≥1.05 → 选高水侧（63%/16场，V6 镜像规律工程化）
  if (lineShift <= -0.20) {
    if (currAwayW >= 1.05 && currAwayW > currHomeW) {
      return { ...base, prediction: "下盘", level: "S11_MIRROR", info: `降盘+客高水(${currAwayW.toFixed(2)})=客打出(镜像)` };
    }
    if (currHomeW >= 1.05 && currHomeW > currAwayW) {
      return { ...base, prediction: "上盘", level: "S11_MIRROR", info: `降盘+主高水(${currHomeW.toFixed(2)})=主打出(镜像)` };
    }
  }

  // 【C_WIND 反指警示】初水低→临水反弹+盘不动 = 机构高位吸筹，勿买下盘
  const homeW0 = sumHomeW0 / validCount;
  if (Math.abs(lineShift) < 0.05 && homeW0 < 0.90 && currHomeW >= 1.02) {
    return { ...base, prediction: "观望", level: "IDLE", info: "C_WIND 反指警示：初水低→临水反弹盘不动=机构高位吸筹，勿买下盘" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}
