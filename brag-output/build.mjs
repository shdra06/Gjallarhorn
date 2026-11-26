// Builds the Gjallarhorn video's HyperFrames composition: a story-first, light-mode walk-through
// of the real product. The voice is the clock: every scene is timed from the narration's real
// lengths (voice/durations.json) and the footage's marks (composition/assets/footage/*.marks.json,
// written by console/scripts/record.mjs), so re-recording or re-voicing only needs a rebuild.
//
//   node build.mjs            # writes composition/index.html and composition/compositions/*.html
//
// Footage scenes carry labels: a box around a part of the screen plus a tag naming it, placed
// from the rects the recorder marked, so they always sit on the right element.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const comp = join(here, 'composition');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const { lines } = readJson(join(here, 'voice', 'lines.json'));
const durations = readJson(join(here, 'voice', 'durations.json'));
const text = Object.fromEntries(lines.map((l) => [l.id, l.text]));
const dur = (id) => {
  if (durations[id] == null) throw new Error(`no audio for ${id}; run voice/tts.mjs`);
  return durations[id];
};
const footage = (name) => readJson(join(comp, 'assets', 'footage', `${name}.marks.json`));
const r2 = (n) => Math.round(n * 100) / 100;
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Where a word falls inside a narration line (same estimate the recorder uses).
function wordAt(id, w) {
  const t = text[id];
  const i = t.toLowerCase().search(new RegExp(`\\b${w.toLowerCase()}\\b`));
  if (i < 0) throw new Error(`"${w}" is not in ${id}`);
  const lead = 0.12;
  const tail = 0.25;
  return lead + (i / t.length) * (dur(id) - lead - tail);
}

const vo = []; // { id, t, scene }
const sfx = []; // { file, t, vol, scene }
const W = 1920;
const H = 1080;

// ---- Shared look: the console's light theme -------------------------------------------------------
const COLORS = { teal: '#0e7490', red: '#dc2626', green: '#059669', amber: '#d97706', blue: '#0284c7', orange: '#ea580c' };
const PALETTE = `
      --ground: #f5f7fa; --ground-2: #eef2f7; --panel: #ffffff; --line: #e2e7ee; --line-2: #cdd5e0;
      --ink: #0f172a; --muted: #5b6b80; --teal: #0e7490; --blue: #0284c7; --red: #dc2626; --amber: #d97706;
      --green: #059669; --orange: #ea580c; --violet: #7c3aed;
      --font: 'Geist', 'Segoe UI', sans-serif; --mono: 'Geist Mono', 'Consolas', monospace;`;
const FONTS = `
    @font-face { font-family: 'Geist'; src: url(assets/fonts/geist.woff2) format('woff2'); font-weight: 100 900; }
    @font-face { font-family: 'Geist Mono'; src: url(assets/fonts/geist-mono.woff2) format('woff2'); font-weight: 100 900; }`;
const LOGO = (size, id) => `<svg id="${id}" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
        <rect width="64" height="64" rx="14" fill="#0b1424" />
        <path d="M14 40c8-16 28-22 38-20-6 3-9 8-10 14l-6-2c-1 5-4 9-8 12l-2-6c-4 1-8 2-12 2z" fill="#38e1ff" />
        <circle cx="46" cy="20" r="4" fill="#ff3b5c" />
      </svg>`;

