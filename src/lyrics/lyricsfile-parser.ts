// Lyricsfile YAML parser for LRCLIB format
// Parses the structured Lyricsfile format without requiring a YAML dependency.
// Reference: https://lyricsfile.org/

import { LyricsFileData, LyricsFileLine, LyricsFileWord, LineData, WordData } from './types.ts';

/** Parse Lyricsfile YAML string.
 *  Returns the parsed data or null if the format is not recognized.
 *
 *  Expected structure:
 *  lines:
 *    - text: "line text"
 *      start_ms: 0
 *      end_ms?: number
 *      words:
 *        - text: "word"
 *          start_ms: 0
 *          duration_ms: 500
 */
export function parseLyricsfileYaml(yaml: string): LyricsFileData | null {
  // Quick check: look for the 'lines:' key which distinguishes Lyricsfile from plain LRC
  const linesStart = yaml.indexOf('lines:');
  if (linesStart === -1) {
    return null; // Not a Lyricsfile format
  }

  // More specific check: lines should be followed by a list structure
  const afterLines = yaml.substring(linesStart + 6);
  const trimmed = afterLines.trim();
  if (!trimmed.startsWith('-') && !trimmed.startsWith('[')) {
    return null; // Not a valid structure
  }

  const lines: LyricsFileLine[] = [];

  // Parse line entries using string splitting instead of problematic regex
  // Each line entry: - { text: "...", start_ms: N, end_ms?: N, words: [...] }
  const linesSection = yaml.substring(linesStart + 6);
  
  // Split by line entry pattern "- {"
  const lineSections = linesSection.split(/- \{/g);
  
  for (let i = 1; i < lineSections.length; i++) {
    const section = lineSections[i];
    // Find the closing "}" for this line
    const closeBrace = section.indexOf('}');
    if (closeBrace === -1) continue;
    const lineContent = section.substring(0, closeBrace);
    
    // Extract text: text: "..."
    const textMatch = lineContent.match(/text:\s*"([^"]*)"/);
    // Extract start_ms
    const startMsMatch = lineContent.match(/start_ms:\s*(\d+)/);
    // Extract optional end_ms
    const endMsMatch = lineContent.match(/end_ms:\s*(\d+)/);
    // Extract words section
    const wordsSectionMatch = lineContent.match(/words:\s*\[([^\]]*)\]/);

    const text = textMatch ? textMatch[1] : '';
    const startMs = startMsMatch ? parseInt(startMsMatch[1], 10) : 0;
    const endMs = endMsMatch ? parseInt(endMsMatch[1], 10) : undefined;

    const line: LyricsFileLine = {
      text,
      startMs,
      endMs,
      words: undefined,
    };

    // Parse words if present
    if (wordsSectionMatch) {
      const wordsContent = wordsSectionMatch[1];
      const words: LyricsFileWord[] = [];
      
      // Split word entries - each: - { text: "...", start_ms: N, duration_ms: N }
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
          words.push({
            text: wTextMatch[1],
            startMs: parseInt(wStartMsMatch[1], 10),
            durationMs: parseInt(wDurationMsMatch[1], 10),
          });
        }
      }

      if (words.length > 0) {
        line.words = words;
      }
    }

    lines.push(line);
  }

  if (lines.length === 0) {
    return null;
  }

  return { lines };
}

/** Convert a LyricsFileLine to internal LineData (seconds). */
export function convertLyricsFileLine(line: LyricsFileLine): LineData {
  return {
    text: line.text,
    startTime: line.startMs / 1000,
    endTime: line.endMs !== undefined ? line.endMs / 1000 : undefined,
  };
}

/** Convert a LyricsFileWord to internal WordData (seconds). */
export function convertLyricsFileWord(word: LyricsFileWord): WordData {
  return {
    text: word.text,
    startTime: word.startMs / 1000,
    duration: word.durationMs / 1000,
  };
}

