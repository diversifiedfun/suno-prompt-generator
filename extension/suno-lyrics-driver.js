// suno-lyrics-driver.js — writes the Lyrics field when Suno renders it as a
// contenteditable instead of a <textarea>.
//
// WHY THIS EXISTS (2026-09-01): Suno replaced the lyrics <textarea> with a rich
// editor (`div.lyrics-editor-content`). suno-fill.js's native-value-setter path
// only works on real form controls, so after the redesign the lyrics paste
// silently did nothing — Style filled, lyrics empty, no error. Measured against
// the live DOM: `textarea[data-testid="lyrics-textarea"]` no longer exists.
//
// Every synthetic write was tried against the live editor first and FAILED:
//   ClipboardEvent('paste') + DataTransfer  -> no-op, editor stays empty
//   execCommand('insertText', text)         -> inserts but STRIPS every newline
//                                              (2169 chars -> 2065, 105 lines -> 1)
//   execCommand('insertLineBreak')          -> no-op, and DOUBLED the content
//   execCommand('selectAll') + 'delete'     -> no-op, 4130 chars survived 6 tries
// A lyric with no line breaks is useless to Suno, so there is no partial win.
// Only TRUSTED input works, which is the same conclusion the sliders reached —
// hence the same chrome.debugger (CDP) route. See suno-slider-driver.js.
//
// Like the slider driver, this NEVER trusts the write: it re-reads the editor
// afterwards and only reports success if the text actually landed.

// Ordered candidates for Suno's rich lyrics editor. Class first (what the live
// DOM uses today), then structural fallbacks so a class rename doesn't kill it.
// NOTE: a second copy of this list lives in extension/suno-fill.js (a classic
// content script, which cannot import this module). extension/suno-fill.test.js
// fails if the two lists drift, so edit both together.
export const LYRICS_EDITABLE_SELECTORS = [
  ".lyrics-editor-content[contenteditable='true']",
  ".lyrics-editor-content",
  "[data-testid='lyrics-editor'] [contenteditable='true']",
  "[contenteditable='true'][role='textbox']",
];

// Typing is chunked so a huge lyric can't stall one CDP call. 350 chars matches
// what the manual keystroke path used successfully against this editor.
const CHUNK = 350;

// Fraction of the intended text that must be present afterwards to call it
// landed. Not 1.0: the editor normalises trailing whitespace and can collapse a
// final blank line, which is harmless.
const LAND_RATIO = 0.98;
// ...and an UPPER bound, because the checks have to fail in both directions.
// OBSERVED 2026-09-01: select-all+delete silently failed to clear the editor and
// the insert concatenated onto what was already there — 2065 expected chars,
// 4130 present. A lower-bound-only check calls that a clean paste. This bites
// hardest in the multi-track flows (Set "Paste next", Album), where the field
// always already holds the previous track.
//
// A pure ratio is the wrong shape on its own: it grows with the lyric, so at a
// real song length of 2065 chars a 5% ceiling leaves ~103 chars of headroom —
// room for a whole leftover LINE of the previous track to pass as clean. The
// realistic failure of a flaky select-all is a partial leftover, not the total
// duplication the ratio easily catches. So the allowance is also capped in
// absolute terms, well under one lyric line.
//
// (An earlier comment here claimed the slack covered an editor-added trailing
// newline. It never did — `got` is trimmed before the comparison, so trailing
// whitespace contributes zero. The slack only ever covered editor quirks that
// genuinely lengthen the text mid-body.)
const OVERSHOOT_RATIO = 1.05;
const OVERSHOOT_ABS = 12;

let driving = false;

// Injected via executeScript. Returns the editor's viewport geometry so CDP can
// click it, plus what it currently holds. Self-contained — no closure, no imports.
function collectLyricsTarget(selectors) {
  let el = null;
  for (const sel of selectors) {
    el = document.querySelector(sel);
    if (el) break;
  }
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "nearest" });
  const b = el.getBoundingClientRect();
  if (!b.width || !b.height) return null;
  return {
    // Click near the top-left of the text area rather than dead centre: a long
    // existing lyric makes the centre land mid-document, and the caret position
    // decides where inserted text goes.
    x: b.left + Math.min(40, b.width / 2),
    y: b.top + Math.min(24, b.height / 2),
    existing: (el.innerText || "").trim().length,
  };
}

