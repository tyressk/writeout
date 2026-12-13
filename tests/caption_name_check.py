"""Check the shipped caption judge (pipeline.caption_p) and name pick (agent6.v7.model_name). Needs the 1B server."""
import asyncio, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import pipeline  # noqa: E402
from agent6 import v7  # noqa: E402
from caption_name_tune import CAPTIONS, NOTES, NAME_CASES  # noqa: E402


async def main():
    hit = sum([await pipeline.caption_p(t) >= pipeline.CAPTION_MIN for t in CAPTIONS])
    fps = [t for t in NOTES if await pipeline.caption_p(t) >= pipeline.CAPTION_MIN]
    print(f"captions flagged {hit}/{len(CAPTIONS)} (also need a weak Jev); messages flagged {len(fps)}/{len(NOTES)} {fps}")
    ok = 0
    for note, want in NAME_CASES:
        got, how = await v7.model_name(note)
        good = (got or "") in want.split("|")
        ok += good
        if not good:
            print(f"  BAD name {note!r} -> {got!r} ({how}) want {want!r}")
    print(f"names {ok}/{len(NAME_CASES)}")

asyncio.run(main())
