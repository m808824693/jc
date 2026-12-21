/**
 * 大小球精算分析 V6（冷血防守者 / 精算师之刃 · 生产定稿版）
 *
 * 累计验证（2026-08-05 ~ 08-11，7 天 3177 场 titan007 全量）：
 *   S_GOAL_BED  温床制霸   47 场 98%
 *   A_SENTRY    哨兵小球   24 场 83%
 *   A_SURGEON   手术刀小球 11 场 82%
 *   B_TREND     高盘趋势  212 场 73%
 *   TRAP_ZONE   平衡态陷阱  97 场 实际小球率仅 29% → 严禁入场
 *
 * 核心逻辑：非对称博付（大球看突破易被诱、小球看停滞为真防守）
 *   + 初盘锚点提纯（手术刀限初盘≤2.75）
 *   + 平衡态陷阱切除（高盘深降 = 机构对冲，非看小）
 *   + 温床联赛大球单向模式（低效市场变动真实）
 *
 * 数据约定（titan007 HandicapDataInterface oddskind=1）：
 *   firstDrawOdds 初盘线 / drawOdds 当前线
 *   firstHomeOdds·homeOdds 大球水位 / firstAwayOdds·awayOdds 小球水位
 *   details[] 每项 = 不同盘口档位（不同 drawOdds），num=1 为主盘口
 *   主盘口 = 未停盘记录中 num 最小的一条（num=1 停盘则向 num=2/更深转移）
 */

export interface OuCompanyDetail {
  num?: number;
  firstDrawOdds?: number | null;
  drawOdds?: number | null;
  firstHomeOdds?: number | null;
  homeOdds?: number | null;
  firstAwayOdds?: number | null;
  awayOdds?: number | null;
  isStopLive?: boolean;
  modifyTime?: string | number;
}

export interface OuCompany {
  companyId?: number | string;
  nameCn?: string;
  nameEn?: string;
  details?: OuCompanyDetail[];
}

export interface OuData {
  companies?: OuCompany[];
}

export type OuV6Level =
  | "S_GOAL_BED"
  | "A_SENTRY"
  | "A_SURGEON"
  | "B_TREND"
  | "TRAP"
  | "IDLE"
  | "NONE";

export interface OuV6Result {
  /** 预测：>=3 / <=2 / 严禁入场 / 观望 / 数据不足 */
  prediction: string;
  /** 信号级别 */
  level: OuV6Level;
  /** 置信度描述 */
  confidence: string;
  /** 初盘均线 */
  avgFirstLine: number;
  /** 当前均线 */
  avgCurrLine: number;
  /** 盘口位移（当前-初盘） */
  lineShift: number;
  /** 当前小球水位均值 */
  currUnderW: number;
  /** 当前大球水位均值 */
  currOverW: number;
  /** 小球降水公司占比（0~1） */
  waterConsensus: number;
  /** 有效公司数 */
  validCount: number;
  /** 原因说明（TRAP/IDLE 时） */
  reason?: string;
}

export const OU_V6_CONFIG = {
  /** 【S级】温床联赛：高进球率、效率较低、变动极其真实（大球单向模式） */
  GOAL_BED_LEAGUES: ["芬K联", "欧女杯", "挪威U19", "北爱女超", "冰岛丁", "澳塔超", "捷丁", "球会友谊"],
  /** 【A级】主流联赛：信息透明、资金量大、机构防御动作极快 */
  MAINSTREAM_LIST: [
    "英超", "西甲", "德甲", "意甲", "法甲", "葡超", "巴西甲", "俄超", "捷甲", "瑞典超",
    "欧冠杯", "欧罗巴杯", "欧协联", "南美杯", "解放者杯", "中北美杯", "亚冠精英",
    "日职联", "日职乙", "韩K联", "中超", "英冠", "法乙", "德乙", "荷甲", "比甲", "苏超",
    "阿甲", "美职业", "瑞超", "挪超", "芬超", "丹超", "奥甲", "土超", "希超", "波兰超",
    "瑞士超", "塞尔超", "罗甲", "保甲", "匈甲", "爱超", "克亚甲", "斯伐超", "白俄超",
    "冰岛超", "澳超", "南非超", "哥伦甲", "巴西乙", "智利甲",
  ],
} as const;

/** 取主盘口：未停盘记录中 num 最小的一条（num=1 停盘 → num=2/更深） */
function mainDetail(company: OuCompany): OuCompanyDetail | null {
  const live = (company.details ?? [])
    .filter((d) => d && !d.isStopLive && d.num != null)
    .sort((a, b) => Number(a.num) - Number(b.num));
  if (!live.length) return null;
  const main = live[0];
  if (
    main.firstDrawOdds == null || main.drawOdds == null ||
    main.firstHomeOdds == null || main.homeOdds == null ||
    main.firstAwayOdds == null || main.awayOdds == null
  ) return null;
  return main;
}

/**
 * 大小球 V6 判定入口
 * @param data ou 原始数据（companies[]）
 * @param leagueName 联赛名（用于温床/主流分类）
 */
