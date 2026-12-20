// Minimal presence helper for CSS enter/exit transitions (Phase 1).
// Keeps a closing subtree mounted for the CSS exit duration, blocks new
// interaction through context + CSS, and never delays unmount under Reduced
// Motion. No animation library is involved.

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { prefersReducedMotion } from "../reduced-motion.ts";

/** Keep in sync with the CSS exit duration (--duration-quick = 160ms). */
export const PRESENCE_EXIT_MS = 160;

export interface DialogPresenceValue {
  closing: boolean;
}

export const DialogPresenceContext =
  createContext<DialogPresenceValue | null>(null);

export function useDialogPresence(): DialogPresenceValue | null {
  return useContext(DialogPresenceContext);
}

export interface PresenceProps {
  open: boolean;
  exitMs?: number;
  children: ReactNode;
}

export function Presence({
  open,
  exitMs = PRESENCE_EXIT_MS,
  children,
}: PresenceProps) {
  const [rendered, setRendered] = useState(open);
  const lastChildrenRef = useRef<ReactNode>(children);
  const sessionRef = useRef(0);
  const previousOpenRef = useRef(open);

  if (open) {
    lastChildrenRef.current = children;
  }
  if (open && !previousOpenRef.current) {
    // A reopen while an exit is still on screen must start a fresh subtree
    // (fresh local state, fresh initial focus), not recycle the closing one.
    sessionRef.current += 1;
  }
  previousOpenRef.current = open;

  const reduced = !open && prefersReducedMotion();

  useEffect(() => {
    if (open) {
      if (!rendered) {
        setRendered(true);
      }
      return;
    }
    if (!rendered) {
      return;
    }
    if (prefersReducedMotion()) {
      setRendered(false);
      return;
    }
    const timer = window.setTimeout(() => setRendered(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, rendered, exitMs]);

  if (!open && (!rendered || reduced)) {
    return null;
  }
  const closing = !open;
  const content = open ? children : lastChildrenRef.current;
  return (
    <DialogPresenceContext.Provider value={{ closing }}>
      <div
        className="presence-root"
        data-state={closing ? "closing" : "open"}
      >
        <div key={sessionRef.current} className="presence-session">
          {content}
        </div>
      </div>
    </DialogPresenceContext.Provider>
  );
}
