import * as React from "react";
import {
  cachedField,
  createNeoscopeRenderer,
  createNeoscopeStore,
  ModelSchema,
  event,
  command,
  useCache,
  ViewerWidgetSchema,
  ViewerWidgetComponent,
  field,
} from "./framework-glue/base";
import { useZoomTransform } from "./utils/zoom-area-controller";
import { ModifierKey, useCursorStore, useScenePointerEventListener } from "./utils/zoom-area-events";
import { asPoint, asRect, Point, PointLikeDict, Rect, RectLike } from "./utils/geometry";
import { ImageStr, parseImageString } from "./utils/image";

import { fieldRect } from "./framework-glue/basic-fields";
import { ZoomViewport } from "./components/ZoomViewport";
import { usePendingQueue } from "./utils/react";

/*************************************************************************
 *  === ImageViewer MODEL ===
 *************************************************************************/
export const ImageViewerSchema = {
  ...ViewerWidgetSchema,
  image: cachedField<ImageStr>({ width: 0, height: 0, data: "" }, { deserialize: (bytes) => parseImageString(bytes) }),
  domain: fieldRect(() => new Rect(new Point(0, 0), new Point(1, 1))),
  leftRuler: field(true),
  topRuler: field(true),
  cursorGroup: field<string | null>(null),
  transformGroup: field<string | null>(null),

  click: event<(y: number, x: number, modifiers: Set<ModifierKey>) => void>(),
  onResetView: command<(animate?: boolean) => void>(),
  onSetView: command<(rect: RectLike, animate: boolean, allow_zoom: "in-out" | "in" | "out" | "none") => void>(),
  onCenterView: command<(center: PointLikeDict, animate?: boolean) => void>(),
} satisfies ModelSchema;

const [createImageViewerStore, imgViewStore] = createNeoscopeStore(ImageViewerSchema);

/*************************************************************************
 *  === ImageViewer COMPONENT ===
 *************************************************************************/

export const ImageViewer: ViewerWidgetComponent<typeof ImageViewerSchema> = ({ store }) => {
  const {
    image,
    click,
    onResetView,
    onSetView,
    onCenterView,
    domain,
    leftRuler,
    topRuler,
    cursorGroup: cursor_group,
    transformGroup: transform_group,
  } = store.use();
  const [{ data }, loading] = useCache(image);

  const fallbackId = React.useId();
  const activeCursorGroup = cursor_group ?? fallbackId;

  const [zoomState, zoomController, ref] = useZoomTransform(domain, 50, undefined, transform_group);
  useScenePointerEventListener(
    zoomController,
    { onClick: (ev) => click(ev.cursor.y, ev.cursor.x, ev.modifiers) },
    React.useCallback((pos) => useCursorStore.getState(activeCursorGroup).setCursorPos(pos), [activeCursorGroup]),
  );

  const isViewportReady = zoomState.zoomArea.clientRect.checkStrictPositiveSize();
  const [delay] = usePendingQueue(!isViewportReady);

  onSetView((rect, animate, allow_zoom) => {
    delay(() =>
      zoomController.setVisibleRect(asRect(rect), "scene", animate ? { duration: 500 } : undefined, allow_zoom),
    );
  });
  onCenterView((center, animate) => {
    delay(() => zoomController.setCenter(asPoint(center), "scene", animate ? { duration: 500 } : undefined));
  });
  onResetView((animate) => delay(() => zoomController.setZoom(0, animate ? { duration: 500 } : undefined)));
  const pixelSize = (zoomState.scale * domain.width) / zoomState.sceneDomain.width;

  return (
    <ZoomViewport
      zoomState={zoomState}
      zoomController={zoomController}
      viewportRef={ref}
      pixelSize={pixelSize}
      leftRuler={leftRuler}
      topRuler={topRuler}
      cursorGroup={activeCursorGroup}
    >
      {({ pixelSize }) =>
        loading >= 1 ? (
          <img
            src={data}
            style={{ width: "100%", height: "100%", imageRendering: pixelSize < 7 ? "auto" : "pixelated" }}
          />
        ) : null
      }
    </ZoomViewport>
  );
};

export default createNeoscopeRenderer(() => <ImageViewer store={imgViewStore} />, createImageViewerStore, {
  maximizable: true,
  resizable: true,
  defaultHeight: 400,
});
