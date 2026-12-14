import * as React from "react";
import { field, InferModel } from "../framework-glue/base";
import { Property } from "csstype";
import { fieldTransformOrRect } from "../framework-glue/basic-fields";
import { Rect } from "../utils/geometry";
import { privateField, StoreBySchema } from "../framework-glue/neoscopeStore";
import { ChevronDown, ChevronRight, Eye, EyeOff, Layers } from "lucide-react";
import { Slider } from "../components/Slider";

// ==========================================
//   --- BASE LAYER 2D Schema ---
// ==========================================
export const BaseLayer2DSchema = {
  layer_type: field<string>(""),
  blend_mode: field<Property.MixBlendMode>("normal"),
  opacity: field(1.0),
  transform: fieldTransformOrRect(),
  transform_origin: field<[[number, number], "abs" | "rel"]>([[0, 0], "abs"]),
  visibility: field(true),
  z_index: field(0),
  _bbox: privateField<Rect>(() => Rect.EMPTY),
};
export type BaseLayer2D = typeof BaseLayer2DSchema;

const BASE_LAYER_KEYS = new Set(Object.keys(BaseLayer2DSchema));

// ==========================================
//   --- LAYERS TYPES REGISTRATION ---
// ==========================================
export const LAYER_COMPONENTS: Record<string, LayerComponent<any>> = {};
export const LAYER_PARAM_PANELS: Record<string, LayerParamPanelRenderer<any>> = {};
export const LAYER_ICONS: Record<string, React.ReactNode> = {};

export function registerLayerType<S extends BaseLayer2D>(
  layerType: string,
  Component: React.ComponentType<{ model: InferModel<S>; store: StoreBySchema<S>; pixelSize: number }>,
  options: MemoLayerOptions<S>,
): LayerComponent<S> {
  const { useBbox, rerenderOnPixelSizeChange = () => true } = options;

  Object.defineProperty(Component, "layerType", { value: layerType });
  const Memoized = React.memo(
    Component as unknown as React.ComponentType<{ model: InferModel<BaseLayer2D>; pixelSize: number }>,
    (prevProps, nextProps) => {
      // 1. If pixelSize has changed and the rerenderOnPixelSizeChange function returns true, we should re-render
      if (
        prevProps.pixelSize !== nextProps.pixelSize &&
        rerenderOnPixelSizeChange(prevProps.pixelSize, nextProps.pixelSize, nextProps.model as InferModel<S>)
      )
        return false;

      // 2. If the model reference is the same, we can skip further checks
      if (prevProps.model === nextProps.model) return true;

      // 3. Otherwise rerender only if any of the layer-specific properties have changed
      const prevModel = prevProps.model as Record<string, any>;
      const nextModel = nextProps.model as Record<string, any>;

      const allKeys = new Set([...Object.keys(prevModel), ...Object.keys(nextModel)]);
      for (const key of allKeys) {
        if (BASE_LAYER_KEYS.has(key)) continue; // Skip base layer properties
        if (prevModel[key] !== nextModel[key]) return false;
      }

      return true;
    },
  ) as unknown as LayerComponent<S>;

  Memoized.displayName = `${layerType}Layer`;
  Memoized.useBbox = useBbox;
  Memoized.rerenderOnPixelSizeChange = rerenderOnPixelSizeChange;

  LAYER_COMPONENTS[layerType] = Memoized;
  if (options.paramPanel) LAYER_PARAM_PANELS[layerType] = options.paramPanel as LayerParamPanelRenderer<any>;
  LAYER_ICONS[layerType] = options.icon ?? <Layers size={14} />;

  return Memoized;
}

export interface LayerComponent<S extends BaseLayer2D = BaseLayer2D> extends React.NamedExoticComponent<{
  model: InferModel<S>;
  pixelSize: number;
  store: StoreBySchema<S>;
}> {
  useBbox: (model: InferModel<S>) => Rect;
  rerenderOnPixelSizeChange: (prev: number, next: number, model: InferModel<S>) => boolean;
}

