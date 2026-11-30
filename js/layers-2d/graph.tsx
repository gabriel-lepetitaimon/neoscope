import * as React from "react";
import * as d3 from "d3";
import { field, subModel } from "../framework-glue/base";
import { BaseLayer2DSchema, memoLayer } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";
import { DiscreteColorScale } from "../utils/color";
import { PointTuple } from "../utils/geometry";
import { BSpline, BSplineRenderOptions, fieldBSpline } from "../utils/bezier";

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
  color: fieldDiscreteColorScale(() => new DiscreteColorScale(["white"])),
  stroke_color: fieldDiscreteColorScale(() => new DiscreteColorScale(["white"])),
  size: field<number | number[]>(10.0),
  line_width: field<number>(2.0),
};

export const GraphEdgesSchema = {
  adj_list: field<[number, number][]>([]),
  curve: field<PointTuple[][] | null>(null),
  bspline: fieldBSpline(),
  label: field<string[] | "index" | null>(null),
  mode: field<"line" | "bspline" | "curve" | "auto">("auto"),
  color: fieldDiscreteColorScale(() => new DiscreteColorScale(["white"])),
  line_width: field<number | number[]>(3.0),
  mid_arrow: field<ArrowDirection | ArrowDirection[]>(0),
};

export const GraphSchema = {
  ...BaseLayer2DSchema,
  nodes: subModel(GraphNodesSchema),
  edges: subModel(GraphEdgesSchema),
};