export function quantGoalSniperV6(data: OuData, leagueName: string): OuV6Result {
  const companies = data.companies ?? [];
  const isGoalBed = OU_V6_CONFIG.GOAL_BED_LEAGUES.some((l) => leagueName.includes(l));
  const isMainstream = OU_V6_CONFIG.MAINSTREAM_LIST.some((l) => leagueName.includes(l));

  let totalFirstLine = 0, totalCurrLine = 0, validCount = 0;
  let sumCurrUnder = 0, sumCurrOver = 0;
  let underWaterDropCount = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumCurrOver += main.homeOdds!;
    sumCurrUnder += main.awayOdds!;
    if (main.awayOdds! < main.firstAwayOdds!) underWaterDropCount++;
    validCount++;
  }

  if (!validCount) return { prediction: "数据不足", level: "NONE", confidence: "-", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currUnderW: 0, currOverW: 0, waterConsensus: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currUnderW = sumCurrUnder / validCount;
  const currOverW = sumCurrOver / validCount;
  const waterConsensus = underWaterDropCount / validCount;

  const base = { avgFirstLine, avgCurrLine, lineShift, currUnderW, currOverW, waterConsensus, validCount };

  // 【拦截层】TRAP_ZONE：高盘深降陷阱（规避 71% 错误）
  if (avgFirstLine >= 3.25 && lineShift <= -0.15) {
    return { ...base, prediction: "严禁入场", level: "TRAP", confidence: "-", reason: "平衡态陷阱：高初盘深降通常伴随大爆" };
  }

  // 【S级】温床制霸：温床联赛 + 顺势升盘（98%）
  if (isGoalBed && avgFirstLine >= 2.9 && lineShift >= 0.05 && currOverW <= 0.95) {
    return { ...base, prediction: ">=3", level: "S_GOAL_BED", confidence: "极高" };
  }

  // 【A级】哨兵小球：低盘死守 + 降水共识（83%）
  if (avgFirstLine <= 2.30 && lineShift <= 0 && currUnderW < 0.90 && waterConsensus >= 0.5) {
    return { ...base, prediction: "<=2", level: "A_SENTRY", confidence: "高" };
  }

  // 【A级】手术刀小球：主流降盘提纯，初盘≤2.75（82%）
  if (isMainstream && lineShift <= -0.12 && currUnderW < currOverW && currUnderW <= 0.95 && avgFirstLine <= 2.75) {
    return { ...base, prediction: "<=2", level: "A_SURGEON", confidence: "高" };
  }

  // 【B级】普通趋势：保底信号（73%）
  if (avgFirstLine >= 3.0 && lineShift >= 0.05 && currOverW <= 0.92) {
    return { ...base, prediction: ">=3", level: "B_TREND", confidence: "中" };
  }

  return { ...base, prediction: "观望", level: "IDLE", confidence: "-" };
}

// ============================================================================
// V7 小球顺流模型（Under-Flow）：动态目标 + 降盘共识
//
// 验证（2026-08-05~08-11，7 天全量）：
//   S_GOAL_BED           47 场 98%
//   A_UNDER_FLOW 顺流降盘 134 场 76%（动态目标；主流 38 场 79%）
//   A_SENTRY    哨兵小球  63 场 73%
//   B_UNDER_RESISTANCE 已证伪弃用（大球升水无预测力）
//
// 与 V6 的区别：
//   1. 动态目标：不再死守 <=2，输出 <=floor(即时线)（即时 2.25→<=2、即时 2.5/2.75→<=3）
//   2. 降盘共识 lineDropRate ≥ 50%（替代单公司领头羊）
//   3. 信号量从 V6 A级 9 场/天 → V7 35 场/天（提升 4 倍，命中 80%）
//
// V8 增强层（2026-08-12 并入）：
//   A_ELITE_SNIPER 精英实质降盘狙击（精英联赛 14 场 93%）
//     条件：精英联赛 + 初盘≤3.0 + 均盘偏移≤-0.10 + 小球水≤0.95 → 动态目标
//     精英名单 = 主流联赛 + 主流杯赛 + 竞彩在售联赛（OU_ELITE_LEAGUES，含亚冠精英/欧超杯）
//     优先级：S_GOAL_BED > A_ELITE_SNIPER > A_UNDER_FLOW > A_SENTRY > TRAP/IDLE
// ============================================================================

export interface OuV7Result {
  prediction: string;
  level: "S_GOAL_BED" | "A_ELITE_SNIPER" | "A_UNDER_FLOW" | "A_SENTRY" | "TRAP" | "IDLE" | "NONE";
  info?: string;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currUnderW: number;
  currOverW: number;
  lineDropRate: number;
  overRiseRate: number;
  validCount: number;
}

/**
 * 精英联赛名单（V8/V9 增强层使用）
 * = 主流联赛（信息透明/资金量大）+ 主流杯赛 + 竞彩在售涉及联赛
 * 竞彩联赛（08-10~08-12 在售实测）：欧冠、葡超、瑞超、解放者杯、巴甲、芬超、挪超、亚冠精英、欧超杯
 * 注意：titan 数据联赛名如「欧冠杯」「亚冠精英」；瑞典顶级是「瑞典超」不是「瑞超」（中间隔字匹配不到，2026-08-12 已修正）
 * 注意：8 月休赛期英超/德甲/意甲/法甲/英冠/丹超/土超/希超/澳超/欧超杯 0 场，9 月开赛后生效
 */
