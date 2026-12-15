import { useEffect, useRef } from "react";
import { Point, PointLikeDict } from "./geometry";
import { ZoomAreaController, ZoomAreaState } from "./zoom-area-controller";
import { createInstanciatedStore } from "./zustand";

type CursorStore = {
  cursorPos: PointLikeDict | null;
  setCursorPos: (pos: PointLikeDict | null) => void;
};
export const useCursorStore = createInstanciatedStore<CursorStore>("Viewer2D.cursor", (set) => ({
  cursorPos: null,
  setCursorPos: (pos) => set({ cursorPos: pos }),
}));

export interface PointerEventsListener {
  onDown?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  withDownOrClick?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  onUp?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  onMove?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  onEnter?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  onLeave?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  onClick?: (ev: ScenePointerEvent, ctrls: ZoomControls) => void;
  onWheel?: (ev: SceneWheelEvent, ctrls: ZoomControls) => void;
}

const DRAG_THRESHOLD_PX = 5;
const PINCH_THRESHOLD_PX = 4;

export function useScenePointerEventListener(
  zoomController: ZoomAreaController,
  userEvents?: PointerEventsListener,
  onCursorChange?: (cursor: Point | null) => void,
) {
  const userEventsRef = useRef(userEvents);
  userEventsRef.current = userEvents;

  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;
  useEffect(() => () => onCursorChange?.(null), [onCursorChange]);

  useEffect(() => {
    const area = zoomController.areaNode;
    if (!area) return;

    const prevTouchAction = area.style.touchAction;
    area.style.touchAction = "none";

    const zoomCtrls = new ZoomControls(zoomController, area, (c) => onCursorChangeRef.current?.(c));
    const zoomState = zoomController.state;
    const pointers = new Map<number, TrackedPointer>();

    let pinch: PinchState | null = null;

    const getUserEvents = (): PointerEventsListener => ({
      onDown: (ev, ctrls) => {
        const button = _buttonMap[ev.button];
        if (button === "left" || button === "middle" || ev.pointerType === "touch") {
          ctrls.startPan(ev);
        }
      },
      onWheel: (ev, ctrls) => {
        const delta = -ev.deltaY / 200;
        if (delta < 0 && zoomState.isMinZoom()) {
          const pan = zoomState.relativeCenter.subtract(0.5).clip_norm(-delta * 0.5);
          zoomController.panBy(pan.neg(), "relative", { duration: 200, cancelable: false });
        } else {
          ctrls.zoom(delta, ev.viewCursor, Math.abs(delta) >= 1);
        }
      },
      ...userEventsRef.current,
    });

    const releaseCaptureSafe = (pointerId: number) => {
      if (area.hasPointerCapture?.(pointerId)) area.releasePointerCapture(pointerId);
    };

    const getTwoPointers = (): [TrackedPointer, TrackedPointer] | null => {
      if (pointers.size !== 2) return null;
      const [p1, p2] = Array.from(pointers.values());
      return [p1, p2];
    };

    const resetAllPointers = () => {
      for (const id of pointers.keys()) releaseCaptureSafe(id);
      pointers.clear();
      pinch = null;
      if (zoomCtrls.panning) zoomCtrls.endPan();
      zoomCtrls.constrainView(true);
    };

    const onPointerDown = (ev: PointerEvent) => {
      ev.preventDefault();

      if (ev.pointerType !== "touch") {
        pointers.clear();
        pinch = null;
      } else {
        for (const [id, p] of pointers) {
          if (p.downEvent.pointerType !== "touch") pointers.delete(id);
        }
        if (pointers.size >= 2) {
          pointers.clear();
          pinch = null;
        }
      }

      const sceneEv = createScenePointerEvent(ev, zoomState, null);
      pointers.set(ev.pointerId, {
        startPos: sceneEv.cursorView,
        lastPos: sceneEv.cursorView,
        dragging: false,
        downEvent: sceneEv,
      });
      area.setPointerCapture?.(ev.pointerId);

      if (pointers.size === 2) {
        if (zoomCtrls.panning) zoomCtrls.endPan();
        onCursorChangeRef.current?.(null);
        const [p1, p2] = Array.from(pointers.values());
        pinch = {
          phase: "active",
          lastDist: p2.lastPos.subtract(p1.lastPos).norm(),
          lastMid: p1.lastPos.add(p2.lastPos).divide(2),
        };
      }
    };

    const onPointerMove = (ev: PointerEvent) => {
      let tracked = pointers.get(ev.pointerId);

      // Clean up stale mouse/pen entry if buttons were released outside the window
      if (tracked && ev.pointerType !== "touch" && ev.buttons === 0) {
        pointers.delete(ev.pointerId);
        releaseCaptureSafe(ev.pointerId);
        if (pointers.size < 2) pinch = null;
        if (zoomCtrls.panning) zoomCtrls.endPan();
        tracked = undefined;
      }

      const sceneEv = createScenePointerEvent(ev, zoomState, tracked?.lastPos ?? null);
      if (tracked) tracked.lastPos = sceneEv.cursorView;

      // 1. Two-finger pinch-to-zoom + pan
      if (pointers.size === 2 && tracked && pinch && pinch.phase !== "releasing") {
        ev.preventDefault();
        const [p1, p2] = Array.from(pointers.values());
        const dist = p2.lastPos.subtract(p1.lastPos).norm();
        const mid = p1.lastPos.add(p2.lastPos).divide(2);

        if (pinch.lastDist > 0 && dist > 0) {
          if (pinch.phase === "zooming" || Math.abs(dist - pinch.lastDist) > PINCH_THRESHOLD_PX) {
            pinch.phase = "zooming";
            zoomCtrls.zoom(Math.log2(dist / pinch.lastDist), mid, false, false);
            pinch.lastDist = dist;
          }
        }
        zoomCtrls.pan(mid.subtract(pinch.lastMid).neg(), false, "view", false);
        pinch.lastMid = mid;
        return;
      }

      // 2. Active single-pointer drag / pan
      if (tracked) {
        ev.preventDefault();
        if (!tracked.dragging) {
          if (sceneEv.cursorView.subtract(tracked.startPos).norm() < DRAG_THRESHOLD_PX) return;
          tracked.dragging = true;
          const uEvents = getUserEvents();
          uEvents.onDown?.(tracked.downEvent, zoomCtrls);
          uEvents.withDownOrClick?.(tracked.downEvent, zoomCtrls);
        }

        if (zoomCtrls.panning && zoomCtrls.initialEvent?.pointerId === ev.pointerId) {
          zoomCtrls.lastEvent = sceneEv;
          zoomCtrls.pan(sceneEv.movementView.neg(), false, "view");
        } else {
          if (ev.pointerType !== "touch") onCursorChangeRef.current?.(sceneEv.cursor);
          getUserEvents().onMove?.(sceneEv, zoomCtrls);
        }
        return;
      }

      // 3. Hover move (mouse or hovering pen)
      if (ev.pointerType !== "touch") {
        onCursorChangeRef.current?.(sceneEv.cursor);
        getUserEvents().onMove?.(sceneEv, zoomCtrls);
      }
    };

    const releasePointer = (pointerId: number, isCancel: boolean) => {
      const tracked = pointers.get(pointerId);
      pointers.delete(pointerId);
      releaseCaptureSafe(pointerId);

      if (!tracked) return false;

      if (isCancel || pinch !== null) {
        if (zoomCtrls.panning) zoomCtrls.endPan();
        for (const remaining of pointers.values()) remaining.dragging = true;

        if (pointers.size === 0) {
          pinch = null;
          zoomCtrls.constrainView(true);
        } else if (pinch) pinch.phase = "releasing";
        return true;
      }
      return false;
    };

    const onPointerUpOrCancel = (ev: PointerEvent) => {
      const tracked = pointers.get(ev.pointerId);
      const sceneEv = createScenePointerEvent(ev, zoomState, tracked?.lastPos ?? null);
      if (!tracked) return;

      if (releasePointer(ev.pointerId, ev.type === "pointercancel")) return;

      const uEvents = getUserEvents();
      if (!tracked.dragging) {
        uEvents.onClick?.(sceneEv, zoomCtrls);
        uEvents.withDownOrClick?.(sceneEv, zoomCtrls);
      } else if (zoomCtrls.panning && zoomCtrls.initialEvent?.pointerId === ev.pointerId) {
        zoomCtrls.endPan();
        zoomCtrls.constrainView(true);
        if (ev.pointerType !== "touch") onCursorChangeRef.current?.(sceneEv.cursor);
      } else {
        uEvents.onUp?.(sceneEv, zoomCtrls);
      }
    };

    const onLostPointerCapture = (ev: PointerEvent) => {
      if (!pointers.has(ev.pointerId)) return;
      if (
        !releasePointer(ev.pointerId, false) &&
        zoomCtrls.panning &&
        zoomCtrls.initialEvent?.pointerId === ev.pointerId
      ) {
        zoomCtrls.endPan();
        zoomCtrls.constrainView(true);
      }
    };

    const onPointerEnter = (ev: PointerEvent) => {
      if (ev.pointerType === "touch") return;
      const sceneEv = createScenePointerEvent(ev, zoomState, null);
      getUserEvents().onEnter?.(sceneEv, zoomCtrls);
      onCursorChangeRef.current?.(sceneEv.cursor);
    };

    const onPointerLeave = (ev: PointerEvent) => {
      if (pointers.has(ev.pointerId)) return; // Captured pointer stays active until pointerup
      const sceneEv = createScenePointerEvent(ev, zoomState, null);
      getUserEvents().onLeave?.(sceneEv, zoomCtrls);
      if (ev.pointerType !== "touch") onCursorChangeRef.current?.(null);
    };

    const wheelEL = (ev: WheelEvent) => {
      const onWheel = getUserEvents().onWheel;
      if (onWheel) {
        ev.preventDefault();
        onWheel(createSceneWheelEvent(ev, zoomState), zoomCtrls);
      }
    };

    area.addEventListener("pointerdown", onPointerDown);
    area.addEventListener("pointermove", onPointerMove);
    area.addEventListener("pointerup", onPointerUpOrCancel);
    area.addEventListener("pointercancel", onPointerUpOrCancel);
    area.addEventListener("pointerenter", onPointerEnter);
    area.addEventListener("pointerleave", onPointerLeave);
    area.addEventListener("wheel", wheelEL, { passive: false });
    area.addEventListener("lostpointercapture", onLostPointerCapture);
    window.addEventListener("blur", resetAllPointers);

    return () => {
      area.style.touchAction = prevTouchAction;
      area.removeEventListener("pointerdown", onPointerDown);
      area.removeEventListener("pointermove", onPointerMove);
      area.removeEventListener("pointerup", onPointerUpOrCancel);
      area.removeEventListener("pointercancel", onPointerUpOrCancel);
      area.removeEventListener("pointerenter", onPointerEnter);
      area.removeEventListener("pointerleave", onPointerLeave);
      area.removeEventListener("wheel", wheelEL);
      zoomCtrls.endPan();
    };
  }, [zoomController, zoomController.areaNode]);
}

