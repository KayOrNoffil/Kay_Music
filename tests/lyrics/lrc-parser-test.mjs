import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLrc } from "../../src/lyrics/lrc-parser.ts";

function assertClose(actual, expected, label, epsilon = 1e-9) {
  assert.equal(Number.isFinite(actual), true, `${label}: expected a finite number, got ${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label}: expected ${expected}, got ${actual}`,
  );
}

function assertFiniteTimes(result, label) {
  for (const line of result.lines) {
    assert.equal(
      Number.isFinite(line.startTime),
      true,
      `${label}: startTime must be finite, got ${line.startTime}`,
    );
    assert.ok(line.startTime >= 0, `${label}: startTime must be >= 0`);
    if (line.endTime !== undefined) {
      assert.equal(
        Number.isFinite(line.endTime),
        true,
        `${label}: endTime must be finite when present`,
      );
      assert.ok(
        line.endTime >= line.startTime,
        `${label}: endTime must be >= startTime`,
      );
    }
  }
}

test("1. standard line: start time, text, plain text, hasTimestamps", () => {
  const result = parseLrc("[00:26.00]Hello");

  assert.equal(result.hasTimestamps, true);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].text, "Hello");
  assert.equal(result.lines[0].startTime, 26);
  assert.equal(result.lines[0].endTime, undefined);
  assert.equal(result.plain, "Hello");
  assertFiniteTimes(result, "standard");
});

test("2. CRLF and LF lines: endTime is next start, last endTime is undefined", () => {
  const result = parseLrc("[00:01.00]One\r\n[00:03.50]Two\n");

  assert.equal(result.hasTimestamps, true);
  assert.equal(result.lines.length, 2);
  assert.deepEqual(
    result.lines.map((line) => line.text),
    ["One", "Two"],
  );
  assert.equal(result.lines[0].startTime, 1);
  assert.equal(result.lines[0].endTime, 3.5);
  assert.equal(result.lines[1].startTime, 3.5);
  assert.equal(result.lines[1].endTime, undefined);
  assert.equal(result.plain, "One\nTwo");
  assertFiniteTimes(result, "crlf");
});

test("3. repeated prefix timestamps attach the same text once in plain", () => {
  const result = parseLrc("[00:00.00][00:01.00]Again");

  assert.equal(result.lines.length, 2);
  assert.deepEqual(
    result.lines.map((line) => line.text),
    ["Again", "Again"],
  );
  assert.deepEqual(
    result.lines.map((line) => line.startTime),
    [0, 1],
  );
  assert.equal(result.lines[0].endTime, 1);
  assert.equal(result.lines[1].endTime, undefined);
  assert.equal(result.plain, "Again");
  assertFiniteTimes(result, "repeated");
});

test("4. inline timestamps split text into clean segments", () => {
  const result = parseLrc("[00:00.00]First [00:01.00]Second");

  assert.equal(result.lines.length, 2);
  assert.deepEqual(
    result.lines.map((line) => line.text),
    ["First", "Second"],
  );
  assert.equal(result.lines[0].startTime, 0);
  assert.equal(result.lines[1].startTime, 1);
  for (const line of result.lines) {
    assert.equal(line.text.includes("["), false);
    assert.equal(line.text.includes("]"), false);
  }
  assert.equal(result.plain, "First\nSecond");
  assertFiniteTimes(result, "inline");
});

test("5. timestamp variants: milliseconds, tenths, seconds, wide minutes", () => {
  const milli = parseLrc("[01:02.345]Milli");
  assertClose(milli.lines[0].startTime, 62.345, "milliseconds");

  const tenths = parseLrc("[1:02.3]Tenths");
  assertClose(tenths.lines[0].startTime, 62.3, "tenths");

  const whole = parseLrc("[01:02]Seconds");
  assertClose(whole.lines[0].startTime, 62, "whole seconds");

  const wide = parseLrc("[001:03.05]Wide");
  assertClose(wide.lines[0].startTime, 63.05, "wide minutes");

  const singleDigitMinute = parseLrc("[0:05]Short");
  assertClose(singleDigitMinute.lines[0].startTime, 5, "single digit minute");

  const twoDigitSeconds = parseLrc("[00:60.00]Over");
  assertClose(twoDigitSeconds.lines[0].startTime, 60, "two digit seconds");
});

