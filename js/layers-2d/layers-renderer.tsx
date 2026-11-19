import React from "react";
import { ColorMapLayer, ColorMapSchema, LabelMapLayer, LabelMapSchema } from "./map2d";
import { InferModel } from "../framework-glue/neoscopeStore";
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
interface LayersRendererProps {
  layers: Record<string, InferModel<BaseLayer2D>>;
  sceneDomain: { left: number; top: number; width: number; height: number };
  pixelSize: number;
}
export function LayersRenderer({ layers, sceneDomain, pixelSize }: LayersRendererProps) {
  const sortedNames = React.useMemo(
    () => Object.keys(layers).sort((a, b) => layers[a].z_index - layers[b].z_index),
    [layers],
  );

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
      }}
      viewBox={`${sceneDomain.left - 0.5} ${sceneDomain.top - 0.5} ${sceneDomain.width + 0.5} ${sceneDomain.height + 0.5}`}
      preserveAspectRatio={"none"}
    >
      {sortedNames.map((name) => (
        <LayerItem key={name} name={name} model={layers[name]} pixelSize={pixelSize} />
      ))}
    </svg>
  );
}

const LayerItem = React.memo(function LayerItem({
  name,
  model,
  pixelSize,
}: {
  name: string;
  model: InferModel<BaseLayer2D>;
  pixelSize: number;
}) {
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
      <LayerComponent model={model} pixelSize={pixelSize} />
    </g>
  );
});
