#!/usr/bin/env python3
"""Verify Layer 0 Core Mod Loader + External Plugin Mods (`tools/mods` or `runtime/mods`).

Checks:
1. `resources/app.asar` carries the Layer 0 Core Mod Loader stub (`/*LNC_CODEX_CORE_MOD_LOADER_V1*/`),
   preserved `*.orig.js` entrypoints, `__lncModBridge` / `__lncCodexBridge` in `preload.js`,
   and cleared `.owl-cjs-cache.json` (`{}`).
2. `resources/app.asar` and `resources/webview.asar` pass whole-file & 4 MB block SHA256
   integrity (`asar_integrity.require_integrity`), and `ChatGPT.exe` / `Codex.exe` embedded
   manifest matches both ASAR header hashes (`Patch B2`).
3. All JS/CJS plugin files in `mods/` (`tools/mods/` or `runtime/mods/`) exist per `mods.json`
   and pass `node --check`.
4. Simulates applying the CJS & Webview transforms in Node.js against the bundle's real
   chunks (`early-bootstrap`, `app-server-host`, `448563`/primary renderer chunks) and
   verifies:
   - Core LLM Harness hooks (`INIT_HOOK`, `TRANSFORM_MODELS`, `SHARED_HOOK`, `PRIMARY_HOOK`)
     and `Patch M` (`maxPayload`) match cleanly;
   - Every transformed chunk passes `node --check` with 0 syntax errors!
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from asar_bundles import list_app_asars
from asar_integrity import require_integrity
from patch_codex_core_mod_loader import status as core_loader_status


def _compute_header_sha256(asar: Path) -> str:
    with asar.open("rb") as fh:
        head = fh.read(16)
        _u0, _header_size, _payload_size, json_len = struct.unpack_from("<4I", head, 0)
        h = hashlib.sha256()
        remaining = json_len
        while remaining:
            chunk = fh.read(min(1 << 20, remaining))
            if not chunk:
                break
            h.update(chunk)
            remaining -= len(chunk)
    return h.hexdigest()


def verify_exe_integrity_manifest(app_dir: Path) -> list[str]:
    errors = []
    for exe in sorted(app_dir.glob("*.exe")):
        data = exe.read_bytes()
        idx = data.find(b'[{"file":"resources\\\\app.asar"')
        if idx < 0:
            idx = data.find(b'[{"file":"resources\\app.asar"')
        if idx < 0:
            continue
        raw = b"[" + data[idx:].split(b"]", 1)[0].split(b"[", 1)[1] + b"]"
        manifest = json.loads(raw.decode("utf-8"))
        for entry in manifest:
            rel_file = str(entry.get("file", ""))
            if not rel_file.endswith(".asar"):
                continue
            norm = rel_file.replace("\\\\", "/").replace("\\", "/").lstrip("/")
            asar_path = (app_dir / norm).resolve()
            if not asar_path.exists():
                errors.append(f"{exe.name}: missing {norm}")
                continue
            actual = _compute_header_sha256(asar_path)
            if entry.get("value") != actual:
                errors.append(
                    f"{exe.name}: hash mismatch for {asar_path.name} "
                    f"(exe={str(entry.get('value'))[:16]} vs actual={actual[:16]})"
                )
    return errors


def resolve_mods_dir(app_dir: Path, explicit_mods_dir: str = "") -> Path:
    if explicit_mods_dir:
        return Path(explicit_mods_dir).resolve()
    tools_mods = app_dir / "tools" / "mods"
    if (tools_mods / "mods.json").exists():
        return tools_mods
    repo_mods = Path(__file__).resolve().parents[1] / "runtime" / "mods"
    if (repo_mods / "mods.json").exists():
        return repo_mods
    raise SystemExit(f"Could not locate mods.json in {tools_mods} or {repo_mods}")


def verify_mod_files_syntax(mods_dir: Path, node_bin: str) -> dict:
    manifest_path = mods_dir / "mods.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    declared_files = ["mod-loader.cjs"]
    for group in ("mainMods", "rendererMods", "transforms"):
        for item in manifest.get(group, []):
            if item.get("enabled", True) is False:
                continue
            declared_files.append(item["file"])

    checked = []
    for rel in declared_files:
        full = mods_dir / rel
        if not full.exists():
            raise SystemExit(f"Missing declared mod file: {full}")
        res = subprocess.run([node_bin, "--check", str(full)], capture_output=True, text=True)
        if res.returncode != 0:
            raise SystemExit(f"Syntax error in {rel}:\n{res.stderr or res.stdout}")
        checked.append(rel)
    return {"manifest": manifest, "checked_files": checked}


def simulate_transforms_with_node(app_dir: Path, mods_dir: Path, node_bin: str) -> dict:
    script = r"""
