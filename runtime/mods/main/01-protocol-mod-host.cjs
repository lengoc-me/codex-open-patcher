"use strict";
/**
 * Layer 1 Mod: Protocol Mod Host (01-protocol-mod-host.cjs)
 *
 * Hooks Electron protocol.registerSchemesAsPrivileged and protocol.handle("app")
 * BEFORE early-bootstrap.orig.js registers the app://- custom scheme:
 *
 * 1. Forces codeCache: false on scheme "app" so Chromium never serves stale
 *    V8 custom-protocol bytecode when external mods or transforms change.
 * 2. Serves app://-/__lnc_mods__/<file> from ~/.codex/mods/renderer/ and
 *    <appDir>/tools/mods/renderer/ under same-origin app://-, cleanly
 *    satisfying webview/index.html strict script-src 'self' CSP.
 * 3. Injects configured renderer boot/UI <script> tags into index.html and
 *    detached-window.html on the fly in memory.
 * 4. Runs registered webview-js chunk transforms (transforms/renderer-*.cjs)
 *    on app://-/assets/<chunk>.js on the fly in memory with per-mod try/catch
 *    fault isolation and SHA256 disk caching (~/.codex/cache/mod-transforms/),
 *    leaving resources/webview.asar (375 MB) 100% untouched on disk!
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

function getMimeType(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return "application/javascript; charset=utf-8";
  }
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function buildInjectedHeadTags(registry) {
  const tags = [];
  for (const mod of registry.rendererMods || []) {
    let ver = "1";
    try {
      if (mod.fullPath && fs.existsSync(mod.fullPath)) {
        ver = String(Math.floor(fs.statSync(mod.fullPath).mtimeMs));
      }
    } catch (_) {}
    const srcUrl = `${mod.urlPath}?v=${ver}`;
    if (mod.inject === "head-sync") {
      tags.push(`<script src="${srcUrl}"></script>`);
    } else if (mod.inject === "head-module") {
      tags.push(`<script type="module" src="${srcUrl}"></script>`);
    } else {
      tags.push(`<script defer src="${srcUrl}"></script>`);
    }
  }
  return tags.join("");
}

function injectHtmlBootScripts(html, registry) {
  if (!html || html.includes("/__lnc_mods__/")) return html;
  const tags = buildInjectedHeadTags(registry);
  if (!tags) return html;
  // Place right after Content-Security-Policy meta tag or before </head>
  const headCloseIdx = html.indexOf("</head>");
  if (headCloseIdx !== -1) {
    return html.slice(0, headCloseIdx) + tags + html.slice(headCloseIdx);
  }
  return tags + html;
}

function getCacheDir() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const dir = path.join(codexHome, "cache", "mod-transforms");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (_) {}
  return dir;
}

function transformWebviewJs(rawText, pathname, registry, cacheDir) {
  const active = (registry.webviewTransforms || []).filter(
    t => t.status === "ready" && typeof t.apply === "function"
  );
  if (active.length === 0) return rawText;

  const chunkHash = crypto.createHash("sha256").update(rawText, "utf8").digest("hex").slice(0, 24);
  const cacheKey = `${registry.transformsFingerprint || "v1"}-${chunkHash}.js`;
  const cachePath = cacheDir ? path.join(cacheDir, cacheKey) : null;

  if (cachePath) {
    try {
      if (fs.existsSync(cachePath)) {
        registry.stats.webviewCacheHits++;
        return fs.readFileSync(cachePath, "utf8");
      }
    } catch (_) {}
  }

  let current = rawText;
  let changedAny = false;
  for (const tr of active) {
    try {
      const res = tr.apply(current, pathname);
      if (typeof res === "string" && res !== current) {
        current = res;
        changedAny = true;
        tr.hits++;
      } else if (res && typeof res === "object" && typeof res.code === "string" && res.code !== current) {
        current = res.code;
        changedAny = true;
        tr.hits++;
      }
    } catch (err) {
      registry.stats.transformErrors++;
      if (tr.errors.length < 10) {
        tr.errors.push(`${pathname}: ${String(err && err.message ? err.message : err)}`);
      }
    }
  }

  if (changedAny) {
    registry.stats.webviewFilesTransformed++;
  }
  if (cachePath && changedAny) {
    try {
      const tmp = `${cachePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, current, "utf8");
      fs.renameSync(tmp, cachePath);
    } catch (_) {}
  }
  return current;
}

function cloneHeadersWithoutLength(origHeaders, contentType) {
  const headers = new Headers();
  if (origHeaders && typeof origHeaders.forEach === "function") {
    origHeaders.forEach((value, key) => {
      const lower = String(key).toLowerCase();
      if (lower === "content-length" || lower === "content-encoding") return;
      headers.set(key, value);
    });
  }
  if (contentType) {
    headers.set("content-type", contentType);
  }
  headers.set("cache-control", "no-store");
  return headers;
}

function activate({ registry }) {
  let electron = null;
  try {
    electron = require("electron");
  } catch (_) {
    return;
  }
  if (!electron || !electron.protocol) return;
  const protocol = electron.protocol;
  if (protocol.__lncProtocolModHostActive) return;
  protocol.__lncProtocolModHostActive = true;

  const cacheDir = getCacheDir();

  // 1. Disable custom-protocol V8 bytecode cache on `app://` so live transforms always take effect
  if (typeof protocol.registerSchemesAsPrivileged === "function") {
    const origRegister = protocol.registerSchemesAsPrivileged.bind(protocol);
    protocol.registerSchemesAsPrivileged = function(customSchemes) {
      try {
        if (Array.isArray(customSchemes)) {
          customSchemes = customSchemes.map(entry => {
            if (entry && entry.scheme === "app" && entry.privileges) {
              return Object.assign({}, entry, {
                privileges: Object.assign({}, entry.privileges, { codeCache: false })
              });
            }
            return entry;
          });
        }
      } catch (_) {}
      return origRegister(customSchemes);
    };
  }

  function wrapAppProtocolHandler(origHandler) {
    return async function lncAppProtocolHandler(request) {
      let urlObj = null;
      try {
        urlObj = new URL(request.url);
      } catch (_) {
        return origHandler(request);
      }

      const pathname = decodeURIComponent(urlObj.pathname || "/");

      // A. Serve external renderer plugin files under `app://-/__lnc_mods__/*`
      if (pathname.startsWith("/__lnc_mods__/")) {
        const subPath = pathname.slice("/__lnc_mods__/".length);
        if (subPath === "manifest.json") {
          return new Response(
            JSON.stringify(
              {
                version: registry.version,
                transformsFingerprint: registry.transformsFingerprint,
                rendererMods: (registry.rendererMods || []).map(m => ({
                  id: m.id,
                  urlPath: m.urlPath,
                  inject: m.inject
                }))
              },
              null,
              2
            ),
            {
              status: 200,
              headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
            }
          );
        }
        const safeRel = path.posix.normalize(subPath).replace(/^(\.\.(\/|\\|$))+/, "");
        const resolved = registry.resolveModFile("renderer/" + safeRel);
        if (!resolved) {
          return new Response("/* LNC mod not found */", {
            status: 404,
            headers: { "content-type": "application/javascript; charset=utf-8" }
          });
        }
        const body = fs.readFileSync(resolved.fullPath);
        return new Response(body, {
          status: 200,
          headers: {
            "content-type": getMimeType(resolved.fullPath),
            "cache-control": "no-store"
          }
        });
      }

      // B. Forward to stock `app://` handler (which reads unmodified `webview.asar`)
      const origResponse = await origHandler(request);
      if (!origResponse || origResponse.status !== 200) {
        return origResponse;
      }

      // C. Inject `<head>` renderer mod tags into HTML entrypoints
      if (
        pathname === "/" ||
        pathname === "/index.html" ||
        pathname.endsWith(".html")
      ) {
        try {
          const rawHtml = await origResponse.text();
          const nextHtml = injectHtmlBootScripts(rawHtml, registry);
          return new Response(nextHtml, {
            status: origResponse.status,
            statusText: origResponse.statusText,
            headers: cloneHeadersWithoutLength(origResponse.headers, "text/html; charset=utf-8")
          });
        } catch (_) {
          return origResponse;
        }
      }

      // D. Run isolated fail-open JS transforms on Rspack renderer chunks
      if (pathname.startsWith("/assets/") && pathname.endsWith(".js")) {
        try {
          const rawJs = await origResponse.text();
          const nextJs = transformWebviewJs(rawJs, "webview" + pathname, registry, cacheDir);
          return new Response(nextJs, {
            status: origResponse.status,
            statusText: origResponse.statusText,
            headers: cloneHeadersWithoutLength(
              origResponse.headers,
              "application/javascript; charset=utf-8"
            )
          });
        } catch (_) {
          return origResponse;
        }
      }

      return origResponse;
    };
  }

  // 2. Wrap `protocol.handle("app", ...)` AND Owl's fast-path `handleWithAssets` (if present!)
  // NOTE: Owl ships an internal `s.handleWithAssets("app", { archivePath, directory: "webview/assets", ... }, fallbackHandler)`
  // in C++ that serves `/assets/*` directly from `webview.asar` bypassing JS `fallbackHandler` UNLESS we redirect
  // `handleWithAssets` (or force `protocol.handle("app", wrappedHandler)`)!
  // Let's check: in `early-bootstrap.js` line 3007:
  // `s.handleWithAssets ? s.handleWithAssets("app", {...}, o) : c.protocol.handle("app", o)`
  // Wrapping `protocol.handle` AND disabling/wrapping `handleWithAssets` on `electron.protocol` (or `process._linkedBinding`)
  // ensures `/assets/*.js` ALWAYS flows through our SHA256-cached `wrappedHandler`!
  if (typeof protocol.handle === "function") {
    const origHandle = protocol.handle.bind(protocol);
    protocol.handle = function(scheme, handler) {
      if (scheme === "app" && typeof handler === "function") {
        return origHandle(scheme, wrapAppProtocolHandler(handler));
      }
      return origHandle(scheme, handler);
    };
  }

  if (typeof protocol.handleWithAssets === "function") {
    protocol.handleWithAssets = function(scheme, assetConfig, fallbackHandler) {
      if (scheme === "app" && typeof fallbackHandler === "function") {
        return protocol.handle(scheme, fallbackHandler);
      }
      return protocol.handle(scheme, fallbackHandler);
    };
  }
}

module.exports = { activate };
