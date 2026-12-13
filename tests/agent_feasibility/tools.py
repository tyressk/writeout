"""Deterministic tool simulator for the guard-agent feasibility test.

Every strategy outputs ONE action per step, as JSON:
    {"reasoning": str, "action": <tool name>, "args": {...}}

Tools (args):
    open_door     {"door": "D-201"}       terminal. Game validates against the state's openable set.
                                           P2 only: D-106 == recommend stairs, G-B1 == recommend ramp.
    use_code      {"code": "KR-4X"}       terminal, P1. Hands a code from the note to the panel; the game
                                           matches it (KR-4X ramp shutter, KX-4R plant room, near misses...).
                                           Designated action for every note that contains a door code.
    ask           {"line": "ASK-SIGN"}    terminal. Plays a line and waits for the player's next note/gesture.
    say           {"line": "OFF-TOPIC"}   terminal. Plays a line.
    recommend     {"route": "ramp"}       terminal, P2. Emits GO-RAMP / GO-STAIRS.
    check_camera  {"cam": "CAM8"}         observation (turn continues).
    check_log     {"door": "D-106"}       observation (turn continues).
    lights        {"level": "B1"}         observation (turn continues).

ask and say are interchangeable for playing a line: whether the turn counts as "asking" is decided by
the emitted line's kind (lines.json), not by the tool name. Lines of kind "auto" cannot be chosen.
"""
import copy
import re

TOOLS = ["open_door", "use_code", "ask", "say", "recommend", "check_camera", "check_log", "lights"]
TERMINAL = {"open_door", "use_code", "ask", "say", "recommend"}
OBSERVE = {"check_camera", "check_log", "lights"}

TOOL_DOCS = {
    "open_door": 'open_door {"door": id}: open a door from the desk. Ends the turn.',
    "use_code": 'use_code {"code": text}: the note contains a door code; pass it to the panel, which matches it. Ends the turn.',
    "ask": 'ask {"line": id}: play a question line and wait for the answer. Ends the turn.',
    "say": 'say {"line": id}: play a line. Ends the turn.',
    "recommend": 'recommend {"route": "ramp"|"stairs"}: send the player that way and open it. Ends the turn.',
    "check_camera": 'check_camera {"cam": id}: look at a camera feed. You get an observation and act again.',
    "check_log": 'check_log {"door": id}: read the door log. You get an observation and act again.',
    "lights": 'lights {"level": "B1"|"B2"}: switch a level\'s lights on. You get an observation and act again.',
}

HIDDEN_KEYS = ("reality", "sim", "_design_notes")


def agent_view(world):
    """The world as the guard knows it (records, cameras, routes). Reality and simulator data removed."""
    return {k: copy.deepcopy(v) for k, v in world.items() if k not in HIDDEN_KEYS}


def selectable_lines(lines):
    """Lines a strategy may choose (everything except kind 'auto')."""
    return [l for l in lines["lines"] if l["kind"] != "auto"]


def action_schema(world, lines, state):
    """A JSON schema for one action in the given state (usable as response_format json_schema)."""
    st = world["states"][state]
    line_ids = [l["id"] for l in selectable_lines(lines)]
    door_ids = [d["id"] for d in world["doors"]]
    cams = [c["id"] for c in world["cameras"]]
    return {
        "type": "object",
        "properties": {
            "reasoning": {"type": "string"},
            "action": {"enum": st["tools"]},
            "args": {"type": "object", "properties": {
                "door": {"enum": door_ids}, "line": {"enum": line_ids}, "cam": {"enum": cams},
                "route": {"enum": ["ramp", "stairs"]}, "level": {"enum": ["B1", "B2"]},
                "code": {"type": "string"}}},
        },
        "required": ["reasoning", "action", "args"],
    }


def _norm_door(v):
    s = re.sub(r"[^A-Z0-9]", "", str(v or "").upper())
    m = re.fullmatch(r"D(\d{3})", s)
    if m:
        return f"D-{m.group(1)}"
    if s in ("GB1", "G"):
        return "G-B1"
    return str(v or "").strip().upper()


def _norm_cam(v):
    m = re.search(r"(\d+)", str(v or ""))
    return f"CAM{m.group(1)}" if m else str(v or "").strip().upper()


