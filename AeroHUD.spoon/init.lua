--- === AeroHUD ===
---
--- An animated on-screen HUD for AeroSpace workspace switches.
---
--- Wire it to AeroSpace with `exec-on-workspace-change` (see examples/aerospace.toml).

local obj = {}
obj.__index = obj

obj.name = "AeroHUD"
obj.version = "0.2.3"
obj.author = "Maverick Chow"
obj.homepage = "https://github.com/Maverick-Chow/AeroHUD"
obj.license = "MIT - https://opensource.org/licenses/MIT"

obj.spoonPath = hs.spoons.scriptPath()

--- AeroHUD.aerospacePath
--- Variable
--- Path to the aerospace CLI. Defaults to the Homebrew location (Apple Silicon or Intel).
obj.aerospacePath = hs.fs.attributes("/opt/homebrew/bin/aerospace") and "/opt/homebrew/bin/aerospace"
  or "/usr/local/bin/aerospace"

local defaults = {
  position = "bottom",   -- "bottom" | "center" | "top"
  duration = 0.8,        -- seconds the HUD stays fully visible
  showAppIcons = true,
  theme = "auto",        -- "auto" | "dark" | "light"
  screens = "all",       -- "all" | "focused": every monitor, or only the focused workspace's
  width = 240,           -- minimum; grows to fit one tile per workspace
  height = 120,
  peekKey = nil,         -- hold this modifier to show the HUD: "alt" | "ctrl" | "cmd" | "shift" | "fn"
  peekDelay = 0.3,       -- seconds the key must be held alone before the HUD appears
}

-- Sizes in hud.css, used to lay out the monitor groups and size the window.
local TILE_WIDTH = 62    -- tile + gap
local TILE_GAP = 4
local GROUP_PAD = 9      -- group padding + border, each side
local GROUP_HEIGHT = 83  -- one row of tiles plus padding
local LABEL_HEIGHT = 14  -- monitor name above the tiles, shown with 2+ monitors
local LABEL_FONT = { font = ".AppleSystemUIFontDemi", size = 10 }
local LABEL_PAD = 4      -- each side
local LABEL_MAX = 160    -- longer monitor names are cut off with an ellipsis
local GROUP_GAP = 10     -- space between monitor groups
local MARGIN_W, MARGIN_H = 66, 37 -- room around the HUD for its animations

local SEP = "@@AEROSPACE_HUD@@"

local MOVE_TIME = 0.7    -- extra seconds the HUD stays up for a move animation

-- Quote a string for /bin/sh.
local function q(s)
  return "'" .. tostring(s):gsub("'", "'\\''") .. "'"
end