// Injected via executeScript. Reads back what the editor actually holds.
//
// NOT innerText. Suno's editor (Lexical) renders one <p> per lyric line, and
// innerText puts a blank line between block elements — so a 54-line, 1533-char
// lyric read back as 116 lines / 1595 chars (measured live 2026-11-28). That
// phantom +62 tripped the leftover check on every clean multi-line paste. Join
// the paragraphs ourselves; fall back to innerText only for a non-<p> editor.
function readLyricsText(selectors) {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const blocks = Array.from(el.children);
    if (blocks.length && blocks.every((b) => b.tagName === "P"))
      return blocks.map((b) => b.textContent).join("\n");
    return el.innerText || "";
  }
  return null;
}

// Injected via executeScript in the page's MAIN world. Writes the lyric through
// Lexical's own public API (parseEditorState + setEditorState) instead of
// simulated typing.
//
// WHY (measured live 2026-11-28): the chunked CDP insertText path lost most of
// the lyric. Two real songs went to Suno with 268 of ~1533 chars — only the
// final chunk survived, fused onto one stray line from an earlier chunk, i.e.
// each insert replaced what the previous one wrote. Lexical commits updates
// asynchronously, and back-to-back trusted inserts land on a stale selection.
// Setting the editor state is one atomic replace: exact text, exact line count,
// no select-all needed, and Suno's own char counter follows it (verified live:
// 2474 chars / 70 lines written exactly, then a 679-char write replaced it with
// nothing left over).
//
// The editor object is a page-JS expando on the root element, invisible to the
// isolated content-script world — hence world: "MAIN". Self-contained: no
// closure, no imports. Returns { lexical: false } when this isn't a Lexical
// editor, so the caller falls back to the CDP path.
function writeLexicalLyrics(selectors, text) {
  let el = null;
  for (const sel of selectors) {
    el = document.querySelector(sel);
    if (el) break;
  }
  const editor = el && el.__lexicalEditor;
  if (
    !editor ||
    typeof editor.parseEditorState !== "function" ||
    typeof editor.setEditorState !== "function" ||
    typeof editor.getEditorState !== "function"
  )
    return { lexical: false };
  try {
    // Copy the node shapes Suno's editor already uses, so version/format fields
    // match whatever Lexical build is live. Defaults cover an empty box.
    const current = editor.getEditorState().toJSON();
    const kids = (current.root && current.root.children) || [];
    const paraTpl = kids.find((c) => c && c.type === "paragraph") || {
      direction: null,
      format: "",
      indent: 0,
      type: "paragraph",
      version: 1,
      textFormat: 0,
      textStyle: "",
    };
    let textTpl = null;
    for (const k of kids) {
      textTpl = ((k && k.children) || []).find((t) => t && t.type === "text");
      if (textTpl) break;
    }
    textTpl = textTpl || {
      detail: 0,
      format: 0,
      mode: "normal",
      style: "",
      type: "text",
      version: 1,
    };
    const para = (line) => ({
      ...paraTpl,
      // Plain text: never inherit bold/italic/style from whatever line the
      // template node happened to be copied from.
      children: line
        ? [
            {
              ...textTpl,
              detail: 0,
              format: 0,
              mode: "normal",
              style: "",
              text: line,
            },
          ]
        : [],
      direction: line ? "ltr" : null,
    });
    const rootTpl = current.root || {
      direction: "ltr",
      format: "",
      indent: 0,
      type: "root",
      version: 1,
    };
    const root = { ...rootTpl, children: String(text).split("\n").map(para) };
    editor.setEditorState(editor.parseEditorState(JSON.stringify({ root })));
    return { lexical: true, ok: true };
  } catch (e) {
    return { lexical: true, ok: false, error: String((e && e.message) || e) };
  }
}

// Lexical reconciles the DOM after setEditorState; give it a beat before the
// readback so verification measures the rendered result, not a pending one.
const LEXICAL_SETTLE_MS = 120;

async function cdp(api, target, method, params) {
  return await api.debugger.sendCommand(target, method, params);
}

