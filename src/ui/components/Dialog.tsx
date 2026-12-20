import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { nextFocusIndex } from "../keyboard-shortcuts";
import { useDialogPresence } from "./Presence";

export interface DialogProps {
  labelledBy: string;
  onRequestClose: () => void;
  children: ReactNode;
  className?: string;
  backdropClassName?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  selectInitialFocus?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export function Dialog({
  labelledBy,
  onRequestClose,
  children,
  className,
  backdropClassName,
  initialFocusRef,
  selectInitialFocus = false,
}: DialogProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const focusRestoredRef = useRef(false);
  const closing = useDialogPresence()?.closing ?? false;

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const target =
      initialFocusRef?.current ??
      cardRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
      cardRef.current;
    target?.focus();
    if (
      selectInitialFocus &&
      target instanceof HTMLInputElement &&
      typeof target.select === "function"
    ) {
      target.select();
    }
    return () => {
      if (!focusRestoredRef.current) {
        previousFocusRef.current?.focus?.();
      }
    };
    // Dialog lifecycle is mount/unmount; initial focus is captured once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // During a presence exit, restore focus to the trigger immediately and
  // ignore dialog input so a closing modal can never call onClose twice.
  useEffect(() => {
    if (closing) {
      if (!focusRestoredRef.current) {
        focusRestoredRef.current = true;
        previousFocusRef.current?.focus?.();
      }
      return;
    }
    if (!focusRestoredRef.current) {
      return;
    }
    focusRestoredRef.current = false;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !cardRef.current?.contains(active)) {
      previousFocusRef.current = active;
    }
    const target =
      initialFocusRef?.current ??
      cardRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ??
      cardRef.current;
    target?.focus();
    if (
      selectInitialFocus &&
      target instanceof HTMLInputElement &&
      typeof target.select === "function"
    ) {
      target.select();
    }
  }, [closing, initialFocusRef, selectInitialFocus]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (closing) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onRequestClose();
      return;
    }
    if (event.key === "Tab") {
      const container = cardRef.current;
      if (!container) {
        return;
      }
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((element) => !element.hasAttribute("disabled"));
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const currentIndex = focusables.indexOf(
        document.activeElement as HTMLElement,
      );
      const nextIndex = nextFocusIndex(
        currentIndex,
        focusables.length,
        event.shiftKey,
      );
      event.preventDefault();
      focusables[nextIndex]?.focus();
    }
  };

  return (
    <div
      className={backdropClassName ?? "modal-backdrop"}
      onMouseDown={(event) => {
        if (closing) {
          return;
        }
        if (event.target === event.currentTarget) {
          onRequestClose();
        }
      }}
    >
      <div
        ref={cardRef}
        className={className ?? "modal-card"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-hidden={closing ? true : undefined}
        data-state={closing ? "closing" : "open"}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        {children}
      </div>
    </div>
  );
}
