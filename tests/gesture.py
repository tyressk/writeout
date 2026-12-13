"""Ask MiniCPM-V 4.7 what gesture a burst of webcam frames shows. Usage: python gesture.py frame1.jpg [frame2.jpg ...]"""
import base64, io, json, sys, time
import httpx
from PIL import Image

URL = "http://127.0.0.1:18470/v1/chat/completions"
GESTURES = ["none", "thumbs_up", "thumbs_down", "thumb_sideways", "nodding_yes", "shaking_head_no", "waving",
            "pointing_left", "pointing_right", "holding_up_fingers", "covering_face", "shrugging"]
SCHEMA = {"type": "object", "properties": {
    "description": {"type": "string"},
    "gesture": {"enum": GESTURES},
    "fingers": {"type": "integer", "minimum": 0, "maximum": 10}},
    "required": ["description", "gesture", "fingers"]}

def frame(path):
    img = Image.open(path).convert("RGB"); img.thumbnail((960, 960))
    buf = io.BytesIO(); img.save(buf, "JPEG", quality=85)
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()}}

if __name__ == "__main__":
    paths = sys.argv[1:]
    prompt = (f"These are {len(paths)} webcam frames in time order, about 0.25 s apart. "
              "Describe what the person's head and hands do across the frames, then name the gesture. "
              "If they hold up fingers, count the raised fingers on all hands; otherwise fingers = 0.")
    t = time.perf_counter()
    r = httpx.post(URL, json={"temperature": 0, "max_tokens": 200,
        "messages": [{"role": "user", "content": [frame(p) for p in paths] + [{"type": "text", "text": prompt}]}],
        "response_format": {"type": "json_schema", "json_schema": {"schema": SCHEMA}}}, timeout=180)
    r.raise_for_status()
    out = json.loads(r.json()["choices"][0]["message"]["content"])
    print(f"{out['gesture']}  fingers={out['fingers']}  ({time.perf_counter()-t:.1f}s)\n  {out['description']}")
