import json
import os
import math
import sys
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

WIDTH, HEIGHT, FPS = 1080, 1920, 30
FONT = os.environ.get("STUDIO_FONT", "/System/Library/Fonts/AppleSDGothicNeo.ttc")
root = Path(sys.argv[1])
manifest = json.loads(Path(sys.argv[2]).read_text())
output = sys.argv[3]


def wrap(text, font, width):
    lines = []
    for paragraph in text.splitlines():
        line = ""
        for word in paragraph.split():
            if font.getlength(word) > width:
                if line:
                    lines.append(line)
                    line = ""
                while font.getlength(word) > width:
                    stop = len(word) - 1
                    while font.getlength(word[:stop]) > width:
                        stop -= 1
                    lines.append(word[:stop])
                    word = word[stop:]
            candidate = f"{line} {word}".strip()
            if line and font.getlength(candidate) > width:
                lines.append(line)
                line = word
            else:
                line = candidate
        if line:
            lines.append(line)
    return lines


def caption_layer(text):
    if not text.strip():
        return None
    padding, width = 34, 818
    for size in (67, 59, 52, 45, 38, 30):
        font = ImageFont.truetype(FONT, size)
        lines = wrap(text, font, width - padding * 2)
        spacing = round(size * 1.29)
        if len(lines) * spacing <= 590:
            break
    height = len(lines) * spacing + padding * 2
    if height > 690:
        raise ValueError("장면 자막을 줄이거나 여러 장면으로 나눠 주세요.")
    label = Image.new("RGBA", (width, height))
    draw = ImageDraw.Draw(label)
    draw.rounded_rectangle((0, 0, width - 1, height - 1), radius=24, fill=(18, 23, 21, 208))
    for index, line in enumerate(lines):
        draw.text((padding, padding + index * spacing), line, font=font, fill="#fffbf1", anchor="lt")
    return label


def source_frames(file):
    if file.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
        with Image.open(file) as still:
            yield 0, ImageOps.exif_transpose(still).convert("RGB")
        return
    with av.open(file) as source:
        video = source.streams.video[0]
        origin = None
        for i, frame in enumerate(source.decode(video)):
            timestamp = frame.time if frame.time is not None else i / float(video.average_rate or FPS)
            if origin is None:
                origin = timestamp
            yield timestamp - origin, frame.to_image()


def fit(image):
    return ImageOps.fit(image, (WIDTH, HEIGHT), Image.Resampling.BILINEAR, centering=(.5, .45))


total_frames = 0
with av.open(output, "w", format="mp4", options={"movflags": "faststart"}) as out:
    video = out.add_stream("libx264", rate=FPS)
    video.width, video.height, video.pix_fmt = WIDTH, HEIGHT, "yuv420p"
    video.options = {"preset": "veryfast", "crf": "19"}
    audio = None
    if manifest.get("voice"):
        audio = out.add_stream("aac", rate=48000)
        audio.bit_rate = 160000
        audio.codec_context.layout = "stereo"
    elapsed = 0
    for scene in manifest["scenes"]:
        elapsed += scene["seconds"]
        count = round(elapsed * FPS) - total_frames
        frames = source_frames(root / "media" / scene["file"])
        first = next(frames, None)
        if first is None:
            raise ValueError("읽을 수 있는 장면 프레임이 없습니다.")
        current = fit(first[1])
        following = next(frames, None)
        label = caption_layer(scene["text"]) if manifest["burn"] else None

        def styled(image):
            if label is None:
                return image
            composed = image.copy()
            composed.paste(label, (106, 590), label)
            return composed

        composed = styled(current)
        try:
            for index in range(count):
                selected = None
                while following and following[0] <= (index + .5) / FPS:
                    selected = following[1]
                    following = next(frames, None)
                if selected is not None:
                    composed = styled(fit(selected))
                frame = av.VideoFrame.from_image(composed)
                frame.pts, frame.time_base = total_frames, Fraction(1, FPS)
                out.mux(video.encode(frame))
                total_frames += 1
        finally:
            frames.close()
    out.mux(video.encode())
    if audio is not None:
        max_samples = math.ceil(total_frames * 48000 / FPS)
        position = 0
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=48000)
        with av.open(root / "media" / manifest["voice"]) as voice:
            def resampled():
                for sample in voice.decode(audio=0):
                    sample.pts = None
                    yield from resampler.resample(sample)
                yield from resampler.resample(None)

            for sample in resampled():
                remaining = max_samples - position
                if remaining <= 0:
                    break
                if sample.samples > remaining:
                    sample = av.AudioFrame.from_ndarray(
                        np.ascontiguousarray(sample.to_ndarray()[:, :remaining]),
                        format="fltp", layout="stereo"
                    )
                sample.sample_rate, sample.time_base, sample.pts = 48000, Fraction(1, 48000), position
                out.mux(audio.encode(sample))
                position += sample.samples
        out.mux(audio.encode())
