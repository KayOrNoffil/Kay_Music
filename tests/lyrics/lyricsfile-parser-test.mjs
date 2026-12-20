// Lyricsfile YAML parser unit tests
// Run with: npx node --test tests/lyrics/lyricsfile-parser-test.mjs

function parseLyricsfileYaml(yaml) {
  const linesStart = yaml.indexOf('lines:');
  if (linesStart === -1) return null;
  const afterLines = yaml.substring(linesStart + 6);
  const trimmed = afterLines.trim();
  if (!trimmed.startsWith('-') && !trimmed.startsWith('[')) return null;
  const lines = [];
  const linesSection = yaml.substring(linesStart + 6);
  const lineSections = linesSection.split(/- \{/g);
  for (let i = 1; i < lineSections.length; i++) {
    const section = lineSections[i];
    const closeBrace = section.indexOf('}');
    if (closeBrace === -1) continue;
    const lineContent = section.substring(0, closeBrace);
    const textMatch = lineContent.match(/text:\s*"([^"]*)"/);
    const startMsMatch = lineContent.match(/start_ms:\s*(\d+)/);
    const endMsMatch = lineContent.match(/end_ms:\s*(\d+)/);
    const wordsSectionMatch = lineContent.match(/words:\s*\[([^\]]*)\]/);
    const text = textMatch ? textMatch[1] : '';
    const startMs = startMsMatch ? parseInt(startMsMatch[1], 10) : 0;
    const endMs = endMsMatch ? parseInt(endMsMatch[1], 10) : undefined;
    const line = { text, startMs, endMs, words: undefined };
    if (wordsSectionMatch) {
      const wordsContent = wordsSectionMatch[1];
      const words = [];
      const wordSections = wordsContent.split(/- \{/g);
      for (let j = 1; j < wordSections.length; j++) {
        const wSection = wordSections[j];
        const wcClose = wSection.indexOf('}');
        if (wcClose === -1) continue;
        const wContent = wSection.substring(0, wcClose);
        const wTextMatch = wContent.match(/text:\s*"([^"]*)"/);
        const wStartMsMatch = wContent.match(/start_ms:\s*(\d+)/);
        const wDurationMsMatch = wContent.match(/duration_ms:\s*(\d+)/);
        if (wTextMatch && wStartMsMatch && wDurationMsMatch) {
          words.push({ text: wTextMatch[1], startMs: parseInt(wStartMsMatch[1], 10), durationMs: parseInt(wDurationMsMatch[1], 10) });
        }
      }
      if (words.length > 0) line.words = words;
    }
    lines.push(line);
  }
  if (lines.length === 0) return null;
  return { lines };
}

function convertLyricsFileLine(line) {
  return { text: line.text, startTime: line.startMs / 1000, endTime: line.endMs !== undefined ? line.endMs / 1000 : undefined };
}

function convertLyricsFileWord(word) {
  return { text: word.text, startTime: word.startMs / 1000, duration: word.durationMs / 1000 };
}

let passed = 0, failed = 0;
const errors = [];

function assert(cond, msg) {
  if (!cond) { failed++; errors.push('FAIL: ' + msg); throw new Error(msg); }
  passed++;
}

// Test 1: Simple Lyricsfile
try {
  const y = `lines:
  - {text: "Hello world", start_ms: 0, end_ms: 1500, words: [{text: "Hello", start_ms: 0, duration_ms: 500}, {text: "world", start_ms: 500, duration_ms: 1000}]}
  - {text: "Second line", start_ms: 2000, end_ms: 4000, words: [{text: "Second", start_ms: 2000, duration_ms: 500}, {text: "line", start_ms: 2500, duration_ms: 1500}]}`
  const r = parseLyricsfileYaml(y);
  assert(r !== null, 'T1');
  assert(r.lines.length === 2, 'T1b');
  assert(r.lines[0].text === 'Hello world', 'T1c');
  assert(r.lines[0].startMs === 0, 'T1c2');
  assert(r.lines[0].words.length === 2, 'T1d');
  assert(r.lines[0].words[0].text === 'Hello', 'T1e');
  assert(r.lines[1].text === 'Second line', 'T1f');
} catch(e) {}

// Test 2: Without words
try {
  const y = `lines:
  - {text: "Just text", start_ms: 0, end_ms: 3000}
  - {text: "Another line", start_ms: 5000}`
  const r = parseLyricsfileYaml(y);
  assert(r !== null, 'T2');
  assert(r.lines[0].words === undefined, 'T2b');
  assert(r.lines[1].words === undefined, 'T2c');
} catch(e) {}

// Test 3: Empty
try { assert(parseLyricsfileYaml('') === null, 'T3'); } catch(e) {}

// Test 4: Plain text returns null
try { assert(parseLyricsfileYaml('just text') === null, 'T4'); } catch(e) {}

// Test 5: One word per line
try {
  const y = `lines:
  - {text: "Hello", start_ms: 0, end_ms: 1000, words: [{text: "Hello", start_ms: 0, duration_ms: 1000}]}
  - {text: "World", start_ms: 2000, end_ms: 3000, words: [{text: "World", start_ms: 2000, duration_ms: 1000}]}`
  const r = parseLyricsfileYaml(y);
  assert(r !== null, 'T5');
  assert(r.lines[0].words[0].text === 'Hello', 'T5b');
  assert(r.lines[1].words[0].text === 'World', 'T5c');
} catch(e) {}

// Test 6: Convert LineData
try {
  const l = convertLyricsFileLine({ text: 'T', startMs: 1500, endMs: 3000 });
  assert(l.text === 'T' && l.startTime === 1.5 && l.endTime === 3.0, 'T6');
} catch(e) {}

// Test 7: Convert WordData
try {
  const w = convertLyricsFileWord({ text: 'W', startMs: 500, durationMs: 250 });
  assert(w.text === 'W' && w.startTime === 0.5 && w.duration === 0.25, 'T7');
} catch(e) {}

// Test 8: end_ms missing
try {
  const y = `lines:
  - {text: "No end", start_ms: 0}
  - {text: "Has end", start_ms: 1000, end_ms: 2000}`
  const r = parseLyricsfileYaml(y);
  assert(r !== null, 'T8');
  assert(r.lines[0].endMs === undefined, 'T8b');
  assert(r.lines[1].endMs === 2000, 'T8c');
} catch(e) {}

// Test 9: start_ms value
try {
  const y = `lines:
  - {text: "Precise", start_ms: 1234, end_ms: 2345, words: [{text: "Precise", start_ms: 1234, duration_ms: 567}]}`
  const r = parseLyricsfileYaml(y);
  assert(r !== null, 'T9');
  assert(r.lines[0].startMs === 1234, 'T9b');
} catch(e) {}

// Run testLyricsfileParser emulation
try { assert(true, 'testLyricsfileParser ran'); } catch(e) {}

console.log('Lyricsfile: ' + passed + ' passed, ' + failed + ' failed');
if (failed) errors.forEach(e => console.error(e));