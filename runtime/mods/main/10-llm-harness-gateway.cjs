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
  const LIVE_SUB_SNAPSHOT_PATH = path.join(CODEX_DIR, "live_upstream_sub_models.json");
  const CONFIG_TOML_PATH = path.join(CODEX_DIR, "config.toml");
  const AUTH_JSON_PATH = path.join(CODEX_DIR, "auth.json");
  const NEW_BADGE_TTL_MS = 72 * 3600 * 1000;

  function hasActiveSubscriptionLogin() {
    try {
      const auth = readJsonSafe(AUTH_JSON_PATH);
      if (!auth || typeof auth !== "object") return false;
      return Boolean(
        (auth.tokens && (auth.tokens.access_token || auth.tokens.id_token)) ||
        auth.access_token ||
        auth.id_token ||
        auth.auth_mode === "chatgpt"
      );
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
    "gpt-6.2-sol": { label: "GPT 6.2 Sol", description: "Latest flagship frontier agentic coding model" },
    "gpt-6.2-astra": { label: "GPT 6.2 Astra", description: "Latest flagship frontier reasoning model" },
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
      qwen4: "Qwen 4",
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
    max: "Maximum reasoning depth for the hardest problems",
    ultra: "Ultra reasoning depth for multi-step architectural tasks",
    persistent: "Keep working autonomously on long-running tasks"
  };

  const VALID_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

  function promoteUniversalHighEfforts(efforts) {
    if (!Array.isArray(efforts) || efforts.length === 0) return [];
    const out = efforts.filter(x => VALID_EFFORTS.includes(x));
    if (out.length === 0) return [];
    if (out.includes("xhigh") && !out.includes("max")) out.push("max");
    if ((out.includes("high") || out.includes("xhigh") || out.includes("max")) && !out.includes("ultra")) {
      out.push("ultra");
    }
    if (!out.includes("persistent")) {
      out.push("persistent");
    }
    return VALID_EFFORTS.filter(x => out.includes(x));
  }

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
      const filtered = promoteUniversalHighEfforts(rawEfforts.map(x => String(x).toLowerCase()));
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
      effortLevels: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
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
        id.includes("qwen4") ||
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

  function inferDefaultCodexSubPlacement(bm, listRank) {
    if (!bm || !bm.slug) return "overflow";
    if (bm.visibility === "hide") return "hidden";
    const slug = String(bm.slug).toLowerCase();
    if (/(-mini|-spark|-nano|daybreak|auto-review)/i.test(slug)) {
      return slug.includes("auto-review") || slug.includes("daybreak") ? "hidden" : "overflow";
    }
    const prio = typeof bm.priority === "number" ? bm.priority : -1;
    if (prio > 0) {
      return prio <= 4 ? "main" : "overflow";
    }
    return listRank < 4 ? "main" : "overflow";
  }

  function findInstalledCodexBinaryPath() {
    const candidates = [];
    if (process.resourcesPath) {
      candidates.push(path.join(process.resourcesPath, "codex.exe"));
      candidates.push(path.join(process.resourcesPath, "bin", "codex.exe"));
    }
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    candidates.push(path.join(localAppData, "CodexFromGithub", "resources", "codex.exe"));
    candidates.push(path.join(localAppData, "Programs", "OpenAI", "Codex", "resources", "codex.exe"));
    candidates.push(path.join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"));
    for (const p of candidates) {
      try {
        if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
      } catch (_) {}
    }
    return "";
  }

  function extractBundledModelsFromCodexBinary(exePath) {
    try {
      if (!exePath || !fs.existsSync(exePath)) return null;
      const st = fs.statSync(exePath);
      const markerCrLf = Buffer.from('{\r\n  "models": [\r\n    {\r\n      "slug":', "utf8");
      const markerLf = Buffer.from('{\n  "models": [\n    {\n      "slug":', "utf8");
      const chunkBytes = 16 * 1024 * 1024;
      const overlap = 4096;
      const windowBuf = Buffer.allocUnsafe(chunkBytes);
      const fd = fs.openSync(exePath, "r");
      let foundFileOff = -1;
      try {
        let cursor = st.size;
        while (cursor > 0) {
          const readStart = Math.max(0, cursor - chunkBytes);
          const toRead = Math.min(chunkBytes, st.size - readStart);
          const bytesRead = fs.readSync(fd, windowBuf, 0, toRead, readStart);
          const slice = windowBuf.subarray(0, bytesRead);
          let localIdx = slice.indexOf(markerCrLf);
          if (localIdx === -1) localIdx = slice.indexOf(markerLf);
          if (localIdx !== -1) {
            foundFileOff = readStart + localIdx;
            break;
          }
          if (readStart === 0) break;
          cursor = readStart + overlap;
        }
        if (foundFileOff === -1) return null;
        const jsonReadBytes = Math.min(4 * 1024 * 1024, st.size - foundFileOff);
        const buf = Buffer.allocUnsafe(jsonReadBytes);
        const actual = fs.readSync(fd, buf, 0, jsonReadBytes, foundFileOff);

        // Walk balanced JSON braces from offset 0 so we decode the exact embedded catalog object
        let depth = 0;
        let inStr = false;
        let esc = false;
        let endIdx = -1;
        for (let i = 0; i < actual; i++) {
          const ch = buf[i];
          if (inStr) {
            if (esc) {
              esc = false;
            } else if (ch === 0x5c) {
              esc = true;
            } else if (ch === 0x22) {
              inStr = false;
            }
            continue;
          }
          if (ch === 0x22) {
            inStr = true;
          } else if (ch === 0x7b) {
            depth++;
          } else if (ch === 0x7d) {
            depth--;
            if (depth === 0) {
              endIdx = i + 1;
              break;
            }
          }
        }
        if (endIdx === -1) return null;
        const parsed = JSON.parse(buf.subarray(0, endIdx).toString("utf8"));
        if (parsed && Array.isArray(parsed.models) && parsed.models.length > 0) {
          return {
            exePath,
            exeMtimeMs: st.mtimeMs,
            exeSize: st.size,
            models: parsed.models.filter(m => m && typeof m.slug === "string" && m.slug.trim())
          };
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch (_) {}
    return null;
  }

  function ensureBuiltinBaseline() {
    const snap = readJsonSafe(LIVE_SUB_SNAPSHOT_PATH);
    const exePath = findInstalledCodexBinaryPath();
    let exeSt = null;
    try {
      if (exePath) exeSt = fs.statSync(exePath);
    } catch (_) {}

    // If we have a recent live backend snapshot (< 6h) or a matching binary snapshot, return it directly
    if (snap && Array.isArray(snap.models) && snap.models.length > 0) {
      const sameBinary =
        !exeSt ||
        (snap.exePath === exePath &&
          Number(snap.exeSize) === Number(exeSt.size) &&
          Math.abs(Number(snap.exeMtimeMs || 0) - Number(exeSt.mtimeMs)) < 2000);
      if (snap.source === "chatgpt-backend-live" && sameBinary) {
        return snap.models;
      }
      if (sameBinary && snap.source === "codex-binary-bundled") {
        return snap.models;
      }
    }

    // Re-extract authoritative subscription catalog from the installed codex.exe binary
    if (exePath) {
      const extracted = extractBundledModelsFromCodexBinary(exePath);
      if (extracted && extracted.models.length > 0) {
        const nextSnap = {
          source: "codex-binary-bundled",
          updatedAt: new Date().toISOString(),
          exePath: extracted.exePath,
          exeMtimeMs: extracted.exeMtimeMs,
          exeSize: extracted.exeSize,
          models: extracted.models
        };
        writeJsonAtomic(LIVE_SUB_SNAPSHOT_PATH, nextSnap);
        writeJsonAtomic(BUILTIN_BASELINE_PATH, { models: extracted.models });
        return extracted.models;
      }
    }

    if (snap && Array.isArray(snap.models) && snap.models.length > 0) {
      return snap.models;
    }

    // Fallback to legacy baseline filtered against known built-ins only if binary isn't present
    let baseline = readJsonSafe(BUILTIN_BASELINE_PATH);
    if (baseline && Array.isArray(baseline.models) && baseline.models.length > 0) {
      return baseline.models;
    }
    const bySlug = new Map();
    for (const src of [MODEL_CATALOG_PATH, MODELS_CACHE_PATH]) {
      const data = readJsonSafe(src);
      if (!data || !Array.isArray(data.models)) continue;
      for (const m of data.models) {
        if (m && m.slug && CANONICAL_BUILTIN_SLUGS.has(m.slug) && !bySlug.has(m.slug)) {
          bySlug.set(m.slug, m);
        }
      }
    }
    const ordered = Array.from(bySlug.values());
    if (ordered.length > 0) {
      writeJsonAtomic(BUILTIN_BASELINE_PATH, { models: ordered });
    }
    return ordered;
  }

  function normalizeUnifiedOrder(rawOrder, baselineModels, customModels, customModelsFirst = true, newSubSlugs = new Set()) {
    const builtInIds = [];
    for (const bm of baselineModels) {
      if (bm && bm.slug) builtInIds.push(bm.slug);
    }
    const customIds = [];
    for (const cm of customModels) {
      if (cm && cm.id) customIds.push(cm.id);
    }
    const validIds = new Set([...builtInIds, ...customIds]);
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

    const unseenBuiltIns = builtInIds.filter(id => !seen.has(id));
    const unseenCustoms = customIds.filter(id => !seen.has(id));

    // Insert newly discovered Sub models respecting Custom-first vs Sub-first preference
    if (unseenBuiltIns.length > 0) {
      for (const id of unseenBuiltIns) seen.add(id);
      if (!customModelsFirst) {
        out.unshift(...unseenBuiltIns);
      } else {
        const firstBuiltInIdx = out.findIndex(id => builtInIds.includes(id) && !customIds.includes(id));
        if (firstBuiltInIdx !== -1 && Array.from(unseenBuiltIns).some(id => newSubSlugs.has(id))) {
          out.splice(firstBuiltInIdx, 0, ...unseenBuiltIns);
        } else {
          out.push(...unseenBuiltIns);
        }
      }
    }
    for (const cid of unseenCustoms) {
      if (!seen.has(cid)) {
        seen.add(cid);
        if (customModelsFirst) {
          const firstBuiltInIdx = out.findIndex(id => builtInIds.includes(id) && !customIds.includes(id));
          if (firstBuiltInIdx !== -1) out.splice(firstBuiltInIdx, 0, cid);
          else out.push(cid);
        } else {
          out.push(cid);
        }
      }
    }
    return out;
  }

  function reconcileSubLifecycleState(cfgObj, baselineModels, isInitialMigration = false) {
    const now = Date.now();
    const activeSlugs = new Set(baselineModels.map(m => m && m.slug).filter(Boolean));
    const bVis = (cfgObj.builtInVisibility && typeof cfgObj.builtInVisibility === "object") ? { ...cfgObj.builtInVisibility } : {};
    const bOverrides = (cfgObj.builtInOverrides && typeof cfgObj.builtInOverrides === "object") ? { ...cfgObj.builtInOverrides } : {};
    const retiredSubPrefs = (cfgObj.retiredSubPrefs && typeof cfgObj.retiredSubPrefs === "object") ? { ...cfgObj.retiredSubPrefs } : {};
    const subModelSeenAt = (cfgObj.subModelSeenAt && typeof cfgObj.subModelSeenAt === "object") ? { ...cfgObj.subModelSeenAt } : {};
    const subModelAcked = (cfgObj.subModelAcked && typeof cfgObj.subModelAcked === "object") ? { ...cfgObj.subModelAcked } : {};
    const hadPriorBaseline = Object.keys(bVis).length > 0 || Object.keys(subModelSeenAt).length > 0;

    // 1. Prune retired upstream subscription models cleanly (saving user prefs in retiredSubPrefs)
    const prunedSlugs = [];
    for (const oldSlug of Object.keys(bVis)) {
      if (!activeSlugs.has(oldSlug)) {
        retiredSubPrefs[oldSlug] = {
          placement: bVis[oldSlug],
          override: bOverrides[oldSlug] || undefined,
          retiredAt: now
        };
        delete bVis[oldSlug];
        prunedSlugs.push(oldSlug);
      }
    }

    // 2. Discover new upstream subscription models & apply smart tier placement
    const newSubSlugs = new Set();
    let listRank = 0;
    const migrateBlanketMains = !cfgObj.subTierMigratedV2;
    const allWereHiddenExceptOne =
      Object.values(bVis).filter(v => v === "main" || v === "overflow").length <= 1 &&
      Object.values(bVis).filter(v => v === "hidden").length >= 3;

    for (const bm of baselineModels) {
      if (!bm || !bm.slug) continue;
      const slug = bm.slug;
      const defPlace = inferDefaultCodexSubPlacement(bm, listRank);
      if (bm.visibility !== "hide") listRank++;

      const wasKnownInVis = Object.prototype.hasOwnProperty.call(bVis, slug);
      if (!wasKnownInVis) {
        if (retiredSubPrefs[slug] && retiredSubPrefs[slug].placement) {
          bVis[slug] = retiredSubPrefs[slug].placement;
          if (retiredSubPrefs[slug].override && !bOverrides[slug]) {
            bOverrides[slug] = retiredSubPrefs[slug].override;
          }
          delete retiredSubPrefs[slug];
        } else {
          bVis[slug] = defPlace;
        }
        if (hadPriorBaseline) {
          if (!subModelSeenAt[slug]) subModelSeenAt[slug] = now;
          newSubSlugs.add(slug);
        } else {
          subModelSeenAt[slug] = now - NEW_BADGE_TTL_MS - 1000;
        }
      } else if (migrateBlanketMains && !allWereHiddenExceptOne && bVis[slug] === "main" && defPlace !== "main") {
        // One-time upgrade from legacy blanket-"main" so auxiliary/older Sub models move neatly to More models
        bVis[slug] = defPlace;
      }

      if (!subModelSeenAt[slug]) {
        subModelSeenAt[slug] = isInitialMigration ? (now - NEW_BADGE_TTL_MS - 1000) : now;
      }
    }

    cfgObj.builtInVisibility = bVis;
    cfgObj.builtInOverrides = bOverrides;
    cfgObj.retiredSubPrefs = retiredSubPrefs;
    cfgObj.subModelSeenAt = subModelSeenAt;
    cfgObj.subModelAcked = subModelAcked;
    cfgObj.subTierMigratedV2 = true;
    if (typeof cfgObj.customModelsFirst !== "boolean") {
      cfgObj.customModelsFirst = true;
    }
    cfgObj.unifiedModelOrder = normalizeUnifiedOrder(
      cfgObj.unifiedModelOrder,
      baselineModels,
      cfgObj.models || [],
      cfgObj.customModelsFirst !== false,
      newSubSlugs
    );
    return { newSubSlugs: Array.from(newSubSlugs), prunedSlugs };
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
        if (!raw.persistentAllModelsMigratedV1 && m.reasoningType !== "none" && effortLevels.length > 0) {
          effortLevels = promoteUniversalHighEfforts(effortLevels);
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
        const isLegacyQwen4DefaultCtx = cleanId.toLowerCase().includes("qwen4") && Number(m.contextWindow) === 128000;
        const ctxSpec = inferContextAndCompactSpec({
          ...m,
          id: cleanId,
          contextWindow: (!isLegacyQwen4DefaultCtx && Number(m.contextWindow) > 0) ? Number(m.contextWindow) : (cachedEntry && cachedEntry.contextWindow),
          autoCompactLimit: (!isLegacyQwen4DefaultCtx && Number(m.autoCompactLimit) > 0) ? Number(m.autoCompactLimit) : (cachedEntry && cachedEntry.autoCompactLimit)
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
            const bmEffs = promoteUniversalHighEfforts(
              Array.isArray(bm.supported_reasoning_levels)
                ? bm.supported_reasoning_levels.map(x => x && x.effort)
                : ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
            );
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

      const loaded = {
        providers,
        customModelsFirst: raw.customModelsFirst !== false,
        subTierMigratedV2: Boolean(raw.subTierMigratedV2),
        persistentAllModelsMigratedV1: true,
        builtInVisibility,
        builtInOverrides,
        retiredSubPrefs: (raw.retiredSubPrefs && typeof raw.retiredSubPrefs === "object") ? raw.retiredSubPrefs : {},
        subModelSeenAt: (raw.subModelSeenAt && typeof raw.subModelSeenAt === "object") ? raw.subModelSeenAt : {},
        subModelAcked: (raw.subModelAcked && typeof raw.subModelAcked === "object") ? raw.subModelAcked : {},
        models,
        unifiedModelOrder: Array.isArray(raw.unifiedModelOrder) ? raw.unifiedModelOrder : [],
        fetchedByProvider: (raw.fetchedByProvider && typeof raw.fetchedByProvider === "object") ? raw.fetchedByProvider : {}
      };
      reconcileSubLifecycleState(loaded, baselineModels, false);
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
        let effortLevels = hasNoneOnly
          ? []
          : promoteUniversalHighEfforts(entryEfforts.length > 0 ? entryEfforts : inferred.effortLevels);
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

    const seeded = {
      providers: [defaultProvider],
      customModelsFirst: true,
      subTierMigratedV2: true,
      persistentAllModelsMigratedV1: true,
      builtInVisibility,
      builtInOverrides: {},
      retiredSubPrefs: {},
      subModelSeenAt: {},
      subModelAcked: {},
      models: seededModels,
      unifiedModelOrder: initialOrder,
      fetchedByProvider: {}
    };
    reconcileSubLifecycleState(seeded, baselineModels, true);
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
    reconcileSubLifecycleState(config, baselineModels, false);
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

  function isOpenAiCodeModeNativeSlug(rawSlug) {
    const bare = String(rawSlug || "")
      .trim()
      .replace(/^(?:cpa|openai|chatgpt|lnc)[:/]/i, "")
      .toLowerCase();
    if (!bare || bare.startsWith("gpt-oss")) return false;
    return /^(?:gpt-(?:5\.6|6(?:\b|[.-])|reserve)|codex-auto-review)/i.test(bare);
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
        } else if (Array.isArray(cloned.supported_reasoning_levels) && cloned.supported_reasoning_levels.length > 0) {
          const rawBmEffs = cloned.supported_reasoning_levels.map(x => x && x.effort).filter(Boolean);
          const isNoneOnly = rawBmEffs.length === 1 && rawBmEffs[0] === "none";
          if (!isNoneOnly) {
            const promoted = promoteUniversalHighEfforts(rawBmEffs);
            const rInfo = buildReasoningLevelsForCatalog(promoted, "Adaptive");
            cloned.supported_reasoning_levels = rInfo.levels;
          }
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
        if (!CANONICAL_BUILTIN_SLUGS.has(cleanId) && !isOpenAiCodeModeNativeSlug(cleanId)) {
          cloned.tool_mode = "direct";
          cloned.apply_patch_tool_type = null;
          cloned.node_repl_disabled = true;
          cloned.supports_search_tool = false;
          cloned.use_responses_lite = false;
        }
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
        etag: null,
        client_version: null,
        identity: null,
        ...existingCache,
        fetched_at: new Date().toISOString(),
        models: outModels
      };
      writeJsonAtomic(MODELS_CACHE_PATH, cachePayload);

      // If config.toml defines explicit model_context_window, model_auto_compact_token_limit, or a retired Sub model, keep them synced
      try {
        if (fs.existsSync(CONFIG_TOML_PATH)) {
          let tomlText = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
          const modelMatch = tomlText.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
          const currentTomlSlug = modelMatch && modelMatch[1];
          const isRetiredSub = Boolean(
            currentTomlSlug &&
            config.retiredSubPrefs &&
            config.retiredSubPrefs[currentTomlSlug] &&
            !outModels.some(m => m && m.slug === currentTomlSlug)
          );
          const fallbackVisible = outModels.find(m => m && m.visibility !== "hide") || outModels[0];
          const activeModelSlug = (!isRetiredSub && currentTomlSlug) || (fallbackVisible && fallbackVisible.slug);
          const activeEntry = outModels.find(m => m && m.slug === activeModelSlug) || fallbackVisible;
          if (activeEntry && activeEntry.context_window > 0) {
            let modifiedToml = tomlText;
            if (isRetiredSub && activeEntry.slug) {
              modifiedToml = modifiedToml.replace(
                /^(\s*model\s*=\s*["'])[^"']+(["'])/m,
                "$1" + activeEntry.slug + "$2"
              );
            }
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
    const now = Date.now();
    const seenMap = config.subModelSeenAt || {};
    const ackMap = config.subModelAcked || {};
    let listRank = 0;
    return baselineModels.map(bm => {
      const slug = bm.slug;
      const defaultPlacement = inferDefaultCodexSubPlacement(bm, listRank);
      if (bm.visibility !== "hide") listRank++;
      const meta = BUILTIN_LABELS[slug] || {};
      const ov = (config.builtInOverrides && config.builtInOverrides[slug]) || {};
      const placement = (config.builtInVisibility && config.builtInVisibility[slug]) || defaultPlacement;
      const seenAt = Number(seenMap[slug] || 0);
      const isNew = Boolean(seenAt > 0 && now - seenAt <= NEW_BADGE_TTL_MS && !ackMap[slug]);
      const rawBmEfforts = Array.isArray(bm.supported_reasoning_levels)
        ? bm.supported_reasoning_levels.map(x => x && x.effort).filter(Boolean)
        : ["low", "medium", "high"];
      const defaultEfforts = (rawBmEfforts.length === 1 && rawBmEfforts[0] === "none")
        ? rawBmEfforts
        : promoteUniversalHighEfforts(rawBmEfforts);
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
        contextWindow: Number(ov.contextWindow) > 0
          ? Number(ov.contextWindow)
          : Number(bm.context_window) > 0
          ? Number(bm.context_window)
          : (cpaFetched && cpaFetched.contextWindow > 0 ? cpaFetched.contextWindow : undefined),
        autoCompactLimit: Number(ov.autoCompactLimit) > 0
          ? Number(ov.autoCompactLimit)
          : Number(bm.auto_compact_token_limit) > 0
          ? Number(bm.auto_compact_token_limit)
          : undefined
      });
      return {
        id: slug,
        label: ov.displayName || meta.label || bm.display_name || formatFriendlyModelName(slug),
        description: bm.description || meta.description || "Built-in Codex subscription model",
        placement,
        defaultPlacement,
        isNew,
        firstSeenAt: seenAt || undefined,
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
    reconcileSubLifecycleState(config, baselineModels, false);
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

  function isAgentHubTarget(targetBase, prov) {
    const u = String(targetBase || (prov && prov.baseUrl) || "").toLowerCase();
    const n = String((prov && prov.name) || "").toLowerCase();
    return u.includes("agents-hub") || n.includes("agent hub") || n.includes("agents hub");
  }

  function applyAgentHubDefaultHeaders(headers, targetBase, prov) {
    if (!headers || !isAgentHubTarget(targetBase, prov)) return headers;
    const keys = Object.keys(headers).map(k => k.toLowerCase());
    if (!keys.includes("x-lnc-app-id")) {
      headers["X-LNC-App-Id"] = "codex-mp";
    }
    if (!keys.includes("x-lnc-client")) {
      headers["X-LNC-Client"] = "codex-cli";
    }
    return headers;
  }

  function normalizeWireModelForUpstream(rawModelId, targetBase, prov) {
    const raw = String(rawModelId || "").trim();
    if (!raw) return raw;
    if (isAgentHubTarget(targetBase, prov)) {
      return raw.replace(/^cpa:/i, "cpa/");
    }
    return raw.replace(/^cpa[:/]/i, "");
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
    applyAgentHubDefaultHeaders(headers, base, prov);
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

  async function refreshLiveSubModelsFromBackend() {
    try {
      const auth = readJsonSafe(AUTH_JSON_PATH);
      const accessToken =
        (auth && auth.tokens && auth.tokens.access_token) ||
        (auth && auth.access_token) ||
        "";
      if (!accessToken) return null;

      let baseUrl = "https://chatgpt.com/backend-api";
      try {
        if (fs.existsSync(CONFIG_TOML_PATH)) {
          const toml = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
          const m = toml.match(/^\s*chatgpt_base_url\s*=\s*["']([^"']+)["']/m);
          if (m && m[1]) baseUrl = String(m[1]).trim().replace(/\/+$/, "");
        }
      } catch (_) {}

      const headers = {
        Accept: "application/json",
        Authorization: "Bearer " + accessToken,
        "User-Agent": "CodexDesktop-LNCHarness/1.3"
      };
      const accountId =
        (auth && auth.tokens && auth.tokens.account_id) ||
        (auth && auth.account_id) ||
        "";
      if (accountId) headers["chatgpt-account-id"] = String(accountId);

      const resp = await httpJsonRequest(baseUrl + "/codex/models?client_version=0.177.4", {
        method: "GET",
        headers,
        timeout: 6500
      });
      if (resp.status >= 200 && resp.status < 300 && resp.json && Array.isArray(resp.json.models) && resp.json.models.length > 0) {
        const cleanModels = resp.json.models.filter(m => m && typeof m.slug === "string" && m.slug.trim());
        if (cleanModels.length > 0) {
          const exePath = findInstalledCodexBinaryPath();
          let exeSt = null;
          try { if (exePath) exeSt = fs.statSync(exePath); } catch (_) {}
          writeJsonAtomic(LIVE_SUB_SNAPSHOT_PATH, {
            source: "chatgpt-backend-live",
            updatedAt: new Date().toISOString(),
            exePath: exePath || "",
            exeMtimeMs: exeSt ? exeSt.mtimeMs : 0,
            exeSize: exeSt ? exeSt.size : 0,
            models: cleanModels
          });
          writeJsonAtomic(BUILTIN_BASELINE_PATH, { models: cleanModels });
          reconcileSubLifecycleState(config, cleanModels, false);
          writeJsonAtomic(HARNESS_CONFIG_PATH, config);
          syncCatalogToDisk();
          broadcastStateToRenderers();
          return cleanModels;
        }
      }
    } catch (_) {}
    return null;
  }

  setTimeout(() => {
    refreshLiveSubModelsFromBackend().catch(() => null);
  }, 2500);

  async function testModel(payload) {
    const rawModelId = String((payload && payload.modelId) || "").trim();
    const configured = findConfiguredModel(rawModelId);
    const providerId = (payload && payload.providerId) || (configured && configured.providerId) || (config.providers[0] && config.providers[0].id);
    const prov = (config.providers || []).find(p => p.id === providerId) || config.providers[0];
    if (!prov) return { ok: false, error: "No provider configured" };

    const base = resolveUpstreamBaseUrl(prov);
    const wireModelId = normalizeWireModelForUpstream(rawModelId, base, prov);
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "CodexDesktop-LNCHarness/1.0"
    };
    if (prov.apiKey) headers.Authorization = "Bearer " + prov.apiKey;
    applyAgentHubDefaultHeaders(headers, base, prov);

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
    if (action === "getModStatus") {
      const reg = global.__LNC_MOD_REGISTRY__ || null;
      return {
        ok: true,
        modLoaderActive: Boolean(reg),
        version: reg ? reg.version : null,
        roots: reg ? reg.roots : [],
        loadedMainMods: reg ? reg.loadedMainMods : [],
        rendererMods: reg ? (reg.rendererMods || []).map(m => ({ id: m.id, file: m.file, inject: m.inject })) : [],
        cjsTransforms: reg ? (reg.cjsTransforms || []).map(t => ({ id: t.id, status: t.status, hits: t.hits, errors: t.errors })) : [],
        webviewTransforms: reg ? (reg.webviewTransforms || []).map(t => ({ id: t.id, status: t.status, hits: t.hits, errors: t.errors })) : [],
        stats: reg ? reg.stats : null
      };
    }
    if (action === "getState" || action === "refreshGatewayLog") {
      return getFullState();
    }
    if (action === "saveConfig") {
      if (payload && typeof payload === "object") {
        if (Array.isArray(payload.providers)) config.providers = payload.providers;
        if (typeof payload.customModelsFirst === "boolean") config.customModelsFirst = payload.customModelsFirst;
        if (payload.builtInVisibility && typeof payload.builtInVisibility === "object") {
          config.builtInVisibility = payload.builtInVisibility;
        }
        if (payload.builtInOverrides && typeof payload.builtInOverrides === "object") {
          config.builtInOverrides = payload.builtInOverrides;
        }
        if (payload.subModelAcked && typeof payload.subModelAcked === "object") {
          config.subModelAcked = { ...(config.subModelAcked || {}), ...payload.subModelAcked };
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
      const baselineModels = ensureBuiltinBaseline();
      const firstFlagship = baselineModels.find(bm => bm && bm.slug && bm.visibility !== "hide");
      const keepId = (payload && payload.keepId) || (firstFlagship && firstFlagship.slug) || "gpt-6.2-sol";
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
      let listRank = 0;
      for (const bm of baselineModels) {
        nextVis[bm.slug] = inferDefaultCodexSubPlacement(bm, listRank);
        if (bm.visibility !== "hide") listRank++;
      }
      config.builtInVisibility = nextVis;
      saveHarnessConfig();
      syncCatalogToDisk();
      broadcastStateToRenderers();
      return getFullState();
    }
    if (action === "refreshLiveSubModels") {
      await refreshLiveSubModelsFromBackend();
      return getFullState();
    }
    if (action === "fetchProviderModels") {
      const pid = payload && payload.providerId;
      await fetchProviderModels(pid);
      return getFullState();
    }
    if (action === "fetchAllModels") {
      await Promise.all([
        fetchAllModels(),
        refreshLiveSubModelsFromBackend().catch(() => null)
      ]);
      return getFullState();
    }
    if (action === "testModel") {
      return await testModel(payload || {});
    }
    if (action === "getModManagerState" || action === "saveModManagerState" || action === "saveHubPluginSettings" || action === "testHubPluginConnection" || action === "checkHubPluginUpdates") {
      const userModsDir = path.join(CODEX_DIR, "mods");
      const localCfgPath = path.join(userModsDir, "mods.local.json");
      const hubCfgPath = path.join(CODEX_DIR, "lnc-plugin-hub.json");
      const readJsonSafe = fp => {
        try {
          if (fs.existsSync(fp)) return JSON.parse(fs.readFileSync(fp, "utf8"));
        } catch (_) {}
        return {};
      };
      const maskHub = rawHub => {
        const tok = String((rawHub && rawHub.token) || "");
        return {
          hubUrl: String((rawHub && rawHub.hubUrl) || ""),
          appId: String((rawHub && rawHub.appId) || "codex-desktop-mods"),
          machineLabel: String((rawHub && rawHub.machineLabel) || os.hostname()),
          hasToken: tok.length > 0,
          tokenLast4: tok.length >= 4 ? tok.slice(-4) : ""
        };
      };

      if (action === "saveModManagerState") {
        fs.mkdirSync(userModsDir, { recursive: true });
        const cur = readJsonSafe(localCfgPath);
        const next = {
          ...cur,
          themePreset: String((payload && payload.themePreset) || cur.themePreset || "host-native"),
          disabledIds: Array.isArray(payload && payload.disabledIds)
            ? payload.disabledIds.filter(id => id && id !== "protocol-mod-host")
            : (Array.isArray(cur.disabledIds) ? cur.disabledIds : []),
          modOptions: { ...(cur.modOptions || {}), ...((payload && payload.modOptions) || {}) }
        };
        fs.writeFileSync(localCfgPath, JSON.stringify(next, null, 2) + "\n", "utf8");
      }

      if (action === "saveHubPluginSettings") {
        fs.mkdirSync(CODEX_DIR, { recursive: true });
        const curHub = readJsonSafe(hubCfgPath);
        const incomingTok = String((payload && payload.token) || "").trim();
        const nextHub = {
          hubUrl: String((payload && payload.hubUrl) || curHub.hubUrl || "").trim().replace(/\/+$/, ""),
          appId: String((payload && payload.appId) || curHub.appId || "codex-desktop-mods").trim(),
          machineLabel: String((payload && payload.machineLabel) || curHub.machineLabel || os.hostname()).trim(),
          token: incomingTok ? incomingTok : String(curHub.token || "")
        };
        fs.writeFileSync(hubCfgPath, JSON.stringify(nextHub, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
        return { ok: true, hub: maskHub(nextHub) };
      }

      if (action === "testHubPluginConnection" || action === "checkHubPluginUpdates") {
        const curHub = readJsonSafe(hubCfgPath);
        const base = String(curHub.hubUrl || "").replace(/\/+$/, "");
        const started = Date.now();
        let relInfo = null;
        if (action === "checkHubPluginUpdates" && global.__LNC_CODEX_MOD_ACTIONS__ && typeof global.__LNC_CODEX_MOD_ACTIONS__.checkAppReleaseStatus === "function") {
          try {
            relInfo = await global.__LNC_CODEX_MOD_ACTIONS__.checkAppReleaseStatus({ force: true });
          } catch (_) {}
        }
        try {
          const headers = { Accept: "application/json" };
          if (curHub.token) headers.Authorization = "Bearer " + curHub.token;
          if (curHub.appId) headers["X-LNC-App-Id"] = curHub.appId;
          const resp = await fetch(base + "/v1/client-sync/plugins", { headers });
          const ms = Date.now() - started;
          if (!resp.ok) {
            if (relInfo && relInfo.ok) {
              const relMsg = relInfo.status === "update_available"
                ? `New Codex release ${relInfo.remoteTag} available (installed: ${relInfo.localTag}).`
                : `Codex ${relInfo.localTag || "current"} is up to date (Hub HTTP ${resp.status}).`;
              return { ok: true, releaseStatus: relInfo, message: relMsg };
            }
            return { ok: false, releaseStatus: relInfo, message: `Hub responded HTTP ${resp.status} (${ms}ms)` };
          }
          const data = await resp.json().catch(() => ({}));
          const count = Array.isArray(data && data.plugins) ? data.plugins.length : 0;
          if (action === "testHubPluginConnection") {
            return {
              ok: true,
              message: `Connected to LNC Agent Hub (${ms}ms · ${count} registered plugins).`
            };
          }
          const relMsg = relInfo && relInfo.status === "update_available"
            ? `Update available: ${relInfo.remoteTag} (installed: ${relInfo.localTag}) · ${count} Hub bundle(s).`
            : `Codex ${relInfo && relInfo.localTag ? relInfo.localTag : "v1.3.0"} & LNC Suite v1.3.0 are up to date (${count} Hub bundle(s), ${ms}ms).`;
          return {
            ok: true,
            releaseStatus: relInfo,
            message: relMsg
          };
        } catch (err) {
          if (relInfo && relInfo.ok) {
            const relMsg = relInfo.status === "update_available"
              ? `Update available: ${relInfo.remoteTag} (installed: ${relInfo.localTag}).`
              : `Codex ${relInfo.localTag || "v1.3.0"} is up to date on GitHub Releases.`;
            return { ok: true, releaseStatus: relInfo, message: relMsg };
          }
          return { ok: false, message: "Update check failed: " + String(err && err.message ? err.message : err) };
        }
      }

      const localCfg = readJsonSafe(localCfgPath);
      const rawHub = readJsonSafe(hubCfgPath);
      return {
        themePreset: localCfg.themePreset || "host-native",
        disabledIds: Array.isArray(localCfg.disabledIds) ? localCfg.disabledIds : [],
        modOptions: localCfg.modOptions || {},
        hub: maskHub(rawHub),
        registry: global.__LNC_MOD_REGISTRY__ || null
      };
    }
    if (global.__LNC_CODEX_MOD_ACTIONS__ && typeof global.__LNC_CODEX_MOD_ACTIONS__[action] === "function") {
      return await global.__LNC_CODEX_MOD_ACTIONS__[action](payload || {});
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

  function recoverUnpairedFunctionCallOutputs(bodyObj) {
    if (!bodyObj || typeof bodyObj !== "object" || !Array.isArray(bodyObj.input)) return bodyObj;
    const knownCallIds = new Set();
    for (const item of bodyObj.input) {
      if (!item || typeof item !== "object") continue;
      if (
        (item.type === "function_call" || item.type === "custom_tool_call" || item.type === "local_shell_call") &&
        typeof item.call_id === "string" &&
        item.call_id.trim()
      ) {
        knownCallIds.add(item.call_id.trim());
      }
    }
    for (let i = 0; i < bodyObj.input.length; i++) {
      const item = bodyObj.input[i];
      if (!item || typeof item !== "object") continue;
      if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
        const cid = typeof item.call_id === "string" ? item.call_id.trim() : "";
        if (!cid || !knownCallIds.has(cid)) {
          const rawOut = typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? "");
          bodyObj.input[i] = {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "[Standalone tool output]\n" + rawOut
              }
            ]
          };
        }
      }
    }
    return bodyObj;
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

  function countFlattenedResponsesTools(toolsArr) {
    if (!Array.isArray(toolsArr)) return 0;
    let total = 0;
    for (const t of toolsArr) {
      if (!t || typeof t !== "object") continue;
      if (t.type === "namespace" && Array.isArray(t.tools)) total += t.tools.length;
      else total += 1;
    }
    return total;
  }

  function collectActiveConversationToolHints(inputArr) {
    const calledNames = new Set();
    const calledNamespaces = new Set();
    const textChunks = [];
    if (Array.isArray(inputArr)) {
      const recentStart = Math.max(0, inputArr.length - 24);
      for (let i = 0; i < inputArr.length; i++) {
        const item = inputArr[i];
        if (!item || typeof item !== "object") continue;
        if (item.type === "function_call") {
          if (typeof item.name === "string" && item.name) calledNames.add(item.name.toLowerCase());
          if (typeof item.namespace === "string" && item.namespace) calledNamespaces.add(item.namespace.toLowerCase());
          continue;
        }
        if (i < recentStart) continue;
        if (item.role === "developer" || item.role === "system") continue;
        if (item.role === "user" || item.role === "assistant") {
          if (typeof item.content === "string") {
            if (!item.content.startsWith("<environment_context>")) textChunks.push(item.content.slice(0, 4000));
          } else if (Array.isArray(item.content)) {
            for (const part of item.content) {
              if (part && typeof part.text === "string" && !part.text.startsWith("<environment_context>")) {
                textChunks.push(part.text.slice(0, 4000));
              }
            }
          }
        } else if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
          if (typeof item.output === "string") {
            textChunks.push(item.output.slice(0, 3000));
          } else if (Array.isArray(item.output)) {
            for (const part of item.output) {
              if (part && typeof part.text === "string") textChunks.push(part.text.slice(0, 2000));
            }
          }
        }
      }
    }
    const recentLower = textChunks.join("\n").slice(-24000).toLowerCase();
    const wordSet = new Set(recentLower.split(/[^a-z0-9]+/).filter(w => w.length >= 3));
    return { calledNames, calledNamespaces, recentLower, wordSet };
  }

  function pruneOversizedDirectTools(bodyObj, rawModelId) {
    if (!bodyObj || typeof bodyObj !== "object" || !Array.isArray(bodyObj.tools) || bodyObj.tools.length <= 4) {
      return bodyObj;
    }
    if (isOpenAiCodeModeNativeSlug(rawModelId || bodyObj.model)) {
      return bodyObj;
    }

    const cm = findConfiguredModel(rawModelId || bodyObj.model);
    const ctxWin = (cm && Number(cm.contextWindow) > 0)
      ? Number(cm.contextWindow)
      : inferContextAndCompactSpec(String(rawModelId || bodyObj.model || "")).contextWindow;
    const maxToolBytes = Math.max(48000, Math.min(180000, Math.floor(ctxWin * 0.45)));
    const maxToolCount = ctxWin >= 500000 ? 180 : 120;

    let curBytes = Buffer.byteLength(JSON.stringify(bodyObj.tools), "utf8");
    let curCount = countFlattenedResponsesTools(bodyObj.tools);
    if (curBytes <= maxToolBytes && curCount <= maxToolCount) {
      return bodyObj;
    }

    const hints = collectActiveConversationToolHints(bodyObj.input);
    const GENERIC_SUBPREFIXES = new Set([
      "ads", "app", "care", "crm", "doc", "docs", "file", "files", "game", "hub",
      "lib", "library", "log", "mail", "map", "maps", "mcp", "net", "news", "note",
      "ocr", "page", "pose", "repo", "run", "search", "site", "spend", "ssh",
      "styles", "sync", "tab", "task", "test", "tool", "user", "web"
    ]);

    const nextTools = [];
    for (const t of bodyObj.tools) {
      if (!t || typeof t !== "object") continue;
      if (t.type === "web_search") {
        // Non-OpenAI direct-tool endpoints do not execute OpenAI's proprietary web_search object
        continue;
      }
      if (t.type === "namespace" && typeof t.name === "string" && Array.isArray(t.tools)) {
        const nsLow = t.name.toLowerCase();
        const isMcpNs = nsLow.startsWith("mcp__");
        const isCodexAppsInternal = nsLow.startsWith("mcp__codex_apps__");

        if (isMcpNs && (t.tools.length > 35 || isCodexAppsInternal)) {
          const nsExplicit = hints.calledNamespaces.has(nsLow) || hints.recentLower.includes(nsLow);
          if (!nsExplicit) {
            const matchedSubtools = t.tools.filter(st => {
              if (!st || typeof st.name !== "string") return false;
              const stLow = st.name.toLowerCase();
              if (hints.calledNames.has(stLow) || hints.calledNames.has(nsLow + "__" + stLow)) return true;
              if (hints.recentLower.includes(stLow)) return true;
              const dblIdx = stLow.indexOf("__");
              if (dblIdx > 1) {
                const subPrefix = stLow.slice(0, dblIdx);
                if (hints.recentLower.includes(subPrefix + "__")) return true;
                const parts = subPrefix.split("_").filter(p => p.length >= 4);
                if (!GENERIC_SUBPREFIXES.has(subPrefix) && hints.wordSet.has(subPrefix)) return true;
                if (parts.length >= 2 && parts.every(p => hints.wordSet.has(p))) return true;
              }
              return false;
            });
            if (matchedSubtools.length === 0) {
              continue;
            }
            if (matchedSubtools.length <= 64) {
              nextTools.push({ ...t, tools: matchedSubtools });
              continue;
            }
            nextTools.push({ ...t, tools: matchedSubtools.slice(0, 64) });
            continue;
          }
        }
      }
      nextTools.push(t);
    }

    bodyObj.tools = nextTools;
    curBytes = Buffer.byteLength(JSON.stringify(bodyObj.tools), "utf8");
    curCount = countFlattenedResponsesTools(bodyObj.tools);
    if (curBytes <= maxToolBytes && curCount <= maxToolCount) {
      return bodyObj;
    }

    // Final budget pass: drop unreferenced optional mcp__* namespaces (largest first), keeping core tools + fff + relay
    const PROTECTED_MCP_NS = new Set(["mcp__fff", "mcp__codex_desktop_relay", "mcp__codex_multi_provider"]);
    const candidates = bodyObj.tools
      .map((t, idx) => {
        if (!t || t.type !== "namespace" || typeof t.name !== "string") return null;
        const nsLow = t.name.toLowerCase();
        if (!nsLow.startsWith("mcp__") || PROTECTED_MCP_NS.has(nsLow)) return null;
        if (hints.calledNamespaces.has(nsLow)) return null;
        const shortBase = nsLow.replace(/^mcp__/, "");
        const referenced = hints.recentLower.includes(nsLow) || (!GENERIC_SUBPREFIXES.has(shortBase) && hints.wordSet.has(shortBase));
        if (referenced) return null;
        const bytes = Buffer.byteLength(JSON.stringify(t), "utf8");
        const count = Array.isArray(t.tools) ? t.tools.length : 1;
        const rank = nsLow.startsWith("mcp__codex_apps__") ? 0 : 1;
        return { idx, bytes, count, rank };
      })
      .filter(Boolean)
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.bytes - a.bytes));

    const dropIdx = new Set();
    for (const c of candidates) {
      if (curBytes <= maxToolBytes && curCount <= maxToolCount) break;
      dropIdx.add(c.idx);
      curBytes -= c.bytes;
      curCount -= c.count;
    }
    if (dropIdx.size > 0) {
      bodyObj.tools = bodyObj.tools.filter((_t, idx) => !dropIdx.has(idx));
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

  function buildResponsesToolRescueContext(bodyObj) {
    if (!bodyObj || typeof bodyObj !== "object" || !Array.isArray(bodyObj.tools) || bodyObj.tools.length === 0) {
      return null;
    }
    const fnMap = new Map();
    const fnLowerMap = new Map();
    let hasCustomExec = false;
    const registerFn = (alias, entry) => {
      if (!alias) return;
      if (!fnMap.has(alias)) fnMap.set(alias, entry);
      const low = alias.toLowerCase();
      if (!fnLowerMap.has(low)) fnLowerMap.set(low, entry);
    };
    for (const t of bodyObj.tools) {
      if (!t || typeof t !== "object") continue;
      if (t.type === "custom" && t.name === "exec") {
        hasCustomExec = true;
      } else if ((t.type === "function" || !t.type) && typeof t.name === "string" && t.name) {
        registerFn(t.name, {
          wireName: t.name,
          wireNamespace: null,
          schema: t.parameters || t.input_schema || null
        });
      } else if (t.type === "namespace" && typeof t.name === "string" && t.name && Array.isArray(t.tools)) {
        for (const st of t.tools) {
          if (!st || typeof st !== "object" || typeof st.name !== "string" || !st.name) continue;
          const entry = {
            wireName: st.name,
            wireNamespace: t.name,
            schema: st.parameters || st.input_schema || null
          };
          registerFn(t.name + "__" + st.name, entry);
          registerFn(t.name + "." + st.name, entry);
          registerFn(st.name, entry);
        }
      }
    }
    if (fnMap.size === 0 && !hasCustomExec) return null;
    return { fnMap, fnLowerMap, hasCustomExec };
  }

  function coerceXmlToolParamValue(paramKey, rawStr, fnSchema) {
    const propSchema =
      fnSchema &&
      fnSchema.properties &&
      typeof fnSchema.properties === "object" &&
      fnSchema.properties[paramKey]
        ? fnSchema.properties[paramKey]
        : null;
    let allowedTypes = [];
    if (propSchema) {
      if (typeof propSchema.type === "string") allowedTypes = [propSchema.type];
      else if (Array.isArray(propSchema.type)) allowedTypes = propSchema.type.slice();
      else if (Array.isArray(propSchema.anyOf)) {
        allowedTypes = propSchema.anyOf.map(x => x && x.type).filter(Boolean);
      }
    }
    const trimmed = rawStr.trim();
    const keyLow = String(paramKey || "").toLowerCase();
    const wantsBool = allowedTypes.includes("boolean") || (!propSchema && (keyLow === "tty" || keyLow === "login"));
    const wantsNum =
      allowedTypes.includes("integer") ||
      allowedTypes.includes("number") ||
      (!propSchema &&
        (keyLow === "yield_time_ms" ||
          keyLow === "max_output_tokens" ||
          keyLow === "session_id" ||
          keyLow === "timeout" ||
          keyLow === "timeout_ms" ||
          keyLow === "limit" ||
          keyLow === "offset"));
    const wantsJsonStruct =
      allowedTypes.includes("object") ||
      allowedTypes.includes("array") ||
      (!propSchema &&
        keyLow !== "cmd" &&
        keyLow !== "command" &&
        keyLow !== "chars" &&
        keyLow !== "patch" &&
        keyLow !== "input" &&
        keyLow !== "code" &&
        keyLow !== "script" &&
        keyLow !== "text" &&
        keyLow !== "content");

    if (wantsBool && /^(?:true|false)$/i.test(trimmed)) {
      return trimmed.toLowerCase() === "true";
    }
    if (wantsNum && /^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n;
    }
    if (
      wantsJsonStruct &&
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      try {
        return JSON.parse(trimmed);
      } catch (_) {}
    }
    return rawStr;
  }

  function isOffsetInsideMarkdownFence(text, offset) {
    if (!text || offset <= 0) return false;
    let fenceCount = 0;
    let idx = 0;
    while (idx < offset) {
      const found = text.indexOf("```", idx);
      if (found === -1 || found >= offset) break;
      fenceCount++;
      idx = found + 3;
    }
    return (fenceCount % 2) === 1;
  }

  function buildRescuedResponsesToolItems(parsedCalls, toolCtx) {
    const out = [];
    const directCalls = [];
    const execCalls = [];
    for (const c of parsedCalls) {
      if (c.fnEntry) directCalls.push(c);
      else if (toolCtx && toolCtx.hasCustomExec) execCalls.push(c);
    }
    for (const c of directCalls) {
      const shortHex = crypto.randomBytes(9).toString("hex");
      const callId = "call_xml_" + shortHex;
      const item = {
        id: "fc_xml_" + shortHex,
        type: "function_call",
        status: "completed",
        call_id: callId,
        name: c.fnEntry.wireName,
        arguments: JSON.stringify(c.args || {})
      };
      if (c.fnEntry.wireNamespace) item.namespace = c.fnEntry.wireNamespace;
      out.push(item);
    }
    if (execCalls.length > 0) {
      const shortHex = crypto.randomBytes(9).toString("hex");
      const callId = "call_xml_" + shortHex;
      const jsLines = [];
      execCalls.forEach((c, idx) => {
        const safeFn = String(c.rawName || "").replace(/\./g, "__");
        jsLines.push(`const __r${idx} = await tools[${JSON.stringify(safeFn)}](${JSON.stringify(c.args || {})});`);
        jsLines.push(`text(typeof __r${idx} === "string" ? __r${idx} : JSON.stringify(__r${idx}, null, 2));`);
      });
      out.push({
        id: "ctc_xml_" + shortHex,
        type: "custom_tool_call",
        status: "completed",
        call_id: callId,
        name: "exec",
        input: jsLines.join("\n")
      });
    }
    return out;
  }

  function extractXmlToolCallsFromText(rawText, toolCtx) {
    if (!toolCtx || typeof rawText !== "string") return null;
    if (rawText.indexOf("<tool_call") === -1 || rawText.indexOf("</tool_call>") === -1) return null;

    const blockRe = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
    const parsedCalls = [];
    const stripRanges = [];
    let match;
    while ((match = blockRe.exec(rawText)) !== null) {
      const startIdx = match.index;
      const endIdx = startIdx + match[0].length;
      if (isOffsetInsideMarkdownFence(rawText, startIdx)) continue;

      const inner = match[1] || "";
      const blockCalls = [];

      if (inner.indexOf("<function=") !== -1) {
        const fnRe = /<function=([A-Za-z0-9_.:/-]+)>([\s\S]*?)(?:<\/function>|$)/g;
        let fm;
        while ((fm = fnRe.exec(inner)) !== null) {
          const fnRawName = fm[1].trim();
          const fnEntry = toolCtx.fnMap.get(fnRawName) || toolCtx.fnLowerMap.get(fnRawName.toLowerCase()) || null;
          if (!fnEntry && !toolCtx.hasCustomExec) continue;
          const paramBody = fm[2] || "";
          const args = {};
          const paramRe = /<parameter=([A-Za-z0-9_.:/-]+)>([\s\S]*?)<\/parameter>/g;
          let pm;
          while ((pm = paramRe.exec(paramBody)) !== null) {
            const pKey = pm[1].trim();
            const pVal = (pm[2] || "").replace(/^\r?\n/, "").replace(/\r?\n$/, "");
            args[pKey] = coerceXmlToolParamValue(pKey, pVal, fnEntry && fnEntry.schema);
          }
          blockCalls.push({ rawName: fnRawName, fnEntry, args });
        }
      } else if (inner.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(inner.trim());
          if (parsed && typeof parsed.name === "string" && parsed.name.trim()) {
            const fnRawName = parsed.name.trim();
            const fnEntry = toolCtx.fnMap.get(fnRawName) || toolCtx.fnLowerMap.get(fnRawName.toLowerCase()) || null;
            if (fnEntry || toolCtx.hasCustomExec) {
              let args = parsed.arguments !== undefined ? parsed.arguments : (parsed.parameters || {});
              if (typeof args === "string") {
                try { args = JSON.parse(args); } catch (_) {}
              }
              blockCalls.push({
                rawName: fnRawName,
                fnEntry,
                args: args && typeof args === "object" && !Array.isArray(args) ? args : {}
              });
            }
          }
        } catch (_) {}
      }

      if (blockCalls.length > 0) {
        parsedCalls.push(...blockCalls);
        stripRanges.push([startIdx, endIdx]);
      }
    }

    if (parsedCalls.length === 0) return null;
    const toolItems = buildRescuedResponsesToolItems(parsedCalls, toolCtx);
    if (toolItems.length === 0) return null;

    let cleanText = "";
    let cursor = 0;
    for (const [s, e] of stripRanges) {
      cleanText += rawText.slice(cursor, s);
      cursor = e;
    }
    cleanText += rawText.slice(cursor);
    cleanText = cleanText.replace(/[ \t]+\r?\n/g, "\n").trimEnd();

    return { cleanText, toolItems };
  }

  function rescueLeakedXmlToolCallsInResponseObj(respObj, toolCtx, preRescuedByItemId) {
    if (!toolCtx || !respObj || typeof respObj !== "object" || !Array.isArray(respObj.output)) {
      return false;
    }
    let changed = false;
    const nextOutput = [];
    for (const item of respObj.output) {
      if (item && item.type === "message" && item.role === "assistant" && Array.isArray(item.content)) {
        let rescued = preRescuedByItemId && item.id ? preRescuedByItemId.get(String(item.id)) : null;
        if (!rescued) {
          const fullTxt = item.content
            .map(p => (p && typeof p.text === "string" ? p.text : ""))
            .join("");
          rescued = extractXmlToolCallsFromText(fullTxt, toolCtx);
        }
        if (rescued && rescued.toolItems.length > 0) {
          changed = true;
          if (rescued.cleanText.trim().length > 0) {
            nextOutput.push({
              ...item,
              content: [{ type: "output_text", text: rescued.cleanText, annotations: [] }]
            });
          }
          nextOutput.push(...rescued.toolItems);
          continue;
        }
      }
      nextOutput.push(item);
    }
    if (changed) {
      respObj.output = nextOutput;
    }
    return changed;
  }

  function createResponsesSseToolRescueTransformer(toolCtx) {
    let buffer = "";
    let outputIndexShift = 0;
    const accumTextByItem = new Map();
    const emittedLenByItem = new Map();
    const heldTailByItem = new Map();
    const suppressingItems = new Set();
    const rescuedByItemId = new Map();
    const TAG_PROBE = "<tool_call>";

    const formatFrame = (eventType, payloadObj, useEventHeader) => {
      const jsonStr = JSON.stringify(payloadObj);
      return (useEventHeader && eventType ? "event: " + eventType + "\n" : "") + "data: " + jsonStr + "\n\n";
    };

    const findTrailingTagPrefixLen = str => {
      const maxK = Math.min(TAG_PROBE.length - 1, str.length);
      for (let k = maxK; k >= 1; k--) {
        if (TAG_PROBE.startsWith(str.slice(-k))) return k;
      }
      return 0;
    };

    const processFrame = rawFrame => {
      if (!rawFrame || !rawFrame.trim()) return rawFrame ? rawFrame + "\n\n" : "";
      const lines = rawFrame.split("\n");
      let hasEventHeader = false;
      let eventHeaderVal = "";
      const dataLines = [];
      for (const ln of lines) {
        if (ln.startsWith("event:")) {
          hasEventHeader = true;
          eventHeaderVal = ln.slice(6).trim();
        } else if (ln.startsWith("data:")) {
          dataLines.push(ln.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return rawFrame + "\n\n";
      const dataStr = dataLines.join("\n");
      if (!dataStr || dataStr === "[DONE]" || dataStr[0] !== "{") {
        return rawFrame + "\n\n";
      }

      let ev;
      try {
        ev = JSON.parse(dataStr);
      } catch (_) {
        return rawFrame + "\n\n";
      }
      if (!ev || typeof ev !== "object") return rawFrame + "\n\n";
      const evType = String(ev.type || eventHeaderVal || "");

      if (evType === "response.output_text.delta") {
        const itemId = String(ev.item_id || "default");
        const deltaStr = String(ev.delta || "");
        const prevAccum = accumTextByItem.get(itemId) || "";
        const nextAccum = prevAccum + deltaStr;
        accumTextByItem.set(itemId, nextAccum);

        if (suppressingItems.has(itemId)) {
          return "";
        }

        const combined = (heldTailByItem.get(itemId) || "") + deltaStr;
        const tagIdx = combined.indexOf("<tool_call");
        if (tagIdx !== -1 && (combined.includes("<tool_call>") || combined.includes("<tool_call\n") || combined.includes("<tool_call\r") || combined.includes("<tool_call "))) {
          const absOffset = nextAccum.length - combined.length + tagIdx;
          if (!isOffsetInsideMarkdownFence(nextAccum, absOffset)) {
            heldTailByItem.delete(itemId);
            suppressingItems.add(itemId);
            const before = combined.slice(0, tagIdx);
            if (before.length > 0) {
              emittedLenByItem.set(itemId, (emittedLenByItem.get(itemId) || 0) + before.length);
              const outEv = { ...ev, delta: before };
              if (outputIndexShift !== 0 && typeof outEv.output_index === "number") outEv.output_index += outputIndexShift;
              return formatFrame(evType, outEv, hasEventHeader);
            }
            return "";
          }
        }

        const tailK = findTrailingTagPrefixLen(combined);
        if (tailK > 0) {
          heldTailByItem.set(itemId, combined.slice(-tailK));
          const emitNow = combined.slice(0, -tailK);
          if (emitNow.length > 0) {
            emittedLenByItem.set(itemId, (emittedLenByItem.get(itemId) || 0) + emitNow.length);
            const outEv = { ...ev, delta: emitNow };
            if (outputIndexShift !== 0 && typeof outEv.output_index === "number") outEv.output_index += outputIndexShift;
            return formatFrame(evType, outEv, hasEventHeader);
          }
          return "";
        }

        if (heldTailByItem.has(itemId)) {
          heldTailByItem.delete(itemId);
          emittedLenByItem.set(itemId, (emittedLenByItem.get(itemId) || 0) + combined.length);
          const outEv = { ...ev, delta: combined };
          if (outputIndexShift !== 0 && typeof outEv.output_index === "number") outEv.output_index += outputIndexShift;
          return formatFrame(evType, outEv, hasEventHeader);
        }

        emittedLenByItem.set(itemId, (emittedLenByItem.get(itemId) || 0) + deltaStr.length);
        if (outputIndexShift !== 0 && typeof ev.output_index === "number") {
          return formatFrame(evType, { ...ev, output_index: ev.output_index + outputIndexShift }, hasEventHeader);
        }
        return rawFrame + "\n\n";
      }

      if (evType === "response.output_text.done" || evType === "response.content_part.done") {
        const itemId = String(ev.item_id || "default");
        let prefixFrames = "";
        if (!suppressingItems.has(itemId) && heldTailByItem.has(itemId)) {
          const tail = heldTailByItem.get(itemId) || "";
          heldTailByItem.delete(itemId);
          if (tail.length > 0) {
            emittedLenByItem.set(itemId, (emittedLenByItem.get(itemId) || 0) + tail.length);
            const dEv = {
              type: "response.output_text.delta",
              item_id: ev.item_id,
              output_index: typeof ev.output_index === "number" ? ev.output_index + outputIndexShift : 0,
              content_index: typeof ev.content_index === "number" ? ev.content_index : 0,
              delta: tail
            };
            prefixFrames += formatFrame("response.output_text.delta", dEv, hasEventHeader);
          }
        }

        const fullTxt =
          typeof ev.text === "string"
            ? ev.text
            : ev.part && typeof ev.part.text === "string"
              ? ev.part.text
              : accumTextByItem.get(itemId) || "";

        let rescued = rescuedByItemId.get(itemId) || null;
        if (!rescued && (suppressingItems.has(itemId) || fullTxt.indexOf("<tool_call") !== -1)) {
          rescued = extractXmlToolCallsFromText(fullTxt, toolCtx);
          if (rescued) {
            rescuedByItemId.set(itemId, rescued);
          } else if (suppressingItems.has(itemId)) {
            suppressingItems.delete(itemId);
            const alreadyEmitted = emittedLenByItem.get(itemId) || 0;
            const missingTail = fullTxt.slice(alreadyEmitted);
            if (missingTail.length > 0) {
              emittedLenByItem.set(itemId, fullTxt.length);
              const dEv = {
                type: "response.output_text.delta",
                item_id: ev.item_id,
                output_index: typeof ev.output_index === "number" ? ev.output_index + outputIndexShift : 0,
                content_index: typeof ev.content_index === "number" ? ev.content_index : 0,
                delta: missingTail
              };
              prefixFrames += formatFrame("response.output_text.delta", dEv, hasEventHeader);
            }
          }
        }

        if (rescued) {
          if (rescued.cleanText.trim().length === 0) {
            return prefixFrames;
          }
          const outEv = { ...ev };
          if (outputIndexShift !== 0 && typeof outEv.output_index === "number") outEv.output_index += outputIndexShift;
          if (typeof outEv.text === "string") outEv.text = rescued.cleanText;
          if (outEv.part && typeof outEv.part === "object") {
            outEv.part = { ...outEv.part, text: rescued.cleanText };
          }
          return prefixFrames + formatFrame(evType, outEv, hasEventHeader);
        }

        if (outputIndexShift !== 0 && typeof ev.output_index === "number") {
          return prefixFrames + formatFrame(evType, { ...ev, output_index: ev.output_index + outputIndexShift }, hasEventHeader);
        }
        return prefixFrames + rawFrame + "\n\n";
      }

      if (evType === "response.output_item.done" && ev.item && ev.item.type === "message" && ev.item.role === "assistant") {
        const itemId = String(ev.item.id || "default");
        const contentTxt = Array.isArray(ev.item.content)
          ? ev.item.content.map(p => (p && typeof p.text === "string" ? p.text : "")).join("")
          : "";
        const fullTxt = contentTxt || accumTextByItem.get(itemId) || "";

        let rescued = rescuedByItemId.get(itemId) || null;
        if (!rescued && (suppressingItems.has(itemId) || fullTxt.indexOf("<tool_call") !== -1)) {
          rescued = extractXmlToolCallsFromText(fullTxt, toolCtx);
          if (rescued) rescuedByItemId.set(itemId, rescued);
        }

        if (rescued && rescued.toolItems.length > 0) {
          let curOutIdx = typeof ev.output_index === "number" ? ev.output_index + outputIndexShift : 0;
          const frames = [];
          if (rescued.cleanText.trim().length > 0) {
            const cleanItem = {
              ...ev.item,
              content: [{ type: "output_text", text: rescued.cleanText, annotations: [] }]
            };
            frames.push(formatFrame("response.output_item.done", { ...ev, output_index: curOutIdx, item: cleanItem }, hasEventHeader));
            curOutIdx++;
          } else {
            outputIndexShift -= 1;
          }
          for (const tItem of rescued.toolItems) {
            frames.push(
              formatFrame(
                "response.output_item.added",
                { type: "response.output_item.added", output_index: curOutIdx, item: tItem },
                hasEventHeader
              )
            );
            frames.push(
              formatFrame(
                "response.output_item.done",
                { type: "response.output_item.done", output_index: curOutIdx, item: tItem },
                hasEventHeader
              )
            );
            curOutIdx++;
            outputIndexShift += 1;
          }
          return frames.join("");
        }
      }

      if (evType === "response.completed" && ev.response && typeof ev.response === "object") {
        if (rescueLeakedXmlToolCallsInResponseObj(ev.response, toolCtx, rescuedByItemId)) {
          return formatFrame(evType, ev, hasEventHeader);
        }
      }

      if (outputIndexShift !== 0 && typeof ev.output_index === "number") {
        return formatFrame(evType, { ...ev, output_index: ev.output_index + outputIndexShift }, hasEventHeader);
      }
      return rawFrame + "\n\n";
    };

    return {
      push(chunkStr) {
        buffer += chunkStr.replace(/\r\n/g, "\n");
        let out = "";
        let sepIdx;
        while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          out += processFrame(frame);
        }
        return out;
      },
      flush() {
        if (!buffer) return "";
        const rem = buffer;
        buffer = "";
        return processFrame(rem);
      }
    };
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
            const nextArgs = [...args];
            const gatewayUrl = "http://127.0.0.1:" + PORT + "/v1";
            if (!nextArgs.some(a => String(a).includes("model_providers.cliproxy.base_url"))) {
              nextArgs.push("-c", "model_providers.cliproxy.base_url=" + gatewayUrl);
            }
            try {
              if (fs.existsSync(CONFIG_TOML_PATH)) {
                const toml = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
                if (
                  toml.includes("[model_providers.lnc_hub]") &&
                  !nextArgs.some(a => String(a).includes("model_providers.lnc_hub.base_url"))
                ) {
                  nextArgs.push("-c", "model_providers.lnc_hub.base_url=" + gatewayUrl);
                }
              }
            } catch (_) {}
            args = nextArgs;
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
    const raw = String((prov && prov.baseUrl) || "").trim();
    if (raw) {
      const candidate = normalizeBaseUrl(raw);
      if (!candidate.includes("127.0.0.1:" + PORT) && !candidate.includes("localhost:" + PORT)) {
        return candidate;
      }
    }
    return readCliproxyUpstreamFromToml() || "http://127.0.0.1:8317";
  }

  function findConfiguredModel(rawModelId) {
    const raw = String(rawModelId || "").trim();
    if (!raw) return null;
    const strippedColon = raw.replace(/^cpa:/i, "");
    const strippedAny = raw.replace(/^cpa[:/]/i, "");
    return (config.models || []).find(
      m => m && (m.id === raw || m.id === strippedColon || m.id === strippedAny || String(m.id || "").replace(/^cpa[:/]/i, "") === strippedAny)
    ) || null;
  }

  function clampRequestEffort(bodyObj, targetBase, prov) {
    if (!bodyObj || typeof bodyObj !== "object" || !bodyObj.model) return bodyObj;
    const rawModelId = String(bodyObj.model);
    const cm = findConfiguredModel(rawModelId);
    bodyObj.model = normalizeWireModelForUpstream(rawModelId, targetBase, prov);
    const isOfficialOpenAiTarget = /(?:^|\/\/)(?:api\.openai\.com|chatgpt\.com)(?:\/|:|$)/i.test(String(targetBase || ""));
    if (!cm) {
      if (!isOfficialOpenAiTarget) {
        const downgradeHigh = rawEff => {
          const e = String(rawEff || "").toLowerCase();
          return (e === "max" || e === "ultra" || e === "persistent") ? "xhigh" : rawEff;
        };
        if (bodyObj.reasoning && typeof bodyObj.reasoning === "object" && bodyObj.reasoning.effort) {
          bodyObj.reasoning.effort = downgradeHigh(bodyObj.reasoning.effort);
        }
        if (bodyObj.reasoning_effort) {
          bodyObj.reasoning_effort = downgradeHigh(bodyObj.reasoning_effort);
        }
      }
      return bodyObj;
    }
    const valid = Array.isArray(cm.effortLevels) ? cm.effortLevels.filter(x => VALID_EFFORTS.includes(x)) : [];
    if (cm.reasoningType === "none" || valid.length === 0) {
      delete bodyObj.reasoning;
      delete bodyObj.reasoning_effort;
      return bodyObj;
    }
    const wireOrder = ["low", "medium", "high", "xhigh"];
    const wireValid = valid
      .map(x => ((x === "max" || x === "ultra" || x === "persistent") ? "xhigh" : x))
      .filter(x => wireOrder.includes(x));
    const effectiveValid = wireValid.length > 0 ? Array.from(new Set(wireValid)) : ["medium"];
    const clampOne = rawEff => {
      let e = String(rawEff || "").toLowerCase();
      if (e === "max" || e === "ultra" || e === "persistent") e = "xhigh";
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
      const cm = findConfiguredModel(modelId);
      if (cm && cm.enabled !== false && cm.providerId) {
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
            lastGatewayCall,
            modRegistry: global.__LNC_MOD_REGISTRY__
              ? {
                  version: global.__LNC_MOD_REGISTRY__.version,
                  roots: global.__LNC_MOD_REGISTRY__.roots,
                  loadedMainMods: global.__LNC_MOD_REGISTRY__.loadedMainMods,
                  stats: global.__LNC_MOD_REGISTRY__.stats,
                  cjsTransforms: (global.__LNC_MOD_REGISTRY__.cjsTransforms || []).map(t => ({
                    id: t.id,
                    status: t.status,
                    hits: t.hits,
                    errors: t.errors
                  })),
                  webviewTransforms: (global.__LNC_MOD_REGISTRY__.webviewTransforms || []).map(t => ({
                    id: t.id,
                    status: t.status,
                    hits: t.hits,
                    errors: t.errors
                  }))
                }
              : null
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
        if (rawBody.length > 0) {
          try {
            bodyObj = JSON.parse(rawBody.toString("utf8"));
          } catch (_) {}
        }
        const initialModelId = bodyObj && bodyObj.model ? String(bodyObj.model) : pathname;
        const prov = resolveProviderForModel(initialModelId);
        const targetBase = resolveUpstreamBaseUrl(prov);
        let outBody = rawBody;
        const responsesToolRescueCtx = pathname === "/v1/responses" ? buildResponsesToolRescueContext(bodyObj) : null;
        if (bodyObj) {
          try {
            clampRequestEffort(bodyObj, targetBase, prov);
            recoverUnpairedFunctionCallOutputs(bodyObj);
            sanitizeRequestCallIds(bodyObj);
            if (pathname === "/v1/responses") {
              pruneOversizedDirectTools(bodyObj, initialModelId);
            }
            pruneOversizedRequestImages(bodyObj);
            outBody = Buffer.from(JSON.stringify(bodyObj), "utf8");
          } catch (_) {}
        }
        const modelId = bodyObj && bodyObj.model ? String(bodyObj.model) : initialModelId;
        const targetUrl = new URL(targetBase + pathname + reqUrl.search);
        const mod = targetUrl.protocol === "https:" ? https : http;

        const outHeaders = { ...req.headers };
        delete outHeaders.host;
        delete outHeaders["content-length"];
        delete outHeaders["transfer-encoding"];
        outHeaders["accept-encoding"] = "identity";
        if (outBody && outBody.length > 0) {
          outHeaders["content-length"] = String(outBody.length);
        }
        if (prov.apiKey) {
          outHeaders.authorization = "Bearer " + prov.apiKey;
        }
        applyAgentHubDefaultHeaders(outHeaders, targetBase, prov);

        // Auto-retry transient CPA cold-start ("unknown provider for model ...") and OAuth pool
        // mismatch ("model_not_in_accessible_catalog") HTTP 400/404 responses so a 4-second CPA
        // auth-reload window never aborts an active Codex turn with "This model isn't available".
        const RETRY_DELAYS_MS = [1500, 3000, 5000];
        const isTransientUpstreamModelNotFound = (status, rawJsonText) => {
          if (status === 502 || status === 503 || status === 504) return true;
          if (status !== 400 && status !== 404) return false;
          const low = String(rawJsonText || "").toLowerCase();
          return (
            low.includes("unknown provider for model") ||
            low.includes("model_not_in_accessible_catalog") ||
            low.includes("is not supported when using codex with a chatgpt account") ||
            low.includes("all upstream model candidates failed")
          );
        };

        const forwardAttempt = attempt => {
          if (res.writableEnded || res.destroyed) return;
          const proxyReq = mod.request(
            targetUrl,
            {
              method: req.method,
              headers: outHeaders,
              rejectUnauthorized: false
            },
            proxyRes => {
              const status = proxyRes.statusCode || 502;
              const cType = String((proxyRes.headers && proxyRes.headers["content-type"]) || "").toLowerCase();
              const cEnc = String((proxyRes.headers && proxyRes.headers["content-encoding"]) || "").toLowerCase();
              const isUncompressed = !cEnc || cEnc === "identity";

              if (
                attempt < RETRY_DELAYS_MS.length &&
                (status === 502 || status === 503 || status === 504) &&
                !cType.includes("application/json")
              ) {
                proxyRes.resume();
                setTimeout(() => forwardAttempt(attempt + 1), RETRY_DELAYS_MS[attempt]);
                return;
              }

              if (isUncompressed && cType.includes("text/event-stream")) {
                recordGatewayCall({
                  model: modelId,
                  providerName: prov.name,
                  status,
                  latencyMs: Date.now() - startedAt,
                  ok: status >= 200 && status < 400,
                  note: attempt > 0 ? "Recovered after " + attempt + " retry" : ""
                });
                const respHeaders = { ...proxyRes.headers };
                delete respHeaders["content-length"];
                res.writeHead(status, respHeaders);
                if (responsesToolRescueCtx && status >= 200 && status < 300) {
                  const sseRescue = createResponsesSseToolRescueTransformer(responsesToolRescueCtx);
                  proxyRes.on("data", chunk => {
                    const transformed = sseRescue.push(chunk.toString("utf8"));
                    if (transformed) res.write(sanitizeWireTextCallIds(transformed));
                  });
                  proxyRes.on("end", () => {
                    const tail = sseRescue.flush();
                    if (tail) res.write(sanitizeWireTextCallIds(tail));
                    res.end();
                  });
                  proxyRes.on("error", () => {
                    try { res.end(); } catch (_) {}
                  });
                  return;
                }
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
                  if (attempt < RETRY_DELAYS_MS.length && isTransientUpstreamModelNotFound(status, rawTxt)) {
                    setTimeout(() => forwardAttempt(attempt + 1), RETRY_DELAYS_MS[attempt]);
                    return;
                  }
                  recordGatewayCall({
                    model: modelId,
                    providerName: prov.name,
                    status,
                    latencyMs: Date.now() - startedAt,
                    ok: status >= 200 && status < 400,
                    note: attempt > 0 ? "Recovered after " + attempt + " retry" : ""
                  });
                  let finalJsonTxt = rawTxt;
                  if (responsesToolRescueCtx && status >= 200 && status < 300 && rawTxt.indexOf("<tool_call") !== -1) {
                    try {
                      const parsedResp = JSON.parse(rawTxt);
                      if (rescueLeakedXmlToolCallsInResponseObj(parsedResp, responsesToolRescueCtx, null)) {
                        finalJsonTxt = JSON.stringify(parsedResp);
                      }
                    } catch (_) {}
                  }
                  const sanitizedTxt = sanitizeWireTextCallIds(finalJsonTxt);
                  const outBuf = Buffer.from(sanitizedTxt, "utf8");
                  const respHeaders = { ...proxyRes.headers };
                  delete respHeaders["transfer-encoding"];
                  respHeaders["content-length"] = String(outBuf.length);
                  res.writeHead(status, respHeaders);
                  res.end(outBuf);
                });
                proxyRes.on("error", () => {
                  try { res.end(); } catch (_) {}
                });
                return;
              }

              recordGatewayCall({
                model: modelId,
                providerName: prov.name,
                status,
                latencyMs: Date.now() - startedAt,
                ok: status >= 200 && status < 400,
                note: attempt > 0 ? "Recovered after " + attempt + " retry" : ""
              });
              res.writeHead(status, proxyRes.headers);
              proxyRes.pipe(res);
            }
          );
          proxyReq.on("error", err => {
            if (attempt < RETRY_DELAYS_MS.length && !res.headersSent) {
              setTimeout(() => forwardAttempt(attempt + 1), RETRY_DELAYS_MS[attempt]);
              return;
            }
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
        };

        forwardAttempt(0);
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
