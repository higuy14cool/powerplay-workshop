/* Screen recording for the Architect: pick a tab, a window or the whole screen and
   it records until you stop — never longer than one hour. The file stays in this
   browser tab (there is no server to upload it to) and is downloaded when it ends. */
(function () {
  const MAX_SECONDS = 3600;
  let max = MAX_SECONDS;
  let state = null;

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && window.MediaRecorder);
  }

  function pickMime() {
    const types = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    for (const t of types) {
      try {
        if (MediaRecorder.isTypeSupported(t)) return t;
      } catch (err) {
        /* keep trying the next one */
      }
    }
    return "";
  }

  function elapsed() {
    return state ? Math.floor((Date.now() - state.startedAt) / 1000) : 0;
  }

  function tick() {
    if (!state) return;
    const secs = elapsed();
    if (state.opts && state.opts.onTick) state.opts.onTick(secs, max);
    if (secs >= max) stop("limit");
  }

  function finish() {
    const s = state;
    if (!s) return;
    state = null;
    clearInterval(s.timer);
    s.stream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(s.chunks, { type: s.mime || "video/webm" });
    const seconds = Math.max(1, Math.round((Date.now() - s.startedAt) / 1000));
    const meta = {
      blob,
      url: URL.createObjectURL(blob),
      size: blob.size,
      seconds,
      type: blob.type || "video/webm",
      reason: s.reason || "stopped",
    };
    if (s.opts && s.opts.onStop) s.opts.onStop(meta);
  }

  function stop(reason) {
    if (!state) return { ok: false, error: "Not recording." };
    state.reason = reason || "stopped";
    clearInterval(state.timer);
    const rec = state.rec;
    try {
      if (rec.state !== "inactive") rec.stop();
      else finish();
    } catch (err) {
      finish();
    }
    return { ok: true };
  }

  async function start(opts) {
    if (state) return { ok: false, error: "Already recording." };
    if (!supported()) {
      return { ok: false, error: "This browser can't record the screen — try Chrome or Edge." };
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
    } catch (err) {
      const cancelled = err && (err.name === "NotAllowedError" || err.name === "AbortError");
      return { ok: false, error: cancelled ? "Recording cancelled — nothing was saved." : "Could not start screen recording." };
    }
    const mime = pickMime();
    let rec;
    try {
      rec = new MediaRecorder(
        stream,
        mime
          ? { mimeType: mime, videoBitsPerSecond: 1500000, audioBitsPerSecond: 96000 }
          : { videoBitsPerSecond: 1500000 }
      );
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      return { ok: false, error: "This browser can't record the screen — try Chrome or Edge." };
    }
    state = { rec, stream, chunks: [], mime, startedAt: Date.now(), timer: null, opts: opts || {}, reason: "stopped" };
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) state && state.chunks.push(e.data);
    };
    rec.onstop = finish;
    const video = stream.getVideoTracks()[0];
    if (video) video.addEventListener("ended", () => stop("shared"));
    rec.start(1000);
    state.timer = setInterval(tick, 500);
    if (state.opts.onStart) state.opts.onStart();
    tick();
    return { ok: true };
  }

  window.PowerplayVideo = {
    supported,
    start,
    stop,
    elapsed,
    isRecording: () => !!state,
    maxSeconds: () => max,
    /* Tests shorten the cap; the product cap stays one hour. */
    setMaxSeconds: (secs) => {
      max = Math.max(2, Math.min(MAX_SECONDS, Number(secs) || MAX_SECONDS));
    },
    resetMaxSeconds: () => {
      max = MAX_SECONDS;
    },
  };
})();
