/**
 * 由 zod 单一事实源派生 LLM 友好产物（输出到 src/scheme/generated/）：
 *   - generated/match.schema.json  ：JSON Schema (draft-7)，给 LLM 结构化 I/O / function calling 当契约
 *   - generated/LLM_SCHEMA.md      ：人 / LLM 可读字段文档，可直接贴进 system prompt
 *
 * 运行：pnpm gen:schema
 */
import { writeFileSync } from "node:fs";
import { matchListJsonSchema } from "./match.schema.js";

const jsonPath = new URL("./generated/match.schema.json", import.meta.url);
const mdPath = new URL("./generated/LLM_SCHEMA.md", import.meta.url);

// ── 1. 写出 JSON Schema（机器用）──
writeFileSync(jsonPath, JSON.stringify(matchListJsonSchema, null, 2), "utf8");

// ── 2. 把 JSON Schema 递归转成 Markdown 字段表（人 / LLM 读）──
type J = Record<string, any>;

function typeLabel(p: any): string {
  if (p === true) return "any";
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (Array.isArray(p.anyOf)) return p.anyOf.map(typeLabel).join(" / ");
  if (Array.isArray(p.type)) return p.type.join(" / ");
  if (p.enum) return p.enum.map((e: any) => JSON.stringify(e)).join(" / ");
  if (p.type === "array") return `array<${p.items ? typeLabel(p.items) : "any"}>`;
  if (p.type === "object") return "object";
  if (p.type) return p.type;
  if (p.additionalProperties) return `object(key→${typeLabel(p.additionalProperties)})`;
  return "any";
}

function tableFor(obj: J, heading: string, depth: number): string {
  if (!obj || obj.type !== "object" || !obj.properties) return "";
  const required = new Set<string>(obj.required ?? []);
  const level = Math.min(depth + 2, 6);
  let out = `${"#".repeat(level)} ${heading}\n\n`;
  out += "| 字段 | 类型 | 必填 | 说明 |\n|---|---|---|---|\n";
  const childTables: string[] = [];
  for (const [k, v] of Object.entries(obj.properties as J)) {
    const vs = v as J;
    const req = required.has(k) ? "✅" : "可选";
    if (vs.additionalProperties && vs.type === "object") {
      out += `| ${k} | object(key→${typeLabel(vs.additionalProperties)}) | ${req} | ${
        vs.description ?? ""
      } |\n`;
    } else {
      out += `| ${k} | ${typeLabel(vs)} | ${req} | ${vs.description ?? ""} |\n`;
    }
    // 第二遍：统一在父表下方展开嵌套对象子表，避免拆碎父表
    if (vs.type === "object" && vs.properties) {
      childTables.push(tableFor(vs, `${k}（嵌套对象）`, depth + 1));
    }
  }
  out += "\n" + childTables.join("\n");
  return out + "\n";
}

const schema = matchListJsonSchema as unknown as J;
const items = (schema.items ?? {}) as J;

const example = `[
  {
    "match_no": "周三002",
    "source": "netease",
    "source_id": "5478246",
    "league": "欧冠",
    "home": "奥胡斯",
    "away": "萨巴赫",
    "kickoff_ms": 1785949800000,
    "kickoff_cn": "2026-08-06 23:30",
    "match_status": 3,
    "finished": true,
    "score": { "home": 2, "away": 1 },
    "half_score": { "home": 1, "away": 0 },
    "odds": {
      "hda":  { "主胜": 1.85, "平": 3.40, "客胜": 3.90 },
      "hhad": { "主胜": 3.10, "平": 3.55, "客胜": 1.95, "goal_line": -1 },
      "crs":  { "1:0": 7.5, "0:0": 9.0, "2:1": 9.0, "胜其他": 25, "平其他": 30, "负其他": 60 },
      "fjq":  { "0": 8.0, "1": 3.8, "2": 3.5, "3": 5.5, "7+": 15 },
      "fbqc": { "胜胜": 2.1, "平胜": 4.5, "胜负": 18, "负负": 3.0 }
    }
  },
  {
    "match_no": "周四005",
    "source": "netease",
    "source_id": "5499001",
    "league": "欧罗巴",
    "home": "本菲卡",
    "away": "哈茨",
    "kickoff_ms": null,
    "kickoff_cn": "",
    "match_status": 1,
    "finished": false,
    "score": null,
    "half_score": null,
    "odds": {}
  }
]`;

const md = `# 比赛列表 · LLM Schema 文档

> **单一事实源**：\`src/scheme/match.schema.ts\`（zod v4）。本文件由其自动派生，请勿手改。
> 配套机器契约：\`src/scheme/generated/match.schema.json\`（JSON Schema draft-7）。
>
> **用途**：把这段直接贴进 LLM 的 system prompt，作为「比赛列表」结构化输入 / 输出的契约说明；
> 或把 \`match.schema.json\` 交给支持 structured-output / function-calling 的模型当参数 schema。

## 顶层结构

比赛列表 = **NormalizedMatch 数组**（可为空数组 \`[]\`）。每条是一场**网易竞彩**归一化后的标准记录（当前唯一数据来源）。

## 字段约定（全局）

- 赔率均为欧赔 decimal（如 1.85 表示投 1 元赢 0.85 元）。
- 玩法全部可选：某玩法**未开盘则对应键不存在**（空 \`odds={}\` 合法），下游需自行处理缺失。
- **赛况以 \`match_status\` 为准**：1=未开赛，3=完赛；\`score\` / \`half_score\` 只在完赛时有值，未开赛的 0:0 占位**不入数据**（为 null）。

${tableFor(items, "NormalizedMatch 字段", 0)}

## ⚠️ 键格式约束（JSON Schema 无法表达，请严格遵守）

以下三个玩法的**键**有固定格式（值一律为 number 赔率），由运行时 zod 校验强约束：

| 玩法 | 键格式 | 示例 |
|---|---|---|
| \`odds.crs\` 比分 | \`"主:客"\`（主队进球:客队进球，如 \`"1:0"\`）或 \`"胜其他"/"平其他"/"负其他"\` | \`{"1:0":7.5,"胜其他":25}\` |
| \`odds.fjq\` 总进球 | \`"0"~"6"\` 或 \`"7+"\`（7 球及以上） | \`{"2":3.5,"7+":15}\` |
| \`odds.fbqc\` 半全场 | 半场结果+全场结果两字组合（胜/平/负），共 9 种 | \`{"胜胜":2.1,"负负":3.0}\` |

\`odds.hhad.goal_line\`：让球数，\`+n\`=主受让 n 球，\`-n\`=主让 n 球；可正可负，**负数不代表「无让球」**。

## 完整示例 JSON

\`\`\`json
${example}
\`\`\`

示例含两类边界：第 1 条为完赛（\`match_status=3\`）且全玩法齐全（含 hhad 让球 -1、全场/半场比分）；
第 2 条为未开赛（\`match_status=1\`）——\`finished=false\`、\`score=null\`、\`half_score=null\`、无赔率(\`odds={}\`)，均合法。
`;

writeFileSync(mdPath, md, "utf8");

console.log("✅ 已生成:");
console.log("  - src/scheme/generated/match.schema.json (JSON Schema draft-7)");
console.log("  - src/scheme/generated/LLM_SCHEMA.md     (LLM 可读字段文档)");
