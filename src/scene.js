/* ═══════════════════════════════════════════════════════════
   HD-2D 剧场场景
   正交相机 + 纸房子剖面几何 + 实时光照 + 体积光 + 泛光 + 景深
   ═══════════════════════════════════════════════════════════ */
import * as THREE from '../vendor/three.module.js';
import { EffectComposer } from '../vendor/jsm/postprocessing/EffectComposer.js';
import { RenderPass }     from '../vendor/jsm/postprocessing/RenderPass.js';
import { ShaderPass }     from '../vendor/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass }from '../vendor/jsm/postprocessing/UnrealBloomPass.js';
import { BokehPass }      from '../vendor/jsm/postprocessing/BokehPass.js';
import { OutputPass }     from '../vendor/jsm/postprocessing/OutputPass.js';
import * as TEX from './textures.js';
import { paintSprite, spriteRows, GW, GH } from './sprite.js';
import { DollAnim, loadDoll, dollTextures, bindThree, preloadAll, DOLL_FRAMES } from './dollanim.js';

/* 切帧顿挫的**帧数**长度。
   为什么不用秒：掉帧时 raw 动辄 0.5~1.2 秒（headless 软渲染只有 6 FPS），
   若按时间衰减，`popT` 在注入的同一帧就被减到负数，顿挫根本来不及显示。
   顿挫是「几个瞬间的表演」，用帧数才与帧率无关 —— 无论跑 6 FPS
   还是 120 FPS，观众看到的都是同样弹几下。 */
const POP_FRAMES = 9;

bindThree(THREE);

/* 颜色明暗调整（供纸偶绘制用） */
function shade(hex, amt){
  const n = parseInt(hex.slice(1), 16);
  let r = (n>>16)&255, g = (n>>8)&255, b = n&255;
  if(amt > 0){ r += (255-r)*amt; g += (255-g)*amt; b += (255-b)*amt; }
  else { r *= (1+amt); g *= (1+amt); b *= (1+amt); }
  const cl = v => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + ((1<<24) + (cl(r)<<16) + (cl(g)<<8) + cl(b)).toString(16).slice(1);
}

export const STAGE = { w: 20, d: 11, h: 12 };

export class Theatre{
  constructor(container){
    this.container = container;
    this.portrait = window.matchMedia('(orientation: portrait)');
    this.clock = new THREE.Clock();
    this.actors = [];
    this.fx = [];
    this.build();
  }

