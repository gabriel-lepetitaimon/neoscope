import React from "react";
import { ColorMapLayer, ColorMapSchema, LabelMapLayer, LabelMapSchema } from "./map2d";
import { InferModel, NeoscopeBoundStore, StoreBySchema, recordOfDiscriminated, shallow } from "../framework-glue/base";
import { BaseLayer2D, BaseLayer2DSchema, LAYER_COMPONENTS, registerLayerType } from "./base-layer";
import { GraphLayer, GraphSchema } from "./graph";
import { Rect, AffineTransform } from "../utils/geometry";
import { model, RecordDiscriminatedDef } from "../framework-glue/neoscopeStore";
import { Folder } from "lucide-react";
import { HitMapContext } from "../utils/hitmap";

export type LayersRecordStore = NeoscopeBoundStore<Record<string, InferModel<BaseLayer2D>>>;

interface LayersRendererProps {
  layersStore: LayersRecordStore;
  sceneDomain: { left: number; top: number; width: number; height: number };
  pixelSize: number;
}

export function LayersRenderer({ layersStore, sceneDomain, pixelSize }: LayersRendererProps) {
  const UI_MIN_SCALE = 0.4,
    UI_MAX_SCALE = 2.5,
    UI_SCALE_EXP = 0.2; // 0 = Pure view scale, 1 = Pure scene scale
  const uiScale = Math.min(Math.max(Math.pow(pixelSize, UI_SCALE_EXP), UI_MIN_SCALE), UI_MAX_SCALE) / pixelSize;

  return (
    <svg
      className="layers-2d-renderer"
      style={
        {
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          "--pixelSize": pixelSize,
          "--viewScale": 1 / pixelSize,
          "--uiScale": uiScale,
        } as React.CSSProperties
      }
      viewBox={`${sceneDomain.left - 0.5} ${sceneDomain.top - 0.5} ${sceneDomain.width} ${sceneDomain.height}`}
      preserveAspectRatio={"none"}
    >
      <defs>
        <filter id="neoscope-label-halo-dark" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor="#000000" floodOpacity="0.65" />
        </filter>
        <filter id="neoscope-label-halo-light" x="-40%" y="-40%" width="180%" height="180%">
          <feMorphology in="SourceAlpha" operator="dilate" radius="0.7" result="dilated" />
          <feGaussianBlur in="dilated" stdDeviation="3" result="blur" />
          <feFlood floodColor="#ffffff" floodOpacity="0.5" result="color" />
          <feComposite in="color" in2="blur" operator="in" result="halo" />
          <feMerge>
            <feMergeNode in="halo" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <LayersList layersStore={layersStore} pixelSize={pixelSize} />
    </svg>
  );
}

// ==========================================
//   --- GROUP LAYER ---
// ==========================================
export type GroupLayerSchema = typeof BaseLayer2DSchema & {
  layers: RecordDiscriminatedDef<"layer_type", Record<string, BaseLayer2D>>;
};

export const GroupSchema: GroupLayerSchema = {
  ...BaseLayer2DSchema,
  layers: recordOfDiscriminated("layer_type", {} as Record<string, BaseLayer2D>),
};

export const GroupLayer = registerLayerType<GroupLayerSchema>(
  "Group",
  function GroupLayer({ store, pixelSize }) {
    return <LayersList layersStore={store.sub("layers")} pixelSize={pixelSize} />;
  },
  {
    icon: <Folder size={14} />,
    rerenderOnPixelSizeChange: (prev, next, model) =>
      Object.values(model.layers).some((child) => {
        const comp = LAYER_COMPONENTS[child.layer_type as keyof typeof LayerSchemas];
        return comp ? comp.rerenderOnPixelSizeChange(prev, next, child) : true;
      }),
    useBbox: (model) => {
      let bbox = Rect.EMPTY;
      for (const child of Object.values(model.layers)) {
        if (child._bbox && !child._bbox.isEmpty()) {
          bbox = bbox.isEmpty() ? child._bbox : bbox.union(child._bbox);
        }
      }
      return bbox;
    },
  },
);

export const LayerSchemas = {
  ColorMap: ColorMapSchema,
  LabelMap: LabelMapSchema,
  Graph: GraphSchema,
  Group: GroupSchema,
};
GroupSchema.layers.schemas = Object.fromEntries(Object.entries(LayerSchemas).map(([k, s]) => [k, model(s)])) as Record<
  string,
  BaseLayer2D
>;

// ==========================================
//   --- LayersList and LayerItem ---
// ==========================================

function LayersList({ layersStore, pixelSize }: { layersStore: LayersRecordStore; pixelSize: number }) {
  const sortedNames = layersStore.use(
    (layers) => Object.keys(layers).sort((a, b) => (layers[a].z_index ?? 0) - (layers[b].z_index ?? 0)),
    shallow,
  );

  return (
    <>
      {sortedNames.map((name) => (
        <LayerItem key={name} name={name} layerStore={layersStore.sub(name)} pixelSize={pixelSize} />
      ))}
    </>
  );
}

export const LayerItem = React.memo(function LayerItem({
  name,
  layerStore,
  pixelSize,
}: {
  name: string;
  layerStore: StoreBySchema<BaseLayer2D>;
  pixelSize: number;
}) {
  const model = layerStore.use();
  const LayerComponent = LAYER_COMPONENTS[model.layer_type as keyof typeof LayerSchemas];
  if (!LayerComponent) throw new Error(`Unknown layer type: ${model.layer_type}`);

  // -- BBox calculation --
  const localBbox = LayerComponent.useBbox(model);

  const matrix = React.useMemo(() => {
    if (model.transform instanceof Rect) return AffineTransform.fitRect(localBbox, model.transform);

    const [[oyNorm, oxNorm], mode] = model.transform_origin;
    if (mode === "rel") {
      if (localBbox.isEmpty()) return model.transform;
      const oy = localBbox.top + oyNorm * localBbox.height;
      const ox = localBbox.left + oxNorm * localBbox.width;
      return model.transform.withOrigin(ox, oy);
    }
    return model.transform.withOrigin(oxNorm, oyNorm);
  }, [model.transform, model.transform_origin, localBbox]);

  const worldBbox = React.useMemo(() => {
    if (model.transform instanceof Rect) return model.transform;
    return localBbox.isEmpty() ? Rect.EMPTY : matrix.apply(localBbox);
  }, [model.transform, localBbox, matrix]);

  React.useEffect(() => {
    if (!model._bbox.equals(worldBbox)) model.set({ _bbox: worldBbox });
  }, [model, worldBbox]);

  // -- HitMap registration --
  const hitmap = React.useContext(HitMapContext);

  React.useEffect(() => {
    if (!hitmap) return;
    hitmap.setLocalTransform(layerStore.path, matrix);
    return () => hitmap.removeLocalTransform(layerStore.path);
  }, [hitmap, layerStore.path, matrix]);

  const getLayer = layerStore.useGetter();

  React.useEffect(() => {
    if (!hitmap) return;
    hitmap.registerLocalInfoHook(layerStore.path, () => {
      const curr = getLayer();
      return { zIndex: curr.z_index, visible: curr.visibility };
    });
    return () => hitmap.unregisterLocalInfoHook(layerStore.path);
  }, [hitmap, layerStore.path, getLayer]);

  // -- Render --
  return (
    <g
      transform={matrix.toCSSMatrix()}
      style={{ mixBlendMode: model.blend_mode }}
      opacity={model.opacity}
      visibility={model.visibility ? "inherit" : "hidden"}
    >
      <LayerComponent model={model} store={layerStore} pixelSize={pixelSize} />
    </g>
  );
});
