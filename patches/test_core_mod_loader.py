#!/usr/bin/env python3
"""Unit tests for Layer 0 Core Mod Loader (`patch_codex_core_mod_loader.py`) and JS transforms."""
from __future__ import annotations

import json
import shutil
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path

from asar_integrity import require_integrity
from patch_codex_core_mod_loader import (
    CORE_LOADER_MARKER,
    PRELOAD_BRIDGE_MARKER,
    apply_core_hook,
    pack_header_bytes,
    read_header,
    status,
)


def build_minimal_asar(asar_path: Path, files_map: dict[str, bytes]) -> None:
    tree: dict = {"files": {}}
    chunks = []
    offset = 0
    for rel, raw in files_map.items():
        parts = rel.split("/")
        cur = tree
        for p in parts[:-1]:
            cur = cur.setdefault("files", {}).setdefault(p, {"files": {}})
        cur.setdefault("files", {})[parts[-1]] = {
            "size": len(raw),
            "offset": str(offset),
        }
        chunks.append(raw)
        offset += len(raw)
    hdr = pack_header_bytes(tree)
    asar_path.parent.mkdir(parents=True, exist_ok=True)
    with asar_path.open("wb") as f:
        f.write(hdr)
        for c in chunks:
            f.write(c)


class CoreModLoaderTests(unittest.TestCase):
    def test_apply_core_hook_is_idempotent_and_leaves_webview_untouched(self):
        with tempfile.TemporaryDirectory(prefix="codex-core-loader-test-") as tmp:
            app_dir = Path(tmp)
            app_asar = app_dir / "resources" / "app.asar"
            wv_asar = app_dir / "resources" / "webview.asar"

            build_minimal_asar(
                app_asar,
                {
                    "package.json": json.dumps(
                        {"name": "openai-codex-electron", "main": ".vite/build/early-bootstrap.js"}
                    ).encode("utf-8"),
                    ".owl-cjs-cache.json": b'{"early-bootstrap.js":"deadbeef"}',
                    ".vite/build/early-bootstrap.js": b'console.log("upstream-main");\n',
                    ".vite/build/early-bootstrap.js.owl-cjs-cache": b"STALE_BYTECODE",
                    ".vite/build/app-server-host.js": b'console.log("upstream-utility");\n',
                    ".vite/build/app-server-host.js.owl-cjs-cache": b"STALE_UTILITY_BYTECODE",
                    ".vite/build/preload.js": b'console.log("upstream-preload");\n',
                },
            )
            build_minimal_asar(
                wv_asar,
                {
                    "webview/index.html": b"<html></html>",
                },
            )
            wv_before = wv_asar.read_bytes()

            res1 = apply_core_hook(app_dir, no_backup=True)
            self.assertEqual(res1["status"], "patched")
            self.assertEqual(res1["removed_owl_cjs_cache_blobs"], 2)
            self.assertEqual(wv_asar.read_bytes(), wv_before, "webview.asar must be 0-byte untouched")

            require_integrity(app_asar)
            st = status(app_dir)
            self.assertTrue(st["ok"], json.dumps(st))

            # Second run must be a strict idempotent no-op
            asar_after_first = app_asar.read_bytes()
            res2 = apply_core_hook(app_dir, no_backup=True)
            self.assertEqual(res2["status"], "already_patched")
            self.assertEqual(app_asar.read_bytes(), asar_after_first)

            header, _ps = read_header(app_asar)
            vite_files = header["files"][".vite"]["files"]["build"]["files"]
            self.assertIn("early-bootstrap.orig.js", vite_files)
            self.assertIn("app-server-host.orig.js", vite_files)
            self.assertNotIn("early-bootstrap.js.owl-cjs-cache", vite_files)

    def test_all_runtime_mods_pass_node_syntax(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        mods_dir = Path(__file__).resolve().parents[1] / "runtime" / "mods"
        manifest = json.loads((mods_dir / "mods.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["schemaVersion"], 1)
        for jf in list(mods_dir.rglob("*.js")) + list(mods_dir.rglob("*.cjs")):
            proc = subprocess.run([node, "--check", str(jf)], capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0, f"{jf}: {proc.stderr}")


if __name__ == "__main__":
    unittest.main()
