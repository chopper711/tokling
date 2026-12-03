#!/usr/bin/env python3
# 生成 Windows 的图标：托盘图标 tray.ico（脸 + 两只青色眼睛，透明底，和 Mac 应用图标一个样子）
# 和 exe 图标 app.ico（直接用 Mac 应用图标）。改了样子重跑：python3 desktop/win/make-icons.py
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "helper" / "assets"
OUT.mkdir(exist_ok=True)

def write_ico(path: Path, frames: list) -> None:
    """自己写 .ico：256 的存 PNG，其余存位图（BMP）。Windows 的惯例就是这样，
    小尺寸存 PNG 时资源管理器、.NET 的 Icon 类有时读不出来（Pillow 默认全存 PNG）"""
    import io, struct
    blobs = []
    for im in frames:
        w, h = im.size
        if w >= 256:
            buf = io.BytesIO(); im.save(buf, "PNG"); blobs.append(buf.getvalue()); continue
        px = im.convert("RGBA").tobytes()
        rows = [px[y * w * 4 : (y + 1) * w * 4] for y in range(h)]
        xor = b"".join(bytes(b for i in range(0, len(r), 4) for b in (r[i + 2], r[i + 1], r[i], r[i + 3])) for r in reversed(rows))
        stride = (w + 31) // 32 * 4
        mask = b""
        for r in reversed(rows):
            bits = bytearray(stride)
            for x in range(w):
                if r[x * 4 + 3] == 0: bits[x // 8] |= 0x80 >> (x % 8)
            mask += bytes(bits)
        hdr = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, len(xor) + len(mask), 0, 0, 0, 0)
        blobs.append(hdr + xor + mask)
    out = struct.pack("<HHH", 0, 1, len(frames))
    off = 6 + 16 * len(frames)
    for im, b in zip(frames, blobs):
        w, h = im.size
        out += struct.pack("<BBBBHHII", w % 256, h % 256, 0, 0, 1, 32, len(b), off); off += len(b)
    path.write_bytes(out + b"".join(blobs))


def tray(size: int) -> Image.Image:
    S = 16  # 先画大再缩小，边缘才平滑
    W = size * S
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 脸：深色圆角矩形，青色描边
    pad_x, top, bottom = W * 0.04, W * 0.16, W * 0.84
    r = W * 0.22
    d.rounded_rectangle([pad_x, top, W - pad_x, bottom], radius=r, fill=(13, 20, 30, 255), outline=(70, 170, 185, 255), width=max(S, int(W * 0.05)))
    # 眼睛：发光的青色圆角矩形
    ew, eh = W * 0.22, W * 0.31
    cy = W * 0.5
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    for cx in (W * 0.325, W * 0.675):
        box = [cx - ew / 2, cy - eh / 2, cx + ew / 2, cy + eh / 2]
        g.rounded_rectangle([box[0] - W * 0.04, box[1] - W * 0.04, box[2] + W * 0.04, box[3] + W * 0.04], radius=ew * 0.6, fill=(53, 231, 245, 150))
    glow = glow.filter(ImageFilter.GaussianBlur(W * 0.04))
    img.alpha_composite(glow)
    d = ImageDraw.Draw(img)
    for cx in (W * 0.325, W * 0.675):
        d.rounded_rectangle([cx - ew / 2, cy - eh / 2, cx + ew / 2, cy + eh / 2], radius=ew * 0.32, fill=(110, 240, 252, 255))
        if size >= 32:  # 大图标上加一点高光，和应用图标一样
            hr = W * 0.035
            hx, hy = cx - ew * 0.18, cy - eh * 0.22
            d.ellipse([hx - hr, hy - hr, hx + hr, hy + hr], fill=(235, 255, 255, 255))
    return img.resize((size, size), Image.LANCZOS)

sizes = [16, 20, 24, 32, 40, 48, 64]
frames = [tray(s) for s in sizes]
write_ico(OUT / "tray.ico", frames)
# 预览：python3 desktop/win/make-icons.py --preview 预览图.png
import sys
if "--preview" in sys.argv:
  prev = Image.new("RGBA", (sum(sizes) + 10 * len(sizes), 64), (32, 32, 32, 255))
  x = 5
  for f in frames:
    prev.alpha_composite(f, (x, (64 - f.size[1]) // 2)); x += f.size[0] + 10
  prev.save(sys.argv[sys.argv.index("--preview") + 1])

app = Image.open(ROOT / "desktop/mac/Assets.xcassets/AppIcon.appiconset/icon_512x512@2x.png").convert("RGBA")
write_ico(OUT / "app.ico", [app.resize((s, s), Image.LANCZOS) for s in (16, 24, 32, 48, 64, 128, 256)])
print("ok", OUT)
