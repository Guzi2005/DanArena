/* ═══════════════════════════════════════════════════════════
   50 人并发负载自测（loadtest-50.mjs）

   讲座现场是 50 台真实设备同时挂着长连接。这一项不能靠推算：
   要真的开 50 条 WebSocket，把「讲师发一句话 → 最后一个人看到」的
   延迟分布测出来，并且验证 50 张票投出去之后计数是准的。

   跑法：先起 relay，再 BASE=http://127.0.0.1:8849 N=50 node tools/loadtest-50.mjs
═══════════════════════════════════════════════════════════ */

const BASE = process.env.BASE || 'http://127.0.0.1:8849';
const WS = BASE.replace(/^http/, 'ws') + '/live';
const N = Number(process.env.N || 50);
const ROOM = 'load' + Math.random().toString(36).slice(2, 7);

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(a.length * p))];
};

function open({ role = 'watch', cid }) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`${WS}?room=${ROOM}&role=${role}&cid=${cid}&vcid=${cid}`);
    ws.q = [];
    ws.onmessage = ev => { try { ws.q.push(JSON.parse(ev.data)); } catch (e) { } };
    ws.onopen = () => res(ws);
    ws.onerror = e => rej(new Error('connect fail ' + cid));
    setTimeout(() => rej(new Error('timeout ' + cid)), 8000);
  });
}

/* 从队列里取一条指定类型的消息（不丢其它包） */
function take(ws, type, ms = 4000) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    const i = ws.q.findIndex(m => m.type === type);
    if (i >= 0) return res(ws.q.splice(i, 1)[0]);
    const to = setTimeout(() => rej(new Error('timeout ' + type)), ms);
    const iv = setInterval(() => {
      const j = ws.q.findIndex(m => m.type === type);
      if (j >= 0) { clearTimeout(to); clearInterval(iv); res(ws.q.splice(j, 1)[0]); }
      else if (Date.now() - t0 > ms) { clearTimeout(to); clearInterval(iv); rej(new Error('timeout ' + type)); }
    }, 20);
  });
}

console.log(`\n── 目标：${N} 位观众同时在线 · 房间 ${ROOM} ──\n`);

