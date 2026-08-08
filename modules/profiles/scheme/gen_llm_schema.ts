/**
 * 生成人/LLM 可读文档 + 聚合 schema 到 data/profiles/scheme/
 * 运行：pnpm gen:schema
 */
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProfileJsonSchemas } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
// modules/profiles/scheme → 仓库根
const root = join(here, '..', '..', '..');
const outDir = join(root, 'data', 'profiles', 'scheme');

mkdirSync(outDir, { recursive: true });

copyFileSync(join(here, 'league.profile.schema.json'), join(outDir, 'league.profile.schema.json'));
copyFileSync(join(here, 'team.profile.schema.json'), join(outDir, 'team.profile.schema.json'));

const all = listProfileJsonSchemas();
const bundle = {
  schema_version: '1.0.0',
  generated_at: new Date().toISOString(),
  note: 'jc-daily-report/modules/profiles 画像契约：仅 league/team 实证 JSON，无 DC/tags',
  schemas: Object.fromEntries(all.map((x) => [x.kind, x.schema])),
};
writeFileSync(join(outDir, 'profiles.schema.bundle.json'), JSON.stringify(bundle, null, 2) + '\n', 'utf-8');

const md: string[] = [
  '# profiles 模块 · 画像契约（LLM）',
  '',
  '> 仅 **联赛 / 球队实证画像**。不含 DC、赔率、tags。',
  '',
  '## 如何给 LLM',
  '',
  '1. **Tool / structured output**：传入对应 JSON Schema',
  '   - `data/profiles/scheme/league.profile.schema.json`',
  '   - `data/profiles/scheme/team.profile.schema.json`',
  '   - 或聚合 `profiles.schema.bundle.json`',
  '2. **TS**：`import { getProfileJsonSchema } from "./modules/profiles/index.js"`',
  '3. **数据本体**：`getLeagueProfile(name)` / `getTeamProfile(name)` 应符合 schema',
  '',
  '## 主键',
  '',
  '| 画像 | 主键 | 中文→英文 |',
  '|------|------|----------|',
  '| league | 联赛可读名（`England Premier League`） | `modules/profiles/league_name_map.json` + `data/identity` |',
  '| team | duckdb 球队名称（`AC Milan`） | `modules/profiles/team_name_map.json` + `data/identity` |',
  '',
  '## Schema 一览',
  '',
];

for (const x of all) {
  md.push(`### ${x.kind}: ${x.title ?? ''}`);
  md.push('');
  md.push(x.description ?? '');
  md.push('');
  md.push(`- \`$id\`: \`${x.$id ?? ''}\``);
  md.push(`- 文件: \`modules/profiles/scheme/${x.kind}.profile.schema.json\``);
  md.push('');
  const props = (x.schema.properties || {}) as Record<string, { description?: string }>;
  md.push('| 顶层字段 | 说明 |');
  md.push('|----------|------|');
  for (const [k, v] of Object.entries(props)) {
    md.push(`| \`${k}\` | ${(v.description || '').replace(/\|/g, '\\|')} |`);
  }
  md.push('');
}

md.push('## 业务层注意');
md.push('');
md.push('- tags 由业务推导，不在画像 JSON 内');
md.push('- 比率多为 0~1；null 表示无覆盖');
md.push('- 球队 top_scores 为 own-opp');
md.push('');

writeFileSync(join(outDir, 'LLM_SCHEMA.md'), md.join('\n'), 'utf-8');
const genDir = join(here, 'generated');
mkdirSync(genDir, { recursive: true });
writeFileSync(join(genDir, 'LLM_SCHEMA.md'), md.join('\n'), 'utf-8');
writeFileSync(join(genDir, 'profiles.schema.bundle.json'), JSON.stringify(bundle, null, 2) + '\n', 'utf-8');

console.log('->', outDir);
console.log('schemas:', all.map((a) => a.kind).join(', '));
