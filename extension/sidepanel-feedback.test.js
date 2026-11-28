// Source / markup pins for side-panel feedback issues whose behaviour lives in
// sidepanel.js or sidepanel.html (neither is importable under vitest).
import { describe, it, expect } from "vitest";
import {
  readExtFile,
  functionBody,
  catchBodies,
  isConsoleErrorOnly,
  stripLineAndBlockComments,
  stripHtmlComments,
  startTags,
  elementAt,
  removeElements,
} from "./test/source-scan.js";

const js = readExtFile("sidepanel.js");
const html = stripHtmlComments(readExtFile("sidepanel.html"));

describe("#9 empty Generate input uses inline feedback, not alert()", () => {
  it("sidepanel.js makes no alert() call", () => {
    const code = stripLineAndBlockComments(js);
    const hits = code.match(/\balert\s*\(/g) || [];
    expect(hits).toHaveLength(0);
  });
});

describe("#10 Save/Edit failures are surfaced, not swallowed", () => {
  it("no catch block for an Edit/Save failure is only a console.error", () => {
    // Scanner self-check first, so the pin below can't pass vacuously.
    const sample = `try { a(); } catch (err) {\n  console.error("[Suno] Save failed:", err.message);\n}`;
    expect(catchBodies(sample).filter(isConsoleErrorOnly)).toHaveLength(1);
    const handled = `try { a(); } catch (err) {\n  console.error("x", err);\n  status.textContent = "Error";\n}`;
    expect(catchBodies(handled).filter(isConsoleErrorOnly)).toHaveLength(0);

    const swallowed = catchBodies(js)
      .filter(isConsoleErrorOnly)
      .filter((b) => /\[Suno\] (Edit|Save) failed/.test(b))
      .map((b) => b.trim());
    expect(swallowed).toEqual([]);
  });
});

describe("#12 dynamic status regions announce to screen readers", () => {
  const tags = startTags(html);

  it("every .settings-status element has aria-live=polite", () => {
    const statuses = tags.filter((t) =>
      String(t.attrs.class || "")
        .split(/\s+/)
        .includes("settings-status"),
    );
    // settings, gen-save, set, album, wav — guard against a vacuous pass.
    expect(statuses.length).toBeGreaterThanOrEqual(5);
    const missing = statuses
      .filter((t) => t.attrs["aria-live"] !== "polite")
      .map((t) => t.attrs.id || `<${t.tag} @${t.index}>`);
    expect(missing).toEqual([]);
  });

  it("#gen-loading has an aria-live attribute", () => {
    const loading = tags.find((t) => t.attrs.id === "gen-loading");
    expect(loading, "#gen-loading not found").toBeTruthy();
    expect(typeof loading.attrs["aria-live"]).toBe("string");
    expect(loading.attrs["aria-live"].length).toBeGreaterThan(0);
  });
});

describe("#8 Chrome 'debugging' banner is forewarned outside collapsed help", () => {
  it("the Vibe tab shows a debugging-banner note outside any <details>", () => {
    const start = startTags(html).find((t) => t.attrs.id === "tab-generate");
    expect(start, "#tab-generate section not found").toBeTruthy();
    const section = elementAt(html, start.index, "section");
    const visible = removeElements(section, "details");
    expect(visible).toMatch(/debugging/i);
  });
});

describe("#16 Library prompt cards can paste straight into Suno", () => {
  const body = functionBody(js, "buildPromptCard");

  it("buildPromptCard creates a 'Paste → Suno' action", () => {
    expect(body, "buildPromptCard not found in sidepanel.js").not.toBeNull();
    expect(body).toMatch(/Paste\s*(→|->|&rarr;)\s*Suno/);
  });

  it("buildPromptCard calls pasteVibeIntoSuno", () => {
    expect(body, "buildPromptCard not found in sidepanel.js").not.toBeNull();
    expect(body).toMatch(/\bpasteVibeIntoSuno\s*\(/);
  });
});
