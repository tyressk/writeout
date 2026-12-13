# Noisy / swaying fake-webcam frames of one note for sway.mjs. argv: FEEDS dir (has note_the_green_cage_with_bikes.jpg).
import sys, random, math
from pathlib import Path
from PIL import Image, ImageChops
D = Path(sys.argv[1]); W, H = 1280, 720
im = Image.open(D / 'note_the_green_cage_with_bikes.jpg').convert('RGB')
def noisy(img, sigma, seed, dx=0, dy=0):
    random.seed(seed)
    img = ImageChops.offset(img, dx, dy)
    n = Image.effect_noise((W, H), sigma).convert('L')
    return ImageChops.add(img, Image.merge('RGB', (n, n, n)), 1.0, -128)
random.seed(7)
for i in range(8):   # A: random +-1 px
    noisy(im, 1.5, 200 + i, random.randint(-1, 1), random.randint(-1, 1)).save(D / f'jA_{i}.jpg', quality=90)
for i in range(18):  # B: smooth sway +-2 px, 1.2 s period at 15 fps
    noisy(im, 1.5, 300 + i, round(2 * math.sin(2 * math.pi * i / 18)), round(1 * math.cos(2 * math.pi * i / 18))).save(D / f'jB_{i}.jpg', quality=90)
for i in range(18):  # C: smooth sway +-1 px
    noisy(im, 1.5, 400 + i, round(1 * math.sin(2 * math.pi * i / 18)), 0).save(D / f'jC_{i}.jpg', quality=90)
print('ok')
