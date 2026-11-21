import { Deserializer } from "./neoscopeStore";

export type ResourceFetcher = (key: string) => void;
export type MasterSyncCallback = (persisted: Record<string, string>) => void;

export interface CachedFieldDef<T = any> {
  readonly __kind: "cached_field";
  readonly default: T | (() => T);
  readonly deserialize?: Deserializer<T>;
}

export interface CacheKey<S extends CachedFieldDef<any> = CachedFieldDef<any>> {
  readonly __isCacheKey: true;
  readonly key: string;
  readonly schema: S;
  readonly hasInlineValue?: boolean;
  readonly inlineValue?: S extends CachedFieldDef<infer T> ? T : any;
}

export interface NeoscopeTransport {
  fetchResource?: ResourceFetcher;
}

interface CacheEntry {
  status: "idle" | "loading" | "ready" | "error";
  progress: number;
  data?: any;
  rawBytes?: Uint8Array;
  base64?: string;
  buffer?: Uint8Array;
  receivedChunks: Set<number>;
  deserialize?: Deserializer<any>;
  refCount: number;
  evictTimer?: ReturnType<typeof setTimeout>;
  listeners: Set<() => void>;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

class GlobalResourceCache {
  private entries = new Map<string, CacheEntry>();
  private gracePeriodMs = 5_000;
  private preloadGracePeriodMs = 600_000; // Preloaded resources are kept for 10 minutes before eviction if not used
  private masterQueue: MasterSyncCallback[] = [];

  /** Register a widget as a persistence candidate; the first in queue acts as master. */
  registerMaster(callback: MasterSyncCallback): void {
    if (!this.masterQueue.includes(callback)) {
      this.masterQueue.push(callback);
    }
    if (this.masterQueue[0] === callback) {
      this.syncMaster();
    }
  }

  /** Unregister a widget on unmount and promote the next active widget if it was master. */
  unregisterMaster(callback: MasterSyncCallback): void {
    const wasMaster = this.masterQueue[0] === callback;
    this.masterQueue = this.masterQueue.filter((cb) => cb !== callback);
    callback({});
    if (wasMaster && this.masterQueue.length > 0) {
      this.syncMaster();
    }
  }

  private syncMaster(): void {
    const master = this.masterQueue[0];
    if (!master) return;

    const snapshot: Record<string, string> = {};
    for (const [key, entry] of this.entries.entries()) {
      // Persist only resources that are ready AND actively mounted (refCount >= 1)
      if (entry.status === "ready" && entry.refCount >= 1 && entry.rawBytes) {
        if (!entry.base64) {
          entry.base64 = uint8ToBase64(entry.rawBytes);
        }
        snapshot[key] = entry.base64;
      }
    }
    master(snapshot);
  }

  /** Hydrate cache from base64-encoded notebook state before initial render. */
  hydrate(persisted?: Record<string, string>): void {
    if (!persisted || typeof persisted !== "object") return;

    for (const [key, b64] of Object.entries(persisted)) {
      if (!key || typeof b64 !== "string") continue;
      const entry = this.getOrCreate(key);
      if (entry.status === "ready" || entry.status === "loading") continue;

      const bytes = base64ToUint8(b64);
      entry.rawBytes = bytes;
      entry.base64 = b64;
      entry.data = entry.deserialize ? entry.deserialize(bytes) : bytes;
      entry.status = "ready";
      entry.progress = 1;
    }
  }

  private getOrCreate(key: string): CacheEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        status: "idle",
        progress: 0,
        receivedChunks: new Set(),
        refCount: 0,
        listeners: new Set(),
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Increment reference count when a component mounts or subscribes to a resource key. */
  retain(key: string): void {
    if (!key) return;
    const entry = this.getOrCreate(key);
    if (entry.evictTimer) {
      clearTimeout(entry.evictTimer);
      entry.evictTimer = undefined;
    }
    const prevRef = entry.refCount;
    entry.refCount += 1;

    // If a preloaded ready resource just became active (0 -> 1), include it in persisted state
    if (prevRef === 0 && entry.status === "ready") {
      this.syncMaster();
    }
  }

