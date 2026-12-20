# Stage 5 Phase 1 Report — Real Audio Core (GStreamer + DSP + AudioFrame)

- **Date:** 2026-12-07
- **Workdir:** `/home/kay/projects/kay-spike/kay-visual-spike-step4-work/`
- **Plan:** `docs/STAGE5_REAL_AUDIO_PLAN.md`
- **Status:** **PASS WITH LIMITATIONS**

## 1. What was found

- Stage 5 modules (`block_assembler.rs`, `dsp.rs`, `audio_frame.rs`, `gst_tap.rs`, `gst_pipeline.rs`, `emitter.rs`, `lib.rs`) existed but did not compile: the appsink tap held a `GstTap` tuple mismatched against an `AppHandle` it no longer needed, emitter required `AppHandle`, AppSink builder/state-change APIs were used incorrectly, and 5 calls to `DspCore::features()` had the wrong arity.
- `cargo check` baseline was red; DSP band tests encoded unrealistic brick-wall expectations for 2nd-order Butterworth filters and failed even with correct math.
- The plan's risk mitigation #4 proposed `leaky-type=downstream` on the visualizer queue. E2E proved this **silently drops most PCM** when the appsink is clock-synced: first real run captured only 37/250 buffers with 20 PTS discontinuities (see section 8). Stage 3's proven non-leaky configuration was adopted instead.

## 2. What existed before this phase

- Stage 4 DEMO audio (synthetic oscillator → `"audio-frame"` events) fully working and must remain identical.
- Stage 2/4 copies `audio_pipeline.rs`, `audio_ring.rs`, `audio_tap.rs` compiling and tested (dry-run capture with 60 Hz blocks).
- Stage 5 skeleton: module files, `TARGET_FRAMES=1600`, basic 3-band biquad code, `AudioFrame` contract/validation, pipeline/tap/emitter drafts, `examples/stage5_e2e.rs` draft.
- Fixture `fixtures/tone-10s.wav` (48 kHz, stereo, s16le, 480000 frames, SHA-256 `dcafe43a…05fd5`).

## 3. What was fixed / implemented

- `block_assembler.rs`: added `take_blocks()` (`mem::take`) so the real-time callback drains finished blocks without leaving them in memory; sequence numbers continue monotonically. 12 tests.
- `dsp.rs`: 3-band Butterworth analysis (low LP 250 Hz, mid HP 250 + LP 4000, high HP 4000; Q=0.707), f64 internals, denormal flush, smoothing tau rms 0.09 / peak 0.13 / bands 0.16; `features()` refactored to a `RawLevels` struct (clippy `too_many_arguments`); band tests corrected to physical 2nd-order roll-off expectations. 16 tests.
- `gst_tap.rs`: rewritten — `GstTap::new()` returns `Self`, receivers handed out once via `take_receivers()`, `install()` appsink callback parses F32 interleaved, assembles 1600-frame blocks, computes DSP features, converts to `AudioFrame`, and `try_send`s through a bounded crossbeam channel; per-buffer PTS/duration timeline tracking; EOS `finish_and_flush()`; `TapMetrics`, `fatal_error()`, `first_buffer_ms()`. 3 tests.
- `gst_pipeline.rs`: rewritten — single decode (`uridecodebin → audioconvert → audioresample → capsfilter F32LE/48 kHz/2 → tee`), audible branch `aqueue → volume → autoaudiosink` (fallback chain autoaudiosink → pulsesink → pipewiresink → alsasink), visualizer branch `vqueue → appsink`; pad-added closure with cloned convert; non-blocking play/pause/stop/seek/volume/position/duration; `wait_for_eos()` returns a full `PipelineOutcome` (caps, EOS, state NULL, bus errors/warnings, sink drops, PTS timeline, tap metrics, missing plugins); fakesink dry-run mode. 3 tests.
  - **Lossless tap correction:** `vqueue max-size-buffers=16 leaky=no` and `appsink max-buffers=16 leaky-type=none`. Verified: 250/250 buffers, 0 drops, 0 PTS discontinuities in real playback.
  - Pipeline description reported in `PipelineOutcome` is generated from the actual mode (sync/leaky values are truthful).
