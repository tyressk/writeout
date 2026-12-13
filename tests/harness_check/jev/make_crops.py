"""Region-crop A/B input: same degraded images, cropped to the oracle text region (region_boxes.py).
Writes data/imgs_crop/*.png and data/items_crop.jsonl (same ids/texts/labels as items.jsonl)."""
import hashlib, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_dataset as bd
import pipeline
from region_boxes import source_box

HERE = Path(__file__).resolve().parent
out = HERE / "data" / "imgs_crop"
out.mkdir(parents=True, exist_ok=True)
paths = {}
for name, kind, truth, img in bd.sources():
    box = source_box(name, img.convert("RGB"))
    for lv in bd.LEVELS:
        small = pipeline.degrade(img, lv)
        s = small.width / img.width
        b = (int(box[0] * s), int(box[1] * s), max(int(box[0] * s) + 2, round(box[2] * s)), max(int(box[1] * s) + 2, round(box[3] * s)))
        iid = f"{name}@{lv}"
        p = out / f"{hashlib.sha1(iid.encode()).hexdigest()[:12]}.png"
        small.crop(b).save(p)
        paths[iid] = str(p.relative_to(HERE))
with open(HERE / "data" / "items_crop.jsonl", "w") as f:
    for l in open(HERE / "data" / "items.jsonl"):
        it = json.loads(l)
        it["img"] = paths[it["id"].split("|")[0]]
        f.write(json.dumps(it) + "\n")
print(len(paths), "crops")
