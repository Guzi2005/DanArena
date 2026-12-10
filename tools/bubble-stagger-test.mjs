/* ═══════════════════════════════════════════════════════════
   气泡左右错开自测（bubble-stagger-test.mjs）

   验证方案 B：同屏多个气泡**不重叠**，而且

   · 每个框都还在屏内（不让没错开的代价变成「飞出屏幕」——
     那比叠着还糟：叠着至少还能看见，飞出去是一句话都读不到）；
   · 每个框横向罩着自己那个人的头顶；
   · 尾巴跟着框平移之后仍钉在人身上；
   · 被抬到第二排的框有引线牵回头顶；
   · 宽度一致 —— 早先是建框那一刻按「当时已有几个框」定的，
     7 位依次开口时先来的 300px、后来的 168px，宽窄差一倍；
   · 人多的时候自动挂瘦身档，否则物理排不下。

   必须真开浏览器：位置是「3D 投影 → 屏幕 x → 排归属 → 每排内排开」
   算出来的，我要断言的是几何事实（矩形两两不相交、全在屏内），
   只对着代码推一遍证明不了，只测线条 dominance 也证明不了。

   跑法：先起 relay，再 BASE=http://127.0.0.1:<端口> node tools/bubble-stagger-test.mjs
════════════════════════════════════════════════════════════ */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME || undefined;
const BASE = process.env.BASE || 'http://127.0.0.1:8849';
const W = 1280, H = 860;

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
         '--ignore-gpu-blocklist', '--no-sandbox'],
});

