// KAY KINETIC-04 — TEMPORARY, DEV-only diagnostics for the clock/reset audit.
// Zero behavior change: every call is a guarded no-op unless diagnostics are
// explicitly enabled. Remove this file (and its call sites) after KINETIC-04.
//
// Enable:
//   - Node harness:      KINETIC_DIAG=1 before the first import
//   - Browser (vite dev): localStorage.setItem("KINETIC_DIAG", "1")
//
// Read results:
//   - console: key events also print via console.warn
//   - globalThis.__kayKineticDiag.dump() / .events() / .summary()

export type KineticDiagPayload = Record<string, unknown>;

export interface KineticDiagEvent {
  seq: number;
  wallMs: number;
  monoMs: number;
  kind: string;
  payload: KineticDiagPayload;
}

const MAX_EVENTS = 12000;

const buffer: KineticDiagEvent[] = [];
let seqCounter = 0;
let diagScenario = "";

/** Events that justify a console line even when the ring buffer is read later. */
const LOUD_KINDS = new Set([
  "reset",
  "resume",
  "clock-moving",
  "clock-source-switch",
  "transition-killed",
]);

function detectEnabled(): boolean {
  try {
    // Node harness: `process.env.KINETIC_DIAG === "1"` (no @types/node needed).
    const nodeProcess = (globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }).process;
    if (nodeProcess && nodeProcess.env && nodeProcess.env.KINETIC_DIAG === "1") {
      return true;
    }
  } catch {
    // non-Node runtime without process — ignore
  }
  try {
    if (typeof localStorage !== "undefined") {
      return window.localStorage.getItem("KINETIC_DIAG") === "1";
    }
  } catch {
    // storage unavailable (tests/SSR) — ignore
  }
  return false;
}

function monotonicMs(): number {
  try {
    if (typeof performance !== "undefined") {
      return performance.now();
    }
  } catch {
    // ignore
  }
  return Date.now();
}

export const kineticDiag = {
  isEnabled(): boolean {
    return enabledFlag;
  },
  setEnabled(next: boolean): void {
    enabledFlag = next;
    if (next) {
      installGlobal();
    }
  },
  /** Tag subsequent events with a scenario label (harness convenience). */
  scenario(label: string): void {
    diagScenario = label;
    kineticDiag.emit("scenario", { label });
  },
  emit(kind: string, payload: KineticDiagPayload = {}): void {
    if (!enabledFlag) {
      return;
    }
    const event: KineticDiagEvent = {
      seq: ++seqCounter,
      wallMs: Date.now(),
      monoMs: monotonicMs(),
      kind,
      payload,
    };
    if (diagScenario && kind !== "scenario") {
      event.payload.scenario = diagScenario;
    }
    buffer.push(event);
    if (buffer.length > MAX_EVENTS) {
      buffer.splice(0, buffer.length - MAX_EVENTS);
    }
    if (LOUD_KINDS.has(kind)) {
      // Compact single line; full structs live in the ring buffer / dump().
      try {
        console.warn(
          `[KINETIC-DIAG] ${kind}`,
          JSON.stringify(event.payload),
        );
      } catch {
        // console unavailable — ring buffer still holds the event
      }
    }
  },
  events(): KineticDiagEvent[] {
    return buffer.slice();
  },
  eventsOf(kind: string): KineticDiagEvent[] {
    return buffer.filter((event) => event.kind === kind);
  },
  last(kind: string): KineticDiagEvent | null {
    for (let index = buffer.length - 1; index >= 0; index -= 1) {
      if (buffer[index].kind === kind) {
        return buffer[index];
      }
    }
    return null;
  },
  clear(): void {
    buffer.length = 0;
    seqCounter = 0;
    diagScenario = "";
  },
  summary(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const event of buffer) {
      counts[event.kind] = (counts[event.kind] ?? 0) + 1;
    }
    return counts;
  },
  dump(): string {
    return buffer
      .map((event) =>
        `${event.seq} ${event.kind} ${JSON.stringify(event.payload)}`,
      )
      .join("\n");
  },
};

let enabledFlag = detectEnabled();

function installGlobal(): void {
  try {
    const host = globalThis as {
      __kayKineticDiag?: unknown;
    };
    if (host.__kayKineticDiag !== kineticDiag) {
      host.__kayKineticDiag = kineticDiag;
    }
  } catch {
    // ignore (frozen global in some tests)
  }
}

if (enabledFlag) {
  installGlobal();
}
