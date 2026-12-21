/**
 * 1X2-V2 赔付平衡器（titan007 口径）· 生产模块（2026-08-12 数据驱动定稿）
 *
 * 数据口径（与 pipeline trend.companies 一致）：
 *   raw 数据每场 m.eu.companies[] → { id, name, init:{h,d,a}, latest:{h,d,a}, points[] }
 *   核心机构 ID（08-12 已核验）：177=Pinna*(平博) 281=36*(Bet365) 432=香港马* 115=威*(William Hill)
 *
 * 命中口径：预测"客队不败" ⇔ 主队平或负（1X2 直接对应）；验证时走盘不存在（1X2 无盘口）
 *
 * 7 天验证（08-05~08-11，基线=主队不胜 55.5%）：
 *   ✅ S1_GLOBAL_DRIFT 弱强势方崩塌：hShift≥0.10 + avgLatestH≥2.5 → 客队不败 79%（精英68场/全量81%）
 *       ⚠️ 原版 ≥1.70 门槛混合了 1.70-2.0 弱区（45% 反向），必须用 ≥2.5
 *   ✅ S2_UNDERDOG_QUAKE 中度冷门震荡：aShift≤-0.30 + avgLatestA<4.0 → 客队不败 62%精英（26场）
 *       ⚠️ 全量 A 降≥0.30 只有 52%（低于基线）——客胜下调本身无预测力，必须限定"初始非超冷门"
 *   ⚠️ OBS_SHARP_REVERSE 观察：平博 H升≥0.15+A降≥0.40 → 60% vs 基线 55.5%，无实质增量（巴黎-维拉观测）
 *   ❌ A_FAVORITE_WEAKEN：7天 0 触发 / 放宽 25-40% 反向（证伪，不输出）
 */
export interface EuCompany1x2 {
  id: string;
  name?: string;
  init: { h: number; d: number; a: number };
  latest: { h: number; d: number; a: number };
}
export interface EuData {
  companies: EuCompany1x2[];
}
export type EuV1Level =
  | "OBS_SHARP_REVERSE" // 观察信号（60%，巴黎-维拉观测）
  | "S1_GLOBAL_DRIFT" // 81% 弱强势方崩塌核心信号
  | "S2_UNDERDOG_QUAKE" // 62% 中度冷门震荡
  | "TRAP" // HKJC 孤岛
  | "IDLE"
  | "NONE";
export interface EuV1Result {
  prediction: string;
  level: EuV1Level;
  info?: string;
  observe?: boolean;
  avgInitH: number;
  avgLatestH: number;
  hShift: number;
  avgLatestA: number;
  aShift: number;
  validCount: number;
}

/** 清洗入口：raw m.eu → 与 pipeline trend.companies 相同口径（过滤无 init/latest） */
export function cleanEuFromRaw(m: any): EuData {
  return {
    companies: (m?.eu?.companies ?? [])
      .filter((c: any) => c && c.init && c.latest)
      .map((c: any) => ({
        id: String(c.id ?? c.companyId),
        name: c.name || c.nameCn || c.nameEn || "",
        init: { h: Number(c.init.h), d: Number(c.init.d), a: Number(c.init.a) },
        latest: { h: Number(c.latest.h), d: Number(c.latest.d), a: Number(c.latest.a) },
      })),
  };
}

export function quantEuropeanSniperV1(data: EuData): EuV1Result {
  const companies = data.companies ?? [];
  const invalid = { prediction: "数据不足", level: "NONE" as const, avgInitH: 0, avgLatestH: 0, hShift: 0, avgLatestA: 0, aShift: 0, validCount: companies.length };
  if (companies.length < 3) return invalid;

  let sumIH = 0, sumLH = 0, sumIA = 0, sumLA = 0;
  let pinnacle: EuCompany1x2 | null = null, hkjc: EuCompany1x2 | null = null;
  for (const c of companies) {
    sumIH += c.init.h; sumLH += c.latest.h; sumIA += c.init.a; sumLA += c.latest.a;
    if (c.id === "177") pinnacle = c;
    if (c.id === "432") hkjc = c;
  }
  const n = companies.length;
  const avgInitH = sumIH / n, avgLatestH = sumLH / n;
  const hShift = avgLatestH - avgInitH;
  const avgLatestA = sumLA / n;
  const aShift = avgLatestA - sumIA / n;
  const base = { avgInitH, avgLatestH, hShift, avgLatestA, aShift, validCount: n };

  // 【拦截】HKJC 孤岛信号（全球背离）
  if (hkjc && hkjc.latest.h <= 1.50 && hShift >= 0.15) {
    return { ...base, prediction: "观望", level: "TRAP", info: "HKJC与全球市场严重背离" };
  }

  // 【A级·核心】群体性滑坡（提纯：主胜即时赔率≥2.5 = 明显弱势方，79%）
  // 验证：hShift≥0.10 + avgLatestH≥2.5 → 客队不败 79%（68场/7天）
  // ⚠️ 切勿用 ≥1.70：1.70-2.0 区间仅 45%（反向），会稀释到 68%
  if (hShift >= 0.10 && avgLatestH >= 2.5) {
    return { ...base, prediction: "客队不败", level: "S1_GLOBAL_DRIFT", info: `弱势主队滑坡至${avgLatestH.toFixed(2)}（弱势方确认）` };
  }

  // 【B级】准冷门溢出（客胜下调 + 初始非超冷门，68%）
  // 验证：aShift≤-0.30 + avgLatestA<4.0 → 客队不败 68%（40场/7天）
  // ⚠️ 全量 A 降 52% 低于基线；超冷门(avgLatestA≥4.0)仅 33% 反向——必须限 avgLatestA<4.0
  if (aShift <= -0.30 && avgLatestA < 4.0) {
    return { ...base, prediction: "客队不败", level: "S2_UNDERDOG_QUAKE", info: `准冷门客胜下调${aShift.toFixed(2)}（准冷门溢出）` };
  }

  // 【观察】平博暴力反转（60% vs 基线 55.5%，无实质增量，仅标记）
  if (pinnacle && pinnacle.latest.h - pinnacle.init.h >= 0.15 && pinnacle.latest.a - pinnacle.init.a <= -0.40) {
    return { ...base, prediction: "客队不败", level: "OBS_SHARP_REVERSE", observe: true, info: "平博暴力位移（巴黎-维拉观测）" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}
