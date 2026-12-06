// 울산과학대학교 국제학부 2026-2학기 성과공유회 투표 API (Cloudflare Worker + D1)
//
//   GET  /api/status                 투표 가능 여부·규칙
//   POST /api/vote                   { studentId, name, choices:[번호…], device }
//   GET  /api/likes?device=<기기ID>  성과물별 좋아요 수 + 이 기기가 누른 번호
//   POST /api/like                   { no, device, on:true|false }   좋아요 / 취소 (학번 없이)
//   GET  /api/admin/results          집계 (Authorization: Bearer <ADMIN_KEY>)
//   GET  /api/admin/export.csv       성과물별 득표·좋아요 CSV   (?sort=likes 좋아요 순, ?type=ballots 는 투표 원장)
//
// 비밀 값(저장소에 넣지 않음):  ADMIN_KEY, ID_PEPPER  →  `wrangler secret` / 로컬은 .dev.vars
// 학번은 HMAC-SHA256(ID_PEPPER, 학번) 해시로만 저장한다.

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
  return { min, max, state, openAt: env.OPEN_AT || null, closeAt: env.CLOSE_AT || null };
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
    ]);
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

  const id = normId(body.studentId);
  if (!/^[0-9A-Z]{5,12}$/.test(id) || !/[0-9]/.test(id)) return json(req, env, 400, { ok: false, code: 'BAD_ID' });
  const name = normName(body.name);
  if (name.length < 2 || name.length > 60) return json(req, env, 400, { ok: false, code: 'BAD_NAME' });

  const valid = await validNumbers(env);
  const raw = Array.isArray(body.choices) ? body.choices : [];
  const choices = [...new Set(raw.map(Number))];
  if (choices.length !== raw.length || choices.length < r.min || choices.length > r.max ||
      !choices.every(n => Number.isInteger(n) && valid.has(n))) {
    return json(req, env, 400, { ok: false, code: 'BAD_CHOICES', min: r.min, max: r.max });
  }
  choices.sort((a, b) => a - b);
  const device = typeof body.device === 'string' && /^[0-9a-f-]{8,40}$/i.test(body.device) ? body.device.toLowerCase() : null;

  const idHash = await hmacHex(env.ID_PEPPER, id);
  const d = await db(env);
  // PRIMARY KEY 충돌이면 한 줄도 들어가지 않는다 → 동시에 두 번 눌러도 1회만 기록
  const res = await d.prepare(
    'INSERT INTO ballots (id_hash, name, choices, device, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(id_hash) DO NOTHING'
  ).bind(idHash, name, JSON.stringify(choices), device, new Date().toISOString()).run();
  if (!res.meta || res.meta.changes !== 1) return json(req, env, 409, { ok: false, code: 'ALREADY_VOTED' });
  return json(req, env, 200, { ok: true, choices });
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

// ---------- 관리자 ----------
async function isAdmin(req, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16) return false;
  const auth = req.headers.get('Authorization') || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return key ? safeEqual(key, env.ADMIN_KEY) : false;
}

async function tally(env) {
  const d = await db(env);
  const [t, c, dev, days, lk, lkDev] = await Promise.all([
    d.prepare('SELECT j.value AS no, COUNT(*) AS votes FROM ballots b, json_each(b.choices) j GROUP BY j.value ORDER BY votes DESC, no ASC').all(),
    d.prepare('SELECT COUNT(*) AS voters, MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM ballots').first(),
    d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(c), 0) AS ballots FROM (SELECT COUNT(*) AS c FROM ballots WHERE device IS NOT NULL GROUP BY device HAVING c > 1)').first(),
    d.prepare("SELECT substr(datetime(created_at, '+9 hours'), 1, 10) AS day, COUNT(*) AS voters FROM ballots GROUP BY day ORDER BY day").all(),
    d.prepare('SELECT entry_no AS no, n FROM like_counts WHERE n > 0 ORDER BY n DESC, entry_no ASC').all(),
    d.prepare('SELECT COUNT(DISTINCT device_hash) AS devices, MAX(created_at) AS last_at FROM likes').first(),
  ]);
  const tallies = t.results.map(x => ({ no: Number(x.no), votes: Number(x.votes) }));
  const likes = lk.results.map(x => ({ no: Number(x.no), likes: Number(x.n) }));
  return {
    likes, totalLikes: likes.reduce((s, x) => s + x.likes, 0), likeDevices: lkDev.devices, lastLikeAt: lkDev.last_at,
    likeLimits: likeLimits(env),
    totalVoters: c.voters, totalVotes: tallies.reduce((s, x) => s + x.votes, 0),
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
    rows = [['투표시각(KST)', '이름', '학번해시(앞 12자리)', '선택1', '선택2', '선택3', '기기표식(앞 8자리)']];
    for (const b of all.results) {
      const ch = JSON.parse(b.choices);
      rows.push([kst(b.created_at), b.name, b.id_hash.slice(0, 12), ch[0] ?? '', ch[1] ?? '', ch[2] ?? '', (b.device || '').slice(0, 8)]);
    }
    file = 'uc_vote_ballots.csv';
  } else {
    let entries = listOf(bundledEntries);
    if (env.ENTRIES_URL) { try { const r = await fetch(env.ENTRIES_URL); if (r.ok) entries = listOf(await r.json()); } catch { /* 묶인 사본 */ } }
    const t = await tally(env);
    const votes = new Map(t.tallies.map(x => [x.no, x.votes]));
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
    rows = [['득표순위', '번호', '득표수', '좋아요수', '좋아요순위', '과목', '학생·팀', 'Student/Team', '지도교수', '내용']];
    for (const e of list) {
      rows.push([voteRank.get(e.no), e.no, e.votes, e.likes, likeRank.get(e.no), e.course || '', e.who || '', e.who_en || '', e.prof || '', e.what || '']);
    }
    rows.push([]); rows.push(['총 투표자 수', t.totalVoters]); rows.push(['총 득표수', t.totalVotes]);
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
    if (!p.startsWith('/api')) {
      return env.ASSETS ? env.ASSETS.fetch(req) : new Response('Not found', { status: 404 });
    }
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    if (!originAllowed(req, env)) return json(req, env, 403, { ok: false, code: 'ORIGIN_NOT_ALLOWED' });
    try {
      if (p === '/api/status' && req.method === 'GET') {
        const r = rules(env);
        return json(req, env, 200, { ok: true, state: r.state, minVotes: r.min, maxVotes: r.max, openAt: r.openAt, closeAt: r.closeAt, configured: !!(env.ID_PEPPER && env.DB) });
      }
      if (p === '/api/vote' && req.method === 'POST') return await vote(req, env);
      if (p === '/api/likes' && req.method === 'GET') return await likesGet(req, env, url);
      if (p === '/api/like' && req.method === 'POST') return await like(req, env);
      if (p.startsWith('/api/admin/')) {
        if (!(await isAdmin(req, env))) return json(req, env, 401, { ok: false, code: 'UNAUTHORIZED' });
        if (p === '/api/admin/results' && req.method === 'GET') return json(req, env, 200, { ok: true, ...(await tally(env)) });
        if (p === '/api/admin/export.csv' && req.method === 'GET') return await exportCsv(req, env, url);
      }
      return json(req, env, 404, { ok: false, code: 'NOT_FOUND' });
    } catch (e) {
      console.error(e && e.stack || e);
      return json(req, env, 500, { ok: false, code: 'SERVER_ERROR' });
    }
  },
};
