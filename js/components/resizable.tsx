import React, { useState, useRef } from "react";

interface HandleProps {
  onHeightChange: (newHeight: number) => void;
  minHeight?: number;
  maxHeight?: number;
  className?: string;
}

export const ResizeHeightHandle = ({ onHeightChange, minHeight, maxHeight, className }: HandleProps) => {
  const [isHighlighted, setIsHighlighted] = useState<boolean>(false);
  const dragStateRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null);
  const isHoveredRef = useRef(false);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();

    const container = e.currentTarget.parentElement;
    const startHeight = container ? container.getBoundingClientRect().height : 100;

    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight,
    };
    setIsHighlighted(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const deltaY = e.clientY - drag.startY;
    let newHeight = Math.round(drag.startHeight + deltaY);
    newHeight = Math.max(newHeight, minHeight ?? 10);
    if (maxHeight !== undefined) newHeight = Math.min(newHeight, maxHeight);

    onHeightChange(newHeight);
  };

  const endResizing = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = null;
    if (!isHoveredRef.current) {
      setIsHighlighted(false);
    }
  };

  return (
    <div
      className={className}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endResizing}
      onPointerCancel={endResizing}
      onLostPointerCapture={endResizing}
      onPointerEnter={() => {
        isHoveredRef.current = true;
        setIsHighlighted(true);
      }}
      onPointerLeave={() => {
        isHoveredRef.current = false;
        if (!dragStateRef.current) setIsHighlighted(false);
      }}
      style={{
        position: "absolute",
        bottom: "4px",
        right: "4px",
        width: "12px",
        height: "12px",
        cursor: "ns-resize",
        touchAction: "none",
        zIndex: 10,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "flex-end",
      }}
      title="Drag to adjust height"
    >
      {/* SVG d'une icône de redimensionnement à 2 lignes (Grip) */}
      <svg
        width="100%"
        height="100%"
        viewBox="0 0 10 10"
        style={{
          overflow: "visible",
          stroke: isHighlighted ? "var(--neoscope-highlight-color)" : "var(--neoscope-dim-foreground-color)",
          strokeWidth: 1.5,
          strokeLinecap: "round",
          pointerEvents: "none",
        }}
      >
        <line x1="8" y1="2" x2="2" y2="8" />
        <line x1="8" y1="5" x2="5" y2="8" />
      </svg>
    </div>
  );
};
