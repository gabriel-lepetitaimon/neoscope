import { DiscreteColorScale } from "../utils/color";
import {
  asRect,
  asTransformMatrix,
  Point,
  Rect,
  RectLike,
  TransformMatrix,
  TransformMatrixLike,
} from "../utils/geometry";
import { field, FieldDef, jsonDeserializer } from "./neoscopeStore";

export function fieldRect(
  defaultValue: Rect | (() => Rect) = () => new Rect(new Point(0, 0), new Point(0, 0)),
): FieldDef<Rect> {
  return field<Rect>(defaultValue, {
    serialize: (rect) => rect?.toTuple() || null,
    deserialize: jsonDeserializer((tuple: [[number, number], [number, number]] | null) => {
      if (tuple == null) return typeof defaultValue === "function" ? (defaultValue as () => Rect)() : defaultValue;
      return new Rect(new Point(tuple[0][0], tuple[0][1]), new Point(tuple[1][0], tuple[1][1]));
    }),
  });
}

export function fieldRectOrNull(defaultValue: Rect | null | (() => Rect | null) = null): FieldDef<Rect | null> {
  return field<Rect | null>(defaultValue, {
    serialize: (rect) => rect?.toTuple() || null,
    deserialize: jsonDeserializer((tuple: [[number, number], [number, number]] | null) =>
      tuple ? new Rect(new Point(tuple[0][0], tuple[0][1]), new Point(tuple[1][0], tuple[1][1])) : null,
    ),
  });
}

export function fieldTransformOrRect(
  defaultValue: TransformMatrix | Rect | (() => TransformMatrix | Rect) = TransformMatrix.identity,
): FieldDef<TransformMatrix | Rect> {
  return field<TransformMatrix | Rect>(defaultValue, {
    serialize: (val) => (val instanceof Rect ? [val.topLeft, val.bottomRight] : val.toYXMatrix()),
    deserialize: jsonDeserializer((json) => {
      if (Array.isArray(json) && json.length === 2 && Array.isArray(json[0]) && json[0].length === 2) {
        return asRect(json as RectLike);
      }
      if (typeof json === "object" && json !== null && ("topLeft" in json || "top" in json || "width" in json)) {
        return asRect(json as RectLike);
      }
      return asTransformMatrix(json as TransformMatrixLike);
    }),
  });
}

export function fieldDiscreteColorScale(defaultValue?: DiscreteColorScale | (() => DiscreteColorScale)) {
  return field<DiscreteColorScale>(defaultValue || (() => new DiscreteColorScale()), {
    serialize: (scale) => scale.toJSON(),
    deserialize: jsonDeserializer((json) => DiscreteColorScale.fromJSON(json)),
  });
}
