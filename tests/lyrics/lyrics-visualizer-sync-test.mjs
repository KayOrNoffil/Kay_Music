import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { syncLyricsToVisualizer } from "../../src/lyrics/visualizer-sync.ts";

test("syncLyricsToVisualizer forwards plain text and state", () => {
  const calls = [];
  const sink = { setLyricsData: (data) => calls.push(data) };

  syncLyricsToVisualizer(sink, "line one\nline two", "FOUND");

  assert.deepEqual(calls, [{ plain: "line one\nline two", state: "FOUND" }]);
});

test("syncLyricsToVisualizer tolerates a missing visualizer", () => {
  assert.doesNotThrow(() => syncLyricsToVisualizer(null, "text", "FOUND"));
  assert.doesNotThrow(() => syncLyricsToVisualizer(undefined, "text", "IDLE"));
});

const appSource = readFileSync(new URL("../../src/App.tsx", import.meta.url), "utf8");
const visualizerSource = readFileSync(
  new URL("../../src/visualizer.ts", import.meta.url),
  "utf8",
);
const drawLyricsStart = visualizerSource.indexOf("private drawLyrics(");
const drawKineticStart = visualizerSource.indexOf("private drawKinetic(");
const drawLyricsSource =
  drawLyricsStart >= 0 && drawKineticStart > drawLyricsStart
    ? visualizerSource.slice(drawLyricsStart, drawKineticStart)
    : "";
const drawKineticSource =
  drawKineticStart >= 0 ? visualizerSource.slice(drawKineticStart) : "";

test("App registers a top-level visualizer lyrics effect with the right deps", () => {
  assert.match(
    appSource,
    /useEffect\(\(\) => \{\s*syncLyricsToVisualizer\(visualizerRef\.current, lyricsPlainText, lyricsState\);\s*\}, \[lyricsPlainText, lyricsState\]\);/,
  );
});

test("App no longer sets visualizer lyrics only inside the mount effect", () => {
  assert.equal(appSource.includes("visualizer.setLyricsData"), false);
  assert.equal(appSource.includes("lyricsState, trackName]"), false);
});

test("App no longer forces IDLE after an awaited lookup result", () => {
  assert.equal(/await performLyricsLookup[\s\S]*?setLyricsState\("IDLE"\)/.test(appSource), false);
  assert.match(appSource, /resolveLyricsDisplay\(result\)/);
});

