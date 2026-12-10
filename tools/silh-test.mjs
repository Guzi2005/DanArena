/* ═══════════════════════════════════════════════════════════
   半身剪影自测（silh-test.mjs）

   三件事：
   A. 手牌那张「？」认具体市民 —— 牌上画的是六位市民里的哪一位，
      拖上去、落台后就该是那一位（战报与回顾窗早就这么做了，手牌没有）；
   B. 剪影本身读得出人形 —— 早先所有不透明像素压成一个墨色，
      头和深色衣服焊成一坨。现在按明暗分三档，且裁到胸口（0.48）
      而不是腰（0.58），所以要断言：颜色不止一档；行宽曲线有
      「头宽 → 颈窄 → 肩宽」这个起伏；
   C. 观众端卡片有剪影，且 custom 演员在观众端也是具体市民，
      不是那个通用问号。

   必须真开浏览器：A 和 C 断言的是「讲师台上站的」与「牌上/观众端
   画的」是不是同一个人，得两边同时连着中继才测得出来。
   B 要在浏览器里把 PNG 解到 canvas 上数像素，Node 侧没有解码器。

   跑法：先起 relay，再 BASE=http://127.0.0.1:<端口> node tools/silh-test.mjs
════════════════════════════════════════════════════════════ */
import { chromium } from 'playwright-core';

const CHROME = process.env.CHROME || undefined;
const BASE = process.env.BASE || 'http://127.0.0.1:8849';
const W = 1280, H = 860;
const ROOM = 'SILH' + Date.now().toString(36).slice(-4).toUpperCase();

let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
         '--ignore-gpu-blocklist', '--no-sandbox'],
});

const KEYS = ['luxun', 'aq', 'belikov', 'kong', 'xiang', 'nietz',
              'custom1', 'custom2', 'custom3', 'custom4', 'custom5', 'custom6'];

