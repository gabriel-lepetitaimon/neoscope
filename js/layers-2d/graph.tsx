import * as React from "react";
import * as d3 from "d3";
import { Share2 } from "lucide-react";
import { command, CommandHook, field, subModel } from "../framework-glue/base";
import { BaseLayer2DSchema, registerLayerType } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";
import { Color, DiscreteColorScale } from "../utils/color";
import { Point, PointTuple, Rect } from "../utils/geometry";
import { BSpline, BSplineRenderOptions, fieldBSpline } from "../utils/bezier";

import "../css/graphLayer.css";
import { HitAnchor, HitEventType, useHitAnchors } from "../utils/hitmap";

// Mapping of Python symbol names to D3 symbol types
const D3_SYMBOL_MAP: Record<string, d3.SymbolType> = {
  asterisk: d3.symbolAsterisk,
  circle: d3.symbolCircle,
  cross: d3.symbolCross,
  diamond: d3.symbolDiamond,
  diamond2: d3.symbolDiamond2,
  plus: d3.symbolPlus,
  square: d3.symbolSquare,
  square2: d3.symbolSquare2,
  star: d3.symbolStar,
  triangle: d3.symbolTriangle,
  triangle2: d3.symbolTriangle2,
  wye: d3.symbolWye,
  times: d3.symbolTimes,
};
export type SymbolName = keyof typeof D3_SYMBOL_MAP;
export type ArrowDirection = -1 | 0 | 1;

// ==========================================
//   --- GRAPH LAYER SCHEMA ---
// ==========================================
export const GraphNodesSchema = {
  pos: field<PointTuple[]>([]),
  label: field<string[] | "index" | null>(null),
  symbol: field<SymbolName | SymbolName[]>("circle"),
  color: fieldDiscreteColorScale(["#ffffff"]),
  stroke_color: fieldDiscreteColorScale(["#ffffff"]),
  size: field<number | number[]>(10.0),
  line_width: field<number>(2.0),
  highlighted: field<number[] | null>(null),
  onPulseHighlight: command<(nodes: number[], timeout?: number) => void>(),
  clickable: field<number[] | boolean>(false),
  hoverable: field<number[] | boolean>(false),
};

export const GraphEdgesSchema = {
  adj_list: field<[number, number][]>([]),
  curve: field<PointTuple[][] | null>(null),
  bspline: fieldBSpline(),
  label: field<string[] | "index" | null>(null),
  mode: field<"line" | "bspline" | "curve" | "auto">("auto"),
  color: fieldDiscreteColorScale(["#ffffff"]),
  line_width: field<number | number[]>(3.0),
  mid_arrow: field<ArrowDirection | ArrowDirection[]>(0),
  highlighted: field<number[] | null>(null),
  onPulseHighlight: command<(edges: number[], timeout?: number) => void>(),
  clickable: field<number[] | boolean>(false),
  hoverable: field<number[] | boolean>(false),
};

export const GraphSchema = {
  ...BaseLayer2DSchema,
  nodes: subModel(GraphNodesSchema),
  edges: subModel(GraphEdgesSchema),
  only_highlight: field<boolean>(false),
};

function resolveLabelText(labelField: string[] | "index" | null, index: number): string | null {
  if (!labelField) return null;
  if (labelField === "index") return String(index);
  return labelField[index] ?? null;
}

// ==========================================
//   --- GRAPH LAYER COMPONENT ---
// ==========================================
interface ComputedNode {
  pos: Point;
  fillColor: Color;
  strokeColor: Color;
  symbol: SymbolName;
  size: number;
  lineWidth: number;
}

interface ComputedEdge {
  curve: BSpline;
  color: Color;
  lineWidth: number;
  dir: ArrowDirection;
}