  /** Decrement reference count and schedule eviction after a short grace period. */
  release(key: string): void {
    if (!key) return;
    const entry = this.entries.get(key);
    if (!entry) return;

    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount === 0) {
      // Immediately remove unreferenced resource from persisted notebook snapshot
      this.syncMaster();

      if (!entry.evictTimer) {
        entry.evictTimer = setTimeout(() => {
          if (entry.refCount === 0) {
            this.entries.delete(key);
          }
        }, this.gracePeriodMs);
      }
    }
  }

  /** Trigger an asynchronous fetch if the resource is not already cached or in-flight. */
  ensureFetched(cacheKey: CacheKey, fetcher?: ResourceFetcher): void {
    const { key, schema } = cacheKey;
    if (!key) return;

    const entry = this.getOrCreate(key);
    if (schema.deserialize && !entry.deserialize) {
      entry.deserialize = schema.deserialize;
      // Deserialize immediately if the buffer finished preloading/hydrating before useCache ran
      if (entry.status === "ready" && entry.data instanceof Uint8Array) {
        entry.data = entry.deserialize(entry.data);
      }
    }

    if (entry.status !== "idle") return;

    entry.status = "loading";
    entry.progress = 0;
    entry.receivedChunks.clear();
    this.notify(entry);

    if (fetcher) {
      fetcher(key);
    } else {
      console.warn(`[Neoscope] No resource fetcher attached in transport context for "${key}".`);
    }
  }

  /** Assemble incoming binary chunks (either on-demand via fetchRsc or pushed via preload). */
  onChunkReceived(
    meta: { key: string; index: number; totalChunks: number; totalBytes: number; offset: number },
    binaryChunk: DataView,
  ): void {
    const entry = this.getOrCreate(meta.key);
    if (entry.status === "ready") return;

    if (entry.status === "idle") {
      entry.status = "loading";
      entry.progress = 0;
      entry.receivedChunks.clear();
      if (entry.refCount === 0 && !entry.evictTimer) {
        entry.evictTimer = setTimeout(() => {
          if (entry.refCount === 0) {
            this.entries.delete(meta.key);
          }
        }, this.preloadGracePeriodMs);
      }
    }

    if (!entry.buffer) {
      entry.buffer = new Uint8Array(meta.totalBytes);
    }

    const chunkBytes = new Uint8Array(binaryChunk.buffer, binaryChunk.byteOffset, binaryChunk.byteLength);
    entry.buffer.set(chunkBytes, meta.offset);
    entry.receivedChunks.add(meta.index);
    entry.progress = meta.totalChunks === 0 ? 1 : entry.receivedChunks.size / meta.totalChunks;

    if (entry.receivedChunks.size >= meta.totalChunks) {
      entry.rawBytes = entry.buffer;
      entry.data = entry.deserialize ? entry.deserialize(entry.buffer) : entry.buffer;
      entry.status = "ready";
      entry.progress = 1;
      delete entry.buffer;
      entry.receivedChunks.clear();

      if (entry.refCount >= 1) {
        this.syncMaster();
      }
    }

    this.notify(entry);
  }

  /** Mark a resource transfer as failed. */
  onError(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.status = "error";
    delete entry.buffer;
    entry.receivedChunks.clear();
    this.notify(entry);
  }

  subscribe(key: string, listener: () => void): () => void {
    if (!key) return () => {};
    const entry = this.getOrCreate(key);
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }

  getSnapshot(key: string): { status: CacheEntry["status"]; progress: number; data: any } {
    const entry = this.entries.get(key);
    if (!entry) return { status: "idle", progress: 0, data: undefined };
    return { status: entry.status, progress: entry.progress, data: entry.data };
  }

  private notify(entry: CacheEntry): void {
    entry.listeners.forEach((cb) => cb());
  }
}

const GLOBAL_CACHE_KEY = Symbol.for("neoscope.global_resource_cache");
const globalObj = globalThis as Record<PropertyKey, unknown>;

export const resourceCache: GlobalResourceCache =
  (globalObj[GLOBAL_CACHE_KEY] as GlobalResourceCache | undefined) ??
  ((globalObj[GLOBAL_CACHE_KEY] = new GlobalResourceCache()) as GlobalResourceCache);
