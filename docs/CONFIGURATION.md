# Configuring AeroHUD

## HUD options

Pass options to `configure` in `~/.hammerspoon/init.lua`, then reload Hammerspoon:

```lua
spoon.AeroHUD:configure({
  position = "bottom",
  showAppIcons = true,
  theme = "auto",
  screens = "all",
  peekKey = "alt",
}):start()
```

| Option | Default | Values |
|---|---|---|
| `position` | `"bottom"` | `"bottom"`, `"center"`, `"top"` |
| `duration` | `0` | extra seconds the HUD stays up once its animations have finished and the peek key is up |
| `showAppIcons` | `true` | |
| `theme` | `"auto"` | `"auto"`, `"dark"`, `"light"` |
| `screens` | `"all"` | `"all"` (every monitor), `"focused"` (only the focused workspace's monitor) |
| `peekKey` | `nil` (off) | `"alt"`, `"ctrl"`, `"cmd"`, `"shift"`, `"fn"` |
| `peekDelay` | `0.3` | seconds the key is held before the HUD appears |

## Multiple monitors

With more than one monitor, the HUD appears on every monitor (or only the focused one with `screens = "focused"`). Each monitor's workspaces sit in their own group, labelled with the monitor's name, and the groups are arranged like your monitors in System Settings > Displays: side by side, stacked, and lined up at the top, bottom or centre. The arrangement follows the monitors' positions, not their sizes. The focused workspace is highlighted, and the workspace on screen on each other monitor gets a fainter outline.

With a single monitor, the HUD is one bar with no label.

## When the HUD shows and hides

The HUD comes up on every workspace switch, however quick. It plays its animations (popping in, the highlight gliding to the new workspace, a window or workspace flying across) only once it is on screen, so you never miss them. It fades out as soon as they have finished and the peek key (see below) is up, whichever comes last. Set `duration` to keep it up a little longer after that.

AeroHUD hears of workspace switches from `aerospace subscribe`, which needs AeroSpace 0.21 or later. With an older AeroSpace, call `spoon.AeroHUD:show()` from `exec-on-workspace-change` instead (see [`examples/aerospace.toml`](../examples/aerospace.toml)); the installer does this for you. If both are set up, each switch is still shown once.

## Peeking

Set `peekKey` to show the HUD while you hold that modifier key on its own. It stays up while the key is down, updates as you switch workspaces, and fades out when you let go. A switch or move made while the key is held, such as alt-1, also keeps it up until you let go; it then fades as soon as any animation still playing has finished. Pressing any other key or clicking while holding it cancels the peek, so shortcuts that use the same modifier don't flash the HUD.

## Animating window moves

AeroSpace tells AeroHUD when you switch workspaces, but not when you move a window. To animate moves, AeroHUD does the move itself: the installer changes simple bindings like

```toml
alt-shift-1 = 'move-node-to-workspace 1'
```

to

```toml
alt-shift-1 = "exec-and-forget /opt/homebrew/bin/hs -a -c 'spoon.AeroHUD:moveWindow(\"1\")' || /opt/homebrew/bin/aerospace move-node-to-workspace 1"
```

AeroHUD moves the focused window and flies its icon to the new workspace on the HUD. If Hammerspoon isn't running, `hs -a` fails quietly and the `||` falls back to a plain move, so the binding always works. Bindings with extra flags, or `next`/`prev`, are left as they are.

## Animating workspace moves

AeroSpace doesn't report moving a workspace to another monitor either, so AeroHUD does that move too. The installer changes simple bindings like

```toml
alt-shift-tab = 'move-workspace-to-monitor --wrap-around next'
```

to

```toml
alt-shift-tab = "exec-and-forget /opt/homebrew/bin/hs -a -c 'spoon.AeroHUD:moveWorkspace(\"--wrap-around next\")' || /opt/homebrew/bin/aerospace move-workspace-to-monitor --wrap-around next"
```

`spoon.AeroHUD:moveWorkspace(args)` takes the same arguments as `aerospace move-workspace-to-monitor`, as one string: `"next"`, `"--wrap-around prev"`, `"left"`, `"--workspace 3 right"`, a monitor pattern, and so on. It moves the workspace and flies its tile, icons and all, from its old monitor's group to the new one. Without `--workspace`, the focused workspace moves, as in AeroSpace. Bindings whose arguments contain anything other than letters, digits, `-`, `_` and `.` (such as a regex monitor pattern) are left as they are.

Moving a window to a workspace on another monitor with `moveWindow` animates the same way as any other window move: its icon flies across to the other group.