const fs = require("fs");
const path = require("path");
const os = require("os");
const childProcess = require("child_process");

const [appDir, modsDir] = process.argv.slice(2);
const mainTr = require(path.join(modsDir, "transforms/main-10-ws-and-flavor.cjs"));
const renHarnessTr = require(path.join(modsDir, "transforms/renderer-10-llm-harness-hooks.cjs"));
const renUxTr = require(path.join(modsDir, "transforms/renderer-20-ux-and-gates.cjs"));

function readAsar(asarPath) {
  const fd = fs.openSync(asarPath, "r");
  const prefix = Buffer.alloc(16);
  fs.readSync(fd, prefix, 0, 16, 0);
  const headerSize = prefix.readUInt32LE(4);
  const jsonSize = prefix.readUInt32LE(12);
  const jsonBuf = Buffer.alloc(jsonSize);
  fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
  const tree = JSON.parse(jsonBuf.toString("utf8"));
  const baseOffset = 8 + headerSize;
  return { fd, tree, baseOffset };
}

function* walk(node, prefix = "") {
  if (node && node.files) {
    for (const [k, v] of Object.entries(node.files)) {
      yield* walk(v, prefix ? `${prefix}/${k}` : k);
    }
  } else if (node && node.offset !== undefined) {
    yield [prefix, node];
  }
}

