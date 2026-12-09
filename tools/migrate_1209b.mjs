// 한 번 쓰는 스크립트 (2026-12-09 두 번째): 공동수업 5번을 팀별 5칸(5~9번)으로 나누고 Nate 교수 추가 학생을 30번에 넣은 데 맞춰 운영 DB 의 번호를 옮긴다.
//   node tools/migrate_1209b.mjs <기준 시각 ISO>      기준 시각 전에 기록된 것만 옮긴다(그 뒤 기록은 이미 새 번호)
// 옛 번호 → 새 번호: 6~25 → +4, 26~61 → +5. 옛 5번(묶음 한 칸)은 어느 팀 것인지 알 수 없어 좋아요·조회·댓글을 지운다(투표에 들어 있으면 멈춘다).
// 좋아요·조회·댓글·투표(choices). 집계 표(like_counts, view_counts)는 다시 센다.
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const T = process.argv[2];
if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(T || '')) { console.error('기준 시각(예: 2026-12-09T09:30:00.000Z)을 주세요'); process.exit(2); }
const MAX_OLD = 61, MAX_NEW = 66;
const map = n => (n < 5 ? n : n === 5 ? null : n <= 25 ? n + 4 : n + 5);
const env = { ...process.env, npm_config_cache: process.env.npm_config_cache || 'D:\\hf_work\\.npm_cache' };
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
// 투표에 옛 5번이 들어 있으면 사람이 정해야 한다
const rows = run(`SELECT id_hash, choices FROM ballots WHERE created_at < '${T}'`)[0].results;
const with5 = rows.filter(r => JSON.parse(r.choices).includes(5));
if (with5.length) { console.error(`옛 5번(묶음 칸)이 든 투표가 ${with5.length}건 있습니다. 어떻게 옮길지 정한 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.`); process.exit(1); }

// 2) 좋아요·조회·댓글: 옛 5번은 지우고, 나머지는 먼저 1000번대로 올려 두고(겹침 방지) 새 번호로 내린다
for (const t of ['likes', 'views', 'comments']) {
  const res = run(`DELETE FROM ${t} WHERE entry_no = 5 AND created_at < '${T}'; ` +
                  `UPDATE ${t} SET entry_no = entry_no + 1005 WHERE entry_no BETWEEN 26 AND ${MAX_OLD} AND created_at < '${T}'; ` +
                  `UPDATE ${t} SET entry_no = entry_no + 1004 WHERE entry_no BETWEEN 6 AND 25 AND created_at < '${T}'; ` +
                  `UPDATE OR IGNORE ${t} SET entry_no = entry_no - 1000 WHERE entry_no >= 1000; ` +
                  `DELETE FROM ${t} WHERE entry_no >= 1000`);
  console.log(t, 'old 5 removed / 26~61 moved / 6~25 moved / settled / dropped as duplicate:', res.map(x => x.meta.changes).join(' / '));
}
// 3) 집계 표 다시 세기
run('DELETE FROM like_counts; INSERT INTO like_counts (entry_no, n) SELECT entry_no, COUNT(*) FROM likes GROUP BY entry_no; ' +
    'DELETE FROM view_counts; INSERT INTO view_counts (entry_no, n) SELECT entry_no, COUNT(*) FROM views GROUP BY entry_no');
// 4) 투표: choices(JSON 배열)
let changed = 0;
for (const r of rows) {
  const a = JSON.parse(r.choices), b = a.map(map);
  if (JSON.stringify(a) === JSON.stringify(b)) continue;
  if (!/^[0-9a-f]+$/i.test(r.id_hash)) { console.error('id_hash 형식이 다릅니다'); process.exit(1); }
  const res = run(`UPDATE ballots SET choices = '${JSON.stringify(b)}' WHERE id_hash = '${r.id_hash}' AND choices = '${r.choices}'`);
  if (res[0].meta.changes !== 1) { console.error('투표 1건을 옮기지 못했습니다:', r.choices); process.exit(1); }
  changed++; console.log('ballot', r.choices, '→', JSON.stringify(b));
}
console.log('ballots', rows.length, 'rows,', changed, 'changed');
const after = run(COUNTS)[0].results[0];
console.log('after', JSON.stringify(after));
