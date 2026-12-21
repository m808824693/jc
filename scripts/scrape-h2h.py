#!/usr/bin/env python3
"""抓取「对赛往绩 + 双方近期战绩」并落盘（供竞彩赛程详情页渲染交锋卡片）。

数据源：球探 titan007 数据分析页 https://zq.titan007.com/analysis/{tid}cn.htm
  · 对赛往绩（两队历史交锋，含比分/半场/胜负）
  · 近期战绩（主队近 10 场 / 客队近 10 场，各带对手、主客、比分、胜负）

为什么必须用浏览器：zq.titan007.com 在 TLS 指纹层拦截 curl / node fetch
（curl 报 PROTOCOL_ERROR、node 报 fetch failed），只有完整的 Chromium 上下文能拿到 200。

用法：
    python3 scripts/scrape-h2h.py jobs.json [--max-age 6] [--force] [--limit 10]
    jobs.json = {"jobs": [{"date": "2026-12-21", "no": "周一001", "tid": "3041418",
                           "home": "麦克阿瑟", "away": "中央海岸"}], "out_dir": "data/h2h"}

产出：
    data/h2h/{tid}.json      单场缓存（h2h 最多 10 条、双方近期各最多 10 条）
    data/h2h/_index.json     {"日期|番号": {tid, file, ok, fetched_at}}，供 Node 侧直接查表
"""
import asyncio
import datetime as dt
import json
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = "https://zq.titan007.com/analysis/{tid}cn.htm"
CHROME = os.environ.get("CHROME_BIN", "/usr/local/bin/chromium")

EXTRACT_JS = r"""
() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const isDate = (s) => /^\d{2}-\d{2}-\d{2}$/.test((s || '').trim());
  const cellsOf = (tr) => [...tr.querySelectorAll('td')].map(td => clean(td.innerText));
  const rowObj = (cells) => ({
    league: cells[0] || '', date: cells[1] || '',
    home: cells[2] || '', score: cells[3] || '',
    corners: cells[4] || '', away: cells[5] || '',
  });
  const rowsOf = (table) => {
    if (!table) return [];
    const out = [];
    for (const tr of table.querySelectorAll('tr')) {
      const cells = cellsOf(tr);
      if (cells.length >= 6 && isDate(cells[1])) out.push(rowObj(cells));
    }
    return out;
  };
  // 排名角标（<span class="hp">2</span>）会被 innerText 带进队名，全局去掉
  for (const el of document.querySelectorAll('.hp')) el.remove();

  const h2h = rowsOf(document.querySelector('#table_v'));

  // 近期战绩：横版 #vsNew 里按 [队名表头, 数据表] 成对出现
  const recent = [];
  const vs = document.querySelector('#vsNew');
  if (vs) {
    const tables = [...vs.querySelectorAll('table')];
    let cur = null;
    for (const t of tables) {
      const head = clean(t.querySelector('tr') ? t.querySelector('tr').innerText : '');
      const nameEl = t.querySelector('tr b');
      if (cur === null && nameEl && head.includes('近')) {
        cur = { team: clean(nameEl.innerText), rows: [] };
        recent.push(cur);
        continue;
      }
      if (cur !== null) {
        for (const tr of t.querySelectorAll('tr')) {
          const cells = cellsOf(tr);
          if (cells.length >= 6 && isDate(cells[1])) {
            // 表格里混着并列的队伍名（<span class="hp">）也要清掉
            cur.rows.push(rowObj(cells));
          }
        }
        cur = null;
      }
    }
  }
  return { h2h, recent };
}
"""


def parse_score(s: str):
    """'1-3 (0-1)' → (1, 3, '0-1')；解析失败返回 None"""
    t = (s or "").replace(" ", "")
    if not t:
        return None
    main = t.split("(")[0]
    half = t.split("(")[1].rstrip(")") if "(" in t else ""
    try:
        h, a = main.split("-")
        return int(h), int(a), half
    except Exception:
        return None


def tidy_team(s: str) -> str:
    t = (s or "").strip()
    # 去掉残留的排名数字前缀（防御：JS 已移除 .hp，个别模板仍可能带）
    while t and t[0].isdigit():
        t = t[1:]
    return t.strip()


def norm_rows(rows, block_team=None):
    out = []
    for r in rows:
        home, away = tidy_team(r["home"]), tidy_team(r["away"])
        sc = parse_score(r["score"])
        if not sc:
            continue
        hg, ag, half = sc
        item = {
            "date": r["date"], "league": (r["league"] or "").strip(),
            "home": home, "away": away,
            "hg": hg, "ag": ag, "half": half,
        }
        if block_team:
            # 相对「本队」为主/客 + 胜负
            if home == block_team or block_team in home or home in block_team:
                item["venue"] = "H"
                item["opp"] = away
                diff = hg - ag
            else:
                item["venue"] = "A"
                item["opp"] = home
                diff = ag - hg
            item["res"] = "W" if diff > 0 else ("L" if diff < 0 else "D")
            item["gf"], item["ga"] = (hg, ag) if item["venue"] == "H" else (ag, hg)
        out.append(item)
    return out


