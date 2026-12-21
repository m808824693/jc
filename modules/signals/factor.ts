/**
 * modules/signals/factor.ts —— V20 因子库（Factor Library）打分
 *
 * 哲学：不再拼装"信号指令"，而是给每场比赛算一个 Alpha 分数。
 * 只找偏差（基线之外的信息），分数达到门槛才介入。
 *
 * 因子来源（全量 556 场主让盘验证，非小样本）：
 *   正向：主水≤0.80 极致挤压 91% / Δp≥0.40 欧赔强度 86% / 残差≤-0.18 压盘 86% / 线≥0.80 深度 84%
 *   反向：主水≥1.05 赔付溢出 客胜27-28% / 升盘≥0.25 高位接盘 客胜27%
 *
 * 门槛：≥60 介入（主不败 87%）· 30-60 观察 · <30 观望（825 场验证，基线 65%）
 * 9 月自适应：FACTOR_ENTER_MIN 环境变量可调（如跌破 65% 命中 → 提到 65）
 * 凯利仓位（简化版）：Alpha 60-70 → 1 单位 · 70-85 → 2 单位 · >85 → 4 单位 · <30 → 0
 */
/** 介入门槛（可用 FACTOR_ENTER_MIN 环境变量覆盖；9 月换季命中<65% 时建议调高） */
export const FACTOR_ENTER_MIN = Number(process.env.FACTOR_ENTER_MIN ?? 60);
/** 凯利仓位分档 */
export function kellyUnits(score: number): number {
  if (score > 85) return 4;
  if (score > 70) return 2;
  if (score >= 60) return 1;
  return 0;
}

/** 因子中文名（页面展示用） */
export const FACTOR_CN: Record<string, string> = {
  ULTRA_COMPRESSION: "水位极限下压",
  EU_INTENSITY: "欧赔强看好主队",
  LINE_DEPTH: "盘口深让",
  RES_COMPRESSION: "亚盘压盘掩护",
  PAYOUT_OVERFLOW: "主队高水有诈",
  SHIFT_RISK: "主胜升水弃守",
};
/** 因子英文名 → 中文（单个或列表） */
export function factorCn(name: string): string {
  return FACTOR_CN[name] ?? name;
}

export interface FactorScore {
  score: number;
  factors: { name: string; weight: number; hit: boolean; detail: string }[];
  decision: "介入" | "观察" | "观望";
  bias: "主不败" | "主胜" | null;
  /** 凯利仓位（0/1/2/4 基准单位） */
  kelly: number;
  info: string;
}

export interface FactorInput {
  /** 亚盘均线（主让为正） */
  line?: number | null;
  /** 主水（临盘均值） */
  homeW?: number | null;
  /** 欧赔强度差 pH - pA */
  diff?: number | null;
  /** 欧亚残差（亚盘线 - 理论线） */
  residual?: number | null;
  /** 主胜赔率位移（初→临） */
  hShift?: number | null;
}

/** 计算单场 Alpha 分数 */
export function calculateFactorAlpha(input: FactorInput): FactorScore {
  const line = Number(input.line ?? 0);
  const homeW = Number(input.homeW ?? 0);
  const diff = Number(input.diff ?? 0);
  const residual = Number(input.residual ?? 0);
  const hShift = Number(input.hShift ?? 0);

  const factors: FactorScore["factors"] = [];
  let score = 0;

  // ── 正向因子（同向叠加）──
  // +30 极致挤压：主水 ≤ 0.80（机构牺牲赔付降温，91% 主不败）
  if (homeW > 0 && homeW <= 0.80) {
    score += 30;
    factors.push({ name: "ULTRA_COMPRESSION", weight: 30, hit: true, detail: `主水 ${homeW.toFixed(2)} ≤ 0.80 极致挤压` });
  } else if (homeW > 0 && homeW <= 0.85) {
    score += 20;
    factors.push({ name: "ULTRA_COMPRESSION", weight: 20, hit: true, detail: `主水 ${homeW.toFixed(2)} ≤ 0.85 强挤压` });
  }
  // +25 欧赔强度：Δp ≥ 0.40（欧赔明显看好主队，86% 主不败）
  if (diff >= 0.40) {
    score += 25;
    factors.push({ name: "EU_INTENSITY", weight: 25, hit: true, detail: `Δp ${diff.toFixed(2)} ≥ 0.40 欧赔强背离` });
  } else if (diff >= 0.30) {
    score += 15;
    factors.push({ name: "EU_INTENSITY", weight: 15, hit: true, detail: `Δp ${diff.toFixed(2)} ≥ 0.30 欧赔中背离` });
  }
  // +20 盘口深度：线 ≥ 0.80（机构敢深让，84-85% 主不败）
  if (line >= 1.00) {
    score += 20;
    factors.push({ name: "LINE_DEPTH", weight: 20, hit: true, detail: `线 ${line.toFixed(2)} ≥ 1.00 深盘` });
  } else if (line >= 0.80) {
    score += 15;
    factors.push({ name: "LINE_DEPTH", weight: 15, hit: true, detail: `线 ${line.toFixed(2)} ≥ 0.80 中深盘` });
  }
  // +15 亚盘压盘：残差 ≤ -0.18（欧赔理论盘比实际盘深=机构压浅掩护，86% 主不败）
  if (residual <= -0.18) {
    score += 15;
    factors.push({ name: "RES_COMPRESSION", weight: 15, hit: true, detail: `残差 ${residual.toFixed(2)} ≤ -0.18 压盘` });
  }

  // ── 反向因子（负分拦截）──
  // -15 赔付溢出：主水 ≥ 1.05（庄家对主队赔付无信心，客胜 27-28%）
  if (homeW >= 1.05) {
    score -= 15;
    factors.push({ name: "PAYOUT_OVERFLOW", weight: -15, hit: true, detail: `主水 ${homeW.toFixed(2)} ≥ 1.05 赔付溢出（客胜风险）` });
  }
  // -10 高位接盘：升盘 ≥ 0.25（主胜赔率大幅上涨=弃守，客胜 27%）
  if (hShift >= 0.25) {
    score -= 10;
    factors.push({ name: "SHIFT_RISK", weight: -10, hit: true, detail: `hShift ${hShift.toFixed(2)} ≥ 0.25 主胜升水弃守` });
  }

  // ── 决策门槛（825 场全量验证：≥60 主不败 87% / 30-60 无效区间 / <30 主不败 55%≈基线）──
  // 门槛可用 FACTOR_ENTER_MIN 覆盖（9 月换季自适应）
  const decision = score >= FACTOR_ENTER_MIN ? "介入" : score >= 30 ? "观察" : "观望";
  const bias = score >= FACTOR_ENTER_MIN ? "主不败" : null;

  const factorNames = factors.filter((f) => f.hit).map((f) => f.name).join("+") || "无因子";
  return {
    score,
    factors,
    decision,
    bias,
    kelly: kellyUnits(score),
    info: `Alpha=${score}（${factorNames}）→ ${decision}${decision === "介入" ? ` 仓位${kellyUnits(score)}单位` : ""}`,
  };
}
