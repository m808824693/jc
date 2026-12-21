/**
 * 1X2-V3 全频段欧赔指示器（通用逻辑，独立运行，不依赖亚盘/大小球）
 *
 * 7 天验证（08-05~08-11，基线=主队不胜 55.5%）：
 *   ✅ S1 弱势方弃守：avgH≥2.50 + hShift≥0.10 → 客不败（81%，SSS/90分）
 *   ✅ S2 准冷门异动：avgA<4.0 + aShift≤-0.30 → 客不败（精英 62%；全量 50% 需精英限定）
 *   ⚠️ 平赔陷阱：hShift≥0.08 + dShift≥0.15 → 客胜（7天 0 触发，无样本，保留观察）
 *   ❌ 强队受疑：avgH<2.0 + hShift≥0.12 + aShift≤-0.25 → 主不稳（全量 53% / 精英 30% 反向，证伪移除）
 *   ❌ 维度对冲平局论：欧赔看衰+温床大球 13 场 0 平局（全部大比分分胜负，非 2-2/3-3）
 */
import type { EuData, EuCompany1x2 } from "./eu-v1.js";

export type EuV3Level = "SSS" | "A" | "B_TRAP_DRAW" | "IDLE" | "NONE";
export interface EuV3Result {
  prediction: string;
  level: EuV3Level;
  score: number;
  info?: string;
  hShift: number;
  dShift: number;
  aShift: number;
  avgH: number;
  avgA: number;
  validCount: number;
}

/** 清洗入口（复用 eu-v1 逻辑，兼容 raw m.eu 与 pipeline trend） */
export function cleanEu(m: any): EuData {
  return {
    companies: (m?.eu?.companies ?? (m?.trend?.companies ?? []))
      .filter((c: any) => c && c.init && c.latest)
      .map((c: any) => ({
        id: String(c.id ?? c.companyId),
        name: c.name || c.nameCn || c.nameEn || "",
        init: { h: Number(c.init.h), d: Number(c.init.d), a: Number(c.init.a) },
        latest: { h: Number(c.latest.h), d: Number(c.latest.d), a: Number(c.latest.a) },
      })),
  };
}

export function quantEuropeanUniversalV3(data: EuData): EuV3Result {
  const companies = data.companies ?? [];
  const base0 = { prediction: "观望", level: "IDLE" as const, score: 0, hShift: 0, dShift: 0, aShift: 0, avgH: 0, avgA: 0, validCount: companies.length };
  if (companies.length < 3) return base0;
  let sumIH = 0, sumLH = 0, sumID = 0, sumLD = 0, sumIA = 0, sumLA = 0;
  for (const c of companies) {
    sumIH += c.init.h; sumLH += c.latest.h;
    sumID += c.init.d; sumLD += c.latest.d;
    sumIA += c.init.a; sumLA += c.latest.a;
  }
  const n = companies.length;
  const avgH = sumLH / n, avgD = sumLD / n, avgA = sumLA / n;
  const hShift = avgH - sumIH / n, dShift = avgD - sumID / n, aShift = avgA - sumIA / n;
  const base = { hShift, dShift, aShift, avgH, avgA, validCount: n };

  // 【SSS】弱势方弃守（81% 核武）
  if (avgH >= 2.50 && hShift >= 0.10) {
    return { ...base, prediction: "客不败", level: "SSS", score: 90, info: `弱势主队概率崩塌 H=${avgH.toFixed(2)}` };
  }
  // 【A】准冷门异动（精英 62%）
  if (avgA < 4.0 && aShift <= -0.30) {
    return { ...base, prediction: "客不败", level: "A", score: 70, info: `准冷门获得支持 A=${avgA.toFixed(2)}` };
  }
  // 【B·观察】平赔陷阱：胜平双抬 → 客胜博胆（7 天 0 触发，无样本）
  if (hShift >= 0.08 && dShift >= 0.15) {
    return { ...base, prediction: "客胜", level: "B_TRAP_DRAW", score: 65, info: "胜平赔率同步双抬" };
  }
  return { ...base, prediction: "观望", level: "IDLE", score: 0 };
}
