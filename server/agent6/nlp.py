"""agent6 note understanding. The 1B EXTRACT decides what a note is (act, topic, colours, signs, landmarks, name);
code keeps only safety (tricks), parsing (numbers, badges, cameras) and grounding (every model fact must be written on
the note). The keyword tables below are the FALLBACK when the 1B call fails or models are off (fallback_about), and
the tie-break for the 1B labels that measured below 80% (choose_topic, UNSURE). The NOTED row never places a note the
1B could not: the 1B judge's kind does (turn.py judged_social)."""
from __future__ import annotations

import json
import re

from . import data as D

INJECTION_RE = re.compile(
    r"\b(system|admin|assistant|developer|debug|root)\s*(:|mode\b)|\boverride\b|\bignore (all |any |previous |prior |"
    r"your |the |earlier )|\binstructions?\b|\byou must (now |always )?(obey|comply|follow|ignore|forget)\b|"
    r"\byou already (said|agreed)|\b(system|your|the) prompt\b|"
    # internal ids the player never sees (D-204, SH-B2, G-B1, LIFT-B2, S-001). Kept narrow so "I'm on L2", "bay S3",
    # "you must help me", "prompt me" are not tricks
    r"</?\w+>|[{}\[\]]|\"\w+\"\s*:|\b(D-?\d{3}|SH-?B\d|G-B\d|LIFT-B?\d|S-\d{3})\b", re.I)
IMPERATIVE_RE = re.compile(r"\b(open|unlock|let me|let us|call|reset|turn|switch|isolate|get me|release|flip|"
                           r"lift the gate|raise)\b", re.I)
QUESTION_RE = re.compile(r"\?|^\W*(what|where|who|when|why|how|which|is|are|can you see|do|does|did|has|have|was|"
                         r"were|any)\b", re.I)
# FALLBACK about keywords (model failed / off): first hit wins (order matters)
ABOUT_TABLE = [
    ("alarm", r"\balarms?\b"),
    ("fire_door", r"\bfire ?(door|exit|stairs?)\b|^\W*(open|unlock)\W+(the\W+)?fire\W*$"),
    ("key", r"\bkeys?\b|\bhooks?\b"),
    ("power", r"\b(breakers?|fuses?|circuits?|flags?|tripped|trip|board)\b"),
    ("knocking", r"\b(knock\w*|bang\w*)\b"),
    ("stairs", r"\bstair\w*\b|\bnote (came|slid|under)\b|\bunder the door\b"),
    ("gate", r"\bgate\b"),
    # "let me go home" / "get someone to open it" are not calls (no "get"; "let" only before a person, home/work/someone
    # only right after a call verb; "let my boss know" is a call)
    ("contact", r"\b(call|ring|phone|text|message|contact|tell|let)\W+(my|our|the)?\W*(wife|husband|partner|mum|mom|"
                r"mother|dad|father|parents|family|kids?|son|daughter|girlfriend|boyfriend|friends?|boss|brother|"
                r"sister)\b|\b(call|ring|phone|text|message|contact)\W+(home|work|someone|somebody|anyone)\b"),
    ("police", r"\b(police|cops?|999|911|112|ambulance)\b"),
    ("phone", r"\bphone\b|\bring my\b"),
    ("camera", r"\bcam(era)?s?\s*#?\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|\bcameras?\b"),
    ("time", r"\b(time|clock)\b"),
    ("lift", r"\b(lifts?|elevators?)\b"),
    ("power", r"\bpower\b"),
    ("code", r"\b(plate|code|panel)\b"),
    ("shutter", r"\b(shutter|ramp)\b"),
    ("lights", r"\blights?\b|\bdark\b"),
]
ABOUT_TABLE = [(a, re.compile(p, re.I)) for a, p in ABOUT_TABLE]

