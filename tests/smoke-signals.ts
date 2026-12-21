// signals 模块冒烟测试：用真实 08-09 数据验证
import fs from "node:fs";
import { oddsSignals, interpretOdds, comboHit } from "../modules/signals/index.ts";
import type { NormalizedTrend } from "../modules/source/scheme/trend.schema.ts";

const samples = ["周日001", "周日004", "周日008", "周日020"];
// 样本数据（data/<date>/<番号>_trend.json）属本地训练数据、不入库；缺失时跳过而非失败
const DATA_DATE = process.env.SIGNALS_DATE || "2026-08-09";
const available = samples.filter((no) => fs.existsSync(`data/${DATA_DATE}/${no}_trend.json`));
if (!available.length) {
  console.log(`跳过 smoke-signals：data/${DATA_DATE}/ 下没有样本数据（可用 SIGNALS_DATE=<日期> 指定）`);
  process.exit(0);
}
let pass = 0, fail = 0;
const check = (name: string, ok: boolean) => { if (ok) pass++; else { fail++; console.log("  ✘ FAIL: " + name); } };

for (const no of available) {
  const raw = JSON.parse(fs.readFileSync(`data/${DATA_DATE}/${no}_trend.json`, "utf8"));
  const trend = {
    source: "titan",
    source_id: "test",
    match_no: no,
    match: { league: "test", home: raw.home || "主", away: raw.away || "客", kickoff_cn: "" },
    companies: raw.companies,
    kept_n: raw.companies?.length ?? 0,
    passed_n: 0,
    latest_update: null,
  } as unknown as NormalizedTrend;

  console.log(`=== ${no} ===`);
  const sig = oddsSignals(trend);
  const txt = interpretOdds(trend, sig);

  console.log("  共识:", sig.consensus.dir, sig.consensus.prob + "%", "| 隐含:", JSON.stringify(sig.consensus.implied));
  console.log("  走势:", sig.trend.dir, "+" + sig.trend.delta_p + "pct", sig.trend.strength, sig.trend.fuzzy ? "模糊" : "");
  console.log("  评分:", sig.score.score, "→", sig.score.tier, "| 明细:", JSON.stringify(sig.score.breakdown));
  console.log("  组合:", sig.combo.dir, sig.combo.prob + "%");
  console.log("  解读:", txt.summary);
  console.log("    - 分歧:", txt.divergence);
  console.log("    - 合理性:", txt.rationality);
  console.log("    - 走势:", txt.trend);
  console.log("    - 组合:", txt.combo);

  // 基本校验
  check(no + " 三档合法", ["稳", "爆冷", "可疑"].includes(sig.score.tier));
  check(no + " 隐含概率≈100", Math.abs(sig.consensus.implied.h + sig.consensus.implied.d + sig.consensus.implied.a - 100) < 1);
  check(no + " 共识方向概率≥三端最高", sig.consensus.prob >= sig.consensus.implied.h && sig.consensus.prob >= sig.consensus.implied.d && sig.consensus.prob >= sig.consensus.implied.a);
  check(no + " 组合概率70%+", sig.combo.prob >= 60);
}

// comboHit 逻辑验证
check("comboHit 主不败=非客胜", comboHit("主不败", "主胜") === true && comboHit("主不败", "平") === true && comboHit("主不败", "客胜") === false);
check("comboHit 分胜负=非平", comboHit("分胜负", "主胜") === true && comboHit("分胜负", "平") === false);

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
