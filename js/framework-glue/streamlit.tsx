import * as React from "react";
import { FrontendRenderer, FrontendRendererArgs } from "@streamlit/component-v2-lib";
import { createRoot, Root } from "react-dom/client";
import {
  NeoscopeStore,
  NeoscopeStoreFactory,
  NeoscopeTransport,
  applyUpdates,
  computeStateDiff,
} from "./neoscopeStore";
import { resourceCache } from "./resourceCache";

interface StreamlitPayload {
  _patch?: Record<string, any>;
  _is_full_sync?: boolean;
  _version?: number;
  _resources?: Record<string, string>;
  _commands?: Array<{ id: string; type: string; args?: any[] }>;
  _http_rsc_enabled?: boolean;
}

interface StreamlitInstance<Model extends Record<string, any>> {
  root: Root;
  store: NeoscopeStore<Model, any>;
  transport: NeoscopeTransport;
  httpEnabled: boolean;
  hasFullSync: boolean;
  lastAppliedVersion: number;
  eventSeq: number;
  setStateValue: (key: string, value: any) => void;
  setTriggerValue: (key: string, value: any) => void;
  lastSyncedState: any;
  executedCommandIds: Set<string>;
  unsubscribe?: () => void;
}

const instances: WeakMap<FrontendRendererArgs["parentElement"], StreamlitInstance<any>> = new WeakMap();

function resolveResourceUrl(key: string): string {
  const path = `_neoscope/resources/${encodeURIComponent(key)}`;
  try {
    if (window.location.origin && window.location.origin !== "null") {
      return new URL(path, window.location.href).toString();
    }
    if (window.parent?.location?.origin && window.parent.location.origin !== "null") {
      return new URL(path, window.parent.location.href).toString();
    }
  } catch {
    // Cross-origin fallback
  }
  return `/${path}`;
}

async function streamResourceFromHttp(key: string, onFallback: () => void): Promise<void> {
  try {
    const response = await fetch(resolveResourceUrl(key));

    if (response.status === 404) {
      onFallback();
      return;
    }

    if (!response.ok || !response.body) {
      resourceCache.onError(key);
      return;
    }

    const totalBytes = Number(response.headers.get("Content-Length") ?? 0);
    const reader = response.body.getReader();

    if (totalBytes > 0) {
      let offset = 0;
      let chunkIndex = 0;
      const estimatedChunks = Math.max(1, Math.ceil(totalBytes / 65536));

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const isLast = offset + value.byteLength >= totalBytes;
        const totalChunks = isLast ? chunkIndex + 1 : Math.max(estimatedChunks, chunkIndex + 2);

        resourceCache.onChunkReceived(
          { key, index: chunkIndex, totalChunks, totalBytes, offset },
          new DataView(value.buffer, value.byteOffset, value.byteLength),
        );

        offset += value.byteLength;
        chunkIndex += 1;
      }

      if (offset === 0) {
        resourceCache.onChunkReceived(
          { key, index: 0, totalChunks: 1, totalBytes: 0, offset: 0 },
          new DataView(new ArrayBuffer(0)),
        );
      }
    } else {
      const chunks: Uint8Array[] = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.byteLength;
        }
      }
      const fullBuffer = new Uint8Array(received);
      let pos = 0;
      for (const c of chunks) {
        fullBuffer.set(c, pos);
        pos += c.byteLength;
      }
      resourceCache.onChunkReceived(
        { key, index: 0, totalChunks: 1, totalBytes: received, offset: 0 },
        new DataView(fullBuffer.buffer, fullBuffer.byteOffset, fullBuffer.byteLength),
      );
    }
  } catch {
    resourceCache.onError(key);
  }
}

