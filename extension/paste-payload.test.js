import { describe, it, expect } from "vitest";
import { buildSetPastePayload } from "./paste-payload.js";

// #13 — the Set tab's "Paste → Suno" must send the same suno-fill shape the
// Album tab does, including the Exclude field.
describe("buildSetPastePayload (#13)", () => {
  const fullTrack = {
    title: "Night Drive",
    style: "synthwave, 104 bpm, airy female vocal",
    lyrics: "[Verse]\nNeon on the windshield",
    structure: "[Intro] [Verse] [Chorus]",
    exclude: "heavy distortion, screaming",
  };

  it("carries the track's exclude through to the payload", () => {
    expect(buildSetPastePayload(fullTrack)).toEqual({
      type: "suno-fill",
      title: "Night Drive",
      style: "synthwave, 104 bpm, airy female vocal",
      lyrics: "[Verse]\nNeon on the windshield",
      exclude: "heavy distortion, screaming",
    });
  });

  it("sends an empty string when the track has no exclude", () => {
    const { exclude, ...noExclude } = fullTrack;
    expect(buildSetPastePayload(noExclude).exclude).toBe("");
    expect(
      buildSetPastePayload({ ...fullTrack, exclude: undefined }).exclude,
    ).toBe("");
    expect(buildSetPastePayload({ ...fullTrack, exclude: null }).exclude).toBe(
      "",
    );
    expect(buildSetPastePayload({ ...fullTrack, exclude: "" }).exclude).toBe(
      "",
    );
  });

  it("prefers lyrics over structure when both are present", () => {
    expect(buildSetPastePayload(fullTrack).lyrics).toBe(
      "[Verse]\nNeon on the windshield",
    );
  });

  it("falls back to structure when the track has no lyrics", () => {
    const { lyrics, ...instrumental } = fullTrack;
    expect(buildSetPastePayload(instrumental).lyrics).toBe(
      "[Intro] [Verse] [Chorus]",
    );
    expect(buildSetPastePayload({ ...fullTrack, lyrics: "" }).lyrics).toBe(
      "[Intro] [Verse] [Chorus]",
    );
  });

  it("defaults a missing title to an empty string", () => {
    const { title, ...untitled } = fullTrack;
    expect(buildSetPastePayload(untitled).title).toBe("");
    expect(buildSetPastePayload({ ...fullTrack, title: null }).title).toBe("");
  });

  it("passes style through unchanged", () => {
    expect(buildSetPastePayload(fullTrack).style).toBe(fullTrack.style);
  });

  it("does not mutate the input track and returns a new object", () => {
    const track = Object.freeze({ ...fullTrack });
    const before = structuredClone(track);
    const payload = buildSetPastePayload(track);
    expect(track).toEqual(before);
    expect(payload).not.toBe(track);
  });
});
