/* ═══════════════════════════════════════════════════════════
   程序化材质贴图 —— 用噪声与纤维代替渐变色带
   全部离屏 canvas 生成，导出为 CanvasTexture
   ═══════════════════════════════════════════════════════════ */
import * as THREE from '../vendor/three.module.js';

/* 固定种子的伪随机，保证每次生成一致 */
function mulberry(seed){
  let a = seed>>>0;
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a>>>15, 1 | a);
    t = t + Math.imul(t ^ t>>>7, 61 | t) ^ t;
    return ((t ^ t>>>14) >>> 0) / 4294967296;
  };
}

/* 值噪声（分形叠加） */
function fbm(w,h,seed,octaves,gain,lac){
  const rnd = mulberry(seed);
  const out = new Float32Array(w*h);
  let amp = 1, tot = 0, freq = 4;
  for(let o=0;o<octaves;o++){
    const gw = Math.max(2, Math.ceil(freq)), gh = Math.max(2, Math.ceil(freq*h/w));
    const grid = new Float32Array((gw+1)*(gh+1));
    for(let i=0;i<grid.length;i++) grid[i] = rnd();
    for(let y=0;y<h;y++){
      const fy = y/h*gh, y0 = Math.floor(fy), ty = fy-y0;
      const sy = ty*ty*(3-2*ty);
      for(let x=0;x<w;x++){
        const fx = x/w*gw, x0 = Math.floor(fx), tx = fx-x0;
        const sx = tx*tx*(3-2*tx);
        const i00 = grid[y0*(gw+1)+x0], i10 = grid[y0*(gw+1)+x0+1];
        const i01 = grid[(y0+1)*(gw+1)+x0], i11 = grid[(y0+1)*(gw+1)+x0+1];
        const a = i00+(i10-i00)*sx, b = i01+(i11-i01)*sx;
        out[y*w+x] += (a+(b-a)*sy) * amp;
      }
    }
    tot += amp; amp *= gain; freq *= lac;
  }
  for(let i=0;i<out.length;i++) out[i] /= tot;
  return out;
}

function mk(w,h){
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, x:c.getContext('2d') };
}
export function tex(canvas,rx=1,ry=1){
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx,ry);
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/* ───────────── 纸：多色纤维交织 + 斑点 ───────────── */
export function paperTexture(size=512, base=[232,220,192], seed=7, fiber=1){
  const { c, x } = mk(size,size);
  const img = x.createImageData(size,size);
  const d = img.data;
  const grain = fbm(size,size,seed,5,0.55,2.1);
  const blot  = fbm(size,size,seed+91,3,0.6,2.4);
  const rnd = mulberry(seed+7);
  for(let i=0;i<size*size;i++){
    const g = (grain[i]-0.5)*26*fiber;
    const b = (blot[i]-0.5)*20*fiber;
    const sp = rnd() < 0.006 ? -18 : 0;        // 偶发纸屑
    d[i*4  ] = Math.max(0,Math.min(255, base[0]+g+b+sp));
    d[i*4+1] = Math.max(0,Math.min(255, base[1]+g+b+sp));
    d[i*4+2] = Math.max(0,Math.min(255, base[2]+g+b+sp));
    d[i*4+3] = 255;
  }
  x.putImageData(img,0,0);

  /* 纸纤维：随机短线，比噪点更像纸 */
  x.globalAlpha = 0.055*fiber;
  for(let i=0;i<size*2.2;i++){
    const px = rnd()*size, py = rnd()*size;
    const ang = rnd()*Math.PI*2, len = 6+rnd()*26;
    const dark = rnd() < 0.5;
    x.strokeStyle = dark ? '#6b5a47' : '#fffdf2';
    x.lineWidth = rnd()<0.8 ? 1 : 1.6;
    x.beginPath();
    x.moveTo(px,py); x.lineTo(px+Math.cos(ang)*len, py+Math.sin(ang)*len);
    x.stroke();
  }
  x.globalAlpha = 1;
  return c;
}

