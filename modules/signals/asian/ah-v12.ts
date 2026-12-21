/**
 * 亚盘精算分析模型 V12 Final（titan007 原始接口）—— 生产定稿 2026-08-12
 *
 * 核心逻辑：筹码博弈、动态位移检测、排他性统计提纯。
 * 累计验证：352 场精英联赛深度归因 | 综合胜率 ~73% | 精英频率 ~8.7 场/天
 *
 * 生产四大金刚（按优先级，互不干扰的四个象限）：
 *   P1 SSS_TRAP 反向截击：|初盘均线|≤0.25 + shift≥0.25 + 主水≥1.05 → 下盘（88%）
 *     三级：ULTRA ≥1.20（100%/4场 观察期）/ HIGH ≥1.15（80%）/ STD ≥1.05（86%）
 *   P2 SS_STUBBORN 绝对高压：|shift|<0.05 + 某侧≤0.75 → 顺低水侧（78%）；≤0.70 极限档（3/3）
 *   P3 A_SHARP_PIVOT 共识前瞻：|shift|<0.05 + 平博/利记某侧下调≥0.10 至 0.80-0.90 → 顺方向（71%）
 *   P4 B_MIRROR 镜像容错：shift≤-0.20 + 高水侧≥1.05 → 选高水侧（63%）
 *
 * 9 月高阶观测台（仅标记不计入流水，样本不足待扩样）：
 *   OBS_DUAL  S18 双王共振：澳&平博同侧下调≥0.10 → 顺方向（2/2）
 *   OBS_VETO  S14 平博否决：全场升+平博守初盘+平博主水0.92-1.05 → 下盘（2/2）
 *   OBS_RISE  S17 升盘镜像：|fLine|>0.55+升≥0.20+高水侧≥1.10 → 高水侧（1/1）
 *
 * 证伪/归档（勿复活）：S3~S13、S15、S19、B_FAVORITE_TRAP/B_SHARP/C_WIND、双杀设想、
 *   用户计分算法、深盘收割家族（深盘赢球输盘数学劣势——让球>1.25 信号一律轻仓）
 *
 * 方法论：排他性统计（S13 寄生假象）+ 动态变化检测 > 静态数值比较（S16 vs V1）
 * C_WIND 反指警示：初水低→临水反弹+盘不动 = 机构高位吸筹，勿买下盘
 */
import { isEliteLeague } from "../ou-v6.js";
import { kickoffToTs } from "../shared/predictive.js";

interface AhCompanyDetail {
  num?: number;
  firstDrawOdds?: number | null;
  drawOdds?: number | null;
  firstHomeOdds?: number | null;
  homeOdds?: number | null;
  firstAwayOdds?: number | null;
  awayOdds?: number | null;
  isStopLive?: boolean;
  modifyTime?: number | string | null;
}

export interface AhCompany {
  companyId?: number | string;
  nameCn?: string;
  details?: AhCompanyDetail[];
}

export interface AhData {
  companies?: AhCompany[];
}

export type AhV12Level =
  | "SSS_TRAP_ULTRA"
  | "SSS_TRAP_HIGH"
  | "SSS_TRAP_STD"
  | "SS_STUBBORN"
  | "SS_EXTREME"
  | "A_SHARP_PIVOT"
  | "B_MIRROR"
  | "OBS_DUAL"
  | "OBS_VETO"
  | "OBS_RISE"
  | "IDLE"
  | "NONE";

export interface AhV12Result {
  prediction: string;
  level: AhV12Level;
  info?: string;
  /** 观测信号标记（不计入流水） */
  observe?: boolean;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currHomeW: number;
  currAwayW: number;
  validCount: number;
}

/** 取主盘口：未停盘 num 最小 */
/**
 * 取主盘口：按 modifyTime 最新（临盘）优先
 * - 过滤：isStopLive 停盘 + 可选 modifyTime 清洗（matchTime 传入时，modifyTime > 开赛 + toleranceSec 的滚球信息丢弃，默认 180s=赛后3分钟内视为有效）
 * - 排序：modifyTime 降序（最新 = 临盘），modifyTime 缺失的排后
 * - 2026-08-12 用户修正：num 最小 ≠ 临盘（num=1 定义上即 modifyTime 最新，但按 modifyTime 排序更稳健），取最新一条才接近临盘
 */
