"""The ramp shutter steps, shared by agent6 (turn.py: a correct code at the panel)."""
from __future__ import annotations

import agent as A


def shutter_steps():
    return [{"effect": {"type": "open_shutter", "target": "SH-B2"}, "line": "P1-OPEN",
             "tag": A.tag_camera("CAM2", A.TAGS["camera_results"].get("CAM2", "shutter going up"))},
            {"line": "P1-GO"}]
