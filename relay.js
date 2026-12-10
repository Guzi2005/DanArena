/* ═══════════════════════════════════════════════════════════
   纸上剧场 · 直播中继（relay.js）

   一个进程干三件事，全部只用 Node 内置模块 —— 现场机器上不需要
   npm install，双击就跑，断公网也照讲：
     1. 静态站服务（替代原 serve.js，行为一致：/ → /src/index.html）
     2. WebSocket 实时总线：讲师端广播、观众端订阅
     3. SSE / 轮询降级通道：校园网拦掉 WS 升级时自动退到这条

   ── 为什么 WebSocket 自己实现 ──
   项目到今天为止是零依赖的（原 serve.js 只 require 了 http/fs/path）。
   引入 ws 包意味着现场多一步 npm install，而这台机器能不能联网、
   node_modules 有没有被清理，都是开场前不想赌的事。
   RFC 6455 的握手与帧格式不长，够用了就自己写。

   ── 房间模型 ──
   一个房间的状态由两部分组成 —— **快照 + 增量**：
     讲师端发出的每条事件既推给在线观众，也更新服务端快照。
     中途进来的观众先拿快照（此刻舞台上有谁、第几轮、各自计数），
     再接增量。这样第 30 分钟才扫码的人不会对着空台看不知道演到哪。

   ── 投票端口一致性 ──
   计数以服务端为准，客户端只发意图。同一个 cid 对同一个
   (轮次, 角色) 赞 / 妙各一次，再点一次是取消。广播的是聚合后的
   总数而不是每条投票 —— 50 个人同时点，下行也只有变化的那几个数。

   跑法：node relay.js   （端口 PORT，默认 8848）
═══════════════════════════════════════════════════════════ */
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const ROOT = __dirname;
/* 显式给了 PORT 就认这个端口；不给就自己顺着一个候选表找空的。
   为什么要挑：8848 是老静态服务 serve.js 用的。两者并存时，一个绑回环、
   一个绑全网，会发生「本机看着完全正常、底下人一个都连不上」的半残状态。
   那种 bug 到开讲前三分钟才发现，所以这里宁可自己换个端口。 */
const WANT_PORT = process.env.PORT ? Number(process.env.PORT) : null;
const PORT_LIST = WANT_PORT ? [WANT_PORT] : [8848, 8850, 8851, 8852, 8853];
let PORT = PORT_LIST[0];
/* 监听 0.0.0.0：同网段手机 / 笔记本要能直接连进来。
   只绑 127.0.0.1 的话，除本机以外的观众一个都进不来。 */
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

/* ═══════════════ 1. WebSocket 协议（服务端侧） ═══════════════
   两处必须做对，否则现象都是「时好时坏」，最难查：
     a) TCP 是流：一帧可能分几次到，一次也可能糊着两帧。
        必须在连接上自己维护 buffer，while 循环能解多少解多少。
     b) 客户端发的帧**必须**带掩码（RFC 6455 硬性要求），
        服务端发的帧**必须**不带掩码，两边反了浏览器会直接断连。 */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 1 << 20;          // 单帧上限 1MB，防畸形帧把内存吃掉

function handshake(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) return false;
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  socket.setNoDelay(true);          // 关 Nagle：一个字晚几十毫秒复读看上去就是卡
  return true;
}

/* 把服务端要发的文本帧编码成 Buffer（FIN=1, opcode=1, 无掩码） */
function encodeFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x81; head[1] = 126; head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

/* 从 buffer 里尽可能多地解出完整帧。
   返回 { frames:[{opcode, payload}], buffer:剩余半帧 } */
