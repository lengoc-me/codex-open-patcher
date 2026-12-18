"""Strict Open-Core Public Source Gate: ensures zero private domains, LAN IPs, user paths, or credentials."""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

CONTENT_RULES = {
    "private_ipv4": re.compile(
        rb"(?<![\w.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
        rb"192\.168\.\d{1,3}\.\d{1,3}|"
        rb"172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?![\w.])"
    ),
    "internal_domain": re.compile(rb"(?i)\blengoc\.me\b"),
    "private_repo_owner": re.compile(rb"(?i)\bngojclee\b"),
    "literal_user_profile": re.compile(
        rb"(?i)\b[A-Z]:[\\/]+Users[\\/]+(?!Public\b|Default\b)[A-Z0-9_.-]+"
    ),
    "unc_network_path": re.compile(rb"\\\\\\\\[A-Za-z0-9._-]+\\\\[A-Za-z0-9$._-]+"),
    "machine_hostname": re.compile(rb"(?<![\w-])DESKTOP-[A-Z0-9]{7}(?![\w-])"),
    "credential_shape": re.compile(
        rb"(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|"
        rb"sk-(?:proj-)?[A-Za-z0-9_-]{32,}|"
        rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)"
    ),
}

def findings(rel_path: str, data: bytes) -> list[str]:
    norm = rel_path.replace("\\", "/")
    if norm == "patches/verify_public_source.py":
        return []
    name = PurePosixPath(norm).name.lower()
    out = []
    if name.startswith("handoff") or "handoff" in name:
        out.append("private_handoff")
    if (
        (name.startswith(".env") and not name.endswith(".example"))
        or name in {"auth.json", "config.toml"}
        or name.endswith((".sqlite", ".dmp", ".log", ".jsonl", ".exe", ".asar", ".zip"))
    ):
        out.append("disallowed_artifact")
    out.extend(label for label, pat in CONTENT_RULES.items() if pat.search(data))
    return out

def main() -> int:
    root = Path(__file__).resolve().parents[1]
    paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).split(b"\0")
    checked = 0
    failed = 0
    for encoded in paths:
        if not encoded:
            continue
        rel = encoded.decode("utf-8")
        fp = root / rel
        if not fp.is_file():
            continue
        checked += 1
        hits = findings(rel, fp.read_bytes())
        if hits:
            failed += 1
            print(f"FAIL: {rel}: {', '.join(hits)}")
    print(f"Open-Core public hygiene: {checked} tracked files, {failed} flagged files.")
    return int(failed != 0)

if __name__ == "__main__":
    sys.exit(main())