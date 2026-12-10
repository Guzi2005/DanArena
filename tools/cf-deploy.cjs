/* Cloudflare 上传 dist-web（面板 Upload and deploy）—— 修复目录结构版。
   ── 上一版为什么失败 ──
   上传框是 webkitdirectory，Playwright 的 setInputFiles 走 CDP
   DOM.setFileInputFiles，只会填文件本体，不会填 webkitRelativePath；
   Cloudflare 的 UI 收到 72 个文件但层级全被拍平（截图证实 assets/ 消失）。
   ── 这一版怎么修 ──
   在**页面上下文里手工构造 File 对象**：atob 解码 → Uint8Array → File →
   Object.defineProperty 把 webkitRelativePath 写成 'dist-web/assets/...'，
   经 DataTransfer 塞进输入框再派发 change。浏览器用户拖整个文件夹进来时
   长的就是这副样子 —— Cloudflare 会剥掉首段目录名，子目录结构就保住了。

   双保险：塞完先读 UI 文本，确认出现 assets/ 子路径才点 Deploy；
   还是拍平就中止退出（码 4），绝不发一个必坏的站。

   退出码：0=已提交  4=结构仍是平的（中止）  5=失败 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const EXE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PROFILE = process.env.CF_EDGE_PROFILE || require('node:path').join(require('node:os').homedir(), '.workbuddy', 'tmp', 'cf-edge-profile');
const ACCT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCT) throw new Error('请先设置 CLOUDFLARE_ACCOUNT_ID 环境变量');
const DIST = path.join(__dirname, '..', 'dist-web');
const ROOT = 'dist-web';          /* 模拟拖入整个文件夹时的首段目录名 */
const NAME = 'dan-arena';

/* MIME 表：File 构造时必须给 type —— 上一版没给，全站资源都成了
   application/octet-stream，浏览器不渲染改弹下载（实测确诊）。 */
const MIME = { html: 'text/html', js: 'text/javascript', css: 'text/css',
               json: 'application/json', png: 'image/png', svg: 'image/svg+xml',
               ico: 'image/x-icon', txt: 'text/plain', woff2: 'font/woff2' };
const mimeOf = rel => MIME[rel.split('.').pop().toLowerCase()] || 'application/octet-stream';

