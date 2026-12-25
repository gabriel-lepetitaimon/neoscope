import * as React from "react";
import { Point, PointTuple, ORIGIN, Rect } from "./geometry";
import { field } from "../framework-glue/neoscopeStore";

export type BezierCubicTuple = [PointTuple, PointTuple, PointTuple, PointTuple];
export type BSplineTuple = BezierCubicTuple[];

/*********************************************************
 *     === BezierCubic ===
 *********************************************************/
export class BezierCubic {
  constructor(
    public p0: Point,
    public c0: Point,
    public c1: Point,
    public p1: Point,
  ) {}

  static fromTuple([p0, c0, c1, p1]: BezierCubicTuple): BezierCubic {
    return new BezierCubic(
      new Point(p0[0], p0[1]),
      new Point(c0[0], c0[1]),
      new Point(c1[0], c1[1]),
      new Point(p1[0], p1[1]),
    );
  }

  hasNaN(): boolean {
    return this.p0.hasNaN() || this.c0.hasNaN() || this.c1.hasNaN() || this.p1.hasNaN();
  }

  bbox(): Rect {
    if (this.hasNaN()) return Rect.EMPTY;
    return Rect.bbox([this.p0, this.c0, this.c1, this.p1]);
  }

  /** Evaluate the position along the cubic Bezier curve for t in [0, 1]. */
  evaluate(t: number): Point {
    const invT = 1 - t;
    const w0 = invT * invT * invT;
    const w1 = 3 * invT * invT * t;
    const w2 = 3 * invT * t * t;
    const w3 = t * t * t;
    return new Point(
      w0 * this.p0.y + w1 * this.c0.y + w2 * this.c1.y + w3 * this.p1.y,
      w0 * this.p0.x + w1 * this.c0.x + w2 * this.c1.x + w3 * this.p1.x,
    );
  }

  /** Evaluate the tangent along the cubic Bezier curve for t in [0, 1]. */
  evaluateTangent(t: number, normalized = false): Point {
    const invT = 1 - t;
    const w0 = 3 * invT * invT;
    const w1 = 6 * invT * t;
    const w2 = 3 * t * t;
    const tan = new Point(
      w0 * (this.c0.y - this.p0.y) + w1 * (this.c1.y - this.c0.y) + w2 * (this.p1.y - this.c1.y),
      w0 * (this.c0.x - this.p0.x) + w1 * (this.c1.x - this.c0.x) + w2 * (this.p1.x - this.c1.x),
    );
    if (normalized) {
      const n = tan.norm();
      return n > 0 ? tan.divide(n) : ORIGIN;
    }
    return tan;
  }

  /** Compute the arc length (using either a fast upper-bound approximation or discrete integration). */
  arcLength(fastUpperBound = false): number {
    const fastLen =
      (this.p0.subtract(this.p1).norm() +
        this.c0.subtract(this.p0).norm() +
        this.c1.subtract(this.c0).norm() +
        this.p1.subtract(this.c1).norm()) /
      2;

    if (fastUpperBound) return fastLen;

    const steps = Math.max(1, Math.floor(fastLen));
    let length = 0;
    let prev = this.p0;
    for (let i = 1; i <= steps; i++) {
      const curr = this.evaluate(i / steps);
      length += curr.subtract(prev).norm();
      prev = curr;
    }
    return length;
  }

  /** Convert this Bezier segment into an SVG path 'd' command (omitting leading 'M' when `includeMoveTo` is false). */
  toSvgPath(includeMoveTo = true): string {
    if (this.hasNaN()) return "";
    const prefix = includeMoveTo ? `M ${this.p0.x},${this.p0.y} ` : "";
    if (this.p0.equals(this.c0) && this.c1.equals(this.p1)) {
      return `${prefix}L ${this.p1.x},${this.p1.y}`;
    }
    return `${prefix}C ${this.c0.x},${this.c0.y} ${this.c1.x},${this.c1.y} ${this.p1.x},${this.p1.y}`;
  }
}

/*********************************************************
 *     === BSpline ===
 *********************************************************/
export interface BSplineRenderOptions {
  keyPrefix?: string;
  stroke?: string;
  style?: React.CSSProperties;
  className?: string;
  arrow?: {
    relativePos?: number;
    direction?: "forward" | "reverse";
    size?: number;
    strokeWidth?: number;
  };
  ignoreDashArrays?: boolean;
}

export interface RenderOnCurveOptions {
  /** Whether to orient the shape along the local curve tangent ("forward" or "reverse"), or keep its default orientation ("none"). */
  orientation?: "forward" | "reverse" | "none";
  /** Target screen size in pixels (scaled inversely with `--pixelSize`). */
  size?: number;
  /** Screen stroke width in pixels (compensated against `size` scaling). */
  strokeWidth?: number;
  key?: string;
  stroke?: string;
  fill?: string;
  style?: React.CSSProperties;
}

export type DashRun = [number[], string | undefined];

export class BSpline {
  public readonly dasharrays: DashRun[];

