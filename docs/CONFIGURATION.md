# Configuring AeroHUD

## HUD options

Pass options to `configure` in `~/.hammerspoon/init.lua`, then reload Hammerspoon:

```lua
spoon.AeroHUD:configure({
  position = "bottom",
  duration = 0.8,
  showAppIcons = true,
  theme = "auto",
  screens = "all",
  peekKey = "alt",
}):start()
```

| Option | Default | Values |
|---|---|---|
| `position` | `"bottom"` | `"bottom"`, `"center"`, `"top"` |
| `duration` | `0.8` | seconds fully visible |
| `showAppIcons` | `true` | |
| `theme` | `"auto"` | `"auto"`, `"dark"`, `"light"` |
| `screens` | `"all"` | `"all"` (every monitor), `"focused"` (only the focused workspace's monitor) |
| `peekKey` | `nil` (off) | `"alt"`, `"ctrl"`, `"cmd"`, `"shift"`, `"fn"` |
| `peekDelay` | `0.3` | seconds the key is held before the HUD appears |

## Multiple monitors

With more than one monitor, the HUD appears on every monitor (or only the focused one with `screens = "focused"`). Each monitor's workspaces sit in their own group, labelled with the monitor's name, and the groups are arranged like your monitors in System Settings > Displays: side by side, stacked, and lined up at the top, bottom or centre. The arrangement follows the monitors' positions, not their sizes. The focused workspace is highlighted, and the workspace on screen on each other monitor gets a fainter outline.

With a single monitor, the HUD is one bar with no label.

## Peeking

Set `peekKey` to show the HUD while you hold that modifier key on its own. It stays up while the key is down, updates as you switch workspaces, and fades out when you let go. A switch made while the key is held, even a quick alt-1 before the HUD has appeared, also keeps it up until you let go. Pressing any other key or clicking while holding it cancels the peek, so shortcuts that use the same modifier don't flash the HUD.

## Animating window moves

AeroSpace runs a callback when you switch workspaces, but not when you move a window. To animate moves, AeroHUD does the move itself: the installer changes simple bindings like

```toml
alt-shift-1 = 'move-node-to-workspace 1'
```

to

```toml
alt-shift-1 = "exec-and-forget /opt/homebrew/bin/hs -c 'spoon.AeroHUD:moveWindow(\"1\")' || /opt/homebrew/bin/aerospace move-node-to-workspace 1"
```

AeroHUD moves the focused window and flies its icon to the new workspace on the HUD. If Hammerspoon isn't running, the `||` falls back to a plain move, so the binding always works. Bindings with extra flags, or `next`/`prev`, are left as they are.

## Animating workspace moves

AeroSpace doesn't run a callback when you move a workspace to another monitor either, so AeroHUD does that move too. The installer changes simple bindings like

```toml
alt-shift-tab = 'move-workspace-to-monitor --wrap-around next'
```

to

```toml
alt-shift-tab = "exec-and-forget /opt/homebrew/bin/hs -c 'spoon.AeroHUD:moveWorkspace(\"--wrap-around next\")' || /opt/homebrew/bin/aerospace move-workspace-to-monitor --wrap-around next"
```

`spoon.AeroHUD:moveWorkspace(args)` takes the same arguments as `aerospace move-workspace-to-monitor`, as one string: `"next"`, `"--wrap-around prev"`, `"left"`, `"--workspace 3 right"`, a monitor pattern, and so on. It moves the workspace and flies its tile, icons and all, from its old monitor's group to the new one. Without `--workspace`, the focused workspace moves, as in AeroSpace. Bindings whose arguments contain anything other than letters, digits, `-`, `_` and `.` (such as a regex monitor pattern) are left as they are.

Moving a window to a workspace on another monitor with `moveWindow` animates the same way as any other window move: its icon flies across to the other group.
