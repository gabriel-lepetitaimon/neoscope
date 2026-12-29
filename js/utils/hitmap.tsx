import * as React from "react";
import * as d3 from "d3";
import { Point, AffineTransform, squareDistToSegment } from "../utils/geometry";
import { useAsyncValue } from "../utils/react";
import { arrayStartsWith } from "./typing";

export type HitEventType = "click" | "hover";
export type SegmentTo = "prev" | "next" | "both" | "none";
const INVALID_PATH: string[] = ["__INVALID_PATH__"];

export interface HitAnchor {
  elemID: number;
  localPos: Point;
  radius: number; // Hit tolerance radius in screen pixels
  influenceRadius: number; // Additional radius of influence for nearby segments in screen pixels
  zIndex: number;
  events: ReadonlySet<HitEventType>;
  linkPrev?: boolean;
  linkNext?: boolean;
}

export interface CompiledHitAnchor extends HitAnchor {
  target: string[];
  pos: Point;
  prevPos?: Point;
  nextPos?: Point;
}

function anchorSquareDistance(
  pos: Point,
  anchor: CompiledHitAnchor,
  anchorSqrDist: number = (pos.x - anchor.pos.x) ** 2 + (pos.y - anchor.pos.y) ** 2,
): number {
  const p = anchor.pos;
  let minSqDist = anchorSqrDist;
  if (anchor.prevPos) minSqDist = Math.min(minSqDist, squareDistToSegment(pos, anchor.prevPos, p));
  if (anchor.nextPos) minSqDist = Math.min(minSqDist, squareDistToSegment(pos, p, anchor.nextPos));
  return minSqDist;
}

export interface CompiledHitIndex {
  delaunay: d3.Delaunay<Float64Array> | null;
  anchors: CompiledHitAnchor[][];
  maxRadiusPx: number;
  maxHalfSegmentScene: number;
}

const EMPTY_HIT_INDEX: CompiledHitIndex = {
  delaunay: null,
  anchors: [],
  maxRadiusPx: 0,
  maxHalfSegmentScene: 0,
};

export interface LocalInfo {
  zIndex?: number;
  visible: boolean;
}

export const HitMapContext = React.createContext<HitMap | null>(null);

export class HitMap {
  private anchorsByTarget = new PathMapping<readonly HitAnchor[]>();
  private localInfoHooks = new PathMapping<() => LocalInfo>();
  private localTransforms = new PathMapping<AffineTransform>();
  private revision = 0;
  private listeners = new Set<() => void>();
  private lastIdxByPointer = new Map<number, number>();

  constructor(protected rootPath: string[] = []) {}

