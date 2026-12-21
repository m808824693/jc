/**
 * 快速刷新赛果：只更新 .data/pipeline-<date>.json 中的 finished / score / half 字段，
 * 其余字段（trend / odds / team_profile / club_profile 等）原样保留。
 * 用于结算前拿到最新赛果，无需重跑全量 pipeline。
 *
 * 用法：pnpm results [YYYY-MM-DD]   （默认北京时间今日）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { getMatches } from '../modules/source/index.js';

function todayCn() {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date())
    .replace(/\//g, '-');
}

const date = process.argv[2] ?? todayCn();
const pipeFile = join('.data', `pipeline-${date}.json`);

if (!existsSync(pipeFile)) {
  console.error(`[results] 缺少 ${pipeFile}，请先跑 pnpm pipeline ${date}`);
  process.exit(1);
}

const pipe = JSON.parse(readFileSync(pipeFile, 'utf8'));
const raw = await getMatches(date);
const byNo = new Map(raw.map((m) => [m.match_no, m]));
console.log(`[results] ${date} 拉取 ${raw.length} 场，pipeline 中 ${pipe.length} 场`);

let updated = 0;
let unfinished = 0;
for (const row of pipe) {
  const m = byNo.get(row.match_no);
  if (!m) {
    console.log(`  ? ${row.match_no} 源数据中未找到，保持原状`);
    continue;
  }
  const fmt = (r) => (r.finished && r.score ? `${r.score.home}:${r.score.away}` : '未完赛');
  const before = fmt(row);
  row.finished = m.finished;
  row.score = m.score ?? null;
  row.half = m.half_score ?? null;
  const after = fmt(row);
  if (before !== after) updated++;
  if (!row.finished) unfinished++;
  const halfTxt = row.half ? ` (半 ${row.half.home}:${row.half.away})` : '';
  console.log(`  ${before === after ? '·' : '↑'} ${row.match_no} ${row.home} vs ${row.away}: ${before} -> ${after}${halfTxt}`);
}

writeFileSync(pipeFile, JSON.stringify(pipe, null, 2));
console.log(`\n[results] 更新 ${updated} 场赛果${unfinished ? `，仍有 ${unfinished} 场未完赛（结算后保持 pending）` : '，全部完赛'}，已写回 ${pipeFile}`);
