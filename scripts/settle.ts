/**
 * 下注结算与归档：读当日下注单 → 对照赛果判定每注 → 回填 status/payout → 更新 bank.json
 * 用法：pnpm exec tsx scripts/settle.ts [YYYY-MM-DD]   （默认北京时间今日）
 *
 * 幂等：已结算（status != pending）的注单跳过，可重复执行。
 * 资金模型：首次结算时 balance 先扣回 stake（锁定），再按结果回款
 *   won  → +stake*odds（含本金）
 *   lost → +0
 *   void → +stake（退还本金）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/* ---------- 北京时间今日 ---------- */
function todayCn() {
  const p = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return p.replace(/\//g, '-');
}
const date = process.argv[2] ?? todayCn();

/* ---------- 读取 ---------- */
const bankFile = join('bank.json');
const betsFile = join('data', 'bets', `${date}_bets.json`);
const pipeFile = join('.data', `pipeline-${date}.json`);

if (!existsSync(betsFile)) {
  console.log(`[settle] ${date} 无下注单（${betsFile} 不存在），跳过结算`);
  process.exit(0);
}
if (!existsSync(pipeFile)) {
  console.error(`[settle] 缺少赛果数据 ${pipeFile}，无法结算`);
  process.exit(1);
}

const bank = JSON.parse(readFileSync(bankFile, 'utf8'));
const bets = JSON.parse(readFileSync(betsFile, 'utf8'));
const pipe = JSON.parse(readFileSync(pipeFile, 'utf8'));

// 校验：竞彩下注金额必须为 2 的整数倍（1 注 = 2 元）
const invalid = (bets.bets ?? []).filter((b: any) => typeof b.stake !== 'number' || b.stake % 2 !== 0);
if (invalid.length) {
  console.error(`[settle] 以下注单金额不是 2 的整数倍，拒绝结算（请修正为 2/4/6/8…）:`);
  for (const b of invalid) console.error(`  ${b.id ?? '?'} stake=${b.stake}`);
  process.exit(1);
}

// 赛果索引：match_no -> { score, half }
const scores = new Map();
for (const m of pipe) {
  if (m.finished && m.score) scores.set(m.match_no, { h: m.score.home ?? 0, a: m.score.away ?? 0, half: m.half ?? null });
}

/* ---------- 单场判定 ---------- */
function judgeLeg(leg: any, sc: any) {
  if (!sc) return 'void'; // 无赛果（延期/取消）
  const { h, a } = sc;
  switch (leg.play) {
    case '胜平负': {
      const res = h > a ? '主胜' : h === a ? '平' : '客胜';
      return res === leg.selection ? 'won' : 'lost';
    }
    case '让球胜平负': {
      const gl = leg.goal_line ?? 0; // 主让1球=-1，主受让=+1
      const hh = h + gl;
      const res = hh > a ? '主胜' : hh === a ? '平' : '客胜';
      return res === leg.selection ? 'won' : 'lost';
    }
    case '比分': {
      const m = leg.selection.match(/^(\d+):(\d+)$/);
      if (!m) return 'void';
      return h === +m[1] && a === +m[2] ? 'won' : 'lost';
    }
    case '总进球': {
      const total = h + a;
      if (leg.selection.includes('7+')) return total >= 7 ? 'won' : 'lost';
      const n = Number(leg.selection.replace(/\D/g, ''));
      return total === n ? 'won' : 'lost';
    }
    case '半全场': {
      const hs = leg.half_score ?? sc.half ?? { h: 0, a: 0 };
      const halfRes = hs.h > hs.a ? '胜' : hs.h === hs.a ? '平' : '负';
      const fullRes = h > a ? '胜' : h === a ? '平' : '负';
      const [wantH, wantF] = leg.selection.split('/');
      return halfRes === wantH && fullRes === wantF ? 'won' : 'lost';
    }
    default: return 'void';
  }
}

/* ---------- 逐注结算 ---------- */
let settled = 0;
let wonCount = 0, lostCount = 0, voidCount = 0;
let payoutSum = 0, stakeSum = 0;

for (const bet of bets.bets ?? []) {
  if (bet.status && bet.status !== 'pending') continue; // 已结算，跳过（幂等）

  const legs = bet.legs && bet.legs.length ? bet.legs : [bet];
  const results = legs.map((lg: any) => judgeLeg(lg, scores.get(lg.match_no)));
  const status = results.includes('lost') ? 'lost' : results.includes('void') ? 'void' : 'won';

  bet.status = status;
  bet.result = legs.map((lg: any) => ({ match_no: lg.match_no, selection: lg.selection, judge: results[legs.indexOf(lg)] }));
  bet.payout = status === 'won' ? +(bet.stake * (bet.odds ?? 0)).toFixed(2) : status === 'void' ? bet.stake : 0;

  // 资金：先锁定 stake（扣），再按结果回款
  bank.balance -= bet.stake;
  bank.balance += bet.payout;
  stakeSum += bet.stake;
  payoutSum += bet.payout;
  if (status === 'won') wonCount++;
  else if (status === 'lost') lostCount++;
  else voidCount++;
  settled++;
}

/* ---------- 账本统计更新 ---------- */
if (settled > 0) {
  const st = bank.stats;
  st.total_bets += settled;
  st.total_staked = +(st.total_staked + stakeSum).toFixed(2);
  st.total_return = +(st.total_return + payoutSum).toFixed(2);
  st.total_profit = +(st.total_return - st.total_staked).toFixed(2);
  st.wins += wonCount;
  st.losses += lostCount;
  st.voids += voidCount;
  st.pending = Math.max(0, st.pending - settled);
  st.strike_rate = st.wins + st.losses > 0 ? +((st.wins / (st.wins + st.losses)) * 100).toFixed(1) : 0;
  bank.balance = +bank.balance.toFixed(2);
  // 当日滚动清零（跨日重置）
  if (bank.daily.date !== date) {
    bank.daily = { date, staked_today: 0, limit_today: 0 };
  }
  bank.daily.staked_today += stakeSum;
  bank.daily.limit_today = +((bank.balance) * 0.1).toFixed(2);
  bank.updated_at = new Date().toISOString().replace('T', ' ').slice(0, 19);
}

/* ---------- 写回 ---------- */
writeFileSync(bankFile, JSON.stringify(bank, null, 2), 'utf8');
writeFileSync(betsFile, JSON.stringify(bets, null, 2), 'utf8');

/* ---------- 摘要 ---------- */
console.log(`[settle] ${date} 结算完成`);
console.log(`  注单 ${settled} 注：胜 ${wonCount} / 负 ${lostCount} / 取消 ${voidCount}`);
console.log(`  投入 ¥${stakeSum.toFixed(2)}  派彩 ¥${payoutSum.toFixed(2)}  净盈亏 ¥${(payoutSum - stakeSum).toFixed(2)}`);
console.log(`  余额 ¥${bank.balance}（累计投入 ¥${bank.stats.total_staked.toFixed(2)} / 累计回报 ¥${bank.stats.total_return.toFixed(2)} / 命中率 ${bank.stats.strike_rate}%）`);
for (const bet of bets.bets ?? []) {
  const name = bet.legs && bet.legs.length ? `[串关] ${bet.play}（${bet.legs.map((l: any) => l.match_no).join(' + ')}）` : `${bet.match_no} ${bet.match ?? ''}`;
  console.log(`    [${bet.status.toUpperCase()}] ${name} | ${bet.play} ${bet.selection} | 注 ¥${bet.stake} @ ${bet.odds} → 回 ¥${bet.payout}`);
}
