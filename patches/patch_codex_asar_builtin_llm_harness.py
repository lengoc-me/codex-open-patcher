#!/usr/bin/env python3
"""Patch V: Built-in Multi-Provider LLM & Unified Model Catalog UI for Codex Desktop.

Injects native Codex-styled Settings tabs (`LLM Providers` and `Model Catalog`)
into `resources/app.asar` with:
- Custom Floating Popover Menus (zero native OS <select> elements)
- Unified Horizontal Master List interleaving Built-in Codex models and Custom
  provider models (`Main List` -> `More models` -> `Hidden`) with drag-and-drop,
  quick ordering (`Custom first`, `Built-in first`, `Keep 1 built-in`), and
  inline expandable `Configure ▾` drawer
- Live Gateway Status Bar tracking recent CPA/Provider requests & latency
- Clean Composer Model Picker (`Display Name` + `1..9` shortcuts, no cluttering
  description subtitles, plus `More models >` flyout submenu)
- 0ms Live Hot-Reload synchronization to `~/.codex/model_catalog.json`,
  `~/.codex/models_cache.json`, and the in-memory React Query store.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import struct
from pathlib import Path


PATCH_MARKER = "/*LNC_CODEX_BUILTIN_LLM_HARNESS_V1*/"
PRELOAD_MARKER = "/*LNC_CODEX_PRELOAD_BRIDGE_V1*/"
INIT_HOOK_MARKER = "/*LNC_CODEX_INIT_HOOK_V1*/"
INIT_UI_MARKER = "/*LNC_CODEX_RENDERER_UI_V1*/"
SHARED_HOOK_MARKER = "/*LNC_CODEX_SHARED_HOOK_V1*/"
PRIMARY_HOOK_MARKER = "/*LNC_CODEX_PRIMARY_HOOK_V1*/"
ASAR_BLOCK_SIZE = 4 * 1024 * 1024


def read_header(asar_path: Path):
    with asar_path.open("rb") as f:
        prefix = f.read(16)
        if len(prefix) != 16:
            raise RuntimeError(f"Truncated ASAR header in {asar_path}")
        first, header_size, _pickle_size, json_size = struct.unpack("<IIII", prefix)
        if first != 4 or json_size <= 0:
            raise RuntimeError(f"Invalid ASAR header prefix in {asar_path}")
        raw = f.read(json_size)
        header = json.loads(raw.decode("utf-8"))
    payload_start = 8 + header_size
    return header, payload_start


def walk(node: dict, parts: tuple[str, ...] = ()):
    for name, meta in node.get("files", {}).items():
        cur = parts + (name,)
        if "files" in meta:
            yield from walk(meta, cur)
        else:
            yield "/".join(cur), meta


def extract(asar_path: Path, payload_start: int, meta: dict) -> bytes:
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


def repack(asar_path: Path, header: dict, payload_start: int, patched_by_path: dict[str, bytes]):
    entries = []
    for path, meta in walk(header):
        if "offset" not in meta:
            continue
        entries.append((path, meta, int(meta["offset"])))
    entries.sort(key=lambda item: item[2])

    for path, meta, _old_offset in entries:
        if path in patched_by_path:
            new_bytes = patched_by_path[path]
            meta["size"] = len(new_bytes)
            if "integrity" in meta or isinstance(meta.get("integrity"), dict):
                meta["integrity"] = compute_integrity(new_bytes, meta.get("integrity"))

    for _ in range(8):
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
                if path in patched_by_path:
                    dst.write(patched_by_path[path])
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


MAIN_HARNESS_JS = r"""
/*LNC_CODEX_BUILTIN_LLM_HARNESS_V1*/
;(function() {
  if (global.__LNC_CODEX_MAIN_HARNESS_ACTIVE__) return;
  global.__LNC_CODEX_MAIN_HARNESS_ACTIVE__ = true;

  const electron = require("electron");
  const fs = require("fs");
  const path = require("path");
  const os = require("os");
  const http = require("http");
  const https = require("https");
  const crypto = require("crypto");
  const childProcess = require("child_process");

  const PORT = Number(process.env.LNC_CODEX_GATEWAY_PORT || 18321);
  const CODEX_DIR = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const SESSIONS_DIR = path.join(CODEX_DIR, "sessions");
  const HARNESS_CONFIG_PATH = path.join(CODEX_DIR, "llm-harness.json");
  const MODEL_CATALOG_PATH = path.join(CODEX_DIR, "model_catalog.json");
  const MODELS_JSON_PATH = path.join(CODEX_DIR, "models.json");
  const MODELS_CACHE_PATH = path.join(CODEX_DIR, "models_cache.json");
  const BUILTIN_BASELINE_PATH = path.join(CODEX_DIR, "model_catalog.builtin-baseline.json");
  const CONFIG_TOML_PATH = path.join(CODEX_DIR, "config.toml");
  const AUTH_JSON_PATH = path.join(CODEX_DIR, "auth.json");

  function hasActiveSubscriptionLogin() {
    try {
      const auth = readJsonSafe(AUTH_JSON_PATH);
      if (!auth || typeof auth !== "object") return false;
      const hasToken = Boolean(
        (auth.tokens && (auth.tokens.access_token || auth.tokens.id_token)) ||
        auth.access_token ||
        auth.id_token ||
        auth.auth_mode === "chatgpt"
      );
      if (!hasToken) return false;
      if (fs.existsSync(CONFIG_TOML_PATH)) {
        const toml = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
        const m = toml.match(/^\s*model_provider\s*=\s*["']([^"']+)["']/m);
        if (m && m[1] && m[1] !== "openai") {
          return false;
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  const CANONICAL_BUILTIN_SLUGS = new Set([
    "gpt-6-astra",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-sol",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-6-luna",
    "gpt-5.6-luna",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.3-codex",
    "gpt-5.3-codex-spark",
    "gpt-5.2-codex",
    "gpt-5.2",
    "gpt-5.1-codex-max",
    "gpt-5.1-codex",
    "gpt-5.1-codex-mini",
    "gpt-5-codex",
    "gpt-5-codex-mini",
    "codex-auto-review"
  ]);

  const BUILTIN_LABELS = {
    "gpt-6-astra": { label: "GPT 6 Astra", description: "Flagship next-gen frontier reasoning model" },
    "gpt-6.1-sol": { label: "GPT 6.1 Sol", description: "Latest frontier agentic coding model" },
    "gpt-6.1-terra": { label: "GPT 6.1 Terra", description: "Balanced high-throughput coding model" },
    "gpt-6-sol": { label: "GPT 6 Sol", description: "Frontier agentic coding model" },
    "gpt-5.6-sol": { label: "GPT 5.6 Sol", description: "Frontier model for complex engineering tasks" },
    "gpt-5.6-terra": { label: "GPT 5.6 Terra", description: "Fast frontier coding model" },
    "gpt-6-luna": { label: "GPT 6 Luna", description: "Fast lightweight coding model" },
    "gpt-5.6-luna": { label: "GPT 5.6 Luna", description: "Subagent and fast coding specialist" },
    "gpt-5.5": { label: "GPT 5.5", description: "High-reliability general and coding model" },
    "gpt-5.4": { label: "GPT 5.4", description: "Stable baseline frontier model" },
    "gpt-5.3-codex": { label: "GPT-5.3-Codex", description: "Codex-optimized engineering model" },
    "gpt-5.3-codex-spark": { label: "GPT-5.3-Codex-Spark", description: "Ultra-fast Codex model" },
    "gpt-5.2-codex": { label: "GPT-5.2-Codex", description: "Codex engineering model" },
    "gpt-5.2": { label: "GPT-5.2", description: "General frontier model" },
    "gpt-5.1-codex-max": { label: "GPT-5.1-Codex-Max", description: "Deep reasoning Codex model" },
    "gpt-5.1-codex": { label: "GPT-5.1-Codex", description: "Standard Codex model" },
    "gpt-5.1-codex-mini": { label: "GPT-5.1-Codex-Mini", description: "Compact Codex model" },
    "codex-auto-review": { label: "Codex Auto Review", description: "Automated code review model" }
  };

  const KNOWN_DISPLAY_NAMES = {
    "gpt-6.1-terra": "GPT 6.1 Terra",
    "gpt-6-mini": "GPT 6 Mini",
    "gpt-6-1": "GPT 6.1",
    "gpt-5.4": "GPT 5.4",
    "gpt-5.4-mini": "GPT 5.4 Mini",
    "gpt-5.5": "GPT 5.5",
    "chatgpt/gpt-5.6-sol-high": "GPT 5.6 Sol High",
    "chatgpt/gpt-5.5-high": "GPT 5.5 High",
    "claude-fable-5-1": "Claude Fable 5.1",
    "claude-opus-5-5": "Claude Opus 5.5",
    "claude-opus-5": "Claude Opus 5",
    "claude-opus-4-7": "Claude Opus 4.7",
    "claude-opus-4-6": "Claude Opus 4.6",
    "claude-sonnet-4-6": "Claude Sonnet 4.6",
    "claude-haiku-4-5": "Claude Haiku 4.5",
    "devin/swe-2": "Devin SWE-2",
    "devin/swe-2-flash": "Devin SWE-2 Flash",
    "deepseek-reasoner": "DeepSeek Reasoner",
    "deepseek-flash": "DeepSeek Flash"
  };

  function formatFriendlyModelName(rawId) {
    const id = String(rawId || "").trim();
    if (!id) return "";
    if (KNOWN_DISPLAY_NAMES[id]) return KNOWN_DISPLAY_NAMES[id];
    if (BUILTIN_LABELS[id] && BUILTIN_LABELS[id].label) return BUILTIN_LABELS[id].label;

    let clean = id;
    if (clean.startsWith("chatgpt/")) clean = clean.slice("chatgpt/".length);
    if (clean.startsWith("openai/")) clean = clean.slice("openai/".length);
    if (clean.startsWith("anthropic/")) clean = clean.slice("anthropic/".length);

    // Collapse version patterns like claude-opus-5-5 -> claude-opus-5.5
    clean = clean.replace(/^(claude-[a-z]+)-(\d+)-(\d+)$/i, "$1-$2.$3");
    clean = clean.replace(/^(gpt)-(\d+)-(\d+)(?=-|$)/i, "$1-$2.$3");
    clean = clean.replace(/\bswe-(\d+)\b/gi, "SWE@$1");

    const parts = clean.split(/[\/\-_]+/).filter(Boolean);
    const upperMap = {
      gpt: "GPT",
      claude: "Claude",
      deepseek: "DeepSeek",
      devin: "Devin",
      gemini: "Gemini",
      qwen: "Qwen",
      qwen3: "Qwen 3",
      kimi: "Kimi",
      grok: "Grok",
      o1: "o1",
      o3: "o3",
      o4: "o4",
      vl: "VL",
      ai: "AI",
      api: "API",
      r1: "R1",
      v3: "V3",
      v4: "V4"
    };
    return parts
      .map(tok => {
        if (tok.includes("@")) return tok.replace("@", "-");
        const low = tok.toLowerCase();
        if (upperMap[low]) return upperMap[low];
        if (/^\d+(\.\d+)?$/.test(tok)) return tok;
        return tok.charAt(0).toUpperCase() + tok.slice(1);
      })
      .join(" ");
  }

  const EFFORT_DESCRIPTIONS = {
    none: "No reasoning steps for fastest responses",
    low: "Fast responses with light reasoning",
    medium: "Balanced speed and reasoning depth for everyday tasks",
    high: "Greater reasoning depth for complex problems",
    xhigh: "Extra high reasoning depth for complex problems",
    max: "Maximum reasoning depth for the hardest problems"
  };

  const VALID_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

  function seedDefaultApiKey() {
    if (process.env.CLIPROXY_API_KEY && process.env.CLIPROXY_API_KEY.trim()) {
      return process.env.CLIPROXY_API_KEY.trim();
    }
    try {
      const claudeCfgPath = path.join(os.homedir(), ".claude", "cpa-harness.json");
      if (fs.existsSync(claudeCfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(claudeCfgPath, "utf8"));
        if (Array.isArray(parsed.providers)) {
          const p = parsed.providers.find(x => x && x.apiKey && String(x.apiKey).trim());
          if (p) return String(p.apiKey).trim();
        }
        if (parsed.apiKey && String(parsed.apiKey).trim()) return String(parsed.apiKey).trim();
      }
    } catch (_) {}
    try {
      const routerCfg = process.env.CODEX_ROUTER_CONFIG_PATH || "";
      if (routerCfg && fs.existsSync(routerCfg)) {
        const parsed = JSON.parse(fs.readFileSync(routerCfg, "utf8"));
        const k = parsed && parsed.providers && parsed.providers.cliproxy && parsed.providers.cliproxy.apiKey;
        if (k) return String(k).trim();
      }
    } catch (_) {}
    return "";
  }

  function inferModelCapabilities(modelId, rawModelObj) {
    const id = String(modelId || "").toLowerCase();
    const rawEfforts =
      (rawModelObj && (rawModelObj.effort_levels || rawModelObj.reasoning_efforts || rawModelObj.supported_effort_levels)) ||
      (rawModelObj && rawModelObj.capabilities && (rawModelObj.capabilities.effort_levels || rawModelObj.capabilities.reasoning_efforts));
    if (Array.isArray(rawEfforts)) {
      const filtered = rawEfforts.map(x => String(x).toLowerCase()).filter(x => VALID_EFFORTS.includes(x));
      if (filtered.includes("xhigh") && !filtered.includes("max")) filtered.push("max");
      return {
        reasoningType: filtered.length > 0 ? "Adaptive" : "none",
        effortLevels: filtered
      };
    }
    if (
      id.includes("instant") ||
      id.includes("haiku-4-5") ||
      id.includes("haiku-3") ||
      id.includes("flash-lite") ||
      id.includes("omni-flash") ||
      id.includes("pulse-alpha") ||
      id.includes("embed") ||
      id.includes("whisper") ||
      id.includes("tts") ||
      id.includes("flash")
    ) {
      return { reasoningType: "none", effortLevels: [] };
    }
    return {
      reasoningType: "Adaptive",
      effortLevels: ["low", "medium", "high", "xhigh", "max"]
    };
  }

  function inferContextAndCompactSpec(rawModelObj) {
    const m = typeof rawModelObj === "string" ? { id: rawModelObj } : (rawModelObj || {});
    const id = String(m.id || m.slug || m.model || "").toLowerCase();
    const explicitCtx = Number(
      m.inputTokenLimit ||
      m.contextWindow ||
      m.context_window ||
      m.context_length ||
      m.max_context_length ||
      m.max_input_tokens ||
      (m.runtime && m.runtime.max_input_tokens) ||
      0
    );
    const explicitCompact = Number(
      m.autoCompactLimit ||
      m.auto_compact_token_limit ||
      (m.runtime && m.runtime.auto_compact_token_limit) ||
      0
    );

    let ctx = explicitCtx > 0 ? explicitCtx : 272000;
    if (explicitCtx <= 0) {
      if ((id.includes("deepseek") && id.includes("flash")) && (id.includes("free") || id.startsWith("opencode/"))) {
        ctx = 200000;
      } else if (id.includes("glm-5.3-flash") && (id.includes("free") || id.startsWith("opencode/"))) {
        ctx = 200000;
      } else if (
        id.includes("gpt-6.1-terra") ||
        id.includes("gpt-6-1-terra") ||
        id.includes("gpt-6.1-sol") ||
        id.includes("gpt-5.5") ||
        id.includes("gpt-5.4") ||
        id.includes("chatgpt/")
      ) {
        ctx = 272000;
      } else if (
        id.includes("deepseek-v4") ||
        id.includes("deepseek-flash") ||
        id.includes("qwen3.8") ||
        id.includes("qwen3.7") ||
        id.includes("glm-5.3") ||
        id.includes("glm5.3") ||
        id.includes("glm-5.2-1m") ||
        id.includes("kimi-k3") ||
        id.includes("kimi-k2.8") ||
        id.includes("muse-spark") ||
        id.includes("muse-wonder") ||
        id.includes("gemini-")
      ) {
        ctx = 1048576;
      } else if (id.includes("claude-haiku-5-5") || id.includes("claude-haiku-5.5")) {
        ctx = 200000;
      } else if (
        id.includes("claude-opus-5") ||
        id.includes("claude-sonnet-5") ||
        id.includes("claude-fable-5") ||
        id.includes("claude-opus-4.8") ||
        id.includes("claude-opus-4-8") ||
        id.includes("claude-opus-4.7") ||
        id.includes("claude-opus-4-7") ||
        id.includes("gpt-6-astra") ||
        id.includes("gpt-6-sol") ||
        id.includes("gpt-6-luna") ||
        id.includes("gpt-5.6-sol") ||
        id.includes("gpt-5.6-terra") ||
        id.includes("nemotron-3")
      ) {
        ctx = 1000000;
      } else if (id.includes("grok-4") || id.includes("longcat-2.0") || id.includes("dots-3-note")) {
        ctx = 500000;
      } else if (
        id.includes("kimi-k2") ||
        id.includes("mimo-v2") ||
        id.includes("minimax-m") ||
        id.includes("swe-2") ||
        id.includes("swe-1.7") ||
        id.includes("qwen3.6") ||
        id.includes("hy3") ||
        id.includes("hy4") ||
        id.includes("step-") ||
        id.includes("solar-pro4") ||
        id.includes("laguna-") ||
        id.includes("flint-40b")
      ) {
        ctx = 262144;
      } else if (
        id.includes("claude-") ||
        id.includes("glm-5") ||
        id.includes("swe-") ||
        id.includes("big-pickle") ||
        id.includes("omen-alpha")
      ) {
        ctx = 200000;
      } else if (id.includes("deepseek-chat-v3") || id.includes("gpt-oss-") || id.includes("ling-3.0") || id.includes("agnes-")) {
        ctx = 131072;
      } else if (id.includes("deepseek") || id.includes("glm") || id.includes("qwen") || id.includes("kimi")) {
        ctx = 128000;
      } else {
        ctx = 272000;
      }
    }
    const compact = explicitCompact > 0
      ? explicitCompact
      : Math.round(ctx * 0.9);
    return { contextWindow: ctx, autoCompactLimit: compact };
  }

  function formatTokenShort(n) {
    const num = Number(n) || 0;
    if (num >= 1000000) {
      if (num === 1048576) return "1M";
      const m = num / 1000000;
      return (Number.isInteger(m) ? m : m.toFixed(2).replace(/\.?0+$/, "")) + "M";
    }
    if (num >= 1000) {
      return Math.round(num / 1000) + "k";
    }
    return String(num);
  }

  function readJsonSafe(filePath) {
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
      }
    } catch (_) {}
    return null;
  }

  function writeJsonAtomic(filePath, data) {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = filePath + ".tmp-" + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
      fs.renameSync(tmp, filePath);
    } catch (e) {
      try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
      } catch (_) {}
    }
  }

  function ensureBuiltinBaseline() {
    let baseline = readJsonSafe(BUILTIN_BASELINE_PATH);
    const bySlug = new Map();
    if (baseline && Array.isArray(baseline.models)) {
      for (const m of baseline.models) {
        if (m && m.slug) bySlug.set(m.slug, m);
      }
    }
    const sources = [MODEL_CATALOG_PATH, MODELS_CACHE_PATH];
    try {
      const files = fs.readdirSync(CODEX_DIR);
      for (const f of files) {
        if (f.startsWith("model_catalog.json.bak")) {
          sources.push(path.join(CODEX_DIR, f));
        }
      }
    } catch (_) {}

    let changed = false;
    for (const src of sources) {
      const data = readJsonSafe(src);
      if (!data || !Array.isArray(data.models)) continue;
      for (const m of data.models) {
        if (!m || !m.slug) continue;
        if (CANONICAL_BUILTIN_SLUGS.has(m.slug) && !bySlug.has(m.slug)) {
          bySlug.set(m.slug, m);
          changed = true;
        }
      }
    }

    if (changed || !baseline) {
      const ordered = [];
      for (const slug of CANONICAL_BUILTIN_SLUGS) {
        if (bySlug.has(slug)) ordered.push(bySlug.get(slug));
      }
      for (const [slug, m] of bySlug.entries()) {
        if (!CANONICAL_BUILTIN_SLUGS.has(slug)) ordered.push(m);
      }
      baseline = { models: ordered };
      if (ordered.length > 0) {
        writeJsonAtomic(BUILTIN_BASELINE_PATH, baseline);
      }
    }
    return baseline && Array.isArray(baseline.models) ? baseline.models : [];
  }

  function normalizeUnifiedOrder(rawOrder, baselineModels, customModels) {
    const validIds = new Set();
    for (const bm of baselineModels) {
      if (bm && bm.slug) validIds.add(bm.slug);
    }
    for (const cm of customModels) {
      if (cm && cm.id) validIds.add(cm.id);
    }
    const out = [];
    const seen = new Set();
    if (Array.isArray(rawOrder)) {
      for (const id of rawOrder) {
        const s = String(id || "").trim();
        if (s && validIds.has(s) && !seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      }
    }
    // Append any remaining built-in or custom models
    for (const bm of baselineModels) {
      if (bm && bm.slug && !seen.has(bm.slug)) {
        seen.add(bm.slug);
        out.push(bm.slug);
      }
    }
    for (const cm of customModels) {
      if (cm && cm.id && !seen.has(cm.id)) {
        seen.add(cm.id);
        out.push(cm.id);
      }
    }
    return out;
  }

  function loadInitialHarnessConfig() {
    const baselineModels = ensureBuiltinBaseline();
    const existingCatalog = readJsonSafe(MODEL_CATALOG_PATH);
    const defaultKey = seedDefaultApiKey();

    const defaultProvider = {
      id: "cpa",
      name: "CPA Gateway",
      baseUrl: "http://127.0.0.1:8317/",
      apiKey: defaultKey,
      enabled: true
    };

    const raw = readJsonSafe(HARNESS_CONFIG_PATH);
    if (raw && typeof raw === "object") {
      let providers = Array.isArray(raw.providers) && raw.providers.length > 0 ? raw.providers : [defaultProvider];
      providers = providers.map((p, idx) => ({
        id: String(p.id || ("prov-" + (idx + 1))),
        name: String(p.name || "Provider " + (idx + 1)),
        baseUrl: String(p.baseUrl || "http://127.0.0.1:8317/"),
        apiKey: String(p.apiKey || (p.id === "cpa" ? defaultKey : "")),
        enabled: p.enabled !== false
      }));
      const builtInVisibility = (raw.builtInVisibility && typeof raw.builtInVisibility === "object") ? { ...raw.builtInVisibility } : {};
      for (const bm of baselineModels) {
        if (!builtInVisibility[bm.slug]) {
          builtInVisibility[bm.slug] = bm.visibility === "hide" ? "hidden" : "main";
        }
      }
      const builtInOverrides = (raw.builtInOverrides && typeof raw.builtInOverrides === "object") ? { ...raw.builtInOverrides } : {};
      let models = Array.isArray(raw.models) ? raw.models.map(m => {
        const id = String(m.id || "").trim();
        const cleanId = id.replace(/^cpa:/i, "");
        const inferred = inferModelCapabilities(cleanId, null);
        let effortLevels = Array.isArray(m.effortLevels)
          ? m.effortLevels.filter(x => VALID_EFFORTS.includes(x))
          : inferred.effortLevels;
        if (effortLevels.includes("xhigh") && !effortLevels.includes("max")) {
          effortLevels = [...effortLevels, "max"];
        }
        const reasoningType = m.reasoningType === "none" || effortLevels.length === 0 ? "none" : "Adaptive";
        const rawDisplay = String(m.displayName || "").trim();
        const displayName = (!rawDisplay || rawDisplay === id) ? formatFriendlyModelName(cleanId) : rawDisplay;
        let cachedEntry = null;
        if (raw.fetchedByProvider && typeof raw.fetchedByProvider === "object") {
          for (const bucket of Object.values(raw.fetchedByProvider)) {
            if (bucket && Array.isArray(bucket.models)) {
              const found = bucket.models.find(x => x && (x.id === id || x.id === cleanId));
              if (found) {
                cachedEntry = found;
                break;
              }
            }
          }
        }
        const ctxSpec = inferContextAndCompactSpec({
          ...m,
          id: cleanId,
          contextWindow: Number(m.contextWindow) > 0 ? Number(m.contextWindow) : (cachedEntry && cachedEntry.contextWindow),
          autoCompactLimit: Number(m.autoCompactLimit) > 0 ? Number(m.autoCompactLimit) : (cachedEntry && cachedEntry.autoCompactLimit)
        });
        return {
          id,
          displayName,
          description: String(m.description || (m.providerName ? ("Routed via " + m.providerName) : "Custom provider model")),
          providerId: String(m.providerId || (providers[0] ? providers[0].id : "cpa")),
          behavesAs: String(m.behavesAs || "gpt-6.1-sol"),
          placement: (m.placement === "overflow" || m.placement === "hidden") ? m.placement : "main",
          enabled: m.enabled !== false,
          reasoningType,
          effortLevels: reasoningType === "none" ? [] : effortLevels,
          contextWindow: ctxSpec.contextWindow,
          autoCompactLimit: ctxSpec.autoCompactLimit,
          maxOutputTokens: Number(m.maxOutputTokens || (cachedEntry && cachedEntry.maxOutputTokens) || 64000)
        };
      }).filter(m => m.id) : [];

      const hasSub = hasActiveSubscriptionLogin();
      if (!hasSub) {
        const existingCustomIds = new Set(models.map(m => m.id.replace(/^cpa:/i, "")));
        const defaultProvId = providers[0] ? providers[0].id : "cpa";
        for (const bm of baselineModels) {
          if (!bm || !bm.slug) continue;
          const vis = builtInVisibility[bm.slug] || "hidden";
          if (vis !== "hidden" && !existingCustomIds.has(bm.slug)) {
            let cachedEntry = null;
            if (raw.fetchedByProvider && typeof raw.fetchedByProvider === "object") {
              for (const bucket of Object.values(raw.fetchedByProvider)) {
                if (bucket && Array.isArray(bucket.models)) {
                  const found = bucket.models.find(x => x && x.id === bm.slug);
                  if (found) {
                    cachedEntry = found;
                    break;
                  }
                }
              }
            }
            const bmEffs = Array.isArray(bm.supported_reasoning_levels)
              ? bm.supported_reasoning_levels.map(x => x && x.effort).filter(x => VALID_EFFORTS.includes(x))
              : ["low", "medium", "high", "xhigh", "max"];
            if (bmEffs.includes("xhigh") && !bmEffs.includes("max")) bmEffs.push("max");
            const ov = builtInOverrides[bm.slug] || {};
            const ctxSpec = inferContextAndCompactSpec({
              id: bm.slug,
              contextWindow: ov.contextWindow || (cachedEntry && cachedEntry.contextWindow),
              autoCompactLimit: ov.autoCompactLimit || (cachedEntry && cachedEntry.autoCompactLimit)
            });
            const meta = BUILTIN_LABELS[bm.slug] || {};
            models.push({
              id: bm.slug,
              displayName: ov.displayName || bm.display_name || meta.label || formatFriendlyModelName(bm.slug),
              description: bm.description || meta.description || "Routed via CPA Gateway",
              providerId: defaultProvId,
              behavesAs: CANONICAL_BUILTIN_SLUGS.has(bm.slug) ? bm.slug : "gpt-6.1-sol",
              placement: vis === "overflow" ? "overflow" : "main",
              enabled: true,
              reasoningType: bmEffs.length === 0 ? "none" : "Adaptive",
              effortLevels: bmEffs,
              contextWindow: ctxSpec.contextWindow,
              autoCompactLimit: ctxSpec.autoCompactLimit,
              maxOutputTokens: Number((cachedEntry && cachedEntry.maxOutputTokens) || 64000)
            });
            existingCustomIds.add(bm.slug);
          }
          if (existingCustomIds.has(bm.slug)) {
            builtInVisibility[bm.slug] = "hidden";
          }
        }
      }

      const unifiedModelOrder = normalizeUnifiedOrder(raw.unifiedModelOrder, baselineModels, models);
      const loaded = {
        providers,
        builtInVisibility,
        builtInOverrides,
        models,
        unifiedModelOrder,
        fetchedByProvider: (raw.fetchedByProvider && typeof raw.fetchedByProvider === "object") ? raw.fetchedByProvider : {}
      };
      writeJsonAtomic(HARNESS_CONFIG_PATH, loaded);
      return loaded;
    }

    // First-time seed: import any existing custom models from ~/.codex/model_catalog.json
    const hasSub = hasActiveSubscriptionLogin();
    const builtInVisibility = {};
    for (const bm of baselineModels) {
      builtInVisibility[bm.slug] = (!hasSub || bm.visibility === "hide") ? "hidden" : "main";
    }
    const seededModels = [];
    const initialOrder = [];
    if (existingCatalog && Array.isArray(existingCatalog.models)) {
      for (const entry of existingCatalog.models) {
        if (!entry || !entry.slug) continue;
        initialOrder.push(entry.slug);
        if (CANONICAL_BUILTIN_SLUGS.has(entry.slug) && hasSub) {
          builtInVisibility[entry.slug] = entry.visibility === "hide" ? "hidden" : "main";
          continue;
        }
        if (CANONICAL_BUILTIN_SLUGS.has(entry.slug) && !hasSub && entry.visibility === "hide") {
          builtInVisibility[entry.slug] = "hidden";
          continue;
        }
        const entryEfforts = Array.isArray(entry.supported_reasoning_levels)
          ? entry.supported_reasoning_levels.map(x => x && x.effort).filter(x => VALID_EFFORTS.includes(x))
          : [];
        const hasNoneOnly = Array.isArray(entry.supported_reasoning_levels) &&
          entry.supported_reasoning_levels.length === 1 &&
          entry.supported_reasoning_levels[0] &&
          entry.supported_reasoning_levels[0].effort === "none";
        const inferred = inferModelCapabilities(entry.slug, null);
        let effortLevels = hasNoneOnly ? [] : (entryEfforts.length > 0 ? entryEfforts : inferred.effortLevels);
        if (effortLevels.includes("xhigh") && !effortLevels.includes("max")) {
          effortLevels = [...effortLevels, "max"];
        }
        const rawDisp = String(entry.display_name || "").trim();
        const ctxSpec = inferContextAndCompactSpec(entry);
        seededModels.push({
          id: entry.slug,
          displayName: (!rawDisp || rawDisp === entry.slug) ? formatFriendlyModelName(entry.slug) : rawDisp,
          description: entry.description || "Routed via CPA Gateway",
          providerId: "cpa",
          behavesAs: CANONICAL_BUILTIN_SLUGS.has(entry.slug) ? entry.slug : "gpt-6.1-sol",
          placement: entry.visibility === "hide" ? "hidden" : "main",
          enabled: true,
          reasoningType: effortLevels.length === 0 ? "none" : "Adaptive",
          effortLevels,
          contextWindow: ctxSpec.contextWindow,
          autoCompactLimit: ctxSpec.autoCompactLimit
        });
      }
    }

    const unifiedModelOrder = normalizeUnifiedOrder(initialOrder, baselineModels, seededModels);
    const seeded = {
      providers: [defaultProvider],
      builtInVisibility,
      builtInOverrides: {},
      models: seededModels,
      unifiedModelOrder,
      fetchedByProvider: {}
    };
    writeJsonAtomic(HARNESS_CONFIG_PATH, seeded);
    return seeded;
  }

  let config = loadInitialHarnessConfig();
  let lastGatewayCall = {
    time: new Date().toTimeString().slice(0, 8),
    model: (config.models && config.models[0] && config.models[0].id) || "gpt-6.1-terra",
    providerName: (config.providers && config.providers[0] && config.providers[0].name) || "CPA",
    status: 200,
    latencyMs: 0,
    ok: true,
    note: "Gateway ready"
  };

  function recordGatewayCall(info) {
    lastGatewayCall = {
      time: new Date().toTimeString().slice(0, 8),
      model: info.model || "unknown",
      providerName: info.providerName || "CPA",
      status: info.status || 200,
      latencyMs: typeof info.latencyMs === "number" ? info.latencyMs : 0,
      ok: info.ok !== false,
      note: info.note || ""
    };
  }

  function saveHarnessConfig() {
    const baselineModels = ensureBuiltinBaseline();
    config.unifiedModelOrder = normalizeUnifiedOrder(config.unifiedModelOrder, baselineModels, config.models || []);
    writeJsonAtomic(HARNESS_CONFIG_PATH, config);
  }

  function buildReasoningLevelsForCatalog(effortLevels, reasoningType) {
    if (reasoningType === "none" || !Array.isArray(effortLevels) || effortLevels.length === 0) {
      return {
        defaultLevel: "none",
        levels: [{ effort: "none", description: EFFORT_DESCRIPTIONS.none }]
      };
    }
    const valid = effortLevels.filter(x => VALID_EFFORTS.includes(x));
    if (valid.length === 0) {
      return {
        defaultLevel: "none",
        levels: [{ effort: "none", description: EFFORT_DESCRIPTIONS.none }]
      };
    }
    const defaultLevel = valid.includes("medium") ? "medium" : valid[0];
    const levels = valid.map(lvl => ({
      effort: lvl,
      description: EFFORT_DESCRIPTIONS[lvl] || (lvl + " reasoning effort")
    }));
    return { defaultLevel, levels };
  }

  function syncCatalogToDisk() {
    try {
      const baselineModels = ensureBuiltinBaseline();
      const currentCatalog = readJsonSafe(MODEL_CATALOG_PATH);
      const templateMap = new Map();
      for (const m of baselineModels) {
        if (m && m.slug) templateMap.set(m.slug, m);
      }
      if (currentCatalog && Array.isArray(currentCatalog.models)) {
        for (const m of currentCatalog.models) {
          if (m && m.slug && !templateMap.has(m.slug)) {
            templateMap.set(m.slug, m);
          }
        }
      }

      const fallbackTemplate =
        templateMap.get("gpt-6.1-sol") ||
        templateMap.get("gpt-5.6-sol") ||
        templateMap.get("gpt-5.5") ||
        templateMap.get("gpt-5.4") ||
        baselineModels[0] || {};

      const enabledProviderIds = new Set(
        (config.providers || []).filter(p => p && p.enabled !== false).map(p => p.id)
      );

      const candidateById = new Map();

      // 1. Built-in models
      for (const bm of baselineModels) {
        if (!bm || !bm.slug) continue;
        const vis = (config.builtInVisibility && config.builtInVisibility[bm.slug]) || "main";
        const cloned = JSON.parse(JSON.stringify(bm));
        const meta = BUILTIN_LABELS[bm.slug] || {};
        const ov = (config.builtInOverrides && config.builtInOverrides[bm.slug]) || {};
        let cpaFetched = null;
        if (config.fetchedByProvider && typeof config.fetchedByProvider === "object") {
          for (const bucket of Object.values(config.fetchedByProvider)) {
            if (bucket && Array.isArray(bucket.models)) {
              const found = bucket.models.find(x => x && x.id === bm.slug);
              if (found) {
                cpaFetched = found;
                break;
              }
            }
          }
        }
        const ctxSpec = inferContextAndCompactSpec({
          id: bm.slug,
          contextWindow: Number(ov.contextWindow) > 0 ? Number(ov.contextWindow) : (cpaFetched && cpaFetched.contextWindow > 0 ? cpaFetched.contextWindow : undefined),
          autoCompactLimit: Number(ov.autoCompactLimit) > 0 ? Number(ov.autoCompactLimit) : undefined
        });
        const ctxWin = ctxSpec.contextWindow;
        const compactLim = ctxSpec.autoCompactLimit;
        cloned.display_name = ov.displayName || bm.display_name || meta.label || bm.slug;
        if (ov.reasoningType || Array.isArray(ov.effortLevels)) {
          const rInfo = buildReasoningLevelsForCatalog(ov.effortLevels, ov.reasoningType);
          cloned.default_reasoning_level = rInfo.defaultLevel;
          cloned.supported_reasoning_levels = rInfo.levels;
        }
        cloned.visibility = vis === "hidden" ? "hide" : "list";
        cloned.context_window = ctxWin;
        cloned.auto_compact_token_limit = compactLim;
        cloned.effective_context_window_percent = 100;
        candidateById.set(bm.slug, { placement: vis, entry: cloned });
      }

      // 2. Enabled custom provider models
      for (const cm of (config.models || [])) {
        if (!cm || !cm.id || cm.enabled === false) continue;
        if (cm.providerId && !enabledProviderIds.has(cm.providerId)) continue;
        const cleanId = String(cm.id).replace(/^cpa:/i, "");
        const existingBuiltIn = candidateById.get(cm.id);
        if (existingBuiltIn && existingBuiltIn.placement !== "hidden") {
          // If both Sub Built-in and Custom CPA are visible with the exact same bare slug, only override if Built-in is hidden
          continue;
        }

        const baseTpl = templateMap.get(cm.behavesAs) || templateMap.get(cleanId) || fallbackTemplate;
        const cloned = JSON.parse(JSON.stringify(baseTpl));
        const providerObj = (config.providers || []).find(p => p.id === cm.providerId);
        const providerName = providerObj ? providerObj.name : "Custom Provider";
        const rInfo = buildReasoningLevelsForCatalog(cm.effortLevels, cm.reasoningType);
        const ctxSpec = inferContextAndCompactSpec({ ...cm, id: cleanId });
        const ctxWin = ctxSpec.contextWindow;
        const compactLim = ctxSpec.autoCompactLimit;

        cloned.slug = cm.id;
        cloned.display_name = cm.displayName || formatFriendlyModelName(cleanId) || cm.id;
        cloned.description = cm.description || ("Routed via " + providerName);
        cloned.default_reasoning_level = rInfo.defaultLevel;
        cloned.supported_reasoning_levels = rInfo.levels;
        cloned.visibility = cm.placement === "hidden" ? "hide" : "list";
        cloned.prefer_websockets = false;
        cloned.context_window = ctxWin;
        cloned.auto_compact_token_limit = compactLim;
        cloned.effective_context_window_percent = 100;
        if (cm.maxOutputTokens > 0) {
          cloned.max_output_tokens = Number(cm.maxOutputTokens);
        }
        candidateById.set(cm.id, { placement: cm.placement || "main", entry: cloned });
      }

      const unifiedOrder = normalizeUnifiedOrder(config.unifiedModelOrder, baselineModels, config.models || []);
      const orderIdx = new Map(unifiedOrder.map((id, idx) => [id, idx]));
      const placementRank = { main: 0, overflow: 1, hidden: 2 };

      const sortedItems = Array.from(candidateById.entries()).sort(([idA, a], [idB, b]) => {
        const rA = placementRank[a.placement] ?? 0;
        const rB = placementRank[b.placement] ?? 0;
        if (rA !== rB) return rA - rB;
        return (orderIdx.get(idA) ?? 9999) - (orderIdx.get(idB) ?? 9999);
      });

      const outModels = sortedItems.map(([_id, item], idx) => {
        item.entry.priority = idx;
        return item.entry;
      });

      const catalogPayload = { models: outModels };
      writeJsonAtomic(MODEL_CATALOG_PATH, catalogPayload);
      writeJsonAtomic(MODELS_JSON_PATH, catalogPayload);

      const existingCache = readJsonSafe(MODELS_CACHE_PATH) || {};
      const cachePayload = {
        ...existingCache,
        fetched_at: new Date().toISOString(),
        models: outModels
      };
      writeJsonAtomic(MODELS_CACHE_PATH, cachePayload);

      // If config.toml defines explicit model_context_window or model_auto_compact_token_limit, keep them synced with the active model
      try {
        if (fs.existsSync(CONFIG_TOML_PATH)) {
          let tomlText = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
          const modelMatch = tomlText.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
          const activeModelSlug = (modelMatch && modelMatch[1]) || (outModels[0] && outModels[0].slug);
          const activeEntry = outModels.find(m => m && m.slug === activeModelSlug) || outModels[0];
          if (activeEntry && activeEntry.context_window > 0) {
            let modifiedToml = tomlText;
            if (/^\s*model_context_window\s*=/m.test(modifiedToml)) {
              modifiedToml = modifiedToml.replace(
                /^(\s*model_context_window\s*=\s*)\d+/m,
                "$1" + activeEntry.context_window
              );
            }
            if (/^\s*model_auto_compact_token_limit\s*=/m.test(modifiedToml)) {
              modifiedToml = modifiedToml.replace(
                /^(\s*model_auto_compact_token_limit\s*=\s*)\d+/m,
                "$1" + activeEntry.auto_compact_token_limit
              );
            }
            if (modifiedToml !== tomlText) {
              fs.writeFileSync(CONFIG_TOML_PATH, modifiedToml, "utf8");
            }
          }
        }
      } catch (_) {}
    } catch (_) {}
  }

  function ensureConfigTomlGatewayProvider() {
    try {
      if (!fs.existsSync(CONFIG_TOML_PATH)) return;
      const toml = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
      if (toml.includes("[model_providers.lnc_gateway]")) return;
      const block = [
        "",
        "[model_providers.lnc_gateway]",
        'name = "LNC Multi-Provider Gateway"',
        'base_url = "http://127.0.0.1:' + PORT + '/v1"',
        'wire_api = "responses"',
        "request_max_retries = 8",
        "stream_max_retries = 20",
        "stream_idle_timeout_ms = 600000",
        ""
      ].join("\n");
      const marker = "[model_providers.cliproxy]";
      const idx = toml.indexOf(marker);
      if (idx !== -1) {
        const nextSection = toml.indexOf("\n[", idx + marker.length);
        const updated = nextSection !== -1
          ? toml.slice(0, nextSection) + "\n" + block + toml.slice(nextSection)
          : toml + "\n" + block;
        fs.writeFileSync(CONFIG_TOML_PATH, updated, "utf8");
      }
    } catch (_) {}
  }

  syncCatalogToDisk();
  ensureConfigTomlGatewayProvider();

  function getBuiltInModelsDescriptor() {
    const baselineModels = ensureBuiltinBaseline();
    return baselineModels.map(bm => {
      const slug = bm.slug;
      const meta = BUILTIN_LABELS[slug] || {};
      const ov = (config.builtInOverrides && config.builtInOverrides[slug]) || {};
      const placement = (config.builtInVisibility && config.builtInVisibility[slug]) || "main";
      const defaultEfforts = Array.isArray(bm.supported_reasoning_levels)
        ? bm.supported_reasoning_levels.map(x => x && x.effort).filter(Boolean)
        : ["low", "medium", "high"];
      const efforts = Array.isArray(ov.effortLevels)
        ? ov.effortLevels.filter(x => VALID_EFFORTS.includes(x))
        : defaultEfforts;
      const reasoningType = ov.reasoningType === "none" ? "none" : (efforts.length === 0 ? "none" : "Adaptive");
      let cpaFetched = null;
      if (config.fetchedByProvider && typeof config.fetchedByProvider === "object") {
        for (const bucket of Object.values(config.fetchedByProvider)) {
          if (bucket && Array.isArray(bucket.models)) {
            const found = bucket.models.find(x => x && x.id === slug);
            if (found) {
              cpaFetched = found;
              break;
            }
          }
        }
      }
      const ctxSpec = inferContextAndCompactSpec({
        id: slug,
        contextWindow: Number(ov.contextWindow) > 0 ? Number(ov.contextWindow) : (cpaFetched && cpaFetched.contextWindow > 0 ? cpaFetched.contextWindow : undefined),
        autoCompactLimit: Number(ov.autoCompactLimit) > 0 ? Number(ov.autoCompactLimit) : undefined
      });
      return {
        id: slug,
        label: ov.displayName || bm.display_name || meta.label || formatFriendlyModelName(slug),
        description: bm.description || meta.description || "Built-in Codex model",
        placement,
        reasoningType,
        defaultReasoningEffort: bm.default_reasoning_level || "medium",
        supportedReasoningEfforts: reasoningType === "none" ? [] : efforts,
        contextWindow: ctxSpec.contextWindow,
        autoCompactLimit: ctxSpec.autoCompactLimit
      };
    });
  }

  function getFullState() {
    const baselineModels = ensureBuiltinBaseline();
    config.unifiedModelOrder = normalizeUnifiedOrder(config.unifiedModelOrder, baselineModels, config.models || []);
    return {
      gatewayPort: PORT,
      configPath: HARNESS_CONFIG_PATH,
      catalogPath: MODEL_CATALOG_PATH,
      hasSubLogin: hasActiveSubscriptionLogin(),
      config,
      builtInModels: getBuiltInModelsDescriptor(),
      lastGatewayCall
    };
  }

  function broadcastStateToRenderers() {
    try {
      const state = getFullState();
      const wins = electron.BrowserWindow ? electron.BrowserWindow.getAllWindows() : [];
      for (const w of wins) {
        if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) {
          w.webContents.send("lnc-codex:state-updated", state);
        }
      }
    } catch (_) {}
  }

  function normalizeBaseUrl(rawUrl) {
    let u = String(rawUrl || "http://127.0.0.1:8317/").trim().replace(/\/+$/, "");
    if (u.endsWith("/v1")) u = u.slice(0, -3);
    return u;
  }

  function httpJsonRequest(urlStr, options = {}) {
    return new Promise((resolve, reject) => {
      try {
        const parsed = new URL(urlStr);
        const mod = parsed.protocol === "https:" ? https : http;
        const req = mod.request(
          parsed,
          {
            method: options.method || "GET",
            headers: options.headers || {},
            timeout: options.timeout || 15000,
            rejectUnauthorized: false
          },
          res => {
            const chunks = [];
            res.on("data", c => chunks.push(c));
            res.on("end", () => {
              const rawText = Buffer.concat(chunks).toString("utf8");
              let json = null;
              try {
                json = JSON.parse(rawText);
              } catch (_) {}
              resolve({ status: res.statusCode || 0, headers: res.headers, text: rawText, json });
            });
          }
        );
        req.on("timeout", () => {
          req.destroy(new Error("Request timed out"));
        });
        req.on("error", err => reject(err));
        if (options.body) req.write(options.body);
        req.end();
      } catch (e) {
        reject(e);
      }
    });
  }

  async function fetchProviderModels(providerId) {
    const prov = (config.providers || []).find(p => p.id === providerId);
    if (!prov) throw new Error("Provider not found: " + providerId);
    const base = normalizeBaseUrl(prov.baseUrl);
    const url = base + "/v1/models";
    const betaUrl = base + "/v1beta/models";
    const headers = {
      Accept: "application/json",
      "User-Agent": "CodexDesktop-LNCHarness/1.0"
    };
    if (prov.apiKey) {
      headers.Authorization = "Bearer " + prov.apiKey;
      headers["x-api-key"] = prov.apiKey;
    }
    const startedAt = Date.now();
    const [resp, respBeta] = await Promise.all([
      httpJsonRequest(url, { method: "GET", headers, timeout: 15000 }),
      httpJsonRequest(betaUrl, { method: "GET", headers, timeout: 15000 }).catch(() => ({ status: 0, json: null }))
    ]);
    const latencyMs = Date.now() - startedAt;
    if (resp.status < 200 || resp.status >= 300 || !resp.json) {
      recordGatewayCall({
        model: "/v1/models",
        providerName: prov.name,
        status: resp.status || 0,
        latencyMs,
        ok: false
      });
      throw new Error("HTTP " + resp.status + " from " + url + ": " + String(resp.text || "").slice(0, 180));
    }

    const betaMap = {};
    if (respBeta && respBeta.json && Array.isArray(respBeta.json.models)) {
      for (const bm of respBeta.json.models) {
        if (!bm || !bm.name) continue;
        const cleanId = String(bm.name).replace(/^models\//, "");
        betaMap[cleanId] = bm;
        betaMap[cleanId.toLowerCase()] = bm;
      }
    }

    const rawList = Array.isArray(resp.json.data)
      ? resp.json.data
      : Array.isArray(resp.json.models)
      ? resp.json.models
      : [];
    const freshByModelId = {};
    const models = rawList
      .map(item => {
        const id = String((item && (item.id || item.name || item.slug)) || "").trim();
        if (!id) return null;
        const idLower = id.toLowerCase();
        const bm = betaMap[id] || betaMap[idLower] || null;
        let cpaCtx = Number(
          (bm && bm.inputTokenLimit) ||
          item.inputTokenLimit ||
          item.context_length ||
          item.max_context_length ||
          item.context_window ||
          item.max_input_tokens ||
          0
        );
        // Authoritative CPA overrides
        if (idLower === "gpt-6.1-terra" || idLower === "gpt-6-1-terra") {
          cpaCtx = 272000;
        } else if (
          idLower === "deepseek-flash:free" ||
          idLower === "deepseek-v4-flash:free" ||
          idLower === "deepseek-v4.1-flash-free"
        ) {
          cpaCtx = 200000;
        }
        const cpaOut = Number(
          (bm && bm.outputTokenLimit) ||
          item.outputTokenLimit ||
          item.max_completion_tokens ||
          item.max_output_tokens ||
          0
        );
        const enriched = {
          ...item,
          id,
          contextWindow: cpaCtx > 0 ? cpaCtx : undefined
        };
        const caps = inferModelCapabilities(id, enriched);
        const ctxSpec = inferContextAndCompactSpec(enriched);
        const finalCtx = cpaCtx > 0 ? cpaCtx : ctxSpec.contextWindow;
        const finalCompact = Math.round(finalCtx * 0.9);
        const mappedItem = {
          id,
          displayName: formatFriendlyModelName(id),
          owned_by: String((item && (item.owned_by || item.provider)) || prov.name),
          providerId: prov.id,
          providerName: prov.name,
          reasoningType: caps.reasoningType,
          effortLevels: caps.effortLevels,
          contextWindow: finalCtx,
          autoCompactLimit: finalCompact,
          maxOutputTokens: cpaOut > 0 ? cpaOut : 64000
        };
        freshByModelId[id] = mappedItem;
        freshByModelId[idLower] = mappedItem;
        freshByModelId[idLower.replace(/\./g, "-")] = mappedItem;
        return mappedItem;
      })
      .filter(Boolean)
      .sort((a, b) => a.id.localeCompare(b.id));

    if (!config.fetchedByProvider || typeof config.fetchedByProvider !== "object") {
      config.fetchedByProvider = {};
    }
    config.fetchedByProvider[prov.id] = {
      fetchedAt: Date.now(),
      count: models.length,
      models
    };

    // Automatically update existing custom models in catalog if they were using default/auto values
    if (Array.isArray(config.models)) {
      config.models = config.models.map(cm => {
        if (!cm || !cm.id) return cm;
        const cleanId = String(cm.id).replace(/^cpa:/i, "");
        const cmLower = cleanId.toLowerCase();
        const fresh =
          freshByModelId[cm.id] ||
          freshByModelId[cleanId] ||
          freshByModelId[cmLower] ||
          freshByModelId[cmLower.replace(/\./g, "-")];
        const fallbackSpec = inferContextAndCompactSpec({ id: cleanId });
        const targetCtx = (fresh && Number(fresh.contextWindow) > 0) ? fresh.contextWindow : fallbackSpec.contextWindow;
        if (targetCtx > 0) {
          const prevCtx = Number(cm.contextWindow) || 0;
          const prevCompact = Number(cm.autoCompactLimit) || 0;
          const wasAutoCompact =
            prevCompact <= 0 ||
            prevCtx <= 0 ||
            Math.abs(prevCompact - Math.round(prevCtx * 0.9)) <= 1000 ||
            prevCompact === 353400 ||
            prevCompact === 115200 ||
            prevCompact === 180000 ||
            prevCompact === 244800 ||
            prevCompact === 900000;
          const nextCtx = targetCtx;
          const nextCompact = (wasAutoCompact || prevCtx !== nextCtx)
            ? Math.round(nextCtx * 0.9)
            : prevCompact;
          return {
            ...cm,
            contextWindow: nextCtx,
            autoCompactLimit: nextCompact,
            maxOutputTokens: (fresh && fresh.maxOutputTokens) || cm.maxOutputTokens || 64000
          };
        }
        return cm;
      });
    }

    recordGatewayCall({
      model: "/v1/models + /v1beta/models (" + models.length + " models)",
      providerName: prov.name,
      status: resp.status,
      latencyMs,
      ok: true
    });
    saveHarnessConfig();
    syncCatalogToDisk();
    broadcastStateToRenderers();
    return { providerId: prov.id, count: models.length, models };
  }

  async function fetchAllModels() {
    const enabled = (config.providers || []).filter(p => p && p.enabled !== false);
    const results = {};
    await Promise.all(
      enabled.map(async p => {
        try {
          results[p.id] = await fetchProviderModels(p.id);
        } catch (e) {
          results[p.id] = { providerId: p.id, error: String(e && e.message ? e.message : e), models: [] };
        }
      })
    );
    return results;
  }

  async function testModel(payload) {
    const rawModelId = String((payload && payload.modelId) || "").trim();
    const wireModelId = rawModelId.replace(/^cpa:/i, "");
    const configured = (config.models || []).find(m => m.id === rawModelId || m.id === wireModelId);
    const providerId = (payload && payload.providerId) || (configured && configured.providerId) || (config.providers[0] && config.providers[0].id);
    const prov = (config.providers || []).find(p => p.id === providerId) || config.providers[0];
    if (!prov) return { ok: false, error: "No provider configured" };

    const base = normalizeBaseUrl(prov.baseUrl);
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "CodexDesktop-LNCHarness/1.0"
    };
    if (prov.apiKey) headers.Authorization = "Bearer " + prov.apiKey;

    const startedAt = Date.now();
    const responsesBody = {
      model: wireModelId,
      input: "Reply with the single word OK.",
      max_output_tokens: 16
    };
    if (configured && configured.reasoningType !== "none" && Array.isArray(configured.effortLevels) && configured.effortLevels.length > 0) {
      const eff = configured.effortLevels.includes("low") ? "low" : configured.effortLevels[0];
      responsesBody.reasoning = { effort: eff === "max" ? "xhigh" : eff };
    }

    try {
      const r1 = await httpJsonRequest(base + "/v1/responses", {
        method: "POST",
        headers,
        body: JSON.stringify(responsesBody),
        timeout: 20000
      });
      const latencyMs = Date.now() - startedAt;
      if (r1.status >= 200 && r1.status < 300) {
        let reply = "OK";
        if (r1.json) {
          if (typeof r1.json.output_text === "string" && r1.json.output_text.trim()) {
            reply = r1.json.output_text.trim();
          } else if (Array.isArray(r1.json.output)) {
            for (const item of r1.json.output) {
              if (item && Array.isArray(item.content)) {
                const txt = item.content.map(c => c && (c.text || c.output_text || "")).join("").trim();
                if (txt) {
                  reply = txt;
                  break;
                }
              }
            }
          }
        }
        recordGatewayCall({ model: wireModelId, providerName: prov.name, status: r1.status, latencyMs, ok: true });
        broadcastStateToRenderers();
        return { ok: true, status: r1.status, latencyMs, reply: reply.slice(0, 80), providerName: prov.name, lastGatewayCall };
      }

      const chatBody = {
        model: wireModelId,
        messages: [{ role: "user", content: "Reply with the single word OK." }],
        max_tokens: 16
      };
      const r2 = await httpJsonRequest(base + "/v1/chat/completions", {
        method: "POST",
        headers,
        body: JSON.stringify(chatBody),
        timeout: 20000
      });
      const latencyMs2 = Date.now() - startedAt;
      if (r2.status >= 200 && r2.status < 300) {
        const msg = r2.json && r2.json.choices && r2.json.choices[0] && r2.json.choices[0].message && r2.json.choices[0].message.content;
        recordGatewayCall({ model: wireModelId, providerName: prov.name, status: r2.status, latencyMs: latencyMs2, ok: true });
        broadcastStateToRenderers();
        return {
          ok: true,
          status: r2.status,
          latencyMs: latencyMs2,
          reply: String(msg || "OK").trim().slice(0, 80),
          providerName: prov.name,
          lastGatewayCall
        };
      }
      const errMsg = (r1.json && r1.json.error && r1.json.error.message) ||
        (r2.json && r2.json.error && r2.json.error.message) ||
        String(r1.text || r2.text || ("HTTP " + r1.status)).slice(0, 160);
      recordGatewayCall({ model: wireModelId, providerName: prov.name, status: r1.status || r2.status, latencyMs: latencyMs2, ok: false });
      broadcastStateToRenderers();
      return { ok: false, status: r1.status || r2.status, latencyMs: latencyMs2, error: errMsg, providerName: prov.name, lastGatewayCall };
    } catch (err) {
      const lat = Date.now() - startedAt;
      recordGatewayCall({ model: wireModelId, providerName: prov.name, status: 0, latencyMs: lat, ok: false });
      broadcastStateToRenderers();
      return { ok: false, status: 0, latencyMs: lat, error: String(err && err.message ? err.message : err), providerName: prov.name, lastGatewayCall };
    }
  }

  async function handleBridgeAction(action, payload) {
    if (action === "getState" || action === "refreshGatewayLog") {
      return getFullState();
    }
    if (action === "saveConfig") {
      if (payload && typeof payload === "object") {
        if (Array.isArray(payload.providers)) config.providers = payload.providers;
        if (payload.builtInVisibility && typeof payload.builtInVisibility === "object") {
          config.builtInVisibility = payload.builtInVisibility;
        }
        if (payload.builtInOverrides && typeof payload.builtInOverrides === "object") {
          config.builtInOverrides = payload.builtInOverrides;
        }
        if (Array.isArray(payload.models)) {
          config.models = payload.models.map(m => {
            const cleanId = String(m.id || "").replace(/^cpa:/i, "");
            const effs = Array.isArray(m.effortLevels) ? m.effortLevels.filter(x => VALID_EFFORTS.includes(x)) : [];
            const rType = m.reasoningType === "none" || effs.length === 0 ? "none" : "Adaptive";
            const ctxSpec = inferContextAndCompactSpec({ ...m, id: cleanId });
            return {
              ...m,
              displayName: String(m.displayName || formatFriendlyModelName(cleanId) || m.id).trim(),
              reasoningType: rType,
              effortLevels: rType === "none" ? [] : effs,
              contextWindow: ctxSpec.contextWindow,
              autoCompactLimit: ctxSpec.autoCompactLimit
            };
          });
        }
        if (Array.isArray(payload.unifiedModelOrder)) {
          config.unifiedModelOrder = payload.unifiedModelOrder;
        }
        saveHarnessConfig();
        syncCatalogToDisk();
        broadcastStateToRenderers();
      }
      return getFullState();
    }
    if (action === "keepSingleBuiltIn") {
      const keepId = (payload && payload.keepId) || "gpt-6.1-sol";
      const baselineModels = ensureBuiltinBaseline();
      const nextVis = {};
      let keptAny = false;
      for (const bm of baselineModels) {
        if (bm.slug === keepId) {
          nextVis[bm.slug] = "main";
          keptAny = true;
        } else {
          nextVis[bm.slug] = "hidden";
        }
      }
      if (!keptAny && baselineModels[0]) {
        nextVis[baselineModels[0].slug] = "main";
      }
      config.builtInVisibility = nextVis;
      saveHarnessConfig();
      syncCatalogToDisk();
      broadcastStateToRenderers();
      return getFullState();
    }
    if (action === "restoreBuiltIns") {
      const baselineModels = ensureBuiltinBaseline();
      const nextVis = {};
      for (const bm of baselineModels) {
        nextVis[bm.slug] = "main";
      }
      config.builtInVisibility = nextVis;
      saveHarnessConfig();
      syncCatalogToDisk();
      broadcastStateToRenderers();
      return getFullState();
    }
    if (action === "fetchProviderModels") {
      const pid = payload && payload.providerId;
      await fetchProviderModels(pid);
      return getFullState();
    }
    if (action === "fetchAllModels") {
      await fetchAllModels();
      return getFullState();
    }
    if (action === "testModel") {
      return await testModel(payload || {});
    }
    throw new Error("Unknown bridge action: " + action);
  }

  try {
    if (electron.ipcMain) {
      electron.ipcMain.on("lnc-codex:get-initial-state", event => {
        try {
          event.returnValue = getFullState();
        } catch (e) {
          event.returnValue = null;
        }
      });
      electron.ipcMain.handle("lnc-codex:bridge", async (_event, msg) => {
        const action = msg && msg.action;
        const payload = msg && msg.payload;
        return await handleBridgeAction(action, payload);
      });
    }
  } catch (_) {}

  function sha256Prefix48(rawId) {
    return crypto.createHash("sha256").update(String(rawId || ""), "utf8").digest("hex").slice(0, 48);
  }

  function mapOversizedCallId(rawId) {
    const s = String(rawId || "");
    if (s.length <= 64) return s;
    return "call_" + sha256Prefix48(s);
  }

  function mapOversizedItemId(rawId) {
    return "fc_" + sha256Prefix48(rawId);
  }

  function sanitizeRequestCallIds(node) {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) sanitizeRequestCallIds(node[i]);
      return node;
    }
    if (typeof node.call_id === "string" && node.call_id.length > 64) {
      node.call_id = mapOversizedCallId(node.call_id);
    }
    if (typeof node.tool_call_id === "string" && node.tool_call_id.length > 64) {
      node.tool_call_id = mapOversizedCallId(node.tool_call_id);
    }
    if (typeof node.id === "string") {
      if (node.type === "function" && node.function && node.id.length > 64) {
        node.id = mapOversizedCallId(node.id);
      } else if (
        node.id.startsWith("cpa_tid_") ||
        node.id.startsWith("call_") ||
        node.id.length > 64
      ) {
        if (node.type === "item_reference") {
          node.id = mapOversizedItemId(node.id);
        } else {
          delete node.id;
        }
      }
    }
    if (typeof node.item_id === "string" && (node.item_id.startsWith("cpa_tid_") || node.item_id.length > 64)) {
      node.item_id = mapOversizedItemId(node.item_id);
    }
    if (Array.isArray(node.input)) sanitizeRequestCallIds(node.input);
    if (Array.isArray(node.messages)) sanitizeRequestCallIds(node.messages);
    if (Array.isArray(node.tool_calls)) sanitizeRequestCallIds(node.tool_calls);
    if (Array.isArray(node.output)) sanitizeRequestCallIds(node.output);
    if (Array.isArray(node.content)) sanitizeRequestCallIds(node.content);
    return node;
  }

  const MAX_WIRE_REQUEST_BYTES = 7 * 1024 * 1024;
  const OMITTED_IMAGE_NOTE = "[Earlier image omitted from wire request to stay under provider 413 byte limit]";

  function pruneOversizedRequestImages(bodyObj, maxBytes = MAX_WIRE_REQUEST_BYTES) {
    if (!bodyObj || typeof bodyObj !== "object") return bodyObj;
    let currentBytes = 0;
    try {
      currentBytes = Buffer.byteLength(JSON.stringify(bodyObj), "utf8");
    } catch (_) {
      return bodyObj;
    }
    if (currentBytes <= maxBytes) return bodyObj;

    const slots = [];
    const collectFromArray = (arr, kind) => {
      if (!Array.isArray(arr)) return;
      for (let i = 0; i < arr.length; i++) {
        const el = arr[i];
        if (!el || typeof el !== "object") continue;
        if (kind === "responses" && el.type === "input_image" && typeof el.image_url === "string" && el.image_url.startsWith("data:")) {
          slots.push({ arr, idx: i, saved: el.image_url.length, replacement: { type: "input_text", text: OMITTED_IMAGE_NOTE } });
        } else if (kind === "chat" && el.type === "image_url") {
          const url = typeof el.image_url === "string" ? el.image_url : (el.image_url && typeof el.image_url.url === "string" ? el.image_url.url : "");
          if (url.startsWith("data:")) {
            slots.push({ arr, idx: i, saved: url.length, replacement: { type: "text", text: OMITTED_IMAGE_NOTE } });
          }
        }
      }
    };

    if (Array.isArray(bodyObj.input)) {
      const lastInputIdx = bodyObj.input.length - 1;
      for (let i = 0; i < bodyObj.input.length; i++) {
        const item = bodyObj.input[i];
        if (!item || typeof item !== "object") continue;
        const inFinalItem = i === lastInputIdx;
        if (item.type === "input_image" && typeof item.image_url === "string" && item.image_url.startsWith("data:")) {
          slots.push({ arr: bodyObj.input, idx: i, saved: item.image_url.length, inFinalItem, replacement: { type: "input_text", text: OMITTED_IMAGE_NOTE } });
        }
        if (Array.isArray(item.content)) {
          const before = slots.length;
          collectFromArray(item.content, "responses");
          for (let k = before; k < slots.length; k++) slots[k].inFinalItem = inFinalItem;
        }
        if (Array.isArray(item.output)) {
          const before = slots.length;
          collectFromArray(item.output, "responses");
          for (let k = before; k < slots.length; k++) slots[k].inFinalItem = inFinalItem;
        }
      }
    }
    if (Array.isArray(bodyObj.messages)) {
      const lastMsgIdx = bodyObj.messages.length - 1;
      for (let i = 0; i < bodyObj.messages.length; i++) {
        const msg = bodyObj.messages[i];
        if (msg && Array.isArray(msg.content)) {
          const before = slots.length;
          collectFromArray(msg.content, "chat");
          for (let k = before; k < slots.length; k++) slots[k].inFinalItem = i === lastMsgIdx;
        }
      }
    }

    if (slots.length === 0) return bodyObj;
    for (let s = 0; s < slots.length && currentBytes > maxBytes; s++) {
      const slot = slots[s];
      if (slot.inFinalItem && s === slots.length - 1 && slot.saved <= maxBytes) break;
      slot.arr[slot.idx] = slot.replacement;
      currentBytes -= Math.max(0, slot.saved - 120);
    }
    return bodyObj;
  }

  const WIRE_CPA_TID_RE = /\bcpa_tid_v1_[A-Za-z0-9_-]{54,}\b/g;
  const WIRE_CALL_ID_PROP_RE = /("(?:call_id|tool_call_id)"\s*:\s*")([^"\\]{65,})(")/g;
  const WIRE_CPA_ITEM_ID_PROP_RE = /("(?:id|item_id)"\s*:\s*")(cpa_tid_v1_[A-Za-z0-9_-]+|call_[A-Za-z0-9_-]{60,})(")/g;

  function sanitizeWireTextCallIds(text) {
    if (!text || (text.indexOf("cpa_tid_v1_") === -1 && text.indexOf('"call_id"') === -1 && text.indexOf('"tool_call_id"') === -1)) return text;
    let out = text.replace(WIRE_CALL_ID_PROP_RE, (_m, p1, val, p3) => p1 + mapOversizedCallId(val) + p3);
    out = out.replace(WIRE_CPA_ITEM_ID_PROP_RE, (_m, p1, val, p3) => p1 + mapOversizedItemId(val) + p3);
    out = out.replace(WIRE_CPA_TID_RE, m => mapOversizedCallId(m));
    return out;
  }

  const rolloutScanOffsets = new Map();
  function sanitizeRolloutFileInPlace(filePath) {
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile() || st.size <= 0) return;
      const prevOff = rolloutScanOffsets.get(filePath) || 0;
      if (prevOff === st.size) return;
      const startOff = prevOff < st.size ? prevOff : 0;
      const readLen = st.size - startOff;
      if (readLen <= 0) return;
      const fd = fs.openSync(filePath, "r+");
      try {
        const buf = Buffer.allocUnsafe(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, startOff);
        let pos = 0;
        let lastCompleteEnd = 0;
        while (pos < bytesRead) {
          const nl = buf.indexOf(0x0A, pos);
          if (nl === -1) break;
          const lineEnd = nl + 1;
          const lineBuf = buf.subarray(pos, lineEnd);
          if (lineBuf.length >= 70 && (lineBuf.includes('"call_id"') || lineBuf.includes("cpa_tid_v1_"))) {
            const lineStr = lineBuf.toString("utf8");
            const bodyStr = lineStr.replace(/\r?\n$/, "");
            let count = 0;
            let newBodyStr = bodyStr.replace(WIRE_CALL_ID_PROP_RE, (_m, p1, val, p3) => {
              count++;
              return p1 + mapOversizedCallId(val) + p3;
            });
            newBodyStr = newBodyStr.replace(WIRE_CPA_ITEM_ID_PROP_RE, (_m, p1, val, p3) => {
              count++;
              return p1 + mapOversizedItemId(val) + p3;
            });
            if (count > 0) {
              const newBodyBuf = Buffer.from(newBodyStr, "utf8");
              const padNeeded = lineBuf.length - newBodyBuf.length - 1;
              if (padNeeded >= 0) {
                const patchedLine = Buffer.concat([newBodyBuf, Buffer.alloc(padNeeded, 0x20), Buffer.from("\n")]);
                fs.writeSync(fd, patchedLine, 0, patchedLine.length, startOff + pos);
              }
            }
          }
          pos = lineEnd;
          lastCompleteEnd = lineEnd;
        }
        rolloutScanOffsets.set(filePath, startOff + lastCompleteEnd);
      } finally {
        fs.closeSync(fd);
      }
    } catch (_) {}
  }

  function scanRolloutFiles(fullSweep) {
    try {
      if (!fs.existsSync(SESSIONS_DIR)) return;
      const cutoffMs = fullSweep ? 0 : (Date.now() - 48 * 3600 * 1000);
      const allYears = fs.readdirSync(SESSIONS_DIR).sort();
      const years = fullSweep ? allYears : allYears.slice(-2);
      for (const y of years) {
        const yDir = path.join(SESSIONS_DIR, y);
        if (!fs.statSync(yDir).isDirectory()) continue;
        const allMonths = fs.readdirSync(yDir).sort();
        const months = fullSweep ? allMonths : allMonths.slice(-2);
        for (const m of months) {
          const mDir = path.join(yDir, m);
          if (!fs.statSync(mDir).isDirectory()) continue;
          const allDays = fs.readdirSync(mDir).sort();
          const days = fullSweep ? allDays : allDays.slice(-4);
          for (const d of days) {
            const dDir = path.join(mDir, d);
            if (!fs.statSync(dDir).isDirectory()) continue;
            const files = fs.readdirSync(dDir);
            for (const fn of files) {
              if (!fn.endsWith(".jsonl")) continue;
              const full = path.join(dDir, fn);
              try {
                if (fullSweep) {
                  sanitizeRolloutFileInPlace(full);
                } else {
                  const st = fs.statSync(full);
                  if (st.mtimeMs >= cutoffMs) {
                    sanitizeRolloutFileInPlace(full);
                  }
                }
              } catch (_) {}
            }
          }
        }
      }
    } catch (_) {}
  }

  try {
    setTimeout(() => scanRolloutFiles(true), 1500);
    setInterval(() => scanRolloutFiles(false), 4000).unref();
  } catch (_) {}

  try {
    if (childProcess && typeof childProcess.spawn === "function" && !childProcess.spawn.__lncWrapped) {
      const origSpawn = childProcess.spawn;
      const wrappedSpawn = function(command, args, options) {
        try {
          if (typeof command === "string" && /codex(\.exe)?$/i.test(command) && Array.isArray(args) && args.includes("app-server")) {
            const hasCliproxyOverride = args.some(a => String(a).includes("model_providers.cliproxy.base_url"));
            if (!hasCliproxyOverride) {
              args = [...args, "-c", "model_providers.cliproxy.base_url=http://127.0.0.1:" + PORT + "/v1"];
            }
          }
        } catch (_) {}
        return origSpawn.call(this, command, args, options);
      };
      wrappedSpawn.__lncWrapped = true;
      childProcess.spawn = wrappedSpawn;
    }
  } catch (_) {}

  function readCliproxyUpstreamFromToml() {
    try {
      if (!fs.existsSync(CONFIG_TOML_PATH)) return "";
      const toml = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
      const secIdx = toml.indexOf("[model_providers.cliproxy]");
      if (secIdx === -1) return "";
      const nextSec = toml.indexOf("\n[", secIdx + 26);
      const block = nextSec !== -1 ? toml.slice(secIdx, nextSec) : toml.slice(secIdx);
      const m = block.match(/^\s*base_url\s*=\s*["']([^"']+)["']/m);
      if (m && m[1]) {
        const u = normalizeBaseUrl(m[1]);
        if (!u.includes("127.0.0.1:" + PORT) && !u.includes("localhost:" + PORT)) {
          return u;
        }
      }
    } catch (_) {}
    return "";
  }

  function resolveUpstreamBaseUrl(prov) {
    if (prov && prov.id === "cpa") {
      const tomlUpstream = readCliproxyUpstreamFromToml();
      if (tomlUpstream) return tomlUpstream;
    }
    const candidate = normalizeBaseUrl((prov && prov.baseUrl) || "http://127.0.0.1:8317/");
    if (candidate.includes("127.0.0.1:" + PORT) || candidate.includes("localhost:" + PORT)) {
      return readCliproxyUpstreamFromToml() || "http://127.0.0.1:8317";
    }
    return candidate;
  }

  function clampRequestEffort(bodyObj) {
    if (!bodyObj || typeof bodyObj !== "object" || !bodyObj.model) return bodyObj;
    const rawModelId = String(bodyObj.model);
    const cleanModelId = rawModelId.replace(/^cpa:/i, "");
    const cm = (config.models || []).find(m => m && (m.id === rawModelId || m.id === cleanModelId));
    bodyObj.model = cleanModelId;
    if (!cm) return bodyObj;
    const valid = Array.isArray(cm.effortLevels) ? cm.effortLevels.filter(x => VALID_EFFORTS.includes(x)) : [];
    if (cm.reasoningType === "none" || valid.length === 0) {
      delete bodyObj.reasoning;
      delete bodyObj.reasoning_effort;
      return bodyObj;
    }
    const wireOrder = ["low", "medium", "high", "xhigh"];
    const wireValid = valid.map(x => (x === "max" ? "xhigh" : x)).filter(x => wireOrder.includes(x));
    const effectiveValid = wireValid.length > 0 ? Array.from(new Set(wireValid)) : ["medium"];
    const clampOne = rawEff => {
      let e = String(rawEff || "").toLowerCase();
      if (e === "max" || e === "ultra") e = "xhigh";
      if (effectiveValid.includes(e)) return e;
      if (e === "none" || e === "minimal") return effectiveValid[0];
      const idx = wireOrder.indexOf(e);
      if (idx === -1) return effectiveValid.includes("medium") ? "medium" : effectiveValid[0];
      for (let d = 1; d <= wireOrder.length; d++) {
        if (idx - d >= 0 && effectiveValid.includes(wireOrder[idx - d])) return wireOrder[idx - d];
        if (idx + d < wireOrder.length && effectiveValid.includes(wireOrder[idx + d])) return wireOrder[idx + d];
      }
      return effectiveValid[0];
    };
    if (bodyObj.reasoning && typeof bodyObj.reasoning === "object" && bodyObj.reasoning.effort) {
      bodyObj.reasoning.effort = clampOne(bodyObj.reasoning.effort);
    }
    if (bodyObj.reasoning_effort) {
      bodyObj.reasoning_effort = clampOne(bodyObj.reasoning_effort);
    }
    return bodyObj;
  }

  function resolveProviderForModel(modelId) {
    const enabledProviders = (config.providers || []).filter(p => p && p.enabled !== false);
    if (modelId) {
      const cleanId = String(modelId).replace(/^cpa:/i, "");
      const cm = (config.models || []).find(m => m && (m.id === modelId || m.id === cleanId) && m.enabled !== false);
      if (cm && cm.providerId) {
        const matched = enabledProviders.find(p => p.id === cm.providerId);
        if (matched) return matched;
      }
    }
    return enabledProviders[0] || (config.providers && config.providers[0]) || {
      id: "cpa",
      name: "CPA Gateway",
      baseUrl: "http://127.0.0.1:8317/",
      apiKey: seedDefaultApiKey(),
      enabled: true
    };
  }

  function findMainCodexWindow() {
    const wins = electron.BrowserWindow ? electron.BrowserWindow.getAllWindows() : [];
    for (const w of wins) {
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) {
        const url = w.webContents.getURL() || "";
        if (!url.startsWith("devtools://") && !url.includes("spotlight")) return w;
      }
    }
    for (const w of wins) {
      if (w && !w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) {
        const url = w.webContents.getURL() || "";
        if (!url.startsWith("devtools://")) return w;
      }
    }
    return wins[0] || null;
  }

  try {
    if (electron.app) {
      electron.app.on("browser-window-created", (_ev, win) => {
        if (!win || !win.webContents) return;
        win.webContents.on("did-finish-load", () => {
          try {
            const url = win.webContents.getURL() || "";
            if (!url.startsWith("devtools://") && !url.includes("spotlight")) {
              if (win.isMinimized()) win.restore();
              win.show();
              win.focus();
            }
          } catch (_) {}
        });
      });
    }
  } catch (_) {}

  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", "http://127.0.0.1:" + PORT);
    const pathname = reqUrl.pathname;

    const readBodyBuffer = () =>
      new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", c => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
      });

    try {
      if (pathname === "/__lnc_debug/status") {
        const win = findMainCodexWindow();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            pid: process.pid,
            port: PORT,
            hasWindow: !!win,
            windowUrl: win ? win.webContents.getURL() : null,
            providerCount: (config.providers || []).length,
            customModelCount: (config.models || []).length,
            lastGatewayCall
          })
        );
        return;
      }

      if (pathname === "/__lnc_debug/eval" && req.method === "POST") {
        const buf = await readBodyBuffer();
        const body = JSON.parse(buf.toString("utf8") || "{}");
        const win = findMainCodexWindow();
        if (!win) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "No main window" }));
          return;
        }
        const result = await win.webContents.executeJavaScript(String(body.code || ""), true);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, result }));
        return;
      }

      if (pathname === "/__lnc_debug/screenshot") {
        const win = findMainCodexWindow();
        if (!win) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "No main window" }));
          return;
        }
        const image = await win.webContents.capturePage();
        const png = image.toPNG();
        const savePath = reqUrl.searchParams.get("path");
        if (savePath) {
          fs.mkdirSync(path.dirname(savePath), { recursive: true });
          fs.writeFileSync(savePath, png);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, path: savePath, bytes: png.length }));
        } else {
          res.writeHead(200, { "Content-Type": "image/png" });
          res.end(png);
        }
        return;
      }

      if (pathname.startsWith("/__lnc_bridge/")) {
        const action = pathname.slice("/__lnc_bridge/".length);
        const buf = await readBodyBuffer();
        const payload = buf.length > 0 ? JSON.parse(buf.toString("utf8")) : {};
        const data = await handleBridgeAction(action, payload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, data }));
        return;
      }

      if (pathname.startsWith("/v1/")) {
        const startedAt = Date.now();
        const rawBody = await readBodyBuffer();
        let bodyObj = null;
        let outBody = rawBody;
        if (rawBody.length > 0) {
          try {
            bodyObj = JSON.parse(rawBody.toString("utf8"));
            clampRequestEffort(bodyObj);
            sanitizeRequestCallIds(bodyObj);
            pruneOversizedRequestImages(bodyObj);
            outBody = Buffer.from(JSON.stringify(bodyObj), "utf8");
          } catch (_) {}
        }
        const modelId = bodyObj && bodyObj.model ? String(bodyObj.model) : pathname;
        const prov = resolveProviderForModel(modelId);
        const targetBase = resolveUpstreamBaseUrl(prov);
        const targetUrl = new URL(targetBase + pathname + reqUrl.search);
        const mod = targetUrl.protocol === "https:" ? https : http;

        const outHeaders = { ...req.headers };
        delete outHeaders.host;
        delete outHeaders["content-length"];
        outHeaders["accept-encoding"] = "identity";
        if (outBody && outBody.length > 0) {
          outHeaders["content-length"] = String(outBody.length);
        }
        if (prov.apiKey) {
          outHeaders.authorization = "Bearer " + prov.apiKey;
        }

        const proxyReq = mod.request(
          targetUrl,
          {
            method: req.method,
            headers: outHeaders,
            rejectUnauthorized: false
          },
          proxyRes => {
            const status = proxyRes.statusCode || 502;
            recordGatewayCall({
              model: modelId,
              providerName: prov.name,
              status,
              latencyMs: Date.now() - startedAt,
              ok: status >= 200 && status < 400
            });
            const cType = String((proxyRes.headers && proxyRes.headers["content-type"]) || "").toLowerCase();
            const cEnc = String((proxyRes.headers && proxyRes.headers["content-encoding"]) || "").toLowerCase();
            const isUncompressed = !cEnc || cEnc === "identity";
            if (isUncompressed && cType.includes("text/event-stream")) {
              const respHeaders = { ...proxyRes.headers };
              delete respHeaders["content-length"];
              res.writeHead(status, respHeaders);
              let remainder = "";
              proxyRes.on("data", chunk => {
                remainder += chunk.toString("utf8");
                const nlIdx = remainder.lastIndexOf("\n");
                if (nlIdx === -1) return;
                const complete = remainder.slice(0, nlIdx + 1);
                remainder = remainder.slice(nlIdx + 1);
                res.write(sanitizeWireTextCallIds(complete));
              });
              proxyRes.on("end", () => {
                if (remainder) res.write(sanitizeWireTextCallIds(remainder));
                res.end();
              });
              proxyRes.on("error", () => {
                try { res.end(); } catch (_) {}
              });
              return;
            }
            if (isUncompressed && cType.includes("application/json")) {
              const chunks = [];
              proxyRes.on("data", c => chunks.push(c));
              proxyRes.on("end", () => {
                const rawTxt = Buffer.concat(chunks).toString("utf8");
                const sanitizedTxt = sanitizeWireTextCallIds(rawTxt);
                const outBuf = Buffer.from(sanitizedTxt, "utf8");
                const respHeaders = { ...proxyRes.headers, "content-length": String(outBuf.length) };
                res.writeHead(status, respHeaders);
                res.end(outBuf);
              });
              proxyRes.on("error", () => {
                try { res.end(); } catch (_) {}
              });
              return;
            }
            res.writeHead(status, proxyRes.headers);
            proxyRes.pipe(res);
          }
        );
        proxyReq.on("error", err => {
          recordGatewayCall({
            model: modelId,
            providerName: prov.name,
            status: 502,
            latencyMs: Date.now() - startedAt,
            ok: false
          });
          if (!res.headersSent) {
            res.writeHead(502, { "Content-Type": "application/json" });
          }
          res.end(JSON.stringify({ error: { message: "LNC Gateway upstream error: " + String(err.message || err) } }));
        });
        if (outBody && outBody.length > 0) proxyReq.write(outBody);
        proxyReq.end();
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }));
    }
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;
  server.keepAliveTimeout = 620000;
  server.on("error", () => {});
  try {
    server.listen(PORT, "127.0.0.1");
  } catch (_) {}
})();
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
    if (el.contextBridge) {
      el.contextBridge.exposeInMainWorld("__lncCodexBridge", {
        getInitialState: () => cachedState,
        invoke: (action, payload) => el.ipcRenderer.invoke("lnc-codex:bridge", { action, payload }),
        subscribe: fn => {
          if (typeof fn === "function") listeners.add(fn);
          return () => listeners.delete(fn);
        }
      });
    }
  } catch (_) {}
})();
"""


RENDERER_UI_JS = r"""
/*LNC_CODEX_RENDERER_UI_V1*/
;(function() {
  if (typeof window === "undefined" || window.__LNC_CODEX_RENDERER_INITIALIZED__) return;
  window.__LNC_CODEX_RENDERER_INITIALIZED__ = true;

  const GATEWAY_BASE = "http://127.0.0.1:18321";
  const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max"];
  const EFFORT_LABELS = {
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra",
    max: "Max"
  };
  const EFFORT_DESCRIPTIONS = {
    none: "No reasoning steps for fastest responses",
    low: "Fast responses with light reasoning",
    medium: "Balanced speed and reasoning depth for everyday tasks",
    high: "Greater reasoning depth for complex problems",
    xhigh: "Extra high reasoning depth for complex problems",
    max: "Maximum reasoning depth for the hardest problems"
  };
  const TEMPLATE_OPTIONS = [
    { value: "gpt-6.1-sol", label: "Default Codex", menuLabel: "Default Codex (GPT 6.1 Sol)" },
    { value: "gpt-5.6-sol", label: "GPT 5.6 Sol", menuLabel: "GPT 5.6 Sol" },
    { value: "gpt-5.5", label: "GPT 5.5", menuLabel: "GPT 5.5" },
    { value: "gpt-5.4", label: "GPT 5.4", menuLabel: "GPT 5.4" }
  ];

  let harnessState = null;
  try {
    if (window.__lncCodexBridge && typeof window.__lncCodexBridge.getInitialState === "function") {
      harnessState = window.__lncCodexBridge.getInitialState();
    }
  } catch (_) {}

  window.__LNC_CODEX_PICKER_REV__ = 1;
  window.__LNC_CODEX_OVERFLOW_SET__ = new Set();
  window.__LNC_CODEX_MAIN_PICKER_ACTIONS__ = [];

  function formatFriendlyName(rawId) {
    const id = String(rawId || "").trim();
    if (!id) return "";
    let clean = id;
    if (clean.startsWith("chatgpt/")) clean = clean.slice("chatgpt/".length);
    if (clean.startsWith("openai/")) clean = clean.slice("openai/".length);
    if (clean.startsWith("anthropic/")) clean = clean.slice("anthropic/".length);
    clean = clean.replace(/^(claude-[a-z]+)-(\d+)-(\d+)$/i, "$1-$2.$3");
    clean = clean.replace(/^(gpt)-(\d+)-(\d+)(?=-|$)/i, "$1-$2.$3");
    clean = clean.replace(/\bswe-(\d+)\b/gi, "SWE@$1");
    const upperMap = {
      gpt: "GPT",
      claude: "Claude",
      deepseek: "DeepSeek",
      devin: "Devin",
      gemini: "Gemini",
      qwen: "Qwen",
      qwen3: "Qwen 3",
      kimi: "Kimi",
      grok: "Grok",
      o1: "o1",
      o3: "o3",
      o4: "o4",
      vl: "VL",
      ai: "AI",
      r1: "R1",
      v3: "V3",
      v4: "V4"
    };
    return clean
      .split(/[\/\-_]+/)
      .filter(Boolean)
      .map(tok => {
        if (tok.includes("@")) return tok.replace("@", "-");
        const low = tok.toLowerCase();
        if (upperMap[low]) return upperMap[low];
        if (/^\d+(\.\d+)?$/.test(tok)) return tok;
        return tok.charAt(0).toUpperCase() + tok.slice(1);
      })
      .join(" ");
  }

  function getHarnessShortLabel(behavesAs) {
    const found = TEMPLATE_OPTIONS.find(o => o.value === behavesAs);
    return found ? found.label : "Default Codex";
  }

  function inferContextAndCompactSpec(rawModelObj) {
    const m = typeof rawModelObj === "string" ? { id: rawModelObj } : (rawModelObj || {});
    const id = String(m.id || m.slug || m.model || "").toLowerCase();
    const explicitCtx = Number(
      m.inputTokenLimit ||
      m.contextWindow ||
      m.context_window ||
      m.context_length ||
      m.max_context_length ||
      m.max_input_tokens ||
      (m.runtime && m.runtime.max_input_tokens) ||
      0
    );
    const explicitCompact = Number(
      m.autoCompactLimit ||
      m.auto_compact_token_limit ||
      (m.runtime && m.runtime.auto_compact_token_limit) ||
      0
    );

    let ctx = explicitCtx > 0 ? explicitCtx : 272000;
    if (explicitCtx <= 0) {
      if ((id.includes("deepseek") && id.includes("flash")) && (id.includes("free") || id.startsWith("opencode/"))) {
        ctx = 200000;
      } else if (id.includes("glm-5.3-flash") && (id.includes("free") || id.startsWith("opencode/"))) {
        ctx = 200000;
      } else if (
        id.includes("gpt-6.1-terra") ||
        id.includes("gpt-6-1-terra") ||
        id.includes("gpt-6.1-sol") ||
        id.includes("gpt-5.5") ||
        id.includes("gpt-5.4") ||
        id.includes("chatgpt/")
      ) {
        ctx = 272000;
      } else if (
        id.includes("deepseek-v4") ||
        id.includes("deepseek-flash") ||
        id.includes("qwen3.8") ||
        id.includes("qwen3.7") ||
        id.includes("glm-5.3") ||
        id.includes("glm5.3") ||
        id.includes("glm-5.2-1m") ||
        id.includes("kimi-k3") ||
        id.includes("kimi-k2.8") ||
        id.includes("muse-spark") ||
        id.includes("muse-wonder") ||
        id.includes("gemini-")
      ) {
        ctx = 1048576;
      } else if (id.includes("claude-haiku-5-5") || id.includes("claude-haiku-5.5")) {
        ctx = 200000;
      } else if (
        id.includes("claude-opus-5") ||
        id.includes("claude-sonnet-5") ||
        id.includes("claude-fable-5") ||
        id.includes("claude-opus-4.8") ||
        id.includes("claude-opus-4-8") ||
        id.includes("claude-opus-4.7") ||
        id.includes("claude-opus-4-7") ||
        id.includes("gpt-6-astra") ||
        id.includes("gpt-6-sol") ||
        id.includes("gpt-6-luna") ||
        id.includes("gpt-5.6-sol") ||
        id.includes("gpt-5.6-terra") ||
        id.includes("nemotron-3")
      ) {
        ctx = 1000000;
      } else if (id.includes("grok-4") || id.includes("longcat-2.0") || id.includes("dots-3-note")) {
        ctx = 500000;
      } else if (
        id.includes("kimi-k2") ||
        id.includes("mimo-v2") ||
        id.includes("minimax-m") ||
        id.includes("swe-2") ||
        id.includes("swe-1.7") ||
        id.includes("qwen3.6") ||
        id.includes("hy3") ||
        id.includes("hy4") ||
        id.includes("step-") ||
        id.includes("solar-pro4") ||
        id.includes("laguna-") ||
        id.includes("flint-40b")
      ) {
        ctx = 262144;
      } else if (
        id.includes("claude-") ||
        id.includes("glm-5") ||
        id.includes("swe-") ||
        id.includes("big-pickle") ||
        id.includes("omen-alpha")
      ) {
        ctx = 200000;
      } else if (id.includes("deepseek-chat-v3") || id.includes("gpt-oss-") || id.includes("ling-3.0") || id.includes("agnes-")) {
        ctx = 131072;
      } else if (id.includes("deepseek") || id.includes("glm") || id.includes("qwen") || id.includes("kimi")) {
        ctx = 128000;
      } else {
        ctx = 272000;
      }
    }
    const compact = explicitCompact > 0
      ? explicitCompact
      : Math.round(ctx * 0.9);
    return { contextWindow: ctx, autoCompactLimit: compact };
  }

  function formatTokenShort(n) {
    const num = Number(n) || 0;
    if (num >= 1000000) {
      if (num === 1048576) return "1M";
      const m = num / 1000000;
      return (Number.isInteger(m) ? m : m.toFixed(2).replace(/\.?0+$/, "")) + "M";
    }
    if (num >= 1000) {
      return Math.round(num / 1000) + "k";
    }
    return String(num);
  }

  function formatReasoningSummary(cm) {
    if (!cm || cm.reasoningType === "none" || !Array.isArray(cm.effortLevels) || cm.effortLevels.length === 0) {
      return "None";
    }
    const active = EFFORT_ORDER.filter(x => cm.effortLevels.includes(x));
    if (active.length === 0) return "None";
    if (active.length === 1) return EFFORT_LABELS[active[0]] || active[0];
    const firstIdx = EFFORT_ORDER.indexOf(active[0]);
    const lastIdx = EFFORT_ORDER.indexOf(active[active.length - 1]);
    const isContiguous = lastIdx - firstIdx + 1 === active.length;
    if (isContiguous) {
      return (EFFORT_LABELS[active[0]] || active[0]) + "–" + (EFFORT_LABELS[active[active.length - 1]] || active[active.length - 1]);
    }
    return active.map(x => EFFORT_LABELS[x] || x).join(", ");
  }

  function getShortProviderName(provName) {
    const s = String(provName || "CPA").trim();
    if (s.toLowerCase().startsWith("cpa")) return "CPA";
    return s.length > 14 ? s.slice(0, 14) : s;
  }

  function ensureUnifiedOrderArray() {
    if (!harnessState || !harnessState.config) return [];
    const cfg = harnessState.config;
    const builtIns = harnessState.builtInModels || [];
    const customs = cfg.models || [];
    const validIds = new Set();
    builtIns.forEach(b => b && b.id && validIds.add(b.id));
    customs.forEach(c => c && c.id && validIds.add(c.id));

    const out = [];
    const seen = new Set();
    if (Array.isArray(cfg.unifiedModelOrder)) {
      for (const id of cfg.unifiedModelOrder) {
        if (id && validIds.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    for (const b of builtIns) {
      if (b && b.id && !seen.has(b.id)) {
        seen.add(b.id);
        out.push(b.id);
      }
    }
    for (const c of customs) {
      if (c && c.id && !seen.has(c.id)) {
        seen.add(c.id);
        out.push(c.id);
      }
    }
    cfg.unifiedModelOrder = out;
    return out;
  }

  function rebuildOverflowSet() {
    const next = new Set();
    if (harnessState && harnessState.config) {
      ensureUnifiedOrderArray();
      const bVis = harnessState.config.builtInVisibility || {};
      for (const [slug, vis] of Object.entries(bVis)) {
        if (vis === "overflow") next.add(slug);
      }
      for (const cm of (harnessState.config.models || [])) {
        if (cm && cm.id && cm.enabled !== false && cm.placement === "overflow") {
          next.add(cm.id);
        }
      }
    }
    window.__LNC_CODEX_OVERFLOW_SET__ = next;
    window.__LNC_CODEX_PICKER_REV__ = (window.__LNC_CODEX_PICKER_REV__ || 0) + 1;
  }

  rebuildOverflowSet();

  async function callBridge(action, payload, skipRender) {
    let res = null;
    if (window.__lncCodexBridge && typeof window.__lncCodexBridge.invoke === "function") {
      res = await window.__lncCodexBridge.invoke(action, payload);
    } else {
      const resp = await fetch(GATEWAY_BASE + "/__lnc_bridge/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload || {})
      });
      const json = await resp.json();
      if (!json.ok) throw new Error(json.error || "Bridge request failed");
      res = json.data;
    }
    if (res && res.config) {
      harnessState = res;
      rebuildOverflowSet();
      refreshLiveModelQueries();
      if (!skipRender && activeSettingsTab) {
        renderActiveSettingsPanel();
      }
    }
    return res;
  }

  let suppressNextBroadcastRender = false;
  if (window.__lncCodexBridge && typeof window.__lncCodexBridge.subscribe === "function") {
    window.__lncCodexBridge.subscribe(nextState => {
      if (nextState && nextState.config) {
        harnessState = nextState;
        rebuildOverflowSet();
        refreshLiveModelQueries();
        if (suppressNextBroadcastRender) {
          suppressNextBroadcastRender = false;
          updateGatewayBarInDom();
          return;
        }
        if (activeSettingsTab) renderActiveSettingsPanel();
      }
    });
  }

  function buildSupportedReasoningEfforts(cm) {
    if (!cm || cm.reasoningType === "none" || !Array.isArray(cm.effortLevels) || cm.effortLevels.length === 0) {
      return [{ reasoningEffort: "none", description: EFFORT_DESCRIPTIONS.none }];
    }
    const valid = cm.effortLevels.filter(x => EFFORT_ORDER.includes(x));
    if (valid.length === 0) {
      return [{ reasoningEffort: "none", description: EFFORT_DESCRIPTIONS.none }];
    }
    return valid.map(lvl => ({
      reasoningEffort: lvl,
      description: EFFORT_DESCRIPTIONS[lvl] || (lvl + " reasoning effort")
    }));
  }

  function getDefaultReasoningEffort(cm) {
    const efforts = buildSupportedReasoningEfforts(cm);
    if (efforts.some(e => e.reasoningEffort === "medium")) return "medium";
    return efforts[0] ? efforts[0].reasoningEffort : "none";
  }

  // Transform models list in TRi & sendRequest("model/list") in unifiedModelOrder
  function transformModelsArray(rawModels) {
    if (!Array.isArray(rawModels)) return rawModels;
    if (!harnessState || !harnessState.config) return rawModels;

    const cfg = harnessState.config;
    const bVis = cfg.builtInVisibility || {};
    const builtInSlugs = new Set((harnessState.builtInModels || []).map(b => b.id));
    const builtInDescMap = new Map((harnessState.builtInModels || []).map(b => [b.id, b]));
    const enabledProviders = new Map(
      (cfg.providers || []).filter(p => p && p.enabled !== false).map(p => [p.id, p])
    );

    const templateModel =
      rawModels.find(m => m && m.model === "gpt-6.1-sol") ||
      rawModels.find(m => m && m.model === "gpt-5.6-sol") ||
      rawModels.find(m => m && m.model === "gpt-5.5") ||
      rawModels.find(m => m && m.model === "gpt-5.4") ||
      rawModels[0] || {
        inputModalities: ["text", "image"],
        supportsPersonality: true,
        upgradeInfo: null,
        availabilityNux: null
      };

    const byId = new Map();

    // 1. Native models from rawModels
    for (const item of rawModels) {
      if (!item || !item.model) continue;
      const slug = item.model;
      if (builtInSlugs.has(slug)) {
        const placement = bVis[slug] || (item.hidden ? "hidden" : "main");
        if (placement === "hidden") continue;
        const bmDesc = builtInDescMap.get(slug);
        const ctxSpec = inferContextAndCompactSpec(bmDesc || { id: slug, contextWindow: item.contextWindow });
        const efforts = bmDesc && Array.isArray(bmDesc.supportedReasoningEfforts) && bmDesc.supportedReasoningEfforts.length > 0
          ? bmDesc.supportedReasoningEfforts.map(lvl => ({
              reasoningEffort: lvl,
              description: EFFORT_DESCRIPTIONS[lvl] || (lvl + " reasoning effort")
            }))
          : item.supportedReasoningEfforts;
        byId.set(slug, {
          ...item,
          displayName: (bmDesc && bmDesc.label) || item.displayName || slug,
          description: "",
          hidden: false,
          supportedReasoningEfforts: efforts,
          contextWindow: ctxSpec.contextWindow,
          autoCompactTokenLimit: ctxSpec.autoCompactLimit,
          effectiveContextWindowPercent: 100,
          __lncCustomEfforts: true,
          __lncPlacement: placement
        });
      }
    }

    // 2. Any built-in from harnessState.builtInModels that was previously hidden on disk
    for (const bm of (harnessState.builtInModels || [])) {
      if (!bm || !bm.id || byId.has(bm.id)) continue;
      const placement = bVis[bm.id] || "main";
      if (placement === "hidden") continue;
      const efforts = (bm.supportedReasoningEfforts || ["low", "medium", "high"]).map(lvl => ({
        reasoningEffort: lvl,
        description: EFFORT_DESCRIPTIONS[lvl] || (lvl + " reasoning effort")
      }));
      const ctxSpec = inferContextAndCompactSpec(bm);
      byId.set(bm.id, {
        ...templateModel,
        id: bm.id,
        model: bm.id,
        displayName: bm.label || bm.id,
        description: "",
        hidden: false,
        isDefault: false,
        defaultReasoningEffort: bm.defaultReasoningEffort || "medium",
        supportedReasoningEfforts: efforts,
        contextWindow: ctxSpec.contextWindow,
        autoCompactTokenLimit: ctxSpec.autoCompactLimit,
        effectiveContextWindowPercent: 100,
        __lncCustomEfforts: true,
        __lncPlacement: placement
      });
    }

    // 3. Configured custom provider models
    for (const cm of (cfg.models || [])) {
      if (!cm || !cm.id || cm.enabled === false) continue;
      if (!enabledProviders.has(cm.providerId)) continue;
      if (cm.placement === "hidden") continue;
      if (byId.has(cm.id)) continue;

      const cleanId = String(cm.id).replace(/^cpa:/i, "");
      const baseModel = rawModels.find(m => m && (m.model === cm.behavesAs || m.model === cleanId)) || templateModel;
      const efforts = buildSupportedReasoningEfforts(cm);
      const defEffort = getDefaultReasoningEffort(cm);
      const ctxSpec = inferContextAndCompactSpec({ ...cm, id: cleanId });
      const ctxWin = ctxSpec.contextWindow;
      const compactLim = ctxSpec.autoCompactLimit;

      byId.set(cm.id, {
        ...baseModel,
        id: cm.id,
        model: cm.id,
        displayName: cm.displayName || formatFriendlyName(cleanId) || cm.id,
        description: "",
        hidden: false,
        isDefault: false,
        defaultReasoningEffort: defEffort,
        supportedReasoningEfforts: efforts,
        contextWindow: ctxWin,
        autoCompactTokenLimit: compactLim,
        effectiveContextWindowPercent: 100,
        upgradeInfo: null,
        availabilityNux: null,
        __lncCustomEfforts: true,
        __lncPlacement: cm.placement || "main"
      });
    }

    const unifiedOrder = ensureUnifiedOrderArray();
    const orderIdx = new Map(unifiedOrder.map((id, idx) => [id, idx]));
    const placementRank = { main: 0, overflow: 1, hidden: 2 };

    const result = Array.from(byId.values()).sort((a, b) => {
      const rA = placementRank[a.__lncPlacement || "main"] ?? 0;
      const rB = placementRank[b.__lncPlacement || "main"] ?? 0;
      if (rA !== rB) return rA - rB;
      return (orderIdx.get(a.model) ?? 9999) - (orderIdx.get(b.model) ?? 9999);
    });

    if (result.length > 0 && !result.some(m => m.isDefault)) {
      result[0] = { ...result[0], isDefault: true };
    }
    return result;
  }

  function getConfiguredModelContextWindow(modelId) {
    if (!modelId) return 0;
    const rawId = String(modelId).trim();
    const cleanId = rawId.replace(/^cpa:/i, "");
    if (harnessState && harnessState.config) {
      const cm = (harnessState.config.models || []).find(m => m && (m.id === rawId || m.id === cleanId));
      if (cm) {
        const spec = inferContextAndCompactSpec({ ...cm, id: cleanId });
        if (spec.contextWindow > 0) return spec.contextWindow;
      }
      const ov = harnessState.config.builtInOverrides && harnessState.config.builtInOverrides[cleanId];
      if (ov && Number(ov.contextWindow) > 0) return Number(ov.contextWindow);
    }
    if (harnessState && Array.isArray(harnessState.builtInModels)) {
      const bm = harnessState.builtInModels.find(b => b && b.id === cleanId);
      if (bm && Number(bm.contextWindow) > 0) return Number(bm.contextWindow);
    }
    const spec = inferContextAndCompactSpec({ id: cleanId });
    return spec.contextWindow || 0;
  }

  window.__LNC_CODEX_GET_MODEL_CONTEXT_WINDOW__ = getConfiguredModelContextWindow;
  window.__LNC_CODEX_PENDING_MODEL_BY_CONV__ = window.__LNC_CODEX_PENDING_MODEL_BY_CONV__ || {};
  window.__LNC_CODEX_TOKEN_USAGE_CACHE__ = new WeakMap();

  window.__LNC_CODEX_RESOLVE_TOKEN_USAGE__ = function(conv) {
    try {
      if (!conv || conv.resumeState !== "resumed") return null;
      const info = conv.latestTokenUsageInfo;
      if (!info) return null;
      const pendingModel =
        (conv.id && window.__LNC_CODEX_PENDING_MODEL_BY_CONV__ && window.__LNC_CODEX_PENDING_MODEL_BY_CONV__[conv.id]) ||
        window.__LNC_CODEX_LAST_SELECTED_MODEL__ ||
        (conv.latestCollaborationMode && conv.latestCollaborationMode.settings && conv.latestCollaborationMode.settings.model) ||
        (conv.latestThreadSettings && conv.latestThreadSettings.model) ||
        conv.latestModel;
      if (!pendingModel) return info;
      const targetCtx = getConfiguredModelContextWindow(pendingModel);
      if (!targetCtx || targetCtx <= 0 || info.modelContextWindow === targetCtx) return info;
      let cached = window.__LNC_CODEX_TOKEN_USAGE_CACHE__.get(info);
      if (!cached || cached.modelContextWindow !== targetCtx) {
        cached = { ...info, modelContextWindow: targetCtx };
        window.__LNC_CODEX_TOKEN_USAGE_CACHE__.set(info, cached);
      }
      return cached;
    } catch (_) {
      return conv ? conv.latestTokenUsageInfo : null;
    }
  };

  window.__LNC_CODEX_APPLY_CONV_MODEL_CTX__ = function(conv, nextModelId) {
    try {
      if (!conv) return;
      const mId =
        nextModelId ||
        (conv.latestCollaborationMode && conv.latestCollaborationMode.settings && conv.latestCollaborationMode.settings.model) ||
        (conv.latestThreadSettings && conv.latestThreadSettings.model) ||
        conv.latestModel;
      if (conv.id && mId && window.__LNC_CODEX_PENDING_MODEL_BY_CONV__) {
        window.__LNC_CODEX_PENDING_MODEL_BY_CONV__[conv.id] = mId;
      }
      if (conv.latestTokenUsageInfo && mId) {
        const cw = getConfiguredModelContextWindow(mId);
        if (cw > 0 && conv.latestTokenUsageInfo.modelContextWindow !== cw) {
          conv.latestTokenUsageInfo = {
            ...conv.latestTokenUsageInfo,
            modelContextWindow: cw
          };
        }
      }
    } catch (_) {}
  };

  window.__LNC_CODEX_NOTIFY_MODEL_SELECTED__ = function(selectedModelId) {
    try {
      if (!selectedModelId) return;
      window.__LNC_CODEX_LAST_SELECTED_MODEL__ = selectedModelId;
      const cw = getConfiguredModelContextWindow(selectedModelId);
      if (!cw || cw <= 0) return;
      const mgr = window.__LNC_CODEX_APP_SERVER_MANAGER__;
      if (mgr && mgr.conversations && typeof mgr.updateConversationState === "function") {
        for (const [convId, conv] of mgr.conversations.entries()) {
          if (conv && conv.resumeState === "resumed" && conv.latestTokenUsageInfo) {
            if (window.__LNC_CODEX_PENDING_MODEL_BY_CONV__) {
              window.__LNC_CODEX_PENDING_MODEL_BY_CONV__[convId] = selectedModelId;
            }
            if (conv.latestTokenUsageInfo.modelContextWindow !== cw) {
              mgr.updateConversationState(convId, c => {
                if (c.latestTokenUsageInfo) {
                  c.latestTokenUsageInfo = {
                    ...c.latestTokenUsageInfo,
                    modelContextWindow: cw
                  };
                }
              });
            }
          }
        }
      }
    } catch (_) {}
  };

  window.__LNC_CODEX_TRANSFORM_MODELS__ = transformModelsArray;

  window.__LNC_CODEX_INTERCEPT_MODEL_LIST__ = async function(resp) {
    try {
      if (resp && Array.isArray(resp.data)) {
        return {
          ...resp,
          data: transformModelsArray(resp.data)
        };
      }
    } catch (_) {}
    return resp;
  };

  window.__LNC_CODEX_REWRITE_BATCH_WRITE__ = function(params) {
    try {
      if (!params || !Array.isArray(params.edits) || !harnessState || !harnessState.config) return params;
      const modelEdit = params.edits.find(e => e && e.keyPath === "model");
      if (!modelEdit || !modelEdit.value) return params;
      const hasProviderEdit = params.edits.some(e => e && e.keyPath === "model_provider");
      if (hasProviderEdit) return params;

      const selectedModelId = String(modelEdit.value);
      const cleanId = selectedModelId.replace(/^cpa:/i, "");
      const cm = (harnessState.config.models || []).find(m => m && (m.id === selectedModelId || m.id === cleanId) && m.enabled !== false);
      if (cm) {
        const prov = (harnessState.config.providers || []).find(p => p && p.id === cm.providerId);
        const isPrefixedCpa = /^cpa:/i.test(selectedModelId);
        if (isPrefixedCpa || (prov && prov.id !== "cpa" && !String(prov.baseUrl || "").includes("127.0.0.1:8317"))) {
          return {
            ...params,
            edits: [
              ...params.edits,
              { keyPath: "model_provider", value: "lnc_gateway", mergeStrategy: "replace" }
            ]
          };
        }
      }
    } catch (_) {}
    return params;
  };

  // Clean Composer Model Picker: Display Name + 1..9 shortcut only (no description subtitle) + More models submenu
  window.__LNC_CODEX_RENDER_PICKER_OPTIONS__ = function(options, renderItem, jsxRuntime, menuComponents) {
    try {
      if (!Array.isArray(options) || options.length === 0) return [];
      const overflowSet = window.__LNC_CODEX_OVERFLOW_SET__ || new Set();

      const unifiedOrder = ensureUnifiedOrderArray();
      const orderIdx = new Map(unifiedOrder.map((id, idx) => [id, idx]));

      const mainOpts = [];
      const overflowOpts = [];
      for (const opt of options) {
        if (!opt) continue;
        const origOnSelect = opt.onSelect;
        const cleanOpt = {
          ...opt,
          subText: void 0,
          tooltipText: void 0,
          tooltipOnBeforeOpen: void 0,
          onSelect: function(...args) {
            try {
              if (window.__LNC_CODEX_NOTIFY_MODEL_SELECTED__) {
                window.__LNC_CODEX_NOTIFY_MODEL_SELECTED__(opt.id);
              }
            } catch (_) {}
            if (typeof origOnSelect === "function") {
              return origOnSelect.apply(this, args);
            }
          }
        };
        if (overflowSet.has(opt.id)) {
          overflowOpts.push(cleanOpt);
        } else {
          mainOpts.push(cleanOpt);
        }
      }

      mainOpts.sort((a, b) => (orderIdx.get(a.id) ?? 9999) - (orderIdx.get(b.id) ?? 9999));
      overflowOpts.sort((a, b) => (orderIdx.get(a.id) ?? 9999) - (orderIdx.get(b.id) ?? 9999));

      window.__LNC_CODEX_MAIN_PICKER_ACTIONS__ = mainOpts.slice(0, 9).map(o => o.onSelect).filter(Boolean);

      const renderMainWithShortcut = (opt, idx) => {
        const el = renderItem(opt);
        if (idx < 9 && el && el.props && typeof el === "object") {
          return {
            ...el,
            props: {
              ...el.props,
              SubText: void 0,
              tooltipText: void 0,
              keyboardShortcut: String(idx + 1)
            }
          };
        }
        return el;
      };

      const renderedMain = mainOpts.map(renderMainWithShortcut);
      if (overflowOpts.length === 0) {
        return renderedMain;
      }

      const renderedOverflow = overflowOpts.map(opt => renderItem(opt));
      const selectedOverflow = overflowOpts.find(o => o && o.selected);

      const resolvedJsx =
        jsxRuntime && typeof jsxRuntime.jsx === "function"
          ? jsxRuntime
          : menuComponents && typeof menuComponents.jsx === "function"
          ? menuComponents
          : null;
      const resolvedMenu =
        menuComponents && menuComponents.FlyoutSubmenuItem
          ? menuComponents
          : jsxRuntime && jsxRuntime.FlyoutSubmenuItem
          ? jsxRuntime
          : null;

      if (resolvedJsx && typeof resolvedJsx.jsx === "function" && resolvedMenu && resolvedMenu.FlyoutSubmenuItem) {
        const sep = mainOpts.length > 0 && resolvedMenu.Separator
          ? resolvedJsx.jsx(resolvedMenu.Separator, {}, "__lnc_more_models_sep")
          : null;
        const rightBadge = selectedOverflow
          ? resolvedJsx.jsx(
              "span",
              {
                className: "truncate text-xs text-tertiary max-w-[110px]",
                children: selectedOverflow.label
              },
              "__lnc_more_models_active"
            )
          : null;
        const flyout = resolvedJsx.jsx(
          resolvedMenu.FlyoutSubmenuItem,
          {
            label: "More models",
            rightIcon: rightBadge,
            contentClassName: "max-h-[340px] min-w-[230px]",
            children: renderedOverflow
          },
          "__lnc_more_models_flyout"
        );
        return sep ? [...renderedMain, sep, flyout] : [...renderedMain, flyout];
      }
      return [...renderedMain, ...renderedOverflow];
    } catch (_) {
      return Array.isArray(options) ? options.map(renderItem) : [];
    }
  };

  // Support pressing 1..9 when Composer Model Picker menu is open
  window.addEventListener(
    "keydown",
    ev => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      if (ev.key < "1" || ev.key > "9") return;
      const activeTag = document.activeElement && document.activeElement.tagName;
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
      const openMenu = document.querySelector('[role="menu"][data-state="open"]');
      if (!openMenu || !openMenu.querySelector('[role="menuitemradio"]')) return;
      const idx = Number(ev.key) - 1;
      const fn = window.__LNC_CODEX_MAIN_PICKER_ACTIONS__ && window.__LNC_CODEX_MAIN_PICKER_ACTIONS__[idx];
      if (typeof fn === "function") {
        ev.preventDefault();
        ev.stopPropagation();
        fn();
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      }
    },
    true
  );

  function refreshLiveModelQueries() {
    try {
      const qc = window.__LNC_CODEX_QUERY_CLIENT__;
      if (!qc) return;
      const cache = qc.getQueryCache ? qc.getQueryCache() : null;
      if (cache && typeof cache.getAll === "function") {
        for (const q of cache.getAll()) {
          const key = q && q.queryKey;
          if (Array.isArray(key) && key.some(k => typeof k === "string" && (k.includes("model") || k.includes("list")))) {
            const oldData = q.state && q.state.data;
            if (oldData && Array.isArray(oldData.data)) {
              qc.setQueryData(key, {
                ...oldData,
                data: [...oldData.data],
                __lncRev: Date.now()
              });
            }
          }
        }
      }
    } catch (_) {}
  }

  // ============================================================================
  // Native Settings Sidebar, Custom Popover Menu & Unified Model Catalog UI
  // ============================================================================
  let activeSettingsTab = null; // "lnc-llm-providers" | "lnc-model-catalog" | null
  let activeCatalogFilter = "all"; // "all" | "main" | "overflow" | "hidden"
  let expandedModelIds = new Set();
  let selectedRepoProvider = "all";
  let repoSearchQuery = "";
  let revealedApiKeys = {};
  let testStatusByModel = {};
  let statusBanner = null;
  let isBusy = false;
  let draggedModelId = null;
  let saveDebounceTimer = null;

  function setStatus(text, isError) {
    statusBanner = text ? { text, isError: !!isError } : null;
    const el = document.getElementById("lnc-codex-status-text");
    if (el) {
      el.textContent = text || "";
      el.style.color = isError ? "var(--color-text-danger, #ef4444)" : "var(--color-text-tertiary, rgba(128,128,135,0.9))";
    }
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function injectStyles() {
    if (document.getElementById("lnc-codex-harness-styles")) return;
    const style = document.createElement("style");
    style.id = "lnc-codex-harness-styles";
    style.textContent = `
      /* Strict Codex Sidebar Item Rules */
      button[data-lnc-sidebar-item="true"] {
        font-weight: 400 !important;
        white-space: nowrap !important;
        outline: none !important;
      }
      button[data-lnc-sidebar-item="true"] * {
        font-weight: 400 !important;
        white-space: nowrap !important;
      }
      .lnc-codex-c-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 15px;
        min-width: 15px;
        padding: 0 4px;
        border-radius: 4px;
        font-size: 9.5px;
        font-weight: 400 !important;
        line-height: 1;
        color: var(--color-text-tertiary, rgba(128, 128, 135, 0.85));
        background: color-mix(in oklab, var(--color-text-tertiary, #888) 12%, transparent);
        border: 1px solid color-mix(in oklab, var(--color-text-tertiary, #888) 18%, transparent);
        flex-shrink: 0;
        margin-left: auto;
      }

      /* Settings Panel Container */
      #lnc-codex-settings-panel {
        flex: 1 1 0%;
        height: 100%;
        min-height: 0;
        overflow-y: auto;
        color: var(--color-text-default, inherit);
        font-size: 13px;
        font-weight: 400;
        line-height: 1.45;
        user-select: none;
      }
      .lnc-codex-page-wrap {
        max-width: 56rem;
        margin: 0 auto;
        padding: var(--padding-panel, 24px);
        display: flex;
        flex-direction: column;
        gap: 20px;
      }
      .lnc-codex-page-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      .lnc-codex-page-title {
        font-size: 20px;
        font-weight: 400;
        line-height: 1.3;
        color: var(--color-text-default, inherit);
        margin: 0;
      }
      .lnc-codex-page-subtitle {
        font-size: 13px;
        font-weight: 400;
        color: var(--color-text-secondary, rgba(128, 128, 135, 0.9));
        margin-top: 4px;
      }

      /* Live Gateway Status Bar */
      .lnc-codex-gateway-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 14px;
        border-radius: 10px;
        border: 1px solid rgba(128, 128, 135, 0.2);
        background: color-mix(in oklab, var(--color-surface-elevated-secondary, rgba(128, 128, 135, 0.05)) 65%, transparent);
        font-size: 12px;
      }
      .lnc-codex-gateway-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #10b981;
        box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.18);
        flex-shrink: 0;
      }
      .lnc-codex-gateway-dot[data-ok="false"] {
        background: #ef4444;
        box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.18);
      }

      /* Section & Card */
      .lnc-codex-section {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .lnc-codex-section-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .lnc-codex-section-title {
        font-size: 13px;
        font-weight: 400;
        color: var(--color-text-default, inherit);
        margin: 0;
      }
      .lnc-codex-section-desc {
        font-size: 12px;
        color: var(--color-text-tertiary, rgba(128, 128, 135, 0.85));
      }
      .lnc-codex-card {
        border-radius: 10px;
        border: 1px solid rgba(128, 128, 135, 0.2);
        background: var(--color-surface, transparent);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .lnc-codex-item-wrap {
        display: flex;
        flex-direction: column;
        border-bottom: 1px solid rgba(128, 128, 135, 0.14);
        transition: background 0.12s ease;
      }
      .lnc-codex-item-wrap:last-child {
        border-bottom: none;
      }
      .lnc-codex-item-wrap[data-dragging="true"] {
        opacity: 0.45;
      }
      .lnc-codex-item-wrap[data-dragover="true"] {
        border-top: 1.5px solid #2563eb;
      }
      .lnc-codex-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 9px 14px;
        min-height: 46px;
        position: relative;
      }
      .lnc-codex-row:hover {
        background: color-mix(in oklab, var(--color-background-primary-ghost-hover, rgba(128, 128, 135, 0.08)) 55%, transparent);
      }

      /* Drag Handle & Position Badge */
      .lnc-codex-drag-handle {
        cursor: grab;
        color: var(--color-text-tertiary, rgba(128, 128, 135, 0.65));
        font-size: 12px;
        line-height: 1;
        padding: 2px 3px;
        border-radius: 4px;
        flex-shrink: 0;
        user-select: none;
      }
      .lnc-codex-drag-handle:hover {
        color: var(--color-text-default, inherit);
        background: rgba(128, 128, 135, 0.12);
      }
      .lnc-codex-pos-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 22px;
        height: 19px;
        padding: 0 5px;
        border-radius: 5px;
        font-size: 11px;
        font-weight: 400;
        font-variant-numeric: tabular-nums;
        color: var(--color-text-secondary, rgba(128, 128, 135, 0.9));
        background: rgba(128, 128, 135, 0.1);
        border: 1px solid rgba(128, 128, 135, 0.18);
        flex-shrink: 0;
      }
      .lnc-codex-pos-badge[data-group="main"] {
        color: var(--color-text-default, inherit);
        background: rgba(128, 128, 135, 0.14);
      }
      .lnc-codex-pos-badge[data-group="hidden"] {
        opacity: 0.45;
      }

      /* Role Pills (Built-in vs Custom · CPA) */
      .lnc-codex-pill-builtin {
        display: inline-flex;
        align-items: center;
        height: 18px;
        padding: 0 6px;
        border-radius: 5px;
        font-size: 10.5px;
        font-weight: 400;
        color: #d97706;
        background: rgba(217, 119, 6, 0.11);
        border: 1px solid rgba(217, 119, 6, 0.22);
        white-space: nowrap;
        flex-shrink: 0;
      }
      :root[data-theme="dark"] .lnc-codex-pill-builtin {
        color: #fbbf24;
        background: rgba(245, 158, 11, 0.13);
        border-color: rgba(245, 158, 11, 0.25);
      }
      .lnc-codex-pill-custom {
        display: inline-flex;
        align-items: center;
        height: 18px;
        padding: 0 6px;
        border-radius: 5px;
        font-size: 10.5px;
        font-weight: 400;
        color: #2563eb;
        background: rgba(37, 99, 235, 0.1);
        border: 1px solid rgba(37, 99, 235, 0.22);
        white-space: nowrap;
        flex-shrink: 0;
      }
      :root[data-theme="dark"] .lnc-codex-pill-custom {
        color: #60a5fa;
        background: rgba(59, 130, 246, 0.14);
        border-color: rgba(59, 130, 246, 0.28);
      }

      /* Inline Expandable Configure Drawer */
      .lnc-codex-drawer {
        padding: 12px 16px 14px 44px;
        background: color-mix(in oklab, var(--color-surface-elevated-secondary, rgba(128, 128, 135, 0.05)) 60%, transparent);
        border-top: 1px dashed rgba(128, 128, 135, 0.18);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .lnc-codex-drawer-row {
        display: flex;
        align-items: flex-end;
        gap: 10px;
        flex-wrap: wrap;
      }
      .lnc-codex-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .lnc-codex-field-label {
        font-size: 11px;
        font-weight: 400;
        color: var(--color-text-tertiary, rgba(128, 128, 135, 0.85));
      }

      /* Inputs & Buttons */
      .lnc-codex-input {
        height: 28px;
        padding: 0 9px;
        border-radius: 8px;
        border: 1px solid rgba(128, 128, 135, 0.22);
        background: color-mix(in oklab, var(--color-surface, rgba(128, 128, 135, 0.04)) 85%, transparent);
        color: var(--color-text-default, inherit);
        font-size: 12.5px;
        font-weight: 400;
        outline: none;
        transition: border-color 0.12s ease;
      }
      .lnc-codex-input:focus {
        border-color: rgba(128, 128, 135, 0.5);
      }
      .lnc-codex-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 26px;
        padding: 0 9px;
        border-radius: 8px;
        border: 1px solid rgba(128, 128, 135, 0.22);
        background: color-mix(in oklab, var(--color-surface-elevated-secondary, rgba(128, 128, 135, 0.06)) 70%, transparent);
        color: var(--color-text-default, inherit);
        font-size: 12px;
        font-weight: 400;
        white-space: nowrap;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
      }
      .lnc-codex-btn:hover:not(:disabled) {
        background: var(--color-background-primary-ghost-hover, rgba(128, 128, 135, 0.12));
      }
      .lnc-codex-btn:disabled {
        opacity: 0.45;
        cursor: default;
      }
      .lnc-codex-btn-icon {
        width: 24px;
        height: 24px;
        padding: 0;
        border-radius: 6px;
        font-size: 11.5px;
        color: var(--color-text-secondary, rgba(128, 128, 135, 0.9));
      }
      .lnc-codex-btn-primary {
        background: var(--color-text-default, #18181b);
        color: var(--color-surface, #ffffff);
        border-color: transparent;
      }
      .lnc-codex-btn-primary:hover:not(:disabled) {
        opacity: 0.9;
        background: var(--color-text-default, #18181b);
      }
      .lnc-codex-btn-ghost {
        border-color: transparent;
        background: transparent;
        color: var(--color-text-secondary, rgba(128, 128, 135, 0.9));
      }
      .lnc-codex-btn-ghost:hover:not(:disabled) {
        background: var(--color-background-primary-ghost-hover, rgba(128, 128, 135, 0.12));
        color: var(--color-text-default, inherit);
      }

      /* Custom Popover Trigger & Floating Menu (NO native <select>) */
      .lnc-codex-popover-trigger {
        display: inline-flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        height: 28px;
        padding: 0 9px;
        border-radius: 8px;
        border: 1px solid rgba(128, 128, 135, 0.22);
        background: color-mix(in oklab, var(--color-surface, rgba(128, 128, 135, 0.04)) 85%, transparent);
        color: var(--color-text-default, inherit);
        font-size: 12px;
        font-weight: 400;
        cursor: pointer;
        white-space: nowrap;
        outline: none;
        transition: border-color 0.12s ease, background 0.12s ease;
      }
      .lnc-codex-popover-trigger:hover {
        background: var(--color-background-primary-ghost-hover, rgba(128, 128, 135, 0.1));
        border-color: rgba(128, 128, 135, 0.35);
      }
      #lnc-codex-floating-popover {
        position: fixed;
        z-index: 100000;
        min-width: 170px;
        padding: 4px;
        border-radius: 10px;
        border: 1px solid rgba(128, 128, 135, 0.24);
        background: var(--color-surface-elevated, #1f1f23);
        color: var(--color-text-default, #e5e5e5);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.14);
        display: none;
        flex-direction: column;
        gap: 1px;
        user-select: none;
      }
      @media (prefers-color-scheme: light) {
        :root:not([data-theme="dark"]) #lnc-codex-floating-popover {
          background: #ffffff;
          color: #18181b;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06);
        }
      }
      :root[data-theme="light"] #lnc-codex-floating-popover {
        background: #ffffff;
        color: #18181b;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06);
      }
      .lnc-codex-popover-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        height: 28px;
        padding: 0 9px;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: inherit;
        font-size: 12px;
        font-weight: 400;
        text-align: left;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.1s ease;
      }
      .lnc-codex-popover-item:hover {
        background: rgba(128, 128, 135, 0.14);
      }
      .lnc-codex-popover-check {
        color: #2563eb;
        font-size: 12.5px;
        font-weight: 600;
        flex-shrink: 0;
      }

      /* Segmented Control (Main | More | Hide & Filter Tabs) */
      .lnc-codex-seg {
        display: inline-flex;
        align-items: center;
        padding: 2px;
        border-radius: 8px;
        background: rgba(128, 128, 135, 0.1);
        border: 1px solid rgba(128, 128, 135, 0.16);
        gap: 1px;
      }
      .lnc-codex-seg-btn {
        height: 22px;
        padding: 0 8px;
        border-radius: 6px;
        border: none;
        background: transparent;
        color: var(--color-text-secondary, rgba(128, 128, 135, 0.9));
        font-size: 11.5px;
        font-weight: 400;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.1s ease, color 0.1s ease;
      }
      .lnc-codex-seg-btn:hover {
        color: var(--color-text-default, inherit);
      }
      .lnc-codex-seg-btn[data-active="true"] {
        background: var(--color-surface, #ffffff);
        color: var(--color-text-default, inherit);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }
      :root[data-theme="dark"] .lnc-codex-seg-btn[data-active="true"] {
        background: color-mix(in oklab, var(--color-surface-elevated-secondary, #27272a) 92%, #fff 8%);
      }

      /* Interactive Effort Level Chips */
      .lnc-codex-chips {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-wrap: wrap;
      }
      .lnc-codex-chip {
        height: 23px;
        padding: 0 8px;
        border-radius: 6px;
        border: 1px solid rgba(128, 128, 135, 0.22);
        background: transparent;
        color: var(--color-text-tertiary, rgba(128, 128, 135, 0.85));
        font-size: 11.5px;
        font-weight: 400;
        cursor: pointer;
        white-space: nowrap;
        transition: all 0.1s ease;
      }
      .lnc-codex-chip:hover {
        border-color: rgba(128, 128, 135, 0.45);
        color: var(--color-text-default, inherit);
      }
      .lnc-codex-chip[data-active="true"] {
        background: rgba(37, 99, 235, 0.12);
        border-color: rgba(37, 99, 235, 0.4);
        color: var(--color-text-default, inherit);
      }

      /* Compact Horizontal Single-Line Repository List */
      .lnc-codex-repo-list {
        max-height: 360px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
      }
      .lnc-codex-repo-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        height: 34px;
        min-height: 34px;
        padding: 0 14px;
        border-bottom: 1px solid rgba(128, 128, 135, 0.12);
      }
      .lnc-codex-repo-row:last-child {
        border-bottom: none;
      }
      .lnc-codex-repo-row:hover {
        background: color-mix(in oklab, var(--color-background-primary-ghost-hover, rgba(128, 128, 135, 0.08)) 65%, transparent);
      }
      .lnc-codex-mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
      }
    `;
    document.head.appendChild(style);
  }

  // Custom Floating Popover Manager
  let activePopoverCallback = null;
  function getFloatingPopoverEl() {
    let el = document.getElementById("lnc-codex-floating-popover");
    if (!el) {
      el = document.createElement("div");
      el.id = "lnc-codex-floating-popover";
      document.body.appendChild(el);
      el.addEventListener("click", ev => {
        const item = ev.target.closest(".lnc-codex-popover-item");
        if (!item) return;
        ev.stopPropagation();
        const val = item.getAttribute("data-value");
        const cb = activePopoverCallback;
        closeFloatingPopover();
        if (typeof cb === "function") cb(val);
      });
    }
    return el;
  }

  function closeFloatingPopover() {
    const el = document.getElementById("lnc-codex-floating-popover");
    if (el) el.style.display = "none";
    activePopoverCallback = null;
  }

  function openFloatingPopover(triggerBtn, options, currentValue, onSelect) {
    const pop = getFloatingPopoverEl();
    activePopoverCallback = onSelect;
    pop.innerHTML = options
      .map(opt => {
        const active = String(opt.value) === String(currentValue);
        return `
          <button type="button" class="lnc-codex-popover-item" data-value="${escapeHtml(opt.value)}" data-active="${active}">
            <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(opt.label)}</span>
            ${active ? `<span class="lnc-codex-popover-check">✓</span>` : `<span style="width: 14px;"></span>`}
          </button>
        `;
      })
      .join("");
    const rect = triggerBtn.getBoundingClientRect();
    pop.style.minWidth = Math.max(rect.width, 175) + "px";
    pop.style.display = "flex";
    const popHeight = pop.offsetHeight || 140;
    const top = rect.bottom + 4 + popHeight > window.innerHeight ? Math.max(8, rect.top - popHeight - 4) : rect.bottom + 4;
    const left = Math.min(rect.left, window.innerWidth - (pop.offsetWidth || 190) - 10);
    pop.style.top = top + "px";
    pop.style.left = Math.max(8, left) + "px";
  }

  window.addEventListener("click", ev => {
    if (!ev.target.closest("#lnc-codex-floating-popover") && !ev.target.closest(".lnc-codex-popover-trigger")) {
      closeFloatingPopover();
    }
  });

  function createSidebarSvg(kind) {
    if (kind === "providers") {
      return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="icon-xs shrink-0"><rect x="2" y="2.5" width="12" height="4.2" rx="1.2" stroke="currentColor" stroke-width="1.35"/><rect x="2" y="9.3" width="12" height="4.2" rx="1.2" stroke="currentColor" stroke-width="1.35"/><circle cx="4.6" cy="4.6" r="0.75" fill="currentColor"/><circle cx="4.6" cy="11.4" r="0.75" fill="currentColor"/></svg>`;
    }
    return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" class="icon-xs shrink-0"><path d="M2.5 4.2H13.5M2.5 8H13.5M2.5 11.8H9.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/><circle cx="12" cy="11.8" r="1.4" stroke="currentColor" stroke-width="1.35"/></svg>`;
  }

  function getSettingsContentContainer() {
    return document.querySelector('[data-codex-history-swipe-page]');
  }

  function syncSidebarActiveHighlight(nav) {
    if (!nav) return;
    const allButtons = nav.querySelectorAll("button[data-settings-panel-slug]");
    allButtons.forEach(btn => {
      const slug = btn.getAttribute("data-settings-panel-slug");
      const isCustom = btn.getAttribute("data-lnc-sidebar-item") === "true";
      if (activeSettingsTab) {
        const isTarget = slug === activeSettingsTab;
        if (isCustom) {
          btn.classList.toggle("bg-primary-ghost-hover", isTarget);
          btn.classList.toggle("text-emphasis", isTarget);
          btn.setAttribute("aria-current", isTarget ? "page" : "false");
        } else {
          if (btn.classList.contains("bg-primary-ghost-hover")) {
            btn.setAttribute("data-lnc-was-active", "true");
            btn.classList.remove("bg-primary-ghost-hover", "text-emphasis");
          }
        }
      } else {
        if (isCustom) {
          btn.classList.remove("bg-primary-ghost-hover", "text-emphasis");
          btn.removeAttribute("aria-current");
        } else if (btn.getAttribute("data-lnc-was-active") === "true") {
          btn.removeAttribute("data-lnc-was-active");
          btn.classList.add("bg-primary-ghost-hover", "text-emphasis");
        }
      }
    });
  }

  function closeCustomSettingsPanel() {
    activeSettingsTab = null;
    closeFloatingPopover();
    const container = getSettingsContentContainer();
    if (container) {
      Array.from(container.children).forEach(ch => {
        if (ch.id === "lnc-codex-settings-panel") {
          ch.style.display = "none";
        } else {
          ch.style.display = "";
        }
      });
    }
    const nav = document.querySelector('nav.sidebar-navigation[aria-label="Settings"], nav.sidebar-navigation');
    syncSidebarActiveHighlight(nav);
  }

  async function openCustomSettingsTab(slug) {
    activeSettingsTab = slug;
    closeFloatingPopover();
    injectStyles();
    const nav = document.querySelector('nav.sidebar-navigation[aria-label="Settings"], nav.sidebar-navigation');
    syncSidebarActiveHighlight(nav);

    if (!harnessState) {
      try {
        await callBridge("getState", {}, true);
      } catch (_) {}
    }
    renderActiveSettingsPanel();
  }

  function renderGatewayStatusBarHtml() {
    const call = (harnessState && harnessState.lastGatewayCall) || {
      time: new Date().toTimeString().slice(0, 8),
      model: "gpt-6.1-terra",
      providerName: "CPA Gateway",
      status: 200,
      latencyMs: 0,
      ok: true
    };
    const shortProv = getShortProviderName(call.providerName);
    const latText = call.latencyMs > 0 ? ` · ${call.latencyMs}ms` : "";
    return `
      <div class="lnc-codex-gateway-bar" id="lnc-codex-gateway-bar">
        <div style="display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden;">
          <span class="lnc-codex-gateway-dot" data-ok="${call.ok !== false}"></span>
          <span style="color: var(--color-text-secondary, rgba(128, 128, 135, 0.95)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            Last gateway call (${escapeHtml(call.time || "--:--:--")}):
            <span class="lnc-codex-mono" style="color: var(--color-text-default, inherit);">${escapeHtml(call.model)}</span>
            → ${escapeHtml(shortProv)} · HTTP ${escapeHtml(call.status || 200)}${escapeHtml(latText)}
          </span>
        </div>
        <button type="button" class="lnc-codex-btn" style="height: 24px; padding: 0 8px; font-size: 11.5px;" data-lnc-action="refresh-gateway-log">
          Refresh log
        </button>
      </div>
    `;
  }

  function updateGatewayBarInDom() {
    const bar = document.getElementById("lnc-codex-gateway-bar");
    if (!bar) return;
    const tmp = document.createElement("div");
    tmp.innerHTML = renderGatewayStatusBarHtml().trim();
    if (tmp.firstElementChild) {
      bar.replaceWith(tmp.firstElementChild);
    }
  }

  function buildUnifiedMasterItems() {
    const cfg = (harnessState && harnessState.config) || { providers: [], builtInVisibility: {}, builtInOverrides: {}, models: [], unifiedModelOrder: [] };
    const builtIns = (harnessState && harnessState.builtInModels) || [];
    const bVis = cfg.builtInVisibility || {};
    const bOverrides = cfg.builtInOverrides || {};
    const customModels = cfg.models || [];
    const providers = cfg.providers || [];
    const providerMap = new Map(providers.map(p => [p.id, p]));
    const unifiedOrder = ensureUnifiedOrderArray();
    const orderIdx = new Map(unifiedOrder.map((id, idx) => [id, idx]));

    const items = [];
    const customModelIdSet = new Set(customModels.map(cm => cm && cm.id).filter(Boolean));
    const visibleBuiltInIdSet = new Set();

    for (const bm of builtIns) {
      if (!bm || !bm.id) continue;
      const placement = bVis[bm.id] || bm.placement || "main";
      if (placement === "hidden" && customModelIdSet.has(bm.id)) {
        continue;
      }
      if (placement !== "hidden") {
        visibleBuiltInIdSet.add(bm.id);
      }
      const ov = bOverrides[bm.id] || {};
      items.push({
        id: bm.id,
        kind: "builtin",
        displayName: ov.displayName || bm.label || bm.id,
        placement,
        orderIndex: orderIdx.get(bm.id) ?? 9999,
        raw: bm,
        override: ov
      });
    }

    for (let i = 0; i < customModels.length; i++) {
      const cm = customModels[i];
      if (!cm || !cm.id || visibleBuiltInIdSet.has(cm.id)) continue;
      const prov = providerMap.get(cm.providerId);
      const provName = prov ? prov.name : (cm.providerId || "CPA Gateway");
      items.push({
        id: cm.id,
        kind: "custom",
        customIndex: i,
        displayName: cm.displayName || formatFriendlyName(cm.id) || cm.id,
        placement: cm.placement || "main",
        providerName: provName,
        shortProvider: getShortProviderName(provName),
        orderIndex: orderIdx.get(cm.id) ?? 9999,
        raw: cm
      });
    }

    const placementRank = { main: 0, overflow: 1, hidden: 2 };
    items.sort((a, b) => {
      const rA = placementRank[a.placement] ?? 0;
      const rB = placementRank[b.placement] ?? 0;
      if (rA !== rB) return rA - rB;
      return a.orderIndex - b.orderIndex;
    });

    // Assign group position badges (1..N for Main List, M1..Mn for More models, – for Hidden)
    let mainCounter = 0;
    let moreCounter = 0;
    for (const item of items) {
      if (item.placement === "main") {
        mainCounter++;
        item.posBadge = String(mainCounter);
      } else if (item.placement === "overflow") {
        moreCounter++;
        item.posBadge = "M" + moreCounter;
      } else {
        item.posBadge = "–";
      }
    }

    return items;
  }

  function renderProvidersTabHtml() {
    const cfg = (harnessState && harnessState.config) || { providers: [], models: [], fetchedByProvider: {} };
    const providers = cfg.providers || [];
    const fetchedMap = cfg.fetchedByProvider || {};

    const providerCards = providers
      .map((p, idx) => {
        const fetched = fetchedMap[p.id];
        const count = fetched && typeof fetched.count === "number" ? fetched.count : 0;
        const showKey = !!revealedApiKeys[p.id];
        return `
          <div class="lnc-codex-item-wrap">
            <div class="lnc-codex-row" style="flex-direction: column; align-items: stretch; gap: 10px; padding: 14px 16px;">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
                <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1;">
                  <input
                    type="checkbox"
                    data-lnc-prov-enabled="${idx}"
                    ${p.enabled !== false ? "checked" : ""}
                    style="width: 14px; height: 14px; cursor: pointer; accent-color: var(--color-text-default, #111);"
                  />
                  <input
                    type="text"
                    class="lnc-codex-input"
                    data-lnc-prov-name="${idx}"
                    value="${escapeHtml(p.name)}"
                    placeholder="Provider name"
                    style="width: 180px;"
                  />
                  <span class="lnc-codex-mono" style="font-size: 11px; color: var(--color-text-tertiary, #888);">id: ${escapeHtml(p.id)}</span>
                  <span style="font-size: 11.5px; color: var(--color-text-tertiary, #888);">· ${count} models cached</span>
                </div>
                <div style="display: flex; align-items: center; gap: 6px;">
                  <button type="button" class="lnc-codex-btn" data-lnc-action="fetch-provider" data-prov-id="${escapeHtml(p.id)}" ${isBusy ? "disabled" : ""}>
                    Fetch models
                  </button>
                  ${
                    providers.length > 1
                      ? `<button type="button" class="lnc-codex-btn lnc-codex-btn-ghost" data-lnc-action="remove-provider" data-prov-idx="${idx}">Remove</button>`
                      : ""
                  }
                </div>
              </div>
              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                <div class="lnc-codex-field">
                  <label class="lnc-codex-field-label">Base URL (OpenAI / Responses /v1 compatible)</label>
                  <input
                    type="text"
                    class="lnc-codex-input lnc-codex-mono"
                    data-lnc-prov-url="${idx}"
                    value="${escapeHtml(p.baseUrl)}"
                    placeholder="http://127.0.0.1:8317/"
                  />
                </div>
                <div class="lnc-codex-field">
                  <label class="lnc-codex-field-label">API Key</label>
                  <div style="display: flex; align-items: center; gap: 6px;">
                    <input
                      type="${showKey ? "text" : "password"}"
                      class="lnc-codex-input lnc-codex-mono"
                      data-lnc-prov-key="${idx}"
                      value="${escapeHtml(p.apiKey || "")}"
                      placeholder="sk-..."
                      style="flex: 1;"
                    />
                    <button type="button" class="lnc-codex-btn" data-lnc-action="toggle-key" data-prov-id="${escapeHtml(p.id)}">
                      ${showKey ? "Hide" : "Show"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <div class="lnc-codex-page-wrap">
        <header class="lnc-codex-page-header">
          <div>
            <h1 class="lnc-codex-page-title">LLM Providers</h1>
            <div class="lnc-codex-page-subtitle">
              Configure external OpenAI / Responses-compatible gateways and fetch available models into Codex Desktop.
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <button type="button" class="lnc-codex-btn" data-lnc-action="add-provider">+ Add provider</button>
            <button type="button" class="lnc-codex-btn" data-lnc-action="fetch-all-providers" ${isBusy ? "disabled" : ""}>Fetch all</button>
            <button type="button" class="lnc-codex-btn lnc-codex-btn-primary" data-lnc-action="save-providers" ${isBusy ? "disabled" : ""}>Save changes</button>
          </div>
        </header>

        ${renderGatewayStatusBarHtml()}

        <div id="lnc-codex-status-text" style="font-size: 12px; min-height: 16px; color: ${
          statusBanner && statusBanner.isError ? "var(--color-text-danger, #ef4444)" : "var(--color-text-tertiary, #888)"
        };">${escapeHtml((statusBanner && statusBanner.text) || "")}</div>

        <section class="lnc-codex-section">
          <div class="lnc-codex-section-bar">
            <div>
              <h2 class="lnc-codex-section-title">Configured Endpoints</h2>
              <div class="lnc-codex-section-desc">
                Requests preserve Codex's native system instructions, tool schemas, and harness template while routing to the selected provider.
              </div>
            </div>
            <button type="button" class="lnc-codex-btn" data-lnc-action="goto-catalog">Open Model Catalog</button>
          </div>
          <div class="lnc-codex-card">
            ${providerCards || `<div class="lnc-codex-row">No providers configured.</div>`}
          </div>
        </section>
      </div>
    `;
  }

  function renderCatalogTabHtml() {
    const cfg = (harnessState && harnessState.config) || { providers: [], builtInVisibility: {}, models: [], fetchedByProvider: {} };
    const providers = cfg.providers || [];
    const allItems = buildUnifiedMasterItems();

    const countAll = allItems.length;
    const countMain = allItems.filter(x => x.placement === "main").length;
    const countMore = allItems.filter(x => x.placement === "overflow").length;
    const countHidden = allItems.filter(x => x.placement === "hidden").length;

    const visibleItems =
      activeCatalogFilter === "all"
        ? allItems
        : allItems.filter(x => x.placement === activeCatalogFilter);

    const masterRowsHtml = visibleItems
      .map(item => {
        const isExpanded = expandedModelIds.has(item.id);
        const placement = item.placement;

        let leftContentHtml = "";
        if (item.kind === "builtin") {
          const bm = item.raw || {};
          const ov = item.override || {};
          const ctxSpec = inferContextAndCompactSpec({
            id: bm.id,
            contextWindow: ov.contextWindow || bm.contextWindow,
            autoCompactLimit: ov.autoCompactLimit || bm.autoCompactLimit
          });
          const ctxWin = ctxSpec.contextWindow;
          const compactLim = ctxSpec.autoCompactLimit;
          const bmEffs = Array.isArray(ov.effortLevels) && ov.effortLevels.length > 0
            ? ov.effortLevels
            : Array.isArray(bm.supportedReasoningEfforts) && bm.supportedReasoningEfforts.length > 0
            ? bm.supportedReasoningEfforts
            : ["low", "medium", "high"];
          const rType = ov.reasoningType || "Adaptive";
          const effortSummary = formatReasoningSummary({ reasoningType: rType, effortLevels: bmEffs });
          const subLine = `${item.id} · Context: ${formatTokenShort(ctxWin)} (Compact: ${formatTokenShort(compactLim)}) · Reasoning: ${effortSummary} · Source: ChatGPT Sub`;
          leftContentHtml = `
            <div style="display: flex; flex-direction: column; min-width: 0; flex: 1; overflow: hidden; cursor: pointer;" data-lnc-action="toggle-expand" data-model-id="${escapeHtml(item.id)}">
              <div style="display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden;">
                <span data-lnc-row-title="${escapeHtml(item.id)}" style="font-size: 13px; color: var(--color-text-default, inherit); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  ${escapeHtml(item.displayName)}
                </span>
                <span class="lnc-codex-pill-builtin">Sub · Built-in</span>
              </div>
              <div data-lnc-row-subtitle="${escapeHtml(item.id)}" style="font-size: 11.5px; opacity: 0.55; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;">
                ${escapeHtml(subLine)}
              </div>
            </div>
          `;
        } else {
          const cm = item.raw;
          const testState = testStatusByModel[cm.id];
          const reasoningSummary = formatReasoningSummary(cm);
          const harnessLabel = getHarnessShortLabel(cm.behavesAs);
          const ctxSpec = inferContextAndCompactSpec(cm);
          const ctxWin = ctxSpec.contextWindow;
          const compactLim = ctxSpec.autoCompactLimit;
          const subLine = `${cm.id} · Context: ${formatTokenShort(ctxWin)} (Compact: ${formatTokenShort(compactLim)}) · Reasoning: ${reasoningSummary} · Template: ${harnessLabel}`;
          leftContentHtml = `
            <div style="display: flex; flex-direction: column; min-width: 0; flex: 1; overflow: hidden; cursor: pointer;" data-lnc-action="toggle-expand" data-model-id="${escapeHtml(cm.id)}">
              <div style="display: flex; align-items: center; gap: 8px; min-width: 0; overflow: hidden;">
                <span data-lnc-row-title="${escapeHtml(cm.id)}" style="font-size: 13px; color: var(--color-text-default, inherit); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  ${escapeHtml(item.displayName)}
                </span>
                <span class="lnc-codex-pill-custom">Custom · ${escapeHtml(item.shortProvider)}</span>
                ${
                  testState
                    ? `<span style="font-size: 11px; white-space: nowrap; color: ${
                        testState.ok
                          ? "#10b981"
                          : testState.testing
                          ? "var(--color-text-secondary, #888)"
                          : "#ef4444"
                      };">${escapeHtml(testState.text)}</span>`
                    : ""
                }
              </div>
              <div data-lnc-row-subtitle="${escapeHtml(cm.id)}" style="font-size: 11.5px; opacity: 0.55; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;">
                ${escapeHtml(subLine)}
              </div>
            </div>
          `;
        }

        let drawerHtml = "";
        const presets = [
          { label: "128k", ctx: 128000, compact: 115200 },
          { label: "200k", ctx: 200000, compact: 180000 },
          { label: "262k", ctx: 262144, compact: 235930 },
          { label: "272k", ctx: 272000, compact: 244800 },
          { label: "500k", ctx: 500000, compact: 450000 },
          { label: "1M", ctx: 1000000, compact: 900000 },
          { label: "1.05M", ctx: 1048576, compact: 943718 }
        ];
        if (isExpanded && item.kind === "builtin") {
          const bm = item.raw || {};
          const ov = item.override || {};
          const bmId = item.id;
          const ctxSpec = inferContextAndCompactSpec({
            id: bmId,
            contextWindow: ov.contextWindow || bm.contextWindow,
            autoCompactLimit: ov.autoCompactLimit || bm.autoCompactLimit
          });
          const ctxWin = ctxSpec.contextWindow;
          const compactLim = ctxSpec.autoCompactLimit;
          const effs = Array.isArray(ov.effortLevels) && ov.effortLevels.length > 0
            ? ov.effortLevels
            : Array.isArray(bm.supportedReasoningEfforts) && bm.supportedReasoningEfforts.length > 0
            ? bm.supportedReasoningEfforts
            : ["low", "medium", "high"];
          const isNone = ov.reasoningType === "none";

          const effortChipsHtml = [
            `<button type="button" class="lnc-codex-chip" data-lnc-bm-effort-none="${escapeHtml(bmId)}" data-active="${isNone}">None</button>`,
            ...EFFORT_ORDER.map(lvl => {
              const active = !isNone && effs.includes(lvl);
              return `<button type="button" class="lnc-codex-chip" data-lnc-bm-effort-toggle="${escapeHtml(bmId)}" data-level="${lvl}" data-active="${active}">${EFFORT_LABELS[lvl]}</button>`;
            })
          ].join("");

          const presetChipsHtml = presets
            .map(p => {
              const active = Number(ctxWin) === p.ctx && Number(compactLim) === p.compact;
              return `<button type="button" class="lnc-codex-chip cm-ctx-preset" data-lnc-bm-ctx-preset="${escapeHtml(bmId)}" data-ctx="${p.ctx}" data-compact="${p.compact}" data-active="${active}" title="${p.label} context / ${formatTokenShort(p.compact)} auto-compact">${p.label}</button>`;
            })
            .join("");

          drawerHtml = `
            <div class="lnc-codex-drawer" data-lnc-drawer-for="${escapeHtml(bmId)}">
              <div class="lnc-codex-drawer-row">
                <div class="lnc-codex-field" style="flex: 1 1 170px; min-width: 140px;">
                  <label class="lnc-codex-field-label">Model ID (Sub · Built-in)</label>
                  <input
                    type="text"
                    class="lnc-codex-input lnc-codex-mono"
                    value="${escapeHtml(bmId)}"
                    disabled
                    style="opacity: 0.7;"
                  />
                </div>
                <div class="lnc-codex-field" style="flex: 1 1 160px; min-width: 135px;">
                  <label class="lnc-codex-field-label">Display name</label>
                  <input
                    type="text"
                    class="lnc-codex-input"
                    id="lnc-drawer-bmdisp-${escapeHtml(bmId)}"
                    data-lnc-bm-display="${escapeHtml(bmId)}"
                    value="${escapeHtml(item.displayName)}"
                    placeholder="${escapeHtml(bm.label || bmId)}"
                  />
                </div>
                <div class="lnc-codex-field" style="width: 118px;">
                  <label class="lnc-codex-field-label" title="Max input context window in tokens (e.g. 200000, 272000, 372000, 1000000)">Context window</label>
                  <input
                    type="number"
                    step="1000"
                    min="8000"
                    class="lnc-codex-input lnc-codex-mono cm-context-win"
                    id="lnc-drawer-bmctx-${escapeHtml(bmId)}"
                    data-lnc-bm-ctx="${escapeHtml(bmId)}"
                    value="${ctxWin}"
                  />
                </div>
                <div class="lnc-codex-field" style="width: 118px;">
                  <label class="lnc-codex-field-label" title="Token threshold where conversation auto-compacts (~90% of context window)">Auto-compact</label>
                  <input
                    type="number"
                    step="1000"
                    min="4000"
                    class="lnc-codex-input lnc-codex-mono cm-compact-lim"
                    id="lnc-drawer-bmcompact-${escapeHtml(bmId)}"
                    data-lnc-bm-compact="${escapeHtml(bmId)}"
                    value="${compactLim}"
                  />
                </div>
              </div>
              <div class="lnc-codex-drawer-row" style="align-items: center; justify-content: space-between; padding-top: 2px;">
                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                  <span class="lnc-codex-field-label" style="margin-right: 2px;">Reasoning levels:</span>
                  <div class="lnc-codex-chips">
                    ${effortChipsHtml}
                  </div>
                </div>
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <span class="lnc-codex-field-label" style="margin-right: 2px;">Token presets:</span>
                  <div class="lnc-codex-chips">
                    ${presetChipsHtml}
                  </div>
                </div>
              </div>
            </div>
          `;
        } else if (isExpanded && item.kind === "custom") {
          const cm = item.raw;
          const idx = item.customIndex;
          const effs = Array.isArray(cm.effortLevels) ? cm.effortLevels : [];
          const isNone = cm.reasoningType === "none" || effs.length === 0;
          const currentTpl = TEMPLATE_OPTIONS.find(o => o.value === cm.behavesAs) || TEMPLATE_OPTIONS[0];
          const ctxSpec = inferContextAndCompactSpec(cm);
          const ctxWin = ctxSpec.contextWindow;
          const compactLim = ctxSpec.autoCompactLimit;

          const effortChipsHtml = [
            `<button type="button" class="lnc-codex-chip" data-lnc-effort-none="${idx}" data-active="${isNone}">None</button>`,
            ...EFFORT_ORDER.map(lvl => {
              const active = !isNone && effs.includes(lvl);
              return `<button type="button" class="lnc-codex-chip" data-lnc-effort-toggle="${idx}" data-level="${lvl}" data-active="${active}">${EFFORT_LABELS[lvl]}</button>`;
            })
          ].join("");

          const presetChipsHtml = presets
            .map(p => {
              const active = Number(ctxWin) === p.ctx && Number(compactLim) === p.compact;
              return `<button type="button" class="lnc-codex-chip cm-ctx-preset" data-lnc-ctx-preset="${idx}" data-ctx="${p.ctx}" data-compact="${p.compact}" data-active="${active}" title="${p.label} context / ${formatTokenShort(p.compact)} auto-compact">${p.label}</button>`;
            })
            .join("");

          drawerHtml = `
            <div class="lnc-codex-drawer" data-lnc-drawer-for="${escapeHtml(cm.id)}">
              <div class="lnc-codex-drawer-row">
                <div class="lnc-codex-field" style="flex: 1 1 170px; min-width: 140px;">
                  <label class="lnc-codex-field-label">Model ID (${escapeHtml(item.shortProvider)})</label>
                  <input
                    type="text"
                    class="lnc-codex-input lnc-codex-mono"
                    id="lnc-drawer-id-${idx}"
                    data-lnc-cm-id="${idx}"
                    value="${escapeHtml(cm.id)}"
                    placeholder="gpt-6.1-terra"
                  />
                </div>
                <div class="lnc-codex-field" style="flex: 1 1 160px; min-width: 135px;">
                  <label class="lnc-codex-field-label">Display name</label>
                  <input
                    type="text"
                    class="lnc-codex-input"
                    id="lnc-drawer-disp-${idx}"
                    data-lnc-cm-display="${idx}"
                    value="${escapeHtml(item.displayName)}"
                    placeholder="GPT 6.1 Terra"
                  />
                </div>
                <div class="lnc-codex-field">
                  <label class="lnc-codex-field-label">Harness / Base Profile</label>
                  <button
                    type="button"
                    class="lnc-codex-popover-trigger"
                    data-lnc-popover="harness"
                    data-cm-idx="${idx}"
                    style="width: 180px;"
                  >
                    <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(currentTpl.menuLabel)}</span>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.65; flex-shrink: 0;"><path d="M4 6l4 4 4-4"/></svg>
                  </button>
                </div>
                <div class="lnc-codex-field" style="width: 118px;">
                  <label class="lnc-codex-field-label" title="Max input context window in tokens (e.g. 200000, 272000, 372000, 1000000)">Context window</label>
                  <input
                    type="number"
                    step="1000"
                    min="8000"
                    class="lnc-codex-input lnc-codex-mono cm-context-win"
                    id="lnc-drawer-ctx-${idx}"
                    data-lnc-cm-ctx="${idx}"
                    value="${ctxWin}"
                  />
                </div>
                <div class="lnc-codex-field" style="width: 118px;">
                  <label class="lnc-codex-field-label" title="Token threshold where conversation auto-compacts (~90% of context window)">Auto-compact</label>
                  <input
                    type="number"
                    step="1000"
                    min="4000"
                    class="lnc-codex-input lnc-codex-mono cm-compact-lim"
                    id="lnc-drawer-compact-${idx}"
                    data-lnc-cm-compact="${idx}"
                    value="${compactLim}"
                  />
                </div>
                <div style="display: inline-flex; align-items: center; gap: 6px; padding-bottom: 1px;">
                  <button type="button" class="lnc-codex-btn" style="height: 28px; padding: 0 11px;" data-lnc-action="test-model" data-model-id="${escapeHtml(cm.id)}" data-prov-id="${escapeHtml(cm.providerId)}">
                    Test
                  </button>
                  <button type="button" class="lnc-codex-btn lnc-codex-btn-ghost" style="height: 28px; padding: 0 9px; color: #ef4444;" data-lnc-action="remove-model" data-cm-idx="${idx}">
                    Remove
                  </button>
                </div>
              </div>
              <div class="lnc-codex-drawer-row" style="align-items: center; justify-content: space-between; padding-top: 2px;">
                <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                  <span class="lnc-codex-field-label" style="margin-right: 2px;">Reasoning levels:</span>
                  <div class="lnc-codex-chips">
                    ${effortChipsHtml}
                  </div>
                </div>
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                  <span class="lnc-codex-field-label" style="margin-right: 2px;">Token presets:</span>
                  <div class="lnc-codex-chips">
                    ${presetChipsHtml}
                  </div>
                </div>
              </div>
            </div>
          `;
        }

        return `
          <div
            class="lnc-codex-item-wrap"
            draggable="true"
            data-lnc-unified-item="${escapeHtml(item.id)}"
            data-lnc-item-placement="${escapeHtml(placement)}"
          >
            <div class="lnc-codex-row">
              <!-- Left Column -->
              <div style="display: flex; align-items: center; gap: 9px; min-width: 0; flex: 1; overflow: hidden; padding-right: 8px;">
                <span class="lnc-codex-drag-handle" title="Drag to reorder">⋮⋮</span>
                <span class="lnc-codex-pos-badge" data-group="${escapeHtml(placement)}">${escapeHtml(item.posBadge)}</span>
                ${leftContentHtml}
              </div>

              <!-- Right Control Cluster -->
              <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0;">
                <button type="button" class="lnc-codex-btn" style="height: 24px; padding: 0 8px; font-size: 11.5px;" data-lnc-action="toggle-expand" data-model-id="${escapeHtml(item.id)}">
                  ${isExpanded ? "Close ▴" : "Configure ▾"}
                </button>
                <div style="display: inline-flex; align-items: center; gap: 2px;">
                  <button type="button" class="lnc-codex-btn lnc-codex-btn-icon" title="Move to #1 top of group" data-lnc-action="move-order" data-model-id="${escapeHtml(item.id)}" data-dir="top">⤒</button>
                  <button type="button" class="lnc-codex-btn lnc-codex-btn-icon" title="Move up" data-lnc-action="move-order" data-model-id="${escapeHtml(item.id)}" data-dir="up">↑</button>
                  <button type="button" class="lnc-codex-btn lnc-codex-btn-icon" title="Move down" data-lnc-action="move-order" data-model-id="${escapeHtml(item.id)}" data-dir="down">↓</button>
                </div>
                <div class="lnc-codex-seg" role="group">
                  <button type="button" class="lnc-codex-seg-btn" data-lnc-set-placement="${escapeHtml(item.id)}" data-kind="${item.kind}" data-vis="main" data-active="${placement === "main"}">Main</button>
                  <button type="button" class="lnc-codex-seg-btn" data-lnc-set-placement="${escapeHtml(item.id)}" data-kind="${item.kind}" data-vis="overflow" data-active="${placement === "overflow"}">More</button>
                  <button type="button" class="lnc-codex-seg-btn" data-lnc-set-placement="${escapeHtml(item.id)}" data-kind="${item.kind}" data-vis="hidden" data-active="${placement === "hidden"}">Hide</button>
                </div>
              </div>
            </div>
            ${drawerHtml}
          </div>
        `;
      })
      .join("");

    // Section 2: Provider Model Repository
    const allRepoModels = [];
    const fetchedByProvider = cfg.fetchedByProvider || {};
    let totalRepoCount = 0;
    for (const p of providers) {
      if (!p || p.enabled === false) continue;
      const bucket = fetchedByProvider[p.id];
      const list = (bucket && Array.isArray(bucket.models)) ? bucket.models : [];
      totalRepoCount += list.length;
      if (selectedRepoProvider !== "all" && selectedRepoProvider !== p.id) continue;
      for (const m of list) {
        allRepoModels.push({
          ...m,
          providerId: p.id,
          providerName: p.name
        });
      }
    }

    const q = repoSearchQuery.trim().toLowerCase();
    const filteredRepo = q
      ? allRepoModels.filter(m => m.id.toLowerCase().includes(q) || (m.providerName || "").toLowerCase().includes(q))
      : allRepoModels;

    const configuredById = new Map((cfg.models || []).map(m => [m.id, m]));
    const builtInById = new Map(((harnessState && harnessState.builtInModels) || []).map(b => [b.id, b]));
    const bVisMap = cfg.builtInVisibility || {};

    const repoRowsHtml = filteredRepo
      .slice(0, 250)
      .map(rm => {
        const existingCustom = configuredById.get(rm.id) || configuredById.get("cpa:" + rm.id);
        const existingBuiltIn = builtInById.get(rm.id);
        const isBuiltInVisible = existingBuiltIn && (bVisMap[rm.id] || existingBuiltIn.placement) !== "hidden";
        const ctxSpec = inferContextAndCompactSpec(rm);
        const effText =
          rm.reasoningType === "none" || !Array.isArray(rm.effortLevels) || rm.effortLevels.length === 0
            ? "none"
            : rm.effortLevels.map(x => EFFORT_LABELS[x] || x).join(" / ");
        let rightControls = "";
        if (existingCustom) {
          const pLabel = existingCustom.placement === "overflow" ? "More models" : existingCustom.placement === "hidden" ? "Hidden" : "Main List";
          rightControls = `<span style="font-size: 11.5px; color: var(--color-text-tertiary, #888); padding: 0 6px;">Added (${pLabel})</span>`;
        } else {
          const subBadge = isBuiltInVisible
            ? `<span class="lnc-codex-pill-builtin" title="Also available via ChatGPT Subscription">Sub Built-in</span>`
            : "";
          rightControls = `
            ${subBadge}
            <button type="button" class="lnc-codex-btn" style="height: 24px; padding: 0 8px; font-size: 11.5px;" data-lnc-action="add-repo-model" data-model-id="${escapeHtml(rm.id)}" data-prov-id="${escapeHtml(rm.providerId)}" data-placement="main">+ Main List</button>
            <button type="button" class="lnc-codex-btn" style="height: 24px; padding: 0 8px; font-size: 11.5px;" data-lnc-action="add-repo-model" data-model-id="${escapeHtml(rm.id)}" data-prov-id="${escapeHtml(rm.providerId)}" data-placement="overflow">+ More models</button>
          `;
        }
        return `
          <div class="lnc-codex-repo-row">
            <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; overflow: hidden;">
              <span class="lnc-codex-mono" style="color: var(--color-text-default, inherit); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(rm.id)}</span>
              <span style="font-size: 11.5px; color: var(--color-text-tertiary, #888); white-space: nowrap; flex-shrink: 0;">${escapeHtml( getShortProviderName(rm.providerName) )} · Context: ${formatTokenShort(ctxSpec.contextWindow)} (Compact: ${formatTokenShort(ctxSpec.autoCompactLimit)}) · ${escapeHtml(effText)}</span>
            </div>
            <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0;">
              ${rightControls}
            </div>
          </div>
        `;
      })
      .join("");

    let selectedProviderFilterLabel = `All providers (${totalRepoCount})`;
    if (selectedRepoProvider !== "all") {
      const p = providers.find(x => x && x.id === selectedRepoProvider);
      if (p) {
        const cnt = (fetchedByProvider[p.id] && fetchedByProvider[p.id].count) || 0;
        selectedProviderFilterLabel = `${p.name} (${cnt})`;
      }
    }

    return `
      <div class="lnc-codex-page-wrap">
        <header class="lnc-codex-page-header">
          <div>
            <h1 class="lnc-codex-page-title">Model Catalog</h1>
            <div class="lnc-codex-page-subtitle">
              Unified model order, placement, display names, and reasoning capabilities for Built-in Codex and Custom Provider models.
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <button type="button" class="lnc-codex-btn" data-lnc-action="fetch-all-providers" ${isBusy ? "disabled" : ""}>Refresh /v1/models</button>
          </div>
        </header>

        <!-- 4.1 Live Gateway Status Bar -->
        ${renderGatewayStatusBarHtml()}

        <div id="lnc-codex-status-text" style="font-size: 12px; min-height: 16px; color: ${
          statusBanner && statusBanner.isError ? "var(--color-text-danger, #ef4444)" : "var(--color-text-tertiary, #888)"
        };">${escapeHtml((statusBanner && statusBanner.text) || "")}</div>

        <!-- Area 1: Unified Horizontal Master List -->
        <section class="lnc-codex-section">
          <div class="lnc-codex-section-bar">
            <!-- Left: Segmented Filter -->
            <div class="lnc-codex-seg" role="tablist">
              <button type="button" class="lnc-codex-seg-btn" data-lnc-filter-tab="all" data-active="${activeCatalogFilter === "all"}">All (${countAll})</button>
              <button type="button" class="lnc-codex-seg-btn" data-lnc-filter-tab="main" data-active="${activeCatalogFilter === "main"}">Main List (${countMain})</button>
              <button type="button" class="lnc-codex-seg-btn" data-lnc-filter-tab="overflow" data-active="${activeCatalogFilter === "overflow"}">More models (${countMore})</button>
              <button type="button" class="lnc-codex-seg-btn" data-lnc-filter-tab="hidden" data-active="${activeCatalogFilter === "hidden"}">Hidden (${countHidden})</button>
            </div>

            <!-- Right: Quick Actions -->
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <button type="button" class="lnc-codex-btn lnc-codex-btn-primary" data-lnc-action="add-custom-model">+ Add custom model</button>
              <button type="button" class="lnc-codex-btn" data-lnc-action="group-order" data-order-mode="custom-first">Custom first</button>
              <button type="button" class="lnc-codex-btn" data-lnc-action="group-order" data-order-mode="builtin-first">Built-in first</button>
              <button type="button" class="lnc-codex-btn" data-lnc-action="keep-single-builtin">Keep 1 built-in</button>
              <button type="button" class="lnc-codex-btn" data-lnc-action="restore-builtins">Restore built-ins</button>
            </div>
          </div>

          <div class="lnc-codex-card" id="lnc-unified-master-list">
            ${
              masterRowsHtml ||
              `<div class="lnc-codex-row" style="color: var(--color-text-tertiary, #888);">No models in this filter view.</div>`
            }
          </div>
        </section>

        <!-- Area 2: Provider Model Repository (1-line horizontal list) -->
        <section class="lnc-codex-section">
          <div class="lnc-codex-section-bar">
            <div>
              <h2 class="lnc-codex-section-title">Provider Model Repository (${filteredRepo.length})</h2>
              <div class="lnc-codex-section-desc">
                Search models fetched from /v1/models and add them directly to Main List or More models.
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
              <button
                type="button"
                class="lnc-codex-popover-trigger"
                data-lnc-popover="repo-provider"
                style="width: 175px;"
              >
                <span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(selectedProviderFilterLabel)}</span>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.65; flex-shrink: 0;"><path d="M4 6l4 4 4-4"/></svg>
              </button>
              <input
                type="search"
                class="lnc-codex-input"
                id="lnc-codex-repo-search"
                value="${escapeHtml(repoSearchQuery)}"
                placeholder="Search models (gpt, claude, devin)..."
                style="width: 230px;"
              />
            </div>
          </div>
          <div class="lnc-codex-card">
            <div class="lnc-codex-repo-list">
              ${
                repoRowsHtml ||
                `<div class="lnc-codex-row" style="color: var(--color-text-tertiary, #888);">No fetched models match. Click "Refresh /v1/models" above to fetch provider models.</div>`
              }
            </div>
          </div>
        </section>
      </div>
    `;
  }

  function collectProvidersFromDom(panel) {
    if (!harnessState || !harnessState.config) return;
    const provs = harnessState.config.providers || [];
    provs.forEach((p, idx) => {
      const enEl = panel.querySelector(`[data-lnc-prov-enabled="${idx}"]`);
      const nameEl = panel.querySelector(`[data-lnc-prov-name="${idx}"]`);
      const urlEl = panel.querySelector(`[data-lnc-prov-url="${idx}"]`);
      const keyEl = panel.querySelector(`[data-lnc-prov-key="${idx}"]`);
      if (enEl) p.enabled = !!enEl.checked;
      if (nameEl) p.name = nameEl.value.trim() || p.name;
      if (urlEl) p.baseUrl = urlEl.value.trim() || p.baseUrl;
      if (keyEl) p.apiKey = keyEl.value.trim();
    });
  }

  function scheduleDebouncedSave() {
    rebuildOverflowSet();
    refreshLiveModelQueries();
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(async () => {
      saveDebounceTimer = null;
      if (!harnessState || !harnessState.config) return;
      suppressNextBroadcastRender = true;
      try {
        await callBridge("saveConfig", harnessState.config, true);
      } catch (_) {}
    }, 260);
  }

  function renderActiveSettingsPanel() {
    if (!activeSettingsTab) return;
    const container = getSettingsContentContainer();
    if (!container) return;

    Array.from(container.children).forEach(ch => {
      if (ch.id !== "lnc-codex-settings-panel") {
        ch.style.display = "none";
      }
    });

    let panel = document.getElementById("lnc-codex-settings-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "lnc-codex-settings-panel";
      panel.className = "flex h-full min-h-0 flex-col electron:bg-surface windows:rounded-tl-lg";
      container.appendChild(panel);
      bindPanelEvents(panel);
    }
    panel.style.display = "flex";
    const prevScroll = panel.scrollTop;
    const activeInputId = document.activeElement && document.activeElement.id;
    const selStart = document.activeElement && document.activeElement.selectionStart;

    panel.innerHTML =
      activeSettingsTab === "lnc-llm-providers" ? renderProvidersTabHtml() : renderCatalogTabHtml();
    panel.scrollTop = prevScroll;

    if (activeInputId) {
      const restored = document.getElementById(activeInputId);
      if (restored) {
        restored.focus();
        try {
          if (typeof selStart === "number") restored.setSelectionRange(selStart, selStart);
        } catch (_) {}
      }
    }
  }

  function moveModelInGroup(modelId, direction) {
    if (!harnessState || !harnessState.config) return;
    const allItems = buildUnifiedMasterItems();
    const target = allItems.find(x => x.id === modelId);
    if (!target) return;
    const groupItems = allItems.filter(x => x.placement === target.placement);
    const idxInGroup = groupItems.findIndex(x => x.id === modelId);
    if (idxInGroup === -1) return;

    const newGroupIds = groupItems.map(x => x.id);
    if (direction === "top") {
      if (idxInGroup === 0) return;
      newGroupIds.splice(idxInGroup, 1);
      newGroupIds.unshift(modelId);
    } else if (direction === "up") {
      if (idxInGroup === 0) return;
      const tmp = newGroupIds[idxInGroup - 1];
      newGroupIds[idxInGroup - 1] = modelId;
      newGroupIds[idxInGroup] = tmp;
    } else if (direction === "down") {
      if (idxInGroup >= newGroupIds.length - 1) return;
      const tmp = newGroupIds[idxInGroup + 1];
      newGroupIds[idxInGroup + 1] = modelId;
      newGroupIds[idxInGroup] = tmp;
    }

    const otherGroups = {
      main: allItems.filter(x => x.placement === "main").map(x => x.id),
      overflow: allItems.filter(x => x.placement === "overflow").map(x => x.id),
      hidden: allItems.filter(x => x.placement === "hidden").map(x => x.id)
    };
    otherGroups[target.placement] = newGroupIds;
    harnessState.config.unifiedModelOrder = [
      ...otherGroups.main,
      ...otherGroups.overflow,
      ...otherGroups.hidden
    ];
  }

  function bindPanelEvents(panel) {
    // Live input handling for Repo Search and Drawer Display Name / Model ID
    panel.addEventListener("input", ev => {
      const target = ev.target;
      if (!target) return;
      if (target.id === "lnc-codex-repo-search") {
        repoSearchQuery = target.value || "";
        renderActiveSettingsPanel();
        return;
      }
      const dispIdxAttr = target.getAttribute("data-lnc-cm-display");
      if (dispIdxAttr != null && harnessState && harnessState.config) {
        const idx = Number(dispIdxAttr);
        const cm = harnessState.config.models[idx];
        if (cm) {
          cm.displayName = target.value;
          const titleEl = panel.querySelector(`[data-lnc-row-title="${CSS.escape(cm.id)}"]`);
          if (titleEl) titleEl.textContent = target.value || cm.id;
          scheduleDebouncedSave();
        }
        return;
      }
      const idIdxAttr = target.getAttribute("data-lnc-cm-id");
      if (idIdxAttr != null && harnessState && harnessState.config) {
        const idx = Number(idIdxAttr);
        const cm = harnessState.config.models[idx];
        if (cm) {
          const oldId = cm.id;
          const newId = target.value.trim();
          if (newId && newId !== oldId) {
            cm.id = newId;
            if (expandedModelIds.has(oldId)) {
              expandedModelIds.delete(oldId);
              expandedModelIds.add(newId);
            }
            if (Array.isArray(harnessState.config.unifiedModelOrder)) {
              harnessState.config.unifiedModelOrder = harnessState.config.unifiedModelOrder.map(x => (x === oldId ? newId : x));
            }
            const subEl = panel.querySelector(`[data-lnc-row-subtitle="${CSS.escape(oldId)}"]`);
            if (subEl) {
              const ctxSpec = inferContextAndCompactSpec(cm);
              subEl.setAttribute("data-lnc-row-subtitle", newId);
              subEl.textContent = `${cm.id} · Context: ${formatTokenShort(ctxSpec.contextWindow)} (Compact: ${formatTokenShort(ctxSpec.autoCompactLimit)}) · Reasoning: ${formatReasoningSummary(cm)} · Template: ${getHarnessShortLabel(cm.behavesAs)}`;
            }
            const titleEl = panel.querySelector(`[data-lnc-row-title="${CSS.escape(oldId)}"]`);
            if (titleEl) titleEl.setAttribute("data-lnc-row-title", newId);
            scheduleDebouncedSave();
          }
        }
        return;
      }
      const ctxIdxAttr = target.getAttribute("data-lnc-cm-ctx");
      if (ctxIdxAttr != null && harnessState && harnessState.config) {
        const idx = Number(ctxIdxAttr);
        const cm = harnessState.config.models[idx];
        if (cm) {
          const cVal = Number(target.value) || 0;
          if (cVal > 0) {
            cm.contextWindow = cVal;
            const autoCompact = Math.round(cVal * 0.9);
            cm.autoCompactLimit = autoCompact;
            const compactInp = panel.querySelector(`[data-lnc-cm-compact="${idx}"]`);
            if (compactInp) compactInp.value = String(autoCompact);
            const subEl = panel.querySelector(`[data-lnc-row-subtitle="${CSS.escape(cm.id)}"]`);
            if (subEl) {
              subEl.textContent = `${cm.id} · Context: ${formatTokenShort(cm.contextWindow)} (Compact: ${formatTokenShort(cm.autoCompactLimit)}) · Reasoning: ${formatReasoningSummary(cm)} · Template: ${getHarnessShortLabel(cm.behavesAs)}`;
            }
            scheduleDebouncedSave();
          }
        }
        return;
      }
      const compactIdxAttr = target.getAttribute("data-lnc-cm-compact");
      if (compactIdxAttr != null && harnessState && harnessState.config) {
        const idx = Number(compactIdxAttr);
        const cm = harnessState.config.models[idx];
        if (cm) {
          const mVal = Number(target.value) || 0;
          if (mVal > 0) {
            cm.autoCompactLimit = mVal;
            const ctxSpec = inferContextAndCompactSpec(cm);
            const subEl = panel.querySelector(`[data-lnc-row-subtitle="${CSS.escape(cm.id)}"]`);
            if (subEl) {
              subEl.textContent = `${cm.id} · Context: ${formatTokenShort(ctxSpec.contextWindow)} (Compact: ${formatTokenShort(cm.autoCompactLimit)}) · Reasoning: ${formatReasoningSummary(cm)} · Template: ${getHarnessShortLabel(cm.behavesAs)}`;
            }
            scheduleDebouncedSave();
          }
        }
        return;
      }
      const bmDispId = target.getAttribute("data-lnc-bm-display");
      if (bmDispId && harnessState && harnessState.config) {
        harnessState.config.builtInOverrides = harnessState.config.builtInOverrides || {};
        const ov = (harnessState.config.builtInOverrides[bmDispId] = harnessState.config.builtInOverrides[bmDispId] || {});
        ov.displayName = target.value;
        const titleEl = panel.querySelector(`[data-lnc-row-title="${CSS.escape(bmDispId)}"]`);
        if (titleEl) titleEl.textContent = target.value || bmDispId;
        scheduleDebouncedSave();
        return;
      }
      const bmCtxId = target.getAttribute("data-lnc-bm-ctx");
      if (bmCtxId && harnessState && harnessState.config) {
        const cVal = Number(target.value) || 0;
        if (cVal > 0) {
          harnessState.config.builtInOverrides = harnessState.config.builtInOverrides || {};
          const ov = (harnessState.config.builtInOverrides[bmCtxId] = harnessState.config.builtInOverrides[bmCtxId] || {});
          ov.contextWindow = cVal;
          const autoCompact = Math.round(cVal * 0.9);
          ov.autoCompactLimit = autoCompact;
          const compactInp = panel.querySelector(`[data-lnc-bm-compact="${CSS.escape(bmCtxId)}"]`);
          if (compactInp) compactInp.value = String(autoCompact);
          const subEl = panel.querySelector(`[data-lnc-row-subtitle="${CSS.escape(bmCtxId)}"]`);
          if (subEl) {
            const bm = ((harnessState && harnessState.builtInModels) || []).find(b => b.id === bmCtxId) || {};
            const effs = Array.isArray(ov.effortLevels) && ov.effortLevels.length > 0 ? ov.effortLevels : (bm.supportedReasoningEfforts || ["low", "medium", "high"]);
            subEl.textContent = `${bmCtxId} · Context: ${formatTokenShort(cVal)} (Compact: ${formatTokenShort(autoCompact)}) · Reasoning: ${formatReasoningSummary({ reasoningType: ov.reasoningType || "Adaptive", effortLevels: effs })} · Source: ChatGPT Sub`;
          }
          scheduleDebouncedSave();
        }
        return;
      }
      const bmCompactId = target.getAttribute("data-lnc-bm-compact");
      if (bmCompactId && harnessState && harnessState.config) {
        const mVal = Number(target.value) || 0;
        if (mVal > 0) {
          harnessState.config.builtInOverrides = harnessState.config.builtInOverrides || {};
          const ov = (harnessState.config.builtInOverrides[bmCompactId] = harnessState.config.builtInOverrides[bmCompactId] || {});
          ov.autoCompactLimit = mVal;
          const bm = ((harnessState && harnessState.builtInModels) || []).find(b => b.id === bmCompactId) || {};
          const ctxSpec = inferContextAndCompactSpec({ id: bmCompactId, contextWindow: ov.contextWindow || bm.contextWindow, autoCompactLimit: mVal });
          const subEl = panel.querySelector(`[data-lnc-row-subtitle="${CSS.escape(bmCompactId)}"]`);
          if (subEl) {
            const effs = Array.isArray(ov.effortLevels) && ov.effortLevels.length > 0 ? ov.effortLevels : (bm.supportedReasoningEfforts || ["low", "medium", "high"]);
            subEl.textContent = `${bmCompactId} · Context: ${formatTokenShort(ctxSpec.contextWindow)} (Compact: ${formatTokenShort(mVal)}) · Reasoning: ${formatReasoningSummary({ reasoningType: ov.reasoningType || "Adaptive", effortLevels: effs })} · Source: ChatGPT Sub`;
          }
          scheduleDebouncedSave();
        }
        return;
      }
    });

    // Drag and Drop reordering on #lnc-unified-master-list
    panel.addEventListener("dragstart", ev => {
      const wrap = ev.target.closest("[data-lnc-unified-item]");
      if (!wrap) return;
      draggedModelId = wrap.getAttribute("data-lnc-unified-item");
      wrap.setAttribute("data-dragging", "true");
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = "move";
        ev.dataTransfer.setData("text/plain", draggedModelId || "");
      }
    });

    panel.addEventListener("dragend", () => {
      draggedModelId = null;
      panel.querySelectorAll("[data-dragging], [data-dragover]").forEach(el => {
        el.removeAttribute("data-dragging");
        el.removeAttribute("data-dragover");
      });
    });

    panel.addEventListener("dragover", ev => {
      if (!draggedModelId) return;
      const overWrap = ev.target.closest("[data-lnc-unified-item]");
      if (!overWrap) return;
      ev.preventDefault();
      panel.querySelectorAll("[data-dragover]").forEach(el => {
        if (el !== overWrap) el.removeAttribute("data-dragover");
      });
      overWrap.setAttribute("data-dragover", "true");
    });

    panel.addEventListener("drop", async ev => {
      if (!draggedModelId || !harnessState || !harnessState.config) return;
      const overWrap = ev.target.closest("[data-lnc-unified-item]");
      if (!overWrap) return;
      ev.preventDefault();
      const targetId = overWrap.getAttribute("data-lnc-unified-item");
      const targetPlacement = overWrap.getAttribute("data-lnc-item-placement") || "main";
      const sourceId = draggedModelId;
      draggedModelId = null;
      if (!targetId || targetId === sourceId) {
        renderActiveSettingsPanel();
        return;
      }
      // Update placement of sourceId if dropped into another placement group
      const builtInSlugs = new Set((harnessState.builtInModels || []).map(b => b.id));
      if (builtInSlugs.has(sourceId)) {
        harnessState.config.builtInVisibility[sourceId] = targetPlacement;
      } else {
        const cm = (harnessState.config.models || []).find(m => m.id === sourceId);
        if (cm) cm.placement = targetPlacement;
      }
      const order = ensureUnifiedOrderArray().filter(id => id !== sourceId);
      const targetIdx = order.indexOf(targetId);
      if (targetIdx !== -1) {
        order.splice(targetIdx, 0, sourceId);
      } else {
        order.push(sourceId);
      }
      harnessState.config.unifiedModelOrder = order;
      await callBridge("saveConfig", harnessState.config);
    });

    // Click handler for Custom Popovers, Actions, Segmented Controls, and Chips
    panel.addEventListener("click", async ev => {
      // 1. Custom Popover Triggers
      const popTrigger = ev.target.closest(".lnc-codex-popover-trigger");
      if (popTrigger && harnessState && harnessState.config) {
        ev.stopPropagation();
        const kind = popTrigger.getAttribute("data-lnc-popover");
        if (kind === "harness") {
          const idx = Number(popTrigger.getAttribute("data-cm-idx"));
          const cm = harnessState.config.models[idx];
          if (!cm) return;
          const opts = TEMPLATE_OPTIONS.map(o => ({ value: o.value, label: o.menuLabel }));
          openFloatingPopover(popTrigger, opts, cm.behavesAs || "gpt-6.1-sol", async val => {
            cm.behavesAs = val;
            await callBridge("saveConfig", harnessState.config);
          });
          return;
        }
        if (kind === "repo-provider") {
          const providers = (harnessState.config.providers || []).filter(p => p && p.enabled !== false);
          const fetchedByProvider = harnessState.config.fetchedByProvider || {};
          let total = 0;
          providers.forEach(p => {
            total += (fetchedByProvider[p.id] && fetchedByProvider[p.id].count) || 0;
          });
          const opts = [
            { value: "all", label: `All providers (${total})` },
            ...providers.map(p => ({
              value: p.id,
              label: `${p.name} (${(fetchedByProvider[p.id] && fetchedByProvider[p.id].count) || 0})`
            }))
          ];
          openFloatingPopover(popTrigger, opts, selectedRepoProvider, val => {
            selectedRepoProvider = val;
            renderActiveSettingsPanel();
          });
          return;
        }
      }

      // 2. Segmented Filter Tabs (All | Main List | More models | Hidden)
      const filterBtn = ev.target.closest("[data-lnc-filter-tab]");
      if (filterBtn) {
        activeCatalogFilter = filterBtn.getAttribute("data-lnc-filter-tab") || "all";
        renderActiveSettingsPanel();
        return;
      }

      // 3. Segmented Placement Buttons (Main | More | Hide)
      const placeBtn = ev.target.closest("[data-lnc-set-placement]");
      if (placeBtn && harnessState && harnessState.config) {
        const modelId = placeBtn.getAttribute("data-lnc-set-placement");
        const kind = placeBtn.getAttribute("data-kind");
        const vis = placeBtn.getAttribute("data-vis") || "main";
        if (kind === "builtin") {
          harnessState.config.builtInVisibility = harnessState.config.builtInVisibility || {};
          harnessState.config.builtInVisibility[modelId] = vis;
        } else {
          const cm = (harnessState.config.models || []).find(m => m.id === modelId);
          if (cm) cm.placement = vis;
        }
        await callBridge("saveConfig", harnessState.config);
        return;
      }

      // 4. Effort "None" chip
      const effNoneBtn = ev.target.closest("[data-lnc-effort-none]");
      if (effNoneBtn && harnessState && harnessState.config) {
        const idx = Number(effNoneBtn.getAttribute("data-lnc-effort-none"));
        const cm = harnessState.config.models[idx];
        if (cm) {
          cm.reasoningType = "none";
          cm.effortLevels = [];
          await callBridge("saveConfig", harnessState.config);
        }
        return;
      }

      // 5. Effort level toggle chip (Low | Medium | High | Extra | Max)
      const effToggleBtn = ev.target.closest("[data-lnc-effort-toggle]");
      if (effToggleBtn && harnessState && harnessState.config) {
        const idx = Number(effToggleBtn.getAttribute("data-lnc-effort-toggle"));
        const lvl = effToggleBtn.getAttribute("data-level");
        const cm = harnessState.config.models[idx];
        if (cm && lvl) {
          const current = new Set(cm.reasoningType === "none" ? [] : (cm.effortLevels || []));
          if (current.has(lvl)) {
            current.delete(lvl);
          } else {
            current.add(lvl);
          }
          const nextLevels = EFFORT_ORDER.filter(x => current.has(x));
          cm.effortLevels = nextLevels;
          cm.reasoningType = nextLevels.length > 0 ? "Adaptive" : "none";
          await callBridge("saveConfig", harnessState.config);
        }
        return;
      }

      // 5b. Token preset chip (128k | 200k | 272k | 372k | 1M)
      const ctxPresetBtn = ev.target.closest("[data-lnc-ctx-preset]");
      if (ctxPresetBtn && harnessState && harnessState.config) {
        const idx = Number(ctxPresetBtn.getAttribute("data-lnc-ctx-preset"));
        const cVal = Number(ctxPresetBtn.getAttribute("data-ctx")) || 272000;
        const mVal = Number(ctxPresetBtn.getAttribute("data-compact")) || 244800;
        const cm = harnessState.config.models[idx];
        if (cm) {
          cm.contextWindow = cVal;
          cm.autoCompactLimit = mVal;
          await callBridge("saveConfig", harnessState.config);
          setStatus(`Set ${cm.id} context window to ${formatTokenShort(cVal)} (auto-compact: ${formatTokenShort(mVal)}).`, false);
        }
        return;
      }

      // 5c. Built-in model drawer chips
      const bmEffNoneBtn = ev.target.closest("[data-lnc-bm-effort-none]");
      if (bmEffNoneBtn && harnessState && harnessState.config) {
        const bmId = bmEffNoneBtn.getAttribute("data-lnc-bm-effort-none");
        if (bmId) {
          harnessState.config.builtInOverrides = harnessState.config.builtInOverrides || {};
          const ov = (harnessState.config.builtInOverrides[bmId] = harnessState.config.builtInOverrides[bmId] || {});
          ov.reasoningType = "none";
          ov.effortLevels = [];
          await callBridge("saveConfig", harnessState.config);
        }
        return;
      }

      const bmEffToggleBtn = ev.target.closest("[data-lnc-bm-effort-toggle]");
      if (bmEffToggleBtn && harnessState && harnessState.config) {
        const bmId = bmEffToggleBtn.getAttribute("data-lnc-bm-effort-toggle");
        const lvl = bmEffToggleBtn.getAttribute("data-level");
        if (bmId && lvl) {
          harnessState.config.builtInOverrides = harnessState.config.builtInOverrides || {};
          const ov = (harnessState.config.builtInOverrides[bmId] = harnessState.config.builtInOverrides[bmId] || {});
          const bm = ((harnessState && harnessState.builtInModels) || []).find(b => b.id === bmId) || {};
          const baseEffs = Array.isArray(ov.effortLevels) && ov.effortLevels.length > 0
            ? ov.effortLevels
            : (bm.supportedReasoningEfforts || ["low", "medium", "high"]);
          const current = new Set(ov.reasoningType === "none" ? [] : baseEffs);
          if (current.has(lvl)) {
            current.delete(lvl);
          } else {
            current.add(lvl);
          }
          const nextLevels = EFFORT_ORDER.filter(x => current.has(x));
          ov.effortLevels = nextLevels;
          ov.reasoningType = nextLevels.length > 0 ? "Adaptive" : "none";
          await callBridge("saveConfig", harnessState.config);
        }
        return;
      }

      const bmCtxPresetBtn = ev.target.closest("[data-lnc-bm-ctx-preset]");
      if (bmCtxPresetBtn && harnessState && harnessState.config) {
        const bmId = bmCtxPresetBtn.getAttribute("data-lnc-bm-ctx-preset");
        const cVal = Number(bmCtxPresetBtn.getAttribute("data-ctx")) || 272000;
        const mVal = Number(bmCtxPresetBtn.getAttribute("data-compact")) || 244800;
        if (bmId) {
          harnessState.config.builtInOverrides = harnessState.config.builtInOverrides || {};
          const ov = (harnessState.config.builtInOverrides[bmId] = harnessState.config.builtInOverrides[bmId] || {});
          ov.contextWindow = cVal;
          ov.autoCompactLimit = mVal;
          await callBridge("saveConfig", harnessState.config);
          setStatus(`Set ${bmId} context window to ${formatTokenShort(cVal)} (auto-compact: ${formatTokenShort(mVal)}).`, false);
        }
        return;
      }

      // 6. Named Actions
      const actionBtn = ev.target.closest("[data-lnc-action]");
      if (!actionBtn || !harnessState || !harnessState.config) return;
      const action = actionBtn.getAttribute("data-lnc-action");

      if (action === "toggle-expand") {
        const modelId = actionBtn.getAttribute("data-model-id");
        if (modelId) {
          if (expandedModelIds.has(modelId)) {
            expandedModelIds.delete(modelId);
          } else {
            expandedModelIds.add(modelId);
          }
          renderActiveSettingsPanel();
        }
        return;
      }

      if (action === "move-order") {
        const modelId = actionBtn.getAttribute("data-model-id");
        const dir = actionBtn.getAttribute("data-dir");
        if (modelId && dir) {
          moveModelInGroup(modelId, dir);
          await callBridge("saveConfig", harnessState.config);
        }
        return;
      }

      if (action === "group-order") {
        const mode = actionBtn.getAttribute("data-order-mode");
        const builtInIds = ((harnessState && harnessState.builtInModels) || []).map(b => b.id);
        const customIds = (harnessState.config.models || []).map(m => m.id);
        const curOrder = ensureUnifiedOrderArray();
        const orderedCustom = curOrder.filter(id => customIds.includes(id));
        const orderedBuiltIn = curOrder.filter(id => builtInIds.includes(id));
        harnessState.config.unifiedModelOrder =
          mode === "custom-first"
            ? [...orderedCustom, ...orderedBuiltIn]
            : [...orderedBuiltIn, ...orderedCustom];
        await callBridge("saveConfig", harnessState.config);
        setStatus(mode === "custom-first" ? "Ordered Custom models first." : "Ordered Built-in models first.", false);
        return;
      }

      if (action === "add-custom-model") {
        const firstProv = (harnessState.config.providers || [])[0];
        const provId = firstProv ? firstProv.id : "cpa";
        const newId = "custom-model-" + ((harnessState.config.models || []).length + 1);
        const ctxSpec = inferContextAndCompactSpec(newId);
        const newModel = {
          id: newId,
          displayName: formatFriendlyName(newId),
          description: "",
          providerId: provId,
          behavesAs: "gpt-6.1-sol",
          placement: "main",
          enabled: true,
          reasoningType: "Adaptive",
          effortLevels: ["low", "medium", "high", "xhigh", "max"],
          contextWindow: ctxSpec.contextWindow,
          autoCompactLimit: ctxSpec.autoCompactLimit
        };
        harnessState.config.models = [newModel, ...(harnessState.config.models || [])];
        harnessState.config.unifiedModelOrder = [newId, ...ensureUnifiedOrderArray().filter(x => x !== newId)];
        expandedModelIds.add(newId);
        activeCatalogFilter = "all";
        await callBridge("saveConfig", harnessState.config);
        return;
      }

      if (action === "refresh-gateway-log") {
        await callBridge("refreshGatewayLog", {});
        setStatus("Gateway log refreshed.", false);
        return;
      }

      if (action === "goto-catalog") {
        openCustomSettingsTab("lnc-model-catalog");
        return;
      }

      if (action === "toggle-key") {
        const pid = actionBtn.getAttribute("data-prov-id");
        collectProvidersFromDom(panel);
        revealedApiKeys[pid] = !revealedApiKeys[pid];
        renderActiveSettingsPanel();
        return;
      }

      if (action === "add-provider") {
        collectProvidersFromDom(panel);
        const nextIdx = (harnessState.config.providers || []).length + 1;
        harnessState.config.providers.push({
          id: "prov-" + Date.now().toString(36),
          name: "Custom Provider " + nextIdx,
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          enabled: true
        });
        await callBridge("saveConfig", harnessState.config);
        setStatus("Added provider.", false);
        return;
      }

      if (action === "remove-provider") {
        collectProvidersFromDom(panel);
        const idx = Number(actionBtn.getAttribute("data-prov-idx"));
        if (harnessState.config.providers.length > 1) {
          harnessState.config.providers.splice(idx, 1);
          await callBridge("saveConfig", harnessState.config);
          setStatus("Removed provider.", false);
        }
        return;
      }

      if (action === "save-providers") {
        collectProvidersFromDom(panel);
        isBusy = true;
        renderActiveSettingsPanel();
        try {
          await callBridge("saveConfig", harnessState.config);
          setStatus("Saved provider settings and synchronized catalog.", false);
        } catch (e) {
          setStatus("Failed to save: " + String(e.message || e), true);
        } finally {
          isBusy = false;
          renderActiveSettingsPanel();
        }
        return;
      }

      if (action === "fetch-provider") {
        collectProvidersFromDom(panel);
        const pid = actionBtn.getAttribute("data-prov-id");
        isBusy = true;
        setStatus("Fetching /v1/models from provider...", false);
        renderActiveSettingsPanel();
        try {
          await callBridge("saveConfig", harnessState.config, true);
          await callBridge("fetchProviderModels", { providerId: pid });
          const cnt =
            harnessState.config.fetchedByProvider &&
            harnessState.config.fetchedByProvider[pid] &&
            harnessState.config.fetchedByProvider[pid].count;
          setStatus(`Fetched ${cnt || 0} models from ${pid}.`, false);
        } catch (e) {
          setStatus("Fetch error: " + String(e.message || e), true);
        } finally {
          isBusy = false;
          renderActiveSettingsPanel();
        }
        return;
      }

      if (action === "fetch-all-providers") {
        if (activeSettingsTab === "lnc-llm-providers") {
          collectProvidersFromDom(panel);
        }
        isBusy = true;
        setStatus("Fetching /v1/models from all enabled providers...", false);
        renderActiveSettingsPanel();
        try {
          if (activeSettingsTab === "lnc-llm-providers") {
            await callBridge("saveConfig", harnessState.config, true);
          }
          await callBridge("fetchAllModels", {});
          setStatus("Refreshed models from all enabled providers.", false);
        } catch (e) {
          setStatus("Fetch error: " + String(e.message || e), true);
        } finally {
          isBusy = false;
          renderActiveSettingsPanel();
        }
        return;
      }

      if (action === "keep-single-builtin") {
        await callBridge("keepSingleBuiltIn", { keepId: "gpt-6.1-sol" });
        setStatus("Kept GPT 6.1 Sol in Main List and hid remaining built-in models.", false);
        return;
      }

      if (action === "restore-builtins") {
        await callBridge("restoreBuiltIns", {});
        setStatus("Restored all built-in Codex models to Main List.", false);
        return;
      }

      if (action === "remove-model") {
        const idx = Number(actionBtn.getAttribute("data-cm-idx"));
        const removed = harnessState.config.models.splice(idx, 1)[0];
        if (removed && removed.id) {
          expandedModelIds.delete(removed.id);
          harnessState.config.unifiedModelOrder = ensureUnifiedOrderArray().filter(x => x !== removed.id);
        }
        await callBridge("saveConfig", harnessState.config);
        setStatus(`Removed ${removed ? removed.id : "model"} from catalog.`, false);
        return;
      }

      if (action === "test-model") {
        const modelId = actionBtn.getAttribute("data-model-id");
        const provId = actionBtn.getAttribute("data-prov-id");
        testStatusByModel[modelId] = { testing: true, ok: false, text: "Testing..." };
        renderActiveSettingsPanel();
        try {
          const res = await callBridge("testModel", { modelId, providerId: provId }, true);
          if (res && res.lastGatewayCall && harnessState) {
            harnessState.lastGatewayCall = res.lastGatewayCall;
          }
          if (res && res.ok) {
            testStatusByModel[modelId] = {
              testing: false,
              ok: true,
              text: `HTTP ${res.status || 200} · ${res.latencyMs}ms`
            };
          } else {
            testStatusByModel[modelId] = {
              testing: false,
              ok: false,
              text: `Failed (${(res && res.error) ? String(res.error).slice(0, 36) : "Error"})`
            };
          }
        } catch (e) {
          testStatusByModel[modelId] = {
            testing: false,
            ok: false,
            text: "Error"
          };
        }
        renderActiveSettingsPanel();
        return;
      }

      if (action === "add-repo-model") {
        const modelId = actionBtn.getAttribute("data-model-id");
        const provId = actionBtn.getAttribute("data-prov-id");
        const placement = actionBtn.getAttribute("data-placement") || "main";
        const bucket = harnessState.config.fetchedByProvider && harnessState.config.fetchedByProvider[provId];
        const repoEntry = bucket && Array.isArray(bucket.models) ? bucket.models.find(m => m.id === modelId) : null;
        const rType = repoEntry ? repoEntry.reasoningType : "Adaptive";
        const effLevels =
          rType === "none"
            ? []
            : ["low", "medium", "high", "xhigh", "max"];

        const builtIns = (harnessState && harnessState.builtInModels) || [];
        const bVis = harnessState.config.builtInVisibility || {};
        const matchingBuiltIn = builtIns.find(b => b.id === modelId);
        const isBuiltInVisible = matchingBuiltIn && (bVis[modelId] || matchingBuiltIn.placement) !== "hidden";

        const customId = isBuiltInVisible ? "cpa:" + modelId : modelId;
        const baseDisp = (repoEntry && repoEntry.displayName) || formatFriendlyName(modelId) || modelId;
        const customDisplayName = isBuiltInVisible ? `${baseDisp} (CPA)` : baseDisp;

        const ctxSpec = inferContextAndCompactSpec(repoEntry || modelId);
        harnessState.config.models = harnessState.config.models || [];
        harnessState.config.models.unshift({
          id: customId,
          displayName: customDisplayName,
          description: "",
          providerId: provId,
          behavesAs: "gpt-6.1-sol",
          placement,
          enabled: true,
          reasoningType: rType,
          effortLevels: effLevels,
          contextWindow: ctxSpec.contextWindow,
          autoCompactLimit: ctxSpec.autoCompactLimit
        });
        harnessState.config.unifiedModelOrder = [customId, ...ensureUnifiedOrderArray().filter(x => x !== customId)];
        expandedModelIds.add(customId);
        await callBridge("saveConfig", harnessState.config);
        setStatus(`Added ${customDisplayName} to ${placement === "overflow" ? "More models" : "Main List"} and opened Configure.`, false);
        return;
      }
    });
  }

  function ensureSettingsSidebarInjected() {
    const nav = document.querySelector('nav.sidebar-navigation[aria-label="Settings"], nav.sidebar-navigation');
    if (!nav) {
      if (activeSettingsTab) activeSettingsTab = null;
      return;
    }
    injectStyles();

    if (!nav.getAttribute("data-lnc-nav-bound")) {
      nav.setAttribute("data-lnc-nav-bound", "true");
      nav.addEventListener(
        "click",
        ev => {
          const btn = ev.target.closest("button[data-settings-panel-slug]");
          if (!btn) return;
          const slug = btn.getAttribute("data-settings-panel-slug");
          if (slug === "lnc-llm-providers" || slug === "lnc-model-catalog") {
            ev.preventDefault();
            ev.stopPropagation();
            openCustomSettingsTab(slug);
          } else if (activeSettingsTab) {
            closeCustomSettingsPanel();
          }
        },
        true
      );
    }

    if (nav.querySelector('button[data-settings-panel-slug="lnc-llm-providers"]')) {
      return;
    }

    const nativeBtn = nav.querySelector('button[data-settings-panel-slug]:not([data-lnc-sidebar-item])');
    const baseClass = nativeBtn
      ? nativeBtn.className
          .split(/\s+/)
          .filter(c => c !== "bg-primary-ghost-hover" && c !== "text-emphasis")
          .join(" ")
      : "group relative flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm select-none focus:outline-none text-foreground hover:bg-primary-ghost-hover";

    const items = [
      { slug: "lnc-llm-providers", label: "LLM Providers", icon: "providers" },
      { slug: "lnc-model-catalog", label: "Model Catalog", icon: "catalog" }
    ];

    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-settings-panel-slug", item.slug);
      btn.setAttribute("data-lnc-sidebar-item", "true");
      btn.className = baseClass;
      btn.innerHTML = `
        ${createSidebarSvg(item.icon)}
        <span class="min-w-0 flex-1 truncate" style="font-weight: 400 !important; white-space: nowrap !important;">${escapeHtml(item.label)}</span>
        <span class="lnc-codex-c-badge" title="Custom Harness">C</span>
      `;
      nav.appendChild(btn);
    }

    syncSidebarActiveHighlight(nav);

    if (harnessState && harnessState.config && harnessState.config.providers) {
      const firstProv = harnessState.config.providers.find(p => p && p.enabled !== false);
      const fetched = harnessState.config.fetchedByProvider || {};
      if (firstProv && !fetched[firstProv.id]) {
        callBridge("fetchProviderModels", { providerId: firstProv.id }, true).catch(() => {});
      }
    }
  }

  const observer = new MutationObserver(() => {
    ensureSettingsSidebarInjected();
  });

  function startObserver() {
    if (document.body) {
      ensureSettingsSidebarInjected();
      observer.observe(document.body, { childList: true, subtree: true });
    } else {
      window.addEventListener("DOMContentLoaded", () => {
        ensureSettingsSidebarInjected();
        observer.observe(document.body, { childList: true, subtree: true });
      });
    }
  }

  startObserver();

  if (!harnessState) {
    callBridge("getState", {}, true).catch(() => {});
  }
})();
"""


def patch_early_bootstrap(text: str) -> tuple[str, int]:
    owl_old = "resolve(){let e=process.env.BUILD_FLAVOR,"
    owl_new = 'resolve(){let e="owl"===process.env.BUILD_FLAVOR?"internal-alpha":process.env.BUILD_FLAVOR,'
    if owl_old in text and owl_new not in text:
        text = text.replace(owl_old, owl_new, 1)
    if PATCH_MARKER in text:
        idx = text.index(PATCH_MARKER)
        return text[:idx].rstrip() + "\n" + MAIN_HARNESS_JS.lstrip(), 1
    return text.rstrip() + "\n" + MAIN_HARNESS_JS.lstrip(), 1


def patch_preload(text: str) -> tuple[str, int]:
    if PRELOAD_MARKER in text:
        idx = text.index(PRELOAD_MARKER)
        return text[:idx].rstrip() + "\n" + PRELOAD_BRIDGE_JS.lstrip(), 1
    return text.rstrip() + "\n" + PRELOAD_BRIDGE_JS.lstrip(), 1


def patch_app_initial(text: str) -> tuple[str, int]:
    count = 0

    qri_old = ",{get:u,queryClient:d,scope:f})=>{"
    qri_new = ",{get:u,queryClient:d,scope:f})=>{/*LNC_CODEX_INIT_HOOK_V1*/typeof window<`u`&&(window.__LNC_CODEX_QUERY_CLIENT__=d,window.__LNC_CODEX_SCOPE__=f);"
    qri_rspack_re = re.compile(
        r"(?P<head>function(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?\("
        r"\{scope:(?P<scope>[A-Za-z_$][A-Za-z0-9_$]*),queryClient:(?P<qc>[A-Za-z_$][A-Za-z0-9_$]*),"
        r"hostId:[A-Za-z_$][A-Za-z0-9_$]*,cwd:[A-Za-z_$][A-Za-z0-9_$]*,enabled:[A-Za-z_$][A-Za-z0-9_$]*\}\)\{)"
    )
    if INIT_HOOK_MARKER not in text:
        if qri_old in text:
            text = text.replace(qri_old, qri_new, 1)
            count += 1
        else:
            text, n_qri = qri_rspack_re.subn(
                lambda m: (
                    f"{m.group('head')}/*LNC_CODEX_INIT_HOOK_V1*/"
                    f"typeof window<`u`&&(window.__LNC_CODEX_QUERY_CLIENT__={m.group('qc')},"
                    f"window.__LNC_CODEX_SCOPE__={m.group('scope')});"
                ),
                text,
                count=1,
            )
            if n_qri == 0:
                raise RuntimeError("Could not find qRi factory signature in app-initial bundle")
            count += n_qri

    tri_old = (
        "function TRi({additionalAvailableModels:e,apiKeyDaybreakSupported:t=!1,authMethod:n,"
        "availableModels:r,defaultModel:i,enabledReasoningEfforts:a,hasConfiguredModelCatalog:o,"
        "includeUltraReasoningEffort:s,isCustomModelProvider:c=!1,models:l,useHiddenModels:u}){"
    )
    tri_new = (
        tri_old
        + "l=typeof window<`u`&&window.__LNC_CODEX_TRANSFORM_MODELS__?window.__LNC_CODEX_TRANSFORM_MODELS__(l):l;"
    )
    tri_rspack_old = (
        "a:function({additionalAvailableModels:e,apiKeyDaybreakSupported:t=!1,authMethod:n,"
        "availableModels:i,defaultModel:a,enabledReasoningEfforts:s,hasConfiguredModelCatalog:o,"
        "includeUltraReasoningEffort:l,isCustomModelProvider:u=!1,models:d,useHiddenModels:c}){"
    )
    tri_rspack_new = (
        tri_rspack_old
        + "d=typeof window<`u`&&window.__LNC_CODEX_TRANSFORM_MODELS__?window.__LNC_CODEX_TRANSFORM_MODELS__(d):d;"
    )
    if "window.__LNC_CODEX_TRANSFORM_MODELS__" not in text.split(INIT_UI_MARKER)[0]:
        if tri_old in text:
            text = text.replace(tri_old, tri_new, 1)
            count += 1
        elif tri_rspack_old in text:
            text = text.replace(tri_rspack_old, tri_rspack_new, 1)
            count += 1
        else:
            raise RuntimeError("Could not find TRi signature in app-initial bundle")

    effort_old = ".filter(({reasoningEffort:e})=>bte(e)&&a.has(e))"
    effort_new = ".filter(({reasoningEffort:e})=>bte(e)&&(i.__lncCustomEfforts||a.has(e)))"
    effort_rspack_old = ".filter(({reasoningEffort:e})=>(0,r.eE)(e)&&s.has(e))"
    effort_rspack_new = ".filter(({reasoningEffort:e})=>(0,r.eE)(e)&&(a.__lncCustomEfforts||s.has(e)))"
    if "__lncCustomEfforts||" not in text.split(INIT_UI_MARKER)[0]:
        if effort_old in text:
            text = text.replace(effort_old, effort_new, 1)
            count += 1
        elif effort_rspack_old in text:
            text = text.replace(effort_rspack_old, effort_rspack_new, 1)
            count += 1
        else:
            raise RuntimeError("Could not find TRi reasoningEffort filter in app-initial bundle")

    tok_old = 'tokenUsageInfo:e=>e?.resumeState==="resumed"?e.latestTokenUsageInfo:null'
    tok_new = (
        'tokenUsageInfo:e=>e?.resumeState==="resumed"'
        "?(typeof window<`u`&&window.__LNC_CODEX_RESOLVE_TOKEN_USAGE__"
        "?window.__LNC_CODEX_RESOLVE_TOKEN_USAGE__(e):e.latestTokenUsageInfo):null"
    )
    if "__LNC_CODEX_RESOLVE_TOKEN_USAGE__" not in text.split(INIT_UI_MARKER)[0]:
        if tok_old in text:
            text = text.replace(tok_old, tok_new, 1)
            count += 1

    conv_re = re.compile(
        r"e\.latestCollaborationMode=o,e\.cwd=t\.cwd\?\?e\.cwd,(?P<fn>[A-Za-z_$][A-Za-z0-9_$]*)\(e,l,o\.settings\.model\)\}"
    )
    if "__LNC_CODEX_APPLY_CONV_MODEL_CTX__" not in text.split(INIT_UI_MARKER)[0]:
        text, n_conv = conv_re.subn(
            lambda m: (
                "e.latestCollaborationMode=o,e.cwd=t.cwd??e.cwd,"
                "typeof window<`u`&&window.__LNC_CODEX_APPLY_CONV_MODEL_CTX__"
                "&&window.__LNC_CODEX_APPLY_CONV_MODEL_CTX__(e,o?.settings?.model??e.latestModel),"
                f"{m.group('fn')}(e,l,o.settings.model)}}"
            ),
            text,
            count=1,
        )
        count += n_conv

    if INIT_UI_MARKER in text:
        idx = text.index(INIT_UI_MARKER)
        text = text[:idx].rstrip() + "\n" + RENDERER_UI_JS.lstrip()
        count += 1
    else:
        text = text.rstrip() + "\n" + RENDERER_UI_JS.lstrip()
        count += 1

    return text, count


def patch_app_shared(text: str) -> tuple[str, int]:
    count = 0
    if SHARED_HOOK_MARKER not in text:
        old = (
            "async sendRequest(e,t,n){this.assertActive();"
            "let r=await this.requestClient.sendRequest(e,t,n);"
            "return(e===`plugin/install`||e===`plugin/uninstall`)&&(this.mcpServerStatusPromises=new Map),r}"
        )
        new = (
            "async sendRequest(e,t,n){/*LNC_CODEX_SHARED_HOOK_V1*/this.assertActive();"
            "typeof window<`u`&&(window.__LNC_CODEX_APP_SERVER_MANAGER__=this);"
            "e===`config/batchWrite`&&typeof window<`u`&&window.__LNC_CODEX_REWRITE_BATCH_WRITE__&&(t=window.__LNC_CODEX_REWRITE_BATCH_WRITE__(t));"
            "let r=await window.__LNC_CODEX_RAW_REQ__?await this.requestClient.sendRequest(e,t,n):await this.requestClient.sendRequest(e,t,n);"
            "return e===`model/list`&&typeof window<`u`&&window.__LNC_CODEX_INTERCEPT_MODEL_LIST__&&(r=await window.__LNC_CODEX_INTERCEPT_MODEL_LIST__(r)),"
            "(e===`plugin/install`||e===`plugin/uninstall`)&&(this.mcpServerStatusPromises=new Map),r}"
        )
        old_rspack = "async sendRequest(e,t,n){this.assertActive();let r=await this.requestClient.sendRequest(e,t,n).catch("
        new_rspack = (
            "async sendRequest(e,t,n){/*LNC_CODEX_SHARED_HOOK_V1*/this.assertActive();"
            "typeof window<`u`&&(window.__LNC_CODEX_APP_SERVER_MANAGER__=this);"
            "e===`config/batchWrite`&&typeof window<`u`&&window.__LNC_CODEX_REWRITE_BATCH_WRITE__&&(t=window.__LNC_CODEX_REWRITE_BATCH_WRITE__(t));"
            "let r=await (async()=>{let _r=await this.requestClient.sendRequest(e,t,n);"
            "return e===`model/list`&&typeof window<`u`&&window.__LNC_CODEX_INTERCEPT_MODEL_LIST__?await window.__LNC_CODEX_INTERCEPT_MODEL_LIST__(_r):_r})().catch("
        )
        old_rspack_4arg = (
            "async sendRequest(e,t,n,r){this.assertActive();"
            "let i=null==r?this.requestClient.sendRequest(e,t,n):this.requestClient.sendRequest(e,t,n,r),"
            "a=await i.catch("
        )
        new_rspack_4arg = (
            "async sendRequest(e,t,n,r){/*LNC_CODEX_SHARED_HOOK_V1*/this.assertActive();"
            "typeof window<`u`&&(window.__LNC_CODEX_APP_SERVER_MANAGER__=this);"
            "e===`config/batchWrite`&&typeof window<`u`&&window.__LNC_CODEX_REWRITE_BATCH_WRITE__&&(t=window.__LNC_CODEX_REWRITE_BATCH_WRITE__(t));"
            "let i=(async()=>{let _r=await(null==r?this.requestClient.sendRequest(e,t,n):this.requestClient.sendRequest(e,t,n,r));"
            "return e===`model/list`&&typeof window<`u`&&window.__LNC_CODEX_INTERCEPT_MODEL_LIST__?await window.__LNC_CODEX_INTERCEPT_MODEL_LIST__(_r):_r})(),"
            "a=await i.catch("
        )
        if old in text:
            text = text.replace(old, new, 1)
            count += 1
        elif old_rspack in text:
            text = text.replace(old_rspack, new_rspack, 1)
            count += 1
        elif old_rspack_4arg in text:
            text = text.replace(old_rspack_4arg, new_rspack_4arg, 1)
            count += 1
        else:
            raise RuntimeError("Could not find AppServerManager.sendRequest in app-shared bundle")
    elif "window.__LNC_CODEX_APP_SERVER_MANAGER__=this" not in text.split(INIT_UI_MARKER)[0]:
        text = text.replace(
            "/*LNC_CODEX_SHARED_HOOK_V1*/this.assertActive();",
            "/*LNC_CODEX_SHARED_HOOK_V1*/this.assertActive();typeof window<`u`&&(window.__LNC_CODEX_APP_SERVER_MANAGER__=this);",
            1,
        )
        count += 1
    if INIT_UI_MARKER in text:
        idx = text.index(INIT_UI_MARKER)
        text = text[:idx].rstrip() + "\n" + RENDERER_UI_JS.lstrip()
        count += 1
    else:
        text = text.rstrip() + "\n" + RENDERER_UI_JS.lstrip()
        count += 1
    return text, count


def patch_app_primary(text: str) -> tuple[str, int]:
    old_bad_rspack = "?window.__LNC_CODEX_RENDER_PICKER_OPTIONS__(eo.options,e,u.ms,r):eo.options.map(e)"
    new_good_rspack = "?window.__LNC_CODEX_RENDER_PICKER_OPTIONS__(eo.options,e,r,u.ms):eo.options.map(e)"
    if old_bad_rspack in text:
        return text.replace(old_bad_rspack, new_good_rspack, 1), 1
    if PRIMARY_HOOK_MARKER in text:
        return text, 0
    old = "He=c.options.map(e)"
    new = (
        "He=/*LNC_CODEX_PRIMARY_HOOK_V1*/typeof window<`u`&&window.__LNC_CODEX_RENDER_PICKER_OPTIONS__"
        "?window.__LNC_CODEX_RENDER_PICKER_OPTIONS__(c.options,e,CU,mh):c.options.map(e)"
    )
    old_rspack = "B=eo.options.map(e)"
    new_rspack = (
        "B=/*LNC_CODEX_PRIMARY_HOOK_V1*/typeof window<`u`&&window.__LNC_CODEX_RENDER_PICKER_OPTIONS__"
        "?window.__LNC_CODEX_RENDER_PICKER_OPTIONS__(eo.options,e,r,u.ms):eo.options.map(e)"
    )
    if old in text:
        return text.replace(old, new, 1), 1
    if old_rspack in text:
        return text.replace(old_rspack, new_rspack, 1), 1
    rspack_261106_re = re.compile(
        r"for\(let (?P<it>[A-Za-z_$][A-Za-z0-9_$]*) of\("
        r"(?P<main>[A-Za-z_$][A-Za-z0-9_$]*)=\[\],"
        r"(?P<older>[A-Za-z_$][A-Za-z0-9_$]*)=\[\],"
        r"(?P<holder>[A-Za-z_$][A-Za-z0-9_$]*)\.options\)\)"
        r'\("older"===(?P=it)\.group\?(?P=older):(?P=main)\)\.push\('
        r"(?P<item_expr>\(0,(?P<jsx>[A-Za-z_$][A-Za-z0-9_$]*)\.jsx\)\("
        r"(?P<menu>[A-Za-z_$][A-Za-z0-9_$]*\.[A-Za-z_$][A-Za-z0-9_$]*)\.Item,\{[\s\S]{0,1600}?\},(?P=it)\.id\))\);"
        r"(?P<pre>[A-Za-z_$][A-Za-z0-9_$]*)=(?P=main)\.splice\(0,(?P=holder)\.defaultOption\?\.index\?\?0\)"
    )
    m = rspack_261106_re.search(text)
    if m:
        it = m.group("it")
        main_v = m.group("main")
        older_v = m.group("older")
        holder_v = m.group("holder")
        item_expr = m.group("item_expr")
        jsx_v = m.group("jsx")
        menu_v = m.group("menu")
        pre_v = m.group("pre")
        repl = (
            f"{main_v}=[],{older_v}=[],"
            f"/*LNC_CODEX_PRIMARY_HOOK_V1*/typeof window<`u`&&window.__LNC_CODEX_RENDER_PICKER_OPTIONS__"
            f"?({pre_v}=[],{main_v}=window.__LNC_CODEX_RENDER_PICKER_OPTIONS__({holder_v}.options,({it})=>{item_expr},{jsx_v},{menu_v}))"
            f":({holder_v}.options.forEach(({it})=>{{(\"older\"==={it}.group?{older_v}:{main_v}).push({item_expr})}}),"
            f"{pre_v}={main_v}.splice(0,{holder_v}.defaultOption?.index??0))"
        )
        return text[: m.start()] + repl + text[m.end() :], 1
    raise RuntimeError("Could not find options.map(e) in app-primary bundle")


def _scan_asar_targets(asar: Path, targets: dict, archive_map: dict):
    header, payload_start = read_header(asar)
    archive_map[asar] = (header, payload_start)
    async_candidates = []
    for path, meta in walk(header):
        if "offset" not in meta:
            continue
        if path == ".vite/build/early-bootstrap.js":
            targets["early_bootstrap"] = (asar, path, meta, extract(asar, payload_start, meta).decode("utf-8", "replace"))
        elif path == ".vite/build/preload.js":
            targets["preload"] = (asar, path, meta, extract(asar, payload_start, meta).decode("utf-8", "replace"))
        elif path.startswith("webview/assets/app-initial-") and path.endswith(".js"):
            targets["app_initial"] = (asar, path, meta, extract(asar, payload_start, meta).decode("utf-8", "replace"))
        elif path.startswith("webview/assets/app-shared-") and path.endswith(".js"):
            targets["app_shared"] = (asar, path, meta, extract(asar, payload_start, meta).decode("utf-8", "replace"))
        elif path.startswith("webview/assets/app-primary-") and path.endswith(".js"):
            targets["app_primary"] = (asar, path, meta, extract(asar, payload_start, meta).decode("utf-8", "replace"))
        elif path.startswith("webview/assets/async/") and path.endswith(".js"):
            async_candidates.append((path, meta))

    if not all(k in targets for k in ("app_initial", "app_shared", "app_primary")):
        for path, meta in async_candidates:
            txt = extract(asar, payload_start, meta).decode("utf-8", "replace")
            if ("Xvtr(" in txt or "Xvtr:(" in txt) and "this.requestClient.sendRequest(" in txt:
                targets.setdefault("app_initial", (asar, path, meta, txt))
                targets.setdefault("app_shared", (asar, path, meta, txt))
            if (
                'id:"composer.modelPicker.modelList.heading"' in txt
                or "id:`composer.modelPicker.modelList.heading`" in txt
            ) and (
                ".options.map(" in txt
                or ".defaultOption?.index??0)" in txt
                or PRIMARY_HOOK_MARKER in txt
            ):
                targets.setdefault("app_primary", (asar, path, meta, txt))


def find_targets(asar_or_app_dir: Path):
    base = Path(asar_or_app_dir)
    if base.is_dir():
        asars = [p for p in (base / "resources" / "app.asar", base / "resources" / "webview.asar") if p.exists()]
    else:
        sibling_wv = base.with_name("webview.asar")
        asars = [base] + ([sibling_wv] if base.name == "app.asar" and sibling_wv.exists() else [])
    targets: dict = {}
    archive_map: dict = {}
    for a_path in asars:
        _scan_asar_targets(a_path, targets, archive_map)
    first_header, first_ps = archive_map[asars[0]] if asars else ({}, 0)
    simple_targets = {k: (path, meta, txt) for k, (_a, path, meta, txt) in targets.items()}
    return first_header, first_ps, simple_targets, targets, archive_map


def verify(asar_or_app_dir: Path):
    _h, _ps, targets, _full, _amap = find_targets(asar_or_app_dir)
    required = [
        ("early_bootstrap", PATCH_MARKER),
        ("preload", PRELOAD_MARKER),
        ("app_initial", INIT_HOOK_MARKER),
        ("app_initial", INIT_UI_MARKER),
        ("app_shared", SHARED_HOOK_MARKER),
        ("app_primary", PRIMARY_HOOK_MARKER),
    ]
    verified = []
    for key, marker in required:
        if key not in targets:
            raise SystemExit(f"Verification failed: target {key} missing from app.asar/webview.asar")
        path, _meta, text = targets[key]
        if marker not in text:
            raise SystemExit(f"Verification failed: marker {marker} missing from {path}")
        verified.append(path)
    return sorted(set(verified))


def status(app_dir: Path) -> dict:
    asar = Path(app_dir) / "resources" / "app.asar"
    out = {
        "marker_paths": [],
        "missing_markers": [],
    }
    if not asar.exists():
        out["missing_markers"].append("resources/app.asar missing")
        return out
    _h, _ps, targets, _full, _amap = find_targets(Path(app_dir))
    required = [
        ("early_bootstrap", PATCH_MARKER),
        ("preload", PRELOAD_MARKER),
        ("app_initial", INIT_HOOK_MARKER),
        ("app_initial", INIT_UI_MARKER),
        ("app_shared", SHARED_HOOK_MARKER),
        ("app_primary", PRIMARY_HOOK_MARKER),
    ]
    seen_paths = set()
    for key, marker in required:
        if key not in targets:
            out["missing_markers"].append(f"{key}:{marker}")
            continue
        path, _meta, text = targets[key]
        if marker in text:
            seen_paths.add(path)
        else:
            out["missing_markers"].append(f"{path}:{marker}")
    out["marker_paths"] = sorted(seen_paths)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--app-dir", required=True, help="Codex install dir (contains resources/app.asar)")
    parser.add_argument("--no-backup", action="store_true")
    args = parser.parse_args()

    app_dir = Path(args.app_dir).resolve()
    asar = app_dir / "resources" / "app.asar"
    if not asar.exists():
        raise SystemExit(f"Missing ASAR: {asar}")

    _h, _ps, _simple, full_targets, archive_map = find_targets(app_dir)
    for req in ("early_bootstrap", "preload", "app_initial", "app_shared", "app_primary"):
        if req not in full_targets:
            raise SystemExit(f"Missing required bundle target `{req}` in {app_dir / 'resources'}")

    patched_by_archive: dict[Path, dict[str, bytes]] = {}
    cur_text_by_key: dict[tuple[Path, str], str] = {}
    counts: dict[str, int] = {}

    for key, fn in [
        ("early_bootstrap", patch_early_bootstrap),
        ("preload", patch_preload),
        ("app_initial", patch_app_initial),
        ("app_shared", patch_app_shared),
        ("app_primary", patch_app_primary),
    ]:
        target_asar, path, _meta, orig_text = full_targets[key]
        base_text = cur_text_by_key.get((target_asar, path), orig_text)
        new_text, c = fn(base_text)
        cur_text_by_key[(target_asar, path)] = new_text
        if new_text != orig_text:
            patched_by_archive.setdefault(target_asar, {})[path] = new_text.encode("utf-8")
            counts[path] = counts.get(path, 0) + c

    all_patched = []
    for target_asar, patched_by_path in patched_by_archive.items():
        all_patched.extend(patched_by_path.keys())
        if not args.no_backup:
            backup = target_asar.with_name(f"{target_asar.name}.bak-before-builtin-llm-harness")
            if not backup.exists():
                shutil.copy2(target_asar, backup)
        header, payload_start = archive_map[target_asar]
        repack(target_asar, header, payload_start, patched_by_path)

    marker_paths = verify(app_dir)
    print(
        json.dumps(
            {
                "status": "patched" if all_patched else "already_patched",
                "asar": str(asar),
                "patched": sorted(set(all_patched)),
                "replacement_counts": counts,
                "marker_paths": marker_paths,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