  constructor(
    public readonly segments: BezierCubic[] = [],
    segmentDasharrays: (number[] | string | undefined)[] = [],
  ) {
    this.dasharrays = [];
    if (segments.length === 0) return;

    let currentIndices: number[] = [];
    let currentDash: string | undefined = BSpline.formatDasharray(segmentDasharrays[0]);

    for (let i = 0; i < segments.length; i++) {
      const segDash = BSpline.formatDasharray(segmentDasharrays[i]);
      if (currentIndices.length > 0 && segDash !== currentDash) {
        this.dasharrays.push([currentIndices, currentDash]);
        currentIndices = [];
        currentDash = segDash;
      }
      currentIndices.push(i);
    }

    if (currentIndices.length > 0) {
      this.dasharrays.push([currentIndices, currentDash]);
    }
  }

  get length(): number {
    return this.segments.length;
  }

  private static formatDasharray(dash?: number[] | string): string | undefined {
    if (!dash || dash === "none") return undefined;
    const values = Array.isArray(dash)
      ? dash
      : dash
          .trim()
          .split(/[\s,]+/)
          .map(Number)
          .filter((n) => !Number.isNaN(n));
    return values.length > 0 ? values.map((v) => `calc(${v}px  * var(--uiScale))`).join(" ") : undefined;
  }

  /**
   * Deserialize a serialized edge path from `edges.paths[i]`:
   * - either a raw BSplineTuple: `[[p0, c0, c1, p1], ...]`
   * - or a sequence of `[BSplineTuple, dashStr]` pairs: `[[[[p0, c0, c1, p1], ...], "5 2"], ...]`
   */
  static deserialize(raw: any): BSpline {
    if (!Array.isArray(raw) || raw.length === 0) {
      return new BSpline();
    }

    if (Array.isArray(raw[0]) && raw[0].length === 2 && typeof raw[0][1] === "string") {
      const segments: BezierCubic[] = [];
      const segmentDasharrays: (string | undefined)[] = [];

      for (const [subSpline, dashStr] of raw as [BSplineTuple, string][]) {
        for (const bcTuple of subSpline) {
          segments.push(BezierCubic.fromTuple(bcTuple));
          segmentDasharrays.push(dashStr);
        }
      }
      return new BSpline(segments, segmentDasharrays);
    }

    const segments = (raw as BSplineTuple).map((bcTuple) => BezierCubic.fromTuple(bcTuple));
    return new BSpline(segments);
  }

  /** Deserialize the full `edges.paths` list into `BSpline[] | null`. */
  static deserializeList(raw: any[] | null): BSpline[] | null {
    if (!raw) return null;
    return raw.map((item) => BSpline.deserialize(item));
  }

  /** Build a piecewise-linear BSpline from a sequence of points (`Point` or `[y, x]` tuples). */
  static fromPolyline(points: (Point | PointTuple)[]): BSpline {
    if (points.length < 2) return new BSpline();

    const pts = points.map((p) => (Array.isArray(p) ? new Point(p[0], p[1]) : p));
    const segments: BezierCubic[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      segments.push(new BezierCubic(a, a, b, b));
    }
    return new BSpline(segments);
  }

  /** Render SVG <path> elements, merging consecutive segments that share the same dasharray. */
  renderPaths({
    keyPrefix = "bspline",
    stroke,
    className,
    style,
    arrow,
    ignoreDashArrays = false,
  }: BSplineRenderOptions = {}): React.ReactNode[] {
    const elements: React.ReactNode[] = [];

    const dashGroups = ignoreDashArrays ? [[this.segments.map((_, i) => i), undefined]] : this.dasharrays;

    dashGroups.forEach(([indices, dash], groupIdx) => {
      const commands: string[] = [];
      let prevEnd: Point | null = null;
      if (!indices) return;

      for (const idx of indices) {
        const seg = this.segments[idx];
        if (!seg || seg.hasNaN()) continue;
        const isContiguous = prevEnd !== null && prevEnd.equals(seg.p0);
        commands.push(seg.toSvgPath(!isContiguous));
        prevEnd = seg.p1;
      }

      if (commands.length > 0) {
        elements.push(
          React.createElement("path", {
            key: `${keyPrefix}-seg-${groupIdx}`,
            d: commands.join(" "),
            fill: "none",
            stroke,
            className,
            style: {
              ...style,
              ...(dash !== undefined ? { strokeDasharray: dash } : {}),
            },
          }),
        );
      }
    });

    if (arrow) {
      const arrowEl = this.renderArrow(arrow.relativePos ?? 0.5, {
        direction: arrow.direction ?? "forward",
        size: arrow.size ?? 7,
        strokeWidth: arrow.strokeWidth,
        key: `${keyPrefix}-arrow`,
        stroke,
        style,
      });
      if (arrowEl) elements.push(arrowEl);
    }

    return elements;
  }
  hasNaN(): boolean {
    return this.segments.some((seg) => seg.hasNaN());
  }

