"""Shared pytest setup: import server/ modules, and skip live tests when the models are down."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

SERVER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER))
sys.path.insert(0, str(Path(__file__).resolve().parent))


def _models_up() -> bool:
    import httpx

    try:
        return all(httpx.get(f"http://127.0.0.1:{p}/health", timeout=2).status_code == 200
                   for p in (18490, 18499, 18470))
    except httpx.HTTPError:
        return False


def pytest_collection_modifyitems(config, items):
    if any("live" in item.keywords for item in items) and not _models_up():
        skip = pytest.mark.skip(reason="model servers not running on 18490/18499/18470")
        for item in items:
            if "live" in item.keywords:
                item.add_marker(skip)


def pytest_configure(config):
    config.addinivalue_line("markers", "live: needs the three llama-servers running")
