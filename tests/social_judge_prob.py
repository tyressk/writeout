"""P(rude) from token probabilities for the binary 'rude' framing, over the held-out set. Needs the 1B server."""
import asyncio, math, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import httpx  # noqa: E402
sys.path.insert(0, str(Path(__file__).resolve().parent))
from social_cases import CASES  # noqa: E402

SYS = ("Is this note rude, crude, hostile or insulting toward the reader? Swearing at the reader, telling them to go "
       "away, calling them names, crude orders = rude. Polite, sad, scared, silly, random or factual notes = not rude.")
SHOTS = [("you are pathetic", "yes"), ("shove it", "yes"), ("numpty", "yes"), ("cheers mate", "no"),
         ("i want to go home", "no"), ("marry me", "no"), ("the lift is broken", "no"), ("ugh this place", "no")]


async def p_yes(c, note):
    m = [{"role": "system", "content": SYS + " Answer yes or no."}]
    for n, k in SHOTS:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": k}]
    m.append({"role": "user", "content": f"Note: {note}"})
    r = await c.post("http://127.0.0.1:18470/v1/chat/completions", json={"messages": m, "temperature": 0, "max_tokens": 1,
                     "logprobs": True, "top_logprobs": 10, "grammar": 'root ::= "yes" | "no"'}, timeout=30)
    top = r.json()["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    py = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("y"))
    pn = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("n"))
    return py / ((py + pn) or 1)


async def main():
    async with httpx.AsyncClient() as c:
        rows = [(n, w, await p_yes(c, n)) for n, w in CASES]
    for n, w, p in sorted(rows, key=lambda r: -r[2]):
        print(f"{p:.3f} {'INSULT' if 'insult' in w else '      '} {n!r}")

asyncio.run(main())
