// Text-level helpers for pinning behaviour in files that can't be imported
// under vitest (sidepanel.js touches the DOM at load; sidepanel.html is markup).
// Deliberately small: a brace matcher that skips strings, template literals and
// comments, plus a tag scanner for HTML. Not a parser — just enough to be
// robust to formatting changes.
import { readFileSync } from "node:fs";

export function readExtFile(name) {
  return readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
}

// Returns the index just past the `}` that closes the `{` at openIdx.
// Skips '...', "...", `...${...}...`, // and /* */ comments.
export function matchBrace(src, openIdx) {
  if (src[openIdx] !== "{") throw new Error(`no "{" at ${openIdx}`);
  let depth = 0;
  let i = openIdx;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      const nl = src.indexOf("\n", i);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      i = skipQuoted(src, i, c);
      continue;
    }
    if (c === "`") {
      i = skipTemplate(src, i);
      continue;
    }
    if (c === "{") depth++;
    if (c === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  throw new Error(`unbalanced "{" at ${openIdx}`);
}

function skipQuoted(src, i, q) {
  i++;
  while (i < src.length && src[i] !== q) {
    if (src[i] === "\\") i++;
    i++;
  }
  return i + 1;
}

function skipTemplate(src, i) {
  i++;
  while (i < src.length && src[i] !== "`") {
    if (src[i] === "\\") {
      i += 2;
      continue;
    }
    if (src[i] === "$" && src[i + 1] === "{") {
      i = matchBrace(src, i + 1);
      continue;
    }
    i++;
  }
  return i + 1;
}

// Body text (between the braces) of `function <name>(...) {` or
// `async function <name>(...) {`. Returns null when the function is absent.
export function functionBody(src, name) {
  const re = new RegExp(`function\\s+${name}\\s*\\(`);
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf("{", m.index + m[0].length);
  const close = matchBrace(src, open);
  return src.slice(open + 1, close - 1);
}

// Every `catch (x) { ... }` / `catch { ... }` body in the source.
export function catchBodies(src) {
  const out = [];
  const re = /\bcatch\s*(?:\([^)]*\))?\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    const close = matchBrace(src, open);
    out.push(src.slice(open + 1, close - 1));
    re.lastIndex = open + 1;
  }
  return out;
}

export function stripLineAndBlockComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

// True when the block body is exactly one console.error(...) call (and
// optionally a trailing semicolon) — i.e. the failure is swallowed.
export function isConsoleErrorOnly(body) {
  const code = stripLineAndBlockComments(body).trim();
  if (!code.startsWith("console.error(")) return false;
  let depth = 0;
  let i = "console.error".length;
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === "'" || c === '"') {
      i = skipQuoted(code, i, c) - 1;
      continue;
    }
    if (c === "`") {
      i = skipTemplate(code, i) - 1;
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") {
      depth--;
      if (depth === 0) break;
    }
  }
  const rest = code.slice(i + 1).trim();
  return rest === "" || rest === ";";
}

// --- HTML ---------------------------------------------------------------------

export function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, "");
}

// All start tags as { tag, attrs: { name: value|true }, index }.
export function startTags(html) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(html))) {
    out.push({
      tag: m[1].toLowerCase(),
      attrs: parseAttrs(m[2]),
      index: m.index,
    });
  }
  return out;
}

function parseAttrs(s) {
  const attrs = {};
  const re = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(s))) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? true;
  }
  return attrs;
}

// Outer HTML of the element whose start tag is at startIdx, matching nested
// same-name tags.
export function elementAt(html, startIdx, tag) {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = startIdx;
  let depth = 0;
  let m;
  while ((m = re.exec(html))) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(startIdx, m.index + m[0].length);
  }
  throw new Error(`unclosed <${tag}> at ${startIdx}`);
}

// Remove every <tag>...</tag> element (depth-aware) from the html.
export function removeElements(html, tag) {
  let out = html;
  const open = new RegExp(`<${tag}\\b`, "i");
  let m;
  while ((m = open.exec(out))) {
    const whole = elementAt(out, m.index, tag);
    out = out.slice(0, m.index) + out.slice(m.index + whole.length);
  }
  return out;
}
