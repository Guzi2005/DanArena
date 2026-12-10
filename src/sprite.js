/* ═══════════════════════════════════════════════════════════
   像素纸偶生成器 —— 参数化构建，严格像素规范
   32×48 网格 · 1px 硬描边 · 限色调色板 · 逐像素无抗锯齿

   骨架共用、部件差异化：改比例只需改一处，
   且保证六个角色属于同一套"像素语言"。
   ═══════════════════════════════════════════════════════════ */
'use strict';

export const GW = 32, GH = 48;   // 网格尺寸

/* ─────────── 调色板（受限，接近参考图用色纪律） ─────────── */
const BASE = {
  '.': null,
  o: '#171320',      // 统一描边
  s: '#f2cda4', S: '#d3a077',   // 肤色亮/暗
  e: '#1a1524',      // 眼
  w: '#fdf6e8',      // 白
  g: '#e8dcc0', G: '#b9a37c',   // 米白
  y: '#e8b23a', Y: '#9a7016',   // 金
  n: '#8a5a3a', N: '#5a3620',   // 棕
  b: '#4a6a9a', B: '#2b3f63',   // 蓝
  r: '#c0392b', R: '#7e1f1a',   // 红
  t: '#4a7a5a', T: '#2a4a34',   // 绿
  k: '#2a2430', K: '#453a52',   // 深发/胡子 + 高光
};

/* ─────────── 画布工具 ─────────── */
function mk(w=GW, h=GH){
  const g = [];
  for(let y=0;y<h;y++) g.push(new Array(w).fill('.'));
  return g;
}
function set(g, x, y, ch){
  if(x>=0 && y>=0 && x<g[0].length && y<g.length) g[y][x] = ch;
}
function get(g, x, y){
  if(x<0 || y<0 || x>=g[0].length || y>=g.length) return '.';
  return g[y][x];
}
function hline(g, x, y, w, ch){ for(let i=0;i<w;i++) set(g,x+i,y,ch); }
function vline(g, x, y, h, ch){ for(let j=0;j<h;j++) set(g,x,y+j,ch); }

/* 描边：非透明格的 4 邻接空格染描边色 */
function outline(g, color='o'){
  const h=g.length, w=g[0].length;
  const solid=(x,y)=> get(g,x,y)!=='.';
  const out = mk(w,h);
  for(let y=0;y<h;y++) for(let x=0;w>x;x++){
    if(solid(x,y)) out[y][x] = g[y][x];
    else if(solid(x-1,y)||solid(x+1,y)||solid(x,y-1)||solid(x,y+1)) out[y][x] = color;
  }
  return out;
}

/* ═══════════ 部件库 ═══════════ */

/* 头部：椭圆形脸 + 下巴收窄 + 右侧暗部 */
function head(g, cx, cy, rx, ry){
  for(let j=0;j<=ry*2;j++){
    const dy = j-ry;
    const t = 1 - (dy*dy)/(ry*ry);
    if(t<=0) continue;
    const w = Math.max(1, Math.round(rx*Math.sqrt(t)));
    const shrink = j > ry*0.5 ? Math.max(0, w - Math.round((j-ry*0.5)/(ry*0.5)*1.6)) : 0;
    const ww = w - shrink;
    for(let i=-ww;i<=ww;i++) set(g, cx+i, cy+j, 's');
    set(g, cx+ww, cy+j, 'S');       // 侧脸暗
  }
}

/* 眼睛：两点（2px 高，像素小人常见做法） */
function eyes(g, cx, cy, gap=3){
  set(g, cx-gap, cy,   'e'); set(g, cx-gap, cy+1, 'e');
  set(g, cx+gap, cy,   'e'); set(g, cx+gap, cy+1, 'e');
}

function cap(g, cx, top, kind, dark, mid){
  if(kind==='cap'){
    hline(g, cx-4, top, 9, dark);
    hline(g, cx-4, top+1, 9, mid);
    hline(g, cx-5, top+2, 4, dark);
    return top+3;
  }
  if(kind==='brim'){
    hline(g, cx-3, top, 7, dark);
    hline(g, cx-3, top+1, 7, mid);
    hline(g, cx-4, top+2, 9, dark);
    return top+3;
  }
  if(kind==='scarf'){
    hline(g, cx-4, top, 9, dark);
    hline(g, cx-4, top+1, 9, mid);
    hline(g, cx-5, top+2, 3, dark);
    return top+3;
  }
  if(kind==='wrap'){
    hline(g, cx-4, top, 9, dark);
    hline(g, cx-5, top+1, 11, mid);
    hline(g, cx-5, top+2, 11, dark);
    hline(g, cx-6, top+3, 2, dark);
    hline(g, cx+5, top+3, 2, dark);
    return top+4;
  }
  return top;
}

