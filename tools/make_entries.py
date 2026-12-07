# 성과물 목록(docs/entries.json) 만들기
#   python tools/make_entries.py            공식 목록이 있으면 그것을, 없으면 유튜브 manifest 로 임시 목록을 만든다
#   python tools/make_entries.py <파일>     지정한 JSON 을 목록으로 쓴다
# 공식 목록:  D:\hf_work\uc_official\entries.json   (필드: no, course, who, who_en, prof, what + 선택: course_en, what_en, prof_en)
# 임시 목록:  D:\hf_work\uc_yt\manifest.json        (title "2026년 2학기 성과공유회_과목_학생or팀", desc 에 과목/지도교수/학생·팀)
import io, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'entries.json')
OFFICIAL = r'D:\hf_work\uc_official\entries.json'
MANIFEST = r'D:\hf_work\uc_yt\manifest.json'
FIELDS = ('no', 'course', 'who', 'who_en', 'prof', 'what')
EXCLUDE = os.path.join(ROOT, 'tools', 'exclude.json')   # 투표 화면에서 뺄 번호


def load(p):
    with io.open(p, encoding='utf-8-sig') as f:
        return json.load(f)


def from_official(p):
    data = load(p)
    items = data if isinstance(data, list) else data.get('entries', [])
    out = []
    for i, e in enumerate(items, 1):
        row = {'no': int(e.get('no', i))}
        for k in FIELDS[1:] + tuple(k for k in e if k not in FIELDS):   # course_en, what_en, prof_en 등 추가 필드도 그대로 둔다
            row[k] = str(e.get(k) or '').strip()
        out.append(row)
    return out


def from_manifest(p):
    out = []
    for x in sorted(load(p), key=lambda x: x['i']):
        desc = x.get('desc', '')
        get = lambda label: (re.search(r'^%s\s*:\s*(.+)$' % label, desc, re.M) or [None, ''])[1].strip()
        parts = x['title'].split('_')[1:]                      # ['과목', '학생or팀'] (과목만 있는 경우도 있다)
        course = get('과목') or (parts[0] if parts else '')
        who = get('학생·팀') or ('_'.join(parts[1:]) if len(parts) > 1 else '')
        paras = [s.strip() for s in desc.split('\n\n')[1:] if s.strip() and not s.strip().startswith('#')]
        out.append({'no': int(x['i']), 'course': course, 'who': who, 'who_en': '', 'prof': get('지도교수'),
                    'what': paras[0].replace('\n', ' ') if paras else ''})
    return out


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else (OFFICIAL if os.path.exists(OFFICIAL) else MANIFEST)
    temp = os.path.basename(src).lower().startswith('manifest')
    rows = from_manifest(src) if temp else from_official(src)
    skip, renumber, after = set(), False, {}
    if os.path.exists(EXCLUDE):
        x = load(EXCLUDE)
        skip = set(int(n) for n in x.get('exclude', [])); renumber = bool(x.get('renumber'))
        after = {int(k): int(v) for k, v in (x.get('after') or {}).items()}
    dropped = sorted(r['no'] for r in rows if r['no'] in skip)
    order = lambda n: (after[n], 1, n) if n in after else (n, 0, 0)   # after 에 적은 번호는 지정한 번호 바로 뒤
    rows = sorted((r for r in rows if r['no'] not in skip), key=lambda r: order(r['no']))
    if renumber:   # 뺀 번호 때문에 생긴 빈 번호를 없앤다: 1번부터 차례로
        for k, r in enumerate(rows, 1):
            r['no'] = k
    nos = [r['no'] for r in rows]
    if not rows:
        sys.exit('목록이 비어 있습니다: ' + src)
    if len(set(nos)) != len(nos):
        sys.exit('번호(no)가 겹칩니다: ' + ', '.join(str(n) for n in sorted(set(n for n in nos if nos.count(n) > 1))))
    if not renumber:
        rows.sort(key=lambda r: r['no'])
    with io.open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(rows, f, ensure_ascii=False, indent=1)
        f.write('\n')
    kind = '임시(manifest)' if temp else '공식'
    print('%s 목록 %d건 (번호 %d~%d) -> %s' % (kind, len(rows), min(nos), max(nos), OUT))
    print('출처:', src)
    if dropped:
        print('제외(tools/exclude.json): %d건 %s' % (len(dropped), dropped))


if __name__ == '__main__':
    main()
