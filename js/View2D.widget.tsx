import * as React from "react";
import {
  createNeoscopeRenderer,
  createNeoscopeStore,
  field,
  event,
  command,
  ModelSchema,
  recordOfDiscriminated,
} from "./framework-glue/base";
import { useZoomTransform, ZoomAreaController } from "./utils/zoom-area-controller";
import { useSceneMouseEventListener, ModifierKey } from "./utils/zoom-area-events";
import { asRect, asRectOrNull, Point, PointLike, Rect, RectLike } from "./utils/geometry";
import RulerAxis from "./components/RulerAxis";

import "./css/ImageViewer.css";
import CursorOverlay from "./components/CursorOverlay";
import { createInstanciatedStore } from "./utils/zustand";
import { fieldRectOrNull } from "./framework-glue/basic-fields";
import { LayerSchemas, LayersRenderer } from "./layers-2d/layers-renderer";
import { WidgetLoadingBar } from "./components/LoadingBar";

/*************************************************************************
 *  === View2D MODEL ===
 *************************************************************************/
const View2DSchema = {
  layers: recordOfDiscriminated("layer_type", LayerSchemas),
  domain: fieldRectOrNull(),
  leftRuler: field(true),
  topRuler: field(true),
  onClick: event<(y: number, x: number, modifiers: Set<ModifierKey>) => void>(),
  resetView: command<() => void>(),
  onShowRect: command<(rect: RectLike, animate?: boolean) => void>(),
} satisfies ModelSchema;

const [createView2DStore, view2DStore] = createNeoscopeStore(View2DSchema);

type CursorStore = {
  cursorPos: PointLike | null;
  setCursorPos: (pos: PointLike | null) => void;
};
const useCursorStore = createInstanciatedStore<CursorStore>("ImageViewer.cursor", (set) => ({
  cursorPos: null,
  setCursorPos: (pos) => set({ cursorPos: pos }),
}));

/*************************************************************************
 *  === ImageViewer COMPONENT ===
 *************************************************************************/

const View2D = () => {
  // === UNPACK STATE ===
  const syncCursor = 0;
  const { onClick, resetView, onShowRect, leftRuler, topRuler } = view2DStore.use();

  // Compute domain from the store, or fallback to the bounding box of all layers if domain is null
  const domain = view2DStore.use(
    (s) => {
      let d = asRectOrNull(s.domain);
      if (!d) {
        d = Object.values(s.layers).reduce(
          (acc, layer) => (layer.bbox ? acc.union(layer.transform.apply(layer.bbox)) : acc),
          Rect.EMPTY,
        );
      }
      return d.isEmpty() ? new Rect(new Point(0, 0), new Point(1, 1)) : d;
    },
    (a, b) => a.equals(b),
  );

  // === USE ZOOM CONTROLLER ===
  const [zoomState, zoomController, ref] = useZoomTransform(domain, 50);
  useSceneMouseEventListener(
    zoomController,
    { onClick: (ev) => onClick(ev.cursor.y, ev.cursor.x, ev.modifiers) },
    useCursorStore.getState(syncCursor).setCursorPos,
  );
  resetView(() => zoomController.setZoom(0));
  onShowRect((rect, animate) => {
    zoomController.setVisibleRect(asRect(rect), "scene", animate ? { duration: 500 } : undefined);
  });

  // --- Scene Transform ---
  const t = zoomState;
  const sceneSize = t.sceneDomain.size.multiply(zoomState.scale);
  const viewTopLeft = t.zoomArea.viewSize.half().subtract(t.center.subtract(t.sceneDomain.topLeft).multiply(t.scale));

  const sceneTransform: React.CSSProperties = {
    width: `${sceneSize.x}px`,
    height: `${sceneSize.y}px`,
    position: "absolute",
    left: `${viewTopLeft.x}px`,
    top: `${viewTopLeft.y}px`,
  };
  const pixelSize = (zoomState.scale * domain.width) / zoomState.sceneDomain.width;

  // === RENDER ===
  const rulerProps: RulerProps = {
    thickness: 15,
    zoomController: zoomController,
    cursorInstance: syncCursor,
  };
  const bRad = rulerProps.thickness / 2;
  const anyRuler = leftRuler || topRuler;

  return (
    <div
      className="ImageViewerWidget"
      style={{
        display: "grid",
        gridTemplateColumns: leftRuler ? `${rulerProps.thickness}px 1fr` : "1fr",
        gridTemplateRows: topRuler ? `${rulerProps.thickness}px 1fr` : "1fr",
      }}
    >
      {leftRuler && <VerticalRuler style={{ gridRow: topRuler ? 2 : 1, gridColumn: 1 }} {...rulerProps} />}
      {topRuler && <HorizontalRuler style={{ gridRow: 1, gridColumn: leftRuler ? 2 : 1 }} {...rulerProps} />}

      <div
        ref={ref}
        className="ImageViewportContainer"
        style={{
          gridRow: topRuler ? 2 : 1,
          gridColumn: leftRuler ? 2 : 1,
          cursor: "crosshair",
          borderRadius: `${anyRuler ? 0 : bRad}px ${topRuler ? 0 : bRad}px ${bRad}px ${leftRuler ? 0 : bRad}px`,
        }}
      >
        <div className={"ImageViewport"}>
          <div style={sceneTransform}>
            <LayersRenderer
              layersStore={view2DStore.sub("layers")}
              sceneDomain={zoomState.sceneDomain}
              pixelSize={pixelSize}
            />
          </div>
          <WidgetLoadingBar />
        </div>

        <CursorOverlay
          sceneDomain={zoomState.sceneDomain}
          cursorPos={() => useCursorStore(syncCursor, (state) => state.cursorPos || null)}
          transform={zoomState}
        />
      </div>
    </div>
  );
};

export default createNeoscopeRenderer(() => <View2D />, createView2DStore, {
  maximizableHeight: true,
  resizeableHeight: 400,
});

/*************************************************************************
 * === HORIZONTAL AND VERTICAL RULER ===
 *************************************************************************/
interface RulerProps {
  thickness: number;
  zoomController: ZoomAreaController;
  cursorInstance: number;
  style?: React.CSSProperties;
}
function HorizontalRuler({ thickness, zoomController, cursorInstance, style }: RulerProps) {
  return (
    <RulerAxis
      orientation={"horizontal"}
      center={() => zoomController.state.center.x}
      cursorPos={() =>
        useCursorStore(cursorInstance, (state) => (state.cursorPos ? Math.round(state.cursorPos.x) : null))
      }
      onPanCenter={(delta) => zoomController.panHorizontallyBy(delta)}
      onSetCenter={(x) => zoomController.setCenterX(x)}
      axisInterval={{ start: zoomController.state.sceneDomain.left, end: zoomController.state.sceneDomain.right }}
      style={style}
      thickness={thickness}
      scale={() => zoomController.state.scale}
    />
  );
}
function VerticalRuler({ thickness, zoomController, cursorInstance, style }: RulerProps) {
  return (
    <RulerAxis
      orientation={"vertical"}
      center={() => zoomController.state.center.y}
      cursorPos={() =>
        useCursorStore(cursorInstance, (state) => (state.cursorPos ? Math.round(state.cursorPos.y) : null))
      }
      onPanCenter={(delta) => zoomController.panVerticallyBy(delta)}
      onSetCenter={(y) => zoomController.setCenterY(y)}
      axisInterval={{ start: zoomController.state.sceneDomain.top, end: zoomController.state.sceneDomain.bottom }}
      style={style}
      thickness={thickness}
      scale={() => zoomController.state.scale}
    />
  );
}
