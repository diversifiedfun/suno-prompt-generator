// Regression tests for the Lexical write path of driveSunoLyrics, written from
// the producer's promises (not the implementation) against a fake page that
// models Suno's live editor as measured on suno.com 2026-11-28.
//
// The injected functions are EXECUTED here, not dispatched on by name: the fake
// chrome.scripting.executeScript re-creates `opts.func` from its source text
// (as Chrome does when it serialises a function into the page), then runs it
// against a fake `globalThis.document`. So the real injected code is what is
// under test, and a function that leans on module scope fails here the same
// way it would fail in the tab.
//
// What the fake page models:
// - The lyrics root matches `.lyrics-editor-content[contenteditable='true']`.
// - `el.__lexicalEditor` is a page-JS expando: visible only to world "MAIN",
//   undefined to the extension's isolated world.
// - The editor exposes getEditorState().toJSON(), parseEditorState(json) and
//   setEditorState(state); setEditorState REPLACES the whole document, and the
//   DOM is reconciled after it (asynchronously).
// - The root renders one <p> per line; an empty line is an empty <p>.
// - innerText puts a blank line between block elements (and an empty <p>'s
//   <br> adds one more "\n"), so a 54-line / 1533-char lyric with 9 blank lines
//   reads back as 116 lines / 1595 chars — checked below.
// - CDP Input.insertText (the old path) leaves only the last chunk in the
//   editor: each insert replaced what the previous one wrote.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { driveSunoLyrics } from "./suno-lyrics-driver.js";

const ROOT_SELECTORS = new Set([
  ".lyrics-editor-content[contenteditable='true']",
  ".lyrics-editor-content",
  "[contenteditable='true'][role='textbox']",
]);

const textNode = (text, over = {}) => ({
  detail: 0,
  format: 0,
  mode: "normal",
  style: "",
  text,
  type: "text",
  version: 1,
  ...over,
});

const paragraph = (children) => ({
  children,
  direction: children.length ? "ltr" : null,
  format: "",
  indent: 0,
  type: "paragraph",
  version: 1,
  textFormat: 0,
  textStyle: "",
});

const rootOf = (paragraphs) => ({
  root: {
    children: paragraphs,
    direction: "ltr",
    format: "",
    indent: 0,
    type: "root",
    version: 1,
  },
});

const docFromText = (text, textOver = {}) =>
  rootOf(
    String(text)
      .split("\n")
      .map((l) => paragraph(l ? [textNode(l, textOver)] : [])),
  );

const deepCopy = (v) => JSON.parse(JSON.stringify(v));

// Lexical throws on a node type it has no registration for, and on a document
// that is not rooted in a root node.
function assertKnownNodes(json) {
  if (!json || !json.root || json.root.type !== "root")
    throw new Error("parseEditorState: missing root");
  for (const p of json.root.children || []) {
    if (p.type !== "paragraph")
      throw new Error(`parseEditorState: unknown node type ${p.type}`);
    for (const t of p.children || []) {
      if (t.type !== "text")
        throw new Error(`parseEditorState: unknown node type ${t.type}`);
      if (typeof t.text !== "string")
        throw new Error("parseEditorState: text node without text");
    }
  }
}

const linesOf = (json) =>
  json.root.children.map((p) => (p.children || []).map((t) => t.text).join(""));

/**
 * A fake suno.com tab. `state` is Lexical's document; `rendered` is the DOM,
 * which lags setEditorState until reconciliation runs.
 * Options:
 *   initial     — text the editor already holds
 *   initialJson — a full editor document to start from (overrides initial)
 *   lexical     — false: no __lexicalEditor expando at all
 *   setThrows   — setEditorState throws (a broken/changed Lexical build)
 *   keepPart    — setEditorState silently keeps only the last third of lines
 */