/** Test the Lyricsfile YAML parser. */
export function testLyricsfileParser(): void {
  // Test 1: Simple Lyricsfile with two lines and words
  const yaml1 = `lines:
  - {text: "Hello world", start_ms: 0, end_ms: 1500, words: [{text: "Hello", start_ms: 0, duration_ms: 500}, {text: "world", start_ms: 500, duration_ms: 1000}]}
  - {text: "Second line", start_ms: 2000, end_ms: 4000, words: [{text: "Second", start_ms: 2000, duration_ms: 500}, {text: "line", start_ms: 2500, duration_ms: 1500}]}`

  const result1 = parseLyricsfileYaml(yaml1);
  if (result1 === null) {
    console.error('Test 1 FAILED: should parse valid Lyricsfile');
    return;
  }
  if (result1.lines.length !== 2) {
    console.error('Test 1 FAILED: should have 2 lines, got', result1.lines.length);
  } else {
    if (result1.lines[0].text !== 'Hello world') {
      console.error('Test 1 FAILED: first line text');
    }
    if (result1.lines[0].startMs !== 0) {
      console.error('Test 1 FAILED: first line start_ms');
    }
    if (result1.lines[0].words?.length !== 2) {
      console.error('Test 1 FAILED: first line should have 2 words, got', result1.lines[0].words?.length);
    } else {
      if (result1.lines[0].words![0].text !== 'Hello') {
        console.error('Test 1 FAILED: first word text');
      }
      if (result1.lines[0].words![0].startMs !== 0) {
        console.error('Test 1 FAILED: first word start_ms');
      }
      if (result1.lines[0].words![1].text !== 'world') {
        console.error('Test 1 FAILED: second word text');
      }
    }

    if (result1.lines[1].text !== 'Second line') {
      console.error('Test 1 FAILED: second line text');
    }
    if (result1.lines[1].words?.length !== 2) {
      console.error('Test 1 FAILED: second line should have 2 words');
    }
  }

  // Test 2: Lyricsfile without words (optional words field)
  const yaml2 = `lines:
  - {text: "Just text", start_ms: 0, end_ms: 3000}
  - {text: "Another line", start_ms: 5000}`

  const result2 = parseLyricsfileYaml(yaml2);
  if (result2 === null) {
    console.error('Test 2 FAILED: should parse Lyricsfile without words');
    return;
  }
  if (result2.lines.length !== 2) {
    console.error('Test 2 FAILED: should have 2 lines');
  } else {
    if (result2.lines[0].words !== undefined) {
      console.error('Test 2 FAILED: first line should have no words');
    }
    if (result2.lines[1].words !== undefined) {
      console.error('Test 2 FAILED: second line should have no words');
    }
  }

  // Test 3: Empty input returns null
  const result3 = parseLyricsfileYaml('');
  if (result3 !== null) {
    console.error('Test 3 FAILED: empty input should return null');
  }

  // Test 4: Not a Lyricsfile format (plain text) returns null
  const result4 = parseLyricsfileYaml('Just some plain text without lines:');
  if (result4 !== null) {
    console.error('Test 4 FAILED: plain text should return null');
  }

  // Test 5: Lyricsfile with one word per line
  const yaml5 = `lines:
  - {text: "Hello", start_ms: 0, end_ms: 1000, words: [{text: "Hello", start_ms: 0, duration_ms: 1000}]}
  - {text: "World", start_ms: 2000, end_ms: 3000, words: [{text: "World", start_ms: 2000, duration_ms: 1000}]}`

  const result5 = parseLyricsfileYaml(yaml5);
  if (result5 === null || result5.lines.length !== 2) {
    console.error('Test 5 FAILED: should parse Lyricsfile with one word each');
  } else {
    if (result5.lines[0].words![0].text !== 'Hello') {
      console.error('Test 5 FAILED: word text');
    }
  }

  // Test 6: Convert LyricsFileLine to LineData
  try {
    const line: LyricsFileLine = { text: 'Test line', startMs: 1500, endMs: 3000 };
    const lrcLine = convertLyricsFileLine(line);
    if (lrcLine.text !== 'Test line') {
      console.error('Test 6 FAILED: text mismatch');
    }
    if (lrcLine.startTime !== 1.5) {
      console.error('Test 6 FAILED: startTime should be 1.5 (1500/1000)');
    }
    if (lrcLine.endTime !== 3.0) {
      console.error('Test 6 FAILED: endTime should be 3.0 (3000/1000)');
    }
  } catch (e) {
    console.error('Test 6 FAILED: convertLyricsFileLine error:', e);
  }

  // Test 7: Convert LyricsFileWord to WordData
  try {
    const word: LyricsFileWord = { text: 'Test', startMs: 500, durationMs: 250 };
    const wd = convertLyricsFileWord(word);
    if (wd.text !== 'Test') {
      console.error('Test 7 FAILED: text mismatch');
    }
    if (wd.startTime !== 0.5) {
      console.error('Test 7 FAILED: startTime should be 0.5');
    }
    if (wd.duration !== 0.25) {
      console.error('Test 7 FAILED: duration should be 0.25');
    }
  } catch (e) {
    console.error('Test 7 FAILED: convertLyricsFileWord error:', e);
  }

  // Test 8: Lyricsfile with end_ms missing (undefined)
  const yaml8 = `lines:
  - {text: "No end", start_ms: 0}
  - {text: "Has end", start_ms: 1000, end_ms: 2000}`

  const result8 = parseLyricsfileYaml(yaml8);
  if (result8 === null) {
    console.error('Test 8 FAILED: should parse Lyricsfile without end_ms');
    return;
  }
  if (result8.lines[0].endMs !== undefined) {
    console.error('Test 8 FAILED: first line endMs should be undefined');
  }
  if (result8.lines[1].endMs !== 2000) {
    console.error('Test 8 FAILED: second line endMs should be 2000');
  }

  console.log('Lyricsfile parser tests completed');
}