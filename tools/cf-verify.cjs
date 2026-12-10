/* 线上验收：打开已部署的站点，看资源有没有 404、three.js 起来没、
   8 张角色手牌在不在。沙箱里 curl 外网卡在代理上（CONNECT 502），
   所以验收只能在已登录的 Edge 里做 —— 它有正常网络。

   跑法：NODE_PATH=<workspace>/node_modules node tools/_cf-verify.cjs <baseUrl> */
const { chromium } = require('playwright-core');
const EXE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PROFILE = process.env.CF_EDGE_PROFILE || require('node:path').join(require('node:os').homedir(), '.workbuddy', 'tmp', 'cf-edge-profile');

(async () => {
  const base = (process.argv[2] || '').replace(/\/+$/, '');
  if (!base) { console.error('需要 baseUrl'); process.exit(2); }

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    executablePath: EXE, headless: false, viewport: null,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const bad = [];
  page.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()); });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e).slice(0, 160)));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });

  /* 直接 goto。about:blank 上的 fetch 探头是错的 —— null origin 跨域必被
     CORS 挡（实测 Failed to fetch），响应头用 page.on('response') 抓就行。 */
  try {
    await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch (e) {
    console.error('GOTO_FAIL —— ' + e.message.split('\n')[0] +
      '（若报 Download is starting，说明服务端把 HTML 当 octet-stream 发）');
    await ctx.close();
    process.exit(6);
  }
  await page.waitForTimeout(9000);

  const st = await page.evaluate(() => ({
    title: document.title,
    rack: document.querySelectorAll('#rack .rchip').length,
    silh: document.querySelectorAll('#rack .rchip img.silh').length,
    deck: document.querySelectorAll('#pDeck .hcard').length,
    three: !!document.querySelector('canvas'),
    booted: (document.body.innerText || '').includes('台沿') ||
            (document.body.innerText || '').length > 500,
  }));

  /* 关键资源单独探一次，别只看首屏 */
  const assets = {};
  for (const p of ['/vendor/three.module.js', '/assets/busts/custom.png',
                   '/assets/dolls/luxun_idle.png', '/og.png', '/favicon.svg',
                   '/assets/dolls/common.json']) {
    assets[p] = await page.evaluate(async u => {
      try { const r = await fetch(u, { method: 'GET' }); return r.status; }
      catch (e) { return 'ERR'; }
    }, base + p);
  }

  console.log('站点:', base);
  console.log('标题:', st.title);
  console.log('角色手牌:', st.rack, '其中剪影:', st.silh, '| 卡牌:', st.deck);
  console.log('canvas(three.js):', st.three, '| 页面已渲染:', st.booted);
  console.log('关键资源:', JSON.stringify(assets, null, 1));
  console.log('4xx/5xx:', bad.length ? bad.join('\n  ') : '无');
  console.log('运行时错误:', errs.length ? errs.join('\n  ') : '无');
  await page.screenshot({ path: require('path').join(__dirname, '_cf-shot.png') });
  await ctx.close();
})();