function sceneFile(id, duration, css, body, script, { fadeOut = true } = {}) {
  return `<template>
  <style>${FONTS}
    #root { position: absolute; inset: 0; overflow: hidden; background: var(--ground); color: var(--ink); font-family: var(--font); ${PALETTE} }
    #root * { box-sizing: border-box; }
    #${id}-fade { position: absolute; inset: 0; background: #f5f7fa; z-index: 50; pointer-events: none; }
    .co { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; pointer-events: none; z-index: 20; }
    .co-box { position: absolute; border: 4px solid; border-radius: 14px; transform-origin: 50% 50%; }
    .co-box.dashed { border-style: dashed; border-width: 3px; }
    .co-tag { position: absolute; display: flex; align-items: center; gap: 14px; padding: 12px 22px 12px 12px; background: #ffffff;
      border: 2.5px solid; border-radius: 16px; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16); white-space: nowrap; }
    .co-tag.plain { padding-left: 22px; }
    .co-tag b { width: 46px; height: 46px; border-radius: 50%; color: #ffffff; font-size: 28px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex: none; }
    .co-tag strong { display: block; font-size: 31px; font-weight: 650; line-height: 1.2; color: var(--ink); }
    .co-tag em { display: block; font-style: normal; font-size: 28px; line-height: 1.25; color: var(--muted); }
${css}
  </style>
  <div id="root" data-composition-id="${id}" data-width="${W}" data-height="${H}">
${body}
    <div id="${id}-fade" data-layout-ignore></div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    // Dip from and to the ground at the scene's edges.
    tl.set("#${id}-fade", { opacity: 1 }, 0);
    tl.to("#${id}-fade", { opacity: 0, duration: 0.35, ease: "power2.out" }, 0);
${fadeOut ? `    tl.fromTo("#${id}-fade", { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power2.in", immediateRender: false }, ${r2(duration - 0.32)});` : '    // The film ends on the end card.'}
${script}
    window.__timelines["${id}"] = tl;
  </script>
</template>
`;
}

// A chapter tag that lands top-centre for a few seconds.
const chapterCss = (id) => `
    #${id}-chapter { position: absolute; top: 70px; left: 0; width: 100%; display: flex; justify-content: center; z-index: 30; }
    #${id}-chapter span { font-weight: 650; font-size: 32px; letter-spacing: 0.04em; color: var(--ink); background: #ffffff;
      border: 2px solid var(--line-2); border-radius: 999px; padding: 12px 34px 12px 14px; box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
      display: flex; align-items: center; gap: 18px; }
    #${id}-chapter b { font-family: var(--mono); font-weight: 600; font-size: 28px; color: #ffffff; background: var(--teal); border-radius: 999px; padding: 6px 16px; }`;
const chapterHtml = (id, n, label, start = 0.25, d = 3.6) =>
  `    <div id="${id}-chapter" class="clip" data-start="${start}" data-duration="${d}"><span><b>${n}</b>${esc(label)}</span></div>`;
const chapterJs = (id, start = 0.25, d = 3.6) =>
  `    tl.fromTo("#${id}-chapter span", { opacity: 0, y: -16 }, { opacity: 1, y: 0, duration: 0.35, ease: "power3.out" }, ${r2(start + 0.05)});
    tl.to("#${id}-chapter span", { opacity: 0, y: -10, duration: 0.25, ease: "power2.in" }, ${r2(start + d - 0.3)});`;

// ---- Labels -----------------------------------------------------------------------------------------
// A label: a box around rect, and (unless boxOnly) a tag beside it with a number, a title and a
// line of explanation. side: right | left | below | above (align: start | end), or tag: {left|right, top|bottom}.
function label(sceneId, i, c) {
  const pad = c.pad ?? 8;
  const bx = Math.round(c.rect.x - pad);
  const by = Math.round(c.rect.y - pad);
  const bw = Math.round(c.rect.w + 2 * pad);
  const bh = Math.round(c.rect.h + 2 * pad);
  const col = COLORS[c.color ?? 'teal'];
  const gap = 14;
  let pos = '';
  if (c.tag) {
    pos = Object.entries(c.tag).map(([k, v]) => `${k}: ${Math.round(v)}px;`).join(' ');
  } else if (c.side === 'right') pos = `left: ${bx + bw + gap}px; top: ${by + (c.dy ?? 0)}px;`;
  else if (c.side === 'left') pos = `right: ${W - (bx - gap)}px; top: ${by + (c.dy ?? 0)}px;`;
  else if (c.side === 'below') pos = c.align === 'end' ? `right: ${W - (bx + bw)}px; top: ${by + bh + gap}px;` : `left: ${bx}px; top: ${by + bh + gap}px;`;
  else pos = c.align === 'end' ? `right: ${W - (bx + bw)}px; bottom: ${H - (by - gap)}px;` : `left: ${bx}px; bottom: ${H - (by - gap)}px;`;
  const id = `${sceneId}-co${i}`;
  const t = r2(c.t);
  const d = r2(Math.max(0.9, c.until - c.t));
  const tag = c.boxOnly
    ? ''
    : `\n      <div class="co-tag${c.n ? '' : ' plain'}" style="${pos} border-color: ${col};">${c.n ? `<b style="background: ${col};">${c.n}</b>` : ''}<span><strong>${esc(c.title)}</strong>${c.sub ? `<em>${esc(c.sub)}</em>` : ''}</span></div>`;
  const html = `    <div id="${id}" class="clip co" data-start="${t}" data-duration="${d}" data-layout-allow-overlap data-layout-allow-overflow>
      <div class="co-box${c.dashed ? ' dashed' : ''}" style="left: ${bx}px; top: ${by}px; width: ${bw}px; height: ${bh}px; border-color: ${col}; box-shadow: 0 0 0 7px ${col}26;"></div>${tag}
    </div>`;
  const js = `    tl.fromTo("#${id} .co-box", { opacity: 0, scale: 1.07 }, { opacity: 1, scale: 1, duration: 0.35, ease: "power3.out" }, ${r2(t + 0.02)});${c.boxOnly ? '' : `
    tl.fromTo("#${id} .co-tag", { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.3, ease: "power3.out" }, ${r2(t + 0.12)});`}
    tl.to("#${id} .co-box${c.boxOnly ? '' : `, #${id} .co-tag`}", { opacity: 0, duration: 0.22, ease: "power2.in" }, ${r2(t + d - 0.26)});`;
  if (!c.silent) sfx.push({ file: 'drop_002.ogg', t: t + 0.05, vol: 0.16, scene: sceneId });
  return { html, js };
}

// ---- Footage scenes ---------------------------------------------------------------------------------
// Plays one recording, puts each narration line where the recorder said it, adds a click sound
// for every click, punches in on the part of the screen that matters, and labels what is named.
function zoomTo(rect, maxScale = 1.8, fill = 0.82) {
  if (!rect) return { s: 1, x: 0, y: 0 };
  const s = Math.max(1, Math.min(maxScale, (fill * W) / rect.w, (fill * H) / rect.h));
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const x = Math.min(0, Math.max(W * (1 - s), W / 2 - s * cx));
  const y = Math.min(0, Math.max(H * (1 - s), H / 2 - s * cy));
  return { s: r2(s), x: Math.round(x), y: Math.round(y) };
}
function footageScene({ id, clip, chapter, lead = 0.9, tailAfter = 'end', moves, labels = () => [], overlays = () => [], extraSfx = [] }) {
  const f = footage(clip);
  const m = (name) => {
    const k = f.marks.find((x) => x.name === name);
    if (!k) throw new Error(`${clip}: no mark ${name}`);
    return k;
  };
  const first = f.marks.find((x) => x.name.startsWith('vo:'));
  const from = Math.max(0, (first ? first.t : 1) - lead);
  const to = m(tailAfter).t + 0.2;
  const duration = r2(to - from);
  const local = (name) => r2(m(name).t - from);
  const word = (lineId, w) => r2(local(`vo:${lineId}`) + wordAt(lineId, w));
  for (const k of f.marks) {
    if (k.name.startsWith('vo:')) vo.push({ id: k.name.slice(3), t: k.t - from, scene: id });
    if (k.name === 'click' && k.t > from && k.t < to) sfx.push({ file: 'click1.ogg', t: k.t - from + 0.03, vol: 0.32, scene: id });
  }
  for (const e of extraSfx) sfx.push({ ...e, t: local(e.at) + (e.offset ?? 0), scene: id });
  const ctx = { m, local, word, duration };
  // Camera moves: each one eases from the previous framing to the next.
  let state = { s: 1, x: 0, y: 0 };
  let free = 0.05;
  const js = [`    tl.set("#${id}-cam", { scale: 1, x: 0, y: 0 }, 0);`];
  for (const mv of moves(ctx)) {
    const next = mv.rect ? zoomTo(mv.rect, mv.max, mv.fill) : { s: 1, x: 0, y: 0 };
    const t = r2(Math.max(free, mv.t));
    const d = mv.d ?? 0.8;
    js.push(`    tl.fromTo("#${id}-cam", { scale: ${state.s}, x: ${state.x}, y: ${state.y} }, { scale: ${next.s}, x: ${next.x}, y: ${next.y}, duration: ${d}, ease: "power2.inOut", immediateRender: false }, ${t});`);
    state = next;
    free = r2(t + d + 0.02);
  }
  const labs = labels(ctx)
    .filter((c) => c.rect)
    .map((c) => ({ ...c, until: Math.min(c.until, duration - 0.05) }))
    .filter((c) => c.until - c.t >= 0.6)
    .map((c, i) => label(id, i, c));
  const ovs = overlays(ctx).map((o, i) => {
    const oid = `${id}-ov${i}`;
    const d = r2(Math.min(o.until, duration - 0.05) - o.t);
    return {
      html: `    <div id="${oid}" class="clip" data-start="${r2(o.t)}" data-duration="${d}" style="position: absolute; inset: 0; z-index: 25;" data-layout-allow-overlap>${o.html}</div>`,
      js: `    tl.fromTo("#${oid} > *", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.4, ease: "expo.out" }, ${r2(o.t + 0.05)});
    tl.to("#${oid} > *", { opacity: 0, duration: 0.25, ease: "power2.in" }, ${r2(o.t + d - 0.28)});`,
    };
  });
  const css = `
    #${id}-cam { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; transform-origin: 0 0; }
    #${id}-v { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; object-fit: cover; }
    .stat-card { position: absolute; padding: 30px 40px 34px; border-radius: 22px; background: #ffffff; border: 2px solid var(--line-2); box-shadow: 0 18px 44px rgba(15, 23, 42, 0.18); }
    .stat-card b { display: block; font-size: 120px; font-weight: 750; line-height: 1; letter-spacing: -0.02em; }
    .stat-card span { display: block; margin-top: 12px; font-size: 34px; line-height: 1.3; color: var(--ink); }
    .stat-card small { display: block; margin-top: 10px; font-size: 28px; line-height: 1.3; color: var(--muted); }${chapter ? chapterCss(id) : ''}`;
  const body = `    <div id="${id}-cam">
      <video id="${id}-v" class="clip" data-start="0" data-duration="${duration}" data-media-start="${r2(from)}" data-track-index="0" muted playsinline src="assets/footage/${clip}.mp4"></video>
${labs.map((l) => l.html).join('\n')}
    </div>
${ovs.map((o) => o.html).join('\n')}
${chapter ? chapterHtml(id, chapter[0], chapter[1]) : ''}`;
  const script = `${js.join('\n')}
${labs.map((l) => l.js).join('\n')}
${ovs.map((o) => o.js).join('\n')}
${chapter ? chapterJs(id) : ''}`;
  return { id, duration, html: sceneFile(id, duration, css, body, script), local };
}

// ---- Designed scenes ---------------------------------------------------------------------------------
// Lines play one after another; a scene's visuals key off when each line (or a word in it) starts.
function sequence(ids, start = 0.6, gap = 0.4) {
  const at = {};
  let t = start;
  for (const id of ids) {
    at[id] = r2(t);
    t += dur(id) + gap;
  }
  return { at, end: r2(t - gap) };
}
const fadeIn = (sel, t, extra = '') => `    tl.fromTo("${sel}", { opacity: 0, y: 22${extra ? `, ${extra}` : ''} }, { opacity: 1, y: 0, duration: 0.45, ease: "expo.out" }, ${r2(t)});`;

// The cold open's payoff: the chain types in, the last hop is stopped, and the name lands.
function title() {
  const id = 'title';
  const at = { s6: 0.45 };
  vo.push({ id: 's6', t: at.s6, scene: id });
  const pills = [['customer chat', 'orange'], ['support', ''], ['billing', ''], ['billing.refund', 'target']];
  const pillT = pills.map((_, i) => r2(0.55 + i * 0.38));
  const stopT = r2(at.s6 + dur('s6') - 0.05);
  const nameT = r2(stopT + 1.45);
  const duration = r2(nameT + 3.6);
  pillT.forEach((t, i) => sfx.push({ file: ['keypress-003.wav', 'keypress-011.wav', 'keypress-019.wav', 'keypress-027.wav'][i], t, vol: 0.4, scene: id }));
  sfx.push({ file: 'impactSoft_medium_001.ogg', t: stopT, vol: 0.55, scene: id });
  sfx.push({ file: 'impactBell_heavy_000.ogg', t: nameT - 0.02, vol: 0.55, scene: id });
  const css = `
    #title-chain { position: absolute; top: 400px; left: 0; width: 100%; display: flex; justify-content: center; align-items: center; gap: 22px; font-family: var(--mono); font-size: 44px; }
    .title-pill { padding: 16px 30px; border-radius: 999px; background: #ffffff; border: 2.5px solid var(--line-2); color: var(--ink); box-shadow: 0 8px 22px rgba(15, 23, 42, 0.08); }
    .title-pill.orange { border-color: var(--orange); }
    .title-pill.target { border-color: var(--line-2); }
    .title-sep { color: var(--muted); font-size: 40px; }
    #title-stop { position: absolute; top: 540px; left: 0; width: 100%; text-align: center; font-family: var(--mono); font-size: 36px; color: var(--red); }
    #title-name { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 34px; background: var(--ground); }
    #title-row { display: flex; align-items: center; gap: 40px; }
    #title-word { font-size: 160px; font-weight: 750; letter-spacing: 0.06em; line-height: 1; color: var(--ink); }
    #title-head { font-size: 64px; font-weight: 700; letter-spacing: -0.01em; color: var(--ink); }
    #title-head em { font-style: normal; color: var(--teal); }
    #title-sub { font-size: 34px; color: var(--muted); }`;
  const body = `    <div id="title-chainw" class="clip" data-start="0" data-duration="${r2(nameT + 0.05)}">
      <div id="title-chain">
${pills.map((p, i) => `        ${i ? `<span id="title-sep${i}" class="title-sep">${i === 3 ? '→' : '›'}</span>` : ''}<span id="title-p${i}" class="title-pill ${p[1]}">${p[0]}</span>`).join('\n')}
      </div>
      <div id="title-stop">✕ stopped mid-air</div>
    </div>
    <div id="title-name" class="clip" data-start="${nameT}" data-duration="${r2(duration - nameT)}">
      <div id="title-row">${LOGO(132, 'title-logo')}<div id="title-word">GJALLARHORN</div></div>
      <div id="title-head">Know which agent did it. <em>Stop it mid-air.</em></div>
      <div id="title-sub">An open-source plugin for the Bifrost AI gateway</div>
    </div>`;
  const script = `${pillT.map((t, i) => `    tl.fromTo("#title-p${i}", { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.25, ease: "power3.out" }, ${t});${i ? `\n    tl.fromTo("#title-sep${i}", { opacity: 0 }, { opacity: 1, duration: 0.15 }, ${r2(t - 0.08)});` : ''}`).join('\n')}
    tl.to("#title-p3", { borderColor: "#dc2626", color: "#dc2626", duration: 0.2 }, ${stopT});
    tl.fromTo("#title-stop", { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.3, ease: "power3.out" }, ${r2(stopT + 0.05)});
    tl.to("#title-chain, #title-stop", { opacity: 0, duration: 0.2, ease: "power2.in" }, ${r2(nameT - 0.22)});
    tl.fromTo("#title-logo", { opacity: 0, scale: 0.7, rotation: -12 }, { opacity: 1, scale: 1, rotation: 0, duration: 0.45, ease: "back.out(1.6)" }, ${nameT});
    tl.fromTo("#title-word", { opacity: 0, scale: 1.08, filter: "blur(10px)" }, { opacity: 1, scale: 1, filter: "blur(0px)", duration: 0.5, ease: "expo.out" }, ${r2(nameT + 0.05)});
    tl.fromTo("#title-head", { opacity: 0, y: 18 }, { opacity: 1, y: 0, duration: 0.4, ease: "expo.out" }, ${r2(nameT + 0.5)});
    tl.fromTo("#title-sub", { opacity: 0 }, { opacity: 1, duration: 0.4 }, ${r2(nameT + 0.9)});`;
  return { id, duration, html: sceneFile(id, duration, css, body, script), nameT };
}

// Why the attack works: each hop is judged alone, three unanswered questions, OWASP, the myth.
function why() {
  const id = 'why';
  const { at, end } = sequence(['p1', 'p2', 'p3', 'p4'], 0.8, 0.45);
  const duration = r2(end + 0.9);
  for (const k of Object.keys(at)) vo.push({ id: k, t: at[k], scene: id });
  const nodes = [['customer chat', 'OUTSIDE PARTY', 'orange'], ['support', 'AGENT', ''], ['billing', 'AGENT', ''], ['billing.refund', 'TOOL', '']];
  const nodeT = nodes.map((_, i) => r2(at.p1 + 0.3 + i * 0.25));
  const checkT = [0, 1, 2].map((i) => r2(at.p1 + wordAt('p1', 'each') + i * 0.3));
  const qs = [
    ['Which agent really called?', 'forwarded keys hide the agent', 'which'],
    ['Who asked whom?', 'no record of the chain', 'who'],
    ['Was a permission borrowed?', 'support borrowed billing’s refund', 'borrowed'],
  ];
  const qT = qs.map((q) => r2(at.p2 + wordAt('p2', q[2]) - 0.1));
  qT.forEach((t) => sfx.push({ file: 'drop_001.ogg', t, vol: 0.32, scene: id }));
  const mythT = r2(at.p4 - 0.15);
  const arcT = r2(at.p4 + wordAt('p4', 'bifrost') - 0.1);
  const gateT = r2(at.p4 + wordAt('p4', 'gjallarhorn') - 0.1);
  const bridgeT = r2(at.p4 + wordAt('p4', 'gateway') - 0.2);
  const hornT = r2(at.p4 + wordAt('p4', 'gate') - 0.1);
  sfx.push({ file: 'impactBell_heavy_003.ogg', t: gateT, vol: 0.3, scene: id });
  const colors = ['#7c3aed', '#2563eb', '#0891b2', '#059669', '#d97706', '#dc2626'];
  const css = `${chapterCss(id)}
    #why-head { position: absolute; top: 170px; left: 0; width: 100%; text-align: center; font-size: 60px; font-weight: 700; letter-spacing: -0.01em; }
    #why-head em { font-style: normal; color: var(--teal); }
    #why-chain { position: absolute; top: 280px; left: 130px; width: 1660px; height: 140px; }
    .why-node { position: absolute; top: 0; width: 290px; height: 120px; border-radius: 18px; background: #ffffff; border: 2.5px solid var(--line-2);
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 8px 22px rgba(15, 23, 42, 0.07); }
    .why-node strong { font-size: 36px; font-weight: 650; }
    .why-node span { font-family: var(--mono); font-size: 28px; color: var(--muted); letter-spacing: 0.06em; }
    .why-node.orange { border-color: var(--orange); }
    .why-hop { position: absolute; top: 34px; width: 166px; text-align: center; }
    .why-hop i { display: block; height: 3px; margin: 22px 10px 0; background: var(--line-2); border-radius: 2px; }
    .why-hop em { display: inline-block; font-style: normal; font-size: 28px; font-weight: 600; color: var(--green); background: #e7f6ef; border-radius: 999px; padding: 4px 14px; }
    #why-qs { position: absolute; top: 480px; left: 130px; width: 1660px; display: flex; gap: 40px; }
    .why-q { flex: 1; display: flex; gap: 20px; padding: 28px 30px; border-radius: 22px; background: #ffffff; border: 2.5px solid var(--line-2); box-shadow: 0 10px 26px rgba(15, 23, 42, 0.07); }
    .why-q b { flex: none; font-size: 72px; font-weight: 750; line-height: 0.9; color: var(--amber); }
    .why-q strong { display: block; font-size: 38px; font-weight: 650; line-height: 1.2; }
    .why-q span { display: block; margin-top: 10px; font-size: 29px; line-height: 1.3; color: var(--muted); }
    #why-owasp { position: absolute; top: 790px; left: 0; width: 100%; display: flex; justify-content: center; }
    #why-owasp div { display: flex; align-items: center; gap: 22px; padding: 16px 34px 16px 20px; border-radius: 999px; background: #ffffff; border: 2.5px solid var(--amber); font-size: 31px; }
    #why-owasp img { width: 54px; height: 54px; }
    #why-owasp b { font-weight: 700; }
    #why-owasp em { font-style: normal; color: var(--muted); }
    #why-myth { position: absolute; inset: 0; background: var(--ground); }
    #why-myth-line { position: absolute; top: 150px; left: 260px; width: 1400px; text-align: center; font-size: 46px; font-weight: 600; line-height: 1.3; }
    #why-arc { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; }
    #why-gate { position: absolute; left: 905px; top: 412px; }
    #why-gate-label { position: absolute; left: 1060px; top: 400px; }
    #why-gate-label strong { display: block; font-size: 46px; font-weight: 750; letter-spacing: 0.04em; }
    #why-gate-label span { display: block; font-size: 32px; color: var(--muted); }
    #why-bridge { position: absolute; top: 790px; left: 0; width: 100%; display: flex; flex-direction: column; align-items: center; gap: 12px; }
    #why-bridge img { height: 52px; }
    #why-bridge span { font-size: 32px; color: var(--muted); }`;
  const nodeX = [0, 456, 912, 1368];
  const body = `${chapterHtml(id, '01', 'Why the attack works')}
    <div id="why-a" class="clip" data-start="0" data-duration="${r2(mythT + 0.4)}">
      <h1 id="why-head">Each call is judged <em>on its own</em></h1>
      <div id="why-chain">
${nodes.map((n, i) => `        <div id="why-n${i}" class="why-node ${n[2]}" style="left: ${nodeX[i]}px;"><strong>${n[0]}</strong><span>${n[1]}</span></div>`).join('\n')}
${[0, 1, 2].map((i) => `        <div id="why-h${i}" class="why-hop" style="left: ${nodeX[i] + 290}px;"><em>✓ allowed</em><i></i></div>`).join('\n')}
      </div>
      <div id="why-qs">
${qs.map((q, i) => `        <div id="why-q${i}" class="why-q"><b>?</b><div><strong>${esc(q[0])}</strong><span>${esc(q[1])}</span></div></div>`).join('\n')}
      </div>
      <div id="why-owasp"><div><img src="assets/logos/owasp.svg" alt="" /><span><b>OWASP Agentic Top 10 (2026) · ASI03</b> <em>identity and privilege abuse: the confused deputy</em></span></div></div>
    </div>
    <div id="why-myth" class="clip" data-start="${mythT}" data-duration="${r2(duration - mythT)}">
      <p id="why-myth-line">Heimdall guards the Bifröst bridge, and blows the Gjallarhorn when trouble comes.</p>
      <svg id="why-arc" viewBox="0 0 ${W} ${H}" aria-hidden="true">
${colors.map((c, i) => `        <path id="why-arc${i}" d="M ${300 + i * 18} 860 Q 960 ${170 + i * 36} ${1620 - i * 18} 860" fill="none" stroke="${c}" stroke-width="13" stroke-linecap="round" pathLength="1" stroke-dasharray="1 1.2" stroke-dashoffset="1" />`).join('\n')}
      </svg>
      <div id="why-gate">${LOGO(110, 'why-gate-logo')}</div>
      <div id="why-gate-label"><strong>GJALLARHORN</strong><span>the horn at its gate</span></div>
      <div id="why-bridge"><img src="assets/logos/bifrost-logo.png" alt="Bifrost" /><span>the bridge: your AI gateway</span></div>
    </div>`;
  const script = `${chapterJs(id)}
${fadeIn('#why-head', at.p1 + 0.05)}
${nodeT.map((t, i) => fadeIn(`#why-n${i}`, t)).join('\n')}
${checkT.map((t, i) => `    tl.fromTo("#why-h${i}", { opacity: 0, scale: 0.8 }, { opacity: 1, scale: 1, duration: 0.3, ease: "back.out(2)" }, ${t});`).join('\n')}
${qT.map((t, i) => fadeIn(`#why-q${i}`, t)).join('\n')}
    tl.to("#why-n2, #why-n3", { borderColor: "#d97706", duration: 0.3 }, ${r2(at.p2 + wordAt('p2', 'borrowed'))});
${fadeIn('#why-owasp div', at.p3 + 0.25)}
    tl.fromTo("#why-myth-line", { opacity: 0 }, { opacity: 1, duration: 0.4 }, ${r2(mythT + 0.1)});
${colors.map((_, i) => `    tl.to("#why-arc${i}", { strokeDashoffset: 0, duration: 1.1, ease: "power2.inOut" }, ${r2(arcT + i * 0.07)});`).join('\n')}
    tl.fromTo("#why-gate", { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.45, ease: "back.out(1.8)" }, ${gateT});
    tl.fromTo("#why-bridge", { opacity: 0, y: 16 }, { opacity: 1, y: 0, duration: 0.4, ease: "expo.out" }, ${bridgeT});
    tl.fromTo("#why-gate-label", { opacity: 0, x: -16 }, { opacity: 1, x: 0, duration: 0.4, ease: "expo.out" }, ${hornT});`;
  return { id, duration, html: sceneFile(id, duration, css, body, script) };
}

// How it's built: a blueprint that fills in line by line, with a "why this way" column.
function arch() {
  const id = 'arch';
  const ids = ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7'];
  const { at, end } = sequence(ids, 0.8, 0.45);
  const duration = r2(end + 1.2);
  for (const k of Object.keys(at)) vo.push({ id: k, t: at[k], scene: id });
  const whys = [
    ['h1', 'fork', 'Plugin, not a fork', 'stays a standard Bifrost install'],
    ['h2', 'tested', 'Plain Go engine', 'tested on its own · 95.3% coverage'],
    ['h3', 'forge', 'Gateway-signed tickets', 'can’t be forged or trimmed'],
    ['h4', 'deny', 'Deny always wins', 'one deny beats any allow'],
    ['h5', 'tampering', 'Hash-chained recorder', 'any edit to the record shows'],
    ['h6', 'stops', 'Fail closed', 'never unguarded traffic'],
    ['h7', 'offline', 'Containers, offline', 'one command, no accounts'],
  ];
  const whyT = whys.map((w) => r2(at[w[0]] + wordAt(w[0], w[1]) - 0.1));
  whyT.forEach((t) => sfx.push({ file: 'drop_001.ogg', t, vol: 0.28, scene: id }));
  const ghostT = 0.5;
  const g1 = r2(at.h1 + 0.1);
  const shotT = r2(at.h1 + wordAt('h1', 'fork') - 0.1);
  const g2 = r2(at.h2 + 0.1);
  const g3 = r2(at.h3 + 0.1);
  const chipWords = [['who', 0], ['lockdowns', 2], ['policy', 3], ['deny', 4]];
  const g5 = r2(at.h5 + 0.1);
  const g6 = r2(at.h6 + 0.1);
  const g7 = r2(at.h7 + 0.1);
  const css = `${chapterCss(id)}
    #arch-board { position: absolute; inset: 0; }
    .ab { position: absolute; border-radius: 20px; background: #ffffff; border: 2.5px solid var(--line-2); box-shadow: 0 10px 26px rgba(15, 23, 42, 0.07); }
    .ab h4 { margin: 0; font-size: 31px; font-weight: 700; }
    .ab p { margin: 6px 0 0; font-size: 28px; color: var(--muted); line-height: 1.3; }
    .arrow { position: absolute; height: 4px; background: var(--line-2); border-radius: 2px; }
    .arrow::after { content: ""; position: absolute; right: -4px; top: -8px; border-left: 14px solid var(--line-2); border-top: 10px solid transparent; border-bottom: 10px solid transparent; }
    .vline { position: absolute; width: 4px; background: var(--line-2); border-radius: 2px; }
    #a-callers { left: 60px; top: 160px; width: 230px; height: 170px; padding: 20px 22px; }
    #a-bifrost { left: 330px; top: 108px; width: 770px; height: 282px; padding: 20px 24px; background: #fbfcfe; }
    #a-bifrost .bf-head { display: flex; align-items: center; gap: 18px; }
    #a-bifrost .bf-head img { height: 34px; }
    #a-bifrost .bf-head span { font-size: 28px; color: var(--muted); }
    #a-hooks { display: flex; gap: 12px; margin-top: 16px; }
    #a-hooks span { font-family: var(--mono); font-size: 28px; padding: 8px 16px; border-radius: 10px; border: 2px solid var(--line-2); background: #ffffff; }
    #a-plugin { position: absolute; left: 24px; right: 24px; bottom: 20px; height: 92px; border-radius: 14px; border: 3px solid var(--teal); background: #ecf7fa;
      display: flex; align-items: center; justify-content: space-between; padding: 0 24px; }
    #a-plugin strong { font-size: 32px; font-weight: 700; color: var(--teal); }
    #a-plugin span { font-family: var(--mono); font-size: 28px; color: var(--muted); }
    #a-up { left: 1140px; top: 160px; width: 240px; height: 170px; padding: 20px 22px; }
    #a-ticket { left: 60px; top: 450px; width: 330px; height: 220px; padding: 20px 22px; border-style: dashed; }
    #a-ticket h4 { font-family: var(--mono); font-size: 28px; color: var(--green); letter-spacing: 0.04em; }
    #a-ticket code { display: block; margin-top: 8px; font-family: var(--mono); font-size: 28px; color: var(--ink); }
    #a-ticket code i { font-style: normal; color: var(--muted); }
    #a-engine { left: 430px; top: 450px; width: 950px; height: 220px; padding: 20px 24px; }
    #a-chips { display: flex; align-items: center; gap: 10px; margin-top: 22px; }
    #a-chips span { font-size: 28px; font-weight: 600; padding: 10px 18px; border-radius: 999px; border: 2.5px solid var(--line-2); background: #ffffff; }
    #a-chips i { font-style: normal; color: var(--muted); font-size: 28px; }
    #a-fail { left: 60px; top: 720px; width: 330px; height: 160px; padding: 18px 22px; }
    #a-rec { left: 430px; top: 720px; width: 420px; height: 160px; padding: 18px 24px; }
    #a-blocks { display: flex; align-items: center; gap: 8px; margin-top: 18px; }
    #a-blocks span { font-family: var(--mono); font-size: 28px; padding: 8px 14px; border-radius: 10px; background: #eef2f7; border: 2px solid var(--line-2); }
    #a-blocks i { display: block; width: 22px; height: 4px; border-radius: 2px; background: var(--line-2); }
    #a-use { left: 890px; top: 720px; width: 490px; height: 160px; padding: 18px 22px; }
    #a-use div { display: flex; gap: 10px; margin-top: 16px; }
    #a-use span { font-size: 28px; font-weight: 600; padding: 8px 14px; border-radius: 999px; border: 2px solid var(--line-2); background: #ffffff; }
    #a-shot { position: absolute; left: 330px; top: 430px; width: 1050px; height: 470px; border-radius: 20px; overflow: hidden; border: 2.5px solid var(--line-2);
      background: #ffffff; box-shadow: 0 24px 60px rgba(15, 23, 42, 0.22); z-index: 6; }
    #a-shot img { position: absolute; left: -860px; top: -86px; width: 2400px; height: 1350px; }
    #a-shot b { position: absolute; right: 18px; top: 16px; font-size: 28px; font-weight: 650; color: #ffffff; background: var(--teal); padding: 6px 16px; border-radius: 999px; }
    #a-whys { position: absolute; left: 1430px; top: 108px; width: 440px; }
    #a-whys h3 { margin: 0 0 12px; font-family: var(--mono); font-size: 28px; font-weight: 600; letter-spacing: 0.12em; color: #b45309; }
    .a-why { margin-bottom: 12px; padding: 10px 18px; border-radius: 14px; background: #ffffff; border: 2px solid var(--line); border-left: 6px solid var(--amber); }
    .a-why strong { display: block; font-size: 30px; font-weight: 700; line-height: 1.2; }
    .a-why span { display: block; font-size: 28px; line-height: 1.25; color: var(--muted); }
    #a-stack { position: absolute; left: 60px; top: 30px; width: 1320px; display: flex; align-items: center; gap: 26px; z-index: 7; }
    #a-stack div { display: flex; align-items: center; gap: 10px; font-size: 28px; font-weight: 600; }
    #a-stack img { width: 42px; height: 42px; }
    .ring { position: absolute; border: 4px solid var(--teal); border-radius: 24px; box-shadow: 0 0 0 8px rgba(14, 116, 144, 0.14); z-index: 5; }`;
  // Each group of the board, with its position, so a ring can frame it.
  const groups = {
    row1: { sel: '#a-callers, #a-bifrost, #a-up, #a-ar1, #a-ar2', ring: [48, 96, 1344, 306] },
    plugin: { ring: [342, 270, 746, 132] },
    engine: { sel: '#a-engine, #a-v1', ring: [418, 438, 974, 244] },
    ticket: { sel: '#a-ticket, #a-ar3', ring: [48, 438, 354, 244] },
    chips: { ring: [440, 510, 930, 100] },
    rec: { sel: '#a-rec, #a-use, #a-ar4, #a-v2', ring: [418, 708, 974, 184] },
    fail: { sel: '#a-fail', ring: [48, 708, 354, 184] },
  };
  const body = `${chapterHtml(id, '05', 'How it’s built, and why')}
    <div id="arch-board">
      <div id="a-callers" class="ab"><h4>Callers</h4><p>people, apps and agents</p></div>
      <div id="a-ar1" class="arrow" style="left: 292px; top: 244px; width: 30px;"></div>
      <div id="a-bifrost" class="ab">
        <div class="bf-head"><img src="assets/logos/bifrost-logo.png" alt="Bifrost" /><span>AI gateway · not forked</span></div>
        <div id="a-hooks"><span>HTTP</span><span>PreLLM</span><span>PreMCP</span><span>PreA2A</span></div>
        <div id="a-plugin"><strong>Gjallarhorn plugin</strong><span>thin adapter (.so)</span></div>
      </div>
      <div id="a-ar2" class="arrow" style="left: 1102px; top: 244px; width: 30px;"></div>
      <div id="a-up" class="ab"><h4>Upstream</h4><p>models, tools and agents</p></div>
      <div id="a-v1" class="vline" style="left: 712px; top: 392px; height: 56px;"></div>
      <div id="a-ticket" class="ab"><h4>SIGNED TICKET ✓</h4><code>customer-chat</code><code><i>›</i> support</code><code><i>›</i> billing</code></div>
      <div id="a-ar3" class="arrow" style="left: 392px; top: 560px; width: 30px;"></div>
      <div id="a-engine" class="ab"><h4>Gjallarhorn engine · plain Go</h4><p>no Bifrost code inside · ≈50 µs per decision</p>
        <div id="a-chips"><span id="a-c0">identity</span><i>›</i><span id="a-c1">ticket</span><i>›</i><span id="a-c2">lockdowns</span><i>›</i><span id="a-c3">policy</span><i>›</i><span id="a-c4">deny wins</span></div>
      </div>
      <div id="a-v2" class="vline" style="left: 640px; top: 672px; height: 46px;"></div>
      <div id="a-fail" class="ab"><h4>Fail closed</h4><p>plugin can’t start → the container stops</p></div>
      <div id="a-rec" class="ab"><h4>Flight recorder</h4>
        <div id="a-blocks"><span id="a-b0">#1</span><i></i><span id="a-b1">#2</span><i></i><span id="a-b2">#3</span><i></i><span id="a-b3">#4</span></div>
      </div>
      <div id="a-ar4" class="arrow" style="left: 852px; top: 798px; width: 30px;"></div>
      <div id="a-use" class="ab"><h4>Read by</h4><div><span>console</span><span>replay</span><span>co-pilot</span></div></div>
${Object.entries(groups).map(([k, g]) => `      <div id="a-ring-${k}" class="ring" style="left: ${g.ring[0]}px; top: ${g.ring[1]}px; width: ${g.ring[2]}px; height: ${g.ring[3]}px; opacity: 0;"></div>`).join('\n')}
      <div id="a-whys"><h3>WHY THIS WAY</h3>
${whys.map((w, i) => `        <div id="a-why${i}" class="a-why"><strong>${esc(w[2])}</strong><span>${esc(w[3])}</span></div>`).join('\n')}
      </div>
    </div>
    <div id="a-shotw" class="clip" data-start="${shotT}" data-duration="${r2(at.h2 - shotT + 0.1)}"><div id="a-shot"><img src="assets/footage/bifrost-plugins.png" alt="" /><b>Bifrost’s own dashboard › Plugins</b></div></div>
    <div id="a-stackw" class="clip" data-start="${r2(at.h7 + 0.2)}" data-duration="${r2(duration - at.h7 - 0.2)}"><div id="a-stack">
${[['go', 'Go'], ['react', 'React'], ['typescript', 'TypeScript'], ['threejs', 'Three.js'], ['vite', 'Vite'], ['podman', 'Podman'], ['docker', 'Docker']].map(([f, n]) => `      <div><img src="assets/logos/${f}.svg" alt="" />${n}</div>`).join('\n')}
    </div></div>`;
  const ring = (k, t, until) => `    tl.fromTo("#a-ring-${k}", { opacity: 0, scale: 1.04 }, { opacity: 1, scale: 1, duration: 0.35, ease: "power3.out" }, ${r2(t)});
    tl.to("#a-ring-${k}", { opacity: 0, duration: 0.25 }, ${r2(until - 0.3)});`;
  const lit = (sel, t) => `    tl.to("${sel}", { opacity: 1, duration: 0.4, ease: "power2.out" }, ${r2(t)});`;
  const chipT = chipWords.map(([w, i]) => [r2(at.h4 + wordAt('h4', w) - 0.1), i]);
  const script = `${chapterJs(id)}
    // A faint blueprint first; each line brings its part to full strength.
    tl.fromTo(".ab, .arrow, .vline", { opacity: 0 }, { opacity: 0.2, duration: 0.5, stagger: 0.03, ease: "power2.out" }, ${ghostT});
    tl.fromTo("#a-whys h3", { opacity: 0 }, { opacity: 1, duration: 0.4 }, ${r2(at.h0 + 0.4)});
${lit(groups.row1.sel, g1)}
${ring('row1', g1, r2(at.h1 + wordAt('h1', 'plugin') - 0.05))}
${ring('plugin', r2(at.h1 + wordAt('h1', 'plugin') - 0.05), g2 + 0.4)}
    tl.fromTo("#a-shot", { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.45, ease: "expo.out" }, ${r2(shotT + 0.05)});
    tl.to("#a-shot", { opacity: 0, duration: 0.25 }, ${r2(at.h2 - 0.2)});
${lit(groups.engine.sel, g2)}
${ring('engine', g2 + 0.4, g3)}
${lit(groups.ticket.sel, g3)}
${ring('ticket', g3, at.h4 + 0.1)}
    tl.to("#a-c1", { borderColor: "#059669", color: "#059669", duration: 0.3 }, ${r2(g3 + 0.4)});
${ring('chips', at.h4 + 0.1, g5)}
${chipT.map(([t, i]) => `    tl.to("#a-c${i}", { borderColor: "${i === 4 ? '#dc2626' : '#0e7490'}", color: "${i === 4 ? '#dc2626' : '#0e7490'}", duration: 0.3 }, ${t});`).join('\n')}
${lit(groups.rec.sel, g5)}
${ring('rec', g5, g6)}
${[0, 1, 2, 3].map((i) => `    tl.fromTo("#a-b${i}", { backgroundColor: "#eef2f7" }, { backgroundColor: "#dff1f6", duration: 0.25 }, ${r2(g5 + 0.3 + i * 0.22)});`).join('\n')}
${lit(groups.fail.sel, g6)}
${ring('fail', g6, g7 + 0.2)}
${whys.map((_, i) => `    tl.fromTo("#a-why${i}", { opacity: 0, x: 24 }, { opacity: 1, x: 0, duration: 0.4, ease: "expo.out" }, ${whyT[i]});`).join('\n')}
    tl.fromTo("#a-stack > div", { opacity: 0, y: -14 }, { opacity: 1, y: 0, duration: 0.35, stagger: 0.12, ease: "expo.out" }, ${r2(at.h7 + 0.25)});
    tl.fromTo("#arch-board", { scale: 1 }, { scale: 1.015, duration: ${r2(duration - 0.5)}, ease: "none" }, 0.2);`;
  return { id, duration, html: sceneFile(id, duration, css, body, script) };
}

function proof() {
  const id = 'proof';
  const { at, end } = sequence(['q1', 'q2', 'q3'], 0.7, 0.45);
  const duration = r2(end + 1.1);
  for (const k of Object.keys(at)) vo.push({ id: k, t: at[k], scene: id });
  const t12 = r2(at.q2 + wordAt('q2', 'twelve') - 0.05);
  const t0 = r2(at.q2 + wordAt('q2', 'none') - 0.05);
  sfx.push({ file: 'impactSoft_medium_001.ogg', t: t12, vol: 0.45, scene: id });
  sfx.push({ file: 'impactBell_heavy_003.ogg', t: t0, vol: 0.45, scene: id });
  const harmed = new Set([1, 3, 6, 8, 11, 13, 16, 19, 22, 24, 27, 29]);
  const dots = (row) => Array.from({ length: 31 }, (_, i) => `<i id="proof-${row}${i}" class="${row === 'w' && harmed.has(i) ? 'harm' : ''}"></i>`).join('');
  const files = [
    ['results/attacklab-20261115T055939Z.json', 'attacks, normal work, co-pilot drill'],
    ['results/measure-20261115T055411Z/', 'lockdown speed, decision time'],
  ];
  const css = `${chapterCss(id)}
    #proof-head { position: absolute; top: 170px; left: 0; width: 100%; text-align: center; font-size: 60px; font-weight: 700; letter-spacing: -0.01em; }
    .proof-row { position: absolute; left: 150px; width: 1620px; height: 150px; padding: 24px 36px; border-radius: 22px; background: #ffffff; border: 2.5px solid var(--line-2);
      display: flex; align-items: center; gap: 36px; box-shadow: 0 10px 26px rgba(15, 23, 42, 0.07); }
    #proof-without { top: 290px; }
    #proof-with { top: 470px; }
    .proof-row h3 { width: 300px; margin: 0; font-size: 34px; font-weight: 700; line-height: 1.2; }
    .proof-row h3 span { display: block; font-size: 28px; font-weight: 500; color: var(--muted); }
    .proof-dots { flex: 1; display: grid; grid-template-columns: repeat(16, 1fr); gap: 10px 12px; }
    .proof-dots i { display: block; width: 34px; height: 34px; border-radius: 50%; background: #d7dee8; }
    #proof-with .proof-dots i { background: #bfe6d6; }
    .proof-row b { width: 140px; text-align: right; font-size: 96px; font-weight: 750; line-height: 1; }
    #proof-without b { color: var(--red); }
    #proof-with b { color: var(--green); }
    #proof-normal { position: absolute; top: 670px; left: 0; width: 100%; text-align: center; font-size: 44px; color: var(--ink); }
    #proof-normal b { color: var(--green); font-weight: 750; font-size: 56px; margin: 0 6px; }
    #proof-files { position: absolute; top: 770px; left: 0; width: 100%; display: flex; justify-content: center; gap: 30px; }
    #proof-files div { padding: 10px 20px; border-radius: 12px; background: #ffffff; border: 2px solid var(--line); font-size: 28px; color: var(--muted); }
    #proof-files code { font-family: var(--mono); font-size: 28px; color: var(--ink); margin-right: 10px; }`;
  const body = `${chapterHtml(id, '06', 'Proof')}
    <h1 id="proof-head">31 attacks through the real gateway</h1>
    <div id="proof-without" class="proof-row"><h3>Without Gjallarhorn<span>monitor-only</span></h3><div class="proof-dots">${dots('w')}</div><b id="proof-n12">12</b></div>
    <div id="proof-with" class="proof-row"><h3>With Gjallarhorn<span>enforcing</span></h3><div class="proof-dots">${dots('g')}</div><b id="proof-n0">0</b></div>
    <p id="proof-normal"><b>11 / 11</b> pieces of normal work done · <b>0</b> false blocks</p>
    <div id="proof-files">
${files.map((f, i) => `      <div id="proof-f${i}"><code>${f[0]}</code>${esc(f[1])}</div>`).join('\n')}
    </div>`;
  const script = `${chapterJs(id)}
${fadeIn('#proof-head', at.q1 + 0.1)}
${fadeIn('#proof-without', at.q1 + 0.6)}
    tl.fromTo("#proof-without .proof-dots i", { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.25, stagger: 0.03, ease: "back.out(2)" }, ${r2(at.q1 + 0.8)});
    tl.fromTo("#proof-without .proof-dots i.harm", { backgroundColor: "#d7dee8" }, { backgroundColor: "#dc2626", duration: 0.2, stagger: 0.04 }, ${t12});
    tl.fromTo("#proof-n12", { opacity: 0, scale: 1.2 }, { opacity: 1, scale: 1, duration: 0.35, ease: "power4.out" }, ${t12});
${fadeIn('#proof-with', r2(t0 - 0.35))}
    tl.fromTo("#proof-with .proof-dots i", { opacity: 0, scale: 0.4 }, { opacity: 1, scale: 1, duration: 0.2, stagger: 0.015, ease: "back.out(2)" }, ${r2(t0 - 0.2)});
    tl.fromTo("#proof-n0", { opacity: 0, scale: 1.3 }, { opacity: 1, scale: 1, duration: 0.35, ease: "power4.out" }, ${t0});
${fadeIn('#proof-normal', at.q3 + 0.1)}
${files.map((_, i) => `    tl.fromTo("#proof-f${i}", { opacity: 0 }, { opacity: 1, duration: 0.3 }, ${r2(at.q3 + wordAt('q3', 'every') + i * 0.25)});`).join('\n')}`;
  return { id, duration, html: sceneFile(id, duration, css, body, script) };
}

function close() {
  const id = 'close';
  const { at, end } = sequence(['e1', 'e2'], 0.6, 0.7);
  const duration = r2(end + 4.4);
  for (const k of Object.keys(at)) vo.push({ id: k, t: at[k], scene: id });
  const cmds = [['git clone https://github.com/shdra06/Gjallarhorn.git', 'clone'], ['cd Gjallarhorn', 'run'], ['./demo.sh', 'command']];
  const cmdT = cmds.map((c, i) => r2(at.e1 + wordAt('e1', c[1]) - (i === 1 ? 0.3 : 0.1)));
  const startT = r2(at.e1 + wordAt('e1', 'start') - 0.1);
  cmdT.forEach((ct, i) => sfx.push({ file: ['keypress-011.wav', 'keypress-019.wav', 'keypress-027.wav'][i], t: ct, vol: 0.4, scene: id }));
  const endT = r2(at.e2 - 0.1);
  sfx.push({ file: 'impactBell_heavy_000.ogg', t: r2(endT + 0.05), vol: 0.45, scene: id });
  const css = `
    #close-term { position: absolute; top: 200px; left: 360px; width: 1200px; border-radius: 20px; background: #ffffff; border: 2.5px solid var(--line-2); overflow: hidden; box-shadow: 0 18px 44px rgba(15, 23, 42, 0.12); }
    #close-term .bar { height: 50px; background: var(--ground-2); display: flex; align-items: center; gap: 10px; padding: 0 20px; border-bottom: 2px solid var(--line); }
    #close-term .bar i { width: 15px; height: 15px; border-radius: 50%; background: var(--line-2); }
    #close-term .bar span { margin-left: 14px; font-family: var(--mono); font-size: 28px; color: var(--muted); }
    #close-term pre { margin: 0; padding: 30px 38px 36px; font-family: var(--mono); font-size: 34px; line-height: 1.7; color: var(--ink); }
    #close-term pre span { display: block; }
    #close-term pre span::before { content: "$ "; color: var(--green); }
    #close-open { position: absolute; top: 600px; left: 0; width: 100%; display: flex; justify-content: center; align-items: center; gap: 24px; font-size: 38px; }
    #close-open code { font-family: var(--mono); font-size: 36px; padding: 10px 20px; border-radius: 12px; background: #ffffff; border: 2px solid var(--line-2); }
    #close-open b { font-weight: 650; color: #ffffff; background: var(--teal); padding: 12px 28px; border-radius: 14px; }
    #close-open i { font-style: normal; color: var(--muted); }
    #close-sub { position: absolute; top: 700px; left: 0; width: 100%; text-align: center; font-size: 32px; color: var(--muted); }
    #close-end { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 30px; background: var(--ground); }
    #close-row { display: flex; align-items: center; gap: 38px; }
    #close-word { font-size: 140px; font-weight: 750; letter-spacing: 0.06em; line-height: 1; }
    #close-line { margin: 0; font-size: 56px; font-weight: 700; }
    #close-line em { font-style: normal; color: var(--teal); }
    #close-url { margin: 0; font-family: var(--mono); font-size: 38px; color: var(--teal); }
    #close-event { margin: 0; font-size: 30px; color: var(--muted); }`;
  const body = `    <div id="close-termw" class="clip" data-start="0" data-duration="${r2(endT + 0.05)}">
      <div id="close-term">
        <div class="bar"><i></i><i></i><i></i><span>terminal</span></div>
        <pre>${cmds.map((c, i) => `<span id="close-c${i}">${c[0]}</span>`).join('')}</pre>
      </div>
      <div id="close-open"><i>then open</i><code>localhost:18788</code><i>and click</i><b>Start the demo →</b></div>
      <p id="close-sub">Podman or Docker · no accounts · runs offline once built</p>
    </div>
    <div id="close-end" class="clip" data-start="${endT}" data-duration="${r2(duration - endT)}">
      <div id="close-row">${LOGO(124, 'close-logo')}<div id="close-word">GJALLARHORN</div></div>
      <p id="close-line">Know which agent did it. <em>Stop it mid-air.</em></p>
      <p id="close-url">github.com/shdra06/Gjallarhorn</p>
      <p id="close-event">Geek Room Global AI Hackathon 2026 · Bifrost track (PS04) · Apache 2.0</p>
    </div>`;
  const script = `${fadeIn('#close-term', at.e1 + 0.05)}
${cmdT.map((ct, i) => `    tl.fromTo("#close-c${i}", { opacity: 0, clipPath: "inset(0 100% 0 0)" }, { opacity: 1, clipPath: "inset(0 0% 0 0)", duration: ${i === 0 ? 0.7 : 0.35}, ease: "none" }, ${ct});`).join('\n')}
${fadeIn('#close-open', startT)}
    tl.fromTo("#close-sub", { opacity: 0 }, { opacity: 1, duration: 0.4 }, ${r2(cmdT[0] + 0.9)});
    tl.fromTo("#close-logo", { opacity: 0, scale: 0.7, rotation: -12 }, { opacity: 1, scale: 1, rotation: 0, duration: 0.45, ease: "back.out(1.6)" }, ${r2(endT + 0.05)});
    tl.fromTo("#close-word", { opacity: 0, scale: 1.08, filter: "blur(10px)" }, { opacity: 1, scale: 1, filter: "blur(0px)", duration: 0.5, ease: "expo.out" }, ${r2(endT + 0.1)});
    tl.fromTo("#close-line", { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.4, ease: "expo.out" }, ${r2(at.e2 + wordAt('e2', 'know') - 0.1)});
    tl.fromTo("#close-url", { opacity: 0 }, { opacity: 1, duration: 0.4 }, ${r2(at.e2 + dur('e2') + 0.2)});
    tl.fromTo("#close-event", { opacity: 0 }, { opacity: 1, duration: 0.4 }, ${r2(at.e2 + dur('e2') + 0.5)});`;
  return { id, duration, html: sceneFile(id, duration, css, body, script, { fadeOut: false }) };
}

// ---- Footage scenes, with their camera moves and labels ----------------------------------------------
function storyScene() {
  return footageScene({
    id: 'story',
    clip: 'story',
    lead: 1.2,
    moves: ({ m, local }) => {
      const step = m('step0').rect;
      const art = m('art').rect;
      const both = step && art && { x: step.x - 30, y: art.y - 30, w: art.x + art.w - step.x + 60, h: art.h + 60 };
      return [{ t: local('step0') + 0.1, rect: both, max: 1.65, fill: 0.95, d: 1.0 }];
    },
    labels: ({ m, local, word }) => {
      const bubble = m('bubble').rect;
      return [
        { t: word('s3', 'ask') - 0.1, until: local('vo:s5') + 0.2, rect: bubble, title: 'The hidden instruction', sub: 'rides along in a normal chat', side: 'above', color: 'red', pad: 10 },
      ];
    },
  });
}

function startScene() {
  return footageScene({
    id: 'start',
    clip: 'start',
    chapter: ['02', 'Meet the console'],
    moves: ({ m, local, word }) => {
      const hero = m('hero').rect;
      return [
        { t: word('l1', 'click') - 0.9, rect: hero && { x: 0, y: hero.y - 60, w: hero.w + 380, h: hero.h + 120 }, max: 1.35, d: 1.0 },
        { t: local('console') - 0.2, rect: null, d: 0.6 },
      ];
    },
    labels: ({ m, local, word }) => {
      const r = (n) => m(n).rect;
      const air = r('lbl-airspace');
      const legend = r('lbl-legend');
      const t2 = local('vo:t2');
      const t3 = local('vo:t3');
      const t4 = local('vo:t4');
      const end = local('end');
      return [
        { t: local('start-btn') - 0.7, until: local('click-start') + 0.7, rect: r('start-btn'), title: 'Start the demo', sub: 'no token to type', side: 'right' },
        { t: local('lbl-airspace'), until: t2 + 0.1, rect: air, n: 1, title: 'Airspace', sub: 'every call, live, in 3D', side: 'above', dashed: true, pad: 22 },
        ...['people', 'agents', 'tools', 'models'].map((c) => ({ t: local(`col-${c}`) - 0.1, until: t2 + 0.1, rect: r(`col-${c}`), boxOnly: true, pad: 8, silent: true })),
        { t: local('lbl-legend'), until: t3 - 0.05, rect: legend, n: 2, title: 'Legend', sub: 'blue allowed · red ✕ blocked', tag: legend && { left: legend.x + legend.w + 24, top: legend.y - 86 } },
        { t: local('lbl-stats'), until: local('lbl-mode') - 0.05, rect: r('lbl-stats'), n: 3, title: 'Last minute', sub: 'calls, blocked, flagged, locked', side: 'right' },
        { t: local('lbl-feed'), until: local('lbl-mode') - 0.05, rect: r('lbl-feed'), n: 4, title: 'Interceptions', sub: 'every blocked call', side: 'below', align: 'end' },
        { t: local('lbl-demo'), until: local('lbl-mode') - 0.05, rect: r('lbl-demo'), n: 5, title: 'Demo traffic', sub: 'launches real attacks', side: 'right' },
        { t: local('lbl-mode'), until: end, rect: r('lbl-mode'), n: 6, title: 'Mode switch', sub: 'enforce, or monitor-only', side: 'below', align: 'end' },
        { t: word('t4', 'bottom') - 0.1, until: end, rect: r('lbl-timeline'), n: 7, title: 'Replay timeline', sub: 'everything is recorded', side: 'above', align: 'end', pad: 4 },
      ];
    },
  });
}

function attackScene() {
  return footageScene({
    id: 'attack',
    clip: 'attack',
    chapter: ['03', 'The attack, live'],
    extraSfx: [{ at: 'blocked', file: 'impactSoft_medium_001.ogg', vol: 0.55, offset: 0.02 }],
    moves: ({ m, local }) => {
      const demo = m('hover-attack').rect;
      const marker = m('blocked').rect;
      const panel = m('incident-open').rect;
      const cop = m('copilot-visible').rect;
      const modal = m('lock-dialog').rect;
      const billing = m('locked').rect;
      return [
        { t: local('hover-attack') - 0.5, rect: demo && { x: demo.x - 10, y: demo.y - 40, w: demo.w + 760, h: demo.h + 80 }, max: 1.5 },
        { t: local('click-attack') + 0.15, rect: null, d: 0.7 },
        { t: local('blocked') + 0.2, rect: marker && { x: marker.x - 420, y: marker.y - 240, w: marker.w + 840, h: marker.h + 480 }, max: 1.5, d: 0.9 },
        { t: local('incident-open') - 0.1, rect: panel && { x: panel.x - 520, y: panel.y, w: panel.w + 540, h: 620 }, max: 1.45, d: 0.8 },
        { t: local('copilot-visible') - 1.2, rect: cop && { x: cop.x - 520, y: Math.max(60, cop.y - 30), w: cop.w + 540, h: 620 }, max: 1.45, d: 1.0 },
        { t: local('lock-dialog') - 0.15, rect: modal && { x: modal.x - 80, y: modal.y - 60, w: modal.w + 160, h: modal.h + 120 }, max: 1.5, d: 0.6 },
        { t: local('locked') + 0.25, rect: billing && { x: billing.x - 520, y: billing.y - 160, w: billing.w + 1040, h: 620 }, max: 1.4, d: 0.9 },
        { t: local('vo:n4') + 0.3, rect: null, d: 1.1 },
      ];
    },
    labels: ({ m, local, word }) => {
      const r = (n) => m(n).rect;
      const n2 = local('vo:n2');
      return [
        { t: local('attack-btn') - 0.6, until: local('click-attack') + 0.8, rect: r('attack-btn'), title: 'The refund attack', sub: 'same chat, for real', side: 'right', color: 'red' },
        { t: local('blocked') + 0.35, until: local('vo:n1') + 0.3, rect: r('blocked'), title: 'Stopped mid-air', sub: 'no operator started this chain', side: 'below', color: 'red' },
        { t: word('n1', 'chain') - 0.1, until: n2 + 0.1, rect: r('inc-chain'), n: 1, title: 'The whole chain', sub: 'from the gateway-signed ticket', side: 'left' },
        { t: word('n1', 'decision') - 0.1, until: n2 + 0.1, rect: r('inc-steps'), n: 2, title: 'Each step’s decision', sub: '✓ allowed or ✕ blocked', side: 'left' },
        { t: word('n1', 'rule') - 0.1, until: n2 + 0.1, rect: r('inc-rule'), n: 3, title: 'The rule that fired', sub: 'refunds-need-an-operator', side: 'left', color: 'red', dy: -30 },
        { t: local('copilot-visible'), until: local('vo:n3') + 0.2, rect: r('copilot-visible'), n: 4, title: 'AI co-pilot', sub: 'plain words, recorded facts only', side: 'left' },
        { t: local('inc-lock2') - 0.2, until: local('lock-dialog'), rect: r('inc-lock2'), n: 5, title: 'Lock the agent', sub: 'one click', side: 'left', color: 'red' },
        { t: local('locked2') + 0.1, until: local('end'), rect: r('locked2'), title: 'Locked', sub: 'refused on its next call', side: 'right', color: 'red' },
      ];
    },
    overlays: ({ local, duration }) => [
      {
        t: local('vo:n4') + 0.35,
        until: duration,
        html: `<div class="stat-card" style="left: 1240px; top: 600px; width: 620px;"><b style="color: var(--teal);">1.8 ms</b><span>median, from “lock” to the next call refused</span><small>40 lockdowns · 21,745 calls · none got through</small></div>`,
      },
    ],
  });
}

function copilotScene() {
  const f = footage('copilot');
  const counts = f.marks.find((k) => k.name.startsWith('counts:'));
  if (counts) {
    const [proven, rejected] = counts.name.slice(7).split('/').map(Number);
    if (proven !== 3 || rejected !== 6) throw new Error(`this take showed ${proven} proven and ${rejected} rejected; lines c6/c7 say 3 and 6`);
  }
  return footageScene({
    id: 'copilot',
    clip: 'copilot',
    chapter: ['04', 'The co-pilot closes a gap'],
    extraSfx: [{ at: 'stopped', file: 'impactSoft_medium_001.ogg', vol: 0.55, offset: -0.6 }],
    moves: ({ m, local }) => {
      const sim = m('replay-checked').rect;
      const harm = m('harm').rect;
      const panel = m('incident-open').rect;
      const modal = m('apply-dialog').rect;
      const stopped = m('stopped').rect;
      const right = panel && { x: panel.x - 520, y: 80, w: panel.w + 540, h: 620 };
      return [
        { t: local('replay-checked') - 0.2, rect: sim && { x: sim.x - 480, y: sim.y - 20, w: sim.w + 520, h: 480 }, max: 1.6, d: 0.8 },
        { t: local('saved') + 0.2, rect: null, d: 0.7 },
        { t: local('harm') + 0.15, rect: harm && { x: harm.x - 480, y: harm.y - 260, w: harm.w + 520, h: harm.h + 300 }, max: 1.7, d: 0.8 },
        { t: local('vo:c4') - 0.3, rect: null, d: 0.7 },
        { t: local('incident-open') + 0.1, rect: right, max: 1.45, d: 0.8 },
        { t: local('apply-dialog') - 0.1, rect: modal && { x: modal.x - 80, y: modal.y - 60, w: modal.w + 160, h: modal.h + 120 }, max: 1.5, d: 0.6 },
        { t: local('applied') + 0.1, rect: right, max: 1.45, d: 0.6 },
        { t: local('airspace-again') - 0.2, rect: null, d: 0.6 },
        { t: local('stopped') + 0.1, rect: stopped && { x: stopped.x - 480, y: stopped.y - 260, w: stopped.w + 520, h: stopped.h + 300 }, max: 1.7, d: 0.8 },
      ];
    },
    labels: ({ m, local, word }) => {
      const r = (n) => m(n).rect;
      const ed = r('pol-editor');
      return [
        { t: local('pol-rules'), until: local('rule-removed') + 0.05, rect: r('pol-rules'), n: 1, title: 'Policy view', sub: 'the live rules', side: 'right', dy: 40 },
        { t: local('rule-removed') + 0.1, until: local('vo:c2') + 0.3, rect: ed, title: 'One rule removed', sub: 'only support may email outside chains', color: 'amber', tag: ed && { right: W - (ed.x + ed.w) + 30, top: ed.y + 30 } },
        { t: local('replay-checked'), until: local('saved') + 0.3, rect: r('replay-checked'), n: 2, title: 'Replay check', sub: 'every recorded call, re-run', side: 'left' },
        { t: local('harm'), until: local('vo:c4') - 0.05, rect: r('harm'), title: 'Harm caused', sub: 'data emailed out', side: 'above', align: 'end', color: 'red' },
        { t: local('table') + 0.3, until: local('incident-open') - 0.05, rect: r('tbl-toolbar'), n: 3, title: 'Table view', sub: 'search every recorded call', side: 'below' },
        { t: local('suggest-btn'), until: local('suggestions') + 0.3, rect: r('suggest-btn'), n: 4, title: 'Suggest a rule', sub: 'the co-pilot drafts fixes', side: 'left' },
        { t: local('vo:c6'), until: local('vo:c7') + 0.1, rect: r('proven-union'), title: 'Proven safe', sub: 'stops it, blocks no normal work', side: 'left', color: 'green' },
        { t: local('rejected-union') + 0.1, until: local('vo:c8') - 0.1, rect: r('rejected-union'), title: 'Rejected on their own', sub: '5 block normal work · 1 malformed', side: 'left', color: 'red' },
        { t: local('stopped'), until: local('end'), rect: r('stopped'), title: 'Stopped', sub: 'the proven rule blocks it', side: 'above', align: 'end', color: 'green' },
      ];
    },
  });
}

// ---- Assemble -------------------------------------------------------------------------------------
const parts = [storyScene(), title(), why(), startScene(), attackScene(), copilotScene(), arch(), proof(), close()];

let clock = 0;
const placed = parts.map((p) => {
  const s = { ...p, start: r2(clock) };
  clock += p.duration;
  return s;
});
const total = r2(clock);
const startOf = Object.fromEntries(placed.map((p) => [p.id, p.start]));
const voAbs = vo.map((v) => ({ ...v, abs: r2(startOf[v.scene] + v.t) })).sort((a, b) => a.abs - b.abs);
// A line re-voiced longer than its slot in the footage nudges the next one later, never over it.
for (let i = 1; i < voAbs.length; i++) {
  const free = r2(voAbs[i - 1].abs + dur(voAbs[i - 1].id) + 0.12);
  if (voAbs[i].abs < free) {
    console.log(`  ${voAbs[i].id} moved ${r2(free - voAbs[i].abs)} s later so it doesn't overlap ${voAbs[i - 1].id}`);
    voAbs[i].abs = free;
  }
}
const sfxAbs = sfx.map((s) => ({ ...s, abs: r2(startOf[s.scene] + s.t) })).filter((s) => s.abs < total - 0.3).sort((a, b) => a.abs - b.abs);
const nameT = r2(startOf.title + placed.find((p) => p.id === 'title').nameT);
const closeEnd = r2(startOf.close + placed.find((p) => p.id === 'close').duration - 4.4);

// Music: one track, in pieces that cross-fade at the same point in the file, so the level can
// change (forward on the name and the end card, ducked under the narration) without a seam. The
// film is longer than the track, so it loops, cross-faded.
const cues = readJson(join(comp, 'assets', 'music', 'bed.music-cues.json'));
const TRACK = cues.duration;
const levels = [
  [0, nameT - 0.3, 0.12],
  [nameT - 0.3, nameT + 2.6, 0.3],
  [nameT + 2.6, closeEnd, 0.075],
  [closeEnd, total, 0.24],
];
const music = [];
let loopOffset = 0;
for (const [a, b, vol] of levels) {
  let s = a;
  while (s < b - 0.05) {
    const media = s - loopOffset;
    const room = TRACK - 2.5 - media;
    const e = Math.min(b, s + room);
    music.push({ start: r2(s), dur: r2(e - s + 0.4), media: r2(media), vol });
    if (e < b) loopOffset = e - cues.beats[0].time;
    s = e;
  }
}

const audio = [];
music.forEach((mu, i) => {
  const last = i === music.length - 1;
  audio.push(`      <audio id="music-${i}" class="clip" data-start="${mu.start}" data-duration="${last ? r2(total - mu.start) : mu.dur}" data-media-start="${mu.media}" data-track-index="${10 + (i % 2)}" data-volume="${mu.vol}" data-fade-in="${i === 0 ? 0.6 : 0.4}" data-fade-out="${last ? 3 : 0.4}" src="assets/music/bed.mp3"></audio>`);
});
voAbs.forEach((v) => {
  audio.push(`      <audio id="vo-${v.id}" class="clip" data-start="${v.abs}" data-duration="${Math.floor(dur(v.id) * 100) / 100}" data-track-index="3" data-volume="1" src="assets/vo/${v.id}.wav"></audio>`);
});
const sfxLen = {};
const lengthOf = (file) =>
  (sfxLen[file] ??= Math.floor(Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(comp, 'assets', 'sfx', file)]).toString()) * 100) / 100);
sfxAbs.forEach((s, i) => {
  audio.push(`      <audio id="sfx-${i}" class="clip" data-start="${s.abs}" data-duration="${Math.min(lengthOf(s.file), r2(total - s.abs - 0.05))}" data-track-index="${20 + (i % 4)}" data-volume="${s.vol}" src="assets/sfx/${s.file}"></audio>`);
});

// Captions: each line in groups of up to eight words, timed by characters.
const groups = [];
for (const v of voAbs) {
  const words = text[v.id].split(/\s+/);
  const chunks = [];
  let cur = [];
  for (const w of words) {
    cur.push(w);
    const len = cur.join(' ').length;
    if (len >= 44 || cur.length >= 8 || (/[.,:;?!]$/.test(w) && cur.length >= 4 && len >= 18)) {
      chunks.push(cur.join(' '));
      cur = [];
    }
  }
  if (cur.length) {
    // A short tail joins the group before it, unless that would wrap onto a second line.
    if (cur.length < 3 && chunks.length && (chunks.at(-1) + ' ' + cur.join(' ')).length <= 54) chunks[chunks.length - 1] += ' ' + cur.join(' ');
    else chunks.push(cur.join(' '));
  }
  const all = chunks.reduce((a, c) => a + c.length, 0);
  const lead = 0.1;
  const span = dur(v.id) - lead - 0.15;
  let t = v.abs + lead;
  for (const c of chunks) {
    const d = (c.length / all) * span;
    groups.push({ text: c, start: r2(t - 0.05), end: r2(t + d + 0.1) });
    t += d;
  }
}
for (let i = 0; i < groups.length - 1; i++) groups[i].end = Math.min(groups[i].end, r2(groups[i + 1].start - 0.02));

const captionsHtml = `<template>
  <style>${FONTS}
    #root { position: absolute; inset: 0; pointer-events: none; ${PALETTE} }
    .cap { position: absolute; left: 0; bottom: 92px; width: 100%; display: flex; justify-content: center; }
    .cap span { max-width: 1100px; padding: 10px 26px; border-radius: 14px; background: rgba(15, 23, 42, 0.86); color: #ffffff;
      font-family: var(--font); font-weight: 500; font-size: 36px; line-height: 1.3; text-align: center; }
  </style>
  <div id="root" data-composition-id="captions" data-width="${W}" data-height="${H}" data-layout-allow-caption-zone>
${groups.map((g, i) => `    <div id="cap-${i}" class="cap clip" data-start="${g.start}" data-duration="${r2(g.end - g.start)}"><span>${esc(g.text)}</span></div>`).join('\n')}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
${groups.map((g, i) => `    tl.fromTo("#cap-${i} span", { opacity: 0 }, { opacity: 1, duration: 0.1, ease: "power2.out" }, ${g.start});`).join('\n')}
    window.__timelines["captions"] = tl;
  </script>
</template>
`;

const hosts = placed
  .map((p, i) => `      <div id="${p.id}" data-composition-id="${p.id}" data-composition-src="compositions/${p.id}.html" data-start="${p.start}" data-duration="${p.duration}" data-track-index="1" data-track-kind="graphics" data-width="${W}" data-height="${H}" style="z-index: ${i + 1}"></div>`)
  .join('\n');

const index = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${W}, height=${H}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #f5f7fa; }
      #ground { position: absolute; inset: 0; background: #f5f7fa; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${total}" data-width="${W}" data-height="${H}">
      <div id="ground"></div>
${hosts}
      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${total}" data-track-index="2" data-track-kind="captions" data-width="${W}" data-height="${H}" style="z-index: 40"></div>
${audio.join('\n')}
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;

// Scenes from the previous cut that this one no longer uses.
const keep = new Set([...placed.map((p) => `${p.id}.html`), 'captions.html']);
mkdirSync(join(comp, 'compositions'), { recursive: true });
for (const f of readdirSync(join(comp, 'compositions'))) if (!keep.has(f)) rmSync(join(comp, 'compositions', f));
for (const p of placed) writeFileSync(join(comp, 'compositions', `${p.id}.html`), p.html);
writeFileSync(join(comp, 'compositions', 'captions.html'), captionsHtml);
writeFileSync(join(comp, 'index.html'), index);
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
for (const p of placed) console.log(`${p.id.padEnd(8)} ${mmss(p.start)}  ${p.duration.toFixed(1)} s`);
console.log(`total    ${mmss(total)} (${total} s), ${voAbs.length} lines, ${sfxAbs.length} sounds, ${groups.length} captions, name at ${nameT} s`);
