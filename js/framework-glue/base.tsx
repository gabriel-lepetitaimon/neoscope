import React from "react";
import { createAnywidgetRenderer } from "./anywidget";
import { createStreamlitRenderer } from "./streamlit";
import {
  NeoscopeStore,
  NeoscopeStoreContext,
  NeoscopeStoreFactory,
  NeoscopeTransport,
  CachedFieldDef,
  CacheKey,
} from "./neoscopeStore";
import { resourceCache } from "./resourceCache";
import "__FRAMEWORK_CSS__";
import { ResizeHeightHandle } from "../components/resizable";

export type {
  NeoscopeStore,
  NeoscopeStoreFactory,
  UseModelSchema,
  InferModel,
  CachedFieldDef,
  CacheKey,
  NeoscopeTransport,
} from "./neoscopeStore";
export {
  createNeoscopeStore,
  field,
  cachedField,
  subModel,
  subModelDiscriminated,
  recordOf,
  recordOfDiscriminated,
} from "./neoscopeStore";

export interface WidgetRendererOpts {
  maximizableHeight?: boolean;
  resizeableHeight?: number;
}

/** React hook to asynchronously resolve a CacheKey<S> from the global resource cache.
 * Returns [resolvedValueOrDefault, progressPercentage].
 */
export function useCache<S extends CachedFieldDef<any>>(
  cacheKey: CacheKey<S>,
): [T: S extends CachedFieldDef<infer T> ? T : never, progress: number] {
  const ctx = React.useContext(NeoscopeStoreContext);
  const key = cacheKey.key;

  // 1. Retain reference while mounted and trigger fetch if missing
  React.useEffect(() => {
    if (!key) return;
    resourceCache.retain(key);
    resourceCache.ensureFetched(cacheKey, ctx?.transport.fetchResource);
    return () => resourceCache.release(key);
  }, [key, cacheKey, ctx?.transport.fetchResource]);

  // 2. Subscribe to chunk progress and completion updates
  const snapshotValue = React.useSyncExternalStore(
    React.useCallback((onStoreChange) => resourceCache.subscribe(key, onStoreChange), [key]),
    () => {
      const s = resourceCache.getSnapshot(key);
      return s.status === "ready" ? s.data : s.progress;
    },
  );

  const entry = resourceCache.getSnapshot(key);
  if (entry.status === "ready") {
    return [entry.data, 1];
  }

  console.log("useCache: entry not ready, returning default value", key, entry);
  const defaultVal =
    typeof cacheKey.schema.default === "function" ? (cacheKey.schema.default as () => any)() : cacheKey.schema.default;

  return [defaultVal, typeof snapshotValue === "number" ? snapshotValue : 0];
}

export function createNeoscopeRenderer<Model extends Record<string, any>>(
  render: () => React.ReactNode,
  createStore: NeoscopeStoreFactory<Model, any, any>,
  opts?: WidgetRendererOpts,
) {
  const renderWithStore = (store: NeoscopeStore<Model, any, any>, transport: NeoscopeTransport = {}) => (
    <NeoscopeWidgetContainer store={store} transport={transport} opts={opts}>
      {render()}
    </NeoscopeWidgetContainer>
  );
  return {
    anywidget: () => createAnywidgetRenderer(renderWithStore, createStore),
    streamlit: () => createStreamlitRenderer(renderWithStore, createStore),
  }[__FRAMEWORK__]();
}

/* ==============================================================
    NeoscopeWidgetContainer
   ============================================================== */
interface NeoscopeWidgetContainerProps {
  store: NeoscopeStore<any, any, any>;
  transport: NeoscopeTransport;
  opts?: WidgetRendererOpts;
  children: React.ReactNode;
}

function NeoscopeWidgetContainer({ store, transport, opts, children }: NeoscopeWidgetContainerProps) {
  let style: React.CSSProperties = {};
  let className = "neoscope-widget";
  if (opts?.maximizableHeight) className += " maximizable-height";

  let resizeHandle = null;
  const [height, setHeight] = React.useState(opts?.resizeableHeight ?? 0);
  if (opts?.resizeableHeight) {
    className += " resizable-height";
    resizeHandle = (
      <ResizeHeightHandle
        defaultHeight={opts.resizeableHeight}
        onHeightChange={setHeight}
        className="widget-height-handle"
      />
    );
    style["--widget-height"] = `${height}px`;
  }
  return (
    <NeoscopeStoreContext.Provider value={{ store, transport }}>
      <div className={className} style={style}>
        {children}
        {resizeHandle}
      </div>
    </NeoscopeStoreContext.Provider>
  );
}
