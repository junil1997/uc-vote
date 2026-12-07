# 국제학부 2026-2학기 성과공유회 투표

울산과학대학교 국제학부 성과공유회용 모바일 투표 화면입니다.
종합영상 1편을 보고, 번호가 붙은 성과물 목록에서 최대 3개를 골라 학번·이름을 넣고 투표합니다.
성과물마다 하트(좋아요)도 누를 수 있습니다(학번 없이, 투표와 따로 집계).

- 설문(투표) 화면: https://junil1997.github.io/uc-vote/
- 관리자 집계 화면: `admin.html#key=<관리자 키>` (키는 저장소에 없음)

## 구성

| 위치 | 역할 |
|---|---|
| `docs/` | 화면(정적 파일). GitHub Pages 가 그대로 내보냄 |
| `docs/index.html` | 투표 화면 (한글 + 영어 병기) |
| `docs/admin.html` | 관리자 집계 화면 (득표수·좋아요 수, 득표 순/좋아요 순 정렬, 투표자 수, CSV 내려받기) |
| `docs/entries.json` | **성과물 목록 — 이 파일만 갈아 끼우면 됨** |
| `docs/config.json` | 설정: `VIDEO_URL`(영상 주소), `API_BASE`(투표 서버 주소), 최대 표 수 |
| `worker/` | 투표 서버 (Cloudflare Worker + D1 데이터베이스) |
| `tools/` | 목록 만들기, 서버 배포, 영상 연결, 점검 스크립트 |

## 투표 규칙

- 1인 최대 3표(서로 다른 성과물, 1개 이상). `worker/wrangler.jsonc` 의 `MIN_VOTES`/`MAX_VOTES` 로 바꿀 수 있음
- 투표 기간: 2026-12-07 00:00 ~ 2026-12-11 23:59 (한국 시간). `OPEN_AT`/`CLOSE_AT`
- 이중 투표 방지: 서버가 학번 기준으로 1회만 받음(같은 학번이면 거절). 브라우저에도 투표 완료 표시를 남김
- 개인정보: 학번은 서버 비밀 값으로 HMAC-SHA256 해시해 저장(원래 학번은 어디에도 남지 않음). 이름·선택 번호·시각만 저장. 시상 후 삭제(아래 "끝난 뒤")

## 좋아요 규칙

- 학번·이름 없이 하트를 누른다. 투표(최대 3표)와 별개로 집계하고, 투표 기간 밖에서는 좋아요도 닫힌다.
- **한 기기는 같은 성과물에 1번만.** 다시 누르면 취소. 기기는 브라우저에 저장한 무작위 기기 ID(localStorage + 쿠키)로 구분하고,
  서버가 (기기 ID 해시, 성과물 번호)를 유일하게 저장해 중복을 받지 않는다.
- 시크릿 창·저장소 삭제로 기기 ID 를 바꿔 가며 누르는 것을 줄이려고 접속 정보로도 상한을 둔다. `worker/wrangler.jsonc` 의 값으로 조절(0 = 제한 없음):

| 설정 | 기본값 | 뜻 |
|---|---|---|
| `LIKE_MAX_PER_DEVICE` | 0 | 기기 1대가 좋아요를 줄 수 있는 성과물 개수 |
| `LIKE_MAX_PER_IP_UA` | 20 | 같은 IP + 같은 브라우저 종류가 한 성과물에 줄 수 있는 좋아요 수 |
| `LIKE_MAX_PER_IP` | 100 | 같은 IP 가 한 성과물에 줄 수 있는 좋아요 수 |

  학교 와이파이는 모두가 같은 IP 로 보이고, 같은 기종·브라우저면 브라우저 정보도 같다. 그래서 `LIKE_MAX_PER_IP_UA` 를 1 로 하면
  와이파이를 쓰는 같은 기종 학생 중 한 명만 좋아요를 누를 수 있다. 값을 바꾼 뒤에는 `node tools/deploy_backend.mjs` 로 다시 올린다.
- IP·브라우저 정보·기기 ID 는 서버 비밀 값으로 해시한 값만 저장한다(원문은 저장하지 않음).

## 자주 하는 일

### 성과물 목록 바꾸기
```
python tools/make_entries.py                 # D:\hf_work\uc_official\entries.json → docs/entries.json
git add docs/entries.json && git commit -m "목록 갱신" && git push
```
필드: `no`(번호), `course`, `who`, `who_en`, `prof`, `what` (+ 선택: `course_en`, `what_en`, `prof_en`).
투표가 시작된 뒤에는 번호를 바꾸지 마세요(표는 번호로 기록됩니다). 서버는 1분 안에 새 목록을 읽습니다.

### 칸마다 성과물 영상 넣기
```
python tools/make_entry_media.py            # 없는 것만 만든다 (--force 는 전부 다시)
```
`D:/hf_work/uc_official2/entries_full.json` 의 번호별 원본 영상을 480p 로 줄여 `docs/media/e/NN.mp4`, 대표 화면 `NN.jpg`, 목록 `index.json` 을 만든다.
화면은 `index.json` 에 있는 번호에만 '영상 보기' 단추를 붙인다. 영상을 바꾼 뒤에는 `docs/config.json` 의 `ENTRY_MEDIA_V` 숫자를 올린다.

### 영상 연결하기
```
node tools/set_video.mjs "https://youtu.be/영상ID"            # 유튜브(일부공개)
node tools/set_video.mjs "D:\...\최종영상.mp4"                # 파일을 720p 로 줄여 저장소에 넣기 (95MB 이하)
node tools/set_video.mjs "https://...r2.dev/showcase.mp4"     # mp4 직접 주소
```

### 투표 서버 올리기 (처음 한 번)
```
node tools/deploy_backend.mjs
```
Cloudflare 로그인 창이 뜨면 로그인·허용만 하면 됩니다. 데이터베이스 생성, 배포, 비밀 값 등록,
`docs/config.json` 의 `API_BASE` 기록과 GitHub 반영, 동작 확인까지 자동으로 합니다.
관리자 키와 주소는 `ADMIN_접속정보.txt`(저장소에 올라가지 않음)에 적힙니다.

### 내 컴퓨터에서 돌려 보기
```
cd worker
npx wrangler dev          # http://localhost:8787  (화면 + 서버, 로컬 DB)
node ../tools/test_api.mjs   # 서버 동작 점검: 투표 27항목 + 좋아요 26항목 (로컬 전용, 시험 좋아요는 끝나면 취소됨)
```
로컬 관리자 화면: `http://localhost:8787/admin.html#key=<worker/.dev.vars 의 ADMIN_KEY>`

### 끝난 뒤 (시상 후 개인정보 삭제)
```
cd worker
npx wrangler d1 execute uc-vote --remote --command "DELETE FROM ballots; DELETE FROM likes; DELETE FROM like_counts"   # 투표·좋아요 기록 삭제
npx wrangler delete                                                         # 서버 내리기(선택)
```
지우기 전에 관리자 화면에서 집계 CSV 를 내려받아 두세요.

## 비밀 값

`ADMIN_KEY`(관리자 키), `ID_PEPPER`(학번 해시용)는 저장소에 넣지 않습니다.
로컬 파일 `secrets.local.json` 에 있고 `wrangler secret` 으로 서버에만 등록됩니다(`.gitignore` 처리).
