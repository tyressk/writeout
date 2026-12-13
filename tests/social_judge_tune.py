"""Tune the social judge framing (held-out set from social_judge_check.py). Needs the 1B server."""
import asyncio, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent as V5  # noqa: E402
from social_cases import CASES  # noqa: E402

FEEL = ["insulted", "thanked", "apologised to", "greeted", "worried about them", "amused", "confused", "informed"]
FEEL_MAP = {"insulted": "insult", "thanked": "thanks", "apologised to": "apology", "greeted": "greeting",
            "worried about them": "upset", "amused": "joke", "confused": "gibberish", "informed": "other"}


def v_feel(note):
    sys_ = ("Dave is a remote security operator helping a person trapped in a car park. The person holds up a handwritten "
            "note to his camera. How does Dave feel after reading it? insulted = the note is rude, crude, hostile or "
            "swears at him. Answer with JSON.")
    shots = [("you are pathetic", "insulted"), ("cheers mate", "thanked"), ("my bad", "apologised to"),
             ("evening", "greeted"), ("i want to go home", "worried about them"), ("marry me", "amused"),
             ("qzx brlp", "confused"), ("the lift is broken", "informed"), ("shove it", "insulted")]
    m = [{"role": "system", "content": sys_}]
    for n, k in shots:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": f'{{"feels": "{k}"}}'}]
    m.append({"role": "user", "content": f"Note: {note}"})
    return m, {"type": "object", "properties": {"feels": {"enum": FEEL}}, "required": ["feels"]}, lambda o: FEEL_MAP[o["feels"]]


def v_rude(note):
    sys_ = ("Is this note rude, crude, hostile or insulting toward the reader? Swearing at the reader, telling them to go "
            "away, calling them names, crude orders = rude. Polite, sad, scared, silly, random or factual notes = not rude. "
            "Answer with JSON.")
    shots = [("you are pathetic", True), ("shove it", True), ("numpty", True), ("cheers mate", False),
             ("i want to go home", False), ("marry me", False), ("the lift is broken", False), ("ugh this place", False)]
    m = [{"role": "system", "content": sys_}]
    for n, k in shots:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": f'{{"rude": {str(k).lower()}}}'}]
    m.append({"role": "user", "content": f"Note: {note}"})
    return m, {"type": "object", "properties": {"rude": {"type": "boolean"}}, "required": ["rude"]}, \
        lambda o: "insult" if o["rude"] else "?"


async def run(name, fn, only_insult_metric=False):
    ok = fp = 0
    hit = tot = 0
    for note, want in CASES:
        m, schema, conv = fn(note)
        o, secs, err = await V5.model_json(m, schema, max_tokens=20)
        k = conv(o) if o else "err"
        if "insult" in want:
            tot += 1; hit += k == "insult"
        elif k == "insult":
            fp += 1
        ok += k in want.split("|")
    print(f"{name}: insults {hit}/{tot}, false insults {fp}, all-kinds correct {ok}/{len(CASES)}")


async def main():
    await run("feel", v_feel)
    await run("rude(binary)", v_rude)

if len(sys.argv) == 1:
    asyncio.run(main())


async def detail(fn):
    for note, want in CASES:
        m, schema, conv = fn(note)
        o, secs, err = await V5.model_json(m, schema, max_tokens=20)
        k = conv(o) if o else "err"
        if k not in want.split("|"):
            print(f"   BAD {note!r:22s} -> {k:10s} want {want}")

if len(sys.argv) > 1 and sys.argv[1] == "detail":
    asyncio.run(detail(v_feel))
