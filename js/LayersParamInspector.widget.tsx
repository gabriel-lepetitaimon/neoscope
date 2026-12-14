import * as React from "react";
import {
  BaseWidgetSchema,
  createNeoscopeRenderer,
  createNeoscopeStore,
  field,
  InferModel,
  ModelSchema,
  useExternalWidget,
} from "./framework-glue/base";
import { BaseLayer2D, LayerParamPanel } from "./layers-2d/base-layer";
import "./layers-2d/layers-renderer";

import "./css/LayersParamInspector.css";

/*************************************************************************
 *  === LayersParamInspector MODEL ===
 *************************************************************************/
export interface LayerTarget {
  widget_id: string;
  layer_path: string;
}

export const LayersParamInspectorSchema = {
  ...BaseWidgetSchema,
  targets: field<LayerTarget[]>(() => []),
  hidden_parameters: field<string[]>(() => []),
} satisfies ModelSchema;

const [createInspectorStore, inspectorStore] = createNeoscopeStore(LayersParamInspectorSchema);

/*************************************************************************
 *  === TargetLayerInspector COMPONENT ===
 *************************************************************************/
type LayerViewModel = {
  layers?: Record<string, InferModel<BaseLayer2D>>;
};

function getAtPath(obj: any, path: string): any {
  let curr = obj;
  for (const seg of path.split(".")) {
    curr = curr?.[seg];
  }
  return curr;
}

interface TargetLayerInspectorProps {
  target: LayerTarget;
  hiddenParameters: ReadonlySet<string>;
}

const TargetLayerInspector: React.FC<TargetLayerInspectorProps> = ({ target, hiddenParameters }) => {
  const handle = useExternalWidget<LayerViewModel>(target.widget_id);
  const [layer, setLayer] = React.useState<InferModel<BaseLayer2D> | null>(null);

  React.useEffect(() => {
    if (!handle || !target.layer_path) {
      setLayer(null);
      return;
    }

    const readLayer = () => (getAtPath(handle.get(), target.layer_path) as InferModel<BaseLayer2D> | undefined) ?? null;
    setLayer(readLayer());
    return handle.store.subscribe(() => setLayer(readLayer()));
  }, [handle, target.layer_path]);

  const releaseRef = React.useRef<(() => void) | null>(null);

  const endInteraction = React.useCallback(() => {
    window.removeEventListener("pointerup", endInteraction);
    releaseRef.current?.();
    releaseRef.current = null;
  }, []);

  const holdSync = React.useCallback(() => {
    if (!handle) return () => {};
    if (!releaseRef.current) {
      releaseRef.current = handle.holdSync();
      window.addEventListener("pointerup", endInteraction);
    }
    return endInteraction;
  }, [handle, endInteraction]);

  React.useEffect(() => endInteraction, [endInteraction]);

  const update = React.useCallback(
    (patch: Record<string, any>) => {
      if (!handle) return;
      const prefixedPatch: Record<string, any> = {};
      for (const [k, v] of Object.entries(patch)) {
        prefixedPatch[`${target.layer_path}.${k}`] = v;
      }
      handle.set(prefixedPatch);
    },
    [handle, target.layer_path],
  );

  const displayName = target.layer_path.split(".").pop() ?? target.layer_path;

  if (!handle || !layer) {
    return (
      <div className="neoscope-inspector-panel is-missing">
        <div className="neoscope-inspector-header">
          <span className="neoscope-inspector-title">{displayName}</span>
          <span className="neoscope-inspector-status">Disconnected</span>
        </div>
      </div>
    );
  }

  return (
    <LayerParamPanel
      name={displayName}
      layer={layer}
      update={update}
      holdSync={holdSync}
      hiddenParameters={hiddenParameters}
    />
  );
};

/*************************************************************************
 *  === LayersParamInspector COMPONENT ===
 *************************************************************************/
export const LayersParamInspector: React.FC = () => {
  const { targets, hidden_parameters } = inspectorStore.use();
  const hiddenSet = React.useMemo(() => new Set(hidden_parameters), [hidden_parameters]);

  if (targets.length === 0) {
    return <div className="neoscope-inspector neoscope-inspector--empty">No layers selected</div>;
  }

  return (
    <div className="neoscope-inspector">
      {targets.map((target) => (
        <TargetLayerInspector
          key={`${target.widget_id}:${target.layer_path}`}
          target={target}
          hiddenParameters={hiddenSet}
        />
      ))}
    </div>
  );
};

export default createNeoscopeRenderer(() => <LayersParamInspector />, createInspectorStore);
