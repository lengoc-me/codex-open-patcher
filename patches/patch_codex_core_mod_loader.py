#!/usr/bin/env python3
"""Layer 0 Core Hook Patcher for Codex Desktop (Plugin / Mod Architecture).

Replaces brittle monolithic regex patching across the 375 MB `webview.asar` with
a minimal, version-agnostic Core Bootstrap Hook inside `resources/app.asar`:

1. Moves the main entry (`package.json["main"]`, e.g. `.vite/build/early-bootstrap.js`)
   and utility host entry (`.vite/build/app-server-host.js`, if present) to
   `*.orig.js` inside `app.asar`, replacing them with a tiny pure-CJS loader stub
   that boots external mods from `~/.codex/mods/` and `<appDir>/tools/mods/`
   (failing open to `*.orig.js` if no external mods directory exists).
2. Appends a tiny, version-agnostic `contextBridge` IPC bridge (`__lncModBridge`
   and `__lncCodexBridge`) to `.vite/build/preload.js`.
3. Clears stale V8 bytecode entries from `.owl-cjs-cache.json` (and drops stale
   `*.owl-cjs-cache` blobs in `app.asar`) so Owl compiles clean JS through Node's
   `Module.prototype._compile`, allowing runtime CJS mods to hook main/utility
   modules without ever repacking ASARs again.
4. Saves a backup copy of the upstream bundled `resources/codex.exe` as
   `resources/codex.upstream.exe` (when not already present) for CLI-flag fallback.
5. Leaves `resources/webview.asar` (375 MB) 100% UNTOUCHED (0 bytes modified).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import struct
from pathlib import Path

CORE_LOADER_MARKER = "/*LNC_CODEX_CORE_MOD_LOADER_V1*/"
PRELOAD_BRIDGE_MARKER = "/*LNC_CODEX_PRELOAD_BRIDGE_V1*/"
ASAR_BLOCK_SIZE = 4 * 1024 * 1024


def make_entry_stub(orig_basename: str, role: str) -> str:
    return f"""{CORE_LOADER_MARKER}
