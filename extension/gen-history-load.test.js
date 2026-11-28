// #7 — "Load" from Recent generations must update uiState.gen (not just the
// DOM) so the loaded entry survives a panel reopen. The state transition is a
// pure seam in gen-history.js; sidepanel.js's loadGeneration wires it.
import { describe, it, expect } from "vitest";
import * as genHistory from "./gen-history.js";
import { readExtFile, functionBody } from "./test/source-scan.js";

const RESULT = {
  title: "Neon Drive",
  style: "synthwave, melancholy",
  exclude: "screaming",
  lyrics: "driving through the neon rain",
};

const ENTRY = {
  id: "g1",
  createdAt: 1,
  mode: "artist",
  input: "late night neon drive",
  subject: "driving to forget",
  instrumental: true,
  starred: false,
  result: RESULT,
};

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(deepFreeze);
  }
  return o;
}

const load = (...args) => genHistory.uiStateForLoadedGeneration(...args);

describe("uiStateForLoadedGeneration (#7)", () => {
  it("writes the loaded entry's fields into uiState.gen", () => {
    const prev = {
      gen: {
        input: "old input",
        subject: "old subject",
        instrumental: false,
        mode: "vibe",
        result: { title: "Old" },
      },
    };
    const next = load(prev, ENTRY);
    expect(next.gen.input).toBe("late night neon drive");
    expect(next.gen.subject).toBe("driving to forget");
    expect(next.gen.instrumental).toBe(true);
    expect(next.gen.mode).toBe("artist");
    expect(next.gen.result).toEqual(RESULT);
  });

  it("keeps other top-level uiState keys and other gen keys untouched", () => {
    const prev = {
      tab: "generate",
      set: { step: 2, seed: "x" },
      gen: { input: "old", styleIdx: 3 },
    };
    const next = load(prev, ENTRY);
    expect(next.tab).toBe("generate");
    expect(next.set).toEqual({ step: 2, seed: "x" });
    expect(next.gen.styleIdx).toBe(3);
  });

  it("returns new objects and never mutates the input uiState or entry", () => {
    const prev = deepFreeze({ tab: "generate", gen: { input: "old" } });
    const entry = deepFreeze({ ...ENTRY, result: { ...RESULT } });
    const before = JSON.stringify(prev);
    const beforeEntry = JSON.stringify(entry);
    const next = load(prev, entry);
    expect(next).not.toBe(prev);
    expect(next.gen).not.toBe(prev.gen);
    expect(JSON.stringify(prev)).toBe(before);
    expect(JSON.stringify(entry)).toBe(beforeEntry);
  });

  it("defaults missing input/subject to empty strings and coerces instrumental", () => {
    const next = load(
      { gen: { input: "old", subject: "old", instrumental: true } },
      { mode: "vibe", result: RESULT },
    );
    expect(next.gen.input).toBe("");
    expect(next.gen.subject).toBe("");
    expect(next.gen.instrumental).toBe(false);
    expect(next.gen.mode).toBe("vibe");

    const truthy = load({ gen: {} }, { ...ENTRY, instrumental: 1 });
    expect(truthy.gen.instrumental).toBe(true);
  });

  it("works when uiState has no gen yet", () => {
    const next = load({ tab: "generate" }, ENTRY);
    expect(next.tab).toBe("generate");
    expect(next.gen).toEqual({
      input: "late night neon drive",
      subject: "driving to forget",
      instrumental: true,
      mode: "artist",
      result: RESULT,
    });
  });
});

describe("loadGeneration wiring in sidepanel.js (#7)", () => {
  it("assigns uiState from uiStateForLoadedGeneration and persists it", () => {
    const body = functionBody(readExtFile("sidepanel.js"), "loadGeneration");
    expect(body, "loadGeneration not found in sidepanel.js").not.toBeNull();
    expect(body).toMatch(
      /uiState\s*=\s*uiStateForLoadedGeneration\s*\(\s*uiState\s*,/,
    );
    expect(body).toMatch(/\bpersistUi\s*\(\s*\)/);
  });
});
