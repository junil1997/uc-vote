# 한 번 쓰는 스크립트 (2026-12-07): 서수지 교수 추가 3팀을 58~60 → 18~20 으로 옮기면서
# 칸별 영상 파일(docs/media/e/NN.mp4·jpg)을 새 번호로 바꾼다. 옛 번호 → 새 번호 표는 renumber_map_1207b.json 에 남긴다(DB 옮길 때도 쓴다).
import io, json, os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
X = json.load(io.open(os.path.join(ROOT, 'tools', 'exclude.json'), encoding='utf-8'))
SKIP = set(X['exclude']); AFTER = {int(k): v for k, v in X['after'].items()}
nos = [e['no'] for e in json.load(io.open('D:/hf_work/uc_official/entries.json', encoding='utf-8')) if e['no'] not in SKIP]
old = {n: i for i, n in enumerate(sorted(nos), 1)}
new = {n: i for i, n in enumerate(sorted(nos, key=lambda n: (AFTER[n], 1, n) if n in AFTER else (n, 0, 0)), 1)}
m = {old[n]: new[n] for n in nos}
print('map sample', {k: m[k] for k in (17, 18, 28, 29, 57, 58, 59, 60)})
MP = os.path.join(ROOT, 'tools', 'renumber_map_1207b.json')
if os.path.exists(MP):
    raise SystemExit('이미 실행했습니다: ' + MP)
D = os.path.join(ROOT, 'docs', 'media', 'e')
for o in m:
    for ext in ('mp4', 'jpg'):
        os.rename(f'{D}/{o:02d}.{ext}', f'{D}/_t{o:02d}.{ext}')
for o, n in m.items():
    for ext in ('mp4', 'jpg'):
        os.rename(f'{D}/_t{o:02d}.{ext}', f'{D}/{n:02d}.{ext}')
json.dump(m, io.open(MP, 'w'))
print('renamed', len(m), 'files in dir', len(os.listdir(D)))
