/**
 * export-ah-history.mjs —— 把 zgzcw 5 分钟流水导出成 .train 训练集
 * ==================================================================
 * 数据源：data/odds-flow/{开赛日}/{竞彩编号}.json（由 scripts/fetch-odds-flow.mjs 累积）
 * 不再访问 vip.titan007.com —— 该接口已被 zgzcw 欧亚指数取代（原因见 modules/source/zgzcw.ts）。
 *
 * 输出：.train/zgzcw/{jcNo}/{jcNo}_ah_{titanCid}.json
 *   { jcNo, matchId, companyId, company, league, home, away, kickoff,
 *     source:'zgzcw', exportedAt, pre: AhChange[], totalRows }
 *   （pre 结构与原 titan 流水完全一致，signals 侧零改动）
 *
 * 只导出能映射到 titan 亚盘公司的 6 家（默认全导）：
 *   Bet365 8 · 平博 47 · 澳彩 1 · 利记 31 · 香港马会 48 · 威廉希尔 9
 *
 * 说明：zgzcw 只提供「当前 + 初盘」，无法回补历史日期的逐次流水；
 *   本脚本的价值随 5 分钟任务累积的日期增长。
 *
 * 用法：tsx scripts/export-ah-history.mjs [--from 2026-12-21] [--to 2026-12-23] [--companies 8,47] [--all]
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { listFlows, listFlowDates, ahChangesForTitanCid } from '../modules/source/odds-flow.ts';
import { isEliteLeague } from '../modules/signals/ou-v6.ts';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const ALL = process.argv.includes('--all');
const COMPANIES = (arg('--companies', '') || '8,47,1,31,48,9').split(',').map(Number).filter(Boolean);
const COMPANY_NAMES = { 8: 'Bet365', 47: '平博', 1: '澳彩', 31: '利记', 48: '香港马会', 9: '威廉希尔' };

const allDates = listFlowDates();
const FROM = arg('--from', allDates[0] || '');
const TO = arg('--to', allDates[allDates.length - 1] || '');
const ROOT = join('.train', 'zgzcw');

function main() {
  const dates = allDates.filter((d) => d >= FROM && d <= TO);
  if (!dates.length) {
    console.log(`data/odds-flow 下没有 ${FROM}~${TO} 的流水，先跑 scripts/fetch-odds-flow.mjs`);
    return;
  }
  let files = 0, skipped = 0, empty = 0;
  for (const date of dates) {
    const flows = listFlows(date);
    let elite = 0;
    for (const f of flows) {
      const isElite = !!f.league && isEliteLeague(f.league);
      if (!ALL && !isElite) { skipped++; continue; }
      if (isElite) elite++;
      const dir = join(ROOT, f.jcNo);
      const points = Object.values(f.companies).reduce((s, c) => Math.max(s, c.points.length), 0);
      if (points < 2) { empty++; continue; } // 只有 1 个点 = 还没有「变化」，训练无意义
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      for (const cid of COMPANIES) {
        const pre = ahChangesForTitanCid(f, cid);
        if (!pre || pre.length < 2) continue;
        const payload = {
          jcNo: f.jcNo, matchId: f.matchId, companyId: cid,
          company: COMPANY_NAMES[cid] ?? `c${cid}`,
          league: f.league, home: f.home, away: f.away, kickoff: f.kickoff,
          source: 'zgzcw', exportedAt: new Date().toISOString(),
          pre, totalRows: pre.length,
        };
        writeFileSync(join(dir, `${f.jcNo}_ah_${cid}.json`), JSON.stringify(payload, null, 1));
        files++;
      }
    }
    console.log(`${date}: ${flows.length} 场（精英 ${elite}）→ 已导出累计 ${files} 个文件`);
  }
  console.log(`\n完成：写出 ${files} 个文件到 .train/zgzcw；跳过非精英 ${skipped} 场；变化点不足跳过 ${empty} 场`);
  if (empty) console.log('提示：变化点不足的场次说明 5 分钟任务刚跑起来，多跑几轮后重新导出即可。');
}

main();
