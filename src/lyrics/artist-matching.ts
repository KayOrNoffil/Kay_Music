// Artist matching helpers for LRCLIB candidate evaluation.
//
// Pure normalization/comparison only: original track metadata is never
// modified. The goal is to recognize real spelling variants (Cyrillic vs
// Latin transliteration, apostrophes, punctuation, "feat." forms, a small
// extensible alias table) without turning different artists into the same
// person. Uncertain/fuzzy matches are reported as "doubtful" and never
// auto-select lyrics on their own.

export type ArtistMatchQuality = "exact" | "alias" | "primary" | "fuzzy" | "none";

/**
 * Small, extensible alias table for real cases that cannot be derived from
 * transliteration alone (e.g. stage spellings). Keep this short; the general
 * transliteration/variant algorithm handles ordinary variants.
 */
export const KNOWN_ARTIST_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ["Глюкоза", "Glukoza", "Gluk'oZa"],
  ["Агата Кристи", "Agata Kristi"],
  ["Сплин", "Splean"],
  ["Земфира", "Zemfira"],
];

function baseNormalize(value: string): string {
  return value
    .normalize("NFC")
    .replace(/[À-ž]/g, (ch) => ch.normalize("NFD").replace(/\p{M}+/gu, ""))
    .replace(/['’‘`´]/g, " ")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

// Cyrillic -> Latin variants. Ambiguous letters expand to several common
// transliterations ("ю" -> yu/u, "х" -> kh/h, "ж" -> zh/j, ...), bounded so
// long names cannot explode combinatorially.
const CYRILLIC_VARIANTS: Record<string, string[]> = {
  а: ["a"],
  б: ["b"],
  в: ["v", "w"],
  г: ["g"],
  д: ["d"],
  е: ["e", "ye"],
  ё: ["e", "yo", "io"],
  ж: ["zh", "j"],
  з: ["z"],
  и: ["i"],
  й: ["y", "i", "j"],
  к: ["k"],
  л: ["l"],
  м: ["m"],
  н: ["n"],
  о: ["o"],
  п: ["p"],
  р: ["r"],
  с: ["s"],
  т: ["t"],
  у: ["u"],
  ф: ["f"],
  х: ["kh", "h"],
  ц: ["ts", "c"],
  ч: ["ch"],
  ш: ["sh"],
  щ: ["shch", "sch"],
  ъ: [""],
  ы: ["y", "i"],
  ь: [""],
  э: ["e"],
  ю: ["yu", "u", "ju"],
  я: ["ya", "ia", "ja"],
  і: ["i"],
  ї: ["yi", "i"],
  є: ["ye", "e"],
  ґ: ["g"],
};

const MAX_TRANSLIT_VARIANTS = 64;

interface SegmentVariants {
  normalized: string;
  variants: Set<string>;
}

function transliterateVariants(normalized: string): Set<string> {
  const result = new Set<string>([normalized]);
  if (!/[а-яёіїєґ]/i.test(normalized)) {
    return result;
  }
  let partial = [""];
  for (const ch of normalized) {
    if (ch === " ") {
      partial = partial.map((value) => `${value} `);
      continue;
    }
    const options = CYRILLIC_VARIANTS[ch];
    if (!options) {
      partial = partial.map((value) => value + ch);
      if (partial.length > MAX_TRANSLIT_VARIANTS) {
        partial = partial.slice(0, MAX_TRANSLIT_VARIANTS);
      }
      continue;
    }
    const next: string[] = [];
    for (const value of partial) {
      for (const option of options) {
        next.push(value + option);
        if (next.length >= MAX_TRANSLIT_VARIANTS) break;
      }
      if (next.length >= MAX_TRANSLIT_VARIANTS) break;
    }
    partial = next;
  }
  for (const value of partial) {
    const clean = value.replace(/\s+/g, " ").trim();
    if (clean) {
      result.add(clean);
      result.add(clean.replace(/\s+/g, ""));
    }
  }
  return result;
}

// Loose Latin equivalents that appear in transliterations (ph/f, ck/k, etc.).
function latinLooseVariants(normalized: string): Set<string> {
  const variants = new Set<string>([normalized]);
  if (/[а-яёіїєґ]/i.test(normalized)) {
    return variants;
  }
  const replacements: [RegExp, string][] = [
    [/ph/g, "f"],
    [/ck/g, "k"],
    [/c(?=[aou])/g, "k"],
    [/w/g, "v"],
    [/y/g, "i"],
    [/x/g, "ks"],
  ];
  let current = normalized;
  variants.add(current.replace(/\s+/g, ""));
  for (const [pattern, replacement] of replacements) {
    current = current.replace(pattern, replacement);
    variants.add(current);
    variants.add(current.replace(/\s+/g, ""));
  }
  return variants;
}

function normalizeSegment(raw: string): SegmentVariants {
  const normalized = baseNormalize(raw);
  const variants = new Set<string>();
  variants.add(normalized);
  variants.add(normalized.replace(/\s+/g, ""));
  for (const value of transliterateVariants(normalized)) {
    variants.add(value);
    variants.add(value.replace(/\s+/g, ""));
  }
  for (const value of latinLooseVariants(normalized)) {
    variants.add(value);
  }
  // Alias groups: if a segment matches any alias member variant, add every
  // member's variants so crossing scripts/aliases resolves to the same set.
  for (const group of KNOWN_ARTIST_ALIAS_GROUPS) {
    const groupVariants = new Set<string>();
    for (const member of group) {
      const memberNormalized = baseNormalize(member);
      groupVariants.add(memberNormalized);
      groupVariants.add(memberNormalized.replace(/\s+/g, ""));
      for (const value of transliterateVariants(memberNormalized)) {
        groupVariants.add(value);
        groupVariants.add(value.replace(/\s+/g, ""));
      }
      for (const value of latinLooseVariants(memberNormalized)) {
        groupVariants.add(value);
      }
    }
    if ([...variants].some((value) => groupVariants.has(value))) {
      for (const value of groupVariants) {
        variants.add(value);
      }
    }
  }
  return { normalized, variants };
}

const FEATURE_SEPARATOR_RE = /[,;/|]\s*|\s*(?:\bfeat\.?\b|\bfeaturing\b|\bft\.?\b|\bwith\b)\s*/iu;

/** Split "Artist feat. Other" into separate normalized metadata segments. */
export function splitArtistSegments(raw: unknown): string[] {
  const text = String(raw ?? "")
    .normalize("NFC")
    .replace(/&/g, " and ");
  return text
    .split(FEATURE_SEPARATOR_RE)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Primary artist before featured-artist separators, normalized. */
export function artistPrimarySegment(raw: unknown): string {
  const segments = splitArtistSegments(raw);
  return baseNormalize(segments[0] ?? "");
}

function shareAny(a: Set<string>, b: Set<string>): boolean {
  for (const value of a) {
    if (b.has(value)) return true;
  }
  return false;
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
    }
    previous = current;
  }
  return previous[b.length];
}

function fuzzyRatio(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - editDistance(a, b) / maxLen;
}

export interface ArtistMatchResult {
  quality: ArtistMatchQuality;
  /** True only for strict-but-safe matches (exact/alias/primary). */
  confident: boolean;
}

/**
 * Compare two artist strings. Handles Cyrillic/Latin transliterations,
 * apostrophes/punctuation, multiple artists and feat./ft. forms.
 * `fuzzy` is reported for near spellings but is NOT considered confident.
 */
export function matchArtistNames(
  requestRaw: unknown,
  candidateRaw: unknown,
): ArtistMatchResult {
  const requestSegments = splitArtistSegments(requestRaw);
  const candidateSegments = splitArtistSegments(candidateRaw);
  if (requestSegments.length === 0 || candidateSegments.length === 0) {
    return { quality: "none", confident: false };
  }
  const requestPrimary = normalizeSegment(requestSegments[0]);
  const candidatePrimary = normalizeSegment(candidateSegments[0]);
  if (!requestPrimary.normalized || !candidatePrimary.normalized) {
    return { quality: "none", confident: false };
  }

  const requestFull = normalizeSegment(requestSegments.join(" "));
  const candidateFull = normalizeSegment(candidateSegments.join(" "));

  if (requestFull.normalized === candidateFull.normalized) {
    return { quality: "exact", confident: true };
  }
  if (shareAny(requestFull.variants, candidateFull.variants)) {
    return { quality: "alias", confident: true };
  }

  // Multiple artists in a different order ("A & B" vs "B & A").
  const requestAll = requestSegments.map(normalizeSegment);
  const candidateAll = candidateSegments.map(normalizeSegment);
  if (requestAll.length > 1 && requestAll.length === candidateAll.length) {
    const matched = requestAll.every((segment) =>
      candidateAll.some((other) => shareAny(segment.variants, other.variants)),
    );
    if (matched) {
      return { quality: "alias", confident: true };
    }
  }

  // Primary artist before feat./ft. separators.
  if (shareAny(requestPrimary.variants, candidatePrimary.variants)) {
    return { quality: "primary", confident: true };
  }

  // Fuzzy similarity is only a review signal, never an auto-match.
  const ratio = fuzzyRatio(
    requestPrimary.normalized.replace(/\s+/g, ""),
    candidatePrimary.normalized.replace(/\s+/g, ""),
  );
  const maxLen = Math.max(
    requestPrimary.normalized.length,
    candidatePrimary.normalized.length,
  );
  if (maxLen >= 5 && ratio >= 0.88) {
    return { quality: "fuzzy", confident: false };
  }
  return { quality: "none", confident: false };
}

/** Artifact for tests/diagnostics: normalized variants of one artist string. */
export function artistMatchVariants(raw: unknown): string[] {
  return [...normalizeSegment(String(raw ?? "")).variants].sort();
}
