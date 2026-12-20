import type { ReactNode } from "react";

export interface EmptyStateProps {
  title: ReactNode;
  copy?: ReactNode;
  children?: ReactNode;
  role?: "alert" | "status";
  className?: string;
}

export function EmptyState({
  title,
  copy,
  children,
  role,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={className ? `library-empty ${className}` : "library-empty"}
      role={role}
    >
      <p className="library-empty-title">{title}</p>
      {copy !== undefined && <p className="library-empty-copy">{copy}</p>}
      {children}
    </div>
  );
}
