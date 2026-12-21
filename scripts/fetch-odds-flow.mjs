/**
 * fetch-odds-flow.mjs —— 每 5 分钟抓一次赔率变化（zgzcw 欧亚指数）
 * ==================================================================
 * 用途：把 `https://odds.zgzcw.com/odds/oyzs/` 的「即时赔率」按 5 分钟粒度轮询，
 *   只在数值真的变化时追加一个点，累积成逐次变化流水（替代 vip.titan007.com）。
 *
 * 覆盖：竞彩足球（默认今天 + 明天，跨夜场不漏）× 全部 17 家公司（欧赔/亚盘/大小球）。
 * 落盘：data/odds-flow/{开赛日}/{竞彩编号}.json（见 modules/source/odds-flow.ts）
 *
 * 用法：
 *   tsx scripts/fetch-odds-flow.mjs                 # 今天+明天
 *   tsx scripts/fetch-odds-flow.mjs --date 2026-12-21 --days 1
 *   tsx scripts/fetch-odds-flow.mjs --types jc,bd   # 加北京单场
 * 退出码：0 正常（含无比赛）；1 抓取失败。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchZgzcwOdds, todayCn } from '../modules/source/zgzcw.ts';
import { appendSnapshot } from '../modules/source/odds-flow.ts';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const FROM = arg('--date', todayCn());
const DAYS = Math.max(1, Number(arg('--days', '2')) || 1);
const TYPES = String(arg('--types', 'jc')).split(',').map((s) => s.trim()).filter(Boolean);
const QUIET = process.argv.includes('--quiet');
const LOCK = join('data', 'odds-flow', '.lock');
/** 已开赛超过这么久就停止累积（赛果已出，赔率不再有意义） */
const STOP_AFTER_MS = 4 * 3600_000;

function log(...a) { if (!QUIET) console.log(...a); }

function addDays(date, n) {
  const d = new Date(`${date}T00:00:00+08:00`);
  const x = new Date(d.getTime() + n * 24 * 3600_000 + 8 * 3600_000);
  const p = (v) => String(v).padStart(2, '0');
  return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())}`;
}

/** 简单文件锁：5 分钟任务可能因上一轮慢请求重叠，避免同时写同一文件 */
function acquireLock() {
  mkdirSync(join('data', 'odds-flow'), { recursive: true });
  if (existsSync(LOCK)) {
    const age = Date.now() - statSync(LOCK).mtimeMs;
    if (age < 240_000) return false; // 上一轮还在跑
    rmSync(LOCK, { force: true }); // 陈旧锁（进程被 kill）直接清
  }
  writeFileSync(LOCK, `${process.pid} ${new Date().toISOString()}`);
  return true;
}
function releaseLock() { try { rmSync(LOCK, { force: true }); } catch { /* ignore */ } }

/** 过滤：已开赛太久的场次不再累积 */
function isLiveWindow(m) {
  const ts = m.kickoffTs ? m.kickoffTs * 1000 : Date.parse(m.kickoff.replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(ts)) return true;
  return Date.now() - ts < STOP_AFTER_MS;
}

async function main() {
  if (!acquireLock()) { log('上一轮仍在运行，跳过本轮'); return 0; }
  const started = Date.now();
  let all = [];
  let fail = 0;
  try {
    for (let i = 0; i < DAYS; i++) {
      const date = addDays(FROM, i);
      for (const type of TYPES) {
        try {
          const list = await fetchZgzcwOdds({ date, type });
          log(`${date} ${type}: ${list.length} 场 / ${list.reduce((s, m) => s + m.companies.length, 0)} 条公司报价`);
          all = all.concat(list);
        } catch (e) {
          fail++;
          console.error(`${date} ${type}: 抓取失败 ${e?.message ?? e}`);
        }
      }
    }
    const targets = all.filter(isLiveWindow);
    if (!targets.length) { log('无可累积场次'); return fail ? 1 : 0; }
    const stat = appendSnapshot(targets);
    log(
      `写入 ${stat.matches} 场：新增变化点 ${stat.appended}，` +
      `变动公司 ${stat.touched}，未变 ${stat.unchanged}（${((Date.now() - started) / 1000).toFixed(1)}s）`
    );
    // 给最近一次运行留个痕迹，便于排查「今天到底抓没抓」
    writeFileSync(
      join('data', 'odds-flow', '_last-run.json'),
      JSON.stringify({ at: new Date().toISOString(), from: FROM, days: DAYS, types: TYPES, ...stat }, null, 1)
    );
    return fail ? 1 : 0;
  } finally {
    releaseLock();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => { console.error(e?.stack ?? e); releaseLock(); process.exit(1); });
