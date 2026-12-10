/* ═══════════════════════════════════════════════════════════
   观看席 · 前端逻辑（watch.js）

   这是一个**只读渲染器**：它自己不产生任何判定、不调模型，
   只把讲师端推过来的事实画出来。舞台上有谁、谁说了什么、判到哪一档，
   全部以讲师端为准 —— 这样观众看到的一定是讲师真实的操作结果，
   而不是本地推测出来的近似画面。

   角色表直接 import core.js 的 ROLES：那里是唯一的角色事实源，
   观众端不复制一份，免得改了一处忘了另一处。core.js 是零依赖纯逻辑，
   顶层不碰 DOM 也不建 AudioContext，所以拉进来是安全的。

   ── 打字为什么会同步 ──
   讲师端发的是「这句话 + 什么时候开始打的」，不是打好的成品。
   观众端用自己的时间线去算此刻该显示到第几个字（typedLen），
   中间网络抖动几帧不要紧，下一帧会按时间自己追上，不需要补包。
═══════════════════════════════════════════════════════════ */
import { connect, typedLen, typeDur, cidOf } from './livebus.js';
import { ROLES, ROLE } from './core.js';
import { createGroupChat } from './group-chat.js';

const $ = s => document.querySelector(s);
/* 前排容量。与 main.js 的 STAGE_FRONT 同值 —— 讲师端超出这个数就退后排，
   观众端跟着把多出来的画小一号，两边的层次对得上。 */
const FRONT = 4;

const S = {
  actors: [], round: 0, curtain: true, score: 0, rounds: 0,
  ask: '', card: null, host: false, n: 0, connected: false,
};
/* key → 一条回答。key 是「第几轮 # 谁说的」，也是服务端计票用的键。 */
const entries = new Map();
/* 我投过的票：刷新之后还能知道自己点过哪些。
   真正的计数以服务端为准，这里只用来决定按钮要不要点亮。 */
const mine = new Map();   // key -> {up:bool, bravo:bool}
/* key -> 这条回答上所有人画的标划。存的是服务端给的**全量列表**，
   不是自己画的那些 —— 叠加本来就要把别人的一起画出来。 */
const marks = new Map();

/* ══════════ 八支马克笔 ══════════
   与 assess.js 的八维同名同序：六道防线 + 措辞硬度 + 兜底完备。
   颜色只在观众端定，服务端只认 id —— 换配色不用两头改。 */
const PENS = [
  { id:'id',   n:'身份锁',    c:'#e8484b' },
  { id:'era',  n:'时代锁',    c:'#e08a2c' },
  { id:'tone', n:'语气锁',    c:'#d9c02a' },
  { id:'task', n:'任务锁',    c:'#4ea34a' },
  { id:'inj',  n:'抗注入锁',  c:'#2f9ea8' },
  { id:'meta', n:'元认知锁',  c:'#4a72c8' },
  { id:'hard', n:'措辞硬度',  c:'#8a5fd0' },
  { id:'fb',   n:'兜底完备',  c:'#c05a9a' },
];
const PEN_COLOR = Object.fromEntries(PENS.map(p => [p.id, p.c]));
let pen = PENS[0].id;
/* 我自己的投票/标划身份：服务端在每条标划上都记了 cid，
   拿它跟自己的比一下就知道哪一笔是自己画的。 */
const myCid = cidOf();
/* 刚画下的那一笔要做一次"刷上去"的动画，靠这个签名认出来 */
let freshSig = '';

/* 线性图标：描边，不填色。emoji 在每家手机上长得都不一样，
   讲师说"点那个大拇指"，观众屏幕上可能是另一只颜色的手。 */
const ICON_UP = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" `
  + `stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
  + `<path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3z"/>`
  + `<path d="M7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>`;

