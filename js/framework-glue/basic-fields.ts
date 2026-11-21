import { DiscreteColorScale } from "../utils/color";
import { asTransformMatrix, Point, Rect, TransformMatrix } from "../utils/geometry";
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

export function fieldTransformMatrix(
  defaultValue: TransformMatrix | (() => TransformMatrix) = TransformMatrix.identity,
): FieldDef<TransformMatrix> {
  return field<TransformMatrix>(defaultValue, {
    serialize: (matrix) => matrix.toArray(),
    deserialize: jsonDeserializer((json) => asTransformMatrix(json)),
  });
}

export function fieldDiscreteColorScale(defaultValue?: DiscreteColorScale | (() => DiscreteColorScale)) {
  return field<DiscreteColorScale>(defaultValue || (() => new DiscreteColorScale()), {
    serialize: (scale) => scale.toJSON(),
    deserialize: jsonDeserializer((json) => DiscreteColorScale.fromJSON(json)),
  });
}
