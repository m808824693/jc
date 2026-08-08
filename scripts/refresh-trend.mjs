// 重新拉取未开赛比赛的最新赔率走势，更新 data/<date>/<match_no>_trend.json
// 用法: node scripts/refresh-trend.mjs <date> [match_no...]
import { getMatches, getTrend } from '../modules/source/index.js';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const date = process.argv[2] || '2026-08-07';
const args = process.argv.slice(3);

async function main() {
  const list = await getMatches(date);
  const targets = args.length
    ? list.filter((m) => args.includes(m.match_no))
    : list.filter((m) => m.match_status !== 3); // 默认只拉未开赛
  console.log(`销售日 ${date} 共 ${list.length} 场，待刷新走势 ${targets.length} 场（${targets.map((t) => t.match_no).join(',') || '无'}）`);

  const dir = join('data', date);
  mkdirSync(dir, { recursive: true });

  for (const m of targets) {
    try {
      const trend = await getTrend(date, m.match_no, { timeoutMs: 15000 });
      const row = {
        companies: trend.companies.map((c) => ({
          name: c.name, name_en: c.name_en, major: !!c.major,
          init: c.init, latest: c.latest, keilly: c.keilly,
          points: c.points,
        })),
        latest_update: trend.latest_update,
        fetched_at: new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()).replace(/\//g, '-'),
      };
      writeFileSync(join(dir, `${m.match_no}_trend.json`), JSON.stringify(row, null, 2));
      console.log(`✓ ${m.match_no} ${m.home} vs ${m.away} 走势 ${trend.companies.length} 家，最新 ${trend.latest_update}`);
    } catch (e) {
      console.log(`✗ ${m.match_no} 拉取失败: ${e?.message ?? e}`);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
