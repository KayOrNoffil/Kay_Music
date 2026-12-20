import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  clampTooltipPosition,
  TOOLTIP_SHOW_DELAY_MS,
  type TooltipPosition,
  type TooltipSide,
} from "./tooltip-position";

export { TOOLTIP_SHOW_DELAY_MS } from "./tooltip-position";

export interface TooltipProps {
  content: ReactNode;
  side?: TooltipSide;
  children: ReactNode;
}

export function Tooltip({ content, side = "top", children }: TooltipProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<TooltipPosition | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  const show = useCallback(() => {
    if (!content) {
      return;
    }
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setOpen(true);
    }, TOOLTIP_SHOW_DELAY_MS);
  }, [clearTimer, content]);

  useEffect(() => clearTimer, [clearTimer]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        hide();
      }
    };
    const onViewportChange = () => hide();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open) {
      return;
    }
    const wrapper = triggerRef.current;
    const tooltip = tooltipRef.current;
    if (!wrapper || !tooltip) {
      return;
    }
    const target =
      (wrapper.firstElementChild as HTMLElement | null) ?? wrapper;
    const rect = target.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const next = clampTooltipPosition(
      {
        centerX: rect.left + rect.width / 2,
        centerY: rect.top + rect.height / 2,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      },
      { width: tipRect.width, height: tipRect.height },
      { width: window.innerWidth, height: window.innerHeight },
      side,
    );
    setPosition(next);
  }, [open, side, content]);

  return (
    <>
      <span
        ref={triggerRef}
        className="kay-tooltip-trigger"
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocusCapture={show}
        onBlurCapture={hide}
        onMouseDown={hide}
        onTouchStart={hide}
      >
        {children}
      </span>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={tooltipRef}
              id={tooltipId}
              role="tooltip"
              className={`kay-tooltip kay-tooltip--${position?.side ?? side}`}
              style={
                position
                  ? { left: `${position.left}px`, top: `${position.top}px` }
                  : { left: "0px", top: "0px", visibility: "hidden" }
              }
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