export function createStreamlitRenderer<Model extends Record<string, any>>(
  render: (store: NeoscopeStore<Model, any>, transport: NeoscopeTransport) => React.ReactNode,
  createStore: NeoscopeStoreFactory<Model, any>,
  debounceMs: number = 50,
) {
  const renderHook: FrontendRenderer<any, StreamlitPayload> = (args) => {
    const { data, parentElement, setStateValue, setTriggerValue } = args;

    const rootElement = parentElement.querySelector(".react-root");
    if (!rootElement) {
      throw new Error("Unexpected: React root element not found");
    }

    // 1. Hydrate cache if fallback base64 resources were bundled in `data`
    if (data?._resources && Object.keys(data._resources).length > 0) {
      resourceCache.hydrate(data._resources);
    }

    // 2. Get or create the Streamlit widget instance for this DOM container
    let instance = instances.get(parentElement);
    if (!instance) {
      const transport: NeoscopeTransport = {
        fetchResource: (key: string) => {
          const triggerFallback = () => instance?.setTriggerValue("fetchRsc", { key, seq: Date.now() });
          if (instance?.httpEnabled) {
            void streamResourceFromHttp(key, () => {
              if (instance) instance.httpEnabled = false;
              triggerFallback();
            });
          } else {
            triggerFallback();
          }
        },
      };

      const store = createStore((eventName, eventArgs) => {
        if (!instance) return;
        instance.eventSeq += 1;
        instance.setTriggerValue("event", { type: eventName, args: eventArgs, seq: instance.eventSeq });
      });

      instance = {
        root: createRoot(rootElement),
        store,
        transport,
        httpEnabled: Boolean(data?._http_rsc_enabled),
        hasFullSync: Boolean(data?._is_full_sync),
        lastAppliedVersion: -1,
        eventSeq: 0,
        setStateValue,
        setTriggerValue,
        lastSyncedState: store.getState(),
        executedCommandIds: new Set(),
      };
      instances.set(parentElement, instance);
    } else {
      instance.setStateValue = setStateValue;
      instance.setTriggerValue = setTriggerValue;
      if (typeof data?._http_rsc_enabled === "boolean") {
        instance.httpEnabled = data._http_rsc_enabled;
      }
      if (data?._is_full_sync) {
        instance.hasFullSync = true;
      }
    }

    if (instance.unsubscribe) {
      instance.unsubscribe();
    }

    const { root, store, transport } = instance;

    // 3. If this DOM instance mounted mid-session (e.g. after switching st.tabs / pages)
    // and didn't receive a full state snapshot, request one immediately.
    if (!instance.hasFullSync) {
      instance.hasFullSync = true;
      setTriggerValue("syncFull", Date.now());
      root.render(render(store, transport));
      return () => {
        const currentInstance = instances.get(parentElement);
        if (currentInstance) {
          currentInstance.unsubscribe?.();
          currentInstance.root.unmount();
          instances.delete(parentElement);
        }
      };
    }

    // 4. Frontend (Zustand) -> Python (Batched flat state diff)
    let sendTimeout: ReturnType<typeof setTimeout> | null = null;
    let pendingPatch: Record<string, any> = {};

    const flushPendingPatch = () => {
      if (Object.keys(pendingPatch).length === 0) return;
      instance!.setStateValue("patch", pendingPatch);
      pendingPatch = {};
    };

    instance.unsubscribe = store.subscribe((state) => {
      const diff = computeStateDiff(store.schema, instance!.lastSyncedState, state);
      instance!.lastSyncedState = state;

      if (Object.keys(diff).length === 0) return;

      Object.assign(pendingPatch, diff);
      if (!sendTimeout) {
        flushPendingPatch();
        sendTimeout = setTimeout(() => {
          flushPendingPatch();
          sendTimeout = null;
        }, debounceMs);
      }
    });

    // 5. Python -> Frontend: Apply incoming incremental patch (deduplicated by version)
    const incomingVersion = data?._version ?? 0;
    if (data?._patch && incomingVersion > instance.lastAppliedVersion) {
      instance.lastAppliedVersion = incomingVersion;

      // Strip synthetic resource-only keys (`__rsc__...`) before applying model updates
      const modelPatch: Record<string, any> = {};
      for (const [k, v] of Object.entries(data._patch)) {
        if (!k.startsWith("__rsc__")) {
          modelPatch[k] = v;
        }
      }

      if (Object.keys(modelPatch).length > 0) {
        const { nextState, hasChanges } = applyUpdates(store.schema, store.getState(), modelPatch);
        if (hasChanges) {
          instance.lastSyncedState = nextState;
          store.setState(nextState);
        }
      }
    }

    // 6. Render React component tree
    root.render(render(store, transport));

    // 7. Execute newly queued imperative commands
    if (Array.isArray(data?._commands) && data._commands.length > 0) {
      queueMicrotask(() => {
        for (const cmd of data._commands!) {
          if (!cmd?.id || instance!.executedCommandIds.has(cmd.id)) continue;
          instance!.executedCommandIds.add(cmd.id);
          store.dispatchCommand(cmd.type, cmd.args ?? []);
        }
      });
    }

    // 8. Cleanup on DOM unmount (frees Zustand store & React tree immediately)
    return () => {
      if (sendTimeout) {
        clearTimeout(sendTimeout);
        flushPendingPatch();
      }
      const currentInstance = instances.get(parentElement);
      if (currentInstance) {
        currentInstance.unsubscribe?.();
        currentInstance.root.unmount();
        instances.delete(parentElement);
      }
    };
  };

  return renderHook;
}
