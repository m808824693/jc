// 构建辅助：`node scripts/run-eleventy.mjs [detail]`
// - 无参数：全量构建（详情页 + 首页），并自动更新 README.pages.md / docs/README.md 的推荐命中统计
// - detail：PASS=detail 环境变量，.eleventy.js 据此忽略首页模板（先生成比赛 html）
// 用法（两步构建，保证先生成比赛页再生成首页）：
//   node scripts/run-eleventy.mjs detail && node scripts/run-eleventy.mjs
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const cmd = join(ROOT, 'node_modules', '@11ty', 'eleventy', 'cmd.cjs');

/** 计算全历史累计命中（组合方案口径：稳→欧赔方向；胶着/爆冷→让球玩法结算），与 matches.js totalStats 对齐 */
function hitStats() {
  let hitN = 0, judged = 0;
  const dataDir = join(ROOT, '.data');
  let files = [];
  try { files = readdirSync(dataDir).filter((f) => /^pipeline-\d{4}-\d{2}-\d{2}\.json$/.test(f)); } catch { return { hitN, judged }; }
  for (const f of files) {
    let data = [];
    try { data = JSON.parse(readFileSync(join(dataDir, f), 'utf8')); } catch { continue; }
    for (const m of data) {
      const s = m.signals, a = m.asian;
      if (!s || s.error || !m.score) continue;
      let hit;
      if (s.tier === '稳') {
        const d = m.score.home - m.score.away;
        hit = s.cons === '主胜' ? d > 0 : s.cons === '客胜' ? d < 0 : d === 0;
      } else if (a?.glHit != null) {
        hit = a.glHit;
      } else continue; // 无判定（无让球结算）
      judged++;
      if (hit) hitN++;
    }
  }
  return { hitN, judged };
}

/** 更新 README.pages.md 与 docs/README.md 的推荐命中统计行 */
function updateReadmeStats() {
  const { hitN, judged } = hitStats();
  if (!judged) return;
  const pct = (hitN / judged * 100).toFixed(1);
  const line = `- 已完赛 **${judged}** 场，累计推荐命中 **${hitN}/${judged} = ${pct}%**`;
  const re = /- 已完赛 \*\*\d+\*\* 场，累计推荐命中 \*\*\d+\/\d+ = \d+\.\d+%\*\*/;
  for (const p of [join(ROOT, 'README.pages.md'), join(ROOT, 'docs', 'README.md')]) {
    try {
      const md = readFileSync(p, 'utf8');
      const next = md.replace(re, line);
      if (next !== md) { writeFileSync(p, next); console.log(`[README] ${p.split(/[\\/]/).pop()} 命中统计已更新: ${hitN}/${judged} = ${pct}%`); }
    } catch { /* 文件缺失等忽略 */ }
  }
}

const env = { ...process.env };
if (process.argv[2] === 'detail') env.PASS = 'detail';

execSync(`${process.execPath} "${cmd}"`, { stdio: 'inherit', env });

if (process.argv[2] !== 'detail') updateReadmeStats();
