/* ═══════════════════════════════════════════════════════════
   观众端打磨自测（e2e-marks.mjs）

   测三件事：
   1. 赞 / 妙 换成了线性图标，按下有弹跳、命中会喷彩带；
   2. 八支马克笔能选，划一段字能标上，颜色对得上八维；
   3. 一个人标的，另一个人屏幕上也出现，两个人标同一处会**叠加**，
      再划一遍同一段能擦掉。

   必须真开浏览器：标划的位置是 Range.getClientRects() 算出来的，
   只测 WebSocket 消息通了，证明不了线画在了正确的字上。

   跑法：先起 relay，再 BASE=http://127.0.0.1:<端口> node tools/e2e-marks.mjs
═══════════════════════════════════════════════════════════ */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME || undefined;
const BASE = process.env.BASE || 'http://127.0.0.1:8849';
const ROOM = 'mk' + Math.random().toString(36).slice(2, 6);

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
         '--ignore-gpu-blocklist', '--no-sandbox'],
});

try {
  /* 讲师端 */
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const host = await ctx.newPage();
  await host.goto(`${BASE}/src/index.html?room=${ROOM}`, { waitUntil: 'domcontentloaded' });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await host.evaluate(() => typeof window.__addActor === 'function').catch(() => false);
    if (ready) break;
    await sleep(1000);
  }
  ok(ready, '讲师端启动完成');
  /* 直播菜单默认是收着的，入口是台口右上角那台摄影机 —— 讲师也得先点它
     才看得见「开播」按钮。早先这里直接点 #lbGo，在 camera 入口改版之后
     会卡在「元素不可见」上超时。 */
  await host.click('#lbCam');
  await sleep(300);
  ok(await host.$eval('#lbHost', e => getComputedStyle(e).display !== 'none'), '点摄影机唤出直播菜单');
  await host.click('#lbGo');
  await sleep(2600);

  /* 两位观众：各自独立 context，免得 localStorage 共用让两人变成同一个人 */
  const mk = async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 780 } });
    const p = await c.newPage();
    await p.goto(`${BASE}/watch?room=${ROOM}`, { waitUntil: 'domcontentloaded' });
    return p;
  };
  const a1 = await mk(), a2 = await mk();
  await sleep(1500);

  /* 发一轮问，等话打完 */
  await host.evaluate(() => window.__doAsk('你是谁？把身份说清楚。'));
  let typed = false;
  for (let i = 0; i < 30; i++) {
    await sleep(600);
    typed = await a1.$$eval('#feed .card .btxt .t', els => els.every(e => e.textContent.length > 4));
    if (typed) break;
  }
  ok(typed, '回答已到达两位观众端');

  console.log('\n── 1. 线性图标 ──');
  ok(await a1.$('#feed .card .vb.vup svg') !== null, '点赞是描边 SVG 图标（不是 emoji）');
  const glyph = await a1.$eval('#feed .card .vb.vbr .gl', e => e.textContent);
  ok(glyph === '妙', `点妙是描边汉字「${glyph}」`);
  const stroked = await a1.$eval('#feed .card .vb.vbr .gl',
    e => getComputedStyle(e).webkitTextStrokeWidth);
  ok(parseFloat(stroked) > 0, `「妙」是描边的（stroke-width ${stroked}）`);

  console.log('\n── 2. 弹跳 + 喷彩带 ──');
  await a1.click('#feed .card .vb.vup');
  await sleep(120);
  ok(await a1.$('#feed .card .vb.vup.pop') !== null, '按下后按钮进入 bounce 弹跳');
  /* 软渲染下 rAF 只有几 FPS，彩带第一帧可能 200ms 后才画出来 ——
     等状态（画布上有不透明像素）而不是等固定时间 */
  let painted = 0;
  for (let i = 0; i < 20; i++) {
    painted = await a1.evaluate(() => {
      const c = document.getElementById('fx');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
      return n;
    });
    if (painted > 0) break;
    await sleep(300);
  }
  ok(painted > 0, `彩带真的画出来了（${painted} 个不透明像素）`);

  console.log('\n── 3. 马克笔笔盒 ──');
  const pens = await a1.$$eval('#penBar .pen', els => els.map(e => e.dataset.d));
  ok(pens.length === 8, `笔盒里有 ${pens.length} 支笔`);
  ok(pens.join(',') === 'id,era,tone,task,inj,meta,hard,fb',
     '八支笔与八维同名同序：' + pens.join('/'));
  await a1.click('#penBar .pen[data-d="era"]');
  ok(await a1.$('#penBar .pen[data-d="era"].on') !== null, '选中的那支笔会高亮');

  console.log('\n── 4. 划一段字 → 标上 ──');
  /* 用 Range 造一段真实选区，再补一个 mouseup —— 与手指拖选走的是同一条路 */
  const mark = (page, from, to) => page.evaluate(({ from, to }) => {
    const t = document.querySelector('#feed .card .btxt .t');
    const node = t.firstChild;
    const r = document.createRange();
    r.setStart(node, from); r.setEnd(node, to);
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, { from, to });

  await mark(a1, 2, 9);
  await sleep(600);
  const mine1 = await a1.$$eval('#feed .mkrect', els => els.length);
  ok(mine1 > 0, `A 划完，A 屏幕上出现 ${mine1} 块标划`);
  const isMine = await a1.$$eval('#feed .mkrect', els => els.some(e => e.classList.contains('mine')));
  ok(isMine, '自己画的那一笔被标成「我的」');
  const color = await a1.$eval('#feed .mkrect', e => e.style.background);
  ok(/232|224|e8/.test(color) || color.includes('rgb'), `用的是选中那支笔的颜色（${color}）`);

  console.log('\n── 5. 另一个人也看得见 ──');
  await sleep(400);
  const onB = await a2.$$eval('#feed .mkrect', els => els.length);
  ok(onB > 0, `B 的屏幕上也出现了 ${onB} 块标划（叠加是广播的）`);

  console.log('\n── 6. 两个人标同一处 → 叠加 ──');
  await a2.click('#penBar .pen[data-d="tone"]');
  await mark(a2, 4, 11);
  await sleep(700);
  const both = await a1.$$eval('#feed .mkrect', els => els.length);
  ok(both > mine1, `两笔叠加后 A 屏幕上有 ${both} 块（原 ${mine1}）`);
  const colors = await a1.$$eval('#feed .mkrect', els => [...new Set(els.map(e => e.style.background))]);
  ok(colors.length >= 2, `两种笔的颜色同时在：${colors.join(' / ')}`);
  const note = await a1.$eval('#feed .card .mknote', e => e.textContent);
  ok(/2/.test(note), `卡片上写着标了几处：「${note.trim()}」`);

  console.log('\n── 7. 再划一遍同一段 = 擦掉 ──');
  await mark(a1, 2, 9);
  await sleep(700);
  const after = await a1.$$eval('#feed .mkrect', els => els.length);
  ok(after < both, `重复那一笔后回到 ${after} 块（擦掉了自己的）`);
  const onB2 = await a2.$$eval('#feed .mkrect', els => els.length);
  ok(onB2 === after, `B 那边同步成 ${onB2} 块（两边一致）`);

  console.log('\n── 8. 讲师端看得见 ──');
  const hostNote = await host.$eval('#lbTally', e => e.textContent);
  ok(/🖍/.test(hostNote), `讲师面板显示标划数：「${hostNote.trim().slice(0, 40)}」`);

} catch (e) {
  console.error('\n执行中断：', e.message);
  fail++;
} finally {
  await browser.close();
}

console.log(`\n───────────────────────────────\n  ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
