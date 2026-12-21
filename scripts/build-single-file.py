#!/usr/bin/env python3
"""把 output/ 静态站（首页 + 多日详情页）打包成单个自包含 HTML 文件（可离线，手机浏览器直接打开）。

用法：
    python3 scripts/build-single-file.py [输出路径]

特性：
    - 内联全部样式（Tailwind 由 CLI 现场生成，不再依赖 cdn.tailwindcss.com）
    - 多销售日：列表顶部日期胶囊切换 + 球队/联赛/番号搜索框
    - 详情页放进 <template>（惰性渲染，几十场也不拖慢首屏），hash 路由 #d1、#d2 …
    - 不引入任何外部请求，飞行模式下也能看
"""
import datetime as dt
import glob
import html as htmllib
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "output")
DEFAULT_TARGET = os.path.join(os.path.dirname(ROOT), "竞彩赛程.html")
_LOCAL_TW = os.path.join(ROOT, "node_modules", ".bin", "tailwindcss")
TAILWIND_BIN = _LOCAL_TW if os.path.exists(_LOCAL_TW) else "/tmp/twbuild/node_modules/.bin/tailwindcss"


def body_inner(path: str) -> str:
    s = open(path, encoding="utf-8").read()
    m = re.search(r"<body[^>]*>(.*)</body>", s, re.S)
    if not m:
        raise SystemExit(f"无法解析 body: {path}")
    inner = re.sub(r"<script[^>]*src=[^>]*></script>", "", m.group(1))
    return inner.strip()


def text_of(fragment: str) -> str:
    t = re.sub(r"<[^>]+>", " ", fragment)
    return re.sub(r"\s+", " ", htmllib.unescape(t)).strip()


def build_index(index_html: str, slug_by_path: dict) -> str:
    # 1) 详情页链接 → hash 路由
    def fix_href(m):
        p = os.path.join(OUT, m.group(1).replace("/", os.sep))
        slug = slug_by_path.get(p)
        return f'href="#d{slug}"' if slug else 'href="#/"'

    index_html = re.sub(r'href="([^"]+\.html)"', fix_href, index_html)

    # 2) 每行加 data-q（搜索用）
    def mark_row(m):
        slug, attrs, inner = m.group(1), m.group(2), m.group(3)
        q = htmllib.escape(text_of(inner), quote=True)
        return f'<a href="#d{slug}" data-q="{q}"{attrs}>{inner}</a>'

    index_html = re.sub(
        r'<a href="#d(\d+)"([^>]*)>(.*?)</a>', mark_row, index_html, flags=re.S
    )

    # 3) 日期分组打标
    def mark_group(m):
        date, wd = m.group(1), m.group(2)
        return (
            f'<section class="mt-8" data-group data-date="{date}" data-weekday="{wd}">\n'
            f'    <div class="flex items-baseline gap-3"><h2 class="text-lg font-black text-slate-800">{date} · {wd}</h2>'
        )

    index_html = re.sub(
        r'<section class="mt-8">\s*<div class="flex items-baseline gap-3"><h2[^>]*>'
        r'(\d{4}-\d{2}-\d{2}) · (周.)</h2>',
        mark_group,
        index_html,
    )

    # 4) 场次计数打标
    index_html = re.sub(
        r'(<span class="text-xs text-slate-400">)(\d+ 场)(</span>)',
        r'\1<span data-count>\2</span>\3',
        index_html,
    )
    return index_html


FILTER_BAR = """
  <div class="sticky top-0 z-30 -mx-4 mt-6 border-b border-slate-200/70 bg-slate-100/95 px-4 pb-3 pt-3 backdrop-blur">
    <div class="flex items-center gap-2 overflow-x-auto pb-1" id="dateChips"></div>
    <div class="relative mt-2">
      <input id="q" type="search" inputmode="search" autocomplete="off" placeholder="搜索球队 / 联赛 / 番号，如 阿森纳"
        class="w-full rounded-xl border border-slate-200 bg-white py-2 pl-3 pr-16 text-[13px] text-slate-700 shadow-sm outline-none placeholder:text-slate-400 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100">
      <button id="clearQ" type="button" class="absolute right-1.5 top-1/2 hidden -translate-y-1/2 rounded-full bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-500">清除</button>
    </div>
    <div id="dateNote" class="mt-2 hidden rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-700"></div>
    <div id="empty" class="mt-3 hidden rounded-xl border border-dashed border-slate-200 bg-white px-4 py-6 text-center text-xs text-slate-400">没有匹配的比赛</div>
  </div>
"""


