"""Fake-webcam frames for the headless playthrough (run.sh; run from the repo root with the .venv python).
Writes 1280x720 JPEGs into OUT: empty.jpg, note_<slug>.jpg for each text, thumbsup/thumbsdown/sideways."""
import sys, re, random
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageOps
sys.path.insert(0, 'server/tests'); sys.path.insert(0, 'server')
import notegen

OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
NOTES = sys.argv[2:]
W, H = 1280, 720

def empty():
    f = Image.new('RGB', (W, H)); d = ImageDraw.Draw(f)
    for y in range(H):
        v = 205 - y // 12; d.line([(0, y), (W, y)], fill=(v + 22, v, v - 18))
    d.rectangle((60, 60, 230, 170), fill=(200, 200, 196))
    d.ellipse((520, 60, 760, 360), fill=(62, 46, 38))
    d.rectangle((470, 330, 810, 720), fill=(70, 80, 95))   # shoulders/shirt
    return f.filter(ImageFilter.GaussianBlur(0.6))

empty().save(OUT / 'empty.jpg', quality=90)
for t in NOTES:
    slug = re.sub(r'[^a-z0-9]+', '_', t.lower()).strip('_')
    notegen.make_scene(t, 'big', seed=len(t), bg='warm', paper_frac=0.3).save(OUT / f'note_{slug}.jpg', quality=90)
    print('note', slug)
notegen.make_scene('', 'big', seed=3, bg='warm', paper_frac=0.3).save(OUT / 'blank.jpg', quality=90)
notegen.make_scene('BIKE STORE', 'big', seed=5, bg='warm', paper_frac=0.012).save(OUT / 'note_small.jpg', quality=90)
FR = Path('tests/agent_feasibility/presence/frames')
up = Image.open(FR / 'gest_thumbsup_f1.jpg').convert('RGB').resize((W, H))
up.save(OUT / 'thumbsup.jpg', quality=90)
Image.open(FR / 'gest_sideways_f1.jpg').convert('RGB').resize((W, H)).save(OUT / 'sideways.jpg', quality=90)
# There is no thumbs-down photo: one is made from the thumbs-up photo, first by flipping the whole frame,
crop = Image.open(FR / 'gest_thumbsup_crop.jpg').convert('RGB')
print('crop size', crop.size)
ImageOps.flip(up).save(OUT / 'thumbsdown_flip.jpg', quality=90)
# then by rotating just the hand region 180 degrees in place (640x360 source coords).
src = Image.open(FR / 'gest_thumbsup_f1.jpg').convert('RGB')
b = (115, 170, 335, 360)
td = src.copy(); td.paste(src.crop(b).rotate(180), (b[0], b[1]))
td.resize((W, H)).save(OUT / 'thumbsdown.jpg', quality=90)
print('done')
