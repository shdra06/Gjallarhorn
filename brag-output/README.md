# The Gjallarhorn video

One video, about 4 minutes 50 seconds, in the console's light theme. It tells the story of one
attack first, then shows the real product doing something about it:
- every part of the screen gets a numbered label as it's explained;
- the architecture section explains how Gjallarhorn is built and why it was built that way.

Every shot of the product is a recording of the running demo, and every number on screen comes
from the README's results table.

| Time | Chapter | What it shows |
|---|---|---|
| 0:00 | The story | The landing page's "One attack, step by step": a hidden line in a chat message, passed from support to billing |
| 0:28 | Title | The chain types in, the refund is stopped, and the name lands |
| 0:36 | 01 · Why the attack works | Each call is judged on its own; three questions nobody can answer; OWASP ASI03; the Heimdall myth |
| 1:06 | 02 · Meet the console | "Start the demo", then seven labels: airspace, legend, last minute, interceptions, demo traffic, mode switch, replay timeline |
| 1:44 | 03 · The attack, live | The refund stopped mid-air; the incident labelled part by part (chain, decisions, rule, co-pilot, lock); a lockdown, and 1.8 ms |
| 2:26 | 04 · The co-pilot closes a gap | A rule removed, harm done, a fix suggested: 3 proven, 6 rejected; the attack blocked again |
| 3:18 | 05 · How it's built, and why | The architecture drawn line by line, Bifrost's own Plugins page, and a "why this way" column of seven design decisions |
| 4:20 | 06 · Proof | 31 attacks: 12 harmful without Gjallarhorn, 0 with it; 11/11 normal work |
| 4:38 | Close | Clone, `./demo.sh`, Start the demo |

| File | What it is |
|---|---|
| `gjallarhorn-demo.mp4` | The rendered video (not in git; rebuild it as below) |
| `brag.jpg` | The poster frame, also baked in as the video's first frame |
| `share-copy.txt` | A one-paragraph caption for posting |
| `brag-plan.md`, `composition-brief.md` | The storyboard and the look |
| `voice/lines.json` | Every narrated line. `say` is a phonetic spelling for the voice; captions use `text` |
| `build.mjs` | Writes the whole edit from the narration's lengths and the footage's marks |
| `composition/` | The HyperFrames project the build writes |

## Rebuild it

You need Node 22+, ffmpeg, a running demo and Chrome or Edge.

```bash
# 0. A fresh demo, so the interceptions list starts empty
./demo.sh stop && ./demo.sh

# 1. The narration (Kokoro, local): one file per line, plus their lengths
node brag-output/voice/tts.mjs

# 2. The console footage in the light theme, acted in time with the narration
node console/scripts/record.mjs --out brag-output/composition/assets/footage --voice brag-output/voice --warm 60

# 3. The edit, the checks and the render
node brag-output/build.mjs
cd brag-output/composition
npx hyperframes check
npx hyperframes render --quality delivery --output ../gjallarhorn-demo.mp4
```

Notes:
- **The recorder** records four shots: `story`, `start`, `attack` and `copilot`. Each comes with
  a `.marks.json` that says when each line starts and where each labelled part of the screen
  was, so the labels always sit on the right element. It puts the policy back the way it found
  it.
- **The co-pilot's numbers:** the build stops if a take shows a different number of proven or
  rejected rules than the narration says (3 and 6).
- **The Bifrost still** (`composition/assets/footage/bifrost-plugins.png`) is a screenshot of
  Bifrost's own dashboard, on its Plugins page with Gjallarhorn selected, in its light theme,
  at 1920×1080.

## Credits

- Music: "Happy Beats / Business Moves Vol. 12" by Sascha Ende (ende.app), CC BY 4.0
- Sound effects: Kenney.nl and unicae_games (OpenGameArt), CC0
- Voice: Kokoro-82M (`af_heart`), generated locally
- Font: Geist and Geist Mono by Vercel, SIL Open Font License
- Icons: Simple Icons (CC0). Bifrost logo from the Bifrost repository (Apache 2.0)
- Built with HyperFrames
