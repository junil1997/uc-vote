# 칸마다 붙는 "원본 보기" 자료 만들기: docs/media/f/NN.pdf (내려받기용) + docs/media/f/NN/pXX.jpg (화면에서 넘겨 보기용) + index.json
#   python tools/make_entry_files.py
# 원본 목록은 tools/files.json (공식 목록의 원래 번호 → src_dir 안의 PDF 이름. 여러 개면 목록으로 적고, 차례로 이어 붙인다).
# 학번은 투표 본인 확인에 쓰이므로 올리기 전에 지운다(글자째 삭제). 지운 뒤에도 남아 있으면 멈춘다.
# 개인 연락처는 files.json 의 remove_values_of 로 지우고, 연락처처럼 보이는 글자가 남으면 알려 준다.
# 사진으로 박힌 글자는 찾지 못한다 → files.json 의 cover 에 가릴 자리를 적는다(사진의 그 자리까지 지운다). 글자가 없는 쪽이 있으면 알려 준다(눈으로 확인).
# 매번 docs/media/f 를 통째로 다시 만든다 → 번호가 바뀌면 다시 실행하면 된다. 끝나면 docs/config.json 의 ENTRY_FILES_V 를 올린다.
import io, json, os, re, shutil, sys, time
from collections import Counter
import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'media', 'f')
CFG = json.load(io.open(os.path.join(ROOT, 'tools', 'files.json'), encoding='utf-8'))
X = json.load(io.open(os.path.join(ROOT, 'tools', 'exclude.json'), encoding='utf-8'))
OFFICIAL = r'D:\hf_work\uc_official\entries.json'
ID_RE = re.compile(CFG.get('id_pattern') or r'(?<!\d)2[0-9]{6}(?!\d)')   # 학번: 2로 시작하는 7자리
CONTACT_RE = re.compile(r'[A-Za-z0-9_.+-]+@[A-Za-z0-9-]+[.][A-Za-z0-9.]+|(?<![0-9])(?:[+]?82[ -]?1[0-9]|01[0-9])[ -]?[0-9]{3,4}[ -]?[0-9]{4}(?![0-9])')
PAGE_W = int(CFG.get('page_width') or 1600)
JPG_Q = int(CFG.get('jpg_quality') or 72)
KEEP = CFG.get('keep_numbers', [])
LEFT = ' ' + chr(0xA0) + '-' + chr(0x2013) + chr(0x2014) + chr(0xB7) + chr(0x2022) + '(:|,'   # 학번 바로 앞에 붙어 있으면 함께 지우는 글자
LABEL = re.compile(r'(student\s*id|id|학번)\s*$', re.I)   # 학번 앞의 항목 이름

# 원래 번호 → 투표 화면 번호
J = json.load(io.open(OFFICIAL, encoding='utf-8-sig'))
nos = [int(e['no']) for e in (J if isinstance(J, list) else J['entries'])]
skip = set(int(n) for n in X.get('exclude', [])); after = {int(k): int(v) for k, v in (X.get('after') or {}).items()}
order = lambda n: (after[n], 1, n) if n in after else (n, 0, 0)
keep = sorted((n for n in nos if n not in skip), key=order)
VNO = {n: (k if X.get('renumber') else n) for k, n in enumerate(keep, 1)}


def lines_of(pg):
    """쪽의 글자를 줄 단위로: [(글, [글자 상자…])]"""
    out = []
    for b in pg.get_text('rawdict')['blocks']:
        for l in b.get('lines', []):
            ch = [c for s in l['spans'] for c in s['chars']]
            if ch: out.append((''.join(c['c'] for c in ch), [pymupdf.Rect(c['bbox']) for c in ch]))
    return out