"use strict";
(function() {{
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const origPath = path.join(__dirname, {json.dumps(orig_basename)});
  const candidates = [];
  if (process.env.LNC_CODEX_MODS_DIR) {{
    candidates.push(process.env.LNC_CODEX_MODS_DIR);
  }}
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  candidates.push(path.join(codexHome, "mods"));
  if (process.execPath) {{
    candidates.push(path.join(path.dirname(process.execPath), "tools", "mods"));
  }}
  if (process.resourcesPath) {{
    candidates.push(path.join(path.dirname(process.resourcesPath), "tools", "mods"));
  }}
  let loaderPath = null;
  for (const dir of candidates) {{
    try {{
      const candidate = path.join(dir, "mod-loader.cjs");
      if (fs.existsSync(candidate)) {{
        loaderPath = candidate;
        break;
      }}
    }} catch (_) {{}}
  }}
  if (loaderPath) {{
    try {{
      const loader = require(loaderPath);
      if (loader && typeof loader.bootEntry === "function") {{
        module.exports = loader.bootEntry({{
          role: {json.dumps(role)},
          entryModule: module,
          entryFilename: __filename,
          entryDirname: __dirname,
          origPath,
          modDirs: candidates
        }});
        return;
      }}
    }} catch (err) {{
      try {{
        console.error("[LNC ModLoader] bootEntry failed open (" + {json.dumps(role)} + "):", err);
      }} catch (_) {{}}
    }}
  }}
  const raw = fs.readFileSync(origPath, "utf8");
  module._compile(raw, __filename);
}})();
"""


PRELOAD_BRIDGE_JS = r"""
/*LNC_CODEX_PRELOAD_BRIDGE_V1*/
;(function() {
  try {
    const el = require("electron");
    let cachedState = null;
    try {
      cachedState = el.ipcRenderer.sendSync("lnc-codex:get-initial-state");
    } catch (_) {}
    const listeners = new Set();
    el.ipcRenderer.on("lnc-codex:state-updated", (_ev, nextState) => {
      cachedState = nextState;
      listeners.forEach(fn => {
        try { fn(nextState); } catch (_) {}
      });
    });
    const bridgeApi = {
      version: "1.0.0",
      getInitialState: () => cachedState,
      invoke: (action, payload) => el.ipcRenderer.invoke("lnc-codex:bridge", { action, payload }),
      getModStatus: () => el.ipcRenderer.invoke("lnc-codex:bridge", { action: "getModStatus", payload: {} }),
      subscribe: fn => {
        if (typeof fn === "function") listeners.add(fn);
        return () => listeners.delete(fn);
      }
    };
    if (el.contextBridge) {
      try { el.contextBridge.exposeInMainWorld("__lncCodexBridge", bridgeApi); } catch (_) {}
      try { el.contextBridge.exposeInMainWorld("__lncModBridge", bridgeApi); } catch (_) {}
    }
  } catch (_) {}
})();
"""


def read_header(asar_path: Path) -> tuple[dict, int]:
    with asar_path.open("rb") as f:
        prefix = f.read(16)
        if len(prefix) != 16:
            raise RuntimeError(f"Truncated ASAR header in {asar_path}")
        first, header_size, _pickle_size, json_size = struct.unpack("<IIII", prefix)
        if first != 4 or json_size <= 0:
            raise RuntimeError(f"Invalid ASAR header prefix in {asar_path}")
        raw = f.read(json_size)
        header = json.loads(raw.decode("utf-8"))
    return header, 8 + header_size


def walk_files(node: dict, parts: tuple[str, ...] = ()):
    for name, meta in list(node.get("files", {}).items()):
        cur = parts + (name,)
        if "files" in meta:
            yield from walk_files(meta, cur)
        else:
            yield "/".join(cur), meta


def get_node(header: dict, rel_path: str) -> dict | None:
    cur = header
    for part in rel_path.strip("/").split("/"):
        files = cur.get("files")
        if not isinstance(files, dict) or part not in files:
            return None
        cur = files[part]
    return cur


def set_node(header: dict, rel_path: str, meta: dict) -> None:
    parts = rel_path.strip("/").split("/")
    cur = header
    for part in parts[:-1]:
        files = cur.setdefault("files", {})
        cur = files.setdefault(part, {"files": {}})
    cur.setdefault("files", {})[parts[-1]] = meta


def delete_Where_owl_cache(node: dict) -> int:
    removed = 0
    files = node.get("files")
    if not isinstance(files, dict):
        return 0
    for name in list(files.keys()):
        meta = files[name]
        if "files" in meta:
            removed += delete_Where_owl_cache(meta)
        elif name.endswith(".owl-cjs-cache") and not meta.get("unpacked"):
            del files[name]
            removed += 1
    return removed


def extract_bytes(asar_path: Path, payload_start: int, meta: dict) -> bytes:
    with asar_path.open("rb") as f:
        f.seek(payload_start + int(meta["offset"]))
        return f.read(int(meta["size"]))


def compute_integrity(data: bytes, existing: dict | None = None) -> dict:
    block_size = int((existing or {}).get("blockSize") or ASAR_BLOCK_SIZE)
    if block_size <= 0:
        block_size = ASAR_BLOCK_SIZE
    blocks = (
        [
            hashlib.sha256(data[i : i + block_size]).hexdigest()
            for i in range(0, len(data), block_size)
        ]
        if data
        else [hashlib.sha256(b"").hexdigest()]
    )
    out = dict(existing) if isinstance(existing, dict) else {}
    out["algorithm"] = "SHA256"
    out["hash"] = hashlib.sha256(data).hexdigest()
    out["blockSize"] = block_size
    out["blocks"] = blocks
    return out


def pack_header_bytes(header: dict) -> bytes:
    header_json = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_size = len(header_json)
    pad = (4 - (json_size % 4)) % 4
    aligned_json_size = json_size + pad
    pickle_payload_size = 4 + aligned_json_size
    header_size = 4 + pickle_payload_size
    prefix = struct.pack("<IIII", 4, header_size, pickle_payload_size, json_size)
    return prefix + header_json + (b"\x00" * pad)


def repack_app_asar(
    asar_path: Path,
    header: dict,
    payload_start: int,
    new_or_updated: dict[str, bytes],
) -> None:
    for rel_path, new_bytes in new_or_updated.items():
        existing = get_node(header, rel_path)
        meta = dict(existing) if isinstance(existing, dict) and "files" not in existing else {}
        meta.pop("unpacked", None)
        meta["size"] = len(new_bytes)
        meta["integrity"] = compute_integrity(new_bytes, meta.get("integrity"))
        if "offset" not in meta:
            meta["offset"] = "0"
        set_node(header, rel_path, meta)

    entries = []
    for path, meta in walk_files(header):
        if meta.get("unpacked") or "offset" not in meta:
            continue
        old_off = int(meta["offset"]) if path not in new_or_updated else 10**15
        entries.append((path, meta, old_off))
    entries.sort(key=lambda item: (item[2], item[0]))

    for _ in range(10):
        cur_offset = 0
        changed = False
        for _path, meta, _old_offset in entries:
            new_off_str = str(cur_offset)
            if meta.get("offset") != new_off_str:
                meta["offset"] = new_off_str
                changed = True
            cur_offset += int(meta["size"])
        header_blob = pack_header_bytes(header)
        if not changed:
            break
    else:
        raise RuntimeError("ASAR header did not stabilize")

    tmp = asar_path.with_suffix(asar_path.suffix + ".tmp")
    with tmp.open("wb") as dst:
        dst.write(header_blob)
        with asar_path.open("rb") as src:
            for path, meta, old_offset in entries:
                if path in new_or_updated:
                    dst.write(new_or_updated[path])
                else:
                    src.seek(payload_start + old_offset)
                    remaining = int(meta["size"])
                    while remaining:
                        chunk = src.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise RuntimeError(f"Unexpected EOF while copying {path}")
                        dst.write(chunk)
                        remaining -= len(chunk)
    os.replace(tmp, asar_path)


def status(app_dir: Path) -> dict:
    app_dir = Path(app_dir).resolve()
    asar = app_dir / "resources" / "app.asar"
    if not asar.exists():
        return {"ok": False, "reason": "resources/app.asar missing"}
    header, payload_start = read_header(asar)
    pkg_node = get_node(header, "package.json")
    if not pkg_node:
        return {"ok": False, "reason": "package.json missing in app.asar"}
    pkg = json.loads(extract_bytes(asar, payload_start, pkg_node).decode("utf-8"))
    main_rel = str(pkg.get("main") or ".vite/build/early-bootstrap.js").lstrip("./")
    if main_rel.startswith("vite/"):
        main_rel = "." + main_rel
    # Preserve leading dot in `.vite/build/...`
    raw_main = str(pkg.get("main") or ".vite/build/early-bootstrap.js")
    main_rel = raw_main[2:] if raw_main.startswith("./") else raw_main.lstrip("/")

    main_node = get_node(header, main_rel)
    main_orig_rel = main_rel[:-3] + ".orig.js" if main_rel.endswith(".js") else main_rel + ".orig"
    main_orig_node = get_node(header, main_orig_rel)
    preload_node = get_node(header, ".vite/build/preload.js")
    cache_json_node = get_node(header, ".owl-cjs-cache.json")

    main_txt = extract_bytes(asar, payload_start, main_node).decode("utf-8", "replace") if main_node else ""
    preload_txt = extract_bytes(asar, payload_start, preload_node).decode("utf-8", "replace") if preload_node else ""
    cache_json_txt = extract_bytes(asar, payload_start, cache_json_node).decode("utf-8", "replace") if cache_json_node else "{}"
    remaining_owl_blobs = [p for p, _m in walk_files(header) if p.endswith(".owl-cjs-cache")]

    ok = (
        CORE_LOADER_MARKER in main_txt
        and main_orig_node is not None
        and PRELOAD_BRIDGE_MARKER in preload_txt
        and cache_json_txt.strip() == "{}"
        and len(remaining_owl_blobs) == 0
    )
    return {
        "ok": ok,
        "main_entry": main_rel,
        "main_orig": main_orig_rel if main_orig_node else None,
        "core_loader_present": CORE_LOADER_MARKER in main_txt,
        "preload_bridge_present": PRELOAD_BRIDGE_MARKER in preload_txt,
        "owl_cache_cleared": cache_json_txt.strip() == "{}" and len(remaining_owl_blobs) == 0,
        "remaining_owl_blobs": len(remaining_owl_blobs),
    }


def heal_escaped_resource_dirs(resources_dir: Path) -> int:
    """Decode MSIX `%40`-escaped npm package folders across all of `resources/`
    (`plugins`, `cua_node`, `app.asar.unpacked`, etc.) deepest-first so scoped
    imports like `@oai/cua-repl/instructions/windows/browser.md` never ENOENT.
    """
    if not resources_dir.exists():
        return 0
    containers: list[Path] = []
    for root, dirs, _files in os.walk(resources_dir):
        for d in dirs:
            if d in ("node_modules", ".pnpm"):
                containers.append(Path(root) / d)
    containers.sort(key=lambda p: len(p.parts), reverse=True)
    renamed = 0
    for nm_dir in containers:
        if not nm_dir.exists():
            continue
        for child in list(nm_dir.iterdir()):
            if child.is_dir() and "%40" in child.name.lower():
                decoded_name = child.name.replace("%40", "@").replace("%40".upper(), "@")
                dst = nm_dir / decoded_name
                if not dst.exists():
                    child.rename(dst)
                    renamed += 1
    return renamed


def apply_core_hook(app_dir: Path, no_backup: bool = False) -> dict:
    app_dir = Path(app_dir).resolve()
    healed_dirs = heal_escaped_resource_dirs(app_dir / "resources")
    asar = app_dir / "resources" / "app.asar"
    if not asar.exists():
        raise SystemExit(f"Missing ASAR: {asar}")

    # Preserve upstream bundled codex.exe once before any sidecar replacement step
    bundled_sidecar = app_dir / "resources" / "codex.exe"
    upstream_sidecar_backup = app_dir / "resources" / "codex.upstream.exe"
    if bundled_sidecar.exists() and not upstream_sidecar_backup.exists():
        shutil.copy2(bundled_sidecar, upstream_sidecar_backup)

    header, payload_start = read_header(asar)
    pkg_node = get_node(header, "package.json")
    if not pkg_node:
        raise SystemExit("package.json missing from resources/app.asar")
    pkg = json.loads(extract_bytes(asar, payload_start, pkg_node).decode("utf-8"))
    raw_main = str(pkg.get("main") or ".vite/build/early-bootstrap.js")
    main_rel = raw_main[2:] if raw_main.startswith("./") else raw_main.lstrip("/")

    updates: dict[str, bytes] = {}
    hooked_entries: list[str] = []

    for entry_rel, role in [
        (main_rel, "main"),
        (".vite/build/app-server-host.js", "utility"),
    ]:
        entry_node = get_node(header, entry_rel)
        if not entry_node:
            if role == "main":
                raise SystemExit(f"Main entry `{entry_rel}` not found in resources/app.asar")
            continue
        orig_rel = entry_rel[:-3] + ".orig.js" if entry_rel.endswith(".js") else entry_rel + ".orig"
        orig_node = get_node(header, orig_rel)
        current_bytes = extract_bytes(asar, payload_start, entry_node)
        current_text = current_bytes.decode("utf-8", "replace")

        if orig_node is None:
            if CORE_LOADER_MARKER in current_text:
                raise SystemExit(f"{entry_rel} already carries {CORE_LOADER_MARKER} without {orig_rel}")
            updates[orig_rel] = current_bytes

        stub_code = make_entry_stub(Path(orig_rel).name, role).encode("utf-8")
        if current_bytes != stub_code:
            updates[entry_rel] = stub_code
        hooked_entries.append(entry_rel)

    preload_rel = ".vite/build/preload.js"
    preload_node = get_node(header, preload_rel)
    if not preload_node:
        raise SystemExit(f"Required preload `{preload_rel}` missing from resources/app.asar")
    preload_text = extract_bytes(asar, payload_start, preload_node).decode("utf-8", "replace")
    if PRELOAD_BRIDGE_MARKER in preload_text:
        idx = preload_text.index(PRELOAD_BRIDGE_MARKER)
        new_preload_text = preload_text[:idx].rstrip() + "\n" + PRELOAD_BRIDGE_JS.lstrip()
    else:
        new_preload_text = preload_text.rstrip() + "\n" + PRELOAD_BRIDGE_JS.lstrip()
    if new_preload_text != preload_text:
        updates[preload_rel] = new_preload_text.encode("utf-8")

    cache_json_rel = ".owl-cjs-cache.json"
    cache_json_node = get_node(header, cache_json_rel)
    if cache_json_node is not None:
        old_cache = extract_bytes(asar, payload_start, cache_json_node).decode("utf-8", "replace")
        if old_cache.strip() != "{}":
            updates[cache_json_rel] = b"{}\n"

    removed_blobs = delete_Where_owl_cache(header)

    if updates or removed_blobs:
        if not no_backup:
            backup = asar.with_name("app.asar.bak-before-core-mod-loader")
            if not backup.exists():
                shutil.copy2(asar, backup)
        repack_app_asar(asar, header, payload_start, updates)

    st = status(app_dir)
    if not st["ok"]:
        raise SystemExit(f"Core mod loader verification failed: {json.dumps(st, indent=2)}")

    return {
        "status": "patched" if (updates or removed_blobs) else "already_patched",
        "asar": str(asar),
        "hooked_entries": hooked_entries,
        "updated_files": sorted(updates.keys()),
        "removed_owl_cjs_cache_blobs": removed_blobs,
        "healed_escaped_resource_dirs": healed_dirs,
        "upstream_sidecar_preserved": upstream_sidecar_backup.exists(),
        "webview_asar_untouched": True,
    }


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--app-dir", required=True, help="Codex install dir (contains resources/app.asar)")
    parser.add_argument("--no-backup", action="store_true")
    parser.add_argument("--status-only", action="store_true")
    args = parser.parse_args()

    if args.status_only:
        st = status(Path(args.app_dir))
        print(json.dumps(st, indent=2))
        raise SystemExit(0 if st.get("ok") else 1)

    result = apply_core_hook(Path(args.app_dir), no_backup=args.no_backup)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