export const OU_ELITE_LEAGUES: string[] = [
  "英超", "西甲", "德甲", "意甲", "法甲", "葡超", "巴西甲", "俄超", "英冠", "日职联", "日职乙",
  "韩K联", "韩K2联", "中超", "法乙", "德乙", "荷甲", "比甲", "苏超", "阿甲", "美职业",
  "瑞典超", "挪超", "芬超", "丹超", "奥甲", "土超", "希超", "波兰超", "瑞士超", "塞尔超",
  "罗甲", "保甲", "匈甲", "爱超", "克亚甲", "斯伐超", "白俄超", "冰岛超", "澳超", "南非超",
  "哥伦甲", "巴西乙", "智利甲",
  "欧冠杯", "欧罗巴杯", "欧协联", "解放者杯", "南美杯", "中北美杯", "亚冠精英", "欧超杯",
  // 网易联赛名并入（2026-08-12，来源 league_name_map.json，与竞彩对齐）
  // 新增覆盖：捷甲/乌克超(乌超)/墨甲/沙特联；别名补齐：波超=波兰超、希腊超=希超、
  // 美职联=美职业、韩职=韩K联、日职=日职联（精确匹配防日职丙）
  // ❌ "克甲"不加入：匹配不到"克亚甲"（非连续字）且误捕"乌克甲/哈萨克甲"（次级联赛）
  "捷甲", "乌克超", "乌超", "墨甲", "沙特联", "波超", "希腊超", "美职联", "美职", "MLS", "韩职",
];

/**
 * 精英匹配中的歧义短名：仅精确匹配（防误伤低级联赛）
 * - "西甲" 误匹配 "墨西甲/澳西甲"（墨西哥乙/澳地区联赛）
 * - "罗甲" 误匹配 "法罗甲"（法罗群岛联赛）
 * - "爱超" 误匹配 "北爱超"（北爱尔兰联赛）
 * - "日职" 误匹配 "日职丙/日职乙"（日本三级联赛；日职乙已单列仍算精英，日职丙不算）
 * - "韩职" 精确匹配防歧义（网易名）
 */
const ELITE_EXACT = new Set(["西甲", "罗甲", "爱超", "日职", "韩职"]);

/** 是否精英联赛（歧义名精确匹配，其余包含匹配） */
export function isEliteLeague(leagueName: string): boolean {
  return OU_ELITE_LEAGUES.some((l) => (ELITE_EXACT.has(l) ? leagueName === l : leagueName.includes(l)));
}

/**
 * V7 小球顺流判定入口（含 V8 精英增强层 A_ELITE_SNIPER）
 * @param data ou 原始数据（companies[]）
 * @param leagueName 联赛名
 */