  private bumpRevision(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
    this.lastIdxByPointer.clear();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getRevision = (): number => this.revision;

  _fromRootPath(path: string[]): string[] {
    if (!arrayStartsWith(path, this.rootPath)) {
      console.error(`Path ${path.join(".")} is not under root path ${this.rootPath.join(".")}`);
      return INVALID_PATH;
    }
    return path.slice(this.rootPath.length);
  }

  setLocalTransform(path: string[], transform: AffineTransform): void {
    path = this._fromRootPath(path);
    if (path === INVALID_PATH) return;

    const prev = this.localTransforms.get(path);
    if (prev && prev === transform) return;

    this.localTransforms.set(path, transform);
    if (this.anchorsByTarget.hasDescendant(path)) this.bumpRevision();
  }

  removeLocalTransform(path: string[]): void {
    path = this._fromRootPath(path);
    if (path === INVALID_PATH) return;

    this.localTransforms.delete(path);
    if (this.anchorsByTarget.hasDescendant(path)) this.bumpRevision();
  }

  registerLocalInfoHook(path: string[], hook: () => LocalInfo): void {
    path = this._fromRootPath(path);
    if (path === INVALID_PATH) return;
    this.localInfoHooks.set(path, hook);
  }

  unregisterLocalInfoHook(path: string[]): void {
    path = this._fromRootPath(path);
    if (path === INVALID_PATH) return;
    this.localInfoHooks.delete(path);
  }

  _getLocalInfo(targetPath: string[]): { visible: boolean; zIndexes: (number | undefined)[] } {
    const zIndexes: (number | undefined)[] = [];
    let visible = true;
    for (const hook of this.localInfoHooks.ancestors(targetPath)) {
      if (!hook) {
        zIndexes.push(undefined);
        continue;
      }
      const info = hook();
      zIndexes.push(info.zIndex);
      if (!info.visible) {
        visible = false;
        break;
      }
    }
    return { visible, zIndexes };
  }

  registerAnchor(targetPath: string[], anchors: readonly HitAnchor[]): void {
    targetPath = this._fromRootPath(targetPath);
    if (targetPath === INVALID_PATH) return;

    const prevAnchors = this.anchorsByTarget.get(targetPath);
    if (prevAnchors && prevAnchors === anchors) return;

    if (anchors.length === 0) {
      if (this.anchorsByTarget.delete(targetPath)) this.bumpRevision();
    } else {
      this.anchorsByTarget.set(targetPath, anchors);
      this.bumpRevision();
    }
  }

  unregisterAnchor(targetPath: string[]): void {
    targetPath = this._fromRootPath(targetPath);
    if (targetPath === INVALID_PATH) return;

    if (this.anchorsByTarget.delete(targetPath)) this.bumpRevision();
  }

  async buildIndex(): Promise<CompiledHitIndex> {
    const anchorGroups: CompiledHitAnchor[][] = [];
    const byExactCoord = new Map<number, Map<number, number>>();
    let maxRadiusPx = 0;
    let maxSegmentSq = 0;

    for (const [targetPath, anchors] of this.anchorsByTarget) {
      let transform = AffineTransform.identity();
      for (const localTransform of this.localTransforms.ancestors(targetPath)) {
        if (localTransform) transform = transform.compose(localTransform);
      }

      const compiledForTarget: CompiledHitAnchor[] = new Array(anchors.length);
      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i];
        const pos = transform.apply(anchor.localPos);
        const compiled: CompiledHitAnchor = { ...anchor, target: targetPath, pos };
        compiledForTarget[i] = compiled;
        const fullRadius = anchor.radius + anchor.influenceRadius;
        if (fullRadius > maxRadiusPx) maxRadiusPx = fullRadius;

        let byY = byExactCoord.get(pos.x);
        if (!byY) {
          byY = new Map<number, number>();
          byExactCoord.set(pos.x, byY);
        }
        const groupIdx = byY.get(pos.y);
        if (groupIdx === undefined) {
          byY.set(pos.y, anchorGroups.length);
          anchorGroups.push([compiled]);
        } else {
          anchorGroups[groupIdx].push(compiled);
        }
      }

      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i];
        const curr = compiledForTarget[i];
        if (anchor.linkPrev && i > 0) {
          const prev = compiledForTarget[i - 1];
          curr.prevPos = prev.pos;
          const segSq = (curr.pos.x - prev.pos.x) ** 2 + (curr.pos.y - prev.pos.y) ** 2;
          if (segSq > maxSegmentSq) maxSegmentSq = segSq;
        }
        if (anchor.linkNext && i < anchors.length - 1) {
          const next = compiledForTarget[i + 1];
          curr.nextPos = next.pos;
          const segSq = (curr.pos.x - next.pos.x) ** 2 + (curr.pos.y - next.pos.y) ** 2;
          if (segSq > maxSegmentSq) maxSegmentSq = segSq;
        }
      }
    }

    if (anchorGroups.length === 0) return EMPTY_HIT_INDEX;

    const coords = new Float64Array(anchorGroups.length * 2);
    for (let i = 0; i < anchorGroups.length; i++) {
      coords[i * 2] = anchorGroups[i][0].pos.x;
      coords[i * 2 + 1] = anchorGroups[i][0].pos.y;
    }

    const delaunay = new d3.Delaunay(coords);
    return { delaunay, anchors: anchorGroups, maxRadiusPx, maxHalfSegmentScene: Math.sqrt(maxSegmentSq) / 2 };
  }

  private visitedGen = new Uint8Array(0);
  private searchGen = 0;

  hit(
    hitIndex: CompiledHitIndex,
    cursor: Point,
    eventType: HitEventType,
    pixelSize: number,
    pointerId: number = 0,
  ): CompiledHitAnchor | null {
    const { delaunay, anchors, maxRadiusPx, maxHalfSegmentScene } = hitIndex;
    if (!delaunay || anchors.length === 0 || pixelSize <= 0) return null;

    const startIdx = delaunay.find(cursor.x, cursor.y, this.lastIdxByPointer.get(pointerId) ?? 0);
    console.log("--- HIT ---", cursor, startIdx, maxHalfSegmentScene);
    if (startIdx < 0) return null;
    this.lastIdxByPointer.set(pointerId, startIdx);

    if (this.visitedGen.length < anchors.length) this.visitedGen = new Uint8Array(anchors.length);

    const gen = (this.searchGen = (this.searchGen % 255) + 1);
    this.visitedGen[startIdx] = gen;

    const invPixelSize = 1 / pixelSize;
    const maxSearchScene = maxHalfSegmentScene + (maxRadiusPx + 16) * invPixelSize;
    const maxSearchSceneSq = maxSearchScene * maxSearchScene;

    const queue: number[] = [startIdx];
    const localInfoCache = new Map<readonly string[], { visible: boolean; zIndexes: (number | undefined)[] }>();

    interface CandidateInfo {
      anchor: CompiledHitAnchor;
      zIndexes: (number | undefined)[];
      sqrDistance: number;
    }
    let best: CandidateInfo | null = null;

    for (let head = 0; head < queue.length; head++) {
      const id = queue[head];
      const group = anchors[id];
      const p = group[0].pos;

      const dx = cursor.x - p.x;
      const dy = cursor.y - p.y;
      const anchorSqrDist = dx * dx + dy * dy;

      // -- Skip this candidate and its neighbors if it's too far away from the pointer position --
      if (head > 0 && anchorSqrDist > maxSearchSceneSq) continue;

      // Expand neighbors
      for (const nb of delaunay.neighbors(id)) {
        if (this.visitedGen[nb] !== gen) {
          this.visitedGen[nb] = gen;
          queue.push(nb);
        }
      }

      for (let g = 0; g < group.length; g++) {
        const candidate = group[g];

        // -- Skip this candidate if ... ---
        // 1. It doesn't handle the event type we're looking for
        if (!candidate.events.has(eventType)) continue;

        // 2. It's too far away from the pointer position according to its hit radius
        const radiusScene = (candidate.radius + candidate.influenceRadius) * invPixelSize;

        const sqrDist = anchorSquareDistance(cursor, candidate, anchorSqrDist);
        if (sqrDist > radiusScene * radiusScene) continue;

        // 3. It's not visible according to its local info hooks (if any)
        let info = localInfoCache.get(candidate.target);
        if (!info) {
          info = this._getLocalInfo(candidate.target);
          localInfoCache.set(candidate.target, info);
        }
        if (!info.visible) continue;
        const zIndexes = [...info.zIndexes, candidate.zIndex];

        // -- Check if this candidate is better than the best candidate so far --
        const cmp = best === null ? 1 : compareZIndexes(zIndexes, best.zIndexes);
        if (cmp >= 0) {
          const hardRadiusScene = candidate.radius * invPixelSize;
          const sqrDistance = Math.max(sqrDist - hardRadiusScene * hardRadiusScene, 0);
          if (cmp > 0 || sqrDistance <= best!.sqrDistance)
            best = { anchor: candidate, zIndexes, sqrDistance: sqrDistance };
        }
      }
    }

    return best ? best.anchor : null;
  }
}

