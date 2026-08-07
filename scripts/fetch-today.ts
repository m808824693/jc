// 测试脚本：拉取今日（北京时间销售日）竞彩比赛
//
// 用法：
//   pnpm fetch:today                 # 拉取今日
//   pnpm fetch:today 2026-08-06      # 指定销售日（YYYY-MM-DD）
//   tsx scripts/fetch-today.ts       # 等价
//
// 说明：football-source 为纯 ESM 包，本脚本以 .ts 形式经 tsx 运行；
// date 是「销售日/业务日」，不等于开赛日，当日可购买场次的开赛时间可能跨到次日。
import { getMatches, type NormalizedMatch } from "football-source";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 取北京时间今日 YYYY-MM-DD（不受运行环境时区污染）
function todayCn(): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function fmtMatch(m: NormalizedMatch): string {
  const score = m.score ? `${m.score.home}:${m.score.away}` : "未开赛";
  const hda = m.odds?.hda
    ? `主胜${m.odds.hda.主胜} 平${m.odds.hda.平} 客胜${m.odds.hda.客胜}`
    : "无胜平负赔率";
  return (
    `${m.match_no} | ${m.league} | ${m.home} vs ${m.away} | ` +
    `开赛 ${m.kickoff_cn} | 状态${m.match_status}(${m.finished ? "完赛" : "未完赛"}) | ` +
    `${score} | ${hda}`
  );
}

async function main(): Promise<void> {
  const date = process.argv[2] ?? todayCn();
  console.log(`\n== 拉取销售日 ${date} 的比赛 ==`);

  let matches: NormalizedMatch[];
  try {
    matches = await getMatches(date);
  } catch (e) {
    const err = e as Error;
    console.error(`[失败] 拉取 ${date} 比赛出错：${err.message}`);
    if (err.cause) console.error("  原因：", (err.cause as Error)?.message ?? err.cause);
    process.exitCode = 1;
    return;
  }

  console.log(`共 ${matches.length} 场`);

  // 二次筛选：只保留与销售日星期匹配的番号（如周五 → 「周五*」），剔除跨日场次
  const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const targetWeekday = WEEKDAY_CN[new Date(date + "T12:00:00").getDay()];
  const target = matches.filter((m) => m.match_no.startsWith(targetWeekday));
  const dropped = matches.filter((m) => !m.match_no.startsWith(targetWeekday));
  if (dropped.length) {
    console.log(`二次筛选：剔除跨日场次 ${dropped.length} 场 →`);
    for (const d of dropped) {
      console.log(`  ✗ ${d.match_no} ${d.home} vs ${d.away}（${d.finished ? "已完赛" : d.kickoff_cn}）`);
    }
  }
  console.log(`\n目标比赛 ${target.length} 场（番号 ${targetWeekday}*）：\n`);
  for (const m of target) {
    console.log(fmtMatch(m));
  }

  // 另存 JSON 便于后续查看 / 二次处理
  const outFile = path.join(__dirname, "..", `today-${date}.json`);
  fs.writeFileSync(outFile, JSON.stringify(target, null, 2), "utf8");
  console.log(`\n已保存筛选后数据（${target.length} 场）-> ${outFile}\n`);
}

void main();
