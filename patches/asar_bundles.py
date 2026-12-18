#!/usr/bin/env python3
"""Shared ASAR archive discovery for single-archive and split webview.asar builds.

Starting in Codex Desktop 26.1123.x, OpenAI split renderer assets out of
`resources/app.asar` (which retains `.vite/build/*`, `native-menu-locales`, and
`node_modules`) into a companion `resources/webview.asar` (`webview/*`), while
embedding header SHA256 digests for BOTH archives inside `ChatGPT.exe`.
"""
from __future__ import annotations

from pathlib import Path


def resolve_renderer_asar(app_dir: Path) -> Path:
    """Return resources/webview.asar when present (26.1123+), else resources/app.asar."""
    webview_asar = Path(app_dir) / "resources" / "webview.asar"
    if webview_asar.exists():
        return webview_asar
    return Path(app_dir) / "resources" / "app.asar"


def list_app_asars(app_dir: Path) -> list[Path]:
    """Return all packaged ASAR archives present under <app_dir>/resources/."""
    res = Path(app_dir) / "resources"
    return [p for p in (res / "app.asar", res / "webview.asar") if p.exists()]
