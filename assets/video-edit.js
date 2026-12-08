/* Edits a video the worker sent: the AI writes a plan (which seconds to keep, speed,
   colour grade, captions, fades), and this file plays those cuts through a canvas and
   records the result. Everything happens in the browser — the clip never leaves the tab. */
(function () {
  const W = 1280;
  const H = 720;
  const FPS = 30;

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

  function pickMime() {
    const wanted = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm;codecs=vp9",
      "video/webm",
    ];
    if (!window.MediaRecorder) return "";
    for (const type of wanted) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return "";
  }

  function supported() {
    return !!(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream);
  }

  /* A phone clip or a browser recording can report no length until the player is
     asked to seek past the end; asking once makes the real length appear. */
  function knownDuration(el) {
    if (Number.isFinite(el.duration) && el.duration > 0) return Promise.resolve(el.duration);
    return new Promise((resolve) => {
      let done = false;
      const check = () => {
        if (Number.isFinite(el.duration) && el.duration > 0) finish();
      };
      const finish = () => {
        if (done) return;
        done = true;
        el.removeEventListener("durationchange", check);
        resolve(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0);
      };
      el.addEventListener("durationchange", check);
      try {
        el.currentTime = 1e101;
      } catch (err) {
        /* it reports nothing at all */
      }
      setTimeout(finish, 2500);
    });
  }

  function loadVideo(blob) {
    return new Promise((resolve, reject) => {
      const el = document.createElement("video");
      el.playsInline = true;
      el.preload = "auto";
      el.crossOrigin = "anonymous";
      el.src = URL.createObjectURL(blob);
      const fail = () => reject(new Error("This video cannot be opened in this browser."));
      el.addEventListener("error", fail, { once: true });
      el.addEventListener(
        "loadedmetadata",
        async () => {
          if (!el.videoWidth) return fail();
          await knownDuration(el);
          resolve(el);
        },
        { once: true }
      );
    });
  }

  /* The plan in a shape the renderer can trust, whatever the AI sent back. */
  function cleanPlan(raw, meta) {
    const duration = Math.max(0.2, num(meta && meta.duration, 0) || 1);
    const src = raw && typeof raw === "object" ? raw : {};
    let keep = Array.isArray(src.keep) ? src.keep : [];
    if (!keep.length && src.trim && typeof src.trim === "object") {
      keep = [{ from: num(src.trim.start, 0), to: num(src.trim.end, duration) }];
    }
    if (!keep.length) keep = [{ from: 0, to: duration }];
    keep = keep
      .map((seg) => {
        const from = clamp(num(seg && seg.from, 0), 0, duration);
        const to = clamp(num(seg && seg.to, duration), 0, duration);
        return { from: Math.min(from, to), to: Math.max(from, to) };
      })
      .filter((seg) => seg.to - seg.from > 0.15)
      .slice(0, 12);
    if (!keep.length) keep = [{ from: 0, to: duration }];

    const f = src.filter && typeof src.filter === "object" ? src.filter : {};
    const filter = {
      brightness: clamp(num(f.brightness, 1), 0.2, 2.5),
      contrast: clamp(num(f.contrast, 1), 0.2, 2.5),
      saturate: clamp(num(f.saturate, 1), 0, 3),
      blur: clamp(num(f.blur, 0), 0, 12),
      grayscale: clamp(num(f.grayscale, 0), 0, 1),
      sepia: clamp(num(f.sepia, 0), 0, 1),
      hue: clamp(num(f.hue, 0), -180, 180),
    };
    const captions = (Array.isArray(src.captions) ? src.captions : [])
      .map((c) => ({
        text: String((c && c.text) || "").replace(/\s+/g, " ").trim().slice(0, 110),
        from: Math.max(0, num(c && c.from, 0)),
        to: Math.max(0, num(c && c.to, 0)),
      }))
      .filter((c) => c.text && c.to - c.from > 0.2)
      .slice(0, 24);

    return {
      title: String((src.title || "Edited clip")).slice(0, 70),
      keep,
      speed: clamp(num(src.speed, 1), 0.25, 3),
      filter,
      vignette: src.vignette !== false,
      label: String(src.label || "").replace(/\s+/g, " ").slice(0, 24),
      captions,
      fadeIn: clamp(num(src.fadeIn, 0.4), 0, 3),
      fadeOut: clamp(num(src.fadeOut, 0.5), 0, 3),
      fit: src.fit === "cover" ? "cover" : "contain",
      mute: !!src.mute,
    };
  }

  function filterCss(f) {
    const parts = [];
    if (f.brightness !== 1) parts.push(`brightness(${f.brightness})`);
    if (f.contrast !== 1) parts.push(`contrast(${f.contrast})`);
    if (f.saturate !== 1) parts.push(`saturate(${f.saturate})`);
    if (f.blur) parts.push(`blur(${f.blur}px)`);
    if (f.grayscale) parts.push(`grayscale(${f.grayscale})`);
    if (f.sepia) parts.push(`sepia(${f.sepia})`);
    if (f.hue) parts.push(`hue-rotate(${f.hue}deg)`);
    return parts.join(" ") || "none";
  }

  function drawFrame(ctx, el, plan, elapsed, total, caption) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = "none";
    ctx.fillStyle = "#05070d";
    ctx.fillRect(0, 0, W, H);

    const vw = el.videoWidth || W;
    const vh = el.videoHeight || H;
    const scale =
      plan.fit === "cover" ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
    const dw = vw * scale;
    const dh = vh * scale;

    // a soft blurred copy fills the frame behind a letterboxed clip
    if (plan.fit !== "cover" && (dw < W - 1 || dh < H - 1)) {
      ctx.save();
      ctx.filter = "blur(28px) brightness(.55)";
      const pad = Math.max(W / vw, H / vh) * 1.08;
      ctx.drawImage(el, (W - vw * pad) / 2, (H - vh * pad) / 2, vw * pad, vh * pad);
      ctx.restore();
    }

    ctx.save();
    const css = plan.filter ? filterCss(plan.filter) : "none";
    if (css !== "none") ctx.filter = css;
    ctx.drawImage(el, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();

    if (plan.vignette) {
      const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.32, W / 2, H / 2, H * 0.88);
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(1, "rgba(0,0,0,.55)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    if (plan.label) {
      ctx.save();
      ctx.fillStyle = "rgba(12,16,24,.55)";
      ctx.fillRect(0, 0, plan.label.length * 11 + 44, 46);
      ctx.fillStyle = "rgba(255,255,255,.86)";
      ctx.font = '700 18px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = "left";
      ctx.fillText(plan.label, 22, 30);
      ctx.restore();
    }

    if (caption) {
      ctx.save();
      ctx.font = '600 38px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.textAlign = "center";
      const words = caption.split(" ");
      const lines = [];
      let line = "";
      words.forEach((w) => {
        const next = line ? line + " " + w : w;
        if (ctx.measureText(next).width > W - 240 && line) {
          lines.push(line);
          line = w;
        } else {
          line = next;
        }
      });
      if (line) lines.push(line);
      const shown = lines.slice(0, 3);
      const lh = 50;
      const boxH = shown.length * lh + 34;
      const top = H - 96 - boxH;
      ctx.fillStyle = "rgba(4,8,16,.66)";
      ctx.fillRect(90, top, W - 180, boxH);
      ctx.fillStyle = "#ffffff";
      shown.forEach((ln, i) => ctx.fillText(ln, W / 2, top + 46 + i * lh));
      ctx.restore();
    }

    if (elapsed < plan.fadeIn) {
      ctx.fillStyle = `rgba(0,0,0,${1 - elapsed / Math.max(plan.fadeIn, 0.01)})`;
      ctx.fillRect(0, 0, W, H);
    }
    const left = total - elapsed;
    if (plan.fadeOut && left < plan.fadeOut) {
      ctx.fillStyle = `rgba(0,0,0,${1 - Math.max(left, 0) / Math.max(plan.fadeOut, 0.01)})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  function captionAt(plan, t) {
    for (const c of plan.captions) {
      if (t >= c.from && t < c.to) return c.text;
    }
    return "";
  }

  /* Plays each kept cut through the canvas and records it together with the sound. */
  async function apply(blob, rawPlan, opts) {
    const o = opts || {};
    if (!supported()) throw new Error("This browser cannot edit video — try Chrome or Edge.");
    const el = await loadVideo(blob);
    const plan = cleanPlan(rawPlan, {
      duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 600,
      width: el.videoWidth,
      height: el.videoHeight,
    });
    const outSeconds =
      plan.keep.reduce((n, seg) => n + (seg.to - seg.from) / plan.speed, 0) || 1;

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    const stream = canvas.captureStream(FPS);
    let audioCtx = null;
    if (!plan.mute) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) {
          audioCtx = new Ctx();
          if (audioCtx.state === "suspended") await audioCtx.resume();
          const dest = audioCtx.createMediaStreamDestination();
          const srcNode = audioCtx.createMediaElementSource(el);
          const gain = audioCtx.createGain();
          gain.gain.value = 1;
          srcNode.connect(gain);
          gain.connect(dest);
          dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));
        }
      } catch (err) {
        audioCtx = null;
      }
    }

    const type = pickMime();
    const recorder = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 6000000 } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    const done = new Promise((resolve) => {
      recorder.onstop = () => resolve();
    });

    let cancelled = false;
    const api = {
      cancel: () => {
        cancelled = true;
      },
    };
    if (o.onControl) o.onControl(api);

    recorder.start(400);
    const startedAt = performance.now();
    // base = how many seconds of output the earlier cuts already covered
    let base = 0;

    // Leaving the tab stops animation frames and can pause the picture, which records
    // black. Hold the take until the screen is back, then carry on where it stopped.
    let paused = false;
    const onVisibility = () => {
      if (cancelled) return;
      try {
        if (document.hidden) {
          if (paused) return;
          paused = true;
          if (recorder.state === "recording") recorder.pause();
          el.pause();
          if (o.onPause) o.onPause(true);
          return;
        }
        if (!paused) return;
        paused = false;
        if (recorder.state === "paused") recorder.resume();
        if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
        el.play().catch(() => {});
        if (o.onPause) o.onPause(false);
      } catch (err) {
        /* a recorder that is closing cannot be held */
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    try {
      for (const seg of plan.keep) {
        if (cancelled) break;
        await new Promise((resolve) => {
          if (Math.abs(el.currentTime - seg.from) < 0.05) return resolve();
          const onSeek = () => resolve();
          el.addEventListener("seeked", onSeek, { once: true });
          el.currentTime = seg.from;
        });
        el.playbackRate = plan.speed;
        try {
          await el.play();
        } catch (err) {
          /* a blocked play still lets the frames below run */
        }
        while (!cancelled) {
          const t = el.currentTime;
          const local = base + (t - seg.from) / plan.speed;
          drawFrame(ctx, el, plan, local, outSeconds, captionAt(plan, local));
          if (o.onProgress) o.onProgress(Math.min(1, local / outSeconds), { elapsed: local, total: outSeconds });
          if (t >= seg.to - 0.03 || el.ended) break;
          await new Promise((r) => requestAnimationFrame(r));
        }
        el.pause();
        base += (seg.to - seg.from) / plan.speed;
      }
    } finally {
      document.removeEventListener("visibilitychange", onVisibility);
      try {
        el.pause();
      } catch (err) {
        /* the element may already be gone */
      }
      recorder.stop();
      await done;
      stream.getTracks().forEach((track) => track.stop());
      if (audioCtx) {
        try {
          await audioCtx.close();
        } catch (err) {
          /* already closed */
        }
      }
      try {
        URL.revokeObjectURL(el.src);
      } catch (err) {
        /* nothing to free */
      }
    }

    const seconds = Math.max(0.1, Math.round(outSeconds * 10) / 10);
    const took = Math.round((performance.now() - startedAt) / 100) / 10;
    if (cancelled) {
      return { cancelled: true, blob: null, url: "", size: 0, seconds, took, plan, cuts: plan.keep.length };
    }
    let out = new Blob(chunks, { type: (type || "video/webm").split(";")[0] });
    // a MediaRecorder file has no duration in its header, so the player cannot scrub it
    try {
      const VG = window.PowerplayVideoGen;
      if (VG && VG.patchDuration) {
        const patched = VG.patchDuration(new Uint8Array(await out.arrayBuffer()), seconds * 1000);
        if (patched) out = new Blob([patched], { type: out.type });
      }
    } catch (err) {
      /* a file without a duration still plays */
    }
    return {
      blob: out,
      url: URL.createObjectURL(out),
      size: out.size,
      type: out.type,
      seconds,
      took,
      muted: !audioCtx,
      plan,
      cuts: plan.keep.length,
      captions: plan.captions.length,
      width: W,
      height: H,
    };
  }

  window.PowerplayVideoEdit = { apply, cleanPlan, supported, supportedMime: pickMime, durationOf: knownDuration };
})();
