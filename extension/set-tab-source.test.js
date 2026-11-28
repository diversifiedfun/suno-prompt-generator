import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// set-tab.js touches the DOM at runtime and vitest runs without jsdom, so
// these guards read the source instead of executing it.
const SOURCE = readFileSync(new URL("./set-tab.js", import.meta.url), "utf8");

// Drop comments that start a line (whole-line `//` comments and block
// comments opening at line start) so a comment that mentions prompt() or the
// payload builder doesn't trip or satisfy a check. Only line-leading comments
// are stripped: a naive `//` match would eat string literals such as
// "https://suno.com/*", and the `/*` inside that URL would then swallow code.
function stripComments(src) {
  return src
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "")
    .replace(/^[ \t]*\/\/[^\n]*/gm, "");
}

// Body of a top-level `async function name(` … up to the next line that is a
// lone closing brace at column 0.
function functionBody(src, name) {
  const start = src.search(
    new RegExp(`(async\\s+)?function\\s+${name}\\s*\\(`),
  );
  if (start === -1) return null;
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end === -1 ? undefined : end + 2);
}

describe("set-tab.js paste uses the shared payload builder (#13)", () => {
  const code = stripComments(SOURCE);

  it("imports buildSetPastePayload from ./paste-payload.js", () => {
    expect(code).toMatch(
      /import\s*\{[^}]*\bbuildSetPastePayload\b[^}]*\}\s*from\s*["']\.\/paste-payload\.js["']/,
    );
  });

  it("builds the Paste → Suno payload with buildSetPastePayload", () => {
    const body = functionBody(code, "pasteIntoSuno");
    expect(body, "pasteIntoSuno not found in set-tab.js").not.toBeNull();
    expect(body).toMatch(/\bbuildSetPastePayload\s*\(/);
  });
});

describe("set-tab.js custom genre stays in the panel (#11)", () => {
  it("never calls the native prompt() dialog", () => {
    const code = stripComments(SOURCE);
    const bare = code.match(/(?<![\w$.])prompt\s*\(/g) || [];
    const qualified =
      code.match(/\b(?:window|globalThis|self)\s*\.\s*prompt\s*\(/g) || [];
    expect([...bare, ...qualified]).toEqual([]);
  });
});
