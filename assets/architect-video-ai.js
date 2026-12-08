/* Writes the storyboard for a generated video: the Architect's AI turns a request
   into scenes, and a local template keeps the feature working when the AI is down. */
(function () {
  const SYSTEM = `You write storyboards for short promotional videos for POWERPLAY, a game studio.
Reply with JSON only, no prose and no code fences, in exactly this shape:
{"title":"short title","scenes":[{"headline":"up to 6 words","sub":"up to 14 words","image":"what the camera sees","seconds":4}]}
Rules: 3 to 6 scenes. Each scene is a single idea. The first scene is the hook, the last is a closing call to action.
"image" is the most important field: a concrete, filmable description of the shot — who or what is in frame,
the place, the time of day, the light and the mood (for example "a striker mid-volley under stadium floodlights,
rain in the air, crowd blurred behind"). Never ask for text, letters, logos or signs in the image.
Write real, specific copy for the subject — never placeholders like "Scene 1" or "Lorem ipsum".`;

  function tidy(text, max) {
    return String(text || "").replace(/\s+/g, " ").trim().slice(0, max);
  }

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

  function scaleTo(board, totalSeconds) {
    if (!totalSeconds) return board;
    const sum = board.scenes.reduce((n, s) => n + (Number(s.seconds) || 4), 0) || 1;
    const factor = totalSeconds / sum;
    board.scenes.forEach((s) => {
      s.seconds = Math.max(1.5, Math.min(20, (Number(s.seconds) || 4) * factor));
    });
    return board;
  }

  /* Works with no network, no key and no AI: four honest scenes from the request. */
  function fallback(prompt) {
    const subject = tidy(prompt, 70) || "POWERPLAY";
    const titled = subject.charAt(0).toUpperCase() + subject.slice(1);
    const shot = (tail) => `${subject}, ${tail}`;
    return {
      title: titled,
      scenes: [
        { headline: titled, sub: "A POWERPLAY Studio video", seconds: 4, image: shot("hero shot, dramatic backlight, deep shadows") },
        { headline: "Made in the Architect", sub: "Ask for any idea and it becomes a video", seconds: 4, image: shot("close-up detail, shallow depth of field, warm rim light") },
        { headline: "Built by workers, shipped by admins", sub: "Every game in the library is made here", seconds: 4, image: shot("wide establishing shot at dusk, pin-sharp foreground") },
        { headline: "POWERPLAY", sub: "Your next game starts here", seconds: 3, image: shot("silhouette against a bright horizon, cinematic haze") },
      ],
    };
  }

  async function build(prompt, opts) {
    const o = opts || {};
    const ai = window.PowerplayAI;
    if (!ai || !ai.ask) return { board: scaleTo(fallback(prompt), o.seconds), engine: "local" };
    const ask =
      tidy(prompt, 400) +
      (o.seconds ? `\n\nMake the whole video about ${Math.round(o.seconds)} seconds long.` : "");
    try {
      const out = await ai.ask({
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: ask },
        ],
        temperature: 0.7,
        maxTokens: 900,
        timeoutMs: 60000,
      });
      const data = parseJson(out.text);
      const board = data && window.PowerplayVideoGen ? window.PowerplayVideoGen.cleanStoryboard(data, prompt) : null;
      if (!board || !board.scenes.length) throw new Error("no storyboard");
      if (o.seconds) scaleTo(board, o.seconds);
      return { board, engine: out.engine || "AI" };
    } catch (err) {
      return { board: scaleTo(fallback(prompt), o.seconds), engine: "local", offline: true };
    }
  }

  window.PowerplayVideoScript = { build, fallback, parseJson, scaleTo };
})();