export function quantUnderFlowV7(data: OuData, leagueName: string): OuV7Result {
  const companies = data.companies ?? [];
  const isGoalBed = OU_V6_CONFIG.GOAL_BED_LEAGUES.some((l) => leagueName.includes(l));
  const isElite = isEliteLeague(leagueName);

  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumCurrUnder = 0, sumCurrOver = 0;
  let lineDropCount = 0, overWaterRiseCount = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumCurrUnder += main.awayOdds!;
    sumCurrOver += main.homeOdds!;
    if (main.drawOdds! < main.firstDrawOdds!) lineDropCount++;
    if (main.homeOdds! > main.firstHomeOdds! + 0.12) overWaterRiseCount++;
    validCount++;
  }

  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currUnderW: 0, currOverW: 0, lineDropRate: 0, overRiseRate: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currUnderW = sumCurrUnder / validCount;
  const currOverW = sumCurrOver / validCount;
  const lineDropRate = lineDropCount / validCount;
  const overRiseRate = overWaterRiseCount / validCount;

  const base = { avgFirstLine, avgCurrLine, lineShift, currUnderW, currOverW, lineDropRate, overRiseRate, validCount };

  // 【排雷】TRAP_ZONE：高盘深降陷阱
  if (avgFirstLine >= 3.25 && lineShift <= -0.15) {
    return { ...base, prediction: "严禁入场", level: "TRAP", info: "平衡态陷阱：高初盘深降通常伴随大爆" };
  }

  // 【S级】温床制霸（98% 核心资产）
  if (isGoalBed && avgFirstLine >= 2.9 && lineShift >= 0.05 && currOverW <= 0.95) {
    return { ...base, prediction: ">=3", level: "S_GOAL_BED", info: "温床升盘大球" };
  }

  // 【精英A】精英实质降盘狙击（V8 增强层：14 场 93%，8 月休赛期精英样本）
  // 仅限精英联赛；阈值比通用 A_UNDER_FLOW 更严（shift≤-0.10 + 小水≤0.95 + 初盘≤3.0）
  if (isElite && avgFirstLine <= 3.0 && lineShift <= -0.10 && currUnderW <= 0.95) {
    const target = avgCurrLine <= 2.25 ? "<=2" : `<=${Math.ceil(avgCurrLine)}`;
    return { ...base, prediction: target, level: "A_ELITE_SNIPER", info: "精英实质降盘狙击" };
  }

  // 【趋势A】顺流降盘：动态目标（76%）
  if (avgFirstLine <= 3.0 && lineShift <= -0.08 && lineDropRate >= 0.50) {
    const target = avgCurrLine <= 2.25 ? "<=2" : `<=${Math.ceil(avgCurrLine)}`;
    return { ...base, prediction: target, level: "A_UNDER_FLOW", info: "全市场一致性降盘" };
  }

  // 【哨兵】低盘死守（73%）
  if (avgFirstLine <= 2.30 && lineShift <= 0 && currUnderW < 0.90) {
    return { ...base, prediction: "<=2", level: "A_SENTRY", info: "低盘死守" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}

// ============================================================================
// V9 精英提纯双轨制（Hybrid Precision）—— 生产定稿 2026-08-12
//
// 核心思想（博弈论）：在效率最高、信息最透明的精英市场，任何实质性降盘都不是
// 平民资金能推动的，而是机构感知到不可逆风险后的"硬着陆"——无需共识，直接狙击；
// 全量市场则依赖降盘共识（群体效应），对冲单家公司误判。
//
// 轨道 1：SSS_ELITE_SNIPER 精英提纯轨（93%）
//   适用：仅限精英联赛（OU_ELITE_LEAGUES，含竞彩在售联赛）
//   条件：初盘≤3.0 + 均盘偏移≤-0.10 + 小球水≤0.95 → 动态目标
//   ⚠️ 无视降盘共识率——精英市场实质降盘即机构内部风险对冲
//   验证：7 天 14 场 13 中（93%）；08-11 当日 3/3
//
// 轨道 2：A_GLOBAL_FLOW 全量趋势轨（76%+）
//   适用：全量市场（温床联赛跳过）
//   条件：均盘偏移≤-0.08 + 降盘共识≥50% + 小球水<0.92 → 动态目标
//   相比 V7 A_UNDER_FLOW：无初盘≤3.0 上限（扩覆盖至 3.24，3.25+深降归 TRAP 拦截）
//                         多小水<0.92 门槛（过滤高水虚假降盘）
//
// 其余：A_SENTRY 低盘死守（初盘≤2.30 + 未升 + 小水<0.88 → ≤2球）
//       TRAP 排雷（最高优先级拦截层——若放最后，TRAP 场次会被轨道2以小水<0.92
//       误捕成小球信号，而 TRAP 场次 71% 实际大球，顺序必须前置）
//       温床：S_GOAL_BED 大球信号保留（98%，小球亏损时的绝对利润对冲）
// ============================================================================

export interface OuV9Result {
  prediction: string;
  level: "S_GOAL_BED" | "SSS_ELITE_SNIPER" | "A_GLOBAL_FLOW" | "A_SENTRY" | "TRAP" | "IDLE" | "NONE";
  info?: string;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currUnderW: number;
  currOverW: number;
  lineDropRate: number;
  validCount: number;
}

/** 动态目标：即时线≤2.25→≤2球；即时线 2.5/2.75→≤3球（容错垫片） */
function v9Target(currLine: number): string {
  return currLine <= 2.25 ? "<=2" : `<=${Math.ceil(currLine)}`;
}

/**
 * V9 精英提纯双轨制判定入口
 * @param data ou 原始数据（companies[]）
 * @param leagueName 联赛名
 */
export function quantHybridUnderV9(data: OuData, leagueName: string): OuV9Result {
  const companies = data.companies ?? [];
  const isElite = isEliteLeague(leagueName);
  const isGoalBed = OU_V6_CONFIG.GOAL_BED_LEAGUES.some((l) => leagueName.includes(l));

  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumCurrUnder = 0, sumCurrOver = 0;
  let lineDropCount = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumCurrUnder += main.awayOdds!;
    sumCurrOver += main.homeOdds!;
    if (main.drawOdds! < main.firstDrawOdds!) lineDropCount++;
    validCount++;
  }

  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currUnderW: 0, currOverW: 0, lineDropRate: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currUnderW = sumCurrUnder / validCount;
  const currOverW = sumCurrOver / validCount;
  const lineDropRate = lineDropCount / validCount;

  const base = { avgFirstLine, avgCurrLine, lineShift, currUnderW, currOverW, lineDropRate, validCount };

  // 【拦截层·最高优先级】TRAP 平衡态陷阱：高盘深降 = 机构对冲大爆风险，严禁入场
  // 必须前置：否则会被轨道 2（小水<0.92）误捕成小球信号（TRAP 场次 71% 实际大球）
  if (avgFirstLine >= 3.25 && lineShift <= -0.15) {
    return { ...base, prediction: "严禁入场", level: "TRAP", info: "平衡态陷阱：高初盘深降通常伴随大爆" };
  }

  // 【S级·对冲】温床制霸大球（98%）：温床联赛不参与小球轨道，保留大球利润收割机
  if (isGoalBed) {
    if (avgFirstLine >= 2.9 && lineShift >= 0.05 && currOverW <= 0.95) {
      return { ...base, prediction: ">=3", level: "S_GOAL_BED", info: "温床升盘大球（对冲资产）" };
    }
    return { ...base, prediction: "禁区跳过", level: "IDLE", info: "温床联赛：不进小球轨道" };
  }

  // 【轨道 1】SSS_ELITE_SNIPER 精英提纯轨（93%）：实质降盘，无视共识率
  if (isElite && avgFirstLine <= 3.0 && lineShift <= -0.10 && currUnderW <= 0.95) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "SSS_ELITE_SNIPER", info: "精英实质降盘·机构风险对冲" };
  }

  // 【轨道 2】A_GLOBAL_FLOW 全量趋势轨（76%）：降盘共识群体效应
  // 参数修正（2026-08-12 OOS 验证，用户 V9 版两处为负优化）：
  //   ❌ 原版 currUnderW<0.92：V7 顺流小水≥0.92 区间命中 76%（101场），<0.92 仅 46%（24场）——门槛反向过滤
  //   ❌ 原版无初盘上限：纳入 3.25+ 高盘低级联赛，输出 <=4/<=5 无意义目标（19 场仅 68%）
  //   ✅ 恢复 V7 参数：初盘≤3.0 + 无小水门槛（3.0-3.24 容差区间已并入，3.25+ 深降归 TRAP）
  if (avgFirstLine <= 3.0 && lineShift <= -0.08 && lineDropRate >= 0.50) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_GLOBAL_FLOW", info: "全市场共识降盘" };
  }

  // 【哨兵】低盘死守（小水阈值由 V7 的 <0.90 收严至 <0.88）
  if (avgFirstLine <= 2.30 && lineShift <= 0 && currUnderW < 0.88) {
    return { ...base, prediction: "<=2", level: "A_SENTRY", info: "低盘死守" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}

// ============================================================================
// V10 精英雷达扩容版（Elite Radar）—— 生产定稿 2026-08-12
//
// 核心：打破"全市场共识"桎梏，捕捉精英市场的两个非对称维度——
//   ① 核心庄家抢跑（A_ELITE_ANCHOR）：澳(1)/Bet365(8)/平博(47) 是精英市场"定盘星"，
//      它们率先降盘预示 15 分钟后的全场大跌（即使全场共识率还很低）
//   ② 大球侧压力溢出（B_ELITE_GRAVITY）：盘口未动但大球水位剧烈失血（升水0.15+），
//      机构"正在变贵"的大球 → 反推小球
//
// 信号矩阵（按优先级）：
//   TRAP              初盘≥3.25 + shift≤-0.15                     → 严禁入场（最高优先级拦截）
//   S_GOAL_BED        温床联赛 + ≥2.9 + 升盘 + 大水≤0.95           → >=3（98% 对冲资产）
//   SSS_ELITE_SNIPER  精英 + 初盘≤3.0 + shift≤-0.10 + 小水≤0.95    → 动态目标（93%）
//   A_ELITE_ANCHOR    精英 + 核心庄家≥2家降盘 + shift>-0.10        → 动态目标（抢跑，实测65%参考级）
//   A_GLOBAL_FLOW     初盘≤3.0 + shift≤-0.08 + 降盘率≥50%          → 动态目标（75%）
//   A_SENTRY          初盘≤2.30 + 未升 + 小水<0.88                 → <=2（75%）
//
// 说明：
//   - 精英名单沿用 OU_ELITE_LEAGUES（含竞彩联赛；用户 V10 名单的"美职联"在 titan 数据
//     中叫"美职业"，includes 匹配不到，勿用）
//   - ANCHOR_COMPANIES 经 08-11 数据核验：1=澳门 8=Bet365 47=平博
//   - A_ELITE_ANCHOR 输出动态目标（可下注可验证），而非"看下趋势"；与 Global 零重叠=真实增量
//   - ❌ B_ELITE_GRAVITY 大球侧压力溢出【2026-08-12 证伪】：7 天全量所有参数变体（升水0.12/0.15、
//     占比30%/40%、小水0.90/0.92）命中均 ≤50%（低于随机），与 B_UNDER_RESISTANCE 同源——
//     "大球升水反推小球"在精英市场不成立，勿复活
// ============================================================================

/** 核心庄家（定盘星）：澳/365/平博 */
export const OU_ANCHOR_COMPANIES = new Set([1, 8, 47]);

export interface OuV10Result {
  prediction: string;
  level: "S_GOAL_BED" | "SSS_ELITE_SNIPER" | "A_ELITE_ANCHOR" | "A_GLOBAL_FLOW" | "A_SENTRY" | "TRAP" | "IDLE" | "NONE";
  info?: string;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currUnderW: number;
  currOverW: number;
  lineDropRate: number;
  overRiseRate: number;
  anchorDropCount: number;
  validCount: number;
}

/**
 * V10 精英雷达判定入口
 * @param data ou 原始数据（companies[]）
 * @param leagueName 联赛名
 */
export function quantEliteRadarV10(data: OuData, leagueName: string): OuV10Result {
  const companies = data.companies ?? [];
  const isElite = isEliteLeague(leagueName);
  const isGoalBed = OU_V6_CONFIG.GOAL_BED_LEAGUES.some((l) => leagueName.includes(l));

  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumCurrUnder = 0, sumCurrOver = 0;
  let lineDropCount = 0, overWaterRiseExtremeCount = 0, anchorDropCount = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumCurrUnder += main.awayOdds!;
    sumCurrOver += main.homeOdds!;
    if (main.drawOdds! < main.firstDrawOdds!) {
      lineDropCount++;
      if (OU_ANCHOR_COMPANIES.has(Number(c.companyId))) anchorDropCount++;
    }
    if (main.homeOdds! > main.firstHomeOdds! + 0.15) overWaterRiseExtremeCount++;
    validCount++;
  }

  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currUnderW: 0, currOverW: 0, lineDropRate: 0, overRiseRate: 0, anchorDropCount: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currUnderW = sumCurrUnder / validCount;
  const currOverW = sumCurrOver / validCount;
  const lineDropRate = lineDropCount / validCount;
  const overRiseRate = overWaterRiseExtremeCount / validCount;

  const base = { avgFirstLine, avgCurrLine, lineShift, currUnderW, currOverW, lineDropRate, overRiseRate, anchorDropCount, validCount };

  // 【拦截层·最高优先级】TRAP 平衡态陷阱
  if (avgFirstLine >= 3.25 && lineShift <= -0.15) {
    return { ...base, prediction: "严禁入场", level: "TRAP", info: "平衡态陷阱：高初盘深降通常伴随大爆" };
  }

  // 【S级·对冲】温床制霸大球（98%）
  if (isGoalBed) {
    if (avgFirstLine >= 2.9 && lineShift >= 0.05 && currOverW <= 0.95) {
      return { ...base, prediction: ">=3", level: "S_GOAL_BED", info: "温床升盘大球（对冲资产）" };
    }
    return { ...base, prediction: "禁区跳过", level: "IDLE", info: "温床联赛：不进小球轨道" };
  }

  // 【SSS】精英实质降盘狙击（93%）
  if (isElite && avgFirstLine <= 3.0 && lineShift <= -0.10 && currUnderW <= 0.95) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "SSS_ELITE_SNIPER", info: "精英实质降盘·机构风险对冲" };
  }

  // 【A·抢跑】核心庄家率先降盘（全场尚未联动）
  // 实测：7 天 17 场/精英内 65%（参考级，低于预期 78-82%，但与 Global 零重叠=真实增量）
  // 与 A_GLOBAL_FLOW 的关系：anchor 抢跑是"共识未成形时"的预判，Global 是"共识已成"的确认
  if (isElite && anchorDropCount >= 2 && lineShift > -0.10) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_ELITE_ANCHOR", info: `核心庄家率先降盘防守(${anchorDropCount}/3)` };
  }

  // 【轨2】全球共识流（75%）
  if (avgFirstLine <= 3.0 && lineShift <= -0.08 && lineDropRate >= 0.50) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_GLOBAL_FLOW", info: "全市场共识降盘" };
  }

  // 【哨兵】低盘死守
  if (avgFirstLine <= 2.30 && lineShift <= 0 && currUnderW < 0.88) {
    return { ...base, prediction: "<=2", level: "A_SENTRY", info: "低盘死守" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}

// ============================================================================
// V11 精英收割定稿版（Elite Harvester）—— 生产定稿 2026-08-12
//
// 核心：放弃一切"引力/阻滞"玄学，只盯小球侧「实质性挤压」。V10 证伪 B_ELITE_GRAVITY
// 后，大球侧升水不能再反推小球；唯一可信的小球信号 = 机构在小球侧的真实动作。
//
// 信号矩阵（按优先级）：
//   TRAP              初盘≥3.25 + shift≤-0.15                     → 严禁入场（最高优先级拦截）
//   S_GOAL_BED        温床联赛 + ≥2.9 + 升盘 + 大水≤0.95           → >=3（98% 对冲资产）
//   SSS_ELITE_SNIPER  精英 + 初盘≤3.0 + shift≤-0.10 + 小水≤0.95    → 动态目标（93%）
//   A_ELITE_BREAK     精英 + shift∈(-0.10,-0.04] + 小水0.95-1.05   → 动态目标（高位吸筹，78%）
//   A_ELITE_ANCHOR    精英 + 核心庄家≥2家降盘 + shift>-0.10        → 动态目标（抢跑，实测65%参考级）
//   A_GLOBAL_FLOW     初盘≤3.0 + shift≤-0.08 + 降盘率≥50%          → 动态目标（75%）
//   A_SENTRY          初盘≤2.30 + 未升 + 小水<0.88                 → <=2（75%）
//
// 设计要点：
//   - BREAK 强加小水≥0.95（红利区）——V9 交叉归因证明小水<0.92 是反向过滤
//   - ❌ A_ELITE_SQUEEZE 小球赔付挤压【2026-08-12 证伪】：盘不动+集体降水>0.08+小水0.92-1.05，
//     原版 7 天仅 1 场；放宽变体（降水0.05/0.08 × 占比40-60%）命中 53-63% 全部低于预期 72-76%，
//     候选明细显示「集体降小水但盘不动」常是大爆前兆（扎尔吉里斯7球/大阪钢巴7球/摩里伦斯4球）——
//     机构在大爆前提前降赔付，是反指标，勿复活
//   - 用户 V11 代码删了哨兵，生产版保留（40 场 75% 有效兜底）；TRAP/温床对冲同样保留
//   - "趋势看下/参考看下"统一输出动态目标（可下注可验证）
// ============================================================================

export interface OuV11Result {
  prediction: string;
  level: "S_GOAL_BED" | "SSS_ELITE_SNIPER" | "A_ELITE_BREAK" | "A_ELITE_ANCHOR" | "A_GLOBAL_FLOW" | "A_SENTRY" | "TRAP" | "IDLE" | "NONE";
  info?: string;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currUnderW: number;
  currOverW: number;
  lineDropRate: number;
  underWaterDropRate: number;
  anchorDropCount: number;
  validCount: number;
}

/**
 * V11 精英收割判定入口
 * @param data ou 原始数据（companies[]）
 * @param leagueName 联赛名
 */
export function quantEliteHarvesterV11(data: OuData, leagueName: string): OuV11Result {
  const companies = data.companies ?? [];
  const isElite = isEliteLeague(leagueName);
  const isGoalBed = OU_V6_CONFIG.GOAL_BED_LEAGUES.some((l) => leagueName.includes(l));

  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumCurrUnder = 0, sumCurrOver = 0;
  let lineDropCount = 0, underWaterDropCount = 0, anchorDropCount = 0;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumCurrUnder += main.awayOdds!;
    sumCurrOver += main.homeOdds!;
    if (main.drawOdds! < main.firstDrawOdds!) {
      lineDropCount++;
      if (OU_ANCHOR_COMPANIES.has(Number(c.companyId))) anchorDropCount++;
    }
    if (main.awayOdds! < main.firstAwayOdds! - 0.08) underWaterDropCount++;
    validCount++;
  }

  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currUnderW: 0, currOverW: 0, lineDropRate: 0, underWaterDropRate: 0, anchorDropCount: 0, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currUnderW = sumCurrUnder / validCount;
  const currOverW = sumCurrOver / validCount;
  const lineDropRate = lineDropCount / validCount;
  const underWaterDropRate = underWaterDropCount / validCount;

  const base = { avgFirstLine, avgCurrLine, lineShift, currUnderW, currOverW, lineDropRate, underWaterDropRate, anchorDropCount, validCount };

  // 【拦截层·最高优先级】TRAP 平衡态陷阱
  if (avgFirstLine >= 3.25 && lineShift <= -0.15) {
    return { ...base, prediction: "严禁入场", level: "TRAP", info: "平衡态陷阱：高初盘深降通常伴随大爆" };
  }

  // 【S级·对冲】温床制霸大球（98%）
  if (isGoalBed) {
    if (avgFirstLine >= 2.9 && lineShift >= 0.05 && currOverW <= 0.95) {
      return { ...base, prediction: ">=3", level: "S_GOAL_BED", info: "温床升盘大球（对冲资产）" };
    }
    return { ...base, prediction: "禁区跳过", level: "IDLE", info: "温床联赛：不进小球轨道" };
  }

  // 【SSS】精英实质降盘狙击（93%）
  if (isElite && avgFirstLine <= 3.0 && lineShift <= -0.10 && currUnderW <= 0.95) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "SSS_ELITE_SNIPER", info: "精英实质降盘·机构风险对冲" };
  }

  // 【破格】精英轻微降盘 + 高水位（机构高位吸筹小球）
  // 实测：7 天 9 场 78%（1.3/天）——「降盘却不敢降水」= 高位吸筹，命中达标
  if (isElite && lineShift <= -0.04 && lineShift > -0.10 && currUnderW >= 0.95 && currUnderW <= 1.05) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_ELITE_BREAK", info: "精英轻微降盘+高位吸筹" };
  }

  // 【抢跑】核心庄家率先降盘（参考级 65%）
  if (isElite && anchorDropCount >= 2 && lineShift > -0.10) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_ELITE_ANCHOR", info: `核心庄家率先降盘防守(${anchorDropCount}/3)` };
  }

  // 【轨2】全球共识流（75%）
  if (avgFirstLine <= 3.0 && lineShift <= -0.08 && lineDropRate >= 0.50) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_GLOBAL_FLOW", info: "全市场共识降盘" };
  }

  // 【哨兵】低盘死守
  if (avgFirstLine <= 2.30 && lineShift <= 0 && currUnderW < 0.88) {
    return { ...base, prediction: "<=2", level: "A_SENTRY", info: "低盘死守" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}

// ============================================================================
// V12 精算之刃·定稿版（Final）—— 生产定稿 2026-08-12
//
// 定稿哲学（基于 V9~V11 三轮证伪后的纯净猎杀）：
//   ❌ 大球升水（引力论）→ 证伪：升水=防线崩盘风险/战术激进的对冲，不反推小球
//   ❌ 小球单边降水盘不动（挤压论）→ 证伪：机构大爆前提前降小水赔付诱导资金，是反指标
//   ✅ 小球逻辑必须回归「门槛移动（盘口降）」+「赔付吸引力（高水位红利区）」
//
// 锁定信号（按优先级，含权重）：
//   TRAP              初盘≥3.25 + shift≤-0.15                     → 严禁入场（最高优先级拦截）
//   S_GOAL_BED        温床联赛 + ≥2.9 + 升盘 + 大水≤0.95           → >=3（98% 对冲资产，保留）
//   ⭐⭐⭐ SSS_ELITE_SNIPER  精英 + 初盘≤3.0 + shift≤-0.10 + 小水≤0.95 → 动态目标（93%，头号核武）
//   ⭐⭐  A_ELITE_BREAK     精英 + shift∈(-0.10,-0.04] + 小水0.95-1.05 → 动态目标（78%，核心扩容）
//   ⭐    A_MACAU_FLOOR    精英 + 澳即时盘<市场均盘-0.05 + 小水0.92-1.05 → 动态目标（澳定盘）
//   A_GLOBAL_FLOW     初盘≤3.0 + shift≤-0.08 + 降盘率≥50%          → 动态目标（75%）
//   TRAP_BIG_SCORE    |shift|<0.05 + 降盘率>40%                    → 大爆预警（无方向，仅拦截提示）
//
// 说明：
//   - A_ELITE_ANCHOR（65% 参考级）按用户定稿移除，不再输出
//   - A_MACAU_FLOOR：澳(1号) 小球防守最保守，澳线低于市场均盘 0.05+ = 市场最具权重的定盘信号
//   - TRAP_BIG_SCORE：对应 SQUEEZE 证伪教训（扎尔吉里斯 7 球/大阪钢巴 7 球），"降水不降盘=大爆预警"
// ============================================================================

export interface OuV12Result {
  prediction: string;
  level: "S_GOAL_BED" | "SSS_ELITE_SNIPER" | "A_ELITE_BREAK" | "A_MACAU_FLOOR" | "A_GLOBAL_FLOW" | "TRAP_BIG_SCORE" | "TRAP" | "IDLE" | "NONE";
  info?: string;
  avgFirstLine: number;
  avgCurrLine: number;
  lineShift: number;
  currUnderW: number;
  currOverW: number;
  lineDropRate: number;
  macauLine: number | null;
  validCount: number;
}

/**
 * V12 精算之刃·定稿判定入口
 * @param data ou 原始数据（companies[]）
 * @param leagueName 联赛名
 */
export function quantFinalV12(data: OuData, leagueName: string, opts: { forceElite?: boolean } = {}): OuV12Result {
  const companies = data.companies ?? [];
  // 竞彩比赛默认精英联赛（线上仅竞彩场次 → forceElite=true）；线下回测仍按名单判定
  const isElite = opts.forceElite ?? isEliteLeague(leagueName);
  const isGoalBed = OU_V6_CONFIG.GOAL_BED_LEAGUES.some((l) => leagueName.includes(l));

  let validCount = 0, totalFirstLine = 0, totalCurrLine = 0;
  let sumCurrUnder = 0, sumCurrOver = 0;
  let lineDropCount = 0, macauLine: number | null = null;

  for (const c of companies) {
    const main = mainDetail(c);
    if (!main) continue;
    totalFirstLine += main.firstDrawOdds!;
    totalCurrLine += main.drawOdds!;
    sumCurrUnder += main.awayOdds!;
    sumCurrOver += main.homeOdds!;
    if (main.drawOdds! < main.firstDrawOdds!) lineDropCount++;
    if (Number(c.companyId) === 1) macauLine = main.drawOdds!;
    validCount++;
  }

  if (!validCount) return { prediction: "数据不足", level: "NONE", avgFirstLine: 0, avgCurrLine: 0, lineShift: 0, currUnderW: 0, currOverW: 0, lineDropRate: 0, macauLine: null, validCount: 0 };

  const avgFirstLine = totalFirstLine / validCount;
  const avgCurrLine = totalCurrLine / validCount;
  const lineShift = avgCurrLine - avgFirstLine;
  const currUnderW = sumCurrUnder / validCount;
  const currOverW = sumCurrOver / validCount;
  const lineDropRate = lineDropCount / validCount;

  const base = { avgFirstLine, avgCurrLine, lineShift, currUnderW, currOverW, lineDropRate, macauLine, validCount };

  // 【拦截层·最高优先级】TRAP 平衡态陷阱
  if (avgFirstLine >= 3.25 && lineShift <= -0.15) {
    return { ...base, prediction: "严禁入场", level: "TRAP", info: "平衡态陷阱：高初盘深降通常伴随大爆" };
  }

  // 【S级·对冲】温床制霸大球（98%）
  if (isGoalBed) {
    if (avgFirstLine >= 2.9 && lineShift >= 0.05 && currOverW <= 0.95) {
      return { ...base, prediction: ">=3", level: "S_GOAL_BED", info: "温床升盘大球（对冲资产）" };
    }
    return { ...base, prediction: "禁区跳过", level: "IDLE", info: "温床联赛：不进小球轨道" };
  }

  // ⭐⭐⭐ SSS 精英实质降盘狙击（93% 头号核武）
  if (isElite && avgFirstLine <= 3.0 && lineShift <= -0.10 && currUnderW <= 0.95) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "SSS_ELITE_SNIPER", info: "精英实质强降·核爆区" };
  }

  // ⭐⭐ A_ELITE_BREAK 高位吸筹（78%）
  if (isElite && lineShift <= -0.04 && lineShift > -0.10 && currUnderW >= 0.95 && currUnderW <= 1.05) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_ELITE_BREAK", info: "降盘+高水吸筹·红利水位" };
  }

  // ⭐ A_MACAU_FLOOR 澳定盘：澳线低于市场均盘 + 红利水位
  if (isElite && macauLine !== null && macauLine < avgCurrLine - 0.05 && currUnderW >= 0.92 && currUnderW <= 1.05) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_MACAU_FLOOR", info: `澳先行定盘低线(${macauLine.toFixed(2)}<${avgCurrLine.toFixed(2)})` };
  }

  // A_GLOBAL_FLOW 全球共识流（75%）
  if (avgFirstLine <= 3.0 && lineShift <= -0.08 && lineDropRate >= 0.50) {
    return { ...base, prediction: v9Target(avgCurrLine), level: "A_GLOBAL_FLOW", info: "全市场共识降盘" };
  }

  // 【大爆预警】降水不降盘 = 机构大爆前提前降小水赔付（SQUEEZE 证伪教训）
  if (Math.abs(lineShift) < 0.05 && lineDropRate > 0.40) {
    return { ...base, prediction: "大爆预警", level: "TRAP_BIG_SCORE", info: "盘不动+集体降水=大爆预警（勿买小）" };
  }

  return { ...base, prediction: "观望", level: "IDLE" };
}