WD_CN = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
WD_INDEX = {w: i for i, w in enumerate(WD_CN)}
ROW_RE = re.compile(r'<a href="#d(\d+)"([^>]*)>(.*?)</a>', re.S)


def parse_rows(index_html: str):
    """抽出每一行比赛，并按「番号星期 + 开赛时间」算出竞彩日（跨零点的场次归前一天）。"""
    rows = []
    for m in ROW_RE.finditer(index_html):
        slug, attrs, inner = int(m.group(1)), m.group(2), m.group(3)
        no = re.search(r"(周[一二三四五六日])(\d{3})", text_of(inner))
        ko = re.search(r"(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})", text_of(inner))
        if not no or not ko:
            continue
        jc = dt.date.fromisoformat(ko.group(1))
        want = WD_INDEX[no.group(1)]
        if jc.weekday() != want:  # 凌晨开赛，竞彩日算前一天
            jc -= dt.timedelta(days=1)
        rows.append({
            "slug": slug,
            "no": no.group(1) + no.group(2),
            "num": int(no.group(2)),
            "wd": WD_INDEX[no.group(1)],
            "date": jc,
            "attrs": attrs,
            "inner": inner,
        })
    return rows


def group_block(date: dt.date, items, today: dt.date) -> str:
    wd = WD_CN[date.weekday()]
    diff = (date - today).days
    tag = {0: "今天", -1: "昨天", 1: "明天", 2: "后天", -2: "前天"}.get(diff, "")
    label = f"{date.isoformat()} · {wd}" + (f"（{tag}）" if tag else "")
    items = sorted(items, key=lambda r: r["num"])
    body = "\n".join(
        f'<a href="#d{r["slug"]}"{r["attrs"]}>{r["inner"]}</a>' for r in items
    )
    return (
        f'<section class="mt-8" data-group data-date="{date.isoformat()}" data-weekday="{wd}" data-tag="{tag}">\n'
        f'    <div class="flex items-baseline gap-3"><h2 class="text-lg font-black text-slate-800">{label}</h2>'
        f'<span class="text-xs text-slate-400"><span data-count>{len(items)} 场</span></span></div>\n'
        f'    <div class="mt-3 space-y-2">{body}</div>\n  </section>'
    )


