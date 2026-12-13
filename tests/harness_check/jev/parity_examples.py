"""Official llama.cpp verification step (docs/llamacpp_deploy_jev_en.md section 4):
score the 3 bundled cases with their reference renders, compare with observed_prob_yes.
Also checks choice vs noul give the same number. Sequential requests."""
import base64, json, time
from pathlib import Path
import httpx

HERE = Path(__file__).parent / "official_examples"
URL = "http://127.0.0.1:18499/v1/systemone"

def durl(p):
    mime = "image/png"
    return f"data:{mime};base64," + base64.b64encode(p.read_bytes()).decode()

for d in sorted(HERE.iterdir()):
    c = json.loads((d / "case.json").read_text())
    role = c["reference_render_of"]
    text = next(x["text"] for x in c["candidates"] if x["role"] == role)
    files = [durl(d / c["block_image"]), durl(d / c["reference_render"])]
    out = {}
    for qtype in ("choice", "noul"):
        q = {"type": "choice", "criteria": {"0": None, "1": None}} if qtype == "choice" else {"type": "noul"}
        t = time.perf_counter()
        r = httpx.post(URL, json={"state": text, "files": files, "questions": {"consistency": q}}, timeout=120)
        r.raise_for_status()
        a = r.json()["answers"]["consistency"]
        out[qtype] = (a["probabilities"]["1"] if qtype == "choice" else a["noul"], time.perf_counter() - t, r.json()["usage"]["input_tokens"])
    print(f"{d.name:24} choice={out['choice'][0]:.5f} noul={out['noul'][0]:.5f} ref={c['observed_prob_yes'][role]:.5f} "
          f"diff={abs(out['choice'][0]-c['observed_prob_yes'][role]):.4f} tokens={out['choice'][2]} t={out['choice'][1]:.2f}s")
