// 울산과학대학교 국제학부 2026-2학기 성과공유회 투표 API (Cloudflare Worker + D1)
//
//   GET  /api/status                 투표 가능 여부·규칙
//   POST /api/vote                   { studentId, name, choices:[번호…], device }
//   GET  /api/admin/results          집계 (Authorization: Bearer <ADMIN_KEY>)
//   GET  /api/admin/export.csv       성과물별 득표 CSV   (?type=ballots 는 투표 원장)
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
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS ballots (
         id_hash TEXT PRIMARY KEY,
         name TEXT NOT NULL,
         choices TEXT NOT NULL,
         device TEXT,
         created_at TEXT NOT NULL
       )`).run();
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

// ---------- 관리자 ----------
async function isAdmin(req, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 16) return false;
  const auth = req.headers.get('Authorization') || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return key ? safeEqual(key, env.ADMIN_KEY) : false;
}

async function tally(env) {
  const d = await db(env);
  const [t, c, dev, days] = await Promise.all([
    d.prepare('SELECT j.value AS no, COUNT(*) AS votes FROM ballots b, json_each(b.choices) j GROUP BY j.value ORDER BY votes DESC, no ASC').all(),
    d.prepare('SELECT COUNT(*) AS voters, MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM ballots').first(),
    d.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(c), 0) AS ballots FROM (SELECT COUNT(*) AS c FROM ballots WHERE device IS NOT NULL GROUP BY device HAVING c > 1)').first(),
    d.prepare("SELECT substr(datetime(created_at, '+9 hours'), 1, 10) AS day, COUNT(*) AS voters FROM ballots GROUP BY day ORDER BY day").all(),
  ]);
  const tallies = t.results.map(x => ({ no: Number(x.no), votes: Number(x.votes) }));
  return {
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
    const list = entries.map(e => ({ ...e, no: Number(e.no), votes: votes.get(Number(e.no)) || 0 }));
    for (const x of t.tallies) if (!known.has(x.no)) list.push({ no: x.no, votes: x.votes, who: '(목록에 없는 번호)' });
    list.sort((a, b) => b.votes - a.votes || a.no - b.no);
    rows = [['순위', '번호', '득표수', '과목', '학생·팀', 'Student/Team', '지도교수', '내용']];
    let rank = 0, prev = null;
    list.forEach((e, i) => {
      if (e.votes !== prev) { rank = i + 1; prev = e.votes; }
      rows.push([rank, e.no, e.votes, e.course || '', e.who || '', e.who_en || '', e.prof || '', e.what || '']);
    });
    rows.push([]); rows.push(['총 투표자 수', t.totalVoters]); rows.push(['총 득표수', t.totalVotes]);
    file = 'uc_vote_results.csv';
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