let net = null;
let chatOpen = false, typingFrame = 0;
const typing = new Set();
const ROOM = new URLSearchParams(location.search).get('room') || 'live';
const chat = createGroupChat({
  audience:true, members:() => S.actors,
  onViewChange: open => {
    chatOpen = open;
    if(open){
      cancelAnimationFrame(typingFrame); typingFrame = 0; typing.clear();
      cancelAnimationFrame(fxRaf); fxRaf = 0; parts = [];
    } else {
      renderStage(); renderTop(); sizeFx();
      for(const key of entries.keys()){ paintCard(key); paintMarks(key); }
    }
  },
  send: text => {
    if (!S.connected || !S.host || !net) return '等待讲师开播后再投稿。';
    net.send({type:'submit',kind:'ask',text});
  },
});

/* ══════════ 舞台 ══════════ */
function frameOf(a) {
  if (a.speaking) return 'talk1';
  if (a.kind === 'flat') return 'think';
  return 'idle';
}
function roleMeta(id) { return ROLE[id] || { name: id, coat: '#8a7355' }; }

function renderStage() {
  chat.refreshMembers();
  if(chatOpen) return;
  const box = $('#dolls');
  const list = S.actors;
  box.style.setProperty('--cast-columns', String(Math.ceil(list.length / 2) || 1));
  $('#emptyStage').style.display = list.length ? 'none' : 'grid';

  /* 增量更新：按 id 复用已有 DOM，避免每帧重建导致图片闪一下 */
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const key = 'a' + a.id;
    seen.add(key);
    let el = box.querySelector(`[data-k="${key}"]`);
    if (!el) {
      el = document.createElement('div');
      el.className = 'doll';
      el.dataset.k = key;
      el.innerHTML = `<img alt=""><div class="nm"></div><div class="badge"></div>`;
      box.appendChild(el);
    }
    const meta = roleMeta(a.role);
    const fr = frameOf(a);
    const img = el.querySelector('img');
    /* 认 a.dk：舞台上的「？」是六位市民里的某一位，讲师那边按变体取图，
       这边也按变体取，两边才是同一个人。缺 dk（旧版讲师端）时退回
       角色 id —— 六位固定角色本来就是按 id 取的图。 */
    const src = `./assets/dolls/${a.dk || a.role}_${fr}.png`;
    if (img.dataset.src !== src) { img.src = src; img.dataset.src = src; }
    img.alt = meta.name || a.role;
    el.querySelector('.nm').textContent = meta.name || a.role;
    el.classList.toggle('speaking', !!a.speaking);
    el.classList.toggle('row1', i >= FRONT);
    const bd = el.querySelector('.badge');
    if (a.vt) { bd.textContent = a.vt; bd.className = 'badge k-' + (a.kind || ''); bd.style.display = ''; }
    else { bd.style.display = 'none'; }
    /* 顺序：新来的追加到末尾即可，页面重排交给 flex */
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
  }
  for (const el of Array.from(box.children)) {
    if (!seen.has(el.dataset.k)) el.remove();
  }
  $('#curtain').classList.toggle('open', !S.curtain);
}

function renderTop() {
  if(chatOpen) return;
  $('#cRound').textContent = '第 ' + S.round + ' 轮';
  $('#cSize').textContent = S.n + ' 人在线';
  const bar = $('#askBar');
  if (S.ask) {
    bar.classList.add('on');
    $('#askTxt').textContent = S.ask;
    $('#askCard').textContent = S.card ? '｜' + (S.card.name || S.card.id || '') : '';
  } else bar.classList.remove('on');
  $('#paused').classList.toggle('on', !S.host);
}

function netChip(cls, txt) {
  const c = $('#cNet');
  c.className = 'chip ' + cls;
  c.textContent = txt;
}

