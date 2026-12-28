// KINETIC-11A runtime measurement. Read-only against the running app apart
// from starting/stopping playback of a local test fixture.
import { writeFileSync } from "node:fs";

const trackPath = process.argv[2];
const outFile = process.argv[3] || "checks/kay-kinetic-11a-measure.json";
if (!trackPath) {
  console.error("usage: node checks/_kay_kinetic11a_measure.mjs <track-path> [out-file]");
  process.exit(1);
}

const targets = await (await fetch("http://127.0.0.1:9223/json")).json();
const page = targets.find(
  (target) => target.type === "page" && /localhost:1420|tauri\.localhost/.test(target.url),
);
if (!page) throw new Error("KAY page target not found");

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
const snap = () =>
  evaluate(`(async () => {
    const status = await window.__TAURI_INTERNALS__.invoke('track_status');
    const diag = await window.__TAURI_INTERNALS__.invoke('visual_stream_diag').catch((e) => ({ error: String(e) }));
    return { monoMs: performance.now(), status, diag };
  })()`);

try {
  const previousVolume = await evaluate(
    "(async()=>await window.__TAURI_INTERNALS__.invoke('track_status').then(s=>s.volume))()",
  );
  await evaluate(
    `window.__TAURI_INTERNALS__.invoke('set_volume', { volume: 0.12 })`,
  );
  const loadCommand = process.env.KAY_LOAD_COMMAND || "load_track";
  const loadArg = process.env.KAY_LOAD_ARG || "uri";
  const load = await evaluate(
    `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(loadCommand)}, { ${JSON.stringify(loadArg)}: ${JSON.stringify(trackPath)} })`,
  );
  const samples = [];
  for (let index = 0; index < 9; index += 1) {
    await sleep(index === 0 ? 700 : 1000);
    samples.push(await snap());
  }
  const paused = await evaluate(
    "window.__TAURI_INTERNALS__.invoke('pause_track')",
  );
  await evaluate(
    `window.__TAURI_INTERNALS__.invoke('set_volume', { volume: ${Number(previousVolume) || 1} })`,
  );
  const result = {
    capturedAt: new Date().toISOString(),
    trackPath,
    load,
    samples,
    paused,
  };
  writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log(`saved ${outFile} (${samples.length} samples)`);
} finally {
  ws.close();
}
