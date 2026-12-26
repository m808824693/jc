/**
 * scripts/live-scores.mjs —— 生成「比分直播」快照
 *
 * 数据源：网易竞彩 matchList（与站点其他数据同源）
 *   - 拉「今天」和「昨天」两个销售日（竞彩销售日跨零点，凌晨场次挂在昨天）
 *   - 只输出已开赛（含完赛）的场次，未开赛不写，减少体积
 *   - 字段：h 主队比分 / a 客队比分 / mi 比赛分钟（-1=未知）/ st 状态文案 / f 是否完赛
 *
 * 输出：data/live-scores.json
 *   { "u": 抓取时间, "n": 进行中场次, "m": { "周一001": {...} } }
 *
 * 用法：node scripts/live-scores.mjs [--force]
 *   --force  即使内容无变化也重写文件（默认无变化不写，便于 cron 判断是否推送）
 */
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const ROOT = dirname(dirname(new URL(import.meta.url).pathname));
const OUT = join(ROOT, 'data', 'live-scores.json');
const EP = 'https://sports.163.com/caipiao/api/web/match/list/jingcai/matchList/1';

const pad = (n) => String(n).padStart(2, '0');
const cnDate = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const nowCN = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return `${cnDate(d)}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
};
const todayCN = () => cnDate(new Date(Date.now() + 8 * 3600 * 1000));
const shift = (s, n) => {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return cnDate(d);
};

async function fetchDay(date) {
  const url = `${EP}?days=${encodeURIComponent(`${date} 12:00:00`)}&date=${date}`;
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Referer: 'https://sports.163.com/',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
    },
    body: '{}',
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  return Array.isArray(j?.data) ? j.data : [];
}

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

const t0 = todayCN();
const days = [shift(t0, -1), t0];
const all = [];
let okDays = 0;
let lastErr = '';
for (const d of days) {
  try {
    const list = await fetchDay(d);
    okDays += 1;
    for (const m of list) if (Number(m?.jinCaiStatus) === 1) all.push(m);
  } catch (e) {
    /* 单日失败不致命：另一个销售日仍可用 */
    lastErr = e?.message || String(e);
  }
}
/* 两个销售日全部失败（典型是 cron 极简环境缺代理/CA）：视为抓取失败，不覆盖已有快照 */
if (okDays === 0) {
  console.error(JSON.stringify({ at: nowCN(), error: `两个销售日接口均失败：${lastErr}` }));
  process.exit(1);
}

/* 同番号以最后一次出现的为准 */
const byNo = new Map();
for (const m of all) {
  const no = String(m.jcNum || '').trim();
  if (!no) continue;
  byNo.set(no, m);
}

const out = { u: nowCN(), n: 0, m: {} };
for (const [no, m] of byNo) {
  const L = m.footballLiveScore || {};
  const st = Number(m.matchStatus);
  if (st === 1) continue; // 未开赛不写
  const fin = st === 3 || Number(L.statusEnum) === 8;
  const mi = Number(L.liveTime);
  out.m[no] = {
    h: num(L.homeScore) ?? 0,
    a: num(L.guestScore) ?? 0,
    mi: Number.isFinite(mi) && mi >= 0 ? mi : -1,
    st: String(L.status || (fin ? '完' : '')),
    f: fin ? 1 : 0,
  };
  if (!fin) out.n += 1;
}

const json = JSON.stringify(out);
let prev = null;
if (existsSync(OUT)) {
  try {
    const p = JSON.parse(readFileSync(OUT, 'utf8'));
    delete p.u; delete p.n;
    prev = JSON.stringify(p);
  } catch { prev = null; }
}
const cur = (() => { const c = JSON.parse(json); delete c.u; delete c.n; return JSON.stringify(c); })();

mkdirSync(join(ROOT, 'data'), { recursive: true });
const changed = prev !== cur;
if (changed || process.argv.includes('--force')) writeFileSync(OUT, json + '\n');
console.log(JSON.stringify({ at: out.u, matches: Object.keys(out.m).length, live: out.n, changed }));
