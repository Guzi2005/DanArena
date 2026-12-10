/* ═══════════════════════════════════════════════════════════
   直播总线（livebus.js）—— 讲师端与观众端共用的一份网络层

   两端都在这一个文件里，因为**打字机节奏必须两端完全一致**：
   观众看到的字是一个个字蹦出来的，得跟讲师那边的节奏完全重合 ——
   只要两边的节奏常量各写一份，迟早会改一边忘另一边，画面就对不上。
   所以 typedLen() 放在这里导出，讲师端用它发事件，观众端用它渲染。

   ── 传输三级降级 ──
     1. WebSocket  ws://host/live       首选，双向、最省
     2. SSE        /api/stream + /api/action
        校园网某些出口会掐掉 Upgrade 头 —— 那种情况下 WS 连不上但 HTTPS 通
     3. 轮询        /api/state
        连 SSE 都被代理缓冲时的最后一条路
   三者对上层暴露同一个 onEvent 回调，调用方不需要知道自己在哪一级。

   ── cid 为什么要落 localStorage ──
   计票的去重是以 cid 为准的。cid 若每次刷新都重新生成，观众只要按
   F5 就能再点一次赞。落盘之后同一个人重连仍是同一张票。
   （清榜要走讲师端的「清场」，那才是真的重置。）
═══════════════════════════════════════════════════════════ */

/* ══════════ 打字节奏：两端共算 ══════════
   这组数字与 main.js 的 typeInto 一一对应，改任何一边都要改这里。 */
export const BEAT = { first: 180, punct: 78, norm: 22, set: '。！？…，、；：' };

/** 经过 ms 毫秒后，这句话应该显示到第几个字符。
    观众端用它把「讲师开始打字的时刻」换算成此刻的显示进度 ——
    中间网线抖一下没关系，下一帧会按时间自动追上来。 */
export function typedLen(text, ms) {
  if (ms < BEAT.first) return 0;
  const chars = Array.from(text || '');
  let t = BEAT.first, n = 0;
  while (n < chars.length) {
    if (t > ms) return n;
    n++;
    if (n >= chars.length) return n;
    t += BEAT.set.includes(chars[n - 1]) ? BEAT.punct : BEAT.norm;
  }
  return chars.length;
}

/** 一句话按这个节奏打完总共要多久（观众端据此排「气泡何时消失」） */
export function typeDur(text) {
  const chars = Array.from(text || '');
  let t = BEAT.first;
  for (const ch of chars) t += BEAT.set.includes(ch) ? BEAT.punct : BEAT.norm;
  return t;
}

import { ROLE } from './core.js';

/* ══════════ cid ══════════ */
const CID_KEY = 'danarena.cid';
export function cidOf() {
  try {
    let c = localStorage.getItem(CID_KEY);
    if (!c) {
      c = 'c' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      localStorage.setItem(CID_KEY, c);
    }
    return c;
  } catch (e) {
    return 'c' + Math.random().toString(36).slice(2, 10);
  }
}

