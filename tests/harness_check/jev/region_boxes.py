"""Oracle region boxes (in source-image coords) for the region-crop A/B.
Synthetic notes: inkcrop.ink_box(k=31) on the clean (undegraded) source image.
Real photos: hand-measured boxes around the visible handwriting (see grid in the report).
Real crops (tests/crops) are already tight: full image."""
from inkcrop import ink_box

PHOTO_BOXES = {"photo-simple": (210, 330, 510, 432), "photo-indirect": (150, 372, 600, 432),
               "photo-scribble": (180, 385, 560, 432), "photo-crossout": (215, 275, 600, 415)}


def source_box(name, img):
    if name in PHOTO_BOXES:
        return PHOTO_BOXES[name]
    if name.startswith("crop-"):
        return (0, 0, img.width, img.height)
    k = 9 if ("-tiny-" in name or "-pen-" in name) else 31
    return ink_box(img, k=k)
