#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════
   build-web.mjs —— 生成可直接托管的静态站点（dist-web/）

   为什么需要这一步（而不能把 src/ 直接当站点根）：
   本地 serve.js 以项目根为根、/ 重定向到 /src/index.html，
   所以 index.html 的 importmap 写的是 "../vendor/three.module.js"
   —— 相对文档 URL 回退到项目根。托管在站点根时文档是
   /index.html，"../vendor" 会指到根外面 → 404。
   本脚本把 src 与 vendor 摊平进 dist-web，并把 importmap
   改写成 "./vendor/"，其余一字不动。

   产物清单（自检不过就非零退出，Vercel 构建会跟着红）：
     dist-web/index.html      importmap 已指向 ./vendor/
     dist-web/*.js            core/scene/main/... （除 test-clause.mjs）
     dist-web/assets/**       立绘 / 剪影 / 音效等
     dist-web/favicon.svg
     dist-web/og.png           分享卡图（tools/og-shot.cjs 拍进 src/，随源走）
     dist-web/vendor/**       three.js r169 + jsm addons

   跑法：node tools/build-web.mjs
   ═══════════════════════════════════════════════════════════ */
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC  = join(ROOT, 'src');
const OUT  = join(ROOT, 'dist-web');

/* ── 为什么不用 fs.cpSync ──
   本机这个 node 版本在沙箱里执行 cpSync(目录) 会被直接杀掉：
   进程静默退出、退出码 127、stdout/stderr 一行都没有（实测两次，
   单文件 copyFileSync 正常）。换成自写的递归拷贝，行为可预期。 */
function copyTree(from, to){
  if(statSync(from).isDirectory()){
    mkdirSync(to, { recursive: true });
    for(const name of readdirSync(from)) copyTree(join(from, name), join(to, name));
  } else {
    copyFileSync(from, to);
  }
}

/* 1. 目的地就位。
   早先是「rmSync 整个 dist-web 再重建」—— 递归删 72 个文件会撞上本机
   的批量删除保护（阈值 50，直接抛错），构建跑不起来。改成**覆盖写**：
   文件逐个覆盖，不做整目录删除。
   代价：源里删掉的文件会残留在产物里。当前产物与 src/ 一一对应，
   真遇到（比如换了素材集合），手动删一次 dist-web 即可。 */
mkdirSync(OUT, { recursive: true });

/* 2. src 全量拷贝（test-clause.mjs 是 node 自测脚本，不属于网页） */
for(const name of readdirSync(SRC)){
  if(name === 'test-clause.mjs') continue;
  copyTree(join(SRC, name), join(OUT, name));
}

/* 3. vendor 摊平到根：../vendor → ./vendor */
copyTree(join(ROOT, 'vendor'), join(OUT, 'vendor'));
const idxPath = join(OUT, 'index.html');
let html = readFileSync(idxPath, 'utf8');
const before = html;
html = html.replaceAll('"../vendor/', '"./vendor/');
if(html === before){
  console.error('✗ importmap 里没找到 "../vendor/ —— 源头路径变了，先改这里再发包');
  process.exit(1);
}
if(html.includes('"../')){
  console.error('✗ index.html 仍残留 "../ 引用（会指到站点根之外），逐个改掉：');
  for(const line of html.split('\n')) if(line.includes('"../')) console.error('   ' + line.trim().slice(0, 90));
  process.exit(1);
}
writeFileSync(idxPath, html);

/* 4. 自检：缺一样都是部署事故，就地红掉 */
const need = [
  'index.html', 'favicon.svg', 'main.js', 'core.js', 'scene.js',
  'vendor/three.module.js', 'vendor/jsm', 'assets/dolls', 'assets/busts', 'og.png',
];
const missing = need.filter(n => !existsSync(join(OUT, n)));
if(missing.length){ console.error('✗ 产物缺件：' + missing.join(', ')); process.exit(1); }
const dolls = readdirSync(join(OUT, 'assets/dolls')).filter(f => f.endsWith('.png')).length;
const busts = readdirSync(join(OUT, 'assets/busts')).filter(f => f.endsWith('.png')).length;
if(dolls < 40 || busts < 8){
  console.error(`✗ 素材数量不对：dolls=${dolls}(应≥40) busts=${busts}(应≥8)`);
  process.exit(1);
}
const sizeMB = (n => (n/1048576).toFixed(1))(statSync(OUT).size ?? 0);
console.log(`✓ dist-web 就绪：dolls=${dolls} busts=${busts} og=${existsSync(join(OUT,'og.png')) ? '有' : '缺'}`);
