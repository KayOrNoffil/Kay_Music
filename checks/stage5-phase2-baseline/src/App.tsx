import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import "./App.css";
import {
  isAudioFrame,
  isDemoStatus,
  type AudioFrame,
  type DemoStatus,
} from "./audio-contract";
import {
  MODE_LABELS,
  VISUAL_MODES,
  type VisualMode,
} from "./visual-engine-core";
import { KayVisualizer } from "./visualizer";
import { probeWebGL2, type WebGL2Probe } from "./webgl2";

const TRACK_TITLE = "VIOLET STATIC";
const TRACK_META = "KAY SYNTHETIC SESSION";
const LYRICS = [
  "WE ARE MADE OF LIGHT AND NOISE",
  "EVERY BEAT A SMALL UNIVERSE",
  "HOLD THE MOMENT IN YOUR HANDS",
  "LET THE VIOLET FILL THE ROOM",
  "SIGNAL RISING THROUGH THE STATIC",
  "THIS IS ONLY A DEMO SONG",
] as const;

type IpcState = "connecting" | "live" | "paused" | "offline" | "error";

function makeClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `kay-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function formatDemoTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60)
    .toString()
    .padStart(2, "0");
  const seconds = (totalSeconds % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 5h3.5v14H7V5Zm6.5 0H17v14h-3.5V5Z" />
    </svg>
  );
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const visualizerRef = useRef<KayVisualizer | null>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLSpanElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const ipcFramesRef = useRef<HTMLElement>(null);
  const clientIdRef = useRef("");
  const lastFrameAtRef = useRef(0);
  const invalidFrameRef = useRef(false);
  const activeLyricRef = useRef(0);

  const [mode, setMode] = useState<VisualMode>("player");
  const [fps, setFps] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [ipcState, setIpcState] = useState<IpcState>("connecting");
  const [ipcError, setIpcError] = useState<string | null>(null);
  const [demoStatus, setDemoStatus] = useState<DemoStatus | null>(null);
  const [activeLyric, setActiveLyric] = useState(0);
  const [audioAlive, setAudioAlive] = useState(false);
  const [webgl2, setWebgl2] = useState<WebGL2Probe | null>(null);

  const isTauriRuntime =
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  useEffect(() => {
    setWebgl2(probeWebGL2());
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const visualizer = new KayVisualizer(canvas, {
      onFps: (value) => setFps(value),
    });
    visualizerRef.current = visualizer;
    visualizer.start();

    return () => {
      visualizer.destroy();
      visualizerRef.current = null;
    };
  }, []);

  useEffect(() => {
    visualizerRef.current?.setMode(mode);
  }, [mode]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setAudioAlive(performance.now() - lastFrameAtRef.current < 1200);
    }, 800);

    return () => window.clearInterval(interval);
  }, []);

  const startDemo = useCallback(async () => {
    setIpcError(null);
    setAudioAlive(false);
    lastFrameAtRef.current = 0;

    if (!isTauriRuntime) {
      setIpcState("offline");
      setIsPlaying(true);
      visualizerRef.current?.start();
      return;
    }

    try {
      const status = await invoke<DemoStatus>("start_demo_audio", {
        clientId: clientIdRef.current,
      });
      if (isDemoStatus(status)) {
        setDemoStatus(status);
      }
      setIpcState("live");
      setIsPlaying(true);
      visualizerRef.current?.start();
    } catch (error) {
      setIpcError(error instanceof Error ? error.message : String(error));
      setIpcState("error");
      setIsPlaying(false);
      visualizerRef.current?.start();
    }
  }, [isTauriRuntime]);

  const pauseDemo = useCallback(async () => {
    setIsPlaying(false);
    setIpcState("paused");
    setAudioAlive(false);
    lastFrameAtRef.current = 0;
    visualizerRef.current?.stop();

    if (isTauriRuntime) {
      try {
        await invoke<DemoStatus>("stop_demo_audio", {
          clientId: clientIdRef.current,
        });
      } catch (error) {
        setIpcError(error instanceof Error ? error.message : String(error));
      }
    }
  }, [isTauriRuntime]);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      void pauseDemo();
    } else {
      void startDemo();
    }
  }, [isPlaying, pauseDemo, startDemo]);

  useEffect(() => {
    clientIdRef.current = makeClientId();
    let disposed = false;
    let unlistenFrame: UnlistenFn | undefined;
    let unlistenStatus: UnlistenFn | undefined;

    const setup = async () => {
      if (!isTauriRuntime) {
        setIpcState("offline");
        setIsPlaying(true);
        visualizerRef.current?.start();
        return;
      }

      try {
        unlistenFrame = await listen<AudioFrame>("audio-frame", (event) => {
          const frame = event.payload;
          if (!isAudioFrame(frame)) {
            if (!invalidFrameRef.current) {
              invalidFrameRef.current = true;
              setIpcError("Rust IPC sent an invalid AudioFrame");
              setIpcState("error");
            }
            return;
          }

          invalidFrameRef.current = false;
          lastFrameAtRef.current = performance.now();
          visualizerRef.current?.pushAudio(frame);

          const app = appRef.current;
          if (app) {
            app.style.setProperty("--rms", frame.rms.toFixed(3));
            app.style.setProperty("--peak", frame.peak.toFixed(3));
            app.style.setProperty("--low", frame.low.toFixed(3));
            app.style.setProperty("--mid", frame.mid.toFixed(3));
            app.style.setProperty("--high", frame.high.toFixed(3));
          }

          if (progressRef.current && frame.sequence % 3 === 0) {
            const progress = (frame.timestampMs % 180000) / 1800;
            progressRef.current.style.width = `${progress}%`;
          }

          if (timeRef.current && frame.sequence % 15 === 0) {
            timeRef.current.textContent = formatDemoTime(frame.timestampMs);
          }

          if (ipcFramesRef.current && frame.sequence % 15 === 0) {
            ipcFramesRef.current.textContent = String(frame.sequence + 1);
          }

          const lyricIndex = Math.floor(frame.sequence / 90) % LYRICS.length;
          if (activeLyricRef.current !== lyricIndex) {
            activeLyricRef.current = lyricIndex;
            setActiveLyric(lyricIndex);
          }
        });

        unlistenStatus = await listen<DemoStatus>("audio-status", (event) => {
          const status = event.payload;
          if (!isDemoStatus(status)) {
            return;
          }
          setDemoStatus(status);
          if (status.error) {
            setIpcError(status.error);
            setIpcState("error");
          }
        });

        if (disposed) {
          unlistenFrame?.();
          unlistenStatus?.();
          return;
        }

        await startDemo();
      } catch (error) {
        if (!disposed) {
          setIpcError(error instanceof Error ? error.message : String(error));
          setIpcState("error");
          setIsPlaying(false);
          visualizerRef.current?.start();
        }
      }
    };

    void setup();

    return () => {
      disposed = true;
      unlistenFrame?.();
      unlistenStatus?.();
      if (isTauriRuntime) {
        void invoke("stop_demo_audio", {
          clientId: clientIdRef.current,
        }).catch(() => undefined);
      }
      visualizerRef.current?.stop();
    };
  }, [isTauriRuntime, startDemo]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "BUTTON" ||
          target.tagName === "INPUT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.key === "1") {
        setMode("player");
      } else if (event.key === "2") {
        setMode("lyrics");
      } else if (event.key === "3") {
        setMode("kinetic");
      } else if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [togglePlay]);

  const modeIndex = VISUAL_MODES.indexOf(mode) + 1;
  const previousLine = LYRICS[(activeLyric - 1 + LYRICS.length) % LYRICS.length];
  const nextLine = LYRICS[(activeLyric + 1) % LYRICS.length];
  const webglStatus =
    webgl2 === null
      ? "…"
      : webgl2.available
        ? "READY"
        : webgl2.error
          ? "ERROR"
          : "NONE";
  const webglTitle = webgl2
    ? [
        webgl2.renderer,
        webgl2.version,
        webgl2.error,
      ]
        .filter((value): value is string => Boolean(value))
        .join(" · ")
    : "Probing WebGL2";
  const demoLabel =
    ipcState === "live"
      ? audioAlive
        ? "DEMO LIVE"
        : "DEMO WAITING"
      : ipcState === "paused"
        ? "DEMO PAUSED"
        : ipcState === "offline"
          ? "IPC OFFLINE"
          : ipcState === "error"
            ? "IPC ERROR"
            : "DEMO CONNECTING";

  return (
    <div className={`app mode-${mode}`} ref={appRef}>
      <canvas
        ref={canvasRef}
        className="visual-canvas"
        aria-hidden="true"
      />
      <div className="grain" aria-hidden="true" />

      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">KAY</span>
          <span className="brand-word">MUSIC</span>
        </div>
        <div className="status-row" aria-live="polite">
          <span
            className={`status-pill demo-status ${ipcState}`}
            title={ipcError ?? "Rust DEMO AudioFrame source"}
          >
            <i className="status-dot" />
            {demoLabel}
          </span>
          <span
            className="status-pill renderer-pill"
            title="Canvas 2D is the guaranteed renderer"
          >
            CANVAS 2D
          </span>
          <span className="status-pill webgl-pill" title={webglTitle}>
            WEBGL2 {webglStatus}
          </span>
          <span className="status-pill fps-pill">
            {fps > 0 ? `${fps} FPS` : "— FPS"}
          </span>
        </div>
      </header>

      <main className="stage">
        {mode === "player" && (
          <section className="mode-layer player-layer" aria-label="Player mode">
            <div className="track-card">
              <p className="eyebrow">
                NOW PLAYING <span>/</span> DEMO TRACK
              </p>
              <h1 className="track-title">
                VIOLET
                <br />
                <em>STATIC</em>
              </h1>
              <p className="track-meta">
                {TRACK_META} <span>·</span> 30 FPS IPC
              </p>
              <div className="signal-readout">
                <div className="signal-row">
                  <span>RMS</span>
                  <div className="signal-track">
                    <i className="signal-fill rms" />
                  </div>
                </div>
                <div className="signal-row">
                  <span>PEAK</span>
                  <div className="signal-track">
                    <i className="signal-fill peak" />
                  </div>
                </div>
              </div>
              <p className="demo-note">
                SYNTHETIC ENERGY / NO AUDIO PLAYBACK
              </p>
            </div>
          </section>
        )}

        {mode === "lyrics" && (
          <section className="mode-layer lyrics-layer" aria-label="Lyrics mode">
            <p className="eyebrow lyrics-kicker">
              DEMO LYRICS <span>/</span> NOT A REAL SONG
            </p>
            <div className="lyrics-stack">
              <p className="lyric-line lyric-prev">{previousLine}</p>
              <p className="lyric-line lyric-current" key={activeLyric}>
                {LYRICS[activeLyric]}
              </p>
              <p className="lyric-line lyric-next">{nextLine}</p>
            </div>
            <p className="lyrics-foot">
              SYNTHETIC PREVIEW LINES · NO LICENSED LYRICS
            </p>
          </section>
        )}

        {mode === "kinetic" && (
          <section className="mode-layer kinetic-layer" aria-label="Kinetic mode">
            <div className="kinetic-copy">
              <p className="eyebrow">
                KINETIC <span>/</span> SIGNAL POETRY
              </p>
              <h2>
                WORDS
                <br />
                <em>IN MOTION</em>
              </h2>
              <p>
                RMS and peak drive scale, light, and position. The canvas is the
                instrument.
              </p>
            </div>
            <div className="kinetic-deck">
              <div className="signal-row">
                <span>LOW</span>
                <div className="signal-track">
                  <i className="signal-fill low" />
                </div>
              </div>
              <div className="signal-row">
                <span>MID</span>
                <div className="signal-track">
                  <i className="signal-fill mid" />
                </div>
              </div>
              <div className="signal-row">
                <span>HIGH</span>
                <div className="signal-track">
                  <i className="signal-fill high" />
                </div>
              </div>
            </div>
          </section>
        )}
      </main>

      <aside className="system-panel" aria-label="Renderer diagnostics">
        <div>
          <span>RENDERER</span>
          <strong>CANVAS 2D</strong>
        </div>
        <div>
          <span>WEBGL2 PROBE</span>
          <strong>{webglStatus}</strong>
        </div>
        <div>
          <span>IPC FRAMES</span>
          <strong ref={ipcFramesRef}>{demoStatus?.emittedFrames ?? 0}</strong>
        </div>
        <p title={webglTitle}>
          {webgl2?.renderer ?? webgl2?.error ?? "No WebGL2 context"}
        </p>
      </aside>

      {ipcError && (
        <div className="error-banner" role="alert">
          {ipcError}
        </div>
      )}

      <footer className="dock">
        <div className="dock-track">
          <div className="album-mark" aria-hidden="true">
            <span />
          </div>
          <div className="dock-track-copy">
            <p>{TRACK_TITLE}</p>
            <span>DEMO / SYNTHETIC</span>
          </div>
        </div>

        <div className="transport">
          <button
            type="button"
            className="play-button"
            onClick={togglePlay}
            aria-label={isPlaying ? "Pause demo animation" : "Play demo animation"}
          >
            {isPlaying ? <PauseIcon /> : <PlayIcon />}
          </button>
          <div className="progress-wrap">
            <div className="progress-track">
              <span ref={progressRef} className="progress-fill" />
            </div>
            <div className="progress-meta">
              <span ref={timeRef}>00:00</span>
              <span>DEMO LOOP / 03:00</span>
            </div>
          </div>
        </div>

        <nav className="mode-switch" aria-label="Visual mode">
          {VISUAL_MODES.map((value, index) => (
            <button
              key={value}
              type="button"
              className={mode === value ? "mode-button active" : "mode-button"}
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              <span className="mode-number">0{index + 1}</span>
              {MODE_LABELS[value]}
            </button>
          ))}
        </nav>
      </footer>

      <div className="mode-watermark" aria-hidden="true">
        {MODE_LABELS[mode]} / 0{modeIndex}
      </div>
    </div>
  );
}

export default App;
