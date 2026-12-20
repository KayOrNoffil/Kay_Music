// Deterministic word matching for KINETIC K2.5b spatial continuity.
// Matches outgoing and incoming lyric units by normalized text plus token
// ordering (indexInLine). Each outgoing unit is matched at most once, so
// repeated words are never incorrectly collapsed onto a single unit. Pure and
// deterministic: no timestamps, no randomness, no audio-derived guessing.

import type { PlacedWord } from "./kinetic-types.ts";

export interface WordMatch {
  outgoing: PlacedWord;
  incoming: PlacedWord;
}

export interface WordTransitionMap {
  matches: WordMatch[];
  outgoingOnly: PlacedWord[];
  incomingOnly: PlacedWord[];
}

function normalizeWordText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function matchKey(word: PlacedWord): string {
  return `${normalizeWordText(word.word.text)}|${word.word.indexInLine}`;
}

export function matchWords(
  outgoing: PlacedWord[],
  incoming: PlacedWord[],
): WordTransitionMap {
  const outgoingByKey = new Map<string, PlacedWord[]>();
  for (const word of outgoing) {
    const key = matchKey(word);
    const arr = outgoingByKey.get(key) ?? [];
    arr.push(word);
    outgoingByKey.set(key, arr);
  }

  const consumed = new Map<string, number>();
  const matches: WordMatch[] = [];
  const incomingOnly: PlacedWord[] = [];
  const usedOutgoing = new Set<PlacedWord>();

  for (const inc of incoming) {
    const key = matchKey(inc);
    const available = outgoingByKey.get(key) ?? [];
    const used = consumed.get(key) ?? 0;
    if (used < available.length) {
      const out = available[used];
      matches.push({ outgoing: out, incoming: inc });
      usedOutgoing.add(out);
      consumed.set(key, used + 1);
    } else {
      incomingOnly.push(inc);
    }
  }

  const outgoingOnly = outgoing.filter((word) => !usedOutgoing.has(word));

  return { matches, outgoingOnly, incomingOnly };
}
