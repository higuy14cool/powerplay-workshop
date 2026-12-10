/* Real AI video through fal.ai (the Wan models behind HappyWan and kin).
   Queue API: POST a job, poll its status URL, fetch the result URL, then
   download the finished MP4 into the chat. The key is the person's own:
   it lives in this browser's localStorage (set in AI settings) and is sent
   only to queue.fal.run — never baked into the site, so nobody else's key
   can be lifted out of these files. fal.ai allows cross-origin browser
   calls (verified), which is what makes a no-server workshop possible. */
window.PowerplayFalVideo = (function () {
  const QUEUE = "https://queue.fal.run";
  const TEXT_MODEL = "fal-ai/wan/v2.2-a14b/text-to-video";
  const IMAGE_MODEL = "fal-ai/wan/v2.2-a14b/image-to-video";
  const TIMEOUT_MS = 10 * 60 * 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function key() {
    try {
      return String(localStorage.getItem("powerplay.fal.key") || "").trim();
    } catch (err) {
      return "";
    }
  }
  function saveKey(v) {
    try {
      localStorage.setItem("powerplay.fal.key", String(v || "").trim());
    } catch (err) {
      /* storage full/blocked: the key simply won't stick */
    }
    return key();
  }
  function ready() {
    return !!key();
  }

  function fail(status, body) {
    const detail = String(body || "").slice(0, 160);
    const err = new Error(
      status === 401 || status === 403
        ? "fal.ai refused the key (check it in AI settings, or the account may need credit)."
        : status === 402
        ? "fal.ai says there isn't enough credit on the account for a video."
        : status === 422
        ? "fal.ai couldn't take that request: " + detail
        : "fal.ai failed (" + status + "): " + detail
    );
    err.code = status || 0;
    return err;
  }

  async function run(model, input, o = {}) {
    const k = key();
    if (!k) throw new Error("no fal.ai key set");
    const headers = { Authorization: "Key " + k, "Content-Type": "application/json" };
    const cancelled = () => !!(o.isCancelled && o.isCancelled());
    const started = Date.now();

    const submitted = await fetch(QUEUE + "/" + model, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    });
    const submittedText = await submitted.text();
    if (!submitted.ok) throw fail(submitted.status, submittedText);
    let job;
    try {
      job = JSON.parse(submittedText);
    } catch (err) {
      throw new Error("fal.ai sent an unreadable reply. Try again.");
    }
    if (!job || !job.status_url || !job.response_url) {
      throw new Error("fal.ai didn't return a job to wait for. Try again.");
    }
    if (o.onProgress) o.onProgress(0.05, "Queued on fal.ai…");

    while (true) {
      if (cancelled()) return { cancelled: true };
      if (Date.now() - started > TIMEOUT_MS) {
        throw new Error("fal.ai took longer than 10 minutes, so I stopped waiting. The job may still finish on your fal.ai dashboard.");
      }
      await sleep(2500);
      if (cancelled()) return { cancelled: true };
      const st = await fetch(job.status_url, { headers });
      const stText = await st.text();
      if (!st.ok) throw fail(st.status, stText);
      let state;
      try {
        state = JSON.parse(stText);
      } catch (err) {
        continue;
      }
      const status = String((state && state.status) || "").toUpperCase();
      if (status === "COMPLETED" || status === "COMPLETE" || status === "SUCCEEDED") break;
      if (status === "ERROR" || status === "FAILED") {
        throw new Error("fal.ai's generator ran into a problem: " + String((state && state.error) || "unknown error").slice(0, 160));
      }
      if (o.onProgress) o.onProgress(0.15 + Math.min(0.7, (Date.now() - started) / 600000), "Generating on fal.ai… this can take a minute or two.");
    }

    if (o.onProgress) o.onProgress(0.9, "Downloading your video from fal.ai…");
    const done = await fetch(job.response_url, { headers });
    const doneText = await done.text();
    if (!done.ok) throw fail(done.status, doneText);
    let out;
    try {
      out = JSON.parse(doneText);
    } catch (err) {
      throw new Error("fal.ai's result was unreadable. Try again.");
    }
    const video = (out && out.video) || {};
    const url = video.url || (out && out.video_url) || "";
    if (!url) throw new Error("fal.ai finished but sent no video back.");
    const res = await fetch(url);
    if (!res.ok) throw new Error("Your video was made on fal.ai but downloading it failed (" + res.status + ").");
    const blob = await res.blob();
    return {
      blob,
      url: URL.createObjectURL(blob),
      size: blob.size,
      type: blob.type || video.content_type || "video/mp4",
      seconds: Number(video.duration) || 0,
      width: Number(video.width) || 0,
      height: Number(video.height) || 0,
      model,
      cancelled: false,
    };
  }

  return {
    ready,
    key,
    saveKey,
    textModel: TEXT_MODEL,
    imageModel: IMAGE_MODEL,
    generateText(prompt, o) {
      const p = String(prompt || "").trim();
      if (!p) return Promise.reject(new Error("nothing to film"));
      return run(TEXT_MODEL, { prompt: p }, o || {});
    },
    generateImage(imageUrl, prompt, o) {
      if (!imageUrl) return Promise.reject(new Error("no picture to animate"));
      return run(IMAGE_MODEL, { image_url: imageUrl, prompt: String(prompt || "").trim() || "Animate this image with natural, lively motion." }, o || {});
    },
  };
})();
