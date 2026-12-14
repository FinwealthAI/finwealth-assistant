#!/usr/bin/env python3
"""Vẽ lại logo Home Wallet (chữ F trên nền gradient xanh–tím, giống logo-mark trong index.html) thành icon app.

Icon iOS phải là hình vuông đặc, không bo góc, không trong suốt: iOS tự bo góc khi hiển thị.
Chạy:  python3 ios-app/make-icons.py   → ghi vào WalletUIClone/icons/
"""
import os
from PIL import Image, ImageDraw

SIZES = {'apple-touch-icon.png': 180, 'icon-192.png': 192, 'icon-512.png': 512, 'icon-1024.png': 1024}
START, END = (0x1a, 0x73, 0xe8), (0x4f, 0x46, 0xe5)   # gradient của logo
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'WalletUIClone', 'icons')
WORK = 2048   # vẽ lớn rồi thu nhỏ để nét mượt


def gradient(size):
    # Gradient chéo từ góc trên-trái tới góc dưới-phải, như logo gốc.
    img = Image.new('RGB', (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip(START, END))
    return img


def draw_mark(size):
    img = gradient(size)
    draw = ImageDraw.Draw(img)
    # Nét chữ F lấy từ path của logo (hệ toạ độ 28x28): M9 21V7H20 và M9 13H17, nét 2.2, đầu tròn.
    scale = size / 28 * 1.3                       # to hơn logo nhỏ một chút để icon đọc được
    ox, oy = size / 2 - 14.5 * scale, size / 2 - 14 * scale   # đặt tâm chữ F vào giữa icon
    pt = lambda x, y: (ox + x * scale, oy + y * scale)
    width = 2.2 * scale
    for path in ([(9, 21), (9, 7), (20, 7)], [(9, 13), (17, 13)]):
        points = [pt(*p) for p in path]
        draw.line(points, fill='white', width=round(width), joint='curve')
        for x, y in points:   # đầu và khớp tròn
            r = width / 2
            draw.ellipse((x - r, y - r, x + r, y + r), fill='white')
    return img


def draw_splash(master):
    # Màn hình khởi động: nền giống nền giao diện, logo bo góc ở giữa. Ảnh vuông 2732 được iOS phóng kín màn hình
    # (scaleAspectFill) nên chỉ phần giữa luôn hiện đủ; logo nhỏ để không bị cắt trên mọi cỡ máy.
    size, logo = 2732, 560
    img = Image.new('RGB', (size, size), (0xf0, 0xf2, 0xf5))
    tile = master.resize((logo * 2, logo * 2), Image.LANCZOS)
    mask = Image.new('L', tile.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, *tile.size), radius=int(tile.size[0] * 8 / 28), fill=255)
    tile = tile.resize((logo, logo), Image.LANCZOS)
    mask = mask.resize((logo, logo), Image.LANCZOS)
    img.paste(tile, ((size - logo) // 2, (size - logo) // 2), mask)
    return img


def main():
    os.makedirs(OUT, exist_ok=True)
    master = draw_mark(WORK)
    for name, size in SIZES.items():
        master.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name), optimize=True)
        print('wrote', name, size)
    # Asset của dự án Xcode (nếu đã chạy `cap add ios`).
    assets = os.path.join(os.path.dirname(OUT), '..', 'ios-app', 'ios', 'App', 'App', 'Assets.xcassets')
    if os.path.isdir(assets):
        master.resize((1024, 1024), Image.LANCZOS).save(os.path.join(assets, 'AppIcon.appiconset', 'AppIcon-512@2x.png'), optimize=True)
        splash = draw_splash(master)
        for name in ('splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png'):
            splash.save(os.path.join(assets, 'Splash.imageset', name), optimize=True)
        print('wrote Xcode AppIcon + Splash')


if __name__ == '__main__':
    main()
