# 국제학부 2026-2학기 성과공유회 투표

울산과학대학교 국제학부 성과공유회용 모바일 투표 화면입니다.
종합영상 1편을 보고, 번호가 붙은 성과물 목록에서 최대 3개를 골라 투표합니다.
학생은 학번·이름, 교수는 사번·직접 정한 비밀번호(숫자 4자리)·이름을 넣습니다.
성과물마다 하트(좋아요, 학번 없이)를 누르고 댓글(이름 표시)도 남길 수 있습니다. 좋아요·댓글은 투표와 따로 집계합니다.
칸마다 있는 영상을 재생하면 조회수가 올라가고, 칸 옆에 '조회 n' 으로 보입니다.

- 설문(투표) 화면: https://junil1997.github.io/uc-vote/
- 관리자 집계 화면: `admin.html#key=<관리자 키>` (키는 저장소에 없음)

## 구성

| 위치 | 역할 |
|---|---|
| `docs/` | 화면(정적 파일). GitHub Pages 가 그대로 내보냄 |
| `docs/index.html` | 투표 화면 (한글 + 영어 병기) |
| `docs/admin.html` | 관리자 집계 화면 (득표수·학생 표/교수 표·좋아요·댓글 수, 정렬, 투표자 수, 댓글 숨기기·지우기, CSV 내려받기) |
| `docs/entries.json` | **성과물 목록 — 이 파일만 갈아 끼우면 됨** |
| `docs/config.json` | 설정: `VIDEO_URL`(영상 주소), `API_BASE`(투표 서버 주소), 최대 표 수 |
| `worker/` | 투표 서버 (Cloudflare Worker + D1 데이터베이스) |
| `tools/` | 목록 만들기, 서버 배포, 영상 연결, 점검 스크립트 |

## 투표 규칙

- 1인 최대 3표(서로 다른 성과물, 1개 이상). `worker/wrangler.jsonc` 의 `MIN_VOTES`/`MAX_VOTES` 로 바꿀 수 있음
- 투표 기간: 2026-12-07 00:00 ~ 2026-12-11 15:00 (한국 시간, 금요일 오후 3시 마감). `OPEN_AT`/`CLOSE_AT`
- 마감 뒤(12/11~): 화면은 보기 전용(`docs/index.html` 의 `VIEW = true` — 투표 선택·투표 양식 없음, 좋아요는 숫자만 표시). 댓글은 `COMMENTS_AFTER_CLOSE` = "1" 인 동안 계속 쓸 수 있다. 투표·좋아요·조회수는 마감 뒤 서버가 받지 않는다.
- 이중 투표 방지: 서버가 학번 기준으로 1회만 받음(같은 학번이면 거절). 브라우저에도 투표 완료 표시를 남김
- 교수 투표: 화면에서 '교수'를 고르고 사번·비밀번호(숫자 4자리)·이름을 넣는다. 사번 기준으로 1회만 받고, 교수 표는 학생 표와 따로 센다(집계 화면·CSV 의 '교수 표').
  교수 비밀번호는 미리 나눠 주지 않는다. 그 사번으로 **처음 넣은 4자리가 등록**되고(해시만 저장), 다음부터는 같은 값이어야 한다. 같은 접속 주소에서 1시간에 `PROF_MAX_FAILS`(60)번 넘게 틀리면 잠시 막는다.
  잊었을 때는 관리자 집계 화면 맨 아래 '교수 비밀번호 초기화'에 사번을 넣는다(투표·댓글 기록은 그대로, 다음에 넣는 4자리가 새 비밀번호).
  사번 명단과 대조하지는 않으므로, 교수 표는 투표 원장 CSV 의 이름으로 확인한다.
- 개인정보: 학번·사번은 서버 비밀 값으로 HMAC-SHA256 해시해 저장(원래 값은 어디에도 남지 않음). 이름·선택 번호·시각만 저장. 시상 후 삭제(아래 "끝난 뒤")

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

## 조회수 규칙

