import * as React from "react";
import { field, InferModel } from "../framework-glue/base";
import { Property } from "csstype";
import { fieldTransformOrRect } from "../framework-glue/basic-fields";
import { Rect } from "../utils/geometry";
import { privateField, StoreBySchema } from "../framework-glue/neoscopeStore";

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
//   --- BASE LAYER Memoization ---
// ==========================================
export interface LayerComponent<S extends BaseLayer2D = BaseLayer2D> extends React.NamedExoticComponent<{
  model: InferModel<S>;
  pixelSize: number;
  store: StoreBySchema<S>;
}> {
  useBbox: (model: InferModel<S>) => Rect;
  rerenderOnPixelSizeChange: (prev: number, next: number, model: InferModel<S>) => boolean;
}

export interface MemoLayerOptions<S extends BaseLayer2D> {
  name?: string;
  useBbox: (model: InferModel<S>) => Rect;
  rerenderOnPixelSizeChange?: (prev: number, next: number, model: InferModel<S>) => boolean;
}

export function memoLayer<S extends BaseLayer2D>(
  Component: React.ComponentType<{ model: InferModel<S>; store: StoreBySchema<S>; pixelSize: number }>,
  options: MemoLayerOptions<S>,
): LayerComponent<S> {
  const { name, useBbox, rerenderOnPixelSizeChange = () => true } = options;
  if (name) {
    Object.defineProperty(Component, "name", { value: name });
  }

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

  if (name) Memoized.displayName = name;

  Memoized.useBbox = useBbox;
  Memoized.rerenderOnPixelSizeChange = rerenderOnPixelSizeChange;

  return Memoized;
}