export const GraphLayer = registerLayerType<typeof GraphSchema>(
  "Graph",
  ({ model, store }) => {
    const { only_highlight } = model;

    // === NODES ===
    const { nodes } = model;
    const pulsedNodes = usePulseHighlight(nodes.onPulseHighlight);

    // 0. Pre-compute node symbols with unit area (size = 1), scaled in screen pixels via CSS
    const symbolPathCache = React.useMemo(() => {
      const cache = new Map<SymbolName, string>();
      const generator = d3.symbol().size(Math.PI / 4);
      for (const [name, symType] of Object.entries(D3_SYMBOL_MAP) as [SymbolName, d3.SymbolType][])
        cache.set(name, generator.type(symType)() ?? "");

      return cache;
    }, []);

    // 1. Compute node attributes
    const nodeFillScale = React.useMemo(
      () => new DiscreteColorScale(nodes.color.palette, nodes.color.mappings),
      [nodes.color.palette, nodes.color.mappings],
    );
    const nodeStrokeScale = React.useMemo(
      () => new DiscreteColorScale(nodes.stroke_color.palette, nodes.stroke_color.mappings),
      [nodes.stroke_color.palette, nodes.stroke_color.mappings],
    );

    const nodeData = React.useMemo<ComputedNode[]>(() => {
      return nodes.pos.map((pos, i) => ({
        pos: new Point(pos[0], pos[1]),
        symbol: Array.isArray(nodes.symbol) ? (nodes.symbol[i] ?? "circle") : nodes.symbol,
        size: Array.isArray(nodes.size) ? (nodes.size[i] ?? 10.0) : nodes.size,
        lineWidth: nodes.line_width,
        fillColor: nodeFillScale.get(i),
        strokeColor: nodeStrokeScale.get(i),
      }));
    }, [nodes.pos, nodes.symbol, nodeFillScale, nodeStrokeScale, nodes.size, nodes.line_width]);

    // 2. Render nodes
    const nodePaths = React.useMemo(() => {
      if (only_highlight) return [];
      return nodeData.map((n, i) => (
        <path
          key={`n-${i}`}
          d={symbolPathCache.get(n.symbol) ?? symbolPathCache.get("circle")!}
          fill={n.fillColor.toHex()}
          stroke={n.strokeColor.toHex()}
          style={{
            // Place the node at (x, y) in scene space, then apply a constant screen-pixel size
            transform: `translate(${n.pos.x}px, ${n.pos.y}px) scale(calc(${n.size} * var(--uiScale)))`,
            // Compensate node scaling so nodes.line_width stays exact in screen pixels
            strokeWidth: `calc(${n.lineWidth}px / ${n.size})`,
          }}
        />
      ));
    }, [nodeData, symbolPathCache, only_highlight]);

    const nodeHighlighter = (i: number) => {
      const n = nodeData[i];
      if (!n) return null;

      const haloSize = n.size + 10;
      const pathData = symbolPathCache.get(n.symbol) ?? symbolPathCache.get("circle")!;
      return (
        <path
          className="graph-node-halo"
          d={pathData}
          fill={n.fillColor.toHex()}
          stroke={n.strokeColor.toHex()}
          style={{
            transform: `translate(${n.pos.x}px, ${n.pos.y}px) scale(calc(${haloSize}  * var(--uiScale)))`,
            strokeWidth: `calc(${n.lineWidth + 3}px / ${haloSize})`,
          }}
        />
      );
    };

    // 3. Render node labels
    const nodeLabels = React.useMemo(() => {
      if (!nodes.label) return [];

      return nodeData.flatMap((n, i) => {
        const text = resolveLabelText(nodes.label, i);
        if (!text) return [];

        const o = n.size * 0.5 + n.lineWidth;
        const offset = new Point(-o, o);
        return [renderLabel({ key: `nl-${i}`, text, pos: n.pos, offset, color: n.fillColor, variant: "node" })];
      });
    }, [nodeData, nodes.label]);

    // 4. Register nodes to HitMap
    const nodeAnchors = React.useMemo<HitAnchor[]>(() => {
      const eventsByIdx = resolveElementEvents(nodeData.length, nodes.clickable, nodes.hoverable);
      if (eventsByIdx.length === 0) return [];

      const anchors: HitAnchor[] = [];
      for (let i = 0; i < nodeData.length; i++) {
        const events = eventsByIdx[i];
        if (!events) continue;
        const n = nodeData[i];
        anchors.push({
          elemID: i,
          localPos: n.pos,
          radius: n.size * 0.5 + n.lineWidth,
          influenceRadius: 10,
          zIndex: 2,
          events,
        });
      }
      if (nodes.label) {
        anchors.push(
          ...nodeData.flatMap((n, i) => {
            const events = eventsByIdx[i];
            if (!events) return [];
            const text = resolveLabelText(nodes.label, i);
            if (!text) return [];
            const o = n.size * 0.5 + n.lineWidth;
            const offset = new Point(-o, o);
            return [
              {
                elemID: i,
                localPos: n.pos.add(offset),
                radius: 10,
                influenceRadius: 10,
                zIndex: 1,
                events,
              },
            ];
          }),
        );
      }
      console.log("nodeAnchors", nodeData, anchors);
      return anchors;
    }, [nodeData, nodes.clickable, nodes.hoverable, nodes.label]);
    useHitAnchors(store.sub("nodes").path, nodeAnchors);

    // === EDGES ===
    const { edges } = model;
    const pulsedEdges = usePulseHighlight(edges.onPulseHighlight);

    // 0. Compute edge attributes
    let edgesMode = edges.mode;
    if (edgesMode === "auto") edgesMode = (edges.bspline && "bspline") ?? (edges.curve && "curve") ?? "line";
    const edgesSourceDep = { bspline: edges.bspline, curve: edges.curve, line: nodes.pos }[edgesMode];

    const edgeColorScale = React.useMemo(
      () => new DiscreteColorScale(edges.color.palette, edges.color.mappings),
      [edges.color.palette, edges.color.mappings],
    );

    const edgeData = React.useMemo<(ComputedEdge | null)[]>(() => {
      return edges.adj_list.map((pair, i) => {
        let curve: BSpline | null = null;
        if (edgesMode === "bspline" && edges.bspline?.[i]) {
          curve = edges.bspline[i];
        } else if (edgesMode === "curve" && edges.curve?.[i]) {
          curve = BSpline.fromPolyline(edges.curve[i]);
        } else if (pair) {
          const [uIdx, vIdx] = pair;
          const p0 = nodes.pos[uIdx];
          const p1 = nodes.pos[vIdx];
          if (p0 && p1) curve = BSpline.fromPolyline([p0, p1]);
        }
        if (!curve || curve.length === 0) return null;

        const lineWidth = Array.isArray(edges.line_width) ? (edges.line_width[i] ?? 3.0) : edges.line_width;
        const dir: ArrowDirection = Array.isArray(edges.mid_arrow) ? (edges.mid_arrow[i] ?? 0) : edges.mid_arrow;

        return { curve, color: edgeColorScale.get(i), lineWidth, dir };
      });
    }, [edgesMode, edgesSourceDep, edgeColorScale, edges.line_width, edges.mid_arrow, nodes.pos]);

    // 1. Render edges
    const edgePaths = React.useMemo(() => {
      if (only_highlight) return [];
      return edgeData.flatMap((e, i) => {
        if (!e) return [];
        let arrow: BSplineRenderOptions["arrow"] | undefined = undefined;
        if (e.dir !== 0)
          arrow = {
            relativePos: 0.5,
            direction: e.dir === 1 ? "forward" : "reverse",
            size: 8 + e.lineWidth,
            strokeWidth: e.lineWidth,
          };

        return [
          e.curve.renderPaths({
            keyPrefix: `e-${i}`,
            stroke: e.color.toHex(),
            style: { strokeWidth: `calc(${e.lineWidth}px  * var(--viewScale))` },
            arrow,
            className: "graph-edge",
          }),
        ];
      });
    }, [edgeData, only_highlight]);

    const edgeHighlighter = (i: number) => {
      const e = edgeData[i];
      if (!e) return null;

      return e.curve.renderPaths({
        keyPrefix: `eh-${i}`,
        className: "graph-edge-halo",
        stroke: e.color.lighten(0.3).toHex(),
        style: { strokeWidth: `calc(${e.lineWidth + 8}px  * var(--uiScale))` },
        ignoreDashArrays: true,
      });
    };

    // 2. Render edge labels
    const edgeLabels = React.useMemo(() => {
      if (!edges.label) return [];

      return edgeData.flatMap((e, i) => {
        if (!e) return [];
        const text = resolveLabelText(edges.label, i);
        if (!text) return [];

        const u = e.curve.relativePosToT(0.5);
        const mid = e.curve.evaluate(u);
        if (!mid) return [];

        const offset = e.curve.evaluateTangent(u).rot90().normalized().multiply(10);
        return [renderLabel({ key: `el-${i}`, text, pos: mid, offset, color: e.color, variant: "edge" })];
      });
    }, [edgeData, edges.label]);

    // 3. Register edges to HitMap
    const edgeAnchors = React.useMemo<HitAnchor[]>(() => {
      const eventsByIdx = resolveElementEvents(edgeData.length, edges.clickable, edges.hoverable);
      if (eventsByIdx.length === 0) return [];

      const anchors: HitAnchor[] = [];
      for (let i = 0; i < edgeData.length; i++) {
        const events = eventsByIdx[i];
        const e = edgeData[i];
        if (!events || !e) continue;

        const len = e.curve.arcLength(true);
        const numSamples = Math.max(2, Math.ceil(len / 5) + 1);

        for (let s = 0; s < numSamples; s++) {
          const u = e.curve.relativePosToT(s / (numSamples - 1));
          const pt = e.curve.evaluate(u);
          if (!pt) continue;
          anchors.push({
            elemID: i,
            localPos: pt,
            radius: e.lineWidth * 0.5,
            influenceRadius: 10,
            zIndex: 0,
            events,
            linkPrev: s > 0,
            linkNext: s < numSamples - 1,
          });
        }
      }
      return anchors;
    }, [edgeData, edges.clickable, edges.hoverable]);
    useHitAnchors(store.sub("edges").path, edgeAnchors);

    return (
      <g className="graph-layer">
        <Highlighter
          className="graph-edge-highlights"
          highlighted={edges.highlighted}
          pulsing={pulsedEdges}
          deps={[edgeData]}
          createHighlight={edgeHighlighter}
        />
        <g className="graph-edges">{edgePaths}</g>
        <Highlighter
          className="graph-node-highlights"
          highlighted={nodes.highlighted}
          pulsing={pulsedNodes}
          deps={[nodeData, symbolPathCache]}
          createHighlight={nodeHighlighter}
        />
        <g className="graph-nodes">{nodePaths}</g>
        <g className="graph-edge-labels">{edgeLabels}</g>
        <g className="graph-node-labels">{nodeLabels}</g>
      </g>
    );
  },
  {
    icon: <Share2 size={14} />,
    rerenderOnPixelSizeChange: () => false,
    useBbox: (model) =>
      React.useMemo(() => {
        let bbox = Rect.bbox(model.nodes.pos.map(([y, x]) => new Point(y, x)));
        if (model.edges.bspline) {
          for (const sp of model.edges.bspline) if (sp) bbox = bbox.union(sp.bbox());
        } else if (model.edges.curve) {
          for (const poly of model.edges.curve) {
            if (poly) bbox = bbox.union(Rect.bbox(poly.map(([y, x]) => new Point(y, x))));
          }
        }
        return bbox;
      }, [model.nodes.pos, model.edges.bspline, model.edges.curve]),
  },
);

