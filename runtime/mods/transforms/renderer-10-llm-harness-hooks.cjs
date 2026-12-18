"use strict";
/**
 * Webview Rspack Chunk Transform (`renderer-10-llm-harness-hooks.cjs`)
 *
 * Fail-open in-memory hooks connecting Codex Desktop's React Query / AppServerManager
 * / Model Picker state to `20-llm-catalog-ui.js` (`window.__LNC_CODEX_*`):
 *
 * Compatible across BOTH v26.11xx and v26.1209.5187+ Rspack bundles:
 *  1. QueryClient & Scope capture (`__LNC_CODEX_QUERY_CLIENT__`, `__LNC_CODEX_SCOPE__`)
 *  2. `Xvtr` / `TRi` model catalog transform (`__LNC_CODEX_TRANSFORM_MODELS__`) &
 *     custom reasoning-effort preservation (`__lncCustomEfforts`)
 *  3. `tokenUsageInfo` & `latestCollaborationMode` (`0ms` live Context Window meter)
 *  4. `AppServerManager.sendRequest` (`config/batchWrite` & `model/list` interceptor)
 *  5. Composer Model Picker (`__LNC_CODEX_RENDER_PICKER_OPTIONS__` & `More models ▸`)
 */

const INIT_HOOK_MARKER = "/*LNC_CODEX_INIT_HOOK_V1*/";
const SHARED_HOOK_MARKER = "/*LNC_CODEX_SHARED_HOOK_V1*/";
const PRIMARY_HOOK_MARKER = "/*LNC_CODEX_PRIMARY_HOOK_V1*/";

