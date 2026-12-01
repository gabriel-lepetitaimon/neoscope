import * as React from "react";
import {
  createNeoscopeRenderer,
  createNeoscopeStore,
  field,
  event,
  command,
  ModelSchema,
  recordOfDiscriminated,
  ViewerWidgetSchema,
  ViewerWidgetComponent,
} from "./framework-glue/base";
import { useZoomTransform } from "./utils/zoom-area-controller";
import { useSceneMouseEventListener, ModifierKey, useCursorStore } from "./utils/zoom-area-events";
import { asRect, asRectOrNull, Point, Rect, RectLike } from "./utils/geometry";
import { fieldRectOrNull } from "./framework-glue/basic-fields";
import { LayerSchemas, LayersRenderer } from "./layers-2d/layers-renderer";
import { ZoomViewport } from "./components/ZoomViewport";

/*************************************************************************
 *  === View2D MODEL ===
 *************************************************************************/
export const View2DSchema = {
  ...ViewerWidgetSchema,
  layers: recordOfDiscriminated("layer_type", LayerSchemas),
  domain: fieldRectOrNull(),
  leftRuler: field(true),
  topRuler: field(true),
  cursorGroup: field<string | number | null>(null),
  transformGroup: field<string | number | null>(null),
  onClick: event<(y: number, x: number, modifiers: Set<ModifierKey>) => void>(),
  resetView: command<() => void>(),
  onShowRect: command<(rect: RectLike, animate?: boolean) => void>(),
} satisfies ModelSchema;

const [createView2DStore, view2DStore] = createNeoscopeStore(View2DSchema);

/*************************************************************************
 *  === View2D COMPONENT ===
 *************************************************************************/
export const View2D: ViewerWidgetComponent<typeof View2DSchema> = ({ store }) => {
  // === UNPACK STATE ===
  const { onClick, resetView, onShowRect, leftRuler, topRuler, cursorGroup, transformGroup } = store.use();

  const fallbackCursorId = React.useId();
  const activeCursorGroup = cursorGroup ?? fallbackCursorId;

  // Compute domain from the store, or fallback to the bounding box of all layers if domain is null
  const domain = store.use(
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
  const [zoomState, zoomController, ref] = useZoomTransform(domain, 50, undefined, transformGroup);
  useSceneMouseEventListener(
    zoomController,
    { onClick: (ev) => onClick(ev.cursor.y, ev.cursor.x, ev.modifiers) },
    useCursorStore.getState(activeCursorGroup).setCursorPos,
  );
  resetView(() => zoomController.setZoom(0));
  onShowRect((rect, animate) => {
    zoomController.setVisibleRect(asRect(rect), "scene", animate ? { duration: 500 } : undefined);
  });

  const pixelSize = (zoomState.scale * domain.width) / zoomState.sceneDomain.width;

  // === RENDER ===
  return (
    <ZoomViewport
      zoomState={zoomState}
      zoomController={zoomController}
      viewportRef={ref}
      pixelSize={pixelSize}
      leftRuler={leftRuler}
      topRuler={topRuler}
      cursorGroup={activeCursorGroup}
      roundViewportCorners
    >
      {({ pixelSize, zoomState }) => (
        <LayersRenderer layersStore={store.sub("layers")} sceneDomain={zoomState.sceneDomain} pixelSize={pixelSize} />
      )}
    </ZoomViewport>
  );
};

export default createNeoscopeRenderer(() => <View2D store={view2DStore} />, createView2DStore, {
  maximizableHeight: true,
  resizeableHeight: 400,
});
