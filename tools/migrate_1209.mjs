// 한 번 쓰는 스크립트 (2026-12-09): 서용한·이학근 공동수업을 5번에 넣은 데 맞춰 운영 DB 의 번호를 옮긴다.
//   node tools/migrate_1209.mjs <기준 시각 ISO>      기준 시각 전에 기록된 것만 옮긴다(그 뒤 기록은 이미 새 번호)
// 옛 번호 → 새 번호: 5~60 → +1. 좋아요·조회·댓글·투표(choices). 집계 표(like_counts, view_counts)는 다시 센다.
// 같은 기기가 기준 시각 뒤에 같은 성과물(새 번호)을 이미 누른 경우에는 옛 기록이 겹치므로 옛 기록을 지운다(같은 좋아요·조회 1건).
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const T = process.argv[2];
if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(T || '')) { console.error('기준 시각(예: 2026-12-09T07:30:00.000Z)을 주세요'); process.exit(2); }
const LO = 5, HI = 60, MAX_NEW = 61;
const env = { ...process.env, npm_config_cache: process.env.npm_config_cache || 'D:\hf_work\.npm_cache' };
const d1 = sql => {
  const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'uc-vote', '--remote', '--json', '--command', sql], { cwd: path.join(ROOT, 'worker'), encoding: 'utf8', shell: true, env });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
  return JSON.parse(r.stdout.slice(r.stdout.indexOf('[')));
};
const q = s => '"' + s.replace(/"/g, '\\"') + '"';
const run = sql => d1(q(sql));
const COUNTS = `SELECT (SELECT COUNT(*) FROM likes) l, (SELECT COALESCE(SUM(n),0) FROM like_counts) lc, (SELECT COUNT(*) FROM views) v, (SELECT COALESCE(SUM(n),0) FROM view_counts) vc, (SELECT COUNT(*) FROM comments) c, (SELECT COUNT(*) FROM ballots) b, (SELECT COUNT(*) FROM likes WHERE entry_no > ${MAX_NEW}) x1, (SELECT COUNT(*) FROM views WHERE entry_no > ${MAX_NEW}) x2, (SELECT COUNT(*) FROM comments WHERE entry_no > ${MAX_NEW}) x3`;

// 1) 옮기기 전 상태
const before = run(COUNTS)[0].results[0];
console.log('before', JSON.stringify(before));
if (before.x1 || before.x2 || before.x3) { console.error(`${MAX_NEW}번보다 큰 번호가 이미 있습니다. 멈춥니다.`); process.exit(1); }

// 2) 좋아요·조회·댓글: 먼저 1000번대로 올려 두고(겹침 방지) 새 번호로 내린다
for (const t of ['likes', 'views', 'comments']) {
  const res = run(`UPDATE ${t} SET entry_no = entry_no + 1001 WHERE entry_no BETWEEN ${LO} AND ${HI} AND created_at < '${T}'; ` +
                  `UPDATE OR IGNORE ${t} SET entry_no = entry_no - 1000 WHERE entry_no >= 1000; ` +
                  `DELETE FROM ${t} WHERE entry_no >= 1000`);
  console.log(t, 'moved / settled / dropped as duplicate:', res.map(x => x.meta.changes).join(' / '));
}
// 3) 집계 표 다시 세기
run('DELETE FROM like_counts; INSERT INTO like_counts (entry_no, n) SELECT entry_no, COUNT(*) FROM likes GROUP BY entry_no; ' +
    'DELETE FROM view_counts; INSERT INTO view_counts (entry_no, n) SELECT entry_no, COUNT(*) FROM views GROUP BY entry_no');
// 4) 투표: choices(JSON 배열)
const rows = run(`SELECT id_hash, choices FROM ballots WHERE created_at < '${T}'`)[0].results;
let changed = 0;
for (const r of rows) {
  const a = JSON.parse(r.choices), b = a.map(n => (n >= LO && n <= HI ? n + 1 : n));
  if (JSON.stringify(a) === JSON.stringify(b)) continue;
  if (!/^[0-9a-f]+$/i.test(r.id_hash)) { console.error('id_hash 형식이 다릅니다'); process.exit(1); }
  const res = run(`UPDATE ballots SET choices = '${JSON.stringify(b)}' WHERE id_hash = '${r.id_hash}' AND choices = '${r.choices}'`);
  if (res[0].meta.changes !== 1) { console.error('투표 1건을 옮기지 못했습니다:', r.choices); process.exit(1); }
  changed++; console.log('ballot', r.choices, '→', JSON.stringify(b));
}
console.log('ballots', rows.length, 'rows,', changed, 'changed');
const after = run(COUNTS)[0].results[0];
console.log('after', JSON.stringify(after));
