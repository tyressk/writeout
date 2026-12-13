"""Render candidate texts with the official renderer's HTML/CSS in headless Chromium.

Re-implements, for plain-text candidates (no LaTeX, no tables), what
OpenBMB/MiniCPM-OCR scripts/minicpm-ocr-jev/renderer/render_module/render_label.py does:
  prepare_render_content -> _markdown_to_html(extensions=[tables, fenced_code, nl2br])
  wrap_html CSS (font-size 18px, line-height 2.0, p margin .2em, #capture-area inline-block)
  TABLE_LAYOUT_SCRIPT no-table branch (keep aspect <= 8, width 480..1200)
  context viewport 1600x1200, device_scale_factor 1 (text class)
  #capture-area screenshot -> _trim_white_border(padding=16)
Usage: python render_chromium.py texts.json OUTDIR [--font-first "DejaVu Sans"]
Needs: playwright (+ chromium), markdown, Pillow (the pinned versions from the official requirements.txt).
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import re
import sys
from pathlib import Path

import markdown as md_lib
from PIL import Image, ImageChops
from playwright.async_api import async_playwright

STACK = ('-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", "Source Han Sans SC", '
         '"WenQuanYi Micro Hei", "Microsoft YaHei", SimSun, sans-serif')

LAYOUT_JS = r"""() => {
    const area = document.getElementById('capture-area');
    const MIN_TEXT_WIDTH = 480, MAX_TEXT_WIDTH = 1200, MAX_ASPECT_RATIO = 8, MIN_MEANINGFUL_WIDTH = 1;
    const clearTextWidth = () => { area.style.width = ''; area.style.maxWidth = ''; area.style.whiteSpace = '';
        area.style.wordBreak = ''; area.style.overflowWrap = ''; area.style.boxSizing = '';
        for (const el of area.querySelectorAll('*')) { el.style.maxWidth = ''; el.style.wordBreak = ''; el.style.overflowWrap = ''; } };
    const applyTextWidth = (width) => { const px = `${Math.round(width)}px`; area.style.width = px; area.style.maxWidth = px;
        area.style.whiteSpace = 'normal'; area.style.wordBreak = 'break-word'; area.style.overflowWrap = 'anywhere';
        area.style.boxSizing = 'border-box';
        for (const el of area.querySelectorAll('*')) { el.style.maxWidth = '100%';
            if (!['PRE', 'CODE'].includes(el.tagName)) { el.style.wordBreak = 'break-word'; el.style.overflowWrap = 'anywhere'; } } };
    const measure = () => { const rect = area.getBoundingClientRect();
        const width = Math.max(MIN_MEANINGFUL_WIDTH, rect.width || area.scrollWidth || 0);
        const height = Math.max(MIN_MEANINGFUL_WIDTH, rect.height || area.scrollHeight || 0);
        return {width, height, ratio: width / height}; };
    clearTextWidth();
    const natural = measure();
    if (natural.ratio <= MAX_ASPECT_RATIO || natural.width <= MIN_TEXT_WIDTH) return;
    let high = Math.min(MAX_TEXT_WIDTH, natural.width);
    applyTextWidth(high);
    if (measure().ratio <= MAX_ASPECT_RATIO) return;
    let low = MIN_TEXT_WIDTH;
    applyTextWidth(low);
    if (measure().ratio > MAX_ASPECT_RATIO) return;
    let best = low;
    for (let i = 0; i < 12; i += 1) { const mid = (low + high) / 2; applyTextWidth(mid);
        if (measure().ratio <= MAX_ASPECT_RATIO) { best = mid; low = mid; } else { high = mid; } }
    applyTextWidth(best);
}"""


def to_html(text: str) -> str:
    text = re.sub(r"(?m)^(\s*\d+)\.\s", r"\1\\. ", text)
    text = re.sub(r"_{3,}", lambda m: "\\_" * len(m.group()), text)
    return md_lib.markdown(text, extensions=["tables", "fenced_code", "nl2br"])


def page_html(content: str, stack: str) -> str:
    return f"""<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
body {{ font-family: {stack}; padding: 0; margin: 0; background: #fff; font-size: 18px; line-height: 2.0; }}
p {{ margin: 0.2em 0; }}
#capture-area {{ display: inline-block; }}
</style></head><body><div id="capture-area">{content}</div></body></html>"""


def trim(img: Image.Image, padding: int = 16) -> Image.Image:
    bbox = ImageChops.difference(img, Image.new(img.mode, img.size, "white")).getbbox()
    if not bbox:
        return img
    return img.crop((max(bbox[0] - padding, 0), max(bbox[1] - padding, 0),
                     min(bbox[2] + padding, img.width), min(bbox[3] + padding, img.height)))


async def main(texts_path: str, outdir: str, font_first: str | None) -> None:
    texts = json.loads(Path(texts_path).read_text())
    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    stack = (f'"{font_first}", ' + STACK) if font_first else STACK
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--disable-gpu", "--font-render-hinting=none"] if "--hinting-none" in sys.argv else ["--disable-gpu"])
        ctx = await browser.new_context(viewport={"width": 1600, "height": 1200}, device_scale_factor=1.0)
        page = await ctx.new_page()
        for t in texts:
            await page.set_content(page_html(to_html(t), stack), wait_until="domcontentloaded")
            await page.evaluate("() => document.fonts.ready")
            await page.evaluate(LAYOUT_JS)
            box = await page.evaluate("() => { const r = document.getElementById('capture-area').getBoundingClientRect();"
                                      " return {x: r.x, y: r.y, width: Math.max(1, r.width), height: Math.max(1, r.height)}; }")
            buf = await page.screenshot(type="png", clip=box)
            img = trim(Image.open(io.BytesIO(buf)).convert("RGB"))
            img.save(out / f"{hashlib.sha1(t.encode('utf-8')).hexdigest()[:16]}.png")
        fam = await page.evaluate("() => getComputedStyle(document.body).fontFamily")
        await browser.close()
    print(f"rendered {len(texts)} -> {out} (font-family css: {fam})")


if __name__ == "__main__":
    ff = sys.argv[sys.argv.index("--font-first") + 1] if "--font-first" in sys.argv else None
    asyncio.run(main(sys.argv[1], sys.argv[2], ff))
