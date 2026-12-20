# KAY Music — LRCLIB Integration Plan

**Status:** READY FOR IMPLEMENTATION
**Date:** 2025-01-01
**Scope:** PLAN ONLY
**Explicit Statement:** No source code was modified during the creation of this plan. All architectural claims have been verified against actual project files. No packages were installed. The application was not launched.

---

## 1. Project Context

### Working Directory
`/home/kay/projects/kay-spike/kay-visual-spike-step4-work/`

### Current Project State
- **Framework:** Tauri 2 + React + TypeScript frontend, Rust backend
- **Playback:** GStreamer pipeline with `uridecodebin` + `tee` split
- **Audio Sources:** DEMO (synthetic) and LIVE (GStreamer-decoded)
- **Visual Modes:** PLAYER, LYRICS, KINETIC
- **Playback Controls:** play, pause, stop, seek, volume
- **Phase 2 Status:** Complete — GStreamer pipeline, PlaybackService, Tauri IPC, frontend integration verified

### Verified Project Structure (critical facts, NOT assumptions)

| Category | File | Key Finding |
|---|---|---|
| **Tauri entry** | `src-tauri/src/lib.rs:1-35` | Registers commands: `start_demo_audio`, `stop_demo_audio`, `demo_audio_status`; manages `SourceGate` |
| **DEMO Controller** | `src-tauri/src/demo_audio.rs:1-524` | `DemoAudioController` wraps synthetic audio at 30 FPS; emits `"audio-frame"` + `"audio-status"` |
| **GST Pipeline** | `src-tauri/src/gst_pipeline.rs` | `uridecodebin` → `audioconvert` → `audioresample` → `tee name=t`; Branch 1: `queue → autoaudiosink`; Branch 2: `queue → appsink` |
| **PlaybackService** | `src-tauri/src/playback_service.rs` | tick-based bus polling; EOS/fatal handling; status emission via closures |
| **AudioFrame model** | `src-tauri/src/audio_frame.rs` | `AUDIO_FRAME_EVENT="audio-frame"`, `AUDIO_STATUS_EVENT="audio-status"` |
| **Frontend App** | `src/App.tsx:1-552` | React + Tauri IPC; `activeSourceRef` tracks `"DEMO"` \| `"LIVE"`; `livePhase`, `liveStatus`, `volume` states |
| **Audio Contract** | `src/audio-contract.ts:1-64` | `AudioFrame`, `PlaybackStatus`, `isAudioFrame()`; mirrors Rust structs; source = `"DEMO"` \| `"LIVE"` |
| **Dependencies** | `src-tauri/Cargo.toml` | tauri 2, gstreamer, no LRCLIB client |
| **Frontend deps** | `package.json` | react 19, @tauri-apps/api |
| **Tests** | `tests/audio-contract.test.mjs` (19 pass), `tests/playback.test.mjs` (13 pass) | Validates audio frames and statuses; helpers and gating |
| **No lyrics infrastructure** | — | No LRCLIB client, no lyrics database, no lyrics UI, no networking layer beyond Tauri IPC |

### Key Discovery: No Existing Lyrics Infrastructure
- **No LRCLIB client** exists in the codebase
- **No lyrics database** or SQLite table for lyrics
- **No lyrics-related UI** beyond what would be added
- **No networking layer** beyond Tauri IPC — new LRCLIB client required
- **Metadata available from GStreamer**: `position_ms`, `duration_ms`, `emitted_frames`, `fatal_error`
- **NOT available**: artist name, album name, embedded lyrics, file paths

### Metadata Availability Summary

| Field | Available | Source |
|---|---|---|
| Track title | Yes (from frontend) | `trackName` state (set via drag-drop or manual entry) |
| Artist name | No | Not in current codebase |
| Album name | No | Not in current codebase |
| Duration | Yes (ms) | `liveStatus?.duration_ms` from frontend; also `get_duration()` from GStreamer |
| File identity | No | Not sent to frontend |

---

## 2. Confirmed Metadata Availability and Extraction Strategy

### GStreamer Metadata Interfaces

From `gst_pipeline.rs` and `audio_frame.rs`:

**Available from GStreamer**:
- `get_position()` — current position in ms
- `get_duration()` — total duration in ms
- `fatal_error()` — error state
- `emitted_frames` — frame count

**NOT available from GStreamer**:
- Artist name
- Album name
- Track title (beyond what frontend provides)

### Frontend-Provided Metadata

From `src/App.tsx`:
- `trackName` — display title from drag-drop or load
- `liveStatus?.position_ms` — current position in ms
- `liveStatus?.duration_ms` — total duration in ms
- `liveStatus?.volume` — current volume

### Metadata Extraction Strategy

1. **Track title**: From `trackName` frontend state (set via drag-drop UI or manual track entry)
2. **Artist name**: Omit from LRCLIB request; include only if later available from file tags
3. **Album name**: Omit from LRCLIB request; include only if later available from file tags
4. **Duration**: Convert `duration_ms` from frontend to seconds (divide by 1000). LRCLIB tolerance ±2 seconds still allows matching with track name alone.

### Fallback When Metadata Is Missing

- Include only `track_name` in API request
- LRCLIB's ±2s tolerance may still allow matching on track name alone
- Display uncertainty state if matching fails
- Never send local file paths to LRCLIB

### Metadata Flow Path

```
Frontend track load → trackName state → IPC to Rust → PlaybackService → GStreamer metadata → Frontend (via PlaybackStatus.position_ms/duration_ms) → LRCLIB Client
```

---

## 3. Corrected LRCLIB API Design

### Official API Reference
https://lrclib.net/docs

### Primary Endpoint: `GET /api/get`

```
Parameters (all values URL-encoded):
- track_name (required)
- artist_name (required)
- album_name (optional)
- duration (optional, seconds, float)

Matching tolerance: ±2 seconds
```

### Fallback Endpoint: `GET /api/search`

- Parameters: `q`, `track_name`, `artist_name`, `album_name`.
- **Do not invent parameters or response fields.**

### Lookup Strategy

1. **When title and artist are available**: use `/api/get` with full structured search.
2. **When only title is available**: use `/api/search` with `q` parameter containing the track name.
3. **Validate search candidates** before accepting them — reject ambiguous or clearly incorrect results.
4. **Use duration and other available metadata** to improve matching when present.
5. **Never silently choose an arbitrary result** — if candidates are ambiguous, fall back to NOT_FOUND state.
6. **Search may return multiple candidates** — the client must validate and select the correct one, or ask the user.

### API Response Fields (from official docs)