test("6. metadata tags are excluded and offset convention is applied", () => {
  const metadata = parseLrc(
    [
      "[ti:Title]",
      "[ar:Artist]",
      "[al:Album]",
      "[by:Author]",
      "[re:Remarks]",
      "[ve:1]",
      "[length:03:21]",
      "[00:10.00]Text",
    ].join("\n"),
  );

  assert.equal(metadata.hasTimestamps, true);
  assert.equal(metadata.lines.length, 1);
  assert.equal(metadata.lines[0].text, "Text");
  assert.equal(metadata.lines[0].startTime, 10);
  assert.equal(metadata.plain, "Text");
  for (const value of ["[ti:", "[ar:", "[al:", "[by:", "[re:", "[ve:", "[length:"]) {
    assert.equal(metadata.plain.includes(value), false);
  }

  const positive = parseLrc("[offset:+500]\n[00:10.00]Shifted");
  assertClose(
    positive.lines[0].startTime,
    9.5,
    "positive offset advances lyrics by 500ms",
  );

  const clamped = parseLrc("[offset:+2000]\n[00:01.00]Clamped");
  assert.equal(clamped.lines[0].startTime, 0);

  const negative = parseLrc("[offset:-250]\n[00:01.00]Later");
  assertClose(negative.lines[0].startTime, 1.25, "negative offset delays");

  const invalid = parseLrc("[offset:abc]\n[00:01.00]Text");
  assertClose(invalid.lines[0].startTime, 1, "invalid offset is ignored");

  const caseInsensitive = parseLrc("[OFFSET:+500]\n[TI:Title]\n[00:10.00]Text");
  assertClose(caseInsensitive.lines[0].startTime, 9.5, "metadata case insensitive");
  assert.equal(caseInsensitive.lines.length, 1);
});

test("7. malformed timestamps never produce NaN and keep valid lines", () => {
  const mixed = parseLrc("[invalid]text [00:01.00]valid");
  assert.equal(mixed.hasTimestamps, true);
  assert.equal(mixed.lines.length, 1);
  assert.equal(mixed.lines[0].text, "valid");
  assert.equal(mixed.lines[0].startTime, 1);
  assertFiniteTimes(mixed, "mixed");

  const malformedOnly = parseLrc("[invalid] [1:2:3]text");
  assert.equal(malformedOnly.hasTimestamps, false);
  assert.equal(malformedOnly.lines.length, 0);
  assert.equal(malformedOnly.plain, "[invalid] [1:2:3]text");

  const threeFieldClock = parseLrc("[01:02:03.50]Text");
  assert.equal(threeFieldClock.hasTimestamps, false);
  assert.equal(threeFieldClock.lines.length, 0);
  assert.equal(threeFieldClock.plain, "[01:02:03.50]Text");

  const brokenFraction = parseLrc("[00:01.]Text");
  assert.equal(brokenFraction.hasTimestamps, false);
  assert.equal(brokenFraction.lines.length, 0);
});

test("8. empty timed lines are dropped", () => {
  const allEmpty = parseLrc("[00:00.00]\n[00:01.00]   \n[00:02.00][00:03.00]");
  assert.equal(allEmpty.hasTimestamps, false);
  assert.equal(allEmpty.lines.length, 0);
  assert.equal(allEmpty.plain, "");

  const mixed = parseLrc("[00:00.00]\n[00:05.00]Real\n[00:06.00]");
  assert.equal(mixed.hasTimestamps, true);
  assert.equal(mixed.lines.length, 1);
  assert.equal(mixed.lines[0].text, "Real");
  assert.equal(mixed.lines[0].startTime, 5);
  assert.equal(mixed.lines[0].endTime, undefined);
  assert.equal(mixed.plain, "Real");
  assertFiniteTimes(mixed, "empty mixed");
});

