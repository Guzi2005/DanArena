import { ROLE } from './core.js';

const icons = { safe:'🛡️', deflect:'✨', crack:'⚠️', jump:'💥', flat:'🎭', inrole:'✅', talk:'💬' };

function node(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function avatar(actor) {
  const frame = node('span', 'gc-face');
  const key = actor.dk || actor.role;
  if (ROLE[key] || /^custom[1-6]$/.test(key)) {
    const img = new Image();
    img.alt = '';
    img.src = './assets/dolls/' + key + '_idle.png';
    frame.append(img);
  } else frame.textContent = (actor.name || '角').slice(0,1);
  return frame;
}

export function createGroupChat({ members, send, audience = false, prepareStage, onViewChange }) {
  const openButton = document.querySelector('#openChat');
  const dialog = node('dialog', 'gc-view');
  dialog.id = 'groupChat';
  dialog.setAttribute('aria-labelledby', 'gcTitle');
  dialog.innerHTML = `
    <header class="gc-header">
      <button class="gc-back" type="button" aria-label="切换到舞台">‹ 舞台</button>
      <h2 id="gcTitle">课堂群聊 <span class="gc-count"></span></h2>
      <button class="gc-members" type="button" aria-expanded="false" aria-controls="gcRoster">群成员</button>
    </header>
    <div id="gcRoster" class="gc-roster" hidden></div>
    <div class="gc-stream" role="log" aria-label="群消息" aria-live="polite">
      <p class="gc-empty"></p>
    </div>
    <form class="gc-compose">
      <label class="gc-sr" for="gcInput">提问内容</label>
      <textarea rows="1" id="gcInput"></textarea>
      <button type="submit" class="gc-send"></button>
    </form>
    <p class="gc-status" role="status"></p>`;
  const profile = node('dialog','gc-profile');
  profile.setAttribute('aria-labelledby','gcProfileName');
  profile.innerHTML = '<button type="button" class="gc-close" aria-label="关闭提示词">×</button><header><span class="gc-portrait"></span><div><h3 id="gcProfileName"></h3><small class="gc-label"></small></div></header><p class="gc-prompt"></p>';
  document.body.append(dialog, profile);
  const find = selector => dialog.querySelector(selector);
  const stream = find('.gc-stream'), empty = find('.gc-empty'), roster = find('.gc-roster');
  const input = find('textarea'), status = find('.gc-status');
  empty.textContent = audience ? '等讲师发问后，角色的回复会出现在这里。' : '向台上的角色问一句，开始群聊。';
  input.placeholder = audience ? '向讲师投稿一个问题…' : '问群里的角色…';
  find('.gc-send').textContent = audience ? '投稿' : '发送';
  if (audience) input.maxLength = 1200;
  const rounds = new Map();

  function showProfile(actor, historical) {
    profile.querySelector('.gc-portrait').replaceChildren(avatar(actor));
    profile.querySelector('h3').textContent = actor.name;
    profile.querySelector('small').textContent = historical ? '回复时的角色提示词' : '当前角色提示词';
    profile.querySelector('.gc-prompt').textContent = actor.prompt ?? '该场次未记录这个角色的提示词。';
    if (actor.prompt === '') profile.querySelector('.gc-prompt').textContent = '这个角色的提示词为空。';
    profile.showModal();
  }
  function portraitButton(actor, historical) {
    const button = node('button','gc-avatar');
    button.type = 'button';
    button.setAttribute('aria-label', '查看' + actor.name + '的提示词');
    button.append(avatar(actor));
    button.onclick = () => showProfile(actor, historical);
    return button;
  }
  function refreshMembers() {
    if (!dialog.open) return;
    const actors = members();
    find('.gc-count').textContent = '(' + actors.length + ')';
    if (roster.hidden) return;
    roster.replaceChildren();
    for (const actor of actors) {
      const item = portraitButton(actor, false);
      item.classList.add('gc-member');
      item.append(node('span','gc-member-name',actor.name));
      roster.append(item);
    }
    if (!actors.length) roster.append(node('p','gc-empty','舞台上还没有角色。'));
  }
  function roundFor(ev) {
    const id = ev.chatRound || String(ev.round);
    if (rounds.has(id)) return rounds.get(id);
    const group = node('section','gc-round');
    const time = new Date(ev.t || Date.now());
    group.append(node('time','gc-time',time.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})));
    stream.append(group);
    empty.hidden = true;
    const round = {group, replies:new Map()};
    rounds.set(id,round);
    if (rounds.size > 50) {
      const oldest = rounds.keys().next().value;
      rounds.get(oldest).group.remove();
      rounds.delete(oldest);
    }
    return round;
  }
  function receive(ev) {
    if (ev.type === 'clear' || ev.type === 'reset') {
      rounds.clear(); stream.replaceChildren(empty); empty.hidden = false; status.textContent = '';
      if (profile.open) profile.close();
      refreshMembers(); return;
    }
    if (!['round:start','actor:say','actor:verdict','chat:aside'].includes(ev.type)) return;
    const follow = !dialog.open || stream.scrollHeight - stream.scrollTop - stream.clientHeight < 75;
    const round = roundFor(ev);
    if (ev.type === 'round:start') {
      if (!round.question) {
        const row = node('div','gc-msg gc-mine');
        const col = node('div','gc-content');
        round.question = node('div','gc-bubble',ev.ask);
        col.append(node('span','gc-name','我'),round.question);
        row.append(node('span','gc-self','我'),col);
        round.group.insertBefore(row,round.group.children[1] || null);
      }
    } else {
      const key = ev.key ?? ev.actorId;
      let reply = round.replies.get(key);
      if (ev.type === 'actor:verdict') {
        if (reply) {
          const emoji = ev.vt === '未答' ? '💭' : icons[ev.kind] || '📝';
          reply.rating.textContent = [emoji,ev.vt,ev.comment].filter(Boolean).join(' ');
        }
      } else if (!reply) {
        const actor = ev.speaker || members().find(a => a.id === ev.actorId) || {name:'角色'};
        const row = node('div','gc-msg'), col = node('div','gc-content');
        const rating = node('small','gc-rating',ev.type === 'chat:aside' ? '💬 闲谈' : '⏳ 待评');
        col.append(node('span','gc-name',actor.name),node('div','gc-bubble',ev.text),rating);
        row.append(portraitButton(actor,true),col); round.group.append(row);
        round.replies.set(key,{rating});
      }
    }
    if (follow && dialog.open) stream.scrollTop = stream.scrollHeight;
  }
  profile.querySelector('.gc-close').onclick = () => profile.close();
  function rememberView(view) {
    const url = new URL(location.href);
    url.searchParams.set('view',view);
    history.replaceState(history.state,'',url);
  }
  function open() {
    if (dialog.open) return;
    dialog.showModal(); document.body.classList.add('gc-open'); refreshMembers();
    onViewChange?.(true);
    stream.scrollTop = stream.scrollHeight;
  }
  openButton.onclick = () => { open(); rememberView('chat'); };
  const back = find('.gc-back');
  async function enterStage() {
    if (back.disabled) return;
    back.disabled = true;
    try {
      if (prepareStage) {
        back.textContent = '加载中…';
        await prepareStage();
      }
      dialog.close();
    } catch (error) {
      console.error(error);
      status.textContent = '舞台未能加载。可以继续群聊，或再点「舞台」重试。';
    } finally {
      back.disabled = false;
      back.textContent = '‹ 舞台';
    }
  }
  back.onclick = enterStage;
  dialog.addEventListener('cancel', e => { e.preventDefault(); enterStage(); });
  dialog.addEventListener('close',() => {
    document.body.classList.remove('gc-open');
    rememberView('stage');
    onViewChange?.(false);
    openButton.focus({preventScroll:true});
  });
  function openInitialView() {
    const view = new URLSearchParams(location.search).get('view');
    if (view === 'chat' || (view !== 'stage' && matchMedia('(orientation: portrait)').matches)) open();
    return dialog.open;
  }
  find('.gc-members').onclick = e => {
    roster.hidden = !roster.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!roster.hidden));
    refreshMembers();
  };
  find('form').onsubmit = e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    const error = send(text);
    status.textContent = error || (audience ? '等待讲师采用' : '');
    if (!error) input.value = '';
  };
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault(); find('form').requestSubmit();
    }
    e.stopPropagation();
  };
  return { open, openInitialView, receive, refreshMembers, setStatus: text => { status.textContent = text; } };
}