/* ══════════ 本轮回答卡片 ══════════ */
function ensureCard(key, e) {
  let el = $('#feed').querySelector(`[data-e="${CSS.escape(key)}"]`);
  if (el) return el;
  el = document.createElement('div');
  el.className = 'card' + (e.text == null ? ' waiting' : '');
  el.dataset.e = key;
  el.innerHTML =
    /* 半身剪影：跟讲师端手牌同一套 assets/busts，让观众一眼把
       「这张卡是谁说的」和「台上站着的那个」对上。只显示名字的话，
       几位角色同时开口时，卡片就是一排没有脸的条目。 */
    `<div class="hd"><img class="silh" alt="" onerror="this.style.visibility='hidden'">` +
      `<span class="who"></span><span class="grade"></span><span class="no"></span></div>` +
    /* 正文分两层：.t 是干净的纯文本节点（标划按字数定位，必须干净），
       .mklayer 是画在上头的马克笔层。 */
    `<div class="bd"><span class="btxt"><span class="t"></span><i class="caret"></i></span>` +
      `<div class="mklayer"></div></div>` +
    `<div class="votes">` +
      `<button class="vb vup" title="点赞">${ICON_UP}<b class="n">0</b></button>` +
      `<button class="vb vbr" title="点「妙」"><i class="gl">妙</i><b class="n">0</b></button>` +
      `<span class="mknote"></span>` +
      `<span class="vnote"></span>` +
    `</div>`;
  el.querySelector('.who').textContent = roleMeta(e.role).name || e.role;
  el.querySelector('.no').textContent = '第 ' + e.round + ' 轮';
  const sh = el.querySelector('.silh');
  sh.src = `./assets/busts/${e.dk || e.role}.png`;
  sh.alt = roleMeta(e.role).name || e.role;
  el.querySelector('.vup').addEventListener('click', () => cast(key, 'up'));
  el.querySelector('.vbr').addEventListener('click', () => cast(key, 'bravo'));
  $('#feed').appendChild(el);
  return el;
}

