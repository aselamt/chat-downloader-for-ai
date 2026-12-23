"""Draws the extension icon (a speech bubble with a download arrow): python3 tools/make-icon.py"""
from PIL import Image, ImageChops, ImageDraw
import os

icons = os.path.join(os.path.dirname(__file__), "..", "icons")
SIZE, SCALE = 1024, 4  # drawn at 4x and scaled down for smooth edges
TOP, BOTTOM = (99, 70, 229), (13, 148, 136)  # indigo to teal

def box(*values): return [v * SCALE for v in values]

def gradient(size):
    ramp = Image.new("RGB", (2, 2))
    middle = tuple((a + b) // 2 for a, b in zip(TOP, BOTTOM))
    for xy, color in (((0, 0), TOP), ((1, 0), middle), ((0, 1), middle), ((1, 1), BOTTOM)): ramp.putpixel(xy, color)
    return ramp.resize((size * 2, size * 2), Image.BILINEAR).crop((size // 2, size // 2, size // 2 + size, size // 2 + size))

def draw():
    side = SIZE * SCALE
    fill = gradient(side)
    tile = Image.new("L", (side, side), 0)
    ImageDraw.Draw(tile).rounded_rectangle([0, 0, side - 1, side - 1], radius=224 * SCALE, fill=255)

    bubble = Image.new("L", (side, side), 0)
    d = ImageDraw.Draw(bubble)
    d.rounded_rectangle(box(128, 148, 896, 764), radius=170 * SCALE, fill=255)
    d.polygon([tuple(box(232, 700)), tuple(box(198, 916)), tuple(box(470, 752))], fill=255)

    arrow = Image.new("L", (side, side), 0)
    d = ImageDraw.Draw(arrow)
    d.rounded_rectangle(box(454, 250, 570, 490), radius=30 * SCALE, fill=255)
    d.polygon([tuple(box(338, 440)), tuple(box(686, 440)), tuple(box(512, 612))], fill=255)
    d.rounded_rectangle(box(326, 646, 698, 708), radius=31 * SCALE, fill=255)

    white = Image.new("RGB", (side, side), (255, 255, 255))
    image = Image.composite(white, fill, ImageChops.subtract(bubble, arrow))
    image.putalpha(tile)
    return image.resize((SIZE, SIZE), Image.LANCZOS)

master = draw()
master.save(os.path.join(icons, "icon-master.png"), optimize=True)
for size in (512, 256, 128, 48, 32, 16):
    master.resize((size, size), Image.LANCZOS).save(os.path.join(icons, f"icon{size}.png"), optimize=True)
print("icons written")
