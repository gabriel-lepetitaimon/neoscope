export type PointTuple = [number, number]; // [y, x]

/*********************************************************
 *     === Point ===
 *********************************************************/
export interface PointLike {
  y: number;
  x: number;
}

export class Point implements PointLike {
  constructor(
    public y = 0,
    public x = 0,
  ) {}

  static ORIGIN = Object.freeze(new Point(0, 0));

  add(fy: number, fx: number): Point;
  add(f: number | Point): Point;
  add(fy: number | Point, fx?: number): Point {
    if (fy instanceof Point) return new Point(this.y + fy.y, this.x + fy.x);
    if (fx !== undefined) return new Point(this.y + fy, this.x + fx);
    return new Point(this.y + fy, this.x + fy);
  }

  subtract(fy: number, fx: number): Point;
  subtract(f: number | Point): Point;
  subtract(fy: number | Point, fx?: number): Point {
    if (fy instanceof Point) return new Point(this.y - fy.y, this.x - fy.x);
    if (fx !== undefined) return new Point(this.y - fy, this.x - fx);
    return new Point(this.y - fy, this.x - fy);
  }

  divide(fy: number, fx: number): Point;
  divide(f: number | Point): Point;
  divide(fy: number | Point, fx?: number): Point {
    if (fy instanceof Point) return new Point(this.y / fy.y, this.x / fy.x);
    if (fx !== undefined) return new Point(this.y / fy, this.x / fx);
    return new Point(this.y / fy, this.x / fy);
  }

  multiply(fy: number, fx: number): Point;
  multiply(f: number | Point): Point;
  multiply(fy: number | Point, fx?: number): Point {
    if (fy instanceof Point) return new Point(this.y * fy.y, this.x * fy.x);
    if (fx !== undefined) return new Point(this.y * fy, this.x * fx);
    return new Point(this.y * fy, this.x * fy);
  }

  half(): Point {
    return new Point(this.y * 0.5, this.x * 0.5);
  }

  interpolate(to: Point, weight: number): Point {
    return new Point(this.y * (1 - weight) + to.y * weight, this.x * (1 - weight) + to.x * weight);
  }

  clip(r: Rect | Point): Point {
    if (r instanceof Point) {
      return new Point(Math.min(r.y, this.y), Math.min(r.x, this.x));
    } else {
      return new Point(
        Math.min(r.bottomRight.y, Math.max(r.topLeft.y, this.y)),
        Math.min(r.bottomRight.x, Math.max(r.topLeft.x, this.x)),
      );
    }
  }

  clip_norm(r: number): Point {
    const f = r / Math.max(this.norm(), r);
    return f < 1 ? this.multiply(f) : this;
  }

  in(r: Rect | Point, strict = false): boolean {
    if (r instanceof Point) {
      return strict ? this.y < r.y && this.x < r.x : this.y <= r.y && this.x <= r.x;
    }
    if (strict) {
      return r.topLeft.x < this.x && this.x < r.bottomRight.x && r.topLeft.y < this.y && this.y < r.bottomRight.y;
    } else {
      return r.topLeft.x <= this.x && this.x <= r.bottomRight.x && r.topLeft.y <= this.y && this.y <= r.bottomRight.y;
    }
  }

  round(): Point {
    return new Point(Math.round(this.y), Math.round(this.x));
  }

  floor(): Point {
    return new Point(Math.floor(this.y), Math.floor(this.x));
  }

  ceil(): Point {
    return new Point(Math.ceil(this.y), Math.ceil(this.x));
  }

  neg(): Point {
    return new Point(-this.y, -this.x);
  }

  inv(): Point {
    return new Point(1 / this.y, 1 / this.x);
  }

  abs(): Point {
    return new Point(Math.abs(this.y), Math.abs(this.x));
  }

  min(): number {
    return Math.min(this.x, this.y);
  }

  max(): number {
    return Math.max(this.x, this.y);
  }

  norm(): number {
    return Math.sqrt(this.x * this.x + this.y * this.y);
  }

  normalized(): Point {
    const n = this.norm();
    return n > 0 ? this.divide(n) : new Point(0, 0);
  }

  // Rotate the point by 90 degrees counter-clockwise n times (n can be negative for clockwise rotation)
  rot90(n: number = 1): Point {
    let x = this.x;
    let y = this.y;
    switch (n % 4) {
      case 1:
        return new Point(-x, y);
      case 2:
        return new Point(-y, -x);
      case 3:
        return new Point(x, -y);
      default:
        return new Point(y, x);
    }
  }

