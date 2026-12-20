import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Tooltip } from "./Tooltip";
import type { TooltipSide } from "./tooltip-position";

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "title"> {
  /** Required accessible name (sets aria-label). */
  label: string;
  /** Optional custom tooltip; replaces native title so they never duplicate. */
  tooltip?: string;
  tooltipSide?: TooltipSide;
  children: ReactNode;
}

export function IconButton({
  label,
  tooltip,
  tooltipSide = "top",
  className,
  type = "button",
  children,
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      {...rest}
      type={type}
      aria-label={label}
      className={className ? `kay-icon-button ${className}` : "kay-icon-button"}
    >
      {children}
    </button>
  );
  if (!tooltip) {
    return button;
  }
  return (
    <Tooltip content={tooltip} side={tooltipSide}>
      {button}
    </Tooltip>
  );
}