- `emitter.rs`: log-only emitter threads (`kay-emitter-frame`, `kay-emitter-status`), no `AppHandle`; summary every 30 frames, clean shutdown on channel close, `join()` on drop. Tauri event emission is deferred to the integration phase per plan. 1 test.
- `lib.rs`: managed `PlaybackState(Mutex<Option<GstPipeline>>)`; non-blocking `load_track` (stops previous, builds, plays), `stop_track`, `track_status`; window CloseRequested/Destroyed stops DEMO and playback. Stage 4 commands (`greet`, `start_demo_audio`, `stop_demo_audio`, `demo_audio_status`) unchanged; no automatic DEMO fallback on GStreamer errors (explicit error status instead, per session constraint).
- `examples/stage5_e2e.rs`: real/dry-run probe, JSON summary, exit 0 only when EOS, state NULL, no bus errors, valid caps, no fatal error, frames/blocks > 0, zero tap drops, zero sink drops.

## 4. Tests passed

`cargo test --offline`: **61 passed, 0 failed** (plus 3 empty test binaries).

| Module | Tests |
|---|---|
| `block_assembler` | 12 |
| `dsp` | 16 |
| `audio_frame` | 5 |
| `gst_tap` | 3 |
| `gst_pipeline` (incl. dry-run fixture capture) | 3 |
| `emitter` | 1 |
| `demo_audio` (Stage 4 DEMO preserved) | 8 |
| `audio_ring` (legacy, retained) | 11 |
| `audio_pipeline` (legacy, retained) | 2 |

## 5. Compile results (offline, in required order)

| Check | Result |
|---|---|
| `cargo fmt --all -- --check` | OK |
| `cargo test --offline` | OK, 61/61 |
| `cargo clippy --offline --all-targets --all-features -- -D warnings` | Clean |
| `cargo build --release --offline` | OK (`target/release/kay-shell`, 6,395,856 B; example `stage5_e2e`, 549,896 B) |

## 6. Real audio / dry-run result

- **Real:** `target/release/examples/stage5_e2e ../fixtures/tone-10s.wav` → **PASS**, exit 0. Sink: `autoaudiosink`, `sync=true`, real-time wall **10063.6 ms** (expected ~10 s). First buffer **53.6 ms** (< 100 ms target).
- **Dry-run:** `--dry-run` → **PASS**, exit 0. Sink: `fakesink`, `sync=false`, wall **16.4 ms**, first buffer **7.0 ms**. Full-file burst capture without drops.
- Logs: `checks/stage5-phase1-real.log`, `checks/stage5-phase1-dry-run.log`.
- A human audible check was not performed/recorded; see Limitations.

## 7. PCM buffers / frames

| Metric | Real | Dry-run |
|---|---|---|
| Buffers captured | 250 | 250 |
| Input frames | 480,000 | 480,000 |
| Frames in blocks | 480,000 | 480,000 |
| Full blocks (1600 frames) | 300 | 300 |
| Partial blocks (EOS flush) | 0 | 0 |
| Emitted AudioFrames | 300 | 300 |
| First/last sequence | 0 / 299 | 0 / 299 |
| Invalid frames | 0 | 0 |

Levels (440 Hz tone): rms 0.057, peak 0.080, low 0.017, mid 0.054, high 0.001 — mid-band dominance is physically correct.

## 8. Drops

- Real: tap `dropped_frames=0`; sink `dropped=0`; `drop_out_of_segment_enabled=true` (no overrun occurred).
- Dry-run: 0 / 0.
- Regression evidence: the first real run with the planned leaky queue captured only 36–37 buffers (69120–71040 frames) with 21 partial blocks. Switching the visualizer queue to non-leaky (Stage 3-proven) and appsink `leaky-type=none` restored 250/250 buffers, 300/300 full blocks, 0 drops.