  hasNaN(): boolean {
    return Number.isNaN(this.y) || Number.isNaN(this.x);
  }

  hasZero() {
    return this.x === 0 || this.y === 0;
  }

  isZero() {
    return this.x === 0 && this.y === 0;
  }

  equals(p: Point): boolean {
    return this.x === p.x && this.y === p.y;
  }
}

export function asPoint(p: PointLike): Point {
  return new Point(p.y, p.x);
}
export function asPointOrNull(p: PointLike | null): Point | null {
  return p != null ? new Point(p.y, p.x) : null;
}

export const ORIGIN = Point.ORIGIN;

/*********************************************************
 *     === RECT ===
 *********************************************************/
export class Rect {
  topLeft: Point;
  bottomRight: Point;

  constructor(topLeft: Point, bottomRight: Point);
  constructor(bottomRight: Point);
  constructor(p1: Point, p2?: Point) {
    if (p2 !== undefined) {
      this.topLeft = p1 as Point;
      this.bottomRight = p2 as Point;
    } else {
      this.topLeft = ORIGIN;
      this.bottomRight = p1 as Point;
    }
  }

  static EMPTY = Object.freeze(
    new Rect(
      new Point(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY),
      new Point(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY),
    ),
  );

  static unitary(): Rect {
    return new Rect(new Point(1, 1));
  }

  static fromYX(y1: number, y2: number, x1: number, x2: number): Rect {
    return new Rect(new Point(Math.min(y1, y2), Math.min(x1, x2)), new Point(Math.max(y1, y2), Math.max(x1, x2)));
  }

  static fromXY(x1: number, x2: number, y1: number, y2: number): Rect {
    return new Rect(new Point(Math.min(y1, y2), Math.min(x1, x2)), new Point(Math.max(y1, y2), Math.max(x1, x2)));
  }

  static fromTuple(hwyx: number[]): Rect {
    let [h, w, y, x] = hwyx;
    if (w < 0) {
      x += w;
      w = -w;
    }
    if (h < 0) {
      y += h;
      h = -h;
    }
    return new Rect(new Point(y, x), new Point(y + h, x + w));
  }

  static bbox(points: Point[]): Rect {
    if (points.length === 0) return Rect.EMPTY;
    let minY = points[0].y;
    let minX = points[0].x;
    let maxY = points[0].y;
    let maxX = points[0].x;
    for (const p of points) {
      minY = Math.min(minY, p.y);
      minX = Math.min(minX, p.x);
      maxY = Math.max(maxY, p.y);
      maxX = Math.max(maxX, p.x);
    }
    return new Rect(new Point(minY, minX), new Point(maxY, maxX));
  }

  toTuple(): number[] {
    return [this.height, this.width, this.top, this.left];
  }

  static fromCenter(center: Point, size: Point): Rect {
    const halfSize = size.divide(2).abs();
    return new Rect(center.subtract(halfSize), center.add(halfSize));
  }

  static fromDOMRect(r: DOMRect): Rect {
    const rect = new Rect(new Point(r.top, r.left), new Point(r.bottom, r.right));
    return rect;
  }

  get top(): number {
    return this.topLeft.y;
  }

  get left(): number {
    return this.topLeft.x;
  }

  get right(): number {
    return this.bottomRight.x;
  }

  get bottom(): number {
    return this.bottomRight.y;
  }

  get width(): number {
    return this.bottomRight.x - this.topLeft.x;
  }

  get height(): number {
    return this.bottomRight.y - this.topLeft.y;
  }

  get size(): Point {
    return this.bottomRight.subtract(this.topLeft);
  }

  get center(): Point {
    return new Point((this.bottomRight.y + this.topLeft.y) / 2, (this.bottomRight.x + this.topLeft.x) / 2);
  }

  corners(): [Point, Point, Point, Point] {
    return [
      this.topLeft,
      new Point(this.topLeft.y, this.bottomRight.x),
      this.bottomRight,
      new Point(this.bottomRight.y, this.topLeft.x),
    ];
  }

  checkPositiveSize(): boolean {
    return this.width >= 0 && this.height >= 0;
  }

  isEmpty(): boolean {
    return this.width < 0 || this.height < 0 || isNaN(this.width) || isNaN(this.height);
  }

  translate(f: number | Point): Rect {
    return new Rect(this.topLeft.add(f), this.bottomRight.add(f));
  }