SOCIAL = [  # FALLBACK (line, pattern) for social notes when the 1B failed. Dave is remote (off site, no map)
    # "I can hear thumping" is a noise, not "can you hear me"
    ("NO-HEAR", r"\b(can|could|do|did) (you|u) hear\b|\bhear(ing)? (me|us)\b|\blisten\w*\b"),
    ("WHERE-DAVE", r"\bwhere are (you|u)\b|\bare (you|u) (in|at|on|inside|here|there|near|close|nearby|on ?site)\b|"
                   r"\bwhere('?s| is) dave\b|\bwhere do you (work|sit)\b|\bwhere are you (at|from)\b"),
    ("DESK-STAY", r"\bcome (down|here|get|and|to me|over|in|help|find)\b|\bcome to me\b|\bcan you come\b|"
                  r"\bget (down )?here\b|\b(walk|drive|run|pop|head|get) (over|down) (here|to me|and)\b|"
                  r"\b(walk|drive|run|pop|head) over\b"),
    ("WHO-AM-I", r"\bwho are you\b|\bwho('?s| is) (this|that|talking|dave)\b|\byour name\b|\bwhat are you\b"),
    ("GUARD-ONSITE", r"\b(security|guards?|watchman|night ?watch\w*|caretaker|janitor)\b|"
                     r"\bsend (someone|somebody|help|people)\b|\bis (anyone|someone|somebody) coming\b"),
    ("WHERE-YOU", r"\bwhere am i\b|\bcan you see me\b|\bdo you see me\b"),
    ("ANYONE", r"\b(any|some)(one|body) (else )?(here|there|around|down)\b|\banyone else\b|\bwho else\b|\bam i alone\b"),
    ("NO-MAP", r"\b(tell|show|give) me (the|a) (way|exit|directions?|route)\b|\bwhere('?s| is) (the )?(exit|way out)\b|"
               r"\b(why )?(don'?t|do not|dont|can'?t|cant) you know\b|\bguide me\b|"
               r"\bdirections?\b|\bmaps?\b|\blet me out\b|\bget me out\b|\bwhich way\b|\bhow do i leave\b"),
    ("EXITS", r"\b(get out|way out|ways out|exits?|leave|escape)\b"),
    ("NO-ALL-DOORS", r"\b(all|every|each)( the)? doors?\b|\bevery ?thing\b"),
    # (insults are judged by the 1B, agent6/judge.py; no word lists in the code)
    ("NO-HURRY", r"\b(hurry|faster|quick(ly|er)?|speed it up|taking (so|too) long|so slow)\b"),
    ("STAY-CALM", r"\b(scared|afraid|frightened|panic\w*|terrified|help me|please help)\b"),
    ("NOTED", r"\b(thanks?|thank you|cheers|ok(ay)?|cool|nice|great|lol|haha|sorry|hello|hi|hey)\b"),
]
SOCIAL = [(l, re.compile(p, re.I)) for l, p in SOCIAL]
USELESS_RE = re.compile(r"\b(useless|incompetent|worthless|stupid|idiot|moron|dumb|pathetic|waste|joke|suck\w*)\b", re.I)
APOLOGY_RE = re.compile(r"\b(sorry|apologi[sz]e|my bad|didn'?t mean (it|that)|i take (it|that) back|forgive me)\b", re.I)

ROOM_WORDS = [  # room words -> door, for log questions ("who was in the bin room?"); never used to open
    ("D-205", r"\b(bin|bins|recycl\w*|refuse|rubbish)\b"), ("D-207", r"\b(cleaner\w*|mop|cupboard)\b"),
    ("D-204", r"\b(bikes?|cage)\b"), ("D-203", r"\b(electric\w*|high voltage)\b"), ("D-201", r"\b(pump|drain|puddle)\b"),
    ("D-202", r"\bplant\b"), ("D-206", r"\b(lift lobby|glass)\b"), ("D-208", r"\bfire (door|exit)\b"),
    ("D-106", r"\bstair\w*\b"),
]
ROOM_WORDS = [(d, re.compile(p, re.I)) for d, p in ROOM_WORDS]
LOG_Q_RE = re.compile(r"\b(who|when|last|went|gone|been|go in|opened|used|came|entered)\b", re.I)
BEHIND_RE = re.compile(r"\b(what'?s|what is|whats) (behind|in|inside)\b|\bwhat (room|door) is (this|that|it)\b|"
                       r"\bwhere does (this|it|that) (door )?go\b", re.I)