/* ══════════ 连接 ══════════ */
export function connect({ room = 'live', role = 'watch', onEvent, onState } = {}) {
  /* cid = 投票身份（落盘持久，同一个人刷新后还是他）
     connId = 这一次连接的唯一标识（每次新建）
     两者必须分开：同一个浏览器开两个窗口，若都用 cid 当连接键，
     后连的那个会把先连的从在线表顶掉 —— 先前的窗口就此收不到任何消息。
     真实现场里「老师我再开一个窗口投屏」是很常见的动作。 */
  const cid = cidOf();
  const connId = 'k' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
  let ws = null, alive = false, stopped = false;
  let retries = 0, timer = null;
  let sseAbort = null, sseReader = null, lastSeq = 0, poll = null;

  const emit = (ev) => { try { onEvent && onEvent(ev); } catch (e) { console.error(e); } };
  const setState = (s, extra) => { try { onState && onState(s, extra || {}); } catch (e) { } };

  function wireWS() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/live?room=${encodeURIComponent(room)}&role=${role}` +
                `&cid=${encodeURIComponent(connId)}&vcid=${encodeURIComponent(cid)}`;
    let sock;
    try { sock = new WebSocket(url); } catch (e) { return fallback('<｜hy_place▁holder▁no▁813｜>不 WebSocket'); }
    ws = sock;
    const guard = setTimeout(() => { if (sock.readyState !== 1) { try { sock.close(); } catch (e) { } } }, 5000);

    sock.onopen = () => { clearTimeout(guard); alive = true; retries = 0; setState('live'); };
    sock.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.seq) lastSeq = Math.max(lastSeq, m.seq);
      emit(m);
    };
    sock.onerror = () => { };
    sock.onclose = () => {
      clearTimeout(guard);
      if (ws === sock) ws = null;
      alive = false;
      if (stopped) return;
      fallback('WebSocket 断开了');
    };
    return sock;
  }

  function api(path, body) {
    if (body) {
      return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                           body: JSON.stringify(body) });
    }
    return fetch(path);
  }

  /* ── 降级一级：SSE 收，HTTP POST 发 ── */
  async function wireSSE() {
    setState('handshake', { level: 'sse' });
    try {
      sseAbort = new AbortController();
      const r = await fetch(`/api/stream?room=${encodeURIComponent(room)}&role=${role}` +
                            `&cid=${encodeURIComponent(connId)}&vcid=${encodeURIComponent(cid)}`,
                            { signal: sseAbort.signal });
      if (!r.ok) throw new Error('sse ' + r.status);
      alive = true; retries = 0;
      setState('live', { level: 'sse' });
      sseReader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await sseReader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find(l => l.startsWith('data: '));
          if (!line) continue;
          let m; try { m = JSON.parse(line.slice(6)); } catch (e) { continue; }
          if (m.seq) lastSeq = Math.max(lastSeq, m.seq);
          emit(m);
        }
      }
      throw new Error('sse closed');
    } catch (e) {
      if (stopped) return;
      wirePoll();
    }
  }

  /* ── 降级二级：纯轮询 ── */
  function wirePoll() {
    setState('live', { level: 'poll' });
    alive = true;
    const tick = async () => {
      if (stopped) return;
      try {
        const room2 = room;
        if (role === 'watch') {
          const st = await (await fetch(`/api/state?room=${encodeURIComponent(room2)}&since=${lastSeq}`)).json();
          emit({ type: 'snapshot', snap: st.snap, history:st.history, votes: {}, queue: [], n: st.n, host: st.host });
          lastSeq = st.seq || 0;
        }
      } catch (e) { }
      poll = setTimeout(tick, 2000);
    };
    tick();
  }

  function fallback(why) {
    if (stopped || alive) return;
    const wait = Math.min(8000, 400 * Math.pow(1.6, retries++));
    setState('retry', { wait, why });
    clearTimeout(timer);
    timer = setTimeout(() => { wireWS(); setTimeout(() => { if (!alive) wireSSE(); }, 2500); }, wait);
  }

  wireWS();
  /* WS 握不上就退到 SSE：给 WebSocket 4 秒机会，超时即降，不干等 */
  setTimeout(() => { if (!alive && !stopped) wireSSE(); }, 4000);

  return {
    cid, connId,
    send(obj) {
      /* 观众端走 WS 时直接发；走 SSE / 轮询时改走 POST */
      if (ws && ws.readyState === 1) {
        try { ws.send(JSON.stringify(obj)); return true; } catch (e) { }
      }
      if (obj.type === 'vote' || obj.type === 'submit' || obj.type === 'sync') {
        api('/api/action', Object.assign({ room, cid: connId, vcid: cid, type: obj.type }, obj));
        return true;
      }
      return false;
    },
    close() { stopped = true; clearTimeout(timer); clearTimeout(poll);
              try { ws && ws.close(); } catch (e) { } try { sseAbort && sseAbort.abort(); } catch (e) { } },
    get level() { return (ws && ws.readyState === 1) ? 'ws' : 'degraded'; },
  };
}

/* ═══════════════════════════════════════════════════════════
   讲师端：导演总线
   演出过程中凡是显示在画面上的变化，都从这里发出去。
   出发点只有一条：**不替判定逻辑做决定** —— 这里不改写任何判定、
   不碰分数怎么算，只是把已经发生的事实播出去。原来的逻辑一个字没动。
═══════════════════════════════════════════════════════════ */
export const ROLE_UNKNOWN = '—';
const chatSession = Date.now().toString(36) + Math.random().toString(36).slice(2,7);
export function actorProfile(a) {
  return {id:a.id, role:a.role, dk:a.dollKey || null, name:ROLE[a.role]?.name || ROLE_UNKNOWN, prompt:a.prompt};
}
export const LB = {
  net: null,
  on: false,
  room: 'live',
  round: 0,
  tally: new Map(),       /* vkey -> {up,bravo} 讲师端自己也要看得见票数 */
  queue: [],
  roundActors: new Map(),   /* 本轮出过场的 id -> 名字，票数面板按这个列 */
  marks: new Map(),         /* vkey -> 标划条数。讲师要能当场说「这句被标了 N 处」 */
  sizeN: 0,
  lastMode: '',
  paintUI: null,
  onTally: null,
  onQueue: null,
  onState: null,
  hook: {},               /* main.js 注入的动作：{ask, setPrompt} */

  start(room) {
    this.room = room || 'live';
    this.net = connect({
      room: this.room, role: 'host',
      onEvent: (ev) => this.recv(ev),
      onState: (s, x) => { try { this.onState && this.onState(s, x); } catch (e) { } },
    });
    this.on = true;
    return this.net;
  },

  ev(type, data) {
    const event = { type, t:Date.now(), ...data };
    if (data?.round != null) event.chatRound = chatSession + '/' + data.round;
    this.hook.chat?.(event);
    this.net?.send(event);
  },

  /* 每一「轮」的键：同一轮的同一个角色才是一张票 */
  keyOf(round, actorId) { return `${round}#${actorId}`; },

  /* ── 以下五个是 main.js 的挂载点 ──
     每个只负责把已经发生的事实打包发出去，不改写判定的任何一个字节。 */

  join(a) {
    const meta = ROLE[a.role] || {};
    this.roundActors.set(a.id, meta.name || ROLE_UNKNOWN);
    /* dk = 这台演员实际用的那套立绘（「？」是六位市民之一，见
       main.js nextCustomKey）。观众端没有它的话，只能按 role 取图，
       「？」就会退化成那个通用问号 —— 讲师台上站的是张三，
       观众屏幕上还是一枚问号，两边对不上。 */
    this.ev('actor:join', {
      actor: {
        ...actorProfile(a), era: meta.era || '',
      },
    });
  },

  leave(a) { this.ev('actor:leave', { actorId: a.id }); },

  /* 一轮开始：提问原文 + 卡名 + 参与回答的角色。
     round 自增放在这里而不是 doAsk —— 只有真的要用到这笔计数时才该进位。 */
  roundStart(round, ask, card, targets) {
    if (round !== this.round) this.roundActors.clear();
    for (const a of (targets || [])) this.roundActors.set(a.id, (ROLE[a.role] || {}).name || ROLE_UNKNOWN);
    this.round = round;
    this.ev('round:start', {
      round, ask,
      card: card ? { id: card.id, name: card.name || card.n || '' } : null,
      targets: (targets || []).map(a => a.id),
    });
  },

  /* 一句话：发的是原文与「开始打字的时刻」，不是打好的成品。
     观众端据此用自己的时间轴还原逐字效果。 */
  say(a, text, round = this.round, speaker = actorProfile(a)) {
    if(round === this.round) this.roundActors.set(a.id, (ROLE[a.role] || {}).name || ROLE_UNKNOWN);
    const key = this.keyOf(round, a.id);
    this.ev('actor:say', { actorId: a.id, text, key, round, speaker });
    return key;
  },

  verdict(a, card, v, round = this.round, comment = '') {
    const key = this.keyOf(round, a.id);
    this.ev('actor:verdict', {
      actorId: a.id, key, round, comment,
      kind: v.k, vt: v.vt, gain: v.gain,
      score: this.score(),
    });
    return key;
  },

  curtain(v) { this.ev('curtain', { open: v >= 1 }); },

  /* 把当前舞台一次性播出去。演出途中任何时候怀疑观众端落后了，
     都可以调它 —— 它是幂等的，多推一次不会有副作用。 */
  pushSnapshot() {
    try {
      const st = this.hook.stage ? this.hook.stage() : null;
      if (!st) return;
      this.syncStage(st.actors, { curtain: st.curtain });
    } catch (e) { console.error('pushSnapshot', e); }
  },

  /* 分数从 main.js 注入的函数里取 —— livebus 不反过来 import main，
     那是循环依赖：main 要 import livebus 才能挂总线，总线再 import main
     就把自己绕进去了。 */
  score() { try { return this.hook.score ? this.hook.score() : undefined; } catch (e) { return undefined; } },

  /* 全量推一次当前舞台 —— 开播瞬间、以及任何怕漏的时候用 */
  syncStage(actors, extra) {
    this.ev('stage', {
      actors: (actors || []).map(a => {
        return {
          ...actorProfile(a),
          kind: a.gstate || null, vt: a.last && a.last.v ? a.last.v.vt : null,
          speaking: !!(a.talking || a.thinking),
        };
      }),
      round: this.round,
      curtain: (extra && typeof extra.curtain === 'boolean') ? extra.curtain : undefined,
      score: this.score(),
    });
  },

  recv(ev) {
    switch (ev.type) {
      case 'tally':
        this.tally.set(ev.key, { up: ev.up, bravo: ev.bravo });
        try { this.onTally && this.onTally(ev); } catch (e) { }
        break;
      case 'queue:add':
        /* 必须自己入队：UI 是从 LB.queue 读的，光回调不记账的话，
           队列面板永远是空的 —— 观众以为投了，老师那边其实一行都没有。 */
        this.queue.push(ev.item);
        this.sizeN = ev.n != null ? ev.n : this.sizeN;
        try { this.onQueue && this.onQueue(ev.item); } catch (e) { }
        if (this.paintUI) this.paintUI();
        break;
      case 'size':
        this.sizeN = ev.n;
        if (this.paintUI) this.paintUI();
        break;
      case 'marks':
        /* 观众在回答上画的每一笔都会推过来一份全量列表（不是增量）：
           标划条数不多，全量最省心，也不会出现增量对不上顺序的问题。 */
        this.marks.set(ev.key, (ev.list || []).length);
        if (this.paintUI) this.paintUI();
        break;
      case 'snapshot':
        /* 讲师端刷新页面后要把还没处置的投稿捞回来。
           现场真会刷新：换窗口、投影仪分辨率不对、误按 F5 ——
           这时候观众已经投了稿并在等回应，队列空掉等于白投。
           只取 pending，处置过的不再占位置；按 id 去重，防止已有的被重复塞一遍。 */
        if (ev.queue && ev.queue.length) {
          const seen = new Set(this.queue.map(x => x.id));
          let added = 0;
          for (const q of ev.queue) {
            if (q.state === 'pending' && !seen.has(q.id)) { this.queue.push(q); added++; }
          }
          if (added && this.paintUI) this.paintUI();
        }
        break;
      case 'hello':
        /* 连上的第一件事：把此刻真实状态整盘推一次。
           这一步是必须的，不是兜底 —— 页面加载时会自动拉幕、
           自动请两位角色上台，那些动作发生在按「开播」之前，
           那时 net 还是 null，事件发不出去。没有这一步，观众进来
           看到一个空舞台，而讲师那边的角色其实早就站好了。 */
        this.pushSnapshot();
        if (this.paintUI) this.paintUI();
        break;
    }
  },

  accept(id) { this.net && this.net.send({ type: 'queue:accept', id }); },
  reject(id) { this.net && this.net.send({ type: 'queue:reject', id }); },
  clearAll() { this.net && this.net.send({ type: 'clear' }); },
  count(vkey) { return this.tally.get(vkey) || { up: 0, bravo: 0 }; },

  /* ══════════ 讲师端控制台 ══════════
     整个面板是 JS 现搭的，**不动 index.html 一个字**。
     理由很实在：同一个项目的 UI 正在别处并行改动，静态改 HTML 必撞；
     动态挂载只要不重名就能共存，坏了也只是少一块面板。 */
  mountUI() {
    // The public site serves static practice pages. Live rooms run on the classroom relay.
    if(location.hostname === 'dan-arena.fluorescentmice.fun') return;
    if (document.getElementById('lbHost')) return;

    const css = document.createElement('style');
    css.textContent = `
    /* 尺寸与出血统一走 vw 夹取：任何窗口尺寸下，相机与右缘的相对关系一致 */
    :root{ --camW:clamp(126px,12.5vw,206px); --camR:clamp(-30px,-2vw,-12px); }
    /* 右缘居中悬立的虚焦前景：比景片大一圈、失焦、向右缘微出血，
       读作「台口外侧架了一台机器」；悬停相当于拉焦，由虚变实。
       控制台面板永远贴在相机左侧一条固定缝上，任何尺寸都不遮相机。 */
    #lbCam{ position:fixed; top:50%; right:var(--camR); z-index:35; border:0; padding:0; background:transparent;
      width:var(--camW); cursor:pointer; user-select:none;
      transform:translateY(-53%); opacity:.88;
      filter:blur(2px) brightness(1.06) drop-shadow(0 8px 16px #08030266);
      transition:opacity .25s, transform .25s, filter .25s; }
    #lbCam img{ width:100%; display:block; pointer-events:none; }
    #lbCam:hover{ opacity:1; transform:translateY(-53%) translateX(-7px);
      filter:blur(.5px) brightness(1.06) drop-shadow(0 8px 16px #08030266); }
    /* 窄屏（手机竖屏）舞台人物顶到两边，居中会压住角色 —— 退回台口右上角 */
    @media (max-width:640px){
      #lbCam{ top:56px; transform:none; }
      #lbCam:hover{ transform:translateX(-5px); }
    }
    #lbCam .rec{ position:absolute; left:64%; top:10%; width:9px; height:9px; border-radius:99px;
      background:#c0342c; box-shadow:0 0 8px #c0342c; opacity:0; }
#lbCam.on .rec{ opacity:1; animation:lbrec 1.6s infinite; }
@keyframes lbrec{ 50%{ opacity:.25 } }
#lbHost{ display:none; position:fixed; right:calc(var(--camW) + var(--camR) + 14px); top:min(46vh,430px); z-index:900; width:308px; max-width:calc(100vw - var(--camW) - var(--camR) - 26px);
  font-family:var(--fs,'Noto Serif SC',serif); font-size:12.5px; color:var(--parch,#e3d5b4);
  background:linear-gradient(180deg,#241a12,#1b120c); border:1px solid var(--line2,#3a2a1c);
  border-radius:10px; box-shadow:0 8px 26px #000a; overflow:hidden; user-select:none; }
#lbHost.lb-on{ display:block; }
@media (max-width:900px), (max-height:540px){
  #lbCam,#lbCam:hover{ right:env(safe-area-inset-right); top:env(safe-area-inset-top);
    width:46px; height:43px; display:grid; place-items:center; transform:none; filter:none;
    color:var(--gold-hi); background:#39291c; border-radius:0 0 5px 5px; font:inherit; }
  #lbCam img{ display:none; }
  #lbCam::before{ content:'直播'; }
  #lbHost{ right:8px; top:calc(48px + env(safe-area-inset-top)); max-width:calc(100vw - 16px); }
}
#lbHost.lb-min .lb-bd{ display:none; }
#lbHost .lb-hd{ display:flex; align-items:center; gap:8px; padding:8px 10px; cursor:pointer;
  background:#00000040; border-bottom:1px solid var(--line,#150c06); }
#lbHost .lb-hd b{ color:var(--gold-hi,#f6d47a); letter-spacing:.24em; font-size:12px; }
#lbHost .lb-hd .dot{ width:7px; height:7px; border-radius:99px; background:#a82b24; box-shadow:0 0 6px #a82b24; }
#lbHost .lb-hd .dot.on{ background:#4a8f4e; box-shadow:0 0 6px #4a8f4e; }
#lbHost .lb-hd .sp{ flex:1 } #lbHost .lb-hd .fold{ color:var(--parch-lo,#a89165); font-style:normal; }
#lbHost .lb-bd{ padding:9px 10px 11px; max-height:min(46vh,400px); overflow:auto; }
#lbHost .lb-row{ display:flex; gap:6px; align-items:center; margin-bottom:8px; }
#lbHost input{ flex:1; min-width:0; padding:5px 7px; background:#0f0a06; color:var(--parch,#e3d5b4);
  border:1px solid var(--line2,#3a2a1c); border-radius:6px; font-family:inherit; font-size:12.5px; }
#lbHost button{ padding:4px 9px; border-radius:6px; cursor:pointer; font-family:inherit; font-size:12px;
  background:linear-gradient(180deg,#4a3212,#2e1f0a); color:var(--gold-hi,#f6d47a);
  border:1px solid var(--gold-2,#9c7014); }
#lbHost button.ghost{ background:#00000030; color:var(--parch2,#cfbe95); border-color:var(--line2,#3a2a1c); }
#lbHost .lb-stat{ display:flex; gap:10px; font-size:11.5px; color:var(--parch-lo,#a89165); margin-bottom:9px; }
#lbHost .lb-stat b{ color:var(--gold,#e0aa34); font-weight:600; }
#lbHost .lb-sec{ font-size:10px; letter-spacing:.2em; color:var(--parch-lo,#a89165);
  margin:9px 0 5px; padding-top:7px; border-top:1px solid var(--line,#150c06); }
#lbHost .lb-sec b{ color:var(--gold,#e0aa34); font-weight:600; letter-spacing:0; }
#lbHost .lb-t{ display:flex; align-items:center; gap:6px; padding:2px 0; }
#lbHost .lb-t .nm{ flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#lbHost .lb-t .n{ color:var(--gold,#e0aa34); font-variant-numeric:tabular-nums; }
#lbHost .lb-t .n.mk{ color:#c98b3a; }
#lbHost .lb-q{ border:1px solid var(--line2,#3a2a1c); border-radius:7px; padding:6px 7px; margin-bottom:6px;
  background:#00000030; }
#lbHost .lb-q .who{ font-size:10.5px; color:var(--parch-lo,#a89165); }
#lbHost .lb-q .tx{ font-size:12.5px; color:var(--parch-hi,#f1e6c6); line-height:1.6;
  max-height:60px; overflow:auto; margin:2px 0 5px; word-break:break-word; }
#lbHost .lb-q .btns{ display:flex; gap:6px; }
#lbHost .lb-empty{ font-size:11.5px; color:var(--parch-lo,#a89165); }
#lbHost .lb-tip{ font-size:10.5px; color:var(--parch-lo,#a89165); line-height:1.6; }
#lbHost .lb-qr{ display:flex; gap:9px; align-items:flex-start; }
#lbHost .lb-qr img{ width:118px; height:118px; border-radius:6px; background:#f5efe3;
  cursor:zoom-in; flex:none; }
#lbHost .lb-url{ font-size:10.5px; color:var(--parch-lo,#a89165); word-break:break-all; line-height:1.6; }
#lbHost .lb-url b{ color:var(--gold,#e0aa34); }
#lbQrBig{ position:fixed; inset:0; z-index:9999; background:#0b0908f2;
  display:none; align-items:center; justify-content:center; cursor:pointer; }
#lbQrBig.on{ display:flex; }
#lbQrBig .in{ text-align:center; }
#lbQrBig img{ width:min(78vw,520px); height:auto; border-radius:12px; background:#f5efe3; padding:10px; }
#lbQrBig .u{ color:#f1e6c6; font-size:15px; margin-top:16px; word-break:break-all; padding:0 20px; }
#lbQrBig .tip{ color:#a89165; font-size:12.5px; margin-top:10px; }`;
    document.head.appendChild(css);

    const wrap = document.createElement('div');
    wrap.id = 'lbHost';
    wrap.innerHTML =
      `<div class="lb-hd"><span class="dot"></span><b>直 播</b><span class="sp"></span>` +
      `<span class="n"></span><i class="fold">▾</i></div>` +
      `<div class="lb-bd">` +
        `<div class="lb-row"><input id="lbRoom" placeholder="房间号"><button id="lbGo">开播</button>` +
        `<button id="lbCopy" class="ghost" title="复制观众端链接">复制链接</button></div>` +
        `<div class="lb-sec">观众入场</div>` +
        `<div class="lb-qr" id="lbQrBox" style="display:none">` +
          `<img id="lbQr" alt="观众二维码" title="点一下放大投屏">` +
          `<div class="lb-url" id="lbUrl"></div>` +
        `</div>` +
        `<div class="lb-stat"><span>在线 <b id="lbSize">0</b> 人</span><span id="lbMode">未连接</span></div>` +
        `<div class="lb-tip" id="lbTip" style="min-height:15px"></div>` +
        `<div class="lb-sec">本轮票数</div><div id="lbTally"></div>` +
        `<div class="lb-sec">观众投稿 <b id="lbQn">0</b></div><div id="lbQueue"></div>` +
        `<div class="lb-sec">说明</div>` +
        `<div class="lb-tip">观众在自己设备上打开「复制链接」那个网址即可观看；` +
        `同一轮的同一位角色，赞与妙各能点一次（再点取消）。</div>` +
      `</div>`;
    document.body.appendChild(wrap);

    /* 入口不再是那根常驻的标题条，是一台悬在右缘的摄影机 ——
       素材来自《外景任务》那套网点半透明的角落相机，本身带透明通道。
       它按「右方虚焦前景」的戏份摆位：宽屏在右缘居中偏上、整体失焦、
       向右缘微出血，像架在台口外侧离镜头很近的机器；窄屏人物顶到边，
       自动退回右上角。点它唤出直播菜单。 */
    const cam = document.createElement('button');
    cam.type = 'button';
    cam.setAttribute('aria-label', '直播');
    cam.id = 'lbCam';
    cam.title = '直播';
    cam.innerHTML = `<img src="./assets/cam-corner.png" alt="直播"><i class="rec"></i>`;
    cam.addEventListener('click', () => wrap.classList.toggle('lb-on'));
    document.body.appendChild(cam);

    const $ = s => wrap.querySelector(s);
    $('#lbRoom').value = new URLSearchParams(location.search).get('room') || 'live';
    wrap.querySelector('.lb-hd').addEventListener('click', () => wrap.classList.toggle('lb-min'));

    $('#lbGo').addEventListener('click', () => {
      if (LB.on) { try { LB.net.close(); } catch (e) { } LB.on = false; paintHead(); return; }
      const room = ($('#lbRoom').value || 'live').trim();
      history.replaceState(null, '', location.pathname + '?room=' + encodeURIComponent(room));
      LB.start(room);
      LB.onState = (s) => paintHead();
      paintHead();
      paintQR();
    });

    /* 观众地址只能问服务端要：讲师多半是从 127.0.0.1 打开操作台的，
       拿 location.origin 拼出来的链接观众在自己手机上根本打不开。 */
    async function watchUrl() {
      const room = ($('#lbRoom').value || 'live').trim();
      try {
        const r = await fetch('/api/watchurl?room=' + encodeURIComponent(room));
        const j = await r.json();
        return j.url || null;
      } catch (e) { return null; }
    }

    function tip(msg) {
      const el = $('#lbTip');
      if (!el) return;
      el.textContent = msg;
      clearTimeout(el._t);
      el._t = setTimeout(() => { el.textContent = ''; }, 4000);
    }

    /* 二维码同样由服务端出图：里面那个地址取决于本机局域网 IP */
    function paintQR() {
      const box = $('#lbQrBox'), room = ($('#lbRoom').value || 'live').trim();
      if (!LB.on) { if (box) box.style.display = 'none'; return; }
      box.style.display = '';
      $('#lbQr').src = '/api/qrcode?room=' + encodeURIComponent(room);
      watchUrl().then(u => {
        $('#lbUrl').innerHTML = u ? `<b>${esc(u)}</b><br>扫左边的码，或把这个地址发到群里。`
                                  : '没找到局域网地址 —— 这台机器现在多半没接教室 WiFi，观众连不进来。';
      });
    }

    /* 投屏用：点一下铺满整屏，底下几十个人同时扫 */
    function showBigQR() {
      let ov = document.getElementById('lbQrBig');
      if (!ov) {
        ov = document.createElement('div');
        ov.id = 'lbQrBig';
        ov.innerHTML = `<div class="in"><img><div class="u"></div>` +
                       `<div class="tip">扫一扫入场 · 点任意处关闭</div></div>`;
        ov.addEventListener('click', () => ov.classList.remove('on'));
        document.body.appendChild(ov);
      }
      const room = ($('#lbRoom').value || 'live').trim();
      ov.querySelector('img').src = '/api/qrcode?room=' + encodeURIComponent(room);
      watchUrl().then(u => { ov.querySelector('.u').textContent = u || ''; });
      ov.classList.add('on');
    }
    $('#lbQr').addEventListener('click', showBigQR);

    $('#lbCopy').addEventListener('click', async () => {
      const url = await watchUrl();
      if (!url) { tip('拿不到观众地址：先确认这台机器连上了教室网络'); return; }
      navigator.clipboard && navigator.clipboard.writeText(url).catch(() => { });
      tip('已复制：' + url);
    });

    function paintHead() {
      wrap.querySelector('.dot').classList.toggle('on', !!LB.on);
      wrap.querySelector('.lb-hd .n').textContent = LB.on ? '已开播' : '未开播';
      $('#lbGo').textContent = LB.on ? '停播' : '开播';
      $('#lbMode').textContent = LB.lastMode || (LB.on ? '连接中' : '未连接');
      $('#lbSize').textContent = LB.sizeN || 0;
      /* 相机上的 REC 红点跟着开播态呼吸 —— 不用开面板也能一眼看出在播 */
      const c = document.getElementById('lbCam');
      if (c) c.classList.toggle('on', !!LB.on);
    }

    LB.onState = (s, x) => {
      paintHead();
      if (s === 'live') LB.lastMode = x.level === 'ws' ? 'WebSocket' : (x.level || '已连接');
      else LB.lastMode = s === 'retry' ? '重连中' : '降级中';
      paintHead();
    };

    LB.onTally = () => paintTally();
    LB.onQueue = () => paintQueue();

    LB.paintUI = () => { paintHead(); paintTally(); paintQueue(); };

    function paintTally() {
      const box = $('#lbTally');
      const round = LB.round;
      const rows = [];
      for (const [id, name] of LB.roundActors) {
        const v = LB.count(LB.keyOf(round, id));
        const mk = LB.marks.get(LB.keyOf(round, id)) || 0;
        rows.push(`<div class="lb-t"><span class="nm">${esc(name)}</span>` +
                  `<span class="n">👍${v.up}</span><span class="n">👏${v.bravo}</span>` +
                  (mk ? `<span class="n mk" title="观众用马克笔标了 ${mk} 处">🖍${mk}</span>` : '') +
                  `</div>`);
      }
      box.innerHTML = rows.length ? rows.join('')
        : `<div class="lb-empty">这一轮还没有人开口</div>`;
    }

    function paintQueue() {
      const box = $('#lbQueue');
      const n = LB.queue.length;
      $('#lbQn').textContent = n;
      if (!n) { box.innerHTML = `<div class="lb-empty">暂无投稿</div>`; return; }
      box.innerHTML = LB.queue.slice(-8).reverse().map(q =>
        `<div class="lb-q" data-id="${q.id}">` +
          `<div class="who">${esc(q.from || '观众')} · ${q.kind === 'prompt' ? '人设 prompt' : '提问'}` +
          (q.to ? ' · @' + esc(q.to) : '') + `</div>` +
          `<div class="tx">${esc(q.text)}</div>` +
          `<div class="btns"><button data-a="y">采用</button><button data-a="n" class="ghost">丢弃</button></div>` +
        `</div>`).join('');
      box.querySelectorAll('.lb-q').forEach(el => {
        const id = el.dataset.id;
        el.querySelector('[data-a=y]').addEventListener('click', () => useQ(id, true));
        el.querySelector('[data-a=n]').addEventListener('click', () => useQ(id, false));
      });
    }

    function useQ(id, yes) {
      const q = LB.queue.find(x => x.id === id);
      if (q) {
        if (yes && LB.hook[q.kind === 'prompt' ? 'setPrompt' : 'ask']) {
          try { LB.hook[q.kind === 'prompt' ? 'setPrompt' : 'ask'](q.text, q); } catch (e) { console.error(e); }
        }
        LB[yes ? 'accept' : 'reject'](id);
        LB.queue = LB.queue.filter(x => x.id !== id);
      }
      paintQueue();
    }

    const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    paintHead(); paintTally(); paintQueue();
    /* 票数区定时刷：服务器推的是「变化的那个键」，这里只做汇总重绘 */
    setInterval(paintTally, 700);
  },
};
