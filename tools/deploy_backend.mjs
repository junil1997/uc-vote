// 투표 서버(Cloudflare Worker + D1)를 한 번에 올린다.
//   cd D:\hf_work\uc_vote
//   node tools/deploy_backend.mjs
// 하는 일: ① Cloudflare 로그인 확인(안 되어 있으면 브라우저 로그인 창을 띄움) ② D1 데이터베이스 uc-vote 준비
//          ③ Worker 배포 ④ 비밀 값(관리자 키·학번 해시용 값) 등록 ⑤ docs/config.json 의 API_BASE 기록 후 GitHub 에 올림
//          ⑥ 실제 주소로 상태·관리자 접근 확인 ⑦ ADMIN_접속정보.txt 갱신
// 여러 번 실행해도 된다(이미 있는 것은 다시 만들지 않는다).
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORKER = path.join(ROOT, 'worker');
const WRANGLER = path.join(WORKER, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const CONFIG = path.join(WORKER, 'wrangler.jsonc');
const SITE_CONFIG = path.join(ROOT, 'docs', 'config.json');
const SECRETS = path.join(ROOT, 'secrets.local.json');
const INFO = path.join(ROOT, 'ADMIN_접속정보.txt');
const DB_NAME = 'uc-vote';
const env = { ...process.env, npm_config_cache: process.env.npm_config_cache || 'D:\\hf_work\\.npm_cache' };

const say = s => console.log('\n▶ ' + s);
const die = s => { console.error('\n✖ ' + s); process.exit(1); };
function run(cmd, args, { cwd = WORKER, show = false, shell = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, shell, encoding: 'utf8', stdio: show ? 'inherit' : ['inherit', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), stdout: r.stdout || '' };
}
const wr = (args, opts) => run(process.execPath, [WRANGLER, ...args], opts);

if (!fs.existsSync(WRANGLER)) {
  say('wrangler 설치 (worker/node_modules)');
  if (run('npm', ['install', '--no-audit', '--no-fund'], { show: true, shell: true }).code !== 0) die('npm install 실패');
}
if (!fs.existsSync(SECRETS)) die('secrets.local.json 이 없습니다. (ADMIN_KEY, ID_PEPPER 를 담은 파일)');
const secrets = JSON.parse(fs.readFileSync(SECRETS, 'utf8'));
if ('PROF_CODE' in secrets) {   // 예전 공용 교수 비밀번호는 쓰지 않는다(교수가 각자 4자리를 정한다) → 파일에서 뺀다
  delete secrets.PROF_CODE;
  fs.writeFileSync(SECRETS, JSON.stringify(secrets, null, 2) + String.fromCharCode(10));
}

// ① 로그인
say('Cloudflare 로그인 확인');
const loggedIn = () => { const r = wr(['whoami']); return r.code === 0 && !/not (logged in|authenticated)/i.test(r.out); };
if (!loggedIn()) {
  console.log('로그인이 필요합니다. 브라우저 창이 열리면 Cloudflare 계정으로 로그인하고 [Allow] 를 눌러 주세요.');
  wr(['login'], { show: true });
  if (!loggedIn()) die('로그인이 확인되지 않았습니다. 다시 실행해 주세요.');
}
console.log('로그인 확인됨');

// ② D1
say(`D1 데이터베이스 "${DB_NAME}" 준비`);
const findDb = () => {
  const r = wr(['d1', 'list', '--json']);
  const at = r.stdout.search(/^\s*\[/m);                       // 안내 문구가 앞에 붙어도 JSON 배열부터 읽는다
  let list = null;
  try { list = JSON.parse(r.stdout.slice(at)); } catch { /* 아래에서 처리 */ }
  if (r.code !== 0 || at < 0 || !Array.isArray(list)) die('D1 목록을 읽지 못했습니다.\n' + r.out);
  return list.find(d => d.name === DB_NAME);
};
let dbInfo = findDb();
if (!dbInfo) {
  // 설정 파일은 아래에서 직접 고치므로 wrangler 가 묻지 않게 한다(그래도 물으면 보이도록 출력은 화면에 그대로 둔다)
  const r = wr(['d1', 'create', DB_NAME, '--update-config=false'], { show: true });
  if (r.code !== 0) die('D1 생성 실패');
  dbInfo = findDb();
}
if (!dbInfo) die('D1 데이터베이스를 찾지 못했습니다.');
const dbId = dbInfo.uuid || dbInfo.database_id;
let cfg = fs.readFileSync(CONFIG, 'utf8');
cfg = cfg.replace(/("database_id":\s*")[^"]*(")/, `$1${dbId}$2`);
fs.writeFileSync(CONFIG, cfg);
console.log('database_id 기록:', dbId);

// ③ 배포
say('Worker 배포');
const dep = wr(['deploy']);
console.log(dep.out.trim());
if (dep.code !== 0) die('배포 실패');
const url = (dep.out.match(/https:\/\/[\w.-]+\.workers\.dev/) || [])[0];
if (!url) die('배포 주소(workers.dev)를 찾지 못했습니다. 위 출력에서 주소를 확인해 docs/config.json 의 API_BASE 에 직접 적어 주세요.');

// ④ 비밀 값
say('비밀 값 등록 (ADMIN_KEY, ID_PEPPER)');
const sec = wr(['secret', 'bulk', SECRETS]);
if (sec.code !== 0) die('비밀 값 등록 실패\n' + sec.out);
wr(['secret', 'delete', 'PROF_CODE']);   // 예전 공용 교수 비밀번호가 남아 있으면 지운다(없으면 오류가 나고, 그대로 지나간다)
console.log('등록 완료');

// ⑤ 화면 쪽 설정 + GitHub
say('docs/config.json 의 API_BASE 기록');
const site = JSON.parse(fs.readFileSync(SITE_CONFIG, 'utf8'));
site.API_BASE = url;
fs.writeFileSync(SITE_CONFIG, JSON.stringify(site, null, 2) + '\n');
console.log('API_BASE =', url);
if (fs.existsSync(path.join(ROOT, '.git'))) {
  run('git', ['add', 'docs/config.json', 'worker/wrangler.jsonc'], { cwd: ROOT });
  const c = run('git', ['commit', '-m', '투표 서버 주소 연결'], { cwd: ROOT });
  if (c.code === 0) {
    const p = run('git', ['push'], { cwd: ROOT });
    console.log(p.code === 0 ? 'GitHub 에 올렸습니다. (GitHub Pages 반영까지 1~2분)' : 'git push 실패 — 직접 push 해 주세요.\n' + p.out);
  } else console.log('바뀐 내용 없음(이미 연결됨).');
}

// ⑥ 확인
say('실제 주소로 확인');
await new Promise(r => setTimeout(r, 4000));
let okStatus = false, okAdmin = false;
try {
  const s = await (await fetch(url + '/api/status')).json();
  okStatus = s.ok && s.configured && s.prof; console.log('상태:', JSON.stringify(s));
  const a = await fetch(url + '/api/admin/results', { headers: { Authorization: 'Bearer ' + secrets.ADMIN_KEY } });
  okAdmin = a.status === 200; console.log('관리자 접근:', a.status);
} catch (e) { console.log('확인 중 오류:', e.message); }

// ⑦ 접속 정보 파일
const pages = (site.SITE_URL || 'https://junil1997.github.io/uc-vote/').replace(/\/?$/, '/');
fs.writeFileSync(INFO, [
  '국제학부 2026-2학기 성과공유회 투표 — 접속 정보 (이 파일은 저장소에 올라가지 않습니다)',
  '',
  '설문(투표) 주소      : ' + pages,
  '관리자 집계 화면     : ' + pages + 'admin.html#key=' + secrets.ADMIN_KEY,
  '  (같은 화면, 서버쪽) : ' + url + '/admin.html#key=' + secrets.ADMIN_KEY,
  '관리자 키            : ' + secrets.ADMIN_KEY,
  '교수 비밀번호        : 따로 없음 — 교수님이 사번·이름과 함께 처음 넣는 숫자 4자리가 본인 비밀번호가 됩니다.',
  '                       잊으셨다면 관리자 집계 화면 맨 아래 [교수 비밀번호 초기화]에 사번을 넣으면 됩니다.',
  '투표 서버(API)       : ' + url,
  '저장소               : https://github.com/junil1997/uc-vote',
  '',
  '관리자 주소는 다른 사람에게 보내지 마세요. 키를 아는 사람은 집계와 투표 원장(이름 포함)을 볼 수 있습니다.',
  '서버 상태 확인: ' + (okStatus && okAdmin ? '정상 (' + new Date().toLocaleString('ko-KR') + ')' : '확인 필요'),
  '',
].join('\r\n'));

console.log(okStatus && okAdmin
  ? `\n✔ 끝났습니다.\n  설문 주소: ${pages}\n  관리자 주소·키: ${INFO}`
  : '\n! 배포는 됐지만 확인이 끝나지 않았습니다. 1분 뒤 다시 실행해 보세요.');
