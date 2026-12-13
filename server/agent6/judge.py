"""What is the player DOING with a note that no rule could place? A crude insult should get an answer, not "I can't
make sense of that", and the model judges it: no phrase is written into the code.

Three small V4.7 1B calls, run alongside EXTRACT on every note (agent6/turn.py). The model judges the social intent from a short list; code maps it to a line. No phrase lists: the
examples below are generic and the measured set (tests/social_judge_check.py) is held out from them."""
import asyncio
import math
import time

import agent as V5  # model_json (shared http client)

KINDS = ["insult", "apology", "thanks", "greeting", "upset", "joke", "gibberish", "other"]
SCHEMA = {"type": "object", "properties": {"kind": {"enum": KINDS}}, "required": ["kind"]}
SYSTEM = (
    "A person trapped in a car park holds handwritten notes up to a camera for Dave, a remote building operator who "
    "is trying to help them. Classify what the person is doing with this note, toward Dave:\n"
    "insult: rude, hostile, crude or abusive words aimed at Dave (telling him off, swearing at him, crude dismissals).\n"
    "apology: saying sorry.\n"
    "thanks: thanking him.\n"
    "greeting: hello, hi, good evening, asking how he is.\n"
    "upset: scared, panicking, tired, angry at the situation (not at Dave).\n"
    "joke: flirting, teasing, silly or playful messages.\n"
    "gibberish: random letters or words that mean nothing.\n"
    "other: anything else (requests, questions, facts).\n"
    "Answer with JSON.")
SHOTS = [("you are pathetic", "insult"), ("my bad", "apology"), ("cheers mate", "thanks"), ("evening dave", "greeting"),
         ("i want to go home", "upset"), ("marry me", "joke"), ("qzx brlp", "gibberish"), ("what floor am i on", "other")]


def messages(note: str) -> list:
    msgs = [{"role": "system", "content": SYSTEM}]
    for n, k in SHOTS:
        msgs += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": f'{{"kind": "{k}"}}'}]
    msgs.append({"role": "user", "content": f"Note: {' '.join(str(note or '').split())[:120]}"})
    return msgs


FEEL = ["insulted", "thanked", "apologised to", "greeted", "worried about them", "amused", "confused", "informed"]
FEEL_SYS = ("Dave is a remote security operator helping a person trapped in a car park. The person holds up a handwritten "
            "note to his camera. How does Dave feel after reading it? insulted = the note is rude, crude, hostile or "
            "swears at him. Answer with JSON.")
FEEL_SHOTS = [("you are pathetic", "insulted"), ("cheers mate", "thanked"), ("my bad", "apologised to"),
              ("evening", "greeted"), ("i want to go home", "worried about them"), ("marry me", "amused"),
              ("qzx brlp", "confused"), ("the lift is broken", "informed"), ("shove it", "insulted")]
RUDE_SYS = ("Is this note rude, crude, hostile or insulting toward the reader? Swearing at the reader, telling them to go "
            "away, calling them names, crude orders = rude. Polite, sad, scared, silly, random or factual notes = not "
            "rude. Answer yes or no.")
RUDE_SHOTS = [("you are pathetic", "yes"), ("shove it", "yes"), ("numpty", "yes"), ("cheers mate", "no"),
              ("i want to go home", "no"), ("marry me", "no"), ("the lift is broken", "no"), ("ugh this place", "no")]
RUDE_MIN = 0.12   # P(rude) floor (tests/social_judge_*.py)
RUDE_STRONG = 0.3  # a request / statement must be at least this rude to count as an insult


def _note(note: str) -> str:
    """One line, at most 120 chars, for the two rudeness looks (feel, P(rude)). Handwriting is often ALL CAPS and the
    1B reads caps as shouting ("CALL MY WIFE" came back insult, p rude 0.46), so there an all-caps note is lower-cased.
    The kind look keeps the note as written (lower-casing it measured worse: tests/social_judge_check.py)."""
    n = " ".join(str(note or "").split())[:120]
    letters = [c for c in n if c.isalpha()]
    if len(letters) >= 3 and sum(c.isupper() for c in letters) >= 0.8 * len(letters):
        n = n.lower()
    return n


async def _feel(note: str) -> str | None:
    m = [{"role": "system", "content": FEEL_SYS}]
    for n, k in FEEL_SHOTS:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": f'{{"feels": "{k}"}}'}]
    m.append({"role": "user", "content": f"Note: {_note(note)}"})
    out, _, _ = await V5.model_json(m, {"type": "object", "properties": {"feels": {"enum": FEEL}}, "required": ["feels"]},
                                    max_tokens=16)
    return (out or {}).get("feels")


async def _p_rude(note: str, fail: float = 0.0) -> float:
    """P(rude) for a note; `fail` when the 1B gives no probability (0.0: a note counts as not rude)."""
    m = [{"role": "system", "content": RUDE_SYS}]
    for n, k in RUDE_SHOTS:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": k}]
    m.append({"role": "user", "content": f"Note: {_note(note)}"})
    try:
        r = await V5.client().post(f"{V5.AGENT_BASE}/v1/chat/completions", timeout=V5.V47_TIMEOUT, json={
            "messages": m, "temperature": 0, "max_tokens": 1, "logprobs": True, "top_logprobs": 10,
            "grammar": 'root ::= "yes" | "no"'})
        r.raise_for_status()
        top = r.json()["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    except Exception:  # noqa: BLE001 - no probability: `fail` (notes: not rude)
        return fail
    py = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("y"))
    pn = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("n"))
    return py / ((py + pn) or 1.0)


async def judge(note: str) -> tuple[str, float, str | None, float]:
    """Three short 1B looks at once (~0.2 s): the kind, how Dave would feel, and P(rude). An insult needs the
    feeling AND P(rude) >= RUDE_MIN AND a kind that is not gibberish (an apology / thanks / greeting kind is
    overruled: "shut up dave" came back kind=apology); a kind=insult below RUDE_MIN becomes 'other' (measured on
    two held-out phrase sets: one alone over- or under-fires). turn.py also uses the kind for apology / thanks /
    greeting / joke / upset (APOLOGY_RE is only the fallback when this fails; the NOTED words only answer an
    acknowledgement the judge gave no kind for)."""
    t0 = time.perf_counter()
    (out, _, err), feel, p = await asyncio.gather(V5.model_json(messages(note), SCHEMA, max_tokens=16), _feel(note),
                                                  _p_rude(note))
    k = (out or {}).get("kind")
    k = k if k in KINDS else "other"
    if feel == "insulted" and p >= RUDE_MIN and k != "gibberish":   # "shut up dave" came back kind=apology
        k = "insult"
    elif k == "insult" and p < RUDE_MIN:
        k = "other"
    return k, time.perf_counter() - t0, err, p
