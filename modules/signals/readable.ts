/**
 * readable.ts —— 决策指令集：精算信号 → 「人话」指令（生产环境对照）
 *
 * 数据来源：用户「决策指令映射表（生产环境对照）」为准；
 *   - 欧赔 V4 / 亚盘 V14 / 大小球 V12 的指令与置信度均按生产表
 *   - 旧亚盘 V12 时代信号名（S1/S2/S3/S11/S12/S14/S1_NOMINAL/S9）兼容保留
 *
 * 三层能力：
 *   1) getReadableDirective(prediction, level)  → 裁定输出（方向/大小球/星级/注解）
 *   2) getSignalNote(level)                      → 标签注解（hover 说明文字）
 *   3) getFinalAction(signal1x2, signalAH, signalOU) → 欧亚关联最终执行指令（UI 直接展示）
 *
 * 方向红线（大小球 V12）：
 *   S_GOAL_BED = 大球（98% 温床，唯一大球方向）；
 *   SSS_ELITE_SNIPER / A_ELITE_BREAK / A_MACAU_FLOOR / A_GLOBAL_FLOW = 小球（动态目标 ≤2/≤3）
 */

export interface ReadableDirective {
  /** 方向指令（人话，UI 直接展示） */
  dir: string;
  /** 大小球参考 */
  ball: string;
  /** 信心星级 0~5 */
  star: number;
  /** 置信度 % */
  acc: number;
  /** 注解：标签 hover 说明 */
  note: string;
}

const DIRECTIVES: Record<string, ReadableDirective> = {
  /* ───────────── 欧赔 1X2：机构态度 → 执行方向 ───────────── */
  SSS_VETO: { dir: "博冷，客队不败", ball: "小球(≤2)", star: 5, acc: 82, note: "检测到主胜赔率被机构死守（护盘）→ 主队赢不了 → 执行：客队不败" },
  SSS_GLOBAL_DRIFT: { dir: "防范，客队不败", ball: "小球(≤2)", star: 5, acc: 80, note: "检测到主胜赔率持续升水（弃守）→ 主队失血 → 执行：客队不败" },
  A_UNDERDOG_QUAKE: { dir: "博冷·客队赢", ball: "大球", star: 3, acc: 62, note: "检测到弱队赔率异动（资金涌入）→ 冷门有爆点 → 执行：博冷客队方向" },
  A_DRAW_MAGNET: { dir: "平局，博胆", ball: "小球(≤2)", star: 2, acc: 36, note: "检测到平赔显著偏低（市场暗示）→ 平局概率高 → 执行：博平" },
  S5_AWAY_CATALYST: { dir: "客胜，博胆", ball: "大球", star: 3, acc: 66, note: "检测到客胜赔率被压低（庄家引导）→ 客胜方向 → 执行：客胜博胆" },

  /* ───────────── 欧亚偏差（欧赔 vs 亚盘盘口背离） ───────────── */
  S23_BLOCKED: { dir: "主队，上盘", ball: "依大小球", star: 4, acc: 80, note: "检测到欧赔看好主队但亚盘只敢让浅盘（压盘）→ 庄家掩护主队 → 执行：买主队上盘" },
  S22_BAIT: { dir: "客队，下盘", ball: "依大小球", star: 4, acc: 71, note: "检测到欧赔看弱主队但亚盘强挂门槛（诱多）→ 陷阱 → 执行：买客队下盘" },
  S23_WEAK: { dir: "主队（上盘）倾向", ball: "依大小球", star: 3, acc: 67, note: "S23 弱化版（盘口位移）→ 上盘倾向 → 执行：轻仓上盘" },

  /* ───────────── 大小球：水位+降盘方向 → 执行球路 ───────────── */
  S_GOAL_BED: { dir: "大球", ball: "大球", star: 5, acc: 98, note: "检测到对阵天然高进球属性（温床）→ 进球爆发 → 执行：买大球" },
  SSS_ELITE_SNIPER: { dir: "小球", ball: "小球(≤动态目标)", star: 5, acc: 93, note: "检测到精英联赛降盘+小球被买（狙击）→ 庄家压盘买小 → 执行：买小球" },
  A_ELITE_BREAK: { dir: "小球", ball: "小球(≤动态目标)", star: 4, acc: 78, note: "检测到降盘却不降水（高位吸筹）→ 暗中买小 → 执行：买小球" },
  A_MACAU_FLOOR: { dir: "小球", ball: "小球(≤动态目标)", star: 4, acc: 77, note: "检测到澳门盘口低于市场均盘（压盘）→ 澳门买小 → 执行：买小球" },
  A_GLOBAL_FLOW: { dir: "小球", ball: "小球", star: 4, acc: 81, note: "检测到全市场一致降盘（共识）→ 人人买小 → 执行：跟买小球" },
  TRAP: { dir: "严禁入场", ball: "—", star: 0, acc: 0, note: "检测到深盘跳水（陷阱）→ 盘口不可信 → 执行：严禁入场" },
  TRAP_BIG_SCORE: { dir: "严禁买小", ball: "大爆预警", star: 0, acc: 0, note: "检测到盘不动但集体降水（大爆前兆）→ 有爆冷大比分 → 执行：严禁买小" },

  /* ───────────── 旧亚盘 V12 信号名（兼容保留） ───────────── */
  S1_NOMINAL: { dir: "客队不败", ball: "小球(≤2)", star: 4, acc: 75, note: "机构按兵不动，客队至少不败" },
  S2_STUBBORN: { dir: "主胜", ball: "小球(≤2)", star: 4, acc: 70, note: "机构看好主队，但进球很少" },
  S11_MIRROR: { dir: "客队不败", ball: "小球(≤3)", star: 3, acc: 65, note: "机构在诱上，不要去主队" },
  S9_SHALLOW_POWER: { dir: "主队赢", ball: "大球(≥3)", star: 4, acc: 72, note: "浅盘大热，主队火力全开" },
  S14: { dir: "首选客队不败，次选平局", ball: "小球", star: 5, acc: 82, note: "机构在死守主胜，主队赢不了" },
  S3: { dir: "博冷，客队赢", ball: "—", star: 3, acc: 62, note: "这是一个高赔率的防守反击局" },
  S12: { dir: "主队大胜", ball: "—", star: 5, acc: 85, note: "机构在强力推动，不必怀疑" },
  S1: { dir: "首选客队不败，次选平局", ball: "小球", star: 5, acc: 82, note: "机构在死守主胜，主队赢不了" },
};

