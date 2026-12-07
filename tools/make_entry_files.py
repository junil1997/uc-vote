# 칸마다 붙는 "원본 보기" 자료 만들기: docs/media/f/NN.pdf (내려받기용) + docs/media/f/NN/pXX.jpg (화면에서 넘겨 보기용) + index.json
#   python tools/make_entry_files.py
# 원본 목록은 tools/files.json (공식 목록의 원래 번호 → src_dir 안의 PDF 이름). 번호는 make_entries.py 와 같은 규칙으로 투표 화면 번호로 바꾼다.
# 학번은 투표 본인 확인에 쓰이므로 올리기 전에 지운다(글자째 삭제). 지운 뒤에도 남아 있으면 멈춘다.
# 개인 연락처는 files.json 의 remove_values_of 로 지우고, 연락처처럼 보이는 글자가 남으면 알려 준다.
# 매번 docs/media/f 를 통째로 다시 만든다 → 번호가 바뀌면 다시 실행하면 된다. 끝나면 docs/config.json 의 ENTRY_FILES_V 를 올린다.
import io, json, os, re, shutil, sys, time
import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'media', 'f')
CFG = json.load(io.open(os.path.join(ROOT, 'tools', 'files.json'), encoding='utf-8'))
X = json.load(io.open(os.path.join(ROOT, 'tools', 'exclude.json'), encoding='utf-8'))
OFFICIAL = r'D:\hf_work\uc_official\entries.json'
ID_RE = re.compile(CFG.get('id_pattern') or r'(?<!\d)2[0-9]{6}(?!\d)')   # 학번: 2로 시작하는 7자리
CONTACT_RE = re.compile(r'[A-Za-z0-9_.+-]+@[A-Za-z0-9-]+[.][A-Za-z0-9.]+|(?<![0-9])(?:[+]?82[ -]?1[0-9]|01[0-9])[ -]?[0-9]{3,4}[ -]?[0-9]{4}(?![0-9])')
PAGE_W = int(CFG.get('page_width') or 1600)

# 원래 번호 → 투표 화면 번호
J = json.load(io.open(OFFICIAL, encoding='utf-8-sig'))
nos = [int(e['no']) for e in (J if isinstance(J, list) else J['entries'])]
skip = set(int(n) for n in X.get('exclude', [])); after = {int(k): int(v) for k, v in (X.get('after') or {}).items()}
order = lambda n: (after[n], 1, n) if n in after else (n, 0, 0)
keep = sorted((n for n in nos if n not in skip), key=order)
VNO = {n: (k if X.get('renumber') else n) for k, n in enumerate(keep, 1)}

if os.path.isdir(OUT): shutil.rmtree(OUT)
os.makedirs(OUT)
index = {}
for key, src in sorted(CFG['files'].items(), key=lambda kv: VNO.get(int(kv[0]), 0)):
    n = int(key)
    if n not in VNO: print('건너뜀(투표 화면에 없는 번호)', n); continue
    v = VNO[n]; nn = '%02d' % v
    src = os.path.join(CFG.get('src_dir') or '', src)
    d = pymupdf.open(src)
    removed = []
    for pg in d:   # 학번 지우기
        hits = set(m.group(0) for m in ID_RE.finditer(pg.get_text()))
        hits = [h for h in hits if not any(h in s for s in CFG.get('keep_numbers', []))]
        words = pg.get_text('words') if hits else []
        for h in hits:
            for r in pg.search_for(h):
                pg.add_redact_annot(r, fill=None); removed.append((pg.number + 1, h))
                for w in words:   # 학번 바로 앞에 붙은 가운뎃점도 함께 지운다("이름 · 학번" → "이름")
                    if w[4] in ('·', '•', '|', '-') and r.y0 < (w[1] + w[3]) / 2 < r.y1 and 0 <= r.x0 - w[2] < 40:
                        pg.add_redact_annot(pymupdf.Rect(w[:4]), fill=None)
        for label in CFG.get('remove_values_of', {}).get(key, []):   # 항목 이름 오른쪽의 값 지우기(개인 연락처 등)
            for r in pg.search_for(label):
                ws = [w for w in pg.get_text('words') if r.y0 < (w[1] + w[3]) / 2 < r.y1 and w[0] >= r.x1 - 1]
                for w in ws: pg.add_redact_annot(pymupdf.Rect(w[:4]), fill=None)
                if ws: removed.append((pg.number + 1, label)); hits = hits or [label]
        if hits: pg.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
    left = [(pg.number + 1, m.group(0)) for pg in d for m in ID_RE.finditer(pg.get_text())
            if not any(m.group(0) in s for s in CFG.get('keep_numbers', []))]
    assert not left, ('학번이 남아 있음', src, left)
    for pg in d:   # 남아 있는 연락처 모양 글자는 알려 준다(지울지 사람이 판단)
        for m in CONTACT_RE.finditer(pg.get_text()): print('   ※ 연락처로 보이는 글자 %s쪽: %s' % (pg.number + 1, m.group(0)))
    d.set_metadata({})   # 작성자 이름 등 문서 정보 삭제
    try: d.del_xml_metadata()
    except Exception: pass
    if os.path.getsize(src) > 6e6:   # 큰 파일은 사진 해상도를 낮춘다(휴대폰에서 받기 쉽게)
        d.rewrite_images(dpi_threshold=130, dpi_target=110, quality=72)
    pdf = os.path.join(OUT, nn + '.pdf')
    d.save(pdf, garbage=4, deflate=True, clean=True)
    d.close()
    d = pymupdf.open(pdf)
    os.makedirs(os.path.join(OUT, nn))
    w = h = 0
    for pg in d:   # 넘겨 보기용 쪽 이미지
        z = PAGE_W / pg.rect.width
        pm = pg.get_pixmap(matrix=pymupdf.Matrix(z, z), alpha=False)
        pm.save(os.path.join(OUT, nn, 'p%02d.jpg' % (pg.number + 1)), jpg_quality=74)
        if pg.number == 0: w, h = pm.width, pm.height
    jpg = sum(os.path.getsize(os.path.join(OUT, nn, f)) for f in os.listdir(os.path.join(OUT, nn)))
    index[str(v)] = {'p': len(d), 'w': w, 'h': h, 'mb': round(os.path.getsize(pdf) / 1048576, 1)}
    print('%s번(원래 %d) %d쪽 · PDF %.1f→%.1f MB · 쪽 이미지 %.1f MB · 지운 곳 %d개(쪽 %s)' % (
        nn, n, len(d), os.path.getsize(src) / 1048576, os.path.getsize(pdf) / 1048576, jpg / 1048576, len(removed), sorted(set(p for p, _ in removed))))
    d.close()
io.open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8', newline='\n').write(json.dumps(index, ensure_ascii=False) + '\n')

cp = os.path.join(ROOT, 'docs', 'config.json')
c = json.load(io.open(cp, encoding='utf-8'))
c['ENTRY_FILES'] = 'media/f/'; c['ENTRY_FILES_V'] = str(int(time.time()))
io.open(cp, 'w', encoding='utf-8', newline='\n').write(json.dumps(c, ensure_ascii=False, indent=2) + '\n')
print('index', index)
