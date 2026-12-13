"""extract_then_decide with request FORMAT/SETTINGS swapped, prompt content unchanged.
Loads tests/agent_feasibility/strategies/extract_then_decide.py and replaces its `chat()`.
Env:
  V47_MODE = base | rep | samp | think | thinks   (see v47lib.py)
  V47_TOOLS = 1 : the DECIDE step uses native tool calling instead of the JSON schema:
      one function per menu move (description = the same menu text), tool_choice "required",
      few-shot answers rendered as assistant tool calls with "why" as the text before the call
      (the template allows "optional reasoning ... BEFORE the function call").
      The user message keeps its "Moves:" list (same menus). The system prompt's last line
      'Answer with JSON: "why" (one short sentence) and "move".' becomes a function-call instruction.
  V47_TOOLS_STEP = decide | both (default decide)
"""
import importlib.util
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import v47lib as L  # noqa: E402

ORIG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "agent_feasibility", "strategies", "extract_then_decide.py")
# extract_then_decide defaults to native tool calling itself (ETD_DECIDE=tools). This variant swaps
# `chat()` and does its own tools path (V47_TOOLS=1), so load the original in its JSON mode.
os.environ["ETD_DECIDE"] = "json"
spec = importlib.util.spec_from_file_location("etd_orig", ORIG)
etd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(etd)

MODE = os.environ.get("V47_MODE", "base")
TOOLS = os.environ.get("V47_TOOLS") == "1"
MAX_STEPS = etd.MAX_STEPS
JSON_LINE = 'Answer with JSON: "why" (one short sentence) and "move".'
TOOL_LINE = "Call exactly one function: the move you pick. Before the call, write one short sentence saying why."


def chat_json(messages, schema, max_tokens=220):
    last = None
    for _ in range(2):
        try:
            raw, _ = L.chat(messages, schema=schema, max_tokens=max_tokens, mode=MODE)
            return json.loads(raw), False
        except Exception as ex:  # noqa: BLE001
            last = ex
    return {"_error": str(last)}, True


def parse_moves(user_text):
    block = user_text.split("Moves:\n", 1)[1]
    out = []
    for line in block.splitlines():
        m = re.match(r"^\s+(\w+) = (.*)$", line)
        if m:
            out.append((m.group(1), m.group(2)))
    return out


def chat_tools(messages, names, max_tokens=90):
    moves = dict(parse_moves(messages[-1]["content"]))
    tools = [{"type": "function", "function": {"name": n, "description": moves.get(n, n),
                                               "parameters": {"type": "object", "properties": {}}}} for n in names]
    msgs = []
    for m in messages:
        if m["role"] == "system":
            assert JSON_LINE in m["content"]
            msgs.append({"role": "system", "content": m["content"].replace(JSON_LINE, TOOL_LINE)})
        elif m["role"] == "assistant":
            a = json.loads(m["content"])
            msgs.append({"role": "assistant", "content": a["why"],
                         "tool_calls": [{"type": "function", "id": f"c{len(msgs)}",
                                         "function": {"name": a["move"], "arguments": "{}"}}]})
        else:
            msgs.append(m)
    body = {"messages": msgs, "tools": tools, "tool_choice": "required", "max_tokens": max_tokens,
            "parallel_tool_calls": False, **L.SAMPLING[MODE if MODE in L.SAMPLING else "base"]}
    last = None
    for _ in range(2):
        try:
            r = L._client.post(f"{L.BASE}/v1/chat/completions", json=body)
            r.raise_for_status()
            msg = r.json()["choices"][0]["message"]
            tc = msg.get("tool_calls") or []
            if not tc:
                raise ValueError(f"no tool call: {msg.get('content')!r}")
            return {"why": (msg.get("content") or "").strip()[:200], "move": tc[0]["function"]["name"]}, False
        except Exception as ex:  # noqa: BLE001
            last = ex
    return {"_error": str(last)}, True


def chat(messages, schema, max_tokens=220):
    is_decide = "move" in schema.get("properties", {})
    if TOOLS and is_decide:
        return chat_tools(messages, schema["properties"]["move"]["enum"], max_tokens)
    return chat_json(messages, schema, max_tokens)


etd.chat = chat


def decide_step(world, lines, case, transcript):
    return etd.decide_step(world, lines, case, transcript)
