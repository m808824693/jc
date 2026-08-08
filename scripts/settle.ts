/**
 * 下注结算与归档：读当日下注单 → 对照赛果判定每注 → 回填 status/payout → 更新 bank.json
 * 用法：pnpm exec tsx scripts/settle.ts [YYYY-MM-DD]   （默认北京时间今日）
 *
 * 幂等：已结算（status != pending）的注单跳过，可重复执行。
 * 资金模型：首次结算时 balance 先扣回 stake（锁定），再按结果回款
 *   won  → 单关：stake×odds（或复式 Σ2×odds）；串关：中奖注数×2×各场赔率连乘
 *   lost → +0
 *   void → +stake（退还本金）
 *
 * 支持复式：leg 用 options 数组（同一玩法多选），注数 = 各场选项数连乘。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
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

// 警告：潜在奖金（全中估算）< 20 元的注单（下单约束，仅提醒不阻断）
for (const b of bets.bets ?? []) {
  let est = 0;
  if (b.legs && b.legs.length > 1) {
    // 复式/多关全中估算：2 × Π(各场选项赔率和)
    est = 2 * (b.legs ?? []).reduce((acc: number, l: any) => acc * ((l.options ?? []).reduce((a: number, o: any) => a + (Number(o.odds) || 0), 0) || (Number(l.odds) || 0)), 1);
  } else {
    est = (b.stake ?? 0) * (Number(b.odds) || 0);
  }
  if (est > 0 && est < 20) console.warn(`  ⚠ ${b.id ?? '?'} 潜在奖金约 ¥${est.toFixed(0)} < 20（低奖金注单，建议复核）`);
}

// 赛果索引：match_no -> { score, half }
const scores = new Map();
for (const m of pipe) {
  if (m.finished && m.score) {
    // pipeline 中 half 形如 { home, away }，统一成 { h, a } 供半全场判定使用
    const half = m.half ? { h: m.half.home ?? m.half.h ?? 0, a: m.half.away ?? m.half.a ?? 0 } : null;
    scores.set(m.match_no, { h: m.score.home ?? 0, a: m.score.away ?? 0, half });
  }
}

/* ---------- 单选项判定 ---------- */
function judgeOne(play: string, selection: any, sc: any, goalLine: number) {
  if (!sc) return 'void'; // 无赛果（延期/取消）
  const { h, a } = sc;
  switch (play) {
    case '胜平负': {
      const res = h > a ? '主胜' : h === a ? '平' : '客胜';
      return res === selection ? 'won' : 'lost';
    }
    case '让球胜平负': {
      const gl = goalLine ?? 0; // 主让1球=-1，主受让=+1
      const hh = h + gl;
      const res = hh > a ? '主胜' : hh === a ? '平' : '客胜';
      return res === selection ? 'won' : 'lost';
    }
    case '比分': {
      const m = String(selection).match(/^(\d+):(\d+)$/);
      if (!m) return 'void';
      return h === +m[1] && a === +m[2] ? 'won' : 'lost';
    }
    case '总进球': {
      const total = h + a;
      if (String(selection).includes('7+')) return total >= 7 ? 'won' : 'lost';
      const n = Number(String(selection).replace(/\D/g, ''));
      return total === n ? 'won' : 'lost';
    }
    case '半全场': {
      const hs = sc.half ?? { h: 0, a: 0 };
      const halfRes = hs.h > hs.a ? '胜' : hs.h === hs.a ? '平' : '负';
      const fullRes = h > a ? '胜' : h === a ? '平' : '负';
      const [wantH, wantF] = String(selection).split('/');
      return halfRes === wantH && fullRes === wantF ? 'won' : 'lost';
    }
    default: return 'void';
  }
}

/* ---------- 一场的选项判定（支持复式 options） ---------- */
function judgeOptions(leg: any, sc: any) {
  const opts = leg.options && leg.options.length ? leg.options : [{ selection: leg.selection, odds: leg.odds }];
  return opts.map((o: any) => ({
    selection: o.selection, odds: Number(o.odds ?? leg.odds) || 0,
    judge: judgeOne(leg.play, o.selection, sc, leg.goal_line),
  }));
}

/* ---------- 笛卡尔积（组合拆分） ---------- */
function cartesian(groups: any[][]) {
  return groups.reduce((acc: any[][], g: any[]) => {
    const out: any[][] = [];
    for (const a of acc) for (const b of g) out.push([...a, b]);
    return out;
  }, [[]]);
}

/* ---------- 组合（C(n,k) 索引组合） ---------- */
function combos(n: number, k: number): number[][] {
  const res: number[][] = [];
  const rec = (start: number, acc: number[]) => {
    if (acc.length === k) { res.push([...acc]); return; }
    for (let i = start; i <= n - (k - acc.length); i++) { acc.push(i); rec(i + 1, acc); acc.pop(); }
  };
  rec(0, []);
  return res;
}