def tight(r, w0, w1):
    """지울 상자를 조금 줄인다. 상자에 닿기만 해도 글자가 지워지므로, 바로 옆 글자나 위아래 줄이 함께 지워지지 않게 한다."""
    r = pymupdf.Rect(r); cy = (r.y0 + r.y1) / 2; hh = r.height * 0.25
    return pymupdf.Rect(r.x0 + min(1.0, w0 * 0.25), cy - hh, r.x1 - min(1.0, w1 * 0.25), cy + hh)


def letters(s):
    return Counter(c for c in s if not c.isspace())


def redact_ids(pg, gone):
    """학번과, 바로 붙어 있는 괄호·붙임표·'Student ID:' 같은 항목 이름까지 지운다. 지운 개수를 돌려주고, 지운 글은 gone 에 담는다."""
    n = 0
    for text, boxes in lines_of(pg):
        for m in ID_RE.finditer(text):
            if any(m.group(0) in s for s in KEEP): continue
            a, b = m.start(), m.end()
            while a > 0 and text[a - 1] in LEFT: a -= 1
            lab = LABEL.search(text[:a])
            if lab: a = lab.start()
            while a > 0 and text[a - 1] in LEFT: a -= 1
            while b < len(text) and text[b] in ')': b += 1
            r = pymupdf.Rect(boxes[a])
            for box in boxes[a:b]: r |= box
            pg.add_redact_annot(tight(r, boxes[a].width, boxes[b - 1].width), fill=None); n += 1
            gone.append(text[a:b])
    return n


def clean(key, name):
    """원본 하나를 열어 학번·연락처를 지우고 큰 사진을 줄인 문서를 돌려준다."""
    src = os.path.join(CFG.get('src_dir') or '', name)
    d = pymupdf.open(src); removed = 0; notext = []
    for pg in d:
        before = letters(pg.get_text()); gone = []
        k = redact_ids(pg, gone)
        for label in CFG.get('remove_values_of', {}).get(key, []):   # 항목 이름 오른쪽의 값 지우기(개인 연락처 등)
            for r in pg.search_for(label):
                ws = [w for w in pg.get_text('words') if r.y0 < (w[1] + w[3]) / 2 < r.y1 and w[0] >= r.x1 - 1]
                for w in ws:
                    pg.add_redact_annot(tight(pymupdf.Rect(w[:4]), 4, 4), fill=None); gone.append(w[4])
                k += 1 if ws else 0
        if k:
            pg.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
            want = before - letters(''.join(gone)); now = letters(pg.get_text())   # 지우려던 글자만 지워졌는지 확인
            if now != want:
                print('   ※ 지운 글자가 계획과 다름 %s %d쪽: 더 지워짐 %s / 덜 지워짐 %s' % (name, pg.number + 1, dict(want - now), dict(now - want)))
        removed += k
        if not pg.get_text().strip(): notext.append(pg.number + 1)
    for c in CFG.get('cover', {}).get(key, []):   # 사진 속 글자 가리기: [파일 이름, 쪽, x0, y0, x1, y1(쪽 크기에 대한 비율), [r, g, b](0~1)]
        if c[0] != name: continue
        pg = d[c[1] - 1]; R = pg.rect   # 덮기만 하면 밑의 사진이 파일에 그대로 남으므로, 사진의 그 자리 화소까지 지우고 색을 칠한다
        pg.add_redact_annot(pymupdf.Rect(R.x0 + c[2] * R.width, R.y0 + c[3] * R.height, R.x0 + c[4] * R.width, R.y0 + c[5] * R.height), fill=c[6])
        pg.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_PIXELS, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
        removed += 1
    left = [(pg.number + 1, m.group(0)) for pg in d for m in ID_RE.finditer(pg.get_text()) if not any(m.group(0) in s for s in KEEP)]
    assert not left, ('학번이 남아 있음', src, left)
    for pg in d:   # 남아 있는 연락처 모양 글자는 알려 준다(지울지 사람이 판단)
        for m in CONTACT_RE.finditer(pg.get_text()): print('   ※ 연락처로 보이는 글자 %s %s쪽: %s…' % (name, pg.number + 1, m.group(0)[:5]))
    if notext: print('   ※ 글자가 없는 쪽(사진 속 학번은 눈으로 확인) %s: %s' % (name, notext))
    if os.path.getsize(src) > 6e6:   # 큰 파일은 사진 해상도를 낮춘다(휴대폰에서 받기 쉽게). 쪽 폭 기준 약 1800화소
        dpi = max(72, round(1800 / (d[0].rect.width / 72)))
        d.rewrite_images(dpi_threshold=round(dpi * 1.2), dpi_target=dpi, quality=72)
    d.set_metadata({})   # 작성자 이름 등 문서 정보 삭제
    try: d.del_xml_metadata()
    except Exception: pass
    buf = d.tobytes(garbage=4, deflate=True, clean=True); d.close()   # 한 번 저장했다가 다시 연다(줄인 사진이 든 문서를 바로 이어 붙이면 오류가 난다)
    return buf, removed, os.path.getsize(src)