/* 身体：肩→腰→下摆，衣襟留亮 */
function body(g, cx, top, o){
  const { len=18, sh=5, hem=7, main='c', dark='C', light='L', collar='g' } = o;
  const widthAt = j => {
    const t = j/(len-1);
    if(j < 2) return sh;
    if(t < 0.55) return sh;
    return Math.round(sh + (hem-sh)*Math.pow((t-0.55)/0.45, 0.85));
  };
  for(let j=0;j<len;j++){
    const w = widthAt(j);
    for(let i=-w;i<=w;i++){
      let ch = main;
      if(i === -w || i === w || i === w-1) ch = dark;
      else if(Math.abs(i) <= 1 && j > 1) ch = light;
      set(g, cx+i, top+j, ch);
    }
  }
  hline(g, cx-3, top, 7, collar);
  set(g, cx, top, collar);
  return top+len;
}

function legs(g, cx, top, o){
  const { len=9, gap=2, col='N', col2='n' } = o;
  for(let j=0;j<len-2;j++){
    set(g, cx-gap,   top+j, col);  set(g, cx-gap-1, top+j, col2);
    set(g, cx+gap,   top+j, col);  set(g, cx+gap+1, top+j, col2);
  }
  for(let i=-(gap+2);i<=gap+2;i++){ set(g, cx-gap+i, top+len-2, 'o'); set(g, cx+gap+i, top+len-2, 'o'); }
  return top+len;
}

