/* ============================================================
   lib/store.mjs - tiny durable key/value adapter for the functions
   under netlify/functions/ (the directory is named for the host this
   code came from; the functions themselves are hosted by functions/_router.js
   and served from the same paths).

   The durable store is always handed in: functions/_router.js installs
   lib/kv-store.mjs's module, which puts a KV namespace into this shape.
   Nothing is auto-detected from the host any more - the runtime that
   used to provide its own store is gone, and a dynamic import of a
   package that is not installed is a fallback that can only ever fail.
   Where no module is installed - the unit tests, a bare local run - it
   falls back to an in-memory map so the functions never hard-fail for
   want of a store.

   The adapter is intentionally narrow - getJSON / setJSON / an
   atomic consume-once / delete / prefix list - so its callers
   (single-use setup tokens, the cloud document store) stay
   readable and testable.

   Stores are named, and each name gets its own backend and its own
   in-memory map: security tokens and someone's expense document have
   nothing to do with each other and should not share a keyspace.

   openStore() also says whether the store it returned is durable. A
   caller whose data has a second home needs that answer: the cloud
   document store commits to Blobs when it is durable, and to the
   GitHub mirror when it is not, because an in-memory map is not
   somewhere to keep the only copy of someone's expenses.
   ============================================================ */

const DEFAULT_STORE = 'cents-security';
// See claimIfNew: the window a concurrent claim has to land before the read-back.
// A KV write is visible immediately where it was made, so this only leaves room
// for the other request's write, it does not wait for cross-location copies.
const CLAIM_SETTLE_MS = 80;
const newClaimId = () => (globalThis.crypto?.randomUUID
  ? globalThis.crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

let durableModule = null;
const durableStores = new Map();

/**
 * Install a store module (anything with getStore(name) → store).
 *
 * The Worker calls this with lib/kv-store.mjs's KV-backed module, because a KV
 * namespace is what this deployment's durable store is; the cloud tests call it
 * with a fake to exercise the durable path, which no other test reaches. Pass
 * null to reset, and note the reset drops cached stores but keeps in-memory
 * data.
 */
export function useBlobsModule(mod) {
  durableModule = mod && typeof mod.getStore === 'function' ? mod : null;
  durableStores.clear();
}

function durableStore(name) {
  if (durableStores.has(name)) return durableStores.get(name);
  let store = null;
  if (durableModule) {
    try {
      const s = durableModule.getStore(name);
      if (s && typeof s.get === 'function') store = s;
    } catch {
      store = null; // the module is misconfigured - fall back to in-memory
    }
  }
  durableStores.set(name, store);
  return store;
}

// Module-level singleton maps - one per store name - so in-process state
// persists across requests, mirroring how the Blobs path is naturally
// persistent for local runs and tests that call openStore() repeatedly.
const memMaps = new Map();
function memoryStore(name) {
  if (!memMaps.has(name)) memMaps.set(name, new Map());
  const memMap = memMaps.get(name);
  return {
    async get(key) {
      const v = memMap.get(key);
      return v === undefined ? null : v;
    },
    async set(key, value) {
      memMap.set(key, String(value));
      return { modified: true };
    },
    async setJSON(key, value) {
      memMap.set(key, JSON.parse(JSON.stringify(value)));
      return { modified: true };
    },
    async getJSON(key) {
      const v = memMap.get(key);
      return v === undefined ? null : JSON.parse(JSON.stringify(v));
    },
    // Atomic claim: succeeds only if the key does not exist yet.
    async claimIfNew(key, value) {
      if (memMap.has(key)) return { modified: false };
      memMap.set(key, JSON.parse(JSON.stringify(value)));
      return { modified: true };
    },
    async del(key) {
      memMap.delete(key);
      return { deleted: true };
    },
    async list(prefix = '') {
      return [...memMap.keys()].filter(k => k.startsWith(prefix)).map(key => ({ key }));
    },
  };
}

/** A durable store, in the shape the callers expect. */
function wrapDurable(blobs) {
  return {
    get: (key) => blobs.get(key),
    set: (key, value) => blobs.set(key, value),
    setJSON: async (key, value) => { await blobs.set(key, JSON.stringify(value)); return { modified: true }; },
    getJSON: async (key) => {
      const raw = await blobs.get(key);
      if (raw == null) return null;
      // A stored value that is not JSON is damage, not an absent key. Answering
      // null here is how a corrupt cloud record would read as "no document" and
      // be overwritten by the next save.
      try { return JSON.parse(raw); } catch { throw new Error('stored value is not JSON'); }
    },
    claimIfNew: async (key, value) => {
      // KV has no server-side compare-and-swap. This is the smallest protocol
      // that behaves like one: the common case (already spent) is one read; a
      // free key is WON by writing a random claim id, letting any concurrent
      // writer land, and reading back to see whose id is stored. Exactly one
      // caller can read its own id back in the same location, and a caller that
      // reads a different id fails closed instead of redeeming a link twice.
      // KV is eventually consistent across locations, so a claim in another
      // region can arrive later; that is the platform's documented limit, not
      // something this protocol can remove, and it is why the id is checked at
      // all instead of trusting the write's own success.
      const existing = await blobs.get(key);
      if (existing != null) return { modified: false };
      const claim = newClaimId();
      await blobs.set(key, JSON.stringify({ ...value, _claim: claim }));
      await new Promise(resolve => setTimeout(resolve, CLAIM_SETTLE_MS));
      let stored = null;
      try { stored = JSON.parse(await blobs.get(key)); } catch { /* absent or not ours */ }
      return { modified: !!(stored && stored._claim === claim) };
    },
    del: (key) => blobs.delete(key),
    list: (prefix = '') => blobs.list({ prefix }).then(r => r.blobs || []),
  };
}

/** The named store, plus whether it survives a cold start. */
export async function openStore(name = DEFAULT_STORE) {
  const blobs = durableStore(name);
  return blobs
    ? { durable: true, store: wrapDurable(blobs) }
    : { durable: false, store: memoryStore(name) };
}

/** The store itself, for callers that do not care whether it is durable. */
export async function getStore(name = DEFAULT_STORE) {
  return (await openStore(name)).store;
}