async def fetch_one(page, job, max_age_h, force):
    tid = str(job["tid"])
    path = os.path.join(OUT_DIR, f"{tid}.json")
    if not force and os.path.exists(path):
        try:
            old = json.load(open(path, encoding="utf-8"))
            ts = dt.datetime.fromisoformat(old.get("fetched_at", "2000-01-01T00:00:00+08:00"))
            age_h = (dt.datetime.now(ts.tzinfo) - ts).total_seconds() / 3600
            if age_h < max_age_h and old.get("h2h") is not None:
                return {"tid": tid, "file": path, "ok": True, "cached": True, "fetched_at": old["fetched_at"]}
        except Exception:
            pass
    url = URL.format(tid=tid)
    last = None
    for attempt in range(4):
        try:
            return await _grab(page, url, tid, job, path)
        except Exception as e:
            last = e
            # HTTP2_PROTOCOL_ERROR / 超时：源站限流，退避后重试（串行 + 间隔最稳）
            try:
                await page.goto("about:blank", timeout=8000)
            except Exception:
                pass
            await asyncio.sleep(4.0 * (attempt + 1))
    return {"tid": tid, "file": path, "ok": False, "error": f"{type(last).__name__}: {last}"[:200]}


async def _grab(page, url, tid, job, path):
    try:
        await page.goto(url, wait_until="domcontentloaded", timeout=45000)
        try:
            await page.wait_for_selector("#table_v", timeout=12000)
        except Exception:
            pass
        data = await page.evaluate(EXTRACT_JS)
        home = tidy_team(job.get("home", ""))
        away = tidy_team(job.get("away", ""))
        h2h = norm_rows(data.get("h2h", []))[:10]
        rec = data.get("recent", []) or []
        blocks = {"home": None, "away": None}
        for i, b in enumerate(rec[:2]):
            key = "home" if i == 0 else "away"
            blocks[key] = {
                "team": tidy_team(b.get("team", "")),
                "rows": norm_rows(b.get("rows", []), tidy_team(b.get("team", "")))[:10],
            }
        payload = {
            "tid": tid, "url": url,
            "fetched_at": dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec="seconds"),
            "teams": {"home": home, "away": away, "src_home": blocks["home"]["team"] if blocks["home"] else "",
                      "src_away": blocks["away"]["team"] if blocks["away"] else ""},
            "h2h": h2h, "recent": blocks,
        }
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=1)
        return {"tid": tid, "file": path, "ok": bool(h2h or (blocks["home"] and blocks["home"]["rows"])),
                "fetched_at": payload["fetched_at"], "n_h2h": len(h2h)}
    except Exception:
        # 交给外层重试
        raise


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    if not args:
        print("用法: scrape-h2h.py jobs.json [--max-age 6] [--force] [--limit N]")
        return 2
    cfg = json.load(open(args[0], encoding="utf-8"))
    jobs = cfg.get("jobs", [])
    global OUT_DIR
    OUT_DIR = os.path.join(ROOT, cfg.get("out_dir", "data/h2h"))
    os.makedirs(OUT_DIR, exist_ok=True)
    max_age = 6.0
    for f in flags:
        if f.startswith("--max-age="):
            max_age = float(f.split("=")[1])
        elif f == "--force":
            max_age = -1
    if "--max-age" in flags:
        try:
            max_age = float(flags[flags.index("--max-age") + 1])
        except Exception:
            pass
    conc = 1
    if "--conc" in flags:
        try:
            conc = max(1, int(flags[flags.index("--conc") + 1]))
        except Exception:
            conc = 1
    if "--limit" in flags:
        try:
            jobs = jobs[: int(flags[flags.index("--limit") + 1])]
        except Exception:
            pass
    if not jobs:
        print("无待抓任务")
        return 0

    index_path = os.path.join(OUT_DIR, "_index.json")
    index = {}
    if os.path.exists(index_path):
        try:
            index = json.load(open(index_path, encoding="utf-8"))
        except Exception:
            index = {}

    from playwright.async_api import async_playwright

    t0 = time.time()
    results = []

    async def run_all():
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--disable-dev-shm-usage"])
            ctx = await browser.new_context(
                viewport={"width": 1280, "height": 900},
                user_agent="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
                           "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
            )
            sem = asyncio.Semaphore(conc)
            out = []

            async def one(job):
                async with sem:
                    await asyncio.sleep(1.0)  # 源站限流敏感，请求之间留间隔
                    page = await ctx.new_page()
                    try:
                        r = await fetch_one(page, job, max_age, False)
                    finally:
                        await page.close()
                    out.append((job, r))

            await asyncio.gather(*[one(j) for j in jobs])
            await ctx.close()
            await browser.close()
            return out

    results = asyncio.run(run_all())

    ok = 0
    for job, r in results:
        key = f"{job.get('date','')}|{job.get('no','')}"
        index[key] = r
        if r.get("ok"):
            ok += 1
    with open(index_path, "w", encoding="utf-8") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=1)

    print(f"h2h 抓取：{ok}/{len(results)} 成功，用时 {time.time()-t0:.1f}s")
    for job, r in results:
        if not r.get("ok"):
            print(f"  ✗ {job.get('date')} {job.get('no')} tid={job.get('tid')} {r.get('error','')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
