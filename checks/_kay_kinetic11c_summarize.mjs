// Build the KINETIC-11C comparison summary from the captured A/B runs.
import { readFileSync, writeFileSync } from "node:fs";

const root = "checks";
const runs = [
  {
    name: "A-wav",
    label: "A",
    source: "local WAV (90 s fixture)",
    file: `${root}/kay-kinetic-11c-A-wav.json`,
    memory: `${root}/kay-kinetic-11c-A-wav-memory.csv`,
  },
  {
    name: "A-vk",
    label: "A",
    source: "VK track 446806099:456246192",
    file: `${root}/kay-kinetic-11c-A-vk.json`,
    memory: `${root}/kay-kinetic-11c-A-vk-memory.csv`,
  },
  {
    name: "B-wav",
    label: "B",
    source: "local WAV (90 s fixture)",
    file: `${root}/kay-kinetic-11c-B-wav.json`,
    memory: `${root}/kay-kinetic-11c-B-wav-memory.csv`,
  },
  {
    name: "B-vk",
    label: "B",
    source: "VK track 446806099:456246192",
    file: `${root}/kay-kinetic-11c-B-vk.json`,
    memory: `${root}/kay-kinetic-11c-B-vk-memory.csv`,
  },
];
const eosRuns = [
  {
    name: "A-wav-eos",
    label: "A",
    file: `${root}/kay-kinetic-11c-A-wav-eos.json`,
  },
  {
    name: "B-wav-eos",
    label: "B",
    file: `${root}/kay-kinetic-11c-B-wav-eos.json`,
  },
];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

function percentile(values, p) {
  const source = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!source.length) return null;
  const index = Math.min(source.length - 1, Math.ceil((p / 100) * source.length) - 1);
  return source[index];
}

function stats(values) {
  const source = values.filter((value) => Number.isFinite(value));
  if (!source.length) return null;
  return {
    min: Math.min(...source),
    mean: source.reduce((sum, value) => sum + value, 0) / source.length,
    p95: percentile(source, 95),
    max: Math.max(...source),
  };
}

function parseMemory(path) {
  const lines = readFileSync(path, "utf8").trim().split(/\r?\n/);
  const rows = lines.slice(1).map((line) => line.split(","));
  const workingSet = rows.map((row) => Number(row[1])).filter(Number.isFinite);
  const privateBytes = rows.map((row) => Number(row[2])).filter(Number.isFinite);
  return {
    samples: rows.length,
    workingSetBytes: stats(workingSet),
    privateBytes: stats(privateBytes),
    workingSetStartBytes: workingSet[0] ?? null,
    workingSetEndBytes: workingSet.at(-1) ?? null,
    privateStartBytes: privateBytes[0] ?? null,
    privateEndBytes: privateBytes.at(-1) ?? null,
  };
}

