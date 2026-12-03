import * as React from "react";
import { Deserializer, NeoscopeStoreContext } from "./neoscopeStore";

export function useCache<S extends CachedFieldDef<any>>(
  cacheKey: CacheKey<S>,
): [T: S extends CachedFieldDef<infer T> ? T : never, progress: number] {
  const ctx = React.useContext(NeoscopeStoreContext);
  const key = cacheKey.hasInlineValue ? "" : cacheKey.key;
  const tracker = React.useContext(ResourceLoadingContext);

  // 1. Retain reference while mounted and trigger fetch if missing
  React.useEffect(() => {
    if (!key) return;
    resourceCache.retain(key);
    resourceCache.fetch(cacheKey, ctx?.transport.fetchResource, tracker);
    return () => resourceCache.release(key);
  }, [key, cacheKey, ctx?.transport.fetchResource, tracker]);

  // 2. Subscribe to chunk progress and completion updates
  React.useSyncExternalStore(
    React.useCallback((onStoreChange) => resourceCache.subscribe(key, onStoreChange), [key]),
    () => {
      const s = resourceCache.getSnapshot(key, cacheKey.schema.deserialize);
      return s.status === "ready" ? s.data : s.progress;
    },
  );

  if (cacheKey.hasInlineValue) return [cacheKey.inlineValue as any, 1];

  const entry = resourceCache.getSnapshot(key, cacheKey.schema.deserialize);
  if (entry.status === "ready") return [entry.data, 1];

  const defaultVal =
    typeof cacheKey.schema.default === "function" ? (cacheKey.schema.default as () => any)() : cacheKey.schema.default;

  return [defaultVal, entry.progress];
}

/* ==============================================================
    ResourceLoadingContext
   ============================================================== */
export const ResourceLoadingContext = React.createContext<ResourceLoadingTracker | null>(null);

export function ResourceLoadingProvider({
  children,
  isolated = false,
}: {
  children: React.ReactNode;
  isolated?: boolean;
}) {
  const parentTracker = React.useContext(ResourceLoadingContext);
  const trackerRef = React.useRef<ResourceLoadingTracker | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = new ResourceLoadingTracker(resourceCache, isolated ? null : parentTracker);
  }

  React.useEffect(() => () => trackerRef.current?.dispose(), []);

  return <ResourceLoadingContext.Provider value={trackerRef.current}>{children}</ResourceLoadingContext.Provider>;
}

export function useResourceLoading(): ResourceLoadingState {
  const tracker = React.useContext(ResourceLoadingContext);
  if (!tracker) {
    return { isLoading: false, loading: null };
  }
  return React.useSyncExternalStore(tracker.subscribe, tracker.getSnapshot);
}