if os.path.isdir(OUT): shutil.rmtree(OUT)
os.makedirs(OUT)
index = {}; total = 0
for key, names in sorted(CFG['files'].items(), key=lambda kv: VNO.get(int(kv[0]), 0)):
    n = int(key)
    if n not in VNO: print('건너뜀(투표 화면에 없는 번호)', n); continue
    v = VNO[n]; nn = '%02d' % v
    names = names if isinstance(names, list) else [names]
    removed = 0; size0 = 0; bufs = []
    for name in names:
        buf, r, s = clean(key, name); removed += r; size0 += s; bufs.append(buf)
    pdf = os.path.join(OUT, nn + '.pdf')
    out = pymupdf.open()   # 빈 문서에 차례로 옮겨 담는다(여러 원본 잇기 + 원본의 문서 정보가 따라오지 않게)
    for buf in bufs:
        d = pymupdf.open('pdf', buf); out.insert_pdf(d); d.close()
    out.set_metadata({})
    out.save(pdf, garbage=4, deflate=True); out.close()
    d = pymupdf.open(pdf)
    info = {k: v for k, v in d.metadata.items() if k in ('title', 'author', 'subject', 'keywords', 'creator') and v}
    assert not info, ('문서 정보가 남아 있음', pdf, info)
    os.makedirs(os.path.join(OUT, nn))
    w = h = 0
    for pg in d:   # 넘겨 보기용 쪽 이미지
        z = PAGE_W / pg.rect.width
        pm = pg.get_pixmap(matrix=pymupdf.Matrix(z, z), alpha=False)
        pm.save(os.path.join(OUT, nn, 'p%02d.jpg' % (pg.number + 1)), jpg_quality=JPG_Q)
        if pg.number == 0: w, h = pm.width, pm.height
    jpg = sum(os.path.getsize(os.path.join(OUT, nn, f)) for f in os.listdir(os.path.join(OUT, nn)))
    index[str(v)] = {'p': len(d), 'w': w, 'h': h, 'mb': round(os.path.getsize(pdf) / 1048576, 1)}
    total += jpg + os.path.getsize(pdf)
    print('%s번(원래 %d) %d쪽 · PDF %.1f→%.1f MB · 쪽 이미지 %.1f MB · 지운 곳 %d개 · %s' % (
        nn, n, len(d), size0 / 1048576, os.path.getsize(pdf) / 1048576, jpg / 1048576, removed, ' + '.join(names)))
    d.close()
io.open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8', newline='\n').write(json.dumps(index, ensure_ascii=False) + '\n')

cp = os.path.join(ROOT, 'docs', 'config.json')
c = json.load(io.open(cp, encoding='utf-8'))
c['ENTRY_FILES'] = 'media/f/'; c['ENTRY_FILES_V'] = str(int(time.time()))
io.open(cp, 'w', encoding='utf-8', newline='\n').write(json.dumps(c, ensure_ascii=False, indent=2) + '\n')
print('성과물', len(index), '편 · 전체 %.1f MB' % (total / 1048576))
