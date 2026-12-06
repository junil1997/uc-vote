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
const KEY = (fs.readFileSync(path.join(ROOT, 'worker', '.dev.vars'), 'utf8').match(/^ADMIN_KEY="?([^"\r\n]+)/m) || [])[1];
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
ok('집계 CSV: BOM(엑셀 한글)·머리글·68건', c.status === 200 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF && text.includes('득표순위,번호,득표수,좋아요수') && text.split('\r\n').length >= 70, text.split('\r\n').length + ' lines');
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
  ok('집계 CSV: 좋아요수·좋아요순위 열 포함', lc.includes('득표순위,번호,득표수,좋아요수,좋아요순위') && row40 && Number(row40.split(',')[3]) === b(40) + 2 && lc.includes('총 좋아요 수'), row40);
  lc = await (await admin('/api/admin/export.csv?sort=likes')).text();
  const first = lc.split('\r\n')[1].split(',');
  ok('집계 CSV ?sort=likes: 좋아요 1위가 첫 줄', Number(first[1]) === res.likes[0].no && Number(first[3]) === res.likes[0].likes && first[4] === '1', first.slice(0, 5).join(','));
  ok('좋아요 기록에 원래 기기 ID·IP 가 응답으로 나오지 않음', !JSON.stringify(res).includes(dev(1)) && !JSON.stringify(res).includes('127.0.0.1'));
} finally {
  for (const [no, device] of made) await likeReq(no, device, false);
  const end = await likesOf();
  const clean = Object.keys({ ...end.counts, ...base.counts }).every(no => (end.counts[no] || 0) === (base.counts[no] || 0));
  ok(`뒷정리: 시험 좋아요 ${made.length}건 취소 후 수가 처음과 같음`, clean);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