/************************************
 *  === Event types and helpers ===
 *************************************/
export type ModifierKey = "alt" | "ctrl" | "shift" | "meta";
export type MouseButton = "left" | "middle" | "right" | "back" | "forward";

const _buttonMap: Record<number, MouseButton> = {
  0: "left",
  1: "middle",
  2: "right",
  3: "back",
  4: "forward",
};

interface BaseInputEvent {
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  button: number;
  buttons: number[];
  modifiers: ModifierKey[];
}

export interface ScenePointerEvent extends BaseInputEvent {
  cursor: Point;
  cursorView: Point;
  movement: Point;
  movementView: Point;
  pointerId: number;
  pointerType: "mouse" | "pen" | "touch";
  pressure: number;
  tiltX: number;
  tiltY: number;
}

function createBaseInputEvent(ev: MouseEvent | WheelEvent): BaseInputEvent {
  const modifiers: ModifierKey[] = [];
  if (ev.altKey) modifiers.push("alt");
  if (ev.ctrlKey) modifiers.push("ctrl");
  if (ev.shiftKey) modifiers.push("shift");
  if (ev.metaKey) modifiers.push("meta");

  const buttons: number[] = [];
  let b = ev.buttons;
  while (b > 0) {
    const lowestBit = b & -b;
    buttons.push(lowestBit);
    b &= ~lowestBit;
  }

  return {
    altKey: ev.altKey,
    ctrlKey: ev.ctrlKey,
    shiftKey: ev.shiftKey,
    metaKey: ev.metaKey,
    button: ev.button,
    buttons,
    modifiers,
  };
}

