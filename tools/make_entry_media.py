# 성과물별 영상(투표 화면 칸마다 재생) 만들기
#   python tools/make_entry_media.py            없는 것만 만든다
#   python tools/make_entry_media.py --force    전부 다시 만든다
# 입력:  D:\hf_work\uc_official2\entries_full.json  (no, src, ss …)
# 출력:  docs/media/e/NN.mp4 (480p, 작게)  ·  docs/media/e/NN.jpg (대표 화면)  ·  docs/media/e/index.json (길이·가로세로)
import io, json, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = r'D:\hf_work\uc_official2\entries_full.json'
OUT = os.path.join(ROOT, 'docs', 'media', 'e')
FORCE = '--force' in sys.argv
os.makedirs(OUT, exist_ok=True)

E = json.load(io.open(SRC, encoding='utf-8'))['entries']
ALL = E   # 한 영상에 든 성과물 구간 계산은 제외 전 목록으로 한다
XP = os.path.join(ROOT, 'tools', 'exclude.json')
X = json.load(io.open(XP, encoding='utf-8')) if os.path.exists(XP) else {}
SKIP = set(X.get('exclude', []))
AFTER = {int(k): int(v) for k, v in (X.get('after') or {}).items()}
ORDER = lambda n: (AFTER[n], 1, n) if n in AFTER else (n, 0, 0)   # make_entries.py 와 같은 순서
E = sorted((e for e in ALL if e['no'] not in SKIP), key=lambda e: ORDER(e['no']))
for k, e in enumerate(E, 1):   # 파일 이름에 쓰는 번호(vno): renumber 면 1번부터 차례로, 아니면 원래 번호
    e['vno'] = k if X.get('renumber') else e['no']
KEEP = set(e['vno'] for e in E)
for f in os.listdir(OUT):   # 목록에 없는 번호의 영상·대표 화면은 지운다
    m = re.match(r'^(\d+)\.(mp4|jpg)$', f)
    if m and int(m.group(1)) not in KEEP:
        os.remove(os.path.join(OUT, f))
by_src = {}
for e in ALL:
    by_src.setdefault(e['src'], []).append(e)


def probe(p):
    o = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation:format=duration',
                        '-of', 'json', p], capture_output=True, text=True, encoding='utf-8').stdout
    j = json.loads(o)
    st = j['streams'][0]
    w, h = st['width'], st['height']
    rot = 0
    for sd in st.get('side_data_list', []):
        rot = abs(int(sd.get('rotation', 0)))
    if rot in (90, 270):
        w, h = h, w
    return w, h, float(j['format']['duration'])


def job(e):
    no = e['vno']
    src = e['src']
    mp4 = os.path.join(OUT, f'{no:02d}.mp4')
    jpg = os.path.join(OUT, f'{no:02d}.jpg')
    w, h, dur = probe(src)
    # 한 영상에 성과물이 둘 든 경우: 자기 구간만 자른다
    group = sorted(by_src[src], key=lambda x: x['ss'])
    ss, to = 0.0, dur
    if len(group) > 1:
        k = group.index(e)
        ss = float(e['ss'])
        to = float(group[k + 1]['ss']) - 0.5 if k + 1 < len(group) else min(dur, ss + (float(group[1]['ss']) - float(group[0]['ss'])))
    portrait = h > w
    if portrait:
        vf = 'scale=480:-2' if w > 480 else 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
    else:
        vf = 'scale=-2:480' if h > 480 else 'scale=trunc(iw/2)*2:trunc(ih/2)*2'
    if FORCE or not os.path.exists(mp4) or os.path.getsize(mp4) < 1000:
        cmd = ['ffmpeg', '-y', '-v', 'error', '-ss', f'{ss}', '-to', f'{to}', '-i', src, '-map', '0:v:0', '-map', '0:a:0?',
               '-vf', vf, '-fpsmax', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-maxrate', '700k', '-bufsize', '1400k',
               '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-c:a', 'aac', '-b:a', '64k', '-ac', '2', '-ar', '44100',
               '-movflags', '+faststart', mp4]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace')
        if r.returncode != 0:
            return no, None, r.stderr[-400:]
    if FORCE or not os.path.exists(jpg):
        t = float(e['ss']) + 1.0
        t = min(t, dur - 0.5)
        pv = 'scale=360:-2' if portrait else 'scale=480:-2'
        subprocess.run(['ffmpeg', '-y', '-v', 'error', '-ss', f'{t}', '-i', src, '-frames:v', '1', '-vf', pv, '-q:v', '6', jpg],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    ow, oh, od = probe(mp4)
    return no, {'d': round(od, 1), 'w': ow, 'h': oh, 'mb': round(os.path.getsize(mp4) / 1e6, 2), 'jpg': os.path.exists(jpg)}, ''


idx, bad = {}, []
with ThreadPoolExecutor(max_workers=4) as ex:
    for no, info, err in ex.map(job, E):
        if info:
            idx[str(no)] = info
            print(no, info, flush=True)
        else:
            bad.append(no)
            print('FAIL', no, err, flush=True)
pub = {k: {'d': v['d'], 'w': v['w'], 'h': v['h']} for k, v in sorted(idx.items(), key=lambda kv: int(kv[0]))}
io.open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8').write(json.dumps(pub, ensure_ascii=False, separators=(',', ':')))
print('DONE', len(idx), 'ok', len(bad), 'fail', bad, 'total MB', round(sum(v['mb'] for v in idx.values()), 1))