const FALLBACK: ReadableDirective = {
  dir: "观望", ball: "无明确方向", star: 0, acc: 0, note: "观望，无有效方向：不要在这个比赛上浪费资金",
};

/** 裁定输出层：信号 level → 人话指令（未匹配/观望 → FALLBACK） */
export function getReadableDirective(prediction: string, level: string): ReadableDirective {
  if (!level || level === "IDLE" || level === "NONE") return FALLBACK;
  return DIRECTIVES[level] ?? FALLBACK;
}

/** 注解层：信号 level → 标签说明文字 */
export function getSignalNote(level: string): string {
  if (!level || level === "IDLE" || level === "NONE") return FALLBACK.note;
  return DIRECTIVES[level]?.note ?? FALLBACK.note;
}

/** 星级 → 显示串 */
export function starOf(star: number): string {
  const s = Math.max(0, Math.min(5, Math.round(star)));
  return "★".repeat(s) + "☆".repeat(5 - s);
}

/* ───────────── 欧亚关联决策翻译器（最终执行指令） ───────────── */
export interface SignalRef {
  level?: string;
  prediction?: string;
}

/**
 * 输入：当前触发的三盘信号 → 输出：人话执行指令列表（UI 直接展示）
 * 优先级：大小球（98% 必杀） > 亚盘（80%/71% 入场） > 欧赔（82%/80% 防守）
 */
export function getFinalAction(
  signal1x2: SignalRef | null | undefined,
  signalAH: SignalRef | null | undefined,
  signalOU: SignalRef | null | undefined
): string[] {
  const actions: string[] = [];

  // 1. 大小球优先级最高（98% 准确率）
  if (signalOU?.level === "S_GOAL_BED") actions.push("【强攻】大球（高置信 98%）");
  if (signalOU?.level === "A_GLOBAL_FLOW") actions.push("【跟进】小球（趋势 81%）");
  if (signalOU?.level === "SSS_ELITE_SNIPER") actions.push("【强攻】小球（精英狙击 93%）");
  if (signalOU?.level === "A_MACAU_FLOOR") actions.push("【跟进】小球（澳定盘 77%）");
  if (signalOU?.level === "A_ELITE_BREAK") actions.push("【跟进】小球（高水破格 78%）");
  if (signalOU?.level === "TRAP") actions.push("【禁入】大小球深盘跳水，两边都别碰");
  if (signalOU?.level === "TRAP_BIG_SCORE") actions.push("【预警】大爆风险，严禁买小");

  // 2. 亚盘信号（高胜率入场）
  if (signalAH?.level === "S23_BLOCKED") actions.push("【入场】买入主队（上盘）80%");
  if (signalAH?.level === "S22_BAIT") actions.push("【入场】买入客队（下盘）71%");
  if (signalAH?.level === "S23_WEAK") actions.push("【观察】上盘倾向（弱版 67%，轻仓）");

  // 3. 欧赔综合研判（防守向）
  if (signal1x2?.level === "SSS_VETO" || signal1x2?.level === "SSS_GLOBAL_DRIFT") {
    actions.push("【防守】主队可能不胜，客队不败");
  }
  if (signal1x2?.level === "S5_AWAY_CATALYST") actions.push("【博胆】客胜（激进，轻仓）");
  if (signal1x2?.level === "A_DRAW_MAGNET") actions.push("【博胆】平局（防守单）");

  return actions.length > 0 ? actions : ["【建议】保持观望，信号未共振"];
}

