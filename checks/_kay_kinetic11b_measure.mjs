// KINETIC-11B controlled A/B measurement.
// Drives the running app through Tauri commands, records visual queue stages and
// the actual audio-frame event cadence from the app's existing KINETIC_DIAG ring.
// No product code is changed by this script.
import { writeFileSync } from "node:fs";

const trackPath = process.argv[2];
const outFile = process.argv[3];
const sustainSeconds = Number(process.argv[4] || 60);
const label = process.env.KAY_AB_LABEL || "unlabeled";
const eosMode = process.argv.includes("--eos");

if (!trackPath || !outFile) {
  console.error(
    "usage: node checks/_kay_kinetic11b_measure.mjs <track-path> <out-file> [sustain-seconds] [--eos]",
  );
  process.exit(1);
}

async function findPage() {
  const targets = await (await fetch("http://127.0.0.1:9223/json")).json();
  const page = targets.find(
    (target) =>
      target.type === "page" &&
      /localhost:1420|tauri\.localhost/.test(target.url),
  );
  if (!page) throw new Error("KAY page target not found");
  return page;
}

const page = await findPage();
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (!msg.id || !pending.has(msg.id)) return;
  const { resolve, reject } = pending.get(msg.id);
  pending.delete(msg.id);
  if (msg.error) reject(new Error(JSON.stringify(msg.error)));
  else resolve(msg.result);
});
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails));
  }
  return result.result.value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(command, args = {}) {
  return evaluate(
    `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`,
  );
}

const snapshotExpr = `(async () => {
  const [status, diag] = await Promise.all([
    window.__TAURI_INTERNALS__.invoke('track_status'),
    window.__TAURI_INTERNALS__.invoke('visual_stream_diag').catch((e) => ({ error: String(e) })),
  ]);
  const probe = window.__kay11bFrameProbe;
  const audioFrames = probe ? {
    count: probe.count,
    firstMonoMs: probe.times.length ? probe.times[0] : null,
    lastMonoMs: probe.times.length ? probe.times[probe.times.length - 1] : null,
    lastTimestampMs: probe.last?.timestampMs ?? null,
    lastSequence: probe.last?.sequence ?? null,
  } : null;
  const lastFrameAgeMs = audioFrames?.lastMonoMs == null
    ? null
    : performance.now() - audioFrames.lastMonoMs;
  const timelineLagMs =
    audioFrames?.lastTimestampMs == null || typeof status?.positionMs !== 'number'
      ? null
      : status.positionMs - audioFrames.lastTimestampMs;
  return {
    monoMs: performance.now(),
    status,
    diag,
    audioFrames,
    lastFrameAgeMs,
    timelineLagMs,
    jsHeapBytes: performance.memory?.usedJSHeapSize ?? null,
  };
})()`;

const snap = () => evaluate(snapshotExpr);

let previousVolume = 1;
try {
  const frameProbe = await evaluate(`(async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!window.__kay11bFrameProbe) {
      const probe = { count: 0, times: [], last: null, startedAt: performance.now() };
      window.__kay11bFrameProbe = probe;
      const handler = internals.transformCallback((event) => {
        probe.count += 1;
        probe.times.push(performance.now());
        if (probe.times.length > 30000) {
          probe.times.splice(0, probe.times.length - 30000);
        }
        probe.last = {
          monoMs: performance.now(),
          timestampMs: event.payload?.timestampMs ?? null,
          sequence: event.payload?.sequence ?? null,
        };
      });
      probe.eventId = await internals.invoke('plugin:event|listen', {
        event: 'audio-frame',
        target: { kind: 'Any' },
        handler,
      });
    }
    const probe = window.__kay11bFrameProbe;
    probe.count = 0;
    probe.times = [];
    probe.last = null;
    probe.startedAt = performance.now();
    return { eventId: probe.eventId, startedAt: probe.startedAt };
  })()`);
  previousVolume = (await call("track_status"))?.volume ?? 1;
  await call("set_volume", { volume: 0.12 });

  const loadCommand = process.env.KAY_LOAD_COMMAND || "load_track";
  const loadArg = process.env.KAY_LOAD_ARG || "uri";
  const load = await call(loadCommand, { [loadArg]: trackPath });
  const loadedAt = Date.now();
  const samples = [];

  if (eosMode) {
    let last = null;
    for (let index = 0; index < 20; index += 1) {
      await sleep(index === 0 ? 700 : 1000);
      last = await snap();
      samples.push(last);
      if (last.status?.ended) break;
    }
    const stopped = await call("stop_track").catch((e) => ({ error: String(e) }));
    await call("set_volume", { volume: Number(previousVolume) || 1 });
    const result = {
      capturedAt: new Date().toISOString(),
      label,
      mode: "eos",
      trackPath,
      frameProbe,
      load,
      loadedAt,
      samples,
      finalSample: last,
      stopped,
    };
    writeFileSync(outFile, JSON.stringify(result, null, 2));
    console.log(`saved ${outFile} (EOS: ${samples.length} samples)`);
  } else {
    // Allow the pipeline to start before taking the sustained sample set.
    await sleep(2000);
    for (let index = 0; index < sustainSeconds; index += 1) {
      await sleep(1000);
      samples.push({ phase: "sustain", ...(await snap()) });
    }

    // Pause the audio and verify that visual frames also stop.
    const pausedStatus = await call("pause_track");
    const pauseSamples = [];
    await sleep(1000);
    pauseSamples.push({ phase: "paused", ...(await snap()) });
    await sleep(2000);
    pauseSamples.push({ phase: "paused", ...(await snap()) });

    // Resume and confirm that the visual stream comes back.
    const resumedStatus = await call("resume_track");
    const resumeSamples = [];
    for (let index = 0; index < 5; index += 1) {
      await sleep(1000);
      resumeSamples.push({ phase: "resumed", ...(await snap()) });
    }

    // Seek and then confirm that the visual stream follows the new position.
    const seekTargetMs = Math.min(30_000, Math.max(0, Math.floor((samples.at(-1)?.status?.durationMs || 60_000) / 4)));
    const seekStatus = await call("seek_track", { positionMs: seekTargetMs });
    const seekSamples = [];
    for (let index = 0; index < 5; index += 1) {
      await sleep(1000);
      seekSamples.push({ phase: "seeked", ...(await snap()) });
    }

    const stopped = await call("stop_track");
    await sleep(500);
    const stoppedSample = await snap();

    await call("set_volume", { volume: Number(previousVolume) || 1 });
    const result = {
      capturedAt: new Date().toISOString(),
      label,
      mode: "sustained+controls",
      trackPath,
      frameProbe,
      load,
      loadedAt,
      sustainSeconds,
      samples,
      pauseSamples,
      pausedStatus,
      resumeSamples,
      resumedStatus,
      seekTargetMs,
      seekStatus,
      seekSamples,
      stopped,
      stoppedSample,
    };
    writeFileSync(outFile, JSON.stringify(result, null, 2));
    console.log(
      `saved ${outFile} (${samples.length} sustained samples, ${pauseSamples.length} paused, ${resumeSamples.length} resumed, ${seekSamples.length} seeked)`,
    );
  }
} finally {
  ws.close();
}