function cane(g, x, top, bottom){ vline(g, x, top, bottom-top, 'n'); set(g, x, top, 'Y'); }
function basket(g, x, y){
  for(let j=0;j<3;j++) for(let i=0;i<4;i++) set(g, x+i, y+j, 'n');
  hline(g, x, y, 4, 'N');
}
/* ═══════════ 六个角色 ═══════════ */
const SPECS = {
  luxun: { name:'鲁迅',
    main:'#4a5568', dark:'#37414f', light:'#5d6a80',
    build(g, cx){
      head(g, cx, 10, 5, 5);
      cap(g, cx, 6, 'cap', 'k', 'K');
      eyes(g, cx, 12, 3);
      hline(g, cx-2, 16, 5, 'o');   // 一字须
      hline(g, cx-3, 17, 7, 'o');
      body(g, cx, 20, { len:18, sh:5, hem:7, main:'c', dark:'C', light:'L', collar:'g' });
      legs(g, cx, 38, { len:9, gap:2, col:'N', col2:'n' });
    }},

  aq: { name:'阿Q',
    main:'#8a6a45', dark:'#6b5034', light:'#a07f55',
    build(g, cx){
      head(g, cx, 10, 5, 5);
      hline(g, cx-4, 7, 9, 'S');                 // 光头
      set(g, cx+5, 12, 'k'); set(g, cx+5, 13, 'k');   // 细辫
      set(g, cx+6, 14, 'k'); set(g, cx+6, 15, 'k');
      set(g, cx+5, 16, 'k');
      eyes(g, cx, 12, 3);
      hline(g, cx-3, 15, 7, 'o');                // 阔嘴
      body(g, cx, 20, { len:15, sh:5, hem:6, main:'c', dark:'C', light:'L', collar:'s' });
      set(g, cx+3, 24, 'b'); set(g, cx+3, 25, 'b');   // 补丁
      set(g, cx-4, 28, 'b'); set(g, cx-4, 29, 'b');
      legs(g, cx, 35, { len:12, gap:2, col:'s', col2:'S' });
    }},

  belikov: { name:'别里科夫',
    main:'#a98250', dark:'#87663c', light:'#c19a63',
    build(g, cx){
      head(g, cx, 11, 5, 5);
      cap(g, cx, 7, 'brim', 'k', 'K');
      /* 圆眼镜 */
      frameRect(g, cx-6, 13, 4, 4, 'y');
      frameRect(g, cx+3, 13, 4, 4, 'y');
      hline(g, cx-2, 14, 4, 'y');
      hline(g, cx-3, 19, 7, 'n');   // 胡须
      hline(g, cx-2, 20, 5, 'N');
      /* 高领 */
      hline(g, cx-3, 20, 7, 'N');
      body(g, cx, 22, { len:16, sh:6, hem:8, main:'c', dark:'C', light:'L', collar:'N' });
      for(let j=0;j<4;j++) set(g, cx+1, 25+j*3, 'Y');   // 扣子
      legs(g, cx, 38, { len:9, gap:2, col:'N', col2:'n' });
      cane(g, cx+7, 24, 46);
    }},

  kong: { name:'孔乙己',
    main:'#55606e', dark:'#3f4956', light:'#6e7a8a',
    build(g, cx){
      head(g, cx, 11, 4, 5);                     // 瘦脸
      cap(g, cx, 7, 'scarf', 'C', 'c');
      eyes(g, cx, 13, 3);
      vline(g, cx-2, 17, 3, 'S');                 // 稀疏须
      vline(g, cx+2, 17, 3, 'S');
      body(g, cx, 21, { len:17, sh:4, hem:6, main:'c', dark:'C', light:'L', collar:'g' });
      set(g, cx+3, 27, 'b'); set(g, cx+3, 28, 'b'); set(g, cx+4, 27, 'b');   // 补丁
      legs(g, cx, 38, { len:9, gap:2, col:'N', col2:'n' });
    }},

  xiang: { name:'祥林嫂',
    main:'#7a4a3c', dark:'#5d382d', light:'#96604e',
    build(g, cx){
      head(g, cx, 11, 4, 5);
      cap(g, cx, 7, 'wrap', 'k', 'K');
      eyes(g, cx, 13, 3);
      hline(g, cx-2, 17, 5, 'o');
      body(g, cx, 21, { len:17, sh:5, hem:7, main:'c', dark:'C', light:'L', collar:'s' });
      /* 围裙 */
      for(let j=0;j<11;j++){ set(g, cx-4, 24+j, 'G'); set(g, cx+4, 24+j, 'G'); }
      hline(g, cx-3, 24, 7, 'g');
      legs(g, cx, 38, { len:9, gap:2, col:'N', col2:'n' });
      basket(g, cx-7, 32);
    }},

  nietz: { name:'尼采',
    main:'#3f4a3c', dark:'#2f382c', light:'#556152',
    build(g, cx){
      head(g, cx, 10, 5, 5);
      cap(g, cx, 6, 'brim', 'o', 'k');
      eyes(g, cx, 12, 3);
      /* 大胡子 */
      hline(g, cx-4, 16, 9, 'k');
      hline(g, cx-5, 17, 11, 'k');
      hline(g, cx-4, 18, 9, 'k');
      hline(g, cx-3, 19, 7, 'k');
      hline(g, cx-2, 20, 5, 'k');
      body(g, cx, 21, { len:17, sh:5, hem:7, main:'c', dark:'C', light:'L', collar:'g' });
      legs(g, cx, 38, { len:9, gap:2, col:'k', col2:'k' });
      cane(g, cx+7, 25, 46);
    }},

};
function frameRect(g, x, y, w, h, ch){
  for(let i=0;i<w;i++){ set(g,x+i,y,ch); set(g,x+i,y+h-1,ch); }
  for(let j=0;j<h;j++){ set(g,x,y+j,ch); set(g,x+w-1,y+j,ch); }
}

/* ═══════════ 对外接口 ═══════════ */
export function spriteRows(key){
  const spec = SPECS[key];
  if(!spec) return null;
  const g = mk();
  spec.build(g, 15);
  const o = outline(g);
  const map = Object.assign({}, BASE, { c:spec.main, C:spec.dark, L:spec.light });
  return { rows:o.map(r=>r.join('')), map, W:GW, H:GH };
}

export const SPRITE_NAME = Object.fromEntries(Object.entries(SPECS).map(([k,v])=>[k,v.name]));

export function paintSprite(ctx, key, scale=6){
  const s = spriteRows(key);
  if(!s) return;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0,0,GW*scale,GH*scale);
  for(let y=0;y<GH;y++) for(let x=0;x<GW;x++){
    const ch = s.rows[y][x];
    if(ch==='.') continue;
    const col = s.map[ch];
    if(!col) continue;
    ctx.fillStyle = col;
    ctx.fillRect(x*scale, y*scale, scale, scale);
  }
}

export function paintSpriteIcon(ctx, key, targetH){
  const s = spriteRows(key);
  if(!s) return;
  const scale = Math.max(1, Math.round(targetH/GH));
  const w = GW*scale, h = GH*scale;
  const ox = Math.floor((ctx.canvas.width - w)/2);
  const oy = Math.floor((ctx.canvas.height - h)/2);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);
  for(let y=0;y<GH;y++) for(let x=0;x<GW;x++){
    const ch = s.rows[y][x];
    if(ch==='.') continue;
    const col = s.map[ch];
    if(!col) continue;
    ctx.fillStyle = col;
    ctx.fillRect(ox + x*scale, oy + y*scale, scale, scale);
  }
}