export interface MemoLayerOptions<S extends BaseLayer2D> {
  useBbox: (model: InferModel<S>) => Rect;
  rerenderOnPixelSizeChange?: (prev: number, next: number, model: InferModel<S>) => boolean;
  paramPanel?: LayerParamPanelRenderer<S>;
  icon?: React.ReactNode;
}

// ==========================================
//   --- LayerParamPanel ---
// ==========================================
export function isParamVisible(hidden: ReadonlySet<string>, paramPath: string): boolean {
  if (hidden.has(paramPath)) return false;
  // Also hide if a parent section is hidden (e.g., "nodes" hides "nodes.size")
  const dotIdx = paramPath.indexOf(".");
  if (dotIdx !== -1 && hidden.has(paramPath.slice(0, dotIdx))) return false;
  return true;
}
export interface LayerParamPanelProps<S extends BaseLayer2D = BaseLayer2D> {
  model: InferModel<S>;
  update: (patch: Record<string, any>) => void;
  holdSync: () => () => void;
  hiddenParameters: ReadonlySet<string>;
}

export type LayerParamPanelRenderer<S extends BaseLayer2D = BaseLayer2D> = React.FC<LayerParamPanelProps<S>>;

export interface LayerParamPanelComponentProps {
  name: string;
  layer: InferModel<BaseLayer2D>;
  update: (patch: Record<string, any>) => void;
  holdSync: () => () => void;
  hiddenParameters: ReadonlySet<string>;
  defaultExpanded?: boolean;
}

export const LayerParamPanel: React.FC<LayerParamPanelComponentProps> = ({
  name,
  layer,
  update,
  holdSync,
  hiddenParameters,
  defaultExpanded = true,
}) => {
  const [expanded, setExpanded] = React.useState(defaultExpanded);

  const icon = LAYER_ICONS[layer.layer_type] ?? <Layers size={14} />;
  const SpecificPanel = LAYER_PARAM_PANELS[layer.layer_type];
  const showVisibility = isParamVisible(hiddenParameters, "visibility");
  const showOpacity = isParamVisible(hiddenParameters, "opacity");
  const showBlendMode = isParamVisible(hiddenParameters, "blend_mode");

  return (
    <div className="neoscope-inspector-panel" data-collapsed={!expanded}>
      <div
        className="neoscope-inspector-header"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((prev) => !prev);
          }
        }}
      >
        <span className="neoscope-inspector-type-icon" title={layer.layer_type}>
          {icon}
        </span>
        <span className="neoscope-inspector-title" title={name}>
          {name}
        </span>

        <div className="neoscope-inspector-header-actions">
          {showVisibility && (
            <button
              type="button"
              className="neoscope-inspector-icon-btn"
              title={layer.visibility ? "Hide layer" : "Show layer"}
              aria-label={layer.visibility ? "Hide layer" : "Show layer"}
              onClick={(e) => {
                e.stopPropagation();
                update({ visibility: !layer.visibility });
              }}
            >
              {layer.visibility ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          )}
          <span className="neoscope-inspector-chevron" aria-hidden="true">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        </div>
      </div>

      {expanded && (
        <div className="neoscope-inspector-body">
          {showOpacity && (
            <div className="neoscope-inspector-row">
              <label className="neoscope-inspector-label">Opacity</label>
              <Slider
                value={layer.opacity}
                min={0}
                max={1}
                step={0.01}
                onInteractionStart={holdSync}
                onChange={(v) => update({ opacity: v })}
              />
              <span className="neoscope-inspector-value">{Math.round(layer.opacity * 100)}%</span>
            </div>
          )}

          {showBlendMode && (
            <div className="neoscope-inspector-row">
              <label className="neoscope-inspector-label">Blend mode</label>
              <select
                className="neoscope-inspector-select"
                value={layer.blend_mode}
                onChange={(e) => update({ blend_mode: e.target.value as Property.MixBlendMode })}
              >
                {BLEND_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode}
                  </option>
                ))}
              </select>
            </div>
          )}

          {SpecificPanel && (
            <SpecificPanel model={layer} update={update} holdSync={holdSync} hiddenParameters={hiddenParameters} />
          )}
        </div>
      )}
    </div>
  );
};

const BLEND_MODES: Property.MixBlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
];
