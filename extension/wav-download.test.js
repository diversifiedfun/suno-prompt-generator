import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  parsePlaylistId,
  sanitizeFilename,
  trackFilename,
  wavFetchError,
  retryTracks,
} from "./wav-download.js";

describe("parsePlaylistId", () => {
  it("extracts the id from a full playlist URL", () => {
    expect(
      parsePlaylistId(
        "https://suno.com/playlist/2b2f6c3a-1234-4a5b-9c8d-1234567890ab",
      ),
    ).toBe("2b2f6c3a-1234-4a5b-9c8d-1234567890ab");
  });

  it("accepts a bare id", () => {
    expect(parsePlaylistId("2b2f6c3a-1234-4a5b-9c8d-1234567890ab")).toBe(
      "2b2f6c3a-1234-4a5b-9c8d-1234567890ab",
    );
  });

  it("handles a trailing slash", () => {
    expect(
      parsePlaylistId(
        "https://suno.com/playlist/2b2f6c3a-1234-4a5b-9c8d-1234567890ab/",
      ),
    ).toBe("2b2f6c3a-1234-4a5b-9c8d-1234567890ab");
  });

  it("handles a trailing query string", () => {
    expect(
      parsePlaylistId(
        "https://suno.com/playlist/2b2f6c3a-1234-4a5b-9c8d-1234567890ab?sh=abc123",
      ),
    ).toBe("2b2f6c3a-1234-4a5b-9c8d-1234567890ab");
  });

  it("lowercases a mixed-case id", () => {
    expect(parsePlaylistId("2B2F6C3A-1234-4A5B-9C8D-1234567890AB")).toBe(
      "2b2f6c3a-1234-4a5b-9c8d-1234567890ab",
    );
  });

  it("returns null for bad input", () => {
    expect(parsePlaylistId("not a url")).toBeNull();
    expect(parsePlaylistId("")).toBeNull();
    expect(parsePlaylistId("   ")).toBeNull();
    expect(parsePlaylistId(null)).toBeNull();
    expect(parsePlaylistId(undefined)).toBeNull();
    expect(parsePlaylistId("https://suno.com/playlist/")).toBeNull();
  });
});

describe("sanitizeFilename", () => {
  it("strips forbidden filesystem characters", () => {
    expect(sanitizeFilename('Rock/Pop: "Best" <Mix>|*?')).toBe(
      "Rock Pop Best Mix",
    );
  });

  it("strips backslashes", () => {
    expect(sanitizeFilename("A\\B")).toBe("A B");
  });

  it("collapses internal whitespace", () => {
    expect(sanitizeFilename("Too   Many    Spaces")).toBe("Too Many Spaces");
  });

  it("trims leading/trailing whitespace and dots", () => {
    expect(sanitizeFilename("  ..Song Title..  ")).toBe("Song Title");
  });

  it("falls back when the cleaned result is empty", () => {
    expect(sanitizeFilename("", "Untitled")).toBe("Untitled");
    expect(sanitizeFilename("   ", "Untitled")).toBe("Untitled");
    expect(sanitizeFilename(":::///???", "Untitled")).toBe("Untitled");
    expect(sanitizeFilename(null, "Untitled")).toBe("Untitled");
  });

  it("uses a default fallback when none is given", () => {
    expect(sanitizeFilename("")).toBe("untitled");
  });
});

describe("trackFilename", () => {
  it("zero-pads to width 2 for single-digit totals", () => {
    expect(trackFilename(1, 9, "First Title")).toBe("01 - First Title.wav");
    expect(trackFilename(9, 9, "Last Title")).toBe("09 - Last Title.wav");
  });

  it("zero-pads to width 2 for totals of exactly 10", () => {
    expect(trackFilename(1, 10, "First")).toBe("01 - First.wav");
    expect(trackFilename(10, 10, "Tenth")).toBe("10 - Tenth.wav");
  });

  it("zero-pads to width 3 for totals of 100", () => {
    expect(trackFilename(1, 100, "First")).toBe("001 - First.wav");
    expect(trackFilename(100, 100, "Last")).toBe("100 - Last.wav");
  });

  it("sanitizes the title", () => {
    expect(trackFilename(1, 9, "Rock/Pop: Anthem")).toBe(
      "01 - Rock Pop Anthem.wav",
    );
  });

  it("falls back to a generic title when title is empty", () => {
    expect(trackFilename(3, 9, "")).toBe("03 - Track 03.wav");
  });
});

