"""sim.mjs bridge: one /api/turn body on stdin -> the real server/agent6 result on stdout (rules only: ctx.agent=false,
no model is called). Used by sim.mjs apiMode 'py' so the client story runs against the server's own idle hints."""
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "server"))
from agent6.turn import run_turn  # noqa: E402

body = json.load(sys.stdin.buffer)   # bytes: UTF-8 on Windows too
body.setdefault("ctx", {})["agent"] = False
print(json.dumps(asyncio.run(run_turn(body))))