function createScenePointerEvent(
  ev: PointerEvent,
  zoomAreaState: ZoomAreaState,
  lastPosView: Point | null,
): ScenePointerEvent {
  const cursorView = zoomAreaState.client2view(new Point(ev.y, ev.x));
  const movementView = lastPosView ? cursorView.subtract(lastPosView) : new Point(0, 0);
  return {
    ...createBaseInputEvent(ev),
    cursor: zoomAreaState.view2scene(cursorView),
    cursorView,
    movement: movementView.divide(zoomAreaState.scale),
    movementView,
    pointerId: ev.pointerId,
    pointerType: (ev.pointerType as "mouse" | "pen" | "touch") || "mouse",
    pressure: ev.pressure,
    tiltX: ev.tiltX,
    tiltY: ev.tiltY,
  };
}

export interface SceneWheelEvent extends BaseInputEvent {
  cursor: Point;
  viewCursor: Point;
  deltaX: number;
  deltaY: number;
}

function createSceneWheelEvent(ev: WheelEvent, zoomAreaState: ZoomAreaState): SceneWheelEvent {
  let { deltaX, deltaY } = ev;
  switch (ev.deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      deltaX *= 16;
      deltaY *= 16;
      break;
    case WheelEvent.DOM_DELTA_PAGE:
      deltaX *= 800;
      deltaY *= 800;
      break;
  }
  const viewCursor = zoomAreaState.client2view(ev.y, ev.x);
  return {
    ...createBaseInputEvent(ev),
    cursor: zoomAreaState.view2scene(viewCursor),
    viewCursor,
    deltaX,
    deltaY,
  };
}

