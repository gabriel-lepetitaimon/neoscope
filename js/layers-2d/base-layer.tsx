import * as React from "react";
import { field, InferModel } from "../framework-glue/base";
import { Property } from "csstype";
import { fieldRect, fieldTransformMatrix } from "../framework-glue/basic-fields";

// ==========================================
//   --- BASE LAYER 2D Schema ---
// ==========================================
export const BaseLayer2DSchema = {
  layer_type: field<string>(""),
  blend_mode: field<Property.MixBlendMode>("normal"),
  opacity: field(1.0),
  bbox: fieldRect(),
  transform: fieldTransformMatrix(),
  transform_origin: field<[number, number, "absolute" | "relative"]>([0, 0, "absolute"]),
  visibility: field(true),
  z_index: field(0),
};
export type BaseLayer2D = typeof BaseLayer2DSchema;

const BASE_LAYER_KEYS = new Set(Object.keys(BaseLayer2DSchema));

// ==========================================
//   --- BASE LAYER Memoization ---
// ==========================================
export interface MemoLayerOptions {
  name?: string;
  rerenderOnPixelSizeChange?: (prev: number, next: number) => boolean;
}

/**
 * A higher-order component that wraps a layer component and provides memoization based on the layer's model properties.
 * The memoization function compares the previous and next props of the component, and only re-renders if the pixelSize has changed or if any of the layer-specific properties have changed.
 *
 * @param Component - The layer component to be memoized. It should accept props of the form { model: InferModel<S>; pixelSize: number }.
 * @param name - An optional name for the memoized component. If provided, it will be used as the displayName of the memoized component for debugging purposes only.
 *
 */
export function memoLayer<S extends BaseLayer2D>(
  Component: React.ComponentType<{ model: InferModel<S>; pixelSize: number }>,
  options?: MemoLayerOptions,
) {
  const { name, rerenderOnPixelSizeChange = () => true } = options || {};
  if (name) {
    Object.defineProperty(Component, "name", { value: name });
  }

  const Memoized = React.memo(
    Component as unknown as React.ComponentType<{ model: InferModel<BaseLayer2D>; pixelSize: number }>,
    (prevProps, nextProps) => {
      // 1. If pixelSize has changed and the rerenderOnPixelSizeChange function returns true, we should re-render
      if (
        prevProps.pixelSize !== nextProps.pixelSize &&
        rerenderOnPixelSizeChange(prevProps.pixelSize, nextProps.pixelSize)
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
  );

  if (name) {
    Memoized.displayName = name;
  }

  return Memoized;
}