function mainDetail(company: AhCompany, matchTime?: number | string | null, toleranceSec = 180): AhCompanyDetail | null {
  let live = (company.details ?? []).filter((d) => d && !d.isStopLive && d.num != null);
  if (matchTime != null) {
    const kick = typeof matchTime === "string" && !/^\d+$/.test(String(matchTime)) ? kickoffToTs(matchTime) : Number(matchTime);
    if (kick != null && !Number.isNaN(kick)) {
      const cutoff = kick + toleranceSec;
      live = live.filter((d) => {
        const mt = Number(d.modifyTime);
        return !mt || mt <= cutoff;
      });
    }
  }
  if (!live.length) return null;
  live.sort((a, b) => (Number(b.modifyTime) || 0) - (Number(a.modifyTime) || 0));
  const main = live[0];
  if (
    main.firstDrawOdds == null || main.drawOdds == null ||
    main.firstHomeOdds == null || main.homeOdds == null ||
    main.firstAwayOdds == null || main.awayOdds == null
  ) return null;
  return main;
}

/**
 * AH-V12 精算之刃·全量生产定稿判定入口（仅精英联赛）
 * @param data 亚盘原始数据（companies[]）
 * @param leagueName 联赛名（OU_ELITE_LEAGUES，与大小球对齐）
 */
