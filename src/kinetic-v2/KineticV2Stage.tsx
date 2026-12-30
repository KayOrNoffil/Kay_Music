// KINETIC V2.0 — isolated reference-engine stage.
//
// The reference visual engine runs in its own iframe, so its DOM, CSS
// animations, fonts and rAF loop stay completely separate from the KAY React
// shell and from KINETIC V1. Playback, lyrics and audio are supplied by KAY.

import { useEffect, useRef, type MutableRefObject } from "react";
import rawReferenceEngine from "./reference-engine.html?raw";
import { KineticV2Controller } from "./kinetic-v2-controller.ts";
import type { KineticV2Settings } from "./kinetic-v2-options.ts";

export interface KineticV2StageProps {
  controllerRef: MutableRefObject<KineticV2Controller | null>;
  accent: string;
  reduceMotion: boolean;
  /** V2-only options persisted in the Creative Mode document. */
  settings: KineticV2Settings;
  /** Optional status shown over the engine while no timed line is available. */
  emptyMessage?: string | null;
  /** Fires after the controller exists so the host can push the current track. */
  onReady?: () => void;
}

const REFERENCE_ENGINE_DOCUMENT = rawReferenceEngine;

export function KineticV2Stage({
  controllerRef,
  accent,
  reduceMotion,
  settings,
  emptyMessage,
  onReady,
}: KineticV2StageProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const localControllerRef = useRef<KineticV2Controller | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  useEffect(() => {
    const controller = new KineticV2Controller();
    const frame = frameRef.current;
    const notifyReady = () => onReadyRef.current?.();
    localControllerRef.current = controller;
    controllerRef.current = controller;
    if (frame) {
      controller.attach(frame);
      frame.addEventListener("load", notifyReady);
    }
    notifyReady();
    return () => {
      frame?.removeEventListener("load", notifyReady);
      controller.detach();
      if (localControllerRef.current === controller) {
        localControllerRef.current = null;
      }
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [controllerRef]);

  useEffect(() => {
    controllerRef.current?.configure({
      accent,
      // The host combines V2's own preference with the system setting.
      reduceMotion,
      transition: settings.transition,
      layout: settings.layout,
      camera: settings.camera,
      chaos: settings.chaos,
      react: settings.react,
      carry: settings.carry,
      winterEnabled: settings.winterEnabled,
      winterSnowfall: settings.winterSnowfall,
      winterAccumulation: settings.winterAccumulation,
      winterCameraSensitivity: settings.winterCameraSensitivity,
      winterTreeVisible: settings.winterTreeVisible,
      winterLighting: settings.winterLighting,
    });
  }, [accent, reduceMotion, settings, controllerRef]);

  return (
    <div className="kinetic-v2-stage" aria-label="KINETIC V2.0 reference engine">
      <iframe
        ref={frameRef}
        className="kinetic-v2-frame"
        title="KINETIC V2.0 visual engine"
        srcDoc={REFERENCE_ENGINE_DOCUMENT}
        sandbox="allow-scripts allow-same-origin"
        tabIndex={-1}
        aria-hidden="true"
      />
      {emptyMessage ? (
        <p className="kinetic-v2-empty" role="status">
          {emptyMessage}
        </p>
      ) : null}
    </div>
  );
}
