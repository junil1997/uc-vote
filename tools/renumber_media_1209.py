# 한 번 쓰는 스크립트 (2026-12-09): 서용한·이학근 공동수업(공식 목록 72번)을 4번 바로 뒤(5번)에 넣으면서
# 칸별 영상 파일(docs/media/e/NN.mp4·jpg)을 새 번호로 바꾼다: 5~60 → 6~61. 새 5번 영상은 그 뒤에 make_entry_media.py 가 만든다.
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, 'docs', 'media', 'e')
if os.path.exists(f'{D}/61.mp4'):
    raise SystemExit('이미 실행했습니다 (61.mp4 가 있음)')
for n in range(60, 4, -1):
    for ext in ('mp4', 'jpg'):
        os.rename(f'{D}/{n:02d}.{ext}', f'{D}/{n + 1:02d}.{ext}')
print('renamed 5~60 -> 6~61; files in dir', len(os.listdir(D)))
