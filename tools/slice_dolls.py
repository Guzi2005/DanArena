# -*- coding: utf-8 -*-
"""
把 6 张「五帧横排」素材切成 30 张单帧 PNG（去白底 / 底部对齐 / 统一画布）。

四个必须处理干净的问题，否则切完直接上场会露馅：

1. **帧边界不能等宽切。** AI 生成的 5 帧图，帧间白色空隙宽度不等，
   人物手臂还会越过名义边界。等宽 W//5 切分会把邻居的手臂切进来，
   场上表现为凭空多出半只手。这里先按「逐列非白像素统计」找出真实
   白色间隙，再按间隙切成 nf 段。

2. **去白底要做两遍。** 一遍是近白低饱和 → 全透明；另一遍是半透明
   边缘去白晕（JPEG 压缩在白边留一圈近白杂色，不处理会在聚光灯下
   出现一圈发亮的白边）。

3. **各帧不能独立裁剪。** 说话帧抬手时画布会变高，独立裁剪会导致
   切帧时角色脚底上下跳。这里取 5 帧 bbox 的**并集**作为统一画布，
   再统一缩放、统一底部对齐。

4. **去碎屑用 8 邻域 + 大块豁免。** 4 邻域会漏掉与主体仅对角接触的
   噪点；但伞尖、袖摆这类真实细节也可能被切成小块，所以面积够大
   的连通块一律保留，只清碎屑。

**只切新角色**：加一个角色时在命令行指定角色 ID，
不必把 6 张全重切（省时间，也避免动到已经调好的旧素材）。
用法：  python tools/slice_dolls.py luxun      # 只切指定角色
        python tools/slice_dolls.py --all      # 6 张全重切
"""
import io, json, os, sys
from PIL import Image

SRC = os.environ.get('DANARENA_SHEETS', os.path.expanduser('~/.workbuddy/clipboard-images'))
DST = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'assets', 'dolls')

# 6 张图 → 角色（按用户标注顺序）
SHEETS = [
    ("luxun",  "clipboard-2026-10-04T14-39-43-936Z-459474b7.jpg"),  # 鲁迅
    ("aq",     "clipboard-2026-10-04T14-39-43-934Z-20d858d2.jpg"),  # 阿Q
    ("belikov","clipboard-2026-10-04T14-39-43-938Z-35e23791.jpg"),  # 别里科夫
    ("kong",   "clipboard-2026-10-04T14-39-43-848Z-ed9b06f4.jpg"),  # 孔乙己
    ("xiang",  "clipboard-2026-10-04T14-39-43-932Z-d2b886b9.jpg"),  # 祥林嫂
    ("nietz",  "clipboard-2026-10-04T14-39-43-930Z-702ef99f.jpg"),  # 尼采
]

# 默认只切新增的那些；--all 才全量重切
ONLY = set(sys.argv[1:]) - {"--all"}
if not ONLY and "--all" not in sys.argv:
    sys.exit("请指定要切图的角色，或使用 --all。")

FRAMES = ["idle", "talk1", "talk2", "think", "bow"]
NF = len(FRAMES)
OUT = 384          # 单帧正方形边长
WHITE = 236        # 判定「白」的灰度阈值


