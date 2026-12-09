# 한 번 쓰는 스크립트 (2026-12-09 두 번째): 공동수업 5번을 팀별 5칸(5~9번)으로 나누고 Nate 교수 추가 학생을 30번에 넣으면서
# 칸별 영상 파일(docs/media/e/NN.mp4·jpg)을 새 번호로 바꾼다: 26~61 → 31~66, 6~25 → 10~29. 옛 5번(묶음 영상)은 지운다.
# 새 5~9번·30번 영상은 그 뒤에 make_entry_media.py 가 만든다.
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, 'docs', 'media', 'e')
if os.path.exists(f'{D}/66.mp4'):
    raise SystemExit('이미 실행했습니다 (66.mp4 가 있음)')
for n in range(61, 5, -1):
    m = n + 5 if n >= 26 else n + 4
    for ext in ('mp4', 'jpg'):
        os.rename(f'{D}/{n:02d}.{ext}', f'{D}/{m:02d}.{ext}')
for ext in ('mp4', 'jpg'):
    os.remove(f'{D}/05.{ext}')
print('renamed 26~61 -> 31~66, 6~25 -> 10~29, removed old 05; files in dir', len(os.listdir(D)))