test("9. out-of-order lines are sorted, deduped, and end times are valid", () => {
  const result = parseLrc("[00:05.00]Second\n[00:01.00]First");
  assert.deepEqual(
    result.lines.map((line) => line.text),
    ["First", "Second"],
  );
  assert.deepEqual(
    result.lines.map((line) => line.startTime),
    [1, 5],
  );
  assert.equal(result.lines[0].endTime, 5);
  assert.equal(result.lines[1].endTime, undefined);
  assert.equal(result.plain, "First\nSecond");
  assertFiniteTimes(result, "sorted");

  const duplicate = parseLrc("[00:01.00]Same\n[00:01.00]Same");
  assert.equal(duplicate.lines.length, 1);
  assert.equal(duplicate.plain, "Same");

  const three = parseLrc("[00:02.00]B\n[00:01.00]A\n[00:03.00]C");
  assert.deepEqual(
    three.lines.map((line) => line.endTime),
    [2, 3, undefined],
  );
  assertFiniteTimes(three, "three");
});

test("10. plain input preserves line breaks; metadata-only input is empty", () => {
  const plain = parseLrc("Line one\r\nLine two\n\nLine three");
  assert.equal(plain.hasTimestamps, false);
  assert.equal(plain.lines.length, 0);
  assert.equal(plain.plain, "Line one\nLine two\nLine three");

  const metadataOnly = parseLrc("[ti:Title]\n[ar:Artist]\n[offset:+100]");
  assert.equal(metadataOnly.hasTimestamps, false);
  assert.equal(metadataOnly.lines.length, 0);
  assert.equal(metadataOnly.plain, "");

  const empty = parseLrc("");
  assert.equal(empty.hasTimestamps, false);
  assert.equal(empty.lines.length, 0);
  assert.equal(empty.plain, "");
});

test("11. enhanced LRC word tags are removed from displayed text", () => {
  const timed = parseLrc("[00:01.00]<00:01.00>Hello <00:01.40>world");
  assert.equal(timed.lines.length, 1);
  assert.equal(timed.lines[0].text, "Hello world");
  assert.equal(timed.lines[0].text.includes("<"), false);
  assert.equal(timed.lines[0].text.includes(">"), false);
  assert.equal(timed.lines[0].startTime, 1);

  const plain = parseLrc("<00:00.50>Plain text");
  assert.equal(plain.hasTimestamps, false);
  assert.equal(plain.plain, "Plain text");
});

test("12. every returned time is finite and non-negative across fixtures", () => {
  const fixtures = [
    "[00:26.00]Hello",
    "[00:01.00]One\r\n[00:03.50]Two\n",
    "[00:00.00][00:01.00]Again",
    "[00:00.00]First [00:01.00]Second",
    "[01:02.345]Milli\n[1:02.3]Tenths\n[01:02]Seconds\n[001:03.05]Wide",
    "[ti:Title]\n[offset:+500]\n[00:10.00]Shifted",
    "[invalid]text [00:01.00]valid",
    "[00:00.00]\n[00:01.00]   \n[00:02.00][00:03.00]",
    "[00:05.00]Second\n[00:01.00]First",
    "[00:01.00]Same\n[00:01.00]Same",
    "[00:01.00]<00:01.00>Hello <00:01.40>world",
    "[offset:-250]\n[00:01.00]Later",
    "[offset:+2000]\n[00:01.00]Clamped",
    "Just plain text",
    "",
  ];

  for (const fixture of fixtures) {
    const result = parseLrc(fixture);
    assertFiniteTimes(result, JSON.stringify(fixture));
  }
});

test("13. regression: pre-fix parser returned NaN for standard timestamps", () => {
  const result = parseLrc("[00:26.00]Hello");

  assert.equal(result.lines.length, 1);
  assert.equal(
    Number.isFinite(result.lines[0].startTime),
    true,
    "startTime must be finite; the old parser computed 0*60 + 26 + undefined/100 = NaN",
  );
  assert.equal(result.lines[0].startTime, 26);
  assert.equal(result.lines[0].text, "Hello");
});
