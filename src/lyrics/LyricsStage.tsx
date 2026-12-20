import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  lineDistanceClass,
  type LyricsView,
} from "./lyrics-presentation";
import type { LyricsSeekSelection } from "./lyrics-seek";

interface LyricsStageProps {
  view: LyricsView;
  onSeekLine?: (selection: LyricsSeekSelection) => void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function LyricsStage({ view, onSeekLine }: LyricsStageProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLOListElement>(null);
  const activeRowRef = useRef<HTMLLIElement>(null);
  const previousIndexRef = useRef<number | null>(null);
  const activeIndexRef = useRef(-1);
  const [autoFollow, setAutoFollow] = useState(true);
  const autoFollowRef = useRef(true);
  autoFollowRef.current = autoFollow;
  const lineCount = view.kind === "lines" ? view.lines.length : 0;
  const activeIndex = view.kind === "lines" ? view.activeIndex : -1;

  const disableAutoFollow = useCallback(() => {
    setAutoFollow((current) => (current ? false : current));
  }, []);

  const resumeAutoFollow = useCallback(() => {
    setAutoFollow(true);
    scrollToActiveRef.current(prefersReducedMotion() ? "auto" : "smooth");
  }, []);

  const scrollToActive = useCallback((behavior: ScrollBehavior) => {
    const viewport = viewportRef.current;
    const row = activeRowRef.current;
    if (!viewport || !row) {
      return;
    }

    const rowRect = row.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const rowTop = viewport.scrollTop + rowRect.top - viewportRect.top;
    const target =
      rowRect.height >= viewport.clientHeight
        ? rowTop
        : rowTop - (viewport.clientHeight - rowRect.height) / 2;

    viewport.scrollTo({
      top: Math.min(maxTop, Math.max(0, target)),
      behavior,
    });
  }, []);
  const scrollToActiveRef = useRef(scrollToActive);
  scrollToActiveRef.current = scrollToActive;

  useLayoutEffect(() => {
    activeIndexRef.current = activeIndex;

    if (view.kind !== "lines") {
      previousIndexRef.current = null;
      setAutoFollow(true);
      return;
    }

    if (activeIndex < 0) {
      previousIndexRef.current = activeIndex;
      return;
    }

    if (!autoFollow) {
      previousIndexRef.current = activeIndex;
      return;
    }

    const previous = previousIndexRef.current;
    const behavior =
      previous === null || previous < 0 || prefersReducedMotion()
        ? "auto"
        : "smooth";

    scrollToActive(behavior);
    previousIndexRef.current = activeIndex;
  }, [activeIndex, autoFollow, lineCount, scrollToActive, view.kind]);

  useEffect(() => {
    if (view.kind !== "lines" || typeof ResizeObserver === "undefined") {
      return;
    }

    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (activeIndexRef.current >= 0 && autoFollowRef.current) {
        scrollToActive("auto");
      }
    });
    observer.observe(viewport);
    observer.observe(track);
    return () => observer.disconnect();
  }, [scrollToActive, view.kind]);

  if (view.kind === "status") {
    return (
      <div
        className={`lyrics-stage lyrics-stage-status lyrics-status-${view.state.toLowerCase()}`}
        role="status"
        aria-live="polite"
        aria-busy={view.state === "SEARCHING"}
      >
        {view.state === "SEARCHING" && (
          <div className="lyrics-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        )}
        <p className="lyrics-status-title">{view.title}</p>
        <p className="lyrics-status-detail">{view.detail}</p>
      </div>
    );
  }

  if (view.kind === "plain") {
    return (
      <div className="lyrics-stage lyrics-stage-plain">
        <div
          className="lyrics-plain"
          role="region"
          aria-label="Plain lyrics"
          tabIndex={0}
        >
          {view.plain}
        </div>
        <p className="lyrics-plain-note">LINE SYNC UNAVAILABLE</p>
      </div>
    );
  }

  const canSeekLines =
    view.source === "LIVE" && typeof onSeekLine === "function";
  const canResumeFollow = !autoFollow && activeIndex >= 0 && view.kind === "lines";

  return (
    <div className="lyrics-stage">
      {canResumeFollow && (
        <button
          type="button"
          className="lyrics-follow-button"
          onClick={resumeAutoFollow}
        >
          К ТЕКУЩЕЙ СТРОКЕ
        </button>
      )}
      <div
        ref={viewportRef}
        className="lyrics-viewport"
        tabIndex={0}
        aria-label={
          view.source === "LIVE" ? "Synchronized lyrics viewport" : "Demo lyrics viewport"
        }
        onWheel={disableAutoFollow}
        onTouchMove={disableAutoFollow}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) {
            disableAutoFollow();
          }
        }}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(
              event.key,
            )
          ) {
            disableAutoFollow();
          }
        }}
      >
        <ol
          ref={trackRef}
          className="lyrics-track"
          aria-label={
            view.source === "LIVE" ? "Synchronized lyrics" : "Demo lyrics"
          }
        >
          {view.lines.map((line, index) => {
            const isActive = index === view.activeIndex;
            const startTimeMs = line.startTimeMs;
            const isSeekable =
              canSeekLines &&
              typeof startTimeMs === "number" &&
              Number.isFinite(startTimeMs) &&
              startTimeMs >= 0;
            const seekLine = () => {
              if (onSeekLine && typeof startTimeMs === "number") {
                onSeekLine({ lineIndex: index, positionMs: startTimeMs });
              }
            };
            return (
              <li
                key={`${index}-${line.text}`}
                ref={isActive ? activeRowRef : undefined}
                className={[
                  "lyrics-row",
                  lineDistanceClass(index, view.activeIndex),
                  `density-${line.density}`,
                  isSeekable ? "is-seekable" : null,
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-current={isActive ? "true" : undefined}
              >
                {isSeekable ? (
                  <button
                    type="button"
                    className="lyrics-row-action"
                    onClick={seekLine}
                  >
                    <span className="lyrics-row-text">{line.text}</span>
                  </button>
                ) : (
                  <span className="lyrics-row-text">{line.text}</span>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
