/**
 * source 模块离线冒烟（fixtures，不打网）
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseNeteaseMatches,
  parseTitanList,
  parseTrendJs,
  NormalizedMatchSchema,
} from "../modules/source/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FX = join(__dirname, "fixtures", "source");
const loadJson = (n: string) => JSON.parse(readFileSync(join(FX, n), "utf8"));

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error("FAIL: " + msg);
  console.log("  ok -", msg);
}

const ne = loadJson("netease_today.json");
const matches = parseNeteaseMatches(ne);
assert(matches.length === 8, `场次数 ${matches.length}`);
assert(
  matches.every((m) => NormalizedMatchSchema.safeParse(m).success),
  "zod 校验",
);
assert(matches[0].source === "netease", "source=netease");
assert(!!matches[0].odds.hda, "有胜平负赔率");
assert(matches.filter((m) => m.finished).every((m) => m.score !== null), "完赛有比分");

const titanText = readFileSync(join(FX, "titan_today.json"), "utf8");
// fixture 可能是 JSON 或纯文本协议
let listText = titanText;
try {
  const j = JSON.parse(titanText);
  listText = typeof j === "string" ? j : j.data || j.text || titanText;
} catch {
  /* 纯文本 */
}
const list = parseTitanList(String(listText));
assert(list.length >= 3, `titan list 条数 ${list.length}`);
assert(list.every((m) => /^\d+$/.test(m.id)), "titan 每条 id 为数字");
assert(list.filter((m) => m.jc_no).length >= 3, `带竞彩编号 ${list.filter((m) => m.jc_no).length} 条`);
assert(!!list.find((m) => m.home && m.away), "titan 主客队非空");

const js = readFileSync(join(FX, "titan_1x2_sample.js"), "utf8");
const trend = parseTrendJs(js, { tid: "3049741", matchNo: "周四002" });
assert(!!trend && trend.source === "titan", "trend js 解析");
assert(Array.isArray(trend.companies), "trend.companies 数组");

console.log("smoke-source OK");