function resolveLabelText(labelField: string[] | "index" | null, index: number): string | null {
  if (!labelField) return null;
  if (labelField === "index") return String(index);
  return labelField[index] ?? null;
}
// ==========================================
//   --- GRAPH LAYER COMPONENT ---
// ==========================================
export const GraphLayer = memoLayer<typeof GraphSchema>(
  ({ model }) => {
    const { nodes, edges } = model;

    // 1. Pre-compute edge paths and optional mid-arrows
    const [edgePaths, edgeLabels] = React.useMemo(() => {
      const edgePaths: React.ReactNode[] = [];
      const edgeLabels: React.ReactNode[] = [];
      const edgeCount = edges.adj_list.length;
      const lineWidth = edges.line_width;
      const midArrow = edges.mid_arrow;

      for (let i = 0; i < edgeCount; i++) {
        let spline: BSpline | null = null;

        if ((edges.mode === "auto" || edges.mode === "bspline") && edges.bspline?.[i]) {
          spline = edges.bspline[i];
        } else if ((edges.mode === "auto" || edges.mode === "curve") && edges.curve?.[i]) {
          spline = BSpline.fromPolyline(edges.curve[i]);
        } else if (edges.adj_list[i]) {
          const [uIdx, vIdx] = edges.adj_list[i];
          const p0 = nodes.pos[uIdx];
          const p1 = nodes.pos[vIdx];
          if (p0 && p1) spline = BSpline.fromPolyline([p0, p1]);
        }

        if (!spline || spline.length === 0) continue;

        const strokeColor = edges.color.get(i);
        const strokeHexColor = strokeColor.toHex();
        const width = Array.isArray(lineWidth) ? (lineWidth[i] ?? 3.0) : lineWidth;
        const arrowDir: ArrowDirection = Array.isArray(midArrow) ? (midArrow[i] ?? 0) : midArrow;
        let arrow: BSplineRenderOptions["arrow"] | undefined = undefined;
        if (arrowDir !== 0) {
          arrow = {
            relativePos: 0.5,
            direction: arrowDir === 1 ? "forward" : "reverse",
            size: 8 + width,
            strokeWidth: width,
          };
        }

        edgePaths.push(
          ...spline.renderPaths({
            keyPrefix: `e-${i}`,
            stroke: strokeHexColor,
            style: { strokeWidth: `calc(${width}px / var(--pixelSize))` },
            arrow,
          }),
        );

        const labelText = resolveLabelText(edges.label, i);
        if (labelText !== null && labelText !== "") {
          const u = spline.relativePosToT(0.5);
          const mid = spline.evaluate(u);
          const delta = spline.evaluateTangent(u).rot90().normalized().multiply(10);
          if (mid) {
            edgeLabels.push(
              <text
                key={`el-${i}`}
                x={delta.x}
                y={delta.y}
                fill={strokeHexColor}
                style={{
                  transform: `translate(${mid.x}px, ${mid.y}px) scale(calc(1 / var(--pixelSize)))`,
                  textAnchor: "middle",
                  dominantBaseline: "middle",
                  fontSize: "13px",
                  fontFamily: "sans-serif",
                  fontWeight: "bold",
                  filter: strokeColor.isDark() ? "url(#neoscope-label-halo-light)" : "url(#neoscope-label-halo-dark)",
                  pointerEvents: "none",
                  userSelect: "none",
                  textDecoration: "overline",
                }}
              >
                {labelText}
              </text>,
            );
          }
        }
      }
      return [edgePaths, edgeLabels];
    }, [
      edges.mode,
      edges.adj_list,
      edges.curve,
      edges.bspline,
      edges.color,
      edges.label,
      edges.line_width,
      edges.mid_arrow,
      nodes.pos,
    ]);

    // 2. Pre-compute node symbols with unit area (size = 1), scaled in screen pixels via CSS
    const symbolPathCache = React.useMemo(() => {
      const cache = new Map<SymbolName, string>();
      const generator = d3.symbol().size(1);
      for (const [name, symType] of Object.entries(D3_SYMBOL_MAP) as [SymbolName, d3.SymbolType][]) {
        cache.set(name, generator.type(symType)() ?? "");
      }
      return cache;
    }, []);

    const [nodePaths, nodeLabels] = React.useMemo(() => {
      const symbol = nodes.symbol;

      const nodePaths: React.ReactNode[] = [];
      const nodeLabels: React.ReactNode[] = [];

      nodes.pos.forEach((pos, i) => {
        const [y, x] = pos;
        const symName = Array.isArray(symbol) ? (symbol[i] ?? "circle") : symbol;
        const pathData = symbolPathCache.get(symName) ?? symbolPathCache.get("circle")!;
        const nodeSize = Array.isArray(nodes.size) ? (nodes.size[i] ?? 10.0) : nodes.size;
        const fillColor = nodes.color.get(i).toHex();
        const strokeColor = nodes.stroke_color.get(i);
        const strokeHexColor = strokeColor.toHex();

        const offsetPx = Math.sqrt(nodeSize) + nodes.line_width + 2;

        nodePaths.push(
          <path
            key={`n-${i}`}
            d={pathData}
            fill={fillColor}
            stroke={strokeHexColor}
            style={{
              // Place the node at (x, y) in scene space, then apply a constant screen-pixel size
              transform: `translate(${x}px, ${y}px) scale(calc(${nodeSize} / var(--pixelSize)))`,
              // Compensate node scaling so nodes.line_width stays exact in screen pixels
              strokeWidth: `calc(${nodes.line_width}px / ${nodeSize})`,
            }}
          />,
        );

        const labelText = resolveLabelText(nodes.label, i);
        if (labelText !== null && labelText !== "") {
          nodeLabels.push(
            <text
              key={`nl-${i}`}
              x={offsetPx}
              y={-offsetPx}
              fill={strokeHexColor}
              style={{
                transform: `translate(${x}px, ${y}px) scale(calc(1 / var(--pixelSize)))`,
                textAnchor: "start",
                dominantBaseline: "alphabetic",
                fontSize: "13px",
                fontFamily: "sans-serif",
                fontWeight: "bold",
                filter: strokeColor.isDark() ? "url(#neoscope-label-halo-light)" : "url(#neoscope-label-halo-dark)",
                pointerEvents: "none",
                userSelect: "none",
              }}
            >
              {labelText}
            </text>,
          );
        }
      });

      return [nodePaths, nodeLabels];
    }, [
      nodes.pos,
      nodes.symbol,
      nodes.color,
      nodes.stroke_color,
      nodes.size,
      nodes.line_width,
      nodes.label,
      symbolPathCache,
    ]);

    return (
      <g className="graph-layer">
        <g className="graph-edges">{edgePaths}</g>
        <g className="graph-nodes">{nodePaths}</g>
        <g className="graph-edge-labels">{edgeLabels}</g>
        <g className="graph-node-labels">{nodeLabels}</g>
      </g>
    );
  },
  {
    name: "GraphLayer",
    rerenderOnPixelSizeChange: () => false, // pixelSize is updated via CSS only
  },
);
