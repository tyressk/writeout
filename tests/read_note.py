"""Read a note image: OCR text + Jev confidence. Usage: python read_note.py image [...]"""
import sys
from pathlib import Path
from ocr_test import ocr
from jev_test import jev

for a in sys.argv[1:]:
    p = Path(a)
    text, t1 = ocr(p)
    score, t2 = jev(p, text)
    verdict = "clear" if score >= 0.8 else "unsure" if score >= 0.3 else "can't read"
    print(f"--- {p.name}\n{text}\n[Jev {score:.3f} = {verdict}]  ocr {t1:.1f}s + jev {t2:.1f}s\n")
