# Composition brief: Gjallarhorn video

## Output
- Composition: `brag-output/composition/` (written by `brag-output/build.mjs`)
- Video: `brag-output/gjallarhorn-demo.mp4`, 1920×1080, 30 fps, about 4:50

## Look
- **Colours:** the console's light theme.
  - Ground `#f5f7fa`, cards `#ffffff`, lines `#e2e7ee` and `#cdd5e0`.
  - Ink `#0f172a`, muted text `#5b6b80`.
  - Accent teal `#0e7490`. Red `#dc2626` for blocked and harm, green `#059669` for allowed and
    proven, amber `#d97706` for questions and "why".
- **Type:** Geist and Geist Mono, the landing page's fonts. No text smaller than 28 px.
- **Scene edges:** dip to the ground colour.
- **Chapter tags:** a white pill at the top centre with a teal number, for the first 3.6 s of
  each chapter.
- **Captions:** a dark pill at the bottom centre, 36 px, one line, at most about 44 characters.

## Labels on footage
A label is a coloured box around a part of the screen, plus a white tag beside it: a numbered
badge, a title, and one line of explanation.
- **Placement:** from the rects the recorder marks, so it always sits on the real element. It
  lives inside the camera layer, so it follows punch-ins.
- **Timing:** it appears when the narration names that part and holds long enough to read.
- **Captions:** tags near the bottom go above their element, so captions stay clear.
- **Colours:** red for attacks, harm and locks; green for proven and stopped; amber for an edited
  rule; teal for everything else.

## Must be accurate
- Results:
  - 12 of 31 attacks harmful without Gjallarhorn, 0 with it;
  - 11/11 normal work, 0 false blocks;
  - a median of 1.8 ms from lock to refusal;
  - about 50 µs per decision;
  - 95.3% engine coverage.
- Co-pilot: 9 suggestions, 3 proven, 6 rejected (5 would block normal work, 1 malformed). The
  build checks the take against these numbers.
- Bifrost is not forked. Gjallarhorn is a plugin on its official hooks.