// A trusted click to place the caret, then select-all + delete so we replace
// rather than append. Both go through CDP; the editor ignores synthetic events.
async function focusAndClear(api, target, geo) {
  const base = { x: geo.x, y: geo.y, button: "left", clickCount: 1 };
  await cdp(api, target, "Input.dispatchMouseEvent", {
    type: "mousePressed",
    ...base,
  });
  await cdp(api, target, "Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...base,
  });
  if (!geo.existing) return;
  // Cmd/Ctrl+A then Delete. Chrome maps metaKey on macOS and ctrlKey elsewhere;
  // sending both modifiers in turn is simpler than sniffing the platform, and a
  // no-op select-all is harmless.
  for (const modifiers of [4, 2]) {
    await cdp(api, target, "Input.dispatchKeyEvent", {
      type: "keyDown",
      modifiers,
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
    });
    await cdp(api, target, "Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers,
      key: "a",
      code: "KeyA",
      windowsVirtualKeyCode: 65,
    });
  }
  await cdp(api, target, "Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Delete",
    code: "Delete",
    windowsVirtualKeyCode: 46,
  });
  await cdp(api, target, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Delete",
    code: "Delete",
    windowsVirtualKeyCode: 46,
  });
}

// Split on line boundaries so a chunk never severs a line mid-word — the editor
// treats each insertText as its own edit and a split line can lose its break.
//
// 🔴 INVARIANT: `chunkLyrics(t).join("") === t`. The driver inserts each chunk
// back to back with NO separator, so every chunk must CARRY its own trailing
// newline. The first version split on "\n" and dropped it, which silently fused
// the lines either side of every boundary — a 40-line lyric came back 36 lines.
// The unit test asserted `join("\n") === text`, which validated the splitter but
// not what the caller actually does with the pieces, so it passed. Test the
// artifact the user gets, not the intermediate.
export function chunkLyrics(text, size = CHUNK) {
  const src = String(text);
  const lines = src.split("\n");
  const out = [];
  let cur = "";
  for (let i = 0; i < lines.length; i++) {
    // The separator belongs to the piece, so concatenation is lossless.
    const piece = lines[i] + (i < lines.length - 1 ? "\n" : "");
    if (cur && cur.length + piece.length > size) {
      out.push(cur);
      cur = "";
    }
    // A single line longer than the whole chunk would otherwise sail through as
    // one giant insert, defeating the chunking entirely — which is exactly the
    // shape a lyric takes if something upstream already flattened its newlines.
    // Hard-split it; there is no line boundary to be gentle about.
    if (!cur && piece.length > size) {
      for (let j = 0; j < piece.length; j += size)
        out.push(piece.slice(j, j + size));
      continue;
    }
    cur += piece;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Post-paste completion, shared by ALL THREE paste paths (sidepanel, album-tab,
 * set-tab). They each send `suno-fill` and read the response, so a fix applied
 * to only one of them leaves the other two silently broken — which is exactly
 * how the lyrics regression survived: one code path was reviewed, three existed.
 *
 * Drives the contenteditable when the content script reports one, then collects
 * every field that was missing or didn't stick.
 * Returns a list of human-readable problems — empty means a genuinely clean paste.
 */
export async function collectPasteProblems(tabId, resp, lyrics, api = chrome) {
  const problems = [];
  if (resp && resp.needsTrustedInput) {
    const r = await driveSunoLyrics(tabId, lyrics, api);
    if (!r.ok && !r.skipped)
      problems.push(`lyrics — ${r.error || "didn't land"}`);
  }
  for (const f of (resp && resp.missing) || [])
    problems.push(`${f} — field not found`);
  for (const f of (resp && resp.notStuck) || [])
    problems.push(`${f} — didn't stick`);
  return problems;
}

/** Prefix for a status line; "" when there is nothing to warn about. */
export function pasteProblemsMessage(problems) {
  return problems && problems.length
    ? `Paste by hand: ${problems.join("; ")}. `
    : "";
}

// Readback verification, shared by both write paths. Compares what the editor
// holds against what we meant to write, on both length and line count, because
// the failure mode that first bit us was text landing with every newline
// stripped. Never throws.
async function verifyLyrics(api, tabId, text) {
  try {
    const [res] = await api.scripting.executeScript({
      target: { tabId },
      func: readLyricsText,
      args: [LYRICS_EDITABLE_SELECTORS],
    });
    const want = text.trim();
    const got = ((res && res.result) || "").trim();
    const wantLines = want.split("\n").length;
    const gotLines = got.split("\n").length;
    const longEnough = got.length >= want.length * LAND_RATIO;
    const ceiling = Math.min(
      want.length * OVERSHOOT_RATIO,
      want.length + OVERSHOOT_ABS,
    );
    const notTooMuch = got.length <= ceiling;
    const keptBreaks = wantLines === 1 || gotLines >= wantLines * LAND_RATIO;
    if (longEnough && notTooMuch && keptBreaks) {
      return { ok: true, wrote: got.length };
    }
    // Report EVERY failed check, not just the first. Ordering used to decide
    // which one the user saw, and the leftover branch would bury "lost their
    // line breaks" — the original defect this whole file exists to catch, and
    // the one where "clear the box and retry" is actively wrong advice.
    const reasons = [];
    if (!keptBreaks)
      reasons.push(`lost their line breaks (${gotLines}/${wantLines} lines)`);
    if (!notTooMuch)
      reasons.push(
        `left over from the previous paste (${got.length} chars present, ` +
          `expected ${want.length}). On Suno's Create page, clear the ` +
          `Lyrics box, then paste again`,
      );
    if (!longEnough)
      reasons.push(`landed short (${got.length}/${want.length} chars)`);
    const error = `lyrics ${reasons.join("; and ")}`;
    return { ok: false, error, wrote: got.length, expected: want.length };
  } catch {
    return { ok: false, error: "couldn't verify the lyrics landed" };
  }
}

// Fallback writer: trusted CDP input. Kept for a non-Lexical editor only — on
// Suno's live Lexical editor the chunked inserts overwrite each other (see
// writeLexicalLyrics). Returns null on success, or a failure result.
async function typeLyricsViaCdp(api, tabId, text) {
  let geo;
  try {
    const [res] = await api.scripting.executeScript({
      target: { tabId },
      func: collectLyricsTarget,
      args: [LYRICS_EDITABLE_SELECTORS],
    });
    geo = res && res.result;
  } catch {
    return { ok: false, error: "lyrics editor lookup failed" };
  }
  if (!geo) return { ok: false, error: "lyrics editor not found" };

  const target = { tabId };
  try {
    await api.debugger.attach(target, "1.3");
  } catch {
    return {
      ok: false,
      error: "debugger attach failed (DevTools open on the tab?)",
    };
  }
  try {
    await focusAndClear(api, target, geo);
    for (const part of chunkLyrics(text)) {
      await cdp(api, target, "Input.insertText", { text: part });
    }
  } catch {
    return { ok: false, error: "lyrics insert failed" };
  } finally {
    // Always detach so the "debugging this browser" banner clears.
    try {
      await api.debugger.detach(target);
    } catch {
      /* already detached / tab gone */
    }
  }
  return null;
}

// Preferred writer: Lexical's API in the page's MAIN world. True only when the
// page confirms the write; anything else (not Lexical, threw, injection failed)
// returns false so the caller falls back to CDP.
async function writeViaLexical(api, tabId, text) {
  try {
    const [res] = await api.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: writeLexicalLyrics,
      args: [LYRICS_EDITABLE_SELECTORS, text],
    });
    const r = res && res.result;
    return !!(r && r.lexical === true && r.ok === true);
  } catch {
    return false;
  }
}

/**
 * Fill Suno's contenteditable lyrics editor. Writes through Lexical's API when
 * the editor is Lexical (Suno today), else falls back to trusted CDP input;
 * either way the result is only reported ok after a readback confirms it.
 * Returns { ok, error?, wrote?, expected? } and never throws.
 */
export async function driveSunoLyrics(tabId, lyrics, api = chrome) {
  const text = String(lyrics || "");
  if (!text.trim()) return { ok: true, skipped: true };
  if (driving) return { ok: false, error: "a lyrics paste is already running" };

  driving = true;
  try {
    if (await writeViaLexical(api, tabId, text)) {
      await new Promise((resolve) => setTimeout(resolve, LEXICAL_SETTLE_MS));
    } else {
      const failed = await typeLyricsViaCdp(api, tabId, text);
      if (failed) return failed;
    }
    return await verifyLyrics(api, tabId, text);
  } finally {
    driving = false;
  }
}
