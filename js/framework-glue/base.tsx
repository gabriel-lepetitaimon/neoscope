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
  field,
  ModelSchema,
  StoreBySchema,
} from "./neoscopeStore";
import { resourceCache, ResourceLoadingState, ResourceLoadingTracker } from "./resourceCache";
import "__FRAMEWORK_CSS__";
import { ResizeHeightHandle } from "../components/resizable";

export { shallow } from "zustand/shallow";

export type {
  NeoscopeStore,
  NeoscopeBoundStore,
  NeoscopeStoreFactory,
  StoreBySchema,
  ModelSchema,
  InferModel,
  CachedFieldDef,
  CacheKey,
  NeoscopeTransport,
  CommandHook,
} from "./neoscopeStore";
export {
  createNeoscopeStore,
  field,
  event,
  command,
  cachedField,
  model,
  subModel,
  subModelDiscriminated,
  recordOf,
  recordOfDiscriminated,
} from "./neoscopeStore";

export interface WidgetRendererOpts {
  maximizableHeight?: boolean;
  resizeableHeight?: number;
}

/* ==============================================================
    WidgetRenderer
   ============================================================== */

export function createNeoscopeRenderer<Model extends Record<string, any>>(
  render: () => React.ReactNode,
  createStore: NeoscopeStoreFactory<Model>,
  opts?: WidgetRendererOpts,
) {
  const renderWithStore = (store: NeoscopeStore<Model>, transport: NeoscopeTransport = {}) => (
    <NeoscopeWidgetContainer store={store} transport={transport} opts={opts}>
      {render()}
    </NeoscopeWidgetContainer>
  );
  return {
    anywidget: () => createAnywidgetRenderer(renderWithStore, createStore),
    streamlit: () => createStreamlitRenderer(renderWithStore, createStore),
  }[__FRAMEWORK__]();
}

interface NeoscopeWidgetContainerProps {
  store: NeoscopeStore<any>;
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
      <ResourceLoadingProvider isolated={true}>
        <div className={className} style={style}>
          {children}
          {resizeHandle}
        </div>
      </ResourceLoadingProvider>
    </NeoscopeStoreContext.Provider>
  );
}

/* ==============================================================
    Viewer Widget
    ============================================================== */
export const ViewerWidgetSchema = {
  widget_type: field<string>(""),
} satisfies ModelSchema;

export type ViewerWidget = typeof ViewerWidgetSchema;

export type ViewerWidgetComponent<S extends ViewerWidget = ViewerWidget> = React.ComponentType<{
  store: StoreBySchema<S>;
}>;

/* ==============================================================
    ResourceLoadingContext
   ============================================================== */

/** React hook to asynchronously resolve a CacheKey<S> from the global resource cache.
 * Returns [resolvedValueOrDefault, progressPercentage].
 */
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
  }, [key, cacheKey, ctx?.transport.fetchResource]);

  // 2. Subscribe to chunk progress and completion updates
  React.useSyncExternalStore(
    React.useCallback((onStoreChange) => resourceCache.subscribe(key, onStoreChange), [key]),
    () => {
      const s = resourceCache.getSnapshot(key);
      return s.status === "ready" ? s.data : s.progress;
    },
  );

  if (cacheKey.hasInlineValue) return [cacheKey.inlineValue as any, 1];

  const entry = resourceCache.getSnapshot(key);
  if (entry.status === "ready") return [entry.data, 1];

  const defaultVal =
    typeof cacheKey.schema.default === "function" ? (cacheKey.schema.default as () => any)() : cacheKey.schema.default;

  return [defaultVal, entry.progress];
}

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
