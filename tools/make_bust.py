#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""胸像剪影：从角色立绘裁出头肩，压成剪影，供角色卡使用。

用法（换素材后重跑）：
    python tools/make_bust.py

输入：src/assets/dolls/<key>_idle.png   （384×384 RGBA 立绘）
输出：src/assets/busts/<key>.png        （紧致裁切后的胸像，透明背景）

## 为什么裁到 0.48 而不是 0.58
角色立绘切片时做过统一规范（统一 384 画布、底部对齐、等比缩放），
所以「逐行量人物宽度」的曲线形状高度一致：

    y≈0        头顶
    y≈56~72    收窄成脖子（曲线低谷）
    y≈72~152   肩膀快速变宽
    y≈152~180  肩线平台
    y≈180+     躯干

0.58 取到 y=222，已经越过胸口到了腰 —— 输出是「一颗头 + 一大坨腰腹」，
牌上看不出肩线在哪。0.48 取到 y=184，正好是肩线平台再往下一点，
标准胸像的取景：头 + 肩 + 一点胸。

## 为什么不再压成单一墨色
早先把掩膜内所有像素填成同一个 INK，结果头和深色衣服焊成一坨 ——
鲁迅的黑长袍从肩膀往下连成一片，肩线、手臂、衣襟全没了。
改成按原图灰度分三档墨色：深色（头发/黑袍）、中间、浅色（脸/手/浅衣）。
牌面只有 63×128px，三档足够读出「这是个人」，再多反而显花。

分档前先高斯模糊：水彩立绘的明暗是渐变的，直接量化会出现碎斑。

## 剪影怎么压
不是简单二值化 —— 那样会丢掉帽檐、下巴处 alpha 的过渡。
做法：取 alpha 通道做阈值得到覆盖整个人的掩膜（再做一次闭运算
接上帽檐/下巴的锯齿），档位只填在掩膜内，边缘仍用原 alpha 过渡。
"""
import os
import sys
from PIL import Image, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'src', 'assets', 'dolls')
OUT = os.path.join(ROOT, 'src', 'assets', 'busts')

KEYS = ['luxun', 'aq', 'belikov', 'kong', 'xiang', 'nietz', 'custom',
        # 「？」的外观池：custom1..6 是六位市民立绘（见 _slice-citizens.py），
        # 每位也要有自己的牌面剪影 —— 战报/回顾窗按演员实际变体取图。
        'custom1', 'custom2', 'custom3', 'custom4', 'custom5', 'custom6']

# 胸像高度 = 整幅立绘高度的这个比例。推导见文件头。
BUST_H_RATIO = 0.48
# 三档墨色，由暗到亮。深色贴近 UI 的墨色，浅色仍压得住纸色底。
SHADE = ((22, 14, 10), (74, 57, 41), (128, 106, 80))
# 分档前的高斯模糊半径，压掉水彩渐变造成的碎斑
SHADE_BLUR = 1.7
# alpha 阈值：低于此视为背景
A_TH = 40


def head_top(alpha):
    """找头部实际顶端：从上往下第一个「连续若干行有足量不透明像素」的位置。
    跳过顶部可能存在的 1~2px 反锯齿噪声。"""
    px = alpha.load()
    w, h = alpha.size
    run = 0
    for y in range(h):
        cnt = sum(1 for x in range(0, w, 2) if px[x, y] > A_TH)
        # 采样一半宽度，>=3 个采样点算"这一行真的有东西"
        if cnt >= 3:
            run += 1
            if run >= 3:            # 连续 3 行都有 → 认定这是头
                return y - 2
        else:
            run = 0
    return 0


def make_one(key):
    src = os.path.join(SRC, key + '_idle.png')
    if not os.path.exists(src):
        print('  [skip] 缺素材：', src)
        return False
    im = Image.open(src).convert('RGBA')
    w, h = im.size
    alpha = im.split()[3]

    top = head_top(alpha)
    y0 = max(0, top - 3)                 # 头顶留一点点空气
    y1 = min(h, int(y0 + h * BUST_H_RATIO))

    bust = im.crop((0, y0, w, y1))
    ba = bust.split()[3]

    # 掩膜：先阈值，再做一次轻微闭运算把帽檐/下巴的锯齿接上
    mask = ba.point(lambda v: 255 if v > A_TH else 0)
    mask = mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))

    # 紧致裁切到实际内容，保证每张剪影四周留白一致
    bbox = mask.getbbox()
    if bbox:
        bust = bust.crop(bbox)
        ba = bust.split()[3]
        mask = mask.crop(bbox)

    # 三档明暗：灰度先模糊去碎斑，再量化。只填掩膜内的像素。
    gray = bust.convert('L').filter(ImageFilter.GaussianBlur(SHADE_BLUR))
    gp, ap, mp = gray.load(), ba.load(), mask.load()
    out = Image.new('RGBA', bust.size, (0, 0, 0, 0))
    op = out.load()
    W, H = bust.size
    for y in range(H):
        for x in range(W):
            if mp[x, y] < 128:
                continue
            v = gp[x, y]
            i = 0 if v < 70 else 1 if v < 140 else 2
            op[x, y] = SHADE[i] + (ap[x, y],)

    # 统一高度，宽度按比例（卡片用 object-fit:contain 显示）
    target_h = 220
    ratio = target_h / out.height
    out = out.resize((max(1, int(out.width * ratio)), target_h), Image.LANCZOS)

    os.makedirs(OUT, exist_ok=True)
    dst = os.path.join(OUT, key + '.png')
    out.save(dst)
    print('  [ok] %-9s %dx%d  (头顶 y=%d)' % (key, out.width, out.height, top))
    return True


def main():
    print('生成胸像剪影 →', OUT)
    ok = 0
    for k in KEYS:
        if make_one(k):
            ok += 1
    print('完成 %d/%d' % (ok, len(KEYS)))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
