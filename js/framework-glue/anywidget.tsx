import * as React from "react";
import { createRoot } from "react-dom/client";
import { Render } from "@anywidget/types";
import {
  NeoscopeStore,
  NeoscopeStoreFactory,
  NeoscopeTransport,
  serializeNode,
  applyUpdates,
  computeStateDiff,
} from "./neoscopeStore";
import { resourceCache } from "./resourceCache";

interface NeoscopeAnyWidgetModel {
  _frontend_data: Record<string, any>;
  _cached_resources?: Record<string, string>;
}

export function createAnywidgetRenderer<Model extends Record<string, any>>(
  render: (store: NeoscopeStore<Model>, transport: NeoscopeTransport) => React.ReactNode,
  createStore: NeoscopeStoreFactory<Model>,
  debounceMs: number = 50,
) {
  const renderHook: Render<NeoscopeAnyWidgetModel> = ({ model, el }) => {
    // 0. Hydrate global cache from saved notebook state before initializing the store
    resourceCache.hydrate(model.get("_cached_resources"));

    // Register as master persistence candidate for notebook state saving
    const syncMasterCache = (snapshot: Record<string, string>) => {
      model.set("_cached_resources", snapshot);
    };
    resourceCache.registerMaster(syncMasterCache);

    // Transport callbacks bound to this specific AnyWidget instance
    const transport: NeoscopeTransport = {
      fetchResource: (key: string) => model.send({ fetchRsc: key }),
    };

    // Create the store and the React root for this widget instance
    const store = createStore((eventName, args) => model.send({ event: { type: eventName, args } }));
    const root = createRoot(el);
    el.classList.add("neoscope-widget-root");

    // Track independent monotonic versions for bi-directional synchronization
    let lastPythonVersion: number = -1;
    let frontendVersion: number = 0;
    let lastSyncedState = store.getState();
    let isUpdatingSnapshot = false;

    // Debounce mechanism to batch rapid frontend updates
    let sendTimeout: ReturnType<typeof setTimeout> | null = null;
    let pendingPatch: Record<string, any> = {};

    function sendPendingPatch() {
      if (Object.keys(pendingPatch).length === 0) return;
      frontendVersion += 1;
      model.send({ patch: pendingPatch, __version__: frontendVersion });
      pendingPatch = {};
    }

    function syncFromFrontendData(data: Record<string, any> | undefined) {
      if (!data || typeof data !== "object") return;
      const incomingVersion = data.__version__;
      if (typeof incomingVersion !== "number" || incomingVersion <= lastPythonVersion) return;

      lastPythonVersion = incomingVersion;
      const { nextState, hasChanges } = applyUpdates(store.schema, store.getState(), data);
      if (hasChanges) {
        lastSyncedState = nextState;
        store.setState(nextState);
      }
    }

    function updateLocalSnapshot(state: any) {
      // Update local traitlet snapshot for notebook persistence without triggering save_changes()
      const fullSnapshot = serializeNode({ __kind: "submodel", schema: store.schema }, state);
      fullSnapshot.__version__ = lastPythonVersion;
      isUpdatingSnapshot = true;
      try {
        model.set("_frontend_data", fullSnapshot);
      } finally {
        isUpdatingSnapshot = false;
      }
    }

    // 1. Initialize store with initial _frontend_data traitlet AND listen for late comm hydration
    syncFromFrontendData(model.get("_frontend_data"));

    const onFrontendDataChange = () => {
      if (isUpdatingSnapshot) return;
      syncFromFrontendData(model.get("_frontend_data"));
    };
    model.on("change:_frontend_data", onFrontendDataChange);

    // 2. Frontend (Zustand) -> Python (Partial patch updates)
    const unsubscribeStore = store.subscribe((state) => {
      const diff = computeStateDiff(store.schema, lastSyncedState, state);
      lastSyncedState = state;

      if (Object.keys(diff).length === 0) return;

      Object.assign(pendingPatch, diff);
      updateLocalSnapshot(state);

      if (!sendTimeout) {
        sendPendingPatch();
        sendTimeout = setTimeout(() => {
          sendPendingPatch();
          sendTimeout = null;
        }, debounceMs);
      }
    });

    // 3. Python -> Frontend (Custom messages: binary resource chunks and state patches)
    // Reassemble chunked binary transfers specific to the AnyWidget comm protocol
    const incomingBuffers = new Map<string, { buffer: Uint8Array; received: Set<number>; receivedBytes: number }>();

    function handleResourceChunk(
      meta: { key: string; index: number; totalChunks: number; totalBytes: number; offset: number },
      binaryChunk: DataView,
    ) {
      let transfer = incomingBuffers.get(meta.key);
      if (!transfer) {
        transfer = { buffer: new Uint8Array(meta.totalBytes), received: new Set(), receivedBytes: 0 };
        incomingBuffers.set(meta.key, transfer);
      }

      const chunkBytes = new Uint8Array(binaryChunk.buffer, binaryChunk.byteOffset, binaryChunk.byteLength);
      transfer.buffer.set(chunkBytes, meta.offset);

      if (!transfer.received.has(meta.index)) {
        transfer.received.add(meta.index);
        transfer.receivedBytes += chunkBytes.byteLength;
      }

      const progress = meta.totalChunks === 0 ? 1 : transfer.received.size / meta.totalChunks;
      if (transfer.received.size >= meta.totalChunks) {
        incomingBuffers.delete(meta.key);
        resourceCache.finalizeTransfer(meta.key, transfer.buffer);
      } else {
        resourceCache.setTransferProgress(meta.key, progress, transfer.receivedBytes, meta.totalBytes);
      }
    }

    function onCustomMessage(msg: any, buffers?: DataView[]) {
      if (!msg || typeof msg !== "object") return;

      // Handle imperative commands invoked from Python
      if (msg.command && typeof msg.command === "object" && typeof msg.command.type === "string") {
        store.dispatchCommand(msg.command.type, msg.command.args ?? []);
        return;
      }

      // Handle binary resource chunks streamed from Python
      if (msg.rscChunk && buffers && buffers.length > 0) {
        handleResourceChunk(msg.rscChunk, buffers[0]);
        return;
      }

      // Handle missing or failed resource errors
      if (msg.rscError) {
        incomingBuffers.delete(msg.rscError);
        resourceCache.onError(msg.rscError);
        return;
      }

      if (!msg.patch) return;

      const incomingVersion = msg.__version__ ?? 0;
      if (incomingVersion <= lastPythonVersion) return;
      lastPythonVersion = incomingVersion;

      const { nextState, hasChanges } = applyUpdates(store.schema, store.getState(), msg.patch);
      if (hasChanges) {
        lastSyncedState = nextState;
        store.setState(nextState);
        updateLocalSnapshot(nextState);
      }
    }

    model.on("msg:custom", onCustomMessage);
    root.render(render(store, transport));

    return () => {
      resourceCache.unregisterMaster(syncMasterCache);
      incomingBuffers.clear();
      if (sendTimeout) {
        clearTimeout(sendTimeout);
        sendPendingPatch();
      }
      unsubscribeStore();
      model.off("change:_frontend_data", onFrontendDataChange);
      model.off("msg:custom", onCustomMessage);
      root.unmount();
    };
  };
  return { render: renderHook };
}
