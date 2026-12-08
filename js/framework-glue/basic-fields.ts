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

type RawColorEntries = Record<string, HexColor> | [string | number, HexColor][];
type RawColorLayer = [string, RawColorEntries];

function parseColorMapKey(key: string | number): string | number {
  if (typeof key === "number") return key;
  const trimmed = key.trim();
  if (trimmed === "") return key;
  const num = Number(trimmed);
  return Number.isNaN(num) ? key : num;
}

function deserializeColorMap(entries: RawColorEntries): Map<string | number, Color> {
  const pairs = Array.isArray(entries) ? entries : Object.entries(entries);
  return new Map(pairs.map(([k, hex]) => [parseColorMapKey(k), Color.from(hex)]));
}

function serializeColorMap(mapping: Map<string | number, Color>): [string | number, HexColor][] {
  return Array.from(mapping.entries(), ([k, color]) => [k, color.toHex()]);
}

export function fieldDiscreteColorScale(defaultPalette: HexColor[] = []) {
  return subModel({
    palette: field<Color[]>(() => defaultPalette.map((c) => Color.from(c)), {
      serialize: (colors) => colors.map((c) => c.toHex()),
      deserialize: jsonDeserializer((raw: HexColor[]) => raw.map((c) => Color.from(c))),
    }),
    mappings: field<NamedColorMap[]>([], {
      serialize: (layers) => layers.map(({ name, mapping }) => [name, serializeColorMap(mapping)]),
      deserialize: jsonDeserializer((raw: RawColorLayer[]) =>
        raw.map(([name, entries]) => ({ name, mapping: deserializeColorMap(entries) })),
      ),
    }),
  });
}
