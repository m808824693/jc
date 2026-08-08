/**
 * 比赛列表 schema 自测：用覆盖全玩法 + 已知边界的样本验证 zod 校验，
 * 并故意构造非法数据确认会被拒绝。
 *
 * 运行：pnpm validate
 */
import { parseMatchList, type MatchList } from "./match.schema.js";

// ── 合法样本：覆盖全部 5 种玩法 + 赛况字段 ──
const validSample: MatchList = [
  {
    match_no: "周三002",
    source: "netease",
    source_id: "38279",
    league: "欧冠",
    home: "奥胡斯",
    away: "萨巴赫",
    kickoff_ms: 1785949800000,
    kickoff_cn: "2026-08-06 01:30",
    match_status: 3, // 完赛
    finished: true,
    score: { home: 2, away: 1 },
    half_score: { home: 1, away: 0 },
    odds: {
      hda: { 主胜: 1.63, 平: 3.7, 客胜: 4.07 },
      hhad: { 主胜: 1.75, 平: 3.52, 客胜: 3.65, goal_line: 1 },
      crs: { "1:0": 8.5, "2:1": 6.75, "胜其他": 30.0 },
      fjq: { "0": 14.0, "1": 5.6, "2": 3.25, "7+": 2.0 },
      fbqc: { 胜胜: 2.6, 平胜: 4.15, 负负: 5.0 },
    },
  },
  {
    // 边界①：未开赛（match_status=1）→ score/half_score 必须为 null（0:0 占位不入数据）
    // 边界②：kickoff_ms = null（时间不可解析）
    // 边界③：goal_line 为负（-2 = 主让 2 球）
    match_no: "周四005",
    source: "netease",
    source_id: "39999",
    league: "欧联",
    home: "本菲卡",
    away: "哈茨",
    kickoff_ms: null,
    kickoff_cn: "",
    match_status: 1,
    finished: false,
    score: null,
    half_score: null,
    odds: {
      hhad: { 主胜: 1.05, 平: 9.0, 客胜: 21.0, goal_line: -2 },
      fjq: { "0": 10.0, "7+": 1.5 },
    },
  },
];

// ── 非法样本：crs 键非法 + kickoff_ms 类型错误 ──
const invalidSample = [
  {
    match_no: "x",
    source: "netease",
    source_id: "1",
    league: "L",
    home: "A",
    away: "B",
    kickoff_ms: "not-a-number", // 应为 number | null
    kickoff_cn: "",
    match_status: 1,
    finished: false,
    score: null,
    half_score: null,
    odds: {
      crs: { abc: 1.0 }, // 非法 crs 键
    },
  },
];

// ── 执行 ──
function main(): void {
  const list = parseMatchList(validSample);
  console.log(`✅ 合法样本校验通过：${list.length} 场比赛`);

  let rejected = false;
  try {
    parseMatchList(invalidSample);
  } catch (e) {
    rejected = true;
    console.log("✅ 非法样本如期被拒绝：\n" + (e as Error).message);
  }
  if (!rejected) {
    throw new Error("❌ 非法样本应当校验失败，但没有失败");
  }

  console.log("🎉 全部校验用例通过");
}

main();