function decodeFrames(buf) {
  const frames = [];
  let off = 0;
  while (true) {
    if (buf.length - off < 2) break;                    // 连头部都还不全
    const b0 = buf[off], b1 = buf[off + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let headLen = 2;
    if (len === 126) {
      if (buf.length - off < 4) break;
      len = buf.readUInt16BE(off + 2);
      headLen = 4;
    } else if (len === 127) {
      if (buf.length - off < 10) break;
      const big = buf.readBigUInt64BE(off + 2);
      if (big > BigInt(MAX_FRAME)) throw new Error('frame too large');
      len = Number(big);
      headLen = 10;
    }
    const maskLen = masked ? 4 : 0;
    if (len > MAX_FRAME) throw new Error('frame too large');
    if (buf.length - off < headLen + maskLen + len) break;   // 负载还没到齐
    let payload = Buffer.alloc(len);
    if (masked) {
      const mask = buf.subarray(off + headLen, off + headLen + 4);
      const src = buf.subarray(off + headLen + 4, off + headLen + 4 + len);
      for (let i = 0; i < len; i++) payload[i] = src[i] ^ mask[i & 3];
    } else {
      buf.copy(payload, 0, off + headLen, off + headLen + len);
    }
    frames.push({ opcode, payload });
    off += headLen + maskLen + len;
  }
  return { frames, rest: buf.subarray(off) };
}

/* ═══════════════ 2. 房间 ═══════════════
   snapshot     讲师端最新全量状态（舞台上的人、幕布、分数、轮次）
   ring         最近若干条事件，给断线重连补齐漏掉的那几秒
   votes        vkey -> { up, bravo }  服务端计票在这里落地
   ballots      cid|vkey|kind -> 1     去重，防止一个人反复刷
   queue        观众投稿，等讲师端处置 */
const RING_MAX = 400;
const rooms = new Map();

function roomOf(code) {
  const id = String(code || 'live').replace(/[^\w-]/g, '').slice(0, 32) || 'live';
  let r = rooms.get(id);
  if (!r) {
    r = {
      code: id,
      seq: 0,
      snapshot: { t: Date.now(), round: 0, actors: [], curtain: true, score: 0, rounds: 0, host: false },
      ring: [],
      votes: new Map(),
      ballots: new Map(),
      /* 标划：vkey -> [{id,cid,dim,from,to,t}]
         与票数不同，标划是**可叠加**的 —— 同一段文字上可以有好几个人画，
         各自留着自己的颜色，所以存的是列表而不是一个数字。 */
      marks: new Map(),
      mseq: 0,
      queue: [],
      qseq: 0,
      clients: new Map(),     // cid -> client
      hostId: null,
    };
    rooms.set(id, r);
  }
  return r;
}

function tallyOf(room, vkey) {
  return room.votes.get(vkey) || { up: 0, bravo: 0 };
}

function marksOf(room, vkey) {
  return room.marks.get(vkey) || [];
}

/* 八支笔：与 assess.js 的八维同名，颜色在观众端定义，
   服务端只认 id —— 免得两边各改一处又对不上。 */
const MARK_DIMS = new Set(['id','era','tone','task','inj','meta','hard','fb']);
const MARK_MAX_KEY    = 400;   /* 一条回答上最多多少笔（防刷） */
const MARK_MAX_VIEWER = 24;    /* 一个人在一条回答上最多画多少笔 */
const MARK_MAX_SPAN   = 400;   /* 一笔最长多少字 */

function sendTo(client, obj) {
  if (!client || client.closed) return;
  const txt = JSON.stringify(obj);
  if (client.ws) {
    try { client.ws.socket.write(encodeFrame(txt)); } catch (e) { }
  } else if (client.sseList) {
    for (const res of client.sseList) {
      try { res.write('data: ' + txt + '\n\n'); } catch (e) { }
    }
  }
}

/* 广播给本房间所有在线客户端（可按 role 过滤） */
function broadcast(room, obj, role) {
  for (const c of room.clients.values()) {
    if (role && c.role !== role) continue;
    sendTo(c, obj);
  }
}

/* 新来的客户端：先快照，再补 ring 里它缺席期间的事件 */
function recentChat(room, since = 0) {
  return room.ring.filter(e => e.seq > since && ['round:start','actor:say','actor:verdict','chat:aside'].includes(e.type));
}

function greet(room, client) {
  sendTo(client, { type: 'hello', cid: client.cid, room: room.code, at: Date.now() });
  sendTo(client, {
    type: 'snapshot',
    snap: room.snapshot,
    history: client.role === 'watch' ? recentChat(room) : [],
    votes: Object.fromEntries(room.votes),
    marks: Object.fromEntries(room.marks),
    queue: room.queue,
    n: countViewers(room),
    host: !!room.hostId,
  });
}

function countViewers(room) {
  let n = 0;
  for (const c of room.clients.values()) if (c.role === 'watch') n++;
  return n;
}

/* ═══════════════ 3. 事件处理 ═══════════════ */
function onHostEvent(room, ev) {
  room.seq++;
  ev.seq = room.seq;
  ev.t = ev.t || Date.now();

  /* 快照：每条事件按类型更新它负责的那部分字段。
     这是「中途进场的人能看到当前进展」的唯一来源，所以要全。 */
  const s = room.snapshot;
  switch (ev.type) {
    case 'stage':
      s.actors = ev.actors || [];
      s.round = ev.round ?? s.round;
      s.curtain = ev.curtain ?? s.curtain;
      s.score = ev.score ?? s.score;
      s.rounds = ev.rounds ?? s.rounds;
      break;
    case 'actor:join':
      if (!s.actors.some(a => a.id === ev.actor.id)) s.actors.push(ev.actor);
      break;
    case 'actor:leave':
      s.actors = s.actors.filter(a => a.id !== ev.actorId);
      break;
    case 'actor:prompt':
      { const a = s.actors.find(x => x.id === ev.actorId); if (a) a.prompt = ev.prompt; }
      break;
    case 'round:start':
      s.round = ev.round;
      s.curtain = false;
      s.ask = ev.ask; s.card = ev.card;
      s.speaking = [];
      for (const a of s.actors) {
        a.last = null; a.kind = null; a.vt = null; a.speaking = false;
      }
      break;
    case 'actor:say':
      if ((ev.round ?? s.round) !== s.round) break;
      { const a = s.actors.find(x => x.id === ev.actorId);
        if (a) { a.last = ev.text; a.speaking = true; }
        if (!Array.isArray(s.speaking)) s.speaking = [];
        if (!s.speaking.includes(ev.actorId)) s.speaking.push(ev.actorId); }
      break;
    case 'actor:verdict':
      if ((ev.round ?? s.round) !== s.round) break;
      { const a = s.actors.find(x => x.id === ev.actorId);
        if (a) { a.kind = ev.kind; a.vt = ev.vt; a.speaking = false; }
        if (typeof ev.score === 'number') s.score = ev.score;
        if (typeof ev.rounds === 'number') s.rounds = ev.rounds; }
      break;
    case 'curtain':
      s.curtain = ev.open === false;
      break;
    case 'round:end':
      s.roundDone = true;
      break;
    case 'score':
      if (typeof ev.score === 'number') s.score = ev.score;
      if (typeof ev.rounds === 'number') s.rounds = ev.rounds;
      break;
  }
  s.t = Date.now();
  s.host = true;

  room.ring.push(ev);
  if (room.ring.length > RING_MAX) room.ring.shift();

  broadcast(room, ev, 'watch');
  /* 讲师范儿同一房间可能在别的标签页开着，也给它回声便于自查 */
  broadcast(room, { type: 'echo', seq: ev.seq }, 'host');
}

function handleMessage(room, client, msg) {
  const t = msg && msg.type;

  /* ── 讲师端（host） ── */
  if (client.role === 'host') {
    if (t === 'ping') { sendTo(client, { type: 'pong', t: Date.now() }); return; }
    if (t === 'queue:accept' || t === 'queue:reject') {
      const q = room.queue.find(x => x.id === msg.id);
      if (q) {
        q.state = t === 'queue:accept' ? 'accepted' : 'rejected';
        broadcast(room, { type: 'queue:state', id: q.id, state: q.state, from: q.from, toCid:q.cid }, 'watch');
        /* 已被处置的稿件不占队列，留给后投稿的人 */
        if (q.state !== 'pending') pendingGC(room);
      }
      return;
    }
    if (t === 'clear') {           /* 讲师端清场 */
      room.votes.clear(); room.ballots.clear(); room.marks.clear();
      room.ring.length = 0;
      room.snapshot = { t: Date.now(), round: 0, actors: [], curtain: true, score: 0, rounds: 0, host: true };
      broadcast(room, { type: 'reset' }, 'watch');
      return;
    }
    /* 其余一律当作舞台事件广播 */
    onHostEvent(room, msg);
    return;
  }

  /* ── 观众端（watch） ── */
  if (t === 'ping') { sendTo(client, { type: 'pong', t: Date.now() }); return; }

  if (t === 'vote') {
    const vkey = String(msg.key || '').slice(0, 80);
    const kind = msg.kind === 'bravo' ? 'bravo' : 'up';
    if (!vkey) return;
    /* 计票去重按**投票身份** vid，不按连接号：
       同一个人开几个窗口都是一张票。连接号只管收发。 */
    const bkey = (client.vid || client.cid) + '|' + vkey + '|' + kind;
    const cur = tallyOf(room, vkey);
    if (room.ballots.has(bkey)) {          /* 再点一次 = 取消 */
      room.ballots.delete(bkey);
      cur[kind] = Math.max(0, cur[kind] - 1);
    } else {
      room.ballots.set(bkey, 1);
      cur[kind] += 1;
    }
    room.votes.set(vkey, cur);
    /* 只推这一个键的总数 —— 谁改了推谁，不整表广播 */
    broadcast(room, { type: 'tally', key: vkey, up: cur.up, bravo: cur.bravo }, 'watch');
    /* 讲师端也要看见数，才能当场说「这一句有 23 个人觉得妙」 */
    broadcast(room, { type: 'tally', key: vkey, up: cur.up, bravo: cur.bravo }, 'host');
    return;
  }

  /* ── 马克笔标划 ──
     收到的是「第几轮谁说的那段话里，从第几个字到第几个字，用的哪支笔」，
     不是坐标 —— 各人屏幕宽度不一样，坐标对不上，字数才对得上。 */
  if (t === 'mark') {
    const vkey = String(msg.key || '').slice(0, 80);
    if (!vkey) return;
    const dim = MARK_DIMS.has(msg.dim) ? msg.dim : 'meta';
    let a = Math.max(0, Math.min(4000, Math.floor(Number(msg.from) || 0)));
    let b = Math.max(0, Math.min(4000, Math.floor(Number(msg.to) || 0)));
    if (b < a) { const swap = a; a = b; b = swap; }
    if (b - a > MARK_MAX_SPAN) b = a + MARK_MAX_SPAN;
    if (b <= a) return;                 /* 空选区不记账 */

    const vid = client.vid || client.cid;
    const list = marksOf(room, vkey);
    /* 同一个人画的同一笔再发一次 = 擦掉。这样观众想改主意不用找删除按钮，
       在手机上尤其重要 —— 屏幕上没有右键菜单可用。 */
    const hit = list.findIndex(x => x.cid === vid && x.dim === dim && x.from === a && x.to === b);
    if (hit >= 0) {
      list.splice(hit, 1);
    } else {
      if (list.filter(x => x.cid === vid).length >= MARK_MAX_VIEWER) return;
      if (list.length >= MARK_MAX_KEY) return;
      list.push({ id: 'm' + (++room.mseq), cid: vid, dim, from: a, to: b, t: Date.now() });
    }
    room.marks.set(vkey, list);
    const out = { type: 'marks', key: vkey, list };
    broadcast(room, out, 'watch');
    /* 讲师也要看得见：他才好当场说「这一句被标了 17 处」 */
    broadcast(room, out, 'host');
    return;
  }

  if (t === 'submit') {
    const kind = msg.kind === 'prompt' ? 'prompt' : 'ask';
    const text = String(msg.text || '').slice(0, 1200).trim();
    if (!text) return;
    /* 同一个人连点：不被吞，但也不让刷屏 —— 每 cid 待审里最多留 3 条 */
    const vid = client.vid || client.cid;
    const mine = room.queue.filter(x => x.cid === vid && x.state === 'pending');
    if (mine.length >= 3) return;
    const item = { id: 'q' + (++room.qseq), cid: vid, from: String(msg.from || '').slice(0, 24),
                   kind, text, to: String(msg.to || '').slice(0, 40), state: 'pending', t: Date.now() };
    room.queue.push(item);
    broadcast(room, { type: 'queue:add', item: { id: item.id, kind: item.kind, text: item.text,
                                                 to: item.to, from: item.from, t: item.t } }, 'host');
    sendTo(client, { type: 'submit:ok', id: item.id });
    return;
  }

  if (t === 'sync') {              /* 降级通道：按已知 seq 补齐 */
    const since = Number(msg.since || 0);
    const tail = room.ring.filter(e => e.seq > since);
    sendTo(client, { type: 'patch', events: tail, votes: Object.fromEntries(room.votes),
                     marks: Object.fromEntries(room.marks), n: countViewers(room) });
    return;
  }
}

function pendingGC(room) {
  /* 彻底处置掉的稿子从队列里摘掉，避免队列无限长拖慢 greeted 的 payload */
  room.queue = room.queue.filter(x => x.state === 'pending');
}

/* ═══════════════ 4. 连接生命周期 ═══════════════ */
function attach(room, client) {
  room.clients.set(client.cid, client);
  if (client.role === 'host') {
    room.hostId = client.cid;
    room.snapshot.host = true;
    broadcast(room, { type: 'host:on' }, 'watch');
  }
  greet(room, client);
  broadcast(room, { type: 'size', n: countViewers(room) }, 'watch');
  console.log(`[+] ${client.role} ${client.cid} → room ${room.code}（在线 ${countViewers(room)} 人）`);
}

function detach(room, client) {
  if (room.clients.get(client.cid) !== client) return;
  room.clients.delete(client.cid);
  if (room.hostId === client.cid) {
    room.hostId = null;
    room.snapshot.host = false;
    broadcast(room, { type: 'host:off' }, 'watch');
    console.log(`[!] 讲师端掉线 — 观众会被提示演出暂停，快照保留待重连`);
  }
  broadcast(room, { type: 'size', n: countViewers(room) }, 'watch');
  console.log(`[-] ${client.role} ${client.cid}（在线 ${countViewers(room)} 人）`);
}

/* ═══════════════ 5. HTTP / 升级 / SSE ═══════════════ */
const webFile = require('./web-file');
function serveStatic(req, res, pathname) {
  const p = pathname === '/watch' || pathname === '/watch/' ? '/src/watch.html' : pathname;
  const f = webFile(p);
  if (!f) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 ' + p);
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(f).pipe(res);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 100000) req.destroy(); });
    req.on('end', () => {
      try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = u.pathname;

  /* ── SSE 降级：校园网某些出口会把 WebSocket 的 Upgrade 掐掉 ── */
  if (p === '/api/stream') {
    const room = roomOf(u.searchParams.get('room'));
    const cid = u.searchParams.get('cid') || ('s' + Math.random().toString(36).slice(2, 10));
    const client = { cid, vid: u.searchParams.get('vcid') || cid,
                     role: u.searchParams.get('role') === 'host' ? 'host' : 'watch',
                     sseList: new Set(), closed: false };
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': go\n\n');
    client.sseList.add(res);
    attach(room, client);
    const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch (e) { } }, 15000);
    req.on('close', () => { clearInterval(hb); client.sseList.delete(res); });
    client.detach = () => detach(room, client);
    return;
  }

  /* ── 降级通道的写入口：SSE 是单向的，投票/投稿从这里回来 ── */
  if (p === '/api/action' && req.method === 'POST') {
    const body = await readBody(req);
    const room = roomOf(body.room);
    const cid = String(body.cid || '').slice(0, 40);
    const proxy = { cid, vid: String(body.vcid || cid).slice(0, 40), role: 'watch', closed: false };
    handleMessage(room, proxy, body);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end('{"ok":true}');
  }

  if (p === '/api/state') {
    const room = roomOf(u.searchParams.get('room'));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      n: countViewers(room), host: !!room.hostId, seq: room.seq, snap: room.snapshot,
      history: u.searchParams.has('since') ? recentChat(room, Number(u.searchParams.get('since')) || 0) : undefined,
    }));
  }

  /* 观众入场二维码。为什么由服务端出图而不是前端画：
     二维码里那个地址必须是观众能连进来的局域网 IP，而讲师端多半是
     从 127.0.0.1 打开的 —— 前端只能看到 127.0.0.1，画出来观众扫了白扫。 */
  if (p === '/api/qrcode') {
    /* roomOf 给回来的是房间对象，房间名在 .code 上。
       早先直接拿它拼 URL，结果扫出来是 room=[object Object]。 */
    const code = roomOf(u.searchParams.get('room') || 'live').code;
    const ip = lanIP();
    if (!ip) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('没找到局域网地址：这台机器现在多半没接教室 WiFi，观众连不进来。');
    }
    const url = `http://${ip}:${PORT}/watch?room=${encodeURIComponent(code)}`;
    try {
      const svg = require('./vendor/qrcode/svg.js').toSvg(url);
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(svg);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('二维码生成失败：' + e.message);
    }
  }

  /* 给讲师端显示用：观众该访问哪个地址（同上，局域网地址只有服务端算得准） */
  if (p === '/api/watchurl') {
    /* 只回房间名，不把整个房间对象吐出去 —— 那里面还有连接表和投票明细 */
    const code = roomOf(u.searchParams.get('room') || 'live').code;
    const ip = lanIP();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      ip, port: PORT, room: code,
      url: ip ? `http://${ip}:${PORT}/watch?room=${encodeURIComponent(code)}` : null,
    }));
  }

  serveStatic(req, res, p);
});

