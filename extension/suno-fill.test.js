import { describe, it, expect } from "vitest";
import { LYRICS_EDITABLE_SELECTORS } from "./suno-lyrics-driver.js";
import {
  makePage,
  loadSunoFill,
  send,
  textarea,
  input,
  div,
  inside,
  contentScriptFiles,
  readExtensionFile,
} from "./test/fake-suno-page.js";

const MSG = {
  type: "suno-fill",
  style: "dark synthwave, analog pads, 92 bpm",
  lyrics: "[Verse 1]\nNeon on the wet road\nI keep driving",
  title: "Night Drive",
  exclude: "country, acoustic",
};

const writesOn = (els) => els.flatMap((el) => el.writes || []);

// #6 — when the user is logged out, suno.com shows a mini-widget whose style
// box is `textarea[data-testid="tag-input-textarea"]`. Filling that and
// answering ok:true made the panel say "Pasted into Suno. Hit Create." while
// nothing reached the real Create form.
describe("suno-fill on the logged-out landing widget (#6)", () => {
  const landingWidget = ({ placeholders = false } = {}) => {
    const style = textarea({
      "data-testid": "tag-input-textarea",
      ...(placeholders && { placeholder: "Enter a style of music" }),
    });
    const lyrics = textarea({
      "data-testid": "lyrics-input-textarea",
      ...(placeholders && { placeholder: "Enter your own lyrics" }),
    });
    return {
      style,
      lyrics,
      page: makePage("https://suno.com/", [style, lyrics]),
    };
  };

  it("refuses with log-in + Create guidance instead of claiming success", async () => {
    const { style, lyrics, page } = landingWidget();
    const { sendResponse, resp } = await send(loadSunoFill(page), MSG);

    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(resp.ok).toBe(false);
    expect(resp.error).toMatch(/log[\s-]?in/i);
    expect(resp.error).toMatch(/create/i);
    expect(style.writes).toEqual([]);
    expect(writesOn([style, lyrics])).toEqual([]);
  });

  // The real widget may well carry a placeholder that also matches the
  // generic fallbacks (`textarea[placeholder*="style" i]`). A fix that only
  // skips STYLE_SELECTORS[1] would fall through and fill the same element.
  it("still refuses when the widget also matches the generic fallbacks", async () => {
    const { style, lyrics, page } = landingWidget({ placeholders: true });
    const { resp } = await send(loadSunoFill(page), MSG);

    expect(resp.ok).toBe(false);
    expect(resp.error).toMatch(/log[\s-]?in/i);
    expect(resp.error).toMatch(/create/i);
    expect(writesOn([style, lyrics])).toEqual([]);
  });
});

describe("suno-fill on the logged-in Create page (#6 regression guards)", () => {
  it("fills the Create-page style box and reports ok", async () => {
    const wrapper = div({ "data-testid": "create-form-styles-wrapper" });
    const style = inside(
      wrapper,
      textarea({ placeholder: "Enter style of music" }),
    );
    const editor = div({
      class: "lyrics-editor-content",
      contenteditable: "true",
      role: "textbox",
    });
    const title = input({ placeholder: "Song Title (Optional)" });
    const exclude = textarea({ placeholder: "Exclude styles" });
    const page = makePage("https://suno.com/create", [
      wrapper,
      style,
      editor,
      title,
      exclude,
    ]);

    const { sendResponse, resp } = await send(loadSunoFill(page), MSG);

    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(resp.ok).toBe(true);
    expect(style.value).toBe(MSG.style);
    expect(resp.filled).toContain("style");
    // Lyrics are a contenteditable today: handed to the CDP driver, not written.
    expect(resp.needsTrustedInput).toBe(true);
  });

  // The landing-widget test id is not proof of the landing widget. If Suno
  // reuses `tag-input-textarea` inside the logged-in Create form, the paste
  // must still go through rather than tell a logged-in user to log in.
  it("fills the Create-form style box even when it reuses the landing test id", async () => {
    const wrapper = div({ "data-testid": "create-form-styles-wrapper" });
    const style = inside(
      wrapper,
      textarea({
        "data-testid": "tag-input-textarea",
        placeholder: "Enter style of music",
      }),
    );
    const editor = div({
      class: "lyrics-editor-content",
      contenteditable: "true",
      role: "textbox",
    });
    const page = makePage("https://suno.com/create", [wrapper, style, editor]);

    const { sendResponse, resp } = await send(loadSunoFill(page), MSG);

    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(resp.ok).toBe(true);
    expect(resp.error).toBeUndefined();
    expect(style.value).toBe(MSG.style);
    expect(resp.filled).toContain("style");
  });

  // Suno renamed test ids before. With the wrapper id gone and no landing
  // widget on the page, the generic placeholder fallback must still work.
  it("still succeeds through a generic fallback when test ids are renamed", async () => {
    const style = textarea({ placeholder: "Describe the style of music" });
    const lyrics = textarea({ placeholder: "Write your lyrics" });
    const page = makePage("https://suno.com/create", [style, lyrics]);

    const { resp } = await send(loadSunoFill(page), MSG);

    expect(resp.ok).toBe(true);
    expect(style.value).toBe(MSG.style);
    expect(resp.filled).toContain("style");
  });
});

// #18 — the contenteditable selector list lives in two places: suno-fill.js
// (a classic content script, so it cannot import) and suno-lyrics-driver.js.
// If they drift, suno-fill reports "lyrics — field not found" or the driver
// reports "lyrics editor not found", on every paste path.
//
// Resolves the list the content script actually sees: an import from the
// driver (shared by construction), or exactly one array literal in the files
// the manifest loads with suno-fill.js (so a shared classic `suno-selectors.js`
// listed before it still counts).
function contentScriptLyricsSelectors() {
  const files = contentScriptFiles();
  const fill = readExtensionFile("suno-fill.js");
  if (
    /import\s*\{[^}]*\bLYRICS_EDITABLE_SELECTORS\b[^}]*\}\s*from\s*["']\.\/suno-lyrics-driver\.js["']/.test(
      fill,
    )
  )
    return {
      source: "import from suno-lyrics-driver.js",
      list: LYRICS_EDITABLE_SELECTORS,
    };

  const decl = /\bLYRICS_EDITABLE_SELECTORS\s*=\s*(\[[\s\S]*?\])\s*;/;
  const found = files
    .map((f) => ({ f, m: decl.exec(readExtensionFile(f)) }))
    .filter(({ m }) => m);
  if (found.length !== 1)
    throw new Error(
      `expected exactly one LYRICS_EDITABLE_SELECTORS literal across ${files.join(", ")}; found ${found.length}`,
    );
  // eslint-disable-next-line no-new-func
  const list = new Function(`return ${found[0].m[1]};`)();
  return { source: found[0].f, list };
}

describe("LYRICS_EDITABLE_SELECTORS drift guard (#18)", () => {
  it("the content script's list matches the CDP driver's export", () => {
    const { list } = contentScriptLyricsSelectors();
    expect(list).toEqual(LYRICS_EDITABLE_SELECTORS);
  });
});