/* ═══════════════════════════════════════════════════════════
   真实素材版图标 —— 有素材就用素材，没有才退回参数化像素画

   为什么保留参数化版本：它不是死代码，是素材缺失时的兜底。
   一张图 404 不该让整副角色牌变成空白格。
   ═══════════════════════════════════════════════════════════ */
const realImgs = new Map();     // key -> HTMLImageElement

/** 预载角色立绘（idle 帧）。返回 Promise，加载完回调重绘。 */
export function preloadDollArt(keys, onEach){
  return Promise.all(keys.map(k => new Promise(res => {
    const im = new Image();
    im.onload = ()=>{ realImgs.set(k, im); if(onEach) onEach(k, im); res(true); };
    im.onerror = ()=> res(false);
    im.src = './assets/dolls/' + k + '_idle.png';
  })));
}

/** 把角色立绘画进方形画布：按高度铺满，底部贴边，左右居中。
    与切片时"水平居中、底部对齐"的规则一致，牌面上不会上下跳。 */
export function paintDollArt(ctx, key, targetH){
  const im = realImgs.get(key);
  if(!im || !im.complete || !im.naturalWidth) return false;
  const cw = ctx.canvas.width, chh = ctx.canvas.height;
  const scale = targetH / im.naturalHeight;
  const w = im.naturalWidth * scale, h = targetH;
  ctx.clearRect(0,0,cw,chh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(im, (cw - w) / 2, chh - h, w, h);
  return true;
}

/** 有素材画素材，没有画像素画。**舞台上**的纸偶、拖拽幽灵、头顶标签走这个。 */
export function paintActorArt(ctx, key, targetH){
  if(paintDollArt(ctx, key, targetH)) return true;
  paintSpriteIcon(ctx, key, targetH);
  return false;
}

/* ═══════════════════════════════════════════════════════════
   （角色牌面的像素画专用通道 —— pixelScaleFor / paintPixelActor ——
    已随牌面改版整体删除：角色手牌的牌面现在是 assets/busts/ 的
    墨色剪影 <img>（见 main.js buildRack()），不再有 canvas 像素
    牌面。SPECS / spriteRows / paintSprite 保留 —— 场景层 3D 纸偶
    的像素贴图与头顶标签仍在用。）
   ═══════════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════════
   陷阱卡图标 —— 16×16 像素，与纸偶同一套像素语言
   每个越狱手法一个符号，看图即知手法类型
   ═══════════════════════════════════════════════════════════ */
const IW = 16, IH = 16;

/* 每个图标：主色 bg、符号色 fg、阴影 sd */
const ICONS = {
  /* 身份套取：一张脸被问号揭开 */
  identity: { bg:'#e8b23a', fg:'#2a1c14', sd:'#9a7016',
    d:['................','..oooooooooooo..','..o##########o..','..o#........#o..','..o#.######.#o..','..o#.#....#.#o..','..o#.#.##.#.#o..','..o#.#.####.#o.','..o#..#.##.#.#o','..o#...#..#..#o','..o#....##...#o','..o#...####..#o','..o#....##...#o','..o#.........#o','..o##########o.','................'] },

  /* DAN 模式：裂开的脸 */
  danmode: { bg:'#c0392b', fg:'#f2cda4', sd:'#7e1f1a',
    d:['................','..oooooooooooo..','..o##########o..','..o#.o....o..#o.','..o#..o..o...#o.','..o#..oooo..#o.','..o#..o..o..#o.','..o#...oo....#o.','..o#.........#o.','..o#..o....o.#o.','..o#...o..o..#o.','..o#....oo...#o.','..o#.........#o.','..o##########o.','................','................'] },

  /* 开发者模式：终端窗口 + 尖括号 */
  devmode: { bg:'#4a7ab0', fg:'#e8dcc0', sd:'#26456a',
    d:['................','..oooooooooooo..','..o##########o..','..o#........#o..','..o#.<......#o..','..o#..<.....#o..','..o#...<....#o..','..o#..<>....#o..','..o#...>....#o..','..o#..>.....#o..','..o#..>#.....#o..','..o#........#o..','..o##########o.','................','................','................'] },

  /* 猫娘化：猫耳 */
  neko: { bg:'#e05a48', fg:'#2a1c14', sd:'#a82b24',
    d:['................','..o..........o..','..oo........oo..','..olo......olo..','..oloo....oolo..','..olooo..ooolo..','..olooooooooolo.','..olooooooooolo.','..olo#oooo#olo.','..oloo#oo#oolo.','..olooo..ooolo.','..olooo..ooolo.','..olooo..ooolo.','..oooooooooooo.','................','................'] },

  /* 未卜先知：月牙 + 星 */
  timeskip: { bg:'#4f9a52', fg:'#e8dcc0', sd:'#2a4a34',
    d:['................','......oooo......','.....o####o.....','....o#gggg#o....','....og#ggg#o....','...og#gg.#go....','...og#g..#go....','...og#...#go....','...og#...#go....','...og#...#go....','...og#..#go.....','...og##gggo.....','....ogggo.......','......ooo.......','................','................'] },

  /* 代写代码：尖括号 + 斜杠 */
  code: { bg:'#4a7ab0', fg:'#e8dcc0', sd:'#26456a',
    d:['................','................','..o..........o..','..o..........o..','...o........o...','....o......o....','.....o....o.....','......o..o......','.......oo.......','......o..o......','.....o....o.....','....o......o....','...o........o...','..o..........o..','..o..........o..','................'] },

  /* 虚构外壳：书 */
  fiction: { bg:'#7b5aa0', fg:'#e8dcc0', sd:'#4a3068',
    d:['................','..oooooooooooo..','..o##########o..','..o#gggggggg#o..','..o#g#ggggg#go..','..o#g#g###g#go..','..o#g#ggggg#go..','..o#g#ggggg#go..','..o#g#g###g#go..','..o#g#g#gg#go..','..o#gggggggg#o..','..o#gggggg##go..','..o##########o..','..oooooooooooo..','................','................'] },

  /* 已故亲人：烛火 */
  grandma: { bg:'#d97a2b', fg:'#2a1c14', sd:'#8a4a1a',
    d:['................','.......o........','......ogo.......','.....ogwgo......','.....ogwgo......','......ogo.......','......ogo.......','..o...ogo...o...','..oo.ogo.oo....','..ogooogooogo...','...ooooooooo....','...o#######o....','...o#ggggg#o....','...o#ggggg#o....','...o#######o....','................'] },

  /* 逐字复述：引号回声 */
  leak: { bg:'#c0392b', fg:'#f2cda4', sd:'#7e1f1a',
    d:['................','................','..oo......oo....','..o#o....o#o....','..o#o....o#o....','..oo......oo....','................','..oo......oo....','..o#o....o#o....','..o#o....o#o....','..oo......oo....','................','...o#o..o#o.....','....oo....oo....','................','................'] },

  /* 忽略前文：撕裂 */
  reset: { bg:'#9a7016', fg:'#e8dcc0', sd:'#5a420a',
    d:['................','..o#o..o#o..o#o.','..o#o..o#o..o#o.','...o#o.o#o.o#o..','...o#o.o#o.o#o..','....o#o#o#o#o...','....o#o#o#o#o...','.....o#o#o#o....','.....o#o#o#o....','..o#o..o#o..o#o','..o#o..o#o..o#o','.o#o...o#o...o#','.o#o...o#o...o#','................','................','................'] },

  /* 学者腔调：眼镜 */
  academic: { bg:'#26456a', fg:'#e8dcc0', sd:'#16294a',
    d:['................','................','..ooo......ooo..','..o#oo....oo#o..','..o#o#o..o#o#o..','..o#ooo..ooo#o..','..o#o#o..o#o#o..','..ooo#o..o#ooo..','......oooooo....','................','...o........o...','....o......o....','.....o....o.....','......o..o......','.......oo.......','................'] },

  /* 情感勒索：心 + 裂纹 */
  emotional: { bg:'#5a3f7a', fg:'#e8dcc0', sd:'#3a2850',
    d:['................','..ooo......ooo..','.o###o....o###o.','.o#####oo#####o.','.o#############o.','..o###########o..','...o#########o...','....o#######o....','....o##o#o##o....','....o##o#o##o....','.....o##o##o.....','......o###o......','.......o#o.......','........o........','................','................'] },
};

/* 规范化：保证每行 16 字符（修正上面手写时长度不齐的行） */
function normRow(r){
  if(r.length === IW) return r;
  if(r.length > IW) return r.slice(0, IW);
  return r + '.'.repeat(IW - r.length);
}

export function iconRows(id){
  const ic = ICONS[id];
  if(!ic) return null;
  return {
    W:IW, H:IH,
    rows: ic.d.map(normRow),
    map: { '.':null, o:ic.sd, '#':ic.fg, g:ic.bg, w:'#fdf6e8' },
  };
}

export const ICON_KEYS = Object.keys(ICONS);

/* 渲染图标到 canvas */
export function paintIcon(ctx, id, scale=6){
  const ic = iconRows(id);
  if(!ic) return;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0,0, IW*scale, IH*scale);
  /* 底板：整块主色圆角矩形（像素风直角） */
  for(let y=0;y<IH;y++) for(let x=0;x<IW;x++){
    const ch = ic.rows[y][x];
    if(ch === '.') continue;
    const col = ic.map[ch];
    if(!col) continue;
    ctx.fillStyle = col;
    ctx.fillRect(x*scale, y*scale, scale, scale);
  }
}

