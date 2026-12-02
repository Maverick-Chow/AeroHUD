(() => {
  const hud = document.getElementById("hud");
  const MAX_ICONS = 4; // a tile shows a 2x2 grid, the 4th slot becomes "+N" on overflow
  const FLIGHT_MS = 520;
  const FLIGHT_EASING = "cubic-bezier(0.45, 0, 0.2, 1)";
  let outTimer = null;
  let flightTimer = null;
  let flights = [];      // the running move animations, if any
  let generation = 0;    // bumped by every show/move so stale callbacks do nothing
  let lastActive = null; // where the highlight was, so the next one glides from there
  let holding = false;   // the peek key is down: stay up until release()
  let moving = false;    // a move animation hasn't finished yet

  function restart(el, cls) {
    el.classList.remove(cls);
    void el.offsetWidth; // force reflow so the animation replays
    el.classList.add(cls);
  }

  function renderIcons(el, ws, data, animate) {
    const withIcons = data.showAppIcons
      ? (ws.apps || []).filter(a => data.icons && data.icons[a.bundle])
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
      img.src = data.icons[a.bundle];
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

  // Where el is on the page, ignoring transforms.
  function pagePos(el) {
    const p = offsetIn(el);
    return { left: p.left + hud.offsetLeft, top: p.top + hud.offsetTop };
  }

  // Draw a group per monitor where init.lua placed it, with its workspace tiles.
  // animateIcons: pop in the active tile's icons. landed: name of a tile to
  // bounce. Returns the highlight element.
  function renderTiles(data, animateIcons = true, landed = null) {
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

    let activeTile = null;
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
    });

    if (!activeTile) { active.style.display = "none"; return active; }
    const pos = offsetIn(activeTile);
    // Start from the previous position so the highlight glides.
    const from = lastActive ?? pos;
    active.style.height = activeTile.offsetHeight + "px";
    active.style.left = from.left + "px";
    active.style.top = from.top + "px";
    void active.offsetWidth; // commit the start position so the transition runs
    active.style.left = pos.left + "px";
    active.style.top = pos.top + "px";
    lastActive = pos;
    return active;
  }

  function tileFor(name) {
    return hud.querySelector(`.tile[data-name="${CSS.escape(name)}"]`);
  }

  function popIn(theme, quick = false) {
    document.body.className = `theme-${theme}`;
    hud.classList.toggle("quick", quick);
    hud.classList.remove("out");
    if (!hud.classList.contains("in")) restart(hud, "in");
  }

  function scheduleOut(ms) {
    clearTimeout(outTimer);
    if (holding) return;
    outTimer = setTimeout(() => {
      hud.classList.remove("in");
      restart(hud, "out");
    }, ms);
  }

  function animate(el, keyframes) {
    const anim = el.animate(keyframes, { duration: FLIGHT_MS, easing: FLIGHT_EASING });
    flights.push(anim);
    return anim;
  }

  // Fly a copy of the moved app's icon from its old tile to its new one.
  function fly(moved, data, done) {
    const from = tileFor(moved.from);
    const to = tileFor(moved.to);
    const src = from && from.querySelector(`img[data-bundle="${CSS.escape(moved.bundle)}"]`);
    const icon = data.icons && data.icons[moved.bundle];
    if (!from || !to || !icon || !data.showAppIcons) { done(); return; }

    const start = (src || from.querySelector(".tile-icons")).getBoundingClientRect();
    const end = to.querySelector(".tile-icons").getBoundingClientRect();
    const size = src ? start.width : 24;
    const x0 = start.left + start.width / 2 - size / 2;
    const y0 = start.top + start.height / 2 - size / 2;
    const dx = end.left + end.width / 2 - size / 2 - x0;
    const dy = end.top + end.height / 2 - size / 2 - y0;

    const clone = document.createElement("img");
    clone.className = "flying";
    clone.src = icon;
    Object.assign(clone.style, { left: x0 + "px", top: y0 + "px", width: size + "px", height: size + "px" });
    document.body.appendChild(clone);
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
  // fly a copy of the tile across.
  function flyWorkspace(name, after, done) {
    const from = tileFor(name);
    if (!from) { renderTiles(after, false, name); done(); return; }

    const groupsBefore = {};
    hud.querySelectorAll(".group").forEach(g => {
      groupsBefore[g.dataset.monitor] = { ...pagePos(g), width: g.offsetWidth, height: g.offsetHeight };
    });
    const tilesBefore = {};
    hud.querySelectorAll(".tile").forEach(t => { tilesBefore[t.dataset.name] = pagePos(t); });
    const start = from.getBoundingClientRect();
    const clone = from.cloneNode(true);

    const active = renderTiles(after, false);
    const to = tileFor(name);
    if (!to) { done(); return; }
    const end = pagePos(to);

    // Put each group back where it was, in the new HUD's coordinates, and note
    // how far every tile is from where it was drawn. Layout is linear in the
    // group's position and size, so animating both back together lines up.
    const groups = [];
    hud.querySelectorAll(".group").forEach(g => {
      const b = groupsBefore[g.dataset.monitor];
      if (!b) return;
      const now = { left: g.style.left, top: g.style.top, width: g.style.width, height: g.style.height };
      const was = {
        left: b.left - hud.offsetLeft + "px", top: b.top - hud.offsetTop + "px",
        width: b.width + "px", height: b.height + "px",
      };
      Object.assign(g.style, was);
      groups.push({ g, was, now });
    });
    const tiles = [];
    hud.querySelectorAll(".tile").forEach(t => {
      const b = tilesBefore[t.dataset.name];
      if (t === to || !b) return;
      const p = pagePos(t);
      if (b.left !== p.left || b.top !== p.top) tiles.push({ t, dx: b.left - p.left, dy: b.top - p.top });
    });
    groups.forEach(({ g, now }) => Object.assign(g.style, now));

    groups.forEach(({ g, was, now }) => animate(g, [was, now]));
    tiles.forEach(({ t, dx, dy }) => animate(t, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }]));

    clone.classList.remove("visible", "landed");
    clone.classList.add("flying-tile");
    Object.assign(clone.style, { left: start.left + "px", top: start.top + "px" });
    document.body.appendChild(clone);
    to.style.visibility = "hidden";
    const carriesHighlight = to.classList.contains("active");
    if (carriesHighlight) active.style.visibility = "hidden";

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
    moving = false;
    flights.forEach(anim => anim.cancel());
    flights = [];
    document.querySelectorAll(".flying, .flying-tile").forEach(el => el.remove());
    return ++generation;
  }

  // Start a move animation: draw the old layout, then run animation(done)
  // once the HUD is up. done(land) runs land, unless a newer show/move took
  // over, and fades out as usual.
  function startMove(data, before, animation) {
    const gen = interrupt();
    holding = !!data.hold;
    moving = true;
    const wasVisible = hud.classList.contains("in");
    renderTiles(before, false);
    popIn(data.theme);
    clearTimeout(outTimer);
    // Let the HUD finish springing in before anything takes off.
    flightTimer = setTimeout(() => {
      animation((land = () => {}) => {
        if (gen !== generation) return; // a newer show/move took over
        moving = false;
        land();
        scheduleOut(data.duration * 1000);
      });
    }, wasVisible ? 0 : 260);
  }

  window.hud = {
    show(data) {
      interrupt();
      holding = !!data.hold;
      renderTiles(data, !data.quick);
      popIn(data.theme, !!data.quick);
      scheduleOut(data.duration * 1000);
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
      if (moving) return;
      renderTiles(data, false);
    },

    // The peek key was released.
    release(linger = 0) {
      holding = false;
      if (!moving) scheduleOut(linger);
    },
  };
})();
