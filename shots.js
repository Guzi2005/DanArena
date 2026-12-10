/* 交付截图：跑起来给用户看
   1) 开场六位满场  2) 说话帧 + 气泡  3) 谢幕鞠躬
   顺带验证帧动画在真实渲染下确实切换。 */
const { chromium } = require('playwright-core');
const P = p => require('node:path').join(__dirname, 'dist', p);
const exe = process.env.CHROME || undefined;

(async () => {
  const b = await chromium.launch({ executablePath: exe,
    args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--no-sandbox'] });
  const p = await (await b.newContext({ viewport:{width:1600,height:900} })).newPage();
  await p.goto('http://127.0.0.1:8848/src/index.html',{waitUntil:'networkidle'});
  await p.waitForTimeout(9000);

  // 帧数等待器
  await p.evaluate(() => {
    const T = window.__TH; let n = 0;
    const o = T.update.bind(T); T.update = function(){ n++; o(); };
    window.__wf = k => new Promise(r => { const t=n+k, t0=performance.now();
      const tick=()=>{ if(n>=t||performance.now()-t0>25000) return r(); requestAnimationFrame(tick); }; tick(); });
  });

  // ① 七位满场
  await p.evaluate(async () => {
    /* 把 7 位全请上场，验证 PER=4 的 4+3 两排布局。
       必须按 role 判重 —— 点已上场的角色会再叠一个纸偶，
       循环点 7 次会得到「4 个角色各叠 2 份」的诡异画面。 */
    const chips = [...document.querySelectorAll('#rack .rchip')];
    for(const c of chips){
      const id = c.dataset.role;
      if(window.__G.actors.some(a => a.role === id)) continue;
      c.click();
      await window.__wf(2);
    }
  });
  await p.waitForTimeout(1200);
  await p.screenshot({ path:P('s1-stage.png') });

  // ② 说话：驱动某角色 talking，抓 talk 帧
  const talk = await p.evaluate(async () => {
    const T = window.__TH;
    const a = T.actors[0];
    if(a.bubble){ clearTimeout(a._bt); a.bubble.remove(); a.bubble = null; }
    a.talking = true;
    const seen = new Set();
    for(let i=0;i<8;i++){ a.talking = true; await window.__wf(2); seen.add(a.anim2.applied); }
    return { role:a.role, frames:[...seen].sort() };
  });
  await p.screenshot({ path:P('s2-talk.png') });

  // ②b 顿挫瞬间：抓形变最大的那一帧
  await p.evaluate(async () => {
    const T = window.__TH, a = T.actors[0];
    a.talking = false; a.thinking = false; a.bowMode = false;
    for(let i=0;i<14;i++){ await window.__wf(1); }   // 先静止
    a.talking = true;
    /* 顿挫刚开始时 amp 最大，此时定格截图 */
    for(let i=0;i<2;i++){ a.talking = true; await window.__wf(1); }
  });
  await p.screenshot({ path:P('s3-pop.png') });

  // ③ 思考帧
  await p.evaluate(async () => {
    const a = window.__TH.actors[0];
    a.talking = false; a.thinking = true;
    for(let i=0;i<4;i++){ a.thinking = true; await window.__wf(2); }
  });
  await p.screenshot({ path:P('s4-think.png') });

  // ④ 七位同时鞠躬（谢幕前）
  await p.evaluate(async () => {
    const T = window.__TH;
    for(let i=0;i<4;i++){
      T.actors.forEach(a => { a.talking=false; a.thinking=false; a.bowMode=true; });
      await window.__wf(2);
    }
  });
  await p.screenshot({ path:P('s5-bowing.png') });

  console.log('talk 帧切换：', JSON.stringify(talk));
  console.log('截图已写入 dist/');
  await b.close();
})();
