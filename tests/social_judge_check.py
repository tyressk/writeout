"""Held-out check of agent6/judge.py (none of these phrases are in the code or the prompt).
Needs the 1B server: .venv/bin/python tests/social_judge_check.py"""
import asyncio, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from agent6 import judge as J  # noqa: E402

from social_cases import CASES  # noqa: E402
if len(sys.argv) > 1 and sys.argv[1] == "2":
    from social_cases2 import CASES  # noqa: E402,F811


async def main():
    ok = 0
    bad_insult = 0
    for note, want in CASES:
        k, secs, err, _ = await J.judge(note)
        good = k in want.split("|")
        ok += good
        if k == "insult" and "insult" not in want:
            bad_insult += 1
        print(f"{'OK ' if good else 'BAD'} {note!r:24s} -> {k:10s} want {want:14s} {secs * 1000:.0f}ms{' ' + err if err else ''}")
    print(f"\n{ok}/{len(CASES)} correct; false insults: {bad_insult}")

asyncio.run(main())