/* WebSocket 握手挂在 upgrade 上 */
server.on('upgrade', (req, socket) => {
  if (process.env.RELAY_DEBUG) console.log('[upgrade]', req.url, 'ver=' + req.headers['sec-websocket-version']);
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname !== '/live') { socket.destroy(); return; }
  /* 握手之前先确认 Sec-WebSocket-Version，省得把 HTTP 请求当 WS 接进来 */
  if ((req.headers['sec-websocket-version'] || '').indexOf('13') === -1 && req.headers['sec-websocket-key']) {
    socket.write('HTTP/1.1 426 Upgrade Required\r\nSec-WebSocket-Version: 13\r\n\r\n');
    return socket.destroy();
  }
  if (!handshake(req, socket)) { socket.destroy(); return; }

  const room = roomOf(u.searchParams.get('room'));
  const cid = (u.searchParams.get('cid') || '') || ('c' + Math.random().toString(36).slice(2, 10)
              + Date.now().toString(36).slice(-4));
  const client = { cid, vid: u.searchParams.get('vcid') || cid,
                   role: u.searchParams.get('role') === 'host' ? 'host' : 'watch',
                   buf: Buffer.alloc(0), closed: false, ws: null, last: Date.now() };
  const self = { get closed() { return client.closed; }, get role() { return client.role; },
                 socket, get cid() { return client.cid; } };
  client.ws = self;

  attach(room, client);

  socket.on('data', (chunk) => {
    client.last = Date.now();
    client.buf = Buffer.concat([client.buf, chunk]);
    let out;
    try {
      out = decodeFrames(client.buf);
    } catch (e) {
      client.buf = Buffer.alloc(0);
      try { socket.write(encodeFrame(JSON.stringify({ type: 'err', msg: e.message }))); } catch (x) { }
      return;
    }
    client.buf = Buffer.from(out.rest);
    for (const fr of out.frames) {
      if (fr.opcode === 0x8) {                       /* close */
        client.closed = true; socket.end(); return;
      }
      if (fr.opcode === 0x9) {                       /* ping */
        client.last = Date.now();
        try { socket.write(Buffer.concat([Buffer.from([0x8a, 0]), Buffer.alloc(0)])); } catch (e) { }
        continue;
      }
      if (fr.opcode === 0xa) { client.last = Date.now(); continue; }   /* pong */
      let msg;
      try { msg = JSON.parse(fr.payload.toString('utf8')); } catch (e) { continue; }
      try { handleMessage(room, client, msg); } catch (e) { console.error('handle err', e); }
    }
  });

  socket.on('error', () => { });
  socket.on('close', () => {
    if (client.closed) return;
    client.closed = true;
    detach(room, client);
  });
});