def main() -> None:
    target = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_TARGET

    index_path = os.path.join(OUT, "index.html")
    if not os.path.exists(index_path):
        raise SystemExit("缺少 output/index.html，请先执行 pnpm site:build")

    raw_index = body_inner(index_path)
    today = dt.date.today()

    links = re.findall(r'href="([^"]+\.html)"', raw_index)
    orig = [os.path.join(OUT, l.replace("/", os.sep)) for l in links]
    orig = [p for p in orig if os.path.exists(p)]
    slug_by_path = {p: i + 1 for i, p in enumerate(orig)}

    marked = build_index(raw_index, slug_by_path)
    rows = parse_rows(marked)
    if not rows:
        raise SystemExit("没有解析到比赛行")

    # 只保留 前天 ~ 后天 的窗口，控制单文件体积
    lo, hi = today - dt.timedelta(days=2), today + dt.timedelta(days=2)
    rows = [r for r in rows if lo <= r["date"] <= hi]

    by_date = {}
    for r in rows:
        by_date.setdefault(r["date"], []).append(r)

    # 用重新归组后的列表替换掉原有的日期分组
    def kill_group(m):
        return ""

    idx = re.sub(r'\s*<section class="mt-8"[^>]*>.*?</section>', "", marked, flags=re.S)
    groups_html = "\n".join(group_block(d, by_date[d], today) for d in sorted(by_date))
    if "<footer" in idx:
        idx = idx.replace("<footer", groups_html + "\n  <footer", 1)
    else:
        idx = idx.replace("</div>\n</body>", groups_html + "\n</div>\n</body>")

    if "</header>" in idx:
        idx = idx.replace("</header>", "</header>\n" + FILTER_BAR, 1)
    index_html = idx

    # 详情页模板：只保留仍在窗口内的场次
    detail_paths = []
    # 详情页按原顺序收集（slug 与 marked 中的一致）
    keep = {r["slug"] for r in rows}
    for i, p in enumerate(orig):
        if i + 1 in keep:
            detail_paths.append(p)

    templates = []
    for p in detail_paths:
        inner = body_inner(p)
        inner = re.sub(r'href="[^"]*index\.html"', 'href="#/"', inner)
        inner = re.sub(r">\s+<", "><", inner)  # 轻量压缩
        h1 = re.search(r"<h1[^>]*>(.*?)</h1>", inner, re.S)
        title = text_of(h1.group(1)) if h1 else ""
        slug = slug_by_path[p]
        templates.append(
            f'<template id="tpl-d{slug}" data-title="{htmllib.escape(title, quote=True)}">\n{inner}\n</template>'
        )

    dates = sorted(d.isoformat() for d in by_date)
    gen = len(detail_paths)
    today_str = today.isoformat()
    has_today = "1" if today in by_date else "0"
    tomorrow = today + dt.timedelta(days=1)
    tomorrow_str = tomorrow.isoformat()
    has_tomorrow = "1" if tomorrow in by_date else "0"

    doc = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#059669">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="format-detection" content="telephone=no">
