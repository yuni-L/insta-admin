"""Render the approved still-image timeline to clean, Korean and English MP4s."""
import json
import sys
from contextlib import ExitStack
from fractions import Fraction
from pathlib import Path

import av
from PIL import Image, ImageDraw, ImageFont, ImageOps

WIDTH, HEIGHT, FPS = 1080, 1920, 30
ROOT, MANIFEST, OUT = (Path(value) for value in sys.argv[1:])
PLAN = json.loads(MANIFEST.read_text())
LOCALES = ("ko", "en")
FONT = "/System/Library/Fonts/AppleSDGothicNeo.ttc"
STARTS = [0]
for scene in PLAN["scenes"]:
    STARTS.append(STARTS[-1] + round(scene["seconds"] * FPS))


def prepare_locale(locale):
    cues = []
    for index, scene in enumerate(PLAN["scenes"]):
        start, end = STARTS[index:index + 2]
        lines = scene[locale]
        if scene["screenOnly"]:
            cues.append((start + min(FPS, (end - start) // 3), end, " ".join(lines), True))
            continue
        weights = [max(1, len(line.replace(" ", ""))) for line in lines]
        consumed = 0
        beginning = start
        for line, weight in zip(lines, weights):
            consumed += weight
            boundary = start + round((end - start) * consumed / sum(weights))
            cues.append((beginning, boundary, line, False))
            beginning = boundary
    return cues


def wrap(line, font, width):
    rows = []
    current = ""
    for word in line.split():
        if font.getlength(word) > width:
            raise ValueError("자막의 한 단어가 화면 너비보다 깁니다.")
        candidate = f"{current} {word}".strip()
        if current and font.getlength(candidate) > width:
            rows.append(current)
            current = word
        else:
            current = candidate
    return rows + [current]


def graphics(text, screen_only):
    for size in (66, 62, 58, 54):
        font = ImageFont.truetype(FONT, size)
        rows = wrap(text, font, 825)
        if len(rows) <= (3 if screen_only else 2):
            break
    if len(rows) > 3:
        raise ValueError("자막에 네 줄 이상이 필요합니다. 문장을 나눠 주세요.")
    spacing = round(size * 1.24)
    overlay = Image.new("RGBA", (872, spacing * len(rows) + 22))
    draw = ImageDraw.Draw(overlay)
    for index, row in enumerate(rows):
        y = 10 + index * spacing
        draw.text((436, y + 3), row, font=font, anchor="mt", fill=(28, 30, 31, 140), stroke_width=4, stroke_fill=(28, 30, 31, 140))
        draw.text((436, y), row, font=font, anchor="mt", fill="#fffdf7", stroke_width=2, stroke_fill="#252525")
    center = 945 if screen_only else 1150
    return overlay, (43, center - overlay.height // 2), overlay.getchannel("A")


def srttime(frame):
    ms = round(frame * 1000 / FPS)
    return f"{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}"


def write_srt(locale, cues):
    content = "\n".join(
        f"{index}\n{srttime(first)} --> {srttime(last)}\n{text}\n"
        for index, (first, last, text, _) in enumerate((cue for cue in cues if not cue[3]), 1)
    )
    (OUT / f"short-{locale}.srt").write_text(content, encoding="utf-8")


def project_picture(path):
    with Image.open(path) as source:
        return ImageOps.fit(ImageOps.exif_transpose(source).convert("RGB"), (WIDTH, HEIGHT), Image.Resampling.LANCZOS)


def camera(image, motion, offset, count):
    zoom = motion * offset / max(1, count - 1)
    if zoom < 0.001:
        return image
    dx = WIDTH * zoom / 2
    dy = HEIGHT * zoom / 2
    return image.resize((WIDTH, HEIGHT), Image.Resampling.BILINEAR, box=(dx, dy, WIDTH - dx, HEIGHT - dy))


class Encoder:
    def __init__(self, stack, key):
        filename = "short-master.mp4" if not key else f"short-{key}.mp4"
        self.out = stack.enter_context(av.open(str(OUT / filename), "w", options={"movflags": "faststart"}))
        self.video = self.out.add_stream("libx264", rate=FPS)
        self.video.width, self.video.height, self.video.pix_fmt = WIDTH, HEIGHT, "yuv420p"
        self.video.options = {"preset": "veryfast", "crf": "18", "threads": "4"}
    def push(self, picture, index):
        frame = av.VideoFrame.from_image(picture)
        frame.pts, frame.time_base = index, Fraction(1, FPS)
        self.out.mux(self.video.encode(frame))
    def finish(self):
        self.out.mux(self.video.encode())


print("subtitles", flush=True)
drafts = {locale: prepare_locale(locale) for locale in LOCALES}
layers = {}
for locale, cues in drafts.items():
    write_srt(locale, cues)
    layers[locale] = iter((first, last, graphics(text, screen)) for first, last, text, screen in cues)
active_layers = {locale: next(iterator, None) for locale, iterator in layers.items()}
print("encoding", flush=True)
with ExitStack() as stack:
    master = Encoder(stack, None)
    localized = {locale: Encoder(stack, locale) for locale in LOCALES}
    for clip, scene in enumerate(PLAN["scenes"]):
        start, end = (int(value) for value in STARTS[clip:clip + 2])
        base = project_picture(ROOT / "media" / scene["file"])
        for index in range(start, end):
            picture = camera(base, scene["motion"], index - start, end - start)
            master.push(picture, index)
            for locale, encoder in localized.items():
                while active_layers[locale] and active_layers[locale][1] <= index:
                    active_layers[locale] = next(layers[locale], None)
                layer = active_layers[locale]
                if layer and layer[0] <= index:
                    composed = picture.copy()
                    composed.paste(*layer[2])
                else:
                    composed = picture
                encoder.push(composed, index)
    master.finish()
    for encoder in localized.values():
        encoder.finish()