export function useHitAnchors(targetPath: string[], anchors: readonly HitAnchor[]): void {
  const ctx = React.useContext(HitMapContext);

  React.useEffect(() => {
    if (!ctx) return;
    if (anchors.length === 0) {
      ctx.unregisterAnchor(targetPath);
      return;
    }
    ctx.registerAnchor(targetPath, anchors);
    return () => ctx.unregisterAnchor(targetPath);
  }, [ctx, targetPath, anchors]);
}

export interface HitMapHandle {
  registry: HitMap;
  Provider: React.FC<{ children: React.ReactNode }>;
  hit: (scenePos: Point, eventType: HitEventType, pixelSize: number, pointerId?: number) => CompiledHitAnchor | null;
}

export function useHitMap(rootPath: string[] = []): HitMapHandle {
  const hitmap = React.useMemo(() => new HitMap(rootPath), []);
  const revision = React.useSyncExternalStore(hitmap.subscribe, hitmap.getRevision, hitmap.getRevision);
  const hitIndex = useAsyncValue(() => hitmap.buildIndex(), [hitmap, revision], EMPTY_HIT_INDEX).data;

  const Provider = React.useMemo<React.FC<{ children: React.ReactNode }>>(() => {
    return function HitMapProvider({ children }) {
      const value = React.useMemo<HitMap>(() => hitmap, []);
      return <HitMapContext.Provider value={value}>{children}</HitMapContext.Provider>;
    };
  }, [hitmap]);

  const hit = React.useCallback(
    (scenePos: Point, eventType: HitEventType, pixelSize: number, pointerId: number = 0): CompiledHitAnchor | null => {
      const { delaunay, anchors } = hitIndex;
      if (!delaunay || anchors.length === 0 || pixelSize <= 0) return null;
      return hitmap.hit(hitIndex, scenePos, eventType, pixelSize, pointerId);
    },
    [hitIndex],
  );

  return { registry: hitmap, Provider, hit };
}

function compareZIndexes(a: readonly (number | undefined)[], b: readonly (number | undefined)[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const zA = a[i] ?? 0;
    const zB = b[i] ?? 0;
    if (zA !== zB) return zA > zB ? 1 : -1;
  }
  return 0;
}

class PathMapping<T> {
  private map = new Map<string, { path: string[]; value: T }>();

  get(path: string[]): T | undefined {
    const entry = this.map.get(path.join("."));
    return entry ? entry.value : undefined;
  }

  set(path: string[], value: T): void {
    this.map.set(path.join("."), { path, value });
  }

  delete(path: string[]): boolean {
    return this.map.delete(path.join("."));
  }

  has(path: string[]): boolean {
    return this.map.has(path.join("."));
  }

  ancestors(path: string[]): Array<T | undefined> {
    const out: Array<T | undefined> = [];
    for (let i = 1; i <= path.length; i++) {
      const ancestorPath = path.slice(0, i);
      const entry = this.map.get(ancestorPath.join("."));
      if (entry) out.push(entry.value);
      else out.push(undefined);
    }
    return out;
  }

  hasAncestor(path: string[]): boolean {
    for (let i = 1; i <= path.length; i++) {
      const ancestorPath = path.slice(0, i);
      if (this.map.has(ancestorPath.join("."))) return true;
    }
    return false;
  }

  hasDescendant(prefix: string[]): boolean {
    for (const { path } of this.map.values()) {
      if (arrayStartsWith(path, prefix)) return true;
    }
    return false;
  }

  *[Symbol.iterator](): IterableIterator<[string[], T]> {
    for (const { path, value } of this.map.values()) {
      yield [path, value];
    }
  }
}
