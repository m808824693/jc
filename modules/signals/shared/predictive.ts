/**
 * 数据预判性校验（titan007 快照口径）· 2026-08-12 实测结论
 *
 * 背景：titan HandicapDataInterface（亚盘 oddskind=0 / 大小球 1 / 角球 3）对已完赛比赛
 *       返回"当前实时状态"（赛后/滚球终盘，modifyTime 晚于开赛 100+ 分钟）；
 *       欧赔 1x2 js 走势（points）保留赛前走势点，赛后停止更新（赛前数据）。
 *
 * 8 天实测（08-05~08-11，赛前有效=modifyTime 在开赛前 5min~12h）：
 *   欧赔  3071 场 → 赛前有效 96%（干净，验证结论可信）
 *   亚盘  3299 场 → 赛前有效 7%（89% 赛后 → 验证结论为"事后归因"）
 *   大小球 3302 场 → 赛前有效 5%（91% 赛后）
 *   角球   366 场 → 赛前有效 1%（97% 赛后）
 *
 * 推论：
 *   1. 欧赔 V1-V6 验证可信；亚盘/大小球/角球 V 系列验证需赛前快照重验
 *   2. titan 接口无法补拉历史赛前快照 → 只能从即日起赛前定时拉取当天比赛快照积累样本
 *   3. 所有回测脚本必须先过 isDataPredictive 过滤，否则结论无效
 */

/** kickoff "2026-08-09 10:30"（UTC+8）或秒级时间戳（"1786550400"/数字）→ 秒级时间戳 */
export function kickoffToTs(kickoff?: string | number | null): number | null {
  if (kickoff == null) return null;
  // 纯数字（秒级时间戳）直接转换
  if (typeof kickoff === "number") return Number.isNaN(kickoff) ? null : kickoff;
  const s = String(kickoff).trim();
  if (/^\d{9,11}$/.test(s)) return Number(s); // 秒级时间戳字符串
  if (!s) return null;
  const t = new Date(s.replace(" ", "T") + "+08:00").getTime() / 1000;
  return Number.isNaN(t) ? null : t;
}

export type DataStatus = "PRE" | "POST" | "INPLAY" | "TOO_EARLY" | "UNKNOWN";

/**
 * 判定快照是否具备预判性（用户原版函数 + 实测修正）
 * @param matchTime 开赛时间（秒级时间戳，或 kickoff 字符串）
 * @param modifyTime 赔率最后修改时间（秒级时间戳）
 * @returns PRE=赛前有效（5min~12h）/ POST=赛后滚球（不可用）/ INPLAY=赛中 / TOO_EARLY=过早（>12h 参考价值低）
 */
export function isDataPredictive(matchTime: number | string | null | undefined, modifyTime: number | null | undefined): { valid: boolean; reason: string; minutesBefore?: number } {
  const kick = typeof matchTime === "string" ? kickoffToTs(matchTime) : matchTime;
  if (kick == null || modifyTime == null) return { valid: false, reason: "UNKNOWN" };
  const last = Number(modifyTime);
  if (Number.isNaN(last)) return { valid: false, reason: "UNKNOWN" };
  // 赛后/滚球（实测 titan 对已完赛比赛 modifyTime 晚于开赛 100+ 分钟）
  if (last > kick + 3600) return { valid: false, reason: "EXPIRED_DATA" };
  const minutes = (kick - last) / 60;
  if (minutes < 0) return { valid: false, reason: "IN_PLAY" };
  if (minutes > 720) return { valid: false, reason: "TOO_EARLY" };
  return { valid: true, reason: "PRE", minutesBefore: Math.round(minutes) };
}

/**
 * 从 HandicapData 提取该公司/场次的"最后修改时间"（所有 details 的最大 modifyTime）
 * @param companies HandicapData.companies
 */
export function lastModifyOf(companies: Array<{ details?: Array<{ modifyTime?: number | string }> }>): number | null {
  let max: number | null = null;
  for (const c of companies ?? []) {
    for (const d of c.details ?? []) {
      const v = Number(d.modifyTime);
      if (v && (max == null || v > max)) max = v;
    }
  }
  return max;
}

/**
 * 从欧赔 points 提取最后走势时间（秒级时间戳）——欧赔无 modifyTime
 * @param companies eu.companies[]（含 points[]）
 * @param kickoff 用于补年份 "2026-08-09 10:30"
 */
export function euLastPointTs(companies: Array<{ points?: Array<{ time?: string }> }>, kickoff?: string): number | null {
  const year = kickoff ? kickoff.slice(0, 4) : "2026";
  let lastTs: number | null = null;
  for (const c of companies ?? []) {
    const pts = c.points ?? [];
    if (!pts.length) continue;
    const t = pts[pts.length - 1];
    const parts = String(t.time || "").trim().split(/\s+/);
    if (parts.length < 2) continue;
    const md = parts[0].split("-").map(Number), hm = parts[1].split(":").map(Number);
    if (md.length < 2 || hm.length < 2 || md.some(Number.isNaN) || hm.some(Number.isNaN)) continue;
    const ts = new Date(`${year}-${String(md[0]).padStart(2, "0")}-${String(md[1]).padStart(2, "0")}T${String(hm[0]).padStart(2, "0")}:${String(hm[1]).padStart(2, "0")}:00+08:00`).getTime() / 1000;
    if (!Number.isNaN(ts) && (lastTs == null || ts > lastTs)) lastTs = ts;
  }
  return lastTs;
}

/**
 * 亚盘/大小球/角球逐 num modifyTime 清洗（2026-08-12 用户定稿口径）
 * 规则：每条 detail（每个 num 线）modifyTime > kickoff + toleranceSec → 视为滚球信息丢弃
 *       tolerance 默认 60s：赛后 1 分钟内视为不过期保留，超过 1 分钟一律丢弃
 * @param companies HandicapData.companies（含 details[].modifyTime）
 * @param matchTime 开赛时间（秒级时间戳或 kickoff 字符串）
 * @param toleranceSec 容忍误差秒数，默认 60（用户定稿：>1 分钟即滚球丢弃）
 * @returns 清洗后的 companies（滚球 detail 已剔除；全部被剔除的公司移除）
 */
export function cleanByModify(
  companies: Array<{ details?: Array<{ modifyTime?: number | string; [k: string]: unknown }> }>,
  matchTime: number | string | null | undefined,
  toleranceSec = 60
): Array<{ details?: Array<{ modifyTime?: number | string; [k: string]: unknown }> }> {
  const kick = kickoffToTs(matchTime as any);
  if (kick == null) return companies ?? []; // 无开赛时间无法清洗，原样返回
  const cutoff = kick + toleranceSec;
  const out: Array<{ details?: Array<{ modifyTime?: number | string; [k: string]: unknown }> }> = [];
  for (const c of companies ?? []) {
    const kept = (c.details ?? []).filter((d) => {
      const mt = Number(d.modifyTime);
      if (!mt) return true; // 无 modifyTime 保留（无法判定）
      return mt <= cutoff;
    });
    if (kept.length) out.push({ ...c, details: kept });
  }
  return out;
}

/** 快捷：判定某条 detail 是否赛前有效（modifyTime ≤ kick + tolerance，默认 60s） */
export function isDetailPre( modifyTime: number | string | null | undefined, matchTime: number | string | null | undefined, toleranceSec = 60): boolean {
  const kick = kickoffToTs(matchTime as any);
  const mt = Number(modifyTime);
  if (kick == null || !mt) return true;
  return mt <= kick + toleranceSec;
}
