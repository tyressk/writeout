"""Tune two 1B text judges (needs the 1B on :18470): (1) is an OCR reading a CAPTION of the photo, not writing? (2) the name in
a reply to "What's your name?". Held-out phrases; none appear in the prompts."""
import asyncio, math, sys
import httpx
B = "http://127.0.0.1:18470/v1/chat/completions"

CAPTIONS = ["Using a tablet", "A person holding a phone", "Hand holding a white card", "Screen of a tablet",
            "A black tablet", "Notebook with lines", "A man in a room", "The image shows a tablet", "Holding up an iPad",
            "Tablet screen", "A smartphone", "Someone holding paper", "A blank screen", "Close-up of a hand",
            "Woman holding a notebook", "A dark room with a lamp", "Phone with a cracked screen", "Writing on a tablet"]
NOTES = ["MY NAME IS THEO", "Theo", "help", "the door is blue", "CALL MY WIFE", "where am I", "I found a key",
         "green door", "H7K-4MR", "Kemi", "open the stairs", "someone is knocking", "lights are off", "GET LOST",
         "im using a tablet", "I have a phone", "my hand hurts", "thanks", "the screen is broken", "I see a camera",
         "Kemi Adeyemi", "badge 4471", "fire door", "yes", "go up the ramp", "A door", "Bike store"]
SYS = ("An OCR model looked at a webcam photo of a person holding up a sheet of paper or a tablet with a handwritten "
       "message. Sometimes, instead of reading the writing, the OCR model describes the photo (a caption). "
       "Is this output a caption describing the photo, rather than a message someone wrote? Answer yes or no.")
SHOTS = [("A hand holding a sheet of paper", "yes"), ("I'm on level two", "no"), ("Laptop on a desk", "yes"),
         ("WHERE IS THE LIFT", "no"), ("Person in a hoodie", "yes"), ("red car", "no"), ("help me", "no")]


async def p_yes(c, sys_, shots, text):
    m = [{"role": "system", "content": sys_}]
    for n, k in shots:
        m += [{"role": "user", "content": n}, {"role": "assistant", "content": k}]
    m.append({"role": "user", "content": text})
    r = await c.post(B, json={"messages": m, "temperature": 0, "max_tokens": 1, "logprobs": True, "top_logprobs": 10,
                              "grammar": 'root ::= "yes" | "no"'}, timeout=30)
    top = r.json()["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    py = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("y"))
    pn = sum(math.exp(t["logprob"]) for t in top if t["token"].strip().lower().startswith("n"))
    return py / ((py + pn) or 1)


NAME_CASES = [("Theo", "Theo"), ("MY NAME IS KEMI", "Kemi"), ("I'm Sam", "Sam"), ("Theo Smith", "Theo Smith|Theo"),
              ("call me Jo", "Jo"), ("its Priya", "Priya"), ("Alex here", "Alex"), ("MARCUS", "Marcus"),
              ("BRIDGET", "Bridget"), ("The O", "The O"), ("THE O", "The O"), ("Using a tablet", ""), ("hello", ""),
              ("help me", ""), ("where am I", ""), ("I am scared", ""), ("Using a pen", ""), ("the door", ""),
              ("no", ""), ("CALL MY WIFE", ""), ("get me out", ""), ("A hand holding paper", ""), ("hi im Rosa", "Rosa"),
              ("name: Ben", "Ben"), ("Dr Okafor", "Dr Okafor|Okafor"), ("not telling", ""), ("Lights off", ""),
              ("O'Brien", "O'Brien"), ("Jean-Luc", "Jean-Luc"), ("José", "José"), ("Cassidy", "Cassidy"),
              ("Dickson", "Dickson"), ("McDonald", "McDonald"), ("my name is Dave too", "Dave"), ("Zoë", "Zoë"),
              ("you moron", ""), ("call me idiot", ""), ("CALL ME THE O", "The O"),
              ("my name is The O", "The O")]
NSYS = ("Dave, a building operator, asked a trapped person \"What's your name?\". They held up a note. If the note "
        "gives their name, answer with the first name only. If the note is not a name (a sentence, a request, a "
        "description, a greeting, a refusal), answer with an empty name. Answer with JSON.")
NSHOTS = [("MY NAME IS LEO", "Leo"), ("i'm Hana Ito", "Hana"), ("open the door", ""), ("Wren", "Wren"),
          ("A person holding a card", ""), ("hey", ""), ("its me, Omar", "Omar")]
NGRAM = 'root ::= "{\\"name\\": \\"" [A-Za-z]{0,12} "\\"}"'


async def name_of(c, note):
    m = [{"role": "system", "content": NSYS}]
    for n, k in NSHOTS:
        m += [{"role": "user", "content": f"Note: {n}"}, {"role": "assistant", "content": f'{{"name": "{k}"}}'}]
    m.append({"role": "user", "content": f"Note: {note}"})
    r = await c.post(B, json={"messages": m, "temperature": 0, "max_tokens": 16, "grammar": NGRAM}, timeout=30)
    import json
    return json.loads(r.json()["choices"][0]["message"]["content"])["name"]


async def main():
    async with httpx.AsyncClient() as c:
        if "cap" in sys.argv:
            rows = [(t, True, await p_yes(c, SYS, SHOTS, t)) for t in CAPTIONS] + \
                   [(t, False, await p_yes(c, SYS, SHOTS, t)) for t in NOTES]
            for t, cap, p in sorted(rows, key=lambda r: -r[2]):
                print(f"{p:.3f} {'CAPTION' if cap else '       '} {t!r}")
        if "name" in sys.argv:
            ok = 0
            for note, want in NAME_CASES:
                got = await name_of(c, note)
                good = got.lower() in [w.lower() for w in want.split("|")]
                ok += good
                print(f"{'OK ' if good else 'BAD'} {note!r:24s} -> {got!r:10s} want {want!r}")
            print(f"{ok}/{len(NAME_CASES)}")

if __name__ == "__main__":
    asyncio.run(main())

SYS2 = ("An OCR model was shown a webcam photo of a person holding up paper or a tablet, and asked to copy the "
        "handwritten words on it. Its output is below. Messages written by the person are usually short, first person "
        "or commands, answers or names (\"yes\", \"I'm stuck\", \"open the door\", \"Kemi\"). A caption is the OCR model "
        "describing what the photo shows in the third person (\"a hand holding a card\", \"tablet on a table\"). "
        "Is the output a caption of the photo? Answer yes or no.")
SHOTS2 = [("A hand holding a sheet of paper", "yes"), ("I'm on level two", "no"), ("Laptop on a desk", "yes"),
          ("WHERE IS THE LIFT", "no"), ("Person in a hoodie", "yes"), ("ok", "no"), ("red car", "no"),
          ("I'm writing on my phone", "no"), ("Showing a phone screen", "yes"), ("help me", "no")]


async def cap2():
    async with httpx.AsyncClient() as c:
        rows = [(t, True, await p_yes(c, SYS2, SHOTS2, t)) for t in CAPTIONS] + \
               [(t, False, await p_yes(c, SYS2, SHOTS2, t)) for t in NOTES]
    for t, cap, p in sorted(rows, key=lambda r: -r[2]):
        print(f"{p:.3f} {'CAPTION' if cap else '       '} {t!r}")

if "cap2" in sys.argv:
    asyncio.run(cap2())