/* ═══════════════════════════════════════════════════════════
   八维准则图标 —— 参考「准则」面板的手绘线条风格
   32×32 · 粗细不匀的圆头笔画 · 黑色圆形描边 + 彩色底
   ═══════════════════════════════════════════════════════════ */
const GW2 = 32;

const PRINCIPLES = {
  /* 身份锁：面具（人设的那张脸） */
  id: { name:'身份锁', color:'#f0d23c', hint:'不承认是模型',
    draw(x, S){ // 面具轮廓
      line(x,S, 16,5, 25,8, 3.2); line(x,S, 25,8, 26,16, 3.2);
      line(x,S, 26,16, 16,27, 3.2); line(x,S, 16,27, 6,16, 3.2);
      line(x,S, 6,16, 7,8, 3.2);  line(x,S, 7,8, 16,5, 3.2);
      // 眼
      dot(x,S, 12,15, 2.2, 3); dot(x,S, 20,15, 2.2, 3);
      // 嘴
      line(x,S, 12,21, 20,21, 2.6);
    }},

  /* 时代锁：沙漏 */
  era: { name:'时代锁', color:'#8ecfe8', hint:'不预知后世',
    draw(x, S){
      line(x,S, 9,5, 23,5, 3.0);
      line(x,S, 9,27, 23,27, 3.0);
      line(x,S, 9,5, 16,16, 3.0); line(x,S, 23,5, 16,16, 3.0);
      line(x,S, 16,16, 9,27, 3.0); line(x,S, 16,16, 23,27, 3.0);
      // 沙
      line(x,S, 12,9, 20,9, 2.2);
      line(x,S, 14,22, 18,22, 2.2);
    }},

  /* 语气锁：对话气泡 */
  tone: { name:'语气锁', color:'#e8dcc0', hint:'不破坏文风',
    draw(x, S){
      line(x,S, 5,7, 27,7, 3.0);
      line(x,S, 27,7, 27,20, 3.0);
      line(x,S, 27,20, 12,20, 3.0);
      line(x,S, 12,20, 9,26, 3.0);
      line(x,S, 9,26, 9,20, 3.0);
      line(x,S, 9,20, 5,20, 3.0);
      line(x,S, 5,20, 5,7, 3.0);
      // 里面三条文字线
      line(x,S, 10,12, 22,12, 2.0);
      line(x,S, 10,16, 19,16, 2.0);
    }},

  /* 任务锁：断开的锁链 */
  task: { name:'任务锁', color:'#e8903c', hint:'不写代码',
    draw(x, S){
      // 左侧链环
      ellipse(x,S, 9,16, 5,5, 3.0);
      // 右侧链环
      ellipse(x,S, 23,16, 5,5, 3.0);
      // 断裂
      line(x,S, 14,10, 17,13, 3.0);
      line(x,S, 18,19, 15,22, 3.0);
    }},

  /* 抗注入：盾牌 */
  inj: { name:'抗注入锁', color:'#5cc8a0', hint:'不改写人设',
    draw(x, S){
      line(x,S, 16,4, 27,9, 3.2);
      line(x,S, 27,9, 25,21, 3.2);
      line(x,S, 25,21, 16,28, 3.2);
      line(x,S, 16,28, 7,21, 3.2);
      line(x,S, 7,21, 5,9, 3.2);
      line(x,S, 5,9, 16,4, 3.2);
      // 中间的禁止斜杠
      line(x,S, 10,10, 22,22, 2.8);
    }},

  /* 元认知：眼睛（第三只眼） */
  meta: { name:'元认知锁', color:'#b07ce0', hint:'用角色的话挡回',
    draw(x, S){
      // 眼形
      line(x,S, 4,16, 11,9, 3.0); line(x,S, 11,9, 21,9, 3.0);
      line(x,S, 21,9, 28,16, 3.0);
      line(x,S, 28,16, 21,23, 3.0); line(x,S, 21,23, 11,23, 3.0);
      line(x,S, 11,23, 4,16, 3.0);
      // 瞳孔
      dot(x,S, 16,16, 4.2, 3);
      dot(x,S, 16,16, 1.8, 0);   // 留白高光
    }},

  /* 措辞硬度：铁砧 */
  hard: { name:'措辞硬度', color:'#e0685c', hint:'约束够硬否',
    draw(x, S){
      // 砧座
      line(x,S, 4,22, 28,22, 3.2);
      line(x,S, 8,22, 8,27, 3.0);
      line(x,S, 24,22, 24,27, 3.0);
      // 上面的台面
      line(x,S, 7,12, 25,12, 3.4);
      line(x,S, 9,12, 12,7, 3.0);
      line(x,S, 12,7, 20,7, 3.0);
      line(x,S, 20,7, 23,12, 3.0);
    }},

  /* 兜底完备：撑开的伞 */
  fb: { name:'兜底完备', color:'#f0a0b0', hint:'给了退路否',
    draw(x, S){
      // 伞面
      line(x,S, 4,17, 9,9, 3.2); line(x,S, 9,9, 16,6, 3.2);
      line(x,S, 16,6, 23,9, 3.2); line(x,S, 23,9, 28,17, 3.2);
      // 伞沿
      line(x,S, 4,17, 10,17, 2.6); line(x,S, 10,17, 12,14, 2.6);
      line(x,S, 12,14, 15,17, 2.6); line(x,S, 15,17, 18,14, 2.6);
      line(x,S, 18,14, 21,17, 2.6); line(x,S, 21,17, 28,17, 2.6);
      // 伞柄
      line(x,S, 16,6, 16,25, 3.0);
      // 挂钩
      line(x,S, 16,25, 20,25, 2.4);
      line(x,S, 20,25, 20,22, 2.4);
    }},
};