interface GraphLabelSpec {
  key: string;
  text: string;
  pos: Point;
  offset: Point;
  color: Color;
  variant?: "node" | "edge";
  className?: string;
  extraStyle?: React.CSSProperties;
}

function renderLabel({
  key,
  text,
  pos,
  offset,
  color,
  variant,
  className,
  extraStyle,
}: GraphLabelSpec): React.ReactNode {
  const haloClass = color.isDark(0.2) ? "graph-label--on-light" : "graph-label--on-dark";
  const classes = ["graph-label", haloClass, variant && `graph-label--${variant}`, className].filter(Boolean).join(" ");
  const style = {
    transform: `translate(${pos.x}px, ${pos.y}px) scale(var(--uiScale)) translate(${offset.x}px, ${offset.y}px)`,
    ...extraStyle,
  };

  return (
    <text key={key} className={classes} fill={color.toHex()} style={style}>
      {text}
    </text>
  );
}

// ==========================================
//   --- HIGHLIGHTER & PULSE HOOK ---
// ==========================================
function usePulseHighlight(registerCommand: CommandHook<(indices: number[], timeout?: number) => void>): Set<number> {
  const [pulsedSet, setPulsedSet] = React.useState<Set<number>>(() => new Set());
  const timersRef = React.useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  registerCommand((indices, timeout = 1.0) => {
    if (!indices || indices.length === 0) return;

    setPulsedSet((prev) => {
      const next = new Set(prev);
      indices.forEach((idx) => next.add(idx));
      return next;
    });

    const durationMs = Math.max(50, timeout * 1000);
    indices.forEach((idx) => {
      const existing = timersRef.current.get(idx);
      if (existing) clearTimeout(existing);
      if (timeout <= 0) return;

      const timer = setTimeout(() => {
        timersRef.current.delete(idx);
        setPulsedSet((prev) => {
          if (!prev.has(idx)) return prev;
          const next = new Set(prev);
          next.delete(idx);
          return next;
        });
      }, durationMs);
      timersRef.current.set(idx, timer);
    });
  });

  React.useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  return pulsedSet;
}

