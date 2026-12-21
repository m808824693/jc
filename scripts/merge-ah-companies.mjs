/**
 * merge-ah-companies.mjs —— 把单场多公司亚盘流水聚合到 {matchId}_ah.json
 *
 * 输入：.train/titan/{matchId}/{matchId}_ah_{companyId}.json（6 家）
 * 输出：.train/titan/{matchId}/{matchId}_ah.json
 *   { matchId, home, away, league, kickoff, companies: { cid: {company, pre, liveCount, closed} } }
 * 用法：tsx scripts/merge-ah-companies.mjs
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join('.train', 'titan');
const COMPANY_ORDER = [47, 8, 1, 31, 48, 9]; // 平博/Bet365/澳彩/利记/香港马会/威廉希尔

// 从 data/raw 建 matchId → {league, kickoff} 索引
function buildMetaIndex() {
  const idx = new Map();
  const dates = readdirSync('data/raw').filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f));
  for (const d of dates) {
    const raw = JSON.parse(readFileSync(join('data/raw', d), 'utf8'));
    for (const m of raw.matches) {
      if (!idx.has(String(m.id))) idx.set(String(m.id), { league: m.eu?.league ?? '', kickoff: m.kickoff ?? '' });
    }
  }
  return idx;
}

async function main() {
  const metaIdx = buildMetaIndex();
  let merged = 0, skipped = 0;
  for (const dir of readdirSync(ROOT)) {
    const dPath = join(ROOT, dir);
    if (!existsSync(join(dPath, `${dir}_ah.json`))) { /* 无聚合文件则生成 */ }
    const companyFiles = readdirSync(dPath).filter((f) => new RegExp(`^${dir}_ah_\\d+\\.json$`).test(f));
    if (!companyFiles.length) { skipped++; continue; }
    const companies = {};
    let home = '', away = '';
    for (const f of companyFiles) {
      const d = JSON.parse(readFileSync(join(dPath, f), 'utf8'));
      const cid = String(d.companyId);
      if (!home) home = d.home;
      if (!away) away = d.away;
      companies[cid] = { company: d.company, pre: d.pre, liveCount: d.liveCount, closed: d.closed };
    }
    const meta = metaIdx.get(dir) ?? {};
    const out = {
      matchId: dir, home, away,
      league: meta.league ?? '', kickoff: meta.kickoff ?? '',
      companies,
      mergedAt: new Date().toISOString(),
    };
    writeFileSync(join(dPath, `${dir}_ah.json`), JSON.stringify(out, null, 1));
    merged++;
  }
  console.log(`聚合完成：${merged} 场（跳过 ${skipped} 无公司数据）→ ${ROOT}/{id}/{id}_ah.json`);
}

main();