  bbox(): Rect {
    if (this.hasNaN()) return Rect.EMPTY;
    let bbox = Rect.EMPTY;
    for (const sp of this.segments) if (sp) bbox = bbox.union(sp.bbox());
    return bbox;
  }

  arcLength(fastUpperBound: boolean = true): number {
    return this.segments.reduce((sum, seg) => sum + seg.arcLength(fastUpperBound), 0);
  }

  /** Evaluate the position along the BSpline for u in [0, segments.length]. */
  evaluate(u: number): Point {
    if (this.segments.length === 0) {
      return new Point(Number.NaN, Number.NaN);
    }
    const curveId = Math.max(0, Math.min(this.segments.length - 1, Math.floor(u)));
    const localT = u - curveId;
    return this.segments[curveId].evaluate(localT);
  }

  /** Evaluate the tangent along the BSpline for u in [0, segments.length]. */
  evaluateTangent(u: number, normalized = false): Point {
    if (this.segments.length === 0) {
      return new Point(Number.NaN, Number.NaN);
    }
    const curveId = Math.max(0, Math.min(this.segments.length - 1, Math.floor(u)));
    const localT = u - curveId;
    return this.segments[curveId].evaluateTangent(localT, normalized);
  }

  /** Convert a relative arc-length position pos in [0, 1] to the global parameter u in [0, segments.length]. */
  relativePosToT(pos: number, fastApproximation = false): number {
    const n = this.segments.length;
    if (n === 0) return Number.NaN;

    const cumLengths: number[] = [0];
    let total = 0;
    for (const seg of this.segments) {
      total += seg.arcLength(fastApproximation);
      cumLengths.push(total);
    }

    if (total === 0) return Math.max(0, Math.min(n, pos * n));

    for (let i = 0; i < n; i++) cumLengths[i] /= total;
    cumLengths[n] = 1;

    const clampedPos = Math.max(0, Math.min(1, pos));
    let curveId = n - 1;
    for (let i = 0; i < n; i++) {
      if (clampedPos <= cumLengths[i + 1]) {
        curveId = i;
        break;
      }
    }

    const start = cumLengths[curveId];
    const end = cumLengths[curveId + 1];
    return curveId + (clampedPos - start) / (end - start + 1e-10);
  }

  midPoint(): Point | null {
    if (this.segments.length === 0) return null;
    const midU = this.relativePosToT(0.5);
    return this.evaluate(midU);
  }

  /**
   * Place an arbitrary SVG shape (either a `<path>` `d` string or a custom `React.ReactNode` centered at `(0, 0)`)
   * at the given relative arc-length position `pos` along the curve, optionally aligned with the local tangent
   * and scaled in screen pixels via `--pixelSize`.
   */
  renderOnCurve(
    shape: string | React.ReactNode,
    pos = 0.5,
    {
      orientation = "forward",
      size = 7,
      strokeWidth,
      key = "on-curve",
      stroke,
      fill = "none",
      style,
    }: RenderOnCurveOptions = {},
  ): React.ReactNode {
    if (this.segments.length === 0) return null;

    const u = this.relativePosToT(pos);
    const point = this.evaluate(u);

    let rotationTransform = "";
    if (orientation !== "none") {
      let tan = this.evaluateTangent(u);
      if (orientation === "reverse") tan = tan.neg();
      const angleDeg = (Math.atan2(tan.y, tan.x) * 180) / Math.PI;
      rotationTransform = ` rotate(${angleDeg}deg)`;
    }

    const computedStyle: React.CSSProperties = {
      ...style,
      transform: `translate(${point.x}px, ${point.y}px)${rotationTransform} scale(calc(${size}  * var(--uiScale)))`,
      ...(strokeWidth !== undefined ? { strokeWidth: `calc(${strokeWidth}px / ${size})` } : {}),
    };

    if (typeof shape === "string")
      return React.createElement("path", { key, d: shape, fill, stroke, style: computedStyle });
    return React.createElement("g", { key, stroke, fill, style: computedStyle }, shape);
  }

  private static readonly ARROW_UNIT_PATH = `M ${(-Math.SQRT1_2).toFixed(4)},${(-Math.SQRT1_2).toFixed(4)} L 0,0 L ${(-Math.SQRT1_2).toFixed(4)},${Math.SQRT1_2.toFixed(4)}`;

  /** Render an SVG <path> chevron arrow at the given relative position `pos`. */
  renderArrow(
    pos = 0.5,
    {
      direction = "forward",
      size = 7,
      strokeWidth,
      key = "arrow",
      stroke,
      style,
    }: {
      direction?: "forward" | "reverse";
      size?: number;
      strokeWidth?: number;
      key?: string;
      stroke?: string;
      style?: React.CSSProperties;
    } = {},
  ): React.ReactNode {
    return this.renderOnCurve(BSpline.ARROW_UNIT_PATH, pos, {
      orientation: direction,
      size,
      strokeWidth,
      key,
      stroke,
      fill: "none",
      style,
    });
  }
}

export const fieldBSpline = () =>
  field<BSpline[] | null>(null, {
    deserialize: BSpline.deserializeList,
  });