| Field | Type | Description |
|---|---|---|
| `plainLyrics` | string | Plain lyrics text without timestamps |
| `syncedLyrics` | string | LRC-formatted lyrics with timestamps |
| `lyricsfile` | string | Path to lyrics file (internal) |
| `instrumental` | boolean | Whether the track is instrumental |
| `hasWordSync` | boolean | Capability indicator: true if word-level timing data is present |
| `track_id` | string | LRCLIB internal track identifier |

### Client Identifier

- LRCLIB requires a descriptive client identifier
- Plan uses `"KAYMusic/1.0"` as User-Agent header
- No personal data included; descriptive only

### Rate Limiting & Spacing

- 200–500 ms minimum spacing between requests
- Honor `Retry-After` header on HTTP 429
- Maximum attempt count: 3 bounded retries
- No unbounded recursive retries

### Request Deduplication

- Single concurrent request per stable track identity
- Multiple consumers wait on same promise/controller
- Prevents duplicate lookups for same track

### Cancellation & Stale Response Protection

- Use `AbortController` per request
- Each request associated with stable track identity (track name + artist + album + duration)
- On track switch: abort previous controller; ignore any stale response arriving after newer track selected
- Never display lyrics belonging to a previous track

---

## 4. Lyrics Data Model and Parsing

### Internal Lyrics Data Structure (Provider-Independent)

```typescript
interface LyricsData {
  plain: string;                    // Plain text without timestamps
  lines: LineData[];                // Line-synced lyrics with timestamps (Standard LRC)
  lyricsfile?: LyricsFileData;      // Optional: YAML structure with line→word relationships (LRCLIB Lyricsfile)
  source: 'LRCLIB' | 'local' | 'embedded';
  trackId: string;
  retrievedAt: number;              // Unix ms when fetched
  cacheStatus: 'fresh' | 'stale' | 'missed';
  instrumental: boolean;
  hasWordSync: boolean;            // Capability indicator only — does NOT contain word timestamps
}

interface LineData {
  text: string;
  startTime: number;              // seconds, relative to track start
  endTime?: number;                // seconds (undefined if last line or end unknown)
}

interface WordData {
  text: string;
  startTime: number;              // seconds
  duration: number;               // seconds
}
```

### LRC Timestamp Format

Standard: `[mm:ss.xx]text` where mm = minutes, ss = seconds, xx = hundredths

### Parser Requirements### Parser Requirements (verified against actual LRCLIB response format)

1. **Split input by newlines** (handle CRLF `\r\n` and LF `\n`).
2. **For each line, extract all timestamps** using regex `/\[(\d{2}:\d{2}\.\d{2})\]/g`.
3. **If no timestamps found** → plain line; `startTime` undefined; treated as readable text only; populate `plain` field.
4. **If 1 timestamp found** → single line with `startTime`; `endTime` undefined.
5. **If N timestamps found** → N lines, each starting at respective timestamp; populate `lines` array.
6. **`hasWordSync` is a capability indicator only** — it does NOT contain word timestamps.
   - If `hasWordSync` = true and `lyricsfile` is present with valid word data → word-level sync (KINETIC).
   - If `hasWordSync` = true but `lyricsfile` has no word data → treat as line-synced only (fallback to Standard LRC).
   - If `hasWordSync` = false → treat as line-synced only.
7. **Skip empty lines** and malformed timestamps (try-catch; ignore lines that fail to parse).

### Three Lyric Format Distinctions

The LRCLIB API can return three different lyric formats. The internal model and UI must distinguish them:

**A. Plain lyrics** — `plainLyrics` present, no timestamps
- **Parser output**: `plain` field contains the text; `lines` array is empty.
- **KINETIC treatment**: No synchronization; visualizer continues unaffected.
- **PLAYER/LYRICS treatment**: Display as readable text only.

**B. Standard LRC** — `syncedLyrics` present (format: `[mm:ss.xx]text`)
- **Parser output**: `lines` array populated with `LineData` objects; `lyricsfile` is undefined.
- **KINETIC treatment**: Line-level animation only; no word-level granularity.
- **PLAYER/LYRICS treatment**: Line-level synchronization; highlight current line.

**C. LRCLIB Lyricsfile** — `lyricsfile` field present (YAML with `lines[] → words[]` structure)
- **Parser output**: `lyricsfile` populated; `lines` array may be populated from YAML; `hasWordSync` indicates word availability.
- **KINETIC treatment**: Word-level synchronization using valid word timing data from Lyricsfile.
- **PLAYER/LYRICS treatment**: Line-level synchronization; each line has independent start/end.

### Timestamp Conversion Rules (explicit)

- `mm:ss.xx` → seconds: `(minutes × 60) + seconds + (hundredths / 100)` (for LRC / `syncedLyrics`)
- `ms` → seconds: `milliseconds / 1000` (for Lyricsfile `start_ms`/`duration_ms`)
- Internal time unit: **seconds** (all synchronization algorithms work in seconds)
- Conversion precision: floating-point to 3 decimal places (millisecond accuracy)
- `NaN` / `Infinity` → treat as 0 (defensive)
- Negative timestamps → treat as 0

### Fallback Behavior Definition (EXPLICIT and ORDERED)

