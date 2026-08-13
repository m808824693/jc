/**
 * 分层门控决策引擎 V18（Tiered Decision Architecture · Surgical Pruning）
 * =========================================================================
 * 用户定稿（2026-08-13）：外科手术式剔除 —— "废弃一个 50% 胜率的信号，比提升它 5% 更重要"
 *
 * Tier 1（核武 · CORE）：直接触发，忽略后续所有信号
 *   - 亚盘：SSR_B365_SNIPER（83%）/ SR_EU_FLOW（81%）/ SSR_S16_PIVOT（88.9%）/ SR_S1_PURGE（77.8%）
 *   - 大小球：S_GOAL_BED（98%）/ SSS_ELITE_SNIPER（93%）
 *   - 欧赔 SSS：SSS_VETO（82%）/ SSS_GLOBAL_DRIFT（81%）
 * Tier 2（低保 · FALLBACK）：仅保留 7 天验证命中率 >70% 的非核武信号
 *   - 亚盘：S23_BLOCKED（实测 78% 主不败/56% 赢盘，原 80% 为 10 场小样本虚标）/ S22_BAIT（71% 历史）
 *   - 大小球：A_GLOBAL_FLOW（81%）/ A_MACAU_FLOOR（77%）/ A_ELITE_BREAK（78%）
 *   - ⛔ 已剔除（<70% 全归档 IDLE）：S23_WEAK(0%) / S5_AWAY_CATALYST(0/3) / A_UNDERDOG_QUAKE(37.5%)
 *     / A_DRAW_MAGNET(42.9%) / A_SENTRY / A_SURGEON / B_TREND / S11(50%) / S2(62.5%)
 * 异常标记（EXCEPTION · 强队受疑）：不再"驳回"——当检测到强队受疑/波动剧烈时，定义为"场次异常"，
 *   停止所有亚盘/大小球联动，改用 1X2 欧赔模型单独处理（它提醒你：这个盘口已脱离统计学常态）
 *
 * 纪律：
 *   1. 数据清洗同步——所有信号均基于 cleanEu / 180s 清洗后的数据计算
 *   2. 禁止重叠——Tier1 输出后旧版无条件让位
 *   3. 降级仓位——Tier2 仓位应为 Tier1 的 1/2~1/3（UI 层标注）
 */

export interface TierInfo {
  tier: 1 | 2 | 0;
  source: "CORE" | "FALLBACK" | "NONE";
  reason?: string;
}

/** Tier1 核武信号集合（亚盘/大小球/欧赔） */
const CORE_LEVELS = new Set([
  // 亚盘双轨猎手（374 场回测定型）
  "SSR_B365_SNIPER", // 83.3%  365 钉死+降水+超压
  "SR_EU_FLOW",      // 81.4%  欧赔主胜升+亚盘滞后
  // 亚盘 V18 外科手术版（2026-08-13 验证）
  "SSR_S16_PIVOT",   // 88.9%  平博职业偷跑（钉死+平博主水降≥0.12）
  "SR_S1_PURGE",     // 77.8%  升盘提纯（S1 原版 0/3 证伪后的数据修正版）
  // 大小球核武
  "S_GOAL_BED",      // 98%    温床大球
  "SSS_ELITE_SNIPER",// 93%    精英狙击小球
  // 欧赔 SSS 主力
  "SSS_VETO",        // 82%    定盘星背离
  "SSS_GLOBAL_DRIFT",// 81%    弱势弃守
]);

/** Tier2 兜底信号集合（仅 >70% 验证信号；<70% 已全部剔除归档 IDLE） */
const FALLBACK_LEVELS = new Set([
  // 亚盘 V14（历史验证值）
  "S23_BLOCKED",     // 78% 主不败（2026-08-13 实测；原 80% 为 10 场小样本虚标）
  "S22_BAIT",        // 71%（溢价诱多）
  // 大小球 V12（清洗后验证值）
  "A_GLOBAL_FLOW",   // 81%（共识流小球）
  "A_MACAU_FLOOR",   // 77%（澳定盘小球）
  "A_ELITE_BREAK",   // 78%（高水破格小球）
]);

