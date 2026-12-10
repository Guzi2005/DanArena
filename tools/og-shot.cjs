/* OG 分享图：现场拍一张当前 UI 的剧照 → src/og.png
   （放 src/ 是源素材：build-web 原样拷进 dist-web，.vercelignore
    挡掉的 dist/ 不参与部署构建，放那里线上就拿不到了）
   构图：三位文学角色居中（鲁迅 / 尼采 / 祥林嫂），两叠手牌入画。
   跑法：node tools/og-shot.cjs（需 8848 常驻服务已起） */
const { chromium } = require('playwright-core');
const OUT = require('node:path').join(__dirname, '..', 'src', 'og.png');
const exe = process.env.CHROME || undefined;

(async () => {
  const b = await chromium.launch({ executablePath: exe,
    args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--no-sandbox'] });
  const p = await (await b.newContext({ viewport:{width:1600,height:900} })).newPage();
  await p.goto('http://127.0.0.1:8848/src/index.html',{waitUntil:'networkidle'});
  await p.waitForTimeout(9000);

  // 帧数等待器（SwiftShader ~6FPS，等帧不等墙钟）
  await p.evaluate(() => {
    const T = window.__TH; let n = 0;
    const o = T.update.bind(T); T.update = function(){ n++; o(); };
    window.__wf = k => new Promise(r => { const t=n+k, t0=performance.now();
      const tick=()=>{ if(n>=t||performance.now()-t0>25000) return r(); requestAnimationFrame(tick); }; tick(); });
  });

  // 请三位上场（按 role 判重，点已上场会叠纸偶）
  await p.evaluate(async () => {
    for(const id of ['luxun','nietz','xiang']){
      const c = document.querySelector(`#rack .rchip[data-role="${id}"]`);
      if(c && !window.__G.actors.some(a => a.role === id)){ c.click(); await window.__wf(3); }
    }
  });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: OUT });
  console.log('src/og.png 已写入');
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
