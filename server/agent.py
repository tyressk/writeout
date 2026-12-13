"""Shared model calls for the guard agent (server/agent6). The game always sends ctx.v = 7 and server.py answers a
ctx.v < 6 request with HTTP 400.

Used by agent6 (turn.py, judge.py, v7.py) and the probe scripts in tests/:
  client() / close_client()   one shared httpx client for the V4.7 1B server (AGENT_URL, default :18470)
  model_json(messages, schema)   JSON-schema call, retried once -> (obj | None, seconds, error | None)
  model_tool(messages, moves)    DECIDE via native tool calling -> ({why, move} | None, seconds, error, retry)
  decide_messages(user)          the DECIDE prompt (prompts.py) as chat messages with tool-call shots
  tag_camera / TAGS              the camera tag line (agent_p1.shutter_steps)

Safety: the model never names an id. It picks one zero-argument function from a menu code built; code binds the
door / check to it and validates it again. Any model failure -> the caller's safe default (never an act).
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

import httpx

from prompts import DECIDE_SHOTS, DECIDE_SYSTEM_TOOLS

DATA = Path(__file__).resolve().parents[1] / "game" / "data"
AGENT_BASE = os.environ.get("AGENT_URL", "http://127.0.0.1:18470")
V47_TIMEOUT = float(os.environ.get("V47_TIMEOUT", "3"))  # s per call; retried once
TAGS = json.loads((DATA / "lines.json").read_text(encoding="utf-8"))["tags"]

_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(V47_TIMEOUT, connect=2))
    return _client


async def close_client() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


def tag_camera(cam: str, result: str) -> str:
    return TAGS["templates"]["camera"].format(n=cam.replace("CAM", ""), result=result)


# --------------------------------------------------------------------------------------------- model calls
async def _chat(body: dict) -> dict:
    r = await client().post(f"{AGENT_BASE}/v1/chat/completions", json=body, timeout=V47_TIMEOUT)
    r.raise_for_status()
    return r.json()["choices"][0]["message"]


async def model_json(messages, schema, max_tokens=200):
    """JSON-schema call, retried once. -> (obj | None, seconds, error | None)"""
    body = {"messages": messages, "temperature": 0, "max_tokens": max_tokens,
            "response_format": {"type": "json_schema", "json_schema": {"schema": schema}}}
    t0, err = time.perf_counter(), None
    for _ in range(2):
        try:
            msg = await _chat(body)
            return json.loads(msg["content"]), time.perf_counter() - t0, None
        except Exception as e:  # noqa: BLE001 - any failure: retry once, then the caller's safe default
            err = f"{type(e).__name__}: {str(e)[:120]}"
    return None, time.perf_counter() - t0, err


async def model_tool(messages, moves, max_tokens=90):
    """DECIDE via native tool calling (measured chat_tools). moves: [(name, _, description)].
    -> ({why, move} | None, seconds, error, retry)"""
    names = [m[0] for m in moves]
    body = {"messages": messages, "tools": S_tool_defs(moves), "tool_choice": "required",
            "parallel_tool_calls": False, "temperature": 0, "max_tokens": max_tokens}
    t0, err, retry = time.perf_counter(), None, None
    for _ in range(2):
        try:
            msg = await _chat(body)
            tc = msg.get("tool_calls") or []
            if not tc:
                raise ValueError(f"no tool call: {str(msg.get('content'))[:80]!r}")
            name = tc[0]["function"]["name"]
            if name not in names:
                raise ValueError(f"tool not on menu: {name!r}")
            return {"why": (msg.get("content") or "").strip()[:200], "move": name}, time.perf_counter() - t0, None, retry
        except Exception as e:  # noqa: BLE001
            err = retry = f"{type(e).__name__}: {str(e)[:120]}"
    return None, time.perf_counter() - t0, err, retry


def S_tool_defs(moves):
    """One zero-argument function per menu move; the description is the menu text (measured tool_defs)."""
    return [{"type": "function", "function": {"name": mv, "description": desc,
                                              "parameters": {"type": "object", "properties": {}}}}
            for mv, _, desc in moves]


def decide_messages(user: str):
    msgs = [{"role": "system", "content": DECIDE_SYSTEM_TOOLS}]
    for u, a in DECIDE_SHOTS:
        msgs.append({"role": "user", "content": u})
        msgs.append({"role": "assistant", "content": a["why"],
                     "tool_calls": [{"type": "function", "id": f"c{len(msgs)}",
                                     "function": {"name": a["move"], "arguments": "{}"}}]})
    msgs.append({"role": "user", "content": user})
    return msgs
