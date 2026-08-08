/**
 * 比赛列表 Schema（zod v4，LLM 友好）。
 *
 * 本质：这是「比赛列表」API 的标准 result 契约。
 * 当前唯一数据来源：网易竞彩（netease）。字段充分使用网易接口能力：
 * 玩法赔率 + 赛况（matchStatus 优先 / 全场比分 / 半场比分 / 是否完赛）。
 *
 * 本文件的三类消费者：
 *   1. 运行时校验：zod（parseMatchList）
 *   2. LLM 结构化 I/O：z.toJSONSchema 导出的 matchListJsonSchema（JSON Schema）
 *   3. 人 / LLM 可读文档：字段 .describe() 经 scheme/gen_llm_schema.ts 派生
 *
 * 注：crs / fjq / fbqc 的「键格式」约束（如 "1:0"、"7+"、"胜胜"）通过
 * .refine 实现——该约束只存在于运行时 zod 校验，无法进入 JSON Schema，
 * 因此在 describe 文本与 LLM 文档中显式写明键格式。
 */
import { z } from "zod";

// ────────────────────────────────────────────────────────────
// 标识
// ────────────────────────────────────────────────────────────
/** 数据来源（当前唯一来源：网易） */
export const SourceSchema = z
  .literal("netease")
  .describe("数据来源标识（当前唯一来源：netease=网易）");
export type Source = z.infer<typeof SourceSchema>;

// ────────────────────────────────────────────────────────────
// 赛况（网易 footballLiveScore，以顶层 matchStatus 为准）
// ────────────────────────────────────────────────────────────
/** 比分 {home, away} */
export const ScoreSchema = z
  .object({
    home: z.number().int().describe("主队进球数"),
    away: z.number().int().describe("客队进球数"),
  })
  .describe("比分（主队进球 : 客队进球）");
export type Score = z.infer<typeof ScoreSchema>;

// ────────────────────────────────────────────────────────────
// 玩法赔率（玩法允许缺失；缺失 = 该键不存在，不填充占位）
// ────────────────────────────────────────────────────────────
/** 胜平负（不让球）：主胜 / 平 / 客胜 */
export const HdaSchema = z
  .object({
    主胜: z.number().describe("主队获胜的赔率（欧赔 decimal）"),
    平: z.number().describe("双方战平的赔率"),
    客胜: z.number().describe("客队获胜的赔率"),
  })
  .describe("胜平负（不让球）赔率：固定三键 主胜/平/客胜");
export type Hda = z.infer<typeof HdaSchema>;

/**
 * 让球胜平负：在胜平负基础上多一个 goal_line。
 * goal_line 可正可负：+1 = 主受让 1 球，-1 = 主让 1 球；缺失=让球数未知。
 */
export const HhadSchema = z
  .object({
    主胜: z.number().describe("让球后主队获胜的赔率"),
    平: z.number().describe("让球后双方战平的赔率"),
    客胜: z.number().describe("让球后客队获胜的赔率"),
    goal_line: z
      .number()
      .int()
      .describe(
        "让球数：+n=主受让 n 球（如 +1 表示主队+1球后判胜负），-n=主让 n 球；可正可负，负数不代表「无让球」"
      )
      .optional(),
  })
  .describe("让球胜平负赔率：含 goal_line 让球数（可正可负，可选）");
export type Hhad = z.infer<typeof HhadSchema>;

// 比分键：合法形态为 "主:客"（如 1:0 / 2:1）或 胜/平/负其他
const CRS_KEY_RE = /^\d+:\d+$|^(胜|平|负)其他$/;
/** 比分（键 = "主:客" 或 "X其他"） */
export const CrsSchema = z
  .record(z.string(), z.number())
  .refine((rec) => Object.keys(rec).every((k) => CRS_KEY_RE.test(k)), {
    message: 'crs 键必须是 "主:客" 比分或 胜/平/负其他',
  })
  .describe(
    '比分赔率。键格式："主:客"（如 "1:0"、"2:1"，主队进球:客队进球）或 "胜其他"/"平其他"/"负其他"；值为对应赔率。例：{"1:0":7.5,"0:0":9.0,"胜其他":25}'
  );
export type Crs = z.infer<typeof CrsSchema>;

// 总进球键：0..6 或 7+
const FJQ_KEY_RE = /^([0-6]|7\+)$/;
/** 总进球（键 = "0".."6" 或 "7+"） */
export const FjqSchema = z
  .record(z.string(), z.number())
  .refine((rec) => Object.keys(rec).every((k) => FJQ_KEY_RE.test(k)), {
    message: 'fjq 键必须是 "0".."6" 或 "7+"',
  })
  .describe(
    '总进球数赔率。键格式："0"~"6" 表示双方总进球数，或 "7+" 表示 7 球及以上；值为对应赔率。例：{"0":8.0,"2":3.5,"7+":15}'
  );
export type Fjq = z.infer<typeof FjqSchema>;

