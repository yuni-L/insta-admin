"""Render an Instagram carousel project into square slide images.

Usage: python3 render-carousel.py <projectDir> <outDir>

Reads <projectDir>/project.json (format "carousel"). Each scene is a slide:
  selected  photo file name in <projectDir>/media
  crop      {"x": 0-1, "y": 0-1, "zoom": >=1}   centre of the kept square; zoom over square cover
  blur      [[x0, y0, x1, y1], ...]              soft privacy blur, photo ratios
  align     "top" | "bottom"                     where the text stack sits
  blocks    [{"type": "cover"|"tag"|"key"|"body"|"burst", "text": "..."}]

Writes <outDir>/01.jpg ... and <outDir>/manifest.json.
Style rules (agreed with the user, 2026-12-13):
  - trendy elements stay (white tags, lime key labels, starburst); only sizes are small
  - shade the photo from the edge first, then place labels so they keep their colour
  - no banded gradients; blur is feathered and soft
"""
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

SIZE = 1080
MX, MY = 88, 96
INK, WHITE, LIME = (28, 28, 28), (255, 255, 255), (206, 246, 60)
FONTS = Path(__file__).resolve().parent / "fonts"


def font(weight, size):
    return ImageFont.truetype(str(FONTS / f"Pretendard-{weight}.otf"), size)


STYLE = {
    "cover": (lambda: font("Bold", 56), LIME),
    "tag": (lambda: font("SemiBold", 36), WHITE),
    "key": (lambda: font("SemiBold", 42), LIME),
    "body": (lambda: font("Regular", 40), None),
    "burst": (lambda: font("Bold", 28), LIME),
}
GAP = {"cover": 10, "tag": 18, "key": 12, "body": 26}


def grade(im):
    """Roll off highlights and tame saturation so photos read as one set."""
    a = np.asarray(im).astype(float) / 255
    a = np.where(a > 0.75, 0.75 + (a - 0.75) * 0.6, a)
    g = a.mean(axis=2, keepdims=True)
    a = g + (a - g) * 0.88
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype("uint8"))


def load_photo(path, crop, blur):
    """Crop the square in original pixels first, blur inside it, then resize to SIZE."""
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    w, h = im.size
    crop = crop or {}
    zoom = max(1.0, float(crop.get("zoom", 1)))
    side = min(w, h) / zoom
    # crop x/y = centre of the kept square, as a ratio of the photo (contract with the studio)
    left = min(max(w * float(crop.get("x", 0.5)) - side / 2, 0), w - side)
    top = min(max(h * float(crop.get("y", 0.5)) - side / 2, 0), h - side)
    box = (int(left), int(top), int(left + side), int(top + side))
    im = im.crop(box)
    for x0, y0, x1, y1 in blur or []:
        rect = (x0 * w - box[0], y0 * h - box[1], x1 * w - box[0], y1 * h - box[1])
        if rect[2] <= 0 or rect[3] <= 0 or rect[0] >= im.width or rect[1] >= im.height:
            continue
        soft = im.filter(ImageFilter.GaussianBlur(w / 300))
        mask = Image.new("L", im.size, 0)
        ImageDraw.Draw(mask).rectangle(rect, fill=255)
        im = Image.composite(soft, im, mask.filter(ImageFilter.GaussianBlur(w / 40)))
    return grade(im.resize((SIZE, SIZE), Image.LANCZOS)).convert("RGBA")


def edge_shade(im, edge, reach, strength):
    ramp = Image.new("L", (1, reach))
    for i in range(reach):
        ramp.putpixel((0, i), int(strength * (1 - i / reach) ** 1.3))
    ramp = ramp.resize((SIZE, reach))
    if edge == "bottom":
        ramp = ramp.transpose(Image.FLIP_TOP_BOTTOM)
    layer = Image.new("RGBA", (SIZE, reach), (0, 0, 0, 0))
    layer.putalpha(ramp)
    im.alpha_composite(layer, (0, 0 if edge == "top" else SIZE - reach))


class LayoutError(ValueError):
    pass


def label(im, text, x, y, fnt, fill, angle):
    d = ImageDraw.Draw(im)
    bb = d.textbbox((0, 0), text, font=fnt)
    if x + bb[2] - bb[0] + 36 > SIZE - 40:
        raise LayoutError(f"'{text}' 줄이 너무 길어 오른쪽으로 넘칩니다")
    box = Image.new("RGBA", (int(bb[2] - bb[0] + 36), int(bb[3] - bb[1] + 26)), fill + (255,))
    ImageDraw.Draw(box).text((18 - bb[0], 13 - bb[1]), text, font=fnt, fill=INK)
    box = box.rotate(angle, expand=True, resample=Image.BICUBIC)
    shadow = Image.new("RGBA", im.size, (0, 0, 0, 0))
    shadow.paste((0, 0, 0, 70), (x + 4, y + 5), box.split()[3])
    im.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(5)))
    im.alpha_composite(box, (x, y))
    return box.height