/************************************
 *  === Zoom controller ===
 *************************************/
class ZoomControls {
  public panning = false;
  public initialEvent: ScenePointerEvent | undefined = undefined;
  public lastEvent: ScenePointerEvent | undefined = undefined;

  constructor(
    protected controller: ZoomAreaController,
    protected area: HTMLElement,
    protected onCursorChange?: (cursor: Point | null) => void,
  ) {}

  startPan(ev: ScenePointerEvent): void {
    this.onCursorChange?.(null);
    this.panning = true;
    this.lastEvent = ev;
    this.initialEvent = ev;
  }

  endPan(): void {
    this.panning = false;
    this.lastEvent = undefined;
    this.initialEvent = undefined;
  }

  pan(translate: Point, animate: boolean = false, coord: "view" | "scene" = "view", constrain: boolean = true): void {
    if (translate.isZero()) return;
    this.controller.panBy(translate, coord, { ...(animate && { duration: 200, cancelable: false }), constrain });
  }

  zoom(factor: number, center?: Point, animate: boolean = false, constrain: boolean = true): void {
    this.controller.zoomBy(factor, {
      ...(animate && { duration: 200, cancelable: false }),
      zoomCenter: center,
      coord: "view",
      constrain,
    });
  }

  constrainView(animate: boolean = false): void {
    const t = this.controller.state.transform;
    const contrainedT = this.controller.state.zoomArea.constraintTransform(t);
    if (!this.controller.state.zoomArea.isSameTransform(contrainedT, t)) {
      this.controller.setTransform(contrainedT, {
        ...(animate && { duration: 200, cancelable: false }),
        constrain: false,
      });
    }
  }
}

interface TrackedPointer {
  startPos: Point;
  lastPos: Point;
  dragging: boolean;
  downEvent: ScenePointerEvent;
}

type PinchPhase = "active" | "zooming" | "releasing";

interface PinchState {
  phase: PinchPhase;
  lastDist: number;
  lastMid: Point;
}
