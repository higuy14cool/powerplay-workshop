/* Video generation for the Architect: a storyboard of scenes is drawn on a canvas
   and recorded into a real video file in the browser. No server, so the render runs
   in real time — a 20-second video takes 20 seconds — and never exceeds one hour. */
(function () {
  const W = 1280;
  const H = 720;
  const FPS = 30;
  const MAX_SECONDS = 3600;
  const PALETTES = [
    ["#0b1220", "#1b3a63", "#7cf3ff"],
    ["#12091c", "#3a1b63", "#c9a2ff"],
    ["#06140f", "#14402c", "#b8ff3d"],
    ["#1a0a10", "#5a1b2c", "#ff8f9c"],
    ["#0a1020", "#22306b", "#9fc0ff"],
  ];

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function hexToRgb(hex) {
    const h = String(hex || "").replace("#", "");
    const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
    const v = parseInt(n.slice(0, 6), 16);
    return Number.isFinite(v) ? [(v >> 16) & 255, (v >> 8) & 255, v & 255] : [120, 140, 200];
  }

  function rgba(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  }

  /* MediaRecorder writes WebM without a Duration, so players show "infinity" and
     cannot seek. This stamps the real length into the file's Info block. */
  function readId(buf, pos) {
    if (pos >= buf.length) return null;
    let len = 1;
    let mask = 0x80;
    while (len <= 4 && !(buf[pos] & mask)) {
      mask >>= 1;
      len++;
    }
    if (len > 4 || pos + len > buf.length) return null;
    let value = 0;
    for (let i = 0; i < len; i++) value = value * 256 + buf[pos + i];
    return { value, len };
  }

  function readVint(buf, pos) {
    if (pos >= buf.length) return null;
    let len = 1;
    let mask = 0x80;
    while (len <= 8 && !(buf[pos] & mask)) {
      mask >>= 1;
      len++;
    }
    if (len > 8 || pos + len > buf.length) return null;
    let value = buf[pos] & (mask - 1);
    let unknown = (buf[pos] & (mask - 1)) === mask - 1;
    for (let i = 1; i < len; i++) {
      value = value * 256 + buf[pos + i];
      if (buf[pos + i] !== 0xff) unknown = false;
    }
    return { value, len, unknown };
  }

  function encodeSize(value, len) {
    const max = Math.pow(2, 7 * len) - 1;
    if (value > max) return null;
    const out = new Uint8Array(len);
    let v = value;
    for (let i = len - 1; i >= 0; i--) {
      out[i] = v % 256;
      v = Math.floor(v / 256);
    }
    out[0] |= 1 << (8 - len);
    return out;
  }

  function durationElement(ms) {
    const out = new Uint8Array(11);
    out[0] = 0x44;
    out[1] = 0x89;
    out[2] = 0x88;
    new DataView(out.buffer).setFloat64(3, ms, false);
    return out;
  }

  function patchDuration(bytes, ms) {
    const seg = (() => {
      let pos = 0;
      while (pos < bytes.length) {
        const id = readId(bytes, pos);
        if (!id) return null;
        const size = readVint(bytes, pos + id.len);
        if (!size) return null;
        if (id.value === 0x18538067) {
          return { sizePos: pos + id.len, sizeLen: size.len, unknown: size.unknown, dataStart: pos + id.len + size.len, size: size.value };
        }
        if (size.unknown) return null;
        pos = pos + id.len + size.len + size.value;
      }
      return null;
    })();
    if (!seg) return null;

    let info = null;
    let p = seg.dataStart;
    while (p < bytes.length) {
      const id = readId(bytes, p);
      if (!id) return null;
      const size = readVint(bytes, p + id.len);
      if (!size) return null;
      if (id.value === 0x1549a966) {
        info = { sizePos: p + id.len, sizeLen: size.len, dataStart: p + id.len + size.len, size: size.value };
        break;
      }
      if (size.unknown) return null;
      p = p + id.len + size.len + size.value;
    }
    if (!info) return null;
    const infoEnd = info.dataStart + info.size;

    // a Duration field that is already there can simply be overwritten
    let q = info.dataStart;
    while (q < infoEnd) {
      const id = readId(bytes, q);
      if (!id) break;
      const size = readVint(bytes, q + id.len);
      if (!size) break;
      if (id.value === 0x4489) {
        const body = q + id.len + size.len;
        const out = new Uint8Array(bytes);
        const dv = new DataView(out.buffer);
        if (size.value === 8) dv.setFloat64(body, ms, false);
        else if (size.value === 4) dv.setFloat32(body, ms, false);
        else return null;
        return out;
      }
      if (size.unknown) break;
      q = q + id.len + size.len + size.value;
    }

    const add = durationElement(ms);
    const newInfoSize = info.size + add.length;
    let sizeBytes = encodeSize(newInfoSize, info.sizeLen);
    if (!sizeBytes) {
      sizeBytes = encodeSize(newInfoSize, info.sizeLen + 1);
      if (!sizeBytes) return null;
    }
    const delta = sizeBytes.length + add.length - info.sizeLen;
    const out = new Uint8Array(bytes.length + delta);
    out.set(bytes.subarray(0, info.sizePos), 0);
    out.set(sizeBytes, info.sizePos);
    let at = info.sizePos + sizeBytes.length;
    out.set(bytes.subarray(info.dataStart, infoEnd), at);
    at += info.size;
    out.set(add, at);
    at += add.length;
    out.set(bytes.subarray(infoEnd), at);

    if (!seg.unknown) {
      const segSizeBytes = encodeSize(seg.size + delta, seg.sizeLen);
      if (!segSizeBytes) return bytes;
      out.set(segSizeBytes, seg.sizePos);
    }
    return out;
  }

  /* Storyboards come from the AI, so nothing in them is trusted: every value is
     cleaned and the total length is clamped before a single frame is drawn. */
  function cleanStoryboard(raw, fallbackTitle) {
    const src = raw && typeof raw === "object" ? raw : {};
    const list = Array.isArray(src.scenes) ? src.scenes : [];
    const scenes = list
      .filter((s) => s && (s.headline || s.sub))
      .slice(0, 12)
      .map((s, i) => ({
        headline: String(s.headline || "").slice(0, 90),
        sub: String(s.sub || "").slice(0, 160),
        seconds: clamp(Number(s.seconds) || 4, 1.5, 20),
        palette: PALETTES[i % PALETTES.length],
      }));
    if (!scenes.length) {
      scenes.push(
        { headline: String(fallbackTitle || "A POWERPLAY video").slice(0, 90), sub: "Made by the Architect", seconds: 4, palette: PALETTES[0] },
        { headline: "Thanks for watching", sub: "POWERPLAY Studio", seconds: 3, palette: PALETTES[1] }
      );
    }
    return {
      title: String(src.title || fallbackTitle || "POWERPLAY video").slice(0, 90),
      scenes,
    };
  }

  function fitText(ctx, text, maxWidth, startSize, weight) {
    let size = startSize;
    do {
      ctx.font = `${weight} ${size}px "Inter", "Segoe UI", Arial, sans-serif`;
      if (ctx.measureText(text).width <= maxWidth) return size;
      size -= 2;
    } while (size > 18);
    return size;
  }

  function wrap(ctx, text, maxWidth, maxLines) {
    const words = String(text || "").split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const w of words) {
      const next = line ? line + " " + w : w;
      if (ctx.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = w;
        if (lines.length === maxLines) break;
      } else {
        line = next;
      }
    }
    if (line && lines.length < maxLines) lines.push(line);
    return lines;
  }

  function drawBackground(ctx, palette, t, seed) {
    const [a, b, glow] = palette;
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, a);
    g.addColorStop(1, b);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    for (let i = 0; i < 3; i++) {
      const phase = t * 0.22 + i * 2.1 + seed;
      const cx = W * (0.5 + 0.34 * Math.cos(phase * 0.9 + i));
      const cy = H * (0.5 + 0.3 * Math.sin(phase * 1.1 + i * 1.7));
      const r = 260 + 90 * Math.sin(phase * 0.7);
      const blob = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      blob.addColorStop(0, rgba(glow, 0.3));
      blob.addColorStop(1, rgba(glow, 0));
      ctx.fillStyle = blob;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }

    // faint grid keeps the frame from looking empty
    ctx.strokeStyle = "rgba(255,255,255,.045)";
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 0; y < H; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
  }

  function drawFrame(ctx, board, total, elapsed, index, local, progress, stamp) {
    const scene = board.scenes[index];
    const inT = clamp(local / 0.5, 0, 1);
    drawBackground(ctx, scene.palette, elapsed, index);

    // scene content fades in and out so cuts are soft
    const outT = clamp((scene.seconds - local) / 0.35, 0, 1);
    ctx.save();
    ctx.globalAlpha = Math.min(inT, outT);

    ctx.fillStyle = "rgba(255,255,255,.52)";
    ctx.font = '600 18px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = "left";
    ctx.fillText("POWERPLAY", 80, 78);
    ctx.fillStyle = "rgba(255,255,255,.28)";
    ctx.fillText(`SCENE ${index + 1} / ${board.scenes.length}`, 80, 106);

    ctx.textAlign = "center";
    const headSize = fitText(ctx, scene.headline || "", 1010, 88, "800");
    ctx.font = `800 ${headSize}px "Inter", "Segoe UI", Arial, sans-serif`;
    ctx.fillStyle = "#ffffff";
    const headLines = wrap(ctx, scene.headline || "", 1010, 3);
    const headTop = H / 2 - headLines.length * headSize * 0.55 + (scene.sub ? 20 : 0);
    headLines.forEach((ln, i) => {
      ctx.save();
      ctx.shadowColor = rgba(scene.palette[2], 0.45);
      ctx.shadowBlur = 26;
      ctx.fillText(ln, W / 2, headTop + i * headSize * 1.1);
      ctx.restore();
    });

    if (scene.sub) {
      ctx.font = '400 30px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.fillStyle = "rgba(255,255,255,.78)";
      const subLines = wrap(ctx, scene.sub, 900, 3);
      const subTop = headTop + headLines.length * headSize * 1.1 + 24;
      subLines.forEach((ln, i) => ctx.fillText(ln, W / 2, subTop + i * 42));
    }
    ctx.restore();

    // progress rail
    ctx.fillStyle = "rgba(255,255,255,.14)";
    ctx.fillRect(80, H - 62, W - 160, 6);
    ctx.fillStyle = rgba(board.scenes[index].palette[2], 0.95);
    ctx.fillRect(80, H - 62, (W - 160) * clamp(progress, 0, 1), 6);

    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(255,255,255,.38)";
    ctx.font = '500 16px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.fillText(stamp, W - 80, H - 78);
    ctx.textAlign = "left";
  }

  /* Draws and records the storyboard. Resolves with the finished video. */
  async function render(rawBoard, opts) {
    const o = opts || {};
    const board = cleanStoryboard(rawBoard, o.title);
    const limit = clamp(Number(o.maxSeconds) || MAX_SECONDS, 1, MAX_SECONDS);
    let elapsedBudget = 0;
    board.scenes = board.scenes.filter((s) => {
      if (elapsedBudget >= limit) return false;
      s.seconds = Math.min(s.seconds, Math.max(1, limit - elapsedBudget));
      elapsedBudget += s.seconds;
      return true;
    });
    const total = board.scenes.reduce((n, s) => n + s.seconds, 0);

    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d", { alpha: false });
    let stopped = false;
    let cancelled = false;
    let raf = 0;

    const stream = canvas.captureStream(FPS);
    const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(
      (t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)
    );
    let rec;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 2500000 } : { videoBitsPerSecond: 2500000 });
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("This browser can't record video — try Chrome or Edge.");
    }

    const chunks = [];
    const startedAt = Date.now();
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };

    const done = new Promise((resolve) => {
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        resolve();
      };
    });

    const stamp = (secs) => {
      const s = Math.max(0, Math.round(secs));
      return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };

    function frame() {
      if (stopped) return;
      const elapsed = (Date.now() - startedAt) / 1000;
      let acc = 0;
      let index = board.scenes.length - 1;
      for (let i = 0; i < board.scenes.length; i++) {
        if (elapsed < acc + board.scenes[i].seconds) {
          index = i;
          break;
        }
        acc += board.scenes[i].seconds;
      }
      const local = elapsed - acc;
      drawFrame(ctx, board, total, elapsed, index, local, elapsed / total, stamp(elapsed));
      if (o.onProgress) o.onProgress(clamp(elapsed / total, 0, 1), { index, total: board.scenes.length, elapsed, seconds: total });
      if (elapsed >= total) {
        stop();
        return;
      }
      raf = requestAnimationFrame(frame);
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(raf);
      try {
        if (rec.state !== "inactive") rec.stop();
      } catch (err) {
        /* already closing */
      }
    }

    if (o.onControl) {
      o.onControl({
        total,
        scenes: board.scenes.length,
        cancel: () => {
          cancelled = true;
          stop();
        },
      });
    }

    // draw one frame before the recorder opens so the first chunk is not blank
    drawFrame(ctx, board, total, 0, 0, 0, 0, "0:00");
    rec.start(1000);
    raf = requestAnimationFrame(frame);

    const api = {
      cancel() {
        cancelled = true;
        stop();
      },
      board,
      total,
    };

    await done;
    let blob = new Blob(chunks, { type: mime || "video/webm" });
    const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    if (!cancelled) {
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const patched = patchDuration(bytes, seconds * 1000);
        if (patched) blob = new Blob([patched], { type: blob.type });
      } catch (err) {
        /* a file without a duration still plays */
      }
    }
    return {
      blob,
      url: URL.createObjectURL(blob),
      size: blob.size,
      type: blob.type || "video/webm",
      seconds,
      cancelled,
      title: board.title,
      scenes: board.scenes.length,
      cancel: api.cancel,
    };
  }

  window.PowerplayVideoGen = {
    render,
    cleanStoryboard,
    maxSeconds: () => MAX_SECONDS,
    palettes: PALETTES,
    sleep,
  };
})();
