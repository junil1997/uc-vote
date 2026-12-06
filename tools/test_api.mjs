// 투표 API 동작 점검 (로컬 `wrangler dev` 또는 배포된 서버)
//   node tools/test_api.mjs [API 주소]      기본값 http://127.0.0.1:8787
// 주의: 실제 투표 기록을 남긴다. 운영 서버에는 쓰지 말 것(로컬 전용). 관리자 키는 worker/.dev.vars(로컬 시험용)에서 읽는다.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const API = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/+$/, '');
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(API) && !process.argv.includes('--force')) {
  console.error('로컬 주소가 아닙니다. 운영 서버에 시험 표를 넣지 않도록 중단합니다. (--force 로 무시)'); process.exit(2);
}
// 로컬 서버는 worker/.dev.vars 의 시험용 키를 쓴다 (운영 키는 secrets.local.json 에만 있고 여기서는 쓰지 않는다)
const KEY = (fs.readFileSync(path.join(ROOT, 'worker', '.dev.vars'), 'utf8').match(/^ADMIN_KEY="?([^"
]+)/m) || [])[1];
const tag = String(Date.now()).slice(-6);               // 실행할 때마다 다른 시험 학번
const sid = n => `9${tag}${n}`;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const post = (body, headers = {}) => fetch(API + '/api/vote', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  .then(async r => ({ status: r.status, j: await r.json().catch(() => ({})), h: r.headers }));
const admin = (p, key = KEY) => fetch(API + p, { headers: key ? { Authorization: 'Bearer ' + key } : {} });

const st = await (await fetch(API + '/api/status')).json();
ok('status: 열림', st.ok && st.state === 'open' && st.configured, JSON.stringify(st));
const before = await (await admin('/api/admin/results')).json();

let r = await post({ studentId: sid(1), name: '시험 일', choices: [3, 1, 2], device: 'aaaaaaaa-0000-4000-8000-000000000001' });
ok('정상 투표 200', r.status === 200 && r.j.ok && r.j.choices.join() === '1,2,3', JSON.stringify(r.j));
r = await post({ studentId: sid(1), name: '시험 일', choices: [4] });
ok('같은 학번 재투표 409 ALREADY_VOTED', r.status === 409 && r.j.code === 'ALREADY_VOTED');
r = await post({ studentId: ` ${sid(1).slice(0, 3)}-${sid(1).slice(3)} `, name: '다른 이름', choices: [5] });
ok('공백·하이픈 섞어도 같은 학번으로 409', r.status === 409 && r.j.code === 'ALREADY_VOTED');
r = await post({ studentId: sid(2), name: 'Test Two', choices: [7] });
ok('1개만 골라도 200', r.status === 200);

for (const [name, body, code] of [
  ['학번 누락', { name: '가나', choices: [1] }, 'BAD_ID'],
  ['학번 너무 짧음', { studentId: '123', name: '가나', choices: [1] }, 'BAD_ID'],
  ['학번에 숫자 없음', { studentId: 'ABCDEFG', name: '가나', choices: [1] }, 'BAD_ID'],
  ['이름 누락', { studentId: sid(3), name: ' ', choices: [1] }, 'BAD_NAME'],
  ['선택 없음', { studentId: sid(3), name: '가나', choices: [] }, 'BAD_CHOICES'],
  ['4개 선택', { studentId: sid(3), name: '가나', choices: [1, 2, 3, 4] }, 'BAD_CHOICES'],
  ['같은 번호 중복', { studentId: sid(3), name: '가나', choices: [1, 1, 2] }, 'BAD_CHOICES'],
  ['없는 번호', { studentId: sid(3), name: '가나', choices: [1, 9999] }, 'BAD_CHOICES'],
  ['번호가 숫자가 아님', { studentId: sid(3), name: '가나', choices: ['1; DROP TABLE ballots'] }, 'BAD_CHOICES'],
]) { r = await post(body); ok(`거절: ${name} → 400 ${code}`, r.status === 400 && r.j.code === code, r.status + ' ' + r.j.code); }
r = await post('{broken');
ok('깨진 JSON 400', r.status === 400 && r.j.code === 'BAD_REQUEST');
r = await post({ studentId: sid(3), name: '가나', choices: [1] });
ok('거절됐던 학번은 기록되지 않아 정상 투표 가능', r.status === 200);

const many = await Promise.all(Array.from({ length: 12 }, () => post({ studentId: sid(4), name: '동시 누름', choices: [10, 11] })));
const wins = many.filter(x => x.status === 200).length, dup = many.filter(x => x.status === 409).length;
ok('같은 학번 12건 동시 요청 → 1건만 기록', wins === 1 && dup === 11, `200×${wins}, 409×${dup}`);

r = await post({ studentId: sid(5), name: '남의 사이트', choices: [1] }, { Origin: 'https://evil.example' });
ok('허용되지 않은 사이트에서 온 요청 403', r.status === 403 && r.j.code === 'ORIGIN_NOT_ALLOWED');
r = await post({ studentId: sid(6), name: '깃허브 페이지', choices: [68] }, { Origin: 'https://junil1997.github.io' });
ok('투표 화면 주소(GitHub Pages)에서 온 요청 200 + CORS 헤더', r.status === 200 && r.h.get('access-control-allow-origin') === 'https://junil1997.github.io');

ok('관리자: 키 없음 401', (await admin('/api/admin/results', '')).status === 401);
ok('관리자: 틀린 키 401', (await admin('/api/admin/results', 'x'.repeat(43))).status === 401);
const after = await (await admin('/api/admin/results')).json();
const diff = no => (after.tallies.find(x => x.no === no)?.votes || 0) - (before.tallies.find(x => x.no === no)?.votes || 0);
ok('집계: 투표자 +5', after.totalVoters - before.totalVoters === 5, `${before.totalVoters} → ${after.totalVoters}`);
ok('집계: 득표 +8 (3+1+1+2+1)', after.totalVotes - before.totalVotes === 8, `${before.totalVotes} → ${after.totalVotes}`);
ok('집계: 1번 +2, 7번 +1, 10번 +1, 68번 +1, 4번 0', diff(1) === 2 && diff(7) === 1 && diff(10) === 1 && diff(68) === 1 && diff(4) === 0);

let c = await admin('/api/admin/export.csv');
const bytes = new Uint8Array(await c.arrayBuffer());            // text() 는 BOM 을 떼어 버리므로 바이트로 확인
let text = new TextDecoder().decode(bytes);
ok('집계 CSV: BOM(엑셀 한글)·머리글·68건', c.status === 200 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF && text.includes('순위,번호,득표수') && text.split('\r\n').length >= 70, text.split('\r\n').length + ' lines');
c = await admin('/api/admin/export.csv?type=ballots'); text = await c.text();
ok('원장 CSV: 원래 학번이 들어 있지 않음', c.status === 200 && text.includes('시험 일') && !text.includes(sid(1)));
ok('CSV: 키 없이는 401', (await admin('/api/admin/export.csv', '')).status === 401);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