// 半全场键：胜/平/负 的两两组合
const FBQC_KEY_RE = /^(胜|平|负)(胜|平|负)$/;
/** 半全场（键 = 胜胜..负负） */
export const FbqcSchema = z
  .record(z.string(), z.number())
  .refine((rec) => Object.keys(rec).every((k) => FBQC_KEY_RE.test(k)), {
    message: "fbqc 键必须是 胜/平/负 的两两组合",
  })
  .describe(
    '半全场赔率。键格式：前半场结果+全场结果的两字组合（胜/平/负 各取其一），如 "胜胜"(半场主领先且全场主胜)、"平负"、"负负" 等共 9 种；值为对应赔率。例：{"胜胜":2.1,"平胜":4.5,"负负":3.0}'
  );
export type Fbqc = z.infer<typeof FbqcSchema>;

/** 玩法集合：全部可选，缺失玩法 = 键不存在（空 odds = {} 合法） */
export const OddsSchema = z
  .object({
    hda: HdaSchema.optional().describe("胜平负（不让球）；该玩法未开盘时缺失"),
    hhad: HhadSchema.optional().describe("让球胜平负；未开盘时缺失"),
    crs: CrsSchema.optional().describe("比分；未开盘时缺失"),
    fjq: FjqSchema.optional().describe("总进球；未开盘时缺失"),
    fbqc: FbqcSchema.optional().describe("半全场；未开盘时缺失"),
  })
  .describe(
    "五玩法赔率集合。全部字段可选：某玩法未开盘则对应键不存在（空对象 {} 合法）。只存原始赔率，去水概率由下游计算"
  );
export type Odds = z.infer<typeof OddsSchema>;

// ────────────────────────────────────────────────────────────
// 归一化比赛（标准 result）
// ────────────────────────────────────────────────────────────
export const NormalizedMatchSchema = z
  .object({
    // ── 标识 ──
    match_no: z.string().describe('竞彩编号（如 "周三002"）'),
    source: SourceSchema.describe("数据来源（当前唯一来源：网易）"),
    source_id: z
      .string()
      .describe("网易 matchInfoId（源内唯一 id，去重 / 回溯用）"),

    // ── 对阵 ──
    league: z.string().describe("联赛名称（中文）"),
    home: z.string().describe("主队名（中文）"),
    away: z.string().describe("客队名（中文）"),

    // ── 时间 ──
    kickoff_ms: z
      .number()
      .int()
      .nullable()
      .describe("开赛时间，UTC+8 毫秒时间戳（Date.now() 同基准）；未知时为 null"),
    kickoff_cn: z
      .string()
      .describe('开赛时间可读串（冗余展示用，如 "2026-08-06 19:35"）；未知为 ""'),

    // ── 赛况（matchStatus 优先；比分只在完赛时有值，未开赛的 0:0 占位不入数据）──
    match_status: z
      .number()
      .int()
      .describe("网易 matchStatus：1=未开赛，3=完赛（赛况判断以本字段为准）"),
    finished: z.boolean().describe("是否完赛（matchStatus===3）"),
    score: ScoreSchema.nullable().describe("全场比分 {home,away}；未完赛为 null"),
    half_score: ScoreSchema.nullable().describe("半场比分 {home,away}；未完赛为 null"),

    // ── 玩法赔率（只存原始赔率，去水概率由下游算）──
    odds: OddsSchema.describe("五玩法赔率集合（见 odds 定义）"),
  })
  .describe("比赛列表单条记录：网易竞彩归一化后的标准结构");
export type NormalizedMatch = z.infer<typeof NormalizedMatchSchema>;

// ────────────────────────────────────────────────────────────
// 比赛列表 + JSON Schema 派生（LLM 结构化 I/O 用）
// ────────────────────────────────────────────────────────────
export const MatchListSchema = z
  .array(NormalizedMatchSchema)
  .describe("比赛列表：NormalizedMatch 的数组，按任意顺序；可为空数组");
export type MatchList = z.infer<typeof MatchListSchema>;

/**
 * 由 zod 单一事实源原生导出的 JSON Schema（draft-7）。
 * 用途：直接作为 LLM structured-output / function-calling 的
 * 参数（或输出）契约；或交给 ajv 等服务端再做一次校验。
 *
 * unrepresentable:"any" —— crs/fjq/fbqc 的「键格式」refine 无法进入
 * JSON Schema，遇到不可表示的约束退化为 {} (any) 而非抛错；
 * 键格式约束由 describe 文本 + LLM 文档显式说明。
 */
export const matchListJsonSchema = z.toJSONSchema(MatchListSchema, {
  target: "draft-7",
  unrepresentable: "any",
});

/**
 * 解析并校验一份比赛列表；失败抛出带路径的错误信息，便于定位脏数据。
 */
export function parseMatchList(data: unknown): MatchList {
  const res = MatchListSchema.safeParse(data);
  if (!res.success) {
    const msg = res.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`比赛列表校验失败：\n${msg}`);
  }
  return res.data;
}
