// gen-history.js — chrome.storage.local persistence for the Generate tab's
// history log. Mirrors storage.js's per-key `vibe_<id>` pattern: each
// generation is stored under its own `genhist_<id>` key so reads/writes are
// isolated (no one-array-append race). Caps at MAX_RECORDS newest entries so
// storage can't grow unbounded.

// --- Promise wrapper --------------------------------------------------------
// chrome.storage.local uses callbacks; wrapping once keeps callers clean.

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve();
      }
    });
  });
}

function storageRemove(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.remove(keys, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve();
      }
    });
  });
}

function storageGetAll() {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(null, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result);
      }
    });
  });
}

// --- Generation history CRUD -------------------------------------------------

const MAX_RECORDS = 500;

// Strictly-increasing timestamp so two generations logged in the same
// millisecond still sort deterministically newest-first (mirrors storage.js's
// vibeNow()).
let lastGenStamp = 0;
function genHistNow() {
  const t = Date.now();
  lastGenStamp = t > lastGenStamp ? t : lastGenStamp + 1;
  return lastGenStamp;
}

export async function addGeneration({
  mode,
  input,
  subject,
  instrumental,
  result,
} = {}) {
  const id = crypto.randomUUID();
  const record = {
    id,
    createdAt: genHistNow(),
    mode: mode === "artist" ? "artist" : "vibe",
    input: String(input || "").trim(),
    subject: String(subject || "").trim(),
    instrumental: Boolean(instrumental),
    starred: false,
    result: result && typeof result === "object" ? result : {},
  };
  await storageSet({ [`genhist_${id}`]: record });
  await enforceCap();
  return record;
}

// Star/unstar a record. Starred records are exempt from the cap — they're
// never auto-evicted. Immutable: writes a new record, never mutates in place.
export async function toggleStar(id) {
  const key = `genhist_${id}`;
  const stored = await storageGet([key]);
  if (!stored[key]) throw new Error(`Generation ${id} not found`);
  const updated = { ...stored[key], starred: !stored[key].starred };
  await storageSet({ [key]: updated });
  return updated;
}

// Cap applies to UNSTARRED records only: keep every starred entry plus the
// MAX_RECORDS newest unstarred, drop older unstarred beyond that.
// TODO(race): enforceCap and toggleStar both do non-atomic read-then-write on
// chrome.storage.local with no lock. If a boundary record is starred in the same
// tick a cap-triggering addGeneration runs, the star could be lost or the record
// resurrected. Narrow single-panel window; accepted for now (would need a mutex).
async function enforceCap() {
  const all = await getAllGenerations(); // newest first
  const overflowKeys = all
    .filter((r) => !r.starred)
    .slice(MAX_RECORDS)
    .map((r) => `genhist_${r.id}`);
  if (overflowKeys.length) await storageRemove(overflowKeys);
}

export async function getAllGenerations() {
  const all = await storageGetAll();
  return Object.entries(all)
    .filter(([key]) => key.startsWith("genhist_"))
    .map(([, val]) => val)
    .sort((a, b) => b.createdAt - a.createdAt);
}

// Pure: the uiState that results from loading a history entry back into the
// Vibe tab, so a reopen restores it (not just the DOM). Never mutates its args.
export function uiStateForLoadedGeneration(uiState, entry) {
  return {
    ...uiState,
    gen: {
      ...(uiState && uiState.gen),
      input: entry.input || "",
      subject: entry.subject || "",
      instrumental: Boolean(entry.instrumental),
      mode: entry.mode,
      result: entry.result,
    },
  };
}

export async function deleteGeneration(id) {
  await storageRemove([`genhist_${id}`]);
}

// Clear the history but KEEP starred records — "starred = kept forever" must
// hold even here, so Clear all only drops unstarred entries.
export async function clearGenerations() {
  const all = await getAllGenerations();
  const keys = all.filter((r) => !r.starred).map((r) => `genhist_${r.id}`);
  if (keys.length) await storageRemove(keys);
}
