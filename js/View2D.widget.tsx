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
import { useScenePointerEventListener, useCursorStore } from "./utils/zoom-area-events";
import { asPoint, asRect, asRectOrNull, Point, PointLikeDict, Rect, RectLike } from "./utils/geometry";
import { fieldRectOrNull } from "./framework-glue/basic-fields";
import { LayerSchemas, LayersRenderer } from "./layers-2d/layers-renderer";
import { ClickEvent, pointerEventToClickEvent, ZoomViewport } from "./components/ZoomViewport";
import { usePendingQueue } from "./utils/react";
import { useHitMap } from "./utils/hitmap";

/*************************************************************************
 *  === View2D MODEL ===
 *************************************************************************/
interface View2DClickEvent extends ClickEvent {
  element: { path: string[]; id: number } | null;
}

export const View2DSchema = {
  ...ViewerWidgetSchema,
  layers: recordOfDiscriminated("layer_type", LayerSchemas),
  domain: fieldRectOrNull(),
  left_ruler: field(true),
  top_ruler: field(true),
  cursor_group: field<string | number | null>(null),
  transform_group: field<string | number | null>(null),
  click: event<(event: View2DClickEvent) => void>(),
  hover: event<(event: View2DClickEvent) => void>(),
  onSetView: command<(rect: RectLike, animate: boolean, allow_zoom: "in-out" | "in" | "out" | "none") => void>(),
  onCenterView: command<(center: PointLikeDict, animate?: boolean) => void>(),
  onResetView: command<(animate: boolean) => void>(),
} satisfies ModelSchema;

const [createView2DStore, view2DStore] = createNeoscopeStore(View2DSchema);

/*************************************************************************
 *  === View2D COMPONENT ===
 *************************************************************************/
export const View2D: ViewerWidgetComponent<typeof View2DSchema> = ({ store }) => {
  const {
    click,
    hover,
    onCenterView,
    onSetView,
    onResetView,
    left_ruler: leftRuler,
    top_ruler: topRuler,
    cursor_group: cursorGroup,
    transform_group: transformGroup,
  } = store.use();

  const fallbackCursorId = React.useId();
  const activeCursorGroup = cursorGroup ?? fallbackCursorId;

  // Compute domain from the store, or fallback to the bounding box of all layers if domain is null
  const [domain, isDomainReady] = store.use(
    (s): [Rect, boolean] => {
      let d = asRectOrNull(s.domain);
      const hasLayers = Object.keys(s.layers).length > 0;
      if (!d) {
        d = Object.values(s.layers).reduce((acc, layer) => acc.union(layer._bbox), Rect.EMPTY);
      }
      const ready = !d.isEmpty() || !hasLayers;
      return [d.isEmpty() ? new Rect(new Point(0, 0), new Point(1, 1)) : d, ready];
    },
    ([a, ra], [b, rb]) => ra === rb && a.equals(b),
  );

  // === USE ZOOM CONTROLLER ===
  const [zoomState, zoomController, ref] = useZoomTransform(domain, 50, undefined, transformGroup);
  const pixelSize = (zoomState.scale * domain.width) / zoomState.sceneDomain.width;

  const isViewportReady = zoomState.zoomArea.clientRect.checkStrictPositiveSize();
  const [delay] = usePendingQueue(!isDomainReady || !isViewportReady);

  const setCursorPos = React.useCallback(
    (pos: Point | null) => useCursorStore.getState(activeCursorGroup).setCursorPos(pos),
    [activeCursorGroup],
  );

  onSetView((rect, animate, allow_zoom) => {
    delay(() =>
      zoomController.setVisibleRect(asRect(rect), "scene", animate ? { duration: 500 } : undefined, allow_zoom),
    );
  });
  onCenterView((center, animate) => {
    delay(() => zoomController.setCenter(asPoint(center), "scene", animate ? { duration: 500 } : undefined));
  });
  onResetView((animate) => delay(() => zoomController.setZoom(0, animate ? { duration: 500 } : undefined)));

  // === HitMap ===
  const { Provider: HitMapProvider, hit } = useHitMap(store.path);
  const hoveredRef = React.useRef<{ target: string[]; elemID: number } | null>(null);

  useScenePointerEventListener(
    zoomController,
    {
      onClick: (ev) => {
        const hitAnchor = hit(ev.cursor, "click", pixelSize, ev.pointerId);
        click({
          ...pointerEventToClickEvent(ev),
          element: hitAnchor ? { path: hitAnchor.target, id: hitAnchor.elemID } : null,
        });
      },
      onMove: (ev) => {
        const hitAnchor = hit(ev.cursor, "hover", pixelSize, ev.pointerId);
        const prev = hoveredRef.current;
        const changed =
          (hitAnchor === null) !== (prev === null) ||
          (hitAnchor !== null &&
            prev !== null &&
            (hitAnchor.elemID !== prev.elemID || hitAnchor.target.join(".") !== prev.target.join(".")));

        if (changed) {
          console.log("hover changed", hitAnchor, prev);
          hoveredRef.current = hitAnchor ? { target: hitAnchor.target, elemID: hitAnchor.elemID } : null;
          hover({
            ...pointerEventToClickEvent(ev),
            element: hitAnchor ? { path: hitAnchor.target, id: hitAnchor.elemID } : null,
          });
        }
      },
    },
    setCursorPos,
  );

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
        <HitMapProvider>
          <LayersRenderer layersStore={store.sub("layers")} sceneDomain={zoomState.sceneDomain} pixelSize={pixelSize} />
        </HitMapProvider>
      )}
    </ZoomViewport>
  );
};

export default createNeoscopeRenderer(() => <View2D store={view2DStore} />, createView2DStore, {
  maximizable: true,
  resizable: true,
  defaultHeight: 400,
});
