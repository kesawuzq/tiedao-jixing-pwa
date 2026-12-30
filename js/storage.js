/**
 * Local persistence layer for 《铁道纪行》 PWA.
 *
 * Uses IndexedDB (`tiedao_jixing_v1`) in browsers and supports an identical
 * in-memory backend for Node unit tests.
 * - Requests navigator.storage.persist() to reduce iOS Safari eviction risk
 * - Keeps 30-day soft-delete recovery copies
 * - Implements iOS-compatible backup export & UUID+modified merge import
 */

import {
  RECOVERY_KEEP_MS,
  compareJourneysNewest,
  decodeAndValidateArchiveV1,
  encodeArchiveV1,
  normalizeUuid,
  prepareJourney,
} from "./models.js";

const DB_NAME = "tiedao_jixing_v1";
const DB_VERSION = 1;
const STORES = ["journeys", "removed", "recovery", "raillog_cache", "prefs"];

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) {
          db.createObjectStore(s, { keyPath: "key" });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGetAll(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, storeName, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function idbDelete(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

class MemoryBackend {
  constructor() {
    this.maps = Object.fromEntries(STORES.map((s) => [s, new Map()]));
  }
  async getAll(store) {
    return Array.from(this.maps[store].entries()).map(([key, value]) => ({ key, value }));
  }
  async get(store, key) {
    return this.maps[store].get(key);
  }
  async put(store, key, value) {
    this.maps[store].set(key, structuredClone(value));
  }
  async delete(store, key) {
    this.maps[store].delete(key);
  }
}

class IdbBackend {
  constructor(db) {
    this.db = db;
  }
  getAll(store) {
    return idbGetAll(this.db, store);
  }
  get(store, key) {
    return idbGet(this.db, store, key);
  }
  put(store, key, value) {
    return idbPut(this.db, store, key, value);
  }
  delete(store, key) {
    return idbDelete(this.db, store, key);
  }
}

export class TicketStore {
  constructor(backend) {
    this.backend = backend;
    this.persisted = false;
  }

  static createMemory() {
    return new TicketStore(new MemoryBackend());
  }

  static async openBrowser() {
    const db = await openIdb();
    const store = new TicketStore(new IdbBackend(db));
    await store.requestPersistence();
    await store.pruneRecovery();
    return store;
  }

  async requestPersistence() {
    try {
      if (globalThis.navigator?.storage?.persist) {
        this.persisted = await globalThis.navigator.storage.persist();
      }
    } catch {
      this.persisted = false;
    }
    return this.persisted;
  }

  async estimateUsage() {
    try {
      if (globalThis.navigator?.storage?.estimate) {
        return await globalThis.navigator.storage.estimate();
      }
    } catch {
      // ignore
    }
    return null;
  }

  async list() {
    const rows = await this.backend.getAll("journeys");
    return rows.map((r) => prepareJourney(r.value)).sort(compareJourneysNewest);
  }

  async get(id) {
    const val = await this.backend.get("journeys", normalizeUuid(id));
    return val ? prepareJourney(val) : null;
  }

  async upsert(journey) {
    const j = prepareJourney(journey);
    await this.backend.put("journeys", j.id, j);
    // Clear any tombstone for this id if re-saved
    await this.backend.delete("removed", j.id);
    return j;
  }

  async delete(id) {
    const uid = normalizeUuid(id);
    const existing = await this.backend.get("journeys", uid);
    if (!existing) return false;
    const now = Date.now();
    await this.backend.delete("journeys", uid);
    await this.backend.put("removed", uid, now);
    await this.backend.put("recovery", uid, { date: now, ticket: existing });
    await this.pruneRecovery();
    return true;
  }

  async pruneRecovery() {
    const cutoff = Date.now() - RECOVERY_KEEP_MS;
    const rows = await this.backend.getAll("recovery");
    for (const r of rows) {
      if (!r.value || r.value.date < cutoff) {
        await this.backend.delete("recovery", r.key);
      }
    }
  }

  async listRecovery() {
    await this.pruneRecovery();
    const rows = await this.backend.getAll("recovery");
    return rows
      .map((r) => ({ date: r.value.date, ticket: prepareJourney(r.value.ticket) }))
      .sort((a, b) => b.date - a.date);
  }

  async restore(id) {
    const uid = normalizeUuid(id);
    const rec = await this.backend.get("recovery", uid);
    if (!rec?.ticket) return null;
    const restored = prepareJourney({ ...rec.ticket, modified: Date.now() });
    await this.backend.put("journeys", uid, restored);
    await this.backend.delete("removed", uid);
    await this.backend.delete("recovery", uid);
    return restored;
  }

  async exportArchiveJson() {
    const journeys = await this.list();
    return encodeArchiveV1(journeys, { poolShapes: true });
  }

  async previewImport(rawText) {
    const incoming = decodeAndValidateArchiveV1(rawText);
    const current = await this.list();
    const byId = new Map(current.map((j) => [j.id, j]));
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const item of incoming.journeys) {
      const old = byId.get(item.id);
      if (!old) {
        added += 1;
      } else if ((item.modified ?? 0) > (old.modified ?? 0)) {
        updated += 1;
      } else {
        skipped += 1;
      }
    }
    return {
      totalIncoming: incoming.journeys.length,
      added,
      updated,
      skipped,
      currentCount: current.length,
    };
  }

  async applyImport(rawText) {
    const incoming = decodeAndValidateArchiveV1(rawText);
    const current = await this.list();
    const byId = new Map(current.map((j) => [j.id, j]));
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const item of incoming.journeys) {
      const old = byId.get(item.id);
      if (!old) {
        await this.backend.put("journeys", item.id, item);
        await this.backend.delete("removed", item.id);
        added += 1;
      } else if ((item.modified ?? 0) > (old.modified ?? 0)) {
        await this.backend.put("journeys", item.id, item);
        await this.backend.delete("removed", item.id);
        updated += 1;
      } else {
        skipped += 1;
      }
    }
    const items = await this.list();
    return { added, updated, skipped, count: items.length };
  }

  async getRailLogCache(cacheKey) {
    return (await this.backend.get("raillog_cache", cacheKey)) ?? null;
  }

  async setRailLogCache(cacheKey, stops) {
    await this.backend.put("raillog_cache", cacheKey, stops);
  }

  async getPref(key, fallback = null) {
    const val = await this.backend.get("prefs", key);
    return val === undefined ? fallback : val;
  }

  async setPref(key, value) {
    await this.backend.put("prefs", key, value);
  }
}