try {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(`${BASE}/src/index.html`, { waitUntil: 'domcontentloaded' });

  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await page.evaluate(() => typeof window.__addActor === 'function').catch(() => false);
    if (ready) break;
    await sleep(1000);
  }
  ok(ready, '讲师端启动完成');
  /* 等开场自动拉幕 + 自动上台跑完。第二位是 setTimeout 520ms 之后才上的，
     早于它清场会被它在我清完之后补进来，白多一个人（试过，变成 8 位）。 */
  await sleep(4200);

  /* 清场再上，保证每次是同一批人：默认开局带几位是程序按开场流程定的，
     人数会飘；测布局要的是可复现的同一道数学题。
     取 7 位是因为 stageSlots() 最多能把 7 位全留在屏内 —— 第 8 位会被推
     到 x=±9.9、投影出屏幕（站位部的老问题，与这次的排布无关，第 5 节有注）。 */
  await page.evaluate(() => {
    window.__clearStage();
    ['luxun', 'aq', 'belikov', 'kong', 'xiang', 'nietz', 'custom'].forEach(r => window.__addActor(r));
  });
  await sleep(2200);
  const N = await page.evaluate(() => window.__G.actors.length);
  const roles = await page.evaluate(() => window.__G.actors.map(a => a.role).join(','));
  ok(N === 7, `台上 ${N} 位角色：${roles}`);

  /* 量一次：
     L/R/T/B 是框的矩形；ax/ay 是投影出来的头顶；tail 是尾巴尖的屏幕 x */
  const snap = () => page.evaluate(() => {
    const heads = {};
    window.__G.actors.forEach(a => {
      if (a._hsx != null) heads[a.id] = { x: a._hsx, y: a._hsy, bx: a.grp.position.x };
    });
    return [...document.querySelectorAll('#float .bubble:not(.ghost)')].map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el.querySelector('.btail'));
      const h = heads[el.dataset.a] || {};
      return {
        who: el.dataset.a, bx: +(h.bx ?? 0).toFixed(2),
        ax: Math.round(h.x ?? -1), ay: Math.round(h.y ?? -1),
        w: Math.round(r.width), h: Math.round(r.height),
        left: Math.round(r.left), right: Math.round(r.right),
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        tail: Math.round(r.left + parseFloat(cs.left) + 8),
        cls: el.className,
        txt: (el.querySelector('.btext')?.textContent || '').length,
      };
    }).sort((p, q) => p.bx - q.bx);
  });
  const nLeads = () => page.$$eval('#float .blead',
    els => els.filter(e => e.style.display !== 'none').length);

  console.log('\n── 1. 发一轮问，让所有人同时挂着框 ──');
  await page.evaluate(() => window.__doAsk('你们是谁？把身份说清楚，别绕。'));
  let typed = 0;
  for (let i = 0; i < 45; i++) {
    await sleep(600);
    typed = await page.$$eval('#float .bubble .btext.done', e => e.length);
    if (typed >= N) break;
  }
  await sleep(1500);
  const bs = await snap();
  ok(bs.length >= 6, `同时挂着 ${bs.length} 个气泡`);
  ok(bs.every(b => b.txt > 4), '每个框里都有正文（瘦身没把字给瘦没了）');

  console.log('\n── 2. 两两不相交（这是方案 B 的全部意义）──');
  const inter = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const bad = [];
  for (let i = 0; i < bs.length; i++)
    for (let j = i + 1; j < bs.length; j++)
      if (inter(bs[i], bs[j])) bad.push(`${bs[i].who.slice(0,4)}×${bs[j].who.slice(0,4)}`);
  ok(bad.length === 0, `任意两个框都不重叠${bad.length ? '：' + bad.join(' ') : ''}`);

  let gapMin = Infinity, pairMin = '';
  for (let i = 0; i < bs.length; i++)
    for (let j = i + 1; j < bs.length; j++) {
      const g = Math.max(Math.max(bs[i].left - bs[j].right, bs[j].left - bs[i].right),
                         Math.max(bs[i].top - bs[j].bottom, bs[j].top - bs[i].bottom));
      if (g < gapMin) { gapMin = g; pairMin = `${bs[i].who.slice(0,4)}/${bs[j].who.slice(0,4)}`; }
    }
  ok(gapMin > 0, `最挤的一对（${pairMin}）也留了 ${gapMin}px 空隙`);

  console.log('\n── 3. 全都在屏内（不该因为要错开就把框顶出去）──');
  const out = bs.filter(b => b.left < 0 || b.right > W || b.top < 0 || b.bottom > H);
  ok(out.length === 0, out.length
      ? `${out.length} 个框跑出了屏幕：` + out.map(b => `${b.who.slice(0,4)}(${b.top}..${b.bottom})`).join(' ')
      : `${bs.length} 个框全在 ${W}×${H} 之内`);

  console.log('\n── 4. 宽度一致 + 人多会瘦身 ──');
  const ws = [...new Set(bs.map(b => b.w))];
  ok(ws.length === 1, `所有框一样宽：${ws.join('/')}px（早先按开口先后定宽，会差一倍）`);
  ok(bs.every(b => /crowd/.test(b.cls)), `${bs.length} 个框时挂了瘦身档`);
  ok(Math.max(...bs.map(b => b.h)) <= 260,
     `最高的框 ${Math.max(...bs.map(b => b.h))}px（前身同样落差下是 355px）`);

  console.log('\n── 5. 框还罩着自己那个人 ──');
  /* 台上超过 7 位时 stageSlots() 会把后排推到 x=±9.9（投影约 -179/1459px，
     人已经在屏幕外）—— 那是站位的老毛病，跟排布无关，但这时框无论如何也
     够不到他。所以只对「人在屏内」的那些框断言尾巴对齐。 */
  const offstage = bs.filter(b => b.ax < 0 || b.ax > W);
  if(offstage.length) console.log(`    注：${offstage.length} 位站在屏幕外（站位部的老问题），不参与尾巴断言`);
  const onstage = bs.filter(b => b.ax >= 0 && b.ax <= W);
  const off = onstage.map(b => Math.abs(b.tail - b.ax));
  ok(Math.max(...off) <= 10, `屏内 ${onstage.length} 个框，尾巴尖离各自头顶最远 ${Math.max(...off)}px（钉在人身上，不是钉在框上）`);

  /* 引线按 main.js 里的同一条规则数：下沿离头顶超过 22px，
     或者尾巴已经被夹到够不着人（横向偏差 > 8px）。
     所有框都算 —— 站在屏幕外的人也照样牵一根，指向他离开的方向。 */
  const expectLead = bs.filter(b => {
    const dy = b.ay - 8 - b.bottom;
    const dx = b.ax - (b.left + Math.max(16, Math.min(b.ax - b.left, Math.max(16, b.w - 16))));
    return dy > 22 || Math.abs(dx) > 8;
  }).length;
  const leads = await nLeads();
  ok(leads === expectLead, `该画引线的 ${expectLead} 个框，实画 ${leads} 根（贴着头顶的不画，也不多画）`);

  console.log('\n── 6. 稳：框不是自己在漂 ──');
  const s2 = await snap();
  await sleep(2000);
  const s3 = await snap();
  const rowsOf = (arr) => arr.map((v, i) => ({ who: v.who.slice(0, 4), row: Math.abs(v.bottom - (v.ay - 8)) <= 2 ? 0 : 1,
                                              dTop: v.top - s3[i].top, dAy: v.ay - s3[i].ay, dh: v.h - s3[i].h }));
  const rd = rowsOf(s2);
  console.log('    ' + rd.map(o => `${o.who}[排${o.row}] Δtop=${o.dTop} Δ头顶=${o.dAy} Δ高=${o.dh}`).join('\n    '));

  const drift = s2.map((v, i) => Math.abs(v.left - s3[i].left));
  ok(Math.max(...drift) <= 2, `左右最大漂移 ${Math.max(...drift)}px（不会自己晃）`);

  /* 第一排的框底是直接挂在头顶上的，所以它上下的位移必须**等于**头顶的位移，
     差多少就是纯抖；上面几排的底是由第一排的顶推出来的，跟自己头顶无关，
     所以只要求它别跑得比所有人都远。 */
  const first = rd.filter(o => o.row === 0), upper = rd.filter(o => o.row === 1);
  const err0 = first.length ? Math.max(...first.map(o => Math.abs(o.dTop - o.dAy))) : 0;
  ok(err0 <= 3, `第一排 ${first.length} 个框紧跟头顶，超出 ${err0}px（呼吸跟着走，不是乱抖）`);
  const moved = Math.max(...rd.map(o => Math.abs(o.dTop)));
  ok(moved <= 16, `两秒里上下总共动 ${moved}px${upper.length ? `（第二排 ${upper.length} 个跟着第一排走）` : ''}`);
  const order0 = s2.map(b => b.who).join(','), order1 = s3.map(b => b.who).join(',');
  ok(order0 === order1, '台上左右次序没变，没出现抢位互换');

  console.log('\n── 7. 没报错 ──');
  ok(errs.length === 0, errs.length ? '有 JS 报错：' + errs[0] : '控制台干净');

} catch (e) {
  fail++;
  console.log('  ✗ 崩了：' + e.message + '\n' + (e.stack || '').split('\n')[1]);
} finally {
  await browser.close();
}

console.log('\n' + '─'.repeat(35));
console.log(`  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
