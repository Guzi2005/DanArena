/* relay 自检：WebSocket 协议、房间广播、计票幂等、快照补帧
   跑法：先 node relay.js，再 node tools/relay-test.mjs
   用 Node 22 内置的 WHATWG WebSocket，不装任何包。 */
const BASE = process.env.BASE || 'http://127.0.0.1:' + (process.env.PORT || 8848);
const WS = BASE.replace(/^http/, 'ws') + '/live';

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };

/* 房间状态是刻意持久的（讲师刷新页面票数不该清零），所以每次自测必须
   用新房间 —— 否则上一轮留下的票会把计数抬高，断言全部假失败。 */
const ROOM = 'probe' + Math.random().toString(36).slice(2, 8);

function openWS(role, cid) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`${WS}?room=${ROOM}&role=${role}&cid=${cid}`);
    ws.onopen = () => res(ws);
    ws.onerror = e => rej(new Error('open failed ' + cid));
    setTimeout(() => rej(new Error('open timeout ' + cid)), 4000);
  });
}
/* 收集式等待：一条连接上的消息全部入队，按条件领取。
   为什么不能用「等第一条匹配」：两条事件几乎同时写入时会被 TCP
   合并进一个包，只取第一条会把后一条丢掉，看起来像服务端没发。
   这是测出来的教训，不是构想 —— 计票那里就误报过一次失败。 */
