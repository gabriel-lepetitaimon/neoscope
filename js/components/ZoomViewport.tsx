import * as React from "react";
import { ZoomAreaController, ZoomAreaState } from "../utils/zoom-area-controller";
import { useCursorStore } from "../utils/zoom-area-events";
import { HorizontalRuler, VerticalRuler } from "./RulerAxis";
import CursorOverlay from "./CursorOverlay";
import { WidgetLoadingBar } from "./LoadingBar";

import "../css/ZoomViewport2D.css";

export interface ZoomViewportProps {
  zoomState: ZoomAreaState;
  zoomController: ZoomAreaController;
  viewportRef: (node: HTMLElement | null) => void;
  pixelSize: number;
  leftRuler?: boolean;
  topRuler?: boolean;
  cursorGroup?: string | number | null;
  roundViewportCorners?: boolean;
  children: (ctx: { pixelSize: number; zoomState: ZoomAreaState }) => React.ReactNode;
}

export function ZoomViewport({
  zoomState,
  zoomController,
  viewportRef,
  pixelSize,
  leftRuler = true,
  topRuler = true,
  cursorGroup,
  roundViewportCorners = false,
  children,
}: ZoomViewportProps) {
  const thickness = 15;
  const bRad = thickness / 2;
  const anyRuler = leftRuler || topRuler;

  const sceneSize = zoomState.sceneDomain.size.multiply(zoomState.scale);
  const viewTopLeft = zoomState.zoomArea.viewSize
    .half()
    .subtract(zoomState.center.subtract(zoomState.sceneDomain.topLeft).multiply(zoomState.scale));

  const sceneTransform: React.CSSProperties = {
    width: `${sceneSize.x}px`,
    height: `${sceneSize.y}px`,
    position: "absolute",
    left: `${viewTopLeft.x}px`,
    top: `${viewTopLeft.y}px`,
  };

  const rulerProps = { thickness, zoomController, cursorGroup };

  return (
    <div
      className="Viewport2DWidget"
      style={{
        display: "grid",
        gridTemplateColumns: leftRuler ? `${thickness}px 1fr` : "1fr",
        gridTemplateRows: topRuler ? `${thickness}px 1fr` : "1fr",
      }}
    >
      {leftRuler && <VerticalRuler style={{ gridRow: topRuler ? 2 : 1, gridColumn: 1 }} {...rulerProps} />}
      {topRuler && <HorizontalRuler style={{ gridRow: 1, gridColumn: leftRuler ? 2 : 1 }} {...rulerProps} />}

      <div
        ref={viewportRef}
        className="Viewport2DContainer"
        style={{
          gridRow: topRuler ? 2 : 1,
          gridColumn: leftRuler ? 2 : 1,
          cursor: "crosshair",
          borderRadius: roundViewportCorners
            ? `${anyRuler ? 0 : bRad}px ${topRuler ? 0 : bRad}px ${bRad}px ${leftRuler ? 0 : bRad}px`
            : undefined,
        }}
      >
        <div className="Viewport2D">
          <div style={sceneTransform}>{children({ pixelSize, zoomState })}</div>
          <WidgetLoadingBar />
        </div>

        {cursorGroup != null && (
          <CursorOverlay
            sceneDomain={zoomState.sceneDomain}
            cursorPos={() => useCursorStore(cursorGroup, (state) => state.cursorPos || null)}
            transform={zoomState}
          />
        )}
      </div>
    </div>
  );
}
