#!/usr/bin/env python3
"""Generate 120 synthetic-but-realistic photographed document pages.

Each page: a clean document (typed text / table / receipt / ID card / book
spread / whiteboard) is perspective-warped onto a background (desk/fabric/
clutter tones), then lighting (shadow gradient, glare, low light), blur and
noise are applied. Ground-truth corners + a clean luminance reference are
saved for scripts/eval_corpus.mts to score the TS scan kernels against.

Outputs (test-corpus/):
  <id>.png          photographed page (visual evidence)
  <id>.rgba         raw RGBA bytes of the photo (for the Node harness)
  <id>.refbin       clean page luminance, width=400 (reference for PSNR/IoU)
  manifest.json     [{id, category, lighting, blur, width, height,
                      corners:[[x,y]x4] normalized TL,TR,BR,BL, refW, refH}]
"""
import json
import math
import random
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "test-corpus"
OUT.mkdir(exist_ok=True)

FONT_PATH = r"C:\Windows\Fonts\arial.ttf"
FONT_BOLD = r"C:\Windows\Fonts\arialbd.ttf"
rng = random.Random(20261212)
np_rng = np.random.default_rng(20261212)

WORDS = (
    "laporan tahunan anggaran operasional surat keterangan resmi "
    "pembelian penjualan persediaan kegiatan rapat evaluasi semester "
    "pendapatan pengeluaran saldo kas bank jumlah total keterangan "
    "annual report budget operations official letter inventory sales "
    "meeting evaluation income expense balance amount description notes"
).split()


def font(size, bold=False):
    try:
        return ImageFont.truetype(FONT_BOLD if bold else FONT_PATH, size)
    except Exception:
        return ImageFont.load_default()


def wrap(draw, text, fnt, max_w):
    lines, cur = [], ""
    for w in text.split():
        trial = (cur + " " + w).strip()
        if draw.textlength(trial, font=fnt) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def text_lines(draw, x, y, max_w, n, fnt, fill=(30, 32, 38), gap=1.55):
    for _ in range(n):
        sentence = " ".join(rng.choice(WORDS) for _ in range(rng.randint(7, 11)))
        for ln in wrap(draw, sentence, fnt, max_w):
            draw.text((x, y), ln, font=fnt, fill=fill)
            y += int(fnt.size * gap)
    return y


