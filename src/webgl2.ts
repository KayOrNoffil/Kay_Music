export interface WebGL2Probe {
  available: boolean;
  contextCreated: boolean;
  vendor: string | null;
  renderer: string | null;
  version: string | null;
  shadingLanguageVersion: string | null;
  error: string | null;
}

interface DebugRendererInfo {
  UNMASKED_VENDOR_WEBGL: number;
  UNMASKED_RENDERER_WEBGL: number;
}

export function probeWebGL2(): WebGL2Probe {
  const empty: WebGL2Probe = {
    available: false,
    contextCreated: false,
    vendor: null,
    renderer: null,
    version: null,
    shadingLanguageVersion: null,
    error: null,
  };

  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
    });

    if (!context) {
      return empty;
    }

    const debugInfo = context.getExtension(
      "WEBGL_debug_renderer_info",
    ) as DebugRendererInfo | null;
    const vendor = debugInfo
      ? String(context.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL))
      : String(context.getParameter(context.VENDOR));
    const renderer = debugInfo
      ? String(context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : String(context.getParameter(context.RENDERER));

    const probe: WebGL2Probe = {
      available: true,
      contextCreated: true,
      vendor,
      renderer,
      version: String(context.getParameter(context.VERSION)),
      shadingLanguageVersion: String(
        context.getParameter(context.SHADING_LANGUAGE_VERSION),
      ),
      error: null,
    };

    context.getExtension("WEBGL_lose_context")?.loseContext();
    return probe;
  } catch (error) {
    return {
      ...empty,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
