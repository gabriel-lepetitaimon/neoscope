import React from "react";
import { ColorMapLayer, ColorMapSchema, LabelMapLayer, LabelMapSchema } from "./map2d";
import { InferModel, NeoscopeBoundStore, StoreBySchema, shallow } from "../framework-glue/base";
import { BaseLayer2D } from "./base-layer";
import { GraphLayer, GraphSchema } from "./graph";

export const LayerSchemas = {
  ColorMap: ColorMapSchema,
  LabelMap: LabelMapSchema,
  Graph: GraphSchema,
  // IntensityMap: IntensityMapSchema,
} as const;

const LAYER_COMPONENTS: Record<
  keyof typeof LayerSchemas,
  React.ComponentType<{ model: InferModel<BaseLayer2D>; pixelSize: number }>
> = {
  ColorMap: ColorMapLayer,
  LabelMap: LabelMapLayer,
  Graph: GraphLayer,
};

// ==========================================
//   --- LAYERS RENDERER ---
// ==========================================
export type LayersRecordStore = NeoscopeBoundStore<Record<string, InferModel<BaseLayer2D>>>;

interface LayersRendererProps {
  layersStore: LayersRecordStore;
  sceneDomain: { left: number; top: number; width: number; height: number };
  pixelSize: number;
}

export function LayersRenderer({ layersStore, sceneDomain, pixelSize }: LayersRendererProps) {
  // Only re-render LayersRenderer if the layer names or the z_index order change
  const sortedNames = layersStore.use(
    (layers) => Object.keys(layers).sort((a, b) => layers[a].z_index - layers[b].z_index),
    shallow,
  );
  const UI_MIN_SCALE = 0.4,
    UI_MAX_SCALE = 2.5,
    UI_SCALE_EXP = 0.2; // 0 = Pure view scale, 1 = Pure scene scale
  const uiScale = Math.min(Math.max(Math.pow(pixelSize, UI_SCALE_EXP), UI_MIN_SCALE), UI_MAX_SCALE) / pixelSize;

  return (
    <svg
      className="layers-2d-renderer"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        "--pixelSize": pixelSize,
        "--viewScale": 1 / pixelSize,
        "--uiScale": uiScale,
      }}
      viewBox={`${sceneDomain.left - 0.5} ${sceneDomain.top - 0.5} ${sceneDomain.width + 0.5} ${sceneDomain.height + 0.5}`}
      preserveAspectRatio={"none"}
    >
      <defs>
        {/* Halo sombre doux pour les labels clairs */}
        <filter id="neoscope-label-halo-dark" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="0" stdDeviation="3" floodColor="#000000" floodOpacity="0.65" />
        </filter>

        {/* Halo clair doux qui préserve l'épaisseur des lettres sombres */}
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

      {sortedNames.map((name) => (
        <LayerItem key={name} name={name} layerStore={layersStore.sub(name)} pixelSize={pixelSize} />
      ))}
    </svg>
  );
}

const LayerItem = React.memo(function LayerItem({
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
  console.log(`Rendering layer: ${name}, type=${model.layer_type}, z_index=${model.z_index}, pixelSize=${pixelSize}`);

  return (
    <g
      transform={model.transform.toCSSMatrix()}
      style={{ mixBlendMode: model.blend_mode }}
      opacity={model.opacity}
      visibility={model.visibility ? "visible" : "hidden"}
    >
      <LayerComponent model={layerStore.use()} pixelSize={pixelSize} />
    </g>
  );
});
