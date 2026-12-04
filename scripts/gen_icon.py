#!/usr/bin/env python3
"""CC E2E Studio のアプリアイコンを作る。

デザインコンセプト:
45° の幾何学グリッド上で、左の Ember（AI の初回解決スパーク）が
右の Steel（決定論）× Tide（記録・キャッシュ再生）の折り畳み再生シェブロンへ収束するシンボル。
macOS アイコングリッド（824/1024 連続曲率スクワークル）と SDF 光学シェーディングで描画する。

実行: uv run --no-project --with pillow --with numpy python scripts/gen_icon.py
"""
import math
import os
import subprocess
import tempfile
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "crates", "e2e-studio", "assets")
SIZE = 1024


def clamp(a, lo=0.0, hi=1.0):
    return np.clip(a, lo, hi)


def smoothstep(e0, e1, x):
    t = clamp((x - e0) / (e1 - e0))
    return t * t * (3.0 - 2.0 * t)


def alpha_over(dst, src):
    sa = src[..., 3:4]
    da = dst[..., 3:4]
    out_a = sa + da * (1.0 - sa)
    out_rgb = (src[..., :3] * sa + dst[..., :3] * da * (1.0 - sa)) / np.maximum(out_a, 1e-6)
    return np.concatenate([out_rgb, out_a], axis=-1)


def sd_squircle(x, y, half, p=4.45):
    """Apple macOS アイコン準拠の連続曲率スクワークル SDF."""
    ax = np.abs(x) / half
    ay = np.abs(y) / half
    v = np.power(np.power(ax, p) + np.power(ay, p) + 1e-12, 1.0 / p)
    gx = np.power(ax + 1e-12, p - 1.0) * np.power(v, 1.0 - p)
    gy = np.power(ay + 1e-12, p - 1.0) * np.power(v, 1.0 - p)
    gnorm = np.sqrt(gx * gx + gy * gy + 1e-12)
    return (v - 1.0) * half / gnorm


def sd_polygon(x, y, pts):
    """任意多角形の厳密な符号付き距離場."""
    n = len(pts)
    px0, py0 = pts[0]
    d = (x - px0) ** 2 + (y - py0) ** 2
    s = np.ones_like(x)
    for i in range(n):
        j = (i - 1) % n
        vix, viy = pts[i]
        vjx, vjy = pts[j]
        ex, ey = vjx - vix, vjy - viy
        wx, wy = x - vix, y - viy
        t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey + 1e-12))
        bx, by = wx - ex * t, wy - ey * t
        d = np.minimum(d, bx * bx + by * by)

        c1 = y >= viy
        c2 = y < vjy
        c3 = ex * wy > ey * wx
        cond_all = c1 & c2 & c3
        cond_none = (~c1) & (~c2) & (~c3)
        s = np.where(cond_all | cond_none, -s, s)
    return s * np.sqrt(d)


def sd_rounded_polygon(x, y, pts, r):
    return sd_polygon(x, y, pts) - r


def sdf_gradient(sd, px):
    gy, gx = np.gradient(sd, px)
    mag = np.sqrt(gx * gx + gy * gy + 1e-12)
    return gx / mag, gy / mag