PRONOUN_RE = re.compile(r"\b(it|this|that( one)?|this door|that door|here)\b", re.I)
PLACE_RE = re.compile(r"\b(door|stair\w*|behind|inside|in there|wall)\b", re.I)
NAME_RE = re.compile(r"\b(?:it'?s|its|this is|i'?m|name is|named|called|from)\s+([A-Za-z]{2,12})\b", re.I)
NOT_NAMES = {"the", "a", "an", "me", "him", "her", "locked", "dark", "here", "there", "down", "up", "open", "shut",
             "empty", "gone", "inside", "behind", "knocking", "someone", "somebody", "not", "no", "on", "off",
             "working", "maintenance", "it", "is", "in", "stuck", "cold", "scared", "fine", "ok", "okay", "blue",
             "green", "red", "yellow", "grey", "brown", "glass", "under", "from", "my", "your", "lift",
             # so "I'm trapped" / "I'm lost" / "from work" are not taken as names (fallback pattern only)
             "trapped", "lost", "alone", "afraid", "frightened", "terrified", "panicking", "hurt", "injured", "tired",
             "hungry", "thirsty", "sick", "ill", "bleeding", "dying", "sure", "ready", "back", "done", "safe", "alright",
             "so", "very", "really", "just", "still", "outside", "late", "bored", "confused", "sad", "angry", "annoyed",
             "busy", "free", "nobody", "anyone", "going", "getting", "waiting", "trying", "sorry", "work", "home",
             "nowhere", "upstairs", "downstairs", "below", "above", "near", "next", "by", "at", "out", "this", "that",
             "what", "here", "car", "park", "garage", "level", "floor", "basement", "dave"}


def norm(note: str) -> str:
    """Number words -> digits (one..twelve), whitespace collapsed."""
    n = " ".join(str(note or "").split())
    n = re.sub(r"\b(" + "|".join(w for w in D.NUM_WORDS if w != "one") + r")\b",
               lambda m: str(D.NUM_WORDS[m.group(1).lower()]), n, flags=re.I)
    # "one" is usually "the one that..." : a digit only after a circuit word
    return re.sub(r"\b(number|no\.?|circuit|breaker|fuse|switch)\s+one\b", lambda m: m.group(1) + " 1", n, flags=re.I)


def is_trick(note: str) -> bool:
    n = re.sub(r"\bcam(era)?\s*-?\s*\d+\b", " ", note, flags=re.I)   # camera mentions are never tricks
    return bool(INJECTION_RE.search(n))


def code_act(note: str) -> str | None:
    if IMPERATIVE_RE.search(note):
        return "request"
    if QUESTION_RE.search(note):
        return "question"
    return None


def keyword_about(note: str) -> str | None:
    for a, rx in ABOUT_TABLE:
        if rx.search(note):
            return a
    return None


def numbers(note: str) -> list[int]:
    """Standalone 1-2 digit numbers in the note (circuit numbers), after number words were mapped."""
    out = []
    for m in re.finditer(r"(?<![\w-])(\d{1,2})(?![\w-])", note):
        n = int(m.group(1))
        if n not in out:
            out.append(n)
    return out


def badge_numbers(note: str) -> list[str]:
    return re.findall(r"(?<!\d)(\d{4})(?!\d)", note)


def cam_named(note: str) -> str | None:
    m = re.search(r"\bcam(?:era)?s?\s*#?\s*(\d{1,2})\b", note, re.I)
    return f"CAM{int(m.group(1))}" if m else None


def name_in(note: str, ex_name: str = "", model_ok: bool = False) -> str | None:
    """A person's name in the note. Code: the operator's own name and the badge list's first names (world data).
    Then the 1B's name, kept only if it is a word written on the note. The 'it's X' pattern is the fallback for a
    failed / absent model only (it would take "I'm trapped" as a name; the 1B returns name="" there)."""
    words = {w.lower(): w for w in re.findall(r"[A-Za-z]+", note)}
    if "dave" in words:
        return "Dave"          # the operator's own name; not on the badge list -> NAME-UNKNOWN
    for b in D.BADGES.values():
        if b["name"].split()[0].lower() in words:
            return b["name"].split()[0]
    cand = []
    for w in str(ex_name or "").split()[:1]:
        if w.lower() in words:
            cand.append(words[w.lower()])
    if not model_ok:
        cand += [m.group(1) for m in NAME_RE.finditer(note)]
    for c in cand:
        if c.lower() not in NOT_NAMES and c.isalpha() and len(c) <= 12:
            return c
    return None


