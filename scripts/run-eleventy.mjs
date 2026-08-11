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

/**
 * 全历史累计推荐命中（与 matches.js totalStats 同源）：
 * 旧组合口径：全部已完赛计入（skip 场次也计入，便于观察优化 skip 规则）
 */
async function hitStats() {
  try {
    const matches = await import('../src/site/_data/matches.js');
    const t = matches.default.totalStats;
    return { hitN: t.hitN, judged: t.judged };
  } catch (e) {
    console.warn('[README] 读取 totalStats 失败，跳过统计更新:', e.message);
    return { hitN: 0, judged: 0 };
  }
}

/** 更新 README.pages.md 与 docs/README.md 的推荐命中统计行（方案B 口径） */
async function updateReadmeStats() {
  const { hitN, judged } = await hitStats();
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

if (process.argv[2] !== 'detail') await updateReadmeStats();
