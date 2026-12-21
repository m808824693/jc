#!/usr/bin/env python3
"""生成 PWA 附属资源：图标 + manifest（通用 / 今天 / 明天）+ service worker + 快捷入口页。

输出目录：site/（由 update-and-publish.sh 一并推到 gh-pages）
用法：python3 scripts/make-pwa-assets.py
"""
import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
S = 512

THEMES = {
    "today": {"a": (16, 185, 129), "b": (4, 120, 87), "color": "#059669", "label": "今天"},
    "tomorrow": {"a": (56, 189, 248), "b": (3, 105, 161), "color": "#0284c7", "label": "明天"},
}


def gradient(size, a, b):
    img = Image.new("RGB", (size, size), a)
    d = ImageDraw.Draw(img)
    for i in range(size):
        t = i / (size - 1)
        c = tuple(int(a[k] + (b[k] - a[k]) * t) for k in range(3))
        d.line([(0, i), (size, i)], fill=c)
    return img


def pentagon_pts(cx, cy, r, rot_deg=-90):
    return [
        (cx + r * math.cos(math.radians(rot_deg + i * 72)),
         cy + r * math.sin(math.radians(rot_deg + i * 72)))
        for i in range(5)
    ]


def ball(size, ball_ratio, colors, scale=1.0):
    """渐变底 + 白色足球（中心黑五边形 + 五条缝线）。"""
    a, b = colors
    img = gradient(size, a, b).convert("RGBA")
    d = ImageDraw.Draw(img)
    cx = cy = size / 2
    R = size * ball_ratio * scale
    ink = (15, 23, 42)

    d.ellipse([cx - R, cy - R, cx + R, cy + R], fill=(255, 255, 255, 255))

    pr = R * 0.34
    d.polygon(pentagon_pts(cx, cy, pr), fill=ink)

    lw = max(2, int(size * 0.016))
    for i in range(5):
        ang = math.radians(-90 + i * 72)
        d.line(
            [(cx + pr * math.cos(ang), cy + pr * math.sin(ang)),
             (cx + R * 0.99 * math.cos(ang), cy + R * 0.99 * math.sin(ang))],
            fill=ink, width=lw,
        )

    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    for i in range(5):
        ang = math.radians(-90 + 36 + i * 72)
        px, py = cx + R * 0.72 * math.cos(ang), cy + R * 0.72 * math.sin(ang)
        ld.polygon(pentagon_pts(px, py, R * 0.26, rot_deg=-90 + 36 + i * 72), fill=ink)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([cx - R, cy - R, cx + R, cy + R], fill=255)
    layer.putalpha(Image.composite(layer.getchannel("A"), Image.new("L", (size, size), 0), mask))
    img.alpha_composite(layer)
    return img.convert("RGB")


def manifest_json(name, short, desc, start_url, color, icons):
    items = ",\n".join(
        '    { "src": "./%s", "sizes": "%s", "type": "image/png", "purpose": "%s" }' % (src, sizes, purpose)
        for src, sizes, purpose in icons
    )
    return f"""{{
  "name": "{name}",
  "short_name": "{short}",
  "description": "{desc}",
  "lang": "zh-CN",
  "start_url": "{start_url}",
  "scope": "./",
  "display": "standalone",
  "orientation": "portrait",
  "background_color": "#f1f5f9",
  "theme_color": "{color}",
  "icons": [
{items}
  ]
}}
"""


ENTRY = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>竞彩赛程 · {label}</title>
<meta name="theme-color" content="{color}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="竞彩·{label}">
<link rel="manifest" href="./manifest-{key}.webmanifest">
<link rel="apple-touch-icon" href="./icon-{key}-180.png">
<style>
html,body{{height:100%;margin:0}}
body{{display:flex;align-items:center;justify-content:center;background:#f1f5f9;
color:#64748b;font:14px/1.7 -apple-system,"PingFang SC","Noto Sans CJK SC",sans-serif}}
.st{{text-align:center}}
.ic{{width:64px;height:64px;border-radius:18px;margin:0 auto 14px;
background:{color};
display:grid;place-items:center;color:#fff;font-size:26px;
box-shadow:0 8px 22px {color}59}}
</style>
</head>
<body>
<div class="st"><div class="ic">⚽</div><div>正在打开{label}赛程…</div></div>
<script>location.replace("./index.html?d={key}&app={key}");</script>
</body>
</html>
"""

SW = """/* 竞彩赛程 PWA service worker：network-first，断网回退缓存 */
const CACHE = 'jingcai-v2';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('./')))
  );
});
"""


def main():
    os.makedirs(SITE, exist_ok=True)
    files = []

    # 通用图标（绿色，沿用原样式）
    base = ball(S, 0.335, (THEMES["today"]["a"], THEMES["today"]["b"]))
    base.save(os.path.join(SITE, "icon-512.png"), optimize=True)
    base.resize((192, 192), Image.LANCZOS).save(os.path.join(SITE, "icon-192.png"), optimize=True)
    base.resize((180, 180), Image.LANCZOS).save(os.path.join(SITE, "icon-180.png"), optimize=True)
    ball(S, 0.335, (THEMES["today"]["a"], THEMES["today"]["b"]), scale=0.78).save(
        os.path.join(SITE, "icon-maskable-512.png"), optimize=True)

    # 今天 / 明天 各自图标
    for key, th in THEMES.items():
        img = ball(S, 0.335, (th["a"], th["b"]))
        img.save(os.path.join(SITE, f"icon-{key}-512.png"), optimize=True)
        img.resize((192, 192), Image.LANCZOS).save(os.path.join(SITE, f"icon-{key}-192.png"), optimize=True)
        img.resize((180, 180), Image.LANCZOS).save(os.path.join(SITE, f"icon-{key}-180.png"), optimize=True)

    # manifest：通用
    open(os.path.join(SITE, "manifest.webmanifest"), "w", encoding="utf-8").write(manifest_json(
        "竞彩赛程", "竞彩", "每日竞彩赛程：赔率、Dixon-Coles 模型与球队画像", "./",
        "#059669",
        [("icon-192.png", "192x192", "any"), ("icon-512.png", "512x512", "any"),
         ("icon-maskable-512.png", "512x512", "maskable")],
    ))

    # manifest：今天 / 明天
    for key, th in THEMES.items():
        open(os.path.join(SITE, f"manifest-{key}.webmanifest"), "w", encoding="utf-8").write(manifest_json(
            f"竞彩赛程 · {th['label']}", th["label"],
            f"竞彩赛程（默认打开{th['label']}）",
            f"./index.html?d={key}&app={key}", th["color"],
            [(f"icon-{key}-192.png", "192x192", "any"), (f"icon-{key}-512.png", "512x512", "any")],
        ))
        open(os.path.join(SITE, f"{key}.html"), "w", encoding="utf-8").write(ENTRY.format(key=key, **th))

    open(os.path.join(SITE, "sw.js"), "w", encoding="utf-8").write(SW)

    for f in sorted(os.listdir(SITE)):
        p = os.path.join(SITE, f)
        print(f"{f:30s} {os.path.getsize(p)/1024:6.1f} KB")
        files.append(f)
    print(f"\n共 {len(files)} 个文件")


if __name__ == "__main__":
    main()
