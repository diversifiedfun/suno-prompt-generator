// A fake suno.com page for testing the classic content script suno-fill.js
// without jsdom.
//
// What is modelled, and why:
// - document.querySelector / querySelectorAll run a REAL (small) CSS matcher
//   over the elements you put on the page, in document order. A lookup table
//   keyed on exact selector strings would let a test pass where the browser
//   would not: the landing widget can match a generic fallback such as
//   `textarea[placeholder*="style" i]` as well as its own data-testid, and a
//   fix that only skips one entry of STYLE_SELECTORS would still fill it.
// - el.matches / el.closest / getAttribute / dataset use the same matcher, so
//   an implementation is free to identify the widget by element instead of by
//   which selector found it.
// - HTMLTextAreaElement / HTMLInputElement expose `value` as an accessor on the
//   PROTOTYPE, like the real DOM, because suno-fill.js writes through
//   Object.getOwnPropertyDescriptor(proto, "value").set (the React bypass).
//   Every write is recorded on the element so a test can assert "not written".
//
// What is NOT modelled: layout, focus, React's own value tracking, and any
// selector syntax outside the subset suno-fill.js uses today (tag, .class,
// [attr], [attr="v"], [attr*="v" i], descendant combinator). An unsupported
// selector THROWS rather than silently matching nothing, so a fake that can't
// answer honestly fails loudly instead.

import { readFileSync } from "node:fs";
import { vi } from "vitest";

// ---------------------------------------------------------------------------
// Selector matcher

function splitDescendants(selector) {
  const parts = [];
  let cur = "";
  let depth = 0;
  let quote = null;
  for (const ch of selector.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      depth++;
      cur += ch;
    } else if (ch === "]") {
      depth--;
      cur += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (cur) parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  if (parts.some((p) => /[>+~,:]/.test(p.replace(/\[[^\]]*\]/g, ""))))
    throw new Error(`fake-suno-page: unsupported selector "${selector}"`);
  return parts;
}

const ATTR_RE = /^\[([\w-]+)(?:(\*=|=)(["'])(.*?)\3(\s+i)?)?\]/;

function parseCompound(src, whole) {
  const out = { tag: null, classes: [], attrs: [] };
  let s = src;
  const tag = /^[a-zA-Z][\w-]*/.exec(s);
  if (tag) {
    out.tag = tag[0].toLowerCase();
    s = s.slice(tag[0].length);
  }
  while (s) {
    const cls = /^\.([\w-]+)/.exec(s);
    if (cls) {
      out.classes.push(cls[1]);
      s = s.slice(cls[0].length);
      continue;
    }
    const attr = ATTR_RE.exec(s);
    if (attr) {
      out.attrs.push({
        name: attr[1].toLowerCase(),
        op: attr[2] || null,
        value: attr[4],
        insensitive: Boolean(attr[5]),
      });
      s = s.slice(attr[0].length);
      continue;
    }
    throw new Error(`fake-suno-page: unsupported selector "${whole}"`);
  }
  return out;
}

function matchesCompound(el, c) {
  if (c.tag && el.tagName.toLowerCase() !== c.tag) return false;
  const classes = (el.getAttribute("class") || "").split(/\s+/);
  if (!c.classes.every((k) => classes.includes(k))) return false;
  return c.attrs.every(({ name, op, value, insensitive }) => {
    const actual = el.getAttribute(name);
    if (actual === null) return false;
    if (!op) return true;
    const a = insensitive ? actual.toLowerCase() : actual;
    const v = insensitive ? value.toLowerCase() : value;
    return op === "=" ? a === v : a.includes(v);
  });
}

function matchesSelector(el, selector) {
  const compounds = splitDescendants(selector).map((p) =>
    parseCompound(p, selector),
  );
  if (!matchesCompound(el, compounds[compounds.length - 1])) return false;
  let i = compounds.length - 2;
  let anc = el.parentElement;
  while (i >= 0 && anc) {
    if (matchesCompound(anc, compounds[i])) i--;
    anc = anc.parentElement;
  }
  return i < 0;
}

// ---------------------------------------------------------------------------
// Elements

export class FakeHTMLElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this._attrs = Object.fromEntries(
      Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]),
    );
    this.parentElement = null;
    this.events = [];
    this.innerText = "";
  }
  getAttribute(name) {
    const k = name.toLowerCase();
    return k in this._attrs ? this._attrs[k] : null;
  }
  hasAttribute(name) {
    return name.toLowerCase() in this._attrs;
  }
  get id() {
    return this.getAttribute("id") || "";
  }
  get className() {
    return this.getAttribute("class") || "";
  }
  get isContentEditable() {
    return this.getAttribute("contenteditable") === "true";
  }
  get dataset() {
    const out = {};
    for (const [k, v] of Object.entries(this._attrs)) {
      if (k.startsWith("data-"))
        out[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    }
    return out;
  }
  matches(selector) {
    return matchesSelector(this, selector);
  }
  closest(selector) {
    for (let el = this; el; el = el.parentElement)
      if (el.matches(selector)) return el;
    return null;
  }
  dispatchEvent(event) {
    this.events.push(event.type);
    return true;
  }
  scrollIntoView() {}
  focus() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 300, height: 120 };
  }
}

