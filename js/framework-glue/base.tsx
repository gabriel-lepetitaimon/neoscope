import React from "react";
import { createAnywidgetRenderer } from "./anywidget";
import { createStreamlitRenderer } from "./streamlit";
import {
  NeoscopeStore,
  NeoscopeStoreContext,
  NeoscopeStoreFactory,
  NeoscopeTransport,
  field,
  ModelSchema,
  StoreBySchema,
  registerWidgetStore,
} from "./neoscopeStore";
import { ResourceLoadingProvider } from "./resourceCache";
import "__FRAMEWORK_CSS__";
import { ResizeHeightHandle } from "../components/resizable";

export { shallow } from "zustand/shallow";

export { useCache, ResourceLoadingContext, useResourceLoading, ResourceLoadingProvider } from "./resourceCache";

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
  ExternalStoreHandle,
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
  useExternalWidget,
} from "./neoscopeStore";

export interface WidgetRendererOpts {
  maximizable?: boolean;
  resizable?: boolean;
  defaultHeight?: number | string;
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
  const widgetId = store((s) => s.widget_id as string | undefined);
  const globalCss = store((s) => s.globalCss as string | undefined);
  const customCss = store((s) => s.css as string | undefined);

  React.useEffect(() => {
    if (!widgetId) return;
    return registerWidgetStore(widgetId, store);
  }, [widgetId, store]);

  let style: React.CSSProperties = {};
  let className = "neoscope-widget";
  if (opts?.maximizable) className += " maximizable-height";

  const height = store((s) => s.height as string | number | null) ?? opts?.defaultHeight ?? null;
  if (height !== null) style["--widget-height"] = typeof height === "string" ? height : `${height}px`;

  let resizeHandle = null;
  if (opts?.resizable && store((s) => s.resizable)) {
    className += " resizable-height";
    resizeHandle = (
      <ResizeHeightHandle
        onHeightChange={(newHeight) => store.setState(() => ({ height: newHeight }))}
        className="widget-height-handle"
      />
    );
  }
  return (
    <NeoscopeStoreContext.Provider value={{ store, transport }}>
      <ResourceLoadingProvider isolated={true}>
        <div className={className} style={style} data-widget-id={widgetId || undefined}>
          {globalCss && <style data-neoscope-global-css="">{globalCss}</style>}
          {customCss && (
            <style>{widgetId ? `@scope ([data-widget-id="${widgetId}"]) { ${customCss} }` : customCss}</style>
          )}
          {children}
          {resizeHandle}
        </div>
      </ResourceLoadingProvider>
    </NeoscopeStoreContext.Provider>
  );
}

/* ==============================================================
    Base & Viewer Widgets
   ============================================================== */
export const BaseWidgetSchema = {
  widget_id: field<string>(""),
  disabled_frontend_sync: field<string[]>(() => []),
  height: field<string | number | null>(null),
  resizable: field<boolean>(true),
  globalCss: field<string>(""),
  css: field<string>(""),
} satisfies ModelSchema;

export type BaseWidget = typeof BaseWidgetSchema;

export const ViewerWidgetSchema = {
  ...BaseWidgetSchema,
  widget_type: field<string>(""),
} satisfies ModelSchema;

export type ViewerWidget = typeof ViewerWidgetSchema;

export type ViewerWidgetComponent<S extends ViewerWidget = ViewerWidget> = React.ComponentType<{
  store: StoreBySchema<S>;
}>;
