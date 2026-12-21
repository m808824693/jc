/**
 * AH-V14 欧亚偏离核武版（The Deviation Sniper）
 * =============================================
 * 核心逻辑：欧赔（1X2）= 概率锚点，亚盘（AH）= 离群检测器。
 *   亚盘不再是独立预测维度，而是欧赔的"影子过滤器"——
 *   "赔率与概率不匹配"才是效率市场仅存的超额空间。
 *
 * 生产判定（2026-08-12 赛前临盘样本验证，清洗180s+modifyTime最新）：
 *   S22 溢价诱多（71%，7场）：欧赔看弱(avgH≥2.45) + 亚盘强挂门槛(line≥0.20) + 主水≥1.02 → 下盘
 *   S23 低调阻挡（80%，10场）：欧赔强(Δp=pH-pA≥0.15) + 亚盘残差浅(res≤-0.10) + 主水≥0.95 → 上盘
 *       残差 res = line - (2.51*Δp + 0.05)，系数来自 08-05~08-11 共 203 场干净样本拟合
 *       注：用户 hShift 版（hShift≤-0.15+line≤0.25+主水≥0.95）实测仅 67%（6场），捕获的是
 *           "客让深盘受让方"场景（line 多为负深盘），弱于 res 版，保留为参考弱版
 *
 * 铁律：只用赛前临盘数据（modifyTime ≤ 开赛+180s 且取 modifyTime 最新）；永不用未清洗滚球终盘
 */
import { isEliteLeague } from "../ou-v6.js";
import { kickoffToTs } from "../shared/predictive.js";

interface AhDetailLoose {
  num?: number | string | null;
  firstDrawOdds?: number | string | null;
  drawOdds?: number | string | null;
  firstHomeOdds?: number | string | null;
  homeOdds?: number | string | null;
  firstAwayOdds?: number | string | null;
  awayOdds?: number | string | null;
  isStopLive?: boolean;
  modifyTime?: number | string | null;
}
interface AhCompanyLoose { companyId?: number | string; nameCn?: string; details?: AhDetailLoose[]; }
interface EuCompanyLoose { id?: string | number; init?: { h?: number | string; d?: number | string; a?: number | string }; latest?: { h?: number | string; d?: number | string; a?: number | string }; }
export interface EuDataLoose { companies?: EuCompanyLoose[]; }

