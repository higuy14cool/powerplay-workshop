/* Turns "cut the first two seconds and make it black and white" into an edit plan.
   A small local planner keeps editing working when the AI is unreachable. */
(function () {
  const SYSTEM = `You edit video clips for POWERPLAY, a game studio. Reply with JSON only, no prose and no code fences.
Shape:
{"title":"short title","keep":[{"from":0,"to":4.5}],"speed":1,"filter":{"brightness":1,"contrast":1,"saturate":1,"grayscale":0,"blur":0},"vignette":true,"label":"","captions":[{"text":"on-screen words","from":0,"to":2.5}],"fadeIn":0.4,"fadeOut":0.5,"mute":false}
Rules:
- "keep" lists the parts of the SOURCE clip to use, in order, in seconds from the start of the clip. Use the clip length given; never go past it. One entry means no cutting.
- "speed" 0.25 to 3. "filter" values 0.2 to 2.5 for brightness and contrast, 0 to 3 for saturate, grayscale 0 to 1.
- "captions" are timed in the FINISHED video, starting at 0, and last 1.5 to 4 seconds each. Write short lines, at most 8 words. Use them only when asked for words on the screen; otherwise an empty list.
- "label" is a tiny corner brand, at most 2 words. Leave it empty unless asked.
- Keep the edit small and faithful to the request: change only what was asked, keep the rest of the clip intact.`;

  const tidy = (t, max) => String(t || "").replace(/\s+/g, " ").trim().slice(0, max);

  function parseJson(text) {
    const raw = String(text || "").replace(/```json/gi, "```").replace(/```/g, "").trim();
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch (err) {
      return null;
    }
  }

  function quoted(text) {
    const m = String(text || "").match(/["“'']([^"”'']{2,60})["”'']/);
    return m ? tidy(m[1], 60) : "";
  }

  /* Offline: keep the whole clip, tidy the edges, and honour a title in quotes. */
  function fallback(ask, meta) {
    const seconds = Math.max(0.5, Number(meta && meta.duration) || 10);
    const words = quoted(ask);
    const plan = {
      title: words || tidy(ask, 50) || "Edited clip",
      keep: [{ from: 0, to: seconds }],
      speed: 1,
      filter: {},
      vignette: true,
      label: "",
      captions: words ? [{ text: words, from: 0.4, to: Math.min(seconds, 4.4) }] : [],
      fadeIn: 0.4,
      fadeOut: 0.5,
      mute: false,
    };
    const wantsSlow = /\b(slow|slower|slow motion|slowmo)\b/i.test(ask);
    const wantsFast = /\b(fast|faster|speed up|speed it up)\b/i.test(ask);
    if (wantsSlow) plan.speed = 0.6;
    if (wantsFast) plan.speed = 1.6;
    if (/\bblack and white|black & white|grayscale|greyscale|mono(chrome)?\b/i.test(ask)) plan.filter.grayscale = 1;
    if (/\b(no sound|mute|silent|remove (the )?audio)\b/i.test(ask)) plan.mute = true;
    if (!plan.captions.length) {
      const said = ask.match(/\bsays?\s+(?:that\s+)?["“']?([^"”'\n]{1,40})["”']?\s*$/i);
      if (said && said[1]) plan.captions.push({ text: said[1].trim(), from: 0.4, to: Math.min(seconds, 4.4) });
    }
    const cutFirst = ask.match(/\b(?:cut|trim|chop|remove)\b[^.]*?\b(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b/i);
    if (cutFirst) {
      const n = Math.min(Number(cutFirst[1]), Math.max(0, seconds - 0.5));
      if (n > 0) plan.keep = [{ from: n, to: seconds }];
    }
    if (!cutFirst && /\b(shorten|shorter|make it short)\b/i.test(ask)) plan.speed = 1.5;
    return window.PowerplayVideoEdit ? window.PowerplayVideoEdit.cleanPlan(plan, { duration: seconds }) : plan;
  }

  async function build(ask, meta) {
    const info = meta || {};
    const ai = window.PowerplayAI;
    const duration = Number(info.duration) || 0;
    if (!ai || !ai.ask) return { plan: fallback(ask, info), engine: "local", offline: true };
    const brief = `${tidy(ask, 400)}

The clip is ${duration.toFixed(1)} seconds long and ${info.width || "?"}x${info.height || "?"} pixels.${
      info.hasAudio ? "" : " It has no sound."
    }`;
    try {
      const out = await ai.ask({
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: brief },
        ],
        temperature: 0.3,
        maxTokens: 700,
        timeoutMs: 45000,
      });
      const data = parseJson(out.text);
      if (!data || typeof data !== "object") throw new Error("no plan");
      const clean = window.PowerplayVideoEdit
        ? window.PowerplayVideoEdit.cleanPlan(data, { duration })
        : data;
      if (!clean.keep || !clean.keep.length) throw new Error("no cuts");
      return { plan: clean, engine: out.engine || "AI" };
    } catch (err) {
      return { plan: fallback(ask, info), engine: "local", offline: true };
    }
  }

  window.PowerplayVideoEditAI = { build, fallback, parseJson, SYSTEM };
})();
