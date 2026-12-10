# -*- coding: utf-8 -*-
"""生成「?」自定义角色的纸偶帧（assets/dolls/custom_*.png）。

自定义角色没有既定人设，所以外形画成一个**中性的纸人**：
纸色剪影 + 墨线勾边，胸前一枚问号。五帧只改姿态（直立 / 开口 / 侧头 /
鞠躬），五官留白 —— 台上不抢戏，等学员自己把它写成谁。
与 slice_dolls.py / make_bust.py 一样是素材脚本，换素材时重跑。
"""
import os
from PIL import Image, ImageDraw, ImageFont

S = 384
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'assets', 'dolls')
OUT = os.path.abspath(OUT)

PAPER = (228, 216, 186, 255)
PAPER_D = (198, 185, 154, 255)
INK = (56, 42, 26, 255)
FONT = 'C:/Windows/Fonts/arialbd.ttf'


def font(size):
    try:
        return ImageFont.truetype(FONT, size)
    except Exception:
        return ImageFont.load_default()


def figure(pose):
    """pose: idle | talk1 | talk2 | think | bow"""
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = S // 2
    # 姿态：整体前倾量、头部偏移、是否张嘴
    lean = {'idle': 0, 'talk1': 5, 'talk2': 8, 'think': 0, 'bow': 26}[pose]
    head_dx = {'idle': 0, 'talk1': 2, 'talk2': 3, 'think': 9, 'bow': 16}[pose]
    head_dy = {'idle': 0, 'talk1': 1, 'talk2': 2, 'think': -3, 'bow': 20}[pose]
    mouth = {'idle': 0, 'talk1': 1, 'talk2': 2, 'think': 0, 'bow': 0}[pose]

    hy = 104 + head_dy
    hx = cx + head_dx - lean // 3

    # 躯干：上窄下宽的袍子（鞠躬时整体下压）
    top = 152 + lean
    bot = 344 + lean // 2
    tw, bw = 66, 78
    body = [(hx - tw, top), (hx + tw, top), (hx + bw, bot), (hx - bw, bot)]
    d.polygon(body, fill=PAPER, outline=INK)

    # 袍子暗面（右侧），给一点体积
    d.polygon([(hx + 10, top), (hx + tw, top), (hx + bw, bot), (hx + 26, bot)], fill=PAPER_D)

    # 手臂：两侧顺下来的两条
    for sgn in (-1, 1):
        ax = hx + sgn * (tw + 12)
        d.rounded_rectangle([ax - 11, top + 8, ax + 11, top + 118], radius=11,
                            fill=PAPER, outline=INK)

    # 颈 + 头
    d.rectangle([hx - 13, hy + 40, hx + 13, top + 6], fill=PAPER, outline=INK)
    d.ellipse([hx - 46, hy - 52, hx + 46, hy + 52], fill=PAPER, outline=INK)
    # 极简五官：两点眼 + 一笔嘴（与整体「概括性」一致，不做写实脸）
    for sgn in (-1, 1):
        d.ellipse([hx + sgn * 17 - 4, hy - 8, hx + sgn * 17 + 4, hy], fill=INK)
    if mouth:
        d.ellipse([hx - 12, hy + 16, hx + 12, hy + 16 + 10 * mouth], fill=INK)
    else:
        d.line([hx - 11, hy + 20, hx + 11, hy + 20], fill=INK, width=3)

    # 胸前问号
    f = font(84)
    d.text((hx, top + 56), '?', font=f, fill=INK, anchor='mm')

    # 落地投影
    d.ellipse([hx - 74, bot - 8, hx + 74, bot + 12], fill=(24, 16, 10, 70))
    return img


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for p in ('idle', 'talk1', 'talk2', 'think', 'bow'):
        figure(p).save(os.path.join(OUT, 'custom_%s.png' % p))
    print('wrote 5 frames ->', OUT)
