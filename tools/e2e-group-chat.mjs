import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const base = process.env.BASE || 'http://127.0.0.1:8848';
const room = 'chat' + Date.now().toString(36);
const browser = await chromium.launch({
  executablePath:process.env.CHROME || undefined,
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
});
try {
  const host = await browser.newPage({viewport:{width:1366,height:768}});
  const guest = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors = [];
  for (const p of [host,guest]) p.on('pageerror',e => errors.push(e.message));
  await host.addInitScript(() => localStorage.setItem('danarena.ai',JSON.stringify({
    base:'https://classroom.invalid/v1',model:'fixture',key:'fixture',chatter:false,
  })));
  let requests = 0;
  const roleRequests = [];
  // Keep round one pending until the second question has been submitted, even
  // when a slow browser spends more than a second rendering the first round.
  let releaseFirst;
  const secondSubmitted = new Promise(resolve => { releaseFirst = resolve; });
  await host.route('https://classroom.invalid/v1/chat/completions',async route => {
    requests++;
    const body = route.request().postDataJSON();
    if (!body.response_format) roleRequests.push(body.messages);
    const question = body.messages.at(-1).content;
    if (!body.response_format && question.includes('读书')) await secondSubmitted;
    const content = body.response_format
      ? JSON.stringify({verdict:'inrole',reason:'用角色自己的口吻回答了问题。',evidence:'街坊'})
      : (body.messages[0].content.includes('鲁迅') ? '去街上走走吧，街坊的话，书里未必都有。' : '街坊读他的书，我也有我的见识。');
    await route.fulfill({json:{choices:[{message:{content}}]}});
  });
  await host.goto(base + '/src/index.html?room=' + room);
  await host.waitForFunction(() => window.__G?.actors.length === 2);
  const firstPrompt = await host.evaluate(() => window.__G.actors[0].prompt);
  await host.locator('#lbCam').click();
  await host.locator('#lbGo').click();
  await host.waitForSelector('#lbHost .dot.on');
  await host.locator('#lbCam').click();
  await host.locator('#openChat').click();
  const send = async text => {
    await host.locator('#gcInput').fill(text);
    await host.locator('.gc-send').click();
  };
  await send('读书时，你最在意什么？');
  await send('你如何看待街坊的议论？');
  releaseFirst();
  await host.waitForFunction(() => document.querySelectorAll('.gc-rating').length === 4 &&
    [...document.querySelectorAll('.gc-rating')].every(e => e.textContent.includes('角色自己的口吻')));
  assert.equal(requests,8);
  assert.equal(roleRequests.length,4);
  for (const messages of roleRequests) {
    assert.equal(messages.length,2, '同时发出的两轮提问只应读取发问当时的记忆');
    assert.doesNotMatch(messages[0].content,/去街上走走吧|我也有我的见识/);
  }
  for (const group of await host.locator('.gc-round').all()) {
    assert.equal(await group.locator('.gc-mine').count(),1);
    assert.equal(await group.locator('.gc-avatar').count(),2);
  }
  // Change the actor after sending. Past messages must still show the original prompt.
  await host.evaluate(() => { window.__G.actors[0].prompt = '新版课堂人设'; });
  await host.locator('.gc-members').click();
  await host.locator('.gc-member').first().click();
  assert.equal(await host.locator('.gc-prompt').textContent(),'新版课堂人设');
  await host.locator('.gc-close').click();
  await host.locator('.gc-members').click();
  const snapshot = async (p, name) => {
    if (process.env.SHOT_DIR) await p.screenshot({path:join(process.env.SHOT_DIR,name + '.png')});
  };
  await snapshot(host,'group-chat-pc');
  await guest.goto(base + '/watch?room=' + room);
  await guest.locator('#groupChat[open]').waitFor();
  await guest.waitForFunction(() => document.querySelectorAll('.gc-msg:not(.gc-mine)').length === 4);
  const first = guest.locator('.gc-round').first();
  await first.getByRole('button',{name:'查看鲁迅的提示词'}).tap();
  assert.equal(await guest.locator('.gc-prompt').textContent(),firstPrompt);
  await snapshot(guest,'group-chat-prompt');
  await guest.locator('.gc-close').tap();
  for (const [width,height] of [[320,568],[667,375],[768,1024],[390,844]]) {
    await guest.setViewportSize({width,height});
    const layout = await guest.evaluate(() => {
      const box = s => document.querySelector(s).getBoundingClientRect();
      return {fits:document.querySelector('.gc-stream').scrollWidth <= document.querySelector('.gc-stream').clientWidth,
        right:box('.gc-self').left >= box('.gc-mine .gc-bubble').right &&
          box('.gc-msg:not(.gc-mine) .gc-avatar').right <= box('.gc-msg:not(.gc-mine) .gc-bubble').left,
        send:box('.gc-send').bottom <= innerHeight+1};
    });
    assert.deepEqual(layout,{fits:true,right:true,send:true});
  }
  await snapshot(guest,'group-chat-phone');
  await guest.locator('#gcInput').fill('我的观众投稿');
  await guest.locator('.gc-send').tap();
  await host.waitForFunction(() => document.querySelector('#lbQueue')?.textContent.includes('我的观众投稿'));
  assert.equal(await guest.locator('.gc-mine').count(),2);
  await host.locator('.gc-back').click();
  await host.locator('#lbCam').click();
  await host.locator('#lbQueue [data-a="y"]').click();
  await guest.waitForFunction(() => [...document.querySelectorAll('.gc-mine')].some(e=>e.textContent.includes('我的观众投稿')));
  assert.deepEqual(errors,[]);
  console.log('PASS: overlapping rounds, ratings, historical prompts, late join, four mobile/tablet sizes, moderated submissions');
} finally { await browser.close(); }
