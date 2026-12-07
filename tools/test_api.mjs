// 투표 API 동작 점검 (로컬 `wrangler dev` 또는 배포된 서버)
//   node tools/test_api.mjs [API 주소]      기본값 http://127.0.0.1:8787   (투표 · 좋아요 · 교수 투표 · 댓글 · 조회수)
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
const KEY = (fs.readFileSync(path.join(ROOT, 'worker', '.dev.vars'), 'utf8').match(/^ADMIN_KEY="?([^"\r\n]+)/m) || [])[1];
const tag = String(Date.now()).slice(-6);               // 실행할 때마다 다른 시험 학번
const sid = n => `9${tag}${n}`;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

// 서버가 LIST_V 를 쓰면 투표·좋아요·댓글·조회 POST 에 ?lv= 를 붙여야 한다(화면과 같게). 점검에서는 fetch 를 감싸 자동으로 붙인다.
const LIST_V = (fs.readFileSync(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8').match(/"LIST_V"\s*:\s*"([^"]*)"/) || [])[1] || '';
const rawFetch = globalThis.fetch;
globalThis.fetch = (u, o) => rawFetch(LIST_V && typeof u === 'string' && o && o.method === 'POST' && /\/api\/(vote|like|view|comment)$/.test(u) ? u + '?lv=' + LIST_V : u, o);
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
r = await post({ studentId: sid(6), name: '깃허브 페이지', choices: [60] }, { Origin: 'https://junil1997.github.io' });
ok('투표 화면 주소(GitHub Pages)에서 온 요청 200 + CORS 헤더', r.status === 200 && r.h.get('access-control-allow-origin') === 'https://junil1997.github.io');

ok('관리자: 키 없음 401', (await admin('/api/admin/results', '')).status === 401);
ok('관리자: 틀린 키 401', (await admin('/api/admin/results', 'x'.repeat(43))).status === 401);
const after = await (await admin('/api/admin/results')).json();
const diff = no => (after.tallies.find(x => x.no === no)?.votes || 0) - (before.tallies.find(x => x.no === no)?.votes || 0);
ok('집계: 투표자 +5', after.totalVoters - before.totalVoters === 5, `${before.totalVoters} → ${after.totalVoters}`);
ok('집계: 득표 +8 (3+1+1+2+1)', after.totalVotes - before.totalVotes === 8, `${before.totalVotes} → ${after.totalVotes}`);
ok('집계: 1번 +2, 7번 +1, 10번 +1, 60번 +1, 4번 0', diff(1) === 2 && diff(7) === 1 && diff(10) === 1 && diff(60) === 1 && diff(4) === 0);

let c = await admin('/api/admin/export.csv');
const bytes = new Uint8Array(await c.arrayBuffer());            // text() 는 BOM 을 떼어 버리므로 바이트로 확인
let text = new TextDecoder().decode(bytes);
const rows = text.split('\r\n').filter(l => /^\d+,\d+,/.test(l)).length;
const nEntries = await fetch(API + '/entries.json').then(x => x.json()).then(j => (Array.isArray(j) ? j : j.entries).length).catch(() => 0);
ok(`집계 CSV: BOM(엑셀 한글)·머리글·성과물 ${nEntries}건`, c.status === 200 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF && text.includes('득표순위,번호,득표수,학생 표,교수 표,좋아요수,좋아요순위,댓글수') && rows === nEntries && rows >= 50, rows + ' rows');
c = await admin('/api/admin/export.csv?type=ballots'); text = await c.text();
ok('원장 CSV: 원래 학번이 들어 있지 않음', c.status === 200 && text.includes('시험 일') && !text.includes(sid(1)));
ok('CSV: 키 없이는 401', (await admin('/api/admin/export.csv', '')).status === 401);

// ================= 좋아요 =================
// 시험이 끝나면 넣은 좋아요를 모두 취소한다(다음 실행 때 상한에 걸리지 않도록). 투표 기록은 남는다.
console.log('\n--- 좋아요 ---');
const LIM = (await (await admin('/api/admin/results')).json()).likeLimits;
console.log(`서버 상한: 기기당 성과물 ${LIM.perDevice || '제한 없음'}, IP+브라우저당 ${LIM.perIpUa || '제한 없음'}, IP당 ${LIM.perIp || '제한 없음'} (성과물 1건 기준)`);
const dev = n => `00000000-0000-4000-8000-${tag}${String(n).padStart(6, '0')}`;
const made = [];
const likeReq = (no, device, on = true, headers = {}) => fetch(API + '/api/like', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'uc-vote-test/main', ...headers }, body: JSON.stringify({ no, device, on }),
}).then(async r => { const j = await r.json().catch(() => ({})); if (on && r.status === 200 && j.changed) made.push([no, device]); return { status: r.status, j }; });
const likesOf = async device => (await fetch(API + '/api/likes' + (device ? '?device=' + device : ''))).json();
const cnt = async no => (await likesOf()).counts[no] || 0;
const base = await likesOf(dev(1));
const b = no => base.counts[no] || 0;
ok('좋아요 조회: 열림 상태 + 수 목록', base.ok && base.state === 'open' && typeof base.counts === 'object' && Array.isArray(base.mine));

