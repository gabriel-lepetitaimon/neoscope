import { Color, DiscreteColorScale, DiscreteColorScaleLayerJSON, HexColor } from "../utils/color";
import {
  asRect,
  asTransformMatrix,
  Point,
  Rect,
  RectLike,
  TransformMatrix,
  TransformMatrixLike,
} from "../utils/geometry";
import { field, FieldDef, jsonDeserializer, subModel } from "./neoscopeStore";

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

export interface NamedColorMap<K extends string | number = string | number> {
  name: string;
  mapping: Map<K, Color>;
}

export function fieldDiscreteColorScale(defaultPalette: HexColor[] = []) {
  return subModel({
    palette: field<Color[]>(() => defaultPalette.map((c) => Color.from(c)), {
      serialize: (colors) => colors.map((c) => c.toHex()),
      deserialize: jsonDeserializer((raw: HexColor[]) => raw.map((c) => Color.from(c))),
    }),
    mappings: field<NamedColorMap[]>([], {
      serialize: (layers) =>
        layers.map(({ name, mapping }) => [name, Array.from(mapping.entries(), ([k, c]) => [k, c.toHex()])]),
      deserialize: jsonDeserializer((raw: DiscreteColorScaleLayerJSON[]) =>
        raw.map(([name, entries]) => ({
          name,
          mapping: new Map(entries.map(([k, hex]) => [k, Color.from(hex)])),
        })),
      ),
    }),
  });
}