local function lines(s)
  local t = {}
  for line in s:gmatch("[^\n]+") do t[#t + 1] = line end
  return t
end

local function copy(t, changes)
  local c = {}
  for k, v in pairs(t) do c[k] = v end
  for k, v in pairs(changes or {}) do c[k] = v end
  return c
end

--- AeroHUD:configure(opts)
--- Method
--- Override any of the default options. Returns the Spoon for chaining.
function obj:configure(opts)
  self.opts = {}
  for k, v in pairs(defaults) do self.opts[k] = v end
  for k, v in pairs(opts or {}) do self.opts[k] = v end
  return self
end

-- The window for a HUD of w x h on a screen, with room for the animations.
function obj:_frame(screen, w, h)
  local f = screen:frame()
  w = math.max(self.opts.width, w + MARGIN_W)
  h = math.max(self.opts.height, h + MARGIN_H)
  local x = f.x + (f.w - w) / 2
  local y
  if self.opts.position == "top" then
    y = f.y + 60
  elseif self.opts.position == "bottom" then
    y = f.y + f.h - h - 20
  else
    y = f.y + (f.h - h) / 2
  end
  return { x = x, y = y, w = w, h = h }
end

--- AeroHUD:start()
--- Method
--- Create the (hidden) HUD webviews, one per screen. Returns the Spoon for chaining.
function obj:start()
  if not self.opts then self:configure() end
  if self.webviews then return self end
  self:_buildWebviews()

  -- Fill the layout and icon caches so the first switch is instant too.
  local function warm() self:_query("warm", function(state) self:_workspaceData(nil, state) end) end

  -- Rebuild the webviews when monitors are added, removed or rearranged, and
  -- refill the caches once AeroSpace has caught up with the change too.
  self.screenWatcher = hs.screen.watcher.new(function()
    if not self.webviews then return end
    self:_buildWebviews()
    self.layout = nil
    if self.screenTimer then self.screenTimer:stop() end
    self.screenTimer = hs.timer.doAfter(1, function()
      self.screenTimer = nil
      warm()
    end)
  end):start()

  self.hideTimer = nil
  if self.opts.peekKey then self:_startPeek() end
  warm()
  return self
end

-- One webview per screen, all showing the same HUD.
function obj:_buildWebviews()
  for _, v in ipairs(self.webviews or {}) do v.webview:delete() end
  self.webviews = {}
  for _, screen in ipairs(hs.screen.allScreens()) do
    local wv = hs.webview.new(self:_frame(screen, 0, 0))
    wv:windowStyle({ "borderless", "nonactivating" })
    wv:transparent(true)
    wv:level(hs.drawing.windowLevels.overlay)
    wv:behavior(hs.drawing.windowBehaviors.canJoinAllSpaces + hs.drawing.windowBehaviors.stationary)
    wv:allowTextEntry(false)
    wv:shadow(false)
    wv:url("file://" .. self.spoonPath .. "hud.html")
    self.webviews[#self.webviews + 1] = { screen = screen, screenId = screen:id(), webview = wv }
  end
end

--- AeroHUD:stop()
--- Method
--- Destroy the HUD.
function obj:stop()
  if self.hideTimer then self.hideTimer:stop() end
  if self.peekTimer then self.peekTimer:stop() end
  if self.peekTap then self.peekTap:stop() end
  if self.screenTimer then self.screenTimer:stop() end
  if self.screenWatcher then self.screenWatcher:stop() end
  self.peekTap, self.peeking, self.screenWatcher, self.screenTimer = nil, false, nil, nil
  for _, v in ipairs(self.webviews or {}) do v.webview:delete() end
  self.webviews = nil
  return self
end

-- Run all aerospace queries in one background process. This must not block
-- Hammerspoon's main thread: the aerospace server queries every app over
-- Accessibility (Hammerspoon included), so a synchronous hs.execute deadlocks
-- until the AX timeout fires.
local WINDOW_FORMAT = "'%{window-id}|%{workspace}|%{app-bundle-id}|%{app-name}'"
local QUERIES = {
  "list-monitors --format '%{monitor-id}|%{monitor-name}|%{monitor-appkit-nsscreen-screens-id}'",
  "list-workspaces --all --format '%{workspace}|%{monitor-id}|%{workspace-is-visible}'",
  "list-windows --all --format " .. WINDOW_FORMAT,
  "list-windows --focused --format " .. WINDOW_FORMAT .. " 2>/dev/null",
  "list-workspaces --focused",
}

-- slot names the caller: a new query cancels a still-running one in the same
-- slot (only the latest switch matters), but never one in another slot.
-- command is an optional list of aerospace arguments to run first; the
-- queries then see its result, and callback isn't called if it fails.
function obj:_query(slot, callback, command)
  local a = q(self.aerospacePath)
  local script = {}
  if command then
    local args = {}
    for i, arg in ipairs(command) do args[i] = q(arg) end
    script[1] = a .. " " .. table.concat(args, " ") .. " || exit 1"
  end
  for i, query in ipairs(QUERIES) do
    if i > 1 then script[#script + 1] = "echo " .. SEP end
    script[#script + 1] = a .. " " .. query
  end
  self.tasks = self.tasks or {}
  local old = self.tasks[slot]
  if old and old:isRunning() then old:terminate() end
  self.tasks[slot] = hs.task.new("/bin/sh", function(_, stdout)
    self.tasks[slot] = nil
    local state = self:_parseState(stdout or "")
    if not state then return end
    self:_remember(state)
    callback(state)
  end, { "-c", table.concat(script, "; ") })
  self.tasks[slot]:start()
end

-- The query output as { monitors, names, wsMonitor, visible, windows,
-- focusedWindow, focusedWs }, or nil if it was cut short.
function obj:_parseState(stdout)
  local parts = {}
  for part in (stdout .. SEP):gmatch("(.-)" .. SEP) do parts[#parts + 1] = part end
  if #parts < #QUERIES then return nil end
  local state = { monitors = {}, names = {}, wsMonitor = {}, visible = {} }
  for _, line in ipairs(lines(parts[1])) do
    local id, name, index = line:match("^(.-)|(.*)|(.-)$")
    if id then state.monitors[#state.monitors + 1] = { id = id, name = name, screenIndex = tonumber(index) } end
  end
  for _, line in ipairs(lines(parts[2])) do
    local name, monitor, visible = line:match("^(.-)|(.-)|(.-)$")
    if name then
      state.names[#state.names + 1] = name
      state.wsMonitor[name] = monitor
      state.visible[name] = visible == "true" or nil
    end
  end
  state.windows = self:_parseWindows(parts[3])
  state.focusedWindow = self:_parseWindows(parts[4])[1]
  state.focusedWs = lines(parts[5])[1]
  return state
end

-- A string that changes whenever anything the HUD draws does.
local function layoutKey(state)
  local t = {}
  for _, m in ipairs(state.monitors) do t[#t + 1] = "m|" .. m.id .. "|" .. m.name .. "|" .. tostring(m.screenIndex) end
  for _, name in ipairs(state.names) do
    t[#t + 1] = "s|" .. name .. "|" .. tostring(state.wsMonitor[name]) .. "|" .. tostring(state.visible[name])
  end
  for _, w in ipairs(state.windows) do t[#t + 1] = "w|" .. w.id .. "|" .. w.workspace .. "|" .. w.bundle end
  return table.concat(t, "\n")
end

-- The last known layout, drawn instantly on the next switch.
function obj:_remember(state)
  state.key = layoutKey(state)
  self.layout = state
end

-- The layout after switching to ws: it becomes the visible workspace on its monitor.
local function switchedTo(state, ws)
  local monitor = state.wsMonitor[ws]
  if not monitor then return state end
  local visible = copy(state.visible)
  for _, name in ipairs(state.names) do
    if state.wsMonitor[name] == monitor then visible[name] = name == ws or nil end
  end
  return copy(state, { visible = visible })
end

-- Every show/move gets a sequence number when it is called, so results that
-- come back out of order can't put the highlight on a stale workspace.
function obj:_nextSeq()
  self.seq = (self.seq or 0) + 1
  return self.seq
end

function obj:_setFocus(ws, seq)
  if not self.focus or self.focus.seq < seq then self.focus = { ws = ws, seq = seq } end
  return self.focus.ws
end

function obj:_parseWindows(out)
  local windows = {}
  for _, line in ipairs(lines(out)) do
    local id, ws, bundle, name = line:match("^(.-)|(.-)|(.-)|(.*)$")
    if id then windows[#windows + 1] = { id = id, workspace = ws, bundle = bundle, name = name } end
  end
  return windows
end

-- Encoding an icon as a PNG data URL is the slow part, so do it once per app.
function obj:_icon(bundle)
  self.iconCache = self.iconCache or {}
  if self.iconCache[bundle] == nil then
    local img = hs.image.imageFromAppBundle(bundle)
    self.iconCache[bundle] = img and img:setSize({ w = 64, h = 64 }):encodeAsURLString(false, "PNG") or false
  end
  return self.iconCache[bundle] or nil
end

local labelWidths = {}
local function labelWidth(name)
  if not labelWidths[name] then
    local size = hs.drawing.getTextDrawingSize(name, LABEL_FONT)
    labelWidths[name] = math.min(math.ceil(size and size.w or 0), LABEL_MAX)
  end
  return labelWidths[name]
end

-- AeroSpace numbers monitors by their position in NSScreen.screens, which is
-- the order of hs.screen.allScreens(). Fall back to the name if they disagree.
local function screenFor(group, screens)
  local screen = group.screenIndex and screens[group.screenIndex]
  if screen and screen:name() == group.name then return screen end
  for _, s in ipairs(screens) do
    if s:name() == group.name then return s end
  end
  return screen
end

-- Lay the groups out along one axis ("x"/"w" or "y"/"h") like their monitors,
-- but not to scale. A group whose monitor comes after others on this axis sits
-- right after their groups. Otherwise it lines up with the group of the
-- overlapping monitor it shares the most with: same start, same end, or the
-- same relative centre. Returns the extent.
local function arrangeAxis(groups, pos, size)
  local order = {}
  for i in ipairs(groups) do order[i] = i end
  table.sort(order, function(a, b)
    local fa, fb = groups[a].frame, groups[b].frame
    if fa[pos] ~= fb[pos] then return fa[pos] < fb[pos] end
    return a < b
  end)
  for k, i in ipairs(order) do
    local g = groups[i]
    local lo, hi = g.frame[pos], g.frame[pos] + g.frame[size]
    local after, ref, best
    for n = 1, k - 1 do
      local other = groups[order[n]]
      local ohi = other.frame[pos] + other.frame[size]
      if ohi <= lo then
        after = math.max(after or -math.huge, other[pos] + other[size] + GROUP_GAP)
      elseif math.min(hi, ohi) - lo > (best or 0) then
        ref, best = other, math.min(hi, ohi) - lo
      end
    end
    if after or not ref then
      g[pos] = after or 0
    else
      local olo, ohi = ref.frame[pos], ref.frame[pos] + ref.frame[size]
      local start, finish = ref[pos], ref[pos] + ref[size] - g[size]
      if lo == olo then
        g[pos] = start
      elseif hi == ohi then
        g[pos] = finish
      else
        g[pos] = ref[pos] + ((lo + hi) / 2 - olo) / (ohi - olo) * ref[size] - g[size] / 2
        -- A nearly aligned edge or centre would look like a mistake: snap it.
        for _, snap in ipairs({ start, finish, (start + finish) / 2 }) do
          if math.abs(g[pos] - snap) <= 6 then g[pos] = snap end
        end
        g[pos] = math.floor(g[pos] + 0.5)
      end
    end
  end
  local lowest, extent = math.huge, 0
  for _, g in ipairs(groups) do lowest = math.min(lowest, g[pos]) end
  for _, g in ipairs(groups) do
    g[pos] = g[pos] - lowest
    extent = math.max(extent, g[pos] + g[size])
  end
  return extent
end

-- Size and place each monitor's group. Returns the size of the whole HUD.
local function arrange(groups)
  local screens = hs.screen.allScreens()
  local labels = #groups > 1
  for i, g in ipairs(groups) do
    local screen = screenFor(g, screens)
    local f = screen and screen:fullFrame()
    g.frame = f and { x = f.x, y = f.y, w = f.w, h = f.h } or { x = i, y = 0, w = 1, h = 1 }
    g.screen = screen and screen:id()
    g.w = math.max(g.count, 1) * TILE_WIDTH - TILE_GAP + 2 * GROUP_PAD
    if labels then g.w = math.max(g.w, labelWidth(g.name) + 2 * (LABEL_PAD + GROUP_PAD)) end
    g.h = GROUP_HEIGHT + (labels and LABEL_HEIGHT or 0)
  end
  return arrangeAxis(groups, "x", "w"), arrangeAxis(groups, "y", "h")
end

-- The data for the page, with ws highlighted (and so visible on its monitor).
function obj:_workspaceData(ws, state)
  if ws then state = switchedTo(state, ws) end

  -- Unique apps per workspace, in window order.
  local appsByWs, seen, icons = {}, {}, {}
  for _, w in ipairs(state.windows) do
    appsByWs[w.workspace] = appsByWs[w.workspace] or {}
    seen[w.workspace] = seen[w.workspace] or {}
    if w.bundle ~= "" and not seen[w.workspace][w.bundle] then
      seen[w.workspace][w.bundle] = true
      table.insert(appsByWs[w.workspace], { bundle = w.bundle, name = w.name })
      if self.opts.showAppIcons and icons[w.bundle] == nil then
        icons[w.bundle] = self:_icon(w.bundle) or false
      end
    end
  end

  -- One group per monitor. A workspace on a monitor we don't know joins the first.
  local groups, byId = {}, {}
  for _, m in ipairs(state.monitors) do
    groups[#groups + 1] = { id = m.id, name = m.name, screenIndex = m.screenIndex, count = 0 }
    byId[m.id] = groups[#groups]
  end
  if #groups == 0 then groups[1] = { id = "", name = "", count = 0 } end

  local workspaces = {}
  for _, name in ipairs(state.names) do
    local apps = appsByWs[name] or {}
    local group = byId[state.wsMonitor[name]] or groups[1]
    group.count = group.count + 1
    workspaces[#workspaces + 1] = {
      name = name, occupied = #apps > 0, apps = apps, monitor = group.id, visible = state.visible[name] or false,
    }
  end

  local width, height = arrange(groups)
  return { workspace = ws, workspaces = workspaces, monitors = groups, width = width, height = height, icons = icons }
end

-- The hs.screen id of the monitor showing data's highlighted workspace.
local function focusedScreen(data)
  for _, ws in ipairs(data.workspaces) do
    if ws.name == data.workspace then
      for _, g in ipairs(data.monitors) do
        if g.id == ws.monitor then return g.screen end
      end
    end
  end
end

-- Show the webviews and hand the data to window.hud[method] in the page.
function obj:_present(method, data, extraTime)
  data.theme = self.opts.theme
  data.duration = self.opts.duration
  data.hold = self.peeking or false
  self:_render(method, data, true)

  if method ~= "show" then self.lastMove = hs.timer.secondsSinceEpoch() end

  -- Hide the window after the exit animation so it never blocks clicks. While
  -- the peek key is held it stays up until the key is released.
  if self.hideTimer then self.hideTimer:stop() end
  self.hideTimer = nil
  if not self.peeking then self:_hideAfter(self.opts.duration + 0.6 + (extraTime or 0)) end
end

-- Size every webview for data and call window.hud[method](data) in it. With
-- show set, also bring the HUD on screen: on every monitor, or with
-- screens = "focused" only on the one showing the highlighted workspace.
function obj:_render(method, data, show)
  data.showAppIcons = self.opts.showAppIcons
  local w, h = 0, 0
  for _, d in ipairs(data.after and { data.before, data.after } or { data }) do
    w, h = math.max(w, d.width), math.max(h, d.height)
  end
  local only = show and self.opts.screens == "focused"
    and (focusedScreen(data.after or data) or hs.screen.mainScreen():id())
  local js = "window.hud && window.hud." .. method .. "(" .. hs.json.encode(data) .. ")"
  for _, v in ipairs(self.webviews) do
    v.webview:frame(self:_frame(v.screen, w, h))
    if only and v.screenId ~= only then
      v.webview:hide()
    elseif show then
      v.webview:show()
    end
    v.webview:evaluateJavaScript(js)
  end
end

function obj:_hideAfter(seconds)
  if self.hideTimer then self.hideTimer:stop() end
  self.hideTimer = hs.timer.doAfter(seconds, function()
    for _, v in ipairs(self.webviews or {}) do v.webview:hide() end
  end)
end

-- Holding the peek key on its own shows the HUD until it is released. Any
-- other key or click while it is held cancels the peek, so shortcuts that use
-- the same modifier (alt-1, option-e, ...) don't flash the HUD.
local function onlyFlag(flags, key)
  if not flags[key] then return false end
  for k, v in pairs(flags) do
    if v and k ~= key and k ~= "capslock" then return false end
  end
  return true
end

function obj:_startPeek()
  local types = hs.eventtap.event.types
  local key = self.opts.peekKey
  self.peekTap = hs.eventtap.new({
    types.flagsChanged, types.keyDown, types.leftMouseDown, types.rightMouseDown, types.otherMouseDown,
  }, function(e)
    if e:getType() == types.flagsChanged then
      local flags = e:getFlags()
      if onlyFlag(flags, key) then
        if not self.peeking and not self.peekArm then self:_armPeek(self.opts.peekDelay) end
      else
        self:_cancelPeekTimer()
        if self.peeking and not flags[key] then self:unpeek() end
      end
    else
      self:_cancelPeekTimer()
    end
    return false
  end)
  self.peekTap:start()
end

function obj:_cancelPeekTimer()
  if self.peekTimer then self.peekTimer:stop() end
  self.peekTimer, self.peekArm = nil, nil
end

-- Query aerospace as soon as the key goes down, in parallel with the delay,
-- and show the HUD once both are done.
function obj:_armPeek(delay)
  if not self.webviews then self:start() end
  local arm = { seq = self:_nextSeq() }
  self.peekArm = arm
  self:_query("peek", function(state)
    if self.peekArm ~= arm or not state.focusedWs then return end
    arm.result = state
    self:_firePeek(arm)
  end)
  self.peekTimer = hs.timer.doAfter(delay, function()
    self.peekTimer = nil
    if self.peekArm ~= arm then return end
    arm.due = true
    self:_firePeek(arm)
  end)
end

function obj:_firePeek(arm)
  if not (arm.due and arm.result) then return end
  self.peekArm = nil
  self.peeking, self.peekSwitched = true, false
  local state = arm.result
  local data = self:_workspaceData(self:_setFocus(state.focusedWs, arm.seq), state)
  data.quick = true
  self:_present("show", data)
end

--- AeroHUD:peek()
--- Method
--- Show the HUD for the focused workspace and keep it up until `unpeek()`.
function obj:peek()
  self:_cancelPeekTimer()
  self:_armPeek(0)
end

--- AeroHUD:unpeek()
--- Method
--- Hide the HUD shown by `peek()`.
function obj:unpeek()
  self:_cancelPeekTimer()
  if not self.peeking then return end
  -- After a switch the HUD lingers as usual; a plain peek goes away at once.
  local linger = self.peekSwitched and self.opts.duration or 0
  self.peeking, self.peekSwitched = false, false
  if not self.webviews then return end
  for _, v in ipairs(self.webviews) do
    v.webview:evaluateJavaScript("window.hud && window.hud.release(" .. linger * 1000 .. ")")
  end
  -- A move animation still in flight finishes and fades out on its own.
  local moving = self.lastMove and hs.timer.secondsSinceEpoch() - self.lastMove < MOVE_TIME
  self:_hideAfter((moving and self.opts.duration + MOVE_TIME or linger) + 0.6)
end

-- A switch or move made while the peek key is still down (alt-1 with Option
-- held) keeps the HUD up until the key is released.
function obj:_holdIfKeyDown()
  local key = self.opts.peekKey
  if key and self.peekTap and hs.eventtap.checkKeyboardModifiers()[key] then
    self:_cancelPeekTimer()
    self.peeking, self.peekSwitched = true, true
  end
end

--- AeroHUD:show(workspace, previous)
--- Method
--- Show the HUD for a workspace switch. Called from AeroSpace's callback.
function obj:show(ws, prev)
  if not self.webviews then self:start() end
  self:_holdIfKeyDown()
  local seq = self:_nextSeq()
  self:_setFocus(ws, seq)
  -- Switching workspaces doesn't move windows, so draw the last known layout
  -- right away, with ws now the visible workspace on its monitor, and correct
  -- it in place if the fresh query differs.
  local cached = self.layout and self.layout.wsMonitor[ws] and switchedTo(self.layout, ws)
  if cached then
    self:_remember(cached)
    self:_present("show", self:_workspaceData(ws, cached))
  end
  self:_query("show", function(state)
    if cached and state.key == cached.key then return end
    if self.seq ~= seq then return end -- a newer show/move/peek owns the HUD
    local data = self:_workspaceData(ws, state)
    if cached then
      self:_render("refresh", data)
    else
      self:_present("show", data)
    end
  end)
end

--- AeroHUD:moveWindow(workspace)
--- Method
--- Move the focused window to a workspace and animate it on the HUD. Bind it in
--- place of AeroSpace's `move-node-to-workspace` (see docs/CONFIGURATION.md),
--- since AeroSpace has no callback for window moves.
function obj:moveWindow(target)
  if not self.webviews then self:start() end
  self:_holdIfKeyDown()
  target = tostring(target)
  local seq = self:_nextSeq()
  -- Each move gets its own slot so a quick workspace switch can't cancel it.
  self:_query("move" .. seq, function(state)
    local focused = state.focusedWindow
    if not focused or focused.workspace == target then return end
    self:_setFocus(focused.workspace, seq)

    self.moveTasks = self.moveTasks or {}
    self.moveTasks[seq] = hs.task.new(self.aerospacePath, function(code)
      self.moveTasks[seq] = nil
      if code ~= 0 then return end

      local after = {}
      for _, w in ipairs(state.windows) do
        after[#after + 1] = w.id == focused.id and copy(w, { workspace = target }) or w
      end
      -- A workspace that doesn't exist yet is created on the focused monitor.
      local before = state
      if not state.wsMonitor[target] then
        local names = { table.unpack(state.names) }
        names[#names + 1] = target
        before = copy(state, {
          names = names, wsMonitor = copy(state.wsMonitor, { [target] = state.wsMonitor[focused.workspace] }),
        })
      end
      local afterState = copy(before, { windows = after })
      self:_remember(afterState)

      -- If you switched workspaces since pressing the key, keep the highlight
      -- on the workspace you are on now.
      local current = self.focus.ws
      local data = {
        before = self:_workspaceData(current, before),
        after = self:_workspaceData(current, afterState),
        moved = { bundle = focused.bundle, from = focused.workspace, to = target },
      }
      self:_present("move", data, MOVE_TIME)
    end, { "move-node-to-workspace", "--window-id", focused.id, target })
    self.moveTasks[seq]:start()
  end)
end

--- AeroHUD:moveWorkspace(args)
--- Method
--- Move a workspace to another monitor and animate it on the HUD. `args` are
--- the arguments of `aerospace move-workspace-to-monitor` as one string, e.g.
--- "next" or "--wrap-around next". The focused workspace moves unless they
--- include `--workspace <name>`. Bind it in place of `move-workspace-to-monitor`
--- (see docs/CONFIGURATION.md), since AeroSpace has no callback for it.
function obj:moveWorkspace(args)
  if not self.webviews then self:start() end
  self:_holdIfKeyDown()
  local argv, named = {}, nil
  for arg in tostring(args or "next"):gmatch("%S+") do argv[#argv + 1] = arg end
  for i, arg in ipairs(argv) do
    if arg == "--workspace" then named = argv[i + 1] end
  end
  local seq = self:_nextSeq()
  -- Each move gets its own slot so a quick workspace switch can't cancel it.
  self:_query("move" .. seq, function(before)
    local ws = named or before.focusedWs
    if not ws or not before.wsMonitor[ws] then return end
    -- Name the workspace explicitly so the one we drew is the one that moves.
    local command = { "move-workspace-to-monitor" }
    if not named then command[2], command[3] = "--workspace", ws end
    for _, arg in ipairs(argv) do command[#command + 1] = arg end

    -- Move it and query the result in one go: which workspace AeroSpace puts
    -- on the monitor it leaves is up to AeroSpace.
    self:_query("move" .. seq, function(after)
      local from, to = before.wsMonitor[ws], after.wsMonitor[ws]
      if from == to then return end
      local current = self:_setFocus(after.focusedWs, seq)
      local data = {
        before = self:_workspaceData(before.focusedWs, before),
        after = self:_workspaceData(current, after),
        moved = { workspace = ws, from = from, to = to },
      }
      self:_present("moveWorkspace", data, MOVE_TIME)
    end, command)
  end)
end

return obj