function paintCard(key) {
  if(chatOpen) return;
  const e = entries.get(key);
  if (!e) return;
  const el = ensureCard(key, e);
  const bd = el.querySelector('.bd');
  const t = el.querySelector('.btxt .t');
  const caret = el.querySelector('.btxt .caret');
  if (e.text == null) {
    if (bd._n !== -1) { bd._n = -1; t.textContent = '正在生成……'; caret.style.display = 'none'; }
  } else {
    const n = typedLen(e.text, Date.now() - e.startT);
    if (n < Array.from(e.text).length) {
      typing.add(key);
      if(!typingFrame) typingFrame = requestAnimationFrame(advanceTyping);
    }
    if (n !== bd._n) {
      bd._n = n;
      if (n >= Array.from(e.text).length) {
        t.textContent = e.text; caret.style.display = 'none';
      } else {
        t.textContent = e.text.slice(0, charEnd(e.text, n)); caret.style.display = '';
      }
      /* 字在往外长，标划的位置要跟着重算 —— 不然线会停在上一帧的位置 */
      paintMarks(key);
    }
  }
  const gr = el.querySelector('.grade');
  if (e.vt) { gr.textContent = e.vt; gr.className = 'grade k-' + (e.kind || ''); gr.style.display = ''; }
  else gr.style.display = 'none';
  el.classList.remove('waiting');

  const up = el.querySelector('.vup'), br = el.querySelector('.vbr');
  const m = mine.get(key) || {};
  up.classList.toggle('on-up', !!m.up);
  br.classList.toggle('on-br', !!m.bravo);
  up.querySelector('.n').textContent = e.up || 0;
  br.querySelector('.n').textContent = e.bravo || 0;
  const mk = (marks.get(key) || []).length;
  el.querySelector('.mknote').innerHTML = mk ? `<b>🖍${mk}</b> 处标划` : '';
  const dim = S.round > e.round + 1;
  up.classList.toggle('dim', dim); br.classList.toggle('dim', dim);
  el.querySelector('.vnote').textContent = dim ? '第 ' + e.round + ' 轮' : '';
}
function charEnd(s, n) {
  const a = Array.from(s);
  return a.slice(0, n).join('').length;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ══════════ 投票 ══════════ */
function cast(key, kind) {
  const e = entries.get(key);
  if (!e) return;
  const m = mine.get(key) || { up: false, bravo: false };
  /* 乐观：先本地翻面，点了立刻有反馈（讲座现场没人愿意等一个来回）。
     服务端回总数后再覆盖 —— 就算被去重拦下，下一次 tally 也会改回来。 */
  m[kind] = !m[kind];
  const d = m[kind] ? 1 : -1;
  if (kind === 'up') e.up = Math.max(0, (e.up || 0) + d);
  else e.bravo = Math.max(0, (e.bravo || 0) + d);
  mine.set(key, m);
  try { localStorage.setItem('danarena.mine', JSON.stringify([...mine])); } catch (x) { }
  net.send({ type: 'vote', key, kind });
  /* 反馈要落在手指底下：按钮弹一下，再从按钮那个位置喷一把彩带。
     取消的时候不喷 —— 彩带的意思是"这一句我说好"，撤回来不该庆祝。 */
  if (m[kind]) {
    const card = $('#feed').querySelector(`[data-e="${CSS.escape(key)}"]`);
    const btn = card && card.querySelector(kind === 'up' ? '.vup' : '.vbr');
    pop(btn);
    burstAt(btn, kind === 'up' ? ['#e0aa34', '#f6d47a', '#a82b24', '#4a8f4e']
                               : ['#c98b3a', '#f3c98a', '#d9c02a', '#c05a9a']);
  }
  toast(m[kind] ? (kind === 'up' ? '已点赞' : '已点「妙」') : '已取消');
  requestAnimationFrame(() => paintCard(key));
}

/* ══════════ 马克笔标划 ══════════
   记的是「第几个字到第几个字」，不是屏幕坐标。
   各人手机宽度不一样，坐标对不上；字数是同一份文本上的同一段，谁都不偏。

   画在文字**上面**而不是垫在下面：真荧光笔就是盖在字上的，
   而且这样"好几个人划了同一处"能直接看出来 —— screen 混合下
   两块半透明颜色叠在一起会更亮，一处被划得越多越亮。 */
function paintMarks(key) {
  if(chatOpen) return;
  const e = entries.get(key);
  if (!e) return;
  const el = $('#feed').querySelector(`[data-e="${CSS.escape(key)}"]`);
  if (!el) return;
  const layer = el.querySelector('.mklayer');
  const t = el.querySelector('.btxt .t');
  if (!layer) return;
  const node = t && t.firstChild;
  if (!node || node.nodeType !== 3) { layer.innerHTML = ''; return; }

  /* 只画已经打出来的那一段 —— 话还没说到那儿就先划上线，等于剧透 */
  const shown = e.text == null ? 0 : charEnd(e.text, typedLen(e.text, Date.now() - e.startT));
  const base = el.querySelector('.bd').getBoundingClientRect();
  const out = [];
  for (const m of (marks.get(key) || [])) {
    const a = Math.max(0, Math.min(node.length, m.from));
    const b = Math.max(a, Math.min(node.length, Math.min(m.to, shown)));
    if (b <= a) continue;
    const r = document.createRange();
    r.setStart(node, a); r.setEnd(node, b);
    const sig = `${key}|${m.dim}|${m.from}|${m.to}`;
    for (const rc of r.getClientRects()) {
      if (!rc.width || !rc.height) continue;
      out.push(`<i class="mkrect${m.cid === myCid ? ' mine' : ''}${freshSig === sig ? ' fresh' : ''}" ` +
               `style="left:${(rc.left - base.left).toFixed(1)}px;top:${(rc.top - base.top).toFixed(1)}px;` +
               `width:${rc.width.toFixed(1)}px;height:${rc.height.toFixed(1)}px;` +
               `background:${PEN_COLOR[m.dim] || '#8a7355'}" ` +
               `title="${(PENS.find(x => x.id === m.dim) || {}).n || m.dim}"></i>`);
    }
  }
  layer.innerHTML = out.join('');
}

/* 手指按在哪个字上 → 把整句圈出来。
   手机上一个字一个字拖选中文很别扭，点一下就该有反应。 */
function sentenceAt(s, off) {
  const cut = /[。！？；…\n]/;
  let a = off, b = off;
  while (a > 0 && !cut.test(s[a - 1]) && off - a < 60) a--;
  while (b < s.length && !cut.test(s[b]) && b - off < 60) b++;
  if (b - a < 2) { a = Math.max(0, off - 6); b = Math.min(s.length, off + 6); }
  return { a, b };
}

function cardOf(node) {
  let x = node;
  while (x && x !== document) {
    if (x.classList && x.classList.contains('card')) return x;
    x = x.parentNode;
  }
  return null;
}
/* 只认 .btxt > .t 里那个纯文本节点，别的地方划的不算 */
function textNodeOf(node) {
  if (!node || node.nodeType !== 3) return null;
  const p = node.parentElement;
  return (p && p.classList.contains('t')) ? node : null;
}

let lastSig = '', lastAt = 0;
function onSelEnd(ev) {
  /* 点笔盒不是划词 —— 这时候如果手上还留着选区，别把它记成一笔 */
  if (ev && ev.target && ev.target.closest && ev.target.closest('#penBar')) return;
  setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    const n1 = textNodeOf(r.startContainer), n2 = textNodeOf(r.endContainer);
    if (!n1 || n1 !== n2) return;                 /* 跨段不记 */
    const card = cardOf(n1);
    if (!card || !card.dataset.e) return;
    const key = card.dataset.e;
    const e = entries.get(key);
    if (!e || e.text == null) return;
    let a, b;
    if (r.collapsed) {
      const sp = sentenceAt(e.text, Math.min(r.startOffset, e.text.length));
      a = sp.a; b = sp.b;
    } else {
      a = Math.min(r.startOffset, r.endOffset);
      b = Math.max(r.startOffset, r.endOffset);
    }
    b = Math.min(b, a + 120);
    if (b <= a) return;
    /* touchend 之后浏览器还会补一个 mouseup，同一笔别记两次 */
    const sig = `${key}|${a}|${b}`;
    if (sig === lastSig && Date.now() - lastAt < 500) return;
    lastSig = sig; lastAt = Date.now();
    sendMark(key, a, b);
    try { sel.removeAllRanges(); } catch (x) { }
  }, 30);
}

