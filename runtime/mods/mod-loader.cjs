"use strict";
/**
 * LNC Universal CJS Mod Loader (Layer 1 Host).
 *
 * Loaded by Layer 0 stubs in `.vite/build/early-bootstrap.js` (role="main")
 * and `.vite/build/app-server-host.js` (role="utility").
 *
 * Resolution order (user-space overrides bundled release mods seamlessly):
 *   1. process.env.LNC_CODEX_MODS_DIR (if set)
 *   2. ~/.codex/mods
 *   3. <exeDir>/tools/mods
 */
const crypto = require("crypto");
const fs = require("fs");
const Module = require("module");
const os = require("os");
const path = require("path");

function discoverActiveModRoots(candidateDirs) {
  const seen = new Set();
  const roots = [];
  for (const raw of candidateDirs || []) {
    if (!raw) continue;
    try {
      const resolved = path.resolve(raw);
      const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(key);
        roots.push(resolved);
      }
    } catch (_) {}
  }
  return roots;
}

function resolveModFile(roots, relPath) {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  for (const root of roots) {
    const full = path.join(root, norm);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return { fullPath: full, root };
      }
    } catch (_) {}
  }
  return null;
}

function collectExtraModFiles(roots, subDir, ext, knownRelFiles) {
  const knownSet = new Set(
    (knownRelFiles || []).map(f => f.replace(/\\/g, "/").toLowerCase())
  );
  const byName = new Map();
  // Walk low-priority -> high-priority so higher-priority roots win on same filename
  for (let i = roots.length - 1; i >= 0; i--) {
    const root = roots[i];
    const dir = path.join(root, subDir);
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
      for (const name of fs.readdirSync(dir).sort()) {
        if (!name.toLowerCase().endsWith(ext)) continue;
        const rel = `${subDir}/${name}`;
        if (knownSet.has(rel.toLowerCase())) continue;
        byName.set(name.toLowerCase(), {
          id: `user:${subDir}:${name}`,
          file: rel,
          fullPath: path.join(dir, name),
          root,
          failOpen: true,
          userExtra: true
        });
      }
    } catch (_) {}
  }
  return Array.from(byName.values()).sort((a, b) => a.file.localeCompare(b.file));
}

function loadManifest(roots) {
  const baseFound = resolveModFile(roots, "mods.json");
  let manifest = {
    schemaVersion: 1,
    mainMods: [],
    rendererMods: [],
    transforms: []
  };
  if (baseFound) {
    try {
      manifest = Object.assign(
        manifest,
        JSON.parse(fs.readFileSync(baseFound.fullPath, "utf8"))
      );
    } catch (err) {
      console.error("[LNC ModLoader] Failed to parse mods.json:", err);
    }
  }
  const localFound = resolveModFile(roots, "mods.local.json");
  if (localFound) {
    try {
      const localCfg = JSON.parse(fs.readFileSync(localFound.fullPath, "utf8"));
      if (localCfg && typeof localCfg.disabledIds === "object" && Array.isArray(localCfg.disabledIds)) {
        const disabled = new Set(localCfg.disabledIds);
        manifest.mainMods = (manifest.mainMods || []).filter(m => !disabled.has(m.id));
        manifest.rendererMods = (manifest.rendererMods || []).filter(m => !disabled.has(m.id));
        manifest.transforms = (manifest.transforms || []).filter(m => !disabled.has(m.id));
      }
    } catch (_) {}
  }
  return manifest;
}

function ensureRegistry(role, roots, manifest) {
  if (!global.__LNC_MOD_REGISTRY__) {
    global.__LNC_MOD_REGISTRY__ = {
      version: "1.0.0",
      role,
      startedAt: new Date().toISOString(),
      roots,
      manifest,
      loadedMainMods: [],
      cjsTransforms: [],
      webviewTransforms: [],
      rendererMods: [],
      stats: {
        cjsFilesTransformed: 0,
        webviewFilesTransformed: 0,
        webviewCacheHits: 0,
        transformErrors: 0
      },
      resolveModFile: rel => resolveModFile(roots, rel)
    };
  }
  return global.__LNC_MOD_REGISTRY__;
}

function loadTransforms(registry, roots, manifest) {
  if (registry._transformsLoaded) return;
  registry._transformsLoaded = true;

  const declared = manifest.transforms || [];
  const extras = collectExtraModFiles(
    roots,
    "transforms",
    ".cjs",
    declared.map(t => t.file)
  );
  const allSpecs = [...declared, ...extras];
  const hash = crypto.createHash("sha256");

  for (const spec of allSpecs) {
    if (spec.enabled === false) continue;
    const found = spec.fullPath ? { fullPath: spec.fullPath, root: spec.root } : resolveModFile(roots, spec.file);
    if (!found) {
      registry.webviewTransforms.push({
        id: spec.id,
        file: spec.file,
        status: "missing"
      });
      continue;
    }
    try {
      const rawBytes = fs.readFileSync(found.fullPath);
      hash.update(spec.id + ":");
      hash.update(rawBytes);
      const mod = require(found.fullPath);
      const entry = {
        id: spec.id,
        file: spec.file,
        fullPath: found.fullPath,
        root: found.root,
        target: mod.target || spec.target || "webview-js",
        apply: typeof mod === "function" ? mod : mod.apply,
        status: "ready",
        hits: 0,
        errors: []
      };
      if (typeof entry.apply !== "function") {
        entry.status = "invalid_export";
        continue;
      }
      if (entry.target === "cjs") {
        registry.cjsTransforms.push(entry);
      } else {
        registry.webviewTransforms.push(entry);
      }
    } catch (err) {
      registry.stats.transformErrors++;
      (spec.target === "cjs" ? registry.cjsTransforms : registry.webviewTransforms).push({
        id: spec.id,
        file: spec.file,
        status: "load_error",
        error: String(err && err.message ? err.message : err)
      });
    }
  }
  registry.transformsFingerprint = hash.digest("hex").slice(0, 16);
}