function extractText(asarObj, meta) {
  const sz = Number(meta.size);
  const buf = Buffer.alloc(sz);
  fs.readSync(asarObj.fd, buf, 0, sz, asarObj.baseOffset + Number(meta.offset));
  return buf.toString("utf8");
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-mod-verify-"));
let checkIdx = 0;
function assertValidJs(code, label, isModule) {
  const ext = isModule ? ".mjs" : ".cjs";
  const fp = path.join(tmpDir, `chunk-${checkIdx++}${ext}`);
  fs.writeFileSync(fp, code, "utf8");
  const r = childProcess.spawnSync(process.execPath, ["--check", fp], { encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`Syntax check failed after transform on ${label}:\n${r.stderr || r.stdout}`);
  }
}

const markers = {
  patchM: 0,
  initHook: 0,
  transformModels: 0,
  sharedHook: 0,
  primaryHook: 0,
  uxHits: {}
};

const appAsar = readAsar(path.join(appDir, "resources/app.asar"));
try {
  for (const [p, meta] of walk(appAsar.tree)) {
    if (!p.endsWith(".js")) continue;
    const orig = extractText(appAsar, meta);
    const next = mainTr.apply(orig, p);
    if (next !== orig) {
      assertValidJs(next, `app.asar:${p}`, false);
      if (next.includes("/*M*/maxPayload:1024*1024*1024")) markers.patchM++;
    }
  }
} finally {
  fs.closeSync(appAsar.fd);
}

const wvPath = path.join(appDir, "resources/webview.asar");
if (fs.existsSync(wvPath)) {
  const wvAsar = readAsar(wvPath);
  try {
    for (const [p, meta] of walk(wvAsar.tree)) {
      if (!p.startsWith("webview/assets/") || !p.endsWith(".js")) continue;
      const orig = extractText(wvAsar, meta);
      let cur = renHarnessTr.apply(orig, p);
      cur = renUxTr.apply(cur, p);
      if (cur !== orig) {
        assertValidJs(cur, `webview.asar:${p}`, true);
        if (cur.includes("/*LNC_CODEX_INIT_HOOK_V1*/")) markers.initHook++;
        if (cur.includes("__LNC_CODEX_TRANSFORM_MODELS__")) markers.transformModels++;
        if (cur.includes("/*LNC_CODEX_SHARED_HOOK_V1*/")) markers.sharedHook++;
        if (cur.includes("/*LNC_CODEX_PRIMARY_HOOK_V1*/")) markers.primaryHook++;
        for (const [k, tok] of [
          ["D_reconnect", "__pdIds"],
          ["H_directive", "__PATCH_H_DIRECTIVE_WINDOWS_PATH__"],
          ["P_sol_max", "/*P:sol-max*/"],
          ["Q_gpt_label", "/*Q:gpt-label*/"],
          ["R_fast_tier", "/*R:custom-provider-fast*/"],
          ["Y_zod_union", "/*Y:automation-mode-union*/"]
        ]) {
          if (cur.includes(tok) && !orig.includes(tok)) {
            markers.uxHits[k] = (markers.uxHits[k] || 0) + 1;
          }
        }
      }
    }
  } finally {
    fs.closeSync(wvAsar.fd);
  }
}

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(JSON.stringify({ ok: true, markers }));
"""
    with tempfile.NamedTemporaryFile("w", suffix=".cjs", delete=False, encoding="utf-8") as tf:
        tf.write(script)
        script_path = Path(tf.name)
    try:
        res = subprocess.run(
            [node_bin, str(script_path), str(app_dir), str(mods_dir)],
            capture_output=True,
            text=True,
            timeout=180,
        )
        if res.returncode != 0:
            raise SystemExit(f"Transform simulation failed:\n{res.stderr or res.stdout}")
        return json.loads(res.stdout.strip().splitlines()[-1])
    finally:
        script_path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app_dir")
    parser.add_argument("--upstream-tag", default="")
    parser.add_argument("--mods-dir", default="")
    args = parser.parse_args()

    app_dir = Path(args.app_dir).resolve()
    node_bin = shutil.which("node")
    if not node_bin:
        raise SystemExit("node executable not found for mod verification")

    # 1. ASAR file/block SHA256 integrity on both app.asar and untouched webview.asar
    for asar_path in list_app_asars(app_dir):
        require_integrity(asar_path)

    # 2. Layer 0 Core Mod Loader status
    core_st = core_loader_status(app_dir)
    if not core_st.get("ok"):
        raise SystemExit(f"Layer 0 Core Mod Loader check failed:\n{json.dumps(core_st, indent=2)}")

    # 3. Patch B2 EXE embedded header SHA256 check
    exe_errors = verify_exe_integrity_manifest(app_dir)
    if exe_errors:
        raise SystemExit("Patch B2 EXE integrity mismatch:\n  - " + "\n  - ".join(exe_errors))

    # 4. External mods syntax check
    mods_dir = resolve_mods_dir(app_dir, args.mods_dir)
    mod_check = verify_mod_files_syntax(mods_dir, node_bin)

    # 5. Live Node transform simulation & post-transform syntax check across real bundle chunks
    sim = simulate_transforms_with_node(app_dir, mods_dir, node_bin)
    m = sim["markers"]

    required_core_hooks = [
        ("Patch M (WS maxPayload 1 GiB)", m["patchM"] >= 1),
        ("LLM Harness Init Hook (QueryClient/Scope)", m["initHook"] >= 1),
        ("LLM Harness Xvtr Model Transform", m["transformModels"] >= 1),
        ("LLM Harness AppServerManager.sendRequest Hook", m["sharedHook"] >= 1),
        ("LLM Harness Composer ModelPicker Hook", m["primaryHook"] >= 1),
    ]
    failed_hooks = [label for label, ok in required_core_hooks if not ok]
    if failed_hooks:
        raise SystemExit(
            "Core LLM Harness transform hooks missed target(s): "
            + ", ".join(failed_hooks)
            + f"\nFull simulation output: {json.dumps(sim, indent=2)}"
        )

    print(
        json.dumps(
            {
                "status": "verified",
                "upstream_tag": args.upstream_tag or "(unspecified)",
                "core_loader": core_st,
                "mods_dir": str(mods_dir),
                "checked_mod_files": len(mod_check["checked_files"]),
                "transform_simulation": m,
            },
            indent=2,
        )
    )
    print("\nAll Layer 0 Core Hooks, EXE SHA256 manifests, and External Plugin Mods verified.")


if __name__ == "__main__":
    main()
