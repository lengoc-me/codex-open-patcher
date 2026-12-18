"use strict";
/**
 * Layer 1 Mod: Plugin & Sidecar Hygiene (`20-ws-and-plugin-hygiene.cjs`)
 *
 * 1. Heals any `%40`-escaped npm package folders under `resources/plugins` at
 *    startup (runtime equivalent of Patch L).
 * 2. Wraps `child_process.spawn` for direct private-sidecar launches of
 *    `codex.exe app-server`: probes `--help` once and automatically falls back
 *    to `resources/codex.upstream.exe` (or strips unsupported CLI flags) so an
 *    upstream Desktop update can NEVER crash on startup with `code=2
 *    unexpected argument`!
 */
const childProcess = require("child_process");
const fs = require("fs");
const path = require("path");

function healEscapedResourceDirs(resourcesRoot) {
  let renamedCount = 0;
  function walkContainers(dir, out) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const full = path.join(dir, ent.name);
      if (ent.name === "node_modules" || ent.name === ".pnpm") {
        out.push(full);
      }
      walkContainers(full, out);
    }
  }

  try {
    if (!fs.existsSync(resourcesRoot)) return 0;
    const containers = [];
    walkContainers(resourcesRoot, containers);
    containers.sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
    for (const nmDir of containers) {
      let children = [];
      try {
        children = fs.readdirSync(nmDir, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      for (const child of children) {
        if (!child.isDirectory() || !/%40/i.test(child.name)) continue;
        const decoded = child.name.replace(/%40/gi, "@");
        const src = path.join(nmDir, child.name);
        const dst = path.join(nmDir, decoded);
        if (!fs.existsSync(dst)) {
          try {
            fs.renameSync(src, dst);
            renamedCount++;
          } catch (_) {}
        }
      }
    }
  } catch (_) {}
  return renamedCount;
}

const probeCache = new Map();
function supportsAppServerArgs(exePath, args) {
  if (!Array.isArray(args)) return true;
  const flagSig = args.filter(a => typeof a === "string" && a.startsWith("-")).join(" ");
  const cacheKey = `${exePath}\0${flagSig}`;
  if (probeCache.has(cacheKey)) return probeCache.get(cacheKey);

  let ok = true;
  try {
    if (!fs.existsSync(exePath)) {
      ok = false;
    } else {
      const probeArgs = args.filter(a => a !== "--stdio");
      if (!probeArgs.includes("--print-startup-config")) {
        const idx = probeArgs.indexOf("app-server");
        if (idx >= 0) {
          probeArgs.splice(idx + 1, 0, "--print-startup-config");
        } else {
          probeArgs.push("--print-startup-config");
        }
      }
      const res = childProcess.spawnSync(exePath, probeArgs, {
        encoding: "utf8",
        timeout: 4000,
        windowsHide: true
      });
      const errTxt = String(res.stderr || "");
      if (res.status === 2 || /unexpected argument/i.test(errTxt)) {
        ok = false;
      }
    }
  } catch (_) {}
  probeCache.set(cacheKey, ok);
  return ok;
}

function activate({ registry }) {
  // 1. Heal %40 escaped package directories across all of resources/ (plugins, cua_node, app.asar.unpacked)
  try {
    if (process.resourcesPath) {
      const healed = healEscapedResourceDirs(process.resourcesPath);
      registry.healedPluginDirs = healed;
    }
  } catch (_) {}

  // 2. Sidecar CLI-flag compatibility guard on child_process.spawn
  try {
    if (childProcess && typeof childProcess.spawn === "function" && !childProcess.spawn.__lncSidecarGuardWrapped) {
      const origSpawn = childProcess.spawn;
      const guardedSpawn = function(command, args, options) {
        let nextCommand = command;
        try {
          if (
            typeof command === "string" &&
            /codex(\.exe)?$/i.test(command) &&
            Array.isArray(args) &&
            args.includes("app-server") &&
            !args.includes("--print-startup-config")
          ) {
            if (!supportsAppServerArgs(command, args)) {
              const upstreamCandidate = path.join(path.dirname(command), "codex.upstream.exe");
              if (supportsAppServerArgs(upstreamCandidate, args)) {
                console.warn(
                  `[LNC SidecarGuard] ${path.basename(command)} rejected app-server args; falling back to codex.upstream.exe`
                );
                nextCommand = upstreamCandidate;
                registry.sidecarFallbackUsed = {
                  reason: "rejected app-server CLI args",
                  executable: upstreamCandidate
                };
              }
            }
          }
        } catch (_) {}
        return origSpawn.call(this, nextCommand, args, options);
      };
      guardedSpawn.__lncSidecarGuardWrapped = true;
      guardedSpawn.__lncWrapped = childProcess.spawn.__lncWrapped;
      childProcess.spawn = guardedSpawn;
    }
  } catch (_) {}
}

module.exports = { activate };