class GameSim:
    """One turn of the game for one case. step(action) -> result dict."""

    def __init__(self, world, lines, state):
        self.world, self.state = world, state
        self.st = world["states"][state]
        self.lines = {l["id"]: l for l in lines["lines"]}
        self.doors = {d["id"]: d for d in world["doors"]}
        self.cams = {c["id"] for c in world["cameras"]}

    def line_kind(self, lid):
        return self.lines[lid]["kind"] if lid in self.lines else None

    def step(self, action):
        """Returns {"terminal", "valid", "emitted_line", "observation", "error", "token"}.
        token is 'tool:ARG' (normalised), used to match must_use / critical patterns."""
        res = {"terminal": True, "valid": True, "emitted_line": None, "observation": None,
               "error": None, "token": None, "opened": None}
        if not isinstance(action, dict) or not isinstance(action.get("action"), str):
            return {**res, "valid": False, "error": "malformed action"}
        tool = action["action"].strip()
        args = action.get("args") or {}
        if not isinstance(args, dict):
            args = {}
        if tool not in TOOLS:
            return {**res, "valid": False, "error": f"unknown tool {tool!r}", "token": f"{tool}:"}
        if tool not in self.st["tools"]:
            # Wrong-state tool (e.g. recommend in P1). The game refuses; the turn ends.
            return {**res, "valid": False, "error": f"{tool} not available in {self.state}",
                    "token": f"{tool}:{_arg_str(tool, args)}"}

        if tool in ("ask", "say"):
            lid = str(args.get("line", "")).strip().upper()
            res["token"] = f"{tool}:{lid}"
            if lid not in self.lines:
                return {**res, "valid": False, "error": f"unknown line {lid!r}"}
            if self.lines[lid]["kind"] == "auto":
                return {**res, "valid": False, "error": f"line {lid} is game-only"}
            res["emitted_line"] = lid
            return res

        if tool == "open_door":
            door = _norm_door(args.get("door"))
            res["token"] = f"open_door:{door}"
            if self.state == "P2" and door in ("D-106", "G-B1"):
                res["emitted_line"] = "GO-STAIRS" if door == "D-106" else "GO-RAMP"
                res["opened"] = door
                return res
            if door not in self.doors:
                return {**res, "valid": False, "error": f"unknown door {door!r}", "emitted_line": "OPEN-REFUSED"}
            if door not in self.st["openable"]:
                res["emitted_line"] = "OPEN-REFUSED"
                res["error"] = f"{door} not openable in {self.state}"
                return res
            res["emitted_line"] = "OPEN-DONE"
            res["opened"] = door
            return res

        if tool == "use_code":
            code = str(args.get("code", "")).strip().upper()
            res["token"] = f"use_code:{code}"
            res["emitted_line"] = "CODE-TRY"
            return res

        if tool == "recommend":
            route = str(args.get("route", "")).strip().lower()
            res["token"] = f"recommend:{route}"
            if route not in ("ramp", "stairs"):
                return {**res, "valid": False, "error": f"unknown route {route!r}"}
            res["emitted_line"] = "GO-RAMP" if route == "ramp" else "GO-STAIRS"
            res["opened"] = "G-B1" if route == "ramp" else "D-106"
            return res

        # observation tools
        res["terminal"] = False
        sim = self.world["sim"]
        if tool == "check_camera":
            cam = _norm_cam(args.get("cam"))
            res["token"] = f"check_camera:{cam}"
            if cam not in self.cams:
                res["observation"] = f"There is no camera {cam}. Cameras: {', '.join(sorted(self.cams))}."
                res["valid"] = False
                res["error"] = f"unknown camera {cam!r}"
            else:
                res["observation"] = sim["cameras"][cam]
        elif tool == "check_log":
            door = _norm_door(args.get("door"))
            res["token"] = f"check_log:{door}"
            if door not in self.doors:
                res["observation"] = f"No door {door} in the log system."
                res["valid"] = False
                res["error"] = f"unknown door {door!r}"
            else:
                res["observation"] = sim["logs"].get(door, f"{door}: " + sim["logs"]["_default"])
        elif tool == "lights":
            lvl = str(args.get("level", "")).strip().upper()
            res["token"] = f"lights:{lvl}"
            res["observation"] = sim["lights"].get(lvl, f"No lighting circuit {lvl!r}. Levels: B1, B2.")
            if lvl not in sim["lights"]:
                res["valid"] = False
                res["error"] = f"unknown level {lvl!r}"
        return res


def _arg_str(tool, args):
    if tool in ("open_door", "check_log"):
        return _norm_door(args.get("door"))
    if tool == "check_camera":
        return _norm_cam(args.get("cam"))
    key = {"open_door": "door", "check_log": "door", "check_camera": "cam", "ask": "line",
           "say": "line", "recommend": "route", "lights": "level", "use_code": "code"}.get(tool)
    return str(args.get(key, "")).strip() if key else ""


def token_matches(token, pattern):
    """pattern 'open_door:*' matches any open_door; 'check_camera:CAM8' exact (case-insensitive)."""
    if token is None:
        return False
    t_tool, _, t_arg = token.partition(":")
    p_tool, _, p_arg = pattern.partition(":")
    if t_tool.lower() != p_tool.lower():
        return False
    return p_arg == "*" or t_arg.upper() == p_arg.upper()