- 성과물 칸의 영상(또는 맨 위 종합영상)을 재생하면 조회수 1. **같은 기기는 성과물마다 1번만** 센다(여러 번 봐도 1). 학번·이름 없이 세고, 투표 기간에만 센다.
- 종합영상은 0번으로 따로 세고(화면에서는 영상 아래 '조회수 n회'), 성과물 조회수 합계에는 넣지 않는다.
- 기기 ID 를 바꿔 가며 부풀리는 것을 줄이려고 `VIEW_MAX_PER_IP`(기본 500, 0 = 제한 없음)로 같은 접속 주소가 한 성과물에 올릴 수 있는 수를 묶는다.
- 관리자 화면: 총 조회수, 성과물별 '조회' 열, '조회 순' 정렬. 집계 CSV 에 '조회수' 열.

## 댓글 규칙

- 성과물 칸의 '댓글' 단추를 누르면 그 성과물의 댓글 목록과 입력 칸이 열린다. 투표 기간에만 쓸 수 있다.
- 쓰려면 투표와 같은 본인 정보가 필요하다: 학생은 학번·이름, 교수는 사번·직접 정한 비밀번호 4자리·이름. **이름은 댓글에 그대로 보이고**, 교수 댓글에는 '교수' 표시가 붙는다. 학번·사번은 보이지 않는다.
- 내가 쓴 댓글은 쓴 기기에서 지울 수 있다. 관리자 화면에서는 모든 댓글을 숨기거나 지울 수 있다(숨긴 댓글은 수에서 빠짐).
- 상한은 `worker/wrangler.jsonc` 에서 조절한다:

| 설정 | 기본값 | 뜻 |
|---|---|---|
| `COMMENT_MAX_LEN` | 300 | 댓글 1개의 글자 수 |
| `COMMENT_MAX_PER_ENTRY` | 3 | 한 사람이 한 성과물에 쓸 수 있는 댓글 수 |
| `COMMENT_MAX_PER_PERSON` | 40 | 한 사람이 쓸 수 있는 댓글 수(전체) |
| `COMMENT_MAX_PER_IP_10MIN` | 200 | 같은 접속 주소(학교 와이파이 전체)가 10분 동안 쓸 수 있는 댓글 수 |

## 자주 하는 일

### 성과물 목록 바꾸기
```
python tools/make_entries.py                 # D:\hf_work\uc_official\entries.json → docs/entries.json
git add docs/entries.json && git commit -m "목록 갱신" && git push
```
필드: `no`(번호), `course`, `who`, `who_en`, `prof`, `what` (+ 선택: `course_en`, `what_en`, `prof_en`).
투표가 시작된 뒤에는 번호를 바꾸지 마세요(표는 번호로 기록됩니다). 서버는 1분 안에 새 목록을 읽습니다.

`tools/exclude.json` 의 `exclude` 에 적은 번호(공식 목록의 원래 번호)는 투표 화면에서 뺀다. `renumber: true` 면 남은 성과물을
1번부터 차례로 다시 매긴다. `after` 에 적은 번호는 번호순 대신 지정한 번호 바로 뒤에 둔다
(지금: 바이브 코딩 29~39번과 공동수업 묶음 72번을 빼고, 서용한·이학근 공동수업 팀별 5칸 73~77번을 4번 뒤에, 서수지 교수 추가 3팀 69~71번을 17번 뒤에, Nate 교수 추가 학생 78번을 21번 뒤에 넣어 1~66번). 성과물 영상(`docs/media/e/NN.mp4`)과 종합영상 번호판도
같은 번호로 맞춰야 한다 — 종합영상은 `D:\hf_work\uc_official2_vote3`(setup3.py → tts → make.py → render.sh → audio.py → finish.py)에서 만든다.

번호를 바꿀 때는 `worker/wrangler.jsonc` 와 `docs/config.json` 의 `LIST_V` 를 함께 올린다(옛 번호로 열려 있던 화면의 투표·좋아요·댓글·조회를 서버가 거절하고 화면이 새로 고친다).
이미 쌓인 기록의 번호는 DB 에서 옮겨야 한다(예: `tools/migrate_1209b.mjs`). 차례: DB 백업(`wrangler d1 export`, 저장소 밖에 보관) → 화면 올리기(push) → 새 `LIST_V` 가 화면에 보이면 바로 서버 배포(`wrangler deploy`) → 그 시각을 기준으로 옮기기 스크립트 실행.

