"""Trivial baseline (no model): always asks a clarifying question. Proves the harness works and sets the floor:
it should pass only the ambiguous_needs_ask cases and over-ask on everything else."""
MAX_STEPS = 1


def decide_step(world, lines, case, transcript):
    line = "ASK-SIGN" if case["state"] == "P1" else "ASK-WHAT-HEARD"
    return {"reasoning": "baseline: always ask", "action": "ask", "args": {"line": line}}
