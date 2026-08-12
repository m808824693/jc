/**
 * Referee-V2 终极裁判组（概率溢出监控）
 *
 * 职责：各盘口独立输出 → 裁判组按精确 level 匹配输出「判词 + 行动指令 + 置信度」。
 *       绝不做硬依赖——孤岛信号按原胜率独立执行（保频率）。
 *
 * 7 天验证（08-05~08-11）：
 *   🔥 金叉共振（亚盘SSS_TRAP × 欧赔SSS）：0 场（8 月两稀有信号不重叠，9 月重点观察）
 *   🌪️ 混沌爆发（S_GOAL_BED + 欧赔hShift≥0.10）：15 场平局率 7%、≥3球 100%、≥4球 60%——大球暴击确认
 *   🛡️ 职业盾牌（亚盘SS_STUBBORN/SS_EXTREME × 欧赔SSS 同向下盘）：1/1 = 100%（法乙 0:0）
 *   🔍 孤岛精英（仅欧赔SSS）：81%（452场）/ 精英 79%
 */
export type RefAction = "HEAVY_UNDER" | "GO_BIG_OVER" | "STD_BET" | "FLOW_BET" | "DRAW_LOWSCORE" | "SCORE_HUNT" | "NONE";
export type RefVerdict = "GOLDEN_CROSS" | "CHAOS_BLOWOUT" | "SHIELD" | "PRECISION_DEFENSE" | "PRECISION_SCORE" | "ISLAND" | "IDLE";

export interface RefereeV2Result {
  verdict: RefVerdict;
  judgment: string;
  action: RefAction;
  confidence: number;
  detail: string;
}

export interface RefInputV2 {
  ahLevel?: string; // 亚盘 level（SSS_TRAP_STD/HIGH/ULTRA / SS_STUBBORN / SS_EXTREME ...）
  ahPrediction?: string; // 上盘 / 下盘
  ahLine?: number; // 亚盘即时均线
  ahWaterGap?: number; // 亚盘主客水位差
  euLevel?: string; // 欧赔 level（SSS / A / B_TRAP_DRAW ...）
  euHShift?: number; // 欧赔主胜位移
  euD?: number; // 欧赔即时平赔
  euH?: number; // 欧赔即时主胜
  ouLevel?: string; // 大小球 level（S_GOAL_BED ...）
  ouLine?: number; // 大小球即时均线
}

export function finalRefereeV2(input: RefInputV2): RefereeV2Result {
  const ah = input.ahLevel ?? "";
  const eu = input.euLevel ?? "";
  const euH = input.euHShift ?? 0;

  // 1. 🔥 金叉共振：亚盘 S1 名义升盘(SSS_TRAP*) + 欧赔 SSS（方向天然同向=看衰主队）
  if (ah.startsWith("SSS_TRAP") && eu === "SSS") {
    return { verdict: "GOLDEN_CROSS", judgment: "🔥 三盘金叉：精算与筹码同步共振", action: "HEAVY_UNDER", confidence: 95, detail: "亚盘名义升盘+欧赔弱势弃守齐指下盘，核武级重仓" };
  }
  // 2. 🌪️ 混沌爆发：欧赔看衰主队 + 温床大球 → 大球暴击（15场 ≥3球 100%，0 平局）
  if (input.ouLevel === "S_GOAL_BED" && euH >= 0.10) {
    return { verdict: "CHAOS_BLOWOUT", judgment: "🌪️ 混沌爆发：防线崩溃预警，拒绝平局", action: "GO_BIG_OVER", confidence: 90, detail: "欧赔主胜大幅反弹+温床高进球属性=大比分分胜负（≥3球100%/≥4球60%）" };
  }
  // 3. 🛡️ 职业盾牌：亚盘低水阻滞 + 欧赔 SSS + 同向下盘
  if ((ah.startsWith("SS_STUBBORN") || ah.startsWith("SS_EXTREME")) && eu === "SSS" && input.ahPrediction === "下盘") {
    return { verdict: "SHIELD", judgment: "✅ 双重确认：职业机构动作一致", action: "STD_BET", confidence: 85, detail: "亚盘低水死扛+欧赔弱势弃守，真指向，标准下盘" };
  }
  // 4. 🛡️ 精密防守：欧赔 D≤3.0 + 亚盘平手(|线|≤0.25) + 水位差<0.15 → 低比分/平局（180场 进球≤2 71%、平局36%）
  if (input.euD != null && input.euD <= 3.0 && input.ahLine != null && Math.abs(input.ahLine) <= 0.25 && input.ahWaterGap != null && input.ahWaterGap < 0.15) {
    // 5. 🎯 精密比分：精密防守 ∩ (欧赔 SSS_VETO 或 客胜催化) → 0:0/1:1/0:1（17场 平局47%、低分65%）
    // V6 提纯：加大小球均盘≤2.25 硬过滤（物理上限滤网；实测精密比分场 OU 均盘天然 1.73-2.18，过滤冗余但无害）
    if ((eu === "SSS_VETO" || eu === "S5_AWAY_CATALYST") && input.ouLine != null && input.ouLine <= 2.25) {
      return { verdict: "PRECISION_SCORE", judgment: "🎯 精密比分：极致便秘场", action: "SCORE_HUNT", confidence: 65, detail: "精密防守+机构弃守+低大小球=博 0:0/1:1/0:1（平局47%、总进球≤2 65%）" };
    }
    return { verdict: "PRECISION_DEFENSE", judgment: "🛡️ 精密防守：极度乏味模式", action: "DRAW_LOWSCORE", confidence: 71, detail: "欧赔低平赔+亚盘平手低水差=0-0/1-1 低比分（总进球≤2 71%、平局36%）" };
  }
  // 5. 🔍 孤岛精英：仅欧赔强信号（SSS_VETO 82% / SSS_GLOBAL_DRIFT 81% / B_HD_MIRROR 63%）
  if (eu === "SSS" || eu === "SSS_VETO" || eu === "S5_AWAY_CATALYST") {
    const conf = eu === "SSS_VETO" ? 82 : eu === "SSS_GLOBAL_DRIFT" || eu === "SSS" ? 81 : 66;
    const label = eu === "S5_AWAY_CATALYST" ? "客胜催化剂" : "弱势主队弃守";
    return { verdict: "ISLAND", judgment: `🔍 欧赔孤岛：${label}信号`, action: "FLOW_BET", confidence: conf, detail: `仅欧赔单信号（下盘${conf}%/客胜博胆43%），流水下单` };
  }
  return { verdict: "IDLE", judgment: "建议观望", action: "NONE", confidence: 0, detail: "无裁判组判词" };
}
