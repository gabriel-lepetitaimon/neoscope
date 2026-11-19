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
  receivedBytes: number;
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
        receivedBytes: 0,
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

  /** Trigger an asynchronous fetch if the resource is not already cached or in-flight. */
  ensureFetched(cacheKey: CacheKey, fetcher?: ResourceFetcher): void {
    const { key, schema } = cacheKey;
    if (!key) return;

    const entry = this.getOrCreate(key);
    if (schema.deserialize && !entry.deserialize) {
      entry.deserialize = schema.deserialize;
      // Deserialize immediately if the buffer finished preloading before useCache was called
      if (entry.status === "ready" && entry.data instanceof Uint8Array) {
        entry.data = entry.deserialize(entry.data);
      }
    }

    if (entry.status === "loading" || entry.status === "ready") return;

    entry.status = "loading";
    entry.progress = 0;
    entry.receivedBytes = 0;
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

    // Handle chunks pushed via preload before any component called ensureFetched
    if (entry.status === "idle") {
      entry.status = "loading";
      entry.progress = 0;
      entry.receivedBytes = 0;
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
    entry.receivedBytes += chunkBytes.byteLength;
    entry.progress = meta.totalBytes === 0 ? 100 : Math.round((entry.receivedBytes / meta.totalBytes) * 100);

    if (entry.receivedBytes >= meta.totalBytes) {
      entry.data = entry.deserialize ? entry.deserialize(entry.buffer) : entry.buffer;
      entry.status = "ready";
      entry.progress = 100;
      delete entry.buffer;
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

export const resourceCache = new GlobalResourceCache();