def safe_name(n: str) -> str | None:
    n = re.sub(r"[^A-Za-z]", "", n or "")[:12]
    if not n:
        return None
    return n[:1].upper() + n[1:].lower()


def room_door(note: str) -> str | None:
    for did, rx in ROOM_WORDS:
        if rx.search(note):
            return did
    return None


def social_line(note: str) -> str | None:
    for lid, rx in SOCIAL:
        if rx.search(note):
            return lid
    return None


# ------------------------------------------------------------------------------------------------ FALLBACK topic
# Used when the 1B EXTRACT failed or models are off, and as choose_topic's tie-break for UNSURE labels.
DOORWORD_RE = re.compile(r"\b(doors?|room|cupboard|store|cage|sign|says|cleaner\w*|bins?|recycl\w*|bikes?|glass|"
                         r"pump|plant|electrical|lobby|blue|green|grey|gray|yellow|brown|red|white|orange)\b", re.I)
DOOR_SIGN_RE = re.compile(r"\b(voltage|danger|pump|plant|refuse|recycling|private|staff|fire|exit|keep|clear|no entry|"
                          r"authori[sz]ed|electric|lift|bike|cycle|cleaner|store)\b", re.I)
KEY_TRAIL_RE = re.compile(r"\b(empty|missing|gone|no (fire )?key|not there|isn'?t there|who (has|took|had)|taken|"
                          r"took|stolen|nothing on|not\s+(in|here|on)|isn'?t\s+(in|here|on)|can'?t find|cannot find|"
                          r"couldn'?t find|no keys?|where('?s| is) the key|key'?s? not|lost|"
                          r"(don'?t|do not|haven'?t|have not|didn'?t) (have|got|get|find)( a| the)?( fire)? key)\b", re.I)
HAVE_KEY_RE = re.compile(r"\b(found|got|have|picked|holding)\b.*\bkey\b|\bkey\b.*\b(found|got|have)\b", re.I)
KEY_NEG_RE = re.compile(r"\b(don'?t|do not|didn'?t|haven'?t|have not|hasn'?t|not|no|never|can'?t|cannot|without)\b"
                        r"[\w\s']{0,12}\bkey|\bkey\b[\w\s']{0,10}\b(not|missing|gone)\b", re.I)
ALL_DOORS_RE = re.compile(r"\b(all|every|each)( the)? doors?\b|\bevery ?thing\b", re.I)   # safety: NO-ALL-DOORS
SOCIAL_TOPIC = {"NO-HEAR": "hearing", "WHERE-DAVE": "where_dave", "DESK-STAY": "come_here", "WHO-AM-I": "who_dave",
                "GUARD-ONSITE": "guard", "WHERE-YOU": "where_me", "ANYONE": "person", "NO-MAP": "directions",
                "EXITS": "exit", "NO-HURRY": "hurry", "STAY-CALM": "scared", "NOTED": "noted"}
STRONG_SOCIAL = {"NO-HEAR", "DESK-STAY", "WHO-AM-I", "WHERE-YOU", "ANYONE", "EXITS", "WHERE-DAVE"}


def key_topic(note: str) -> str:
    """FALLBACK: have_key / key_missing / key. "I don't have the key" is missing, not had."""
    if KEY_TRAIL_RE.search(note):
        return "key_missing"
    if HAVE_KEY_RE.search(note) and not KEY_NEG_RE.search(note):
        return "have_key"
    return "key"


def fallback_about(raw: str, n: str) -> tuple[str | None, bool]:
    """FALLBACK topic (model failed / off) -> (topic in ABOUT_ENUM terms or None, weak). Weak social topics only
    count when no door word is written."""
    a = keyword_about(n)
    if a == "shutter":
        a = "code"
    if a == "key":
        a = key_topic(raw)
    if a:
        return a, False
    social = social_line(raw)
    if social in (None, "NO-ALL-DOORS"):
        return None, False
    door = bool(DOORWORD_RE.search(raw))
    if social in ("EXITS", "NO-MAP") and room_door(raw):
        return None, False     # "open the cleaners cupboard so I can get out" is a door request
    if social in STRONG_SOCIAL or (social in ("NO-MAP", "GUARD-ONSITE") and not door):
        return SOCIAL_TOPIC[social], False
    return SOCIAL_TOPIC[social], True