def frame_cuts(sheet, nf):
    """找出 nf 帧的横向区间。

    观察原图：5 帧是规则排布的，帧间白隙只有 9~26px，且**不连续**
    （人物手臂常跨过名义边界，某处甚至完全没有白缝）。
    所以纯靠白隙切会碎成 3~4 段，纯等宽切又会把邻居的手臂切进来。

    采用「等宽为基准 + 吸附到最近白隙」：
      1. 先按等宽得到 nf 个名义边界（i*W/nf）
      2. 在每个名义边界附近 ±(W/nf*0.18) 窗口内找白色列段
      3. 有白段就把边界挪到该段中点；没有就保持等宽
    这样既能修正 AI 排版的累积偏移，又不会因为某处没白缝而崩。
    """
    g = sheet.convert("L")
    w, h = g.size
    px = g.load()
    colhit = bytearray(w)
    for x in range(w):
        n = 0
        for y in range(0, h, 2):
            if px[x, y] < WHITE:
                n += 1
                if n > 3:
                    break
        colhit[x] = 1 if n else 0

    # 收集所有 ≥4px 的连续白列段
    runs, st = [], None
    for x in range(w):
        if not colhit[x]:
            if st is None:
                st = x
        else:
            if st is not None and x - st >= 4:
                runs.append((st, x))
            st = None
    if st is not None and w - st >= 4:
        runs.append((st, w))

    cell = w / nf
    win = int(cell * 0.18)
    bounds = [0]
    for i in range(1, nf):
        nom = int(round(i * cell))
        lo, hi = max(1, nom - win), min(w - 1, nom + win)
        # 窗口内选**离名义边界最近**的白段中心
        best, bestd = None, 10 ** 9
        for a, b in runs:
            if b < lo or a > hi:
                continue
            mid = (a + b) // 2
            d = abs(mid - nom)
            if d < bestd:
                best, bestd = mid, d
        bounds.append(best if best is not None else nom)
    bounds.append(w)

    cuts = [(bounds[i], bounds[i + 1]) for i in range(nf)]
    # 强制单调且最小宽度，防止病态输入把某帧压成 0
    for i in range(1, nf):
        if cuts[i][0] <= cuts[i - 1][0]:
            cuts[i] = (cuts[i - 1][0] + 1, cuts[i][1])
    return cuts


def cut_white(im):
    """近白且低饱和 → 全透明。"""
    im = im.convert("RGBA")
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, _ = px[x, y]
            mx, mn = max(r, g, b), min(r, g, b)
            if mn >= 232 and (mx - mn) <= 16:
                px[x, y] = (r, g, b, 0)
    return im


def despill(im):
    """半透明边缘去白晕：用颜色暗度换掉白边，避免聚光灯下出现亮边。"""
    im = im.convert("RGBA")
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0 or a > 210:
                continue
            if min(r, g, b) >= 218:
                k = a / 255.0
                px[x, y] = (int(88 + (r - 88) * k), int(78 + (g - 78) * k),
                            int(70 + (b - 70) * k), a)
    return im


def despeckle(im, keep_area=260):
    """清孤立碎屑。

    关键前提：**必须先闭运算**。
    原图里衣服的褶皱、袖口与主体是连着的，但 LANCZOS 降采样到 384px
    时这些 1~2px 的细连接会被打断，袖口就变成一个孤立小块。
    早先两版判据都失败，正是因为治错了病：
      · 位置判据（贴内容边缘就豁免）—— 噪点和袖口都在边缘，全部豁免
      · 颜色判据（块内偏白才删）—— 碎片是衣服本色，不是白的
    正确做法是补上断裂（闭运算），让该连的连上，
    剩下真正孤立的才是 AI 背景噪点。
    """
    from PIL import ImageFilter
    a = im.getchannel("A")
    # 闭运算 = 先膨胀再腐蚀，只在 alpha 上做
    a = a.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.MinFilter(5))
    im = im.copy()
    im.putalpha(a)

    w, h = im.size
    px = im.load()
    seen = bytearray(w * h)
    keep = bytearray(w * h)
    for y0 in range(h):
        for x0 in range(w):
            i0 = y0 * w + x0
            if seen[i0] or px[x0, y0][3] < 8:
                continue
            stack = [(x0, y0)]
            seen[i0] = 1
            cells = []
            while stack:
                x, y = stack.pop()
                cells.append(y * w + x)
                for dy in (-1, 0, 1):
                    ny = y + dy
                    if ny < 0 or ny >= h:
                        continue
                    for dx in (-1, 0, 1):
                        nx = x + dx
                        if nx < 0 or nx >= w:
                            continue
                        j = ny * w + nx
                        if not seen[j] and px[nx, ny][3] >= 8:
                            seen[j] = 1
                            stack.append((nx, ny))
            if len(cells) >= keep_area:
                for i in cells:
                    keep[i] = 1
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if px[x, y][3] >= 8 and not keep[i]:
                px[x, y] = (0, 0, 0, 0)
    return im