  scale(s: number | Point): Rect {
    return new Rect(this.topLeft.multiply(s), this.bottomRight.multiply(s));
  }

  in(r: Rect, strict = false): boolean {
    return this.topLeft.in(r, strict) && this.bottomRight.in(r, strict);
  }

  intersection(r: Rect): Rect {
    if (this.isEmpty() || r.isEmpty()) return Rect.EMPTY;
    return new Rect(this.topLeft.clip(r), this.bottomRight.clip(r));
  }

  equals(r: Rect): boolean {
    return (
      this.topLeft.x === r.topLeft.x &&
      this.topLeft.y === r.topLeft.y &&
      this.bottomRight.x === r.bottomRight.x &&
      this.bottomRight.y === r.bottomRight.y
    );
  }

  union(r: Rect | Point): Rect {
    if (r instanceof Point) {
      return this.union(Rect.fromXY(this.center.x, r.x, this.center.y, r.y));
    } else {
      if (this.isEmpty()) return r;
      if (r.isEmpty()) return this;
      return Rect.fromXY(
        Math.min(this.left, r.left),
        Math.max(this.right, r.right),
        Math.min(this.top, r.top),
        Math.max(this.bottom, r.bottom),
      );
    }
  }

  pad(padding: Rect | Point | number, outward = false): Rect {
    let resultingRect: Rect;
    if (padding instanceof Rect) {
      if (outward) {
        padding = new Rect(ORIGIN.subtract(padding.topLeft), ORIGIN.subtract(padding.bottomRight));
      }
      resultingRect = new Rect(this.topLeft.add(padding.topLeft), this.bottomRight.add(padding.bottomRight));
    } else {
      if (outward) {
        padding = ORIGIN.subtract(padding);
      }
      resultingRect = new Rect(this.topLeft.add(padding), this.bottomRight.subtract(padding));
    }
    if (resultingRect.checkPositiveSize()) {
      return resultingRect;
    } else {
      return Rect.fromCenter(resultingRect.center, ORIGIN);
    }
  }

  interpolate(to: Rect, weight: number): Rect {
    return new Rect(this.topLeft.interpolate(to.topLeft, weight), this.bottomRight.interpolate(to.bottomRight, weight));
  }

  relativeTo(r: Rect): Rect {
    return new Rect(
      this.topLeft.subtract(r.topLeft).divide(r.size),
      this.bottomRight.subtract(r.topLeft).divide(r.size),
    );
  }
}

export interface PointRectLike {
  topLeft: PointLike;
  bottomRight: PointLike;
}
export interface SideRectLike {
  top: number;
  left: number;
  bottom: number;
  right: number;
}
export interface SizeRectLike {
  width: number;
  height: number;
  y: number;
  x: number;
}

export type TupleLikeRect = [[number, number], [number, number]];

export type RectLike = PointRectLike | SideRectLike | SizeRectLike | TupleLikeRect | PointLike | Rect;

export function asRect(r: RectLike): Rect {
  if (r instanceof Rect) return r;
  if (Array.isArray(r)) {
    if (r.length === 2 && Array.isArray(r[0]) && Array.isArray(r[1]) && r[0].length === 2 && r[1].length === 2)
      return new Rect(new Point(r[0][0], r[0][1]), new Point(r[1][0], r[1][1]));
  }
  if ("topLeft" in r && "bottomRight" in r) return new Rect(asPoint(r.topLeft), asPoint(r.bottomRight));
  if ("top" in r && "left" in r && "bottom" in r && "right" in r)
    return new Rect(new Point(r.top, r.left), new Point(r.bottom, r.right));
  if ("width" in r && "height" in r && "y" in r && "x" in r)
    return new Rect(new Point(r.y, r.x), new Point(r.y + r.height, r.x + r.width));
  if ("y" in r && "x" in r) return new Rect(new Point(r.y, r.x));
  throw new Error("Invalid RectLike object: " + JSON.stringify(r));
}

export function asRectOrNull(r: RectLike | null): Rect | null {
  return r != null ? asRect(r) : null;
}

/*********************************************************
 *     === TRANSFORM ===
 *********************************************************/
export class TransformMatrix {
  constructor(
    public xx: number = 1,
    public xy: number = 0,
    public yx: number = 0,
    public yy: number = 1,
    public tx: number = 0,
    public ty: number = 0,
  ) {}