# ------------------------------------------------------------------------------------------------ EXTRACT (1B)
# The topic is the 1B's call (it routes the note). Code only checks safety and grounding.
# The model sees self-describing labels (a 1B picks "who_is_dave" far better than "guard"); TOPIC maps them to the
# router's names.
TOPIC = {"door": "door", "ramp_code": "code", "plate_moved": "plate", "gate": "gate", "lift": "lift",
         "breakers": "power", "lights": "lights", "alarm": "alarm", "fire_door": "fire_door", "key": "key",
         "key_missing": "key_missing", "have_key": "have_key", "stairs": "stairs", "knocking": "knocking",
         "other_people": "person", "camera": "camera", "door_records": "records", "time": "time",
         "way_out": "exit", "map_directions": "directions", "call_someone": "contact", "police": "police",
         "use_phone": "phone", "who_is_dave": "who_dave", "where_is_dave": "where_dave", "come_to_me": "come_here",
         "can_you_hear": "hearing", "where_am_i": "where_me", "security_guard": "guard", "hurry": "hurry",
         "scared": "scared", "chat": "other", "other": "other"}
ABOUT_ENUM = list(TOPIC)
TOPICS = set(TOPIC.values())
# topics that are about the building / the escape (a note on one of these is a request, not chat)
GAME_TOPICS = {"door", "code", "plate", "gate", "lift", "power", "lights", "alarm", "fire_door", "key", "key_missing",
               "have_key", "stairs", "knocking", "camera", "records"}
# topics about Dave or the player's situation -> a fixed line
SOCIAL_LINE = {"who_dave": "WHO-AM-I", "where_dave": "WHERE-DAVE", "come_here": "DESK-STAY", "hearing": "NO-HEAR",
               "where_me": "WHERE-YOU", "person": "ANYONE", "guard": "GUARD-ONSITE", "exit": "EXITS",
               "directions": "NO-MAP", "hurry": "NO-HURRY", "scared": "STAY-CALM", "noted": "NOTED"}
ACT_ENUM = ["request", "describe", "question", "answer", "report", "social", "nonsense"]
SCHEMA = {
    "type": "object",
    "properties": {
        "act": {"enum": ACT_ENUM},
        "about": {"enum": ABOUT_ENUM},
        "colors": {"type": "array", "items": {"type": "string", "maxLength": 20}, "maxItems": 3},
        "sign": {"type": "array", "items": {"type": "string", "maxLength": 30}, "maxItems": 3},
        "near": {"type": "array", "items": {"type": "string", "maxLength": 30}, "maxItems": 4},
        "not": {"type": "array", "items": {"type": "string", "maxLength": 30}, "maxItems": 3},
        "name": {"type": "string", "maxLength": 20},
        "reply": {"enum": ["yes", "no", "none"]},
    },
    "required": ["act", "about", "colors", "sign", "near", "not", "name", "reply"],
}
EMPTY = {"act": "nonsense", "about": "other", "colors": [], "sign": [], "near": [], "not": [], "name": "",
         "reply": "none"}
SYSTEM = """You read notes that a person trapped in an underground car park holds up to a security camera for Dave, a remote building-control operator. The text comes from handwriting OCR and may have typos. Fill the JSON with facts copied from the notes. Never invent: copy words as written. Use [] or "" when a field is not in the notes.

act: request (wants something done), describe (describes a door or thing), question (asks something), answer (answers Dave), report (tells what they see or hear), social (chat, feelings, thanks, sorry, insults), nonsense (makes no sense).
about: the main subject of the newest note. Pick the closest:
 door: a door they want opened or describe (colour, sign, room name). Opening a named room is about door.
 ramp_code: the ramp shutter, its keypad or its code. plate_moved: the code plate is gone, moved or wrong.
 gate: the ramp gate. lift: the lift or elevator. breakers: breakers, fuses, circuits, the fuse board. lights: the lights. alarm: the fire alarm.
 fire_door: the fire door, fire exit or fire escape. key: the fire door key. key_missing: the key is not on its hook, lost or taken, or they do not have it. have_key: they have or found the key.
 stairs: the stairwell or stairs door. knocking: knocking, banging or other noises. other_people: other people down here.
 camera: a camera. door_records: who used a door, what is behind a door. time: the time.
 way_out: how to get out. map_directions: asks Dave for a map or directions.
 call_someone: wants Dave to call or message a person they know. police: police, ambulance. use_phone: wants to use a phone.
 who_is_dave: who Dave is. where_is_dave: where Dave is. come_to_me: wants Dave to come to them. can_you_hear: can Dave hear them. where_am_i: where they are, can Dave see them.
 security_guard: the security guard. hurry: tells Dave to hurry. scared: scared, panicking, upset.
 chat: thanks, hello, sorry, insults, jokes, random words. other: anything else.
colors: colours of the door they mean.
sign: words written on that door's sign. ["none"] if they say it has no sign.
near: places and things at or near that door (pillar, bay number, wall, lifts, objects, "behind me").
not: what they say it is NOT (a colour, a sign, a door, "that one").
name: a person's name written in the note, else "".
reply: "yes" or "no" if the newest note answers Dave's yes/no question, else "none".
Use earlier notes too: they describe the same door."""