function makePage({
  initial = "",
  initialJson,
  lexical = true,
  setThrows = false,
  keepPart = false,
} = {}) {
  const page = {
    world: "ISOLATED",
    state: initialJson ? deepCopy(initialJson) : docFromText(initial),
    rendered: [],
    setCalls: [],
  };
  const render = () => {
    page.rendered = linesOf(page.state);
  };
  render();

  const editor = {
    getEditorState: () => {
      const snap = deepCopy(page.state);
      return { toJSON: () => deepCopy(snap) };
    },
    parseEditorState: (input) => {
      const json =
        typeof input === "string" ? JSON.parse(input) : deepCopy(input);
      assertKnownNodes(json);
      return { toJSON: () => deepCopy(json), _json: json };
    },
    setEditorState: (st) => {
      page.setCalls.push({ world: page.world });
      if (setThrows) throw new Error("setEditorState: editor is read-only");
      if (!st || !st._json)
        throw new Error("setEditorState: not an EditorState");
      const next = deepCopy(st._json);
      if (keepPart) {
        const kids = next.root.children;
        next.root.children = kids.slice(Math.floor((kids.length * 2) / 3));
      }
      page.state = next;
      setTimeout(render, 0); // DOM reconciles after the state commit
    },
  };

  const el = {
    tagName: "DIV",
    className: "lyrics-editor-content",
    get children() {
      return page.rendered.map((line) => ({ tagName: "P", textContent: line }));
    },
    get innerText() {
      return page.rendered.map((l) => (l === "" ? "\n" : l)).join("\n\n");
    },
    get textContent() {
      return page.rendered.join("");
    },
    getAttribute: (n) =>
      ({
        contenteditable: "true",
        role: "textbox",
        class: "lyrics-editor-content",
      })[n] ?? null,
    scrollIntoView: () => {},
    getBoundingClientRect: () => ({
      left: 10,
      top: 20,
      width: 600,
      height: 300,
    }),
  };
  // Page-JS expando: invisible to the extension's isolated world.
  Object.defineProperty(el, "__lexicalEditor", {
    get: () => (lexical && page.world === "MAIN" ? editor : undefined),
  });

  page.el = el;
  page.editor = editor;
  page.document = {
    querySelector: (sel) => (ROOT_SELECTORS.has(sel) ? el : null),
    querySelectorAll: (sel) => (ROOT_SELECTORS.has(sel) ? [el] : []),
  };
  // CDP's insertText on the live editor: the last insert wins.
  page.cdpInsert = (text) => {
    page.state = docFromText(text);
    render();
  };
  page.lines = () => linesOf(page.state);
  return page;
}

// Fake `chrome`. executeScript serialises the injected function like Chrome
// does and runs it in the requested world against the fake page.
function makeApi(page, { mainThrows = false } = {}) {
  return {
    scripting: {
      executeScript: vi.fn(async (opts) => {
        const world = opts.world === "MAIN" ? "MAIN" : "ISOLATED";
        if (mainThrows && world === "MAIN")
          throw new Error("Cannot access contents of the page (MAIN world)");
        const fn = new Function(`return (${opts.func.toString()})`)();
        page.world = world;
        globalThis.document = page.document;
        try {
          const r = fn(...(opts.args || []));
          return [{ result: r === undefined ? null : structuredClone(r) }];
        } finally {
          page.world = "ISOLATED";
        }
      }),
    },
    debugger: {
      attach: vi.fn(async () => {}),
      detach: vi.fn(async () => {}),
      sendCommand: vi.fn(async (_t, method, params) => {
        if (method === "Input.insertText") page.cdpInsert(params.text);
      }),
    },
  };
}

const SHORT_LYRIC =
  "[Verse 1]\nStreetlights hum a quiet tune\nI count the cracks beneath the moon\n\n[Chorus]\nStay a while\nStay a while";

const LYRIC_A =
  "[Verse 1]\nOld song first line\nOld song second line\n\n[Chorus]\nOld chorus words";
const LYRIC_B =
  "[Intro]\nBrand new opening\n\n[Verse 1]\nNew verse rolling in\nNew verse rolling out";

// 8 sections of a header + 7 lines, a blank line between sections: 71 lines.
function longLyric() {
  const sections = Array.from({ length: 8 }, (_, s) =>
    [
      `[Section ${s + 1}]`,
      ...Array.from(
        { length: 7 },
        (_, i) =>
          `Line ${s + 1}.${i + 1} the city keeps on humming low tonight`,
      ),
    ].join("\n"),
  );
  return sections.join("\n\n");
}

let savedDocument;
let hadDocument;
beforeEach(() => {
  hadDocument = "document" in globalThis;
  savedDocument = globalThis.document;
});
afterEach(() => {
  if (hadDocument) globalThis.document = savedDocument;
  else delete globalThis.document;
});

describe("fake page models the measured editor", () => {
  // 54 lines, 1533 chars, 9 of them blank -> innerText reads 116 lines / 1595.
  it("innerText doubles block breaks exactly as measured live", () => {
    const filled = Array.from({ length: 45 }, (_, i) => i);
    const lines = [];
    let k = 0;
    for (let i = 0; i < 54; i++)
      lines.push(i % 6 === 5 ? "" : `w${filled[k++]}`);
    expect(lines.filter((l) => l === "").length).toBe(9);
    const base = lines.join("\n");
    const pad = 1533 - base.length;
    lines[0] = lines[0] + "x".repeat(pad);
    const lyric = lines.join("\n");
    expect(lyric.length).toBe(1533);
    expect(lyric.split("\n").length).toBe(54);

    const page = makePage({ initial: lyric });
    expect(page.el.innerText.length).toBe(1595);
    expect(page.el.innerText.split("\n").length).toBe(116);
    expect(page.el.children.length).toBe(54);
    expect(page.el.children.every((c) => c.tagName === "P")).toBe(true);
  });

  it("hides __lexicalEditor from the isolated world", () => {
    const page = makePage();
    expect(page.el.__lexicalEditor).toBeUndefined();
    page.world = "MAIN";
    expect(page.el.__lexicalEditor).toBe(page.editor);
  });
});

