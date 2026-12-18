<div align="center">
  <img src="./assets/cover-banner.png" alt="Codex Open Patcher" width="100%" />

  <h1>Codex Open Patcher</h1>

  <p>
    <img src="https://img.shields.io/badge/release-v1.0.0-38bdf8?style=flat-square" alt="Release v1.0.0" />
    <img src="https://img.shields.io/badge/license-MIT-2563eb?style=flat-square" alt="MIT License" />
    <img src="https://img.shields.io/badge/python-%3E%3D%203.11-0f172a?style=flat-square" alt="Python >= 3.11" />
    <img src="https://img.shields.io/badge/binaries-Zero%20Proprietary%20Binaries-059669?style=flat-square" alt="Zero Binaries" />
  </p>

  <p>
    Open-Core Layer 0/1 ModLoader, ASAR &amp; PE SHA-256 integrity recalculator, and Windows UX &amp; external LLM provider patch scripts for your locally installed <strong>Codex Desktop</strong> app.
  </p>
</div>

---

## What You Get

- **Non-Destructive Layer 0/1 ModLoader** — Injects a minimal bootstrap hook into `app.asar` while keeping `webview.asar` 100% untouched, allowing user-space mods in `~/.codex/mods` to survive app upgrades cleanly.
- **Full ASAR & Executable Integrity Recalculation** — Recomputes per-file/block SHA-256 manifests inside `app.asar` and updates the embedded integrity digest in the desktop executable so Electron integrity validation passes cleanly.
- **External OpenAI & Anthropic Provider Gateway** — Connect any OpenAI-compatible or Anthropic-compatible provider (OpenRouter, Gemini, DeepSeek, Groq, LiteLLM, Ollama, or local proxies) with visual model catalog management.
- **Windows Desktop Quality-of-Life Fixes** — Expands sidebar thread history pagination up to 1,000+ conversations, preserves literal Markdown on paste, prevents oversized WebSocket disconnects, and decodes `%40` scoped plugin folders on Windows.
- **100% Pure Source Scripts** — Ships zero proprietary upstream executables or `.asar` bundles; you patch your own locally unpacked official Microsoft Store package directly on your machine.

---

## Screenshots

<div align="center">
  <img src="./assets/screenshot-modloader-runtime.png" alt="Codex Desktop running with Layer 0/1 ModLoader and runtime telemetry UI" width="88%" />
  <p><em>Real capture of Codex Desktop on Windows running user-space Layer 1 UI extensions loaded by Codex Open Patcher.</em></p>
</div>

---

## Quick Start

**Prerequisites:** Windows 10/11 (x64), Python `>= 3.11`, PowerShell, and a local unpacked copy of your official Codex Desktop package (`ChatGPT.exe` / `Codex.exe` + `resources\app.asar`).

1. **Clone Codex Open Patcher:**
   ```powershell
   git clone https://github.com/lengoc-me/codex-open-patcher.git
   cd codex-open-patcher
   ```

2. **Apply the Layer 0/1 ModLoader and integrity patches to your local extracted app folder:**
   ```powershell
   pwsh ./apply-all-patches.ps1 -AppDir "C:\Path\To\Your\Extracted\CodexApp"
   ```

3. **Launch your patched build and customize mods:**
   - Drop optional main-process (`main/*.cjs`) or webview (`renderer/*.js`) mods into `~/.codex/mods/` without re-patching `app.asar`.

---

## Everyday Usage

| Workflow | Command |
| :--- | :--- |
| Patch an extracted Codex Desktop directory (ModLoader mode) | `pwsh ./apply-all-patches.ps1 -AppDir "C:\CodexPortable"` |
| Overlay a custom downstream `mods/` directory during patching | `pwsh ./apply-all-patches.ps1 -AppDir "C:\CodexPortable" -ModsSourceDir "D:\my-mods"` |
| Verify ASAR & executable markers on an existing patched folder | `python patches/verify_codex_mods.py "C:\CodexPortable"` |
| Run unit tests & public-source hygiene check | `python patches/verify_public_source.py` |

---

## Security & Privacy

- **Zero Redistributed Upstream Binaries** — Contains only original MIT-licensed Python, PowerShell, and JavaScript patcher code.
- **Local Loopback Only** — The optional external-provider gateway runs strictly on local loopback inside your own Electron main process with zero external telemetry.
- **Automated Public-Source Hygiene Gate** — Every commit is audited by `patches/verify_public_source.py` in GitHub Actions to guarantee zero credentials, private domains, LAN IPs, or personal user paths.

---

<details>
<summary><strong>Advanced &amp; Developer Reference</strong></summary>

### Architecture

<img src="./assets/architecture-diagram.png" alt="Codex Open Patcher Layer 0/1 Architecture" width="100%" />

- **Mod Resolution Order:**
  1. `LNC_CODEX_MODS_DIR` environment variable (if set)
  2. `~/.codex/mods` (persistent user-space overrides)
  3. `<AppDir>/tools/mods` (bundled mods copied during `apply-all-patches.ps1`)
- **Optional Environment Variables:**
  - `CODEX_APP_SERVER_WS_URL` — Connect Desktop UI to a shared `codex app-server --listen ws://127.0.0.1:<port>` sidecar.
  - `LNC_CODEX_MODS_DIR` — Override user-space mod root directory.

### Running the Test Suite

```powershell
python patches/verify_public_source.py
python -m unittest discover -s patches -p "test_asar_integrity.py"
python -m unittest discover -s patches -p "test_core_mod_loader.py"
python -m unittest discover -s patches -p "test_composer_input_safety.py"
```

</details>

---

## License

Copyright © 2026 lengoc-me. Released under the [MIT License](./LICENSE).
