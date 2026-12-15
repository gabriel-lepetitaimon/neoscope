import * as React from "react";
import { Image, Tags } from "lucide-react";
import { cachedField, field, useCache } from "../framework-glue/base";
import { ImageStr, LabelMap, parseImageString, useColorizedLabelMap } from "../utils/image";
import { BaseLayer2DSchema, isParamVisible, registerLayerType } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";
import { Point, Rect } from "../utils/geometry";
import { DiscreteColorScale } from "../utils/color";
import { Slider } from "../components/Slider";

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

export const ColorMapLayer = registerLayerType<typeof ColorMapSchema>(
  "ColorMap",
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
    icon: <Image size={14} />,
    rerenderOnPixelSizeChange: pixeliseChanged,
    useBbox: (model) => {
      const [image] = useCache(model.image);
      if (image.width <= 0 || image.height <= 0) return Rect.EMPTY;
      return new Rect(new Point(-0.5, -0.5), new Point(image.height - 0.5, image.width - 0.5));
    },
    paramPanel: ({ model, update, holdSync, hiddenParameters }) => {
      if (!isParamVisible(hiddenParameters, "brightness")) return null;
      return (
        <div className="neoscope-inspector-row">
          <label className="neoscope-inspector-label">Brightness</label>
          <Slider
            value={model.brightness}
            min={0}
            max={3}
            step={0.05}
            onInteractionStart={holdSync}
            onChange={(v) => update({ brightness: v })}
          />
          <span className="neoscope-inspector-value">{model.brightness.toFixed(2)}</span>
        </div>
      );
    },
  },
);
// ==========================================
export const LabelMapSchema = {
  ...BaseLayer2DSchema,
  map: labelMapField(),
  colors: fieldDiscreteColorScale(),
};

export const LabelMapLayer = registerLayerType<typeof LabelMapSchema>(
  "LabelMap",
  ({ model, pixelSize }) => {
    const [map] = useCache(model.map);
    const colorScale = React.useMemo(
      () => new DiscreteColorScale(model.colors.palette, model.colors.mappings),
      [model.colors.palette, model.colors.mappings],
    );
    const data = useColorizedLabelMap(map, colorScale);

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
    icon: <Tags size={14} />,
    rerenderOnPixelSizeChange: pixeliseChanged,
    useBbox: (model) => {
      const [map] = useCache(model.map);
      if (map.width <= 0 || map.height <= 0) return Rect.EMPTY;
      return new Rect(new Point(-0.5, -0.5), new Point(map.height - 0.5, map.width - 0.5));
    },
  },
);
