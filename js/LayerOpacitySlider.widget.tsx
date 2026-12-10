import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import {
  BaseWidgetSchema,
  createNeoscopeRenderer,
  createNeoscopeStore,
  field,
  ModelSchema,
  useExternalWidget,
} from "./framework-glue/base";
import { findWidgetHandle } from "./framework-glue/neoscopeStore";
import { Slider } from "./components/Slider";

/*************************************************************************
 *  === LayerOpacitySlider MODEL ===
 *************************************************************************/
export interface LayerTarget {
  widget_id: string;
  layer_path: string;
}

export const LayerOpacitySliderSchema = {
  ...BaseWidgetSchema,
  targets: field<LayerTarget[]>(() => []),
  label: field<string>(""),
  show_percentage: field<boolean>(true),
} satisfies ModelSchema;
const [createSliderStore, sliderStore] = createNeoscopeStore(LayerOpacitySliderSchema);

/*************************************************************************
 *  === LayerOpacitySlider COMPONENT ===
 *************************************************************************/
type LayerViewModel = {
  layers?: Record<string, { opacity?: number; visibility?: boolean }>;
};

export const LayerOpacitySlider: React.FC = () => {
  const { targets, label, show_percentage } = sliderStore.use();
  const primary = targets[0];
  const firstHandle = useExternalWidget<LayerViewModel>(primary?.widget_id);

  const [layerState, setLayerState] = React.useState<{ opacity: number; visibility: boolean } | null>(null);

  React.useEffect(() => {
    if (!firstHandle || !primary?.layer_path) {
      setLayerState(null);
      return;
    }

    const readFirstHandle = () => {
      const layer = getAtPath(firstHandle.get(), primary.layer_path);
      if (!layer) return null;
      return { opacity: layer.opacity ?? 1, visibility: layer.visibility ?? true };
    };

    setLayerState(readFirstHandle());
    return firstHandle.store.subscribe(() => setLayerState(readFirstHandle()));
  }, [firstHandle, primary]);

  const releaseFnsRef = React.useRef<Array<() => void>>([]);

  const endInteraction = React.useCallback(() => {
    window.removeEventListener("pointerup", endInteraction);
    for (const release of releaseFnsRef.current) release();
    releaseFnsRef.current = [];
  }, []);

  const startInteraction = () => {
    if (releaseFnsRef.current.length > 0) return;
    const seenStores = new Set<any>();
    for (const t of targets) {
      const handle = findWidgetHandle<LayerViewModel>(t.widget_id);
      if (handle && !seenStores.has(handle.store)) {
        seenStores.add(handle.store);
        releaseFnsRef.current.push(handle.holdSync());
      }
    }
    if (releaseFnsRef.current.length > 0) window.addEventListener("pointerup", endInteraction);
  };

  React.useEffect(() => endInteraction, [targets, endInteraction]);

  if (!firstHandle || !layerState) {
    return (
      <div style={{ padding: "6px 10px", opacity: 0.6, fontSize: "0.9em" }}>
        Calque « {label || primary?.layer_path || "?"} » introuvable
      </div>
    );
  }

  const updateAllTargets = (buildPatch: (layerName: string) => Record<string, any>) => {
    for (const t of targets) {
      const handle = findWidgetHandle<LayerViewModel>(t.widget_id);
      handle?.set(buildPatch(t.layer_path));
    }
  };

  const handleOpacityChange = (percent: number) => {
    setLayerState((prev) => (prev ? { ...prev, opacity: percent } : null));
    updateAllTargets((path) => ({ [`${path}.opacity`]: percent }));
  };

  const handleToggleVisibility = () => {
    const nextVisibility = !layerState.visibility;
    setLayerState((prev) => (prev ? { ...prev, visibility: nextVisibility } : null));
    updateAllTargets((path) => ({ [`${path}.visibility`]: nextVisibility }));
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px" }}>
      <button
        type="button"
        onClick={handleToggleVisibility}
        title={layerState.visibility ? "Masquer le calque" : "Afficher le calque"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "4px",
          border: "none",
          background: "transparent",
          cursor: "pointer",
          color: "inherit",
          opacity: layerState.visibility ? 0.9 : 0.45,
        }}
      >
        {layerState.visibility ? <Eye size={16} /> : <EyeOff size={16} />}
      </button>
      {label && (
        <label
          style={{
            minWidth: "85px",
            fontWeight: 500,
            opacity: layerState.visibility ? 1 : 0.5,
          }}
        >
          {label}
        </label>
      )}
      <Slider
        value={layerState.opacity}
        min={0}
        max={1}
        step={0.01}
        dimmed={!layerState.visibility}
        onInteractionStart={startInteraction}
        onInteractionEnd={endInteraction}
        onChange={handleOpacityChange}
      />

      {show_percentage && (
        <span
          style={{
            minWidth: "42px",
            textAlign: "right",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {Math.round(layerState.opacity * 100)}%
        </span>
      )}
    </div>
  );
};

function getAtPath(obj: any, path: string): any {
  let curr = obj;
  for (const seg of path.split(".")) {
    curr = curr?.[seg];
  }
  return curr;
}

export default createNeoscopeRenderer(() => <LayerOpacitySlider />, createSliderStore);