/* ---------- 多关结算：对每个关数 k 生成 C(n,k) 子组合，各自独立成注 ---------- */
function settleMulti(bet: any, perLeg: any[][], kList: number[]) {
  let totalCombos = 0, winCombos = 0, voidCombos = 0, pay = 0;
  for (const k of kList) {
    for (const idxs of combos(perLeg.length, k)) {
      const subCombos = cartesian(idxs.map((i) => perLeg[i]));
      for (const combo of subCombos) {
        totalCombos++;
        if (combo.every((o: any) => o.judge === 'won')) {
          winCombos++;
          pay += 2 * combo.reduce((acc: number, o: any) => acc * (o.odds || 1), 1);
        } else if (combo.some((o: any) => o.judge === 'void')) {
          voidCombos++; // 含无赛果场 → 该注按取消退还 2 元
        }
      }
    }
  }
  pay += voidCombos * 2; // 退还本金
  const status = winCombos > 0 ? 'won' : voidCombos > 0 ? 'void' : 'lost';
  return {
    status, payout: +pay.toFixed(2),
    note: `${kList.join('关+')}关，共 ${totalCombos} 注，中 ${winCombos} 注${voidCombos ? `，退 ${voidCombos} 注` : ''}`,
  };
}

/* ---------- 逐注结算 ---------- */
let settled = 0;
let wonCount = 0, lostCount = 0, voidCount = 0;
let payoutSum = 0, stakeSum = 0;

for (const bet of bets.bets ?? []) {
  if (bet.status && bet.status !== 'pending') continue; // 已结算，跳过（幂等）

  const legs = bet.legs && bet.legs.length ? bet.legs : [bet];
  const perLeg = legs.map((lg: any) => judgeOptions(lg, scores.get(lg.match_no)));

  let status: string;
  let payout: number;
  let note: string | undefined;

  if (legs.length > 1) {
    // ---- 串关（支持多关 mults：如 [4,3] 或 [2,3,4]）----
    if (perLeg.some((lr: any[]) => lr.every((o: any) => o.judge === 'void')) && !bet.mults) {
      status = 'void'; payout = bet.stake; note = '含无赛果场次，整单取消';
    } else if (bet.mults && bet.mults.length) {
      const kList = [...new Set(bet.mults)].map(Number).filter((k) => k >= 2 && k <= legs.length).sort((a, b) => b - a);
      const r = settleMulti(bet, perLeg, kList.length ? kList : [legs.length]);
      status = r.status; payout = r.payout; note = r.note;
    } else {
      const combos = cartesian(perLeg);
      let winCombos = 0, pay = 0;
      for (const combo of combos) {
        if (combo.every((o: any) => o.judge === 'won')) {
          winCombos++;
          pay += 2 * combo.reduce((acc: number, o: any) => acc * (o.odds || 1), 1);
        }
      }
      status = winCombos > 0 ? 'won' : 'lost';
      payout = +pay.toFixed(2);
      note = `${combos.length} 注，中 ${winCombos} 注`;
    }
  } else {
    // ---- 单关（含复式）----
    const lr = perLeg[0];
    if (lr.every((o: any) => o.judge === 'void')) {
      status = 'void'; payout = bet.stake;
    } else {
      const wins = lr.filter((o: any) => o.judge === 'won');
      status = wins.length ? 'won' : 'lost';
      if (wins.length) {
        // 复式单关：每命中选项 2 元 × odds；旧式单关（无 options）保持 stake×odds 倍投语义
        payout = lr.length > 1
          ? +wins.reduce((acc: number, o: any) => acc + 2 * o.odds, 0).toFixed(2)
          : +(bet.stake * (Number(bet.odds) || 0)).toFixed(2);
        note = lr.length > 1 ? `${lr.length} 选，命中 ${wins.length}` : undefined;
      } else {
        payout = 0;
      }
    }
  }

  bet.status = status;
  bet.payout = payout;
  if (note) bet.settle_note = note;
  bet.result = perLeg.map((lr: any[], i: number) => ({
    match_no: legs[i]?.match_no, options: lr.map((o: any) => ({ selection: o.selection, judge: o.judge })),
  }));

  // 资金：先锁定 stake（扣），再按结果回款
  bank.balance -= bet.stake;
  bank.balance += payout;
  stakeSum += bet.stake;
  payoutSum += payout;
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
  const note = bet.settle_note ? ` | ${bet.settle_note}` : '';
  console.log(`    [${bet.status.toUpperCase()}] ${name} | ${bet.play} ${bet.selection} | 注 ¥${bet.stake} @ ${bet.odds} → 回 ¥${bet.payout}${note}`);
}
