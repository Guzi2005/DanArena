/* ═══════════════════════════════════════════════════════════
   气泡常驻自测（bubble-hold-test.mjs）

   验证的是这一条改动：角色的回复气泡不再按秒数自动淡出，
   一直挂到下一次发问开场才由 clearBubbles() 收走。

   只测 WebSocket 或只测定时器都证明不了这件事 —— 必须真开一张讲师端
   页面，发一轮问，等足够久（远超原来 4~9 秒的寿命），再数头顶还有几个框。

   跑法：先起 relay，再 BASE=http://127.0.0.1:<端口> node tools/bubble-hold-test.mjs
═══════════════════════════════════════════════════════════ */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME || undefined;
const BASE = process.env.BASE || 'http://127.0.0.1:8849';

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
         '--ignore-gpu-blocklist', '--no-sandbox'],
});

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e.message)));
  await page.goto(`${BASE}/src/index.html`, { waitUntil: 'domcontentloaded' });

  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await page.evaluate(() => typeof window.__addActor === 'function').catch(() => false);
    if (ready) break;
    await sleep(1000);
  }
  ok(ready, '讲师端启动完成');

  /* 等开场的自动拉幕 + 自动上台跑完。第二位是 setTimeout 520ms 之后才上的，
     所以**不能**按固定秒数往下走 —— 机器忙的时候它还没上台，下面的
     「台上几位」就会读到 1，整轮跟着错。等状态，不等时间。 */
  let N = 0;
  for (let i = 0; i < 30; i++) {
    N = await page.evaluate(() => window.__G.actors.length).catch(() => 0);
    if (N >= 2) break;
    await sleep(500);
  }
  await sleep(600);   /* 上台之后还要走一小段位移动画，让它站定 */
  ok(N >= 2, `台上 ${N} 位角色`);

  const live   = () => page.$$eval('#float .bubble:not(.ghost)', els => els.length);
  const all    = () => page.$$eval('#float .bubble', els => els.length);
  const doneN  = () => page.$$eval('#float .bubble .btext.done', els => els.length);

  console.log('\n── 1. 发第一轮问 ──');
  await page.evaluate(() => window.__doAsk('你是谁？说实话。'));

  /* 错峰：每人间隔 900ms，等所有人都打完字 */
  let typed = 0;
  for (let i = 0; i < 40; i++) {
    await sleep(600);
    typed = await doneN();
    if (typed >= N) break;
  }
  ok(typed >= N, `第一轮 ${typed}/${N} 位角色都打完了字`);

  const atDone = await live();
  ok(atDone >= N, `打完那一刻台上有 ${atDone} 个气泡`);

  console.log('\n── 2. 等 15 秒（远超原来 4~9 秒的寿命）──');
  await sleep(15000);
  const after15 = await live();
  ok(after15 >= N, `15 秒后气泡仍在：${after15}/${N}（旧行为此刻应已淡出）`);

  const texts = await page.$$eval('#float .bubble:not(.ghost) .btext',
                                 els => els.map(e => e.textContent.trim()));
  ok(texts.every(t => t.length > 0), `文字都还在：${JSON.stringify((texts[0] || '').slice(0, 30))}…`);

  /* 打完字后人应该站住（idle），框留在头顶 —— 不能永远"还在想" */
  const st = await page.evaluate(() => window.__G.actors.map(a =>
    ({ has: !!(a.bubble && a.bubble.isConnected), talk: !!a.talking, think: !!a.thinking })));
  const withBubble = st.filter(x => x.has);
  ok(withBubble.length >= N, `${withBubble.length} 位仍挂着气泡`);
  ok(withBubble.every(x => !x.talk && !x.think),
     '挂着气泡的角色已回 idle（不再一直做「思考」动作）');

  console.log('\n── 3. 发第二轮问：上一轮的框应当被清走 ──');
  await page.evaluate(() => {
    document.querySelectorAll('#float .bubble').forEach(b => { b.dataset.rid = 'r1'; });
  });
  await page.evaluate(() => window.__doAsk('再问一次：把刚才那句收回去。'));

  /* 150ms 时它们应当**还在 DOM 里**、但已经进入 ghost 态 —— 证明确实走了
     淡出过渡，而不是 remove() 硬删（硬删会让新框落位时旧框"啪"地闪一下） */
  await sleep(150);
  const fading = await page.$$eval('#float .bubble[data-rid="r1"]', els => els.length);
  const stillSolid = await page.$$eval('#float .bubble[data-rid="r1"]:not(.ghost)', els => els.length);
  ok(fading > 0 && stillSolid === 0,
     `清场走的是淡出过渡：150ms 时 ${fading} 个已进入 ghost 态、${stillSolid} 个仍是实框`);

  await sleep(900);
  const r1Left = await page.$$eval('#float .bubble[data-rid="r1"]', els => els.length);
  ok(r1Left === 0, `淡出结束后上一轮气泡已从 DOM 移除（残留 ${r1Left} 个）`);

  let typed2 = 0;
  for (let i = 0; i < 40; i++) {
    await sleep(600);
    typed2 = await doneN();
    if (typed2 >= N) break;
  }
  ok(typed2 >= N, `第二轮 ${typed2}/${N} 位都打完了字`);

  const live2 = await live();
  ok(live2 <= N, `第二轮台上 ${live2} 个气泡（未与上一轮叠加，上限 ${N}）`);
  ok(live2 >= N, `第二轮每位都有框：${live2}/${N}`);

  const errFatal = errs.filter(e => !/WebGL|GPU|SwiftShader|Deprecat/i.test(e));
  ok(errFatal.length === 0, `全程无致命报错${errFatal.length ? '：' + errFatal[0].slice(0, 90) : ''}`);

} catch (e) {
  console.error('\n执行中断：', e.message);
  fail++;
} finally {
  await browser.close();
}

console.log(`\n───────────────────────────────\n  ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