function applyCjsTransforms(registry, content, filename) {
  let out = content;
  const normFile = String(filename || "").replace(/\\/g, "/");
  for (const tr of registry.cjsTransforms) {
    if (tr.status !== "ready" || typeof tr.apply !== "function") continue;
    try {
      const res = tr.apply(out, normFile);
      if (typeof res === "string" && res !== out) {
        out = res;
        tr.hits++;
        registry.stats.cjsFilesTransformed++;
      } else if (res && typeof res === "object" && typeof res.code === "string" && res.code !== out) {
        out = res.code;
        tr.hits++;
        registry.stats.cjsFilesTransformed++;
      }
    } catch (err) {
      registry.stats.transformErrors++;
      if (tr.errors.length < 5) {
        tr.errors.push(`${path.basename(normFile)}: ${String(err && err.message ? err.message : err)}`);
      }
    }
  }
  return out;
}

function installNodeCompileHook(registry) {
  if (Module.prototype._compile.__lncModWrapped) return;
  const origCompile = Module.prototype._compile;
  const wrappedCompile = function(content, filename) {
    let nextContent = content;
    try {
      const norm = String(filename || "").replace(/\\/g, "/");
      if (
        norm.includes("/app.asar/.vite/build/") &&
        norm.endsWith(".js") &&
        !norm.includes("mod-loader.cjs")
      ) {
        nextContent = applyCjsTransforms(registry, content, norm);
      }
    } catch (_) {}
    return origCompile.call(this, nextContent, filename);
  };
  wrappedCompile.__lncModWrapped = true;
  Module.prototype._compile = wrappedCompile;
}

function prepareRendererModList(registry, roots, manifest) {
  const declared = manifest.rendererMods || [];
  const extras = collectExtraModFiles(
    roots,
    "renderer",
    ".js",
    declared.map(m => m.file)
  );
  const list = [];
  for (const spec of [...declared, ...extras]) {
    if (spec.enabled === false) continue;
    const found = spec.fullPath ? { fullPath: spec.fullPath, root: spec.root } : resolveModFile(roots, spec.file);
    if (!found) continue;
    const urlPath = "/__lnc_mods__/" + spec.file.replace(/^renderer\//i, "");
    list.push({
      id: spec.id,
      file: spec.file,
      fullPath: found.fullPath,
      root: found.root,
      urlPath,
      inject: spec.inject || "head-defer"
    });
  }
  registry.rendererMods = list;
}

function loadMainMods(registry, role, roots, manifest) {
  const declared = manifest.mainMods || [];
  const extras = role === "main"
    ? collectExtraModFiles(roots, "main", ".cjs", declared.map(m => m.file))
    : [];

  for (const spec of [...declared, ...extras]) {
    if (spec.enabled === false) continue;
    const allowedRoles = Array.isArray(spec.roles) ? spec.roles : ["main"];
    if (!allowedRoles.includes(role)) continue;

    const found = spec.fullPath ? { fullPath: spec.fullPath, root: spec.root } : resolveModFile(roots, spec.file);
    if (!found) {
      registry.loadedMainMods.push({ id: spec.id, file: spec.file, status: "missing" });
      continue;
    }
    try {
      const exported = require(found.fullPath);
      if (exported && typeof exported.activate === "function") {
        exported.activate({ registry, role, roots });
      }
      registry.loadedMainMods.push({
        id: spec.id,
        file: spec.file,
        root: found.root,
        status: "loaded"
      });
    } catch (err) {
      registry.loadedMainMods.push({
        id: spec.id,
        file: spec.file,
        root: found.root,
        status: "error",
        error: String(err && err.message ? err.message : err)
      });
      console.error(`[LNC ModLoader] Main mod ${spec.id} failed open:`, err);
    }
  }
}

function bootEntry(ctx) {
  const { role, entryModule, entryFilename, origPath, modDirs } = ctx;
  const roots = discoverActiveModRoots(modDirs);
  const manifest = loadManifest(roots);
  const registry = ensureRegistry(role, roots, manifest);

  loadTransforms(registry, roots, manifest);
  prepareRendererModList(registry, roots, manifest);
  installNodeCompileHook(registry);

  if (!registry._roleBooted || !registry._roleBooted[role]) {
    registry._roleBooted = registry._roleBooted || {};
    registry._roleBooted[role] = true;
    loadMainMods(registry, role, roots, manifest);
  }

  let origCode = fs.readFileSync(origPath, "utf8");
  origCode = applyCjsTransforms(registry, origCode, entryFilename);
  entryModule._compile(origCode, entryFilename);
  return entryModule.exports;
}

module.exports = {
  bootEntry,
  discoverActiveModRoots,
  resolveModFile
};
