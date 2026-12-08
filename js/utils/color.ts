import * as d3 from "d3";

export type HexColor = `#${string}`;
export type RGBATuple = readonly [number, number, number, number];
export type ColorLike = Color | HexColor | string | readonly [number, number, number, number?];

/**
 * Immutable 8-bit RGBA color storing channels as [r, g, b, a] in.
 */
export class Color {
  public readonly rgba: RGBATuple;

  constructor(r: number, g: number, b: number, a: number = 255) {
    this.rgba = [Color.clampByte(r), Color.clampByte(g), Color.clampByte(b), Color.clampByte(a)];
  }

  get r(): number {
    return this.rgba[0];
  }

  get g(): number {
    return this.rgba[1];
  }

  get b(): number {
    return this.rgba[2];
  }

  get a(): number {
    return this.rgba[3];
  }

  get luminance(): number {
    // Calculate relative luminance using the Rec. 709 formula
    const [r, g, b] = this.rgba.map((c) => {
      const cNorm = c / 255;
      return cNorm <= 0.03928 ? cNorm / 12.92 : Math.pow((cNorm + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  isDark(threshold: number = 0.45): boolean {
    return this.luminance < threshold;
  }

  private static clampByte(value: number): number {
    return Math.min(255, Math.max(0, Math.round(value)));
  }

  lighten(factor: number = 0.2): Color {
    const lightenChannel = (c: number) => Color.clampByte(c + (255 - c) * factor);
    return new Color(lightenChannel(this.r), lightenChannel(this.g), lightenChannel(this.b), this.a);
  }

  darken(factor: number = 0.2): Color {
    const darkenChannel = (c: number) => Color.clampByte(c * (1 - factor));
    return new Color(darkenChannel(this.r), darkenChannel(this.g), darkenChannel(this.b), this.a);
  }

  /**
   * Parse a Color, HEX string (#rgb, #rgba, #rrggbb, #rrggbbaa), CSS color name, or RGB/RGBA tuple.
   */
  static from(value: ColorLike): Color {
    if (value instanceof Color) {
      return value;
    }

    if (Array.isArray(value)) {
      if (value.length === 3) {
        return new Color(value[0], value[1], value[2], 255);
      }
      if (value.length === 4) {
        return new Color(value[0], value[1], value[2], value[3]);
      }
      throw new Error(`Invalid color tuple length: expected 3 or 4, got ${value.length}`);
    }

    if (typeof value === "string") {
      const clean = value.trim();
      if (clean.startsWith("#")) {
        return Color.fromHex(clean);
      }
      // Fallback to d3.color for named CSS colors (e.g., "red", "steelblue") or rgb()/hsl() strings
      const parsed = d3.color(clean);
      if (parsed) {
        const rgb = parsed.rgb();
        return new Color(rgb.r, rgb.g, rgb.b, Math.round(rgb.opacity * 255));
      }
      throw new Error(`Invalid color string: "${value}"`);
    }

    throw new Error(`Unsupported color specification: ${String(value)}`);
  }

  /**
   * Parse a HEX string (#rgb, #rgba, #rrggbb, #rrggbbaa) into a Color instance.
   */
  static fromHex(hex: string): Color {
    const clean = hex.trim().replace(/^#/, "");
    if (clean.length === 3 || clean.length === 4) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      const a = clean.length === 4 ? parseInt(clean[3] + clean[3], 16) : 255;
      return new Color(r, g, b, a);
    }
    if (clean.length === 6 || clean.length === 8) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) : 255;
      return new Color(r, g, b, a);
    }
    throw new Error(`Invalid HEX color: "${hex}"`);
  }

  /**
   * Serialize to HEX string (#rrggbb if opaque, #rrggbbaa otherwise).
   */
  toHex(): HexColor {
    const hexByte = (n: number) => n.toString(16).padStart(2, "0");
    const rgbHex = `#${hexByte(this.r)}${hexByte(this.g)}${hexByte(this.b)}`;
    return (this.a === 255 ? rgbHex : `${rgbHex}${hexByte(this.a)}`) as HexColor;
  }

  /**
   * Serialize directly to HEX string when JSON.stringify is called.
   */
  toJSON(): HexColor {
    return this.toHex();
  }

  /**
   * Return the color as a 32-bit unsigned integer in ABGR format (Little-Endian).
   * This is directly compatible with a Uint32Array in ImageData.
   */
  toUint32(): number {
    return ((this.a << 24) | (this.b << 16) | (this.g << 8) | this.r) >>> 0;
  }

  toString(): string {
    return this.toHex();
  }

  assignAt(i: number, imgDataArray: ImageDataArray) {
    imgDataArray[i] = this.r;
    imgDataArray[i + 1] = this.g;
    imgDataArray[i + 2] = this.b;
    imgDataArray[i + 3] = this.a;
  }
}

export type DiscreteColorScaleLayerJSON<K extends string | number = string | number> = [string, [K, HexColor][]];
export type DiscreteColorScaleJSON<K extends string | number = string | number> = [
  HexColor[],
  DiscreteColorScaleLayerJSON<K>[],
];

export class DiscreteColorScale<K extends string | number = string | number> {
  private palette: Color[];
  private colorMaps: Array<{ name: string; map: Map<K, Color> }>;
  private ordinalScale: d3.ScaleOrdinal<K, Color, never>;

  constructor(
    palette: Iterable<ColorLike> = [],
    mappings: Iterable<{ name: string; mapping: Map<K, Color> } | [string, Iterable<[K, ColorLike]>]> = [],
  ) {
    this.palette = Array.from(palette, (c) => Color.from(c));
    this.colorMaps = Array.from(mappings, (entry) =>
      Array.isArray(entry)
        ? { name: entry[0], map: new Map<K, Color>(Array.from(entry[1], ([k, c]) => [k, Color.from(c)])) }
        : { name: entry.name, map: entry.mapping },
    );

    this.ordinalScale = d3.scaleOrdinal<K, Color, never>().range(this.palette);
  }

  static fromJSON<K extends string | number = string | number>(
    data: DiscreteColorScaleJSON<K> | string,
  ): DiscreteColorScale<K> {
    const parsed: DiscreteColorScaleJSON<K> = typeof data === "string" ? JSON.parse(data) : data;

    if (!Array.isArray(parsed) || parsed.length !== 2) {
      throw new Error("Invalid DiscreteColorScale JSON format: expected [palette, layers].");
    }

    const [palette, layers] = parsed;
    return new DiscreteColorScale<K>(palette, layers);
  }

  toJSON(): DiscreteColorScaleJSON<K> {
    return [
      this.palette.map((c) => c.toHex()),
      this.colorMaps.map(({ name, map }) => [name, Array.from(map.entries(), ([k, c]) => [k, c.toHex()])]),
    ];
  }

  push(name: string, entries: Iterable<[K, ColorLike]>): this {
    this.colorMaps = this.colorMaps.filter((layer) => layer.name !== name);
    this.colorMaps.push({
      name,
      map: new Map<K, Color>(Array.from(entries, ([k, c]) => [k, Color.from(c)])),
    });
    return this;
  }

  pop(name?: string): Map<K, Color> | undefined {
    if (name === undefined) {
      return this.colorMaps.pop()?.map;
    }
    for (let i = this.colorMaps.length - 1; i >= 0; i--) {
      if (this.colorMaps[i].name === name) {
        const [removed] = this.colorMaps.splice(i, 1);
        return removed.map;
      }
    }
    return undefined;
  }

  get(key: K): Color {
    for (let i = this.colorMaps.length - 1; i >= 0; i--) {
      const explicit = this.colorMaps[i].map.get(key);
      if (explicit !== undefined) {
        return explicit;
      }
    }

    if (this.palette.length === 0) {
      throw new Error(`Key "${String(key)}" not found in any colormap layer and fallback palette is empty.`);
    }

    return this.ordinalScale(key);
  }

  set(key: K, color: ColorLike): this {
    const c = Color.from(color);
    const top = this.colorMaps[this.colorMaps.length - 1];
    if (top && top.name === "default") {
      top.map.set(key, c);
    } else {
      this.colorMaps.push({ name: "default", map: new Map([[key, c]]) });
    }
    return this;
  }

  toLUT32(length: number): Uint32Array {
    const lut = new Uint32Array(length);
    for (let i = 0; i < length; i++) lut[i] = this.get(i as unknown as K).toUint32();
    return lut;
  }
}

export function linearChromaticScale(colorStops: { [key: number]: string }) {
  // 1. Sort entries by stop value ascending to ensure monotonic mapping
  const sortedEntries = Object.entries(colorStops)
    .map(([stop, color]) => [Number(stop), color] as [number, string])
    .sort((a, b) => a[0] - b[0]);

  if (sortedEntries.length < 2) {
    throw new Error("linearChromaticScale requires at least two color stops.");
  }

  const stops = sortedEntries.map(([stop]) => stop);
  const colors = sortedEntries.map(([, color]) => color);

  // 2. Normalize custom stops to a [0, 1] range relative to the min/max stops
  const minStop = stops[0];
  const maxStop = stops[stops.length - 1];
  const stopSpan = maxStop - minStop || 1;
  const normalizedStops = stops.map((s) => (s - minStop) / stopSpan);

  // 3. Create the uniform B-spline interpolator and piecewise stop mapper
  const basisInterpolator = d3.interpolateRgbBasis(colors);
  const uniformPositions = colors.map((_, i) => i / (colors.length - 1));

  const stopMapper = d3.scaleLinear<number, number>().domain(normalizedStops).range(uniformPositions).clamp(true);

  // 4. Return the sequential scale mapped to your target domain
  return d3.scaleSequential((t: number) => basisInterpolator(stopMapper(t)));
}
