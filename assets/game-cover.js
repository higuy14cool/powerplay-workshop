/* ============================================================
   POWERPLAY — automatic game covers

   Every game gets a picture even when nobody uploaded one: the same
   procedural artwork the cards used to draw on a canvas, rendered as a
   small SVG image so it can be stored on the game (cover.image), sync
   to other devices and show up in the Arcade, all without carrying a
   big bitmap through the 150 KB catalogue limit.
   ============================================================ */
(function () {
  "use strict";

  const TYPES = ["grid", "speed", "blocks", "orbits", "waves", "tiles"];

  /* Real screenshots of games whose site is live and playable, keyed by game
     id. Generated artwork is only a fallback for everything else. */
  const SHOTS = {
    "game-mxnenx2t": "assets/covers/knightfall.jpg",
    "game-mxjqwtmr": "assets/covers/newmetropolis.jpg",
    "game-mxdgr3az": "assets/covers/matchday.jpg",
    "game-mx6clb7d": "assets/covers/prokick-career.jpg",
    "game-mwzgddz9": "assets/covers/matchday-live.jpg",
  };

  function isGenerated(image) {
    return typeof image === "string" && image.indexOf("data:image/svg+xml") === 0;
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Artwork is drawn on a 720x450 grid, same 16:10 shape as the cards. */
  function svgFor(game) {
    const id = String((game && (game.id || game.title)) || "game");
    const rand = mulberry32(hashString(id));
    const cover = (game && game.cover) || {};
    const colors = Array.isArray(cover.colors) && cover.colors.length >= 2 ? cover.colors : [];
    const c1 = colors[0] || "#b8ff3d";
    const c2 = colors[1] || "#2dd4ef";
    const type = cover.type || TYPES[Math.floor(rand() * TYPES.length)];
    const W = 720, H = 450;
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`);
    out.push(`<defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a0c14"/><stop offset="1" stop-color="#0d1020"/></linearGradient>`);
    out.push(`<radialGradient id="g" cx="0.72" cy="0.28" r="0.85"><stop offset="0" stop-color="${c1}" stop-opacity="0.4"/><stop offset="0.55" stop-color="${c2}" stop-opacity="0.14"/><stop offset="1" stop-color="${c2}" stop-opacity="0"/></radialGradient></defs>`);
    out.push(`<rect width="${W}" height="${H}" fill="url(#b)"/><rect width="${W}" height="${H}" fill="url(#g)"/>`);

    if (type === "speed") {
      for (let i = 0; i < 18; i++) {
        const y = rand() * H;
        const len = W * (0.25 + rand() * 0.7);
        const col = i % 3 ? c1 : c2;
        out.push(`<line x1="${(W - len).toFixed(1)}" y1="${y.toFixed(1)}" x2="${W}" y2="${(y + (rand() - 0.5) * 14).toFixed(1)}" stroke="${col}" stroke-opacity="0.55" stroke-width="${(1 + rand() * 2.4).toFixed(1)}" stroke-linecap="round"/>`);
      }
      out.push(`<polyline points="0,${H * 0.68} ${W * 0.4},${H * 0.55} ${W},${H * 0.62}" fill="none" stroke="${c2}" stroke-opacity="0.9" stroke-width="2"/>`);
    } else if (type === "blocks") {
      for (let i = 0; i < 7; i++) {
        const size = W / 8.5;
        const bh = (0.2 + rand() * 0.55) * H;
        out.push(`<rect x="${(size * 0.7 + i * size + size * 0.1).toFixed(1)}" y="${(H - bh).toFixed(1)}" width="${(size * 0.78).toFixed(1)}" height="${bh.toFixed(1)}" fill="${i % 2 ? c1 : c2}" fill-opacity="0.72"/>`);
      }
      for (let i = 1; i < 4; i++) {
        out.push(`<line x1="0" y1="${H - (H / 4) * i}" x2="${W}" y2="${H - (H / 4) * i}" stroke="#ffffff" stroke-opacity="0.22"/>`);
      }
    } else if (type === "orbits") {
      const cx = W * 0.5, cy = H * 0.52;
      for (let i = 0; i < 4; i++) {
        const rx = W * (0.12 + i * 0.1), ry = H * (0.09 + i * 0.08);
        out.push(`<ellipse cx="${cx}" cy="${cy}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="none" stroke="${i % 2 ? c1 : c2}" stroke-opacity="0.45" transform="rotate(-20 ${cx} ${cy})"/>`);
        const a = rand() * Math.PI * 2;
        out.push(`<circle cx="${(cx + Math.cos(a) * rx).toFixed(1)}" cy="${(cy + Math.sin(a) * ry).toFixed(1)}" r="${(4 + rand() * 4).toFixed(1)}" fill="${i % 2 ? c1 : c2}"/>`);
      }
      out.push(`<circle cx="${cx}" cy="${cy}" r="${(W * 0.1).toFixed(1)}" fill="${c1}" fill-opacity="0.9"/>`);
    } else if (type === "waves") {
      for (let i = 0; i < 12; i++) {
        const pts = [];
        const amp = 4 + rand() * 12;
        for (let x = 0; x <= W; x += 24) {
          const y = H * 0.5 + Math.sin(x * 0.035 + i * 0.7) * amp * Math.exp(-Math.pow((x - W * 0.55) / (W * 0.5), 2));
          pts.push(`${x},${y.toFixed(1)}`);
        }
        out.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${i % 2 ? c1 : c2}" stroke-opacity="0.45"/>`);
      }
      out.push(`<circle cx="${(W * 0.55).toFixed(1)}" cy="${H * 0.5}" r="${(Math.min(W, H) * 0.18).toFixed(1)}" fill="none" stroke="${c1}" stroke-opacity="0.75" stroke-width="1.5"/>`);
    } else if (type === "tiles") {
      const s = W / 9;
      for (let y = 0; y < H; y += s) {
        for (let x = 0; x < W; x += s) {
          const v = rand();
          if (v > 0.55) {
            const p = s * 0.14;
            out.push(`<rect x="${(x + p).toFixed(1)}" y="${(y + p).toFixed(1)}" width="${(s - p * 2).toFixed(1)}" height="${(s - p * 2).toFixed(1)}" rx="${(s * 0.16).toFixed(1)}" fill="${v > 0.82 ? c1 : c2}" fill-opacity="${(0.18 + v * 0.35).toFixed(2)}"/>`);
          }
        }
      }
    } else {
      // grid
      const step = 60;
      for (let x = -H; x < W + H; x += step) {
        out.push(`<line x1="${x}" y1="0" x2="${(x + H * 0.55).toFixed(1)}" y2="${H}" stroke="${c1}" stroke-opacity="0.22"/>`);
      }
      for (let y = 0; y < H; y += step) {
        out.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${c1}" stroke-opacity="0.22"/>`);
      }
      for (let i = 0; i < 5; i++) {
        out.push(`<circle cx="${(rand() * W * 0.9 + W * 0.05).toFixed(1)}" cy="${(rand() * H * 0.8 + H * 0.1).toFixed(1)}" r="${(5 + rand() * 10).toFixed(1)}" fill="${c1}" fill-opacity="0.85"/>`);
      }
    }
    out.push("</svg>");
    return out.join("");
  }

  /* A picture the game can keep: small SVG image data URI (no special chars). */
  function picture(game) {
    try {
      return "data:image/svg+xml;base64," + btoa(svgFor(game));
    } catch (err) {
      return "";
    }
  }

  function hasPicture(game) {
    return !!(game && game.cover && typeof game.cover.image === "string" && game.cover.image.trim());
  }

  /* Adds the generated picture to a game that has none; returns true when changed. */
  function ensure(game) {
    if (!game) return false;
    const shot = SHOTS[String(game.id || "")];
    if (shot && (!game.cover || !game.cover.image || isGenerated(game.cover.image))) {
      game.cover = game.cover && typeof game.cover === "object" ? game.cover : {};
      game.cover.image = shot;
      return true;
    }
    if (hasPicture(game)) return false;
    game.cover = game.cover && typeof game.cover === "object" ? game.cover : {};
    if (!Array.isArray(game.cover.colors) || game.cover.colors.length < 2) {
      game.cover.colors = ["#b8ff3d", "#2dd4ef"];
    }
    if (!game.cover.type) game.cover.type = TYPES[hashString(String(game.id || game.title || "game")) % TYPES.length];
    const pic = picture(game);
    if (!pic) return false;
    game.cover.image = pic;
    return true;
  }

  window.PowerplayGameCover = { picture, ensure, hasPicture, TYPES, SHOTS };
})();