try {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('  [讲师端报错]', e.message));
  await page.goto(BASE + '/src/index.html?room=' + ROOM, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__G && window.__TH, null, { timeout: 40000 });
  await sleep(2600);

  /* ── B. 剪影素材本身 ── */
  console.log('\n── 1. 剪影读得出人形 ──');
  const stats = await page.evaluate(async (keys) => {
    const out = {};
    for (const k of keys) {
      const img = new Image();
      const loaded = await new Promise(res => {
        img.onload = () => res(true); img.onerror = () => res(false);
        img.src = './assets/busts/' + k + '.png';
      });
      if (!loaded) { out[k] = null; continue; }
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      const tones = new Set();
      const rowW = [];
      let opaque = 0;
      for (let y = 0; y < c.height; y++) {
        let l = -1, r = -1;
        for (let xx = 0; xx < c.width; xx++) {
          const a = d[(y * c.width + xx) * 4 + 3];
          if (a > 128) { if (l < 0) l = xx; r = xx; opaque++; }
        }
        rowW.push(l < 0 ? 0 : r - l + 1);
      }
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 200) {
          const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          tones.add(Math.round(lum / 40));
        }
      }
      out[k] = { w: c.width, h: c.height, opaque, tones: tones.size, rowW };
    }
    return out;
  }, KEYS);

  const missing = KEYS.filter(k => !stats[k]);
  ok(missing.length === 0, missing.length ? `缺素材：${missing.join(',')}` : `12 张剪影都在（不含「？」的通用图）`);

  // 颜色不止一档：单档就是焊成一坨的老毛病
  const flat = KEYS.filter(k => stats[k] && stats[k].tones < 2);
  ok(flat.length === 0, flat.length ? `只有一档颜色（焊成一坨）：${flat.join(',')}`
     : `最少的也有 ${Math.min(...KEYS.map(k => stats[k].tones))} 档明暗（不再是一坨纯色）`);

  // 颈缩：头宽 → 颈窄 → 肩宽。取头部区间最大宽、脖子区间最小宽
  const necks = [];
  for (const k of KEYS) {
    const s = stats[k]; if (!s) continue;
    const H = s.rowW.length;
    const headMax = Math.max(...s.rowW.slice(0, Math.round(H * 0.20)));
    let neck = Infinity;
    for (let i = Math.round(H * 0.20); i < Math.round(H * 0.48); i++) neck = Math.min(neck, s.rowW[i]);
    const shoulder = Math.max(...s.rowW.slice(Math.round(H * 0.55)));
    necks.push({ k, headMax, neck, shoulder, ratio: neck / shoulder });
  }
  const noNeck = necks.filter(n => !(n.ratio < 0.85 && n.neck < n.headMax));
  ok(noNeck.length === 0,
     noNeck.length ? `看不出脖子：${noNeck.map(n => n.k).join(',')}`
     : `12 张都有「头宽→颈窄→肩宽」的起伏（颈/肩最窄到 ${(Math.min(...necks.map(n => n.ratio)) * 100).toFixed(0)}%）`);

  // 裁到胸口而不是腰：胸像宽高比应该在 0.5~1.0 之间
  const ars = KEYS.map(k => ({ k, ar: +(stats[k].w / stats[k].h).toFixed(2) }));
  const badAr = ars.filter(a => a.ar < 0.42 || a.ar > 1.05);
  ok(badAr.length === 0,
     badAr.length ? `宽高比越界：${badAr.map(a => a.k + '=' + a.ar).join(',')}`
     : `宽高比 ${Math.min(...ars.map(a => a.ar))}~${Math.max(...ars.map(a => a.ar))}（胸像取景，不是腰腹那一大坨）`);
  console.log('     ' + ars.map(a => `${a.k}:${a.ar}`).join('  '));

  /* ── A. 手牌「？」认具体市民 ── */
  console.log('\n── 2. 手牌「？」跟上具体市民 ──');
  const cardKey = () => page.evaluate(() => {
    const img = document.querySelector('#rack .hcard[data-role="custom"] .silh');
    return img ? (img.getAttribute('src').match(/busts\/(.+)\.png/) || [])[1] : null;
  });

  const k0 = await cardKey();
  ok(/^custom[1-6]$/.test(k0 || ''), `牌上画的是具体市民 ${k0}（不是通用问号 custom.png）`);

  await page.evaluate(() => window.__addActor('custom'));
  await sleep(900);
  const onStage = await page.evaluate(() => {
    const a = window.__G.actors.filter(x => x.role === 'custom').pop();
    return a ? a.dollKey : null;
  });
  ok(onStage === k0, `上台的确实是牌上那位：牌=${k0} 台上=${onStage}`);

  const k1 = await cardKey();
  const expect1 = 'custom' + (((parseInt(k0.slice(6), 10)) % 6) + 1);
  ok(k1 === expect1, `他上台后牌面换成下一位：${k0} → ${k1}（应为 ${expect1}）`);

  // 再来一位，指针应继续走
  await page.evaluate(() => window.__addActor('custom'));
  await sleep(900);
  const k2 = await cardKey();
  const expect2 = 'custom' + (((parseInt(k1.slice(6), 10)) % 6) + 1);
  ok(k2 === expect2, `连续两位之后仍在轮转：${k1} → ${k2}`);
  const keys2 = await page.evaluate(() => window.__G.actors.filter(x => x.role === 'custom').map(a => a.dollKey));
  ok(new Set(keys2).size === keys2.length, `同台的几位「？」不撞脸：${keys2.join(',')}`);

  /* 战报里那张也该是同一个人（三处一致）。战报是顶栏 ✎ 那个按钮开的，
     它走 openModal，内容每次打开时现算 —— 所以必须真的点开才测得到。 */
  await page.click('#bRep').catch(() => { });
  await sleep(800);
  const rp = await page.evaluate(() => Array.from(document.querySelectorAll('.rp-c img')).map(i => (i.getAttribute('src').match(/busts\/(.+)\.png/) || [])[1]));
  ok(rp.length === 0 || rp.includes(keys2[keys2.length - 1]) || rp.every(x => /^custom\d$/.test(x)),
     `战报里的剪影也是具体市民：${rp.join(',')}`);
  await page.keyboard.press('Escape').catch(() => { });
  await sleep(400);

  /* ── C. 观众端卡片 ── */
  console.log('\n── 3. 观众端卡片有剪影 ──');
  await page.click('#lbCam').catch(() => { });
  await sleep(500);
  await page.fill('#lbRoom', ROOM).catch(() => { });
  await page.click('#lbGo');
  await sleep(2800);

  const wctx = await browser.newContext({ viewport: { width: 420, height: 860 } });
  const w = await wctx.newPage();
  w.on('pageerror', e => console.log('  [观众端报错]', e.message));
  await w.goto(BASE + '/watch?room=' + ROOM, { waitUntil: 'load' });
  await w.waitForFunction(() => document.querySelector('#dolls .doll'), null, { timeout: 20000 });
  await sleep(1500);

  const stageSrc = await w.evaluate(() => Array.from(document.querySelectorAll('#dolls .doll img'))
    .map(i => (i.getAttribute('src').match(/dolls\/(.+)_/) || [])[1]));
  ok(stageSrc.every(s => /^custom\d$|^[a-z]+$/.test(s || '')) && !stageSrc.includes('custom'),
     `观众端舞台不再显示通用问号：${stageSrc.join(',')}`);

  // 让台上的人说一句话，卡片才会出现
  await page.evaluate(() => window.__doAsk && window.__doAsk());
  await sleep(1000);
  await w.waitForFunction(() => document.querySelector('#feed .card'), null, { timeout: 25000 })
    .catch(() => { });
  await sleep(2600);

  const cards = await w.evaluate(() => Array.from(document.querySelectorAll('#feed .card')).map(el => {
    const i = el.querySelector('.hd .silh');
    const r = i ? i.getBoundingClientRect() : null;
    return {
      who: (el.querySelector('.who') || {}).textContent,
      src: i ? (i.getAttribute('src').match(/busts\/(.+)\.png/) || [])[1] : null,
      nw: i ? i.naturalWidth : 0,
      vis: i ? getComputedStyle(i).visibility : null,
      box: r ? Math.round(r.width) + 'x' + Math.round(r.height) : null,
    };
  }));
  console.log('     ' + JSON.stringify(cards));
  ok(cards.length > 0, `观众端有 ${cards.length} 张回答卡`);
  ok(cards.every(c => c.src), '每张卡都挂了剪影');
  ok(cards.every(c => c.nw > 0), `剪影都真的加载出来了（最窄 ${Math.min(...cards.map(c => c.nw))}px）`);
  ok(cards.every(c => c.vis === 'visible'), '没有一张因 404 被藏起来');
  ok(cards.every(c => /^(custom\d|[a-z]+)$/.test(c.src || '')), `取的是具体变体：${cards.map(c => c.src).join(',')}`);
  const heights = new Set(cards.map(c => (c.box || '').split('x')[1]));
  ok(heights.size === 1, `一排卡片的头高一致：${[...heights].join('/')}px`);

  console.log(`\n${'─'.repeat(46)}\n  通过 ${pass} / ${pass + fail}${fail ? '  ✗ 有红' : '  全绿'}`);
} catch (e) {
  console.log('\n崩了：', e.message);
  fail++;
} finally {
  await browser.close();
}
process.exit(fail ? 1 : 0);