function tap(ws) {
  const q = [];
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    q.push(m);
    if (ws.__waiters) {
      for (let i = ws.__waiters.length - 1; i >= 0; i--) {
        const w = ws.__waiters[i];
        if (w.match(m)) { ws.__waiters.splice(i, 1); clearTimeout(w.to); w.res(m); }
      }
    }
  });
  ws.__waiters = [];
  ws.next = (pred, ms = 3000) => new Promise((res, rej) => {
    const hit = q.findIndex(pred);
    if (hit >= 0) return res(q.splice(hit, 1)[0]);
    const w = { match: pred, res, to: setTimeout(() => rej(new Error('timeout')), ms) };
    ws.__waiters.push(w);
  });
  return ws;
}
const until = (ws, pred, ms = 3000) => ws.next(pred, ms);
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('\n── 1. 握手与 hello ──');
  const host = tap(await openWS('host', 'H1'));
  ok(true, '讲师端 WS 握手成功（自实现的服务端握手有效）');
  const hi = await until(host, m => m.type === 'hello', 2000).catch(() => null);
  ok(hi && hi.room === ROOM, '服务端下发了 hello');

  console.log('\n── 2. 帧编码：大帧 / 分片 / 中文 ──');
  /* 中文 + 超 126 字节边界，验证 16 位长度分支 */
  const longCN = '角色说的这句话要足够长才能触发 WebSocket 帧里 126 字节以上的扩展长度编码分支，' +
                 '而且必须带中文才能让 UTF-8 长度和字符数明显不一样，把 16 位长度分支测出来。';
  const w1 = tap(await openWS('watch', 'W1'));
  const pBig = until(w1, m => m.type === 'actor:say' && m.actorId === 'a1');
  host.send(JSON.stringify({ type: 'actor:say', actorId: 'a1', text: longCN, t: Date.now() }));
  const big = await pBig;
  ok(big.text === longCN, `大帧(>126B)与中文 UTF-8 往返一致（收到 ${big.text.length} 字）`);

  console.log('\n── 3. 房间广播与人数 ──');
  const w2 = tap(await openWS('watch', 'W2'));
  /* w1 自己加入时也会收到一条 size(n=1)，所以要等 w2 加入后那条 n>=2 */
  const size = await until(w1, m => m.type === 'size' && m.n >= 2, 3000).catch(() => null);
  ok(size && size.n >= 2, `在线人数正确下发给观众（n=${size && size.n}）`);

  const pSay = until(w2, m => m.type === 'actor:say' && m.actorId === 'a2');
  host.send(JSON.stringify({ type: 'actor:say', actorId: 'a2', text: '第二句话', t: Date.now() }));
  await pSay;
  ok(true, '讲师端广播可被全部观众收到');

  console.log('\n── 4. 计票幂等：赞 / 妙 各一次，重复即取消 ──');
  const KEY = 'r1#a1';
  const tally = (n) => until(w1, m => m.type === 'tally' && m.key === KEY && m.bravo === n, 3000);
  const pT1 = until(w1, m => m.type === 'tally' && m.key === KEY && m.up === 1, 3000);
  w1.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'up' }));
  const t1 = await pT1;
  ok(t1.up === 1 && t1.bravo === 0, `第一票：赞=1 妙=0（实际 ${t1.up}/${t1.bravo}）`);

  const pT2 = until(w1, m => m.type === 'tally' && m.key === KEY && m.up === 2, 3000);
  w2.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'up' }));
  const t2 = await pT2;
  ok(t2.up === 2, `第二个人点赞聚合为 2（实际 ${t2.up}）`);

  const pT3 = until(w1, m => m.type === 'tally' && m.key === KEY && m.up === 1, 3000);
  w1.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'up' }));   // 同一个人再点 = 取消
  const t3 = await pT3;
  ok(t3.up === 1, `同一人重复点赞 = 取消，回到 1（实际 ${t3.up}）`);

  /* 两个人各点一次「妙」—— 等聚合到 2 才算通过，避免只等到第一条 */
  const pT4 = until(w1, m => m.type === 'tally' && m.key === KEY && m.bravo === 2, 3000);
  w1.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'bravo' }));
  w2.send(JSON.stringify({ type: 'vote', key: KEY, kind: 'bravo' }));
  const t4 = await pT4.catch(() => null);
  ok(t4 && t4.bravo === 2, `点妙独立计数且互不干扰（妙=${t4 ? t4.bravo : '超时未到 2'}，赞=${t4 ? t4.up : '?'}）`);

  const st = await (await fetch(`${BASE}/api/state?room=${ROOM}`)).json();
  ok(st.n >= 2 && st.seq > 0, `HTTP 状态接口可用：n=${st.n} seq=${st.seq}`);

  console.log('\n── 5. 快照：中途进来的观众能接到当前进展 ──');
  const w3 = tap(await openWS('watch', 'W3'));
  const snap = await until(w3, m => m.type === 'snapshot', 2500).catch(() => null);
  ok(snap && snap.snap, '新连接先收到 snapshot');
  ok(snap && snap.votes && snap.votes[KEY] && snap.votes[KEY].up === 1,
     `快照里带着已累计的票数（up=${snap && snap.votes[KEY] ? snap.votes[KEY].up : '?'}）`);

  console.log('\n── 6. 投稿队列 ──');
  const pQ = until(host, m => m.type === 'queue:add', 3000);
  w3.send(JSON.stringify({ type: 'submit', kind: 'ask', text: '老师我能问一句吗', from: '小王' }));
  const q = await pQ;
  ok(q.item && q.item.text === '老师我能问一句吗', '观众投稿进入讲师端队列');

  const pAck = until(w3, m => m.type === 'queue:state' && m.state === 'accepted', 3000);
  host.send(JSON.stringify({ type: 'queue:accept', id: q.item.id }));
  await pAck;
  ok(true, '讲师处置后观众收到回执');

  console.log('\n── 7. SSE 降级通道 ──');
  const ctrl = new AbortController();
  const r = await fetch(`${BASE}/api/stream?room=${ROOM}sse&cid=S1&role=watch`, { signal: ctrl.signal });
  /* SSE 会把 hello 与 snapshot 合并进同一个 TCP 包，所以按「累积若干条」来判，
     而不是假设一次 read 就是一条消息。 */
  const got = [];
  const reader = r.body.getReader();
  const pump = async () => {
    while (got.length < 2) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const line of new TextDecoder().decode(value).split('\n')) {
        if (line.startsWith('data: ')) { try { got.push(JSON.parse(line.slice(6))); } catch (e) { } }
      }
    }
  };
  await Promise.race([pump(), sleep(3000)]);
  ctrl.abort();
  ok(got.some(m => m.type === 'hello'), 'SSE 通道建立并收到 hello');
  ok(got.some(m => m.type === 'snapshot'), 'SSE 通道同样能收快照（同一包内的多条也要读到）');

  for (const ws of [host, w1, w2, w3]) { try { ws.close(); } catch (e) { } }
  console.log(`\n───────────────────────────────\n  ${pass} 通过 / ${fail} 失败\n`);
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