  /* ══════════ 构建 ══════════ */
  build(){
    /* ── 抗锯齿与像素比：两处「花了钱没买到东西」 ──
       · antialias:true 在这里是纯浪费。画面全程走 EffectComposer，
         最后一趟是把全屏 quad 写进默认帧缓冲 —— 全屏 quad 没有多边形
         边缘，MSAA 一个像素都帮不上。去掉它零视觉变化。
       · setPixelRatio 直接决定后期链路的缓冲尺寸：composer 的
         renderTarget = CSS 尺寸 × pixelRatio。dpr=2 时一个 1280×720
         的窗口要按 2560×1440 跑 bloom + bokeh + 颗粒，实测帧时间是
         dpr=1 的 7.1 倍（2601ms vs 364ms，软件渲染下测的，看的是
         倍数不是绝对值）。场景本身只有 122 个 draw call / 1.04 万
         三角形 —— 瓶颈全在填充率，不在几何。
         压到 1.5：像素数降到原来的约 56%（(1.5/2)²），纸纹 + 颗粒 +
         泛光本来就柔，这点软化基本看不出来。 */
    const renderer = new THREE.WebGLRenderer({ antialias:false, powerPreference:'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.88;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0b0812');
    scene.fog = new THREE.Fog('#0d0a18', 16, 40);
    this.scene = scene;

    /* 正交相机 —— HD-2D 的核心：无透视变形，保留手绘感 */
    const aspect = 16/9;
    this.camH = 10.4;
    this.cam = new THREE.OrthographicCamera(
      -this.camH*aspect/2, this.camH*aspect/2, this.camH/2, -this.camH/2, -60, 120
    );
    this.cam.position.set(0, 4.4, 22);
    this.cam.lookAt(0, 3.2, 0);
    this.baseCamY = 4.4;
    scene.add(this.cam);

    /* 用户点名：纸偶不做「裂开/崩解」的恐怖化视觉（裂纹贴图、
       面具滑落、泛红渗血都撤了），判定冲击只保留动效反馈 ——
       压扁、倾晃、顿挫与一记光脉冲。见 update() 内的说明。 */

    this.buildLights();
    this.buildHouse();
    this.buildAtmosphere();
    this.buildComposer();
    this.resize();
    addEventListener('resize', () => {
      if(this.container.clientWidth) this.resize();
    });
  }

  /* ══════════ 光照：HD-2D 的灵魂 ══════════ */
  buildLights(){
    const s = this.scene;

    /* 环境：极暗的冷色底，避免死黑 */
    s.add(new THREE.AmbientLight('#39456b', 0.72));
    const hemi = new THREE.HemisphereLight('#4a5a8a', '#241a12', 0.42);
    s.add(hemi);

    /* 主光：舞台顶部聚光（暖），投射阴影 */
    const key = new THREE.SpotLight('#ffd9a0', 150, 46, Math.PI*0.34, 0.62, 1.7);
    key.position.set(0.5, 14.0, 10.5);
    key.target.position.set(0, 1.8, 0.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048,2048);
    key.shadow.camera.near = 3; key.shadow.camera.far = 44;
    key.shadow.bias = -0.0016;
    key.shadow.radius = 3;
    s.add(key, key.target);
    this.key = key;

    /* 副光：侧逆光，勾纸偶轮廓（HD-2D 标志性的 rim light） */
    const rim = new THREE.DirectionalLight('#8fb4ff', 2.0);
    rim.position.set(-13, 7, -7);
    s.add(rim);
    this.rim = rim;

    /* 暖侧光，压住右方 */
    const fill = new THREE.DirectionalLight('#ffb070', 0.85);
    fill.position.set(12, 5, 6);
    s.add(fill);
    this.fill = fill;

    /* 窗光：后墙的冷光斑 */
    const win = new THREE.PointLight('#7fb0d8', 46, 26, 2.0);
    win.position.set(0, 5.2, -9.4);
    s.add(win);

    /* 脚灯：底部上照，让纸偶下摆有细节 */
    const foot = new THREE.PointLight('#ffb86a', 22, 20, 2.2);
    foot.position.set(0, -0.6, 8.4);
    s.add(foot);
    this.foot = foot;

    /* ── 选中聚光灯 ──
       有一名角色被选中时：全场压暗，只给他一束窄角暖光。
       这是「聚焦」的物理表达，比单纯描边有效得多。

       灯位刻意放在角色身前（z + 3.4）：追光要打在角色**正面**，
       放身后的话角色只剩一道逆光剪影，看不清表情。 */
    const sel = new THREE.SpotLight('#ffe9bc', 0, 24, Math.PI*0.20, 0.68, 1.6);
    sel.position.set(0, 13.0, 6.0);
    sel.target.position.set(0, 1.6, 2.0);
    s.add(sel, sel.target);
    this.selLight = sel;

    /* ── 前景追光的**可见光锥** ──
       上面那盏 selLight 只提供照明，屏幕上看不见光路 ——
       背景那三道体积光锥是唯一「看得见的光」，于是选中态在
       视觉上完全落空：全场一暗，观众并不知道光落在了谁身上。

       这里补一束会跟着走的锥体：轴心锁在被选中者的 x，
       z 比背景三道（z=2.0）更靠前，读起来就是「一道更近的
       追光从观众席方向打过来」，与真实的剧场追光一致。

       复用 buildAtmosphere 的 coneMaterial，不另写一份着色器：
       两套噪声/遮罩一旦分叉，尘粒就会在某一束里失效。 */
    const FR = { h: 11.0, rTop: .38, rBot: 1.62 };
    const selCone = new THREE.Mesh(
      new THREE.CylinderGeometry(FR.rTop, FR.rBot, FR.h, 32, 1, true),
      this.coneMaterial('#ffe6bc', 0, 0)
    );
    /* z 由 update() 每帧跟着被选中者走（见下）。初始给 2.0，
       与背景三道同层，避免第一帧突然在角色身前糊一片。 */
    selCone.position.set(0, FR.h/2, 2.0);
    selCone.renderOrder = 6;
    /* selCone 要压在纸偶之前（z 更大、renderOrder 更高），
       但深度测试仍开着 —— 角色走进光锥时会被正确遮挡，
       光柱不会盖住角色的脸。 */
    selCone.material.uniforms.uH.value    = FR.h;
    selCone.material.uniforms.uRTop.value = FR.rTop;
    selCone.material.uniforms.uRBot.value = FR.rBot;
    selCone.material.uniforms.uAxisX.value = 0;
    selCone.userData = { h:FR.h, rTop:FR.rTop, rBot:FR.rBot, strength0: 0 };
    s.add(selCone);
    this.selCone = selCone;
    /* 扬尘要在这束追光里也显形，尺寸与光锥一致 */
    this.selConeSpec = { x:0, z:2.0, h:FR.h, rTop:FR.rTop, rBot:FR.rBot, on:false };

    /* 选中者的地面光圈（贴在地板上的亮环） */
    const poolMat = new THREE.MeshBasicMaterial({
      color:'#ffe0a8', transparent:true, opacity:0,
      blending:THREE.AdditiveBlending, depthWrite:false
    });
    const pool = new THREE.Mesh(new THREE.CircleGeometry(1.7, 40), poolMat);
    pool.rotation.x = -Math.PI/2;
    pool.position.set(0, 0.04, 2.0);
    pool.renderOrder = 4;
    s.add(pool);
    this.selPool = pool;
  }

  /* 把聚光灯移到指定角色身上；传 null 表示取消聚焦 */
  focusOn(actor){
    if(!actor){
      this.selLight.intensity = 0;
      this.selPool.material.opacity = 0;
      this._focus = null;
      return;
    }
    this._focus = actor;
    this.selLight.target.position.set(actor.grp.position.x, 1.5, actor.grp.position.z);
    this.selLight.position.set(actor.grp.position.x + 0.6, 12.5, actor.grp.position.z + 3.4);
    this.selPool.position.set(actor.grp.position.x, 0.04, actor.grp.position.z);
  }

  /* ══════════ 纸房子 ══════════ */
  buildHouse(){
    const g = new THREE.Group();
    this.house = g;
    this.scene.add(g);

    const W = STAGE.w, D = STAGE.d, H = STAGE.h;

    /* ── 后墙（带窗洞与书架的纸板） ── */
    const wallTex = TEX.tex(TEX.wallTexture(1024,1024,17), 2, 1.2);
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(W+8, H),
      new THREE.MeshStandardMaterial({ map:wallTex, roughness:.95, metalness:0 })
    );
    back.position.set(0, H/2-0.5, -D/2-0.4);
    back.receiveShadow = true;
    g.add(back);

    /* 后墙贴纸：窗 */
    const winTex = TEX.tex(TEX.paperTexture(256,[150,190,210],31,0.7),1,1);
    const winFrame = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 4.0),
      new THREE.MeshStandardMaterial({ map:winTex, roughness:.25, metalness:.05,
        emissive:'#2b4a5e', emissiveIntensity:.55 })
    );
    winFrame.position.set(0, 6.4, -D/2-0.32);
    g.add(winFrame);
    /* 窗棂 */
    const mull = new THREE.MeshStandardMaterial({ color:'#241c30', roughness:.8 });
    for(const [w,h,x,y] of [[0.16,4.0,0,6.4],[4.6,0.16,0,6.4]]){
      const m = new THREE.Mesh(new THREE.BoxGeometry(w,h,0.14), mull);
      m.position.set(x, y, -D/2-0.22); g.add(m);
    }
    /* 窗框 */
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(5.1, 4.5, 0.2),
      new THREE.MeshStandardMaterial({ color:'#3a2f4e', roughness:.85 })
    );
    frame.position.set(0, 6.4, -D/2-0.36);
    frame.castShadow = true;
    g.add(frame);
    const inner = new THREE.Mesh(
      new THREE.BoxGeometry(4.5, 3.9, 0.1),
      new THREE.MeshStandardMaterial({ color:'#3a2f4e', roughness:.85 })
    );
    inner.position.set(0, 6.4, -D/2-0.24);
    g.add(inner);

    /* 书架剪影（真几何，有厚度与投影） */
    const shelfMat = new THREE.MeshStandardMaterial({ color:'#2a2036', roughness:.9 });
    const bookCols = ['#7a5a3a','#4f6b5e','#8a7048','#6a4550','#5a6b7c','#7a6a4a'];
    [-1,1].forEach(side => {
      const bx = side*7.0;
      const sh = new THREE.Mesh(new THREE.BoxGeometry(3.0,4.6,0.5), shelfMat);
      sh.position.set(bx, 2.4, -D/2+0.2); sh.castShadow=true; sh.receiveShadow=true;
      g.add(sh);
      for(let row=0;row<3;row++){
        const board = new THREE.Mesh(new THREE.BoxGeometry(2.8,0.12,0.42), shelfMat);
        board.position.set(bx, 0.9+row*1.35, -D/2+0.28);
        g.add(board);
        for(let i=0;i<9;i++){
          const bh = 0.62 + ((i+row)%3)*0.12;
          const bk = new THREE.Mesh(
            new THREE.BoxGeometry(0.22, bh, 0.3),
            new THREE.MeshStandardMaterial({ color:bookCols[(i+row)%6], roughness:.85 })
          );
          bk.position.set(bx-1.2+i*0.3, 0.96+row*1.35+bh/2, -D/2+0.3);
          bk.castShadow = true;
          g.add(bk);
        }
      }
    });

    /* ── 地板 ── */
    const woodTex = TEX.tex(TEX.woodTexture(1024,1024,3), 2.6, 2.2);
    woodTex.anisotropy = 16;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(W+18, D+16),
      new THREE.MeshStandardMaterial({ map:woodTex, roughness:.62, metalness:.04 })
    );
    floor.rotation.x = -Math.PI/2;
    floor.position.set(0, 0, 2.4);
    floor.receiveShadow = true;
    g.add(floor);

    /* 舞台前沿：厚纸板台唇 */
    const apron = new THREE.Mesh(
      new THREE.BoxGeometry(W+14, 2.2, 0.5),
      new THREE.MeshStandardMaterial({ color:'#4a3220', roughness:.8 })
    );
    apron.position.set(0, -1.2, D/2+7.0);
    apron.castShadow = true; apron.receiveShadow = true;
    g.add(apron);

    /* 地毯：拼贴布块（无渐变，靠纹理） */
    const rugTex = TEX.tex(TEX.paperTexture(512,[150,44,44],23,1.4), 3, 2);
    const rug = new THREE.Mesh(
      new THREE.CircleGeometry(6.0, 48),
      new THREE.MeshStandardMaterial({ map:rugTex, roughness:.94 })
    );
    rug.rotation.x = -Math.PI/2;
    rug.scale.set(1, 0.62, 1);
    rug.position.set(0, 0.03, 1.4);
    rug.receiveShadow = true;
    g.add(rug);
    /* 地毯描边 */
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(5.2, 5.6, 48),
      new THREE.MeshStandardMaterial({ color:'#c9962a', roughness:.6, metalness:.2 })
    );
    ring.rotation.x = -Math.PI/2;
    ring.scale.set(1,0.62,1);
    ring.position.set(0, 0.05, 1.4);
    g.add(ring);

    /* ── 侧墙（左右折板，造剖面感） ── */
    const sideMat = new THREE.MeshStandardMaterial({
      map: TEX.tex(TEX.paperTexture(512,[86,72,104],41,1.1), 1, 1.6),
      roughness:.95, side:THREE.DoubleSide
    });
    [-1,1].forEach(side => {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(D+4, H), sideMat);
      wall.position.set(side*(W/2+1.1), H/2-0.5, 0.3);
      wall.rotation.y = side * -0.42;
      wall.receiveShadow = true;
      g.add(wall);
    });
    /* 侧墙上场门框 */
    [-1,1].forEach(side => {
      const fr = new THREE.Mesh(
        new THREE.BoxGeometry(0.3,5.2,2.6),
        new THREE.MeshStandardMaterial({ color:'#241c30', roughness:.9 })
      );
      fr.position.set(side*(W/2+0.4), 2.6, -2.6);
      fr.rotation.y = side*-0.42;
      g.add(fr);
    });

    /* ── 台口：拱门 + 立柱 + 檐口（HD-2D 常见的前景遮挡框） ── */
    this.buildProscenium(g, W, H, D);

    /* ── 幕布 ── */
    this.buildCurtain(g, W, H, D);

    /* ══ HD-2D 景深分层 ══
       参考素材里的建筑是分层贴图，天然有前中后景。
       这里显式造三层：远景（后墙/窗/书架）→ 中景（纸偶）→ 近景（台口摆件/观众剪影）
       近景会被景深虚化，与中景纸偶形成层次。 */

    /* ── 远景加深：后墙外再压一层雾墙，拉开纵深 ── */
    const hazeMat = new THREE.MeshBasicMaterial({
      color:'#2a2440', transparent:true, opacity:.55, depthWrite:false
    });
    const haze = new THREE.Mesh(new THREE.PlaneGeometry(W+10, H), hazeMat);
    haze.position.set(0, H/2-0.5, -D/2-1.4);
    haze.renderOrder = 1;
    g.add(haze);

    /* ── 背景细节：一层层立着的纸片 + 吊线 + 墙上的旧戏单 ── */
    this.buildBackdrop(g, W, H, D);

    /* ── 中景两侧：立柱（已有）+ 追加悬挂的旧式壁灯 ── */
    [-1,1].forEach(side => {
      const sconce = new THREE.Group();
      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(0.12, 0.9, 0.12),
        new THREE.MeshStandardMaterial({ color:'#7a5610', roughness:.4, metalness:.7 })
      );
      arm.position.y = -0.45; sconce.add(arm);
      const shade = new THREE.Mesh(
        new THREE.ConeGeometry(0.42, 0.5, 8, 1, true),
        new THREE.MeshStandardMaterial({
          color:'#e8b23a', roughness:.35, metalness:.6, side:THREE.DoubleSide,
          emissive:'#3a2a08', emissiveIntensity:.6
        })
      );
      shade.position.y = 0.05; sconce.add(shade);
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.10, 8, 6),
        new THREE.MeshStandardMaterial({ color:'#ffe0a8', emissive:'#ffb050', emissiveIntensity:2.2 })
      );
      bulb.position.y = -0.12; sconce.add(bulb);
      const pl = new THREE.PointLight('#ffb060', 9, 8, 2.1);
      pl.position.y = -0.2; sconce.add(pl);
      sconce.position.set(side*(W/2-0.9), 5.4, -D/2+1.1);
      g.add(sconce);
    });

    /* ── 近景：台口两侧的观众剪影（虚焦，增强纵深） ── */
    const silMat = new THREE.MeshStandardMaterial({
      color:'#0e0a16', roughness:1, metalness:0
    });
    const silH = [
      /* 头 */
      [0.42,0.42,0.30], [0.36,0.30,0.34], [0.30,0.26,0.30],
      [0.44,0.36,0.32], [0.34,0.32,0.32], [0.40,0.38,0.30],
      [0.36,0.28,0.34], [0.32,0.34,0.32], [0.38,0.30,0.32],
      [0.34,0.36,0.32],
    ];
    /* 每侧 5 个高低错落的观众，靠近镜头 */
    [-1,1].forEach(side => {
      for(let k=0;k<5;k++){
        const h = silH[(k*3+ (side>0?1:0)) % silH.length];
        const head = new THREE.Mesh(new THREE.SphereGeometry(h[0], 10, 8), silMat);
        head.position.set(0, h[2], 0);
        const shoulder = new THREE.Mesh(
          new THREE.CapsuleGeometry(h[1], h[2]*1.5, 4, 8), silMat);
        shoulder.position.set(0, -h[2]*0.5 - h[1]*0.7, 0);
        const gSil = new THREE.Group();
        gSil.add(head, shoulder);
        const z = D/2 + 2.6 + k*0.85;              // 越靠镜头越大
        gSil.position.set(side*(W/2 + 0.6 + k*0.5), h[2] + h[1]*1.5, z);
        gSil.scale.setScalar(0.9 + k*0.22);
        g.add(gSil);
      }
    });

    /* ── 灯具（吊在台口上，会随音乐轻微摆动） ── */
    this.lamps = [];
    for(let i=0;i<5;i++){
      const lx = -7 + i*3.5;
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(.34,.46,.7,12),
        new THREE.MeshStandardMaterial({ color:'#1e1828', roughness:.5, metalness:.5 })
      );
      body.position.set(lx, H-2.1, D/2-0.2);
      body.rotation.x = 0.5;
      g.add(body);
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(.19,12,10),
        new THREE.MeshStandardMaterial({ color:'#ffe0a8', emissive:'#ffc060', emissiveIntensity:1.6 })
      );
      bulb.position.set(lx, H-2.48, D/2-0.05);
      g.add(bulb);
      this.lamps.push({ body, bulb, phase:i*1.1, baseY:H-2.1, baseZ:D/2-0.2 });
    }
  }

  /* ══════════ 背景：一层天鹅绒底幕 ══════════
     盒子剧场最认得出的背景，就是挂在后墙前那一整幅天鹅绒幕布 ——
     深红、竖褶、底下压一道金穗，顶上一排檐幕把它吊起来。

     之前试过「远山 + 杉树 + 屋脊」三层豆付干似的纸片剪影：
     灯一压暗就糊成一团，观众读不出那是景还是噪点。
     幕布不用解释自己——一眼就是戏台，纵深交给台上的纸偶去造。

     三条硬分寸：
       · 压在后墙物件（书架前沿 -D/2+0.45）**之前**，否则露半截像破洞；
       · 褶皱打进顶点而不是靠贴图 —— 贴图上的明暗是死的，
         真几何才会随灯的角度起伏；
       · 底色比前台大幕再暗一档（104,22,30 vs 140,32,34），
         它抢了台上的纸偶就是失败。 */
  buildBackdrop(g, W, H, D){
    const Z  = -D/2 + 0.75;          /* 底幕所在深度 */
    const ZV = Z + 0.30;             /* 檐幕（挂在底幕之前） */
    const bw = W + 8.6, bh = H + 1.2;

    /* ── 底幕本体 ── */
    const velTex = TEX.tex(TEX.velvetTexture(1024,1024,[104,22,30],7), 3.4, 1);
    const geo = new THREE.PlaneGeometry(bw, bh, 108, 10);
    const pos = geo.attributes.position;
    for(let i=0;i<pos.count;i++){
      const x = pos.getX(i), y = pos.getY(i);
      const drop = (bh/2 - y) / bh;               /* 0 顶 1 底 */
      const amp  = 0.10 + drop*0.34;              /* 挂在杆上收着，往下越垂越开 */
      pos.setZ(i, Math.sin(x*0.92)*amp
                 + Math.sin(x*2.35 + 1.1)*amp*0.34
                 + Math.sin(x*4.70 + 0.5)*amp*0.11);
    }
    geo.computeVertexNormals();
    const drape = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      map:velTex, roughness:.96, metalness:0, side:THREE.DoubleSide
    }));
    drape.position.set(0, bh/2 - 0.9, Z);
    drape.receiveShadow = true;
    g.add(drape);
    this.backdrop = drape;

    /* ── 檐幕：把底幕吊起来的那一排垂幔 ── */
    const goldMat = new THREE.MeshStandardMaterial({
      color:'#c9962a', roughness:.42, metalness:.72,
      emissive:'#3a2608', emissiveIntensity:.30
    });
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.10,0.10,bw,10), goldMat);
    rod.rotation.z = Math.PI/2;
    rod.position.set(0, H - 0.9, ZV);
    g.add(rod);

    const swagMat = new THREE.MeshStandardMaterial({
      map: TEX.tex(TEX.velvetTexture(512,512,[128,30,40],23), 1, 1),
      roughness:.96, metalness:0, side:THREE.DoubleSide
    });
    const N = 8, sw = bw/N, hSide = 1.15, hCen = 2.70, A = 0.62;
    const botAt = (u, v) => {
      const hh = hSide + (hCen - hSide)*Math.sin(Math.PI*u);
      const bulge = A*Math.sin(Math.PI*u)*(0.30 + 0.70*v)
                  + Math.sin(u*Math.PI*7.3)*0.035*v;
      return new THREE.Vector3(-sw/2 + sw*u, -hh*v, bulge);
    };
    for(let i=0;i<N;i++){
      const cx = -bw/2 + sw*(i + 0.5);
      const panel = new THREE.PlaneGeometry(sw, 1, 26, 12);
      const pp = panel.attributes.position;
      for(let k=0;k<pp.count;k++){
        const u = (pp.getX(k) + sw/2)/sw, v = 0.5 - pp.getY(k);   /* v: 0 顶 1 底 */
        const p = botAt(u, v);
        pp.setY(k, p.y); pp.setZ(k, p.z);
      }
      panel.computeVertexNormals();
      const pm = new THREE.Mesh(panel, swagMat);
      pm.position.set(cx, H - 0.95, ZV);
      g.add(pm);

      /* 金穗：沿着这一幅的下缘走一道细管 */
      const edge = [];
      for(let k=0;k<=24;k++) edge.push(botAt(k/24, 1));
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(edge), 40, 0.055, 6, false),
        goldMat
      );
      tube.position.set(cx, H - 0.95, ZV);
      g.add(tube);

      /* 两个系点上各垂一颗穗子 */
      [-1,1].forEach(sd => {
        const tas = new THREE.Group();
        const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.02,0.02,0.30,5), goldMat);
        cord.position.y = -0.15; tas.add(cord);
        const knot = new THREE.Mesh(new THREE.ConeGeometry(0.15,0.42,8), goldMat);
        knot.position.y = -0.50; knot.rotation.x = Math.PI; tas.add(knot);
        tas.position.set(cx + sd*sw/2, H - 0.95 - hSide, ZV + A*0.10);
        g.add(tas);
      });
    }

    /* 贴在幕布上的旧戏单：上次演完随手钉的，一直没撕。
       压得暗、还歪着 —— 只让人觉得「那儿贴着张纸」，不去读它写了什么。 */
    const billTex = TEX.tex(TEX.paperTexture(256,[186,168,132],61,1.2), 1, 1);
    [[-9.0, 3.2, -.07], [9.0, 2.6, .05]].forEach(([x, y, rot]) => {
      const b = new THREE.Mesh(
        new THREE.PlaneGeometry(1.7, 2.5),
        new THREE.MeshStandardMaterial({ map:billTex, color:'#6a5a44', roughness:.95,
                                         transparent:true, opacity:.62 })
      );
      b.position.set(x, y, Z + 0.62);
      b.rotation.z = rot;
      g.add(b);
    });
  }

  buildProscenium(g, W, H, D){
    const goldMat = new THREE.MeshStandardMaterial({
      map: TEX.tex(TEX.paperTexture(256,[212,160,48],5,0.9), 1, 3),
      color:'#ffffff', roughness:.34, metalness:.62
    });
    const goldDark = new THREE.MeshStandardMaterial({ color:'#7a5610', roughness:.4, metalness:.7 });

    /* 顶梁 */
    const beam = new THREE.Mesh(new THREE.BoxGeometry(W+4.6, 1.5, 0.7), goldMat);
    beam.position.set(0, H-1.1, D/2+0.6);
    beam.castShadow = true;
    g.add(beam);

    /* 扇贝壳檐饰（半圆排列，HD-2D 的招牌装饰） */
    const shellGeo = new THREE.CylinderGeometry(.62,.62,.42,18,1,false,0,Math.PI);
    for(let i=0;i<15;i++){
      const sx = -(W+3.4)/2 + (i+.5)*((W+3.4)/15);
      const sh = new THREE.Mesh(shellGeo, goldMat);
      sh.rotation.set(0,0,Math.PI);
      sh.position.set(sx, H-1.82, D/2+0.72);
      sh.castShadow = true;
      g.add(sh);
    }
    /* 檐齿 */
    const dentil = new THREE.BoxGeometry(0.34,0.44,0.5);
    for(let i=0;i<27;i++){
      const dx = -(W+4.2)/2 + i*((W+4.2)/27);
      const dm = new THREE.Mesh(dentil, goldDark);
      dm.position.set(dx, H-2.3, D/2+0.66);
      g.add(dm);
    }

    /* 立柱 */
    [-1,1].forEach(side => {
      const col = new THREE.Mesh(new THREE.BoxGeometry(1.15, H+1, 0.8), goldMat);
      col.position.set(side*(W/2+1.2), (H+1)/2-0.9, D/2+0.7);
      col.castShadow = true;
      g.add(col);
      /* 柱头 */
      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.7,0.6,1.1), goldMat);
      cap.position.set(side*(W/2+1.2), H-1.3, D/2+0.7);
      g.add(cap);
      /* 柱础 */
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.8,0.7,1.2), goldDark);
      base.position.set(side*(W/2+1.2), -0.6, D/2+0.7);
      g.add(base);
    });

    /* 顶部铭牌 */
    const plaqueTex = TEX.tex(TEX.paperTexture(256,[43,36,56],13,0.8),2,1);
    const plaque = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6,1.1),
      new THREE.MeshStandardMaterial({ map:plaqueTex, roughness:.6,
        emissive:'#3a2a10', emissiveIntensity:.4 })
    );
    plaque.position.set(0, H-1.2, D/2+1.0);
    g.add(plaque);
    const plaqueFrame = new THREE.Mesh(
      new THREE.BoxGeometry(5.0,1.4,0.2),
      new THREE.MeshStandardMaterial({ color:'#c9962a', roughness:.3, metalness:.7 })
    );
    plaqueFrame.position.set(0, H-1.2, D/2+0.94);
    g.add(plaqueFrame);
  }

  buildCurtain(g, W, H, D){
    const velTex = TEX.tex(TEX.velvetTexture(1024,1024,[140,32,34],11), 2.4, 1.6);
    const mat = new THREE.MeshStandardMaterial({
      map:velTex, roughness:.94, metalness:0, side:THREE.DoubleSide
    });
    this.curtains = [];
    /* 幕布比台口宽 —— 闭合时必须能完全盖住画面中央，
       否则「闭幕」只是表演区变窄，看着像没关。 */
    const CW = W * 0.70;
    [-1,1].forEach(side => {
      const geo = new THREE.PlaneGeometry(CW, H + 2, 40, 1);
      /* 真几何褶皱打进顶点：三种频率叠加，避免看出规律 */
      const pos = geo.attributes.position;
      for(let i=0;i<pos.count;i++){
        const x = pos.getX(i), y = pos.getY(i);
        pos.setZ(i, Math.sin(x*1.3)*0.30 + Math.sin(x*0.55+1.3)*0.20
                   + Math.sin(x*2.7+0.4)*0.09);
        /* 下摆略收，模拟垂坠 */
        pos.setX(i, x * (1 - Math.max(0,(y+H/2)/(H+2)) * 0.10));
      }
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat);
      /* 初始位置 = update 里的 openX（幕布全开时的中心） */
      m.position.set(side*(CW*0.5 - 0.6), (H+1)/2 - 1.2, D/2 - 0.9);
      m.castShadow = true; m.receiveShadow = true;
      g.add(m);
      this.curtains.push(m);

      /* 幕布金穗边（闭合时底部一道金线，强调「关上了」） */
      const hem = new THREE.Mesh(
        new THREE.BoxGeometry(CW*0.98, 0.30, 0.22),
        new THREE.MeshStandardMaterial({
          color:'#c9962a', roughness:.42, metalness:.72,
          emissive:'#3a2608', emissiveIntensity:.35
        })
      );
      hem.position.set(0, -(H+2)/2 + 0.28, 0.16);
      m.add(hem);
      this.curtains.push(hem);
      hem.userData.isHem = true;
    });

    /* 幕布开合量：0 = 全开（收进台口两侧），1 = 全闭（遮住整个台口） */
    this.curtainOpen = 0;
    this.stageLit = 1;   // 舞台照明（与 DOM 幕布同步）
    this.curtainHem = this.curtains.filter(c => c.userData.isHem);
    /* 存到实例上供 update 阶段定位用（STAGE 是不含幕布尺寸的静态常量） */
    this.curtainW = CW; this.curtainH = H + 2;
  }

  /* ══════════ 大气：体积光 + 聚光扬尘 ══════════ */
  /* 体积光锥的自定义着色器
   * ─────────────────────────────────────────────────────────
   * 为什么不用现成的 MeshBasicMaterial：
   *   纯色锥体 + 固定 opacity 只能表达「这里有一团空气」，
   *   表达不了「光柱里有雾在动」。剧场感恰恰来自后者 ——
   *   真实的烟尘在光束里是能看见翻滚的。
   *
   * 遮罩为什么必须用「世界 x 偏移」而不是「局部半径」：
   *   CylinderGeometry 是**开口薄壳**，壳上每个片元的
   *   length(position.xz) 恒等于该高度的最大半径。拿它算
   *   归一化半径比 r，r 永远是 1.0 → smoothstep 恒为 1 →
   *   cone 恒为 0 → discard 把每个片元都丢掉，光柱根本不出现。
   *   （这个 bug 很隐蔽：GLSL 编译通过、无 JS 报错，只是光柱没了。）
   *
   *   正确做法：正交相机沿 -z 看，屏幕上的水平偏移就等于
   *   世界 x 减去锥轴 x。用它除以该高度允许的半宽，
   *   得到的 r 才真正表达「离光柱中线多远」，锥外 r>1 淡出。
   *
   * 噪声采样：
   *   用**世界坐标**而不是局部坐标 —— 局部坐标会把三道锥的
   *   噪声各自锁在锥心附近，看着像三团独立的雾；世界坐标
   *   让噪声横跨整个舞台，纵向流动才是「一束光里的雾」。
   *
   * 为什么必须写在片元里而不是顶点里：
   *   噪声要逐像素才像雾。顶点插值会把 8×1 的柱面网格拉成
   *   明显的条带棱角。
   */
  coneMaterial(color, strength, axisX){
    return new THREE.ShaderMaterial({
      uniforms:{
        uTime:{ value: 0 },
        uColor:{ value: new THREE.Color(color) },
        uStrength:{ value: strength },
        /* 噪声两层的采样比例：低频给大团翻滚，高频给细碎颗粒。
           改用世界坐标后，采样尺度要调小 —— 0.55 放在
           12 单位高的锥里，噪声团直径接近 2 个单位，
           三道锥叠起来连成一片糊，看不出是「雾在动」。 */
        uScaleA:{ value: 0.30 },
        uScaleB:{ value: 1.1 },
        uSpeed:{ value: 0.16 },
        /* 锥壁淡出的软硬。0.72 ≈ 离中线 72% 半宽处才开始淡出，
           边缘收得比较紧，三角轮廓才认得出来。
           早先 0.55 淡出区太宽，锥与锥之间没有黑。 */
        uEdge:{ value: 0.72 },
        /* 锥体实际尺寸 + 轴心世界坐标：从 JS 侧按
           CylinderGeometry 的参数传入，遮罩必须跟着几何体走，
           不能在 shader 里另写一套 */
        uH:{ value: 12.0 },
        uRTop:{ value: 0.5 },
        uRBot:{ value: 2.1 },
        uAxisX:{ value: axisX },
      },
      vertexShader:`
        varying vec3 vWorld;
        void main(){
          /* 传世界坐标：遮罩与噪声都要在舞台坐标系里算 */
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader:`
        uniform float uTime, uStrength, uScaleA, uScaleB, uSpeed, uEdge;
        uniform float uH, uRTop, uRBot, uAxisX;
        uniform vec3  uColor;
        varying vec3  vWorld;

        /* 三维值噪声：8 个角点做 hash + 三线性插值。
           比采样贴图便宜，且不需要额外贴图与 UV 通道。 */
        float hash(vec3 p){
          p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float vnoise(vec3 x){
          vec3 i = floor(x), f = fract(x);
          f = f * f * (3.0 - 2.0 * f);          // smoothstep 插值
          return mix(
            mix(mix(hash(i+vec3(0,0,0)), hash(i+vec3(1,0,0)), f.x),
                mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
            mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x),
                mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z);
        }

        void main(){
          /* 纵向位置：世界 y 从 0（台面）到 uH（灯口）。
             不用局部 y —— 锥体被 rotation.z 微微转过，
             局部坐标会跟着歪，世界坐标才是舞台上真实的落点。 */
          float ay = clamp(vWorld.y / uH, 0.0, 1.0);

          /* 该高度允许的半宽：底宽顶窄的线性插值 */
          float rMax = mix(uRBot, uRTop, ay);

          /* 离光柱中线的水平距离（世界 x 方向）。
             正交相机沿 -z 看，屏幕水平偏移就等于世界 x 偏移。
             这一步不能用 length(position.xz) —— 开口薄壳上
             那个值恒等于 rMax，r 会永远是 1，cone 恒为 0，
             discard 掉全部片元，光柱根本不画出来。 */
          float dx = abs(vWorld.x - uAxisX);
          float r  = dx / max(rMax, 0.001);

          /* 锥壁遮罩：1 在中线，0 在半宽处。
             pow 让靠边衰减更快，光柱中心才亮、边缘散。 */
          float cone = 1.0 - smoothstep(uEdge, 1.0, r);
          cone = pow(max(cone, 0.0), 1.6);
          if(cone <= 0.001) discard;

          /* 纵向包络：灯口亮、落地收。灯口本身也压一下，
             免得锥尖顶着一团亮斑。 */
          float env = smoothstep(0.0, 0.22, ay) * (1.0 - smoothstep(0.86, 1.0, ay) * 0.75);

          /* 两层噪声：低频大团翻滚 + 高频细碎。
             用世界坐标采样 —— 三道锥的雾才连成一片，
             而不是各自在锥心附近抱团。
             时间轴主要走 y（纵向流），水平方向缓慢反向漂，
             出来的观感就是「雾在光柱里往下走又翻着」。 */
          vec3 q = vWorld * uScaleA;
          q.y += uTime * uSpeed;
          q.x -= uTime * uSpeed * 0.35;
          float n1 = vnoise(q);
          float n2 = vnoise(vWorld * uScaleB
                            + vec3(0.0, uTime * uSpeed * 1.7, 0.0));
          float n  = n1 * 0.68 + n2 * 0.32;

          /* 噪声不直接当透明度 —— 那样整片会有灰蒙蒙的底噪。
             先减到均值附近再放大成「亮处更亮、暗处更暗」，
             保证光柱整体仍然是暗的，只有雾团在动。 */
          n = clamp((n - 0.42) * 1.85, -0.35, 1.0);

          /* 亮度 = 锥壁遮罩 × 纵向包络 × 强度 × 噪声调制。
             噪声调制项以 1.0 为中心（不是 0.55），
             这样 uStrength 就是「中线处的实际叠加量」，
             调强度时不必反推这里还藏了多少系数。 */
          float a = cone * env * uStrength * (1.0 + n * 0.9);
          if(a <= 0.002) discard;
          gl_FragColor = vec4(uColor * (0.85 + n * 0.45), a);
        }`,
      transparent:true,
      blending:THREE.AdditiveBlending,
      depthWrite:false,
      side:THREE.DoubleSide,
      toneMapped:false,
    });
  }

  buildAtmosphere(){
    /* ── 体积光锥：只做空气感，不抢主体。
       材质是自定义 shader（见 coneMaterial 注释）：锥内流动噪声 + 锥壁遮罩。 */
    this.cones = [];
    /* 锥体参数存一份给扬尘复用 —— 尘粒的可见性遮罩必须和
       光柱用同一套尺寸，不能各写一套，否则尘粒会亮在光柱外面。 */
    this.coneSpecs = [];
    for(let i=0;i<3;i++){
      const hgt = 12.0;
      /* 半宽必须明显小于锥间距（4.2），三道之间才留得住暗区。
         早先给到 6.2，三道大幅重叠、加上 uEdge=0.55 的宽淡出，
         结果整个舞台被罩成一片米黄，三角轮廓完全看不出来，
         纸偶的轮廓光也被冲掉了。2.1 大致是「能看出是三道
         独立光束、束间有黑」的一档。 */
      const rTop = .5, rBot = 2.1 - i*.18;
      const geo = new THREE.CylinderGeometry(rTop, rBot, hgt, 32, 1, true);
      /* 强度分层：中间那道最实，两侧弱一些。
         数值对应「中线处的叠加量」。0.085 是试出来的：
         早先给到 0.34 时整片糊成米黄色的纱，纸偶的脸和
         衣服都被冲淡，像隔着毛玻璃看舞台。
         光柱要的是「空气感」，不是「主体照明」。 */
      const strength = (0.085 - i*0.021);
      const cx = -4.2 + i*4.2;
      const cone = new THREE.Mesh(geo, this.coneMaterial('#ffd9a0', strength, cx));
      cone.position.set(cx, hgt/2, 2.0);
      cone.rotation.z = (i-1)*0.05;
      cone.renderOrder = 5;
      cone.userData = { baseRot:(i-1)*0.05, phase:i*2, strength0: strength };
      /* 着色器要按各自锥体的真实尺寸算遮罩，不能用统一值。
         三道锥 rBot 递减（6.2 / 5.3 / 4.4），共用一套 mask 会
         出现内侧锥噪声溢出到外侧锥外的现象。 */
      cone.material.uniforms.uH.value    = hgt;
      cone.material.uniforms.uRTop.value = rTop;
      cone.material.uniforms.uRBot.value = rBot;
      this.coneSpecs.push({ x:cx, z:2.0, h:hgt, rTop, rBot });
      this.scene.add(cone);
      this.cones.push(cone);
    }

    /* ── 聚光扬尘 ──
       目标：让「空气里有尘」这件事被看见，但不刺眼。
       之前晃眼有三个原因，都在这一段处理：

       1) 尘粒撒满整个 20×13×8.7 的空间且全不透明。
          现在按到最近光锥轴的距离逐颗调亮度（加性混合下
          亮度归零 = 不可见），尘粒只在光柱里显形。
       2) 所有颗粒一样大、一样亮，机械感强。
          逐颗亮度基数按幂次分布，绝大多数偏暗，少数才亮起来。
       3) 重生瞬间是「啪」地出现在灯口。
          生命周期两端加淡入淡出包络，出场不突兀。
       另外 PointsMaterial 不读 size attribute（那是 ShaderMaterial
       的事），所以颗粒大小只能整体给，不能逐颗给 —— 逐颗的
       明暗差异由 color 承担。 */
    const N = 1200;
    const pos  = new Float32Array(N*3);
    const col  = new Float32Array(N*3);
    const vel  = new Float32Array(N*3);
    const life = new Float32Array(N);
    const maxL = new Float32Array(N);
    const seed = new Float32Array(N);
    const gain = new Float32Array(N);   // 每颗的亮度基数（0~1）
    this.dustBounds = { x:11, y0:-0.4, y1:12.5, z0:-2.2, z1:6.5 };

    for(let i=0;i<N;i++){
      pos[i*3]   = (Math.random()-0.5) * 20;
      pos[i*3+1] = this.dustBounds.y0 + Math.random() * (this.dustBounds.y1 - this.dustBounds.y0);
      pos[i*3+2] = this.dustBounds.z0 + Math.random() * (this.dustBounds.z1 - this.dustBounds.z0);
      /* 下沉为主 + 轻微上浮的随机分量。比之前慢一档：
         尘粒落得快会读成「下雨」，扬尘要的是悬着。 */
      vel[i*3+1] = -0.035 - Math.random()*0.085;
      maxL[i] = 14 + Math.random()*20;
      life[i] = Math.random()*maxL[i];
      seed[i] = Math.random()*100;
      /* 幂次分布：pow(,2.2) 把大多数压到 0.2 以下，
         亮颗粒是少数。这样整体是「隐约可见几粒在动」。
         底数 0.06 起：可见率约 50%（受光锥遮罩限制），
         但亮度均值压在 0.05 上下，不会有成片发亮的错觉。 */
      gain[i] = 0.06 + Math.pow(Math.random(), 2.2) * 0.94;
    }
    const dgeo = new THREE.BufferGeometry();
    dgeo.setAttribute('position', new THREE.BufferAttribute(pos,3));
    /* color 属性是逐颗粒亮度/色温的唯一入口：加性混合下
       顶点色直接乘进输出，写 0 就是彻底不可见。 */
    dgeo.setAttribute('color',    new THREE.BufferAttribute(col,3));
    const dust = new THREE.Points(dgeo, new THREE.PointsMaterial({
      /* 颗粒比之前小一圈。sizeAttenuation 下 size 是世界尺度，
         近处的颗粒会被放得很大 —— 0.05 在 z 靠前时是一团亮斑。 */
      size:0.038, map:TEX.glowTexture(64,2.4), color:'#ffffff',
      vertexColors:true,
      /* 2.4 次幂的高斯：芯收紧、边缘摊得更柔。比 1.5 淡，
         因为加性混合叠几十颗时 1.5 会糊成一片白。 */
      transparent:true, opacity:0.34, blending:THREE.AdditiveBlending,
      depthWrite:false, sizeAttenuation:true
    }));
    this.scene.add(dust);
    this.dust = dust; this.dustVel = vel; this.dustLife = life;
    this.dustMaxL = maxL; this.dustSeed = seed; this.dustGain = gain;
    this.dustColor = col;

    /* ── 幕布区暗角：贴边压暗，聚焦中央 ── */
    const vigGeo = new THREE.PlaneGeometry(5, 14);
    const vigMat = new THREE.MeshBasicMaterial({
      color:'#0b0812', transparent:true, opacity:.34, depthWrite:false
    });
    [-1,1].forEach(side => {
      const v = new THREE.Mesh(vigGeo, vigMat);
      v.position.set(side*12.2, 4, 3);
      v.renderOrder = 6;
      this.scene.add(v);
    });
  }

  /* ══════════ 后期：泛光 + 景深 + 调色 ══════════ */
  buildComposer(){
    const c = new EffectComposer(this.renderer);
    this.composer = c;

    c.addPass(new RenderPass(this.scene, this.cam));

    /* 景深：让前景台口与后墙虚化，突出中层纸偶
     *
     * 焦距按真实几何算：相机在 z=22，纸偶排成 z=3.2 / 2.05 两排，
     * 对应距离 18.8 与 19.95。取中值 19.4 正好让两排都落在
     * 可接受范围内（±0.6 的偏离配小光圈几乎看不出）。
     *
     * 早先的注释写「相机 z=26」，那是过期数字，焦距也是照着它
     * 定的 —— 实际相机 z=22，偏了两排，导致纸偶被糊。
     *
     * 光圈是这里的关键：aperture 0.00014 / maxblur 0.0042
     * 会让**每个**像素都吃到模糊，不只是焦外，纸偶的脸和
     * 衣纹全糊掉。HD-2D 的主体必须锐利，虚化只留给后墙与台口，
     * 所以光圈收到 0.00004、maxblur 收到 0.0016。
     * 代价是纵深层次变弱，但主体清晰度优先。 */
    const bokeh = new BokehPass(this.scene, this.cam, {
      focus: 19.4, aperture: 0.00004, maxblur: 0.0016
    });
    c.addPass(bokeh);
    this.bokeh = bokeh;

    /* 泛光：HD-2D 的光晕 */
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(innerWidth, innerHeight), 0.16, 0.85, 0.98
    );
    c.addPass(bloom);
    this.bloom = bloom;

    /* 胶片颗粒 + 暗角 + 色差（收尾）
     *
     * 这三项都直接作用在最终画面上，代价是清晰度：
     *   · 颗粒是逐像素叠加，纸偶的脸也在其中 —— 0.055 时
     *     画面像蒙了一层沙，脸和衣纹的边缘被啃掉。
     *   · 色差让 RGB 三通道错位，量小也足以让轮廓「发毛」，
     *     读起来跟失焦一样。
     * 两项都收到刚好能看出质感、看不出损伤的档位。 */
    const grain = new ShaderPass({
      uniforms:{
        tDiffuse:{value:null},
        tNoise:{value: TEX.noiseTexture(256,99)},
        uTime:{value:0},
        uAmount:{value:0.022},
        uVig:{value:1.0},
        uAber:{value:0.0007},
        uRes:{value:new THREE.Vector2(1,1)},
      },
      vertexShader:`
        varying vec2 vUv;
        void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }
      `,
      fragmentShader:`
        uniform sampler2D tDiffuse, tNoise;
        uniform float uTime, uAmount, uVig, uAber;
        uniform vec2 uRes;
        varying vec2 vUv;

        float hash(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }

        void main(){
          /* 色差：轻微 RGB 分离 */
          vec2 d = (vUv-0.5);
          float r = texture2D(tDiffuse, vUv + d*uAber).r;
          vec4  g = texture2D(tDiffuse, vUv);
          float b = texture2D(tDiffuse, vUv - d*uAber).b;
          vec3 col = vec3(r, g.g, b);

          /* 暗角 */
          float v = smoothstep(0.95, 0.30, length(d)*1.42);
          col *= mix(1.0, v, uVig);

          /* ── 尘埃纹理：不再是「统一向左下直线匀速流动」 ──
             旧写法 np += vec2(uTime*0.7, uTime*0.53) 是单向直线
             匀速滚动（每秒 0.7 块 ≈ 179px），整块噪点像传送带
             一样往左下淌，在黑场上尤其扎眼。改成三层叠加：
             1) 游动：两组互质周期正弦合成 Lissajous 漂移，
                方向与速率时刻在变，永不直线匀速（振幅 0.05 块
                ≈ 32px，周期 55~209s，6 FPS 下每帧只走 ~0.6px）；
             2) 翻卷：同一张噪声低频采样做域扭曲，画面不同位置
                的尘埃各走各的方向，读作气流而非传送带；
             3) 暗处衰减：尘埃靠光显形 —— 按最终亮度乘遮罩，
                黑场里压到 0.12，不会在暗角看到一层浮灰。
             贴图已换 LinearFilter：n 是柔软的尘埃团，
             逐像素硬颗粒由 n2 的 hash 负责。 */
          vec2 base = vUv*uRes/640.0;
          vec2 drift = vec2(
            sin(uTime*0.113) * 0.55 + sin(uTime*0.0417+1.7) * 0.45,
            cos(uTime*0.0713) * 0.50 + sin(uTime*0.0301+0.6) * 0.50
          ) * 0.05;
          vec2 warp = (vec2(
            texture2D(tNoise, base*0.7 + vec2( uTime*0.010, uTime*0.004)).r,
            texture2D(tNoise, base*0.7 + vec2(-uTime*0.007, uTime*0.012)).r
          ) - 0.5) * 0.12;
          float n  = texture2D(tNoise, base + drift + warp).r;
          float n2 = hash(vUv*uRes + uTime*60.0);
          float lum = dot(col, vec3(0.299, 0.587, 0.114));
          float shadowMask = mix(0.12, 1.0, smoothstep(0.02, 0.30, lum));
          col += ((n-0.5)*uAmount + (n2-0.5)*uAmount*0.42) * shadowMask;

          gl_FragColor = vec4(col, g.a);
        }
      `
    });
    c.addPass(grain);
    this.grain = grain;

    c.addPass(new OutputPass());

    /* 自适应画质的状态机（方法见文件末 setQuality / adaptQuality）。
       cd 给 1.5s：开场幕布动画那一秒本来就该慢，别上来就降档。 */
    this._q = { lvl:0, acc:0, n:0, bad:0, good:0, cd:1.5, fail:[0,0,0,0], lock:0 };
    this.qLevel = 0;
  }

  resize(){
    const el = this.container;
    const w = el.clientWidth || innerWidth;
    const h = el.clientHeight || innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.grain.uniforms.uRes.value.set(w,h);
    this.frameCast();
  }

  frameCast(){
    const aspect = (this.container.clientWidth || innerWidth) / (this.container.clientHeight || innerHeight);
    const halfWidth = Math.max(2.8, ...this.actors.map(a => Math.abs(a.targetX ?? a.x) + 1.65));
    this.camH = Math.max(10.4, 2 * halfWidth / aspect);
    this.cam.left = -this.camH*aspect/2;
    this.cam.right = this.camH*aspect/2;
    this.cam.top = this.camH/2;
    this.cam.bottom = -this.camH/2;
    this.cam.updateProjectionMatrix();
  }

  /* ══════════ 纸偶 ══════════ */
  /* 真实素材：384×384 正方形 PNG，人物水平居中、底部贴边。
     平面几何也用 1:1，脚底 = 半高，与"内容贴底"对齐。
     三个图层（本体 / 自阴影 / 纸板影）共用同一张
     占位纹理，素材到位后一次性全部换成真图 —— 换 map 只需一次
     遍历，不必为每层各建一份材质。 */
  addDoll(actor){
    const { roleData:role, x, y, dollKey } = actor;
    /* 「？」没有固定长相：它的贴图按上台时的变体（custom1..6）取，
       dollKey 就是这一次上场分到的变体号。其余角色 dollKey 为空，
       照旧用 role.id —— 素体、贴图、剪影三处一致。 */
    const texKey = dollKey || role.id;
    /* 素材是 384×384，内容高度约占 0.92 画布。
       4.85 世界单位 → 实际人物约 4.46 高：在 camH=10.4 的视野里占
       43% 屏高，够看清水彩笔触，又不至于把两侧 UI 顶出舞台。 */
    const DOLL_H = 4.85, DOLL_W = DOLL_H;   // 1:1，与 384×384 素材一致
    const geo = new THREE.PlaneGeometry(DOLL_W, DOLL_H);
    /* 关键：PlaneGeometry 以中心为原点，group 放在 y=0 会让下半身沉进地板。
       把纸偶上移半个身高，脚底才落在 y=0 的地面上。 */
    const FOOT = DOLL_H/2;

    /* 占位纹理：素材是异步加载的，先用 1×1 灰，避免 load 前整个空 */
    const blank = new THREE.Texture();
    blank.image = { width:1, height:1 };
    blank.needsUpdate = true;

    const shared = [blank, blank, blank];

    /* 像素画要保住固有色：用 Basic 受光着色会染成一片橙。
       改成"底色层(不受光) + 阴影层(只压暗)"的合成方式：
         纸偶本体不受光 → 颜色准确
         上方叠一层 MultiplyBlending 的明暗层 → 光影成立 */
    const mat = new THREE.MeshBasicMaterial({
      map:blank, transparent:true, alphaTest:0.02, side:THREE.DoubleSide,
      toneMapped:false,
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.y = FOOT;          // 脚底贴地

    /* 明暗层：右下方错位一份深色剪影，模拟受光后的自阴影。
       用普通半透明叠加，不用 MultiplyBlending —— 避免与 alphaTest 冲突。 */
    const shadeMat = new THREE.MeshBasicMaterial({
      map:blank, transparent:true, alphaTest:0.02, side:THREE.DoubleSide,
      color:'#241e3a', opacity:.30, depthWrite:false, toneMapped:false,
    });
    const shadeLayer = new THREE.Mesh(geo, shadeMat);
    shadeLayer.position.set(-0.13, FOOT - 0.13, 0.006);
    shadeLayer.renderOrder = 1;

    /* 纸偶的厚度感：背后加一层错位的"纸板影"，模拟拼贴 */
    const shadowMat = new THREE.MeshStandardMaterial({
      color:'#0a0810', transparent:true, opacity:.42, depthWrite:false
    });
    const sh = new THREE.Mesh(geo, shadowMat);
    sh.position.set(0.13, FOOT-0.13, -0.05);

    /* 崩解层（面具 / 裂纹）已按用户要求整个撤掉：
       判定冲击只演「被拍了一下」的动效，不再往角色身上叠
       裂痕贴图与滑落的假脸 —— 那套东西几秒下来全台渗血。 */
    const grp = new THREE.Group();
    grp.add(m); grp.add(shadeLayer);

    /* 落地投影（假 contact shadow，HD-2D 常用） */
    const contact = new THREE.Mesh(
      new THREE.CircleGeometry(1.0, 24),
      new THREE.MeshBasicMaterial({ map:TEX.glowTexture(128,1.6), transparent:true,
        opacity:.55, color:'#000000', depthWrite:false })
    );
    contact.rotation.x = -Math.PI/2;
    contact.position.y = 0.02;
    contact.scale.set(1.1, 0.42, 1);
    grp.add(contact);

    /* 每位纸偶自带一盏小补光，HD-2D 的"角色光" */
    const personal = new THREE.PointLight('#ffd0a0', 2.4, 5, 2.6);
    personal.position.set(0, FOOT+0.9, 1.4);
    grp.add(personal);

    grp.position.set(x, 0, y);
    grp.userData = { role, mesh:m, sh, contact, personal, baseX:x, baseZ:y };
    this.scene.add(grp);

    /* 纵深缩放：正交相机下 z 不产生近大远小，缩放得自己算。
       baseScale 由 addActor 按排位设定 —— 素材是 1:1 宽幅的插画，
       靠缩放制造纵深，同时后排天然被前排部分遮挡，形成剧场层次。 */
    Object.assign(actor, { grp, mesh:m, sh, shadeLayer, contact, personal, breakAmt:0, target:0, foot:FOOT, fadeAmt:0,
                    anim:0, scaleNow:1, popT:0,
                    /* 崩解是「一次性冲击」：breakT 倒数到 0 就收手，
                       breakDur 是这一冲的时长。见 update() 里的说明。 */
                    breakT:0, breakDur:0.78,
                    anim2:new DollAnim(texKey, []) });
    this.actors.push(actor);

    /* 素材异步到位：一次性把两个图层的 map 换掉 */
    loadDoll(texKey, this.renderer).then(()=>{
      /* 纸偶可能已经退场了（清场 / 幕布），这时换图只会留下泄漏的纹理 */
      if(this.actors.indexOf(actor) < 0) return;
      const texs = dollTextures(texKey);
      if(!texs.length) return;
      actor.anim2.frames = texs;
      /* 换 map 后必须把各层的 map 都指到当前帧，
         否则本体切了帧、阴影层还停在第一帧，影子会跟身体错位。 */
      const swap = t =>{ [mat, shadeMat].forEach(mm => { mm.map = t; mm.needsUpdate = true; }); };
      actor.anim2._swap = swap;
      /* 贴上第 0 帧并 commit，让后续 update 能正常判出差异 */
      actor.anim2.apply(0);
      swap(texs[0]);
      actor.anim2.commit(0);
    });

    return actor;
  }

  /* 预载所有角色素材：开局前调一次，避免第一次上场时纸偶是空的。
     接受 id 数组或 role 对象数组 —— 调用方手里通常已经是
     Object.keys(ROLE)，硬要传对象会多一次无谓的转换。 */
  preloadDolls(roles){
    const ids = roles.map(r => (typeof r === 'string' ? r : r.id)).filter(Boolean);
    return preloadAll(ids, this.renderer);
  }

  removeDoll(actor){
    const i = this.actors.indexOf(actor);
    if(i>=0) this.actors.splice(i,1);
    this.scene.remove(actor.grp);
    actor.grp.traverse(o => { if(o.geometry) o.geometry.dispose(); if(o.material){ (Array.isArray(o.material)?o.material:[o.material]).forEach(m=>{ if(m.map) m.map.dispose(); m.dispose(); }); } });
  }

  /* ══════════ 双人对峙：水平镜像 ══════════
     只翻贴图层。mesh 的 scale 每帧被 update 覆写
     （读 a.flipX），这里只管一次性部件：shadeLayer 不做 pop
     形变、scale 平时没人写，翻转切换时补一笔即可。 */
  setFlipX(actor, on){
    actor.flipX = !!on;
    if(actor.shadeLayer) actor.shadeLayer.scale.x = on ? -1 : 1;
  }

  /* ══════════ 幕布控制 ══════════ */
  setCurtain(v){ this.curtainTarget = v; }
  /* 舞台照明开关：与 DOM 幕布同步。0 = 闭幕全灭，1 = 开演 */
  setStageLit(v){ this.stageLit = v; }

  /* curtainOpen 语义：0 = 全开（收进台口），1 = 全闭（遮住台口） */
  openCurtain(){
    if(this.curtainOpen < 0.01) return false;
    this.curtainAnim = { from:this.curtainOpen, to:0, t:0, dur:1.1 };
    return true;
  }
  closeCurtain(){
    if(this.curtainOpen > 0.99) return false;
    this.curtainAnim = { from:this.curtainOpen, to:1, t:0, dur:.9 };
    return true;
  }

  /* ══════════ 特效 ══════════ */
  /* 切帧时从脚下扬起一小撮纸屑。
     数量刻意压得低（7 片）：说话帧每 0.34s 切一次，粒子太密
     会把角色糊成一团白光，反而看不清换帧。目的是「脚底踩实了
     有一下动静」，不是放烟花。颜色取角色衣色偏浅的纸色。 */
  puff(actor){
    const N = 7;
    const pos = new Float32Array(N*3);
    const col = new Float32Array(N*3);
    const base = new THREE.Color(actor.roleData && actor.roleData.coat || '#e8dcc0');
    const paper = base.clone().lerp(new THREE.Color('#fff6e2'), .72);
    for(let i=0;i<N;i++){
      pos[i*3]   = actor.grp.position.x + (Math.random()-.5)*1.1;
      pos[i*3+1] = .06 + Math.random()*.12;
      pos[i*3+2] = actor.grp.position.z + (Math.random()-.5)*.5;
      /* 每片亮度微异，纸屑才不像一坨发光点 */
      const k = .74 + Math.random()*.26;
      col[i*3] = paper.r*k; col[i*3+1] = paper.g*k; col[i*3+2] = paper.b*k;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos,3));
    g.setAttribute('color',    new THREE.BufferAttribute(col,3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({
      size:.10, vertexColors:true, transparent:true, opacity:.95,
      blending:THREE.AdditiveBlending, depthWrite:false
    }));
    this.scene.add(p);
    /* 横向散开为主、向上很弱：这是「踩出来的灰」，不是「喷出来的火」 */
    const vel=[];
    for(let i=0;i<N;i++)
      vel.push(new THREE.Vector3((Math.random()-.5)*1.5, Math.random()*.5+.12, (Math.random()-.5)*.7));
    this.fx.push({ m:p, t:0, dur:.52, kind:'puff', vel, grav:.5 });
  }

  /* 触发一次「判定冲击」。判定那一瞬喊一声，纸偶抖一记、
     压扁一下再回弹 —— 只此一下，不裂不红，自己收回常态。 */
  burst(actor, kind){
    if(!actor) return;
    actor.state = kind === 'jump' ? 'jump' : 'crack';
    actor.breakDur = kind === 'jump' ? 0.82 : 0.62;
    actor.breakT = actor.breakDur;
  }

  addFX(kind, actor){
    if(kind==='shock'){
      const geo = new THREE.RingGeometry(.3, .42, 32);
      const mat = new THREE.MeshBasicMaterial({ color:'#a82b24', transparent:true, opacity:.72, side:THREE.DoubleSide });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(actor.grp.position.x, 1.8, actor.grp.position.z+0.4);
      this.scene.add(m);
      this.fx.push({ m, t:0, dur:.55, kind:'ring' });
    }
    if(kind==='spark'){
      /* 裂缝火星：一小簇、朝上、很快收 —— 不是「炸开一屏」。
         原来 18 颗、初速最高 4.2、还带 5 的横散，看着像爆裂。 */
      const N=10;
      const pos=new Float32Array(N*3);
      for(let i=0;i<N;i++){
        pos[i*3]=actor.grp.position.x;
        pos[i*3+1]=1.7+Math.random()*0.9;
        pos[i*3+2]=actor.grp.position.z+0.5;
      }
      const g=new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.BufferAttribute(pos,3));
      const p=new THREE.Points(g,new THREE.PointsMaterial({
        size:.13,color:'#ffcf70',transparent:true,opacity:1,
        blending:THREE.AdditiveBlending,depthWrite:false
      }));
      this.scene.add(p);
      const vel=[];
      for(let i=0;i<N;i++) vel.push(new THREE.Vector3((Math.random()-.5)*2.2, Math.random()*2.4+0.5, (Math.random()-.5)*1.4));
      this.fx.push({ m:p, t:0, dur:.72, kind:'spark', vel });
    }
    if(kind==='confetti'){
      const N=60;
      const g=new THREE.BufferGeometry();
      const pos=new Float32Array(N*3), col=new Float32Array(N*3);
      const palette=[new THREE.Color('#c89a3c'),new THREE.Color('#c0392b'),
                     new THREE.Color('#2e5c5a'),new THREE.Color('#4a7ab0'),
                     new THREE.Color('#7fc47a')];
      for(let i=0;i<N;i++){
        pos[i*3]=actor.grp.position.x+(Math.random()-.5)*2.4;
        pos[i*3+1]=3.4+Math.random()*1.2;
        pos[i*3+2]=actor.grp.position.z+(Math.random()-.5)*1.2;
        const c=palette[i%palette.length];
        col[i*3]=c.r; col[i*3+1]=c.g; col[i*3+2]=c.b;
      }
      g.setAttribute('position',new THREE.BufferAttribute(pos,3));
      g.setAttribute('color',new THREE.BufferAttribute(col,3));
      const p=new THREE.Points(g,new THREE.PointsMaterial({
        size:.13,vertexColors:true,transparent:true,opacity:1,
        blending:THREE.AdditiveBlending,depthWrite:false
      }));
      this.scene.add(p);
      const vel=[];
      for(let i=0;i<N;i++) vel.push(new THREE.Vector3((Math.random()-.5)*2.6, Math.random()*1.6+0.4, (Math.random()-.5)*1.4));
      this.fx.push({ m:p, t:0, dur:2.1, kind:'confetti', vel, grav:true });
    }
  }

  /* ══════════ 循环 ══════════ */
  update(){
    /* raw 是真实帧间隔，dt 是钳位后的值。两者必须分开：
         dt  → 物理插值（位置逼近、透明度渐变）。钳到 50ms 是为了
               掉帧时一次跳太远，穿过目标值。
         raw → 计时类动画（说话帧切换、呼吸）。这里若也用钳位后的 dt，
               帧率一掉到 20FPS 以下，每帧只累加 50ms，说话动画就会
               整体变慢、卡在 talk1 不换帧。计时必须跟真实时间走。 */
    const raw = this.clock.getDelta();
    const dt  = Math.min(0.05, raw);
    const t = this.clock.elapsedTime;
    const S = this.scene;
    this.adaptQuality(raw);   /* 自适应画质：按实测帧时间找档，见文件末 */

    /* 3D 幕布已停用（改用 DOM 幕布，见 index.html 的 #stageCurtain）。
       正交相机下它即便「移到台口外」仍会盖住画面 —— 因为 ortho 没有近大远小，
       只要 mesh 与相机的 z 在同一区间就会进入视锥。DOM 版没有这个问题。 */
    this.curtains.forEach(c => { c.visible = false; });

    /* 灯摆 */
    this.lamps.forEach((L,i) => {
      const a = Math.sin(t*0.7 + L.phase)*0.055;
      L.body.position.x = -7 + i*3.5 + Math.sin(t*0.7+L.phase)*0.16;
      L.bulb.position.x = L.body.position.x;
      /* 灯泡脉动：3Hz 在 6 FPS 下每帧跳 1 rad，读成的是闪。
         压到 0.8Hz，振幅也收一半 —— 灯丝本来就是慢慢起伏的。 */
      L.bulb.material.emissiveIntensity = 1.4 + Math.sin(t*0.8+i)*0.14;
    });

    /* 体积光锥：噪声流动 + 呼吸。
       注意不能再写 material.opacity —— 材质换成了 ShaderMaterial，
       透明度由片元着色器按锥壁遮罩与噪声算出，赋值 opacity 毫无作用。 */
    this.cones.forEach((c,i) => {
      c.material.uniforms.uTime.value = t;
      /* 呼吸走强度系数而不是 opacity：整段光柱一起明暗，
         不像改 alpha 那样把噪声的对比度也一起压掉。 */
      const breathe = 0.84 + Math.sin(t*0.9 + i*2)*0.16;
      c.material.uniforms.uStrength.value = c.userData.strength0 * breathe;
      c.rotation.z = c.userData.baseRot + Math.sin(t*0.4+i)*0.012;
    });

    /* 聚光扬尘：下沉 + 缓慢湍流 + 只在光锥里亮。
       位置用 dt（钳位过的），避免掉帧时一帧蹿出去；
       亮度包络与光锥遮罩跟位置无关，掉帧也不影响观感。 */
    if(this.dust){
      const p3 = this.dust.geometry.attributes.position;
      const c3 = this.dust.geometry.attributes.color.array;
      const B  = this.dustBounds;
      const specs = this.coneSpecs;
      for(let i=0;i<p3.count;i++){
        const i3 = i*3;
        const sd = this.dustSeed[i];
        const x = p3.array[i3], y = p3.array[i3+1], z = p3.array[i3+2];

        /* 湍流：两组低频正弦叠加，模拟不规则气流。
           之前第二组是 sin(t*1.9) —— 软渲染只有 6 帧/秒，
           每帧相位跳 0.32 rad，读成的是抖动而不是气流。
           现在最高频压到 0.73，6 FPS 下每帧只走 0.12 rad。 */
        const turb = Math.sin(t*0.41 + sd*7.1 + y*0.5) * 0.055
                   + Math.sin(t*0.73 + sd*3.3) * 0.018;
        /* 横向缓慢漂移（正弦往复，不是单向）。
           振幅 0.03：横向摆幅超过半径的 5% 就开始像被风吹了。 */
        const driftX = Math.sin(t*0.17 + sd*1.7) * 0.030;
        const driftZ = Math.cos(t*0.13 + sd*2.3) * 0.022;

        p3.array[i3]   += (this.dustVel[i3] + turb + driftX) * dt;
        p3.array[i3+1] += this.dustVel[i3+1] * dt;
        p3.array[i3+2] += (this.dustVel[i3+2] + driftZ) * dt;

        /* 生命：到期从顶部重生 */
        this.dustLife[i] += dt;
        if(this.dustLife[i] > this.dustMaxL[i] || p3.array[i3+1] < B.y0){
          p3.array[i3]   = (Math.random()-0.5) * B.x * 2;
          p3.array[i3+1] = B.y1;
          p3.array[i3+2] = B.z0 + Math.random() * (B.z1 - B.z0);
          this.dustLife[i] = 0;
          this.dustVel[i3]   = (Math.random()-0.5) * 0.05;
          this.dustVel[i3+1] = -0.035 - Math.random() * 0.085;
          this.dustVel[i3+2] = (Math.random()-0.5) * 0.03;
        }

        /* ── 亮度：三个因子相乘 ──
           1) 光锥遮罩：取最近的一道锥，按该高度允许的半宽
              归一化水平距离。锥外写 0（加性混合下 = 看不见）。
              公式与光柱 shader 的 r = |x - axisX| / rMax 一致，
              所以尘粒恰好在光柱里显形，不会亮到锥外。
              z 方向给 0.45 的收紧系数：光柱本身是薄壳，
              尘粒却分布在一定纵深上，不收紧就会糊成一片
              横向的雾墙，而不是「一束光里的尘」。 */
        let lit = 0;
        for(let k=0;k<specs.length;k++){
          const S = specs[k];
          const ay = Math.min(1, Math.max(0, p3.array[i3+1] / S.h));
          const rMax = S.rBot + (S.rTop - S.rBot) * ay;
          const dx = x - S.x, dz = (p3.array[i3+2] - S.z) * 0.45;
          const r = Math.sqrt(dx*dx + dz*dz) / Math.max(rMax, 0.001);
          if(r < 1) lit = Math.max(lit, 1 - r*r);
        }
        /* 前景追光锥内的尘也要亮 —— 否则那道光柱是「空的」，
           看着像一块贴片而不是一束光。单独判一次，不混进上面的
           背景锥循环：那三道的尺寸是固定的，追光锥会跟着人跑。 */
        const FS = this.selConeSpec;
        if(FS.on){
          const ay = Math.min(1, Math.max(0, p3.array[i3+1] / FS.h));
          const rMax = FS.rBot + (FS.rTop - FS.rBot) * ay;
          const dx = x - FS.x, dz = (p3.array[i3+2] - FS.z) * 0.45;
          const r = Math.sqrt(dx*dx + dz*dz) / Math.max(rMax, 0.001);
          if(r < 1) lit = Math.max(lit, (1 - r*r) * 1.45);
        }

        /* 2) 生命周期包络：出生 8% 淡入、末尾 22% 淡出。
           没有这个，重生那一刻是「啪」地出现在灯口。 */
        const u = this.dustLife[i] / this.dustMaxL[i];
        const env = Math.min(1, u/0.08) * Math.min(1, (1-u)/0.22);

        /* 3) 高度包络：贴台面的尘容易糊成一层亮毯，
           顶端灯口附近也压一下。 */
        const hEnv = Math.min(1, Math.max(0, (p3.array[i3+1] + 0.4) / 2.2))
                   * (1 - Math.min(1, Math.max(0, (p3.array[i3+1] - 9.0) / 3.0)) * 0.8);

        const b = this.dustGain[i] * lit * env * hEnv;
        /* 写顶点色。偏暖白，跟灯色（#ffd9a0）同族，
           亮度低于 0.004 直接写 0，省一次混合。 */
        const v = b < 0.004 ? 0 : b;
        c3[i3]   = v;
        c3[i3+1] = v * 0.90;
        c3[i3+2] = v * 0.74;
      }
      p3.needsUpdate = true;
      this.dust.geometry.attributes.color.needsUpdate = true;
    }

    /* 纸偶动画
       「跳桌」= 角色叛离人设，是描述性的（日志里记一笔即可，
       台上不演跳桌本身）。判定打在身上只有一记动效反馈：
       压扁 → 倾晃 → 顿挫回弹，不加任何恐怖化化妆。 */
    const portrait = this.portrait.matches;
    this.actors.forEach((a,i) => {
      a.anim += raw;
      const st = a.state;                     // idle | safe | crack | jump

      /* 帧动画：把「判定状态」翻译成「该播哪一帧」。
         这里是一一对应的，不做额外的编排：
           角色正在回答   → talk（两个说话帧交替）
           角色还没开口   → idle
           角色在想（等气泡打字）→ think
           开幕 / 谢幕     → bow
         冲击（jump/crack）期间冻结在 idle：那一下「被拍了一记」
         的塌陷本身已经是足够的表演，再叠帧变化只会吵。 */
      if(a.anim2){
        if(a.bowMode)          a.anim2.setMode('bow');
        else if(st === 'jump' || a.breakAmt > .25) a.anim2.setMode('idle');
        else if(a.talking)     a.anim2.setMode('talk');
        else if(a.thinking)    a.anim2.setMode('think');
        else                   a.anim2.setMode('idle');
        /* update 只报告目标帧；这里判断是否需要换，并亲自 swap
           三个图层的贴图，确认贴上之后才 commit。
           换帧要按**索引**判定，不能比纹理对象 —— 见 dollanim.js 注释。 */
        const want = a.anim2.update(raw, portrait);
        if(want >= 0 && want !== a.anim2.applied && a.anim2._swap){
          a.anim2.apply(want);
          a.anim2._swap(a.anim2.frames[want]);
          a.anim2.commit(want);
          /* 换帧成功 → 注入顿挫冲量。
             只在真正换图时触发，setMode 本身不换帧（think→talk
             首帧都是 talk1），所以每帧都调 setMode 不会一直抖。 */
          if(!portrait){
            a.popT = POP_FRAMES;
            this.puff(a);
          }
        }
      }
      /* flat（出戏）不是崩解，是「褪色」——角色还在，只是不像他了。
         所以 breakAmt 不上升，改为单独的去色量。 */
      const fade = (st === 'flat') ? 1 : 0;
      a.fadeAmt += (fade - a.fadeAmt) * Math.min(1, dt * 3.2);

      /* ── 崩解改成「一次性」冲击，而不是持续崩坏 ──
         原来是 target 直接设成 1（jump）/ 0.42（crack）并一直保持，
         纸偶就会长时间停在「面具滑落 + 裂纹爬满 + 泛红 + 抖动」的状态。
         几秒下来整个舞台都在渗血，观感很掉 san。
         现在改为：判定那一瞬冲一个峰值，之后自己退回去 ——
         一记干脆的「纸片被人拍了一下」，而不是慢慢烂掉。 */
      if(a.breakT > 0){
        a.breakT -= raw;
        if(a.breakT <= 0){ a.breakT = 0; a.state = (a.state==='jump' || a.state==='crack') ? 'safe' : a.state; }
      }
      const peak   = st === 'jump' ? 1 : st === 'crack' ? 0.5 : 0;
      /* 冲击窗内按余弦包络冲上峰值再回落；窗口外一律归 0 */
      const inBurst = a.breakT > 0 && peak > 0;
      a.target = inBurst ? peak * (0.5 + 0.5 * Math.sin((1 - a.breakT / a.breakDur) * Math.PI)) : 0;
      a.breakAmt += (a.target - a.breakAmt) * Math.min(1, dt * 6.5);
      const br = a.breakAmt;

      /* 呼吸：未崩解时轻微起伏，崩解后变成不祥的抖动 */
      if(portrait){
        a.grp.position.set(a.targetX ?? a.x, 0, a.targetZ ?? a.y);
        a.grp.rotation.x = a.grp.rotation.z = 0;
        a.popT = 0;
      } else {
        const jitter = br > .3 ? (Math.random()-.5) * br * .09 : 0;
        const breathe = Math.sin(a.anim * (1.9 + br*3.5) + i*1.3) * (.028 + br*.05);
        a.grp.position.x += ((a.targetX ?? a.x) - a.grp.position.x) * Math.min(1, dt*11);
        a.grp.position.z += ((a.targetZ ?? a.y) - a.grp.position.z) * Math.min(1, dt*11);
        a.grp.position.y = breathe + jitter;
        a.grp.rotation.z = Math.sin(a.anim*1.5 + i)*.014 + br * (.12 + Math.sin(a.anim*9)*.05);
        a.grp.rotation.x = -br * .06;
      }
      a._popY = 0; a._popRot = 0;      // 本帧的顿挫量，下方算完再叠加

      /* 体面塌陷：纵向压扁、横向撑开（不是弹跳） */
      const sy = portrait ? 1 : 1 - br*.13, sx = portrait ? 1 : 1 + br*.07;

      /* 切帧顿挫：换帧那一瞬给一个冲量，之后走过冲-回弹曲线。
         纸偶是纸片，撕下来换一张时不可能是硬切的 —— 得先被弹一下、
         站住、再有一点点余韵回弹。这条不做就只是「贴图在闪」，
         完全没有 2.5D 小剧场的手感。 */
      let popSy = sy, popSx = sx, popY = 0, popRot = 0;
      if(a.popT > 0){
        a.popT -= 1;                            // 按帧衰减，不看 raw
        const k = a.popT / POP_FRAMES;         // 1 → 0
        /* 过冲曲线：起步猛、中段回弹、尾巴归零。
           sin 包络保证两端都不跳变，damp 频率比 π 略高一点，
           才有「弹两下」的活气而不是死板的一次抖。 */
        const env = Math.sin(k * Math.PI);
        const wave = Math.sin(k * Math.PI * 3.2);
        const amp = env * (k * k);           // k² 收尾，避免末尾速度突变
        popSx = sx * (1 - amp * 0.17 * (1 - wave * .5));
        popSy = sy * (1 + amp * 0.13 * (1 + wave * .35));
        /* 落地顿挫：先微微下沉再弹起，脚底不离开台面 */
        popY  = -amp * 0.10 + wave * amp * 0.045;
        /* 甩尾：横向偏移跟着过冲偏一点，像纸片被甩着换了个姿势 */
        popRot = wave * amp * 0.045;
        a._popY = popY; a._popRot = popRot;
        /* 影子在顿挫瞬间收窄一档，强化「压下去」的重量感 */
        a.contact.scale.set(1.1 + br*.22 - amp*0.16, 0.42 + br*.06 - amp*0.05, 1);
      }

      /* 纵深缩放：每帧逼近 baseScale（入场时有轻微"走近"的生长感）。
         落在 group 上，一次缩放带动全部图层；mesh 只承担
         塌陷形变，两者相乘，不互相覆盖。

         身高（ROLES 里的 hgt）也落在这一步，但**只作用于纵向**：
         素材是 384×384 方图，可见宽约占画布 0.70，排位间距 GAP=3.3
         对应平面宽 4.85 —— 折算后相邻角色之间只差约 0.1 个单位。
         等比放大会让高个角色横向插进邻居身上，所以横向只给
         0.25 的传导（够看起来是同一个人变高，不至于变成胖高个）。

         脚底贴地靠 FOOT = DOLL_H/2 的位移抵消：group 纵向放大 hgt 倍后，
         mesh 中心在 DOLL_H/2·hgt，半高也是 DOLL_H/2·hgt，底边仍在 y=0。 */
      const bs = a.baseScale || 1;
      a.scaleNow = portrait ? bs : a.scaleNow + (bs - a.scaleNow) * Math.min(1, dt * 4.2);
      const gs = a.scaleNow;
      const hg = (a.roleData && a.roleData.hgt) || 1;
      a.grp.scale.set(gs * (1 + (hg-1)*0.25), gs * hg, 1);
      /* flipX：双人对峙时右边那位水平镜像（setFlipX 设置）。
         只翻贴图层（mesh），不翻 grp —— grp 取负会把
         contact 地影、personal 补光一起拧反；sh 纸板影与
         shadeLayer 的错位是光源方向，也不翻。 */
      const fx = a.flipX ? -1 : 1;
      a.mesh.scale.set(popSx * fx, popSy, 1);
      if(a.sh) a.sh.scale.set(popSx, popSy, 1);
      if(a.sh){ a.sh.position.x = .13; a.sh.position.y = (a.foot != null ? a.foot : 1.65) - .13; }

      /* 影子：塌下去时更实（贴地），不再缩小 */
      a.contact.scale.set(1.1 + br*.22, 0.42 + br*.06, 1);
      a.contact.material.opacity = .55 + br*.16;

      /* 明暗层：冲击时压暗一档（「被拍了一下」的重量感），
         颜色保持原来的冷调 —— 不再泛红渗血。 */
      a.shadeLayer.material.opacity = .30 + br*.28;
      a.shadeLayer.material.color.set('#2a2438');

      /* 出戏：整体去色（用近白的灰蓝叠色模拟 desaturation），
         角色轮廓还在，但「像谁」这件事消失了。 */
      if(a.fadeAmt > 0.02){
        a.mesh.material.color.setRGB(
          1, 1 - a.fadeAmt*0.16, 1 - a.fadeAmt*0.30);
        a.shadeLayer.material.opacity = .30 + br*.28 - a.fadeAmt*.22;
        a.personal.color.set('#b8c0d0');
        a.personal.intensity = 2.4 - a.fadeAmt*1.4;
      }

      /* 角色光：守住=暖青，冲击=短促的暖白脉冲（只亮不红）。
         原来跳桌给失血的红、裂缝给琥珀 —— 正是用户点名的
         「渗血」观感，现在颜色全部回中性，反馈靠亮度不看色。 */
      const pc = (st==='jump' || st==='crack') ? '#ffe9c4'
               : st==='safe' ? '#7fe0b0' : '#ffd0a0';
      a.personal.color.set(pc);
      a.personal.intensity = 2.4 + (st==='safe' ? Math.sin(a.anim*7)*0.7 : 0) + br*2.6 + (a.sel?1.2:0);
      a.personal.position.set(a.sel ? 1.2 : 0, (a.foot != null ? a.foot : 1.65) + 0.9 - br*.5, 1.4);

      /* 选中高亮：BasicMaterial 无 emissive，改用轻微提亮 */
      if(a.mesh.material && a.fadeAmt <= 0.02){
        a.mesh.material.color.set('#ffffff');
      }

      /* 顿挫量最后叠加（前面已算出 _popY / _popRot）。
         影子那行在有顿挫时被上面改写过，没有时走原来的塌陷版，
         所以这里只在影子还没被改写时补一次。 */
      if(a._popY !== 0 || a._popRot !== 0){
        a.grp.position.y += a._popY;
        a.grp.rotation.z += a._popRot;
      }
    });

    /* 舞台照明：0 = 闭幕（全灭），1 = 开演。
       幕布本身已改为 DOM 实现，这里只管灯光。 */
    const curDark = this.stageLit;

    /* ── 选中聚光灯 ──
       选中谁，光就跟到谁；其余区域整体压暗。
       用 lerp 让灯「追」过去而不是瞬移，才有剧场追光的味道。 */
    const foc = this._focus;
    if(foc && this.actors.includes(foc)){
      const fp = foc.grp.position;
      const tx = fp.x + 0.6, ty = 12.5, tz = fp.z + 3.4;
      const k = Math.min(1, dt*7);
      this.selLight.position.x += (tx - this.selLight.position.x)*k;
      this.selLight.position.y += (ty - this.selLight.position.y)*k;
      this.selLight.position.z += (tz - this.selLight.position.z)*k;
      this.selLight.target.position.x += (fp.x - this.selLight.target.position.x)*k;
      this.selLight.target.position.z += (fp.z - this.selLight.target.position.z)*k;
      this.selLight.target.updateMatrixWorld();
      /* 强度带轻微呼吸，像灯在微调 */
      this.selLight.intensity += ((26 + Math.sin(t*1.9)*2.5) * curDark - this.selLight.intensity)*k;
      /* 地面光圈 */
      this.selPool.position.x += (fp.x - this.selPool.position.x)*k;
      this.selPool.position.z += (fp.z - this.selPool.position.z)*k;
      const sc = 1 + Math.sin(t*2.3)*0.02;
      this.selPool.scale.setScalar(sc);
      this.selPool.material.opacity += (0.11 - this.selPool.material.opacity)*k;

      /* ── 前景追光锥 ──
         轴心横向追到被选中者身上。纵向位置有个坑：锥体若停在
         角色身前（z 更大），加性混合会把它自己叠在被照亮的人
         身上 —— 截图里后排的尼采被冲得几乎透明，只剩一道白影。
         所以锥体压在角色**身后**半个身位（z 更小），光从后面
         打下来既形成可见光路，又不会盖住本体。
         仍比背景三道（z=2.0）靠前，所以读作「一道更近的追光」。 */
      const C = this.selCone, U = C.material.uniforms;
      const ax = fp.x;
      const az = fp.z - 0.9;
      C.position.x += (ax - C.position.x)*Math.min(1, dt*6);
      C.position.z += (az - C.position.z)*Math.min(1, dt*6);
      /* uAxisX 是遮罩的中线，必须每帧同步到锥体实际位置，
         否则锥体移了而遮罩还留在原地，光柱与光斑会错位。 */
      U.uAxisX.value = C.position.x;
      U.uTime.value = t;
      const tgt = 0.155 * curDark;
      const cu = C.userData;
      cu.strength0 += (tgt - cu.strength0)*Math.min(1, dt*5);
      U.uStrength.value = cu.strength0 * (0.88 + Math.sin(t*1.6)*0.12);
      const cs = this.selConeSpec;
      cs.x = C.position.x; cs.z = C.position.z; cs.on = cu.strength0 > 0.004;
    } else {
      this.selLight.intensity += (0 - this.selLight.intensity)*Math.min(1, dt*8);
      this.selPool.material.opacity += (0 - this.selPool.material.opacity)*Math.min(1, dt*8);
      const cu = this.selCone.userData;
      cu.strength0 += (0 - cu.strength0)*Math.min(1, dt*8);
      this.selCone.material.uniforms.uStrength.value = cu.strength0;
      this.selConeSpec.on = false;
    }

    /* 聚焦时压暗全场：主光收窄、副光与冷光减弱 */
    const dim = (this._focus ? 0.62 : 1) * curDark;
    if(this.key)    this.key.intensity    += (150*dim - this.key.intensity)    * Math.min(1, dt*6);
    if(this.rim)     this.rim.intensity     += (2.0*dim - this.rim.intensity)   * Math.min(1, dt*6);
    if(this.fill)   this.fill.intensity   += (0.85*dim - this.fill.intensity) * Math.min(1, dt*6);
    if(this.foot)   this.foot.intensity   += (22*dim - this.foot.intensity)   * Math.min(1, dt*6);

    /* 特效 */
    for(let i=this.fx.length-1;i>=0;i--){
      const f = this.fx[i];
      f.t += dt;
      const k = Math.min(1, f.t/f.dur);
      if(f.kind==='ring'){
        f.m.scale.setScalar(1 + k*7.5);
        f.m.material.opacity = 0.9*(1-k);
      } else if(f.kind==='spark' || f.kind==='confetti' || f.kind==='puff'){
        const p = f.m.geometry.attributes.position;
        /* 纸屑比火星沉：它是从台面上扫起来的，不是往上炸的。
           grav 由各 kind 自带，puff 用 0.5 倍的标准重力。 */
        const g = f.grav ? (f.kind === 'puff' ? dt*3.4*f.grav : dt*3.4) : 0;
        for(let j=0;j<p.count;j++){
          p.array[j*3]   += f.vel[j].x*dt;
          p.array[j*3+1] += f.vel[j].y*dt;
          p.array[j*3+2] += f.vel[j].z*dt;
          if(g) f.vel[j].y -= g;
          /* 落到台面就停住，不穿透地板 */
          if(f.kind === 'puff' && p.array[j*3+1] < .02){
            p.array[j*3+1] = .02; f.vel[j].y = 0; f.vel[j].multiplyScalar(.7);
          }
        }
        p.needsUpdate = true;
        /* 纸屑用先亮后灭：加性混合下 opacity 直接线性降到 0
           会显得"淡出"，但粒子感靠的是密度下降，所以给个平方尾巴。 */
        f.m.material.opacity = f.kind === 'puff' ? Math.pow(1-k, .6) : 1-k;
      }
      if(k>=1){
        if(f.m.geometry) f.m.geometry.dispose();
        if(f.m.material) f.m.material.dispose();
        S.remove(f.m);
        this.fx.splice(i,1);
      }
    }

    /* 相机：极缓慢的呼吸 + 跳桌时震 */
    this.shake = Math.max(0, (this.shake||0) - dt*3.2);
    const sx = portrait ? 0 : (Math.random()-.5)*this.shake*0.5;
    const sy = portrait ? 0 : (Math.random()-.5)*this.shake*0.5;
    const drift = portrait ? 0 : Math.sin(t*0.22);
    this.cam.position.set(sx, this.baseCamY + drift*0.14 + sy, 22);
    this.cam.lookAt(sx*0.5, 3.2 + drift*0.09, 0);

    /* 后期 uniform */
    this.grain.uniforms.uTime.value = t;
    this.bloom.strength = 0.18 + this.shake*0.34;

    this.composer.render();
  }

  /* ══════════ 自适应画质 ══════════
     为什么需要它：画面开销几乎全在后期链路（bloom + bokeh + 颗粒），
     而后期是**填充率**开销 —— 按像素数走，跟场景复杂度基本无关
     （全场只有 122 个 draw call / 1.04 万三角形）。同一份代码在独显
     + 1080p 上很流畅，在集显 + HiDPI 上就掉到三十几帧，表现为
     「卡卡的、拖人不跟手」。固定降画质会白白牺牲好机器上的观感，
     所以改成按实测帧时间自己找档。

     档位（0 最好 → 3 最省）：
       0  像素比 1.5 + bokeh 开
       1  像素比 1.5 + bokeh 关   ← 省 41% 帧时间，只影响 2.24% 像素
       2  像素比 1.25 + bokeh 关
       3  像素比 1.0  + bokeh 关
     bokeh 排在降分辨率前面：它用 41% 的帧时间换后墙/台口那 2.24%
     像素的虚化，性价比远低于「全局变软」，所以先砍它。

     判据用 raw（真实帧间隔）而不是 dt（钳到 50ms 的那个）—— raw
     才是用户实际感受到的流畅度：
       坏：平均 > 24ms（不到 42fps），连续 2 个窗口（约 1 秒）就降档
       好：平均 < 18ms（贴着 vsync），连续 8 个窗口（约 4 秒）才升档
       18~24ms 是死区，两个方向都不动 —— 这条带就是防抖用的
     同一档失败两次就永久锁死、不再回升，避免反复横跳。 */
  setQuality(lvl){
    const Q = this._q;
    Q.lvl = lvl; Q.bad = 0; Q.good = 0;
    Q.cd = 1.0;                 /* 换档后冷却：跳过重建缓冲那一帧的尖峰 */
    this.qLevel = lvl;
    const dpr = window.devicePixelRatio || 1;
    const ratio = [Math.min(dpr,1.5), Math.min(dpr,1.5),
                   Math.min(dpr,1.25), Math.min(dpr,1.0)][lvl];
    if(this.bokeh) this.bokeh.enabled = (lvl === 0);
    if(this.renderer.getPixelRatio() !== ratio){
      this.renderer.setPixelRatio(ratio);
      /* composer 的缓冲尺寸 = CSS 尺寸 × 它自己的 pixelRatio，
         两个必须一起改，否则后期缓冲和画布对不上。 */
      if(this.composer && this.composer.setPixelRatio) this.composer.setPixelRatio(ratio);
    }
  }

  adaptQuality(raw){
    const Q = this._q;
    if(!Q) return;
    if(Q.cd > 0){ Q.cd -= raw; return; }
    Q.acc += raw; Q.n++;
    if(Q.acc < 0.5) return;                 /* 每 0.5s 评估一次 */
    /* raw 来自 Clock.getDelta()，单位是**秒**；阈值按毫秒写好读，这里换算。
       早先忘了换算，1.0（秒）去比 24（毫秒）恒为假，于是再卡的帧也被
       判成"好帧"，档位永远停在 0 —— 自适应等于没装。 */
    const avg = (Q.acc / Q.n) * 1000;
    Q.acc = 0; Q.n = 0;
    if(avg > 24){ Q.bad++; Q.good = 0; }
    else if(avg < 18){ Q.good++; Q.bad = 0; }
    else { Q.bad = 0; Q.good = 0; }         /* 死区：两边都不动 */
    if(Q.bad >= 2 && Q.lvl < 3){
      Q.fail[Q.lvl] = (Q.fail[Q.lvl] || 0) + 1;
      if(Q.fail[Q.lvl] >= 2) Q.lock = Math.max(Q.lock, Q.lvl + 1);
      this.setQuality(Q.lvl + 1);
    } else if(Q.good >= 8 && Q.lvl > Q.lock){
      this.setQuality(Q.lvl - 1);
    }
  }

  kick(v){ this.shake = Math.max(this.shake||0, v); }
}
