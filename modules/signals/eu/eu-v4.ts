/**
 * 1X2-V4 全概率对冲版（2026-08-12 数据驱动定稿）
 *
 * 7 天验证（08-05~08-11，基线=主队不胜 55.5%、平局 23%）：
 *   ✅ SSS_VETO 定盘星背离：365降≥0.15 + 平博升≥0.10 + 平博初始H≥2.0 → 反投下盘 82%（90场）/ 精英 83%（12场）
 *       ⚠️ 必须限定平博初始H≥2.0：强队场景（H<2.0）仅 36% 反向（强队位移=杂讯第三次钉死）
 *       ⚠️ 必须 round2 处理浮点：365 2.50→2.35 精确 -0.15（江原FC 场景），未取整会误判不触发
 *   ✅ SSS_GLOBAL_DRIFT 弱势方弃守：avgH≥2.5 + hShift≥0.10 → 客不败 81%
 *   ✅ A_DRAW_MAGNET 低平赔压制：2.3≤avgH≤2.8 + avgD≤3.0 → 平局倾向 35-38%（基线23%）/ 下盘 70-75%
 *   ✅ A_UNDERDOG_QUAKE 准冷门震荡：avgA<4.0 + aShift≤-0.30 → 客不败（精英 62%）
 */
import type { EuData } from "./eu-v1.js";

export type EuV4Level =
  | "SSS_VETO" // 定盘星背离（82%）
  | "SSS_GLOBAL_DRIFT" // 弱势方弃守（81%）
  | "A_DRAW_MAGNET" // 低平赔压制（平局 36%）
  | "S5_AWAY_CATALYST" // 客胜催化剂（V6 修正：客胜 43%>基线32%，D降越深客胜越高）
  | "A_UNDERDOG_QUAKE" // 准冷门震荡（62%）
  | "IDLE"
  | "NONE";

export interface EuV4Result {
  prediction: string; // 客不败 / 平局倾向 / 观望
  level: EuV4Level;
  info?: string;
  hShift: number;
  dShift: number;
  aShift: number;
  avgH: number;
  avgD: number;
  avgA: number;
  validCount: number;
  pin?: { initH: number; latestH: number } | null;
  b365?: { initH: number; latestH: number } | null;
}

/** 浮点取整到 2 位（防止 2.50→2.35 算出 -0.1499999 误判） */
const r2 = (x: number) => Math.round(x * 100) / 100;

/** 清洗入口：raw m.eu / pipeline trend → 标准 companies（复用 V3） */
export { cleanEu } from "./eu-v3.js";

export function quantEuropeanSniperV4(data: EuData): EuV4Result {
  const companies = data.companies ?? [];
  const base0 = { prediction: "观望", level: "IDLE" as const, hShift: 0, dShift: 0, aShift: 0, avgH: 0, avgD: 0, avgA: 0, validCount: companies.length, pin: null, b365: null };
  if (companies.length < 3) return base0;
  let sumIH = 0, sumLH = 0, sumID = 0, sumLD = 0, sumIA = 0, sumLA = 0;
  let pin: { initH: number; latestH: number } | null = null;
  let b365: { initH: number; latestH: number } | null = null;
  for (const c of companies) {
    sumIH += c.init.h; sumLH += c.latest.h;
    sumID += c.init.d; sumLD += c.latest.d;
    sumIA += c.init.a; sumLA += c.latest.a;
    if (c.id === "177") pin = { initH: c.init.h, latestH: c.latest.h };
    if (c.id === "281") b365 = { initH: c.init.h, latestH: c.latest.h };
  }
  const n = companies.length;
  const avgH = sumLH / n, avgD = sumLD / n, avgA = sumLA / n;
  const hShift = avgH - sumIH / n, dShift = avgD - sumID / n, aShift = avgA - sumIA / n;
  const base = { hShift, dShift, aShift, avgH, avgD, avgA, validCount: n, pin, b365 };

  // 【SSS·定盘星背离】365(大众)降≥0.15 + 平博(职业)升≥0.10 + 平博初始H≥2.0 → 反投下盘（82%）
  // 捕捉江原FC式杀猪盘；强队场景(H<2.0)反向36%必须排除；round2 防浮点边界误判
  if (b365 && pin && r2(b365.latestH - b365.initH) <= -0.15 && r2(pin.latestH - pin.initH) >= 0.10 && pin.initH >= 2.0) {
    return { ...base, prediction: "客不败", level: "SSS_VETO", info: `定盘星背离：365降${r2(b365.latestH - b365.initH).toFixed(2)}/平博升${r2(pin.latestH - pin.initH).toFixed(2)}` };
  }
  // 【SSS·弱势方弃守】avgH≥2.5 + 升≥0.10 → 客不败（81%）
  if (avgH >= 2.50 && hShift >= 0.10) {
    return { ...base, prediction: "客不败", level: "SSS_GLOBAL_DRIFT", info: `弱势主队弃守 H=${avgH.toFixed(2)}` };
  }
  // 【A·低平赔压制】均势盘 2.3≤H≤2.8 + D≤3.0 → 平局倾向/下盘（平局 36% / 下盘 70%）
  if (avgH >= 2.3 && avgH <= 2.8 && avgD <= 3.0) {
    return { ...base, prediction: "平局倾向", level: "A_DRAW_MAGNET", info: `均势+低平赔压制 D=${avgD.toFixed(2)}` };
  }
  // 【B·客胜催化剂】H升≥0.12 + D降≥0.10 + avgH≥2.20 → 客胜博胆（43%>基线32%）
  // V6 修正（吸收 V5 平局证伪）：H升+D降不是平局挤压，而是客胜资金涌入的"加速器"；
  // D降越深客胜越高（0.08→41%、0.10→43%、0.12→47%）；下盘口径 66% 为稳健兜底，客胜为博胆
  if (avgH >= 2.20 && hShift >= 0.12 && dShift <= -0.10) {
    return { ...base, prediction: "客胜", level: "S5_AWAY_CATALYST", info: `客胜催化：H升${hShift.toFixed(2)}/D降${dShift.toFixed(2)}` };
  }
  // 【A·准冷门震荡】avgA<4.0 + 降≥0.30 → 客不败（精英 62%）
  if (avgA < 4.0 && aShift <= -0.30) {
    return { ...base, prediction: "客不败", level: "A_UNDERDOG_QUAKE", info: `准冷门获支持 A=${avgA.toFixed(2)}` };
  }
  return { ...base, prediction: "观望", level: "IDLE" };
}
