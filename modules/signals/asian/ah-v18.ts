/**
 * ⚽ 亚盘精算模型 V18 (Final Locked - Surgical Pruning)
 * =====================================================
 * 用户定稿：外科手术式剔除 —— 只保留 374 场验证命中率 ≥70% 的精英信号
 *
 * 【374 场全量验证结论（2026-08-13）】
 *   ✅ SSR_S16_PIVOT 职业偷跑：平博主水降 ≥0.12 → 上盘 88.9%（9 场）；≥0.09 → 70.0%（20 场）
 *   ✅ SR_S1_PURGE   升盘提纯：升盘≥0.25 + 主水降至≤0.90 → 上盘 77.8%（9 场）
 *       （S1 原版"名义升盘陷阱"=0/3 证伪，方向反了——升盘+高水时主队反而赢盘；本版为数据修正）
 *   ❌ S2 阻滞低水 62.5%（24 场）→ 剔除（<70%）
 *   ❌ S11 降盘镜像 50%（6 场）→ 剔除（<70%）
 *   ❌ S5 客胜催化 0/3、A_UNDERDOG 37.5%、S23_WEAK 0/3 → 剔除（已从 FALLBACK_LEVELS 移除）
 *
 * 输入：Bet365(8) 与 平博(47) 的赛前逐次流水（.train/titan/{id}_ah.json companies）
 * 输出：与现有 ah 信号结构兼容的 V18 结果
 */
export interface V18Result {
  prediction: string;
  level: string;
  info: string;
  line?: number | null;
  lineShift?: number;
  hW?: number;
  aW?: number;
  pinDrop?: number;
}

export function quantAsianSniperV18(
  companies: Record<string, { pre?: { time: string; home: number; away: number; line: number; lineText: string; state: string }[] } | undefined>,
  opts: { lineTol?: number; pinDropMin?: number; raiseShift?: number; raiseWaterMax?: number } = {}
): V18Result {
  const b365 = companies?.["8"]?.pre;
  const pin = companies?.["47"]?.pre;
  const base: V18Result = { prediction: "观望", level: "IDLE", info: "" };
  if (!b365?.length) return { ...base, info: "Bet365 流水缺失" };

  const first = b365[0];
  const last = b365[b365.length - 1];
  const lineShift = (last.line ?? 0) - (first.line ?? 0);
  const hW = last.home ?? 0;
  const aW = last.away ?? 0;

  // ═══ [SSR] S16 职业偷跑（平博先行者背离）→ 上盘 ═══
  // 盘口钉死（|lineShift|<0.05）+ 平博临盘主水 < 初盘主水 - 0.09/0.12 → 机构先行动作 → 买上盘
  // 验证：降≥0.09 → 70.0%（20场）；降≥0.12 → 88.9%（9场）；降≥0.15 → 100%（5场）
  const lineTol = opts.lineTol ?? 0.05;
  const pinDropMin = opts.pinDropMin ?? 0.12; // 生产默认 0.12（88.9%），0.09 为稳健版
  if (pin?.length && Math.abs(lineShift) < lineTol) {
    const pFirst = pin[0];
    const pLast = pin[pin.length - 1];
    const pinDrop = (pFirst.home ?? 0) - (pLast.home ?? 0);
    if (pinDrop >= pinDropMin) {
      return {
        prediction: "上盘",
        level: "SSR_S16_PIVOT",
        info: `职业偷跑：盘口钉死(${last.lineText})，平博主水 ${(pFirst.home ?? 0).toFixed(2)}→${(pLast.home ?? 0).toFixed(2)} 降 ${pinDrop.toFixed(2)}`,
        line: last.line, lineShift, hW, aW, pinDrop,
      };
    }
  }

  // ═══ [SR] S1 升盘提纯（S1 数据修正版）→ 上盘 ═══
  // 浅盘（|初盘|≤0.25）+ 升盘≥0.25 + 临盘主水降至≤0.90 → 真实升盘+资金涌入主队 → 买上盘
  // 验证：77.8%（9 场）；S1 原版（升盘+主水≥1.05→下盘）0/3 证伪不采用
  const raiseShift = opts.raiseShift ?? 0.25;
  const raiseWaterMax = opts.raiseWaterMax ?? 0.90;
  if (Math.abs(first.line ?? 0) <= 0.25 && lineShift >= raiseShift && hW <= raiseWaterMax) {
    return {
      prediction: "上盘",
      level: "SR_S1_PURGE",
      info: `升盘提纯：初盘${first.lineText}→临盘${last.lineText}(+${lineShift.toFixed(2)})，主水 ${(first.home ?? 0).toFixed(2)}→${hW.toFixed(2)}`,
      line: last.line, lineShift, hW, aW,
    };
  }

  return { ...base, lineShift, hW, aW };
}
