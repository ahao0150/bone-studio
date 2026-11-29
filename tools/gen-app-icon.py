#!/usr/bin/env python3
"""BoneStudio 应用图标生成器（2D 手绘游戏风 / 暖橙纸面）。

输出：
  tools/desktop/icon.png   256x256  开发窗口 / 打包 resources
  tools/desktop/icon.ico   16..256  安装包与 exe 图标
  public/favicon.png       64x64    网页 favicon

画法：2048 画布手绘（墨线 + 抖动轮廓 + 纸点阵 + 硬色块）后 LANCZOS 缩放，
保证小尺寸图标边缘干净。随机种子固定，可重复生成。
"""
from __future__ import annotations

import math
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BASE = 1024          # 设计基准坐标
SS = 2               # 超采样倍数
S = BASE * SS

INK = (59, 35, 18, 255)
INK_SOFT = (59, 35, 18, 64)
PAPER = (255, 248, 234, 255)
ORANGE_L = (255, 198, 120)
ORANGE_D = (230, 88, 20)
ACCENT = (239, 108, 31, 255)
YELLOW = (255, 216, 94, 255)
LEAF = (107, 156, 60, 255)


def k(v: float) -> int:
    return int(round(v * SS))


def rounded_rect_poly(box, radius, amp=2.4, steps=20, seed=7):
    """带轻微抖动的圆角矩形轮廓，模拟手绘墨线。"""
    rnd = random.Random(seed)
    x0, y0, x1, y1 = box
    corners = [
        ((x1 - radius, y0 + radius), -90, 0),
        ((x1 - radius, y1 - radius), 0, 90),
        ((x0 + radius, y1 - radius), 90, 180),
        ((x0 + radius, y0 + radius), 180, 270),
    ]
    pts = []
    for (cx, cy), a0, a1 in corners:
        for i in range(steps):
            t = math.radians(a0 + (a1 - a0) * i / steps)
            r = radius + rnd.uniform(-amp, amp)
            pts.append((cx + r * math.cos(t), cy + r * math.sin(t)))
    return [(x * SS, y * SS) for x, y in pts]


def squiggle_circle(cx, cy, r, amp=2.2, n=96, seed=3):
    rnd = random.Random(seed)
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        rr = r + rnd.uniform(-amp, amp)
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    return [(x * SS, y * SS) for x, y in pts]


def star_poly(cx, cy, outer, inner, rot_deg=-12.0, amp=1.6, seed=11):
    rnd = random.Random(seed)
    pts = []
    for i in range(8):
        a = math.radians(rot_deg + i * 45)
        r = (outer if i % 2 == 0 else inner) + rnd.uniform(-amp, amp)
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return [(x * SS, y * SS) for x, y in pts]


def gradient_background() -> Image.Image:
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)
    t = np.clip(yy / (S - 1), 0, 1) ** 1.08
    arr = np.empty((S, S, 3), dtype=np.float32)
    for c in range(3):
        arr[..., c] = ORANGE_L[c] + (ORANGE_D[c] - ORANGE_L[c]) * t
    # 左上暖光
    d = np.sqrt(((xx - S * 0.24) / (S * 0.80)) ** 2 + ((yy - S * 0.16) / (S * 0.80)) ** 2)
    glow = (np.clip(1 - d, 0, 1) ** 1.7 * 0.42)[..., None]
    arr = arr * (1 - glow) + np.array([255, 247, 224], dtype=np.float32) * glow
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), 'RGB').convert('RGBA')


def draw_bone(draw: ImageDraw.ImageDraw) -> None:
    a = (356, 332)
    b = (666, 700)
    # 连杆：先墨线后奶油色
    draw.line([(k(a[0]), k(a[1])), (k(b[0]), k(b[1]))], fill=INK, width=k(88 + 34 * 2), joint='curve')
    draw.line([(k(a[0]), k(a[1])), (k(b[0]), k(b[1]))], fill=PAPER, width=k(88), joint='curve')
    for idx, (cx, cy) in enumerate((a, b)):
        draw.polygon(squiggle_circle(cx, cy, 104 + 17, amp=2.0, seed=20 + idx), fill=INK)
        draw.polygon(squiggle_circle(cx, cy, 104, amp=2.0, seed=30 + idx), fill=PAPER)
        draw.polygon(squiggle_circle(cx, cy, 40 + 9, amp=1.4, seed=40 + idx), fill=INK)
        draw.polygon(squiggle_circle(cx, cy, 40, amp=1.4, seed=50 + idx), fill=ACCENT)
        draw.polygon(squiggle_circle(cx, cy, 13, amp=1.0, seed=60 + idx), fill=PAPER)


def build() -> Image.Image:
    img = gradient_background()
    draw = ImageDraw.Draw(img)

    # 纸点阵（稀疏，只在背景内）
    rnd = random.Random(99)
    for _ in range(260):
        x = rnd.uniform(100, 924)
        y = rnd.uniform(92, 912)
        r = rnd.uniform(1.4, 3.2)
        draw.ellipse([k(x - r), k(y - r), k(x + r), k(y + r)], fill=(122, 63, 18, 26))

    silhouette = rounded_rect_poly((82, 74, 942, 930), 206)
    # 只保留背景方内部
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).polygon(silhouette, fill=255)
    img.putalpha(mask)

    # 墨线轮廓
    draw = ImageDraw.Draw(img)
    draw.line(silhouette + [silhouette[0]], fill=INK, width=k(34), joint='curve')

    # 内层复线（对应 CSS 的 outline-offset 复线）
    cx = sum(p[0] for p in silhouette) / len(silhouette)
    cy = sum(p[1] for p in silhouette) / len(silhouette)
    inner = [(cx + (x - cx) * 0.90, cy + (y - cy) * 0.90) for x, y in silhouette]
    draw.line(inner + [inner[0]], fill=INK_SOFT, width=k(9), joint='curve')

    draw_bone(draw)

    # 右上星光 + 左下草绿点缀
    draw.polygon(star_poly(772, 244, 104, 36), fill=YELLOW, outline=INK, width=k(18))
    draw.polygon(squiggle_circle(243, 790, 44 + 11, amp=1.6, seed=70), fill=INK)
    draw.polygon(squiggle_circle(243, 790, 44, amp=1.6, seed=71), fill=LEAF)

    return img


def main() -> None:
    art = build()
    icon256 = art.resize((256, 256), Image.LANCZOS)
    favicon = art.resize((64, 64), Image.LANCZOS)

    out_png = ROOT / 'tools' / 'desktop' / 'icon.png'
    out_ico = ROOT / 'tools' / 'desktop' / 'icon.ico'
    out_fav = ROOT / 'public' / 'favicon.png'

    icon256.save(out_png)
    favicon.save(out_fav)
    icon256.save(
        out_ico,
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    for path in (out_png, out_ico, out_fav):
        print(f'{path.relative_to(ROOT)}  {path.stat().st_size} bytes')


if __name__ == '__main__':
    main()