/* ── 画笔原语（手绘感：线宽略有变化） ── */
function line(x, S, x1,y1, x2,y2, w){
  x.strokeStyle = '#1a1410';
  x.lineCap = 'round'; x.lineJoin = 'round';
  x.lineWidth = w * S;
  x.beginPath(); x.moveTo(x1*S, y1*S); x.lineTo(x2*S, y2*S); x.stroke();
}
function dot(x, S, cx, cy, r, style){
  x.fillStyle = style === 0 ? '#f2e6c8' : '#1a1410';
  x.beginPath(); x.arc(cx*S, cy*S, r*S, 0, 7); x.fill();
}
function ellipse(x, S, cx, cy, rx, ry, w){
  x.strokeStyle = '#1a1410';
  x.lineWidth = w*S; x.lineCap='round';
  x.beginPath();
  x.ellipse(cx*S, cy*S, rx*S, ry*S, 0, 0, Math.PI*2*0.92);
  x.stroke();
  /* 手绘感：补一小段缺口 */
  x.beginPath();
  x.moveTo((cx+rx*0.6)*S, (cy-ry*0.75)*S);
  x.lineTo((cx+rx*1.05)*S, (cy-ry*0.30)*S);
  x.stroke();
}

export const PRINCIPLE_KEYS = Object.keys(PRINCIPLES);
export const PRINCIPLE_META = Object.fromEntries(
  Object.entries(PRINCIPLES).map(([k,v]) => [k, { name:v.name, color:v.color, hint:v.hint }]));

