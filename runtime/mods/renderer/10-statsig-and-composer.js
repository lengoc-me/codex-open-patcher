/*LNC_CODEX_COMPOSER_SAFETY_MOD_V1*/
;(function() {
  "use strict";
  if (window.__LNC_COMPOSER_SAFETY_ACTIVE__) return;
  window.__LNC_COMPOSER_SAFETY_ACTIVE__ = true;

  /**
   * Zero-Regex Semantic Replacement for Patch U (Composer Input & Paste Safety):
   *
   * 1. Deduplicates rapid duplicate clipboard paste events (< 250ms with identical
   *    text) on ProseMirror / contenteditable composer elements.
   * 2. Strips incidental rich HTML (`text/html`) from text pastes into the chat
   *    composer so identifiers with `_`, `*`, `**`, and Markdown snippets stay
   *    literal instead of importing unwanted bold/italic/list marks, while
   *    preserving image/file pastes, code-block pastes, and normal Ctrl+Z undo!
   */
  let lastPaste = { at: 0, text: "" };

  function isComposerEditable(target) {
    if (!(target instanceof Element)) return false;
    const editable = target.closest('[contenteditable="true"], .ProseMirror');
    if (!editable) return false;
    return true;
  }

  function hasNonTextFilePayload(dt) {
    if (!dt) return false;
    if (dt.files && dt.files.length > 0) return true;
    if (dt.items && dt.items.length > 0) {
      for (let i = 0; i < dt.items.length; i++) {
        const it = dt.items[i];
        if (it && it.kind === "file") return true;
      }
    }
    return false;
  }

  document.addEventListener(
    "paste",
    function(ev) {
      try {
        if (ev.defaultPrevented || ev.__lncSyntheticPlainPaste) return;
        if (!isComposerEditable(ev.target)) return;
        const dt = ev.clipboardData;
        if (!dt) return;
        if (hasNonTextFilePayload(dt)) return;

        const plain = dt.getData("text/plain");
        if (typeof plain !== "string" || plain.length === 0) return;

        const now = Date.now();
        if (lastPaste.text === plain && now - lastPaste.at < 250) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          return;
        }
        lastPaste = { at: now, text: plain };

        // If clipboard also carries text/html (e.g. copied from browser, Slack, docs, VS Code),
        // re-dispatch a clean text/plain-only ClipboardEvent so ProseMirror uses its literal
        // plain-text insertion path instead of importing bold/italic HTML marks.
        const html = dt.getData("text/html");
        if (html && html.length > 0 && typeof DataTransfer === "function" && typeof ClipboardEvent === "function") {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          const cleanDt = new DataTransfer();
          cleanDt.setData("text/plain", plain);
          const cleanEv = new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData: cleanDt
          });
          Object.defineProperty(cleanEv, "__lncSyntheticPlainPaste", { value: true });
          ev.target.dispatchEvent(cleanEv);
        }
      } catch (_) {}
    },
    true
  );
})();