  static identity(): TransformMatrix {
    return new TransformMatrix();
  }

  static fitRect(src: Rect, dst: Rect): TransformMatrix {
    if (src.isEmpty() || dst.isEmpty() || src.width === 0 || src.height === 0) {
      return TransformMatrix.identity();
    }
    const sy = dst.height / src.height;
    const sx = dst.width / src.width;
    const ty = dst.top - src.top * sy;
    const tx = dst.left - src.left * sx;
    return new TransformMatrix(sx, 0, 0, sy, tx, ty);
  }

  static fromCSSMatrix(cssMatrix: string): TransformMatrix {
    const match = cssMatrix.match(/matrix\(([^)]+)\)/);
    if (!match) throw new Error("Invalid CSS matrix string: " + cssMatrix);
    const m = match[1].split(",").map(Number);
    if (m.length !== 6) throw new Error("Invalid CSS matrix string: " + cssMatrix);
    return new TransformMatrix(m[0], m[2], m[1], m[3], m[4], m[5]);
  }

  withOrigin(ox: number, oy: number): TransformMatrix {
    if (ox === 0 && oy === 0) return this;
    return new TransformMatrix(
      this.xx,
      this.xy,
      this.yx,
      this.yy,
      this.tx + ox - (this.xx * ox + this.xy * oy),
      this.ty + oy - (this.yx * ox + this.yy * oy),
    );
  }

  toCSSMatrix(): string {
    // CSS matrix(a, b, c, d, tx, ty): x' = a*x + c*y + tx, y' = b*x + d*y + ty
    return `matrix(${this.xx}, ${this.yx}, ${this.xy}, ${this.yy}, ${this.tx}, ${this.ty})`;
  }

  toArray(): [number, number, number, number, number, number] {
    return [this.xx, this.xy, this.yx, this.yy, this.tx, this.ty];
  }

  /** Serialize as 2x3 matrix [[yy, yx, ty], [xy, xx, tx]] matching Python AffineTransform.M in (y, x) order */
  toYXMatrix(): [[number, number, number], [number, number, number]] {
    return [
      [this.yy, this.yx, this.ty],
      [this.xy, this.xx, this.tx],
    ];
  }

  apply(p: Point): Point;
  apply(r: Rect): Rect;
  apply(p: Point | Rect | RectLike | PointLike): Point | Rect {
    if ("x" in p && "y" in p)
      return new Point(this.yy * p.y + this.yx * p.x + this.ty, this.xy * p.y + this.xx * p.x + this.tx);
    return Rect.bbox(
      asRect(p)
        .corners()
        .map((corner) => this.apply(corner)),
    );
  }
}

interface TransformMatrixInterface {
  xx: number;
  xy: number;
  yx: number;
  yy: number;
  tx: number;
  ty: number;
}

export type TransformMatrixLike =
  | TransformMatrix
  | TransformMatrixInterface
  | string
  | [number, number, number, number, number, number]
  | [[number, number, number], [number, number, number]];

export function asTransformMatrix(m: TransformMatrixLike): TransformMatrix {
  if (m instanceof TransformMatrix) return m;
  if (typeof m === "string") return TransformMatrix.fromCSSMatrix(m);
  if (Array.isArray(m)) {
    if (m.length === 6) return new TransformMatrix(...m);
    if (m.length === 2 && Array.isArray(m[0]) && Array.isArray(m[1]) && m[0].length === 3 && m[1].length === 3) {
      // 2x3 matrix in (y, x) order: row 0 = [yy, yx, ty], row 1 = [xy, xx, tx]
      const [[yy, yx, ty], [xy, xx, tx]] = m;
      return new TransformMatrix(xx, xy, yx, yy, tx, ty);
    }
    throw new Error("Invalid TransformMatrixLike array: " + JSON.stringify(m));
  }
  if ("xx" in m && "xy" in m && "yx" in m && "yy" in m && "tx" in m && "ty" in m)
    return new TransformMatrix(m.xx, m.xy, m.yx, m.yy, m.tx, m.ty);
  throw new Error("Invalid TransformMatrixLike object: " + JSON.stringify(m));
}
/*********************************************************
 *     === TRANSFORM ===
 *********************************************************/
export interface Transform {
  center: Point;
  coord?: "scene" | "relative";
  zoom: number;
}

export function isSameTransform(t1: Transform, t2: Transform): boolean {
  return t1.center.equals(t2.center) && t1.zoom === t2.zoom;
}