# ---------------------------------------------------------------- clean pages
def page_doc(w=760, h=1075, title="SURAT KETERANGAN RESMI", table=False, photo=False):
    img = Image.new("RGB", (w, h), (252, 252, 250))
    d = ImageDraw.Draw(img)
    d.rectangle([14, 14, w - 14, h - 14], outline=(150, 150, 150), width=3)
    y = 56
    d.text((48, y), title, font=font(30, True), fill=(15, 15, 20))
    y += 52
    d.rectangle([48, y, w - 48, y + 3], fill=(60, 60, 60))
    y += 30
    y = text_lines(d, 48, y, w - 96, 5, font(21))
    if table:
        y += 16
        x0, x1 = 48, w - 48
        rows = 6
        rh = 40
        for r in range(rows + 1):
            d.line([(x0, y + r * rh), (x1, y + r * rh)], fill=(90, 90, 90), width=2)
        for c in range(5):
            cx = x0 + c * (x1 - x0) // 4
            d.line([(cx, y), (cx, y + rows * rh)], fill=(90, 90, 90), width=2)
        for r in range(rows):
            for c in range(4):
                d.text((x0 + 10 + c * (x1 - x0) // 4, y + r * rh + 10),
                       rng.choice(WORDS).title(), font=font(18), fill=(35, 35, 40))
        y += rows * rh + 28
    if photo:
        d.rectangle([48, y, w - 48, y + 210], fill=(168, 178, 190), outline=(80, 80, 80), width=2)
        d.ellipse([w // 2 - 46, y + 28, w // 2 + 46, y + 120], fill=(120, 130, 145))
        d.rectangle([w // 2 - 84, y + 126, w // 2 + 84, y + 210], fill=(120, 130, 145))
        y += 236
    y = text_lines(d, 48, y, w - 96, 4, font(21))
    d.text((48, h - 84), "Jakarta, 12 Desember 2026", font=font(20), fill=(40, 40, 45))
    d.text((48, h - 52), "admin@kampus.ac.id · Rp 245.000", font=font(19), fill=(40, 40, 45))
    # light stamp
    d.ellipse([w - 230, h - 250, w - 90, h - 110], outline=(190, 40, 40), width=5)
    d.text((w - 196, h - 196), "CAP\nRESMI", font=font(22, True), fill=(190, 40, 40))
    return img


def page_receipt(w=380, h=760):
    img = Image.new("RGB", (w, h), (253, 253, 248))
    d = ImageDraw.Draw(img)
    d.text((36, 34), "TOKO BERKAH", font=font(26, True), fill=(20, 20, 20))
    d.text((36, 72), "Jl. Merdeka No. 12", font=font(17), fill=(60, 60, 60))
    y = 118
    d.rectangle([36, y, w - 36, y + 2], fill=(70, 70, 70))
    y += 22
    for i in range(9):
        item = " ".join(rng.choice(WORDS) for _ in range(2)).title()
        price = f"{rng.randint(15, 480)}.000"
        d.text((36, y), item[:22], font=font(18), fill=(30, 30, 35))
        d.text((w - 36 - d.textlength(price, font=font(18)), y), price, font=font(18), fill=(30, 30, 35))
        y += 34
    d.rectangle([36, y, w - 36, y + 2], fill=(70, 70, 70))
    y += 18
    d.text((36, y), "TOTAL", font=font(24, True), fill=(15, 15, 15))
    tot = "Rp 1.245.000"
    d.text((w - 36 - d.textlength(tot, font=font(24, True)), y), tot, font=font(24, True), fill=(15, 15, 15))
    d.text((36, h - 56), "Terima kasih", font=font(18), fill=(60, 60, 60))
    return img


def page_idcard(w=760, h=479):
    img = Image.new("RGB", (w, h), (238, 246, 255))
    d = ImageDraw.Draw(img)
    d.rectangle([10, 10, w - 10, h - 10], outline=(30, 60, 110), width=4)
    d.text((36, 26), "KARTU TANDA PENDUDUK", font=font(28, True), fill=(15, 25, 60))
    d.text((36, 64), "REPUBLIK INDONESIA", font=font(19, True), fill=(40, 60, 100))
    labels = ["NIK", "Nama", "Tempat/Tgl Lahir", "Gol. Darah", "Alamat", "Pekerjaan", "Kewarganegaraan"]
    vals = ["3201051908990002", "SITI RAHMAWATI", "BANDUNG, 17-08-1999", "O",
            "JL. MERDEKA 12", "MAHASISWA", "WNI"]
    y = 118
    for lab, val in zip(labels, vals):
        d.text((36, y), lab, font=font(19), fill=(50, 60, 80))
        d.text((230, y), ": " + val, font=font(20, True), fill=(15, 15, 25))
        y += 40
    d.rectangle([w - 190, 110, w - 36, 330], fill=(200, 214, 232), outline=(90, 110, 140), width=2)
    d.ellipse([w - 150, 132, w - 76, 206], fill=(130, 150, 180))
    d.rectangle([w - 168, 214, w - 58, 330], fill=(130, 150, 180))
    return img


def page_book(w=1150, h=800):
    img = Image.new("RGB", (w, h), (250, 248, 240))
    d = ImageDraw.Draw(img)
    mid = w // 2
    grad = np.linspace(0.62, 1.0, 90)
    for i, g in enumerate(grad):
        shade = int(238 * g)
        d.line([(mid - 90 + i, 0), (mid - 90 + i, h)], fill=(shade, shade - 4, shade - 12))
        d.line([(mid + 90 - i, 0), (mid + 90 - i, h)], fill=(shade, shade - 4, shade - 12))
    text_lines(d, 52, 70, mid - 130, 9, font(21))
    text_lines(d, mid + 78, 70, mid - 130, 9, font(21))
    return img


def page_board(w=1050, h=620, marker=(25, 60, 160)):
    img = Image.new("RGB", (w, h), (248, 248, 246))
    d = ImageDraw.Draw(img)
    d.text((48, 42), "Kuliah Kalkulus — Integral", font=font(34, True), fill=marker)
    lines = ["f(x) = x^2 - 5x + 6 = 0", "integral dari 0 sampai 3", "3x + 12 = 27  ->  x = 5",
             "Luas = pi * r^2", "catatan: periksa batas atas"]
    y = 120
    for ln in lines:
        d.text((48, y), ln, font=font(30), fill=marker)
        y += 58
    # hand-drawn curve
    pts = [(int(700 + 260 * math.sin(t / 40)), int(430 + 90 * math.cos(t / 55))) for t in range(0, 300, 6)]
    d.line(pts, fill=(190, 30, 30), width=5)
    return img


MAKERS = {
    "doc": lambda: page_doc(),
    "doc_table": lambda: page_doc(title="REKAP ANGGARAN 2026", table=True),
    "doc_photo": lambda: page_doc(title="LAMPIRAN FOTO KEGIATAN", photo=True),
    "receipt": page_receipt,
    "id_card": page_idcard,
    "book": page_book,
    "board": page_board,
}
LANDSCAPE = {"id_card", "book", "board"}


def background(w, h, kind):
    base = {"wood": (122, 88, 58), "dark": (52, 52, 58), "white": (228, 228, 224),
            "fabric": (96, 104, 92), "blue": (84, 102, 128)}[kind]
    img = np.zeros((h, w, 3), np.float32)
    img[:] = base
    if kind == "wood":
        yy = np.arange(h)[:, None]
        img += (10 * np.sin(yy / 9.0))[..., None]
    if kind == "fabric":
        xx = np.arange(w)[None, :]
        img += (6 * np.sin(xx / 5.0))[..., None]
    img += np_rng.normal(0, 4, img.shape)
    return np.clip(img, 0, 255).astype(np.uint8)


def warp_onto(page_pil, corners, W, H, bg_kind):
    page = cv2.cvtColor(np.array(page_pil), cv2.COLOR_RGB2BGR)
    ph, pw = page.shape[:2]
    src = np.array([[0, 0], [pw - 1, 0], [pw - 1, ph - 1], [0, ph - 1]], np.float32)
    dst = np.array(corners, np.float32)
    m = cv2.getPerspectiveTransform(src, dst)
    bg = cv2.cvtColor(background(W, H, bg_kind), cv2.COLOR_RGB2BGR)
    warped = cv2.warpPerspective(page, m, (W, H), flags=cv2.INTER_LINEAR,
                                 borderMode=cv2.BORDER_TRANSPARENT)
    mask = cv2.warpPerspective(np.full((ph, pw), 255, np.uint8), m, (W, H))
    out = bg.copy()
    out[mask > 0] = warped[mask > 0]
    return out


def apply_lighting(bgr, kind):
    h, w = bgr.shape[:2]
    img = bgr.astype(np.float32)
    if kind == "even":
        f = 1.0
        return bgr, f
    if kind in ("shadow_lr", "shadow_diag", "shadow_hand"):
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        if kind == "shadow_lr":
            f = 0.45 + 0.55 * (xx / w)
        else:
            f = 0.42 + 0.58 * ((xx / w) * 0.6 + (yy / h) * 0.4)
        if kind == "shadow_hand":
            f = f * (0.55 + 0.45 * ((np.sin(xx / 130.0) + 1) / 2))
        return np.clip(img * f[..., None], 0, 255).astype(np.uint8), f
    if kind == "glare":
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        cx, cy = w * rng.uniform(0.3, 0.7), h * rng.uniform(0.3, 0.6)
        g = np.exp(-(((xx - cx) / (w * 0.16)) ** 2 + ((yy - cy) / (h * 0.16)) ** 2))
        img = img + (230 - img) * (g[..., None] * 0.55)
        return np.clip(img, 0, 255).astype(np.uint8), 1.0
    if kind == "lowlight":
        return np.clip(img * 0.52 + np_rng.normal(0, 5, img.shape), 0, 255).astype(np.uint8), 0.52
    if kind == "warm":
        img[..., 2] *= 1.12
        img[..., 0] *= 0.88
        return np.clip(img * 0.9, 0, 255).astype(np.uint8), 0.9
    return bgr, 1.0


def make_case(idx, category, lighting, blur_r):
    page = MAKERS[category]()
    landscape = category in LANDSCAPE
    W, H = (1280, 960) if landscape else (960, 1280)
    if category == "receipt":
        W, H = 960, 1280
    # ground-truth quad: margins + perspective jitter + small rotation
    margin_x = rng.uniform(90, 180)
    margin_y = rng.uniform(90, 190)
    x0, y0 = margin_x, margin_y
    x1, y1 = W - margin_x * rng.uniform(0.85, 1.15), H - margin_y * rng.uniform(0.85, 1.15)
    jx, jy = 46, 46
    corners = [
        [x0 + rng.uniform(0, jx), y0 + rng.uniform(jy * 0.4, jy)],
        [x1 - rng.uniform(0, jx), y0 + rng.uniform(0, jy * 0.7)],
        [x1 - rng.uniform(0, jx * 0.6), y1 - rng.uniform(0, jy)],
        [x0 + rng.uniform(0, jx * 0.6), y1 - rng.uniform(jy * 0.4, jy)],
    ]
    # in-plane rotation about centre
    ang = math.radians(rng.uniform(-7, 7))
    cx, cy = W / 2, H / 2
    rotated = []
    for x, y in corners:
        dx, dy = x - cx, y - cy
        rotated.append([cx + dx * math.cos(ang) - dy * math.sin(ang),
                        cy + dx * math.sin(ang) + dy * math.cos(ang)])
    corners = rotated
    bg_kind = rng.choice(["wood", "dark", "white", "fabric", "blue"])
    photo = warp_onto(page, corners, W, H, bg_kind)
    photo, _ = apply_lighting(photo, lighting)
    if blur_r > 0:
        photo = cv2.GaussianBlur(photo, (0, 0), blur_r)
    # sensor/JPEG-ish noise
    photo = np.clip(photo.astype(np.float32) + np_rng.normal(0, 2.5, photo.shape), 0, 255).astype(np.uint8)
    # save png (visual) + rgb raw
    cv2.imwrite(str(OUT / f"page{idx:03d}.png"), photo, [cv2.IMWRITE_JPEG_QUALITY, 90])
    rgba = cv2.cvtColor(photo, cv2.COLOR_BGR2RGB)
    alpha = np.full((H, W, 1), 255, np.uint8)
    raw = np.dstack([rgba, alpha])
    (OUT / f"page{idx:03d}.rgba").write_bytes(raw.tobytes())
    # clean luminance reference at width 400
    lum = cv2.cvtColor(np.array(page), cv2.COLOR_RGB2GRAY)
    scale = 400 / lum.shape[1]
    ref = cv2.resize(lum, (400, round(lum.shape[0] * scale)))
    (OUT / f"page{idx:03d}.refbin").write_bytes(ref.tobytes())
    norm = [[round(float(x) / W, 4), round(float(y) / H, 4)] for x, y in corners]
    return {
        "id": f"page{idx:03d}", "category": category, "lighting": lighting,
        "blur": blur_r, "background": bg_kind, "width": W, "height": H,
        "corners": norm, "refW": int(ref.shape[1]), "refH": int(ref.shape[0]),
    }


def main():
    plan = (
        [("doc", l, b) for l, b in
         [("even", 0)] * 6 + [("shadow_lr", 0)] * 6 + [("shadow_diag", 0)] * 5
         + [("glare", 0)] * 4 + [("lowlight", 0)] * 4 + [("warm", 0)] * 3
         + [("even", 1.2)] * 4 + [("shadow_lr", 1.2)] * 4 + [("even", 2.2)] * 4]
        + [("doc_table", l, 0) for l in ["even"] * 5 + ["shadow_diag"] * 5 + ["lowlight"] * 3 + ["even"] * 2]
        + [("doc_photo", l, 0) for l in ["even"] * 4 + ["shadow_lr"] * 3 + ["glare"] * 3]
        + [("receipt", l, 0) for l in ["even"] * 5 + ["shadow_lr"] * 4 + ["lowlight"] * 3 + ["even"] * 3]
        + [("id_card", l, 0) for l in ["even"] * 6 + ["shadow_diag"] * 4 + ["glare"] * 3 + ["lowlight"] * 2]
        + [("book", l, 0) for l in ["even"] * 4 + ["shadow_diag"] * 4 + ["lowlight"] * 2]
        + [("board", l, 0) for l in ["even"] * 5 + ["shadow_lr"] * 3 + ["glare"] * 2]
        + [("doc", l, b) for l, b in [("even", 0), ("shadow_diag", 0), ("lowlight", 0),
                                     ("even", 1.2), ("glare", 0)]]
    )
    assert len(plan) == 120, len(plan)
    manifest = [make_case(i + 1, c, l, b) for i, (c, l, b) in enumerate(plan)]
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"generated {len(manifest)} pages -> {OUT}")


if __name__ == "__main__":
    main()