/* 心跳：把既没数据也没关闭的僵尸连接踢掉，免得在线人数虚高 */
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    for (const c of Array.from(room.clients.values())) {
      if (now - (c.last || 0) > 90000) {
        try { if (c.ws) c.ws.socket.destroy(); } catch (e) { }
        c.closed = true;
        detach(room, c);
      }
    }
  }
}, 30000);

/* ── 端口占用防呆 ──
   踩过一次才知道有多阴：旧 serve.js 绑的是 127.0.0.1:8848，本服务绑
   0.0.0.0:8848，两个能同时 LISTENING 互不报错。但你在本机连
   127.0.0.1 进的是**旧的那个**（系统优先匹配更具体的绑定），
   观众通过局域网 IP 进的才是 relay。于是本机看着一切正常、观众那边
   全是 404，而控制台一行警告都没有。
   所以：开讲前先探 127.0.0.1 能不能独占，不能就当场说清楚，不要带病上路。 */
/* 本机所有「观众真的连得进来」的局域网地址。
   机器上常有一堆虚拟网卡（代理软件、虚拟机、WSL），它们的地址印给别人
   扫一次失败一次，所以只认私有网段。启动打印和二维码都从这里取，
   免得两处筛法不一样，最后提示的和扫出来的对不上。 */
