# Video plan: Gjallarhorn

## The idea

Tell one attack as a story first, then show the real product stopping it. Explain each part of
the screen as it's used, with a numbered label on it, and say why things were built the way they
were. Light theme throughout, to match the console and the landing page.

**Audience:** hackathon judges and engineers who run AI agents. They should come away knowing:
- what goes wrong (a confused deputy across agents);
- what Gjallarhorn does about it (chain tickets, rules about the chain, lockdown, recorder,
  replay, a co-pilot that proves its rules);
- where each thing is on screen;
- why it's built as a Bifrost plugin.

**Length:** under 5 minutes (about 4:50). **Voice:** Kokoro `af_heart` at 1.05×, with captions.

## Storyboard

| Chapter | Lines | On screen | Labels |
|---|---|---|---|
| The story | s1–s5 | Landing page hero, then the "One attack, step by step" scroll story, zoomed on the diagram | "The hidden instruction" on the chat bubble |
| Title | s6 | The chain types in; billing.refund turns red, "✕ stopped mid-air"; the name and "Know which agent did it. Stop it mid-air." | — |
| 01 Why the attack works | p1–p4 | The four hops, each "✓ allowed"; three question cards; the OWASP ASI03 strip; then the rainbow bridge with the horn at its gate | — |
| 02 Meet the console | l1, t1–t4 | Click **Start the demo**; the console fills with normal work | Start the demo; 1 Airspace (and its four columns); 2 Legend; 3 Last minute; 4 Interceptions; 5 Demo traffic; 6 Mode switch; 7 Replay timeline |
| 03 The attack, live | a1–a2, n1–n4 | The refund attack, cut off mid-air; the incident; the lock dialog; billing locked; a "1.8 ms" card | The refund attack; Stopped mid-air; 1 The whole chain; 2 Each step's decision; 3 The rule that fired; 4 AI co-pilot; 5 Lock the agent; Locked |
| 04 The co-pilot closes a gap | c1–c9 | Policy view: a rule removed, the replay check, save; the forum-post attack does harm; the table; Suggest a rule; proven and rejected cards; apply; blocked | 1 Policy view; One rule removed; 2 Replay check; Harm caused; 3 Table view; 4 Suggest a rule; Proven safe; Rejected on their own; Stopped |
| 05 How it's built, and why | h0–h7 | A faint blueprint fills in line by line: callers → Bifrost (hooks, plugin) → upstream; the plain Go engine; the signed ticket; the decision chips; the flight recorder and what reads it; fail closed; the tech stack | A ring on each part as it's named; Bifrost's own Plugins page as proof; a "why this way" column of seven decisions |
| 06 Proof | q1–q3 | 31 attacks as dots: 12 red without Gjallarhorn, 0 with it; 11/11 normal work; the raw result files | — |
| Close | e1–e2 | The three commands, "open localhost:18788 and click Start the demo", then the end card | — |

## Sound

- Music is low under the narration (0.075).
- It comes up on the title (0.3) and on the end card (0.24).
- A soft drop plays when each label appears.
- Clicks follow the recorded clicks.
- Impacts play where an attack is stopped.
- A bell plays on the name and on the end card.