export interface AhV14Result {
  prediction: string; // 上盘 / 下盘 / 观望
  level: "S22_BAIT" | "S23_BLOCKED" | "S23_WEAK" | "IDLE" | "NONE";
  info?: string;
  avgLine?: number;
  homeW?: number;
  avgH?: number;
  hShift?: number;
  diff?: number;
  residual?: number;
  validCount?: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
// 残差拟合系数（08-05~08-11 203 场干净样本）：line ≈ 2.51*(pH-pA) + 0.05
const K = 2.51, C = 0.05;

/** 取主盘口：清洗 180s（modifyTime ≤ 开赛+180s）后按 modifyTime 最新 */
function latestDetail(company: AhCompanyLoose, kick: number | null, tol = 180): AhDetailLoose | null {
  let list = (company.details ?? []).filter((d) => d && !d.isStopLive && d.num != null);
  if (kick != null) {
    const cutoff = kick + tol;
    list = list.filter((d) => { const mt = Number(d.modifyTime); return !mt || mt <= cutoff; });
  }
  if (!list.length) return null;
  list.sort((a, b) => (Number(b.modifyTime) || 0) - (Number(a.modifyTime) || 0));
  const main = list[0];
  if (main.firstDrawOdds == null || main.drawOdds == null || main.homeOdds == null) return null;
  return main;
}

/**
 * AH-V14 欧亚偏离判定入口
 * @param ahData 亚盘原始数据（companies[]，内部做 180s 清洗 + modifyTime 最新）
 * @param euData 欧赔原始数据（companies[] 含 init/latest，需已用 cleanEu 清洗——points 末条）
 * @param leagueName 联赛名（OU_ELITE_LEAGUES）
 * @param matchTime 亚盘开赛时间戳（raw asian.matchTime），不传则仅排序不清洗
 * @param opts.forceElite 竞彩比赛默认精英（线上仅竞彩场次 → true）；线下回测仍按名单判定
 */
export function quantAsianDeviationV14(ahData: { companies?: AhCompanyLoose[] }, euData: EuDataLoose, leagueName: string, matchTime?: number | string | null, opts: { forceElite?: boolean } = {}): AhV14Result {
  if (!(opts.forceElite ?? isEliteLeague(leagueName))) {
    return { prediction: "非精英跳过", level: "IDLE", info: "仅精英联赛生效" };
  }
  const kick = matchTime != null
    ? (typeof matchTime === "string" && !/^\d+$/.test(String(matchTime)) ? kickoffToTs(matchTime) : Number(matchTime))
    : null;

  // 1. 亚盘均值（清洗临盘）
  let validAh = 0, sumLine = 0, sumW = 0;
  for (const c of ahData.companies ?? []) {
    const main = latestDetail(c, kick);
    if (!main) continue;
    sumLine += Number(main.drawOdds);
    sumW += Number(main.homeOdds);
    validAh++;
  }
  if (validAh < 3) return { prediction: "公司数不足", level: "NONE", info: `有效公司${validAh}<3`, validCount: validAh };
  const line = r2(sumLine / validAh);
  const homeW = r2(sumW / validAh);

  // 2. 欧赔均值与概率
  let nE = 0, sIH = 0, sLH = 0, sH = 0, sD = 0, sA = 0;
  for (const c of euData.companies ?? []) {
    if (!c.init || !c.latest) continue;
    sIH += Number(c.init.h); sLH += Number(c.latest.h);
    sH += Number(c.latest.h); sD += Number(c.latest.d); sA += Number(c.latest.a);
    nE++;
  }
  if (!nE) return { prediction: "无欧赔", level: "NONE", validCount: validAh };
  const avgH = r2(sLH / nE);
  const hShift = r2(avgH - sIH / nE);
  const inv = 1 / (sH / nE) + 1 / (sD / nE) + 1 / (sA / nE);
  const pH = (1 / (sH / nE)) / inv;
  const pA = (1 / (sA / nE)) / inv;
  const diff = r2(pH - pA);
  const residual = r2(line - (K * diff + C));

  // 3. 判定
  // 【S22 溢价诱多】欧赔看弱 + 亚盘强挂门槛 + 超高水 → 下盘（71%）
  if (avgH >= 2.45 && line >= 0.20 && homeW >= 1.02) {
    return { prediction: "下盘", level: "S22_BAIT", info: `欧压背离·溢价诱多(avgH=${avgH} 亚盘${line} 主水${homeW})`, avgLine: line, homeW, avgH, hShift, diff, residual, validCount: validAh };
  }
  // 【S23 低调阻挡】欧赔强(Δp≥0.15) + 亚盘残差浅(res≤-0.10) + 主水≥0.95 → 上盘（80%）
  if (diff >= 0.15 && residual <= -0.10 && homeW >= 0.95) {
    return { prediction: "上盘", level: "S23_BLOCKED", info: `欧压背离·低调阻挡(Δp=${diff} res=${residual} 主水${homeW})`, avgLine: line, homeW, avgH, hShift, diff, residual, validCount: validAh };
  }
  // 【S23 弱版（参考）】用户 hShift 口径：67%（6场），客让深盘受让方场景
  if (hShift <= -0.15 && line <= 0.25 && homeW >= 0.95) {
    return { prediction: "上盘", level: "S23_WEAK", info: `欧压背离·位移版(H降${Math.abs(hShift)} 线${line} 主水${homeW})`, avgLine: line, homeW, avgH, hShift, diff, residual, validCount: validAh };
  }
  return { prediction: "观望", level: "IDLE", info: `line=${line} 主水=${homeW} avgH=${avgH}`, avgLine: line, homeW, avgH, hShift, diff, residual, validCount: validAh };
}