const QRI_RSPACK_RE =
  /(?<head>function(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?\(\{scope:(?<scope>[A-Za-z_$][A-Za-z0-9_$]*),queryClient:(?<qc>[A-Za-z_$][A-Za-z0-9_$]*),hostId:[A-Za-z_$][A-Za-z0-9_$]*,cwd:[A-Za-z_$][A-Za-z0-9_$]*,enabled:[A-Za-z_$][A-Za-z0-9_$]*\}\)\{)/;

// Structural Xvtr / TRi matcher: works on 26.10xx, 26.1123, AND 26.1209+ (with autoModesEnabled)
const XVTR_MODEL_FN_RE =
  /(?<head>(?:function\s+[A-Za-z_$][A-Za-z0-9_$]*|[A-Za-z_$][A-Za-z0-9_$]*:function)\(\{additionalAvailableModels:[A-Za-z_$][A-Za-z0-9_$]*,[^{}]{0,360}?,models:(?<models>[A-Za-z_$][A-Za-z0-9_$]*)(?:,[^{}]{0,120})?\}\)\{)/;

// Structural effort filter inside Xvtr/TRi:
// 26.1123: .filter(({reasoningEffort:e})=>(0,r.eE)(e)&&s.has(e))
// 26.1209: .filter(({reasoningEffort:e})=>(0,r.eE)(e)&&(i&&"auto"===o.model||a.has(e)))
const XVTR_EFFORT_FILTER_RE =
  /\.filter\(\(\{reasoningEffort:(?<eff>[A-Za-z_$][A-Za-z0-9_$]*)\}\)=>(?<valid>(?:[A-Za-z_$][A-Za-z0-9_$]*|\(0,[A-Za-z_$][A-Za-z0-9_$]*\.[A-Za-z_$][A-Za-z0-9_$]*\))\(\k<eff>\))&&(?<cond>(?:\([^()]{1,80}\|\|)?(?<set>[A-Za-z_$][A-Za-z0-9_$]*)\.has\(\k<eff>\)\)?)\)/;

const CONV_COLLAB_RE =
  /e\.latestCollaborationMode=o,e\.cwd=t\.cwd\?\?e\.cwd,(?<fn>[A-Za-z_$][A-Za-z0-9_$]*)\(e,l,o\.settings\.model\)\}/;

// AppServerManager.sendRequest across 26.10xx, 26.1123, 26.1209, and 26.1215+:
// 26.1209: async sendRequest(e,t,n,r){this.assertActive();let i=id[e],a=i?.(this.isImplicitContextDisabled,t,this.settings.usesDesktopMcp?this.requestClient:void 0)??t,s=null==r?this.requestClient.sendRequest(e,a,n):this.requestClient.sendRequest(e,a,n,r),o=await s.catch(
// 26.1215: async sendRequest(e,t,n,r){let i=this.prepareRequestParams(e,t),a=null==r?this.requestClient.sendRequest(e,i,n):this.requestClient.sendRequest(e,i,n,r),s=await a.catch(
const SEND_REQUEST_261209_RE =
  /async sendRequest\(e,t,n,r\)\{(?<assert>this\.assertActive\(\);)?(?<prep>let (?:[A-Za-z_$][A-Za-z0-9_$]*=this\.prepareRequestParams\(e,t\),|[A-Za-z_$][A-Za-z0-9_$]*=[A-Za-z_$][A-Za-z0-9_$]*\[e\],[A-Za-z_$][A-Za-z0-9_$]*=[^;]+?\?\?t,))(?<reqVar>[A-Za-z_$][A-Za-z0-9_$]*)=null==r\?this\.requestClient\.sendRequest\(e,(?<argVar>[A-Za-z_$][A-Za-z0-9_$]*),n\):this\.requestClient\.sendRequest\(e,\k<argVar>,n,r\),(?<outVar>[A-Za-z_$][A-Za-z0-9_$]*)=await \k<reqVar>\.catch\(/;

const SEND_REQUEST_261123_OLD =
  "async sendRequest(e,t,n,r){this.assertActive();" +
  "let i=null==r?this.requestClient.sendRequest(e,t,n):this.requestClient.sendRequest(e,t,n,r)," +
  "a=await i.catch(";

// Model Picker options loop across 26.1106..26.1123, 26.1209 (`491653.07f6034960.js`), AND 26.1215+ (`491653.ea8d524062.js`)
const PICKER_261209_RE =
  /function (?<itemFn>[A-Za-z_$][A-Za-z0-9_$]*)\((?<it>[A-Za-z_$][A-Za-z0-9_$]*)\)\{(?<fnPrologue>(?:(?!function\b)[\s\S]){0,900}?)return\(0,(?<jsx>[A-Za-z_$][A-Za-z0-9_$]*)\.jsx\)\((?<menu>[A-Za-z_$][A-Za-z0-9_$]*\.[A-Za-z_$][A-Za-z0-9_$]*)\.Item,\{(?<itemBody>[\s\S]{0,1800}?)\},\k<it>\.id\)\}let (?<pre>[A-Za-z_$][A-Za-z0-9_$]*)=(?<main>[A-Za-z_$][A-Za-z0-9_$]*)\.splice\(0,(?<holder>[A-Za-z_$][A-Za-z0-9_$]*)\.defaultOption\?\.index\?\?0\);/;

const PICKER_261106_RE =
  /for\(let (?<it>[A-Za-z_$][A-Za-z0-9_$]*) of\((?<main>[A-Za-z_$][A-Za-z0-9_$]*)=\[\],(?<older>[A-Za-z_$][A-Za-z0-9_$]*)=\[\],(?<holder>[A-Za-z_$][A-Za-z0-9_$]*)\.options\)\)\("older"===\k<it>\.group\?\k<older>:\k<main>\)\.push\((?<itemExpr>\(0,(?<jsx>[A-Za-z_$][A-Za-z0-9_$]*)\.jsx\)\((?<menu>[A-Za-z_$][A-Za-z0-9_$]*\.[A-Za-z_$][A-Za-z0-9_$]*)\.Item,\{[\s\S]{0,1600}?\},\k<it>\.id\))\);(?<pre>[A-Za-z_$][A-Za-z0-9_$]*)=\k<main>\.splice\(0,\k<holder>\.defaultOption\?\.index\?\?0\)/;

function apply(code) {
  // Fast skip for the 99.8% of chunks that don't touch model catalog, RPC, or picker
  if (
    !code.includes("additionalAvailableModels:") &&
    !code.includes("this.requestClient.sendRequest(") &&
    !code.includes("composer.modelPicker.modelList.heading") &&
    !code.includes("latestTokenUsageInfo")
  ) {
    return code;
  }

  let out = code;

  // 1. Capture QueryClient & Scope
  try {
    if (!out.includes(INIT_HOOK_MARKER) && out.includes("queryClient:")) {
      const qriOld = ",{get:u,queryClient:d,scope:f})=>{";
      if (out.includes(qriOld)) {
        out = out.replace(
          qriOld,
          `,{get:u,queryClient:d,scope:f})=>{${INIT_HOOK_MARKER}typeof window<\`u\`&&(window.__LNC_CODEX_QUERY_CLIENT__=d,window.__LNC_CODEX_SCOPE__=f);`
        );
      } else {
        out = out.replace(QRI_RSPACK_RE, (_m, head, scope, qc) => {
          return (
            `${head}${INIT_HOOK_MARKER}` +
            `typeof window<\`u\`&&(window.__LNC_CODEX_QUERY_CLIENT__=${qc},window.__LNC_CODEX_SCOPE__=${scope});`
          );
        });
      }
    }
  } catch (_) {}

  // 2. Xvtr / TRi model list transform & custom efforts
  try {
    if (out.includes("additionalAvailableModels:") && !out.includes("__LNC_CODEX_TRANSFORM_MODELS__")) {
      const m = XVTR_MODEL_FN_RE.exec(out);
      if (m && m.groups) {
        const mv = m.groups.models;
        const injected =
          `${m.groups.head}${mv}=typeof window<\`u\`&&window.__LNC_CODEX_TRANSFORM_MODELS__` +
          `?window.__LNC_CODEX_TRANSFORM_MODELS__(${mv}):${mv};`;
        out = out.slice(0, m.index) + injected + out.slice(m.index + m[0].length);

        // Relax reasoningEffort filter for models carrying `__lncCustomEfforts`
        const afterIdx = m.index + injected.length;
        const slice = out.slice(afterIdx, afterIdx + 2400);
        const effMatch = XVTR_EFFORT_FILTER_RE.exec(slice);
        if (effMatch && effMatch.groups) {
          // Determine the inner model variable inside `<models>.forEach(<itemVar>=>{`
          const forEachMatch = new RegExp(`${mv}\\.forEach\\(([A-Za-z_$][A-Za-z0-9_$]*)=>`).exec(slice);
          const itemVar = (forEachMatch && forEachMatch[1]) || mv;
          const { eff, valid, cond } = effMatch.groups;
          const innerCond = cond.startsWith("(") && cond.endsWith(")") ? cond.slice(1, -1) : cond;
          const nextFilter = `.filter(({reasoningEffort:${eff}})=>${valid}&&(${itemVar}.__lncCustomEfforts||${innerCond}))`;
          out =
            out.slice(0, afterIdx) +
            slice.slice(0, effMatch.index) +
            nextFilter +
            slice.slice(effMatch.index + effMatch[0].length) +
            out.slice(afterIdx + 2400);
        }
      }
    }
  } catch (_) {}

  // 3. tokenUsageInfo & conversation model context sync (0ms footer meter)
  try {
    const tokOld = 'tokenUsageInfo:e=>e?.resumeState==="resumed"?e.latestTokenUsageInfo:null';
    if (out.includes(tokOld) && !out.includes("__LNC_CODEX_RESOLVE_TOKEN_USAGE__")) {
      out = out.replace(
        tokOld,
        'tokenUsageInfo:e=>e?.resumeState==="resumed"' +
          "?(typeof window<`u`&&window.__LNC_CODEX_RESOLVE_TOKEN_USAGE__" +
          "?window.__LNC_CODEX_RESOLVE_TOKEN_USAGE__(e):e.latestTokenUsageInfo):null"
      );
    }
    if (out.includes("e.latestCollaborationMode=o") && !out.includes("__LNC_CODEX_APPLY_CONV_MODEL_CTX__")) {
      out = out.replace(CONV_COLLAB_RE, (_m, fnName) => {
        return (
          "e.latestCollaborationMode=o,e.cwd=t.cwd??e.cwd," +
          "typeof window<`u`&&window.__LNC_CODEX_APPLY_CONV_MODEL_CTX__" +
          "&&window.__LNC_CODEX_APPLY_CONV_MODEL_CTX__(e,o?.settings?.model??e.latestModel)," +
          `${fnName}(e,l,o.settings.model)}`
        );
      });
    }
  } catch (_) {}

  // 4. AppServerManager.sendRequest (`config/batchWrite` & `model/list`)
  try {
    if (out.includes("this.requestClient.sendRequest(") && !out.includes(SHARED_HOOK_MARKER)) {
      if (SEND_REQUEST_261209_RE.test(out)) {
        out = out.replace(SEND_REQUEST_261209_RE, (...args) => {
          const { assert: assertCall = "", prep, reqVar, argVar, outVar } = args[args.length - 1];
          return (
            `async sendRequest(e,t,n,r){${SHARED_HOOK_MARKER}${assertCall}` +
            `typeof window<\`u\`&&(window.__LNC_CODEX_APP_SERVER_MANAGER__=this);` +
            `e===\`config/batchWrite\`&&typeof window<\`u\`&&window.__LNC_CODEX_REWRITE_BATCH_WRITE__&&(t=window.__LNC_CODEX_REWRITE_BATCH_WRITE__(t));` +
            `${prep}${reqVar}=(async()=>{let _r=await(null==r?this.requestClient.sendRequest(e,${argVar},n):this.requestClient.sendRequest(e,${argVar},n,r));` +
            `return e===\`model/list\`&&typeof window<\`u\`&&window.__LNC_CODEX_INTERCEPT_MODEL_LIST__?await window.__LNC_CODEX_INTERCEPT_MODEL_LIST__(_r):_r})(),` +
            `${outVar}=await ${reqVar}.catch(`
          );
        });
      } else if (out.includes(SEND_REQUEST_261123_OLD)) {
        out = out.replace(
          SEND_REQUEST_261123_OLD,
          `async sendRequest(e,t,n,r){${SHARED_HOOK_MARKER}this.assertActive();` +
            "typeof window<`u`&&(window.__LNC_CODEX_APP_SERVER_MANAGER__=this);" +
            "e===`config/batchWrite`&&typeof window<`u`&&window.__LNC_CODEX_REWRITE_BATCH_WRITE__&&(t=window.__LNC_CODEX_REWRITE_BATCH_WRITE__(t));" +
            "let i=(async()=>{let _r=await(null==r?this.requestClient.sendRequest(e,t,n):this.requestClient.sendRequest(e,t,n,r));" +
            "return e===`model/list`&&typeof window<`u`&&window.__LNC_CODEX_INTERCEPT_MODEL_LIST__?await window.__LNC_CODEX_INTERCEPT_MODEL_LIST__(_r):_r})()," +
            "a=await i.catch("
        );
      }
    }
  } catch (_) {}

  // 5. Composer Model Picker (`More models ▸` flyout & clean labels)
  try {
    if (out.includes("composer.modelPicker.modelList.heading") && !out.includes(PRIMARY_HOOK_MARKER)) {
      if (PICKER_261209_RE.test(out)) {
        out = out.replace(
          PICKER_261209_RE,
          (...args) => {
            const { itemFn, it, fnPrologue = "", jsx, menu, itemBody, pre, main, holder } = args[args.length - 1];
            return (
              `function ${itemFn}(${it}){${fnPrologue}return(0,${jsx}.jsx)(${menu}.Item,{${itemBody}},${it}.id)}` +
              `let ${pre}=${PRIMARY_HOOK_MARKER}typeof window<\`u\`&&window.__LNC_CODEX_RENDER_PICKER_OPTIONS__` +
              `?(${main}=window.__LNC_CODEX_RENDER_PICKER_OPTIONS__(${holder}.options,${itemFn},${jsx},${menu}),[])` +
              `:${main}.splice(0,${holder}.defaultOption?.index??0);`
            );
          }
        );
        // Also skip default group/pickerGroup bucketing when custom picker renderer owns the full options list
        out = out.replace(
          /for\(let ([A-Za-z_$][A-Za-z0-9_$]*) of ([A-Za-z_$][A-Za-z0-9_$]*)\.options\)(?:\{[^{}]{0,260}?\.push\([A-Za-z_$][A-Za-z0-9_$]*\(\1\)\)\}|\(null==\1\.group\?[A-Za-z_$][A-Za-z0-9_$]*:[A-Za-z_$][A-Za-z0-9_$]*\[\1\.group\]\)\.push\([A-Za-z_$][A-Za-z0-9_$]*\(\1\)\);)/,
          (mLoop) =>
            `if(!(typeof window<\`u\`&&window.__LNC_CODEX_RENDER_PICKER_OPTIONS__)){${mLoop}}`
        );
      } else if (PICKER_261106_RE.test(out)) {
        out = out.replace(
          PICKER_261106_RE,
          (_m, it, main, older, holder, itemExpr, jsx, menu, pre) => {
            return (
              `${main}=[],${older}=[],${PRIMARY_HOOK_MARKER}typeof window<\`u\`&&window.__LNC_CODEX_RENDER_PICKER_OPTIONS__` +
              `?(${pre}=[],${main}=window.__LNC_CODEX_RENDER_PICKER_OPTIONS__(${holder}.options,(${it})=>${itemExpr},${jsx},${menu}))` +
              `:(${holder}.options.forEach((${it})=>{("older"===${it}.group?${older}:${main}).push(${itemExpr})}),` +
              `${pre}=${main}.splice(0,${holder}.defaultOption?.index??0))`
            );
          }
        );
      }
    }
  } catch (_) {}

  return out;
}

module.exports = {
  target: "webview-js",
  apply
};
