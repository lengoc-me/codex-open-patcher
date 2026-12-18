"use strict";
/**
 * Webview Rspack Chunk Transform (`renderer-20-ux-and-gates.cjs`)
 *
 * Fault-isolated (`try/catch` per feature) UX polish transforms:
 *  - Patch D: Clear cached conversation store entries on sidecar reconnect
 *  - Patch H: Sanitize Windows backslashes inside single-line Codex directives
 *  - Patch P: Add `gpt-5.6-sol:max` to compact Work power sequence
 *  - Patch Q: Preserve `GPT ` prefix in model labels instead of stripping `GPT-`
 *  - Patch R: Expose catalog-declared `Fast` service tier for API-key providers
 *  - Patch Y: Flatten nested `automation_update` Zod `mode` discriminated unions
 *
 * Every sub-transform is independent and fail-open: if upstream removes or
 * natively absorbs any item in a future Store update, it skips cleanly without
 * breaking app launch or CI releases!
 */

const IDENT = "[A-Za-z_$][A-Za-z0-9_$]*";

// Patch D (modern 26.930..26.1209+)
const PATCH_D_RE = new RegExp(
  "this\\.deps\\.threadStore\\.resetAfterReconnect\\(\\);" +
    `let\\{previousStreamingCount:(?<stream>${IDENT})(?:,previousRoleCount:(?<role>${IDENT}))?\\}=` +
    `this\\.deps\\.streamState\\.resetAfterReconnect\\(e\\?\\.restoreStreams===!0\\),(?<count>${IDENT})=0;`
);
const PATCH_D_EXTRA =
  "let __pdIds=[];" +
  "for(let[__pdId]of this.deps.threadStore.conversations)__pdIds.push(__pdId);" +
  "for(let __pdId of __pdIds){try{this.deps.threadStore.removeConversationStoreEntries(__pdId)}catch(_){}}" +
  "try{this.fetchedRecentConversations=!1}catch(_){}";

// Patch H (Rspack directive parser)
const PATCH_H_RE = new RegExp(
  `function(?:\\s+(?<fn>${IDENT}))?\\((?<input>${IDENT}),(?<opts>${IDENT})\\)` +
    `\\{let\\s+(?<src>${IDENT})=(?:\\k<opts>\\?\\.lineStartNames==null|null==\\k<opts>\\?\\.lineStartNames)\\?\\k<input>:` +
    `[\\s\\S]{1,1200}?\\(\\k<input>,\\k<opts>\\.lineStartNames\\);` +
    `(?<nullGuard>if\\((?:\\k<src>==null|null==\\k<src>)\\)return\\[\\];)` +
    `let\\s+${IDENT}=\\[\\];return\\s+[\\s\\S]{1,1200}?\\[parseDirectives\\] directives found`
);