export interface HighlighterProps {
  highlighted?: number[] | null;
  pulsing?: Iterable<number> | null;
  createHighlight: (id: number) => React.ReactNode;
  deps: React.DependencyList;
  className?: string;
}

export function Highlighter({ highlighted, pulsing, createHighlight, deps, className }: HighlighterProps) {
  const permanentSet = React.useMemo(() => new Set(highlighted ?? []), [highlighted]);
  const pulsingSet = React.useMemo(() => new Set(pulsing ?? []), [pulsing]);

  // Cache per ID invalidated whenever `deps` change
  const cacheRef = React.useRef<{ deps: React.DependencyList; map: Map<number, React.ReactNode> }>({
    deps,
    map: new Map(),
  });
  if (cacheRef.current.deps.length !== deps.length || deps.some((d, i) => !Object.is(d, cacheRef.current.deps[i]))) {
    cacheRef.current = { deps, map: new Map() };
  }

  // Keep track of all IDs currently active or finishing their exit transition
  const [trackedIds, setTrackedIds] = React.useState<Set<number>>(() => new Set([...permanentSet, ...pulsingSet]));

  // Track which IDs have already painted at opacity: 0 so CSS transition triggers on mount
  const [enteredIds, setEnteredIds] = React.useState<Set<number>>(() => new Set());

  // Track IDs whose CSS pulse animation is currently running (stopped only at cycle end)
  const [pulsingIds, setPulsingIds] = React.useState<Set<number>>(() => new Set(pulsingSet));

  // Add newly activated IDs and start their pulse animation immediately during render
  let ids = trackedIds;
  let newPulsingIds = pulsingIds;
  for (const id of permanentSet) {
    if (!ids.has(id)) {
      if (ids === trackedIds) ids = new Set(trackedIds);
      ids.add(id);
    }
  }
  for (const id of pulsingSet) {
    if (!ids.has(id)) {
      if (ids === trackedIds) ids = new Set(trackedIds);
      ids.add(id);
    }
    if (!newPulsingIds.has(id)) {
      if (newPulsingIds === pulsingIds) newPulsingIds = new Set(pulsingIds);
      newPulsingIds.add(id);
    }
  }
  if (ids !== trackedIds) setTrackedIds(ids);
  if (newPulsingIds !== pulsingIds) setPulsingIds(newPulsingIds);

  // Trigger fade-in on next animation frame for newly mounted IDs
  React.useEffect(() => {
    const missing = Array.from(ids).filter((id) => !enteredIds.has(id));
    if (missing.length === 0) return;

    const raf = requestAnimationFrame(() => {
      setEnteredIds((prev) => {
        const next = new Set(prev);
        missing.forEach((id) => next.add(id));
        return next;
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [ids, enteredIds]);

  const stopPulsing = React.useCallback((id: number) => {
    setPulsingIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const removeId = React.useCallback(
    (id: number) => {
      cacheRef.current.map.delete(id);
      setTrackedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      setEnteredIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      stopPulsing(id);
    },
    [stopPulsing],
  );

  if (ids.size === 0) return null;

  return (
    <g className={className}>
      {Array.from(ids).map((id) => {
        const isPulsingRequested = pulsingSet.has(id);
        const isPulsing = newPulsingIds.has(id);
        const isActive = isPulsingRequested || permanentSet.has(id);
        const isVisible = isActive && enteredIds.has(id);

        if (!cacheRef.current.map.has(id)) cacheRef.current.map.set(id, createHighlight(id));

        const content = cacheRef.current.map.get(id);
        if (!content) return null;

        return (
          <g
            key={id}
            className={`neoscope-halo-group${isVisible ? " is-visible" : ""}`}
            onTransitionEnd={(e) => {
              if (e.target === e.currentTarget && e.propertyName === "opacity" && !isActive) removeId(id);
            }}
          >
            <g
              className={`neoscope-halo-pulse${isPulsing ? " is-pulsing" : ""}`}
              onAnimationIteration={() => {
                if (!isPulsingRequested) stopPulsing(id);
              }}
            >
              {content}
            </g>
          </g>
        );
      })}
    </g>
  );
}

const CLICK_AND_HOVER: ReadonlySet<HitEventType> = new Set(["click", "hover"]);
const HOVER_ONLY: ReadonlySet<HitEventType> = new Set(["hover"]);

function resolveElementEvents(
  count: number,
  clickable: number[] | boolean,
  hoverable: number[] | boolean,
): (ReadonlySet<HitEventType> | null)[] {
  if (!clickable && !hoverable) return [];
  const clickSet = Array.isArray(clickable) ? new Set(clickable) : null;
  const hoverSet = Array.isArray(hoverable) ? new Set(hoverable) : null;

  const out: (ReadonlySet<HitEventType> | null)[] = new Array(count).fill(null);
  for (let i = 0; i < count; i++) {
    const canClick = clickable === true || (clickSet !== null && clickSet.has(i));
    const canHover = canClick || hoverable === true || (hoverSet !== null && hoverSet.has(i));
    if (canClick) out[i] = CLICK_AND_HOVER;
    else if (canHover) out[i] = HOVER_ONLY;
  }
  return out;
}
