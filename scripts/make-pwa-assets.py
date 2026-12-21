#!/usr/bin/env python3
"""生成 PWA 附属资源：图标 + manifest + service worker。

输出目录：site/（由 update-and-publish.sh 一并推到 gh-pages）
用法：python3 scripts/make-pwa-assets.py
"""
import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
S = 512

BG_A = (16, 185, 129)   # emerald-500
BG_B = (4, 120, 87)     # emerald-700
INK = (15, 23, 42)      # 缝线 / 五边形


def gradient(size: int):
    img = Image.new("RGB", (size, size), BG_A)
    d = ImageDraw.Draw(img)
    for i in range(size):
        t = i / (size - 1)
        c = tuple(int(BG_A[k] + (BG_B[k] - BG_A[k]) * t) for k in range(3))
        d.line([(0, i), (size, i)], fill=c)
    return img


def pentagon_pts(cx, cy, r, rot_deg=-90):
    return [
        (cx + r * math.cos(math.radians(rot_deg + i * 72)),
         cy + r * math.sin(math.radians(rot_deg + i * 72)))
        for i in range(5)
    ]


def ball(size: int, ball_ratio: float, scale: float = 1.0):
    """满版渐变底 + 白色足球（中心黑五边形 + 五条缝线）。scale 控制球体占比，用于 maskable 内缩。"""
    img = gradient(size).convert("RGBA")
    d = ImageDraw.Draw(img)
    cx = cy = size / 2
    R = size * ball_ratio * scale

    # 球体：白色 + 细描边阴影
    d.ellipse([cx - R, cy - R, cx + R, cy + R], fill=(255, 255, 255, 255))
    d.ellipse([cx - R, cy - R, cx + R, cy + R], outline=(255, 255, 255, 255), width=int(size * 0.012))

    # 中心黑色五边形
    pr = R * 0.34
    d.polygon(pentagon_pts(cx, cy, pr), fill=INK)

    # 五条缝线：从五边形顶点向外辐射到球边
    lw = max(2, int(size * 0.016))
    for i in range(5):
        ang = math.radians(-90 + i * 72)
        x1 = cx + pr * math.cos(ang)
        y1 = cy + pr * math.sin(ang)
        x2 = cx + R * 0.99 * math.cos(ang)
        y2 = cy + R * 0.99 * math.sin(ang)
        d.line([(x1, y1), (x2, y2)], fill=INK, width=lw)

    # 球内再补 5 个外围五边形（裁到球体范围内）
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    for i in range(5):
        ang = math.radians(-90 + 36 + i * 72)
        px = cx + R * 0.72 * math.cos(ang)
        py = cy + R * 0.72 * math.sin(ang)
        ld.polygon(pentagon_pts(px, py, R * 0.26, rot_deg=-90 + 36 + i * 72), fill=INK)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([cx - R, cy - R, cx + R, cy + R], fill=255)
    layer.putalpha(Image.composite(layer.getchannel("A"), Image.new("L", (size, size), 0), mask))
    img.alpha_composite(layer)
    return img.convert("RGB")


MANIFEST = """{
  "name": "竞彩赛程",
  "short_name": "竞彩赛程",
  "description": "每日竞彩赛程：赔率、Dixon-Coles 模型与球队画像",
  "lang": "zh-CN",
  "start_url": "./",
  "scope": "./",
  "display": "standalone",
  "orientation": "portrait",
  "background_color": "#f1f5f9",
  "theme_color": "#059669",
  "icons": [
    { "src": "./icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "./icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "./icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
"""

SW = """/* 竞彩赛程 PWA service worker：network-first，断网回退缓存 */
const CACHE = 'jingcai-v1';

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

    main_icon = ball(S, 0.335)
    main_icon.save(os.path.join(SITE, "icon-512.png"), optimize=True)
    main_icon.resize((192, 192), Image.LANCZOS).save(os.path.join(SITE, "icon-192.png"), optimize=True)
    main_icon.resize((180, 180), Image.LANCZOS).save(os.path.join(SITE, "icon-180.png"), optimize=True)

    ball(S, 0.335, scale=0.78).save(os.path.join(SITE, "icon-maskable-512.png"), optimize=True)

    open(os.path.join(SITE, "manifest.webmanifest"), "w", encoding="utf-8").write(MANIFEST)
    open(os.path.join(SITE, "sw.js"), "w", encoding="utf-8").write(SW)

    for f in sorted(os.listdir(SITE)):
        p = os.path.join(SITE, f)
        print(f"{f:26s} {os.path.getsize(p)/1024:6.1f} KB")


if __name__ == "__main__":
    main()
