/* 更新**已上线**的 dan-arena Worker（新版本部署，不动自定义域绑定）。

   ── 为什么另开一个脚本 ──
   cf-deploy.cjs 走的是「Workers & Pages → Create → Upload your static
   files」，那条路**只能新建**：实测把名字填成已存在的 dan-arena 之后
   Deploy 按钮直接 disabled（3 分钟不动），流程建不出第二个同名 Worker，
   也不给你更新。删了重建更不行 —— 自定义域绑定会跟着一起没。
   所以更新要走 Worker 自己的 Deployments 页：
     workers/services/view/dan-arena/production/deployments → New deployment
   这个弹窗与新建页同构（file / folder + webkitdirectory + Deploy），
   注入手法完全通用：页面上下文构造 File，name 带相对路径 + 给 type。

   退出码：0=已提交  4=结构仍是平的（中止）  6=登录超时  7=Deploy 按钮始终不可用 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const EXE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PROFILE = process.env.CF_EDGE_PROFILE || require('node:path').join(require('node:os').homedir(), '.workbuddy', 'tmp', 'cf-edge-profile');
const ACCT = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!ACCT) throw new Error('请先设置 CLOUDFLARE_ACCOUNT_ID 环境变量');
const NAME = 'dan-arena';
const DIST = path.join(__dirname, '..', 'dist-web');
const ROOT = 'dist-web';
const URL = `https://dash.cloudflare.com/${ACCT}/workers/services/view/${NAME}/production/deployments`;
/* 会话过期时面板会把这个 URL 弹回 /login —— 此时「New deployment」永远等不到，
   报错长得很像选择器写错了（locator.click: Timeout）。所以先查登录态：
   没登录就在 Edge 窗口里等用户过一遍（含 2FA / 邮箱验证码），登录成功再继续。
   这样不用先单独跑一遍 cf-login.cjs，一个脚本走完。 */
const LOGIN_WAIT_MS = 20 * 60 * 1000;

const MIME = { html: 'text/html', js: 'text/javascript', css: 'text/css',
               json: 'application/json', png: 'image/png', svg: 'image/svg+xml',
               ico: 'image/x-icon', txt: 'text/plain', woff2: 'font/woff2' };
const walk = (dir, base) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  const rel = base ? base + '/' + e.name : e.name;
  return e.isDirectory() ? walk(p, rel) : [{ rel, b64: fs.readFileSync(p).toString('base64') }];
});
const files = walk(DIST, '');
console.log('本地文件数:', files.length,
  '总体积约', (files.reduce((s, f) => s + f.b64.length * 0.75, 0) / 1048576).toFixed(1), 'MB');

(async () => {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: EXE, headless: false, viewport: null,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);

  /* ── 登录闸门 ──
     注意：Cloudflare 在第二次 goto 后仍可能停在 /login（首次跳转有延迟，
     第一次导航后 5s 还没跳完就会漏检），所以每次导航后都重新闸门。 */
  let said = false;
  async function waitForLogin() {
    const t0 = Date.now();
    while (/\/login/.test(page.url()) && Date.now() - t0 < LOGIN_WAIT_MS) {
      if (!said) {
        console.log('面板要求登录 —— 请在刚打开的 Edge 窗口里登录 Cloudflare（含 2FA / 邮箱验证码）。');
        console.log('登录完成后不要关窗口，脚本会自动继续部署。等待中……');
        said = true;
      }
      await page.waitForTimeout(3000);
    }
    if (/\/login/.test(page.url())) {
      console.error('LOGIN_TIMEOUT —— 20 分钟未检测到登录完成，未做任何部署。');
      await ctx.close();
      process.exit(6);
    }
    if (said) console.log('登录已确认，继续部署。');
  }
  await waitForLogin();
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(8000);
  await waitForLogin();   // 第二次导航后可能仍在 /login，重新闸门

  const nb = page.locator('button:has-text("New deployment")').first();
  await nb.waitFor({ state:'visible', timeout:60000 });
  await nb.click();
  await page.waitForTimeout(3000);
  const dirInput = page.locator('input[type=file][webkitdirectory]').first();
  await dirInput.waitFor({ state: 'attached', timeout: 15000 });

  const injected = await page.evaluate(({ list, root, mime }) => {
    const inp = document.querySelector('input[type=file][webkitdirectory]');
    inp.multiple = true;
    const dt = new DataTransfer();
    for (const { rel, b64 } of list) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const f = new File([bytes], rel,
        { type: mime[rel.split('.').pop().toLowerCase()] || 'application/octet-stream' });
      Object.defineProperty(f, 'webkitRelativePath', { value: root + '/' + rel });
      dt.items.add(f);
    }
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return { n: inp.files.length,
             types: [...inp.files].slice(0, 3).map(f => f.type),
             names: [...inp.files].slice(0, 5).map(f => f.name) };
  }, { list: files, root: ROOT, mime: MIME });
  console.log('注入回读:', JSON.stringify(injected));
  await page.waitForTimeout(7000);

  /* 防线：UI 必须显示子目录层级，否则 Deploy 出去就是大面积 404 */
  const ui = await page.evaluate(() => (document.body.innerText || ''));
  const nestedOk = /assets\/|vendor\//.test(ui);
  console.log('UI 显示子目录路径:', nestedOk);
  if (!nestedOk) {
    console.error('ABORT —— UI 里仍是拍平的文件名，未点 Deploy。');
    await ctx.close();
    process.exit(4);
  }

  const btn = page.locator('button:has-text("Deploy"), [role=button]:has-text("Deploy")').first();
  await btn.waitFor({ state: 'visible', timeout: 20000 });
  /* 上传完成前按钮 disabled（waitFor 的 state 不收 enabled，只能轮询） */
  let on = false;
  for (let i = 0; i < 90; i++) {
    if (await btn.isEnabled().catch(() => false)) { on = true; break; }
    await page.waitForTimeout(2000);
  }
  if (!on) { console.error('ABORT —— Deploy 按钮 3 分钟仍 disabled。'); await ctx.close(); process.exit(7); }
  await btn.click();
  console.log('已点 Deploy，等待上线……');

  let ok = false;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(3000);
    const st = await page.evaluate(() => ({ u: location.href, t: (document.body.innerText || '') }));
    if (/success|deployed|is live|visit/i.test(st.t)) { console.log('部署完成:', st.u); ok = true; break; }
  }
  console.log('--- 终态 ---');
  console.log((await page.evaluate(() => (document.body.innerText || '').replace(/\n{2,}/g, '\n'))).slice(0, 900));
  await ctx.close();
  process.exit(ok ? 0 : 5);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
