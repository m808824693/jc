/**
 * fetch-ah-history.mjs —— 拉取历史亚盘逐次变化流水（titan PC 接口）
 *
 * 数据源：data/raw/{date}.json（本地 titan 历史全量）
 * 默认只拉精英联赛（isEliteLeague）→ .train/titan/{matchId}/；加 --all 拉全量，
 *   非精英联赛分流到 .train/titan-other/{matchId}/（不污染精英训练数据）
 * 每场默认 6 家公司（核心风向标/专业级/效率市场）：
 *   平博 47 · Bet365 8 · 澳彩 1（第一梯队）
 *   利记 31 · 香港马会 48（第二梯队）
 *   威廉希尔 9（第三梯队）
 * 说明：titan 亚盘体系共 15 家公司，**不含立博（Ladbrokes 仅有欧赔无亚盘）**——目标 7 家实为 6 家
 * 存储：.train/titan|titan-other/{matchId}/{matchId}_ah_{companyId}.json（断点续拉：已存在跳过）
 * 并发控制：默认 4；多 UA 轮换；失败重试 2 次
 *
 * 用法：tsx scripts/fetch-ah-history.mjs [--from 2026-08-05] [--to 2026-08-12] [--concurrency 4] [--companies 47,8,1] [--all]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fetchHandicapDetail } from '../modules/source/handicap-detail.ts';
import { isEliteLeague } from '../modules/signals/ou-v6.ts';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const FROM = arg('--from', '2026-08-05');
const TO = arg('--to', '2026-08-12');
const CONCURRENCY = Number(arg('--concurrency', '4'));
const COMPANIES = (arg('--companies', '') || '47,8,1,31,48,9').split(',').map(Number);
const ALL = process.argv.includes('--all');

const COMPANY_NAMES = { 47: '平博', 8: 'Bet365', 1: '澳彩', 31: '利记', 48: '香港马会', 9: '威廉希尔' };
const UAS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
];
const rndUa = () => UAS[Math.floor(Math.random() * UAS.length)];

const ELITE_ROOT = join('.train', 'titan');
const OTHER_ROOT = join('.train', 'titan-other');
const outFile = (id, cid, other) => join(other ? OTHER_ROOT : ELITE_ROOT, String(id), `${id}_ah_${cid}.json`);

/** 汇总所有目标场次（默认精英联赛；--all 拉全量，非精英标记 other=true） */
function collectTargets() {
  const targets = [];
  // 日期循环用本地时间（勿用 toISOString——UTC 转换在 GMT+8 会偏移一天漏掉末日）
  const pad = (n) => String(n).padStart(2, '0');
  const [fy, fm, fd] = FROM.split('-').map(Number);
  const [ty, tm, td] = TO.split('-').map(Number);
  const start = new Date(fy, fm - 1, fd);
  const end = new Date(ty, tm - 1, td);
  const dates = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    dates.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  for (const date of dates) {
    const p = join('data/raw', `${date}.json`);
    if (!existsSync(p)) { console.log(`${date}: raw 缺失，跳过`); continue; }
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    let elite = 0, other = 0;
    for (const m of raw.matches) {
      const league = m?.eu?.league ?? '';
      const isE = !!league && isEliteLeague(league);
      if (!ALL && !isE) continue;
      if (isE) elite++; else other++;
      targets.push({ matchId: String(m.id), league, home: m.home, away: m.away, kickoff: m.kickoff, other: !isE });
    }
    console.log(`${date}: 全量 ${raw.matches.length} 场，精英 ${elite} 场${ALL ? `，非精英 ${other} 场` : ''}`);
  }
  return targets;
}

/** 简单并发池 */
async function pool(items, worker, conc) {
  let i = 0, ok = 0, fail = 0, skip = 0;
  const results = { ok, fail, skip };
  const tasks = [];
  const run = async () => {
    while (i < items.length) {
      const it = items[i++];
      try { await worker(it); results.ok++; } catch (e) {
        if (it.skipped) { results.skip++; continue; }
        results.fail++; console.log(`  ✗ ${it.matchId}/${it.cid} ${e?.message ?? e}`);
      }
    }
  };
  for (let k = 0; k < Math.min(conc, items.length); k++) tasks.push(run());
  await Promise.all(tasks);
  return results;
}

async function main() {
  const targets = collectTargets();
  const eliteN = targets.filter((t) => !t.other).length;
  const otherN = targets.filter((t) => t.other).length;
  console.log(`\n目标：${targets.length} 场（精英 ${eliteN} → .train/titan，非精英 ${otherN} → .train/titan-other）× ${COMPANIES.length} 家公司 = ${targets.length * COMPANIES.length} 个任务（并发 ${CONCURRENCY}）`);
  const jobs = [];
  for (const t of targets) {
    for (const cid of COMPANIES) {
      const f = outFile(t.matchId, cid, t.other);
      jobs.push({ matchId: t.matchId, cid, name: COMPANY_NAMES[cid], out: f, skip: existsSync(f), other: t.other });
    }
  }
  const started = Date.now();
  const res = await pool(jobs, async (job) => {
    if (job.skip) { job.skipped = true; return; }
    // 重试 2 次
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const d = await fetchHandicapDetail(job.matchId, job.cid, { ua: rndUa() });
        const payload = {
          matchId: d.matchId, companyId: d.companyId, company: COMPANY_NAMES[job.cid],
          home: d.home, away: d.away, fetchedAt: new Date().toISOString(),
          pre: d.pre, liveCount: d.liveCount, closed: d.closed, totalRows: d.totalRows,
        };
        const dir = job.other ? OTHER_ROOT : ELITE_ROOT;
        mkdirSync(join(dir, job.matchId), { recursive: true });
        writeFileSync(job.out, JSON.stringify(payload, null, 1));
        if (d.pre.length === 0) console.log(`  ${job.matchId}/${job.cid} ${job.name}: 无赛前数据（滚${d.liveCount}）`);
        return;
      } catch (e) {
        lastErr = e;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    }
    throw lastErr;
  }, CONCURRENCY);
  console.log(`\n完成：成功 ${res.ok}，失败 ${res.fail}，已存在跳过 ${res.skip}，耗时 ${((Date.now() - started) / 1000).toFixed(0)}s`);
  console.log(`输出目录：.train/titan（精英 ${eliteN} 场）· .train/titan-other（非精英 ${otherN} 场）`);
}

main();
