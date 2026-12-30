# KINETIC V2.0 — reference engine notice

KINETIC V2.0 in KAY is an adaptation of the "kin lir" reference visual engine.

- Author: **Il-Kikkinu**
- Source: Wallpaper Engine Workshop item **3837239839**
- Local reference used: `checks/_kin_lir_reference/3837239839/`
- Original archive: `kin lir.zip`
- Archive contents used for study: `index.html`, `project.json`, `preview.gif`

## What is reused

`src/kinetic-v2/reference-engine.html` is the reference HTML/CSS/JS engine with
the original compositions, transitions, camera modes, kinetic typography, light
behaviour and visual timing retained. The KAY host bridge at the end of that file
is an adaptation added for KAY integration.

The reference engine is used under the name of its original author. KAY does not
claim authorship of the reference visual system.

## Licence status

The supplied archive contains no licence file. No licence is asserted or
invented here. Copyright and all other rights in the reference engine remain
with the original author. A licence should be confirmed with the author before
redistributing KAY or this engine outside the author's terms.

## KAY adaptation

KAY provides playback, lyrics, timing, audio frames, pause/resume, seeking, the
queue and Now Playing. The reference engine receives those values through
`window.KAY_KINETIC_V2`. It does not fetch lyrics and does not own a second
playback clock. KAY's V1 visualizer is not modified by this integration.

Wallpaper Engine registration and audio hooks remain in the reference code only
as inactive paths; KAY enters its own host mode and does not depend on the
Wallpaper Engine runtime.
