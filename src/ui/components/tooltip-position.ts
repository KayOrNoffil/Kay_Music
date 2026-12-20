export const TOOLTIP_SHOW_DELAY_MS = 450;

export interface TooltipAnchor {
  /** Horizontal center of the trigger in viewport coordinates. */
  centerX: number;
  /** Vertical center of the trigger (defaults to the middle of top/bottom). */
  centerY?: number;
  left?: number;
  right?: number;
  top: number;
  bottom: number;
}

export interface TooltipSize {
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export type TooltipSide = "top" | "bottom" | "left" | "right";

export interface TooltipPosition {
  left: number;
  top: number;
  side: TooltipSide;
}

/** Clamp a tooltip inside the viewport, flipping side when there is no room. */
export function clampTooltipPosition(
  anchor: TooltipAnchor,
  size: TooltipSize,
  viewport: ViewportSize,
  preferredSide: TooltipSide = "top",
  gap = 8,
  margin = 8,
): TooltipPosition {
  const maxLeft = Math.max(margin, viewport.width - margin - size.width);
  const maxTop = Math.max(margin, viewport.height - margin - size.height);
  const centerY = anchor.centerY ?? (anchor.top + anchor.bottom) / 2;

  if (preferredSide === "left" || preferredSide === "right") {
    const leftEdge = anchor.left ?? anchor.centerX;
    const rightEdge = anchor.right ?? anchor.centerX;
    let side: TooltipSide = preferredSide;
    let left =
      side === "right" ? rightEdge + gap : leftEdge - gap - size.width;
    if (side === "right" && left + size.width > viewport.width - margin) {
      side = "left";
      left = leftEdge - gap - size.width;
    } else if (side === "left" && left < margin) {
      side = "right";
      left = rightEdge + gap;
    }
    return {
      left: Math.min(maxLeft, Math.max(margin, left)),
      top: Math.min(maxTop, Math.max(margin, centerY - size.height / 2)),
      side,
    };
  }

  const left = Math.min(maxLeft, Math.max(margin, anchor.centerX - size.width / 2));
  const topSpace = anchor.top - gap - size.height;
  const bottomSpace = anchor.bottom + gap;
  let side: TooltipSide = preferredSide;
  let top = side === "top" ? topSpace : bottomSpace;

  if (side === "top" && top < margin) {
    side = "bottom";
    top = bottomSpace;
  } else if (side === "bottom" && top + size.height > viewport.height - margin) {
    side = "top";
    top = topSpace;
  }

  return {
    left,
    top: Math.min(maxTop, Math.max(margin, top)),
    side,
  };
}