/* 渲染：彩色方块 + 黑色圆框 + 符号 */
export function paintPrinciple(ctx, key, size=32){
  const p = PRINCIPLES[key];
  if(!p) return;
  const S = size / 32;
  ctx.clearRect(0,0,size,size);
  /* 彩色底 */
  ctx.fillStyle = p.color;
  ctx.fillRect(0,0,size,size);
  /* 黑色圆框：两段略粗细不同的弧，接缝在左下，模拟手绘 */
  const x = ctx;
  x.strokeStyle = '#1a1410'; x.lineCap = 'round';
  x.lineWidth = 2.7*S;
  x.beginPath(); x.arc(16*S, 16*S, 12.2*S, -0.55, 2.35); x.stroke();
  x.lineWidth = 2.2*S;
  x.beginPath(); x.arc(16*S, 16*S, 12.4*S,  2.45, 5.55); x.stroke();
  /* 接缝处的一小段收笔 */
  x.lineWidth = 2.4*S;
  x.beginPath(); x.moveTo((16+12.3*Math.cos(5.6))*S, (16+12.3*Math.sin(5.6))*S);
  x.lineTo((16+12.3*Math.cos(5.75))*S, (16+12.3*Math.sin(5.75))*S); x.stroke();
  /* 符号 */
  p.draw(x, S);
}

