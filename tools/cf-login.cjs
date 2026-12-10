/* Cloudflare 登录（一次性，交互）—— 走 **Edge**，不是 playwright 自带的 chromium
   为什么换 Edge：用户指定。另外 Edge 正在运行（20+ 进程），所以**不能**
   复用默认 profile —— Chromium 的单实例锁会让新进程把 URL 交给已在跑的
   Edge 然后自己退出，Playwright 连不上。独立 profile 目录绕开这个锁。

   跑法：NODE_PATH=<workspace>/node_modules node tools/_cf-login.cjs
   产物：tools/_cf-state.json + 持久化 profile（后续脚本复用，不用再登）
   退出码：0=已登录  1=超时  2=环境错  3=窗口被关 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const EXE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PROFILE = process.env.CF_EDGE_PROFILE || require('node:path').join(require('node:os').homedir(), '.workbuddy', 'tmp', 'cf-edge-profile');
const STATE = path.join(__dirname, '_cf-state.json');
const WAIT_MS = 15 * 60 * 1000;

(async () => {
  let ctx;
  try {
    fs.mkdirSync(PROFILE, { recursive: true });
    ctx = await chromium.launchPersistentContext(PROFILE, {
      executablePath: EXE,
      headless: false,
      viewport: null,                  /* 用系统窗口尺寸，别压成固定视口 */
      args: ['--no-sandbox', '--disable-blink-features=AutomationControlled',
             '--no-first-run', '--no-default-browser-check'],
    });
  } catch (e) {
    console.error('LAUNCH_FAIL', e.message);
    process.exit(2);
  }

  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto('https://dash.cloudflare.com/login', { waitUntil: 'domcontentloaded' });
  console.log('Edge 窗口已打开 —— 请在里面登录 Cloudflare（含 2FA / 邮箱验证码）。');
  console.log('登录完成后**不要关窗口**，脚本检测到会自动存盘退出。等待中……');

  const t0 = Date.now();
  let ok = false, closed = false;
  while (Date.now() - t0 < WAIT_MS) {
    try { await page.waitForTimeout(2000); } catch { closed = true; break; }
    let u = '';
    try { u = page.url(); } catch { closed = true; break; }
    if (/dash\.cloudflare\.com/.test(u) && !/\/login/.test(u)) { ok = true; break; }
  }

  if (closed) {
    console.error('BROWSER_CLOSED —— 登录完成前窗口被关掉/崩溃，会话没保存。重跑即可。');
    try { await ctx.close(); } catch {}
    process.exit(3);
  }
  if (!ok) {
    console.error('LOGIN_TIMEOUT —— 15 分钟未检测到登录完成');
    await ctx.close();
    process.exit(1);
  }

  /* 一确认登录就存盘，不等后面的渲染等待 */
  await ctx.storageState({ path: STATE });
  console.log('登录已确认，state 落盘 ' + STATE);

  try {
    await page.waitForFunction(() => /Workers|Pages|Overview/i.test(document.body.innerText || ''),
      null, { timeout: 30000, polling: 500 });
  } catch { /* 认 URL 也算过，不卡这 */ }

  console.log('LOGGED_IN —— profile 留在 ' + PROFILE);
  await ctx.close();
  process.exit(0);
})();
