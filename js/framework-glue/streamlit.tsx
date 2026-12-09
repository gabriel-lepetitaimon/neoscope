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
  _version?: number;
  _patch?: Record<string, any>;
  _full?: boolean;
  _commands?: Array<{ id: string; type: string; args?: any[] }>;
  _preloads?: string[];
}

interface StreamlitInstance<Model extends Record<string, any>> {
  root: Root;
  store: NeoscopeStore<Model>;
  transport: NeoscopeTransport;
  hasFullSync: boolean;
  lastAppliedVersion: number;
  eventSeq: number;
  setStateValue: (key: string, value: any) => void;
  setTriggerValue: (key: string, value: any) => void;
  lastSyncedState: any;
  executedCommandIds: Set<string>;
  unsubscribe?: () => void;
  pendingPatch: Record<string, any>;
  sendTimeout: ReturnType<typeof setTimeout> | null;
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

async function streamResourceFromHttp(key: string): Promise<void> {
  try {
    const response = await fetch(resolveResourceUrl(key));
    if (!response.ok || !response.body) {
      resourceCache.onError(key);
      return;
    }

    const contentLength = Number(response.headers.get("Content-Length") ?? 0);
    const reader = response.body.getReader();

    let fullBuffer = new Uint8Array(contentLength > 0 ? contentLength : 65536);
    let offset = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (offset + value.byteLength > fullBuffer.byteLength) {
        const grown = new Uint8Array(Math.max(fullBuffer.byteLength * 2, offset + value.byteLength));
        grown.set(fullBuffer.subarray(0, offset), 0);
        fullBuffer = grown;
      }

      fullBuffer.set(value, offset);
      offset += value.byteLength;

      if (contentLength > 0) {
        const progress = Math.min(0.99, offset / contentLength);
        resourceCache.setTransferProgress(key, progress, offset, contentLength);
      } else resourceCache.setTransferProgress(key, 0.5, offset, offset + value.byteLength);
    }

    const finalBuffer = offset === fullBuffer.byteLength ? fullBuffer : fullBuffer.slice(0, offset);
    resourceCache.finalizeTransfer(key, finalBuffer);
  } catch {
    resourceCache.onError(key);
  }
}

export function createStreamlitRenderer<Model extends Record<string, any>>(
  render: (store: NeoscopeStore<Model>, transport: NeoscopeTransport) => React.ReactNode,
  createStore: NeoscopeStoreFactory<Model>,
  throttleMs: number = 200,
) {
  const renderHook: FrontendRenderer<any, StreamlitPayload> = (args) => {
    const { data, parentElement, setStateValue, setTriggerValue } = args;

    const rootElement = parentElement.querySelector(".react-root");
    if (!rootElement) {
      throw new Error("Unexpected: React root element not found");
    }

    // 1. Get or create the Streamlit widget instance for this DOM container
    let instance = instances.get(parentElement);
    if (!instance) {
      const transport: NeoscopeTransport = {
        fetchResource: (key: string) => {
          void streamResourceFromHttp(key);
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
        hasFullSync: Boolean(data?._full),
        lastAppliedVersion: -1,
        eventSeq: 0,
        setStateValue,
        setTriggerValue,
        lastSyncedState: store.getState(),
        executedCommandIds: new Set(),
        pendingPatch: {},
        sendTimeout: null,
      };
      instances.set(parentElement, instance);
    } else {
      instance.setStateValue = setStateValue;
      instance.setTriggerValue = setTriggerValue;
      if (data?._full) {
        instance.hasFullSync = true;
      }
    }

    if (instance.unsubscribe) instance.unsubscribe();

    const { root, store, transport } = instance;

    // 2. If this DOM instance mounted mid-session (e.g. after switching st.tabs / pages)
    // and didn't receive a full state snapshot, request one immediately.
    if (!instance.hasFullSync) {
      instance.hasFullSync = true;
      setTriggerValue("syncFull", Date.now());
    }

    // 3. Frontend (Zustand) -> Python (Batched flat state diff)
    const flushPendingPatch = () => {
      if (instance.sendTimeout) {
        clearTimeout(instance.sendTimeout);
        instance.sendTimeout = null;
      }
      if (Object.keys(instance.pendingPatch).length === 0) return;
      instance.setStateValue("patch", instance.pendingPatch);
      instance.pendingPatch = {};
    };

    const scheduleNextFlush = () => {
      instance.sendTimeout = setTimeout(() => {
        instance.sendTimeout = null;
        if (Object.keys(instance.pendingPatch).length > 0) {
          flushPendingPatch();
          scheduleNextFlush();
        }
      }, throttleMs);
    };

    instance.unsubscribe = store.subscribe((state) => {
      const diff = computeStateDiff(store.schema, instance.lastSyncedState, state);
      instance.lastSyncedState = state;

      if (Object.keys(diff).length === 0) return;

      Object.assign(instance.pendingPatch, diff);

      if (!instance.sendTimeout) {
        flushPendingPatch();
        scheduleNextFlush();
      }
    });

    // 4. Python -> Frontend: Apply incoming incremental patch (deduplicated by version)
    const incomingVersion = data?._version ?? 0;
    if (data?._patch && incomingVersion > instance.lastAppliedVersion) {
      instance.lastAppliedVersion = incomingVersion;

      const { nextState, hasChanges } = applyUpdates(store.schema, store.getState(), data._patch);
      if (hasChanges) {
        instance.lastSyncedState = nextState;
        store.setState(nextState);
      }
    }

    // 5. Proactively prefetch any preloaded resource keys over HTTP
    if (Array.isArray(data?._preloads) && data._preloads.length > 0) {
      for (const rscKey of data._preloads) {
        if (typeof rscKey === "string" && rscKey.startsWith("rsc::")) {
          resourceCache.preload(rscKey, transport.fetchResource);
        }
      }
    }

    // 6. Render React component tree
    root.render(render(store, transport));

    // 7. Execute newly queued imperative commands
    if (Array.isArray(data?._commands) && data._commands.length > 0) {
      queueMicrotask(() => {
        for (const cmd of data._commands!) {
          if (!cmd?.id || instance.executedCommandIds.has(cmd.id)) continue;
          instance.executedCommandIds.add(cmd.id);
          store.dispatchCommand(cmd.type, cmd.args ?? []);
        }
      });
    }

    // 8. Cleanup on DOM unmount (frees Zustand store & React tree immediately)
    return () => {
      // Only flush & tear down when the component actually unmounts from the DOM
      if (!parentElement.isConnected) {
        flushPendingPatch();
        const currentInstance = instances.get(parentElement);
        if (currentInstance) {
          currentInstance.unsubscribe?.();
          currentInstance.root.unmount();
          instances.delete(parentElement);
        }
      }
    };
  };

  return renderHook;
}