export function quantAsianSniperV12(data: AhData, leagueName: string, matchTime?: number | string | null): AhV12Result {
  if (!isEliteLeague(leagueName)) {
    return { prediction: "非精英跳过", level: "IDLE", info: "仅精英联赛生效", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };
  }

  const companies = data.companies ?? [];
  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumHomeW = 0, sumAwayW = 0, sumHomeW0 = 0;
  let macau = null, pin = null;
  const sharp = [];

  for (const c of companies) {
    const main = mainDetail(c, matchTime);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumHomeW += main.homeOdds!;
    sumAwayW += main.awayOdds!;
    sumHomeW0 += main.firstHomeOdds!;
    const cid = Number(c.companyId);
    if (cid === 1) macau = main;
    if (cid === 47) pin = main;
    if (cid === 47 || cid === 31) {
      sharp.push({ id: cid, firstH: Number(main.firstHomeOdds!), currH: Number(main.homeOdds!), firstA: Number(main.firstAwayOdds!), currA: Number(main.awayOdds!) });
    }
    validCount++;
  }
  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount: 0 };
  // 最小公司数门槛（与验证口径一致）：<3 家公司 = 盘口数据质量不足，不做判定
  if (validCount < 3) return { prediction: "公司数不足", level: "IDLE", info: "有效公司<3家，数据质量不足", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currHomeW: 0, currAwayW: 0, validCount };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currHomeW = sumHomeW / validCount;
  const currAwayW = sumAwayW / validCount;
  const base = { avgFirstLine, avgCurrLine, lineShift, currHomeW, currAwayW, validCount };

  // ===== 生产四大金刚 =====

  // 【P1 反向截击】SSS_TRAP 名义升盘·三级
  if (Math.abs(avgFirstLine) <= 0.25 && lineShift >= 0.25) {
    if (currHomeW >= 1.20) return { ...base, prediction: "下盘", level: "SSS_TRAP_ULTRA", info: "高水诱多·核武级(≥1.20，4/4=100%，观察期)" };
    if (currHomeW >= 1.15) return { ...base, prediction: "下盘", level: "SSS_TRAP_HIGH", info: "高水诱多·高置信(≥1.15，80%)" };
    if (currHomeW >= 1.05) return { ...base, prediction: "下盘", level: "SSS_TRAP_STD", info: "高水诱多·标准(≥1.05，86%)" };
  }

  // 【P2 绝对高压】SS_STUBBORN 低水阻滞（含极限档）
  if (Math.abs(lineShift) < 0.05) {
    if (currHomeW <= 0.75 && currHomeW <= currAwayW) {
      const lv = currHomeW <= 0.70 ? "SS_EXTREME" : "SS_STUBBORN";
      return { ...base, prediction: "上盘", level: lv, info: `低水死扛·主水${currHomeW <= 0.70 ? "极限压制" : ""}(${currHomeW.toFixed(2)})` };
    }
    if (currAwayW <= 0.75 && currAwayW <= currHomeW) {
      const lv = currAwayW <= 0.70 ? "SS_EXTREME" : "SS_STUBBORN";
      return { ...base, prediction: "下盘", level: lv, info: `低水死扛·客水${currAwayW <= 0.70 ? "极限压制" : ""}(${currAwayW.toFixed(2)})` };
    }
  }

  // 【P3 共识前瞻】A_SHARP_PIVOT 职业偷跑（平博/利记，0.80-0.90）
  if (Math.abs(lineShift) < 0.05 && sharp.length) {
    for (const s of sharp) {
      if (s.currH < s.firstH - 0.09 && s.currH >= 0.80 && s.currH <= 0.90) {
        return { ...base, prediction: "上盘", level: "A_SHARP_PIVOT", info: `职业庄${s.id === 47 ? "平博" : "利记"}偷跑主水→${s.currH.toFixed(2)}` };
      }
      if (s.currA < s.firstA - 0.09 && s.currA >= 0.80 && s.currA <= 0.90) {
        return { ...base, prediction: "下盘", level: "A_SHARP_PIVOT", info: `职业庄${s.id === 47 ? "平博" : "利记"}偷跑客水→${s.currA.toFixed(2)}` };
      }
    }
  }

  // 【P4 镜像容错】B_MIRROR 降盘价值镜像
  if (lineShift <= -0.20) {
    if (currAwayW >= 1.05 && currAwayW > currHomeW) return { ...base, prediction: "下盘", level: "B_MIRROR", info: `降盘+客高水(${currAwayW.toFixed(2)})=客打出(镜像)` };
    if (currHomeW >= 1.05 && currHomeW > currAwayW) return { ...base, prediction: "上盘", level: "B_MIRROR", info: `降盘+主高水(${currHomeW.toFixed(2)})=主打出(镜像)` };
  }

  // ===== 9 月高阶观测台（仅标记，不计入流水）=====

  // OBS_DUAL S18 双王共振：澳&平博同侧下调≥0.10
  if (Math.abs(lineShift) < 0.05 && macau && pin) {
    const mh = Number(macau.homeOdds), mh0 = Number(macau.firstHomeOdds);
    const ph = Number(pin.homeOdds), ph0 = Number(pin.firstHomeOdds);
    const ma = Number(macau.awayOdds), ma0 = Number(macau.firstAwayOdds);
    const pa = Number(pin.awayOdds), pa0 = Number(pin.firstAwayOdds);
    if (mh < mh0 - 0.09 && ph < ph0 - 0.09 && mh <= 0.90 && ph <= 0.90) {
      return { ...base, prediction: "上盘", level: "OBS_DUAL", observe: true, info: "观测·双王共振降主水(2/2待扩样)" };
    }
    if (ma < ma0 - 0.09 && pa < pa0 - 0.09 && ma <= 0.90 && pa <= 0.90) {
      return { ...base, prediction: "下盘", level: "OBS_DUAL", observe: true, info: "观测·双王共振降客水(2/2待扩样)" };
    }
  }

  // OBS_VETO S14 平博否决：全场升≥0.20 + 平博守初盘 + 平博主水0.92-1.05
  if (lineShift >= 0.20 && pin && Math.abs(Number(pin.drawOdds) - Number(pin.firstDrawOdds)) < 0.05) {
    const pinHomeW = Number(pin.homeOdds);
    if (pinHomeW >= 0.92 && pinHomeW <= 1.05) {
      return { ...base, prediction: "下盘", level: "OBS_VETO", observe: true, info: "观测·平博否决全市场升盘(2/2待扩样)" };
    }
  }

  // OBS_RISE S17 升盘镜像：|fLine|>0.55 + 升≥0.20 + 高水侧≥1.10
  if (Math.abs(avgFirstLine) > 0.55 && lineShift >= 0.20 && (currHomeW >= 1.10 || currAwayW >= 1.10)) {
    const dir = currHomeW >= 1.10 ? "上盘" : "下盘";
    return { ...base, prediction: dir, level: "OBS_RISE", observe: true, info: "观测·升盘镜像(1/1待扩样)" };
  }

  // 【C_WIND 反指警示】初水低→临水反弹+盘不动 = 机构高位吸筹，勿买下盘
  const homeW0 = sumHomeW0 / validCount;
  if (Math.abs(lineShift) < 0.05 && homeW0 < 0.90 && currHomeW >= 1.02) {
    return { ...base, prediction: "观望", level: "IDLE", info: "C_WIND 反指警示：初水低→临水反弹盘不动=机构高位吸筹，勿买下盘" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}
