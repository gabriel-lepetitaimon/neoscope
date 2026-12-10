import * as React from "react";
import "../css/Slider.css";

export interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  dimmed?: boolean;
  className?: string;
  style?: React.CSSProperties;
  onChange: (value: number) => void;
  onInteractionStart?: () => void;
  onInteractionEnd?: () => void;
}

export const Slider: React.FC<SliderProps> = ({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  disabled = false,
  dimmed = false,
  className,
  style,
  onChange,
  onInteractionStart,
  onInteractionEnd,
}) => {
  const isInteractingRef = React.useRef(false);
  const startCbRef = React.useRef(onInteractionStart);
  const endCbRef = React.useRef(onInteractionEnd);
  startCbRef.current = onInteractionStart;
  endCbRef.current = onInteractionEnd;

  const endInteraction = React.useCallback(() => {
    window.removeEventListener("pointerup", endInteraction);
    if (isInteractingRef.current) {
      isInteractingRef.current = false;
      endCbRef.current?.();
    }
  }, []);

  const startInteraction = () => {
    if (disabled || isInteractingRef.current) return;
    isInteractingRef.current = true;
    startCbRef.current?.();
    window.addEventListener("pointerup", endInteraction);
  };

  React.useEffect(() => endInteraction, [endInteraction]);

  const span = max - min;
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0;

  return (
    <input
      type="range"
      className={className ? `neoscope-slider ${className}` : "neoscope-slider"}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={value}
      onPointerDown={startInteraction}
      onBlur={endInteraction}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      style={
        {
          "--slider-percent": `${ratio * 100}%`,
          opacity: dimmed ? 0.45 : undefined,
          ...style,
        } as React.CSSProperties
      }
    />
  );
};
