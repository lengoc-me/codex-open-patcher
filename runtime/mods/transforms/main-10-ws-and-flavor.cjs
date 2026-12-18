"use strict";
/**
 * CJS In-Memory Transform (`main-10-ws-and-flavor.cjs`)
 *
 * Runs via `Module.prototype._compile` on `app.asar/.vite/build/*.js` in both
 * `main` and `utility` (`app-server-host.js`) processes:
 *
 * 1. Patch M: Raises shared app-server WebSocket `maxPayload` to 1 GiB
 *    (`1024 * 1024 * 1024`) on `this.options.websocketUrl` options objects.
 *    Supports BOTH legacy `new Ws(this.options.websocketUrl, {...})` AND
 *    v26.1209+ Rspack helper `(0,u.Y)(this.options.websocketUrl, g, ...)`.
 * 2. Startup config fallback: Graceful fallback when an older sidecar lacks
 *    `--print-startup-config`.
 * 3. BUILD_FLAVOR: Maps `"owl"` -> `"internal-alpha"` in `resolve()` so internal
 *    Windows plugin reconciliation (Computer Use) activates cleanly.
 */
const PATCH_M_MARKER = "/*M*/maxPayload:1024*1024*1024";

const WS_PERMESSAGE_BEFORE_WSURL_RE =
  /perMessageDeflate:!1(?=[^{};]{0,300}?\},[^;]{0,600}?\(this\.options\.websocketUrl\b)/g;
const WS_INLINE_CTOR_RE =
  /(this\.options\.websocketUrl,\{(?:[^{}]|\{[^{}]*\})*?)perMessageDeflate:!1((?:[^{}]|\{[^{}]*\})*?\}\))/g;

const STARTUP_CONFIG_PARSE = 'try{r=JSON.parse(l.stdout)}catch(e){throw new v("protocol",e)}';
const STARTUP_CONFIG_FALLBACK =
  'try{r=JSON.parse(l.stdout)}catch(e){if(!String(l.stderr||"").includes("--print-startup-config"))' +
  'throw new v("protocol",e);r={appServerVersion:"0.173.0",configRequirements:' +
  '{supportsIndependentSpeedModes:!0,requirements:null}},l.code=0}';

const OWL_FLAVOR_OLD = "resolve(){let e=process.env.BUILD_FLAVOR,";
const OWL_FLAVOR_NEW = 'resolve(){let e="owl"===process.env.BUILD_FLAVOR?"internal-alpha":process.env.BUILD_FLAVOR,';

function apply(code) {
  let out = code;

  // 1. BUILD_FLAVOR owl -> internal-alpha
  if (out.includes(OWL_FLAVOR_OLD) && !out.includes(OWL_FLAVOR_NEW)) {
    out = out.replace(OWL_FLAVOR_OLD, OWL_FLAVOR_NEW);
  }

  // 2. Patch M: shared-sidecar WebSocket maxPayload (1 GiB)
  if (
    out.includes("this.options.websocketUrl") &&
    out.includes("perMessageDeflate:!1") &&
    !out.includes(PATCH_M_MARKER)
  ) {
    let next = out.replace(
      WS_INLINE_CTOR_RE,
      `$1perMessageDeflate:!1,${PATCH_M_MARKER}$2`
    );
    next = next.replace(
      WS_PERMESSAGE_BEFORE_WSURL_RE,
      `perMessageDeflate:!1,${PATCH_M_MARKER}`
    );
    out = next;
  }

  // 3. --print-startup-config fallback
  if (out.includes(STARTUP_CONFIG_PARSE) && !out.includes("--print-startup-config")) {
    out = out.replace(STARTUP_CONFIG_PARSE, STARTUP_CONFIG_FALLBACK);
  }

  return out;
}

module.exports = {
  target: "cjs",
  apply
};