try {
  let k = await likeReq(40, dev(1));
  ok('좋아요 200, 수 +1', k.status === 200 && k.j.liked && k.j.changed && k.j.count === b(40) + 1, JSON.stringify(k.j));
  k = await likeReq(40, dev(1));
  ok('같은 기기가 같은 성과물에 다시 → 중복으로 처리, 수 그대로', k.status === 200 && k.j.already === true && k.j.changed === false && k.j.count === b(40) + 1, JSON.stringify(k.j));
  const burst = await Promise.all(Array.from({ length: 10 }, () => likeReq(41, dev(2))));
  ok('같은 기기 10건 동시 좋아요 → 1개만 기록', burst.filter(x => x.j.changed).length === 1 && await cnt(41) === b(41) + 1, `기록 ${burst.filter(x => x.j.changed).length}건, 수 ${await cnt(41)}`);
  ok('내가 누른 번호 조회: 누른 기기에만 보임', (await likesOf(dev(1))).mine.includes(40) && !(await likesOf(dev(3))).mine.includes(40));
  k = await likeReq(40, dev(1), false);
  ok('취소 → 수 -1', k.status === 200 && k.j.liked === false && k.j.changed && k.j.count === b(40));
  k = await likeReq(40, dev(1), false);
  ok('이미 취소한 것을 다시 취소해도 수 그대로', k.status === 200 && k.j.changed === false && k.j.count === b(40));
  k = await likeReq(40, dev(1));
  ok('취소 뒤 다시 좋아요 가능', k.status === 200 && k.j.changed && k.j.count === b(40) + 1);
  k = await likeReq(40, dev(3));
  ok('다른 기기는 같은 성과물에 좋아요 가능', k.status === 200 && k.j.count === b(40) + 2);

  for (const [name, body, code] of [
    ['기기 ID 없음', { no: 40 }, 'BAD_DEVICE'],
    ['기기 ID 형식 오류', { no: 40, device: 'x' }, 'BAD_DEVICE'],
    ['없는 번호', { no: 9999, device: dev(4) }, 'BAD_ENTRY'],
    ['번호가 숫자가 아님', { no: '40', device: dev(4) }, 'BAD_ENTRY'],
  ]) {
    const r2 = await fetch(API + '/api/like', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j2 = await r2.json();
    ok(`좋아요 거절: ${name} → 400 ${code}`, r2.status === 400 && j2.code === code, r2.status + ' ' + j2.code);
  }
  const ev = await fetch(API + '/api/like', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify({ no: 40, device: dev(5) }) });
  ok('허용되지 않은 사이트에서 온 좋아요 403', ev.status === 403);

  // 기기 ID 를 바꿔 가며 누르기(시크릿 창·저장소 삭제 흉내): 같은 IP + 같은 브라우저
  if (LIM.perIpUa > 0) {
    const ua = { 'User-Agent': 'uc-vote-test/same-browser' };
    const many = await Promise.all(Array.from({ length: LIM.perIpUa + 4 }, (_, i) => likeReq(42, dev(100 + i), true, ua)));
    const won = many.filter(x => x.status === 200).length, lim = many.filter(x => x.status === 429 && x.j.code === 'LIKE_NET_LIMIT').length;
    ok(`기기 ID 만 바꾼 ${LIM.perIpUa + 4}건 동시 좋아요 → ${LIM.perIpUa}건만 기록, 나머지 429`, won === LIM.perIpUa && lim === 4 && await cnt(42) === b(42) + LIM.perIpUa, `200×${won}, 429×${lim}`);
    const first = made.find(m => m[0] === 42);
    await likeReq(42, first[1], false, ua);
    k = await likeReq(42, dev(150), true, ua);
    ok('한 명이 취소하면 그만큼 자리가 난다', k.status === 200 && await cnt(42) === b(42) + LIM.perIpUa);
    k = await likeReq(42, dev(151), true, { 'User-Agent': 'uc-vote-test/other-browser' });
    ok('같은 IP 라도 다른 브라우저는 좋아요 가능', k.status === 200, k.status + ' ' + (k.j.code || ''));
  } else console.log('SKIP  IP+브라우저 상한 (제한 없음으로 설정됨)');

  if (LIM.perIp > 0 && LIM.perIp <= 300) {
    let i = 0, guard = 0;
    while (await cnt(42) - b(42) < LIM.perIp && guard++ < LIM.perIp + 5) await likeReq(42, dev(200 + i), true, { 'User-Agent': 'uc-vote-test/ua-' + (i++) });
    k = await likeReq(42, dev(999), true, { 'User-Agent': 'uc-vote-test/brand-new-browser' });
    ok(`같은 IP 에서 한 성과물에 ${LIM.perIp}개를 채우면 그 뒤는 429`, k.status === 429 && k.j.code === 'LIKE_NET_LIMIT' && await cnt(42) === b(42) + LIM.perIp, `${k.status} ${k.j.code || ''}, 수 ${await cnt(42) - b(42)}`);
    k = await likeReq(43, dev(999), true, { 'User-Agent': 'uc-vote-test/brand-new-browser' });
    ok('상한은 성과물마다 따로 센다(다른 성과물은 가능)', k.status === 200);
  } else console.log('SKIP  IP 상한 (제한 없음이거나 너무 큼)');

  if (LIM.perDevice > 0) {
    const d9 = dev(900), nos = Array.from({ length: LIM.perDevice }, (_, i) => 50 + i);
    for (const no of nos) await likeReq(no, d9, true, { 'User-Agent': 'uc-vote-test/device-limit' });
    k = await likeReq(60, d9, true, { 'User-Agent': 'uc-vote-test/device-limit' });
    ok(`기기 1대가 성과물 ${LIM.perDevice}개에 좋아요를 주면 그 뒤는 429 LIKE_DEVICE_LIMIT`, k.status === 429 && k.j.code === 'LIKE_DEVICE_LIMIT' && (await likesOf(d9)).mine.length === LIM.perDevice, `${k.status} ${k.j.code || ''}`);
    await likeReq(nos[0], d9, false);
    k = await likeReq(60, d9, true, { 'User-Agent': 'uc-vote-test/device-limit' });
    ok('하나를 취소하면 다른 성과물에 줄 수 있다', k.status === 200);
  } else console.log('SKIP  기기당 성과물 개수 상한 (기본값 0 = 제한 없음. LIKE_MAX_PER_DEVICE 를 준 서버에서 점검)');

  // 관리자 집계·CSV
  const res = await (await admin('/api/admin/results')).json();
  const now = await likesOf();
  const sum = Object.values(now.counts).reduce((s, n) => s + n, 0);
  ok('집계: 좋아요 수가 공개 수치와 같고 합계 일치', res.totalLikes === sum && res.likes.every(x => now.counts[x.no] === x.likes) && res.likes.find(x => x.no === 40)?.likes === b(40) + 2, `총 ${res.totalLikes}`);
  ok('집계: 좋아요 많은 순으로 정렬', res.likes.every((x, i, a) => i === 0 || a[i - 1].likes >= x.likes));
  ok('집계: 좋아요는 투표 수에 섞이지 않음', res.totalVotes === after.totalVotes && res.totalVoters === after.totalVoters);
  let lc = await (await admin('/api/admin/export.csv')).text();
  const row40 = lc.split('\r\n').find(l => l.split(',')[1] === '40');
  ok('집계 CSV: 좋아요수·좋아요순위 열 포함', lc.includes('득표순위,번호,득표수,학생 표,교수 표,좋아요수,좋아요순위') && row40 && Number(row40.split(',')[5]) === b(40) + 2 && lc.includes('총 좋아요 수'), row40);
  lc = await (await admin('/api/admin/export.csv?sort=likes')).text();
  const first = lc.split('\r\n')[1].split(',');
  ok('집계 CSV ?sort=likes: 좋아요 1위가 첫 줄', Number(first[1]) === res.likes[0].no && Number(first[5]) === res.likes[0].likes && first[6] === '1', first.slice(0, 7).join(','));
  ok('좋아요 기록에 원래 기기 ID·IP 가 응답으로 나오지 않음', !JSON.stringify(res).includes(dev(1)) && !JSON.stringify(res).includes('127.0.0.1'));
} finally {
  for (const [no, device] of made) await likeReq(no, device, false);
  const end = await likesOf();
  const clean = Object.keys({ ...end.counts, ...base.counts }).every(no => (end.counts[no] || 0) === (base.counts[no] || 0));
  ok(`뒷정리: 시험 좋아요 ${made.length}건 취소 후 수가 처음과 같음`, clean);
}