test("App stale-result guard uses path and source checks", () => {
  assert.match(appSource, /shouldApplyLookupResult\(\{/);
  assert.match(appSource, /requestedPath/);
  assert.match(appSource, /currentPath: getActivePath\(\)/);
});

test("LIVE lyrics are rendered through the presentation selector", () => {
  assert.match(
    appSource,
    /import \{ selectLyricsView, type LyricsView \} from "\.\/lyrics\/lyrics-presentation";/,
  );
  assert.match(appSource, /<LyricsStage/);
  assert.match(appSource, /source: activeSource,/);
  assert.match(appSource, /timeline: lyricsTimeline,/);
  assert.match(appSource, /activeIndex: -1,/);
  assert.match(appSource, /demoLines: LYRICS,/);
  assert.match(appSource, /demoActiveIndex: 0,/);
  assert.match(appSource, /<DemoLyricsStage/);
  assert.match(appSource, /useDemoLyricIndex\(\)/);
  assert.match(appSource, /<LiveLyricsStage/);
  assert.match(appSource, /useLiveLyricIndex\(\)/);
  assert.match(appSource, /trackLabel: trackName,/);
  assert.match(appSource, /\{lyricsView\.kicker\}/);
  assert.match(appSource, /\{lyricsView\.footer\}/);
});

test("KINETIC-06 keeps DEMO line changes out of root App state", () => {
  assert.equal(appSource.includes("const [demoLyricIndex, setDemoLyricIndex]"), false);
  assert.equal(appSource.includes("const demoLyricIndexRef"), false);
  assert.match(appSource, /subscribeDemoLyricIndex\(syncKineticTrack\)/);
});

test("DEMO rotation and LIVE frame sync stay isolated", () => {
  assert.match(
    appSource,
    /if \(frame\.source === "DEMO"\) \{\s*const lyricIndex = Math\.floor\(frame\.sequence \/ 90\) % LYRICS\.length;/,
  );
  assert.match(appSource, /\} else \{\s*applyLiveLyricsPosition\(frame\.timestampMs, false\);\s*\}/);
  assert.match(appSource, /source: activeSource,/);
  assert.match(appSource, /demoLines: LYRICS,/);
  assert.equal(appSource.includes("demoPreviousLine"), false);
  assert.equal(appSource.includes("demoNextLine"), false);
  assert.equal(appSource.includes("lyric-prev"), false);
  assert.equal(appSource.includes("lyric-next"), false);
});

test("LIVE lyric state updates only when the active index changes", () => {
  assert.match(
    appSource,
    /const commitLiveLyricIndex = useCallback\(\(index: number\) => \{\s*if \(liveLyricIndexRef\.current === index\) return;\s*liveLyricIndexRef\.current = index;\s*setLiveLyricIndex\(index\);/,
  );
  assert.match(appSource, /applyLiveLyricsPosition\(frame\.timestampMs, false\)/);
  assert.match(appSource, /applyLiveLyricsPosition\(status\.positionMs, true\)/);
  assert.equal(appSource.includes("const [liveLyricIndex, setLiveLyricIndex]"), false);
  assert.match(appSource, /getLiveLyricIndex\(\)/);
  assert.match(appSource, /subscribeLiveLyricIndex\(syncKineticTrack\)/);
});

test("lookup failures distinguish offline from generic errors", () => {
  assert.match(appSource, /navigator\.onLine === false/);
  assert.match(appSource, /currentLookupFailureState\(\)/);
});

test("LyricsStage stays presentational", () => {
  const stageSource = readFileSync(
    new URL("../../src/lyrics/LyricsStage.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(stageSource.includes("lrclib"), false);
  assert.equal(stageSource.includes("listen("), false);
  assert.equal(stageSource.includes("invoke"), false);
  assert.equal(stageSource.includes("seek_track"), false);
  assert.equal(stageSource.includes("applyLyricsPosition"), false);
  assert.equal(stageSource.includes("buildLyricTimeline"), false);
  assert.equal(stageSource.includes("selectLyricsView"), false);
});

test("click-to-seek is LIVE-only and reuses the existing seek path", () => {
  assert.match(
    appSource,
    /import \{\s*resolveLyricSeekPosition,\s*type LyricsSeekSelection,\s*\} from "\.\/lyrics\/lyrics-seek";/,
  );
  assert.match(appSource, /const handleSeekLyricLine = useCallback\(/);
  assert.match(
    appSource,
    /resolveLyricSeekPosition\(\s*lyricsTimelineRef\.current,\s*selection,\s*liveDurationRef\.current,\s*\)/,
  );
  assert.match(appSource, /void seekTo\(target\)/);
  assert.match(
    appSource,
    /const canSeekLyrics =\s*canSeek && lyricsView\.kind === "lines" && lyricsView\.source === "LIVE";/,
  );
  assert.match(
    appSource,
    /onSeekLine=\{\s*canSeekLyrics \? handleSeekLyricLine : undefined\s*\}/,
  );
  assert.match(appSource, /seekInFlightRef\.current/);
  assert.match(appSource, /finally \{\s*seekInFlightRef\.current = false;\s*\}/);
  assert.match(appSource, /sameActiveLoad\(activeLoadRef\.current, expected\)/);
});

test("seekable lyric rows use native buttons and keep playback out of the stage", () => {
  const stageSource = readFileSync(
    new URL("../../src/lyrics/LyricsStage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(stageSource, /onSeekLine\?:/);
  assert.match(stageSource, /view\.source === "LIVE"/);
  assert.match(stageSource, /<\s*button\s+type="button"/);
  assert.match(stageSource, /className="lyrics-row-action"/);
  assert.match(stageSource, /<span className="lyrics-row-text">/);
  assert.equal(stageSource.includes("invoke"), false);
  assert.equal(stageSource.includes("seek_track"), false);
});

test("seekable lyric buttons keep native Enter and Space activation", () => {
  const shortcutSource = readFileSync(
    new URL("../../src/ui/keyboard-shortcuts.ts", import.meta.url),
    "utf8",
  );
  assert.match(shortcutSource, /tag === "BUTTON"/);
  assert.match(appSource, /resolveGlobalShortcut\(/);
  const stageSource = readFileSync(
    new URL("../../src/lyrics/LyricsStage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(stageSource, /<\s*button\s+type="button"/);
});

test("App resets lyrics timelines on track and source replacement", () => {
  assert.match(appSource, /clearLyricsTimeline\(path, true\)/);
  assert.match(appSource, /resetLiveLyricsPosition\(path\)/);
  assert.match(appSource, /clearLyricsTimeline\(null, true\)/);
  assert.match(appSource, /clearLyricsTimeline\(requestedPath, false\)/);
  assert.match(appSource, /createLyricsSyncState\(\s*\{ source: "LIVE", trackKey: requestedPath \}/);
});

test("App bounds the final lyrics line when playback duration becomes known", () => {
  assert.match(appSource, /liveDurationRef\.current > 0/);
  assert.match(appSource, /lastLine\.endTime === undefined/);
  assert.match(appSource, /buildLyricTimeline\(\s*\{ plain: timeline\.plain, lines: timeline\.lines \},\s*status\.durationMs \/ 1000/);
});

test("visualizer keeps the lyrics bridge API", () => {
  assert.match(visualizerSource, /private lyricsData:/);
  assert.match(visualizerSource, /setLyricsData\(data: \{ plain: string;/);
});

test("drawLyrics no longer renders full lyrics or the textual state label", () => {
  assert.ok(drawLyricsSource.length > 0);
  assert.equal(drawLyricsSource.includes(".plain"), false);
  assert.equal(drawLyricsSource.includes(".split("), false);
  assert.equal(drawLyricsSource.includes("fillText"), false);
  assert.equal(drawLyricsSource.includes("State:"), false);
});

test("drawLyrics preserves decorative and audio-reactive rendering", () => {
  assert.match(drawLyricsSource, /const columns = 18;/);
  assert.match(drawLyricsSource, /const rms = this\.smoothRms;/);
  assert.match(drawLyricsSource, /const peak = this\.smoothPeak;/);
  assert.match(drawLyricsSource, /ctx\.arc\(/);
  assert.match(drawLyricsSource, /const sweep =/);
  assert.match(drawLyricsSource, /ctx\.save\(\);/);
  assert.match(drawLyricsSource, /ctx\.restore\(\);/);
});

test("drawLyrics uses state only as a color accent", () => {
  assert.match(drawLyricsSource, /lyricsData\?\.state/);
  assert.match(drawLyricsSource, /accentByState/);
  assert.match(drawLyricsSource, /ctx\.strokeStyle = stateAccent;/);
});

test("drawKinetic renders real lyric content via the kinetic renderer", () => {
  assert.match(visualizerSource, /private drawKinetic\(nowMs: number\): void/);
  assert.match(visualizerSource, /setKineticRenderState/);
  assert.match(
    visualizerSource,
    /import type [\s\S]*?\bKineticRenderState\b[\s\S]*?from "\.\/kinetic\/kinetic-types";/,
  );
  assert.match(visualizerSource, /import \{ KineticCanvasRenderer \} from "\.\/kinetic\/kinetic-canvas-renderer";/);
  assert.equal(drawKineticSource.includes("KINETIC_WORDS"), false);
  assert.equal(drawKineticSource.includes("ctx.fillText(KINETIC_WORDS"), false);
  assert.match(drawKineticSource, /this\.kineticRenderer\.render/);
});

test("frame dispatch preserves lyrics, kinetic, and player modes", () => {
  assert.match(visualizerSource, /this\.mode === "kinetic"/);
  assert.match(visualizerSource, /this\.drawKinetic\(nowMs\)/);
  assert.match(visualizerSource, /this\.mode === "lyrics"/);
  assert.match(visualizerSource, /this\.drawLyrics\(this\.lyricsData\)/);
  assert.match(visualizerSource, /this\.drawPlayer\(\)/);
  assert.match(visualizerSource, /private drawPlayer\(\): void/);
});
