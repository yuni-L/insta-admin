# Insta Admin

인스타그램 영상의 기획과 콘티, 장면 검수, 영상 합성과 CapCut 자료 내보내기를 한곳에서 관리하는 Mac용 로컬 작업실입니다.

## 실행

Node.js 22 이상, Python 3.11 이상, macOS 기본 `zip` 명령이 필요합니다.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install av Pillow numpy
STUDIO_PYTHON="$PWD/.venv/bin/python" node studio.mjs
```

[작업실 열기](http://127.0.0.1:8765/)에서 인스타, 유튜브, 기타작업실 중 하나를 골라 **새 프로젝트**를 만들고, 기획 또는 콘티를 작성하세요. 작업실 정보가 없는 기존 프로젝트는 인스타 목록에서 열립니다. 기존에 같은 포트를 사용하는 작업실이 있으면 `STUDIO_PORT=8766`을 지정할 수 있습니다. CLI에도 같은 포트를 지정하세요.

```sh
node cli.mjs list
node cli.mjs new "새 영상" youtube
node cli.mjs show <project-id>
node cli.mjs storyboard <project-id> /path/to/storyboard.json
node cli.mjs caption <project-id> /path/to/caption.txt
node cli.mjs youtube-post <project-id> /path/to/youtube-post.json
node cli.mjs youtube-post-en <project-id> /path/to/youtube-post-en.json
```

콘티 JSON은 `scenes` 배열을 받습니다. 각 장면에는 `title`, `text`, `seconds`를 지정할 수 있습니다. 기존 장면을 수정할 때는 `id`를 전달합니다. `show`로 조회한 `rev`를 함께 보내면 다른 변경을 덮어쓰지 않습니다.

프로젝트 상단의 콘티에 장면별 문구와 길이가 표시됩니다. 영상 미리보기에는 ComfyUI 모션이 들어간 내보내기와 검수본이 표시됩니다. ComfyUI 원본을 편집한 영상은 업로드 API에 `motionJob` 쿼리로 원본 작업 ID를 함께 보내면 미리보기에 반영됩니다.

인스타 프로젝트의 게시 글은 화면의 **게시 글 (캡션)** 또는 `cli.mjs caption`으로 저장할 수 있습니다. 게시 글의 줄바꿈과 이모지는 그대로 저장합니다. 파일 경로 대신 `-`를 전달하면 표준 입력을 읽습니다.

인스타 작업실에서 새 프로젝트의 형식을 **인스타 캐러셀**로 고르면 사진과 문구 블록으로 슬라이드를 만들 수 있습니다. 사진은 슬라이드에 끌어 놓거나 선택해서 올립니다. **미리보기 만들기**는 선택한 슬라이드를 1080×1080으로 렌더링하고, **이미지 묶음 만들기**는 전체 JPG와 현재 게시 글을 ZIP에 담습니다.

```sh
node cli.mjs new "새 캐러셀" instagram carousel
node cli.mjs carousel <project-id> /path/to/slides.json
node cli.mjs render-carousel <project-id>
```

`carousel`은 `scenes` 배열이나 배열을 담은 JSON 파일 또는 표준 입력(`-`)을 받습니다. 배열 순서가 전체 슬라이드 순서입니다. 유지할 슬라이드는 `id`를 포함하고, 새 슬라이드는 `id`를 생략합니다. 입력에 빠진 슬라이드는 목록에서 삭제됩니다. 기존 슬라이드의 필드는 지정한 것만 변경됩니다.

유튜브 게시 글은 한국어와 영어의 제목과 설명을 각각 저장하고 복사할 수 있습니다. 영어 문구는 YouTube Studio의 ‘제목 및 설명 번역’에 넣습니다. `cli.mjs youtube-post`와 `cli.mjs youtube-post-en`은 각각 한국어와 영어의 `title`과 `description`을 담은 JSON 파일 또는 표준 입력을 받습니다. 프로젝트를 삭제하면 로컬 휴지통에 이동하며, 해당 작업실의 프로젝트 목록에서 복원할 수 있습니다.

데이터는 기본적으로 저장소의 `projects/`에 기록됩니다. `projects/`는 Git에서 제외됩니다. `STUDIO_PROJECTS`로 별도 위치를 지정할 경우 개인 데이터는 저장소 밖에 두세요. 작업실은 로컬 주소에서만 실행됩니다. 자막 글꼴을 바꾸려면 `STUDIO_FONT`에 폰트 파일 경로를 지정하세요.

## 원격 ComfyUI

원격 생성은 선택 사항입니다. 원격 연결 없이도 기획, 콘티, 로컬 미디어 업로드, 렌더링과 CapCut 자료 내보내기를 쓸 수 있습니다.

원격 생성에는 접근이 허가된 ComfyUI 호스트, 기존 SSH ControlMaster 연결, 그리고 워크플로에 적힌 모델과 노드가 필요합니다. 저장소 루트에 로컬 전용 `ssh-local.json`을 준비하세요.

`STUDIO_SSH_CONFIG`로 SSH 설정 파일 경로를 지정할 수 있습니다. 기본값은 저장소 루트의 `ssh-local.json`입니다.

```json
{
  "config": "/path/to/ssh/config",
  "socket": "/path/to/control-socket",
  "host": "comfy-host-alias"
}
```

연결은 로컬 `127.0.0.1:18188`에서 원격 `127.0.0.1:8188`로 전달합니다. 원격 파일 정리에는 원격의 `~/ComfyUI-Shared/input` 및 `~/ComfyUI-Shared/output` 경로와 Python 3가 필요합니다. 호스트와 파일 경로가 위 전제와 맞는 환경에서 사용하세요.

같은 호스트의 Herdr SSH 브리지가 실행 중이면 현재 연결의 설정 파일과 소켓을 우선 사용합니다. 활성 연결을 찾을 수 없으면 로컬 JSON에 지정한 경로를 사용합니다.

작업 ID는 생성 요청 전에 로컬에 저장됩니다. 연결이 복구되면 기존 ID를 다시 조회합니다. 결과를 Mac에 저장하고 디코드한 뒤 해당 작업의 입력과 출력만 정리하며, 원격에서 파일이 사라졌는지 확인합니다. 실패 시 작업 화면에서 오류와 자동 재시도 시각을 확인하거나 바로 다시 시도할 수 있습니다.

## CapCut 연계

작업실에서 생성한 ZIP에는 MP4, 장면 원본, SRT, 등록된 음성이 들어 있습니다. CapCut에서 자료를 가져와 편집하고, 내보낸 MP4는 작업실에 검수본으로 다시 올릴 수 있습니다.

## 확인

```sh
node --test test/studio.test.mjs
```

테스트는 별도 임시 폴더에 새 프로젝트를 만들어 로컬 API와 저장 충돌 처리를 검사합니다.