/** 信号 → 分层标注 */
export function tierOf(level: string | null | undefined): TierInfo {
  if (!level || level === "IDLE" || level === "NONE") return { tier: 0, source: "NONE" };
  if (CORE_LEVELS.has(level)) return { tier: 1, source: "CORE" };
  if (FALLBACK_LEVELS.has(level)) return { tier: 2, source: "FALLBACK" };
  return { tier: 0, source: "NONE" }; // TRAP/TRAP_BIG_SCORE 等拦截类 + 已剔除的低质信号 → 不操作
}

/**
 * 强队受疑检测（场次异常标记 · EXCEPTION）
 * V18 语义修正：不再"驳回"任何信号——当检测到强队（avgH<2.0）欧赔反向/剧烈波动时，
 * 将该场次标记为"异常"，含义：停止亚盘/大小球联动，改用 1X2 欧赔单独处理。
 * 它不是错误信号，它提醒你：这个盘口已脱离统计学常态，联动模型不可信。
 * 判定条件（与 V17 相同）：
 *   a) 强队主胜大幅升水  hShift >= 0.15
 *   b) 平赔骤降          dShift <= -0.15
 *   c) 波动剧烈          max(|hShift|,|dShift|,|aShift|) >= 0.30
 */
export function detectStrongTeamTrap(eu: {
  level?: string;
  avgH?: number;
  hShift?: number;
  dShift?: number;
  aShift?: number;
}): { trap: boolean; reason?: string } {
  if (!eu || !eu.level) return { trap: false };
  // 欧赔自身已有明确方向结论（SSS 双雄 / 看衰主队的 A 级）→ 欧赔单独处理天然成立，非"异常"
  if (["SSS_VETO", "SSS_GLOBAL_DRIFT", "A_UNDERDOG_QUAKE", "S5_AWAY_CATALYST"].includes(eu.level)) return { trap: false };
  const avgH = eu.avgH ?? 0;
  if (avgH >= 2.0) return { trap: false }; // 仅强队（主胜赔率 < 2.0）适用
  const hShift = eu.hShift ?? 0;
  const dShift = eu.dShift ?? 0;
  const aShift = eu.aShift ?? 0;
  if (hShift >= 0.15) return { trap: true, reason: `强队受疑：主胜大幅升水 +${hShift.toFixed(2)}（avgH=${avgH.toFixed(2)}）` };
  if (dShift <= -0.15) return { trap: true, reason: `强队受疑：平赔骤降 ${dShift.toFixed(2)}（资金涌向平局）` };
  const maxVol = Math.max(Math.abs(hShift), Math.abs(dShift), Math.abs(aShift));
  if (maxVol >= 0.30) return { trap: true, reason: `强队波动剧烈：max|shift|=${maxVol.toFixed(2)} 无共识` };
  return { trap: false };
}

/**
 * 分层门控：对单个维度信号判定最终分层
 * @param level 该维度原始 level
 * @param euTrap 强队受疑检测结果（异常标记，V18 不再驳回）
 * @param dim 维度（保留参数兼容，V18 弃用）
 */
export function gateSignal(level: string | null | undefined, euTrap: { trap: boolean; reason?: string }, dim: "eu" | "ah" | "ou" = "ah"): TierInfo {
  void euTrap; void dim; // V18：强队受疑改为"异常标记"，不再驳回任何信号
  return tierOf(level);
}

/** 全维度分层汇总（用于裁判组主裁决） */
export function refereeGate(eu: { level?: string }, ah: { level?: string }, ou: { level?: string }): {
  verdict: "CORE" | "FALLBACK" | "IDLE";
  tier: 1 | 2 | 0;
  coreLevel?: string;
  fallbackLevel?: string;
} {
  const coreOrder = [ah.level, eu.level, ou.level]; // 亚盘双轨/V18 > 欧赔 SSS > 大小球核武
  for (const lv of coreOrder) {
    if (CORE_LEVELS.has(lv ?? "")) return { verdict: "CORE", tier: 1, coreLevel: lv };
  }
  const fbOrder = [ah.level, eu.level, ou.level];
  for (const lv of fbOrder) {
    if (FALLBACK_LEVELS.has(lv ?? "")) return { verdict: "FALLBACK", tier: 2, fallbackLevel: lv };
  }
  return { verdict: "IDLE", tier: 0 };
}
