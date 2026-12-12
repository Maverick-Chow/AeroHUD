(() => {
  const hud = document.getElementById("hud");
  const MAX_ICONS = 4; // a tile shows a 2x2 grid, the 4th slot becomes "+N" on overflow
  const FLIGHT_MS = 520;
  const FLIGHT_EASING = "cubic-bezier(0.45, 0, 0.2, 1)";
  const icons = {};      // app icon data URLs by bundle id, each sent once by init.lua
  let phase = "hidden";  // "hidden" | "waiting" (for the window to be painted) | "in" | "out" (fading)
  let held = false;      // the peek key is down: stay up until release()
  let busy = 0;          // a move animation is staged or in flight
  let linger = 0;        // ms to stay up once nothing is animating and the key is up
  let token = 0;         // of the last show/move, sent back to init.lua once faded out
  let pending = null;    // a show waiting for the window to be painted (refresh can update it)
  let outTimer = null;
  let flightTimer = null;
  let flights = [];      // the running move animations, if any
  let generation = 0;    // bumped by every show/move so stale callbacks do nothing
  let lastActive = null; // where the highlight was (see toCentre), so the next one glides from there

  // Tell init.lua something through the webview's message port.
  function post(message) {
    try { webkit.messageHandlers.aerohud.postMessage(message); } catch (e) { /* no port */ }
  }

  function restart(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth; // force reflow so the animation replays
    el.classList.add(cls);
  }

  function renderIcons(el, ws, data, animate) {
    const withIcons = data.showAppIcons
      ? (ws.apps || []).filter(a => icons[a.bundle])
      : [];
    if (withIcons.length === 0) {
      const empty = document.createElement("div");
      empty.className = ws.occupied ? "tile-count" : "tile-empty";
      if (ws.occupied) empty.textContent = ws.apps.length;
      el.appendChild(empty);
      return;
    }
    const overflow = withIcons.length > MAX_ICONS;
    const shown = withIcons.slice(0, overflow ? MAX_ICONS - 1 : MAX_ICONS);
    shown.forEach((a, i) => {
      const img = document.createElement("img");
      img.src = icons[a.bundle];
      img.title = a.name;
      img.dataset.bundle = a.bundle;
      if (animate) {
        img.className = "pop";
        img.style.animationDelay = (80 + i * 40) + "ms";
      }
      el.appendChild(img);
    });
    if (overflow) {
      const more = document.createElement("div");
      more.className = "tile-more";
      more.textContent = "+" + (withIcons.length - shown.length);
      el.appendChild(more);
    }
  }

  // Where el is inside #hud, ignoring transforms (the HUD scales as it pops in).
  function offsetIn(el) {
    let left = 0, top = 0;
    while (el && el !== hud) {
      left += el.offsetLeft;
      top += el.offsetTop;
      el = el.offsetParent;
      if (el && el !== hud) { left += el.clientLeft; top += el.clientTop; }
    }
    return { left, top };
  }

  // A position in #hud made relative to its horizontal centre, and back, to
  // carry it over a redraw. The HUD is centred, so its centre stays put on
  // screen when it changes width, unlike its left edge.
  function toCentre(p) {
    return { left: p.left - hud.offsetWidth / 2, top: p.top };
  }

  function fromCentre(p) {
    return p && { left: p.left + hud.offsetWidth / 2, top: p.top };
  }

  // Where the highlight is now, even mid-glide, relative to the HUD's centre.
  function highlightAt(el) {
    const style = getComputedStyle(el);
    return toCentre({ left: parseFloat(style.left), top: parseFloat(style.top) });
  }

  // Draw a group per monitor where init.lua placed it, with its workspace tiles.
  // animateIcons: pop in the active tile's icons. landed: name of a tile to
  // bounce. glideFrom: name of the tile the highlight glides from, instead of
  // where it last was (the focused tile itself: don't glide). Returns the
  // highlight element.
  function renderTiles(data, animateIcons = true, landed = null, glideFrom = null) {
    // A highlight still gliding carries on from where it is now.
    const old = hud.querySelector(".tile-active");
    const gliding = old && old.getAnimations().length > 0 ? highlightAt(old) : null;
    hud.innerHTML = "";
    hud.style.width = data.width + "px";
    hud.style.height = data.height + "px";
    const rows = {};
    data.monitors.forEach(m => {
      const group = document.createElement("div");
      group.className = "group";
      group.dataset.monitor = m.id;
      Object.assign(group.style, { left: m.x + "px", top: m.y + "px", width: m.w + "px", height: m.h + "px" });
      if (data.monitors.length > 1) {
        const label = document.createElement("div");
        label.className = "group-label";
        label.textContent = m.name;
        group.appendChild(label);
      }
      const row = document.createElement("div");
      row.className = "tiles";
      group.appendChild(row);
      hud.appendChild(group);
      rows[m.id] = row;
    });
    // After the groups, so it is drawn over their backgrounds but under the tiles.
    const active = document.createElement("div");
    active.className = "tile-active";
    hud.appendChild(active);

    let activeTile = null, fromTile = null;
    data.workspaces.forEach(ws => {
      const row = rows[ws.monitor];
      if (!row) return;
      const isActive = ws.name === data.workspace;
      const tile = document.createElement("div");
      tile.className = "tile" + (ws.occupied ? " occupied" : "") + (isActive ? " active" : "")
        + (ws.visible && !isActive ? " visible" : "") + (ws.name === landed ? " landed" : "");
      tile.dataset.name = ws.name;

      const icons = document.createElement("div");
      icons.className = "tile-icons";
      renderIcons(icons, ws, data, animateIcons && isActive);
      tile.appendChild(icons);

      const label = document.createElement("div");
      label.className = "tile-label";
      label.textContent = ws.name;
      tile.appendChild(label);

      row.appendChild(tile);
      if (isActive) activeTile = tile;
      if (ws.name === glideFrom) fromTile = tile;
    });

    if (!activeTile) { active.style.display = "none"; return active; }
    const pos = offsetIn(activeTile);
    // Start from the previous position so the highlight glides.
    const from = fromTile ? offsetIn(fromTile) : fromCentre(gliding ?? lastActive) ?? pos;
    active.style.height = activeTile.offsetHeight + "px";
    active.style.left = from.left + "px";
    active.style.top = from.top + "px";
    void active.offsetWidth; // commit the start position so the transition runs
    active.style.left = pos.left + "px";
    active.style.top = pos.top + "px";
    lastActive = toCentre(pos);
    return active;
  }

  function tileFor(name) {
    return hud.querySelector(`.tile[data-name="${CSS.escape(name)}"]`);
  }

  function popIn(quick) {
    hud.classList.toggle("quick", quick);
    hud.classList.remove("out");
    if (phase !== "in") restart(hud, "in");
    phase = "in";
  }

  // Run fn once the window is on screen and has been painted, so that no
  // animation plays while the HUD can't be seen yet.
  function whenPainted(fn) {
    const paint = () => requestAnimationFrame(() => requestAnimationFrame(fn));
    if (document.visibilityState === "visible") { paint(); return; }
    document.addEventListener("visibilitychange", function wait() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", wait);
      paint();
    });
  }

  // Fade out once the key is up and nothing animates any more (pop-in,
  // highlight glide, icons, flights, landing), after the optional linger.
  function settle() {
    clearTimeout(outTimer);
    if (phase !== "in" || held || busy) return;
    const running = document.getAnimations().filter(a => a.playState === "running");
    if (running.length) {
      const gen = generation;
      Promise.all(running.map(a => a.finished.catch(() => {}))).then(() => {
        if (gen === generation) settle();
      });
      return;
    }
    outTimer = setTimeout(() => {
      phase = "out";
      hud.classList.remove("in");
      restart(hud, "out");
    }, linger);
  }

  // Once faded out, init.lua hides the window so it never blocks clicks.
  hud.addEventListener("animationend", e => {
    if (e.target !== hud || e.animationName !== "fade-out" || phase !== "out") return;
    phase = "hidden";
    post({ event: "faded", token });
  });

  // Start a show or move: run start(fresh) with the HUD on screen. If it isn't
  // up yet (fresh), pop it in first, once the window has been painted.
  function begin(data, start) {
    const gen = interrupt();
    token = data.token;
    held = !!data.hold;
    linger = (data.duration || 0) * 1000;
    document.body.className = `theme-${data.theme}`;
    const go = () => {
      const fresh = phase !== "in";
      popIn(!!data.quick);
      start(fresh);
      settle();
    };
    if (phase === "in" || phase === "out") { go(); return; }
    phase = "waiting";
    whenPainted(() => { if (gen === generation) go(); });
  }

  function animate(el, keyframes) {
    const anim = el.animate(keyframes, { duration: FLIGHT_MS, easing: FLIGHT_EASING });
    flights.push(anim);
    return anim;
  }

  // Fly a copy of the moved app's icon from its old tile to its new one. Like
  // the tile copy in flyWorkspace, it lives in #hud so it scales and fades
  // with the HUD.
  function fly(moved, data, done) {
    const from = tileFor(moved.from);
    const to = tileFor(moved.to);
    const src = from && from.querySelector(`img[data-bundle="${CSS.escape(moved.bundle)}"]`);
    const icon = icons[moved.bundle];
    if (!from || !to || !icon || !data.showAppIcons) { done(); return; }

    const startEl = src || from.querySelector(".tile-icons");
    const endEl = to.querySelector(".tile-icons");
    const start = offsetIn(startEl);
    const end = offsetIn(endEl);
    const size = src ? src.offsetWidth : 24;
    const x0 = start.left + startEl.offsetWidth / 2 - size / 2;
    const y0 = start.top + startEl.offsetHeight / 2 - size / 2;
    const dx = end.left + endEl.offsetWidth / 2 - size / 2 - x0;
    const dy = end.top + endEl.offsetHeight / 2 - size / 2 - y0;

    const clone = document.createElement("img");
    clone.className = "flying";
    clone.src = icon;
    Object.assign(clone.style, { left: x0 + "px", top: y0 + "px", width: size + "px", height: size + "px" });
    hud.appendChild(clone);
    if (src) src.style.visibility = "hidden";

    const anim = animate(clone, [
      { transform: "translate(0, 0) scale(1)" },
      { transform: `translate(${dx / 2}px, ${dy / 2 - 26}px) scale(1.25)`, offset: 0.45 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.8)` },
    ]);
    anim.onfinish = () => { clone.remove(); done(); };
    anim.oncancel = () => clone.remove();
  }

  // Move a workspace's tile to its new monitor's group: draw the new layout,
  // animate the groups and the other tiles from where they were (FLIP), and
  // fly a copy of the tile across. The copy lives in #hud so the HUD's colours
  // and theme apply to it. The highlight moves along with its tile, and only
  // glides if the focus changes.
  function flyWorkspace(name, after, done) {
    const from = tileFor(name);
    if (!from) { renderTiles(after, false, name); done(); return; }

    const groupsBefore = {};
    hud.querySelectorAll(".group").forEach(g => {
      groupsBefore[g.dataset.monitor] = { ...toCentre(offsetIn(g)), width: g.offsetWidth, height: g.offsetHeight };
    });
    const tilesBefore = {};
    hud.querySelectorAll(".tile").forEach(t => { tilesBefore[t.dataset.name] = toCentre(offsetIn(t)); });
    const start = toCentre(offsetIn(from));
    const clone = from.cloneNode(true);
    const focused = hud.querySelector(".tile.active");
    const keepsFocus = !!focused && focused.dataset.name === after.workspace;
    const highlightBefore = keepsFocus && highlightAt(hud.querySelector(".tile-active"));

    const active = renderTiles(after, false, null, keepsFocus ? after.workspace : null);
    const to = tileFor(name);
    if (!to) { done(); return; }
    const end = toCentre(offsetIn(to));

    // Put each group back where it was, in the new HUD's coordinates, and note
    // how far every tile is from where it was drawn. Layout is linear in the
    // group's position and size, so animating both back together lines up.
    const groups = [];
    hud.querySelectorAll(".group").forEach(g => {
      const b = groupsBefore[g.dataset.monitor];
      if (!b) return;
      const now = { left: g.style.left, top: g.style.top, width: g.style.width, height: g.style.height };
      const at = fromCentre(b);
      const was = { left: at.left + "px", top: at.top + "px", width: b.width + "px", height: b.height + "px" };
      Object.assign(g.style, was);
      groups.push({ g, was, now });
    });
    const tiles = [];
    hud.querySelectorAll(".tile").forEach(t => {
      const b = tilesBefore[t.dataset.name];
      if (t === to || !b) return;
      const p = toCentre(offsetIn(t));
      if (b.left !== p.left || b.top !== p.top) tiles.push({ t, dx: b.left - p.left, dy: b.top - p.top });
    });
    groups.forEach(({ g, now }) => Object.assign(g.style, now));

    groups.forEach(({ g, was, now }) => animate(g, [was, now]));
    tiles.forEach(({ t, dx, dy }) => animate(t, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }]));

    const carriesHighlight = to.classList.contains("active");
    if (carriesHighlight) active.style.visibility = "hidden";
    else if (highlightBefore) {
      // Same timing as its tile's group, so the two stay together all the way.
      const was = fromCentre(highlightBefore);
      animate(active, [
        { left: was.left + "px", top: was.top + "px" },
        { left: active.style.left, top: active.style.top },
      ]);
    }

    clone.classList.remove("landed");
    clone.classList.add("flying-tile");
    const startAt = fromCentre(start);
    Object.assign(clone.style, { left: startAt.left + "px", top: startAt.top + "px" });
    hud.appendChild(clone);
    to.style.visibility = "hidden";

    const dx = end.left - start.left;
    const dy = end.top - start.top;
    const anim = animate(clone, [
      { transform: "translate(0, 0) scale(1)" },
      { transform: `translate(${dx / 2}px, ${dy / 2 - 18}px) scale(1.08)`, offset: 0.45 },
      { transform: `translate(${dx}px, ${dy}px) scale(1)` },
    ]);
    anim.onfinish = () => {
      clone.remove();
      to.style.visibility = "";
      if (carriesHighlight) active.style.visibility = "";
      restart(to, "landed");
      done();
    };
    anim.oncancel = () => clone.remove();
  }

  // Stop any move animation in progress. Returns the new generation number.
  function interrupt() {
    clearTimeout(flightTimer);
    clearTimeout(outTimer);
    busy = 0;
    pending = null;
    flights.forEach(anim => anim.cancel());
    flights = [];
    document.querySelectorAll(".flying, .flying-tile").forEach(el => el.remove());
    return ++generation;
  }

  // Start a move animation: draw the old layout, then run animation(done)
  // once the HUD is up. done(land) runs land, unless a newer show/move took
  // over, and lets the HUD fade out once the landing has played. A HUD just
  // coming up shows the highlight on its tile: the focus hasn't changed.
  function startMove(data, before, animation) {
    begin(data, fresh => {
      const gen = generation;
      busy++;
      renderTiles(before, false, null, fresh ? before.workspace : null);
      // Let the HUD finish springing in before anything takes off.
      flightTimer = setTimeout(() => {
        animation((land = () => {}) => {
          if (gen !== generation) return; // a newer show/move took over
          land();
          busy--;
          settle();
        });
      }, fresh ? 260 : 0);
    });
  }

  window.hud = {
    // A workspace switch, or a peek (quick). The highlight glides from where
    // it was, or from data.previous if the HUD is just coming up.
    show(data) {
      begin(data, fresh => {
        renderTiles(pending || data, !data.quick, null, fresh ? data.previous : null);
        pending = null;
      });
      if (phase === "waiting") pending = data;
    },

    // A window moved: show the old layout, fly the icon, then show the new one.
    move(data) {
      const before = { ...data.before, showAppIcons: data.showAppIcons };
      const after = { ...data.after, showAppIcons: data.showAppIcons };
      startMove(data, before, done => fly(data.moved, before, () => {
        done(() => renderTiles(after, false, data.moved.to));
      }));
    },

    // A workspace moved to another monitor: show the old layout, then fly its
    // tile over to the new one.
    moveWorkspace(data) {
      const before = { ...data.before, showAppIcons: data.showAppIcons };
      const after = { ...data.after, showAppIcons: data.showAppIcons };
      startMove(data, before, done => flyWorkspace(data.moved.workspace, after, done));
    },

    // Fresher data for the HUD already on screen: redraw without animating.
    refresh(data) {
      if (busy) return;
      if (phase === "waiting" && pending) pending = { ...pending, ...data };
      else if (phase === "in") renderTiles(data, false);
    },

    // The peek key was released: fade out once nothing animates any more.
    release() {
      held = false;
      settle();
    },

    // App icons the page hasn't been sent yet, by bundle id.
    addIcons(more) {
      Object.assign(icons, more);
    },

    // init.lua hid the window without a fade: start over on the next show.
    reset() {
      interrupt();
      phase = "hidden";
      held = false;
      hud.classList.remove("in", "out");
    },
  };

  // A new page has no icons yet: have init.lua send them again.
  post({ event: "ready" });
})();
