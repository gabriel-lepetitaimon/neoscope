import * as React from "react";
import { cachedField, useCache } from "../framework-glue/base";
import { ImageStr, LabelMap, parseImageString } from "../utils/image";
import { BaseLayer2DSchema, memoLayer } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";

function imageField() {
  return cachedField<ImageStr>(() => ({ width: 0, height: 0, data: "" }), {
    deserialize: (bytes) => parseImageString(bytes),
  });
}

function labelMapField() {
  return cachedField<LabelMap>(() => new LabelMap(), {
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
  ({ model, pixelSize }) => {
    const [image] = useCache(model.image);
    return (
      <image
        href={image.data}
        x={-0.5}
        y={-0.5}
        width={image.height}
        height={image.width}
        style={{ imageRendering: pixelSize < PIXELISE_THRESHOLD ? "auto" : "pixelated" }}
      />
    );
  },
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
    const [map] = useCache(model.map);
    const data = map.useColorScale(model.colors);

    if (!data) return null;
    return (
      <image
        href={data}
        x={-0.5}
        y={-0.5}
        width={map.height}
        height={map.width}
        style={{ imageRendering: pixelSize < PIXELISE_THRESHOLD ? "auto" : "pixelated" }}
      />
    );
  },
  { name: "LabelMapLayer", rerenderOnPixelSizeChange: pixeliseChanged },
);