function summarizeRun(run) {
  const data = readJson(run.file);
  const samples = data.samples;
  const steady = samples.slice(5);
  const first = steady[0];
  const last = steady.at(-1);
  const steadySeconds = (last.monoMs - first.monoMs) / 1000;
  const countDelta = last.audioFrames.count - first.audioFrames.count;
  const tapEmitDelta = last.diag.tap.emittedFrames - first.diag.tap.emittedFrames;
  const paused = data.pauseSamples;
  const resumed = data.resumeSamples;
  const resumeSeconds =
    (resumed.at(-1).monoMs - resumed[0].monoMs) / 1000;
  const resumeFrames = resumed.at(-1).audioFrames.count - resumed[0].audioFrames.count;
  const seekPositions = data.seekSamples.map((sample) => sample.status?.positionMs ?? null);
  const steadyQueueTimes = steady.map((sample) => sample.diag.queueLevels.currentLevelTimeMs);
  const timelineLags = steady.map((sample) => sample.timelineLagMs);
  const frameAges = steady.map((sample) => sample.lastFrameAgeMs);
  const jsHeaps = steady.map((sample) => sample.jsHeapBytes);

  return {
    name: run.name,
    label: run.label,
    source: run.source,
    mode: data.mode,
    queue: last.diag.queue,
    queueOverrunStart: first.diag.queueOverrunEvents,
    queueOverrunEnd: last.diag.queueOverrunEvents,
    queueOverrunDelta: last.diag.queueOverrunEvents - first.diag.queueOverrunEvents,
    queueOverrunDeltaPerSecond:
      (last.diag.queueOverrunEvents - first.diag.queueOverrunEvents) / steadySeconds,
    queueInput: {
      count: last.diag.stages.queueInput.count,
      currentRateHz: last.diag.stages.queueInput.currentRateHz,
      meanIntervalMs: last.diag.stages.queueInput.meanIntervalMs,
      p95IntervalMs: last.diag.stages.queueInput.p95IntervalMs,
      firstPtsMs: last.diag.stages.queueInput.firstPtsMs,
      lastPtsMs: last.diag.stages.queueInput.lastPtsMs,
      ptsRegressions: last.diag.stages.queueInput.ptsRegressions,
    },
    queueOutput: {
      count: last.diag.stages.queueOutput.count,
      currentRateHz: last.diag.stages.queueOutput.currentRateHz,
      meanIntervalMs: last.diag.stages.queueOutput.meanIntervalMs,
      p95IntervalMs: last.diag.stages.queueOutput.p95IntervalMs,
      firstPtsMs: last.diag.stages.queueOutput.firstPtsMs,
      lastPtsMs: last.diag.stages.queueOutput.lastPtsMs,
      ptsRegressions: last.diag.stages.queueOutput.ptsRegressions,
    },
    appsink: {
      count: last.diag.stages.appsinkSink.count,
      currentRateHz: last.diag.stages.appsinkSink.currentRateHz,
      meanIntervalMs: last.diag.stages.appsinkSink.meanIntervalMs,
      p95IntervalMs: last.diag.stages.appsinkSink.p95IntervalMs,
      sync: last.diag.appsink.sync,
      maxBuffers: last.diag.appsink.maxBuffers,
      leakyType: last.diag.appsink.leakyType,
    },
    tap: {
      callbacks: last.diag.tap.callbackCount,
      callbackMeanMs: last.diag.tap.callbackMeanMs,
      callbackMaxMs: last.diag.tap.callbackMaxMs,
      blocks: last.diag.tap.blocks,
      fullBlocks: last.diag.tap.fullBlocks,
      partialBlocks: last.diag.tap.partialBlocks,
      emittedFrames: last.diag.tap.emittedFrames,
      droppedFrames: last.diag.tap.droppedFrames,
      steadyTapEmitRateHz: tapEmitDelta / steadySeconds,
    },
    audioFrame: {
      countEnd: last.audioFrames.count,
      countStartOfSteadyWindow: first.audioFrames.count,
      steadyCountDelta: countDelta,
      steadyWindowSeconds: steadySeconds,
      steadyRateHz: countDelta / steadySeconds,
      lastTimestampMs: last.audioFrames.lastTimestampMs,
    },
    queueLevel: {
      buffersEnd: last.diag.queueLevels.currentLevelBuffers,
      timeMsEnd: last.diag.queueLevels.currentLevelTimeMs,
      buffersOverSteadyWindow: stats(
        steady.map((sample) => sample.diag.queueLevels.currentLevelBuffers),
      ),
      timeMsOverSteadyWindow: stats(steadyQueueTimes),
    },
    timelineLagMsOverSteadyWindow: stats(timelineLags),
    lastFrameAgeMsOverSteadyWindow: stats(frameAges),
    jsHeapBytesOverSteadyWindow: stats(jsHeaps),
    memory: parseMemory(run.memory),
    pause: {
      running: paused.at(-1).status?.running ?? null,
      framesBefore: paused[0].audioFrames.count,
      framesAfter: paused.at(-1).audioFrames.count,
      framesDelta: paused.at(-1).audioFrames.count - paused[0].audioFrames.count,
    },
    resume: {
      running: resumed.at(-1).status?.running ?? null,
      framesDelta: resumeFrames,
      seconds: resumeSeconds,
      rateHz: resumeFrames / resumeSeconds,
    },
    seek: {
      targetMs: data.seekTargetMs,
      positionsMs: seekPositions,
      firstPositionMs: seekPositions[0],
      lastPositionMs: seekPositions.at(-1),
      audioFrameCountDelta:
        data.seekSamples.at(-1).audioFrames.count - data.seekSamples[0].audioFrames.count,
    },
    stop: {
      running: data.stoppedSample?.status?.running ?? null,
      ended: data.stoppedSample?.status?.ended ?? null,
      error: data.stoppedSample?.status?.error ?? null,
    },
    error: last.status?.error ?? null,
    durationMs: last.status?.durationMs ?? null,
  };
}

function summarizeEos(run) {
  const data = readJson(run.file);
  const last = data.finalSample;
  return {
    name: run.name,
    label: run.label,
    samples: data.samples.length,
    finalRunning: last.status?.running ?? null,
    finalEnded: last.status?.ended ?? null,
    finalPositionMs: last.status?.positionMs ?? null,
    audioFrames: last.audioFrames?.count ?? null,
    tapEmittedFrames: last.diag?.tap?.emittedFrames ?? null,
    tapDroppedFrames: last.diag?.tap?.droppedFrames ?? null,
    queueOverrunEvents: last.diag?.queueOverrunEvents ?? null,
    queue: last.diag?.queue ?? null,
    error: last.status?.error ?? null,
    stopRunning: data.stopped?.running ?? null,
  };
}

const output = {
  generatedAt: new Date().toISOString(),
  runs: runs.map(summarizeRun),
  eos: eosRuns.map(summarizeEos),
};

writeFileSync(`${root}/kay-kinetic-11c-summary.json`, JSON.stringify(output, null, 2));
console.log(JSON.stringify(output, null, 2));

