/**
 * 单场欧赔（1x2）走势 Schema（zod v4，LLM 友好）。
 *
 * 结构：一个大数组 —— 每家公司一条，各自带完整走势（points 时间序列）。
 * 数据来源：titan007 txt.titan007.com/1x2/{id}.js（JS 变量文件）。
 *
 * 亚盘 / 大小球走势后续另开独立 schema 与 API，不混入本文件。
 */
import { z } from "zod";

/** 三键赔率（主胜/平/客胜） */
export const Odds3Schema = z
  .object({
    h: z.number().describe("主胜赔率"),
    d: z.number().describe("平局赔率"),
    a: z.number().describe("客胜赔率"),
  })
  .describe("欧赔胜平负三键（h=主胜 / d=平 / a=客胜）");
export type Odds3 = z.infer<typeof Odds3Schema>;

/** 单个时间点的走势采样 */
export const TrendPointSchema = z
  .object({
    time: z.string().describe("采样时间（北京时间，MM-DD HH:MM）"),
    h: z.number().describe("主胜赔率"),
    d: z.number().describe("平局赔率"),
    a: z.number().describe("客胜赔率"),
  })
  .describe("一个时间点的欧赔胜平负采样（早盘→当前，时间正序）");
export type TrendPoint = z.infer<typeof TrendPointSchema>;

/** 一家公司的完整记录：快照 + 走势 */
export const TrendCompanySchema = z
  .object({
    id: z.string().describe("公司内部记录 id"),
    name: z.string().describe("公司名（中文优先；中文名被脱敏时为掩码，如 威*(英国)）"),
    name_en: z.string().describe("公司英文名（完整，如 William Hill）"),
    major: z
      .boolean()
      .describe("是否主要公司（titan 接口自带标记 f[22]===1，非本地硬编码名单）"),
    init: Odds3Schema.describe("初盘赔率"),
    latest: Odds3Schema.describe("最新赔率"),
    keilly: z
      .array(z.number())
      .length(3)
      .describe("凯利指数 [主胜, 平, 客胜]"),
    update: z.string().describe("最近更新时间（titan 原始 UTC 串，如 2026,08-1,06,06,27,00）"),
    points: z
      .array(TrendPointSchema)
      .describe("该公司欧赔胜平负完整走势（多时间点，早盘→当前，时间正序；无明细时为 []）"),
  })
  .describe("某家主要公司的欧赔记录：初盘/最新/凯利 + 完整走势。已按两条规则过滤：① 只保留主要公司（titan 接口 f[22] 标记）；② 最新更新落后所有公司最新记录 1 天以上的剔除");
export type TrendCompany = z.infer<typeof TrendCompanySchema>;

/** 单场欧赔走势（标准 result 格式） */
export const NormalizedTrendSchema = z
  .object({
    source: z.literal("titan").describe("数据来源（走势固定来自 titan007）"),
    source_id: z.string().describe("titan007 比赛 id（如 3049741），用于按源回溯"),
    match_no: z.string().describe("竞彩编号（如 周三002）"),
    match: z
      .object({
        league: z.string().describe("联赛名（中文优先）"),
        home: z.string().describe("主队名（中文）"),
        away: z.string().describe("客队名（中文）"),
        kickoff_cn: z.string().describe("开赛时间可读串（北京时间）"),
      })
      .describe("对阵与开赛信息"),
    companies: z
      .array(TrendCompanySchema)
      .describe("主要公司欧赔记录大数组：每家公司一条，各自带完整走势（points）"),
    kept_n: z.number().describe("保留的公司数（companies.length；= 主要公司 ∩ 非陈旧）"),
    passed_n: z.number().describe("过滤掉的公司数（非主要公司 + 最新更新落后全局 1 天以上的陈旧公司）"),
    latest_update: z
      .string()
      .nullable()
      .describe("所有公司中最新更新时刻（北京时间 YYYY-MM-DD HH:MM），解析失败为 null"),
  })
  .describe("单场欧赔（1x2）走势：仅主要公司，每家公司一条记录（含完整时间序列），titan007 标准 result 格式");
export type NormalizedTrend = z.infer<typeof NormalizedTrendSchema>;
