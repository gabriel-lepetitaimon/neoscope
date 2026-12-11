import * as React from "react";
import {
  createNeoscopeRenderer,
  createNeoscopeStore,
  field,
  InferModel,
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

const VIEWER_WIDGET_COMPONENTS = { View2D, ImageViewer } as unknown as Record<string, ViewerWidgetComponent<any>>;

// ==========================================
//   --- MOSAIC SCHEMA ---
// ==========================================
export const MosaicSchema = {
  ...ViewerWidgetSchema,
  widgets: recordOfDiscriminated("widget_type", ViewerWidgetSchemas),
  rows: field<number>(1),
  cols: field<number>(1),
  row_titles: field<string[] | null>(null),
  col_titles: field<string[] | null>(null),
  highlighted: field<number[] | null>(null),
} satisfies ModelSchema;

// Enregistrement récursif après initialisation de MosaicSchema
ViewerWidgetSchemas.Mosaic = MosaicSchema;

const [createMosaicStore, mosaicStore] = createNeoscopeStore(MosaicSchema);

// ==========================================
//   --- MOSAIC COMPONENT ---
// ==========================================
export const MosaicView: ViewerWidgetComponent<typeof MosaicSchema> = ({ store }) => {
  const { rows, cols, row_titles, col_titles, widgets, highlighted } = store.use();
  const highlightedSet = React.useMemo(() => new Set(highlighted ?? []), [highlighted]);
  const widgetsStore = store.sub("widgets");

  const hasRowHeaders = Boolean(row_titles && row_titles.length > 0);
  const hasColHeaders = Boolean(col_titles && col_titles.length > 0);

  const cellEntries = React.useMemo(() => {
    const arr: Array<{ rawKey: string; name?: string; model: InferModel<ViewerWidget> } | undefined> = new Array(
      rows * cols,
    );
    for (const [rawKey, model] of Object.entries(widgets)) {
      const sep = rawKey.indexOf("|");
      const idx = sep === -1 ? Number(rawKey) : Number(rawKey.slice(0, sep));
      if (!Number.isNaN(idx) && idx >= 0 && idx < arr.length) {
        arr[idx] = { rawKey, name: sep === -1 ? undefined : rawKey.slice(sep + 1), model };
      }
    }
    return arr;
  }, [widgets, rows, cols]);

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
          {col_titles?.[c] ?? ""}
        </div>,
      );
    }
  }

  for (let r = 0; r < rows; r++) {
    const gridRow = (hasColHeaders ? 2 : 1) + r;

    if (hasRowHeaders) {
      cells.push(
        <div key={`rh-${r}`} className="mosaic-row-header" style={{ gridRow, gridColumn: 1 }}>
          {row_titles?.[r] ?? ""}
        </div>,
      );
    }

    for (let c = 0; c < cols; c++) {
      const gridCol = (hasRowHeaders ? 2 : 1) + c;
      const linearIdx = r * cols + c;
      const entry = cellEntries[linearIdx];
      const isHighlighted = highlightedSet.has(linearIdx);

      cells.push(
        <div
          key={`cell-${r}-${c}`}
          className={`mosaic-cell${isHighlighted ? " is-highlighted" : ""}`}
          style={{ gridRow, gridColumn: gridCol }}
        >
          {entry && (
            <MosaicCell
              widgetType={entry.model.widget_type}
              widgetStore={widgetsStore.sub(entry.rawKey) as unknown as StoreBySchema<ViewerWidget>}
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

VIEWER_WIDGET_COMPONENTS.Mosaic = MosaicView as unknown as ViewerWidgetComponent<any>;

export default createNeoscopeRenderer(() => <MosaicView store={mosaicStore} />, createMosaicStore, {
  maximizable: true,
  resizable: true,
  defaultHeight: 500,
});
