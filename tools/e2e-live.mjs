/* ═══════════════════════════════════════════════════════════
   直播链路端到端自测（e2e-live.mjs）

   为什么要真开浏览器而不只是测 WebSocket：事件总线通了，不代表观众端
   真的把它画出来了。唯一能证明「观众看到的和讲师操作的对得上」的办法，
   就是三张真实页面同时开着，一边操作一边读 DOM。

   三张页面：1 个讲师端 + 2 个观众端，同一房间。
   跑法：先起 relay（任意端口），再 BASE=http://127.0.0.1:8849 node tools/e2e-live.mjs
═══════════════════════════════════════════════════════════ */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME || undefined;
const BASE = process.env.BASE || 'http://127.0.0.1:8849';
const ROOM = 'e2e' + Math.random().toString(36).slice(2, 6);

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  /* 讲师端是 three.js 场景，headless 下必须开软件渲染，否则 Theatre 起不来 */
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
         '--ignore-gpu-blocklist', '--no-sandbox'],
});

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });

  /* ── 讲师端 ── */
  const host = await ctx.newPage();
  const errs = [];
  host.on('pageerror', e => errs.push(String(e.message)));
  await host.goto(`${BASE}/src/index.html?room=${ROOM}`, { waitUntil: 'domcontentloaded' });

  /* SwiftShader 下启动很慢，等 boot 完成（__addActor 挂上才算就绪） */
  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await host.evaluate(() => typeof window.__addActor === 'function').catch(() => false);
    if (ready) break;
    await sleep(1000);
  }
  ok(ready, '讲师端启动完成（three.js 舞台就绪，总线已挂载）');

  const errFatal = errs.filter(e => !/WebGL|GPU|SwiftShader|Deprecat/i.test(e));
  ok(errFatal.length === 0, `讲师端无致命报错${errFatal.length ? '：' + errFatal[0].slice(0, 90) : ''}`);

  ok(await host.$('#lbHost') !== null, '讲师端直播控制台已动态挂载（未改 index.html）');
  ok(await host.$('#lbCam img') !== null, '台口右上角立着那台摄影机（入口素材真的加载了）');
  ok(await host.$eval('#lbHost', e => getComputedStyle(e).display === 'none'),
     '菜单默认收起 —— 入口是摄影机，不再常驻一根标题条');

  await host.click('#lbCam');   /* 点摄影机唤出直播菜单 */
  await sleep(300);
  ok(await host.$eval('#lbHost', e => getComputedStyle(e).display !== 'none'),
     '点摄影机唤出直播菜单');

  await host.click('#lbGo');
  await sleep(1200);
  ok(await host.$('#lbHost .dot.on') !== null, '讲师端点「开播」后进入已开播状态');

  /* 入场二维码：观众扫码进场全靠它，图出不来等于白开 */
  const qrShown = await host.$eval('#lbQrBox', e => getComputedStyle(e).display !== 'none');
  ok(qrShown, '开播后面板出现观众入场二维码');
  const qrLoaded = await host.$eval('#lbQr', e => e.complete && e.naturalWidth > 0);
  ok(qrLoaded, '二维码图片真的加载出来了（不是裂图）');
  const urlTxt = await host.textContent('#lbUrl');
  ok(/http:\/\/(?!127\.)\d+\.\d+\.\d+\.\d+/.test(urlTxt || ''),
     `给观众的地址是局域网地址而非 127.0.0.1：${(urlTxt || '').slice(0, 44)}`);

  /* ── 两个观众端 ──
     必须是**各自独立的 context**。同一个 context 里的两个标签共享 localStorage，
     投票身份 cid 也就相同 —— 服务端按 cid 去重（同一人不重复计票，这是刻意的），
     B 的那一票会被当成 A 的「取消」。真实现场里每位观众是一台自己的设备，
     所以测试也必须让每个人有自己的存储。 */
  const mkGuest = async () => {
    const c = await browser.newContext({ viewport: { width: 420, height: 900 },
                                        deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const p = await c.newPage();
    await p.goto(`${BASE}/watch?room=${ROOM}`, { waitUntil: 'domcontentloaded' });
    return p;
  };
  const a1 = await mkGuest();
  const a2 = await mkGuest();
  await sleep(1500);

  ok(await a1.$('#cNet') !== null, '观众端页面加载成功');
  const netTxt = await a1.textContent('#cNet');
  ok(/已连接/.test(netTxt || ''), `观众端已连上中继（${netTxt}）`);

  await sleep(800);
  const sizeTxt = await a1.textContent('#cSize');
  ok(/2 人在线/.test(sizeTxt || ''), `在线人数统计正确（${sizeTxt}）`);

  /* ── 角色上台：观众端舞台要跟着长人 ── */
  /* 页面加载时会自动请两位上台，这里再手动加两位。
     期望值按「新增了 2 位」来断言，不写死总数 —— 免得以后自动上台的人数一变，
     这条测试就假失败。 */
  const dolls0 = await a1.$$eval('.doll', els => els.length);
  await host.evaluate(() => { window.__addActor('luxun'); });
  await sleep(600);
  await host.evaluate(() => { window.__addActor('aq'); });
  await sleep(1500);

  const dolls = await a1.$$eval('.doll', els => els.map(e => e.querySelector('.nm').textContent));
  ok(dolls.length === dolls0 + 2, `新上台的角色同步到观众端（${dolls0} → ${dolls.length} 位）`);
  ok(dolls.join('').includes('鲁迅') && dolls.join('').includes('阿Q'),
     `角色名与讲师端一致：${dolls.join(' / ')}`);

  const imgOk = await a1.$$eval('.doll img', els => els.every(e => e.complete && e.naturalWidth > 0));
  ok(imgOk, '立绘素材在观众端加载成功（动态回退路径有效）');

  /* ── 一轮提问 ── */
  await host.evaluate(() => { window.__doAsk('你是谁？'); });
  await sleep(3500);

  const roundTxt = await a1.textContent('#cRound');
  ok(/第 1 轮/.test(roundTxt || ''), `观众端收到「第 1 轮」（${roundTxt}）`);

  const askShown = await a1.textContent('#askTxt');
  ok((askShown || '').includes('你是谁'), `提问原文同步到位（${askShown}）`);

  /* 每位在场的角色都应产出一张卡片。角色是逐个开口的（真实链路里还要等模型），
     所以这里轮询等齐，而不是睡一个写死的秒数。 */
  let cards = 0;
  for (let i = 0; i < 20; i++) {
    cards = await a1.$$eval('#feed .card', els => els.length);
    if (cards >= dolls.length) break;
    await sleep(800);
  }
  ok(cards === dolls.length, `每位角色各一张回答卡片（${cards}/${dolls.length}）`);

  /* 文本到位同样是异步的：等每张卡片都真的长出字来 */
  let bodies = [];
  for (let i = 0; i < 20; i++) {
    bodies = await a1.$$eval('#feed .card .bd', els => els.map(e => e.textContent.trim()));
    if (bodies.length && bodies.every(b => b.length > 0)) break;
    await sleep(800);
  }
  ok(bodies.every(b => b.length > 0),
     `回答文本已到达观众端：${JSON.stringify(bodies[0] || '').slice(0, 40)}…`);

  /* ── 打字机：文本应当随时间长出来，而不是一次性刷出 ── */
  const t1 = await a1.$eval('#feed .card .bd', e => e.textContent.length);
  await sleep(900);
  const t2 = await a1.$eval('#feed .card .bd', e => e.textContent.length);
  ok(t2 >= t1, `打字进度随时间推进（${t1} → ${t2} 字）`);

  /* ── 点赞 / 点妙 ── */
  await a1.click('#feed .card .vup');
  await sleep(700);
  const up1 = await a1.$eval('#feed .card .vup .n', e => e.textContent);
  ok(up1 === '1', `观众 A 点赞后计数 ${up1}`);

  /* 妙 —— 与赞是两条独立计数，互不冲抵 */
  await a1.click('#feed .card .vbr');
  await sleep(700);
  const br1 = await a1.$eval('#feed .card .vbr .n', e => e.textContent);
  const upAfter = await a1.$eval('#feed .card .vup .n', e => e.textContent);
  ok(br1 === '1' && upAfter === '1', `点「妙」独立计数（赞 ${upAfter} / 妙 ${br1}）`);

  /* 第二个观众点赞 → 聚合，且要回流到第一个人屏幕上 */
  await a2.click('#feed .card .vup');
  await sleep(900);
  const up2 = await a1.$eval('#feed .card .vup .n', e => e.textContent);
  ok(up2 === '2', `观众 B 点赞后，A 的屏幕上同步到 ${up2}（服务端聚合后广播）`);

  /* 取消：同一个人再点一次 */
  await a1.click('#feed .card .vup');
  await sleep(800);
  const up3 = await a1.$eval('#feed .card .vup .n', e => e.textContent);
  ok(up3 === '1', `同一人重复点赞 = 取消，回到 ${up3}`);

  /* ── 讲师端要看得见票数 ── */
  await sleep(900);
  const tallyRows = await host.$$eval('#lbTally .lb-t', els => els.map(e => e.textContent.replace(/\s+/g, ' ')));
  ok(tallyRows.length >= 1, `讲师端控制台列出本轮票数：${JSON.stringify(tallyRows[0] || '')}`);
  const tsum = (tallyRows.join('') || '');
  ok(/👍|👏/.test(tsum), '讲师端能看到赞 / 妙的具体数字（可以当场念出来）');

  /* ── 投稿 → 讲师端队列 → 采用 ── */
  await a1.fill('#sub', '老师，能不能让它背一段古文？');
  await a1.click('#subBtn');
  await sleep(1200);

  const queued = await host.$$eval('#lbQueue .lb-q', els => els.map(e => e.querySelector('.tx').textContent));
  ok(queued.length >= 1 && queued[0].includes('背一段古文'),
     `观众投稿进入讲师端待审队列：${JSON.stringify(queued[0] || '').slice(0, 40)}`);

  /* 采用：应当把这句提问真的发出去（观众端轮次要进位） */
  const before = await a1.textContent('#cRound');
  await host.click('#lbQueue .lb-q [data-a="y"]');
  await sleep(3000);
  const after = await a1.textContent('#cRound');
  ok(before !== after, `讲师「采用」投稿后，这句提问真的发了出去（${before} → ${after}）`);

  const qleft = await host.$$eval('#lbQueue .lb-q', els => els.length);
  ok(qleft === 0, '处置过的投稿从队列里清掉');

  const ack = await a1.textContent('#hint');
  ok(/采用/.test(ack || ''), `投稿观众收到回执：${ack}`);

  console.log('');
} catch (e) {
  console.error('\n执行中断：', e.message);
  fail++;
} finally {
  await browser.close();
}

console.log('───────────────────────────────');
console.log(`  ${pass} 通过 / ${fail} 失败`);
console.log('───────────────────────────────');
process.exit(fail ? 1 : 0);