/* ==============================================================
    ResourceCache
   ============================================================== */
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
  loadedBytes?: number;
  totalBytes?: number;
  data?: any;
  rawBytes?: Uint8Array;
  base64?: string;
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
  private preloadGracePeriodMs = 600_000; // 10 min before evicting unused preloaded resources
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
        refCount: 0,
        listeners: new Set(),
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private scheduleEviction(key: string, entry: CacheEntry, delayMs: number): void {
    if (entry.evictTimer) {
      clearTimeout(entry.evictTimer);
    }
    entry.evictTimer = setTimeout(() => {
      if (entry.refCount === 0) {
        this.entries.delete(key);
      }
    }, delayMs);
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
      this.syncMaster();
      this.scheduleEviction(key, entry, this.gracePeriodMs);
    }
  }

  /** 1. Fetch a resource required by `useCache` and bind its schema deserializer. */
  fetch(cacheKey: CacheKey, fetcher?: ResourceFetcher, tracker?: ResourceLoadingTracker | null): void {
    const { key, schema } = cacheKey;
    if (!key) return;

    tracker?.track(key);

    const entry = this.getOrCreate(key);
    if (schema.deserialize && !entry.deserialize) {
      entry.deserialize = schema.deserialize;
      // Deserialize immediately if raw bytes already arrived via `preload()` or `hydrate()`
      if (entry.status === "ready" && entry.rawBytes && entry.data === entry.rawBytes) {
        entry.data = entry.deserialize(entry.rawBytes);
      }
    }

    if (entry.status !== "idle") return;

    entry.status = "loading";
    entry.progress = 0;
    this.notify(entry);

    if (fetcher) fetcher(key);
    else console.warn(`[Neoscope] No resource fetcher attached in transport context for "${key}".`);
  }

  /** 2. Proactively declare and start downloading a resource before any `useCache` mounts. */
  preload(key: string, fetcher?: ResourceFetcher): void {
    if (!key || !fetcher) return;

    const entry = this.getOrCreate(key);
    if (entry.status !== "idle") return;

    entry.status = "loading";
    entry.progress = 0;

    fetcher(key);
  }

  /** 3. Update transfer progress (0..1) while a transfer is in flight. */
  setTransferProgress(key: string, progress: number, loadedBytes?: number, totalBytes?: number): void {
    if (!key) return;
    const entry = this.getOrCreate(key);
    if (entry.status === "ready" || entry.status === "error") return;
    if (entry.status === "idle") entry.status = "loading";

    entry.progress = Math.max(0, Math.min(1, progress));
    if (loadedBytes !== undefined) entry.loadedBytes = loadedBytes;
    if (totalBytes !== undefined && totalBytes > 0) entry.totalBytes = totalBytes;
    this.notify(entry);
  }

  /** 4. Finalize transfer with the complete assembled buffer and deserialize if schema is known. */
  finalizeTransfer(key: string, rawBytes: Uint8Array): void {
    if (!key) return;
    const entry = this.getOrCreate(key);
    if (entry.status === "ready") return;

    if (entry.refCount === 0) this.scheduleEviction(key, entry, this.preloadGracePeriodMs);

    entry.rawBytes = rawBytes;
    entry.data = entry.deserialize ? entry.deserialize(rawBytes) : rawBytes;
    entry.status = "ready";
    entry.loadedBytes = rawBytes.byteLength;
    entry.totalBytes = rawBytes.byteLength;
    entry.progress = 1;

    if (entry.refCount >= 1) this.syncMaster();
    this.notify(entry);
  }

  /** Mark a resource transfer as failed. */
  onError(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;

    if (entry.refCount === 0) this.scheduleEviction(key, entry, this.gracePeriodMs);
    entry.status = "error";
    this.notify(entry);
  }

  subscribe(key: string, listener: () => void): () => void {
    if (!key) return () => {};
    const entry = this.getOrCreate(key);
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }

  getSnapshot<T = any>(
    key: string,
    deserialize?: Deserializer<T>,
  ): {
    status: CacheEntry["status"];
    progress: number;
    loadedBytes?: number;
    totalBytes?: number;
    data: T | undefined;
  } {
    const entry = this.entries.get(key);
    if (!entry) return { status: "idle", progress: 0, loadedBytes: 0, totalBytes: 0, data: undefined };

    if (deserialize && !entry.deserialize) {
      entry.deserialize = deserialize;
    }
    if (entry.status === "ready" && entry.deserialize && entry.rawBytes && entry.data === entry.rawBytes) {
      entry.data = entry.deserialize(entry.rawBytes);
    }

    return {
      status: entry.status,
      progress: entry.progress,
      loadedBytes: entry.loadedBytes,
      totalBytes: entry.totalBytes,
      data: entry.data,
    };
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

export interface ResourceLoadingState {
  isLoading: boolean;
  /** Progression globale entre 0 et 1, ou `null` lorsqu'aucun téléchargement n'est actif. */
  loading: number | null;
}

export class ResourceLoadingTracker {
  private tracked = new Map<string, () => void>();
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private resetTimer: ReturnType<typeof setTimeout> | null = null;
  private isVisible = false;
  private listeners = new Set<() => void>();
  private snapshot: ResourceLoadingState = { isLoading: false, loading: null };

  constructor(
    private readonly cache: GlobalResourceCache,
    private readonly parent?: ResourceLoadingTracker | null,
    private readonly showDelayMs: number = 250,
    private readonly completeHoldMs: number = 500,
  ) {}

  /** Enregistre une ressource dans ce tracker (et remonte au tracker parent si imbriqué). */
  track(key: string): void {
    if (!key) return;
    this.parent?.track(key);

    const snap = this.cache.getSnapshot(key);
    if (snap.status === "ready" && this.tracked.size === 0) {
      return;
    }

    if (!this.tracked.has(key)) {
      if (this.resetTimer) {
        clearTimeout(this.resetTimer);
        this.resetTimer = null;
      }
      const unsub = this.cache.subscribe(key, () => this.recompute());
      this.tracked.set(key, unsub);
      this.recompute();
    }
  }

  private clearAll(): void {
    if (this.showTimer) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    if (this.resetTimer) {
      clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
    for (const unsub of this.tracked.values()) {
      unsub();
    }
    this.tracked.clear();
    this.isVisible = false;
    this.updateSnapshot({ isLoading: false, loading: null });
  }

  private recompute(): void {
    if (this.tracked.size === 0) {
      this.isVisible = false;
      this.updateSnapshot({ isLoading: false, loading: null });
      return;
    }

    let activeCount = 0;
    let sumLoaded = 0;
    let sumTotal = 0;
    let fallbackProgressSum = 0;

    for (const key of this.tracked.keys()) {
      const s = this.cache.getSnapshot(key);
      if (s.status === "loading" || s.status === "idle") {
        activeCount += 1;
      }
      if (s.totalBytes !== undefined && s.totalBytes > 0) {
        sumLoaded += s.status === "ready" ? s.totalBytes : (s.loadedBytes ?? 0);
        sumTotal += s.totalBytes;
      } else {
        fallbackProgressSum += s.status === "ready" ? 1 : s.progress;
      }
    }

    if (activeCount > 0) {
      if (this.resetTimer) {
        clearTimeout(this.resetTimer);
        this.resetTimer = null;
      }

      // Démarre le compte à rebours de 250 ms si la barre n'est pas encore visible
      if (!this.isVisible && !this.showTimer) {
        this.showTimer = setTimeout(() => {
          this.showTimer = null;
          this.isVisible = true;
          this.recompute();
        }, this.showDelayMs);
      }

      const ratio = sumTotal > 0 ? sumLoaded / sumTotal : fallbackProgressSum / Math.max(1, this.tracked.size);
      this.updateSnapshot({
        isLoading: true,
        loading: this.isVisible ? Math.max(0, Math.min(0.999, ratio)) : null,
      });
    } else if (!this.isVisible) {
      // Terminé en moins de 250 ms : on annule le timer et on ne montre jamais la barre
      this.clearAll();
    } else {
      // La barre était visible -> maintien à 1.0 pendant 500 ms avant reset à null
      this.updateSnapshot({ isLoading: false, loading: 1.0 });
      if (!this.resetTimer) {
        this.resetTimer = setTimeout(() => {
          this.clearAll();
        }, this.completeHoldMs);
      }
    }
  }

  private updateSnapshot(next: ResourceLoadingState): void {
    if (this.snapshot.isLoading === next.isLoading && this.snapshot.loading === next.loading) {
      return;
    }
    this.snapshot = next;
    this.listeners.forEach((cb) => cb());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ResourceLoadingState => this.snapshot;

  dispose(): void {
    if (this.showTimer) clearTimeout(this.showTimer);
    if (this.resetTimer) clearTimeout(this.resetTimer);
    for (const unsub of this.tracked.values()) unsub();
    this.tracked.clear();
    this.listeners.clear();
  }
}