def body_text(im, text, x, y, fnt):
    d = ImageDraw.Draw(im)
    spacing = int(fnt.size * 0.4)
    bb = d.multiline_textbbox((0, 0), text, font=fnt, spacing=spacing)
    if x + bb[2] - bb[0] > SIZE - 40:
        raise LayoutError("본문 한 줄이 너무 길어 오른쪽으로 넘칩니다")
    shadow = Image.new("RGBA", im.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).multiline_text((x - bb[0] + 2, y - bb[1] + 3), text, font=fnt, fill=(0, 0, 0, 110), spacing=spacing)
    im.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(4)))
    ImageDraw.Draw(im).multiline_text((x - bb[0], y - bb[1]), text, font=fnt, fill=WHITE, spacing=spacing)
    return bb[3] - bb[1]


def burst(im, text, cx, cy, r, fnt, angle=8, points=15):
    layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    pts = []
    for i in range(points * 2):
        a = math.pi * i / points + math.radians(angle)
        rr = r if i % 2 == 0 else r * 0.8
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    d.polygon(pts, fill=LIME + (255,))
    bb = d.multiline_textbbox((0, 0), text, font=fnt, spacing=6, align="center")
    d.multiline_text((cx - (bb[2] - bb[0]) / 2 - bb[0], cy - (bb[3] - bb[1]) / 2 - bb[1]), text, font=fnt, fill=INK, spacing=6, align="center")
    im.alpha_composite(layer)


def measure(block):
    """Height a block will take, so bottom-aligned stacks can be placed."""
    fnt = STYLE[block["type"]][0]()
    probe = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    if block["type"] == "body":
        bb = probe.multiline_textbbox((0, 0), block["text"], font=fnt, spacing=int(fnt.size * 0.4))
        return bb[3] - bb[1]
    lines = block["text"].split("\n")
    return sum(probe.textbbox((0, 0), ln, font=fnt)[3] + 30 for ln in lines)


def render_slide(project_dir, slide):
    photo = project_dir / "media" / slide["selected"]
    im = load_photo(photo, slide.get("crop"), slide.get("blur"))
    blocks = [b for b in slide.get("blocks", []) if b.get("text", "").strip() and b.get("type") in STYLE]
    stack = [b for b in blocks if b["type"] != "burst"]
    align = slide.get("align", "top")
    height = sum(measure(b) + GAP[b["type"]] for b in stack)
    if stack:  # shade first, then draw, so labels keep their own colour
        edge_shade(im, align, min(SIZE, height + MY + 280), 150)
    y = MY if align == "top" else SIZE - MY - 40 - height
    if height > SIZE - 2 * MY - 220:  # leave room for the corner sticker and the slide dots
        raise LayoutError("글 블록이 너무 많아 사진 밖으로 넘칩니다")
    tilt = [-1.5, 1.0, -1.0, 1.5]
    for n, block in enumerate(stack):
        kind = block["type"]
        fnt, fill = STYLE[kind][0](), STYLE[kind][1]
        if kind == "body":
            y += body_text(im, block["text"], MX, y, fnt) + GAP[kind]
            continue
        for k, line in enumerate(block["text"].split("\n")):
            y += label(im, line, MX - 6, y, fnt, fill, tilt[(n + k) % len(tilt)]) + GAP[kind]
    for block in blocks:
        if block["type"] == "burst":
            corner_y = SIZE - 200 if align == "top" else 200
            burst(im, block["text"], SIZE - 175, corner_y, 105, STYLE["burst"][0]())
    return im.convert("RGB")


def main():
    project_dir, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
    project = json.loads((project_dir / "project.json").read_text())
    out_dir.mkdir(parents=True, exist_ok=True)
    slides = []
    for n, slide in enumerate(project["scenes"], 1):
        if not slide.get("selected"):
            raise SystemExit(f"{n}번 장에 사진이 없습니다.")
        name = f"{n:02d}.jpg"
        try:
            render_slide(project_dir, slide).save(out_dir / name, quality=93)
        except LayoutError as error:
            raise SystemExit(f"{n}번 장 레이아웃 오류: {error}")
        except (OSError, ValueError) as error:
            raise SystemExit(f"{n}번 장을 만들지 못했습니다: {error}")
        digest = hashlib.sha256((out_dir / name).read_bytes()).hexdigest()
        slides.append({"file": name, "scene": slide["id"], "photo": slide["selected"], "blocks": slide.get("blocks", []), "sha256": digest})
    (out_dir / "manifest.json").write_text(json.dumps({"format": "carousel", "size": SIZE, "slides": slides}, ensure_ascii=False, indent=2))
    print(json.dumps({"slides": len(slides)}))


if __name__ == "__main__":
    main()
