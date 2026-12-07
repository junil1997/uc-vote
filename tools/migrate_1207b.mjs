// 한 번 쓰는 스크립트 (2026-12-07): 서수지 교수 추가 3팀을 58~60 → 18~20 으로 옮긴 데 맞춰 운영 DB 의 번호를 옮긴다.
//   node tools/migrate_1207b.mjs <기준 시각 ISO>      기준 시각 전에 기록된 것만 옮긴다(그 뒤 기록은 이미 새 번호)
// 옛 번호 → 새 번호: 18~57 → +3, 58~60 → 18~20. 좋아요·조회·댓글·투표(choices). 집계 표(like_counts, view_counts)는 다시 센다.
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const T = process.argv[2];
if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(T || '')) { console.error('기준 시각(예: 2026-12-07T05:00:00.000Z)을 주세요'); process.exit(2); }
const MAP = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'renumber_map_1207b.json'), 'utf8'));
const d1 = sql => {
  const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'uc-vote', '--remote', '--json', '--command', sql], { cwd: path.join(ROOT, 'worker'), encoding: 'utf8', shell: true });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
  return JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
};
const q = s => '"' + s.replace(/"/g, '\\"') + '"';
const run = sql => d1(q(sql));

// 1) 옮기기 전 상태
const before = run('SELECT (SELECT COUNT(*) FROM likes) l, (SELECT COALESCE(SUM(n),0) FROM like_counts) lc, (SELECT COUNT(*) FROM views) v, (SELECT COALESCE(SUM(n),0) FROM view_counts) vc, (SELECT COUNT(*) FROM comments) c, (SELECT COUNT(*) FROM ballots) b')[0].results[0];
console.log('before', JSON.stringify(before));
if (before.l !== before.lc || before.v !== before.vc) { console.error('집계 표와 원장 수가 다릅니다. 멈춥니다.'); process.exit(1); }

// 2) 좋아요·조회·댓글
for (const t of ['likes', 'views', 'comments']) {
  const res = run(`UPDATE ${t} SET entry_no = entry_no + 1003 WHERE entry_no BETWEEN 18 AND 57 AND created_at < '${T}'; ` +
                  `UPDATE ${t} SET entry_no = entry_no + 960 WHERE entry_no BETWEEN 58 AND 60 AND created_at < '${T}'; ` +
                  `UPDATE ${t} SET entry_no = entry_no - 1000 WHERE entry_no >= 1000`);
  console.log(t, res.map(x => x.meta.changes).join(' / '));
}
// 3) 집계 표 다시 세기
run('DELETE FROM like_counts; INSERT INTO like_counts (entry_no, n) SELECT entry_no, COUNT(*) FROM likes GROUP BY entry_no; ' +
    'DELETE FROM view_counts; INSERT INTO view_counts (entry_no, n) SELECT entry_no, COUNT(*) FROM views GROUP BY entry_no');
// 4) 투표: choices(JSON 배열)
const rows = run(`SELECT id_hash, choices FROM ballots WHERE created_at < '${T}'`)[0].results;
let changed = 0;
for (const r of rows) {
  const a = JSON.parse(r.choices), b = a.map(n => MAP[String(n)] ?? n);
  if (JSON.stringify(a) === JSON.stringify(b)) continue;
  if (!/^[0-9a-f]+$/i.test(r.id_hash)) { console.error('id_hash 형식이 다릅니다'); process.exit(1); }
  run(`UPDATE ballots SET choices = '${JSON.stringify(b)}' WHERE id_hash = '${r.id_hash}' AND choices = '${r.choices}'`);
  changed++; console.log('ballot', r.choices, '→', JSON.stringify(b));
}
console.log('ballots', rows.length, 'rows,', changed, 'changed');
const after = run('SELECT (SELECT COUNT(*) FROM likes) l, (SELECT COALESCE(SUM(n),0) FROM like_counts) lc, (SELECT COUNT(*) FROM views) v, (SELECT COALESCE(SUM(n),0) FROM view_counts) vc, (SELECT COUNT(*) FROM comments) c, (SELECT COUNT(*) FROM ballots) b, (SELECT COUNT(*) FROM likes WHERE entry_no > 60) x1, (SELECT COUNT(*) FROM views WHERE entry_no > 60) x2')[0].results[0];
console.log('after', JSON.stringify(after));