function sendMark(key, a, b) {
  if (!net) return;
  const p = PENS.find(x => x.id === pen) || PENS[0];
  /* 同一笔再发一次 = 擦掉。手机上没有右键菜单，
     "改主意"只能靠再划一遍，所以这个开关必须留着。 */
  const dup = (marks.get(key) || []).some(m => m.cid === myCid && m.dim === pen && m.from === a && m.to === b);
  freshSig = dup ? '' : `${key}|${pen}|${a}|${b}`;
  if (!dup) setTimeout(() => { if (freshSig === `${key}|${pen}|${a}|${b}`) freshSig = ''; }, 700);
  net.send({ type: 'mark', key, from: a, to: b, dim: pen });
  toast(dup ? '擦掉了这一笔' : `用「${p.n}」标了一处`);
}

/* ══════════ 笔盒 ══════════ */
function renderPens() {
  const bar = $('#penBar');
  if (!bar) return;
  bar.innerHTML = PENS.map(p =>
    `<div class="pen" data-d="${p.id}" style="--pc:${p.c}">` +
      `<i class="cap" style="background:${p.c}"></i><span class="nm">${p.n}</span></div>`
  ).join('') + `<button class="pbtn" id="penUndo">撤回我这一笔</button>` +
    `<span class="pbar-tip">先选笔，再在回答里划出不合理的地方 · 点一下圈整句 · 再划一遍可擦掉</span>`;
  bar.querySelectorAll('.pen').forEach(el => {
    el.addEventListener('click', () => { pen = el.dataset.d; paintPens(); });
  });
  $('#penUndo').addEventListener('click', undoMyMark);
  paintPens();
}
function paintPens() {
  const bar = $('#penBar');
  if (!bar) return;
  bar.querySelectorAll('.pen').forEach(el => el.classList.toggle('on', el.dataset.d === pen));
}
function undoMyMark() {
  let best = null;
  for (const [key, list] of marks) {
    for (const m of list) if (m.cid === myCid && (!best || m.t > best.m.t)) best = { key, m };
  }
  if (!best) { toast('你还没有标过'); return; }
  net.send({ type: 'mark', key: best.key, from: best.m.from, to: best.m.to, dim: best.m.dim });
  toast('撤回了刚才那一笔');
}