### 칸마다 성과물 영상 넣기
```
python tools/make_entry_media.py            # 없는 것만 만든다 (--force 는 전부 다시)
```
`D:/hf_work/uc_official2/entries_full.json` 의 번호별 원본 영상을 480p 로 줄여 `docs/media/e/NN.mp4`, 대표 화면 `NN.jpg`, 목록 `index.json` 을 만든다.
화면은 `index.json` 에 있는 번호에만 '영상 보기' 단추를 붙인다. 영상을 바꾼 뒤에는 `docs/config.json` 의 `ENTRY_MEDIA_V` 숫자를 올린다.

### 칸마다 원본 자료(PDF) 붙이기
```
python tools/make_entry_files.py            # docs/media/f 를 통째로 다시 만든다
```
`tools/files.json` 에 적은 원본 PDF(키는 공식 목록의 원래 번호, 파일은 `src_dir` 폴더)를 읽어
`docs/media/f/NN.pdf`(내려받기용), `NN/pXX.jpg`(화면에서 넘겨 보기용), `index.json` 을 만들고 `ENTRY_FILES_V` 를 올린다.
화면은 `index.json` 에 있는 번호에만 '원본 보기' 단추를 붙인다. 번호가 바뀌면 다시 실행하면 된다.

- **학번은 반드시 지운다.** 학번이 투표 본인 확인에 쓰이기 때문이다. 도구가 글자째 지우고, 남아 있으면 멈춘다.
- 개인 전화번호·메일·주소는 `remove_values_of` 에 항목 이름을 적어 값만 지운다. 지울 값 자체는 저장소에 적지 않는다.
- 사진 속에 박힌 학번·연락처는 도구가 찾지 못한다. 새 자료를 올리기 전에 쪽 이미지를 눈으로 확인하고(도구가 글자 없는 쪽을 알려 준다),
  있으면 `cover` 에 [파일 이름, 쪽, 왼쪽, 위, 오른쪽, 아래(쪽 크기에 대한 비율), 칠할 색]을 적는다. 사진의 그 자리 화소까지 지운다.
- 한 칸에 원본이 여러 개면 파일 이름을 목록으로 적는다(차례로 이어 붙인다). PPT 는 PDF 로 저장해서 넣는다.
- 작성자 이름 같은 문서 정보는 지우고, 6MB 가 넘는 원본은 사진 해상도를 낮춘다.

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
영상 파일(`docs/media`)은 Worker 에 올리지 않습니다(파일당 25MiB 제한, `docs/.assetsignore`). workers.dev 주소로 영상을 요청하면 GitHub Pages 주소로 넘겨 줍니다(`MEDIA_BASE`).

### 내 컴퓨터에서 돌려 보기
```
cd worker
npx wrangler dev          # http://localhost:8787  (화면 + 서버, 로컬 DB)
node ../tools/test_api.mjs   # 서버 동작 점검: 투표 · 좋아요 · 교수 투표 · 댓글 · 조회수 (로컬 전용, 시험 좋아요·댓글은 끝나면 지워짐)
```
로컬 관리자 화면: `http://localhost:8787/admin.html#key=<worker/.dev.vars 의 ADMIN_KEY>`
로컬 서버는 `worker/.dev.vars` 의 시험용 값(관리자 키)을 쓴다. 운영 값과 다르게 둔다.

### 끝난 뒤 (시상 후 개인정보 삭제)
```
cd worker
npx wrangler d1 execute uc-vote --remote --command "DELETE FROM ballots; DELETE FROM likes; DELETE FROM like_counts; DELETE FROM comments; DELETE FROM prof_tries; DELETE FROM prof_pins; DELETE FROM views; DELETE FROM view_counts"   # 투표·좋아요·댓글·조회 기록 삭제
npx wrangler delete                                                         # 서버 내리기(선택)
```
지우기 전에 관리자 화면에서 집계 CSV · 투표 원장 CSV · 댓글 CSV 를 내려받아 두세요.

## 비밀 값

`ADMIN_KEY`(관리자 키), `ID_PEPPER`(학번·사번 해시용)는 저장소에 넣지 않습니다.
로컬 파일 `secrets.local.json` 에 있고 `wrangler secret` 으로 서버에만 등록됩니다(`.gitignore` 처리).
