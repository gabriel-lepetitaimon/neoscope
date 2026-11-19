import * as React from "react";
import * as d3 from "d3";
import { field, InferModel } from "../framework-glue/base";
import { BaseLayer2DSchema, memoLayer } from "./base-layer";
import { fieldDiscreteColorScale } from "../framework-glue/basic-fields";
import { DiscreteColorScale } from "../utils/color";
import { BSplineTuple, bsplineToSvgPath, PointTuple } from "../utils/geometry";

// Mapping des noms de symboles Python vers les types D3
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

// Désérialise edge_paths (accepte soit une BSpline brute, soit une liste de paires [BSpline, dasharray])
type NormalizedEdgePath = { bspline: BSplineTuple; dasharray?: string }[];

function deserializeEdgePaths(raw: any[] | null): NormalizedEdgePath[] | null {
  if (!raw) return null;
  return raw.map((item) => {
    if (!Array.isArray(item) || item.length === 0) return [];
    // Détecte si item est une liste de tuples [BSpline, dash_str] : item[0] a 2 éléments dont le 2e est une string
    if (Array.isArray(item[0]) && item[0].length === 2 && typeof item[0][1] === "string") {
      return item.map(([bspline, dash]: [BSplineTuple, string]) => ({
        bspline,
        dasharray: dash === "none" ? undefined : dash,
      }));
    }
    // Sinon, item est directement une BSplineTuple
    return [{ bspline: item as BSplineTuple }];
  });
}

// ==========================================
//   --- GRAPH LAYER SCHEMA ---
// ==========================================
export const GraphSchema = {
  ...BaseLayer2DSchema,
  node_pos: field<PointTuple[]>([]),
  edge_list: field<PointTuple[]>([]),
  edge_curves: field<PointTuple[][] | null>(null),
  edge_paths: field<NormalizedEdgePath[] | null>(null, {
    deserialize: deserializeEdgePaths,
  }),

  // Paramètres visuels
  node_symbol: field<SymbolName | SymbolName[]>("circle"),
  node_fill_color: fieldDiscreteColorScale(() => new DiscreteColorScale(["white"])),
  node_color: fieldDiscreteColorScale(() => new DiscreteColorScale(["black"])),
  node_size: field<number>(5.0),
  node_stroke_width: field<number>(1.0),
  edge_mode: field<"line" | "bspline" | "curve" | "auto">("line"),
  edge_color: fieldDiscreteColorScale(() => new DiscreteColorScale(["white"])),
  edge_width: field<number>(1.5), // Optionnel, utile pour contrôler l'épaisseur des arcs
};

// Générateur de ligne D3 convertissant [y, x] -> (x, y)
const d3LineGenerator = d3
  .line<PointTuple>()
  .x((d) => d[1])
  .y((d) => d[0]);

// ==========================================
//   --- GRAPH LAYER COMPONENT ---
// ==========================================
export const GraphLayer = memoLayer<typeof GraphSchema>(
  ({ model }) => {
    // 1. Pré-calcul des chemins d'arcs (edges)
    const renderedEdges = React.useMemo(() => {
      const edgePaths: React.ReactNode[] = [];
      const edgeCount = model.edge_list.length;

      for (let i = 0; i < edgeCount; i++) {
        const strokeColor = model.edge_color.get(i).toHex();
        const style = {
          stroke: strokeColor,
          style: {
            strokeWidth: `calc(${model.edge_width}px / var(--pixelSize))`,
          },
        };

        if ((model.edge_mode === "auto" || model.edge_mode === "bspline") && model.edge_paths?.[i]) {
          model.edge_paths[i].forEach((seg, segIdx) => {
            const d = bsplineToSvgPath(seg.bspline);
            if (!d) return;
            edgePaths.push(
              <path key={`e-${i}-${segIdx}`} d={d} fill="none" strokeDasharray={seg.dasharray} {...style} />,
            );
          });
        } else if ((model.edge_mode === "auto" || model.edge_mode === "curve") && model.edge_curves?.[i]) {
          const d = d3LineGenerator(model.edge_curves[i]);
          if (!d) continue;
          edgePaths.push(<path key={`e-${i}`} d={d} fill="none" {...style} />);
        } else if (model.edge_list[i]) {
          // Mode "line" par défaut : relie les deux nœuds (u, v) de edge_list
          const [uIdx, vIdx] = model.edge_list[i];
          const p0 = model.node_pos[uIdx];
          const p1 = model.node_pos[vIdx];
          if (!p0 || !p1) continue;
          edgePaths.push(<line key={`e-${i}`} x1={p0[1]} y1={p0[0]} x2={p1[1]} y2={p1[0]} {...style} />);
        }
      }
      return edgePaths;
    }, [
      model.edge_mode,
      model.edge_list,
      model.edge_curves,
      model.edge_paths,
      model.node_pos,
      model.edge_color,
      model.edge_width,
    ]);

    // 2. Pré-calcul des symboles de nœuds (nodes)
    // On génère le symbole D3 avec une aire normalisée (par ex. size = 1) et on le met à l'échelle via CSS
    const symbolPathCache = React.useMemo(() => {
      const cache = new Map<SymbolName, string>();
      const generator = d3.symbol().size(1); // Aire unitaire de référence
      for (const [name, symType] of Object.entries(D3_SYMBOL_MAP) as [SymbolName, d3.SymbolType][]) {
        cache.set(name, generator.type(symType)() ?? "");
      }
      return cache;
    }, []);

    const renderedNodes = React.useMemo(() => {
      const isSymbolArray = Array.isArray(model.node_symbol);
      // Rayon / facteur d'échelle dérivé de node_size (en pixels écran)
      const scaleFactor = model.node_size;

      return model.node_pos.map((pos, i) => {
        const [y, x] = pos;
        const symName = isSymbolArray ? (model.node_symbol[i] ?? "circle") : (model.node_symbol as SymbolName);
        const pathData = symbolPathCache.get(symName) ?? symbolPathCache.get("circle")!;

        const fillColor = model.node_fill_color.get(i).toHex();
        const strokeColor = model.node_color.get(i).toHex();

        return (
          <path
            key={`n-${i}`}
            d={pathData}
            fill={fillColor}
            stroke={strokeColor}
            style={{
              // Place le nœud en (x, y) dans l'espace image, puis applique une taille constante en pixels écran
              transform: `translate(${x}px, ${y}px) scale(calc(${scaleFactor} / var(--pixelSize)))`,
              // Compense le scale() du nœud pour que node_stroke_width reste exactement en pixels écran
              strokeWidth: `calc(${model.node_stroke_width}px / ${scaleFactor})`,
            }}
          />
        );
      });
    }, [
      model.node_pos,
      model.node_symbol,
      model.node_fill_color,
      model.node_color,
      model.node_size,
      model.node_stroke_width,
      symbolPathCache,
    ]);

    return (
      <g className="graph-layer">
        <g className="graph-edges">{renderedEdges}</g>
        <g className="graph-nodes">{renderedNodes}</g>
      </g>
    );
  },
  {
    name: "GraphLayer",
    rerenderOnPixelSizeChange: () => false, // pixelSize is updated via CSS only
  },
);