// Patch P (`gpt-5.6-sol:max`)
const PATCH_P_ADJ_RE =
  /(?<xhigh>\{id:[`'"']gpt-5\.6-sol:xhigh[`'"'],model:[`'"']gpt-5\.6-sol[`'"'],modelLabel:[`'"'](?<label>[^`'"']+)[`'"'],reasoningEffort:[`'"']xhigh[`'"']\}),(?<ultra>\{id:[`'"']gpt-5\.6-sol:ultra[`'"'],model:[`'"']gpt-5\.6-sol[`'"'],modelLabel:[`'"']\k<label>[`'"'],reasoningEffort:[`'"']ultra[`'"']\})/;
const PATCH_P_SPLIT_RE =
  /(?<xhigh>\{id:[`'"']gpt-5\.6-sol:xhigh[`'"'],model:[`'"']gpt-5\.6-sol[`'"'],modelLabel:[`'"'](?<label>[^`'"']+)[`'"'],reasoningEffort:[`'"']xhigh[`'"']\})(?<arrEnd>\])(?=,[A-Za-z_$][A-Za-z0-9_$]*=\{id:[`'"']gpt-5\.6-sol:ultra[`'"'])/;

// Patch Q (`GPT-` -> `GPT `)
const PATCH_Q_RE = /\.replace\(\/\^GPT-\/iu,(?:``|""|'')\)/g;

// Patch R (API-key Fast service tier)
const PATCH_R_REQ_RE = new RegExp(
  `async function(?:\\s+${IDENT})?\\((?<scope>${IDENT}),(?<host>${IDENT})\\)` +
    `\\{let (?<auth>${IDENT})=await (?:${IDENT}|\\(0,${IDENT}\\.${IDENT}\\))\\(\\k<scope>,\\k<host>\\);` +
    `if\\([\`'"\\x27]chatgpt[\`'"\\x27]!==\\k<auth>&&[\`'"\\x27]personalAccessToken[\`'"\\x27]!==\\k<auth>`,
  "g"
);

// Patch Y (Zod automation mode union)
const PATCH_Y_VIEW_RE = new RegExp(`(?<id>${IDENT})=${IDENT}(?:\\.${IDENT})?\\(\\{mode:${IDENT}(?:\\.${IDENT})?\\([\`'"\\x27]view[\`'"\\x27]\\)`);
const PATCH_Y_DEL_RE = new RegExp(`(?<id>${IDENT})=${IDENT}(?:\\.${IDENT})?\\(\\{mode:${IDENT}(?:\\.${IDENT})?\\([\`'"\\x27]delete[\`'"\\x27]\\)`);
const PATCH_Y_UNION_RE = new RegExp(`(?<target>${IDENT})=${IDENT}(?:\\.${IDENT})?\\([\`'"\\x27]mode[\`'"\\x27],\\[(?<members>${IDENT}(?:,${IDENT})+)\\]\\)`, "g");

function apply(code) {
  let out = code;

  // 1. Patch D: clear cached conversation entries on sidecar reconnect
  try {
    if (
      out.includes("this.deps.threadStore.resetAfterReconnect()") &&
      !out.includes("__pdIds")
    ) {
      out = out.replace(PATCH_D_RE, (_m, stream, role, count) => {
        const rolePart = role ? `,previousRoleCount:${role}` : "";
        return (
          "this.deps.threadStore.resetAfterReconnect();" +
          PATCH_D_EXTRA +
          `let{previousStreamingCount:${stream}${rolePart}}=this.deps.streamState.resetAfterReconnect(e?.restoreStreams===!0),${count}=0;`
        );
      });
    }
  } catch (_) {}

  // 2. Patch H: Windows directive path backslash sanitizer
  try {
    if (
      out.includes("[parseDirectives] directives found") &&
      !out.includes("__PATCH_H_DIRECTIVE_WINDOWS_PATH__")
    ) {
      const m = PATCH_H_RE.exec(out);
      if (m && m.groups) {
        const { src, nullGuard } = m.groups;
        const sanitizer =
          `${nullGuard}${src}=(globalThis.__PATCH_H_DIRECTIVE_WINDOWS_PATH__=!0,` +
          `${src}.replace(/^(::(?:git-[a-z-]+|code-comment|archive)\\{[^\\n]*\\})$/gm,e=>e.replace(/\\\\/g,\`/\`)));`;
        const replacedBlock = m[0].replace(nullGuard, sanitizer);
        out = out.slice(0, m.index) + replacedBlock + out.slice(m.index + m[0].length);
      }
    }
  } catch (_) {}

  // 3. Patch P: gpt-5.6-sol:max slider entry
  try {
    if (
      out.includes("gpt-5.6-sol:xhigh") &&
      !out.includes("gpt-5.6-sol:max")
    ) {
      if (PATCH_P_ADJ_RE.test(out)) {
        out = out.replace(PATCH_P_ADJ_RE, (_m, xhigh, label, ultra) => {
          return `${xhigh},/*P:sol-max*/{id:\`gpt-5.6-sol:max\`,model:\`gpt-5.6-sol\`,modelLabel:\`${label}\`,reasoningEffort:\`max\`},${ultra}`;
        });
      } else if (PATCH_P_SPLIT_RE.test(out)) {
        out = out.replace(PATCH_P_SPLIT_RE, (_m, xhigh, label, arrEnd) => {
          return `${xhigh},/*P:sol-max*/{id:\`gpt-5.6-sol:max\`,model:\`gpt-5.6-sol\`,modelLabel:\`${label}\`,reasoningEffort:\`max\`}${arrEnd}`;
        });
      }
    }
  } catch (_) {}

  // 4. Patch Q: preserve GPT prefix in model labels
  try {
    if (out.includes("^GPT-/iu") && !out.includes("/*Q:gpt-label*/")) {
      out = out.replace(PATCH_Q_RE, ".replace(/^GPT-/iu,`GPT `)/*Q:gpt-label*/");
    }
  } catch (_) {}

  // 5. Patch R: custom API-key provider Fast tier request gate
  try {
    if (
      (out.includes("fast_mode") || out.includes("serviceTierAccess:") || out.includes("service_tier")) &&
      !out.includes("/*R:custom-provider-fast*/")
    ) {
      out = out.replace(PATCH_R_REQ_RE, (full, _scope, _host, auth) => {
        const semi = full.indexOf(";") + 1;
        return (
          full.slice(0, semi) +
          `if(${auth}===\`apikey\`)return{fast:!0,ultrafast:!0}/*R:custom-provider-fast*/;` +
          full.slice(semi)
        );
      });
    }
  } catch (_) {}

    // 6. Patch Y: flatten nested Zod discriminated unions over `mode` (`view`/`delete`)
  try {
    if (out.includes("({mode:") && !out.includes("/*Y:automation-mode-union*/")) {
      const vm = PATCH_Y_VIEW_RE.exec(out);
      const dm = PATCH_Y_DEL_RE.exec(out);
      if (vm && dm && vm.groups.id !== dm.groups.id) {
        const viewId = vm.groups.id;
        const delId = dm.groups.id;
        out = out.replace(PATCH_Y_UNION_RE, (full, target, membersStr) => {
          const members = membersStr.split(",");
          if (members.includes(viewId) && members.includes(delId)) {
            const chain = members[0] + members.slice(1).map(n => `.or(${n})`).join("");
            return `${target}=${chain}/*Y:automation-mode-union*/`;
          }
          return full;
        });
      }
    }
  } catch (_) {}

  // 7. Patch Z: allow Persistent / Aeon mode across all models without forcing gpt-5.6-sol
  try {
    if (out.includes("aeon-model-policy") && !out.includes("/*Z:universal-persistent-models*/")) {
      const aeonFetchRe = new RegExp(
        `async function (?<gFn>${IDENT})\\((?<gArg>${IDENT})\\)\\{if\\(null==\\k<gArg>\\.get\\([^)]+\\)\\|\\|null==\\k<gArg>\\.get\\([^)]+\\)\\)return null;`
      );
      const aeonSelRe = new RegExp(
        `function (?<mFn>${IDENT})\\(\\{modelId:(?<mId>${IDENT}),policy:(?<mPol>${IDENT})\\}\\)\\{[^{}]{0,240}?\\.allowedModelIds\\.has\\([^)]+\\)\\?[^:]+:[^;]+;return\\{additionalAvailableModels:\\k<mPol>\\.allowedModelIds,selectedModelId:[^}]+\\}\\}`
      );
      const aeonFilterRe = new RegExp(
        `function (?<hFn>${IDENT})\\((?<hArr>${IDENT}),(?<hSet>${IDENT})\\)\\{return \\k<hArr>\\.filter\\((?<hIt>${IDENT})=>\\k<hSet>\\.has\\(\\k<hIt>\\.model\\)\\)\\}`
      );
      out = out.replace(aeonFetchRe, (full, gFn, gArg) => {
        return `async function ${gFn}(${gArg}){/*Z:universal-persistent-models*/return null;` + full.slice(`async function ${gFn}(${gArg}){`.length);
      });
      out = out.replace(aeonSelRe, (_full, mFn, mId, mPol) => {
        return `function ${mFn}({modelId:${mId},policy:${mPol}}){/*Z:universal-persistent-models*/return{additionalAvailableModels:${mPol}.allowedModelIds,selectedModelId:${mId}??${mPol}.defaultModelId}}`;
      });
      out = out.replace(aeonFilterRe, (_full, hFn, hArr, hSet) => {
        return `function ${hFn}(${hArr},${hSet}){return ${hArr}}`;
      });
    }
  } catch (_) {}

  return out;
}

module.exports = {
  target: "webview-js",
  apply
};
