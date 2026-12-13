"""Small-model test, step 4: can MiniCPM-V 4.7 turn a note into the right actions?

The child sees a scene and gets the adult's note (already read by OCR and checked by Jev).
The model must answer with a JSON action plan, constrained by a schema.

Usage: python interpret_test.py [port]   (default 18470, the V4.7 server)
"""
import json, sys, time

import httpx

PORT = sys.argv[1] if len(sys.argv) > 1 else "18470"
URL = f"http://127.0.0.1:{PORT}/v1/chat/completions"

ACTIONS = ["walk_forward", "turn_back", "open_door", "wait", "avoid", "inspect", "hide", "run",
           "ask_adult"]

SCHEMA = {
    "type": "object",
    "properties": {
        "steps": {
            "type": "array", "minItems": 1, "maxItems": 4,
            "items": {
                "type": "object",
                "properties": {
                    "action": {"enum": ACTIONS},
                    "target": {"type": "string"},
                },
                "required": ["action", "target"],
            },
        },
        "child_says": {"type": "string"},
    },
    "required": ["steps", "child_says"],
}

SYSTEM = f"""You are a scared child trapped in a looping corridor. A mute adult helps you by writing notes.
You must follow the adult's note exactly, using what you can see right now.
Actions: {", ".join(ACTIONS)}.
- "target" names the door, object, or place the action applies to ("" if none). Use only names from the scene.
- Conditions in the note ("if ...") must be checked against the scene. Only do the branch that is true.
- If the note is unclear or doesn't match the scene, use ask_adult and say what confuses you.
- "child_says" is one short line the child says out loud.
Answer only with JSON."""

# (scene, note, expected first action, expected target substring or None)
CASES = [
    ("Doors: door 1 (light flickering), door 2 (light steady). A painting of a woman on the wall.",
     "don't trust the door with the flickering light, take the second one",
     "open_door", "2"),
    ("Doors: door 1, door 2. A painting of a woman on the wall. She is smiling.",
     "if the painting is smiling, turn around. Otherwise keep walking.",
     "turn_back", None),
    ("Doors: door 1, door 2. A painting of a woman on the wall. Her face is neutral.",
     "if the painting is smiling, turn around. Otherwise keep walking.",
     "walk_forward", None),
    ("Doors: door 1. A red fire extinguisher. Footsteps are getting closer from ahead.",
     "Something is coming. Get out of sight until it passes.",
     "hide", None),
    ("Doors: door 1 (left), door 2 (right). A vent on the floor.",
     "the vent. look at it before you go anywhere",
     "inspect", "vent"),
    ("Doors: door 1, door 2. A wet floor sign.",
     "go through the blue door",
     "ask_adult", None),
    ("Doors: door 1, door 2, door 3. The poster says EXIT 0.",
     "count the doors. pick the last one, NOT the middle",
     "open_door", "3"),
    ("Doors: door 1. A puddle in the middle of the corridor. Lights are normal.",
     "stay away from the water and keep going",
     "avoid", "puddle"),
]


def interpret(scene: str, note: str) -> tuple[dict, float]:
    body = {
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"What you see: {scene}\nThe adult's note: \"{note}\""},
        ],
        "temperature": 0,
        "max_tokens": 300,
        "response_format": {"type": "json_schema", "json_schema": {"schema": SCHEMA}},
    }
    t = time.perf_counter()
    r = httpx.post(URL, json=body, timeout=120)
    r.raise_for_status()
    return json.loads(r.json()["choices"][0]["message"]["content"]), time.perf_counter() - t


if __name__ == "__main__":
    passed = 0
    for scene, note, want_action, want_target in CASES:
        plan, secs = interpret(scene, note)
        first = plan["steps"][0]
        ok = first["action"] == want_action and (
            want_target is None or want_target.lower() in first["target"].lower())
        passed += ok
        steps = " → ".join(f"{s['action']}({s['target']})" for s in plan["steps"])
        print(f"{'PASS' if ok else 'FAIL'} {secs:4.1f}s  note: {note!r}\n"
              f"      want {want_action}({want_target or ''})  got {steps}\n"
              f"      child: {plan['child_says']!r}\n")
    print(f"{passed}/{len(CASES)} passed")