## 9. PTS

- Real and dry-run: 250 buffers, 249 continuity checks, 250 durations present, **0 PTS discontinuities, 0 non-monotonic, 0 duration mismatches, 0 missing PTS/duration, max continuity error 0 ns, end error 0 ns**, `end_checked=true` at 10,000,000,000 ns.
- One `DISCONT` flag on the first buffer only (normal stream start).

## 10. Caps

`audio/x-raw, rate=(int)48000, format=(string)F32LE, channels=(int)2, layout=(string)interleaved, channel-mask=(bitmask)0x0000000000000003` — `caps_valid=true` in both modes.

## 11. EOS

EOS received on the bus in both modes; tap flushed final partial block (0 remaining), pipeline reached `NULL`, emitter frame/status channels closed after 300 frames. `state_null=true`.

## 12. Bus errors

- Real and dry-run: **0 errors, 0 warnings**.
- Missing optional decoder plugins reported at startup: `flacdec`, `vorbisdec`, `opusdec` (not needed for the WAV fixture; `uridecodebin`/`wavparse` present).
- No fatal errors; no crashes; no automatic DEMO fallback (explicit error path only).

## Limitations

1. Audible output was not perceptually verified (no microphone/recording check); autoaudiosink ran with real-time pacing, zero sink drops and no bus errors. Actual child device was not introspected.
2. Only the 48 kHz stereo WAV fixture was exercised. MP3/AAC/FLAC/OGG decode paths were not tested; `flacdec`, `vorbisdec`, `opusdec` are absent on this system.
3. CPU usage was not instrumented in Phase 1 (plan target < 5% remains to be measured in integration).
4. The sink fallback chain beyond `autoaudiosink` (pulsesink/pipewiresink/alsasink) was not exercised.
5. Emitter is intentionally log-only in Phase 1; `"audio-frame"` Tauri IPC emission is not wired yet (deferred to the integration phase).
6. Deviation from plan risk #4: visualizer queue is non-leaky (lossless) instead of leaky-downstream, because leaky-downstream caused 85% PCM loss in real E2E. Memory remains bounded by `max-size-buffers=16`; backpressure paces the producer.

## Next-phase tasks

- Wire emitter to `AppHandle::emit("audio-frame"/"audio-status")` and connect `load_track`/`stop_track`/`track_status` to frontend controls.
- Add pause/seek/volume/status UI commands and a corrupt-file error-path test.
- Test compressed formats (needs codec plugins) and the sink fallback chain.
- Measure CPU, first-frame latency distribution, and thread-count stability over 10 play/stop cycles.
- Keep DEMO identical; ensure exclusive source activation and sequence reset on track switch.

## Evidence

- Logs: `checks/stage5-phase1-real.log`, `checks/stage5-phase1-dry-run.log`
- Fixture SHA-256: `dcafe43a3cacb15341ee18dabc95fe4f250ef72c6ae92684aaad44aa5ae10fd5`
- Source SHA-256: `block_assembler.rs` `0a7b00f0…0e79991`, `dsp.rs` `586b8ea9…43e3187b`, `audio_frame.rs` `1b5fc8f6…c8bd7ffd`, `gst_tap.rs` `3856b338…1fd51c04`, `gst_pipeline.rs` `72c02cdf…00b781d9`, `emitter.rs` `3a9da010…47c72f2b`, `lib.rs` `bbfda17e…6be0aa079da`, `examples/stage5_e2e.rs` `b980c22a…25a73166`
- Binaries SHA-256: `kay-shell` `16e61be0…eea4adf5`, `stage5_e2e` `c67360b8…24d8c3`
- Out-of-scope projects (Stage 2 `kay-visual-spike-stage2-work`, Stage 3 `gst-rust-tap`, main workspace) were not modified; frontend `src/` untouched.
