"""Step 4, v2: reason first, then exactly one action; two worked examples."""
import json, sys, time
import httpx
from interpret_test import ACTIONS, CASES

PORT = sys.argv[1] if len(sys.argv) > 1 else "18470"
URL = f"http://127.0.0.1:{PORT}/v1/chat/completions"

SCHEMA = {"type": "object", "properties": {
    "meaning": {"type": "string"},
    "action": {"enum": ACTIONS},
    "target": {"type": "string"},
    "child_says": {"type": "string"}},
    "required": ["meaning", "action", "target", "child_says"]}

SYSTEM = f"""You are a scared child trapped in a looping corridor. A mute adult helps you by writing notes.
Decide the ONE next action that follows the note, given what you see.
Actions: {", ".join(ACTIONS)}.
First write "meaning": what the note asks, checked against the scene (resolve any "if").
Then "action" and "target" (a door number like "2", an object from the scene, or "").
If the note mentions something that is not in the scene, use ask_adult.
Answer only with JSON."""

SHOTS = [
    ("Doors: door 1, door 2. A broken clock.", "the clock is wrong. dont go forward",
     {"meaning": "The clock is broken, which is the danger sign, so I must not go forward. I go back.",
      "action": "turn_back", "target": "", "child_says": "Okay... going back."}),
    ("Doors: door 1 (open), door 2 (closed). A chair.", "use the closed one",
     {"meaning": "The closed door is door 2.", "action": "open_door", "target": "2",
      "child_says": "The closed one. Door 2."}),
]

def msgs(scene, note):
    m = [{"role": "system", "content": SYSTEM}]
    for s, n, a in SHOTS:
        m += [{"role": "user", "content": f"What you see: {s}\nThe adult's note: \"{n}\""},
              {"role": "assistant", "content": json.dumps(a)}]
    m.append({"role": "user", "content": f"What you see: {scene}\nThe adult's note: \"{note}\""})
    return m

passed = 0
for scene, note, want_a, want_t in CASES:
    t = time.perf_counter()
    r = httpx.post(URL, json={"messages": msgs(scene, note), "temperature": 0, "max_tokens": 300,
        "response_format": {"type": "json_schema", "json_schema": {"schema": SCHEMA}}}, timeout=120)
    p = json.loads(r.json()["choices"][0]["message"]["content"]); secs = time.perf_counter() - t
    ok = p["action"] == want_a and (want_t is None or want_t.lower() in p["target"].lower())
    passed += ok
    print(f"{'PASS' if ok else 'FAIL'} {secs:4.1f}s  {note!r}\n      want {want_a}({want_t or ''})  got {p['action']}({p['target']})\n      meaning: {p['meaning']!r}\n")
print(f"{passed}/{len(CASES)} passed")