// ================= 교수(사번·비밀번호·이름) =================
console.log('\n--- 교수 투표 ---');
const PROF = '4821', PROF2 = '7306';   // 교수가 직접 정하는 숫자 4자리(처음 넣은 값이 등록된다)
const staff = n => `P${tag}${n}`;
{
  const t0 = await (await admin('/api/admin/results')).json();
  ok('status: 교수 참여·댓글 열림', st.prof === true && st.comments === true);
  let v = await post({ role: 'prof', staffId: staff(1), password: '12', name: '시험 교수', choices: [1] });
  ok('교수: 비밀번호 2자리 400 BAD_PIN', v.status === 400 && v.j.code === 'BAD_PIN', v.status + ' ' + v.j.code);
  v = await post({ role: 'prof', staffId: staff(1), password: '12a4', name: '시험 교수', choices: [1] });
  ok('교수: 숫자가 아닌 비밀번호 400 BAD_PIN', v.status === 400 && v.j.code === 'BAD_PIN');
  v = await post({ role: 'prof', staffId: staff(1), password: '123456', name: '시험 교수', choices: [1] });
  ok('교수: 6자리 비밀번호 400 BAD_PIN', v.status === 400 && v.j.code === 'BAD_PIN');
  v = await post({ role: 'prof', staffId: staff(1), name: '시험 교수', choices: [1] });
  ok('교수: 비밀번호 없음 400 BAD_PIN', v.status === 400 && v.j.code === 'BAD_PIN');
  v = await post({ role: 'prof', password: PROF, name: '시험 교수', choices: [1] });
  ok('교수: 사번 없음 400 BAD_STAFF_ID', v.status === 400 && v.j.code === 'BAD_STAFF_ID', v.status + ' ' + v.j.code);
  v = await post({ role: 'prof', staffId: staff(1), password: PROF, name: ' ', choices: [1] });
  ok('교수: 이름 없음 400 BAD_NAME', v.status === 400 && v.j.code === 'BAD_NAME');
  v = await post({ role: 'prof', staffId: staff(1), password: PROF, name: '시험 교수', choices: [1, 2] });
  ok('교수: 사번·직접 정한 4자리·이름으로 투표 200 (비밀번호 등록)', v.status === 200 && v.j.ok, JSON.stringify(v.j));
  v = await post({ role: 'prof', staffId: staff(1), password: PROF2, name: '시험 교수', choices: [3] });
  ok('교수: 같은 사번에 다른 비밀번호 403 BAD_PROF_CODE', v.status === 403 && v.j.code === 'BAD_PROF_CODE', v.status + ' ' + v.j.code);
  v = await post({ role: 'prof', staffId: staff(1), password: PROF, name: '시험 교수', choices: [3] });
  ok('교수: 같은 사번 재투표 409', v.status === 409 && v.j.code === 'ALREADY_VOTED');
  v = await post({ role: 'prof', staffId: staff(9), password: PROF2, name: '다른 교수', choices: [999999] });
  ok('교수: 다른 사번은 다른 4자리로 등록(선택이 틀려 400 BAD_CHOICES)', v.status === 400 && v.j.code === 'BAD_CHOICES', v.status + ' ' + v.j.code);
  v = await post({ role: 'prof', staffId: staff(9), password: PROF, name: '다른 교수', choices: [999999] });
  ok('교수: 등록된 뒤 다른 값은 403', v.status === 403 && v.j.code === 'BAD_PROF_CODE');
  let rs = await fetch(API + '/api/admin/prof-reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ staffId: staff(9) }) });
  ok('비밀번호 초기화: 관리자 키 없으면 401', rs.status === 401);
  rs = await fetch(API + '/api/admin/prof-reset', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ staffId: staff(9) }) });
  let rj = await rs.json();
  ok('비밀번호 초기화: 지워짐(removed 1)', rs.status === 200 && rj.removed === 1, JSON.stringify(rj));
  v = await post({ role: 'prof', staffId: staff(9), password: PROF, name: '다른 교수', choices: [999999] });
  ok('초기화 뒤에는 새 4자리가 등록됨(403 아님)', v.status === 400 && v.j.code === 'BAD_CHOICES', v.status + ' ' + v.j.code);
  rs = await fetch(API + '/api/admin/prof-reset', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify({ staffId: staff(8) }) });
  rj = await rs.json();
  ok('비밀번호 초기화: 등록 안 된 사번은 removed 0', rs.status === 200 && rj.removed === 0);
  v = await post({ studentId: staff(1), name: '학생인 척', choices: [4] });
  ok('같은 번호라도 학생 학번과 교수 사번은 따로 센다(학생 투표 200)', v.status === 200, v.status + ' ' + (v.j.code || ''));
  const t1 = await (await admin('/api/admin/results')).json();
  const zero = { votes: 0, prof: 0, student: 0 };
  const row = no => t1.tallies.find(x => x.no === no) || zero, row0 = no => t0.tallies.find(x => x.no === no) || zero;
  ok('집계: 교수 투표자 +1, 학생 투표자 +1', t1.profVoters - t0.profVoters === 1 && t1.studentVoters - t0.studentVoters === 1 && t1.totalVoters - t0.totalVoters === 2, `교수 ${t0.profVoters}→${t1.profVoters}, 학생 ${t0.studentVoters}→${t1.studentVoters}`);
  ok('집계: 1번 교수 표 +1 · 학생 표 그대로, 합계 = 학생 + 교수', row(1).prof - row0(1).prof === 1 && row(1).student === row0(1).student && t1.tallies.every(x => x.votes === x.prof + x.student));
  const led = await (await admin('/api/admin/export.csv?type=ballots')).text();
  ok('원장 CSV: 구분(교수) 표시, 사번·비밀번호 원문 없음', led.includes(',교수,시험 교수,') && !led.includes(staff(1)));
}