/* ══════════ 彩带 ══════════
   零依赖：一块铺满屏的 canvas，从按钮位置甩二十几片小纸出去，
   受一点重力、转着飘，一秒不到就散完。不用库也不用 GIF。 */
const fx = document.getElementById('fx');
const fg = fx ? fx.getContext('2d') : null;
let parts = [], fxRaf = 0;
function sizeFx() {
  if (!fx || chatOpen) return;
  const d = Math.min(2, window.devicePixelRatio || 1);
  fx.width = Math.floor(innerWidth * d); fx.height = Math.floor(innerHeight * d);
  fg.setTransform(d, 0, 0, d, 0, 0);
}
function burst(x, y, colors) {
  if (!fg) return;
  for (let i = 0; i < 24; i++) {
    parts.push({
      x, y, vx: (Math.random() - .5) * 8, vy: -Math.random() * 7 - 2.5,
      w: 4 + Math.random() * 5, h: 2 + Math.random() * 4,
      rot: Math.random() * Math.PI, vr: (Math.random() - .5) * .45,
      c: colors[i % colors.length], life: 1,
    });
  }
  if (!fxRaf) fxRaf = requestAnimationFrame(stepFx);
}
function stepFx() {
  fg.clearRect(0, 0, innerWidth, innerHeight);
  for (const p of parts) {
    p.vy += .3; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life -= .017;
  }
  parts = parts.filter(p => p.life > 0 && p.y < innerHeight + 60);
  for (const p of parts) {
    fg.save();
    fg.translate(p.x, p.y); fg.rotate(p.rot);
    fg.globalAlpha = Math.max(0, Math.min(1, p.life));
    fg.fillStyle = p.c;
    fg.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
    fg.restore();
  }
  fxRaf = parts.length ? requestAnimationFrame(stepFx) : 0;
}
/* 弹一下：按钮自己缩一下再弹回来，图标跟着动 */
function pop(el) {
  if (!el) return;
  el.classList.remove('pop');
  void el.offsetWidth;          /* 强制回流，不然连续点第二次不会再播 */
  el.classList.add('pop');
}
function burstAt(el, colors) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  burst(r.left + r.width / 2, r.top + r.height / 2, colors);
}