<title>竞彩赛程</title>
<style>/*!TW_CSS!*/</style>
<style>
html {{ -webkit-text-size-adjust: 100%; }}
body {{ padding-bottom: env(safe-area-inset-bottom); }}
[hidden] {{ display: none !important; }}
.tnum {{ font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }}
.view {{ animation: dbFade .18s ease-out; }}
@keyframes dbFade {{ from {{ opacity: 0; transform: translateY(4px); }} to {{ opacity: 1; transform: none; }} }}
@media (prefers-reduced-motion: reduce) {{ .view {{ animation: none; }} }}
/* 手机窄屏：列表行改为两行布局（队名独占首行，联赛时间下沉），避免队名被截断 */
@media (max-width: 480px) {{
  section[data-route="list"] a {{ flex-wrap: wrap; row-gap: 2px; column-gap: .5rem; }}
  section[data-route="list"] a > span.min-w-0 {{ display: contents; }}
  section[data-route="list"] a > span.min-w-0 > *:first-child {{
    order: 2; flex: 1 1 0; min-width: 0; font-size: 12.5px;
    white-space: normal; overflow: visible; text-overflow: clip;
  }}
  section[data-route="list"] a > span.min-w-0 > *:last-child {{
    order: 6; flex: 1 1 100%; padding-left: 4rem; margin-top: 1px;
  }}
  section[data-route="list"] a > span:nth-child(1) {{ order: 1; }}
  section[data-route="list"] a > span:nth-child(4) {{
    order: 4; width: auto; min-width: 2.6rem; white-space: nowrap; font-size: 10px;
  }}
  section[data-route="list"] a > span:nth-child(5) {{ order: 5; width: auto; min-width: 2rem; white-space: nowrap; }}
}}
#backFab {{
  position: fixed; right: 16px; bottom: calc(16px + env(safe-area-inset-bottom));
  width: 46px; height: 46px; border-radius: 999px; display: none;
  align-items: center; justify-content: center; font-size: 20px; line-height: 1;
  background: #059669; color: #fff; text-decoration: none;
  box-shadow: 0 6px 18px rgba(5,150,105,.35); z-index: 50;
}}
#backFab.show {{ display: flex; }}
</style>
</head>
<body class="min-h-screen bg-slate-100 text-slate-800 antialiased">
<section class="view" data-route="list">
{index_html}
</section>
<section class="view" id="detailView" hidden></section>
{chr(10).join(templates)}
<a id="backFab" href="#/" aria-label="返回列表" title="返回列表">←</a>
<script>
/* 预测站入口：同源部署（GitHub Pages）优先直达今天的每日汇总，其余环境（本地文件 / 豆包镜像）走线上绝对地址 */
(function () {{
  var a = document.getElementById('predLink');
  if (!a) return;
  var ABS = 'https://m808824693.github.io/jc/prediction/';
  var sameOrigin = location.protocol === 'https:' && /(^|\.)github\.io$/.test(location.hostname);
  if (!sameOrigin) {{ a.href = ABS; return; }}
  var d = new Intl.DateTimeFormat('en-CA', {{ timeZone: 'Asia/Shanghai' }}).format(new Date());
  var u = './prediction/daily/' + d + '.html';
  a.href = u;
  fetch(u, {{ method: 'HEAD' }}).then(function (r) {{ if (!r.ok) a.href = './prediction/'; }})
    .catch(function () {{ a.href = './prediction/'; }});
}})();
</script>
<script>
/* PWA：仅在真正部署为站点（存在 manifest）时启用，单文件本地打开或镜像环境自动跳过 */
(function () {{
  if (location.protocol !== 'https:') return;
  var app = '';
  try {{ app = new URLSearchParams(location.search).get('app') || ''; }} catch (e) {{}}
  var MF = app === 'today' ? './manifest-today.webmanifest'
         : app === 'tomorrow' ? './manifest-tomorrow.webmanifest'
         : './manifest.webmanifest';
  var IC = app === 'today' ? './icon-today-180.png'
         : app === 'tomorrow' ? './icon-tomorrow-180.png'
         : './icon-180.png';
  fetch(MF, {{ method: 'HEAD' }}).then(function (r) {{
    if (!r.ok) return;
    var l = document.createElement('link');
    l.rel = 'manifest';
    l.href = MF;
    document.head.appendChild(l);
    var ic = document.createElement('link');
    ic.rel = 'apple-touch-icon';
    ic.href = IC;
    document.head.appendChild(ic);
    if ('serviceWorker' in navigator) {{
      navigator.serviceWorker.register('./sw.js').catch(function () {{}});
    }}
  }}).catch(function () {{}});
}})();
</script>
<script>
(function () {{
  var LIST = document.querySelector('section[data-route="list"]');
  var DETAIL = document.getElementById('detailView');
  var FAB = document.getElementById('backFab');
  var BASE = document.title;
  var COUNT = {gen};
  var TODAY = "{today_str}";
  var TOMORROW = "{tomorrow_str}";
  var HAS_TODAY = {has_today};
  var HAS_TOMORROW = {has_tomorrow};
  var QS = new URLSearchParams(location.search);
  var DQ = QS.get('d') || '';

  /* ---------- 日期胶囊 + 搜索 ---------- */
  var groups = [].slice.call(document.querySelectorAll('[data-group]'));
  var chips = document.getElementById('dateChips');
  var input = document.getElementById('q');
  var clearBtn = document.getElementById('clearQ');
  var empty = document.getElementById('empty');
  var note = document.getElementById('dateNote');
  var curDate = HAS_TODAY ? TODAY : 'all';
  if (DQ === 'today' && HAS_TODAY) curDate = TODAY;
  else if (DQ === 'tomorrow') curDate = TOMORROW;
  var state = [{{ key: 'all', label: '全部', n: COUNT }}];

  groups.forEach(function (g) {{
    state.push({{
      key: g.getAttribute('data-date'),
      label: g.getAttribute('data-tag') ||
        (g.getAttribute('data-date').slice(5) + ' ' + g.getAttribute('data-weekday')),
      n: g.querySelectorAll('a[data-q]').length
    }});
  }});

  /* 今天 / 明天 始终出现在胶囊里（即使当天还没开售，显示 0 场） */
  function ensureChip(key, label) {{
    if (!state.some(function (s) {{ return s.key === key; }})) {{
      state.push({{ key: key, label: label, n: 0 }});
    }}
  }}
  ensureChip(TODAY, '今天');
  ensureChip(TOMORROW, '明天');

  function paintChips() {{
    chips.innerHTML = '';
    state.forEach(function (s) {{
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = s.label + ' · ' + s.n;
      b.className = 'shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-bold transition ' +
        (curDate === s.key
          ? 'border-emerald-500 bg-emerald-500 text-white shadow-sm shadow-emerald-500/30'
          : 'border-slate-200 bg-white text-slate-500');
      b.setAttribute('data-active', curDate === s.key ? '1' : '0');
      b.onclick = function () {{ curDate = s.key; paintChips(); applyFilter(); }};
      chips.appendChild(b);
    }});
    var act = chips.querySelector('[data-active="1"]');
    if (act) chips.scrollLeft = Math.max(0, act.offsetLeft - 12);
  }}

  function applyFilter() {{
    var q = (input.value || '').trim().toLowerCase();
    var shown = 0;
    groups.forEach(function (g) {{
      var dateOk = curDate === 'all' || g.getAttribute('data-date') === curDate;
      var cnt = 0;
      [].slice.call(g.querySelectorAll('a[data-q]')).forEach(function (a) {{
        var ok = dateOk && (!q || (a.getAttribute('data-q') || '').toLowerCase().indexOf(q) >= 0);
        a.style.display = ok ? '' : 'none';
        if (ok) cnt++;
      }});
      var c = g.querySelector('[data-count]');
      if (c) c.textContent = cnt + ' 场';
      g.style.display = cnt ? '' : 'none';
      shown += cnt;
    }});
    var hasGroup = groups.some(function (g) {{
      return curDate === 'all' || g.getAttribute('data-date') === curDate;
    }});
    if (!hasGroup) {{
      empty.classList.add('hidden');
      note.textContent = '明天（' + TOMORROW + '）的场次还没开售，通常会在赛前一天陆续放出；可点上方「全部」或「今天」查看已有赛程。';
      note.classList.remove('hidden');
    }} else {{
      note.classList.add('hidden');
      empty.classList.toggle('hidden', shown > 0);
      empty.textContent = q ? '没有匹配「' + input.value.trim() + '」的比赛' : '没有比赛';
    }}
    clearBtn.classList.toggle('hidden', !q);
  }}

  input.addEventListener('input', applyFilter);
  clearBtn.addEventListener('click', function () {{ input.value = ''; applyFilter(); input.focus(); }});
  paintChips();
  applyFilter();

  /* ---------- hash 路由：列表 / 详情（template 惰性渲染） ---------- */
  function route() {{
    var h = location.hash.replace(/^#\\/?/, '');
    if (!h) return 'list';
    try {{ h = decodeURIComponent(h); }} catch (e) {{}}
    return h;
  }}

  function render() {{
    var r = route();
    var tpl = r === 'list' ? null : document.getElementById('tpl-' + r);
    if (!tpl) {{
      LIST.hidden = false;
      DETAIL.hidden = true;
      DETAIL.innerHTML = '';
      FAB.classList.remove('show');
      document.title = BASE;
      return;
    }}
    DETAIL.innerHTML = '';
    DETAIL.appendChild(tpl.content.cloneNode(true));
    DETAIL.hidden = false;
    LIST.hidden = true;
    FAB.classList.add('show');
    var t = tpl.getAttribute('data-title');
    document.title = t ? t + ' · 竞彩' : BASE;
    window.scrollTo(0, 0);
  }}

  window.addEventListener('hashchange', render);
  render();
}})();
</script>
</body>
</html>
"""

    tmp = os.path.join(OUT, "_single.raw.html")
    open(tmp, "w", encoding="utf-8").write(doc)

    css_path = os.path.join(OUT, "_single.css")
    subprocess.run(
        [
            TAILWIND_BIN,
            "--input", os.path.join(ROOT, "scripts", "_tw.input.css"),
            "--output", css_path,
            "--content", tmp,
            "--minify",
        ],
        check=True,
    )

    css = open(css_path, encoding="utf-8").read()
    final = doc.replace("/*!TW_CSS!*/", css)
    open(target, "w", encoding="utf-8").write(final)
    os.remove(tmp)
    os.remove(css_path)
    print(f"✅ {target}  ({len(final)/1024/1024:.2f} MB, {gen} 场 / {len(dates)} 天)")


if __name__ == "__main__":
    main()
