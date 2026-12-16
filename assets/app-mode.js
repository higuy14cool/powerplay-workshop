/* ============================================================
   POWERPLAY app layer — sign-in gate and team tools on top of
   the website page (same markup, same styles).
   ============================================================ */
(function () {
  "use strict";

  const A = window.PowerplayAccounts;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const state = { scope: "group", avatarDraft: undefined, editingId: null, forwardId: null };
  let booted = false;

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  function initials(name) {
    const parts = String(name || "?").replace(/[^a-zA-Z0-9 /]/g, " ").split(/[\s/]+/).filter(Boolean);
    return (parts[0] || "?").slice(0, 1).concat(parts[1] ? parts[1].slice(0, 1) : "").toUpperCase();
  }

  function hexToRgba(hex, alpha) {
    const h = String(hex || "#b6ff3d").replace("#", "");
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
    const n = parseInt(full.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  function paintAvatar(el, user) {
    if (!el) return;
    el.innerHTML = "";
    el.style.background = (user && user.color) || "";
    if (user && user.avatar) {
      const img = new Image();
      img.src = user.avatar;
      img.alt = "";
      el.appendChild(img);
    } else {
      el.textContent = initials(user ? user.username : "");
    }
  }

  function toast(msg, kind) {
    if (window.PowerplayApp && window.PowerplayApp.toast) window.PowerplayApp.toast(msg, kind);
  }

  function openModal(name) {
    const modal = $("#" + name + "Modal");
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add("locked");
    if (name === "workers") scrollChatToEnd();
    const first = modal.querySelector("input, select, textarea, button");
    if (first) requestAnimationFrame(() => first.focus({ preventScroll: true }));
  }

  /* Land on the newest message whenever a chat is shown. The log is often
     rendered while its modal is still hidden, when scrollHeight reads 0, so
     wait for a frame after it is visible. */
  function scrollChatToEnd() {
    const log = $("#chatThread");
    if (!log) return;
    requestAnimationFrame(() => {
      log.scrollTop = log.scrollHeight;
      requestAnimationFrame(() => {
        log.scrollTop = log.scrollHeight;
      });
    });
  }

  function closeModal(name) {
    const modal = $("#" + name + "Modal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("locked");
  }

  /* ---------- theme ---------- */
  function applyTheme(user) {
    const theme = A.themeFor(user);
    const root = document.documentElement.style;
    root.setProperty("--lime", theme.accent);
    root.setProperty("--lime-soft", hexToRgba(theme.accent, 0.14));
    root.setProperty("--accent", theme.accent);
  }

  /* ---------- sign in ---------- */
  function showLogin() {
    document.body.classList.add("is-locked");
    const shell = $("#appShell");
    if (shell) shell.setAttribute("inert", "");
    const screen = $("#loginScreen");
    if (screen) screen.hidden = false;
    const input = $("#loginUser");
    if (input) setTimeout(() => input.focus({ preventScroll: true }), 60);
  }

  function showApp(user) {
    document.body.classList.remove("is-locked");
    // the Architect's saved chats belong to this account, whichever way we got here
    if (window.PowerplayChats) window.PowerplayChats.syncToAccount();
    const shell = $("#appShell");
    if (shell) shell.removeAttribute("inert");
    if ($("#loginScreen")) $("#loginScreen").hidden = true;
    applyTheme(user);
    paintMe();
    applyRole(user);
    // Workers only see the games assigned to them where the library sits.
    if (window.PowerplayApp && window.PowerplayApp.setGameScope) {
      window.PowerplayApp.setGameScope(
        user.role !== "admin"
          ? (game) => {
              const me = A.current();
              return !!me && (me.assigned || []).includes(game.id);
            }
          : null
      );
    }
    if (!booted) {
      booted = true;
      bindTeam();
      bindProfile();
    }
  }

  function paintMe() {
    const user = A.current();
    paintAvatar($("#meAvatar"), user);
    $("#meName").textContent = user ? user.username : "";
    const who = $("#statusWho");
    if (who) who.textContent = "Workshop online";
  }

  function applyRole(user) {
    const admin = !!user && user.role === "admin";
    $("#navAddPerson").hidden = !admin;
    $("#navSchedule").hidden = !admin;
    // a quarter admin adds games to the library; a semi admin posts announcements
    $("#openAddGame").hidden = !A.canCreateGames(user);
  }

  let checking = false;

  async function onLogin(event) {
    event.preventDefault();
    if (checking) return;
    const user = $("#loginUser").value.trim();
    const pass = $("#loginPass").value;
    const error = $("#loginError");
    let result = A.login(user, pass);
    if (!result.ok) {
      /* Not here yet: look for a freshly published account before refusing. */
      checking = true;
      const button = $("#loginBtn");
      const label = button.textContent;
      button.disabled = true;
      button.textContent = "Checking…";
      try {
        const found = await A.refreshShared({ username: user, passcode: pass });
        if (found) result = A.login(user, pass);
      } finally {
        checking = false;
        button.disabled = false;
        button.textContent = label;
      }
    }
    if (!result.ok) {
      error.textContent = result.error;
      error.hidden = false;
      $("#loginPass").value = "";
      $("#loginPass").focus();
      return;
    }
    error.hidden = true;
    $("#loginPass").value = "";
    showApp(result.user);
    if (result.user.role === "admin") A.publishBoard();
    /* Anyone who signs in here helps the shared list outlive its twelve hours. */
    if (A.keepBoardAlive) A.keepBoardAlive();
    /* The work saved on the other devices is waiting on the relay: bring it in. */
    if (window.PowerplayCloud) setTimeout(() => window.PowerplayCloud.pull(), 400);
    toast(`Signed in as ${result.user.username}`, "ok");
  }

  function onLogout() {
    A.logout();
    window.location.reload();
  }

  /* ---------- profile ---------- */
  function renderProfile() {
    const user = A.current();
    if (!user) return;
    state.avatarDraft = user.avatar || null;
    paintAvatar($("#profileAvatar"), user);
    $("#profileUser").value = user.username;
    $("#profilePass").value = user.passcode;
    $("#profileError").hidden = true;
    renderSwatches(user);
    const custom = $("#customAccent");
    if (custom) custom.value = user.customAccent || A.themeFor(user).accent;
  }

  function renderSwatches(user) {
    const wrap = $("#swatches");
    if (!wrap) return;
    wrap.innerHTML = "";
    const active = user.theme === "custom" ? "custom" : user.theme;
    Object.keys(A.THEMES).forEach((id) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swatch" + (id === active ? " is-active" : "");
      btn.style.background = A.THEMES[id].accent;
      btn.title = id[0].toUpperCase() + id.slice(1);
      btn.dataset.theme = id;
      wrap.appendChild(btn);
    });
  }

  function saveAvatarFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (!/^image\//.test(file.type)) return toast("Pick an image file.", "err");
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const size = 192;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const side = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        const data = canvas.toDataURL("image/jpeg", 0.82);
        const res = A.setAvatar(data);
        if (!res.ok) return toast("That picture is too big — try a smaller one.", "err");
        state.avatarDraft = data;
        paintAvatar($("#profileAvatar"), A.current());
        paintMe();
        toast("Picture updated", "ok");
      };
      img.onerror = () => toast("That image could not be read.", "err");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function onProfileSubmit(event) {
    event.preventDefault();
    const res = A.updateProfile({ username: $("#profileUser").value, passcode: $("#profilePass").value });
    const error = $("#profileError");
    if (!res.ok) {
      error.textContent = res.error;
      error.hidden = false;
      return;
    }
    error.hidden = true;
    paintMe();
    toast("Profile saved", "ok");
  }

  function onThemePick(event) {
    const btn = event.target.closest("[data-theme]");
    if (!btn) return;
    const res = A.setTheme(btn.dataset.theme);
    if (!res.ok) return;
    applyTheme(A.current());
    renderSwatches(A.current());
    paintMe();
  }

  function onCustomAccent() {
    const value = $("#customAccent").value;
    const res = A.setTheme("custom", value);
    if (!res.ok) return;
    applyTheme(A.current());
    renderSwatches(A.current());
  }

  function onResetTheme() {
    A.setTheme("lime");
    applyTheme(A.current());
    renderSwatches(A.current());
    $("#customAccent").value = A.THEMES.lime.accent;
    paintMe();
  }

  function bindProfile() {
    $("#meBtn").addEventListener("click", () => {
      renderProfile();
      openModal("profile");
    });
    $("#profileForm").addEventListener("submit", onProfileSubmit);
    $("#avatarFile").addEventListener("change", saveAvatarFile);
    $("#avatarRemove").addEventListener("click", () => {
      A.setAvatar(null);
      state.avatarDraft = null;
      paintAvatar($("#profileAvatar"), A.current());
      paintMe();
      toast("Picture removed", "ok");
    });
    $("#swatches").addEventListener("click", onThemePick);
    $("#customAccent").addEventListener("input", onCustomAccent);
    $("#resetTheme").addEventListener("click", onResetTheme);
  }


  /* ---------- shared game lookup ---------- */
  function liveGames() {
    const fromLibrary = window.PowerplayApp && window.PowerplayApp.getGames ? window.PowerplayApp.getGames() : null;
    return (fromLibrary && fromLibrary.length ? fromLibrary : A.allGames()).slice();
  }

  function gameTitle(id) {
    const game = liveGames().find((g) => g.id === id);
    return game ? game.title : "Removed game";
  }

  function refreshScope() {
    // Re-apply the worker's scope after an admin changes assignments.
    if (window.PowerplayApp && window.PowerplayApp.setGameScope && A.current() && A.current().role !== "admin") {
      window.PowerplayApp.setGameScope((game) => {
        const me = A.current();
        return !!me && (me.assigned || []).includes(game.id);
      });
    }
  }

  /* ---------- team: work board ---------- */
  function fillAssignForm() {
    const userSel = $("#assignUser");
    const gameSel = $("#assignGame");
    if (!userSel || !gameSel) return;
    const workers = A.users().filter((u) => u.role !== "admin");
    userSel.innerHTML = workers.length
      ? workers.map((u) => `<option value="${esc(u.id)}">${esc(u.username)}</option>`).join("")
      : '<option value="">No workers yet</option>';
    gameSel.innerHTML = liveGames()
      .map((g) => `<option value="${esc(g.id)}">${esc(g.title)}</option>`)
      .join("");
  }

  /* What each role means, spelled out before the change is made. */
  const ROLE_ASK = {
    worker: (name) => `Make ${name} a worker again? They work only on the games assigned to them.`,
    quarter: (name) => `Make ${name} a quarter admin? They can add games to the library, and nothing else changes.`,
    semi: (name) => `Make ${name} a semi admin? They can post in Announcements, and nothing else changes.`,
    admin: (name) => `Make ${name} an admin? They can add and remove people, change roles, assign work and read every chat.`,
  };

  function renderBoard() {
    const list = $("#boardList");
    const me = A.current();
    if (!list || !me) return;
    const admin = me.role === "admin";
    const people = A.users()
      .slice()
      .sort((a, b) => {
        const rank = (p) => A.ROLES.indexOf(p.role);
        return rank(a) === rank(b) ? a.username.localeCompare(b.username) : rank(a) - rank(b);
      })
      .filter((p) => admin || p.id === me.id);

    list.innerHTML = "";
    if (!people.length) {
      list.innerHTML = '<p class="empty-note">No people yet.</p>';
      return;
    }

    people.forEach((person) => {
      const row = document.createElement("div");
      row.className = "board-row";

      const av = document.createElement("span");
      av.className = "avatar";
      paintAvatar(av, person);

      const main = document.createElement("div");
      main.className = "board-row-main";
      main.innerHTML = `<b>${esc(person.username)}</b><span>${A.ROLE_LABEL[person.role] || "Member"}</span>`;

      const chips = document.createElement("div");
      chips.className = "chips";
      chips.style.display = "flex";
      chips.style.flexWrap = "wrap";
      chips.style.gap = "6px";
      if (!person.assigned || !person.assigned.length) {
        chips.innerHTML = '<span class="chip chip-muted">' + (person.role === "admin" ? "Not assignable" : "No game yet") + "</span>";
      } else {
        person.assigned.forEach((gameId) => {
          const chip = document.createElement("span");
          chip.className = "chip";
          chip.textContent = gameTitle(gameId);
          if (admin) {
            const x = document.createElement("button");
            x.type = "button";
            x.textContent = "×";
            x.title = "Unassign";
            x.addEventListener("click", () => {
              const res = A.unassign(gameId, person.id);
              if (!res.ok) return toast(res.error, "err");
              renderBoard();
              refreshScope();
              paintMe();
              toast(`${gameTitle(gameId)} unassigned`, "ok");
            });
            chip.appendChild(x);
          }
          chips.appendChild(chip);
        });
      }

      row.append(av, main, chips);

      if (admin && person.id !== me.id) {
        const del = document.createElement("button");
        del.className = "icon-btn";
        del.type = "button";
        del.title = `Remove ${person.username}`;
        del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
        del.addEventListener("click", () => {
          if (!window.confirm(`Remove ${person.username}?`)) return;
          const res = A.removePerson(person.id);
          if (!res.ok) return toast(res.error, "err");
          renderBoard();
          fillAssignForm();
          renderChat();
          toast("Person removed", "ok");
        });
        const roleSelect = document.createElement("select");
        roleSelect.className = "chip chip-outline role-select";
        roleSelect.title = `What ${person.username} may do`;
        roleSelect.setAttribute("aria-label", `Role for ${person.username}`);
        A.ROLES.forEach((r) => {
          const opt = document.createElement("option");
          opt.value = r;
          opt.textContent = A.ROLE_LABEL[r] || r;
          if (r === person.role) opt.selected = true;
          roleSelect.appendChild(opt);
        });
        roleSelect.addEventListener("change", () => {
          const to = roleSelect.value;
          if (to === person.role) return;
          if (!window.confirm(ROLE_ASK[to](person.username))) {
            roleSelect.value = person.role;
            return;
          }
          const res = A.setRole(person.id, to);
          if (!res.ok) {
            roleSelect.value = person.role;
            return toast(res.error, "err");
          }
          renderBoard();
          fillAssignForm();
          paintMe();
          refreshScope();
          renderChat();
          toast(`${person.username} is now ${A.ROLE_LABEL[to] || to}`, "ok");
        });
        row.appendChild(roleSelect);
        row.appendChild(del);
      }

      list.appendChild(row);
    });
  }

  function onAssign(event) {
    event.preventDefault();
    const userId = $("#assignUser").value;
    const gameId = $("#assignGame").value;
    const error = $("#assignError");
    if (!userId || !gameId) {
      error.textContent = "Pick a person and a game first.";
      error.hidden = false;
      return;
    }
    const res = A.assign(gameId, userId);
    if (!res.ok) {
      error.textContent = res.error;
      error.hidden = false;
      return;
    }
    error.hidden = true;
    renderBoard();
    refreshScope();
    toast(`${gameTitle(gameId)} → ${res.user.username}`, "ok");
  }

  /* ---------- team: chats ---------- */
  function renderScopes() {
    const wrap = $("#chatScopes");
    const me = A.current();
    if (!wrap || !me) return;
    const scopes = A.visibleScopes();
    if (!scopes.some((s) => s.id === state.scope)) state.scope = scopes.length ? scopes[0].id : "group";
    wrap.innerHTML = "";
    scopes.forEach((scope) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "scope-chip" + (scope.id === state.scope ? " is-active" : "") + (scope.watch ? " is-watch" : "");
      btn.textContent = scope.kind === "dm" ? `@ ${scope.label}` : scope.kind === "chat" ? `# ${scope.label}` : scope.label;
      if (scope.watch) btn.title = "You can read this chat and comment, not send messages";
      btn.addEventListener("click", () => {
        state.scope = scope.id;
        state.editingId = null;
        renderChat();
      });
      wrap.appendChild(btn);
    });
  }

  function currentScope() {
    return A.visibleScopes().find((s) => s.id === state.scope) || null;
  }

  /* true when this is someone else's chat: the admin reads and comments only */
  function watching() {
    return !!A.current() && !A.isParticipant(state.scope);
  }

  function chatTitle() {
    const scope = currentScope();
    if (!scope) return "Team chat";
    const name = scope.kind === "dm" ? `Chat with ${scope.label}` : scope.label;
    return watching() ? `${name} · read and comment only` : name;
  }

  /* Call and video live in a chat that is just two people: you and one other
     worker or admin. Groups, Announcements and chats you only watch get none. */
  function renderCallButtons() {
    const box = $("#chatCallBtns");
    if (!box) return;
    const scope = currentScope();
    const me = A.current();
    const live = !!scope && !!me && !scope.watch && A.isOneToOne(scope.id);
    if (!live) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    box.innerHTML = "";
    [
      { video: false, label: "Call", title: "Start a voice call" },
      { video: true, label: "Video", title: "Start a video call" },
    ].forEach((kind) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip chip-outline call-btn";
      btn.dataset.call = kind.video ? "video" : "voice";
      btn.title = kind.title;
      btn.textContent = kind.label;
      btn.addEventListener("click", () => {
        const res = A.startCall(state.scope, kind.video);
        if (!res.ok) return toast(res.error, "err");
        window.open(res.url, "_blank", "noopener");
        renderChat();
        toast(kind.video ? "Video call opened — Join is in the chat." : "Call opened — Join is in the chat.", "ok");
      });
      box.appendChild(btn);
    });
  }

  /* Rename and delete sit next to the chat title: a named chat can be renamed by
     the people in it, and a chat can be deleted by whoever made it or an admin. */
  function renderChatActions() {
    const box = $("#chatActions");
    if (!box) return;
    const scope = currentScope();
    const rename = !!scope && A.canRenameChat(scope.id);
    const remove = !!scope && A.canDeleteChat(scope.id);
    box.hidden = !(rename || remove);
    const renameBtn = $("#chatRenameBtn");
    const deleteBtn = $("#chatDeleteBtn");
    if (renameBtn) renameBtn.hidden = !rename;
    if (deleteBtn) deleteBtn.hidden = !remove;
    if (deleteBtn && scope) deleteBtn.title = scope.kind === "dm" ? `Delete the chat with ${scope.label}` : `Delete ${scope.label}`;
  }

  function renderChat() {
    renderScopes();
    const title = $("#chatTitle");
    if (title) title.textContent = chatTitle();
    renderChatActions();
    renderCallButtons();
    const log = $("#chatThread");
    const me = A.current();
    if (!log || !me) return;
    const watch = watching();
    /* Announcements is a noticeboard: admins and semi admins post, everyone else reads. */
    const announce = state.scope === "group" && !A.canPostAnnouncements(me);
    const canPost = !announce;
    const field = $("#chatInput");
    const sendBtn = $("#chatForm") ? $("#chatForm button[type=submit]") : null;
    const photoBtn = $("#chatPhotoBtn");
    if (field) {
      field.disabled = !canPost;
      field.placeholder = announce
        ? "Announcements — admins and semi admins post here"
        : watch
        ? "Add a comment for the people in this chat…"
        : "Message the crew…";
    }
    if (sendBtn) {
      sendBtn.textContent = watch ? "Comment" : "Send";
      sendBtn.disabled = !canPost;
    }
    if (photoBtn) photoBtn.hidden = watch || !canPost;
    const msgs = A.messages(state.scope);
    log.innerHTML = "";
    if (announce) {
      const note = document.createElement("p");
      note.className = "chat-watch-note";
      note.textContent = "Announcements is read-only for you. Admins and semi admins post here.";
      log.appendChild(note);
    }
    if (watch) {
      const note = document.createElement("p");
      note.className = "chat-watch-note";
      note.textContent = "You are watching this chat. You can read it and leave comments, but the messages stay between the people in it.";
      log.appendChild(note);
    }
    if (!msgs.length) {
      const empty = document.createElement("p");
      empty.className = "empty-note";
      empty.textContent = state.scope === "group" ? "No announcements yet." : "No messages yet — say hello.";
      log.appendChild(empty);
      return;
    }
    const byId = {};
    A.users().forEach((u) => (byId[u.id] = u));
    const admin = me.role === "admin";
    msgs.forEach((m) => {
      const who = byId[m.from];
      const mine = m.from === me.id;
      const bubble = document.createElement("div");
      bubble.className = "msg" + (mine && !m.comment ? " is-me" : "") + (m.comment ? " is-comment" : "");
      bubble.dataset.msg = m.id;

      const label = document.createElement("small");
      const when = new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      label.textContent = `${who ? who.username : "Someone"} · ${when}` + (m.comment ? " · comment" : "");
      bubble.append(label);

      if (state.editingId === m.id) {
        const form = document.createElement("form");
        form.className = "msg-edit";
        const field = document.createElement("input");
        field.value = m.text || "";
        field.maxLength = 400;
        field.placeholder = "Edit your message…";
        const save = document.createElement("button");
        save.className = "btn btn-lime";
        save.type = "submit";
        save.textContent = "Save";
        const cancel = document.createElement("button");
        cancel.className = "btn btn-ghost";
        cancel.type = "button";
        cancel.textContent = "Cancel";
        form.append(field, save, cancel);
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const res = A.editMessage(m.id, field.value);
          if (!res.ok) return toast(res.error, "err");
          state.editingId = null;
          renderChat();
          toast("Message edited", "ok");
        });
        cancel.addEventListener("click", () => {
          state.editingId = null;
          renderChat();
        });
        bubble.appendChild(form);
        log.appendChild(bubble);
        setTimeout(() => field.focus(), 0);
        return;
      }

      if (m.forwardedFrom) {
        const fwd = document.createElement("span");
        fwd.className = "msg-fwd";
        const src = byId[m.forwardedFrom];
        fwd.textContent = `↪ forwarded from ${src ? src.username : "someone"}`;
        bubble.appendChild(fwd);
      }
      if (m.text) {
        const body = document.createElement("div");
        body.className = "msg-text";
        body.textContent = m.text;
        bubble.appendChild(body);
      }
      if (m.image) {
        const link = document.createElement("a");
        link.className = "msg-pic";
        link.href = m.image.src;
        link.target = "_blank";
        link.rel = "noopener";
        const img = document.createElement("img");
        img.src = m.image.src;
        img.alt = m.image.name || "picture";
        img.loading = "lazy";
        img.addEventListener("load", () => {
          if (log.scrollHeight - log.scrollTop - log.clientHeight < 80) scrollChatToEnd();
        });
        link.appendChild(img);
        bubble.appendChild(link);
      }
      if (m.call) {
        const a = document.createElement("a");
        a.className = "btn btn-lime call-join";
        a.href = m.call.url;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = "Open Google Meet";
        bubble.appendChild(a);
      }
      if (m.meeting) {
        const card = document.createElement("div");
        card.className = "msg-meeting";
        const name = document.createElement("strong");
        name.textContent = m.meeting.title;
        const when = document.createElement("span");
        when.className = "meeting-when";
        when.textContent = new Date(m.meeting.at).toLocaleString([], {
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
        const who = document.createElement("span");
        who.className = "meeting-people";
        const names = (m.meeting.people || []).map((id) => (byId[id] || {}).username).filter(Boolean);
        who.textContent = names.length ? "With " + names.join(", ") : "With the team";
        const join = document.createElement("a");
        join.className = "btn btn-lime call-join";
        join.href = A.callUrl();
        join.target = "_blank";
        join.rel = "noopener";
        join.textContent = "Open Google Meet";
        card.append(name, when, who, join);
        bubble.appendChild(card);
      }
      if (m.editedAt) {
        const mark = document.createElement("span");
        mark.className = "msg-edited";
        mark.textContent = "edited";
        bubble.appendChild(mark);
      }

      const actions = document.createElement("div");
      actions.className = "msg-actions";
      if (mine || admin) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = "Edit";
        edit.dataset.act = "edit";
        edit.addEventListener("click", () => {
          state.editingId = m.id;
          renderChat();
        });
        actions.appendChild(edit);
        const del = document.createElement("button");
        del.type = "button";
        del.textContent = "Delete";
        del.dataset.act = "delete";
        del.addEventListener("click", () => {
          if (!window.confirm("Delete this message?")) return;
          const res = A.deleteMessage(m.id);
          if (!res.ok) return toast(res.error, "err");
          renderChat();
          toast("Message deleted", "ok");
        });
        actions.appendChild(del);
      }
      const fwdBtn = document.createElement("button");
      fwdBtn.type = "button";
      fwdBtn.textContent = "Forward";
      fwdBtn.dataset.act = "forward";
      fwdBtn.addEventListener("click", () => openForward(m.id));
      actions.appendChild(fwdBtn);
      bubble.appendChild(actions);

      log.appendChild(bubble);
    });
    log.scrollTop = log.scrollHeight;
    scrollChatToEnd();
  }

  /* ---------- forward a message to another chat ---------- */
  function openForward(id) {
    const msg = A.findMessage(id);
    const me = A.current();
    if (!msg || !me) return;
    state.forwardId = id;
    const list = $("#forwardList");
    if (!list) return;
    list.innerHTML = "";
    A.visibleScopes()
      .filter((scope) => scope.id !== msg.scope && A.canPost(scope.id))
      .forEach((scope) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "format-opt";
        btn.textContent = scope.kind === "dm" ? `@ ${scope.label}` : scope.kind === "chat" ? `# ${scope.label}` : scope.label;
        btn.addEventListener("click", () => {
          const res = A.forwardMessage(id, scope.id);
          closeModal("forward");
          if (!res.ok) return toast(res.error, "err");
          if (state.scope === scope.id) renderChat();
          toast(`Forwarded to ${scope.kind === "dm" ? scope.label : scope.kind === "chat" ? "#" + scope.label : scope.label}`, "ok");
        });
        list.appendChild(btn);
      });
    if (!list.children.length) {
      list.innerHTML = '<p class="empty-note">There is nowhere else to forward it yet.</p>';
    }
    openModal("forward");
  }

  /* ---------- schedule a meeting (admins) ---------- */
  function openMeeting() {
    const me = A.current();
    if (!me || me.role !== "admin") return toast("Only admins schedule meetings.", "err");
    const form = $("#meetingForm");
    if (form) form.reset();
    const error = $("#meetingError");
    if (error) error.hidden = true;
    const group = $("#meetingGroup");
    if (group) {
      group.innerHTML = "";
      A.visibleScopes()
        .filter((scope) => scope.kind === "group" || scope.kind === "chat")
        .forEach((scope) => {
          const opt = document.createElement("option");
          opt.value = scope.id;
          opt.textContent = scope.kind === "group" ? scope.label : "# " + scope.label;
          group.appendChild(opt);
        });
    }
    const who = $("#meetingPeople");
    if (who) {
      who.innerHTML = "";
      A.users().forEach((u) => {
        const label = document.createElement("label");
        label.className = "new-chat-person";
        const tick = document.createElement("input");
        tick.type = "checkbox";
        tick.value = u.id;
        tick.checked = true;
        const name = document.createElement("span");
        name.textContent = u.username;
        const role = document.createElement("em");
        role.textContent = A.ROLE_LABEL[u.role] || u.role;
        label.append(tick, name, role);
        who.appendChild(label);
      });
    }
    const when = $("#meetingWhen");
    if (when) when.value = dateTimeValue(nextHour());
    openModal("meeting");
  }

  function nextHour() {
    const d = new Date();
    d.setSeconds(0, 0);
    d.setMinutes(0);
    d.setHours(d.getHours() + 1);
    return d;
  }

  /* "datetime-local" wants the local time without a timezone: 2026-11-24T15:30 */
  function dateTimeValue(d) {
    const pad = (n) => String(n).padStart(2, "0");
    return (
      d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      "T" + pad(d.getHours()) + ":" + pad(d.getMinutes())
    );
  }

  function onScheduleMeeting(event) {
    event.preventDefault();
    const error = $("#meetingError");
    const when = $("#meetingWhen");
    const at = when && when.value ? new Date(when.value).getTime() : 0;
    const people = $$("#meetingPeople input[type=checkbox]")
      .filter((el) => el.checked)
      .map((el) => el.value);
    const res = A.scheduleMeeting({
      scopeId: $("#meetingGroup").value,
      title: $("#meetingName").value,
      at,
      people,
    });
    if (!res.ok) {
      if (error) {
        error.textContent = res.error;
        error.hidden = false;
      }
      return;
    }
    if (error) error.hidden = true;
    closeModal("meeting");
    state.scope = res.message.scope;
    state.editingId = null;
    renderChat();
    toast("Meeting scheduled and sent.", "ok");
  }

  /* ---------- a new chat, with as many people as you like ---------- */
  function openNewChat() {
    const me = A.current();
    if (!me) return;
    const box = $("#newChatPeople");
    const error = $("#newChatError");
    if (error) error.hidden = true;
    if ($("#newChatName")) $("#newChatName").value = "";
    if (box) {
      box.innerHTML = "";
      const others = A.users().filter((u) => u.id !== me.id);
      if (!others.length) {
        box.innerHTML = '<p class="empty-note">Add a person first — then you can put them in a chat.</p>';
      }
      others.forEach((u) => {
        const label = document.createElement("label");
        label.className = "new-chat-person";
        const tick = document.createElement("input");
        tick.type = "checkbox";
        tick.value = u.id;
        const name = document.createElement("span");
        name.textContent = u.username;
        const role = document.createElement("em");
        role.textContent = A.ROLE_LABEL[u.role] || u.role;
        label.append(tick, name, role);
        box.appendChild(label);
      });
    }
    openModal("newchat");
  }

  function onCreateChat(event) {
    event.preventDefault();
    const box = $("#newChatPeople");
    const error = $("#newChatError");
    const checked = box ? Array.from(box.querySelectorAll("input:checked")).map((i) => i.value) : [];
    const res = A.createChat({ name: $("#newChatName") ? $("#newChatName").value : "", members: checked });
    if (!res.ok) {
      if (error) { error.textContent = res.error; error.hidden = false; }
      return;
    }
    closeModal("newchat");
    state.scope = res.scope;
    state.editingId = null;
    renderChat();
    toast(`Chat “${res.chat.name}” started`, "ok");
  }

  /* ---------- pictures ---------- */
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("read"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("decode"));
        img.onload = () => {
          const draw = (max, quality) => {
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL("image/jpeg", quality);
          };
          let src = draw(1100, 0.78);
          if (src.length > 700 * 1024) src = draw(820, 0.62);
          if (src.length > 700 * 1024) src = draw(620, 0.5);
          resolve({ src, name: file.name || "picture" });
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  async function sendPhoto(file) {
    const input = $("#chatInput");
    if (watching()) return toast("A watched chat takes comments, not pictures.", "err");
    if (!A.canPost(state.scope)) return toast("Announcements is for admins — you can read it here.", "err");
    try {
      const pic = await shrinkPhoto(file);
      const res = A.sendMessage(state.scope, input ? input.value : "", pic);
      if (!res.ok) return toast(res.error || "Picture not sent.", "err");
      if (input) input.value = "";
      renderChat();
      toast("Picture sent", "ok");
    } catch (err) {
      toast("That picture could not be read.", "err");
    }
  }

  function onSend(event) {
    event.preventDefault();
    const input = $("#chatInput");
    const text = input.value.trim();
    if (!text) return;
    const res = watching() ? A.addComment(state.scope, text) : A.sendMessage(state.scope, text);
    if (!res.ok) return toast(res.error || "Message not sent.", "err");
    input.value = "";
    state.editingId = null;
    renderChat();
  }

  /* Another window changed the workshop: read it again and repaint what is on screen. */
  function refreshLive() {
    A.reload();
    const me = A.current();
    if (!me) return;
    paintMe();
    applyTheme(me);
    refreshScope();
    if (!$("#workersModal").hidden) {
      renderTeam();
      renderScopes();
    }
    if (!$("#profileModal").hidden) renderProfile();
  }

  function renderTeam() {
    const me = A.current();
    if (!me) return;
    const admin = me.role === "admin";
    $("#assignForm").hidden = !admin;
    $("#accountsFile").hidden = !admin;
    $("#accountsRestore").hidden = !admin;
    renderAccountsState();
    fillAssignForm();
    renderBoard();
    renderChat();
  }

  /* The published list of accounts (assets/accounts-data.js). Downloading it lets the
     owner republish, so people added in this browser can sign in everywhere. */
  function downloadAccountFile() {
    if (!A.isAdmin()) return toast("Only admins can export accounts.", "err");
    const users = A.users();
    const body = A.fileText();
    const url = URL.createObjectURL(new Blob([body], { type: "text/javascript" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "accounts-data.js";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(
      `Account file with ${users.length} ${users.length === 1 ? "person" : "people"} downloaded — send it to your worker.`, "ok"
    );
  }

  /* Which people would disappear if this browser's data went away. */
  let accountsStateRun = 0;

  async function renderAccountsState() {
    const line = $("#accountsState");
    if (!line) return;
    const run = ++accountsStateRun;
    const shared = new Set(
      ((window.PowerplaySharedAccounts && window.PowerplaySharedAccounts.users) || [])
        .map((u) => String(u.username || "").trim().toLowerCase())
    );
    // people this browser has already pushed since the page loaded
    (window.PowerplayPublishedUsers || []).forEach((name) =>
      shared.add(String(name || "").trim().toLowerCase())
    );
    /* The people board signs a worker in on any computer without a GitHub
       backup, so somebody it already carries is not stuck in this browser. */
    let onBoard = new Set();
    const board = window.PowerplayBoard;
    if (board && board.people) {
      /* A fresh person is published in the background, so the board can lag a
         second or two behind the click; poll briefly before calling them stuck. */
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          const data = await board.people();
          if (data) onBoard = new Set(data.people.map((p) => String(p.username || "").trim().toLowerCase()));
        } catch (err) {}
        if (run !== accountsStateRun) return;
        const users = A.users().filter((u) => !shared.has(String(u.username || "").trim().toLowerCase()));
        if (!users.length || users.every((u) => onBoard.has(String(u.username || "").trim().toLowerCase()))) break;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 900));
      }
      if (run !== accountsStateRun) return;
    }
    if (run !== accountsStateRun) return;

    const users = A.users();
    const local = users.filter((u) => !shared.has(String(u.username || "").trim().toLowerCase()));
    const boardOnly = local.filter((u) => onBoard.has(String(u.username || "").trim().toLowerCase()));
    const stuck = local.filter((u) => !onBoard.has(String(u.username || "").trim().toLowerCase()));

    if (!local.length) {
      line.textContent = `All ${users.length} ${users.length === 1 ? "person is" : "people are"} published with the site, so an uninstall changes nothing.`;
      return;
    }
    const sync = (window.PowerplayAutoSave && window.PowerplayAutoSave.status && window.PowerplayAutoSave.status()) || {};
    const boardNote = boardOnly.length
      ? `${boardOnly.map((u) => u.username).join(", ")} ${boardOnly.length === 1 ? "is" : "are"} shared through the people board, so ${boardOnly.length === 1 ? "this person" : "these people"} can sign in on any computer already. ` +
        (sync.token && sync.repo
          ? "GitHub backup is also on, so it sticks permanently. "
          : "Turn on GitHub backup to keep a permanent copy that survives an uninstall everywhere. ")
      : "";
    if (!stuck.length) {
      line.textContent = boardNote.trim();
      return;
    }
    const names = stuck.map((u) => u.username).join(", ");
    if (sync.token && sync.repo) {
      line.textContent =
        boardNote +
        `${names} ${stuck.length === 1 ? "is" : "are"} being published to GitHub now — a few seconds and ${stuck.length === 1 ? "this person" : "these people"} can sign in on any computer.`;
      return;
    }
    line.textContent =
      boardNote +
      `Saved in this browser only — ${names} ${stuck.length === 1 ? "is" : "are"} not published, so signing in on another computer fails. ` +
      "Press the GitHub chip at the top and turn on backup to publish them.";
  }

  /* Read a saved account file back in, whatever wrapper it came in. */
  function readAccountFile(text) {
    const trimmed = String(text || "").trim();
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const data = JSON.parse(trimmed.slice(start, end + 1));
      if (Array.isArray(data)) return data;
      return Array.isArray(data.users) ? data.users : null;
    } catch (err) {
      return null;
    }
  }

  function restoreAccountFile(file) {
    if (!A.isAdmin()) return toast("Only admins can restore accounts.", "err");
    const reader = new FileReader();
    reader.onload = () => {
      const rows = readAccountFile(reader.result);
      if (!rows) return toast("That file does not look like an account file.", "err");
      const { added, updated } = A.importAccounts(rows);
      renderBoard();
      fillAssignForm();
      renderChat();
      renderAccountsState();
      const bits = [];
      if (added) bits.push(`${added} restored`);
      if (updated) bits.push(`${updated} updated`);
      toast(bits.length ? `Account file loaded — ${bits.join(", ")}.` : "Everyone in that file is already here.", "ok");
    };
    reader.onerror = () => toast("That file could not be read.", "err");
    reader.readAsText(file);
  }

  /* ---------- add a person ---------- */
  function openPerson() {
    if (!A.isAdmin()) return toast("Only admins can add people.", "err");
    $("#personForm").reset();
    $("#personError").hidden = true;
    openModal("person");
  }

  function onPersonSubmit(event) {
    event.preventDefault();
    const res = A.addPerson({
      username: $("#personUser").value,
      passcode: $("#personPass").value,
      role: $("#personRole").value,
    });
    const error = $("#personError");
    if (!res.ok) {
      error.textContent = res.error;
      error.hidden = false;
      return;
    }
    error.hidden = true;
    $("#personForm").reset();
    closeModal("person");
    renderBoard();
    fillAssignForm();
    renderChat();
    renderAccountsState();
    toast(`${res.user.username} added as ${A.ROLE_LABEL[res.user.role]}`, "ok");
  }

  function bindTeam() {
    $("#navWorkers").addEventListener("click", () => {
      renderTeam();
      openModal("workers");
    });
    $("#navAddPerson").addEventListener("click", openPerson);
    $("#navSchedule").addEventListener("click", openMeeting);
    $("#meetingForm").addEventListener("submit", onScheduleMeeting);
    $$("[data-close-meeting]").forEach((el) => el.addEventListener("click", () => closeModal("meeting")));
    $("#assignForm").addEventListener("submit", onAssign);
    $("#chatForm").addEventListener("submit", onSend);
    const photoBtn = $("#chatPhotoBtn");
    const photoInput = $("#chatPhotoInput");
    if (photoBtn && photoInput) {
      photoBtn.addEventListener("click", () => photoInput.click());
      photoInput.addEventListener("change", () => {
        const file = photoInput.files && photoInput.files[0];
        photoInput.value = "";
        if (file) sendPhoto(file);
      });
    }
    $$("[data-close-forward]").forEach((el) => el.addEventListener("click", () => closeModal("forward")));
    const renameBtn = $("#chatRenameBtn");
    if (renameBtn) {
      renameBtn.addEventListener("click", () => {
        const scope = currentScope();
        if (!scope || !A.canRenameChat(scope.id)) return;
        const next = window.prompt("Name this chat", scope.label);
        if (next === null) return;
        const res = A.renameChat(scope.id, next);
        if (!res.ok) return toast(res.error, "err");
        renderChat();
        toast("Chat renamed", "ok");
      });
    }
    const deleteChatBtn = $("#chatDeleteBtn");
    if (deleteChatBtn) {
      deleteChatBtn.addEventListener("click", () => {
        const scope = currentScope();
        if (!scope || !A.canDeleteChat(scope.id)) return;
        const what = scope.kind === "dm" ? `your chat with ${scope.label}` : `"${scope.label}"`;
        if (!window.confirm(`Delete ${what}? It is removed from every device, with its messages.`)) return;
        const res = A.deleteChat(scope.id);
        if (!res.ok) return toast(res.error, "err");
        state.scope = "group";
        state.editingId = null;
        renderChat();
        toast("Chat deleted", "ok");
      });
    }
    $("#newChatBtn").addEventListener("click", openNewChat);
    $("#newChatForm").addEventListener("submit", onCreateChat);
    $$("[data-close-newchat]").forEach((el) => el.addEventListener("click", () => closeModal("newchat")));
    $("#personForm").addEventListener("submit", onPersonSubmit);
    $("#accountsFile").addEventListener("click", downloadAccountFile);
    $("#accountsRestore").addEventListener("click", () => $("#accountsRestoreInput").click());
    $("#accountsRestoreInput").addEventListener("change", (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = "";
      if (file) restoreAccountFile(file);
    });
    // the website's own "New game" button stays as-is for admins and quarter admins
    $("#openAddGame").addEventListener("click", (event) => {
      if (A.canCreateGames()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      toast("Only admins and quarter admins can create games.", "err");
    }, true);
  }

  /* A worker on their own computer can take the admin's account file in straight from
     the login card, so signing in never has to wait for a publish. */
  function bindLoginImport() {
    const btn = $("#loginImport");
    const input = $("#loginImportInput");
    if (!btn || !input) return;
    const state = $("#loginImportState");
    btn.addEventListener("click", () => input.click());
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      input.value = "";
      if (!file) return;
      let users = null;
      try {
        users = readAccountFile(await file.text());
      } catch (err) {
        users = null;
      }
      if (!users || !users.length) {
        if (state) {
          state.hidden = false;
          state.textContent = "That file has no accounts in it. Ask your admin to press Save account file again.";
        }
        return;
      }
      const res = A.importAccounts(users) || {};
      if (state) {
        state.hidden = false;
        state.textContent =
          "Account file imported — " + (res.added || 0) + " new and " + (res.updated || 0) +
          " updated. Sign in with your own username and passcode.";
      }
      toast("Account file imported.", "ok");
    });
  }

  /* ---------- boot ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    const hostLine = $("#loginHost");
    if (hostLine) hostLine.textContent = "Running on " + location.host;
    $("#loginForm").addEventListener("submit", onLogin);
    bindLoginImport();
    $("#navLogout").addEventListener("click", onLogout);
    const user = A.current();
    if (user) {
      showApp(user);
      /* An admin who was already signed in still republishes, so the board never
         goes stale just because the tab was left open for a day. */
      if (user.role === "admin") A.publishBoard();
      if (A.keepBoardAlive) A.keepBoardAlive();
    } else showLogin();
  });

  window.PowerplayAppMode = { openModal, closeModal, toast, paintMe, applyTheme, refreshScope, renderTeam, refreshLive };
})();
