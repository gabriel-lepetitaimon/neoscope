import * as React from "react";
import { cachedField, field, useCache } from "../framework-glue/base";
import { ImageStr, LabelMap, parseImageString } from "../utils/image";
import { BaseLayer2DSchema, memoLayer } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";
import { Point, Rect } from "../utils/geometry";
import { DiscreteColorScale } from "../utils/color";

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
  brightness: field<number>(1),
};

export const ColorMapLayer = memoLayer<typeof ColorMapSchema>(
  ({ model, pixelSize }) => {
    const [image] = useCache(model.image);
    return (
      <image
        href={image.data}
        x={-0.5}
        y={-0.5}
        width={image.width}
        height={image.height}
        style={{
          imageRendering: pixelSize < PIXELISE_THRESHOLD ? "auto" : "pixelated",
          filter: `brightness(${model.brightness})`,
        }}
      />
    );
  },
  {
    name: "ColorMapLayer",
    rerenderOnPixelSizeChange: pixeliseChanged,
    useBbox: (model) => {
      const [image] = useCache(model.image);
      if (image.width <= 0 || image.height <= 0) return Rect.EMPTY;
      return new Rect(new Point(-0.5, -0.5), new Point(image.height - 0.5, image.width - 0.5));
    },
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
    const colorScale = React.useMemo(
      () => new DiscreteColorScale(model.colors.palette, model.colors.mappings),
      [model.colors.palette, model.colors.mappings],
    );
    const data = map.useColorScale(colorScale);

    if (!data) return null;
    return (
      <image
        href={data}
        x={-0.5}
        y={-0.5}
        width={map.width}
        height={map.height}
        style={{ imageRendering: pixelSize < PIXELISE_THRESHOLD ? "auto" : "pixelated" }}
      />
    );
  },
  {
    name: "LabelMapLayer",
    rerenderOnPixelSizeChange: pixeliseChanged,
    useBbox: (model) => {
      const [map] = useCache(model.map);
      if (map.width <= 0 || map.height <= 0) return Rect.EMPTY;
      return new Rect(new Point(-0.5, -0.5), new Point(map.height - 0.5, map.width - 0.5));
    },
  },
);
