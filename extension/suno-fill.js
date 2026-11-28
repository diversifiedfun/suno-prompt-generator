// suno-fill.js — content script on suno.com. Fills the Style-of-Music and Lyrics
// fields from a message; NEVER submits. Fails loudly if fields aren't found so a
// Suno redesign surfaces as a toast, not a silent no-op. This is the only file
// coupled to Suno's DOM — a redesign is a one-file fix.

// Ordered candidate selectors — logged-in /create workspace first (the real
// target, verified against the live DOM 2026-07-03), then the logged-out
// landing widget, then generic fallbacks. Suno ships two different DOMs:
// the full create page uses a styles wrapper + `lyrics-textarea`; the landing
// mini-widget uses `tag-input-textarea` / `lyrics-input-textarea`.
const STYLE_SELECTORS = [
  '[data-testid="create-form-styles-wrapper"] textarea',
  'textarea[data-testid="tag-input-textarea"]',
  'textarea[placeholder*="style" i]',
  'textarea[aria-label*="style" i]',
  'input[placeholder*="style of music" i]',
];
const LYRICS_SELECTORS = [
  'textarea[data-testid="lyrics-textarea"]',
  'textarea[data-testid="lyrics-input-textarea"]',
  'textarea[placeholder*="lyrics" i]',
  'textarea[aria-label*="lyrics" i]',
];
// NOTE: a second copy of LYRICS_EDITABLE_SELECTORS lives in
// extension/suno-lyrics-driver.js (exported). This file is a classic content
// script and cannot import it. extension/suno-fill.test.js fails if the two
// lists drift, so edit both together.
// 2026-09-01: Suno replaced the lyrics <textarea> with a rich contenteditable.
// None of the textarea selectors above match any more. A contenteditable cannot
// be written with the native value setter — it needs trusted CDP input, which a
// content script cannot send — so when we find one we report it and the side
// panel drives it via suno-lyrics-driver.js (same route as the sliders).
const LYRICS_EDITABLE_SELECTORS = [
  ".lyrics-editor-content[contenteditable='true']",
  ".lyrics-editor-content",
  "[data-testid='lyrics-editor'] [contenteditable='true']",
  "[contenteditable='true'][role='textbox']",
];
// Song-title field — best-effort only (Suno has hidden it behind an "advanced"
// toggle before). If it's not on screen we skip it rather than fail the paste.
const TITLE_SELECTORS = [
  'input[data-testid="create-form-title-input"]',
  'input[placeholder*="title" i]',
  'input[aria-label*="title" i]',
];
// Exclude-styles field (Custom mode). Best-effort — skipped if not present.
const EXCLUDE_SELECTORS = [
  'textarea[data-testid="excluded-styles-textarea"]',
  'textarea[placeholder*="exclude" i]',
  'textarea[aria-label*="exclude" i]',
  'input[placeholder*="exclude" i]',
];

function findField(selectors) {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return null;
}

// React-controlled inputs need the native setter + an input event to register.
function setNativeValue(el, value) {
  const proto =
    el.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

// NOTE: Weirdness / Style Influence are NOT set here. Suno renders them as custom
// `<div role="slider">` widgets that ignore synthetic events — they only move on a
// trusted gesture. Those are driven from the side panel via the chrome.debugger
// (CDP) path in suno-slider-driver.js, after this text fill completes.

// Suno's logged-out landing page has a mini-widget whose style box is
// `tag-input-textarea`. Judge the matched ELEMENT, not which selector hit: the
// widget can also be reached through the generic placeholder fallbacks.
// An element inside the logged-in Create form is never the landing widget, even
// if Suno reuses the same test id there.
function isLandingWidget(el) {
  return (
    el.getAttribute("data-testid") === "tag-input-textarea" &&
    !el.closest('[data-testid="create-form-styles-wrapper"]')
  );
}

function sunoFillHandler(msg, _sender, sendResponse) {
  if (msg.type !== "suno-fill") return;
  const styleEl = findField(STYLE_SELECTORS);
  if (styleEl && isLandingWidget(styleEl)) {
    sendResponse({
      ok: false,
      error:
        "This looks like Suno's logged-out home page. Log in, open Create, switch to Custom, then paste again.",
    });
    return true;
  }
  const lyricsEl = findField(LYRICS_SELECTORS);
  if (!styleEl) {
    sendResponse({
      ok: false,
      error:
        "Couldn't find Suno's Style box. Open the Create page and switch to Custom mode, then retry.",
    });
    return true;
  }
  // Every field below is REPORTED, never silently skipped. The old code did
  // `if (el && msg.lyrics) set(...)`, so when Suno's redesign removed the lyrics
  // textarea the paste reported ok:true with an empty lyrics box and no error —
  // exactly the silent no-op this file's header says it exists to prevent.
  // That guard was only ever applied to the Style box; now it covers all four.
  const filled = [];
  const missing = [];

  setNativeValue(styleEl, msg.style || "");
  filled.push("style");

  // Lyrics: textarea if Suno still ships one, otherwise flag the contenteditable
  // for the trusted-input driver. `needsTrustedInput` is the caller's cue.
  let needsTrustedInput = false;
  if (msg.lyrics) {
    if (lyricsEl) {
      setNativeValue(lyricsEl, msg.lyrics);
      filled.push("lyrics");
    } else if (findField(LYRICS_EDITABLE_SELECTORS)) {
      needsTrustedInput = true;
    } else {
      missing.push("lyrics");
    }
  }

  if (msg.title) {
    const titleEl = findField(TITLE_SELECTORS);
    if (titleEl) {
      setNativeValue(titleEl, msg.title);
      filled.push("title");
    } else {
      missing.push("title");
    }
  }
  if (msg.exclude) {
    const excludeEl = findField(EXCLUDE_SELECTORS);
    if (excludeEl) {
      setNativeValue(excludeEl, msg.exclude);
      filled.push("exclude");
    } else {
      missing.push("exclude");
    }
  }

  // Verify the writes we just made actually stuck. React can reject a value it
  // doesn't like, and a status of "pasted" that isn't true is worse than an error.
  const notStuck = [];
  if (styleEl.value !== (msg.style || "")) notStuck.push("style");
  if (lyricsEl && msg.lyrics && lyricsEl.value !== msg.lyrics)
    notStuck.push("lyrics");

  styleEl.scrollIntoView({ behavior: "smooth", block: "center" });
  sendResponse({
    ok: true,
    filled,
    missing,
    notStuck,
    needsTrustedInput,
  });
  return true; // async-safe
}

// Install with a handler-ref swap, NOT a one-shot boolean guard. After an
// extension RELOAD, an already-open suno.com tab keeps an orphaned copy of this
// script whose chrome.runtime is dead; the old boolean guard then blocked the
// side panel's re-injection, so paste failed ("Couldn't reach the Suno tab")
// until a manual page reload. Swapping the stored handler guarantees exactly one
// LIVE listener on every (re)injection — no double-fill, no dead listener.
if (window.__sunoFillHandler) {
  try {
    chrome.runtime.onMessage.removeListener(window.__sunoFillHandler);
  } catch {
    // Old handler belonged to a dead context — nothing to remove.
  }
}
window.__sunoFillHandler = sunoFillHandler;
chrome.runtime.onMessage.addListener(sunoFillHandler);
