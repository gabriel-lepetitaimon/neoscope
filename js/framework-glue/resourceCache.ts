export type ResourceFetcher = (key: string) => void;
export type ResourceDeserializer<T = any> = (raw: Uint8Array) => T;

export interface CachedFieldDef<T = any> {
  readonly __kind: "cached_field";
  readonly default: T | (() => T);
  readonly deserialize?: ResourceDeserializer<T>;
}

export interface CacheKey<S extends CachedFieldDef<any> = CachedFieldDef<any>> {
  readonly __isCacheKey: true;
  readonly key: string;
  readonly schema: S;
}

export interface NeoscopeTransport {
  fetchResource?: ResourceFetcher;
}

interface CacheEntry {
  status: "idle" | "loading" | "ready" | "error";
  progress: number;
  data?: any;
  buffer?: Uint8Array;
  receivedChunks: Set<number>;
  deserialize?: ResourceDeserializer<any>;
  refCount: number;
  evictTimer?: ReturnType<typeof setTimeout>;
  listeners: Set<() => void>;
}

class GlobalResourceCache {
  private entries = new Map<string, CacheEntry>();
  private gracePeriodMs = 5_000;
  private preloadGracePeriodMs = 600_000; // 10 minutes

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
    entry.refCount += 1;
  }

  /** Decrement reference count and schedule eviction after a short grace period. */
  release(key: string): void {
    if (!key) return;
    const entry = this.entries.get(key);
    if (!entry) return;

    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount === 0 && !entry.evictTimer) {
      entry.evictTimer = setTimeout(() => {
        if (entry.refCount === 0) {
          this.entries.delete(key);
        }
      }, this.gracePeriodMs);
    }
  }

  ensureFetched(cacheKey: CacheKey, fetcher?: ResourceFetcher): void {
    const { key, schema } = cacheKey;
    if (!key) return;

    const entry = this.getOrCreate(key);
    if (schema.deserialize && !entry.deserialize) {
      entry.deserialize = schema.deserialize;
      if (entry.status === "ready" && entry.data instanceof Uint8Array) {
        entry.data = entry.deserialize(entry.data);
      }
    }

    // Strict deduplication: if already loading or ready, do not send another fetchRsc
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

    // Ignore duplicate chunks if the resource is already complete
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
    entry.progress =
      meta.totalChunks === 0 ? 1 : Math.round((entry.receivedChunks.size / meta.totalChunks) * 100) / 100;

    if (entry.receivedChunks.size >= meta.totalChunks) {
      entry.data = entry.deserialize ? entry.deserialize(entry.buffer) : entry.buffer;
      entry.status = "ready";
      entry.progress = 1;
      delete entry.buffer;
      entry.receivedChunks.clear();
    }

    this.notify(entry);
  }

  /** Mark a resource transfer as failed. */
  onError(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.status = "error";
    delete entry.buffer;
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
  (globalObj[GLOBAL_CACHE_KEY] = new GlobalResourceCache());
