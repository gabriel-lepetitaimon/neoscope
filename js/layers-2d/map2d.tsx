import * as React from "react";
import { field, InferModel } from "../framework-glue/base";
import { ImageStr, LabelMap, parseImageString } from "../utils/image";
import { BaseLayer2D, BaseLayer2DSchema, memoLayer } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";
import { useAsyncValue } from "../utils/react";

function imageField() {
  return field<ImageStr>(() => ({ width: 0, height: 0, data: "" }), {
    deserialize: (bytes) => parseImageString(bytes),
  });
}

function labelMapField() {
  return field<LabelMap>(() => new LabelMap(), {
    deserialize: (bytes) => LabelMap.parse(bytes),
  });
}

const PIXELISE_THRESHOLD = 7; // Threshold for switching between "auto" and "pixelated" rendering
const pixeliseChanged = (prev: number, next: number) => prev < PIXELISE_THRESHOLD !== next < PIXELISE_THRESHOLD;

// ==========================================
export const ColorMapSchema = {
  ...BaseLayer2DSchema,
  image: imageField(),
};

export const ColorMapLayer = memoLayer<typeof ColorMapSchema>(
  ({ model, pixelSize }) => (
    <image
      href={model.image.data}
      x={-0.5}
      y={-0.5}
      width={model.image.height}
      height={model.image.width}
      style={{ imageRendering: pixelSize < PIXELISE_THRESHOLD ? "auto" : "pixelated" }}
    />
  ),
  {
    name: "ColorMapLayer",
    rerenderOnPixelSizeChange: pixeliseChanged,
  },
);

// ==========================================
export const LabelMapSchema = {
  ...BaseLayer2DSchema,
  map: labelMapField(),
  colors: fieldDiscreteColorScale(),
};

export const LabelMapLayer = memoLayer<typeof LabelMapSchema>(
  ({ model, pixelSize }) => {
    const { data: href } = useAsyncValue(
      () => (model.map.data ? model.map.colorize(model.colors) : Promise.resolve("")),
      [model.map, model.colors],
      "",
    );

    if (!href) return null;
    return (
      <image
        href={href}
        x={-0.5}
        y={-0.5}
        width={model.map.height}
        height={model.map.width}
        style={{ imageRendering: pixelSize < PIXELISE_THRESHOLD ? "auto" : "pixelated" }}
      />
    );
  },
  { name: "LabelMapLayer", rerenderOnPixelSizeChange: pixeliseChanged },
);
