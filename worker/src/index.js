// 울산과학대학교 국제학부 2026-2학기 성과공유회 투표 API (Cloudflare Worker + D1)
//
//   GET  /api/status                 투표 가능 여부·규칙
//   POST /api/vote                   학생 { studentId, name, choices:[번호…], device }
//                                    교수 { role:'prof', staffId, password(직접 정한 숫자 4자리), name, choices, device }
//   GET  /api/comments               성과물별 댓글 수          (?no=<번호>&device=<기기ID> 는 그 성과물의 댓글 목록)
//   POST /api/comment                { no, text, device } + 학생 { studentId, name } 또는 교수 { role:'prof', staffId, password, name }
//   POST /api/comment/delete         { id, device }   자기 기기에서 쓴 댓글 지우기
//   GET  /api/likes?device=<기기ID>  성과물별 좋아요 수 + 이 기기가 누른 번호
//   POST /api/like                   { no, device, on:true|false }   좋아요 / 취소 (학번 없이)
//   GET  /api/views                  성과물별 조회수 (0번 = 종합영상)
//   POST /api/view                   { no, device }   영상을 재생하면 조회수 +1 (같은 기기는 성과물마다 1번)
//   GET  /api/admin/results          집계 (Authorization: Bearer <ADMIN_KEY>)
//   GET  /api/admin/export.csv       성과물별 득표·좋아요 CSV   (?sort=likes 좋아요 순, ?type=ballots 투표 원장, ?type=comments 댓글)
//   GET  /api/admin/comments         댓글 전체(숨긴 것 포함)
//   POST /api/admin/comment          { id, hidden:true|false }  또는 { id, delete:true }
//   POST /api/admin/prof-reset       { staffId }   교수가 잊은 비밀번호 지우기(다음에 넣는 4자리가 새 비밀번호)
//
// 비밀 값(저장소에 넣지 않음):  ADMIN_KEY, ID_PEPPER  →  `wrangler secret` / 로컬은 .dev.vars
// 학번·사번은 HMAC-SHA256(ID_PEPPER, 값) 해시로만 저장한다.

import bundledEntries from '../../docs/entries.json';

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
async function sha256Hex(msg) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(msg))); }
// 길이·내용이 드러나지 않게 해시끼리 비교
async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256Hex('k:' + a), sha256Hex('k:' + b)]);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
function rules(env) {
  const max = Math.max(1, int(env.MAX_VOTES, 3));
  const min = Math.min(max, Math.max(1, int(env.MIN_VOTES, 1)));
  const openAt = env.OPEN_AT ? Date.parse(env.OPEN_AT) : NaN;
  const closeAt = env.CLOSE_AT ? Date.parse(env.CLOSE_AT) : NaN;
  const now = Date.now();
  let state = 'open';
  if (Number.isFinite(openAt) && now < openAt) state = 'before';
  if (Number.isFinite(closeAt) && now > closeAt) state = 'closed';
  // 투표가 끝난 뒤에도 댓글은 계속 받는다(COMMENTS_AFTER_CLOSE = 1). 투표·좋아요·조회수는 마감과 함께 닫힌다.
  const commentsOpen = state === 'open' || (state === 'closed' && String(env.COMMENTS_AFTER_CLOSE || '') === '1');
  return { min, max, state, commentsOpen, openAt: env.OPEN_AT || null, closeAt: env.CLOSE_AT || null };
}

// ---------- 성과물 번호 목록 (ENTRIES_URL 이 있으면 거기서 읽어 60초 캐시, 실패하면 배포 때 묶인 사본) ----------
const listOf = j => (Array.isArray(j) ? j : (j && Array.isArray(j.entries) ? j.entries : []));
const numbersOf = j => new Set(listOf(j).map(e => Number(e.no)).filter(Number.isInteger));
let entryCache = { at: 0, set: numbersOf(bundledEntries) };
async function validNumbers(env) {
  if (!env.ENTRIES_URL) return numbersOf(bundledEntries);
  if (Date.now() - entryCache.at < 60_000) return entryCache.set;
  try {
    const r = await fetch(env.ENTRIES_URL, { cf: { cacheTtl: 60 } });
    if (r.ok) {
      const set = numbersOf(await r.json());
      if (set.size) entryCache = { at: Date.now(), set };
    }
  } catch { /* 묶인 사본·직전 캐시 사용 */ }
  if (!entryCache.at) entryCache.at = Date.now() - 50_000; // 실패 시 10초 뒤 재시도
  return entryCache.set;
}