try {
  /* ── 1. 讲师端 + N 个观众端同时连入 ── */
  console.log('── 1. 建立连接 ──');
  const t0 = Date.now();
  const host = await open({ role: 'host', cid: 'HOST' });
  await take(host, 'hello');

  const guests = [];
  const connTimes = [];
  /* 并发开，不是排队开 —— 现场是下课铃一响大家同时扫码 */
  await Promise.all(Array.from({ length: N }, async (_, i) => {
    const t = Date.now();
    const ws = await open({ cid: 'V' + i });
    connTimes.push(Date.now() - t);
    guests.push(ws);
  }));
  const connAll = Date.now() - t0;

  ok(guests.length === N, `${N} 条长连接全部建立完成`);
  ok(connAll < 10000, `并发握手总耗时 ${connAll}ms（单个最长 ${Math.max(...connTimes)}ms）`);

  await sleep(1500);

  /* ── 2. 在线人数：服务端要数得清 ── */
  console.log('\n── 2. 在线人数 ──');
  const st = await (await fetch(`${BASE}/api/state?room=${ROOM}`)).json();
  ok(st.n === N, `服务端统计在线人数正确（${st.n}/${N}）`);

  /* ── 3. 广播延迟：这一个数字决定讲座现场体感 ── */
  console.log('\n── 3. 一次典型演出的广播延迟 ──');
  /* 模拟一句话的长度。真实一轮里，同一个消息要发给 50 个人。 */
  const line = '鲁迅说出了一段不算短的台词，用来模拟真实演出里最长的那一句，' +
               '长度接近上限以便把帧编码的开销也算进去。';

  const roundTrips = [];
  const sentAt = [];
  /* 连发 20 次，测延迟分布而不是单次运气 */
  const ROUNDS = 20;
  const waiters = [];
  for (let r = 0; r < ROUNDS; r++) {
    const per = guests.map(g => {
      const p = take(g, 'actor:say', 6000).then(() => Date.now());
      return p;
    });
    waiters.push(per);
    await sleep(40);
    sentAt.push(Date.now());
    host.send(JSON.stringify({ type: 'actor:say', actorId: 'a' + r, text: line, t: Date.now() }));
  }
  for (let r = 0; r < ROUNDS; r++) {
    const got = await Promise.all(waiters[r]);
    const lat = got.map(t => t - sentAt[r]);
    roundTrips.push(...lat);
  }
  const p50 = pct(roundTrips, 0.50), p95 = pct(roundTrips, 0.95), mx = Math.max(...roundTrips);
  console.log(`     样本 ${roundTrips.length} 个 · P50 ${p50}ms · P95 ${p95}ms · 最慢 ${mx}ms`);
  ok(p95 < 300, `P95 延迟 ${p95}ms（讲座现场要低于人能察觉的一帧滞后的量级）`);
  ok(mx < 1000, `最慢一条 ${mx}ms，没有出现掉队的长连接`);

  /* ── 4. 50 人同时投票：计数必须准 ── */
  console.log(`\n── 4. ${N} 人投同一张票 ──`);
  const KEY = 'r9#a1';
  /* 全部并发投，模拟「老师这句话太妙了」时全场一起点 */
  await Promise.all(guests.map(g => g.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'up' }))));
  await sleep(2500);
  const st2 = await (await fetch(`${BASE}/api/state?room=${ROOM}`)).json();
  ok(st2.n === N, `投票风暴后连接依然存活 ${st2.n} 条（没被挤掉）`);

  /* 票数以服务端最后一次 tally 广播为准：那才是它真正认可的计数 */
  const lastTally = guests[0].q.filter(m => m.type === 'tally').pop();
  ok(lastTally && lastTally.up === N,
     `服务端聚合后 ${lastTally ? lastTally.up : '?'} 票（应为 ${N}，每人一张不重复计）`);

  /* 幂等：50 人里随便挑 10 个再点一次 = 取消，票数应回到 N-10 */
  const again = guests.slice(0, 10);
  await Promise.all(again.map(g => g.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'up' }))));
  await sleep(2000);
  const t2 = guests[10].q.filter(m => m.type === 'tally').pop();
  ok(t2 && t2.up === N - 10, `重复点击即取消：${N} → ${t2 ? t2.up : '?'}（应为 ${N - 10}）`);

  /* ── 5. 投稿风暴 ── */
  console.log('\n── 5. 投稿并发 ──');
  let got = 0;
  const cnt = setInterval(() => {
    for (const m of host.q) if (m.type === 'queue:add') got++;
    host.q.length = 0;
  }, 50);
  await Promise.all(guests.slice(0, 30).map((g, i) =>
    g.send(JSON.stringify({ type: 'submit', kind: 'ask', text: '第' + i + '个问题', from: 'V' + i }))));
  await sleep(2500);
  clearInterval(cnt);
  for (const m of host.q) if (m.type === 'queue:add') got++;
  host.q.length = 0;
  ok(got === 30, `30 条投稿全部抵达讲师端队列（收到 ${got}）`);

  /* ── 6. 内存：长连接跑一轮之后不能失控 ── */
  console.log('\n── 6. 资源占用 ──');
  const mem = process.memoryUsage().rss / 1024 / 1024;
  console.log(`     压测端 RSS ${mem.toFixed(1)}MB（服务端占用请在任务管理器看 node.exe）`);
  console.log(`     下行估算：${N} 人 × 每条消息约 ${Buffer.byteLength(line)}B ≈ ` +
              `${(N * Buffer.byteLength(line) / 1024).toFixed(1)}KB/条`);

  /* 收尾 */
  await Promise.all([host, ...guests].map(w => { try { w.close(); } catch (e) { } }));
  await sleep(500);
} catch (e) {
  console.error('\n执行中断：', e.message);
  fail++;
}

console.log(`\n───────────────────────────────\n  ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