def alpha_bbox(im, thr=8):
    return im.getchannel("A").point(lambda v: 255 if v > thr else 0).getbbox()


os.makedirs(DST, exist_ok=True)

# common.json 是累加的：--all 模式才从零重建，
# 否则只切新角色时要把旧条目的元数据带上，否则 manifest 会丢角色。
MANIFEST = os.path.join(DST, "common.json")
manifest = {}
if ONLY and os.path.exists(MANIFEST):
    with io.open(MANIFEST, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    print("(增量模式，保留 %d 个已有角色元数据)" % len(manifest))
stats = []

for key, fn in SHEETS:
    if key in ONLY and ONLY != set():
        pass                       # 命中 ONLY 的就是要切的新角色
    elif ONLY:
        print("SKIP %-8s (已存在，ONLY 模式跳过)" % key)
        continue
    p = os.path.join(SRC, fn)
    if not os.path.exists(p):
        print("MISS", key, p)
        sys.exit(1)
    sheet = Image.open(p).convert("RGB")
    W, H = sheet.size

    cuts = frame_cuts(sheet, NF)
    if cuts[0][0] > 10 or cuts[-1][1] < W - 10:
        stats.append("%s 边距异常 left=%d right=%d" % (key, cuts[0][0], W - cuts[-1][1]))

    frames = [despill(cut_white(sheet.crop((a, 0, b, H))))
              for a, b in cuts]

    # 统一画布：5 帧 bbox 的并集
    boxes = [b for b in (alpha_bbox(f) for f in frames) if b]
    x0 = min(b[0] for b in boxes)
    y0 = min(b[1] for b in boxes)
    x1 = max(b[2] for b in boxes)
    y1 = max(b[3] for b in boxes)
    padx = int((x1 - x0) * 0.02)          # 左右留 2%，别切到衣缘
    x0 = max(0, x0 - padx)
    x1 = min(W, x1 + padx)

    bw, bh = x1 - x0, y1 - y0
    scale = OUT / bh
    nw = max(1, int(round(bw * scale)))
    if nw > OUT:                            # 太宽：改由宽度撑满
        scale = OUT / bw
        nw = OUT
    oh = int(round(bh * scale))

    for name, f in zip(FRAMES, frames):
        canvas = Image.new("RGBA", (OUT, OUT), (0, 0, 0, 0))
        scaled = f.crop((x0, y0, x1, y1)).resize((nw, oh), Image.LANCZOS)
        ox, oy = (OUT - nw) // 2, OUT - oh
        canvas.paste(scaled, (ox, oy), scaled)
        # LANCZOS 边缘可能又带出白底，底部几行再清一次
        cp = canvas.load()
        for yy in range(OUT - 1, max(OUT - 5, 0) - 1, -1):
            for xx in range(OUT):
                r, g, b, a = cp[xx, yy]
                if a and min(r, g, b) >= 226 and (max(r, g, b) - min(r, g, b)) <= 18:
                    cp[xx, yy] = (r, g, b, 0)
        # 去碎屑放在贴完画布之后：LANCZOS 缩放会重新引入
        # 半透明边缘噪点，此时才是最终形态。
        canvas = despeckle(canvas, keep_area=260)
        canvas.save(os.path.join(DST, key + "_" + name + ".png"), "PNG", optimize=True)

    manifest[key] = {
        "frames": FRAMES,
        "canvas": OUT,
        "contentW": nw,
        "contentH": oh,
        "cuts": cuts,
        "sheet": [W, H],
    }
    print("%-8s cuts=%s  content %dx%d" % (
        key, [b - a for a, b in cuts], nw, oh))

for s in stats:
    print("WARN", s)

with io.open(MANIFEST, "w", encoding="utf-8") as f:
    f.write(json.dumps(manifest, ensure_ascii=False, indent=1))
print("\nOK -> %d 个角色 -> %s" % (len(manifest), DST))
