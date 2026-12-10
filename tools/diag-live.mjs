/* 断链排查：把两端此刻的真实状态全打出来，而不是猜 */
import { chromium } from 'playwright-core';
const CHROME = process.env.CHROME || undefined;
const BASE = process.env.BASE || 'http://127.0.0.1:8849';
const ROOM = 'diag';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const b = await chromium.launch({ executablePath: CHROME,
  args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });

const host = await ctx.newPage();
host.on('console', m => { const t = m.text(); if (/LB|live|ws/i.test(t)) console.log('   [讲师端 console]', t.slice(0, 140)); });
host.on('pageerror', e => console.log('   [讲师端 pageerror]', String(e.message).slice(0, 160)));
await host.goto(`${BASE}/src/index.html?room=${ROOM}`, { waitUntil: 'domcontentloaded' });

for (let i = 0; i < 40; i++) {
  if (await host.evaluate(() => typeof window.__addActor === 'function').catch(() => false)) break;
  await sleep(1000);
}
console.log('\n── 开播前 ──');
await host.click('#lbCam');            /* 菜单默认收起，入口是右上角那台摄影机 */
await sleep(300);
console.log('  #lbRoom 值 =', await host.inputValue('#lbRoom'));
await host.click('#lbGo');
await sleep(1500);
console.log('  LB.on =', await host.evaluate(() => window.__LB ? window.__LB.on : '(LB 未挂到 window)'));

const a1 = await ctx.newPage();
a1.on('console', m => { const t = m.text(); if (/连接|err|错/i.test(t)) console.log('   [观众A console]', t.slice(0, 140)); });
a1.on('pageerror', e => console.log('   [观众A pageerror]', String(e.message).slice(0, 160)));
await a1.goto(`${BASE}/watch?room=${ROOM}`, { waitUntil: 'domcontentloaded' });
await sleep(2000);

const a2 = await ctx.newPage();
await a2.goto(`${BASE}/watch?room=${ROOM}`, { waitUntil: 'domcontentloaded' });
await sleep(2000);

console.log('\n── 连接状态 ──');
console.log('  观众A: #cNet =', await a1.textContent('#cNet'), '| #cSize =', await a1.textContent('#cSize'));
console.log('  观众B: #cNet =', await a2.textContent('#cNet'), '| #cSize =', await a2.textContent('#cSize'));

console.log('\n── 服务端视角 ──');
console.log('  ' + JSON.stringify(await (await fetch(`${BASE}/api/state?room=${ROOM}`)).json()).slice(0, 260));

console.log('\n── 放角色 ──');
const add = await host.evaluate(() => {
  try { window.__addActor('luxun'); return 'ok'; }
  catch (e) { return 'THROW: ' + e.message; }
});
console.log('  __addActor 调用结果 =', add);
await sleep(500);
console.log('  讲师端 G.actors =', await host.evaluate(() => (window.__G.actors || []).map(a => a.role)));
console.log('  服务端 state actors =', (await (await fetch(`${BASE}/api/state?room=${ROOM}`)).json()).snap.actors.map(a => a.role));
await sleep(1200);
console.log('  观众A .doll 数 =', await a1.$$eval('.doll', e => e.length));

console.log('\n── 发问 ──');
await host.evaluate(() => { try { window.__doAsk('你是谁？'); } catch (e) { console.log('doAsk 抛错', e.message); } });
await sleep(4000);
console.log('  讲师端 G.rounds =', await host.evaluate(() => window.__G.rounds));
console.log('  观众A #cRound =', await a1.textContent('#cRound'));
console.log('  观众A 卡片数 =', await a1.$$eval('#feed .card', e => e.length));
console.log('  服务端 seq =', (await (await fetch(`${BASE}/api/state?room=${ROOM}`)).json()).seq);

await b.close();
