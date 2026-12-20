import test from "node:test";
import assert from "node:assert/strict";
import {
  audioExtension,
  clampSeekPosition,
  fileNameFromPath,
  firstSupportedAudioPath,
  formatPlaybackTime,
  isFrameForSource,
  isStatusForSource,
  isSupportedAudioPath,
  progressPercent,
} from "../src/playback.ts";

test("detects supported audio extensions case-insensitively", () => {
  assert.equal(audioExtension("/music/Track.WAV"), "wav");
  assert.equal(audioExtension("C:\\music\\song.Mp3"), "mp3");
  assert.equal(audioExtension("/music/no-extension"), null);
  assert.equal(audioExtension("/music/.wav"), null);
  assert.equal(isSupportedAudioPath("/music/Track.WAV"), true);
  assert.equal(isSupportedAudioPath("C:\\music\\song.flac"), true);
  assert.equal(isSupportedAudioPath("/music/notes.txt"), false);
  assert.equal(isSupportedAudioPath("/music/song"), false);
});

test("selects the first supported dropped path", () => {
  assert.equal(
    firstSupportedAudioPath(["/music/notes.txt", "/music/First.wav", "/music/second.mp3"]),
    "/music/First.wav",
  );
  assert.equal(firstSupportedAudioPath(["/music/notes.txt"]), null);
});

test("derives a display name from paths", () => {
  assert.equal(fileNameFromPath("/music/Violet Static.wav"), "Violet Static.wav");
  assert.equal(fileNameFromPath("C:\\music\\song.mp3"), "song.mp3");
  assert.equal(fileNameFromPath("song.wav"), "song.wav");
  assert.equal(fileNameFromPath(""), "");
});

test("formats playback time and guards invalid values", () => {
  assert.equal(formatPlaybackTime(0), "00:00");
  assert.equal(formatPlaybackTime(9_999), "00:09");
  assert.equal(formatPlaybackTime(61_000), "01:01");
  assert.equal(formatPlaybackTime(3_661_000), "01:01:01");
  assert.equal(formatPlaybackTime(-500), "00:00");
  assert.equal(formatPlaybackTime(Number.NaN), "00:00");
  assert.equal(formatPlaybackTime(null), "00:00");
});

test("computes bounded progress percentages", () => {
  assert.equal(progressPercent(0, 10_000), 0);
  assert.equal(progressPercent(5_000, 10_000), 50);
  assert.equal(progressPercent(20_000, 10_000), 100);
  assert.equal(progressPercent(-100, 10_000), 0);
  assert.equal(progressPercent(500, 0), 0);
  assert.equal(progressPercent(500, null), 0);
});

test("clamps seek positions to the known duration", () => {
  assert.equal(clampSeekPosition(-10, 10_000), 0);
  assert.equal(clampSeekPosition(2_345.9, 10_000), 2_345);
  assert.equal(clampSeekPosition(20_000, 10_000), 10_000);
  assert.equal(clampSeekPosition(2_500, null), 2_500);
  assert.equal(clampSeekPosition(Number.NaN, 10_000), 0);
});

test("gates frames and statuses by active source", () => {
  assert.equal(isFrameForSource("LIVE", "LIVE"), true);
  assert.equal(isFrameForSource("DEMO", "LIVE"), false);
  assert.equal(isStatusForSource("DEMO", "DEMO"), true);
  assert.equal(isStatusForSource("LIVE", "DEMO"), false);
});
