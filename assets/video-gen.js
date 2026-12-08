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
        image: String(s.image || "").replace(/[\r\n]+/g, " ").slice(0, 180),
      }));
    if (!scenes.length) {
      scenes.push(
        { headline: String(fallbackTitle || "A POWERPLAY video").slice(0, 90), sub: "Made by the Architect", seconds: 4, palette: PALETTES[0], image: "" },
        { headline: "Thanks for watching", sub: "POWERPLAY Studio", seconds: 3, palette: PALETTES[1], image: "" }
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

  /* ---------- real pictures: each scene gets an AI-drawn photograph ---------- */
  const IMG_BASE = "https://image.pollinations.ai/prompt/";
  const STYLE = ", cinematic photograph, dramatic lighting, shallow depth of field, high detail, no text, no words, no letters, no watermark";

  function imageUrl(prompt, seed) {
    const text = encodeURIComponent(String(prompt || "abstract light and motion").slice(0, 220) + STYLE);
    return `${IMG_BASE}${text}?width=1280&height=720&nologo=true&seed=${seed}`;
  }

  /* Images are fetched as bytes and shown from a local blob: that keeps the canvas clean,
     so the recording never fails with a tainted-canvas error, whatever host the picture is on. */
  function fetchImage(url, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), timeoutMs || 22000);
      fetch(url, { mode: "cors" })
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => {
          if (!blob || !/^image\//.test(blob.type)) return finish(null);
          const img = new Image();
          img.onload = () => finish(img.naturalWidth ? img : null);
          img.onerror = () => finish(null);
          img.src = URL.createObjectURL(blob);
        })
        .catch(() => finish(null));
    });
  }

  /* A picture from the free image service, when it is answering. */
  async function aiPhoto(prompt, seed) {
    const img = await fetchImage(imageUrl(prompt, seed), 16000);
    return img ? { img, credit: "" } : null;
  }

  /* Otherwise a real photograph from Wikimedia Commons, limited to files that are
     public domain or CC0, so a video made here never needs a credit line. */
  const COMMONS = "https://commons.wikimedia.org/w/api.php";
  const WORD_SKIP = new Set(
    "the a an of in on at under over with and or to for from by is are was were his her their its into behind above below near very wide close closeup shot scene view image picture frame cinematic photograph photo dramatic lighting light mood colour color depth field shallow high detail details blurred blur sharp".split(
      " "
    )
  );

  function keywords(text, max) {
    const words = String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2 && !WORD_SKIP.has(w));
    return Array.from(new Set(words)).slice(0, max || 6).join(" ");
  }

  function plain(html) {
    return String(html || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* Free-to-use files only: public domain, CC0, or a Creative Commons licence that
     allows reuse with a credit. The credit is drawn small on the shot itself. */
  function licenceOf(meta) {
    const short = plain(meta && meta.LicenseShortName && meta.LicenseShortName.value);
    const code = plain(meta && meta.License && meta.License.value).toLowerCase();
    const low = short.toLowerCase();
    const ok = /^(cc0|pdm|public domain|cc by)/.test(low) || /^(cc0|pd|cc-by)/.test(code);
    if (!ok) return null;
    const who = plain(meta && meta.Artist && meta.Artist.value).slice(0, 60);
    const needs = /^cc by/i.test(short) || /^cc-by/.test(code);
    const credit = needs ? [who || "Wikimedia Commons", short || "CC", "Wikimedia Commons"].filter(Boolean).join(" · ") : "";
    return { credit };
  }

  async function commonsPhoto(text) {
    const full = keywords(text, 6);
    if (!full) return null;
    const tries = [full];
    [4, 3, 2].forEach((n) => {
      const q = keywords(text, n);
      if (q && tries.indexOf(q) < 0) tries.push(q);
    });
    for (const term of tries) {
      const img = await commonsSearch(term);
      if (img) return img;
    }
    return null;
  }

  async function commonsSearch(term) {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      generator: "search",
      gsrsearch: `filetype:bitmap ${term}`,
      gsrnamespace: "6",
      gsrlimit: "20",
      prop: "imageinfo",
      iiprop: "url|size|extmetadata",
      iiurlwidth: "1280",
    });
    let data;
    try {
      const res = await fetch(`${COMMONS}?${params.toString()}`, { mode: "cors" });
      if (!res.ok) return null;
      data = await res.json();
    } catch (err) {
      return null;
    }
    const pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : [];
    pages.sort((a, b) => (a.index || 0) - (b.index || 0));
    for (const page of pages) {
      const info = page.imageinfo && page.imageinfo[0];
      if (!info) continue;
      const licence = licenceOf(info.extmetadata);
      if (!licence) continue;
      const w = info.thumbwidth || info.width || 0;
      const h = info.thumbheight || info.height || 0;
      const name = String(page.title || "");
      if (w < 900 || h < 400 || w / Math.max(h, 1) < 1.25) continue;
      if (/logo|icon|diagram|map|chart|seal|coat of arms|sign|poster|cover/i.test(name)) continue;
      const img = await fetchImage(info.thumburl || info.url);
      if (img) return { img, credit: licence.credit };
    }
    return null;
  }

  async function loadPhoto(prompt, seed) {
    if (!prompt) return null;
    const drawn = await aiPhoto(prompt, seed);
    if (drawn) return drawn;
    return commonsPhoto(prompt);
  }

  function mulberry(seed) {
    let a = seed >>> 0;
    return function () {
      a += 0x6d2b79f5;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const DUST = (() => {
    const r = mulberry(11);
    const out = [];
    for (let i = 0; i < 54; i++) {
      out.push({ x: r(), y: r(), size: 0.5 + r() * 2.4, speed: 0.012 + r() * 0.05, alpha: 0.12 + r() * 0.4 });
    }
    return out;
  })();

  function drawCover(ctx, img, scale, dx, dy) {
    const iw = img.naturalWidth || img.width || 1;
    const ih = img.naturalHeight || img.height || 1;
    const base = Math.max(W / iw, H / ih);
    const w = iw * base * scale;
    const h = ih * base * scale;
    ctx.drawImage(img, (W - w) / 2 + dx, (H - h) / 2 + dy, w, h);
  }

  function drawPhotoScene(ctx, photo, scene, index, total, local, progress, stamp) {
    const t = clamp(local / Math.max(scene.seconds, 0.1), 0, 1);
    // slow push in with a gentle drift: the picture is alive, not a slide
    const zoom = 1.06 + 0.11 * t;
    drawCover(ctx, photo, zoom, Math.cos(t * 2.2) * 16, -18 * t);

    // bottom scrim so the words stay readable over any photo
    const g = ctx.createLinearGradient(0, H * 0.35, 0, H);
    g.addColorStop(0, "rgba(4,8,16,0)");
    g.addColorStop(0.55, "rgba(4,8,16,.72)");
    g.addColorStop(1, "rgba(4,8,16,.94)");
    ctx.fillStyle = g;
    ctx.fillRect(0, H * 0.35, W, H * 0.65);

    // a slow light sweep across the frame
    const sweep = ((local * 0.22) % 1.6) - 0.3;
    const sx = sweep * W;
    const lg = ctx.createLinearGradient(sx - 220, 0, sx + 220, H * 0.6);
    lg.addColorStop(0, "rgba(255,255,255,0)");
    lg.addColorStop(0.5, rgba(scene.palette[2], 0.1));
    lg.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = lg;
    ctx.fillRect(0, 0, W, H);

    // floating dust
    ctx.save();
    DUST.forEach((d) => {
      const y = ((d.y - local * d.speed) % 1 + 1) % 1;
      ctx.globalAlpha = d.alpha * (0.6 + 0.4 * Math.sin(local * 2 + d.x * 9));
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(d.x * W, y * H, d.size, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();

    // brand + accent bar
    ctx.fillStyle = rgba(scene.palette[2], 0.95);
    ctx.fillRect(80, 66, 44, 5);
    ctx.fillStyle = "rgba(255,255,255,.62)";
    ctx.font = '700 17px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.textAlign = "left";
    ctx.fillText("POWERPLAY", 136, 76);
    ctx.fillStyle = "rgba(255,255,255,.34)";
    ctx.font = '500 14px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.fillText(`${index + 1} / ${total}`, 136, 96);

    const head = scene.headline || "";
    const headSize = fitText(ctx, head, 940, 78, "800");
    ctx.font = `800 ${headSize}px "Inter", "Segoe UI", Arial, sans-serif`;
    const lines = wrap(ctx, head, 940, 2);
    const bottom = H - 132;
    const subSize = 28;
    const subLines = scene.sub ? wrap(ctx, scene.sub, 900, 2) : [];
    const subBlock = subLines.length * (subSize + 12);
    let y = bottom - subBlock - lines.length * headSize * 1.06;
    ctx.fillStyle = "#ffffff";
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.65)";
    ctx.shadowBlur = 22;
    lines.forEach((ln) => {
      ctx.fillText(ln, 80, y + headSize * 0.86);
      y += headSize * 1.06;
    });
    ctx.restore();
    if (subLines.length) {
      ctx.font = `400 ${subSize}px "Inter", "Segoe UI", Arial, sans-serif`;
      ctx.fillStyle = "rgba(255,255,255,.86)";
      subLines.forEach((ln, i) => ctx.fillText(ln, 80, y + subSize + 10 + i * (subSize + 12)));
    }

    // progress rail
    ctx.fillStyle = "rgba(255,255,255,.18)";
    ctx.fillRect(80, H - 58, W - 160, 5);
    ctx.fillStyle = rgba(scene.palette[2], 0.95);
    ctx.fillRect(80, H - 58, (W - 160) * clamp(progress, 0, 1), 5);
    if (scene.credit) {
      ctx.fillStyle = "rgba(255,255,255,.34)";
      ctx.font = '400 11px "Inter", "Segoe UI", Arial, sans-serif';
      ctx.fillText(String(scene.credit).slice(0, 96), 80, H - 74);
    }
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(255,255,255,.4)";
    ctx.font = '500 15px "Inter", "Segoe UI", Arial, sans-serif';
    ctx.fillText(stamp, W - 80, H - 74);
    ctx.textAlign = "left";
  }

  function drawFrame(ctx, board, total, elapsed, index, local, progress, stamp) {
    const scene = board.scenes[index];
    if (scene.photo) {
      drawPhotoScene(ctx, scene.photo, scene, index, board.scenes.length, local, progress, stamp);
      // fade in and out of each shot so cuts land softly
      const fade = Math.min(clamp(local / 0.55, 0, 1), clamp((scene.seconds - local) / 0.45, 0, 1));
      if (fade < 1) {
        ctx.fillStyle = `rgba(0,0,0,${1 - fade})`;
        ctx.fillRect(0, 0, W, H);
      }
      return;
    }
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

    /* Each shot gets a real picture. Three at a time keeps the free image service happy. */
    const isCancelled = typeof o.isCancelled === "function" ? o.isCancelled : () => false;
    const onImages = typeof o.onImages === "function" ? o.onImages : null;
    const wanted = board.scenes.map((s, i) => (s.image ? i : -1)).filter((i) => i >= 0);
    const credits = [];
    let got = 0;
    let cursor = 0;
    const paintNext = async () => {
      while (cursor < wanted.length) {
        if (isCancelled()) return;
        const i = wanted[cursor++];
        const photo = await loadPhoto(board.scenes[i].image, 2000 + i * 131);
        if (isCancelled()) return;
        if (photo && photo.img) {
          board.scenes[i].photo = photo.img;
          board.scenes[i].credit = photo.credit || "";
          if (photo.credit && credits.indexOf(photo.credit) < 0) credits.push(photo.credit);
          got++;
        }
        if (onImages) onImages(cursor, wanted.length);
      }
    };
    if (wanted.length && onImages) onImages(0, wanted.length);
    await Promise.all([paintNext(), paintNext(), paintNext()]);
    // a shot whose own words found nothing borrows a picture from the video's subject
    const spare = board.title || (board.scenes[0] && board.scenes[0].headline) || "";
    for (let i = 0; i < board.scenes.length && spare && !isCancelled(); i++) {
      if (board.scenes[i].photo || !board.scenes[i].image) continue;
      const photo = await loadPhoto(spare, 4000 + i * 97);
      if (photo && photo.img) {
        board.scenes[i].photo = photo.img;
        board.scenes[i].credit = photo.credit || "";
        if (photo.credit && credits.indexOf(photo.credit) < 0) credits.push(photo.credit);
        got++;
      }
    }
    if (isCancelled()) {
      return { cancelled: true, blob: null, url: "", size: 0, seconds: 0, title: board.title, scenes: board.scenes.length, photos: got, credits };
    }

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
    let startedAt = Date.now();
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
      if (stopped || paused) return;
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
      document.removeEventListener("visibilitychange", onVisibility);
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

    // A hidden tab gets no animation frames, so the canvas would never be painted and
    // the file would come out black. Hold the take until the screen is back instead.
    let paused = false;
    let pausedAt = 0;
    const onVisibility = () => {
      if (stopped) return;
      try {
        if (document.hidden) {
          if (paused) return;
          paused = true;
          pausedAt = Date.now();
          cancelAnimationFrame(raf);
          if (rec.state === "recording") rec.pause();
          if (o.onPause) o.onPause(true);
          return;
        }
        if (!paused) return;
        paused = false;
        startedAt += Date.now() - pausedAt;
        if (rec.state === "paused") rec.resume();
        if (o.onPause) o.onPause(false);
        raf = requestAnimationFrame(frame);
      } catch (err) {
        /* a recorder that is closing cannot be held */
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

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
      photos: got,
      credits,
      title: board.title,
      scenes: board.scenes.length,
      cancel: api.cancel,
    };
  }

  // Animating a picture the person sent: their own photo, moved. No invented scenes.
  async function animatePhoto(src, o = {}) {
    if (typeof MediaRecorder === "undefined") throw new Error("This browser can't record video — try Chrome or Edge.");
    const url = typeof src === "string" ? src : URL.createObjectURL(src);
    const img = new Image();
    img.src = url;
    await new Promise((ok, no) => {
      if (img.complete && img.naturalWidth) return ok();
      img.onload = ok;
      img.onerror = () => no(new Error("That picture could not be opened."));
    });

    const seconds = clamp(Number(o.seconds) || 8, 2, 60);
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d", { alpha: false });
    const iw = img.naturalWidth || W;
    const ih = img.naturalHeight || H;

    const draw = (elapsed) => {
      const p = Math.min(1, Math.max(0, elapsed / seconds));
      ctx.fillStyle = "#0b0f14";
      ctx.fillRect(0, 0, W, H);
      if (ih / iw > 1.15) {
        // a tall sheet: fit the width and slide down it, so every panel is seen
        const scale = W / iw;
        const fullH = ih * scale;
        const y = -(fullH - H) * p;
        ctx.drawImage(img, 0, y, W, fullH);
      } else {
        // an ordinary photo: a slow push in with a gentle drift
        const zoom = 1 + 0.06 * p;
        const scale = Math.max(W / iw, H / ih) * zoom;
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.drawImage(img, (W - dw) / 2, (H - dh) * (0.5 - 0.12 * p), dw, dh);
      }
    };

    const stream = canvas.captureStream(FPS);
    const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(
      (t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)
    );
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4000000 } : { videoBitsPerSecond: 4000000 });
    const chunks = [];
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    };
    const done = new Promise((resolve) => {
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        resolve();
      };
    });

    let stopped = false;
    let cancelled = false;
    let paused = false;
    let pausedAt = 0;
    let raf = 0;
    let startedAt = performance.now();

    const frame = () => {
      if (stopped || paused) return;
      const elapsed = (performance.now() - startedAt) / 1000;
      draw(Math.min(elapsed, seconds));
      if (o.onProgress) o.onProgress(Math.min(1, elapsed / seconds), { elapsed: Math.min(elapsed, seconds), total: seconds });
      if (elapsed >= seconds) {
        stop();
        return;
      }
      raf = requestAnimationFrame(frame);
    };

    function stop() {
      if (stopped) return;
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf);
      try {
        if (rec.state !== "inactive") rec.stop();
      } catch (err) {
        /* already closing */
      }
    }

    // Leaving the screen stops animation frames, which would record black.
    const onVisibility = () => {
      if (stopped) return;
      try {
        if (document.hidden) {
          if (paused) return;
          paused = true;
          pausedAt = performance.now();
          cancelAnimationFrame(raf);
          if (rec.state === "recording") rec.pause();
          if (o.onPause) o.onPause(true);
          return;
        }
        if (!paused) return;
        paused = false;
        startedAt += performance.now() - pausedAt;
        if (rec.state === "paused") rec.resume();
        if (o.onPause) o.onPause(false);
        raf = requestAnimationFrame(frame);
      } catch (err) {
        /* a recorder that is closing cannot be held */
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    if (o.onControl) {
      o.onControl({
        total: seconds,
        cancel: () => {
          cancelled = true;
          stop();
        },
      });
    }

    draw(0);
    rec.start(1000);
    raf = requestAnimationFrame(frame);
    await done;

    let blob = new Blob(chunks, { type: mime || "video/webm" });
    const took = Math.round((performance.now() - startedAt) / 100) / 10;
    if (!cancelled) {
      try {
        const patched = patchDuration(new Uint8Array(await blob.arrayBuffer()), seconds * 1000);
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
      took,
      cancelled,
      width: W,
      height: H,
      tall: ih / iw > 1.15,
    };
  }

  window.PowerplayVideoGen = {
    render,
    animatePhoto,
    cleanStoryboard,
    maxSeconds: () => MAX_SECONDS,
    palettes: PALETTES,
    sleep,
    photo: loadPhoto,
    keywords,
    patchDuration,
  };
})();