// `value` lives on the prototype as an accessor, exactly like the real DOM, so
// Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set
// works and records the write.
function withValueAccessor(Base, tagName) {
  return class extends Base {
    constructor(attrs = {}, initial = "") {
      super(tagName, attrs);
      this._value = initial;
      this.writes = [];
    }
    get value() {
      return this._value;
    }
    set value(v) {
      this._value = String(v);
      this.writes.push(this._value);
    }
  };
}

export const FakeHTMLTextAreaElement = withValueAccessor(
  FakeHTMLElement,
  "TEXTAREA",
);
export const FakeHTMLInputElement = withValueAccessor(FakeHTMLElement, "INPUT");

export const textarea = (attrs, initial) =>
  new FakeHTMLTextAreaElement(attrs, initial);
export const input = (attrs, initial) =>
  new FakeHTMLInputElement(attrs, initial);
export const div = (attrs) => new FakeHTMLElement("DIV", attrs);

/** Make `child` a descendant of `parent`. Returns the child. */
export function inside(parent, child) {
  child.parentElement = parent;
  return child;
}

// ---------------------------------------------------------------------------
// Page + script loader

export function makePage(url, elements) {
  const all = [...elements];
  const document = {
    querySelector: (sel) => all.find((el) => el.matches(sel)) || null,
    querySelectorAll: (sel) => all.filter((el) => el.matches(sel)),
  };
  const u = new URL(url);
  const location = {
    href: u.href,
    origin: u.origin,
    host: u.host,
    hostname: u.hostname,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
  };
  return { document, location, elements: all };
}

const EXT_DIR = new URL("../", import.meta.url);

/** The js files Chrome loads, in order, for the entry that carries suno-fill.js. */
export function contentScriptFiles() {
  const manifest = JSON.parse(
    readFileSync(new URL("manifest.json", EXT_DIR), "utf8"),
  );
  const entry = (manifest.content_scripts || []).find((cs) =>
    (cs.js || []).includes("suno-fill.js"),
  );
  if (!entry)
    throw new Error("manifest has no content script loading suno-fill.js");
  return entry.js;
}

export function readExtensionFile(name) {
  return readFileSync(new URL(name, EXT_DIR), "utf8");
}

/**
 * Evaluate the content-script entry against `page` with a stubbed chrome, and
 * return the single onMessage listener it registered. Classic scripts in one
 * content-script entry share a global lexical scope, so the files are
 * concatenated into one body rather than evaluated separately.
 */
export function loadSunoFill(page) {
  const listeners = [];
  const chrome = {
    runtime: {
      lastError: null,
      onMessage: {
        addListener: (fn) => listeners.push(fn),
        removeListener: (fn) => {
          const i = listeners.indexOf(fn);
          if (i >= 0) listeners.splice(i, 1);
        },
        hasListener: (fn) => listeners.includes(fn),
      },
    },
  };
  const window = { location: page.location, document: page.document };
  const body = contentScriptFiles()
    .map((f) => `// ---- ${f}\n${readExtensionFile(f)}`)
    .join("\n;\n");
  // eslint-disable-next-line no-new-func
  const run = new Function(
    "chrome",
    "window",
    "document",
    "location",
    "HTMLElement",
    "HTMLTextAreaElement",
    "HTMLInputElement",
    "Event",
    body,
  );
  run(
    chrome,
    window,
    page.document,
    page.location,
    FakeHTMLElement,
    FakeHTMLTextAreaElement,
    FakeHTMLInputElement,
    Event,
  );
  if (listeners.length !== 1)
    throw new Error(
      `expected suno-fill.js to register 1 onMessage listener, got ${listeners.length}`,
    );
  return listeners[0];
}

/**
 * Send one message to the listener with a sendResponse spy. Waits a macrotask
 * so an implementation that answers asynchronously is still observed, then
 * returns the spy and the (single) response it received.
 */
export async function send(listener, msg) {
  const sendResponse = vi.fn();
  listener(msg, { id: "test-extension" }, sendResponse);
  await new Promise((r) => setTimeout(r, 0));
  return { sendResponse, resp: sendResponse.mock.calls[0]?.[0] };
}
