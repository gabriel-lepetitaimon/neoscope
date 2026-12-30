import * as React from "react";
import { CSSProperties } from "react";
import { asPoint, PointLikeDict, Rect } from "../utils/geometry";
import { ZoomAreaState } from "../utils/zoom-area-controller";
import { useCursorStore } from "../utils/zoom-area-events";

interface CursorOverlayProps {
  sceneDomain: Rect;
  cursorGroup?: string | number | null;
  cursorPos?: PointLikeDict | null;
  transform: ZoomAreaState;
}

export default function CursorOverlay({ cursorGroup, cursorPos: directCursorPos, transform }: CursorOverlayProps) {
  const storeCursorPos = useCursorStore(cursorGroup ?? "__disabled__", (state) =>
    cursorGroup != null ? state.cursorPos : null,
  );
  const relCursorPos = directCursorPos !== undefined ? directCursorPos : storeCursorPos;
  const cursorPos = relCursorPos != null ? transform.scene2view(asPoint(relCursorPos)) : null;

  if (cursorPos == null) return null;

  const svgStyle: CSSProperties = {
    position: "absolute",
    left: 0,
    top: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
  };

  return (
    <svg style={svgStyle}>
      <rect
        x={cursorPos.x - 1.5}
        y={cursorPos.y - 1.5}
        width={3}
        height={3}
        fill="white"
        stroke="grey"
        strokeWidth={1}
      />
    </svg>
  );
}
