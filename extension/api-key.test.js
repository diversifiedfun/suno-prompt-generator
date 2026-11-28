// #15 — API key format check (advisory) and a "Test key" request that never
// leaks the key. checkApiKey lives in storage.js; testApiKey in generator.js.
import { describe, it, expect, beforeEach } from "vitest";
import { installChromeMock } from "./test/chrome-mock.js";
import * as storage from "./storage.js";
import * as generator from "./generator.js";
import { readExtFile } from "./test/source-scan.js";

beforeEach(() => installChromeMock());

describe("checkApiKey (#15)", () => {
  const check = (k) => storage.checkApiKey(k);

  it("reports empty for an empty or whitespace-only key", () => {
    expect(check("")).toEqual({ level: "empty" });
    expect(check("   \n\t ")).toEqual({ level: "empty" });
  });

  it("accepts an sk-ant- key, trimming first", () => {
    expect(check("sk-ant-api03-abc123")).toEqual({ level: "ok" });
    expect(check("  sk-ant-api03-abc123 \n")).toEqual({ level: "ok" });
  });

  it("warns on any other format, naming the expected sk-ant- prefix", () => {
    for (const key of ["sk-proj-abc123", "abc123", "  ant-sk-xyz  "]) {
      const res = check(key);
      expect(res.level).toBe("warn");
      expect(typeof res.message).toBe("string");
      expect(res.message).toContain("sk-ant-");
    }
  });

  it("is advisory: a warn-level key still saves through setSettings", async () => {
    const odd = "future-format-key-123";
    expect(check(odd).level).toBe("warn");
    await storage.setSettings({ apiKey: odd });
    expect((await storage.getSettings()).apiKey).toBe(odd);
  });
});

// --- testApiKey -------------------------------------------------------------

const KEY = "sk-ant-api03-SECRETVALUE-xyz";

function fakeFetch(respond) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return respond(url, init);
  };
  return { impl, calls };
}

function response(status, bodyText = "") {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => bodyText,
    json: async () => JSON.parse(bodyText || "{}"),
  };
}

const leaks = (value) => JSON.stringify(value ?? null).includes(KEY);

describe("testApiKey (#15 Test key button)", () => {
  const testKey = (...a) => generator.testApiKey(...a);

  it("makes one GET to /v1/models with the key and browser-access headers", async () => {
    const { impl, calls } = fakeFetch(() => response(200, '{"data":[]}'));
    const res = await testKey(KEY, impl);
    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/models");
    expect(String(init.method ?? "GET").toUpperCase()).toBe("GET");
    expect(init.body).toBeUndefined();
    const h = new Headers(init.headers);
    expect(h.get("x-api-key")).toBe(KEY);
    expect(h.get("anthropic-version")).toBe("2023-06-01");
    expect(h.get("anthropic-dangerous-direct-browser-access")).toBe("true");
  });

  it("reports invalid on 401", async () => {
    const { impl } = fakeFetch(() =>
      response(401, `{"error":{"message":"invalid x-api-key ${KEY}"}}`),
    );
    const res = await testKey(KEY, impl);
    expect(res).toEqual({ ok: false, reason: "invalid" });
  });

  it("reports http + status on other non-2xx responses", async () => {
    for (const status of [403, 429, 500, 529]) {
      const { impl } = fakeFetch(() => response(status, `echo ${KEY}`));
      const res = await testKey(KEY, impl);
      expect(res).toEqual({ ok: false, reason: "http", status });
      expect(leaks(res)).toBe(false);
    }
  });

  it("reports network (and resolves, not rejects) when fetch throws", async () => {
    const impl = async () => {
      throw new TypeError(`Failed to fetch with ${KEY}`);
    };
    const res = await testKey(KEY, impl);
    expect(res).toEqual({ ok: false, reason: "network" });
    expect(leaks(res)).toBe(false);
  });

  it("never includes the key in any returned value", async () => {
    const outcomes = [];
    for (const status of [200, 401, 500]) {
      const { impl } = fakeFetch(() => response(status, `{"echo":"${KEY}"}`));
      outcomes.push(await testKey(KEY, impl));
    }
    for (const res of outcomes) expect(leaks(res)).toBe(false);
  });
});

describe("Settings wiring in sidepanel.js (#15)", () => {
  it("uses checkApiKey and testApiKey from the panel", () => {
    const src = readExtFile("sidepanel.js");
    expect(src).toMatch(/\bcheckApiKey\s*\(/);
    expect(src).toMatch(/\btestApiKey\s*\(/);
  });
});
