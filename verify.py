import os
import sys

import av
from PIL import Image

file, kind, expected = sys.argv[1:]
if int(expected) and os.path.getsize(file) != int(expected):
    raise SystemExit("다운로드 크기가 원격 응답과 다릅니다.")
if kind == "image":
    with Image.open(file) as image:
        image.verify()
    # Claude's review separates structural verification from full decode.
    with Image.open(file) as image:
        image.load()
elif kind == "audio":
    with av.open(file) as media:
        audio = media.streams.audio[0]
        if not sum(1 for _ in media.decode(audio)):
            raise SystemExit("음성 트랙을 디코드하지 못했습니다.")
else:
    with av.open(file) as media:
        video = media.streams.video[0]
        count = sum(1 for _ in media.decode(video))
        if count < 2 or not video.width or not video.height:
            raise SystemExit("영상 프레임이나 해상도를 확인하지 못했습니다.")
