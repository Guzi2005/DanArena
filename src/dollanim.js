/* ═══════════════════════════════════════════════════════════
   角色帧动画 —— 加载 5 帧素材，按状态播放

   帧序（与用户提供的排布一致）：
     0 idle   默认站姿
     1 talk1  说话第一帧
     2 talk2  说话第二帧
     3 think  思考中
     4 bow    鞠躬（开幕 / 谢幕共用）

   为什么要自己实现而不用 THREE.AnimationMixer：
   素材是切好的离散 PNG，没有骨架。用 clip action 需要额外的
   数据管线，而这里只需要「哪一帧 + 什么速率」两个数。
   状态机是显式的，行为完全可预测 —— 教学工具里这比便利重要。

   帧切换的时序规则：
     · 说话时 talk1/talk2 交替，节奏跟气泡打字速度同步
     · 思考中 think 帧停住不动（配轻微左右摇摆，表示在转念头）
     · 鞠躬是一次性动作，播完停在这一帧（末尾状态就是收场）
   ═══════════════════════════════════════════════════════════ */
'use strict';

export const DOLL_FRAMES = ['idle', 'talk1', 'talk2', 'think', 'bow'];
const BASE = './assets/dolls/';

const cache = new Map();          // key -> THREE.Texture[]
const loading = new Map();        // key -> Promise

let THREE = null;
export function bindThree(t){ THREE = t; }

/* ── 加载：TextureLoader + Promise，一次性缓存 ── */
export function loadDoll(key, renderer){
  if(!THREE) return Promise.resolve([]);
  if(cache.has(key)) return Promise.resolve(cache.get(key));
  if(loading.has(key)) return loading.get(key);

  const p = new Promise(res => {
    const loader = new THREE.TextureLoader();
    let left = DOLL_FRAMES.length;
    const out = [];
    DOLL_FRAMES.forEach((f, i) => {
      loader.load(BASE + key + '_' + f + '.png', t => {
        t.colorSpace = THREE.SRGBColorSpace;
        /* 这批素材是高清插画，不是像素画 —— 用 LinearFilter 保持
           边缘柔和，NearestFilter 会把水彩笔触切出锯齿。 */
        t.magFilter = THREE.LinearFilter;
        t.minFilter = THREE.LinearMipmapLinearFilter;
        t.generateMipmaps = true;
        t.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
        out[i] = t;
        if(--left === 0){ cache.set(key, out); res(out); }
      }, undefined, () => {
        /* 某帧缺失时退化为占位纹理，其余帧照常播放，
           不能因为一张图 404 就让整个角色消失。 */
        out[i] = new THREE.Texture();
        out[i].image = { width: 4, height: 4 };
        out[i].needsUpdate = true;
        if(--left === 0){ cache.set(key, out); res(out); }
      });
    });
  });
  loading.set(key, p);
  return p;
}

export function dollReady(key){ return cache.has(key); }
export function dollTextures(key){ return cache.get(key) || []; }

export function preloadAll(keys, renderer){
  return Promise.all(keys.map(k => loadDoll(k, renderer)));
}

/* ═══════════════════════════════════════════════════════════
   单个纸偶的帧播放器
   ═══════════════════════════════════════════════════════════ */
export class DollAnim{
  constructor(key, frames, opts){
    this.key = key;
    this.frames = frames || [];         // Texture[]
    this.mode = 'idle';
    this.idx = -1;          // -1 = 尚未贴过任何帧，逼 update 必须换一次
    this.applied = -1;
    this.current = null;
    this.t = 0;
    /* talk 帧的交替周期（秒）。气泡打字机大约每秒 8~14 字，
       0.34s 一换正好跟得上"说一句换一次嘴形"的节奏。 */
    this.talkGap = opts && opts.talkGap || .34;
    this.onBowDone = (opts && opts.onBowDone) || null;
    /* bow 是一段动作而不是循环：记录是否已播完 */
    this.bowed = false;
  }

  get ready(){ return this.frames.length === DOLL_FRAMES.length; }

  setMode(m){
    if(m === this.mode) return;
    this.mode = m;
    this.t = 0;
    if(m === 'bow') this.bowed = false;
    /* 这里不动 applied —— 换模式本身不意味着换帧
       （think→talk 首帧都是 talk1）。让 update 统一决定。 */
  }

  /* 立即切到第 idx 帧（不推进时间）。
     改帧时顺带回报，调用方据此把贴图换上所有图层。 */
  apply(idx){
    if(!this.frames.length) return -1;
    const i = Math.max(0, Math.min(this.frames.length - 1, idx));
    this.idx = i;
    this.current = this.frames[i];
    return i;
  }

  update(dt, staticPose = false){
    if(!this.frames.length) return -1;
    this.t += dt;
    let want;
    switch(this.mode){
      case 'talk':
        want = !staticPose && (Math.floor(this.t / this.talkGap) % 2) ? 2 : 1;
        break;
      case 'think':
        want = 3;
        break;
      case 'bow':
        want = 4;
        break;
      default:                       // idle
        want = 0;
    }
    /* 只**报告**目标帧，不自己改 applied。
       换贴图要同时动本体/自阴影/面具三个图层的 map，
       那是渲染层的事，这里无权代劳。applied 由调用方在
       真正 swap 之后写回 —— 否则这里先写了 applied，
       调用方再比较 want !== applied 就永远不成立，贴图静默不换。 */
    return want;
  }

  /* 调用方确认已把第 i 帧贴上之后，回写已应用索引 */
  commit(i){ this.applied = i; }

  /* 说话结束后自然回到哪一帧 */
  settle(){
    if(this.mode === 'talk' || this.mode === 'think') this.setMode('idle');
  }
}