def compute_geometry():
    """45° 直角グリッド上の厳密なシンボル座標（-1..1 正規化空間）."""
    theta = math.radians(45.0)
    bw = 0.174
    t_len = 0.635
    gap = 0.106
    d_w = 0.140
    r = 0.040
    d_r = 0.038

    inner_bw = bw - 2 * r
    apex_x = 0.42
    s_miter = inner_bw / math.sin(2.0 * theta)

    q_top_r_in = (apex_x - s_miter * math.cos(theta), s_miter * math.sin(theta))
    q_bot_r_in = (apex_x - s_miter * math.cos(theta), -s_miter * math.sin(theta))

    p_top_l_out = (apex_x - t_len * math.cos(theta), -t_len * math.sin(theta))
    p_top_l_in = (p_top_l_out[0] - inner_bw * math.sin(theta), p_top_l_out[1] + inner_bw * math.cos(theta))

    p_bot_l_out = (apex_x - t_len * math.cos(theta), t_len * math.sin(theta))
    p_bot_l_in = (p_bot_l_out[0] - inner_bw * math.sin(theta), p_bot_l_out[1] - inner_bw * math.cos(theta))

    top_pts = [p_top_l_out, (apex_x, 0.0), q_top_r_in, p_top_l_in]
    bot_pts = [p_bot_l_in, q_bot_r_in, (apex_x, 0.0), p_bot_l_out]

    x_v_in = apex_x - inner_bw / math.sin(theta)
    d_right_x = x_v_in - (r + d_r + gap) / math.sin(theta)
    d_h = d_w * math.tan(theta)
    d_cx = d_right_x - d_w

    # 光学的重心のセンタリング
    x_min_vis = (d_cx - d_w) - d_r
    x_max_vis = apex_x + r
    shift_x = -(x_min_vis + x_max_vis) * 0.5 + 0.018

    def shift(pts):
        return [(px + shift_x, py) for (px, py) in pts]

    top_pts = shift(top_pts)
    bot_pts = shift(bot_pts)
    diam_pts = shift([
        (d_cx, -d_h),
        (d_cx + d_w, 0.0),
        (d_cx, d_h),
        (d_cx - d_w, 0.0),
    ])
    return top_pts, bot_pts, diam_pts, r, d_r, (d_cx + shift_x, 0.0), (apex_x + shift_x, 0.0)