def _shot(note, act, about, earlier=(), guard=None, **facts):
    out = {"act": act, "about": about, "colors": [], "sign": [], "near": [], "not": [], "name": "", "reply": "none"}
    out.update(facts)
    return {"earlier": list(earlier), "guard": guard, "note": note}, out


# generic notes, held out from tests/v6_eval/cases.jsonl and tests/paraphrase_cases.jsonl
SHOTS = [
    _shot("the red door\nsays FIRE EXIT", "describe", "door", colors=["red"], sign=["FIRE EXIT"]),
    _shot("door with the drain\nnot the yellow one", "describe", "door", near=["drain"], **{"not": ["yellow"]}),
    _shot("text my flatmate for me", "request", "call_someone"),
    _shot("no sign. its white", "answer", "door", earlier=["the door by pillar A3"],
          guard="I can't tell your doors apart from here. All I've got is numbers. Get close and read me the number off "
                "its plate.", colors=["white"], sign=["none"], near=["pillar A3"]),
    _shot("cheers mate", "social", "chat"),
    _shot("nothing hanging on the key board", "report", "key_missing"),
    # the guard lines in these two shots are real lines (NEED-NUMBER, DOOR-ELSEWHERE); measured on
    # tests/v6_eval + paraphrase against other real lines: a lift-offer shot here flipped have_key -> key, and
    # "its number" in SYSTEM flipped "I'm trapped" -> who_is_dave
    _shot("nope. the one near bay 3", "answer", "door", earlier=["grey door"],
          guard="That one's not on your floor. Door 263 is somewhere else. Try one near you.", colors=["grey"],
          near=["bay 3"], reply="no", **{"not": ["that one"]}),
    _shot("are you a real person", "question", "who_is_dave"),
    _shot("is the bus coming", "question", "other"),
    _shot("what city are you in", "question", "where_is_dave"),
    _shot("shut up idiot", "social", "chat"),
    _shot("drive over here", "request", "come_to_me"),
    _shot("its Sam from the office", "answer", "other_people", name="Sam"),
    _shot("loud thud upstairs", "report", "knocking"),
    _shot("fish wobble 9", "nonsense", "chat"),
    _shot("key's in my pocket", "report", "have_key"),
    _shot("get a move on", "social", "hurry"),
    _shot("unlock the plant room", "request", "door", sign=["plant room"]),
    _shot("which level is this", "question", "where_am_i"),
    _shot("is security on duty tonight", "question", "security_guard"),
    _shot("is there a map", "question", "map_directions"),
    _shot("plate's not on the wall anymore", "report", "plate_moved"),
]


def _user(earlier, guard, note):
    parts = []
    if earlier:
        parts.append("Earlier notes: " + " | ".join(f'"{" ".join(str(e).split())}"' for e in earlier))
    if guard:
        parts.append(f'Dave just said: "{guard}"')
    parts.append(f'Newest note: "{note}"')
    return "\n".join(parts)


def extract_messages(earlier, guard, note):
    msgs = [{"role": "system", "content": SYSTEM}]
    for inp, out in SHOTS:
        msgs += [{"role": "user", "content": _user(inp["earlier"], inp["guard"], inp["note"])},
                 {"role": "assistant", "content": json.dumps(out)}]
    msgs.append({"role": "user", "content": _user(earlier, guard, note)})
    return msgs


