import * as React from "react";
import {
  createNeoscopeRenderer,
  createNeoscopeStore,
  field,
  ModelSchema,
  recordOfDiscriminated,
  StoreBySchema,
  ViewerWidget,
  ViewerWidgetComponent,
  ViewerWidgetSchema,
} from "./framework-glue/base";
import { View2DSchema, View2D } from "./View2D.widget";
import { ImageViewerSchema, ImageViewer } from "./ImageViewer.widget";

import "./css/Mosaic.css";

// ==========================================
//   --- VIEWER WIDGET REGISTRY ---
// ==========================================
export const ViewerWidgetSchemas: Record<string, ViewerWidget> = {
  View2D: View2DSchema,
  ImageViewer: ImageViewerSchema,
};

const VIEWER_WIDGET_COMPONENTS: Record<string, ViewerWidgetComponent<any>> = { View2D, ImageViewer };

// ==========================================
//   --- MOSAIC SCHEMA ---
// ==========================================
export const MosaicSchema = {
  ...ViewerWidgetSchema,
  widgets: recordOfDiscriminated("widget_type", ViewerWidgetSchemas),
  rows: field<number>(1),
  cols: field<number>(1),
  row_headers: field<string[] | null>(null),
  col_headers: field<string[] | null>(null),
  highlighted: field<string[] | null>(null),
} satisfies ModelSchema;

// Enregistrement récursif après initialisation de MosaicSchema
ViewerWidgetSchemas.Mosaic = MosaicSchema;

const [createMosaicStore, mosaicStore] = createNeoscopeStore(MosaicSchema);

// ==========================================
//   --- MOSAIC COMPONENT ---
// ==========================================
export const MosaicView: ViewerWidgetComponent<typeof MosaicSchema> = ({ store }) => {
  const { rows, cols, row_headers, col_headers, widgets, highlighted } = store.use();
  const highlightedSet = React.useMemo(() => new Set(highlighted ?? []), [highlighted]);
  const widgetsStore = store.sub("widgets");

  const hasRowHeaders = Boolean(row_headers && row_headers.length > 0);
  const hasColHeaders = Boolean(col_headers && col_headers.length > 0);

  // Associe chaque cellule soit par sa clé "r,c", soit séquentiellement dans l'ordre du dictionnaire
  const orderedKeys = React.useMemo(() => Object.keys(widgets), [widgets]);

  const gridStyle: React.CSSProperties = {
    display: "grid",
    width: "100%",
    height: "100%",
    gap: "4px",
    gridTemplateColumns: hasRowHeaders ? `auto repeat(${cols}, minmax(0, 1fr))` : `repeat(${cols}, minmax(0, 1fr))`,
    gridTemplateRows: hasColHeaders ? `auto repeat(${rows}, minmax(0, 1fr))` : `repeat(${rows}, minmax(0, 1fr))`,
  };

  const cells: React.ReactNode[] = [];

  if (hasColHeaders) {
    if (hasRowHeaders) {
      cells.push(<div key="corner" className="mosaic-corner" />);
    }
    for (let c = 0; c < cols; c++) {
      cells.push(
        <div
          key={`ch-${c}`}
          className="mosaic-col-header"
          style={{ gridRow: 1, gridColumn: (hasRowHeaders ? 2 : 1) + c }}
        >
          {col_headers?.[c] ?? ""}
        </div>,
      );
    }
  }

  for (let r = 0; r < rows; r++) {
    const gridRow = (hasColHeaders ? 2 : 1) + r;

    if (hasRowHeaders) {
      cells.push(
        <div key={`rh-${r}`} className="mosaic-row-header" style={{ gridRow, gridColumn: 1 }}>
          {row_headers?.[r] ?? ""}
        </div>,
      );
    }

    for (let c = 0; c < cols; c++) {
      const gridCol = (hasRowHeaders ? 2 : 1) + c;
      const coordKey = `${r},${c}`;
      const cellKey = coordKey in widgets ? coordKey : orderedKeys[r * cols + c];
      const widgetModel = cellKey ? widgets[cellKey] : undefined;
      const isHighlighted = Boolean(cellKey && highlightedSet.has(cellKey));

      cells.push(
        <div
          key={`cell-${r}-${c}`}
          className={`mosaic-cell${isHighlighted ? " is-highlighted" : ""}`}
          style={{ gridRow, gridColumn: gridCol }}
        >
          {widgetModel && (
            <MosaicCell
              widgetType={widgetModel.widget_type}
              widgetStore={widgetsStore.sub(cellKey) as unknown as StoreBySchema<ViewerWidget>}
            />
          )}
        </div>,
      );
    }
  }

  return (
    <div className="MosaicWidget" style={gridStyle}>
      {cells}
    </div>
  );
};

const MosaicCell = React.memo(function MosaicCell({
  widgetType,
  widgetStore,
}: {
  widgetType: string;
  widgetStore: StoreBySchema<ViewerWidget>;
}) {
  const Component = VIEWER_WIDGET_COMPONENTS[widgetType];
  if (!Component) throw new Error(`Unknown widget type: ${widgetType}`);
  return <Component store={widgetStore} />;
});

VIEWER_WIDGET_COMPONENTS.Mosaic = MosaicView;

export default createNeoscopeRenderer(() => <MosaicView store={mosaicStore} />, createMosaicStore, {
  maximizableHeight: true,
  resizeableHeight: 500,
});