// #14 — a refused WAV download (402/403) must fail fast with a message that
// says Suno refused it, instead of being treated as "not converted yet".
const SESSION_EXPIRED_MESSAGE =
  "Suno session expired — reload suno.com and try again.";

describe("wavFetchError (#14)", () => {
  it("keeps today's session-expired message for a 401", () => {
    const err = wavFetchError(401);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(SESSION_EXPIRED_MESSAGE);
  });

  it.each([402, 403])(
    "returns a refusal error for HTTP %i that names the status and points to suno.com/account",
    (status) => {
      const err = wavFetchError(status);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toContain(String(status));
      expect(err.message).toMatch(/refus/i);
      expect(err.message).toContain("suno.com/account");
    },
  );

  it.each([402, 403])(
    "does not reuse the session-expired or still-converting text for HTTP %i",
    (status) => {
      const { message } = wavFetchError(status);
      expect(message).not.toBe(SESSION_EXPIRED_MESSAGE);
      expect(message).not.toMatch(/still converting/i);
    },
  );

  it.each([200, 202, 404, 409, 425, 500, 503])(
    "returns null for HTTP %i (not a refusal; the poll loop decides)",
    (status) => {
      expect(wavFetchError(status)).toBeNull();
    },
  );
});

// Behavioural check through the exported retryTracks() path. Models the real
// collaborators the module uses: chrome.tabs.query finds a suno.com tab,
// chrome.scripting.executeScript returns the Clerk token, fetch serves
// convert_wav (accepted) and wav_file (refused with `status`). Fake timers
// make the 2s poll interval and 5-minute deadline run instantly, and fake
// Date.now() lets the test measure how long the refusal took to surface.
describe("WAV download when Suno refuses the wav_file request (#14)", () => {
  const CLIP_ID = "2b2f6c3a-1234-4a5b-9c8d-1234567890ab";
  const POLL_INTERVAL_MS = 2000;
  const POLL_TIMEOUT_MS = 300000;
  let fetchMock;
  let downloadMock;

  function installSunoEnv(wavStatus) {
    fetchMock = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes(`/gen/${CLIP_ID}/convert_wav/`)) {
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.includes(`/gen/${CLIP_ID}/wav_file/`)) {
        return new Response(JSON.stringify({ detail: "Forbidden" }), {
          status: wavStatus,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch in test: ${u}`);
    });
    downloadMock = vi.fn((opts, cb) => cb(1));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("chrome", {
      runtime: { lastError: null },
      tabs: { query: vi.fn(async () => [{ id: 7, url: "https://suno.com/" }]) },
      scripting: {
        executeScript: vi.fn(async () => [{ result: "test-clerk-token" }]),
      },
      downloads: { download: downloadMock },
    });
  }

  const wavFileCalls = () =>
    fetchMock.mock.calls.filter(([url]) => String(url).includes("/wav_file/"));

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([402, 403])(
    "HTTP %i fails the track fast with the refusal message instead of polling to the 5-minute timeout",
    async (status) => {
      installSunoEnv(status);
      const start = Date.now();
      let refusal = null; // { message, at }: first time the error surfaces

      const run = retryTracks(
        [{ id: CLIP_ID, index: 1, title: "Night Drive" }],
        1,
        "My Playlist",
        {
          onProgress: (p) => {
            if (p.state === "failed" && !refusal) {
              refusal = { message: p.error, at: Date.now() };
            }
          },
        },
      ).then(
        (summary) => ({ summary }),
        (err) => {
          // An implementation may abort the whole run on a refusal rather
          // than record a per-track failure; accept either surface.
          if (!refusal) refusal = { message: err.message, at: Date.now() };
          return { err };
        },
      );

      // Let the old behaviour run all the way to its deadline so a failure
      // shows the wrong message rather than hanging the test.
      await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS + 10000);
      const outcome = await run;

      expect(
        refusal,
        "the refused download never surfaced an error",
      ).not.toBeNull();
      expect(refusal.message).toContain(String(status));
      expect(refusal.message).toMatch(/refus/i);
      expect(refusal.message).toContain("suno.com/account");
      expect(refusal.message).not.toMatch(/still converting/i);
      // Fast: surfaced before even one poll interval elapsed, after a single
      // wav_file request.
      expect(refusal.at - start).toBeLessThan(POLL_INTERVAL_MS);
      expect(wavFileCalls().length).toBe(1);
      expect(downloadMock).not.toHaveBeenCalled();
      if (outcome.summary) {
        expect(outcome.summary.downloaded).toBe(0);
        expect(outcome.summary.failed).toBe(1);
      }
    },
  );
});