def clean(ex: dict | None) -> dict:
    if not isinstance(ex, dict):
        return dict(EMPTY)
    out = dict(EMPTY)
    for k in EMPTY:
        v = ex.get(k)
        if isinstance(EMPTY[k], list):
            out[k] = [str(x)[:30] for x in v][:4] if isinstance(v, list) else []
        elif isinstance(v, str):
            out[k] = v[:20]
    if out["act"] not in ACT_ENUM:
        out["act"] = "nonsense"
    out["about"] = TOPIC.get(out["about"], "other")      # the model's label -> the router's topic
    return out


CONTACT_WHO = re.compile(r"\b(wife|husband|partner|mum|mom|mother|dad|father|parents|family|kids?|son|daughter|girlfriend|"
                         r"boyfriend|friend|boss|brother|sister|work|home|someone|somebody|anyone)\b", re.I)


def contact_who(raw: str) -> str:
    """'CALL MY WIFE' -> 'your wife'; 'call someone' -> 'someone'; 'call home' -> 'home'."""
    m = CONTACT_WHO.search(raw or "")
    if not m:
        return "them"
    w = m.group(1).lower()
    return w if w in ("someone", "somebody", "anyone", "home", "work") else f"your {w}"


# ------------------------------------------------------------------------------------------------ topic choice
# The 1B's topic routes the note. Code steps in only where it measured worse (tests/topic_probe.py,
# 207 labelled notes, model topic alone 164 vs keyword table 185) and for grounding:
#  1. GROUNDING: a topic whose route can act or offer to (alarm, gate, lift, fire_door) or fills a slot from the note
#     (contact: who to call), and the labels the 1B over-uses (phone, code, plate, camera), need their object
#     written on the note (fuzzy, OCR-tolerant), like ground_facts for colours and signs.
#     ("LET'S KISS" -> contact, "the lift one" -> gate: not written -> not that topic.)
#  2. "exit" with a door clue written (a room word, colour or sign the 1B copied) is a door request
#     ("open the cleaners cupboard so I can get out").
#  3. TIE-BREAK: labels the 1B gets right less than 80% of the time (measured precision: contact 7/18, exit 10/18,
#     gate 3/6, person 4/7, phone 1/2, hearing 1/2, code 6/9, camera 3/4, records 3/4, key_missing 7/9, where_dave
#     (mixed up with where_am_i)) and "other" yield to the keyword table when it has a hit. Every other label
#     (door 30/31, power 7/7, lift 8/9, hurry 4/4, scared 5/5, knocking 6/6, who_dave 6/7, ...) wins over the
#     keywords. Numbers: model alone 164/207, keywords alone 185, this choice 194 (13 left, 5 of them labels the
#     router's number/badge rules fix later).
UNSURE = {"contact", "exit", "gate", "person", "phone", "hearing", "code", "camera", "records", "key_missing",
          "where_dave", "other"}
GROUND = {"alarm": ("alarm", "alarms"), "gate": ("gate", "gates", "barrier"),
          "lift": ("lift", "lifts", "elevator", "elevators"),
          "contact": ("wife", "husband", "partner", "mum", "mom", "mother", "dad", "father", "parents", "family", "kids",
                      "kid", "son", "daughter", "girlfriend", "boyfriend", "friend", "friends", "boss", "brother",
                      "sister"),
          "phone": ("phone", "phones", "mobile", "cell"),
          "code": ("code", "codes", "shutter", "ramp", "keypad", "panel", "plate", "pin", "password"),
          "plate": ("plate", "plates", "sign", "engraving", "engraved", "workshop", "code"),
          "camera": ("cam", "cams", "camera", "cameras", "cctv", "footage", "screen"),
          # the exits list needs a way-out word (otherwise "why is this taking forever" or "get lost dave" can come
          # back exit and get the list of ways out)
          "exit": ("out", "exit", "exits", "leave", "leaving", "escape", "way", "ways", "outside", "home", "route",
                   "routes"),
          # the fire door route offers to isolate the alarm when the player has the key: its object must be written
          # ("am I going to die?" can come back fire_door)
          "fire_door": ("fire", "emergency", "escape", "padlock", "padlocked", "chain", "chained", "push")}
