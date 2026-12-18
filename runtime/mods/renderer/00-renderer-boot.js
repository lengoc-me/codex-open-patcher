/*LNC_CODEX_RENDERER_BOOT_MOD_V1*/
;(function() {
  "use strict";
  if (window.__LNC_RENDERER_BOOT_ACTIVE__) return;
  window.__LNC_RENDERER_BOOT_ACTIVE__ = true;

  // Semantic Statsig Feature Gates unlocked at runtime before React/Statsig loads
  // Replaces binary ASAR regex patches J (Computer Use), K (Codex Mobile), and S (Ultra)
  const UNLOCKED_STATSIG_GATES = [
    "1506311413", // computer_use (Any App)
    "410065390",  // browser_use_external (Google Chrome)
    "410262010",  // browser_use (In-app Browser)
    "1042620455", // remote_control_features_visible (Codex Mobile)
    "2798711298", // codex_mobile_onboarding
    "1186680773", // multiAgentMode / Ultra effort
    "3693343337"  // local coding-model reasoning efforts & Persistent mode in Settings
  ];

  function patchDefaultReasoningEffortVisibility(node) {
    if (!node || typeof node !== "object") return false;
    let changed = false;
    const vis = node.reasoning_effort_visibility || node.reasoningEffortVisibility;
    if (vis && typeof vis === "object" && vis.uses_defaults === true && Array.isArray(vis.enabled)) {
      for (const lvl of ["max", "ultra", "persistent"]) {
        if (!vis.enabled.includes(lvl)) {
          vis.enabled.push(lvl);
          changed = true;
        }
      }
    }
    return changed;
  }

  function patchStatsigInitializePayload(jsonObj) {
    if (!jsonObj || typeof jsonObj !== "object") return jsonObj;
    if (!jsonObj.feature_gates || typeof jsonObj.feature_gates !== "object") {
      jsonObj.feature_gates = {};
    }
    for (const gateId of UNLOCKED_STATSIG_GATES) {
      const existing = jsonObj.feature_gates[gateId];
      jsonObj.feature_gates[gateId] = Object.assign(
        {
          name: gateId,
          value: true,
          rule_id: "lnc_mod_override",
          secondary_exposures: []
        },
        typeof existing === "object" && existing !== null ? existing : {},
        { value: true }
      );
    }
    return jsonObj;
  }

  // Clear or patch cached Statsig snapshots in IndexedDB (`codex-statsig-bootstrap-v1`)
  // so cold offline boot also sees unlocked gates immediately.
  function syncStatsigIndexedDbCache() {
    try {
      if (typeof indexedDB === "undefined") return;
      const req = indexedDB.open("codex-statsig-bootstrap-v1");
      req.onsuccess = function() {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains("snapshots")) {
            db.close();
            return;
          }
          const tx = db.transaction("snapshots", "readwrite");
          const store = tx.objectStore("snapshots");
          const getAllReq = store.getAll();
          getAllReq.onsuccess = function() {
            try {
              const rows = getAllReq.result || [];
              for (const row of rows) {
                if (row && typeof row.data === "string") {
                  try {
                    const parsed = JSON.parse(row.data);
                    patchStatsigInitializePayload(parsed);
                    row.data = JSON.stringify(parsed);
                    store.put(row);
                  } catch (_) {}
                } else if (row && typeof row.data === "object" && row.data !== null) {
                  patchStatsigInitializePayload(row.data);
                  store.put(row);
                }
              }
            } catch (_) {}
          };
          tx.oncomplete = function() {
            try { db.close(); } catch (_) {}
          };
        } catch (_) {}
      };
    } catch (_) {}
  }

  syncStatsigIndexedDbCache();

  // Wrap window.fetch before Rspack entry modules execute
  if (typeof window.fetch === "function" && !window.fetch.__lncStatsigWrapped) {
    const origFetch = window.fetch.bind(window);
    const wrappedFetch = async function(input, init) {
      const resp = await origFetch(input, init);
      try {
        const url = typeof input === "string"
          ? input
          : (input && typeof input.url === "string" ? input.url : "");
        if (url.includes("ab.chatgpt.com/v1/initialize")) {
          const cloned = resp.clone();
          const json = await cloned.json();
          patchStatsigInitializePayload(json);
          const headers = new Headers(resp.headers);
          headers.delete("content-length");
          headers.delete("content-encoding");
          return new Response(JSON.stringify(json), {
            status: resp.status,
            statusText: resp.statusText,
            headers
          });
        }
        if (url.includes("/backend-api/") && resp.ok) {
          const ct = String(resp.headers.get("content-type") || "");
          if (ct.includes("application/json")) {
            const cloned = resp.clone();
            const json = await cloned.json();
            if (patchDefaultReasoningEffortVisibility(json)) {
              const headers = new Headers(resp.headers);
              headers.delete("content-length");
              headers.delete("content-encoding");
              return new Response(JSON.stringify(json), {
                status: resp.status,
                statusText: resp.statusText,
                headers
              });
            }
          }
        }
      } catch (_) {}
      return resp;
    };
    wrappedFetch.__lncStatsigWrapped = true;
    window.fetch = wrappedFetch;
  }

  window.__LNC_RENDERER_MODS__ = {
    bootedAt: Date.now(),
    unlockedStatsigGates: UNLOCKED_STATSIG_GATES
  };
})();
