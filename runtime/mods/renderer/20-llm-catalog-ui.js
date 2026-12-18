/*LNC_CODEX_RENDERER_UI_V1*/
;(function() {
  if (typeof window === "undefined" || window.__LNC_CODEX_RENDERER_INITIALIZED__) return;
  window.__LNC_CODEX_RENDERER_INITIALIZED__ = true;

  const GATEWAY_BASE = "http://127.0.0.1:18321";
  const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
  const EFFORT_LABELS = {
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra",
    max: "Max",
    ultra: "Ultra",
    persistent: "Persistent"
  };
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
      window.__LNC_CODEX_NEW_SET__ = new Set();
      if (harnessState && Array.isArray(harnessState.builtInModels)) {
        for (const bm of harnessState.builtInModels) {
          if (bm && bm.id && bm.isNew) {
            window.__LNC_CODEX_NEW_SET__.add(bm.id);
          }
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
      window.__lncCodexLastActiveConv = conv;
      if (typeof window.__lncOnCodexActiveConvUsage === "function") {
        try { window.__lncOnCodexActiveConvUsage(conv); } catch (_) {}
      }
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
      const bVis = harnessState.config.builtInVisibility || {};
      const isVisibleBuiltIn = (harnessState.builtInModels || []).some(
        b => b && b.id === selectedModelId && (bVis[b.id] || b.placement) !== "hidden"
      );
      if (isVisibleBuiltIn && harnessState.hasSubLogin) {
        return {
          ...params,
          edits: [
            ...params.edits,
            { keyPath: "model_provider", value: "openai", mergeStrategy: "replace" }
          ]
        };
      }
      const cm = (harnessState.config.models || []).find(m => m && (m.id === selectedModelId || m.id === cleanId) && m.enabled !== false);
      if (cm) {
        return {
          ...params,
          edits: [
            ...params.edits,
            { keyPath: "model_provider", value: "lnc_gateway", mergeStrategy: "replace" }
          ]
        };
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

      const newSet = window.__LNC_CODEX_NEW_SET__ || new Set();
      const mainOpts = [];
      const overflowOpts = [];
      for (const opt of options) {
        if (!opt) continue;
        const origOnSelect = opt.onSelect;
        const optLabel = newSet.has(opt.id) && typeof opt.label === "string" && !opt.label.includes("NEW")
          ? opt.label + " · NEW"
          : opt.label;
        const cleanOpt = {
          ...opt,
          label: optLabel,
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

      /* Settings Panel Container (guaranteed independent vertical scroll) */
      #lnc-codex-settings-panel {
        display: block;
        flex: 1 1 0% !important;
        width: 100%;
        height: 100% !important;
        max-height: 100% !important;
        min-height: 0 !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        background-color: var(--lnc-codex-pane-bg, var(--color-surface, #ffffff));
        color: var(--color-text-default, inherit);
        font-size: 13px;
        font-weight: 400;
        line-height: 1.45;
        user-select: none;
      }
      .lnc-codex-page-wrap {
        max-width: 56rem;
        margin: 0 auto;
        padding: 0 var(--padding-panel, 24px) 44px var(--padding-panel, 24px);
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .lnc-codex-page-header {
        position: sticky;
        top: 0;
        z-index: 35;
        background-color: var(--lnc-codex-pane-bg, var(--color-surface, #ffffff));
        padding: 20px 0 14px 0;
        border-bottom: 1px solid rgba(128, 128, 135, 0.16);
        display: flex;
        align-items: center;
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
      .lnc-codex-pill-new {
        display: inline-flex;
        align-items: center;
        height: 18px;
        padding: 0 6px;
        border-radius: 5px;
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.03em;
        color: #15803d;
        background: rgba(22, 163, 74, 0.12);
        border: 1px solid rgba(22, 163, 74, 0.28);
        white-space: nowrap;
        flex-shrink: 0;
      }
      :root[data-theme="dark"] .lnc-codex-pill-new {
        color: #4ade80;
        background: rgba(34, 197, 94, 0.16);
        border-color: rgba(34, 197, 94, 0.32);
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
  window.__lncGetCodexSettingsContainer = getSettingsContentContainer;

  let cachedInactiveNavClasses = null;
  let cachedActiveNavDiffClasses = ["bg-primary-ghost-hover", "text-emphasis"];

  function learnCodexSidebarClasses(nav) {
    if (!nav) return;
    const nativeBtns = Array.from(nav.querySelectorAll("button[data-settings-panel-slug]:not([data-lnc-sidebar-item])"));
    if (nativeBtns.length < 2) return;
    const activeNative =
      nativeBtns.find(b => b.getAttribute("aria-current") === "page" || b.getAttribute("data-active") === "true" || b.classList.contains("bg-primary-ghost-hover")) ||
      nativeBtns[0];
    const inactiveNative = nativeBtns.find(b => b !== activeNative) || nativeBtns[1];
    if (!inactiveNative) return;
    const inactiveSet = new Set(inactiveNative.className.split(/\s+/).filter(Boolean));
    const activeTokens = activeNative ? activeNative.className.split(/\s+/).filter(Boolean) : [];
    const diff = activeTokens.filter(t => !inactiveSet.has(t));
    cachedInactiveNavClasses = Array.from(inactiveSet).join(" ");
    if (diff.length > 0) cachedActiveNavDiffClasses = diff;
  }

  window.__lncGetCodexSidebarBaseClass = function(nav) {
    learnCodexSidebarClasses(nav);
    return (
      cachedInactiveNavClasses ||
      "group relative flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm select-none focus:outline-none text-foreground hover:bg-primary-ghost-hover"
    );
  };

  function syncSidebarActiveHighlight(nav, externalCustomSlug) {
    if (!nav) return;
    learnCodexSidebarClasses(nav);
    const activeCustom = externalCustomSlug !== undefined ? externalCustomSlug : activeSettingsTab;
    const allButtons = nav.querySelectorAll("button[data-settings-panel-slug]");
    allButtons.forEach(btn => {
      const slug = btn.getAttribute("data-settings-panel-slug");
      const isCustom = btn.getAttribute("data-lnc-sidebar-item") === "true";
      if (activeCustom) {
        const isTarget = slug === activeCustom;
        if (isCustom) {
          if (cachedInactiveNavClasses) {
            btn.className = cachedInactiveNavClasses;
          }
          cachedActiveNavDiffClasses.forEach(cls => btn.classList.toggle(cls, isTarget));
          btn.style.backgroundColor = isTarget ? "rgba(128, 128, 135, 0.14)" : "transparent";
          btn.setAttribute("aria-current", isTarget ? "page" : "false");
        } else {
          const hasActive = cachedActiveNavDiffClasses.some(cls => btn.classList.contains(cls)) || btn.getAttribute("aria-current") === "page";
          if (hasActive) {
            btn.setAttribute("data-lnc-was-active", "true");
            cachedActiveNavDiffClasses.forEach(cls => btn.classList.remove(cls));
            btn.style.backgroundColor = "transparent";
          }
        }
      } else {
        if (isCustom) {
          if (cachedInactiveNavClasses) btn.className = cachedInactiveNavClasses;
          cachedActiveNavDiffClasses.forEach(cls => btn.classList.remove(cls));
          btn.style.backgroundColor = "";
          btn.removeAttribute("aria-current");
        } else if (btn.getAttribute("data-lnc-was-active") === "true") {
          btn.removeAttribute("data-lnc-was-active");
          cachedActiveNavDiffClasses.forEach(cls => btn.classList.add(cls));
          btn.style.backgroundColor = "";
        }
      }
    });
  }
  window.__lncSyncCodexSidebarActive = syncSidebarActiveHighlight;

  function resolveCodexOpaqueBg(startEl) {
    let cur = startEl;
    while (cur && cur !== document.documentElement) {
      try {
        const bg = window.getComputedStyle(cur).backgroundColor || "";
        const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
        if (m) {
          const alpha = m[4] === undefined ? 1 : Number(m[4]);
          if (alpha >= 0.92) return `rgb(${m[1]}, ${m[2]}, ${m[3]})`;
        }
      } catch (_) {}
      cur = cur.parentElement;
    }
    const isDark = document.documentElement.classList.contains("dark") || document.documentElement.getAttribute("data-theme") === "dark";
    return isDark ? "#141417" : "#ffffff";
  }
  window.__lncResolveCodexOpaqueBg = resolveCodexOpaqueBg;

  function setActiveCodexCustomPanel(ownerPanelId) {
    const container = getSettingsContentContainer();
    if (!container) return;
    const LNC_PANELS = new Set(["lnc-codex-settings-panel", "lnc-mod-manager-panel", "lnc-codex-meter-panel"]);
    if (ownerPanelId) {
      container.style.overflow = "hidden";
      const exactBg = resolveCodexOpaqueBg(container);
      Array.from(container.children).forEach(ch => {
        if (ch.id === ownerPanelId) {
          ch.style.setProperty("--lnc-codex-pane-bg", exactBg);
          ch.style.display = "block";
        } else {
          if (!LNC_PANELS.has(ch.id) && ch.style.display !== "none") {
            ch.setAttribute("data-lnc-hidden-native", "1");
          }
          ch.style.display = "none";
        }
      });
    } else {
      container.style.overflow = "";
      Array.from(container.children).forEach(ch => {
        if (LNC_PANELS.has(ch.id)) {
          ch.style.display = "none";
        } else if (ch.getAttribute("data-lnc-hidden-native") === "1" || ch.style.display === "none") {
          ch.removeAttribute("data-lnc-hidden-native");
          ch.style.display = "";
        }
      });
    }
  }
  window.__lncSetActiveCodexCustomPanel = setActiveCodexCustomPanel;

  window.__lncDeactivateCatalogStateOnly = function() {
    activeSettingsTab = null;
    closeFloatingPopover();
    const p = document.getElementById("lnc-codex-settings-panel");
    if (p) p.style.display = "none";
  };

  function closeCustomSettingsPanel(switchingToAnotherLncTab) {
    activeSettingsTab = null;
    closeFloatingPopover();
    if (switchingToAnotherLncTab) {
      const p = document.getElementById("lnc-codex-settings-panel");
      if (p) p.style.display = "none";
      return;
    }
    if (typeof window.__lncDeactivateModManagerStateOnly === "function") {
      window.__lncDeactivateModManagerStateOnly();
    }
    if (typeof window.__lncDeactivateCodexMeterStateOnly === "function") {
      window.__lncDeactivateCodexMeterStateOnly();
    }
    window.__lncModPanelOpen = false;
    setActiveCodexCustomPanel(null);
    const nav = document.querySelector('nav.sidebar-navigation[aria-label="Settings"], nav.sidebar-navigation');
    if (nav) syncSidebarActiveHighlight(nav, null);
  }

  async function openCustomSettingsTab(slug) {
    if (typeof window.__lncDeactivateModManagerStateOnly === "function") {
      window.__lncDeactivateModManagerStateOnly();
    }
    if (typeof window.__lncDeactivateCodexMeterStateOnly === "function") {
      window.__lncDeactivateCodexMeterStateOnly();
    }
    window.__lncModPanelOpen = false;
    activeSettingsTab = slug;
    closeFloatingPopover();
    injectStyles();
    const nav = document.querySelector('nav.sidebar-navigation[aria-label="Settings"], nav.sidebar-navigation');
    syncSidebarActiveHighlight(nav, slug);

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
            <div style="display: flex; align-items: center; gap: 8px;">
              <h1 class="lnc-codex-page-title">LLM Providers</h1>
              <span class="lnc-codex-pill-custom">v1.2.0</span>
            </div>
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
                <span class="lnc-codex-pill-builtin">Sub · Codex</span>
                ${bm.isNew ? '<span class="lnc-codex-pill-new" title="Newly discovered in your Codex subscription">NEW</span>' : ""}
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
                  <label class="lnc-codex-field-label">Model ID (Sub · Codex)</label>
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
            ? `<span class="lnc-codex-pill-builtin" title="Also available via ChatGPT Subscription">Sub · Codex</span>`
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
            <div style="display: flex; align-items: center; gap: 8px;">
              <h1 class="lnc-codex-page-title">Model Catalog</h1>
              <span class="lnc-codex-pill-custom">v1.3.0</span>
            </div>
            <div class="lnc-codex-page-subtitle">
              Unified model order, placement, display names, and live subscription sync for Sub · Codex and Custom Provider models.
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <button type="button" class="lnc-codex-btn" data-lnc-action="fetch-all-providers" ${isBusy ? "disabled" : ""}>Refresh models</button>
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
              <button type="button" class="lnc-codex-btn" data-lnc-action="group-order" data-order-mode="builtin-first">Sub first</button>
              <button type="button" class="lnc-codex-btn" data-lnc-action="keep-single-builtin">Keep 1 Sub</button>
              <button type="button" class="lnc-codex-btn" data-lnc-action="restore-builtins">Restore Sub</button>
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

    let panel = document.getElementById("lnc-codex-settings-panel");
    if (!panel || !container.contains(panel)) {
      panel = document.createElement("div");
      panel.id = "lnc-codex-settings-panel";
      panel.className = "h-full min-h-0 electron:bg-surface windows:rounded-tl-lg";
      container.appendChild(panel);
      bindPanelEvents(panel);
    }
    setActiveCodexCustomPanel("lnc-codex-settings-panel");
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
        harnessState.config.subModelAcked = harnessState.config.subModelAcked || {};
        harnessState.config.subModelAcked[sourceId] = true;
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
          harnessState.config.subModelAcked = harnessState.config.subModelAcked || {};
          harnessState.config.subModelAcked[modelId] = true;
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
        const isCustomFirst = mode === "custom-first";
        harnessState.config.customModelsFirst = isCustomFirst;
        harnessState.config.unifiedModelOrder = isCustomFirst
          ? [...orderedCustom, ...orderedBuiltIn]
          : [...orderedBuiltIn, ...orderedCustom];
        await callBridge("saveConfig", harnessState.config);
        setStatus(isCustomFirst ? "Ordered Custom models first." : "Ordered Sub · Codex models first.", false);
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
          effortLevels: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"],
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
      if (activeSettingsTab || window.__lncModPanelOpen || window.__lncCodexMeterOpen) {
        closeCustomSettingsPanel(false);
      }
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
          const slug = btn.getAttribute("data-settings-panel-slug") || "";
          if (slug === "lnc-llm-providers" || slug === "lnc-model-catalog") {
            ev.preventDefault();
            ev.stopPropagation();
            openCustomSettingsTab(slug);
          } else if (slug.startsWith("lnc-")) {
            if (activeSettingsTab) closeCustomSettingsPanel(true);
          } else if (activeSettingsTab || window.__lncModPanelOpen || window.__lncCodexMeterOpen) {
            closeCustomSettingsPanel(false);
          }
        },
        true
      );
    }

    if (nav.querySelector('button[data-settings-panel-slug="lnc-llm-providers"]')) {
      return;
    }

    const baseClass = window.__lncGetCodexSidebarBaseClass(nav);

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
