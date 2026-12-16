/* ============================================================
   POWERPLAY app — accounts, roles, assignments, chats, themes
   Data lives in localStorage on this device.
   ============================================================ */
(function () {
  "use strict";

  const KEY = "powerplay.accounts.v1";

  const THEMES = {
    lime: { accent: "#b6ff3d", ink: "#0a0b10" },
    violet: { accent: "#a78bfa", ink: "#0a0b10" },
    cyan: { accent: "#38e1ff", ink: "#04141a" },
    orange: { accent: "#ff9f45", ink: "#180d02" },
    rose: { accent: "#ff6b9d", ink: "#1a0410" },
    blue: { accent: "#5b9dff", ink: "#030a18" },
  };

  /* Four roles. A worker builds inside what they are given; a quarter admin is
     still a worker but may add games to the library; a semi admin is still a
     worker but may post in Announcements; an admin runs the whole workshop. */
  const ROLES = ["worker", "quarter", "semi", "admin"];
  const ROLE_LABEL = { admin: "Admin", worker: "Worker", quarter: "Quarter admin", semi: "Semi admin" };

  function normRole(v) {
    return ROLES.indexOf(String(v || "")) >= 0 ? String(v) : "worker";
  }

  /* Announcements was restarted on 24 Nov 2026: the old thread is cleared and from
     now on only admins post there. Every announcement posted since carries this
     marker, so each device drops the thread from before it, whatever its clock. */
  const ANNOUNCEMENTS_GEN = "2026-11-24-restart";

  function isOldAnnouncement(m) {
    return !!m && m.scope === "group" && m.gen !== ANNOUNCEMENTS_GEN;
  }

  const AVATAR_COLORS = ["#b6ff3d", "#a78bfa", "#38e1ff", "#ff9f45", "#ff6b9d", "#5b9dff", "#4ade80", "#f87171"];

  function uid(prefix) {
    return prefix + "-" + Math.random().toString(36).slice(2, 9);
  }

  /* A person keeps the same id on every device: the id the published list gives
     them, or one derived from the username. Chats and direct messages point at
     ids, so a chat typed on the computer finds its author on the iPad. */
  function stableId(name) {
    const text = String(name || "").trim().toLowerCase();
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return "u-" + (h >>> 0).toString(36);
  }

  /* An id from a file or the board wins over a made-up one made here; every
     reference moves with it. */
  function remapUser(oldId, newId) {
    if (!oldId || !newId || oldId === newId) return false;
    if (state.users.some((u) => u.id === newId)) return false;
    const user = state.users.find((u) => u.id === oldId);
    if (!user) return false;
    user.id = newId;
    if (state.currentUserId === oldId) state.currentUserId = newId;
    (state.messages || []).forEach((m) => {
      if (m.from === oldId) m.from = newId;
      if (m.scope && m.scope.indexOf(oldId) >= 0) m.scope = m.scope.split(oldId).join(newId);
    });
    (state.chats || []).forEach((c) => {
      c.members = (c.members || []).map((id) => (id === oldId ? newId : id));
    });
    try {
      gamesForStorage().forEach((g) => {
        if (Array.isArray(g.assignedTo)) g.assignedTo = g.assignedTo.map((id) => (id === oldId ? newId : id));
      });
    } catch (err) {}
    return true;
  }

  /* The workshop used to greet each new device with a message of its own. That
     text is not something anyone wrote, so it is dropped everywhere it is found. */
  const AUTO_GREETINGS = [
    "welcome to the workshop. assign a game to a worker and it lands on their home screen.",
    "welcome to the workshop.",
  ];

  function isAutoGreeting(m) {
    return !!m && AUTO_GREETINGS.indexOf(String(m.text || "").trim().toLowerCase()) >= 0;
  }

  function seed() {
    return {
      users: [
        {
          id: "u-admin",
          username: "higuy14/cool",
          passcode: "favgame1",
          role: "admin",
          avatar: null,
          color: "#b6ff3d",
          assigned: [],
          theme: "lime",
          customAccent: null,
        },
      ],
      messages: [],
      currentUserId: null,
      chats: [],   // named chats that several people share, made with "+ New chat"
      deleted: [], // ids of messages someone removed, so a removal travels too
      deletedScopes: [], // chats someone deleted, so a deletion travels too
    };
  }

  const IMAGE_LIMIT = 900 * 1024; // a picture has to fit next to the rest of the chat in localStorage

  function cleanImage(image) {
    if (!image || typeof image !== "object") return null;
    const src = String(image.src || "");
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(src)) return null;
    if (src.length > IMAGE_LIMIT) return null;
    return { src, name: String(image.name || "picture").slice(0, 60) };
  }

  let state = load();

  /* Accounts published with the site (assets/accounts-data.js) exist on every device,
     so a username and passcode created in one browser is not lost in another.
     Accounts added in a browser stay in that browser until its account file is published
     (Workers -> "Account file"). */
  function mergeSharedAccounts() {
    const shared = window.PowerplaySharedAccounts && window.PowerplaySharedAccounts.users;
    if (!Array.isArray(shared) || !shared.length) return;
    let changed = false;
    shared.forEach((entry) => {
      if (!entry || !String(entry.username || "").trim()) return;
      /* A hash-only entry is a real person: it can sign in with the passcode the
         admin gave, and it must show in the workers list so work can be assigned. */
      const onlyHash = !String(entry.passcode || "").trim() && String(entry.hash || "").trim();
      if (!onlyHash && !String(entry.passcode || "").trim()) return;
      const name = String(entry.username).trim();
      const key = name.toLowerCase();
      const role = normRole(entry.role);
      const pass = onlyHash ? "" : String(entry.passcode).trim();
      const found = state.users.find((u) => String(u.username || "").trim().toLowerCase() === key);
      if (found && entry.id && found.id !== entry.id && remapUser(found.id, entry.id)) changed = true;
      if (!found) {
        state.users.push({
          id: entry.id || uid("u"),
          username: name,
          passcode: pass,
          hash: onlyHash ? String(entry.hash).trim() : null,
          role,
          avatar: null,
          color: AVATAR_COLORS[state.users.length % AVATAR_COLORS.length],
          assigned: Array.isArray(entry.assigned) ? entry.assigned.slice() : [],
          theme: "lime",
          customAccent: null,
        });
        changed = true;
        return;
      }
      // The published list is the source of truth for what a login depends on.
      const wantedPass = found.passcodeOverridden ? String(found.passcode || "").trim() : pass;
      const wantedHash = found.passcodeOverridden ? found.hash || null : onlyHash ? String(entry.hash).trim() : null;
      if (
        found.username !== name ||
        String(found.passcode || "").trim() !== wantedPass ||
        (found.hash || null) !== wantedHash ||
        found.role !== role
      ) {
        found.username = name;
        found.passcode = wantedPass;
        found.hash = wantedHash;
        found.role = role;
        changed = true;
      }
      // Only fill in work when the published list says something and this browser knows nothing.
      if (Array.isArray(entry.assigned) && entry.assigned.length && !(found.assigned || []).length) {
        found.assigned = entry.assigned.slice();
        changed = true;
      }
    });
    if (changed) save();
  }

  /* The people as a file the site can ship, so a login works on any device. */
  function fileText(extra) {
    const users = state.users.map((u) => {
      /* A person who only ever arrived as a hash is written back the same way, so
         saving the file again cannot delete his way in. */
      if (!String(u.passcode || "").trim() && String(u.hash || "").trim()) {
        return {
          id: u.id,
          username: u.username,
          role: u.role,
          assigned: (u.assigned || []).slice(),
          hash: String(u.hash),
        };
      }
      return {
        id: u.id,
        username: u.username,
        passcode: u.passcode,
        role: u.role,
        assigned: (u.assigned || []).slice(),
      };
    });
    /* People the published file knows and this browser does not are kept, never
       dropped: another device's workers must survive this device's backup. */
    (Array.isArray(extra) ? extra : []).forEach((entry) => {
      if (!entry || !String(entry.username || "").trim()) return;
      const key = String(entry.username).trim().toLowerCase();
      if (users.some((u) => String(u.username).trim().toLowerCase() === key)) return;
      /* A person published as a hash only is written back as it came, so saving
         this file again does not delete his way in. */
      if (entry.hash && String(entry.passcode || "").trim().length < 4) {
        users.push({
          id: entry.id || null,
          username: String(entry.username).trim(),
          role: normRole(entry.role),
          assigned: Array.isArray(entry.assigned) ? entry.assigned.slice() : [],
          hash: String(entry.hash),
        });
        return;
      }
      /* A half-written entry is not a person: it could never sign in. */
      if (String(entry.passcode || "").trim().length < 4) return;
      users.push({
        id: entry.id || null,
        username: String(entry.username).trim(),
        passcode: String(entry.passcode || "").trim(),
        role: normRole(entry.role),
        assigned: Array.isArray(entry.assigned) ? entry.assigned.slice() : [],
      });
    });
    return (
      "/* Accounts that ship with the site.\n" +
      "   Anything listed here can sign in on any device, in any browser.\n" +
      "   The app keeps this file up to date when automatic backup is on. */\n" +
      "window.PowerplaySharedAccounts = " +
      JSON.stringify({ users }, null, 2) +
      ";\n"
    );
  }

  /* Take the chats and messages out of a backup without losing what is already here.
     Only adds, never overwrites, so pulling a backup twice is harmless. */
  function mergeBackup(parsed) {
    if (!parsed || typeof parsed !== "object") return 0;
    let added = 0;
    const known = new Set(state.messages.map((m) => m.id));
    const goneScopes = new Set((state.deletedScopes || []).map((d) => d && d.id).filter(Boolean));
    (Array.isArray(parsed.messages) ? parsed.messages : []).forEach((m) => {
      if (!m || !m.id || !m.scope || known.has(m.id) || goneScopes.has(String(m.scope))) return;
      const row = {
        id: String(m.id),
        scope: String(m.scope),
        from: String(m.from || ""),
        text: String(m.text || "").slice(0, 400),
        at: Number(m.at) || Date.now(),
      };
      if (m.image) {
        const pic = cleanImage(m.image);
        if (pic) row.image = pic;
      }
      if (m.forwardedFrom) row.forwardedFrom = String(m.forwardedFrom);
      if (m.editedAt) row.editedAt = Number(m.editedAt) || Date.now();
      state.messages.push(row);
      known.add(row.id);
      added++;
    });
    if (!Array.isArray(state.chats)) state.chats = [];
    const knownChats = new Set(state.chats.map((c) => c.id));
    (Array.isArray(parsed.chats) ? parsed.chats : []).forEach((c) => {
      if (!c || !c.id || knownChats.has(c.id) || !Array.isArray(c.members)) return;
      if (goneScopes.has("chat:" + c.id)) return;
      const members = c.members.filter((id) => state.users.some((u) => u.id === id));
      if (!members.length) return;
      state.chats.push({
        id: String(c.id),
        name: String(c.name || "Chat").slice(0, 40),
        members,
        createdBy: c.createdBy || null,
        at: Number(c.at) || Date.now(),
      });
      knownChats.add(c.id);
      added++;
    });
    if (added) save();
    return added;
  }

  /* Bring accounts back from a saved account file — after an uninstall, or from a
     different browser. Matching is by username, so running it twice is harmless. */
  function importAccounts(list) {
    const rows = Array.isArray(list) ? list : [];
    let added = 0, updated = 0;
    rows.forEach((entry) => {
      if (!entry || !String(entry.username || "").trim() || !String(entry.passcode || "").trim()) return;
      const name = String(entry.username).trim();
      const pass = String(entry.passcode).trim();
      const role = normRole(entry.role);
      const found = state.users.find((u) => String(u.username || "").trim().toLowerCase() === name.toLowerCase());
      if (!found) {
        state.users.push({
          id: entry.id || uid("u"),
          username: name,
          passcode: pass,
          role,
          avatar: null,
          color: AVATAR_COLORS[state.users.length % AVATAR_COLORS.length],
          assigned: Array.isArray(entry.assigned) ? entry.assigned.slice() : [],
          theme: "lime",
          customAccent: null,
        });
        added++;
        return;
      }
      if (found.username !== name || found.passcode !== pass || found.role !== role) {
        found.username = name;
        found.passcode = pass;
        found.role = role;
        updated++;
      }
      if (Array.isArray(entry.assigned) && entry.assigned.length) found.assigned = entry.assigned.slice();
    });
    if (added || updated) save();
    return { added, updated };
  }

  mergeSharedAccounts();

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return seed();
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.users) || !data.users.length) return seed();
      data.messages = (Array.isArray(data.messages) ? data.messages : [])
        .filter((m) => m && m.id && m.scope)
        .map((m) => {
          m.text = String(m.text || "").slice(0, 400);
          if (m.image) {
            const pic = cleanImage(m.image);
            if (pic) m.image = pic;
            else delete m.image;
          }
          if (m.comment) m.comment = true;
          else delete m.comment;
          return m;
        })
        .filter((m) => !isAutoGreeting(m) && !isOldAnnouncement(m));
      const known = new Set(data.users.map((u) => u.id));
      data.chats = (Array.isArray(data.chats) ? data.chats : [])
        .filter((c) => c && c.id && Array.isArray(c.members))
        .map((c) => ({
          id: String(c.id),
          name: String(c.name || "Chat").slice(0, 40),
          members: c.members.filter((id) => known.has(id)),
          createdBy: c.createdBy || null,
          at: Number(c.at) || Date.now(),
          renamedAt: Number(c.renamedAt) || 0,
        }))
        .filter((c) => c.members.length);
      data.deletedScopes = (Array.isArray(data.deletedScopes) ? data.deletedScopes : [])
        .filter((d) => d && d.id)
        .map((d) => ({ id: String(d.id), at: Number(d.at) || Date.now() }))
        .slice(-300);
      data.users = data.users.map((u) => ({
        assigned: Array.isArray(u.assigned) ? u.assigned : [],
        theme: u.theme || "lime",
        customAccent: u.customAccent || null,
        color: u.color || "#b6ff3d",
        avatar: u.avatar || null,
        ...u,
      }));
      return data;
    } catch (err) {
      // Keep the unreadable copy instead of throwing it away with the next save.
      console.warn("POWERPLAY could not read saved workshop data", err);
      try {
        const raw = localStorage.getItem(KEY);
        if (raw) localStorage.setItem(KEY + ".recovered", raw);
      } catch (ignored) {}
      return seed();
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (err) {
      /* storage full (large avatar) — keep the session alive in memory */
      console.warn("Could not persist workshop data", err);
    }
  }

  /* Someone in another window changed the workshop: read it again. */
  function reload() {
    state = load();
    if (state.currentUserId && !state.users.some((u) => u.id === state.currentUserId)) {
      state.currentUserId = null;
    }
    return state;
  }

  function games() {
    return window.PowerplayGames ? window.PowerplayGames.GAMES : [];
  }

  /* ---------- session ---------- */
  function current() {
    return state.users.find((u) => u.id === state.currentUserId) || null;
  }

  function isAdmin() {
    const u = current();
    return !!u && u.role === "admin";
  }

  /* The two extra powers sit on top of being a worker; an admin has both. */
  function canCreateGames(user = current()) {
    return !!user && (user.role === "admin" || user.role === "quarter");
  }

  function canPostAnnouncements(user = current()) {
    return !!user && (user.role === "admin" || user.role === "semi");
  }

  /* A worker signs in the moment the admin publishes: ask GitHub Pages for the
     published people (bypassing the ten-minute asset cache) and merge them in. */
  async function refreshShared(creds) {
    let added = false;
    try {
      const res = await fetch("assets/accounts-data.js?t=" + Date.now(), { cache: "no-store" });
      if (res.ok) {
        const text = await res.text();
        const data = new Function("window", text + "\nreturn window.PowerplaySharedAccounts;")(
          { PowerplaySharedAccounts: null }
        );
        if (data && Array.isArray(data.users) && data.users.length) {
          const before = state.users.length;
          window.PowerplaySharedAccounts = data;
          mergeSharedAccounts();
          reload();
          added = state.users.length > before;
        }
      }
    } catch (err) {
      /* no published file: the board may still know him */
    }
    if (await fromPublished(creds)) added = true;
    else if (await fromBoard(creds)) added = true;
    return added;
  }

  /* The admin's workshop leaves the people on a public board (see board.js).
     Only a SHA-256 of username:passcode travels, so the typed passcode is what
     proves the account, and it is kept locally exactly as it was typed. */
  async function fromBoard(creds) {
    const board = window.PowerplayBoard;
    if (!board || !creds) return false;
    const name = String(creds.username || "").trim();
    const pass = String(creds.passcode || "").trim();
    if (!name || !pass) return false;
    const data = await board.people();
    if (!data) return false;
    const digest = await board.hash(name, pass);
    if (!digest) return false;
    const hit = data.people.find(
      (p) => String(p.username).trim().toLowerCase() === name.toLowerCase() && p.hash === digest
    );
    if (!hit) return false;
    adopt(hit, name, pass);
    return true;
  }

  /* A published account may carry only a SHA-256 of "username:passcode" and no
     passcode (see the hash entry in accounts-data.js). The typed passcode is what
     proves it; the account is then kept in this browser like any other. */
  async function fromPublished(creds) {
    const published = (window.PowerplaySharedAccounts && window.PowerplaySharedAccounts.users) || [];
    if (!Array.isArray(published) || !published.length || !creds) return false;
    const name = String(creds.username || "").trim();
    const pass = String(creds.passcode || "").trim();
    if (!name || !pass) return false;
    const rows = published.filter(
      (e) => e && e.hash && String(e.username || "").trim().toLowerCase() === name.toLowerCase()
    );
    if (!rows.length) return false;
    const digest = await credsHash(name, pass);
    if (!digest) return false;
    const hit = rows.find((e) => String(e.hash).toLowerCase() === digest);
    if (!hit) return false;
    adopt(hit, name, pass);
    return true;
  }

  function credsHash(name, pass) {
    const board = window.PowerplayBoard;
    if (board && board.hash) return board.hash(name, pass);
    if (!window.crypto || !window.crypto.subtle) return Promise.resolve(null);
    const data = new TextEncoder().encode(String(name).trim().toLowerCase() + ":" + String(pass));
    return window.crypto.subtle.digest("SHA-256", data).then((buf) =>
      Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
    );
  }

  /* Put a person this browser has not seen into it, with the passcode just typed. */
  function adopt(hit, name, pass) {
    const found = state.users.find((u) => String(u.username || "").trim().toLowerCase() === name.toLowerCase());
    if (found) {
      found.passcode = pass;
      found.passcodeOverridden = true;
    } else {
      state.users.push({
        id: hit.id || stableId(name),
        username: String(hit.username || name).trim(),
        passcode: pass,
        role: normRole(hit.role),
        avatar: null,
        color: AVATAR_COLORS[state.users.length % AVATAR_COLORS.length],
        assigned: Array.isArray(hit.assigned) ? hit.assigned.slice() : [],
        theme: "lime",
        customAccent: null,
      });
    }
    save();
    reload();
  }

  /* Keep the board current: an admin publishes on every change and whenever the
     workshop opens, so a worker's sign in never waits for a file. */
  let boardTimer = null;

  function publishBoard() {
    const board = window.PowerplayBoard;
    if (!board) return;
    const me = current();
    if (!me || me.role !== "admin") return;
    if (boardTimer) clearTimeout(boardTimer);
    boardTimer = setTimeout(() => {
      boardTimer = null;
      board.publish(state.users);
    }, 1200);
  }

  /* The board's message only lives twelve hours, so the newest list has to be put
     back now and then. Any signed-in device holding a list that already knows
     everyone on the board republishes it once the copy is old; a list that is
     missing somebody is older than the board and never publishes, so a removed
     worker cannot drift back in. */
  async function keepBoardAlive() {
    const board = window.PowerplayBoard;
    const me = current();
    if (!board || !me || !state.users.length) return false;
    const data = await board.people();
    if (data) {
      const mine = new Set(state.users.map((u) => String(u.username || "").trim().toLowerCase()));
      const missing = data.people.some((p) => !mine.has(String(p.username || "").trim().toLowerCase()));
      if (missing) return false;
      const age = data.at ? Date.now() - Date.parse(data.at) : Infinity;
      if (age < 6 * 60 * 60 * 1000) return false;
    }
    return board.publish(state.users);
  }

  function login(username, passcode) {
    const name = String(username || "").trim().toLowerCase();
    const pass = String(passcode || "").trim();
    /* An account published as a hash has no passcode stored here: a blank one
       must never match it. */
    if (!pass) return { ok: false, error: "Type your username and passcode." };
    const user = state.users.find(
      (u) => String(u.username || "").trim().toLowerCase() === name && String(u.passcode || "").trim() === pass
    );
    if (!user) {
      // The commonest cause is an account made in a different browser, so say it.
      return {
        ok: false,
        error:
          "That username and passcode don't match anywhere yet. If the admin made this account a moment ago, " +
          "ask them to open the workshop once so it is shared; if it still fails, have them save an account file " +
          "and press “Import the account file” below.",
      };
    }
    state.currentUserId = user.id;
    save();
    return { ok: true, user };
  }

  function logout() {
    state.currentUserId = null;
    save();
  }

  /* ---------- people (admin) ---------- */
  function addPerson({ username, passcode, role }) {
    const name = String(username || "").trim();
    const pass = String(passcode || "").trim();
    if (!isAdmin()) return { ok: false, error: "Only admins can add people." };
    if (name.length < 2) return { ok: false, error: "Username needs at least 2 characters." };
    if (pass.length < 4) return { ok: false, error: "Passcode needs at least 4 characters." };
    if (state.users.some((u) => String(u.username || "").trim().toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: "That username is taken." };
    }
    const user = {
      id: stableId(name),
      username: name,
      passcode: pass,
      role: normRole(role),
      avatar: null,
      color: AVATAR_COLORS[state.users.length % AVATAR_COLORS.length],
      assigned: [],
      theme: "lime",
      customAccent: null,
    };
    state.users.push(user);
    save();
    publishBoard();
    return { ok: true, user };
  }

  function removePerson(id) {
    if (!isAdmin()) return { ok: false, error: "Only admins can remove people." };
    const target = state.users.find((u) => u.id === id);
    if (!target) return { ok: false, error: "No such person." };
    if (target.id === state.currentUserId) return { ok: false, error: "You can't remove yourself." };
    state.users = state.users.filter((u) => u.id !== id);
    state.messages = state.messages.filter((m) => m.from !== id && !(m.scope || "").includes(id));
    state.chats = (state.chats || [])
      .map((c) => ({ ...c, members: c.members.filter((m) => m !== id) }))
      .filter((c) => c.members.length);
    gamesForStorage().forEach((g) => {
      if (g.assignedTo) g.assignedTo = g.assignedTo.filter((uid2) => uid2 !== id);
    });
    save();
    publishBoard();
    return { ok: true };
  }

  /* An admin can hand admin rights to a worker, or take them away again. Never
     for themselves, so the workshop always keeps the admin who is signed in. */
  function setRole(userId, role) {
    if (!isAdmin()) return { ok: false, error: "Only admins can change a role." };
    const next = normRole(role);
    const target = state.users.find((u) => u.id === userId);
    if (!target) return { ok: false, error: "No such person." };
    if (target.id === state.currentUserId) return { ok: false, error: "You can't change your own role." };
    if (target.role === "admin" && next !== "admin" && state.users.filter((u) => u.role === "admin").length < 2) {
      return { ok: false, error: "The workshop needs at least one admin." };
    }
    if (target.role === next) return { ok: true, user: target };
    target.role = next;
    save();
    publishBoard();
    return { ok: true, user: target };
  }

  function users() {
    return state.users.slice();
  }

  /* ---------- games ---------- */
  /* custom games live next to the built-in catalogue */
  let custom = [];
  try {
    custom = JSON.parse(localStorage.getItem(KEY + ".games") || "[]");
    if (!Array.isArray(custom)) custom = [];
  } catch (err) {
    custom = [];
  }

  function gamesForStorage() {
    return custom;
  }

  /* Older custom games were saved with no cover at all; give them the same
     automatic picture the rest of the library gets. */
  if (window.PowerplayGameCover && custom.length) {
    let fixed = false;
    custom.forEach((g) => {
      if (window.PowerplayGameCover.ensure(g)) fixed = true;
    });
    if (fixed) {
      try {
        localStorage.setItem(KEY + ".games", JSON.stringify(custom));
      } catch (err) {}
    }
  }

  function allGames() {
    // the workshop library is the single source of truth, so anything the
    // website saved is also assignable in the app
    const live = window.PowerplayApp && window.PowerplayApp.getGames ? window.PowerplayApp.getGames() : null;
    if (live && live.length) return live.map((g) => ({ ...g, builtIn: true }));
    return games()
      .map((g) => ({ ...g, builtIn: true }))
      .concat(custom.map((g) => ({ ...g, builtIn: false })));
  }

  function addGame({ title, genre, pitch }) {
    if (!canCreateGames()) return { ok: false, error: "Only admins and quarter admins can create games." };
    const name = String(title || "").trim();
    if (name.length < 2) return { ok: false, error: "Give the game a title." };
    if (allGames().some((g) => g.title.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: "A game with that title already exists." };
    }
    const game = {
      id: "custom-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
      title: name,
      genre: genre || "Prototype",
      status: "In progress",
      pitch: String(pitch || "").trim() || "No pitch yet.",
      cover: null,
      url: "",
      createdBy: state.currentUserId,
    };
    if (window.PowerplayGameCover) window.PowerplayGameCover.ensure(game);
    custom.unshift(game);
    persistGames();
    save();
    return { ok: true, game };
  }

  function persistGames() {
    try {
      localStorage.setItem(KEY + ".games", JSON.stringify(custom));
    } catch (err) {
      console.warn("Could not save games", err);
    }
  }

  function assignedTo(gameId) {
    return state.users.filter((u) => (u.assigned || []).includes(gameId));
  }

  function assign(gameId, userId) {
    if (!isAdmin()) return { ok: false, error: "Only admins can assign work." };
    const game = allGames().find((g) => g.id === gameId);
    const user = state.users.find((u) => u.id === userId);
    if (!game || !user) return { ok: false, error: "Pick a game and a worker." };
    if (user.role === "admin") return { ok: false, error: "Assign work to workers, not admins." };
    if ((user.assigned || []).includes(gameId)) {
      return { ok: false, error: `${user.username} already has ${game.title}.` };
    }
    user.assigned = (user.assigned || []).concat(gameId);
    save();
    publishBoard();
    return { ok: true, user, game };
  }

  /* A game someone may create lands on their own board, so they can work on it
     without waiting for the admin to assign it. */
  function claimGame(gameId) {
    const me = current();
    if (!me || !canCreateGames(me)) return { ok: false };
    if ((me.assigned || []).includes(gameId)) return { ok: true };
    me.assigned = (me.assigned || []).concat(gameId);
    save();
    return { ok: true };
  }

  function unassign(gameId, userId) {
    if (!isAdmin()) return { ok: false, error: "Only admins can assign work." };
    const user = state.users.find((u) => u.id === userId);
    if (!user) return { ok: false, error: "No such person." };
    user.assigned = (user.assigned || []).filter((g) => g !== gameId);
    save();
    publishBoard();
    return { ok: true };
  }

  /* ---------- chats ---------- */
  /* a DM belongs to a pair, so both people open the same thread */
  function dmScope(a, b) {
    return "dm:" + [a, b].sort().join("|");
  }

  /* Whose chat is it? The group belongs to everyone, a named chat to the people put
     in it, and a DM to the two people in it. */
  function isParticipant(scopeId, user = current()) {
    if (!user) return false;
    const id = String(scopeId || "");
    if (id === "group") return true;
    if (id.indexOf("dm:") === 0) return id.slice(3).split("|").indexOf(user.id) >= 0;
    if (id.indexOf("chat:") === 0) {
      const chat = chatFor(id);
      return !!chat && chat.members.indexOf(user.id) >= 0;
    }
    return false;
  }

  /* Announcements is a noticeboard: admins post, everyone else reads. Every other
     chat takes messages from the people in it. */
  function canPost(scopeId, user = current()) {
    if (!user) return false;
    if (String(scopeId || "") === "group") return canPostAnnouncements(user);
    return isParticipant(scopeId, user);
  }

  /* An admin can watch a chat that is not theirs: read it and leave a comment, but
     the messages in it stay the business of the people who are actually in it. */
  function canComment(scopeId, user = current()) {
    return !!user && user.role === "admin" && canSeeScope(scopeId, user) && !isParticipant(scopeId, user);
  }

  /* A chat made with "+ New chat": a name and the people in it. Admins see every
     one of them so they can keep an eye on the team; everyone else sees the chats
     they were put in. */
  function chatScopes(user) {
    return (state.chats || [])
      .filter((c) => c.members.includes(user.id) || user.role === "admin")
      .sort((a, b) => (a.at || 0) - (b.at || 0))
      .map((c) => ({ id: "chat:" + c.id, label: c.name, kind: "chat", chat: c, watch: c.members.indexOf(user.id) < 0 }));
  }

  /* A direct chat is not made automatically: it appears in the list only once the
     two people have actually written in it. Anyone who wants to start talking to
     another person makes the chat with "+ New chat". */
  function hasMessages(scopeId) {
    return (state.messages || []).some((m) => m.scope === scopeId);
  }

  function visibleScopes(user = current()) {
    if (!user) return [];
    const head = [{ id: "group", label: "Announcements", kind: "group" }].concat(chatScopes(user));
    if (user.role === "admin") {
      const workers = state.users.filter((u) => u.role !== "admin");
      const mine = workers
        .map((u) => ({ id: dmScope(user.id, u.id), label: u.username, kind: "dm", user: u }))
        .filter((s) => hasMessages(s.id));
      /* chats the workers have with each other, read-only, once they exist */
      const watched = [];
      for (let i = 0; i < workers.length; i++) {
        for (let j = i + 1; j < workers.length; j++) {
          const id = dmScope(workers[i].id, workers[j].id);
          if (!hasMessages(id)) continue;
          watched.push({
            id,
            label: workers[i].username + " ↔ " + workers[j].username,
            kind: "dm",
            watch: true,
          });
        }
      }
      return head.concat(mine, watched);
    }
    /* a worker can message anyone else in the workshop; an admin can read those
       chats but only comment in them */
    return head.concat(
      state.users
        .filter((u) => u.id !== user.id)
        .map((u) => ({ id: dmScope(user.id, u.id), label: u.username, kind: "dm", user: u }))
        .filter((s) => hasMessages(s.id))
    );
  }

  /* Start a chat with a name and a set of people; you are always in it. */
  function createChat({ name, members } = {}) {
    const user = current();
    if (!user) return { ok: false, error: "Sign in first." };
    const ids = [];
    (Array.isArray(members) ? members : []).forEach((id) => {
      if (state.users.some((u) => u.id === id) && !ids.includes(id)) ids.push(id);
    });
    if (!ids.includes(user.id)) ids.push(user.id);
    if (ids.length < 2) return { ok: false, error: "Pick at least one person to chat with." };
    const names = ids
      .map((id) => (state.users.find((u) => u.id === id) || {}).username)
      .filter(Boolean);
    const chat = {
      id: uid("c"),
      name: String(name || "").trim().slice(0, 40) || names.slice(0, 3).join(", "),
      members: ids,
      createdBy: user.id,
      at: Date.now(),
    };
    if (!Array.isArray(state.chats)) state.chats = [];
    state.chats.push(chat);
    save();
    return { ok: true, chat, scope: "chat:" + chat.id };
  }

  function chatFor(scopeId) {
    const id = String(scopeId || "").replace(/^chat:/, "");
    return (state.chats || []).find((c) => c.id === id) || null;
  }

  /* Who may rename or delete a chat: the people in a named chat (any admin too),
     never Announcements, and never a chat that only belongs to one pair. */
  function canRenameChat(scopeId, user = current()) {
    if (!user) return false;
    const id = String(scopeId || "");
    if (id.indexOf("chat:") !== 0) return false;
    const chat = chatFor(id);
    if (!chat) return false;
    return user.role === "admin" || chat.members.indexOf(user.id) >= 0;
  }

  /* Deleting takes the chat away for everyone in it. A named chat goes when the
     person who made it (or an admin) says so; a direct chat when either of the
     two people does. */
  function canDeleteChat(scopeId, user = current()) {
    if (!user) return false;
    const id = String(scopeId || "");
    if (id === "group") return false;
    if (user.role === "admin") return id.indexOf("chat:") === 0 ? !!chatFor(id) : id.indexOf("dm:") === 0;
    if (id.indexOf("chat:") === 0) {
      const chat = chatFor(id);
      return !!chat && chat.createdBy === user.id;
    }
    return id.indexOf("dm:") === 0 && isParticipant(id, user);
  }

  function renameChat(scopeId, name) {
    if (!canRenameChat(scopeId)) return { ok: false, error: "Only the people in this chat can rename it." };
    const chat = chatFor(scopeId);
    const clean = String(name || "").trim().slice(0, 40);
    if (!clean) return { ok: false, error: "Give the chat a name." };
    if (chat.name === clean) return { ok: true, chat };
    chat.name = clean;
    chat.renamedAt = Date.now();
    save();
    return { ok: true, chat };
  }

  function deleteChat(scopeId) {
    const user = current();
    const id = String(scopeId || "");
    if (!canDeleteChat(id, user)) return { ok: false, error: "You can't delete this chat." };
    const chat = chatFor(id);
    if (!Array.isArray(state.deletedScopes)) state.deletedScopes = [];
    state.deletedScopes.push({ id, at: Date.now() });
    state.deletedScopes = state.deletedScopes.slice(-300);
    if (chat) state.chats = (state.chats || []).filter((c) => c.id !== chat.id);
    state.messages = state.messages.filter((m) => m.scope !== id);
    save();
    return { ok: true };
  }

  function canSeeScope(scopeId, user = current()) {
    return visibleScopes(user).some((s) => s.id === scopeId);
  }

  function messages(scopeId) {
    return state.messages
      .filter((m) => m.scope === scopeId && !isOldAnnouncement(m))
      .sort((a, b) => a.at - b.at);
  }

  function sendMessage(scopeId, text, image) {
    const user = current();
    const body = String(text || "").trim().slice(0, 400);
    if (!user) return { ok: false };
    if (!body && !image) return { ok: false, error: "Write something or pick a picture." };
    const pic = image ? cleanImage(image) : null;
    if (image && !pic) {
      const tooBig = String(image.src || "").length > IMAGE_LIMIT;
      return { ok: false, error: tooBig ? "That picture is too big — try a smaller one." : "That picture can't be sent." };
    }
    if (!canSeeScope(scopeId, user)) return { ok: false, error: "You can't post in that chat." };
    if (!canPost(scopeId, user)) {
      return { ok: false, error: "Announcements is for admins — you can read it here." };
    }
    if (!isParticipant(scopeId, user)) {
      return { ok: false, error: "This chat is between other people — you can comment on it instead." };
    }
    const msg = { id: uid("m"), scope: scopeId, from: user.id, text: body, at: Date.now() };
    if (scopeId === "group") msg.gen = ANNOUNCEMENTS_GEN;
    if (pic) msg.image = pic;
    state.messages.push(msg);
    save();
    return { ok: true, message: msg };
  }

  /* A comment an admin leaves in a chat they are only watching. It sits in the same
     thread, marked, so the people in the chat can read it. */
  function addComment(scopeId, text) {
    const user = current();
    const body = String(text || "").trim().slice(0, 400);
    if (!user) return { ok: false, error: "Sign in first." };
    if (!body) return { ok: false, error: "Write a comment first." };
    if (!canComment(scopeId, user)) {
      return {
        ok: false,
        error: canSeeScope(scopeId, user)
          ? "You are in this chat — send a message instead."
          : "You can't comment in that chat.",
      };
    }
    const msg = { id: uid("m"), scope: scopeId, from: user.id, text: body, at: Date.now(), comment: true };
    state.messages.push(msg);
    save();
    return { ok: true, message: msg };
  }

  /* ---------- calls ----------
     A call opens Google Meet. Meet has no public way to open the same named room
     twice without an account, so the person who starts the call makes a meeting
     there and the thread asks them to paste the link for the other person. */
  function callUrl() {
    return "https://meet.google.com/new";
  }

  /* A call belongs to a chat that has exactly two people in it: a direct chat, or
     a chat someone started with one other person. */
  function isOneToOne(scopeId) {
    const id = String(scopeId || "");
    if (id.indexOf("dm:") === 0) return id.slice(3).split("|").filter(Boolean).length === 2;
    if (id.indexOf("chat:") === 0) {
      const chat = chatFor(id);
      return !!chat && Array.isArray(chat.members) && chat.members.length === 2;
    }
    return false;
  }

  /* Open the room and leave the other person a way in, in the thread itself. */
  function startCall(scopeId, video) {
    const user = current();
    if (!user) return { ok: false, error: "Sign in first." };
    if (!isOneToOne(scopeId)) return { ok: false, error: "A call is for a chat between two people." };
    if (!isParticipant(scopeId, user)) return { ok: false, error: "You are not in this chat." };
    const url = callUrl();
    const msg = {
      id: uid("m"),
      scope: scopeId,
      from: user.id,
      text: video
        ? "Video call started on Google Meet \u2014 open it and paste the meeting link here so the other person can join."
        : "Call started on Google Meet \u2014 open it and paste the meeting link here so the other person can join.",
      at: Date.now(),
      call: { url, video: !!video },
    };
    state.messages.push(msg);
    save();
    return { ok: true, message: msg, url };
  }

  /* ---------- meetings ---------- */
  /* An admin books a meeting and sends it into a group, naming who is in it. */
  function scheduleMeeting({ scopeId, title, at, people } = {}) {
    const user = current();
    if (!user) return { ok: false, error: "Sign in first." };
    if (user.role !== "admin") return { ok: false, error: "Only admins schedule meetings." };
    const id = String(scopeId || "");
    const group = id === "group" || !!chatFor(id);
    if (!group || !canSeeScope(id, user)) return { ok: false, error: "Pick a group to send it to." };
    const when = Number(at);
    if (!when || !isFinite(when)) return { ok: false, error: "Pick the day and time." };
    if (when < Date.now() - 60000) return { ok: false, error: "That time has already passed." };
    const ids = [];
    (Array.isArray(people) ? people : []).forEach((personId) => {
      if (state.users.some((u) => u.id === personId) && !ids.includes(personId)) ids.push(personId);
    });
    if (!ids.length) return { ok: false, error: "Tick who is included." };
    const name = String(title || "").trim().slice(0, 60) || "Team meeting";
    const msg = {
      id: uid("m"),
      scope: id,
      from: user.id,
      text: "Meeting: " + name,
      at: Date.now(),
      meeting: { id: uid("mt"), title: name, at: when, people: ids },
    };
    if (id === "group") msg.gen = ANNOUNCEMENTS_GEN;
    state.messages.push(msg);
    save();
    return { ok: true, message: msg };
  }

  /* ---------- carrying chats to the other devices ---------- */
  /* Only chats travel: the people and their passcodes stay in the published file. */
  function chatBundle() {
    return {
      v: 1,
      chats: state.chats || [],
      messages: state.messages || [],
      deleted: (state.deleted || []).slice(-300),
      deletedScopes: (state.deletedScopes || []).slice(-300),
    };
  }

  /* Messages are merged, never replaced, and nothing is ever removed just
     because the other device has not seen it: a device that only carries a few
     messages must not be able to empty the others. Only an explicit removal
     (state.deleted) takes a message away, and an edit wins by its time. */
  function receiveChats(bundle, at) {
    if (!bundle || !Array.isArray(bundle.messages)) return false;
    const me = current();
    const incoming = new Map();
    /* A chat made on the other device arrives with its first message, so membership
       is checked against that arriving list too, not only against the list here. */
    const arrives = new Map();
    (Array.isArray(bundle.chats) ? bundle.chats : []).forEach((c) => {
      if (c && c.id && Array.isArray(c.members)) arrives.set("chat:" + c.id, c.members);
    });
    const inArrivingChat = (scopeId) =>
      !!me && arrives.has(scopeId) && arrives.get(scopeId).indexOf(me.id) >= 0;
    bundle.messages.forEach((m) => {
      /* A worker's device keeps only the chats that worker may open. A direct chat
         has no place in the list until it has a message, so the first message of
         a pair is allowed by participation, not by the list. */
      if (!m || !m.id || !me) return;
      if (!(canSeeScope(m.scope, me) || isParticipant(m.scope, me) || inArrivingChat(m.scope))) return;
      if (isAutoGreeting(m)) return; /* an old device may still offer it */
      if (isOldAnnouncement(m)) return; /* the announcements were restarted */
      incoming.set(m.id, m);
    });
    const gone = new Set((Array.isArray(bundle.deleted) ? bundle.deleted : []).map((d) => d && d.id).filter(Boolean));
    let changed = false;
    if (gone.size) {
      if (!Array.isArray(state.deleted)) state.deleted = [];
      const known = new Set(state.deleted.map((d) => d && d.id));
      gone.forEach((id) => {
        if (!known.has(id)) {
          state.deleted.push({ id, at: Number(at || Date.now()) });
          changed = true;
        }
      });
    }
    /* A chat somebody deleted stays deleted here too: its messages are dropped
       and the chat itself is not brought back by an older copy. */
    const goneScopes = new Set((state.deletedScopes || []).map((d) => d && d.id).filter(Boolean));
    if (Array.isArray(bundle.deletedScopes)) {
      bundle.deletedScopes.forEach((d) => {
        if (!d || !d.id) return;
        if (!goneScopes.has(String(d.id))) {
          goneScopes.add(String(d.id));
          changed = true;
        }
      });
    }
    if (goneScopes.size) {
      if (!Array.isArray(state.deletedScopes)) state.deletedScopes = [];
      const knownScopes = new Set(state.deletedScopes.map((d) => d && d.id));
      goneScopes.forEach((id) => {
        if (!knownScopes.has(id)) state.deletedScopes.push({ id, at: Number(at || Date.now()) });
      });
      state.deletedScopes = state.deletedScopes.slice(-300);
      const before = (state.chats || []).length;
      state.chats = (state.chats || []).filter((c) => !goneScopes.has("chat:" + c.id));
      if (state.chats.length !== before) changed = true;
    }
    const next = [];
    state.messages.forEach((m) => {
      if (gone.has(m.id) || goneScopes.has(m.scope)) {
        changed = true;
        return;
      }
      const remote = incoming.get(m.id);
      if (remote) {
        incoming.delete(m.id);
        const pick = (remote.editedAt || 0) > (m.editedAt || 0) ? remote : m;
        if (pick !== m) changed = true;
        next.push(pick);
      } else {
        next.push(m);
      }
    });
    incoming.forEach((m) => {
      if (gone.has(m.id) || goneScopes.has(m.scope)) return;
      next.push(m);
      changed = true;
    });
    (Array.isArray(bundle.chats) ? bundle.chats : []).forEach((c) => {
      if (!c || !c.id || goneScopes.has("chat:" + c.id)) return;
      const mine = (state.chats || []).find((x) => x.id === c.id);
      if (!mine) {
        if (!Array.isArray(state.chats)) state.chats = [];
        state.chats.push(c);
        changed = true;
        return;
      }
      /* The newest rename wins; a device that never renamed it cannot undo one. */
      if ((c.renamedAt || 0) > (mine.renamedAt || 0) && c.name) {
        mine.name = String(c.name).slice(0, 40);
        mine.renamedAt = Number(c.renamedAt) || 0;
        changed = true;
      }
    });
    if (!changed) return false;
    next.sort((a, b) => (a.at || 0) - (b.at || 0));
    state.messages = next;
    save();
    if (window.PowerplaySync && window.PowerplaySync.refresh) window.PowerplaySync.refresh(KEY);
    return true;
  }

  function findMessage(id) {
    return state.messages.find((m) => m.id === id) || null;
  }

  function canTouchMessage(msg) {
    const user = current();
    if (!user || !msg) return false;
    if (!canSeeScope(msg.scope, user)) return false;
    return msg.from === user.id || user.role === "admin";
  }

  /* Editing keeps the picture and marks the message so people know it changed. */
  function editMessage(id, text) {
    const msg = findMessage(id);
    if (!canTouchMessage(msg)) return { ok: false, error: "You can't edit that message." };
    const body = String(text || "").trim().slice(0, 400);
    if (!body && !msg.image) return { ok: false, error: "A message can't be empty." };
    msg.text = body;
    msg.editedAt = Date.now();
    save();
    return { ok: true, message: msg };
  }

  function deleteMessage(id) {
    const msg = findMessage(id);
    if (!canTouchMessage(msg)) return { ok: false, error: "You can't delete that message." };
    state.messages = state.messages.filter((m) => m.id !== id);
    if (!Array.isArray(state.deleted)) state.deleted = [];
    state.deleted.push({ id, at: Date.now() });
    state.deleted = state.deleted.slice(-300);
    save();
    return { ok: true };
  }

  function forwardMessage(id, scopeId) {
    const msg = findMessage(id);
    const user = current();
    if (!msg || !canTouchMessage(msg)) return { ok: false, error: "You can't forward that message." };
    if (!canSeeScope(scopeId, user)) return { ok: false, error: "You can't post in that chat." };
    if (!canPost(scopeId, user)) {
      return { ok: false, error: "Announcements is for admins — you can read it here." };
    }
    const copy = {
      id: uid("m"),
      scope: scopeId,
      from: user.id,
      text: msg.text,
      at: Date.now(),
      forwardedFrom: msg.from,
    };
    if (scopeId === "group") copy.gen = ANNOUNCEMENTS_GEN;
    if (msg.image) copy.image = { ...msg.image };
    state.messages.push(copy);
    save();
    return { ok: true, message: copy };
  }

  /* ---------- profile ---------- */
  function updateProfile({ username, passcode }) {
    const user = current();
    if (!user) return { ok: false, error: "Sign in first." };
    const name = String(username || "").trim();
    const pass = String(passcode || "").trim();
    if (name.length < 2) return { ok: false, error: "Username needs at least 2 characters." };
    if (pass.length < 4) return { ok: false, error: "Passcode needs at least 4 characters." };
    if (state.users.some((u) => u.id !== user.id && String(u.username || "").trim().toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: "That username is taken." };
    }
    // A passcode changed here must survive the next load of the published account list.
    if (pass !== user.passcode) {
      user.passcodeOverridden = true;
      /* The old hash no longer proves this passcode: let the board publish a new one. */
      user.hash = null;
    }
    user.username = name;
    user.passcode = pass;
    save();
    publishBoard();
    return { ok: true, user };
  }

  function setAvatar(dataUrl) {
    const user = current();
    if (!user) return { ok: false };
    user.avatar = dataUrl || null;
    save();
    return { ok: true, user };
  }

  function setTheme(themeId, customAccent) {
    const user = current();
    if (!user) return { ok: false };
    if (customAccent) {
      user.customAccent = customAccent;
      user.theme = "custom";
    } else {
      user.theme = THEMES[themeId] ? themeId : "lime";
      user.customAccent = null;
    }
    save();
    return { ok: true, user };
  }

  function themeFor(user) {
    if (!user) return THEMES.lime;
    if (user.theme === "custom" && user.customAccent) {
      return { accent: user.customAccent, ink: "#0a0b10" };
    }
    return THEMES[user.theme] || THEMES.lime;
  }

  window.PowerplayAccounts = {
    THEMES,
    AVATAR_COLORS,
    ROLES,
    ROLE_LABEL,
    normRole,
    current,
    isAdmin,
    canCreateGames,
    canPostAnnouncements,
    users,
    allGames,
    addPerson,
    importAccounts,
    removePerson,
    setRole,
    addGame,
    assign,
    unassign,
    claimGame,
    assignedTo,
    login,
    refreshShared,
    publishBoard,
    keepBoardAlive,
    chatBundle,
    receiveChats,
    logout,
    visibleScopes,
    createChat,
    chatFor,
    canRenameChat,
    canDeleteChat,
    renameChat,
    deleteChat,
    fileText,
    mergeBackup,
    canSeeScope,
    messages,
    sendMessage,
    addComment,
    isParticipant,
    canComment,
    canPost,
    editMessage,
    deleteMessage,
    forwardMessage,
    findMessage,
    isOneToOne,
    callUrl,
    startCall,
    scheduleMeeting,
    updateProfile,
    setAvatar,
    setTheme,
    themeFor,
    reload,
    save,
  };
})();