/* ───────────── 亚盘 AH → 竞彩 JC 指令转换器 ───────────── */
/**
 * 概念：竞彩没有「上盘/下盘」按钮，只有整数让球（-1/-2/+1/+2）的「让球胜平负」和「胜平负」。
 * 映射原则（用户决策指令集）：
 *   - 上盘（主让）0.5   → 让球胜（主队净胜 1 球+）
 *   - 上盘（主让）≥1.0  → 胜（无需让球，防平——竞彩让 -1 要赢 2 球，太难）
 *   - 上盘（主让）0.25  → 胜（平局保本）
 *   - 下盘（客受让）0.5/≥1.0 → 让球负（客队不败）
 *   - 下盘（客受让）0.25 → 平/负（双选）
 * 红线：永远只输出「胜/负」，竞彩「让平」赔率极低是毒药，剔除。
 */
export function convertToJingcai(
  prediction: string,
  handicap: number | null | undefined
): string {
  if (prediction !== "上盘" && prediction !== "下盘") return "观望（无亚盘方向）";
  if (handicap == null) return "观望（无盘口数据）";
  const h = Math.abs(handicap);
  if (prediction === "上盘") {
    if (h <= 0.25) return "胜（平局保本）";
    if (h < 1.0) return "让球胜";
    return "胜（无需让球，防平）";
  }
  // 下盘
  if (h <= 0.25) return "平/负（双选）";
  return "让球负（客不败）";
}

export interface JingcaiCmd {
  /** 竞彩可执行指令 */
  cmd: string;
  /** 覆盖检查说明 */
  note: string;
}

/**
 * 带竞彩整数盘覆盖检查的完整版：
 * 主指令 = 胜平负可操作方案；让球玩法在 note 中单独标注（过深 → 放弃）。
 * 防平判定：用市场「平局隐含概率」drawProb（%），≥30% 视为高平局风险 → 「胜，防平」；
 * 盘口线越高（净胜球期望越大）平局概率自然越低，此参数由市场赔率直接给出，比盘口推断更准。
 * 情况B：竞彩没有平半，0.25 盘让球玩法必然放弃 → 改胜平负「胜」/双选。
 * @param jcGoalLine 竞彩让球数（主让为负，如 -1/-2；客让为正 +1/+2）
 * @param drawProb 市场平局隐含概率（%），来自网易胜平负赔率去水归一
 */
export function convertToJingcaiFull(
  prediction: string,
  handicap: number | null | undefined,
  jcGoalLine: number | null | undefined,
  drawProb?: number | null
): JingcaiCmd {
  if (prediction !== "上盘" && prediction !== "下盘") return { cmd: "观望（无亚盘方向）", note: "" };
  if (handicap == null) return { cmd: "观望（无盘口数据）", note: "" };
  const h = Math.abs(handicap);
  const g = jcGoalLine == null ? null : Math.abs(jcGoalLine);
  // 平局风险：≥30% → 防平（002 平 32.4% → 防平；003 平 18.9% → 直接胜）
  const needDraw = drawProb != null && drawProb >= 30;
  const winCmd = needDraw ? "胜，防平" : "胜";

  if (prediction === "上盘") {
    // 情况B：0.25 平半，竞彩无此盘 → 让球玩法放弃，给胜平负方案
    if (h <= 0.25) return { cmd: needDraw ? "胜/平 双选" : "胜（平局保本）", note: "竞彩无平半盘，让球玩法放弃；胜平负「胜」主队赢 1 球即中" };
    // 情况A：竞彩让球比模型深 → 让球玩法放弃，胜平负「胜」仍可操作
    if (g != null && g > h) {
      return {
        cmd: winCmd,
        note: `模型预期净胜约${h.toFixed(2)}球，竞彩让${g}球需净胜${g + 1}球 → 让球玩法放弃；胜平负「胜」主队赢 1 球即中${needDraw ? `，但平局隐含概率 ${drawProb.toFixed(0)}% 较高，可双选防平` : ""}`,
      };
    }
    // 竞彩让球与模型匹配（让球玩法可操作，但需净胜 g+1 球偏深，不碰让球）
    if (g != null && g > 0) {
      return {
        cmd: winCmd,
        note: `让球玩法需净胜${g + 1}球偏深，放弃；胜平负「胜」${needDraw ? `平局概率 ${drawProb.toFixed(0)}% 较高，可双选防平` : "把握大"}`,
      };
    }
    // 无竞彩数据 → 基础档位映射
    return { cmd: convertToJingcai(prediction, handicap), note: "无竞彩让球数据，按亚盘档位映射" };
  }

  // 下盘
  if (h <= 0.25) return { cmd: "平/负（胜平负双选）", note: "竞彩无平半盘，双选平局/客胜" };
  if (g != null && g > h) return { cmd: "让球负（客不败）", note: `竞彩让${g}球比模型${h.toFixed(2)}球深，客队输${g - 1}球内仍算赢，更宽松` };
  return { cmd: convertToJingcai(prediction, handicap), note: g != null ? `竞彩让${g}球与模型${h.toFixed(2)}球匹配` : "" };
}