// ================= 댓글 =================
// 시험이 끝나면 넣은 댓글을 모두 지운다.
console.log('\n--- 댓글 ---');
const cdev = n => `00000000-0000-4000-9000-${tag}${String(n).padStart(6, '0')}`;
const cpost = (body, headers = {}) => fetch(API + '/api/comment', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, j: await r.json().catch(() => ({})) }));
const clist = async (no, device) => (await fetch(API + `/api/comments?no=${no}` + (device ? '&device=' + device : ''))).json();
const ccount = async no => (await (await fetch(API + '/api/comments')).json()).counts[no] || 0;
const adminPost = (p, body) => fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY }, body: JSON.stringify(body) });
const cmade = [];
const c0 = await (await fetch(API + '/api/comments')).json();
const cb = no => c0.counts[no] || 0;
ok('댓글 수 조회: 열림 상태 + 글자 수 상한', c0.ok && c0.state === 'open' && typeof c0.counts === 'object' && c0.maxLen >= 50, JSON.stringify({ maxLen: c0.maxLen }));
try {
  let k = await cpost({ no: 40, text: '  잘 봤습니다!\n\n\n\n발표가   좋았어요  ', studentId: sid(21), name: '댓글 학생', device: cdev(1) });
  if (k.j.item) cmade.push(k.j.item.id);
  ok('학생 댓글 200 (학번·이름), 수 +1', k.status === 200 && k.j.ok && k.j.count === cb(40) + 1 && k.j.item.role === 'student' && k.j.item.name === '댓글 학생', JSON.stringify(k.j));
  ok('댓글 본문: 앞뒤 공백 정리', k.j.item && k.j.item.text.startsWith('잘 봤습니다!') && k.j.item.text.endsWith('좋았어요'), JSON.stringify(k.j.item && k.j.item.text));
  if (PROF) {
    k = await cpost({ no: 40, text: '수고 많았습니다.', role: 'prof', staffId: staff(2), password: PROF, name: '댓글 교수', device: cdev(2) });
    if (k.j.item) cmade.push(k.j.item.id);
    ok('교수 댓글 200 (사번·비밀번호·이름) → 구분 prof', k.status === 200 && k.j.item.role === 'prof' && k.j.count === cb(40) + 2, JSON.stringify(k.j));
    k = await cpost({ no: 40, text: '가짜 교수', role: 'prof', staffId: staff(2), password: PROF2, name: '가짜 교수', device: cdev(3) });
    ok('교수 댓글: 같은 사번에 다른 비밀번호 403, 기록 안 됨', k.status === 403 && k.j.code === 'BAD_PROF_CODE' && await ccount(40) === cb(40) + 2);
  }
  let li = await clist(40, cdev(1));
  const mineRow = li.items.find(x => x.name === '댓글 학생' && cmade.includes(x.id));
  ok('목록: 최신 순, 내 기기의 댓글에만 mine', li.ok && li.items[0].id > li.items[li.items.length - 1].id - 1 && mineRow && mineRow.mine === true && li.items.filter(x => x.mine).length === 1);
  ok('목록에 학번·사번·해시·기기 ID 가 나오지 않음', !JSON.stringify(li).includes(sid(21)) && !JSON.stringify(li).includes(staff(2)) && !JSON.stringify(li).includes(cdev(1)) && li.items.every(x => Object.keys(x).sort().join() === 'at,id,mine,name,role,text'), Object.keys(li.items[0]).join());

  for (const [name, body, status, code] of [
    ['내용 없음', { no: 40, text: '   ', studentId: sid(22), name: '가나' }, 400, 'BAD_TEXT'],
    ['너무 긴 내용', { no: 40, text: '가'.repeat(c0.maxLen + 1), studentId: sid(22), name: '가나' }, 400, 'BAD_TEXT'],
    ['없는 번호', { no: 9999, text: '안녕', studentId: sid(22), name: '가나' }, 400, 'BAD_ENTRY'],
    ['목록에 없는 번호(61)', { no: 61, text: '안녕', studentId: sid(22), name: '가나' }, 400, 'BAD_ENTRY'],
    ['학번 없음', { no: 40, text: '안녕', name: '가나' }, 400, 'BAD_ID'],
    ['이름 없음', { no: 40, text: '안녕', studentId: sid(22) }, 400, 'BAD_NAME'],
  ]) { const x = await cpost(body); ok(`댓글 거절: ${name} → ${status} ${code}`, x.status === status && x.j.code === code, x.status + ' ' + x.j.code); }
  k = await cpost({ no: 40, text: '남의 사이트', studentId: sid(22), name: '가나' }, { Origin: 'https://evil.example' });
  ok('허용되지 않은 사이트에서 온 댓글 403', k.status === 403);

  const lim = (await (await admin('/api/admin/results')).json()).commentLimits;
  if (lim && lim.perEntry > 0 && lim.perEntry <= 10) {
    const burst = await Promise.all(Array.from({ length: lim.perEntry + 3 }, (_, i) => cpost({ no: 41, text: '여러 번 ' + i, studentId: sid(23), name: '도배 학생', device: cdev(4) })));
    burst.forEach(x => x.j.item && cmade.push(x.j.item.id));
    const won = burst.filter(x => x.status === 200).length, over = burst.filter(x => x.status === 429 && x.j.code === 'COMMENT_ENTRY_LIMIT').length;
    ok(`한 사람이 한 성과물에 ${lim.perEntry + 3}건 동시 → ${lim.perEntry}건만 기록, 나머지 429`, won === lim.perEntry && over === 3 && await ccount(41) === cb(41) + lim.perEntry, `200×${won}, 429×${over}`);
    k = await cpost({ no: 42, text: '다른 성과물', studentId: sid(23), name: '도배 학생', device: cdev(4) });
    if (k.j.item) cmade.push(k.j.item.id);
    ok('상한은 성과물마다 따로(다른 성과물에는 가능)', k.status === 200);
  } else console.log('SKIP  한 성과물당 댓글 수 상한 (관리자 집계에 commentLimits 가 없거나 큼)');

  // 내 댓글 지우기: 쓴 기기만
  const myId = mineRow.id;
  let dl = await fetch(API + '/api/comment/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: myId, device: cdev(9) }) });
  ok('다른 기기는 지울 수 없음 404 NOT_YOURS', dl.status === 404 && (await dl.json()).code === 'NOT_YOURS');
  dl = await fetch(API + '/api/comment/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: myId }) });
  ok('기기 ID 없이 지우기 400', dl.status === 400);
  const n1 = await ccount(40);
  dl = await fetch(API + '/api/comment/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: myId, device: cdev(1) }) });
  const dj = await dl.json();
  ok('쓴 기기는 지울 수 있음, 수 -1', dl.status === 200 && dj.ok && dj.no === 40 && dj.count === n1 - 1 && !(await clist(40)).items.some(x => x.id === myId), JSON.stringify(dj));

  // 관리자: 목록·숨기기·지우기·CSV
  ok('관리자 댓글 목록: 키 없이는 401', (await fetch(API + '/api/admin/comments')).status === 401);
  const al = await (await admin('/api/admin/comments')).json();
  const target = al.items.find(x => cmade.includes(x.id) && x.no === 41);
  ok('관리자 댓글 목록: 시험 댓글이 보이고 원래 학번은 없음', al.ok && !!target && !JSON.stringify(al).includes(sid(23)));
  if (target) {
    const n41 = await ccount(41);
    let m = await adminPost('/api/admin/comment', { id: target.id, hidden: true });
    ok('관리자 숨기기 → 공개 목록·수에서 빠짐', m.status === 200 && await ccount(41) === n41 - 1 && !(await clist(41)).items.some(x => x.id === target.id));
    const res2 = await (await admin('/api/admin/results')).json();
    ok('집계: 숨긴 댓글은 댓글 수에서 빠지고 숨김 수에 잡힘', (res2.comments.find(x => x.no === 41)?.comments || 0) === await ccount(41) && res2.hiddenComments >= 1 && res2.totalComments === Object.values((await (await fetch(API + '/api/comments')).json()).counts).reduce((a, n) => a + n, 0), `숨김 ${res2.hiddenComments}`);
    m = await adminPost('/api/admin/comment', { id: target.id, hidden: false });
    ok('관리자 다시 보이기 → 수 원래대로', m.status === 200 && await ccount(41) === n41);
    m = await adminPost('/api/admin/comment', { id: target.id, delete: true });
    ok('관리자 지우기 200, 없는 댓글은 404', m.status === 200 && (await adminPost('/api/admin/comment', { id: 987654321, delete: true })).status === 404 && await ccount(41) === n41 - 1);
  }
  const ccsv = await admin('/api/admin/export.csv?type=comments');
  const ctext = await ccsv.text();
  ok('댓글 CSV: 머리글·구분·내용, 원래 학번 없음', ccsv.status === 200 && ctext.includes('번호,작성시각(KST),구분,이름') && ctext.includes('도배 학생') && !ctext.includes(sid(23)));
} finally {
  for (const id of cmade) await adminPost('/api/admin/comment', { id, delete: true });
  const end = await (await fetch(API + '/api/comments')).json();
  const clean = Object.keys({ ...end.counts, ...c0.counts }).every(no => (end.counts[no] || 0) === (c0.counts[no] || 0));
  ok(`뒷정리: 시험 댓글 ${cmade.length}건 삭제 후 수가 처음과 같음`, clean);
}

// ================= 조회수 =================
// 같은 기기는 성과물마다 1번만 센다. 시험 조회수는 로컬 DB 에 남는다(지우는 API 가 없음).
console.log('\n--- 조회수 ---');
const vdev = n => `00000000-0000-4000-a000-${tag}${String(n).padStart(6, '0')}`;
const vpost = (body, headers = {}) => fetch(API + '/api/view', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
  .then(async r => ({ status: r.status, j: await r.json().catch(() => ({})) }));
const vget = async () => (await fetch(API + '/api/views')).json();
const v0 = await vget();
const vb = no => v0.counts[no] || 0;
ok('조회수 조회: 열림 상태 + 수 목록', v0.ok && v0.state === 'open' && typeof v0.counts === 'object' && st.views === true);
{
  let k = await vpost({ no: 40, device: vdev(1) });
  ok('영상 재생 → 조회수 +1', k.status === 200 && k.j.ok && k.j.counted === true && k.j.count === vb(40) + 1, JSON.stringify(k.j));
  k = await vpost({ no: 40, device: vdev(1) });
  ok('같은 기기가 같은 성과물을 다시 재생 → 수 그대로', k.status === 200 && k.j.counted === false && k.j.count === vb(40) + 1, JSON.stringify(k.j));
  const burst = await Promise.all(Array.from({ length: 8 }, () => vpost({ no: 41, device: vdev(2) })));
  ok('같은 기기 8건 동시 → 1번만 센다', burst.filter(x => x.j.counted).length === 1 && (await vget()).counts[41] === vb(41) + 1, `센 것 ${burst.filter(x => x.j.counted).length}건`);
  k = await vpost({ no: 40, device: vdev(3) });
  ok('다른 기기는 +1', k.status === 200 && k.j.counted && k.j.count === vb(40) + 2);
  k = await vpost({ no: 41, device: vdev(1) });
  ok('같은 기기도 다른 성과물은 +1', k.status === 200 && k.j.counted && k.j.count === vb(41) + 2);
  k = await vpost({ no: 0, device: vdev(1) });
  ok('0번(종합영상) 조회수 +1', k.status === 200 && k.j.counted && k.j.count === vb(0) + 1, JSON.stringify(k.j));
  for (const [name, body, code] of [
    ['기기 ID 없음', { no: 40 }, 'BAD_DEVICE'],
    ['기기 ID 형식 오류', { no: 40, device: 'x' }, 'BAD_DEVICE'],
    ['없는 번호', { no: 9999, device: vdev(4) }, 'BAD_ENTRY'],
    ['목록에 없는 번호(61)', { no: 61, device: vdev(4) }, 'BAD_ENTRY'],
    ['음수 번호', { no: -1, device: vdev(4) }, 'BAD_ENTRY'],
    ['번호가 숫자가 아님', { no: '40', device: vdev(4) }, 'BAD_ENTRY'],
  ]) { const x = await vpost(body); ok(`조회수 거절: ${name} → 400 ${code}`, x.status === 400 && x.j.code === code, x.status + ' ' + x.j.code); }
  k = await vpost({ no: 40, device: vdev(5) }, { Origin: 'https://evil.example' });
  ok('허용되지 않은 사이트에서 온 조회 403', k.status === 403);
  const now = await vget();
  const res = await (await admin('/api/admin/results')).json();
  ok('집계: 조회수가 공개 수치와 같고 종합영상은 따로', res.views.every(x => now.counts[x.no] === x.views) && !res.views.some(x => x.no === 0) && res.showcaseViews === now.counts[0]
    && res.totalViews === Object.entries(now.counts).filter(([no]) => no !== '0').reduce((s, [, n]) => s + n, 0) && res.views.find(x => x.no === 40).views === vb(40) + 2, `총 ${res.totalViews}, 종합영상 ${res.showcaseViews}`);
  ok('집계: 조회수는 투표·좋아요 수에 섞이지 않음', res.totalVotes >= after.totalVotes && !JSON.stringify(res).includes(vdev(1)));
  const vc = await (await admin('/api/admin/export.csv')).text();
  const head = vc.split('\r\n')[0].replace(/^\uFEFF/, '').split(','), r40 = vc.split('\r\n').find(l => l.split(',')[1] === '40');
  ok('집계 CSV: 조회수 열 + 합계 줄', head.indexOf('조회수') === 8 && Number(r40.split(',')[8]) === vb(40) + 2 && vc.includes('총 조회수(성과물 영상)') && vc.includes('종합영상 조회수'), head.slice(5, 10).join());
}

if (LIST_V) {   // 번호가 바뀌기 전 화면(lv 없음·다른 값)에서 온 요청은 거절
  for (const q of ['', '?lv=old']) {
    const r = await rawFetch(API + '/api/like' + q, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ no: 1, device: 'stale-device-' + tag + '-0000' }) });
    const j = await r.json().catch(() => ({}));
    ok(`옛 목록 화면 거절(${q || 'lv 없음'}): 409 STALE_LIST`, r.status === 409 && j.code === 'STALE_LIST', r.status + ' ' + j.code);
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