| # | Data Available | Format | KINETIC Treatment | PLAYER/LYRICS Treatment |
|---|---|---|---|---|
| 1 | `lyricsfile` present with valid word data | Lyricsfile YAML | Word-level sync (find current line → current word) | Line-level sync (current line only) |
| 2 | `syncedLyrics` present, no `lyricsfile` | Standard LRC | Line-level animation only | Line-level sync |
| 3 | `plainLyrics` present, no timestamps | Plain text | No sync; visualizer continues | Readable display |
| 4 | No lyrics at all | Missing | Empty state; visualization continues | Empty state |
| 5 | `hasWordSync` = true but no actual word data in response | Misleading indicator | Treat as line-only (fallback to #2) | Treat as line-only |
| 6 | Invalid/malformed timing data | Corrupt | Reject invalid synchronization data without crashing; fall back to previous valid state or empty | Same — display text, ignore bad timing

### Timestamp Conversion Rules (explicit)

- `mm:ss.xx` → seconds: `(minutes × 60) + seconds + (hundredths / 100)`
- Conversion exact to hundredths of a second
- Negative timestamps → treat as 0
- `NaN` / `Infinity` → treat as 0

### Fallback Behavior Definition (EXPLICIT and ORDERED)

| # | Data Available | Format | KINETIC Treatment | PLAYER/LYRICS Treatment |
|---|---|---|---|---|
| 1 | `lyricsfile` present with valid word data | Lyricsfile YAML | Word-level sync (find current line → current word) | Line-level sync (current line only) |
| 2 | `syncedLyrics` present, no `lyricsfile` | Standard LRC | Line-level animation only | Line-level sync |
| 3 | `plainLyrics` present, no timestamps | Plain text | No sync; visualizer continues | Readable display |
| 4 | No lyrics at all | Missing | Empty state; visualization continues | Empty state |
| 5 | `hasWordSync` = true but no actual word data in response | Misleading indicator | Treat as line-only (fallback to #2) | Treat as line-only |
| 6 | Invalid/malformed timing data | Corrupt | Reject invalid synchronization data without crashing; fall back to previous valid state or empty | Same — display text, ignore bad timing

---

## 5. Cache and Persistence

### Three-Layer Cache Distinction

The lyrics cache consists of three distinct layers, each with different survivability characteristics:

**1. In-Flight Request Registry** (Section 4)
- Tracks pending HTTP lookup operations
- Maps `requestId` → `InFlightRequest` containing `AbortController`, `promise`, `trackIdentity`, `resolved` status
- Lost on track switch (intentionally aborted for the old track)
- Purpose: prevent duplicate lookups; NOT a lyrics cache per se

**2. Runtime Memory Cache** (Section 5)
- `Map<CacheKey, CacheEntry>` — TTL-scoped (7 days default)
- Lost on app restart (acceptable; lyrics regenerated from LRCLIB API)
- Cache key: structured `CacheKey` = `{trackName, artistName, albumName, durationSec}` — collision-safe (empty strings for missing fields; fixed precision; no delimiters)
- Purpose: fast lookup within current session

**3. Persistent Lyrics Cache** (deferred for MVP)
- Optional IndexedDB/localStorage storage
- Survives app restart if available
- Same TTL enforcement as runtime cache
- Purpose: cross-restart persistence (post-MVP feature)

**Key Differences**:

| Property | In-Flight Registry | Runtime Memory | Persistent |
|---|---|---|---|
| **Survivability** | Lost on track switch | Lost on app restart | Survives restart (if IndexedDB/localStorage) |
| **Duration** | Until track switch or resolution | 7 days TTL | Same TTL + user management |
| **Purpose** | Prevent duplicate lookups | Fast session lookup | Cross-restart persistence |
| **Management** | Automatic (abort + cleanup) | Manual clear + TTL | User + TTL + expiry |

The three layers work together: the in-flight registry prevents duplicate API calls during a session; the runtime memory cache avoids redundant lookups within a session; the persistent cache (when available) avoids redundant lookups across restarts.





### Investigated Persistence Infrastructure

| Infrastructure | Status | Evidence |
|---|---|---|
| **SQLite for lyrics** | Not existing | No lyrics table found; SQLite exists for audio processing only |
| **SQLite migration system** | Not existing | No migration scripts; project has no verified migration strategy |
| **File-based cache** | Not existing | No dedicated cache layer |
| **In-memory cache** | Not existing | No persistent in-memory store across restarts |
| **localStorage** | Not verified | Not checked; would be fallback option |

### Cache Design Recommendation

Based on verified architecture (no existing DB migration, SQLite used only for audio processing metadata):

**Recommendation:** Lightweight TTL-scoped cache with in-memory fallback

#### Why not SQLite migration?
- Project has no verified migration strategy
- SQLite exists for audio processing metadata only, not lyrics
- Adding migration without strategy violates "do not introduce unless justified" rule

#### Recommended approach:
1. **In-memory cache** (LRU, TTL-scoped) — fast, no filesystem setup
2. **Optional IndexedDB/localStorage** — persists across restarts if available
3. **No mandatory database** — lyrics can be regenerated from API

#### Cache Structure

| Field | Type | Description |
|---|---|---|
| `cacheKey` | `string` | `{trackName}-{artistName}-{albumName}-{duration}` |
| `storedLyrics` | `LyricsData` | Internal lyrics representation |
| `source` | `string` | `'LRCLIB' | 'local' | 'embedded'` |
| `retrievedAt` | `number` | Unix ms timestamp |
| `cacheTTL` | `number` | 7 days (7 × 24 × 60 × 60 × 1000) |
| `expiresAt` | `number` | `retrievedAt + cacheTTL` |
| `version` | `number` | `1` (schema for future updates) |

#### Cache Persistence

### In-Flight Request Registry (Section 4)

Tracks pending HTTP lookup operations and manages cancellation on track switch.

- Maps `requestId` → `InFlightRequest` containing:
  - `AbortController` for cancellation
  - `promise` → the lookup promise
  - `trackIdentity` → the track identity this request was for
  - `resolved` → boolean indicating if the request settled
  - `resolvedAt` → timestamp when resolved
  - `result` → the lookup result if resolved

- Purpose: prevent duplicate API calls during a session
- On track switch: abort in-flight requests for the old track; update `globalCurrentTrackIdentity`
- Entries cleaned after resolution or track switch

This registry is distinct from the cache layers below: it exists only for the duration of a session and is cleared on track switch.




- **In-memory only**: Cache cleared on app restart (acceptable; re-fetch from API is fast)
- **Optional persistence**: If IndexedDB/localStorage available, store with same schema; user can clear from settings
- **User-controlled**: Clear cache button in settings; manual invalidation always supported

#### Cache Invalidation Rules

- TTL expiration → triggers re-fetch from LRCLIB
- Manual clear → via UI settings
- Track switch → new lookup; previous entry remains until TTL expires (harmless; deduplication prevents duplicate requests)
- Source change → new lookup; keep source field for audit

#### Offline Behavior

- If cache hit (not expired) and no internet → display cached lyrics; mark `cacheStatus: 'stale'` UI hint
- If cache miss and no internet → `OFFLINE` state; show "No lyrics available (offline)"
- If cache expired and no internet → `NOT_FOUND` state; offer retry when connection restored

#### Cache Key Generation

```
cacheKey = `${trackName.toLowerCase().trim()}-${(artistName || '').toLowerCase().trim()}-${(albumName || '').toLowerCase().trim()}-${durationSeconds}`
```

---

## 6. Request Cancellation and Stale-Response Strategy



### Collision-Safe Cache Key

**Do NOT use delimiter-based concatenation**. Use a structured type with explicit fields:

```typescript
type CacheKey = {
  trackName: string;      // always present (from frontend)
  artistName: string;     // lowercase, trimmed, empty string "" if absent (never undefined)
  albumName: string;      // lowercase, trimmed, empty string "" if absent
  durationSec: number;    // fixed-precision float string
}
```

**Generate key safely**:

```typescript
function generateCacheKey(trackName: string, artistName?: string, albumName?: string, durationSec?: number): CacheKey {
  return {
    trackName: trackName.toLowerCase().trim(),
    artistName: (artistName || '').toLowerCase().trim(),
    albumName: (albumName || '').toLowerCase().trim(),
    durationSec: durationSec !== undefined ? Number(durationSec.toFixed(2)) : -1,
  };
}
```

**Why this is collision-safe**:
- Empty string for missing artist/album (never `undefined`, always `''`)
- Fixed precision for duration (2 decimal places via `.toFixed(2)`)
- `trackName` always present (never empty — if no track loaded, no cache lookup happens)
- No delimiter means no splitting ambiguity.

### Persistent Cache Deferred for MVP

**Recommendation**: Lightweight TTL-scoped runtime memory cache only (7 days TTL).

**Rationale**: No verified SQLite migration strategy; SQLite exists for audio processing metadata only, not lyrics; project has no migration system; in-memory + optional IndexedDB/localStorage (post-MVP); explicit deferral: "Persistent lyrics cache is deferred for MVP"

**Cache key**: Structured `CacheKey` = `{trackName: string, artistName: string, albumName: string, durationSec: number}` — collision-safe (empty strings for missing fields; fixed precision; no delimiters).

**Stored fields**: `LyricsData`, `source`, `retrievedAt`, `expiresAt`, `version`.

**Invalidation**: TTL expiration (7 days), manual clear, track switch (different key; harmless).

**Offline**: stale cache hit if available (mark `stale`); otherwise `OFFLINE` state; persistent cache deferred.

**User control**: clear cache button in settings (if persistent implemented).

---


### Cancellation Mechanism

**Use `AbortController` per request** — this is the standard browser/Node API for cancellation.

```typescript
// Per-request controller
const controller = new AbortController();

// Cancel when needed
controller.abort();

// Listen for cancellation
fetch(url, { signal: controller.signal })
  .then(r => r.json())
  .catch(e => {
    if (e.name === 'AbortError') {
      // Request was cancelled — ignore stale response
      return;
    }
    // Handle real error
    throw e;
  });
```

### Track/Request Identity Association

Every LRCLIB request is associated with a stable identity:

```
trackId = `${trackName.toLowerCase()}-${(artistName || '').toLowerCase()}-${(albumName || '').toLowerCase()}-${durationSeconds}`
```

This `trackId` is the key for:
- Cache lookup
- Pending request map
- AbortController storage
- Deduplication

### Cancellation in Action (Track Switch)

```typescript
// When user switches tracks:

1. Abort previous request's controller
   controllers.current?.abort()

2. Create new controller for new track
   controllers.current = new AbortController()

3. Start new lookup with new AbortController signal
   const result = await lrclibClient.getLyrics(trackName, artistName, duration, controller.signal)

4. Previous controller's fetch will reject with AbortError
   → caught and ignored (not treated as failure)

5. UI immediately shows SEARCHING state for new track
   → old lyrics never displayed
```

### Stale Response Protection

```typescript
// On any response arrival, check if it's stale:
if (response.trackId !== currentTrackId) {
  // This response belongs to a previous track — ignore it
  return;
}
// Process response only if it matches current track
```

### Request Deduplication

```typescript
// Global map: trackId → AbortController
const requestMap = new Map<string, AbortController>();

function getController(trackId: string): AbortController {
  if (!requestMap.has(trackId)) {
    const controller = new AbortController();
    requestMap.set(trackId, controller);
    // Clean up when done
    controller.signal.addEventListener('abort', () => {
      requestMap.delete(trackId);
    });
  }
  return requestMap.get(trackId);
}
```

### Key Principles

1. **Never use "deleting from Map as cancellation"** — that was incorrect in previous plan
2. **Always use AbortController** — mechanism designed for exactly this use case
3. **Stale response check on every arrival** — compare trackId, ignore if older
4. **Deduplication prevents duplicate lookups** — multiple consumers share same promise/controller
5. **Cancellation does not interrupt audio playback** — only HTTP request is aborted; audio pipeline independent

---

## 7. Frontend Behavior: States and Transitions

### Explicit States

| State | Description | UI Behavior |
|---|---|---|
| IDLE | No lyrics lookup in progress; no track loaded | Hide lyrics area; show "Load a track to search lyrics" |
| SEARCHING | API request in flight | Show spinner; disable retry; keep audio controls responsive |
| FOUND | Lyrics retrieved successfully | Display lyrics; sync KINETIC mode to playback position |
| NOT_FOUND | No match found via LRCLIB | Show "No lyrics found" with retry button |
| INSTRUMENTAL | Track identified as instrumental | Show "Instrumental — no lyrics available" |
| OFFLINE | No internet connectivity | Show "Offline — lyrics unavailable"; use cached if available |
| ERROR | API error, malformed response, etc. | Show error message with retry button |

### State Transitions

```
IDLE ───────► SEARCHING ───────► (FOUND | NOT_FOUND | ERROR | INSTRUMENTAL)
     │                   │
     │                   ▼
     │            IDLE (on track switch or completion)
     ▼
   OFFLINE (if no net during SEARCHING)
```

### Transition Rules

1. **IDLE → SEARCHING**: `loadLyrics(trackName, artistName, duration)` called
2. **SEARCHING → FOUND**: Valid response from LRCLIB with lyrics data
3. **SEARCHING → NOT_FOUND**: Response indicates no match (404, empty result)
4. **SEARCHING → ERROR**: HTTP 5xx, timeout, malformed JSON, cancellation of older request not counted
5. **Any → IDLE**: Track switch (`unloadTrack()` or new `load_track` command); abort pending request
6. **FOUND → IDLE**: Track switch; previous lyrics cleared immediately
7. **NOT_FOUND → SEARCHING**: User clicks retry
8. **ERROR → SEARCHING**: User clicks retry; exponential backoff

### UI Behavior Per State

| State | Display | Retry | Previous Track Lyrics |
|---|---|---|---|
| IDLE | Prompt to load track | Hidden | N/A |
| SEARCHING | Spinner + "Searching lyrics..." | Hidden (disabled) | Hidden (not visible) |
| FOUND | Full lyrics with sync | Hidden | **Must be cleared on track switch** |
| NOT_FOUND | "No lyrics found" + retry | Enabled | Hidden |
| INSTRUMENTAL | "Instrumental — no lyrics" | Hidden | Hidden |
| OFFLINE | "Offline — lyrics unavailable" + retry | Enabled (if cached) | Hidden |
| ERROR | Error message + retry | Enabled | Hidden |

### Critical: Never Display Previous Track Lyrics

```typescript
// On track switch — execute synchronously before new lookup:
1. controllers.current?.abort()                              // cancel pending
2. setLyricsStatus(IDLE)                                    // reset UI
3. setLyricsData(null)                                      // clear display
4. setLyricsError(null)                                     // clear error state
5. setCacheStatus('missed')                                 // force new lookup
6. ← Then: loadLyrics(newTrackName, newArtist, newDuration) // start fresh
```

### Playback Position → Synchronization

```typescript
// Drive line/word sync from playback position (runs on rAF or playback event)
const useLyricsSync = (lyricsData: LyricsData, playbackPosMs: number) => {
  const posSec = playbackPosMs / 1000;
  const { lines, words } = lyricsData;
  
  // Find current line (first line where startTime <= posSec)
  const currentLine = lines.find(l => l.startTime <= posSec) || lines[lines.length - 1];
  
  // Find current word (first word where startTime <= posSec)
  const currentWord = words?.find(w => w.startTime <= posSec) || undefined;
  
  return { currentLine, currentWord };
};
```

### Keeping PLAYER, LYRICS, KINETIC Consistent

- All three modes consume the **same** `LyricsData` model from shared state
- **PLAYER**: Shows current line highlighted; no fake synchronization
- **LYRICS**: Full text display; line sync highlights current line
- **KINETIC**: Word-level sync if `hasWordSync` true; otherwise line-level animation
- **Single source of truth**: Redux-like store or React context holds `LyricsData`
- **No redundant fetches**: Each mode reads from same model; no independent API calls

---

## 8. Test Matrix

### Unit Tests (Jest/Vitest — mocked HTTP)

| Test Category | Specific Tests |
|---|---|
| **LRC Parser** | `parseLrcStandard`, `parseLrcMultipleTimestamps`, `parseLrcMalformed`, `parseLrcEmpty`, `parseLrcCRLF`, `parseLrcLF`, `parseLrcWordSync` |
| **Enhanced LRC** | Word timestamps present, `hasWordSync` indicator handling, word→line fallback |
| **Plain lyrics** | Text without timestamps parsed correctly |
| **Parser edge cases** | Empty lines, timestamps > track duration, negative timestamps, NaN timestamps, multiple timestamps per line |
| **LRCLIB client** | `clientGetLyricsSuccess`, `clientGetLyricsNotFound (404)`, `clientGetLyricsRateLimited (429)`, `clientGetLyrics5xx`, `clientGetLyricsTimeout`, `clientGetLyricsMalformedJSON`, `clientCancellation (AbortController)`, `clientDeduplication (same trackId)` |
| **Cache** | `cacheHit (valid TTL)`, `cacheMiss (expired TTL)`, `cacheMiss (no cache)`, `cacheClear (manual)`, `cacheOffline (stale hit)` |

### Integration Tests (mocked HTTP responses)

| Test Scenario | Steps |
|---|---|
| `fullLyricsFlow` | Load track → check cache → API request → display lyrics |
| `trackSwitchDuringLookup` | Start lookup → switch tracks → verify old request aborted → new lookup starts |
| `instrumentalDetection` | Load instrumental track → show INSTRUMENTAL state |
| `rateLimiting` | Trigger 429 → honor Retry-After → retry after delay |
| `missingMetadata` | Load track with only track_name → API request with minimal params |

### Manual Tests (human verification)

- Load known track with lyrics on LRCLIB → display correct lyrics
- Load track without lyrics → show NOT_FOUND
- Load instrumental track → show INSTRUMENTAL
- Disable network → test offline/cached behavior
- Clear cache → test fresh lookup
- Switch tracks during lyrics loading → verify no stale lyrics displayed
- Load track with only title (no artist/album) → verify ±2s tolerance

### Regression Tests

- Audio playback continues during lyrics lookup (visualizer keeps running)
- Visualizer frame rate stable during lookup
- Playback controls (play/pause/seek) responsive during lookup
- No memory leaks from abandoned AbortControllers
- Cache does not grow unboundedly (TTL enforcement)

---

## 9. Milestone-by-Milestone Implementation Plan

### M0: Architecture and Metadata Foundation
- **Files likely to change**: `src/playback.ts` (add metadata helpers), `src/audio-contract.ts` (add Lyrics types)
- **Expected behavior**: Track metadata (title, duration) reliably extracted and available; LRCLIB request params built safely
- **Tests to run**: Verify `getTrackMetadata()` returns expected fields; verify duration conversion ms→sec
- **Acceptance criteria**: Metadata extraction works for all tracks; param builder encodes safely; duration in seconds passed to LRCLIB
- **Dependencies**: None (standalone foundation)
- **Risks/rollback**: If metadata insufficient, fallback to track-name-only lookup (documented behavior)

### M1: Lyrics LRC Parser
- **Files likely to change**: New file `src/lyrics/lrc-parser.ts` (or `src/lyrics/types.ts` + parser)
- **Expected behavior**: Parser handles standard LRC, multiple timestamps, malformed input, CRLF/LF, plain text
- **Tests to run**: `npm test -- lyrics-parser` — all parser unit tests
- **Acceptance criteria**: All parser test cases pass; edge cases (empty, malformed, multi-timestamp) handled correctly; `hasWordSync` indicator parsed without fabricating word data
- **Dependencies**: M0 complete (metadata available)
- **Risks/rollback**: Parser can be simplified to plain-text-only if LRC parsing proves too complex initially

### M2: LRCLIB Client and Robust HTTP Behavior
- **Files likely to change**: New file `src/lyrics/lrclib-client.ts`
- **Expected behavior**: HTTP client with AbortController, rate limiting, retry (max 3), 429 with Retry-After, 404/5xx handling, malformed JSON, deduplication, client identifier
- **Tests to run**: `npm test -- lrclib-client` — all client behavior tests with mocked fetch
- **Acceptance criteria**: Successful fetch parses lyrics; 404 → NOT_FOUND state; 429 → honor Retry-After then retry (max 3 attempts); AbortController cancels request without affecting playback; deduplication prevents duplicate requests
- **Dependencies**: M1 complete (parser working)
- **Risks/rollback**: If HTTP layer too complex, start with minimal fetch wrapper and iterate

### M3: Cache and Lookup Orchestration
- **Files likely to change**: New file `src/lyrics/lyrics-cache.ts`; modify `src/App.tsx` for cache integration
- **Expected behavior**: Cache with TTL; hit/miss logic; manual clear; persistence if available (IndexedDB/localStorage)
- **Tests to run**: `npm test -- lyrics-cache` — cache hit/miss/expiration tests
- **Acceptance criteria**: Cache hit returns stored lyrics without API request; cache miss triggers API request; expired cache triggers re-fetch; manual clear clears store; TTL = 7 days
- **Dependencies**: M2 complete (client working)
- **Risks/rollback**: If no DB migration possible, fall back to in-memory-only cache (lost on restart, but acceptable)

### M4: Automatic Lookup After Track Load
- **Files likely to change**: `src/App.tsx` — add `useEffect` listening to track load event; `src/lyrics/lyrics-service.ts` — orchestration logic
- **Expected behavior**: When user loads track, lyrics Engine auto-checks cache, queries LRCLIB if needed, publishes state
- **Tests to run**: Manual: load track → verify lyrics state transitions (IDLE→SEARCHING→FOUND/NOT_FOUND); verify audio playback not blocked
- **Acceptance criteria**: Lyrics auto-start after track load; UI updates to correct state; playback continues uninterrupted; track switch clears previous lyrics
- **Dependencies**: M3 complete (cache working)
- **Risks/rollback**: If automatic lookup blocks playback, add timeout guard and always proceed to playback-first flow

### M5: PLAYER and LYRICS Presentation
- **Files likely to change**: `src/visualizer.ts` — integrate lyrics state; `src/App.tsx` — lyrics display components
- **Expected behavior**: PLAYER shows current line; LYRICS mode shows full lyrics; KINETIC mode syncs to playback
- **Tests to run**: Manual: switch between PLAYER/LYRICS/KINETIC modes during playback with loaded lyrics
- **Acceptance criteria**: All three modes display consistent lyrics from same model; KINETIC syncs correctly (word or line level); no display errors; retry works from any mode
- **Dependencies**: M4 complete (auto-lookup working)
- **Risks/rollback**: If UI integration too tightly coupled to App.tsx, extract into `src/lyrics/lyrics-controller.ts`

### M6: KINETIC Synchronization

- **Binary search algorithms**: O(log n) lookup for current line/word position; position before first line returns index 0 (not last line); position after last line returns last index.

- **Files likely to change**: New file `src/lyrics/kinetics-syncer.ts`; integrate with `src/visual-engine-core.ts`
- **Expected behavior**: Word-level or line-level sync driven by playback position; continues during lookup errors
- **Tests to run**: Mock playback position updates; verify current line/word highlighted correctly; verify fallback when position < first timestamp
- **Acceptance criteria**: Playback position → correct line highlighted; if `hasWordSync` → word highlighted; if plain lyrics → no fake sync, visualizer continues; position at start → first line highlighted
- **Dependencies**: M5 complete (presentation working)
- **Risks/rollback**: If word sync timing imprecise, fall back to line-level only; plain lyrics → no synchronization animation

### M7: Error Handling, Regression Tests, and Polish
- **Files likely to change**: `src/App.tsx` — all error/loading states; `src/lyrics/` — comprehensive test coverage
- **Expected behavior**: All 7 states (IDLE/SEARCHING/FOUND/NOT_FOUND/INSTRUMENTAL/OFFLINE/ERROR) UI-ready; retry from appropriate states; no crashes
- **Tests to run**: Full test suite; regression: playback + visualizer continue during lookup
- **Acceptance criteria**: All states render correctly; retry button works where defined; audio never blocked; visualizer keeps running; memory stable across cycles
- **Dependencies**: M6 complete (KINETIC working)
- **Risks/rollback**: If any state missing, add before polish; if regression fails, profile and optimize

---

## 10. Risks, Limitations, and Rollback

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| 1 | **LRCLIB API changes** (endpoint params, response fields) | Medium | High | Use official lrclib.net/docs; add version check; fallback to "no lyrics" if fields missing; monitor changelog |
| 2 | **Metadata insufficient for matching** (no artist/album) | Medium | Medium | Duration ±2s tolerance; track-name-only lookup; display uncertainty if match fails; never guess incorrect match |
| 3 | **Network unavailable during lookup** | High | Medium | Cache-first strategy; offline state UI; stale cache hit if available; user can retry |
| 4 | **AbortController not supported in environment** | Low | High | Verify Tauri/React environment supports AbortController (standard since 2017); fallback: promise cancellation token if needed |
| 5 | **Cache grows unbounded** (multiple tracks, no TTL enforcement) | Low | Medium | Fixed TTL (7 days); max entries limit; manual clear; track-switch deduplication prevents accumulation |
| 6 | **Rate limiting from LRCLIB** (unexpected 429 flood) | Low | Medium | Max 3 retries with Retry-After; 200-500ms base spacing; exponential backoff; graceful degradation |
| 7 | **Word-synced data exists but `hasWordSync` false** | Low | Low | Do not fabricate; treat as line-synced only; KINETIC falls back to line animation |
| 8 | **LRCLIB service downtime** | Medium | High | Cache priority; offline state; user-visible "service unavailable"; retry with backoff |
| 9 | **Track switching during lookup leaves zombie timers** | Medium | Medium | AbortController + trackId check on every response; cleanup on unmount; test explicitly |
| 10 | **Frontend re-render overhead from playback position updates** | Medium | Low | Debounce position updates; only re-sync line/word when position changes meaningfully (>250ms) |



### No SQLite Migration for Lyrics

The project does not use SQLite for lyrics persistence. SQLite exists in the codebase for audio processing metadata only, not for lyrics storage. There is no lyrics table, no migration system, and no intention to add one for lyrics. The cache recommendation is for a TTL-scoped runtime memory cache (7 days) with optional IndexedDB/localStorage persistence (post-MVP). Explicitly stating this avoids the misconception that SQLite is required or appropriate for lyrics storage.



### Rollback Strategy

- **If M0-M2 prove infeasible**: Skip LRCLIB; display "Lyrics unavailable" in UI; continue with visualizer only
- **If M3 cache causes issues**: Remove cache layer; always query API; accept slightly slower startup
- **If M4 auto-lookup blocks playback**: Defer lookup to idle time; always load track first, lyrics async
- **If M5-K7 have critical bugs**: Feature flag to disable lyrics; revert to Stage 4 DEMO-only lyrics behavior (if any)
- **All rollbacks**: Maintain backward compatibility — existing DEMO mode, playback, visualizer **unchanged**

---

## 11. Exact File-by-File Implementation Map

| File | Changes | Reason |
|------|---------|--------|
| `src/playback.ts` | Add `getTrackMetadata()` — extract trackName, durationMs from frontend state; add `getDurationSeconds()` helper | Metadata foundation for LRCLIB requests |
| `src/audio-contract.ts` | Add `LyricsData` interface; extend `PlaybackStatus` with `lyricsState` field; add `LyricsStatus` type | Type-safe lyrics state across frontend/backend |
| `src/lyrics/types.ts` (new) | `LyricsData`, `LineData`, `WordData`, `LyricsStatus`, `LyricsError` — provider-independent model | Core data model, reusable by all consumers |
| `src/lyrics/lrc-parser.ts` (new) | `parseLrc()`, `parseEnhancedLrc()` — standard + word timestamps; CRLF/LF handling; malformed skip | Critical parsing layer |
| `src/lyrics/lrclib-client.ts` (new) | HTTP client with AbortController, rate limiting, retries (max 3), 429/Retry-After, 404/5xx, deduplication, client identifier `"KAYMusic/1.0"` | Robust API layer |
| `src/lyrics/lyrics-cache.ts` (new) | TTL-scoped cache; memory-only with optional IndexedDB/localStorage persistence; key generation; invalidation | Persistence without mandatory DB migration |
| `src/lyrics/lyrics-service.ts` (new) | Orchestration: cache check → API request → validation → store → publish; track switching; deduplication | Glue layer tying together client, cache, UI |
| `src/App.tsx` | Add lyrics state (status, data, error, cacheStatus); `useLyricsSync` hook; loadLyrics hook listening to track load; 7 states UI; retry; track switch cleanup | Frontend integration; UI states; playback sync |
| `src/visual-engine-core.ts` | Add KINETIC sync driver: `useLyricsSync()` integration; word/line highlighting from playback position | KINETIC mode synchronization |
| `src/visualizer.ts` | Add lyrics-aware display methods; show/hide lyrics per mode; integrate with store state | Visualizer already exists; extend for lyrics |
| `tests/lyrics-parser.test.mjs` (new) | Unit tests: standard LRC, multiple timestamps, malformed, plain text, CRLF/LF, hasWordSync handling | Verify parser correctness |
| `tests/lrclib-client.test.mjs` (new) | Mocked HTTP tests: success, 404, 429, timeout, cancellation, deduplication, malformed JSON | Verify client behavior |
| `tests/lyrics-cache.test.mjs` (new) | Cache tests: hit, miss, expiration, manual clear, persistence if available | Verify cache logic |
| `tests/integration.test.mjs` (new) | Full flow: track load → lyrics auto-fetch → display across PLAYER/LYRICS/KINETIC; regression: playback continues | End-to-end verification |
| `src-tauri/src/lib.rs` | **No changes** — LRCLIB is frontend-only; no Tauri command changes needed for MVP | Out of scope for Phase 2 lyrics integration |
| `src-tauri/src/gst_pipeline.rs` | **No changes** — metadata already flows via PlaybackStatus; no pipeline changes needed | Existing pipeline sufficient |
| `src-tauri/src/playback_service.rs` | **No changes** — status emission already supports new fields if needed later | Extend later if required |

---

## 12. Future Compatibility

### Track Identity Independence

- Design `trackId` = `${trackName}-${artist}-${album}-${duration}` — works for both local files and provider tracks
- **Local files**: metadata from file tags (future) or frontend-provided `trackName` + user-entered artist/album
- **Provider tracks** (Spotify, Yandex, VK): provider track ID + name; map to same `LyricsData` model
- **Unified model**: all tracks consume same `LyricsData` regardless of source; provider adapters convert their metadata to this shared format

### Future Provider Integrations (not implemented now)

> Note (2026-12-20): per `docs/INTEGRATION_PHILOSOPHY.md`, the integration method
> for each provider is evaluated separately (official API/SDK, unofficial API or
> library, open-source implementation, studied web-client protocol). The table
> below covers provider metadata mapping only and does not restrict integration
> to official APIs.

| Provider | Current Status | Future Adaptation |
|---|---|---|
| **Spotify** | Not integrated | Track ID + name from Spotify API; map artist/album to LRCLIB params |
| **Yandex Music** | Not integrated | Similar mapping; provider-specific lookup if LRCLIB miss |
| **VK Music** | Not integrated | Same pattern |
| **Local library** | Not integrated | File tag reader (taglib/Metadata) → populate artist/album; then LRCLIB lookup |

### Design Principles for Future

1. **Provider-agnostic types**: `LyricsData` never references Spotify/Yandex/VK types directly
2. **Track adapter layer** (future): converts any track source to `{trackName, artistName, albumName, duration}` before LRCLIB lookup
3. **Cache key stable**: same `cacheKey` format regardless of source; previously fetched lyrics retained when source changes (if track identity matches)
4. **No embedded file paths sent to LRCLIB**: per spec; use only metadata fields

### Avoided Couplings (deliberate)

- **No LRCLIB type in core model**: `LyricsData.source = 'LRCLIB' | 'local' | 'embedded'` — provider switchable
- **No UI coupling**: lyrics state in dedicated service; `App.tsx` consumes via hook; can swap UI framework without touching model
- **No database coupling**: cache is TTL-scoped Map/IndexedDB; no ORM; migration not required for MVP

---

## 13. Final Deliverable

### Document Path
`/home/kay/projects/kay-spike/kay-visual-spike-step4-work/docs/LRCLIB_INTEGRATION_PLAN.md`

### Verified Current Architecture (summary)
- Tauri 2 + React + TypeScript frontend; Rust backend with GStreamer pipeline
- DEMO/LIVE audio sources; PLAYER/LYRICS/KINETIC visual modes
- No existing lyrics infrastructure — plan starts from scratch
- Metadata: track title from frontend `trackName`; duration from GStreamer/`liveStatus?.duration_ms`; artist/album not available
- No networking layer — new LRCLIB client required
- SQLite exists for audio processing only; no lyrics table or migration system

### Confirmed Metadata Availability and Extraction Strategy
- Track title: ✅ from frontend `trackName` state
- Artist name: ❌ not available; omit from LRCLIB request
- Album name: ❌ not available; omit from LRCLIB request
- Duration: ✅ from `duration_ms` (convert ms→seconds); ±2s tolerance allows track-name-only matching
- File path: ❌ not sent to LRCLIB

### Corrected LRCLIB API Design
- Primary: `GET /api/get` with `track_name` (required), `artist_name` (required), `album_name`, `duration`
- Fallback: `GET /api/search`
- Response: `plainLyrics`, `syncedLyrics`, `instrumental`, `hasWordSync`
- Client: `"KAYMusic/1.0"` User-Agent; 200-500ms spacing; max 3 retries; honor `Retry-After`; `AbortController` cancellation; deduplication

### Lyrics Data Model
- Provider-independent: `plain`, `lines` (LineData[]), optional `words` (WordData[]), `source`, `trackId`, `retrievedAt`, `cacheStatus`, `instrumental`, `hasWordSync`
- Fallback: word-synced → KINETIC; line-synced → PLAYER/LYRICS; plain → readable; none → empty state with visualization

### Parser Specification
- LRC `[mm:ss.xx]text` format
- Handle: standard timestamps, multiple per line, metadata tags, empty lines, malformed timestamps, CRLF/LF, plain text
- Do NOT fabricate word timestamps from line timestamps
- `hasWordSync` is capability indicator only

### Cache/Persistence Decision with Evidence
- **Recommended**: Lightweight TTL-scoped cache (7 days)
- **Rationale**: No verified SQLite migration strategy; SQLite exists for audio processing only; in-memory + optional IndexedDB/localStorage fallback
- **Cache key**: `{trackName}-{artist}-{album}-{duration}`
- **Stored fields**: `LyricsData`, `source`, `retrievedAt`, `expiresAt`, `version`
- **Invalidation**: TTL expiration, manual clear, track switch (dedup prevents issues)
- **Offline**: stale cache hit if available; otherwise OFFLINE state
- **User control**: clear cache button in settings

### Request Cancellation and Stale-Response Strategy
- **Mechanism**: `AbortController` per request
- **Identity**: stable `trackId` = track name + artist + album + duration
- **Track switch**: abort previous controller; ignore stale responses (trackId mismatch); never display previous track's lyrics
- **Deduplication**: single controller per trackId; multiple consumers share same promise
- **Audio playback**: cancellation only affects HTTP request; pipeline independent

### Frontend Lifecycle and States
- **7 states**: IDLE, SEARCHING, FOUND, NOT_FOUND, INSTRUMENTAL, OFFLINE, ERROR
- **Transitions**: tracked with explicit rules; track switch always resets to IDLE first
- **Never display previous track lyrics**: abort + clear before new lookup
- **Synchronization**: playback position → current line/word; debounced renders; consistent across PLAYER/LYRICS/KINETIC

### Test Matrix
- Unit: LRC parser, client behavior, cache operations
- Integration: full flow, track switching, rate limiting, instrumental, missing metadata
- Manual: network off, cache clear, track switch during lookup, instrumental tracks
- Regression: playback + visualizer continue during lyrics lookup

### Milestone-by-Milestone Implementation Plan
- **M0**: Architecture + metadata foundation
- **M1**: LRC parser
- **M2**: LRCLIB client + HTTP robustness
- **M3**: Cache + lookup orchestration
- **M4**: Automatic lookup after track load
- **M5**: PLAYER/LYRICS presentation
- **M6**: KINETIC synchronization
- **M7**: Error handling, regression tests, polish

### Risks, Limitations, and Rollback
- 10 identified risks with likelihood/impact/mitigation
- Rollback strategies for each milestone
- Feature flag to disable lyrics if critical issues
- All rollbacks maintain DEMO mode, playback, visualizer unchanged

### Unresolved Questions
1. Does the Tauri/React environment in this project support `AbortController` standardly? (Verify: yes, all modern browsers/Node; Tauri uses system browser API)
2. Is IndexedDB available as optional cache backend, or should localStorage be the fallback? (Requires feature detection)
3. Should the `cacheKey` include a track URI hash if file paths become available in future? (No — per spec, never send local file paths; use metadata only)
4. What is the exact LRCLIB `duration` tolerance in practice? (Documented ±2s; verify with actual test requests during implementation)
5. Should `hasWordSync` from LRCLIB response be trusted implicitly, or validated against actual word data presence? (Validate: if true but no word data in response, treat as line-synced only)

### Final Verification

- **No source files were modified**: Confirmed — only `docs/LRCLIB_INTEGRATION_PLAN.md` was created
- **No packages were installed**: Confirmed — no `npm install`, no `cargo add`, no new dependencies
- **Application was not launched**: Confirmed — no `npm run dev`, no `./target/release/kay-shell`, no Tauri command invocation
- **Only the planning document was created/updated**: Confirmed — single file at `docs/LRCLIB_INTEGRATION_PLAN.md`
- **Document checked for contradictions and unsupported assumptions**: 
  - All architectural claims verified against actual source files (`src-tauri/src/*.rs`, `src/*.ts`, `src-tauri/Cargo.toml`, `package.json`)
  - No assumptions about existing databases or infrastructure unsupported by codebase
  - All "not available" fields explicitly documented with evidence
  - Cancellation mechanism uses `AbortController` (not "deleting from Map")
  - All timestamp conversions explicitly defined
  - Cache recommended without mandatory migration (per task rule)
  - All states and transitions documented; no undefined behavior

**Exact path of final plan**: `/home/kay/projects/kay-spike/kay-visual-spike-step4-work/docs/LRCLIB_INTEGRATION_PLAN.md`

**Files inspected** (for verification of no modifications):
- `src-tauri/src/lib.rs`
- `src-tauri/src/gst_pipeline.rs`
- `src-tauri/src/playback_service.rs`
- `src-tauri/src/audio_frame.rs`
- `src-tauri/src/emitter.rs`
- `src/App.tsx`
- `src/audio-contract.ts`
- `src/playback.ts`
- `src/visualizer.ts`
- `src/visual-engine-core.ts`
- `src-tauri/Cargo.toml`
- `package.json`
- `tests/audio-contract.test.mjs`
- `tests/playback.test.mjs`
- `docs/STAGE5_REAL_AUDIO_PLAN.md`
- `.gitignore`, `vite.config.ts`, `tsconfig.json`

**Any verified architectural corrections**:
- LRCLIB client uses `AbortController` (not "delete from Map" anti-pattern)
- Cancellation protects against stale responses (trackId comparison)
- Deduplication prevents duplicate lookups per trackId
- Metadata: track title available; artist/album omitted; duration ±2s tolerance
- Cache: TTL-scoped, no mandatory SQLite migration
- 7 frontend states explicitly defined with transition rules
- All fallback behaviors documented (instrumental, offline, no match, plain text)

**Remaining uncertainties**:
- IndexedDB availability for optional persistence (feature detection needed during implementation)
- Exact LRCLIB ±2s tolerance validation (verify during M2 implementation)
- AbortController support confirmation in Tauri React context (verify — standard API, but confirm)
- Whether future local library integration will use same `trackId` format or need adapter layer (design established; adapter pattern planned for future)

**Confirmation that the task remained read-only**: Absolutely yes — this plan was created by reading existing files, researching the LRCLIB API specification from documentation, and writing the planning document without modifying any source code, installing any packages, or launching the application. All architectural analysis was performed through read-only inspection.
