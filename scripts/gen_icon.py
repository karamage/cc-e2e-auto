#!/usr/bin/env python3
"""CC E2E Studio のアプリアイコンを作る。

モチーフはアプリ内のステップレールと同じ。1 本のレールの上半分が決定論（steel）、下半分が AI（ember）で、
その継ぎ目を記録（tide）のノードがつなぐ。「AI が解決した操作を記録し、決定論として再生する」の図。

実行: uv run --no-project --with pillow python scripts/gen_icon.py
"""
import os
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "crates", "e2e-studio", "assets")
SIZE, SS = 1024, 4
S = SIZE * SS

INK0 = (13, 18, 32)
INK1 = (22, 29, 48)
STEEL = (95, 179, 255)
EMBER = (255, 181, 71)
TIDE = (61, 214, 198)


def squircle_mask(size, inset):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    r = int((size - 2 * inset) * 0.225)
    d.rounded_rectangle([inset, inset, size - inset, size - inset], radius=r, fill=255)
    return m


def main():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    inset = int(S * 0.09)
    # 筐体: 上から下へわずかに明るくなる紺
    body = Image.new("RGBA", (S, S))
    bd = ImageDraw.Draw(body)
    for y in range(S):
        t = y / S
        c = tuple(int(INK1[i] * (1 - t) + INK0[i] * t) for i in range(3))
        bd.line([(0, y), (S, y)], fill=c + (255,))
    img.paste(body, (0, 0), squircle_mask(S, inset))
    d = ImageDraw.Draw(img)

    cx = S // 2
    top, bot = int(S * 0.24), int(S * 0.76)
    mid = (top + bot) // 2
    w = int(S * 0.055)
    # 薄い背景レール
    d.rounded_rectangle([cx - w // 2, top, cx + w // 2, bot], radius=w // 2, fill=(29, 58, 94, 255))
    # 決定論（上）と AI（下）
    d.rounded_rectangle([cx - w // 2, top, cx + w // 2, mid], radius=w // 2, fill=STEEL + (255,))
    d.rounded_rectangle([cx - w // 2, mid, cx + w // 2, bot], radius=w // 2, fill=EMBER + (255,))

    # ノードの光
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for (y, c) in [(top + int(S * 0.06), STEEL), (mid, TIDE), (bot - int(S * 0.06), EMBER)]:
        r = int(S * 0.11)
        gd.ellipse([cx - r, y - r, cx + r, y + r], fill=c + (90,))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.03))
    img = Image.alpha_composite(img, glow)
    d = ImageDraw.Draw(img)

    # ノード: 中抜きのリング
    for (y, c, r) in [(top + int(S * 0.06), STEEL, 0.072), (mid, TIDE, 0.085), (bot - int(S * 0.06), EMBER, 0.072)]:
        rr = int(S * r)
        d.ellipse([cx - rr, y - rr, cx + rr, y + rr], fill=INK0 + (255,), outline=c + (255,), width=int(S * 0.024))
    # 記録ノードの中心（再生 = 塗りつぶし）
    rr = int(S * 0.03)
    d.ellipse([cx - rr, mid - rr, cx + rr, mid + rr], fill=TIDE + (255,))

    out = img.resize((SIZE, SIZE), Image.LANCZOS)
    os.makedirs(OUT, exist_ok=True)
    png = os.path.join(OUT, "AppIcon.png")
    out.save(png)
    # .icns（macOS の iconutil があるときだけ）
    with tempfile.TemporaryDirectory() as tmp:
        iconset = os.path.join(tmp, "AppIcon.iconset")
        os.makedirs(iconset)
        for s in [16, 32, 128, 256, 512]:
            out.resize((s, s), Image.LANCZOS).save(os.path.join(iconset, f"icon_{s}x{s}.png"))
            out.resize((s * 2, s * 2), Image.LANCZOS).save(os.path.join(iconset, f"icon_{s}x{s}@2x.png"))
        try:
            subprocess.run(["iconutil", "-c", "icns", iconset, "-o", os.path.join(OUT, "AppIcon.icns")], check=True)
        except (FileNotFoundError, subprocess.CalledProcessError) as e:
            print(f"icns は作りませんでした: {e}")
    print(f"wrote {png}")


if __name__ == "__main__":
    main()