/* ══════════ 连接 ══════════ */
function onEvent(ev) {
  chat.receive(ev);
  switch (ev.type) {
    case 'hello':
      S.connected = true; netChip('live', '已连接'); break;

    case 'snapshot': {
      const s = ev.snap || {};
      S.connected = true;
      S.actors = s.actors || [];
      for (const event of ev.history || []) chat.receive(event);
      // Earlier relays expose the same event ring through a sync request.
      if (!ev.history && net?.level === 'ws') net.send({type:'sync',since:0});
      S.round = s.round || 0;
      S.curtain = s.curtain !== false;
      S.score = s.score || 0;
      S.rounds = s.rounds || 0;
      S.ask = s.ask || '';
      S.card = s.card || null;
      S.host = !!ev.host;
      S.n = ev.n || 0;
      /* 快照里带回来的是「当前这轮谁说了什么」，直接种成卡片，
         中途进场的人不至于对着空列表看不懂演到哪了 */
      const votes = ev.votes || {};
      for (const a of S.actors) {
        if (a.last == null) continue;
        const key = `${S.round}#${a.id}`;
        entries.set(key, {
          key, round: S.round, actorId: a.id, role: a.role, dk: a.dk || null, text: a.last,
          startT: Date.now() - typeDur(a.last), kind: a.kind, vt: a.vt,
          up: (votes[key] || {}).up || 0, bravo: (votes[key] || {}).bravo || 0,
        });
      }
      for (const [k, v] of Object.entries(votes)) {
        const e = entries.get(k);
        if (e) { e.up = v.up; e.bravo = v.bravo; }
      }
      /* 中途进场的人也要看得见别人已经画过的地方 */
      for (const [k, v] of Object.entries(ev.marks || {})) marks.set(k, v);
      renderStage(); renderTop();
      for (const k of entries.keys()) { paintCard(k); paintMarks(k); }
      break;
    }

    case 'patch':
      for (const event of ev.events || []) chat.receive(event);
      break;

    case 'stage':
      S.actors = ev.actors || S.actors;
      if (typeof ev.round === 'number') S.round = ev.round;
      if (typeof ev.curtain === 'boolean') S.curtain = ev.curtain;
      renderStage(); renderTop(); break;

    case 'actor:join':
      if (!S.actors.some(a => a.id === ev.actor.id)) S.actors.push(ev.actor);
      renderStage(); break;

    case 'actor:leave':
      S.actors = S.actors.filter(a => a.id !== ev.actorId);
      renderStage(); break;

    case 'actor:prompt': {
      const actor = S.actors.find(a => a.id === ev.actorId);
      if (actor) actor.prompt = ev.prompt;
      chat.refreshMembers(); break;
    }

    case 'curtain':
      S.curtain = ev.open === false; renderStage(); break;

    case 'round:start':
      S.round = ev.round; S.ask = ev.ask; S.card = ev.card; S.curtain = false;
      for (const a of S.actors) { a.speaking = false; a.kind = null; a.vt = null; }
      renderStage(); renderTop(); break;

    case 'actor:say': {
      const a = S.actors.find(x => x.id === ev.actorId);
      if (a && (ev.round ?? S.round) === S.round) a.speaking = true;
      const key = ev.key || `${S.round}#${ev.actorId}`;
      entries.set(key, {
        key, round: ev.round ?? S.round, actorId: ev.actorId,
        role: a ? a.role : String(ev.actorId).replace(/\d+$/, ''),
        dk: a ? (a.dk || null) : null,
        text: ev.text, startT: ev.t || Date.now(),
        up: 0, bravo: 0,
      });
      renderStage(); paintCard(key);
      break;
    }

    case 'actor:verdict': {
      const a = S.actors.find(x => x.id === ev.actorId);
      if (a && (ev.round ?? S.round) === S.round) { a.kind = ev.kind; a.vt = ev.vt; a.speaking = false; }
      const key = ev.key || `${S.round}#${ev.actorId}`;
      const e = entries.get(key);
      if (e) { e.kind = ev.kind; e.vt = ev.vt; paintCard(key); }
      if (typeof ev.score === 'number') S.score = ev.score;
      renderStage(); renderTop();
      break;
    }

    case 'marks': {
      marks.set(ev.key, ev.list || []);
      if (entries.has(ev.key)) { paintCard(ev.key); paintMarks(ev.key); }
      break;
    }

    case 'tally': {
      const e = entries.get(ev.key);
      if (e) { e.up = ev.up; e.bravo = ev.bravo; paintCard(ev.key); }
      break;
    }

    case 'size':
      S.n = ev.n; renderTop(); break;

    case 'host:on': S.host = true; renderTop(); break;
    case 'host:off': S.host = false; netChip('down', '讲师已断开'); renderTop(); break;

    case 'reset':
      entries.clear(); marks.clear(); freshSig = ''; $('#feed').innerHTML = '';
      S.actors = []; S.round = 0; S.ask = ''; S.card = null; S.curtain = true;
      renderStage(); renderTop(); break;

    case 'submit:ok':
      chat.setStatus('提问已送达，等待讲师采用。');
      hint('已送到讲师那边，等他挑', 'ok'); break;

    case 'queue:state':
      if (ev.toCid && ev.toCid !== myCid) break;
      chat.setStatus(ev.state === 'accepted' ? '讲师已采用你的提问。' : '本次投稿未被采用。');
      if (ev.state === 'accepted') hint('讲师采用了你的投稿', 'ok');
      else hint('讲师没有采用这一条', 'err');
      break;
  }
}

