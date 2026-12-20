import type { ReactNode } from "react";

export interface SectionHeaderProps {
  eyebrow?: ReactNode;
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  titleClassName?: string;
}

export function SectionHeader({
  eyebrow,
  title,
  actions,
  className,
  titleClassName,
}: SectionHeaderProps) {
  return (
    <div className={className ? `library-head ${className}` : "library-head"}>
      <div>
        {eyebrow !== undefined && <p className="eyebrow">{eyebrow}</p>}
        <h2
          className={
            titleClassName ? `library-title ${titleClassName}` : "library-title"
          }
        >
          {title}
        </h2>
      </div>
      {actions && <div className="library-actions">{actions}</div>}
    </div>
  );
}
