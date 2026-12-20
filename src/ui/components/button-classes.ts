export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

/** Pure class mapping so variant/size behavior is testable without a DOM. */
export function buttonClassName(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
  className?: string,
): string {
  const classes = ["kay-button"];
  if (variant === "ghost") {
    classes.push("ghost");
  } else if (variant === "danger") {
    // Danger keeps the ghost shape and adds danger hover/active treatment,
    // matching the existing destructive ghost buttons.
    classes.push("ghost", "danger");
  } else if (variant === "secondary") {
    classes.push("secondary");
  }
  if (size === "sm") {
    classes.push("kay-button-sm");
  }
  if (className) {
    classes.push(className);
  }
  return classes.join(" ");
}