// ---------- DB ----------
let ready = false;
async function db(env) {
  if (!ready) {
    await env.DB.batch([
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS ballots (
           id_hash TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           choices TEXT NOT NULL,
           device TEXT,
           created_at TEXT NOT NULL
         )`),
      // 좋아요: (기기 해시, 성과물 번호) 가 유일 → 같은 기기는 같은 성과물에 1번만
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS likes (
           device_hash TEXT NOT NULL,
           entry_no INTEGER NOT NULL,
           net_hash TEXT NOT NULL,
           ip_hash TEXT NOT NULL,
           created_at TEXT NOT NULL,
           PRIMARY KEY (device_hash, entry_no)
         )`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS likes_entry_net ON likes (entry_no, net_hash)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS likes_entry_ip ON likes (entry_no, ip_hash)'),
      // 성과물별 좋아요 수(화면을 열 때마다 likes 전체를 세지 않도록 따로 둔다)
      env.DB.prepare('CREATE TABLE IF NOT EXISTS like_counts (entry_no INTEGER PRIMARY KEY, n INTEGER NOT NULL)'),
      // 조회수: (성과물 번호, 기기 해시) 가 유일 → 같은 기기는 성과물마다 1번만 센다. 0번 = 종합영상
      env.DB.prepare('CREATE TABLE IF NOT EXISTS views (entry_no INTEGER NOT NULL, device_hash TEXT NOT NULL, ip_hash TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (entry_no, device_hash))'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS views_entry_ip ON views (entry_no, ip_hash)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS view_counts (entry_no INTEGER PRIMARY KEY, n INTEGER NOT NULL)'),
      // 댓글: 이름은 화면에 보이고, 학번·사번은 해시로만 둔다
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS comments (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           entry_no INTEGER NOT NULL,
           role TEXT NOT NULL,
           name TEXT NOT NULL,
           id_hash TEXT NOT NULL,
           body TEXT NOT NULL,
           device_hash TEXT,
           ip_hash TEXT NOT NULL,
           hidden INTEGER NOT NULL DEFAULT 0,
           created_at TEXT NOT NULL
         )`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS comments_entry ON comments (entry_no, id)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS comments_who ON comments (id_hash, entry_no)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS comments_ip ON comments (ip_hash, created_at)'),
      // 교수 비밀번호를 틀린 기록(무작위 대입 막기)
      env.DB.prepare('CREATE TABLE IF NOT EXISTS prof_tries (ip_hash TEXT NOT NULL, created_at TEXT NOT NULL)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS prof_tries_ip ON prof_tries (ip_hash, created_at)'),
      // 교수가 직접 정한 비밀번호(사번 해시 → 비밀번호 해시)
      env.DB.prepare('CREATE TABLE IF NOT EXISTS prof_pins (id_hash TEXT PRIMARY KEY, pin_hash TEXT NOT NULL, created_at TEXT NOT NULL)'),
    ]);
    // 예전에 만든 ballots 표에는 role 이 없다 → 한 번 덧붙인다(이미 있으면 오류가 나고, 그대로 지나간다)
    try { await env.DB.prepare("ALTER TABLE ballots ADD COLUMN role TEXT NOT NULL DEFAULT 'student'").run(); } catch { /* 이미 있음 */ }
    ready = true;
  }
  return env.DB;
}

// ---------- 응답 ----------
function corsHeaders(req, env) {
  const origin = req.headers.get('Origin');
  const h = { Vary: 'Origin' };
  if (!origin) return h;
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const self = new URL(req.url).origin;
  if (origin === self || allowed.includes(origin) || allowed.includes('*')) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    h['Access-Control-Expose-Headers'] = 'Content-Disposition';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}
function originAllowed(req, env) {
  const origin = req.headers.get('Origin');
  if (!origin) return true; // 같은 출처 GET, 서버 간 호출
  return 'Access-Control-Allow-Origin' in corsHeaders(req, env);
}
const json = (req, env, status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...corsHeaders(req, env) },
});

// ---------- 투표 ----------
const normId = s => String(s ?? '').normalize('NFKC').replace(/[\s\-_.]/g, '').toUpperCase();
const normName = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

// ---------- 참여자 확인 ----------
// 학생: 학번 + 이름.   교수: 사번 + 본인이 정한 비밀번호(숫자 4자리) + 이름.
// 교수 비밀번호는 미리 나눠 주지 않는다. 그 사번으로 처음 넣은 4자리가 등록되고(해시만 저장), 다음부터는 같은 값이어야 한다.
// 같은 접속 주소(IP)에서 1시간에 PROF_MAX_FAILS 번 넘게 틀리면 잠시 막는다.
async function identify(req, env, body) {
  const role = body.role === 'prof' ? 'prof' : 'student';
  const name = normName(body.name);
  if (role === 'student') {
    const id = normId(body.studentId);
    if (!/^[0-9A-Z]{5,12}$/.test(id) || !/[0-9]/.test(id)) return { err: [400, 'BAD_ID'] };
    if (name.length < 2 || name.length > 60) return { err: [400, 'BAD_NAME'] };
    return { role, name, idHash: await hmacHex(env.ID_PEPPER, id) };
  }
  const id = normId(body.staffId);
  if (!/^[0-9A-Z]{3,12}$/.test(id) || !/[0-9]/.test(id)) return { err: [400, 'BAD_STAFF_ID'] };
  if (name.length < 2 || name.length > 60) return { err: [400, 'BAD_NAME'] };
  const pin = String(body.password ?? '').normalize('NFKC').trim();
  if (!/^[0-9]{4}$/.test(pin)) return { err: [400, 'BAD_PIN'] };
  const d = await db(env);
  const ih = await hmacHex(env.ID_PEPPER, 'i:' + ipKey(req));
  const maxFails = Math.max(1, int(env.PROF_MAX_FAILS, 60));
  const since = new Date(Date.now() - 3600_000).toISOString();
  const fails = Number((await d.prepare('SELECT COUNT(*) AS n FROM prof_tries WHERE ip_hash = ?1 AND created_at > ?2').bind(ih, since).first())?.n || 0);
  if (fails >= maxFails) return { err: [429, 'TOO_MANY_TRIES'] };
  const [idHash, pinHash] = await Promise.all([hmacHex(env.ID_PEPPER, 'p:' + id), hmacHex(env.ID_PEPPER, 'pin:' + id + ':' + pin)]);
  const now = new Date().toISOString();
  // 처음 들어온 사번이면 이 비밀번호가 등록된다(동시에 두 번 와도 먼저 들어간 것만 남는다). 그다음부터는 같은 값이어야 한다.
  const ins = await d.prepare('INSERT INTO prof_pins (id_hash, pin_hash, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(id_hash) DO NOTHING').bind(idHash, pinHash, now).run();
  const saved = (await d.prepare('SELECT pin_hash FROM prof_pins WHERE id_hash = ?1').bind(idHash).first())?.pin_hash;
  if (!saved || !(await safeEqual(pinHash, String(saved)))) {
    await d.prepare('INSERT INTO prof_tries (ip_hash, created_at) VALUES (?1, ?2)').bind(ih, now).run();
    return { err: [403, 'BAD_PROF_CODE'] };
  }
  return { role, name, idHash, registered: !!(ins.meta && ins.meta.changes === 1) };
}

// 관리자: 교수가 비밀번호를 잊었을 때 그 사번의 비밀번호를 지운다 → 다음에 넣는 4자리가 새 비밀번호가 된다(투표·댓글 기록은 그대로)
async function adminProfReset(req, env) {
  let body;
  try { body = JSON.parse(await req.text()); } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }
  const id = normId(body.staffId);
  if (!/^[0-9A-Z]{3,12}$/.test(id) || !/[0-9]/.test(id)) return json(req, env, 400, { ok: false, code: 'BAD_STAFF_ID' });
  const d = await db(env);
  const res = await d.prepare('DELETE FROM prof_pins WHERE id_hash = ?1').bind(await hmacHex(env.ID_PEPPER, 'p:' + id)).run();
  return json(req, env, 200, { ok: true, removed: Number(res.meta?.changes || 0) });
}

async function vote(req, env) {
  const r = rules(env);
  if (r.state !== 'open') return json(req, env, 403, { ok: false, code: r.state === 'before' ? 'NOT_OPEN' : 'CLOSED' });
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });

  let body;
  try {
    const text = await req.text();
    if (text.length > 4000) throw new Error('too big');
    body = JSON.parse(text);
  } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }

  const who = await identify(req, env, body);
  if (who.err) return json(req, env, who.err[0], { ok: false, code: who.err[1] });

  const valid = await validNumbers(env);
  const raw = Array.isArray(body.choices) ? body.choices : [];
  const choices = [...new Set(raw.map(Number))];
  if (choices.length !== raw.length || choices.length < r.min || choices.length > r.max ||
      !choices.every(n => Number.isInteger(n) && valid.has(n))) {
    return json(req, env, 400, { ok: false, code: 'BAD_CHOICES', min: r.min, max: r.max });
  }
  choices.sort((a, b) => a - b);
  const device = typeof body.device === 'string' && /^[0-9a-f-]{8,40}$/i.test(body.device) ? body.device.toLowerCase() : null;

  const d = await db(env);
  // PRIMARY KEY 충돌이면 한 줄도 들어가지 않는다 → 동시에 두 번 눌러도 1회만 기록
  const res = await d.prepare(
    'INSERT INTO ballots (id_hash, name, choices, device, created_at, role) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(id_hash) DO NOTHING'
  ).bind(who.idHash, who.name, JSON.stringify(choices), device, new Date().toISOString(), who.role).run();
  if (!res.meta || res.meta.changes !== 1) return json(req, env, 409, { ok: false, code: 'ALREADY_VOTED' });
  return json(req, env, 200, { ok: true, choices, role: who.role });
}

// ---------- 좋아요 ----------
// 학번·이름 없이 누른다. 같은 기기(무작위 기기 ID)는 같은 성과물에 1번만, 다시 누르면 취소.
// 시크릿 창·저장소 삭제로 기기 ID 를 바꿔 가며 누르는 것을 줄이려고 접속 정보로도 상한을 둔다(값은 wrangler.jsonc 의 vars):
//   LIKE_MAX_PER_IP_UA  같은 IP + 같은 브라우저(User-Agent)가 한 성과물에 줄 수 있는 좋아요 수 (0 = 제한 없음)
//   LIKE_MAX_PER_IP     같은 IP 가 한 성과물에 줄 수 있는 좋아요 수 (0 = 제한 없음)
//   LIKE_MAX_PER_DEVICE 한 기기가 좋아요를 줄 수 있는 성과물 개수 (0 = 제한 없음)
// IP·User-Agent·기기 ID 는 ID_PEPPER 로 HMAC 해시한 값만 저장한다.
const likeLimits = env => ({
  perDevice: Math.max(0, int(env.LIKE_MAX_PER_DEVICE, 0)),
  perIpUa: Math.max(0, int(env.LIKE_MAX_PER_IP_UA, 20)),
  perIp: Math.max(0, int(env.LIKE_MAX_PER_IP, 100)),
});
const deviceOf = v => (typeof v === 'string' && /^[0-9a-f-]{16,40}$/i.test(v) ? v.toLowerCase() : null);
// IPv6 은 한 기기가 /64 안에서 주소를 바꿔 쓰므로 앞 4마디만 본다
function ipKey(req) {
  const ip = (req.headers.get('CF-Connecting-IP') || '').trim().toLowerCase() || 'unknown';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}
const RECOUNT = `INSERT INTO like_counts (entry_no, n) VALUES (?1, (SELECT COUNT(*) FROM likes WHERE entry_no = ?1))
  ON CONFLICT(entry_no) DO UPDATE SET n = excluded.n`;

async function likesGet(req, env, url) {
  const r = rules(env);
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  const d = await db(env);
  const device = deviceOf(url.searchParams.get('device'));
  const stmts = [d.prepare('SELECT entry_no AS no, n FROM like_counts WHERE n > 0')];
  if (device) stmts.push(d.prepare('SELECT entry_no AS no FROM likes WHERE device_hash = ?1').bind(await hmacHex(env.ID_PEPPER, 'd:' + device)));
  const [c, m] = await d.batch(stmts);
  const counts = {};
  for (const x of c.results) counts[x.no] = Number(x.n);
  return json(req, env, 200, { ok: true, state: r.state, counts, mine: m ? m.results.map(x => Number(x.no)) : [], maxPerDevice: likeLimits(env).perDevice });
}

async function like(req, env) {
  const r = rules(env);
  if (r.state !== 'open') return json(req, env, 403, { ok: false, code: r.state === 'before' ? 'NOT_OPEN' : 'CLOSED' });
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  let body;
  try {
    const text = await req.text();
    if (text.length > 1000) throw new Error('too big');
    body = JSON.parse(text);
  } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }
  const device = deviceOf(body.device);
  if (!device) return json(req, env, 400, { ok: false, code: 'BAD_DEVICE' });
  const no = body.no;
  if (!Number.isInteger(no) || !(await validNumbers(env)).has(no)) return json(req, env, 400, { ok: false, code: 'BAD_ENTRY' });

  const d = await db(env);
  const dh = await hmacHex(env.ID_PEPPER, 'd:' + device);
  const countOf = async () => Number((await d.prepare('SELECT n FROM like_counts WHERE entry_no = ?1').bind(no).first())?.n || 0);

  if (body.on === false) {                                   // 취소
    const [del] = await d.batch([
      d.prepare('DELETE FROM likes WHERE device_hash = ?1 AND entry_no = ?2').bind(dh, no),
      d.prepare(RECOUNT).bind(no),
    ]);
    return json(req, env, 200, { ok: true, liked: false, changed: del.meta.changes === 1, count: await countOf() });
  }

  const lim = likeLimits(env);
  const ip = ipKey(req), ua = (req.headers.get('User-Agent') || '').slice(0, 300);
  const [nh, ih] = await Promise.all([hmacHex(env.ID_PEPPER, 'n:' + ip + '|' + ua), hmacHex(env.ID_PEPPER, 'i:' + ip)]);
  // 상한 검사와 기록을 한 문장으로 처리(동시에 눌러도 상한을 넘지 않는다). 이미 누른 기기면 PRIMARY KEY 충돌로 아무 일도 없다.
  const [ins] = await d.batch([
    d.prepare(
      `INSERT INTO likes (device_hash, entry_no, net_hash, ip_hash, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE (?6 = 0 OR (SELECT COUNT(*) FROM likes WHERE entry_no = ?2 AND net_hash = ?3) < ?6)
         AND (?7 = 0 OR (SELECT COUNT(*) FROM likes WHERE entry_no = ?2 AND ip_hash = ?4) < ?7)
         AND (?8 = 0 OR (SELECT COUNT(*) FROM likes WHERE device_hash = ?1) < ?8)
       ON CONFLICT(device_hash, entry_no) DO NOTHING`
    ).bind(dh, no, nh, ih, new Date().toISOString(), lim.perIpUa, lim.perIp, lim.perDevice),
    d.prepare(RECOUNT).bind(no),
  ]);
  if (ins.meta.changes === 1) return json(req, env, 200, { ok: true, liked: true, changed: true, count: await countOf() });

  // 들어가지 않았다: 이미 눌렀거나(중복) 상한에 걸렸거나
  const [mine, devN] = await d.batch([
    d.prepare('SELECT 1 AS x FROM likes WHERE device_hash = ?1 AND entry_no = ?2').bind(dh, no),
    d.prepare('SELECT COUNT(*) AS n FROM likes WHERE device_hash = ?1').bind(dh),
  ]);
  if (mine.results.length) return json(req, env, 200, { ok: true, liked: true, changed: false, already: true, count: await countOf() });
  if (lim.perDevice && Number(devN.results[0].n) >= lim.perDevice) return json(req, env, 429, { ok: false, code: 'LIKE_DEVICE_LIMIT', max: lim.perDevice });
  return json(req, env, 429, { ok: false, code: 'LIKE_NET_LIMIT' });
}

// ---------- 댓글 ----------
// 쓰기: 학생(학번+이름) 또는 교수(사번+비밀번호+이름). 화면에는 이름과 '교수' 표시만 보인다.
// 상한(wrangler.jsonc 의 vars): COMMENT_MAX_LEN 글자 수, COMMENT_MAX_PER_ENTRY 한 사람이 한 성과물에 쓸 수 있는 수,
//   COMMENT_MAX_PER_PERSON 한 사람 전체, COMMENT_MAX_PER_IP_10MIN 같은 접속 주소가 10분에 쓸 수 있는 수
const commentLimits = env => ({
  len: Math.max(10, int(env.COMMENT_MAX_LEN, 300)),
  perEntry: Math.max(1, int(env.COMMENT_MAX_PER_ENTRY, 3)),
  perPerson: Math.max(1, int(env.COMMENT_MAX_PER_PERSON, 40)),
  perIp10: Math.max(1, int(env.COMMENT_MAX_PER_IP_10MIN, 200)),
});
const cleanText = s => String(s ?? '').normalize('NFKC').replace(/\r\n?/g, '\n')
  .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').replace(/\n{3,}/g, '\n\n').trim();
const commentRow = (x, dh) => ({ id: Number(x.id), role: x.role === 'prof' ? 'prof' : 'student', name: x.name, text: x.body, at: x.created_at, mine: !!(dh && x.device_hash === dh) });

async function commentsGet(req, env, url) {
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  const d = await db(env);
  const lim = commentLimits(env);
  const q = url.searchParams.get('no');
  if (q === null) {
    const c = await d.prepare('SELECT entry_no AS no, COUNT(*) AS n FROM comments WHERE hidden = 0 GROUP BY entry_no').all();
    const counts = {};
    for (const x of c.results) counts[x.no] = Number(x.n);
    return json(req, env, 200, { ok: true, state: rules(env).state, counts, maxLen: lim.len, prof: true });
  }
  const no = Number(q);
  if (!Number.isInteger(no) || !(await validNumbers(env)).has(no)) return json(req, env, 400, { ok: false, code: 'BAD_ENTRY' });
  const device = deviceOf(url.searchParams.get('device'));
  const dh = device ? await hmacHex(env.ID_PEPPER, 'd:' + device) : null;
  const r = await d.prepare('SELECT id, role, name, body, device_hash, created_at FROM comments WHERE entry_no = ?1 AND hidden = 0 ORDER BY id DESC LIMIT 200').bind(no).all();
  return json(req, env, 200, { ok: true, no, items: r.results.map(x => commentRow(x, dh)) });
}

async function commentPost(req, env) {
  const r = rules(env);
  if (!r.commentsOpen) return json(req, env, 403, { ok: false, code: r.state === 'before' ? 'NOT_OPEN' : 'CLOSED' });
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  let body;
  try {
    const text = await req.text();
    if (text.length > 6000) throw new Error('too big');
    body = JSON.parse(text);
  } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }
  const no = body.no;
  if (!Number.isInteger(no) || !(await validNumbers(env)).has(no)) return json(req, env, 400, { ok: false, code: 'BAD_ENTRY' });
  const lim = commentLimits(env);
  const text = cleanText(body.text);
  if (text.length < 1 || text.length > lim.len) return json(req, env, 400, { ok: false, code: 'BAD_TEXT', max: lim.len });
  const who = await identify(req, env, body);
  if (who.err) return json(req, env, who.err[0], { ok: false, code: who.err[1] });

  const d = await db(env);
  const device = deviceOf(body.device);
  const dh = device ? await hmacHex(env.ID_PEPPER, 'd:' + device) : null;
  const ih = await hmacHex(env.ID_PEPPER, 'i:' + ipKey(req));
  const now = new Date(), since = new Date(now.getTime() - 600_000).toISOString();
  // 상한 검사와 기록을 한 문장으로(동시에 보내도 상한을 넘지 않는다)
  const ins = await d.prepare(
    `INSERT INTO comments (entry_no, role, name, id_hash, body, device_hash, ip_hash, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE (SELECT COUNT(*) FROM comments WHERE id_hash = ?4 AND entry_no = ?1) < ?9
       AND (SELECT COUNT(*) FROM comments WHERE id_hash = ?4) < ?10
       AND (SELECT COUNT(*) FROM comments WHERE ip_hash = ?7 AND created_at > ?11) < ?12`
  ).bind(no, who.role, who.name, who.idHash, text, dh, ih, now.toISOString(), lim.perEntry, lim.perPerson, since, lim.perIp10).run();
  if (!ins.meta || ins.meta.changes !== 1) {
    const [a, b] = await d.batch([
      d.prepare('SELECT COUNT(*) AS n FROM comments WHERE id_hash = ?1 AND entry_no = ?2').bind(who.idHash, no),
      d.prepare('SELECT COUNT(*) AS n FROM comments WHERE id_hash = ?1').bind(who.idHash),
    ]);
    if (Number(a.results[0].n) >= lim.perEntry) return json(req, env, 429, { ok: false, code: 'COMMENT_ENTRY_LIMIT', max: lim.perEntry });
    if (Number(b.results[0].n) >= lim.perPerson) return json(req, env, 429, { ok: false, code: 'COMMENT_PERSON_LIMIT', max: lim.perPerson });
    return json(req, env, 429, { ok: false, code: 'COMMENT_RATE_LIMIT' });
  }
  const id = Number(ins.meta.last_row_id);
  const n = Number((await d.prepare('SELECT COUNT(*) AS n FROM comments WHERE entry_no = ?1 AND hidden = 0').bind(no).first())?.n || 0);
  return json(req, env, 200, { ok: true, count: n, item: { id, role: who.role, name: who.name, text, at: now.toISOString(), mine: !!dh } });
}

async function commentDelete(req, env) {
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  let body;
  try { body = JSON.parse((await req.text()).slice(0, 1000)); } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }
  const device = deviceOf(body.device);
  if (!device || !Number.isInteger(body.id)) return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' });
  const d = await db(env);
  const dh = await hmacHex(env.ID_PEPPER, 'd:' + device);
  const row = await d.prepare('SELECT entry_no AS no FROM comments WHERE id = ?1 AND device_hash = ?2').bind(body.id, dh).first();
  if (!row) return json(req, env, 404, { ok: false, code: 'NOT_YOURS' });
  await d.prepare('DELETE FROM comments WHERE id = ?1 AND device_hash = ?2').bind(body.id, dh).run();
  const n = Number((await d.prepare('SELECT COUNT(*) AS n FROM comments WHERE entry_no = ?1 AND hidden = 0').bind(row.no).first())?.n || 0);
  return json(req, env, 200, { ok: true, no: Number(row.no), count: n });
}

async function adminComments(req, env) {
  const d = await db(env);
  const r = await d.prepare('SELECT id, entry_no, role, name, id_hash, body, hidden, created_at FROM comments ORDER BY id DESC LIMIT 2000').all();
  return json(req, env, 200, { ok: true, items: r.results.map(x => ({ id: Number(x.id), no: Number(x.entry_no), role: x.role, name: x.name, who: x.id_hash.slice(0, 12), text: x.body, hidden: !!x.hidden, at: x.created_at })) });
}
async function adminComment(req, env) {
  let body;
  try { body = JSON.parse((await req.text()).slice(0, 1000)); } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }
  if (!Number.isInteger(body.id)) return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' });
  const d = await db(env);
  const res = body.delete === true
    ? await d.prepare('DELETE FROM comments WHERE id = ?1').bind(body.id).run()
    : await d.prepare('UPDATE comments SET hidden = ?2 WHERE id = ?1').bind(body.id, body.hidden ? 1 : 0).run();
  return json(req, env, res.meta.changes === 1 ? 200 : 404, { ok: res.meta.changes === 1 });
}

// ---------- 조회수 ----------
// 성과물 영상을 재생하면 1회. 같은 기기는 성과물마다 1번만 센다(0번 = 종합영상). 학번 없이 센다.
// VIEW_MAX_PER_IP: 같은 접속 주소가 한 성과물에 올릴 수 있는 조회수(0 = 제한 없음). 기기 ID 를 바꿔 가며 부풀리는 것을 줄인다.
const viewLimit = env => Math.max(0, int(env.VIEW_MAX_PER_IP, 500));
const VIEW_RECOUNT = `INSERT INTO view_counts (entry_no, n) VALUES (?1, (SELECT COUNT(*) FROM views WHERE entry_no = ?1))
  ON CONFLICT(entry_no) DO UPDATE SET n = excluded.n`;

async function viewsGet(req, env) {
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  const d = await db(env);
  const c = await d.prepare('SELECT entry_no AS no, n FROM view_counts WHERE n > 0').all();
  const counts = {};
  for (const x of c.results) counts[x.no] = Number(x.n);
  return json(req, env, 200, { ok: true, state: rules(env).state, counts });
}

async function viewPost(req, env) {
  const r = rules(env);
  if (r.state !== 'open') return json(req, env, 403, { ok: false, code: r.state === 'before' ? 'NOT_OPEN' : 'CLOSED' });
  if (!env.ID_PEPPER) return json(req, env, 503, { ok: false, code: 'NOT_CONFIGURED' });
  let body;
  try {
    const text = await req.text();
    if (text.length > 1000) throw new Error('too big');
    body = JSON.parse(text);
  } catch { return json(req, env, 400, { ok: false, code: 'BAD_REQUEST' }); }
  const device = deviceOf(body.device);
  if (!device) return json(req, env, 400, { ok: false, code: 'BAD_DEVICE' });
  const no = body.no;
  if (!Number.isInteger(no) || !(no === 0 || (await validNumbers(env)).has(no))) return json(req, env, 400, { ok: false, code: 'BAD_ENTRY' });

  const d = await db(env);
  const [dh, ih] = await Promise.all([hmacHex(env.ID_PEPPER, 'd:' + device), hmacHex(env.ID_PEPPER, 'i:' + ipKey(req))]);
  // 이미 센 기기면 PRIMARY KEY 충돌로 아무 일도 없다. 상한 검사와 기록을 한 문장으로 처리한다.
  const [ins] = await d.batch([
    d.prepare(
      `INSERT OR IGNORE INTO views (entry_no, device_hash, ip_hash, created_at)
       SELECT ?1, ?2, ?3, ?4
       WHERE ?5 = 0 OR (SELECT COUNT(*) FROM views WHERE entry_no = ?1 AND ip_hash = ?3) < ?5`
    ).bind(no, dh, ih, new Date().toISOString(), viewLimit(env)),
    d.prepare(VIEW_RECOUNT).bind(no),
  ]);
  const n = Number((await d.prepare('SELECT n FROM view_counts WHERE entry_no = ?1').bind(no).first())?.n || 0);
  return json(req, env, 200, { ok: true, no, counted: ins.meta.changes === 1, count: n });
}

// ---------- 관리자 ----------
async function isAdmin(req, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16) return false;
  const auth = req.headers.get('Authorization') || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return key ? safeEqual(key, env.ADMIN_KEY) : false;
}

async function tally(env) {
  const d = await db(env);
  const [t, c, dev, days, lk, lkDev, roles, cm, vw] = await Promise.all([
    d.prepare("SELECT j.value AS no, COUNT(*) AS votes, SUM(CASE WHEN b.role = 'prof' THEN 1 ELSE 0 END) AS prof FROM ballots b, json_each(b.choices) j GROUP BY j.value ORDER BY votes DESC, no ASC").all(),
    d.prepare('SELECT COUNT(*) AS voters, MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM ballots').first(),
    d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(c), 0) AS ballots FROM (SELECT COUNT(*) AS c FROM ballots WHERE device IS NOT NULL GROUP BY device HAVING c > 1)').first(),
    d.prepare("SELECT substr(datetime(created_at, '+9 hours'), 1, 10) AS day, COUNT(*) AS voters FROM ballots GROUP BY day ORDER BY day").all(),
    d.prepare('SELECT entry_no AS no, n FROM like_counts WHERE n > 0 ORDER BY n DESC, entry_no ASC').all(),
    d.prepare('SELECT COUNT(DISTINCT device_hash) AS devices, MAX(created_at) AS last_at FROM likes').first(),
    d.prepare("SELECT SUM(CASE WHEN role = 'prof' THEN 1 ELSE 0 END) AS prof, COUNT(*) AS n FROM ballots").first(),
    d.prepare('SELECT entry_no AS no, COUNT(*) AS n, SUM(hidden) AS hidden FROM comments GROUP BY entry_no').all(),
    d.prepare('SELECT entry_no AS no, n FROM view_counts WHERE n > 0 ORDER BY n DESC, entry_no ASC').all(),
  ]);
  // votes = 전체, prof = 그중 교수 표, student = 학생 표
  const tallies = t.results.map(x => ({ no: Number(x.no), votes: Number(x.votes), prof: Number(x.prof || 0), student: Number(x.votes) - Number(x.prof || 0) }));
  const comments = cm.results.map(x => ({ no: Number(x.no), comments: Number(x.n) - Number(x.hidden || 0), hidden: Number(x.hidden || 0) }));
  const likes = lk.results.map(x => ({ no: Number(x.no), likes: Number(x.n) }));
  return {
    likes, totalLikes: likes.reduce((s, x) => s + x.likes, 0), likeDevices: lkDev.devices, lastLikeAt: lkDev.last_at,
    // 조회수: views = 성과물 영상(0번 제외), showcaseViews = 종합영상(0번)
    views: vw.results.filter(x => Number(x.no) !== 0).map(x => ({ no: Number(x.no), views: Number(x.n) })),
    totalViews: vw.results.filter(x => Number(x.no) !== 0).reduce((s, x) => s + Number(x.n), 0),
    showcaseViews: Number(vw.results.find(x => Number(x.no) === 0)?.n || 0), viewLimit: viewLimit(env),
    likeLimits: likeLimits(env),
    totalVoters: c.voters, totalVotes: tallies.reduce((s, x) => s + x.votes, 0),
    profVoters: Number(roles.prof || 0), studentVoters: Number(roles.n || 0) - Number(roles.prof || 0),
    comments, totalComments: comments.reduce((s, x) => s + x.comments, 0), hiddenComments: comments.reduce((s, x) => s + x.hidden, 0),
    commentLimits: commentLimits(env),
    firstAt: c.first_at, lastAt: c.last_at,
    sharedDevices: { devices: dev.n, ballots: dev.ballots },
    perDay: days.results, tallies,
  };
}

const csvCell = v => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const csv = rows => '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const kst = iso => { const t = new Date(Date.parse(iso) + 9 * 3600_000); return t.toISOString().replace('T', ' ').slice(0, 19); };

async function exportCsv(req, env, url) {
  const d = await db(env);
  let rows, file;
  if (url.searchParams.get('type') === 'ballots') {
    const all = await d.prepare('SELECT * FROM ballots ORDER BY created_at').all();
    rows = [['투표시각(KST)', '구분', '이름', '학번·사번 해시(앞 12자리)', '선택1', '선택2', '선택3', '기기표식(앞 8자리)']];
    for (const b of all.results) {
      const ch = JSON.parse(b.choices);
      rows.push([kst(b.created_at), b.role === 'prof' ? '교수' : '학생', b.name, b.id_hash.slice(0, 12), ch[0] ?? '', ch[1] ?? '', ch[2] ?? '', (b.device || '').slice(0, 8)]);
    }
    file = 'uc_vote_ballots.csv';
  } else if (url.searchParams.get('type') === 'comments') {
    const all = await d.prepare('SELECT * FROM comments ORDER BY entry_no, id').all();
    rows = [['번호', '작성시각(KST)', '구분', '이름', '학번·사번 해시(앞 12자리)', '댓글', '숨김']];
    for (const c of all.results) rows.push([c.entry_no, kst(c.created_at), c.role === 'prof' ? '교수' : '학생', c.name, c.id_hash.slice(0, 12), c.body, c.hidden ? '숨김' : '']);
    file = 'uc_vote_comments.csv';
  } else {
    let entries = listOf(bundledEntries);
    if (env.ENTRIES_URL) { try { const r = await fetch(env.ENTRIES_URL); if (r.ok) entries = listOf(await r.json()); } catch { /* 묶인 사본 */ } }
    const t = await tally(env);
    const votes = new Map(t.tallies.map(x => [x.no, x.votes]));
    const profV = new Map(t.tallies.map(x => [x.no, x.prof]));
    const cmt = new Map(t.comments.map(x => [x.no, x.comments]));
    const vws = new Map(t.views.map(x => [x.no, x.views]));
    const known = new Set(entries.map(e => Number(e.no)));
    const likes = new Map(t.likes.map(x => [x.no, x.likes]));
    const list = entries.map(e => ({ ...e, no: Number(e.no), votes: votes.get(Number(e.no)) || 0, likes: likes.get(Number(e.no)) || 0 }));
    for (const no of new Set([...votes.keys(), ...likes.keys()])) {
      if (!known.has(no)) list.push({ no, votes: votes.get(no) || 0, likes: likes.get(no) || 0, who: '(목록에 없는 번호)' });
    }
    // 같은 수면 같은 순위(1, 2, 2, 4 …)
    const rankBy = key => {
      const m = new Map(); let rank = 0, prev = null;
      [...list].sort((a, b) => b[key] - a[key] || a.no - b.no).forEach((e, i) => { if (e[key] !== prev) { rank = i + 1; prev = e[key]; } m.set(e.no, rank); });
      return m;
    };
    const voteRank = rankBy('votes'), likeRank = rankBy('likes');
    const byLikes = url.searchParams.get('sort') === 'likes';     // ?sort=likes 면 좋아요 순으로 줄을 세운다
    list.sort((a, b) => (byLikes ? b.likes - a.likes || b.votes - a.votes : b.votes - a.votes || b.likes - a.likes) || a.no - b.no);
    rows = [['득표순위', '번호', '득표수', '학생 표', '교수 표', '좋아요수', '좋아요순위', '댓글수', '조회수', '과목', '학생·팀', 'Student/Team', '지도교수', '내용']];
    for (const e of list) {
      const pv = profV.get(e.no) || 0;
      rows.push([voteRank.get(e.no), e.no, e.votes, e.votes - pv, pv, e.likes, likeRank.get(e.no), cmt.get(e.no) || 0, vws.get(e.no) || 0, e.course || '', e.who || '', e.who_en || '', e.prof || '', e.what || '']);
    }
    rows.push([]); rows.push(['총 투표자 수', t.totalVoters]); rows.push(['학생 투표자 수', t.studentVoters]); rows.push(['교수 투표자 수', t.profVoters]);
    rows.push(['총 득표수', t.totalVotes]); rows.push(['총 댓글 수', t.totalComments]); rows.push(['총 조회수(성과물 영상)', t.totalViews]); rows.push(['종합영상 조회수', t.showcaseViews]);
    rows.push(['총 좋아요 수', t.totalLikes]); rows.push(['좋아요를 누른 기기 수', t.likeDevices]);
    file = byLikes ? 'uc_vote_results_by_likes.csv' : 'uc_vote_results.csv';
  }
  return new Response(csv(rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${file}"`, ...corsHeaders(req, env),
    },
  });
}

// ---------- 라우터 ----------
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, '');
    if (p.startsWith('/media/')) {   // 영상은 Worker 에 올리지 않는다(파일당 25MiB 제한) → GitHub Pages 로 넘긴다
      const base = String(env.MEDIA_BASE || '').replace(/\/+$/, '');
      return base ? Response.redirect(base + url.pathname + url.search, 302) : new Response('Not found', { status: 404 });
    }
    if (!p.startsWith('/api')) {
      return env.ASSETS ? env.ASSETS.fetch(req) : new Response('Not found', { status: 404 });
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    if (!originAllowed(req, env)) return json(req, env, 403, { ok: false, code: 'ORIGIN_NOT_ALLOWED' });
    try {
      if (p === '/api/status' && req.method === 'GET') {
        const r = rules(env);
        return json(req, env, 200, { ok: true, state: r.state, minVotes: r.min, maxVotes: r.max, openAt: r.openAt, closeAt: r.closeAt, configured: !!(env.ID_PEPPER && env.DB), prof: true, comments: true, commentsOpen: r.commentsOpen, views: true });
      }
      // 목록 번호를 바꾼 뒤, 옛 번호로 열려 있던 화면에서 오는 요청은 거절한다(다른 성과물로 기록되는 것을 막는다). 화면은 ?lv=<LIST_V> 를 붙여 보낸다.
      if (env.LIST_V && req.method === 'POST' && (p === '/api/vote' || p === '/api/like' || p === '/api/view' || p === '/api/comment') && url.searchParams.get('lv') !== env.LIST_V) {
        return json(req, env, 409, { ok: false, code: 'STALE_LIST' });
      }
      if (p === '/api/vote' && req.method === 'POST') return await vote(req, env);
      if (p === '/api/likes' && req.method === 'GET') return await likesGet(req, env, url);
      if (p === '/api/like' && req.method === 'POST') return await like(req, env);
      if (p === '/api/views' && req.method === 'GET') return await viewsGet(req, env);
      if (p === '/api/view' && req.method === 'POST') return await viewPost(req, env);
      if (p === '/api/comments' && req.method === 'GET') return await commentsGet(req, env, url);
      if (p === '/api/comment' && req.method === 'POST') return await commentPost(req, env);
      if (p === '/api/comment/delete' && req.method === 'POST') return await commentDelete(req, env);
      if (p.startsWith('/api/admin/')) {
        if (!(await isAdmin(req, env))) return json(req, env, 401, { ok: false, code: 'UNAUTHORIZED' });
        if (p === '/api/admin/results' && req.method === 'GET') return json(req, env, 200, { ok: true, ...(await tally(env)) });
        if (p === '/api/admin/export.csv' && req.method === 'GET') return await exportCsv(req, env, url);
        if (p === '/api/admin/comments' && req.method === 'GET') return await adminComments(req, env);
        if (p === '/api/admin/comment' && req.method === 'POST') return await adminComment(req, env);
        if (p === '/api/admin/prof-reset' && req.method === 'POST') return await adminProfReset(req, env);
      }
      return json(req, env, 404, { ok: false, code: 'NOT_FOUND' });
    } catch (e) {
      console.error(e && e.stack || e);
      return json(req, env, 500, { ok: false, code: 'SERVER_ERROR' });
    }
  },
};