def render_icon(n=SIZE):
    lin = np.linspace(-1.0, 1.0, n, dtype=np.float32)
    x, y = np.meshgrid(lin, lin)
    px = 2.0 / n
    half = 824.0 / 1024.0
    d = sd_squircle(x, y, half, p=4.45)

    top_pts, bot_pts, diam_pts, r, d_r, diam_c, apex_c = compute_geometry()
    canvas = np.zeros((n, n, 4), dtype=np.float32)

    # 1. 外側ドロップシャドウ（100px のマージン内に自然に収める）
    d_sh1 = sd_squircle(x, y - 0.026, half * 0.992, p=4.45)
    sh1 = np.exp(-np.maximum(d_sh1, 0.0) ** 2 / (2.0 * 0.042 ** 2)) * 0.38
    d_sh2 = sd_squircle(x, y - 0.010, half * 0.998, p=4.45)
    sh2 = np.exp(-np.maximum(d_sh2, 0.0) ** 2 / (2.0 * 0.014 ** 2)) * 0.24
    edge_fade = smoothstep(0.99, 0.91, np.maximum(np.abs(x), np.abs(y)))
    shadow_a = clamp(sh1 + sh2) * smoothstep(-px * 2, px * 2, d) * edge_fade
    sh_layer = np.zeros((n, n, 4), dtype=np.float32)
    sh_layer[..., 0:3] = np.array([0.008, 0.014, 0.032], dtype=np.float32)
    sh_layer[..., 3] = shadow_a
    canvas = alpha_over(canvas, sh_layer)

    body_mask = 1.0 - smoothstep(-px * 0.85, px * 0.85, d)

    # 2. 深いオブシディアン・ネイビー筐体（UI の ink-0..ink-2 に調和）
    t_y = clamp((y + half) / (2.0 * half))
    c_top = np.array([22, 33, 58], dtype=np.float32) / 255.0
    c_mid = np.array([12, 19, 36], dtype=np.float32) / 255.0
    c_bot = np.array([7, 11, 22], dtype=np.float32) / 255.0
    w1 = smoothstep(0.0, 0.52, t_y)
    w2 = smoothstep(0.45, 1.0, t_y)
    rgb = c_top * (1 - w1)[..., None] + c_mid * (w1 * (1 - w2))[..., None] + c_bot * w2[..., None]

    # 上端の柔らかな環境光
    r_top = np.sqrt((x * 0.88) ** 2 + ((y + half * 0.86) * 1.3) ** 2)
    rgb = rgb + (np.exp(-r_top * r_top / 0.50) * 0.055)[..., None] * np.array([0.45, 0.72, 1.0], dtype=np.float32)

    # 精密ドットグリッド
    rc = np.sqrt(x * x + y * y)
    step = 0.112
    gx = np.abs(((x + step * 0.5) % step) - step * 0.5)
    gy = np.abs(((y + step * 0.5) % step) - step * 0.5)
    gd = np.sqrt(gx * gx + gy * gy)
    dot = (1.0 - smoothstep(0.0038, 0.0068, gd)) * np.exp(-(rc * rc) / 0.42) * 0.052
    rgb = rgb + dot[..., None] * np.array([0.55, 0.78, 1.0], dtype=np.float32)

    # シンボル由来の控えめなカラーバウンス
    for (cx, cy, rad, col, strength) in [
        (0.14, -0.20, 0.42, (0.28, 0.65, 1.0), 0.14),
        (0.14,  0.20, 0.42, (0.12, 0.82, 0.74), 0.12),
        (diam_c[0], 0.0, 0.32, (1.0, 0.64, 0.18), 0.15),
    ]:
        dist2 = (x - cx) ** 2 + (y - cy) ** 2
        rgb = rgb + (np.exp(-dist2 / (2.0 * rad * rad)) * strength)[..., None] * np.array(col, dtype=np.float32)

    # インナーリムベベル
    rim_in = np.exp(-((d + px * 1.9) / (px * 1.3)) ** 2)
    top_w = clamp((-y / half) * 0.75 + 0.36)
    rgb = rgb + (rim_in * (0.055 + 0.19 * top_w))[..., None] * np.array([0.70, 0.86, 1.0], dtype=np.float32)
    bot_edge = np.exp(-((d + px * 1.2) / (px * 1.0)) ** 2) * clamp((y / half) * 0.8 + 0.1) * 0.28
    rgb = rgb * (1.0 - bot_edge[..., None])

    body = np.concatenate([clamp(rgb), body_mask[..., None]], axis=-1)
    canvas = alpha_over(canvas, body)

    def plate(sd_p, sd_sh, rgb_f, edge_hi=0.40, sh_blur=0.040, sh_alpha=0.52):
        sh_a = np.where(
            sd_sh < 0,
            sh_alpha,
            np.exp(-np.maximum(sd_sh, 0.0) ** 2 / (2.0 * sh_blur ** 2)) * sh_alpha,
        ) * body_mask
        sh = np.zeros((n, n, 4), dtype=np.float32)
        sh[..., 0:3] = np.array([0.008, 0.014, 0.036], dtype=np.float32)
        sh[..., 3] = sh_a

        mask = 1.0 - smoothstep(-px * 0.82, px * 0.82, sd_p)
        ggx, ggy = sdf_gradient(sd_p, px)
        bevel = smoothstep(-0.019, 0.0, sd_p)
        sheen = clamp((-x * 0.22 - y * 0.68) * 0.32 + 0.5)
        out = rgb_f * (0.93 + 0.20 * sheen)[..., None]
        dir_hi = clamp(-ggx * 0.25 - ggy * 0.93)
        out = out + (bevel * np.power(dir_hi, 1.35) * edge_hi)[..., None] * np.array([0.96, 0.99, 1.0], dtype=np.float32)
        razor = np.exp(-((sd_p + px * 1.35) / (px * 0.95)) ** 2) * clamp(-ggy * 0.85 - ggx * 0.25 + 0.15) * 0.28
        out = out + razor[..., None]
        dir_lo = clamp(ggy * 0.90 + ggx * 0.20)
        out = out * (1.0 - (bevel * dir_lo * 0.20)[..., None])
        return sh, np.concatenate([clamp(out), mask[..., None]], axis=-1)

    sd_bot = sd_rounded_polygon(x, y, bot_pts, r)
    sd_bot_sh = sd_rounded_polygon(x - 0.004, y - 0.038, bot_pts, r)
    sd_top = sd_rounded_polygon(x, y, top_pts, r)
    sd_top_sh = sd_rounded_polygon(x - 0.004, y - 0.032, top_pts, r)

    # 3. 下翼（記録・キャッシュ再生: Tide）
    tb = clamp((x - bot_pts[3][0]) / (apex_c[0] - bot_pts[3][0]))
    rgb_b = (
        (np.array([20, 174, 168], dtype=np.float32) / 255.0) * (1 - tb)[..., None]
        + (np.array([78, 234, 216], dtype=np.float32) / 255.0) * tb[..., None]
    )
    sh_b, lay_b = plate(sd_bot, sd_bot_sh, rgb_b, edge_hi=0.35, sh_blur=0.044, sh_alpha=0.52)
    canvas = alpha_over(canvas, sh_b)
    canvas = alpha_over(canvas, lay_b)

    # 折り目シャドウ（上翼が下翼に落とすシャープな影）
    bot_mask = 1.0 - smoothstep(-px * 0.82, px * 0.82, sd_bot)
    sd_crease = sd_rounded_polygon(x - 0.004, y - 0.020, top_pts, r)
    crease_a = np.where(
        sd_crease < 0,
        0.48,
        np.exp(-np.maximum(sd_crease, 0.0) ** 2 / (2.0 * 0.022 ** 2)) * 0.48,
    ) * bot_mask
    crease_sh = np.zeros((n, n, 4), dtype=np.float32)
    crease_sh[..., 0:3] = np.array([0.01, 0.03, 0.06], dtype=np.float32)
    crease_sh[..., 3] = crease_a

    # 4. 上翼（決定論: Steel）
    tt = clamp((x - top_pts[0][0]) / (apex_c[0] - top_pts[0][0]))
    rgb_t = (
        (np.array([150, 218, 255], dtype=np.float32) / 255.0) * (1 - tt)[..., None]
        + (np.array([54, 150, 252], dtype=np.float32) / 255.0) * tt[..., None]
    )
    sh_t, lay_t = plate(sd_top, sd_top_sh, rgb_t, edge_hi=0.42, sh_blur=0.036, sh_alpha=0.54)
    canvas = alpha_over(canvas, sh_t)
    canvas = alpha_over(canvas, crease_sh)
    canvas = alpha_over(canvas, lay_t)

    # 5. 左の Ember ダイアモンド（AI の初回解決スパーク）
    sd_d = sd_rounded_polygon(x, y, diam_pts, d_r)
    sd_d_sh = sd_rounded_polygon(x - 0.004, y - 0.034, diam_pts, d_r)
    td = clamp((y - diam_pts[0][1]) / (diam_pts[2][1] - diam_pts[0][1]))
    rgb_d = (
        (np.array([255, 220, 122], dtype=np.float32) / 255.0) * (1 - td)[..., None]
        + (np.array([245, 138, 32], dtype=np.float32) / 255.0) * td[..., None]
    )
    sh_d, lay_d = plate(sd_d, sd_d_sh, rgb_d, edge_hi=0.44, sh_blur=0.038, sh_alpha=0.52)
    canvas = alpha_over(canvas, sh_d)
    canvas = alpha_over(canvas, lay_d)

    return Image.fromarray((clamp(canvas) * 255).astype(np.uint8), "RGBA")


def main():
    out = render_icon(SIZE)
    os.makedirs(OUT, exist_ok=True)
    png = os.path.join(OUT, "AppIcon.png")
    out.save(png)
    # .icns（macOS の iconutil を優先し、失敗時は Pillow の ICNS 出力にフォールバック）
    icns = os.path.join(OUT, "AppIcon.icns")
    icns_written = False
    with tempfile.TemporaryDirectory() as tmp:
        iconset = os.path.join(tmp, "AppIcon.iconset")
        os.makedirs(iconset)
        for s in [16, 32, 128, 256, 512]:
            out.resize((s, s), Image.LANCZOS).save(os.path.join(iconset, f"icon_{s}x{s}.png"))
            out.resize((s * 2, s * 2), Image.LANCZOS).save(os.path.join(iconset, f"icon_{s}x{s}@2x.png"))
        try:
            subprocess.run(
                ["iconutil", "-c", "icns", iconset, "-o", icns],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            icns_written = True
        except (FileNotFoundError, subprocess.CalledProcessError):
            pass
    if not icns_written:
        out.save(icns, format="ICNS")
    print(f"wrote {png} and {icns}")


if __name__ == "__main__":
    main()