/* ───────────── 木地板：板缝 + 木纹 + 磨损 ───────────── */
export function woodTexture(w=1024,h=1024,seed=3){
  const { c, x } = mk(w,h);
  x.fillStyle = '#4a3220'; x.fillRect(0,0,w,h);
  const rnd = mulberry(seed);
  const rows = 10, ph = h/rows;

  for(let r=0;r<rows;r++){
    const y0 = r*ph;
    /* 每块板的基色略有差异 */
    const tint = 0.86 + rnd()*0.3;
    const base = [Math.round(96*tint), Math.round(66*tint), Math.round(40*tint)];
    x.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`;
    x.fillRect(0, y0, w, ph-1);

    /* 木纹：沿板长方向的密纹 */
    const grain = mulberry(seed*31+r*97);
    x.globalAlpha = 0.16;
    for(let g=0;g<ph*1.5;g++){
      const gy = y0 + grain()*ph;
      const amp = 1.5+grain()*3.5;
      const dark = grain()<0.55;
      x.strokeStyle = dark ? '#2a1a0e' : '#c99a5e';
      x.lineWidth = grain()<0.75 ? 1 : 2;
      x.beginPath();
      for(let px=0;px<=w;px+=14){
        const yy = gy + Math.sin(px*0.012 + g)*amp + Math.sin(px*0.05+g*2)*amp*0.35;
        px===0 ? x.moveTo(px,yy) : x.lineTo(px,yy);
      }
      x.stroke();
    }
    x.globalAlpha = 1;

    /* 板缝 */
    x.fillStyle = '#150c06'; x.fillRect(0, y0+ph-2, w, 2);
    x.fillStyle = 'rgba(255,220,170,.07)'; x.fillRect(0, y0+ph, w, 1);

    /* 端缝（错缝） */
    const off = rnd()*w;
    for(let k=0;k<3;k++){
      const sx = (off + k*w/3) % w;
      x.fillStyle = '#150c06'; x.fillRect(sx, y0, 2, ph-1);
    }
    /* 结疤 */
    if(rnd()<0.45){
      const kx = rnd()*w, ky = y0+ph*(0.3+rnd()*0.4), kr = 4+rnd()*9;
      const kg = x.createRadialGradient(kx,ky,0,kx,ky,kr*2.4);
      kg.addColorStop(0,'rgba(40,22,10,.85)');
      kg.addColorStop(.5,'rgba(70,42,18,.45)');
      kg.addColorStop(1,'rgba(0,0,0,0)');
      x.fillStyle = kg; x.beginPath(); x.ellipse(kx,ky,kr*2.2,kr*1.3,0,0,7); x.fill();
    }
  }
  /* 整体污渍 */
  const n = fbm(w>>1,h>>1,seed+5,3,0.6,2.2);
  const img = x.getImageData(0,0,w,h), d = img.data;
  for(let y=0;y<h;y++) for(let xx=0;xx<w;xx++){
    const i = (y*(w>>1)+xx)*1, v = (n[i]-0.5)*30;
    const o = (y*w+xx)*4;
    d[o]+=v; d[o+1]+=v*0.85; d[o+2]+=v*0.6;
  }
  x.putImageData(img,0,0);
  return c;
}

/* ───────────── 幕布：天鹅绒竖向绒毛 + 褶皱 ───────────── */
export function velvetTexture(w=1024,h=1024,base=[140,32,34],seed=11){
  const { c, x } = mk(w,h);
  x.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`; x.fillRect(0,0,w,h);

  /* 竖向绒毛：大量细短线 */
  const rnd = mulberry(seed);
  for(let i=0;i<w*7;i++){
    const px = rnd()*w, py = rnd()*h, len = 4+rnd()*20;
    const up = rnd()<0.5;
    x.globalAlpha = 0.05+rnd()*0.09;
    x.strokeStyle = up ? '#ff9a86' : '#2a0806';
    x.lineWidth = rnd()<0.85 ? 1 : 2;
    x.beginPath(); x.moveTo(px,py); x.lineTo(px+(rnd()-.5)*3, py+len); x.stroke();
  }
  x.globalAlpha = 1;

  /* 大褶皱：正弦带状明暗（这是绒布受光，不是渐变贴图） */
  const folds = 13;
  for(let f=0;f<folds;f++){
    const fx = (f+0.5)/folds*w;
    const wid = w/folds*0.62;
    for(let px=Math.max(0,fx-wid);px<Math.min(w,fx+wid);px++){
      const t = (px-fx)/wid;
      const shade = Math.cos(t*Math.PI*0.5);          // -1..1
      x.fillStyle = shade>0
        ? `rgba(255,150,120,${(shade*shade*0.20).toFixed(3)})`
        : `rgba(20,4,4,${(-shade*-shade*0.32).toFixed(3)})`;
      x.fillRect(px,0,1,h);
    }
  }
  /* 底摆金穗带 */
  x.fillStyle = '#c9962a'; x.fillRect(0,h-34,w,34);
  x.fillStyle = 'rgba(0,0,0,.28)'; x.fillRect(0,h-34,w,3);
  const rnd2 = mulberry(seed+3);
  for(let i=0;i<w/4;i++){
    x.fillStyle = rnd2()<.5 ? '#ffe08a' : '#a87a18';
    x.fillRect(i*4, h-28+rnd2()*3, 2, 24);
  }
  return c;
}

/* ───────────── 后墙：旧灰泥 + 砖缝 + 污渍 ───────────── */
export function wallTexture(w=1024,h=1024,seed=17){
  const { c, x } = mk(w,h);
  x.fillStyle = '#4a4258'; x.fillRect(0,0,w,h);
  const n = fbm(w,h,seed,5,0.55,2.2);
  const img = x.getImageData(0,0,w,h), d = img.data;
  const rnd = mulberry(seed+2);
  for(let i=0;i<w*h;i++){
    const v = (n[i]-0.5)*46;
    d[i*4  ] = Math.max(0,Math.min(255, d[i*4  ]+v));
    d[i*4+1] = Math.max(0,Math.min(255, d[i*4+1]+v*0.95));
    d[i*4+2] = Math.max(0,Math.min(255, d[i*4+2]+v*0.85));
  }
  x.putImageData(img,0,0);
  /* 砖缝 */
  x.strokeStyle = 'rgba(0,0,0,.34)'; x.lineWidth = 2;
  for(let r=0;r<16;r++){
    const y = r*h/16;
    x.beginPath(); x.moveTo(0,y); x.lineTo(w,y); x.stroke();
    const off = (r%2)? w/16 : 0;
    for(let k=0;k<8;k++){
      const bx = off + k*w/8;
      x.beginPath(); x.moveTo(bx, y); x.lineTo(bx, y+h/16); x.stroke();
    }
  }
  x.strokeStyle = 'rgba(255,240,210,.07)'; x.lineWidth = 1;
  for(let r=0;r<16;r++){ const y=r*h/16+2; x.beginPath(); x.moveTo(0,y); x.lineTo(w,y); x.stroke(); }
  /* 水渍 */
  for(let i=0;i<14;i++){
    const sx=rnd()*w, sy=rnd()*h, sr=30+rnd()*130;
    const g = x.createRadialGradient(sx,sy,0,sx,sy,sr);
    g.addColorStop(0,`rgba(20,14,10,${(0.06+rnd()*0.14).toFixed(3)})`);
    g.addColorStop(1,'rgba(0,0,0,0)');
    x.fillStyle=g; x.beginPath(); x.arc(sx,sy,sr,0,7); x.fill();
  }
  return c;
}

/* ───────────── 纸偶：带 alpha 的角色剪影 ───────────── */
export function dollTexture(drawFn, w=256, h=384){
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = false;
  drawFn(x, w, h);   // 传入 2D context
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/* ───────────── 气泡：纸片 + 折角（DOM 用，直接给 dataURL） ───────────── */
export function bubbleTexture(lines, who, kind, vw, vh){
  const S = 2;                        // 超采样，文字更锐
  const W = vw*S, H = vh*S;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');

  const edge = kind==='jump' ? '#a82b24' : kind==='crack' ? '#c9821e' : '#3e7d4e';
  const fill = kind==='jump' ? '#f8ded4' : kind==='crack' ? '#fdf0da' : '#eef6ec';
  const r = 8*S;
  /* 主体 */
  x.fillStyle = 'rgba(0,0,0,.45)';
  roundRect(x, 3*S, 3*S, W, H, r); x.fill();
  x.fillStyle = fill;
  roundRect(x, 0, 0, W, H, r); x.fill();
  /* 内高光边 */
  x.strokeStyle = 'rgba(255,255,255,.6)'; x.lineWidth = 1.4*S;
  roundRect(x, 1.4*S, 1.4*S, W-2.8*S, H-2.8*S, r-1.4*S); x.stroke();
  /* 描边 */
  x.strokeStyle = edge; x.lineWidth = 2*S;
  roundRect(x, S, S, W-2*S, H-2*S, r-S); x.stroke();

  /* 尾巴 */
  x.fillStyle = edge;
  x.beginPath();
  x.moveTo(14*S, H-2*S); x.lineTo(22*S, H-2*S); x.lineTo(12*S, H+10*S); x.closePath(); x.fill();
  x.fillStyle = fill;
  x.beginPath();
  x.moveTo(16*S, H-2*S); x.lineTo(20*S, H-2*S); x.lineTo(13.5*S, H+6*S); x.closePath(); x.fill();

  return c.toDataURL();
}
function roundRect(x, px, py, w, h, r){
  x.beginPath();
  x.moveTo(px+r,py);
  x.arcTo(px+w,py,px+w,py+h,r);
  x.arcTo(px+w,py+h,px,py+h,r);
  x.arcTo(px,py+h,px,py,r);
  x.arcTo(px,py,px+w,py,r);
  x.closePath();
}

/* 圆形柔光贴图（点光源 / 体积光锥用） */
export function glowTexture(size=128, power=2.2){
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d');
  const img = x.createImageData(size,size), d = img.data;
  const h = size/2;
  for(let y=0;y<size;y++) for(let xx=0;xx<size;xx++){
    const dx=(xx-h)/h, dy=(y-h)/h;
    const r = Math.sqrt(dx*dx+dy*dy);
    const a = Math.max(0, 1-r);
    const i = (y*size+xx)*4;
    d[i]=d[i+1]=d[i+2]=255;
    d[i+3] = Math.pow(a, power)*255;
  }
  x.putImageData(img,0,0);
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

/* 噪声贴图（后期颗粒 / 抖动） */
export function noiseTexture(size=256, seed=99){
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d');
  const img = x.createImageData(size,size), d = img.data;
  const rnd = mulberry(seed);
  for(let i=0;i<size*size;i++){
    const v = rnd()*255;
    d[i*4]=d[i*4+1]=d[i*4+2]=v; d[i*4+3]=255;
  }
  x.putImageData(img,0,0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  /* LinearFilter：唯一的消费方是后期颗粒 pass，n 被当作
     「柔软的尘埃团」低频采样（base = vUv*uRes/640），
     逐像素硬颗粒由 shader 里的 hash 负责，不需要 Nearest。 */
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}