/* 收集 dist-web 全部文件 → { 相对路径, base64 } */
const walk = (dir, base) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  const rel = base ? base + '/' + e.name : e.name;
  return e.isDirectory() ? walk(p, rel) : [{ rel, b64: fs.readFileSync(p).toString('base64') }];
});
const files = walk(DIST, '');
console.log('本地文件数:', files.length, '总体积约',
  (files.reduce((s, f) => s + f.b64.length * 0.75, 0) / 1048576).toFixed(1), 'MB');

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: EXE, headless: false, viewport: null,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || await ctx.newPage();

  await page.goto(`https://dash.cloudflare.com/${ACCT}/workers-and-pages/create`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4500);
  await page.locator('button:has-text("Upload your static files"), [role=button]:has-text("Upload your static files")')
    .first().click();
  await page.waitForTimeout(3000);
  const dirInput = page.locator('input[type=file][webkitdirectory]').first();
  await dirInput.waitFor({ state: 'attached', timeout: 15000 });

  /* ── 核心：页面上下文构造带相对路径的 File ── */
  /* MIME 表得作为参数传进页面 —— evaluate 的回调跑在浏览器里，
     拿不到 Node 作用域的 mimeOf（上一版就是这么红的）。 */
  const injected = await page.evaluate(({ list, root, mime }) => {
    const inp = document.querySelector('input[type=file][webkitdirectory]');
    inp.multiple = true;                       /* 程序赋值需要，浏览器拖拽时本就多文件 */
    const dt = new DataTransfer();
    for (const { rel, b64 } of list) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      /* name 也带完整相对路径：上一版只给 basename，结果 UI 照样拍平 ——
         说明 Cloudflare 的处理器读的是 f.name 而不是 webkitRelativePath。
         两条都给，走哪条都能保住层级。 */
      const f = new File([bytes], rel,
        { type: mime[rel.split('.').pop().toLowerCase()] || 'application/octet-stream' });
      Object.defineProperty(f, 'webkitRelativePath', { value: root + '/' + rel });
      dt.items.add(f);
    }
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return { n: inp.files.length,
             types: [...inp.files].slice(0, 4).map(f => f.type),
             names: [...inp.files].slice(0, 8).map(f => f.name),
             rels:  [...inp.files].slice(0, 8).map(f => f.webkitRelativePath) };
  }, { list: files, root: ROOT, mime: MIME });
  console.log('注入回读:', JSON.stringify(injected));
  await page.waitForTimeout(7000);

  /* ── 防线：UI 必须显示子路径，否则中止 ── */
  const ui = await page.evaluate(() => (document.body.innerText || ''));
  const nestedOk = /assets\/|vendor\//.test(ui);
  console.log('UI 显示子目录路径:', nestedOk);
  console.log('--- 上传区文本 ---\n' + ui.replace(/\n{2,}/g, '\n').slice(ui.indexOf('Upload and deploy') >= 0 ? ui.indexOf('Upload and deploy') : 0).slice(0, 1200));
  await page.screenshot({ path: path.join(__dirname, '_cf-shot.png') });
  if (!nestedOk) {
    console.error('ABORT —— UI 里仍是拍平的文件名，未点 Deploy。');
    await ctx.close();
    process.exit(4);
  }

  /* 项目名：覆盖自动生成的 holy-snow-e677 之类。
     前两版教训：① input[type=text] 第一个是侧栏搜索框；② fill() 定位不到
     这个框（探到 []）。换 React 安全的原生 setter：找到「值是自动名模式」
     的输入框，用 HTMLInputElement.prototype.value 的 setter 改值再派发
     input 事件 —— 这是改受控组件的标准姿势。 */
  const named = await page.evaluate((want) => {
    const AUTO = /^[a-z]+-[a-z]+-[a-z0-9]+$/;
    const inp = [...document.querySelectorAll('input')]
      .find(e => AUTO.test(e.value) || /name/i.test(e.placeholder || '') || /name/i.test(e.id || ''));
    if (!inp) return null;
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    set.call(inp, want);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return inp.value;
  }, NAME);
  console.log('Worker 名:', named || '未定位到，保留自动名');
  await page.waitForTimeout(1500);

  /* Deploy 按钮在文件上传完成前是 disabled 的（5.7MB 慢网时 30s
     都等不到，上一轮就是在这超时的）。等它真正 enabled 再点。 */
  const deployBtn = page.locator('button:has-text("Deploy"), [role=button]:has-text("Deploy")').first();
  await deployBtn.waitFor({ state: 'visible', timeout: 20000 });
  /* 上传完成前按钮 disabled（waitFor 的 state 不收 enabled，只能轮询） */
  let btnOn = false;
  for (let i = 0; i < 90; i++) {           /* 2s × 90 ≈ 3 分钟上限 */
    if (await deployBtn.isEnabled().catch(() => false)) { btnOn = true; break; }
    await page.waitForTimeout(2000);
  }
  if (!btnOn) {
    console.error('ABORT —— Deploy 按钮 3 分钟仍 disabled，上传疑似卡住。');
    await ctx.close();
    process.exit(7);
  }
  await deployBtn.click();
  console.log('已点 Deploy，等待部署……');

  let ok = false;
  for (let i = 0; i < 50; i++) {
    await page.waitForTimeout(3000);
    const st = await page.evaluate(() => ({ u: location.href, t: (document.body.innerText || '') }));
    if (/success|deployed|is live|visit/i.test(st.t) && !/\/create/.test(st.u)) {
      console.log('部署完成 URL:', st.u);
      ok = true; break;
    }
    if (i === 49) console.log('URL(末态):', st.u);
  }
  const final = await page.evaluate(() => (document.body.innerText || '').replace(/\n{2,}/g, '\n').slice(0, 2200));
  console.log('--- 终态文本 ---\n' + final);
  await page.screenshot({ path: path.join(__dirname, '_cf-shot.png') });
  await ctx.close();
  process.exit(ok ? 0 : 5);
})();
