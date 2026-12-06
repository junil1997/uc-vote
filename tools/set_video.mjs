// 종합영상 연결: docs/config.json 의 VIDEO_URL 을 바꾸고 GitHub 에 올린다.
//   node tools/set_video.mjs "https://youtu.be/XXXXXXXXXXX"          유튜브(일부공개) 주소
//   node tools/set_video.mjs "https://....r2.dev/showcase.mp4"       mp4 직접 주소 (R2 등)
//   node tools/set_video.mjs "D:\...\국제학부_공식종합영상\최종.mp4"   로컬 파일 → 720p 로 줄여 저장소(docs/media)에 넣는다
//   옵션: --no-push  (GitHub 에 올리지 않고 파일만 바꿈)
// 로컬 파일 방식: GitHub 는 파일 1개 100MB 까지만 받으므로 95MB 아래가 되도록 화질을 맞춘다(8분 영상 기준 720p 약 1.5Mbps).
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CONFIG = path.join(ROOT, 'docs', 'config.json');
const args = process.argv.slice(2);
const push = !args.includes('--no-push');
const src = args.find(a => !a.startsWith('--'));
if (!src) { console.error('사용법: node tools/set_video.mjs <유튜브 주소 | mp4 주소 | 영상 파일 경로> [--no-push]'); process.exit(2); }
const sh = (cmd, a, opts = {}) => spawnSync(cmd, a, { encoding: 'utf8', cwd: ROOT, ...opts });

const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const toAdd = ['docs/config.json'];

if (/^https?:\/\//i.test(src)) {
  cfg.VIDEO_URL = src; cfg.VIDEO_POSTER = '';
  console.log('VIDEO_URL =', src);
} else {
  if (!fs.existsSync(src)) { console.error('파일이 없습니다: ' + src); process.exit(1); }
  const dur = parseFloat(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]).stdout);
  if (!(dur > 0)) { console.error('영상 길이를 읽지 못했습니다(ffprobe).'); process.exit(1); }
  const LIMIT_MB = 92, AUDIO_K = 96;
  const vk = Math.max(300, Math.min(2500, Math.floor(LIMIT_MB * 8192 / dur) - AUDIO_K - 20));   // 영상 비트레이트 상한(kbps)
  const dir = path.join(ROOT, 'docs', 'media');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'showcase.mp4'), poster = path.join(dir, 'showcase.jpg');
  console.log(`길이 ${(dur / 60).toFixed(1)}분 → 720p, 영상 최대 ${vk}kbps 로 변환합니다…`);
  const enc = sh('ffmpeg', ['-y', '-v', 'error', '-stats', '-i', src,
    '-vf', "scale='min(1280,iw)':-2:flags=lanczos,format=yuv420p", '-r', '30',
    '-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high', '-crf', '23', '-maxrate', vk + 'k', '-bufsize', 2 * vk + 'k',
    '-c:a', 'aac', '-b:a', AUDIO_K + 'k', '-ac', '2', '-movflags', '+faststart', out], { stdio: 'inherit' });
  if (enc.status !== 0) { console.error('ffmpeg 변환 실패'); process.exit(1); }
  const mb = fs.statSync(out).size / 1048576;
  console.log(`→ ${out} (${mb.toFixed(1)} MB)`);
  if (mb > 99) { console.error('100MB 를 넘어 GitHub 에 올릴 수 없습니다. 유튜브나 R2 주소를 쓰세요.'); process.exit(1); }
  sh('ffmpeg', ['-y', '-v', 'error', '-ss', String(Math.min(3, dur / 2)), '-i', out, '-frames:v', '1', '-q:v', '4', poster]);
  const v = Math.floor(fs.statSync(out).mtimeMs / 1000);
  cfg.VIDEO_URL = 'media/showcase.mp4?v=' + v;
  cfg.VIDEO_POSTER = fs.existsSync(poster) ? 'media/showcase.jpg?v=' + v : '';
  toAdd.push('docs/media/showcase.mp4'); if (cfg.VIDEO_POSTER) toAdd.push('docs/media/showcase.jpg');
}
fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + '\n');

if (push && fs.existsSync(path.join(ROOT, '.git'))) {
  sh('git', ['add', ...toAdd]);
  if (sh('git', ['commit', '-m', '종합영상 연결']).status === 0) {
    const p = sh('git', ['push']);
    console.log(p.status === 0 ? 'GitHub 에 올렸습니다. 1~2분 뒤 설문 화면에 반영됩니다.' : 'git push 실패:\n' + p.stderr);
  } else console.log('바뀐 내용이 없습니다.');
} else console.log('config.json 만 바꿨습니다(--no-push).');