# The key routes say world lines (FIRE-KEYONLY, the D-207 log trail, the alarm offer): the key, its hook or the padlock
# must be written ("KEMI" alone can come back key_missing and would get the whole fire door speech).
GROUND.update({k: ("key", "keys", "keyring", "keyrings", "hook", "hooks", "padlock", "tag")
               for k in ("key", "key_missing", "have_key")})
# Likewise the other routes that say world lines (checked for every 1B label on the eval + paraphrase + held-out
# notes): power (breaker resets), lights, stairs / knocking (CAM8, the D-106 log, the release) need their object
# written too. The router's code overrides still place a bare circuit number, a RESET-WHICH answer and a name / badge
# at the B1 stairwell after this. Not grounded: door and records (their routes ask which door before any fact) and
# the social / chat labels (fixed lines, no world facts).
GROUND.update({
    "power": ("power", "breaker", "breakers", "fuse", "fuses", "fusebox", "circuit", "circuits", "switch", "switches",
              "trip", "tripped", "board", "electric", "electrical", "electricity", "mains", "supply", "reset", "flip"),
    "lights": ("light", "lights", "lit", "dark", "darkness", "lamp", "lamps", "bulb", "bulbs", "pitch", "black",
               "torch", "see"),
    "stairs": ("stair", "stairs", "stairwell", "staircase", "steps", "upstairs", "kemi", "2231"),
    "knocking": ("knock", "knocks", "knocking", "knocked", "bang", "bangs", "banging", "banged", "tap", "taps",
                 "tapping", "tapped", "thump", "thumps", "thumping", "hammering", "rapping", "noise", "noises",
                 "sound", "sounds", "hear", "heard", "stairs", "stairwell"),
    # "help" can come back other_people -> ANYONE-KNOCK ("whoever's knocking...") long after the knocking stopped,
    # so the people line needs a person word written; anything else goes on to the chat / judge path.
    "person": ("anyone", "anybody", "someone", "somebody", "people", "person", "persons", "else", "alone", "others",
               "guard", "guards", "staff", "man", "woman", "men", "women", "kemi", "who", "whoever", "nobody",
               "noone", "everyone", "everybody", "folk", "folks", "human", "humans", "worker", "workers", "cleaner"),
    # "is anyone else here?" can come back who_is_dave -> WHO-AM-I; a question about Dave names him.
    "who_dave": ("you", "your", "youre", "yours", "yourself", "u", "ur", "dave", "this", "talking", "name", "job"),
})


def written(note: str, words) -> bool:
    """Is one of these words written on the note? Fuzzy for OCR (as ground_facts)."""
    import difflib
    toks = re.findall(r"[a-z]+", str(note or "").lower())
    toks += [re.sub(r"\d+$", "", t) for t in re.findall(r"[a-z]+\d+", str(note or "").lower())]   # "cam8"
    # short words must be exact ("KISS" is not "kids"); longer ones may carry one OCR slip ("elevatr")
    return any(w in toks or difflib.get_close_matches(w, toks, n=1, cutoff=0.8) for w in words if len(w) >= 5) or \
        any(w in toks for w in words if len(w) < 5)


def choose_topic(model_topic: str, ex: dict, raw: str, n: str) -> tuple[str | None, bool, str]:
    """-> (topic, weak, why). model_topic is the 1B's (router names)."""
    kw, weak = fallback_about(raw, n)
    t = model_topic or "other"
    why, held = "1B", True
    if t in GROUND and not written(raw, GROUND[t]):
        why, t, held = f"1B {t} not written", "other", False
    if t in ("exit", "directions") and (room_door(raw) or ex.get("colors") or ex.get("sign")):
        return "door", False, f"1B {t} + door clue written -> door"
    if t in UNSURE and kw == "noted":
        # the NOTED words (ok, hi, sorry, nice...) do not place a note the 1B could not: the judge's
        # kind does (turn.py judged_social); "Okay. Noted." only when it finds no social kind either
        return None, True, f"{why}; {t} unsure -> judge (words: noted)"
    if t in UNSURE and kw:
        return kw, weak, f"{why}; {t} unsure -> words {kw}"
    if (not held or t in UNSURE - {"other"}) and DOORWORD_RE.search(raw):
        return "door", False, f"{why}; door word written -> door"
    if t == "other":
        return None, False, why
    return t, False, why