describe("driveSunoLyrics — Lexical write path", () => {
  it("writes via a MAIN-world executeScript, never the debugger, and lands the lyric exactly", async () => {
    const page = makePage();
    const api = makeApi(page);
    const r = await driveSunoLyrics(7, SHORT_LYRIC, api);

    expect(r.ok).toBe(true);
    expect(
      api.scripting.executeScript.mock.calls.some(([o]) => o.world === "MAIN"),
    ).toBe(true);
    expect(page.setCalls.length).toBeGreaterThan(0);
    expect(page.setCalls.every((c) => c.world === "MAIN")).toBe(true);
    expect(api.debugger.attach).not.toHaveBeenCalled();
    expect(api.debugger.sendCommand).not.toHaveBeenCalled();
    expect(page.lines()).toEqual(SHORT_LYRIC.split("\n"));
    expect(page.el.children.map((p) => p.textContent)).toEqual(
      SHORT_LYRIC.split("\n"),
    );
  });

  it("replaces existing content: lyric B over lyric A leaves exactly B", async () => {
    const page = makePage({ initial: LYRIC_A });
    const api = makeApi(page);
    const r = await driveSunoLyrics(7, LYRIC_B, api);

    expect(r.ok).toBe(true);
    expect(page.lines()).toEqual(LYRIC_B.split("\n"));
    const aOnly = LYRIC_A.split("\n").filter(
      (l) => l && !LYRIC_B.split("\n").includes(l),
    );
    for (const line of aOnly) expect(page.lines()).not.toContain(line);
    expect(page.el.children.map((p) => p.textContent).join("\n")).toBe(LYRIC_B);
  });

  it("keeps line structure exact: blank lines survive and a 60+ line / 2000+ char lyric round-trips", async () => {
    const lyric = longLyric();
    const want = lyric.split("\n");
    expect(want.length).toBeGreaterThanOrEqual(60);
    expect(lyric.length).toBeGreaterThan(2000);

    const page = makePage({ initial: LYRIC_A });
    const api = makeApi(page);
    const r = await driveSunoLyrics(7, lyric, api);

    expect(r.ok).toBe(true);
    expect(page.lines()).toEqual(want);
    expect(page.lines().length).toBe(want.length);
    // Each blank separator is an empty paragraph, not a dropped line.
    const blanks = page.state.root.children.filter(
      (p) => p.children.length === 0,
    );
    expect(blanks.length).toBe(want.filter((l) => l === "").length);
    expect(blanks.length).toBe(7);
    expect(page.el.children.length).toBe(want.length);
    expect(page.el.children.map((p) => p.textContent).join("\n")).toBe(lyric);
  });

  // Before the fix, readback used innerText, whose blank line between <p>s made
  // every clean multi-line paste look like leftovers from the previous one.
  it("reports a clean multi-line write (one <p> per line) as ok, not as leftovers", async () => {
    const page = makePage();
    const api = makeApi(page);
    const r = await driveSunoLyrics(7, SHORT_LYRIC, api);

    expect(page.el.children.map((p) => p.textContent).join("\n")).toBe(
      SHORT_LYRIC,
    );
    expect(r.error ?? "").not.toMatch(/left over/);
    expect(r.ok).toBe(true);
  });

  it("writes plain text even when the existing first text node is bold and styled", async () => {
    const styled = rootOf([
      paragraph([
        textNode("Old bold line", { format: 1, style: "color: red;" }),
      ]),
      paragraph([]),
      paragraph([textNode("Old plain line")]),
    ]);
    const page = makePage({ initialJson: styled });
    const api = makeApi(page);
    const r = await driveSunoLyrics(7, SHORT_LYRIC, api);

    expect(r.ok).toBe(true);
    const nodes = page.state.root.children.flatMap((p) => p.children);
    expect(nodes.length).toBeGreaterThan(0);
    for (const n of nodes) {
      expect(n.format).toBe(0);
      expect(n.style).toBe("");
    }
    expect(page.lines()).toEqual(SHORT_LYRIC.split("\n"));
  });

  it("fails loudly when setEditorState silently keeps only part of the text", async () => {
    const page = makePage({ keepPart: true });
    const api = makeApi(page);
    const r = await driveSunoLyrics(7, longLyric(), api);

    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/landed short|line breaks/);
  });
});

describe("driveSunoLyrics — falls back to CDP", () => {
  it("when the editor element has no __lexicalEditor", async () => {
    const page = makePage({ lexical: false });
    const api = makeApi(page);
    await driveSunoLyrics(7, SHORT_LYRIC, api);
    expect(api.debugger.attach).toHaveBeenCalled();
  });

  it("when the MAIN-world call throws", async () => {
    const page = makePage();
    const api = makeApi(page, { mainThrows: true });
    await driveSunoLyrics(7, SHORT_LYRIC, api);
    expect(api.debugger.attach).toHaveBeenCalled();
  });

  it("when the MAIN-world write reports failure", async () => {
    const page = makePage({ setThrows: true });
    const api = makeApi(page);
    await driveSunoLyrics(7, SHORT_LYRIC, api);
    expect(page.setCalls.length).toBeGreaterThan(0);
    expect(api.debugger.attach).toHaveBeenCalled();
  });
});