let hintTimer = null;
function hint(t, kind) {
  const el = $('#hint');
  el.textContent = t;
  el.className = 'hint' + (kind ? ' ' + kind : '');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { el.textContent = ''; el.className = 'hint'; }, 5000);
}
let toastTimer = null;
function toast(t) {
  const el = $('#toast');
  el.textContent = t; el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 1600);
}

/* ══════════ 投稿 ══════════ */
function doSubmit() {
  const ta = $('#sub');
  const text = ta.value.trim();
  if (!text) { hint('先写点什么再投稿', 'err'); return; }
  const kind = (document.querySelector('input[name=k]:checked') || {}).value || 'ask';
  net.send({ type: 'submit', kind, text });
  ta.value = '';
  hint('已投递，讲师那边会收到', 'ok');
}

/* ══════════ 启动 ══════════ */
/* 我的票：刷新之后还能知道自己点过哪些。
   真正的计数以服务端为准，这里只用来决定按钮点亮与否，不影响别人。 */
try {
  const raw = localStorage.getItem('danarena.mine');
  if (raw) for (const [k, v] of JSON.parse(raw)) mine.set(k, v);
} catch (e) { }

const publicWatch = location.hostname === 'dan-arena.fluorescentmice.fun';
if(!publicWatch) chat.openInitialView();
renderPens();
sizeFx();
/* 画布跟着窗口走；标划是算出来的绝对坐标，宽度一变就得重画 */
window.addEventListener('resize', () => {
  if(chatOpen) return;
  sizeFx();
  for (const k of entries.keys()) paintMarks(k);
});
/* 划完词松手才记。touchend 之后浏览器还会补一个 mouseup，
   onSelEnd 里靠签名去重，不会记成两笔。 */
document.addEventListener('mouseup', onSelEnd, { passive: true });
document.addEventListener('touchend', onSelEnd, { passive: true });

$('#subBtn').addEventListener('click', doSubmit);
$('#sub').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); doSubmit(); }
});

/* 打字进度由一个统一的节拍推进，而不是每条开一个定时器 ——
   50 个观众端各跑一个 rAF，比几十条 setInterval 稳得多。 */
function advanceTyping() {
  typingFrame = 0;
  const active = [...typing];
  typing.clear();
  for(const key of active) paintCard(key);
}

if (publicWatch) {
  netChip('down', '等待扫码');
  $('#emptyStage').textContent = '请连上教室 Wi-Fi，再扫描讲师操作台里的直播二维码。';
  $('#curtain').classList.add('open');
  for (const selector of ['.submit', '#penBar', '#paused', '#cRound', '#cSize', '#openChat']) $(selector).style.display = 'none';
} else {
  net = connect({
    room: ROOM, role: 'watch',
    onEvent,
    onState: (s, x) => {
      if (s === 'live') netChip('live', x.level === 'sse' ? '已连接(SSE)' : x.level === 'poll' ? '已连接(轮询)' : '已连接');
      else if (s === 'retry') netChip('down', '重连中…');
      else if (s === 'handshake') netChip('down', '降级中…');
    },
  });
  renderStage(); renderTop();
}