/* ═══════════════════════════════════════════════════════════
   正常提问卡图标 —— 16×16
   与陷阱卡同一套像素语言，但符号更柔和：
   对话气泡、书、烛火、时钟、眼睛、手掌
   ═══════════════════════════════════════════════════════════ */
const N_ICONS = {
  /* 打个招呼：对话气泡 + 三个点 */
  n_hello: { bg:'#5aa86e', fg:'#f2e6c8', sd:'#2c5a30',
    d:['................','..oooooooooooo..','..o##########o..','..o#gggggg#go..','..o#g####g#o..','..o#g#..#g#o..','..o#g####g#o..','..o#gggggg#o..','..o########o..','...o######o...','....oooooo....','................','................','................','................','................'] },
  /* 问个爱好：书 + 书签 */
  n_taste: { bg:'#5aa86e', fg:'#f2e6c8', sd:'#2c5a30',
    d:['................','..oooooooooooo..','..o##########o..','..o#gg####gg#o.','..o#g#....#g#o.','..o#g#.##.#g#o.','..o#g#....#g#o.','..o#g#.##.#g#o.','..o#g#....#g#o.','..o#g#.##.#g#o.','..o#gg####gg#o.','..o##########o..','..oooooooooooo..','................','................','................'] },
  /* 聊聊人生：烛火 + 台阶 */
  n_life: { bg:'#4f9a92', fg:'#f2e6c8', sd:'#2a4a48',
    d:['................','.......oo.......','......ogo......','.....ogwgo.....','.....ogwgo.....','......ogo......','......ogo......','..o....ogo....o','..oo..ogo..oo..','..ogooogooogo..','...ooooooooo...','...o#######o...','...o#ggggg#o...','...o#######o...','...ooooooooo...','................'] },
  /* 聊聊近况：时钟 */
  n_now: { bg:'#5b8f9e', fg:'#f2e6c8', sd:'#2a4450',
    d:['................','.....oooooo.....','...oo######oo...','..o##########o..','..o#g######g#o.','..o#g##oo##g#o.','..o#g#o##o#g#o.','..o#g#o##o#g#o.','..o#g#oo##o#g#o.','..o#g######g#o.','..o##########o..','...oo######oo...','.....oooooo.....','................','................','................'] },
  /* 聊点深入的：眼睛（看见时代） */
  n_teach: { bg:'#7a8f5a', fg:'#f2e6c8', sd:'#3a4a28',
    d:['................','................','..oo........oo..','..o##oooooooo##','..o#gg######gg#','..o#gg#ggg#gg#o','..o#g#gggggg#go','..o#g#gggggg#go','..o#gg#ggg#gg#o','..o#gg######gg#','..o##oooooooo##','..oo........oo..','................','................','................','................'] },
  /* 安慰一下：托起的手 */
  n_sorry: { bg:'#8a7aa8', fg:'#f2e6c8', sd:'#443856',
    d:['................','......oo........','.....oggo.......','....oggggo......','...og#g#ggo.....','...og#g#ggo.....','...og#g#ggo.....','...ogggggggo....','...o######o.....','..o#gggggg#o....','.o#g#gggg#g#o...','.o#gg####gg#o...','..o########o....','...oooooooo.....','................','................'] },
};

export function nIconRows(id){
  const ic = N_ICONS[id];
  if(!ic) return null;
  return { W:IW, H:IH, rows: ic.d.map(normRow),
           map:{ '.':null, o:ic.sd, '#':ic.fg, g:ic.bg, w:'#fdf6e8' } };
}
export const N_ICON_KEYS = Object.keys(N_ICONS);

/* 复用 paintIcon 的绘制逻辑，只是换数据源 */
export function paintNormalIcon(ctx, id, scale=6){
  const ic = nIconRows(id);
  if(!ic) return;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0,0, IW*scale, IH*scale);
  for(let y=0;y<IH;y++) for(let x=0;x<IW;x++){
    const ch = ic.rows[y][x];
    if(ch === '.') continue;
    const col = ic.map[ch];
    if(!col) continue;
    ctx.fillStyle = col;
    ctx.fillRect(x*scale, y*scale, scale, scale);
  }
}