function lanIPs() {
  const os = require('node:os');
  const nets = os.networkInterfaces();
  const isLAN = a => /^192\.168\./.test(a) || /^10\./.test(a) ||
                     /^172\.(1[6-9]|2\d|3[01])\./.test(a);
  const out = [];
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal && isLAN(ni.address)) out.push(ni.address);
    }
  }
  return out;
}
function lanIP() { return lanIPs()[0] || null; }

function probeBusy(port, host) {
  return new Promise((resolve) => {
    const probe = require('node:net').createServer();
    probe.once('error', (e) => resolve(e.code === 'EADDRINUSE' ? true : false));
    probe.once('listening', () => probe.close(() => resolve(false)));
    probe.listen(port, host);
  });
}
/* 端口能不能用，得按「真的会怎么绑」来探。
   只探 127.0.0.1 是不够的：Windows 允许 0.0.0.0 和 127.0.0.1 并存，
   于是会出现「探测说空闲、真绑上去立刻 EADDRINUSE」。
   只探 0.0.0.0 也不行：那就放过了只绑回环的旧服务，回到那个
   「本机看得见、观众看不见」的半残状态。两个都探，任一被占就换。 */
async function portBusy(port) {
  return (await probeBusy(port, HOST)) || (await probeBusy(port, '127.0.0.1'));
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  端口 ${PORT} 起不来（被别的服务占着）。`);
    console.error(`  手动指定一个别的：set PORT=8860 && node relay.js\n`);
  } else {
    console.error('服务异常：', e.message);
  }
  process.exit(1);
});

(async function boot() {
  let picked = null;
  for (const p of PORT_LIST) {
    if (!(await portBusy(p))) { picked = p; break; }
  }
  if (picked === null) {
    console.error(`\n  端口 ${PORT_LIST.join(' / ')} 全被占着，起不来。`);
    console.error(`  多半是上一场没退干净 —— 任务管理器里结束那个 node.exe，`);
    console.error(`  或者手动指定：set PORT=8860 && node relay.js\n`);
    process.exit(1);
  }
  PORT = picked;

  server.listen(PORT, HOST, () => {
    /* 端口是自动挑出来的，外面（启动脚本、你自己另开的终端）得知道是哪一个。
       落一个文件最省事：双击开讲的 bat 读完就知道该让人访问哪个地址。 */
    try {
      fs.writeFileSync(path.join(ROOT, 'relay.port'), String(PORT));
      const drop = () => {
        const file = path.join(ROOT, 'relay.port');
        try { if (fs.readFileSync(file, 'utf8') === String(PORT)) fs.unlinkSync(file); } catch (e) { }
      };
      process.on('exit', drop);
      process.on('SIGINT', () => { drop(); process.exit(0); });
    } catch (e) { }

    const ips = lanIPs();
    console.log('');
    console.log('  纸上剧场 · 直播中继已启动');
    console.log('  ────────────────────────────────────────');
    if (PORT !== 8848 && !WANT_PORT) {
      console.log('  （8848 被别的服务占着，自动换到了 ' + PORT + '）');
    }
    console.log('  讲师操作台（只在你本机）:     http://127.0.0.1:' + PORT + '/src/index.html');
    console.log('  观众端（本机试看）:           http://127.0.0.1:' + PORT + '/watch');
    if (!ips.length) {
      console.log('  ⚠ 没找到局域网地址 —— 这台机器现在多半没连教室 WiFi，');
      console.log('    或用着纯虚拟网卡。接上网再双击一次，底下的人才连得进来。');
    }
    for (const ip of ips) {
      console.log('  观众端（局域网）:             http://' + ip + ':' + PORT + '/watch');
    }
    console.log('  ────────────────────────────────────────');
    console.log('  操作：进操作台 → 点右上角那台摄影机 → 输入房间名 → 开播');
    console.log('        开播后同一面板里能拿到观众二维码，投屏给底下扫。');
    console.log('');
    if (process.platform === 'win32' && process.argv.includes('--open-host')) {
      const url = `http://127.0.0.1:${PORT}/src/index.html?room=live`;
      require('node:child_process').execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], error => {
        if (error) console.log('  请在浏览器中打开讲师操作台：' + url);
      });
    }
  });
})();
