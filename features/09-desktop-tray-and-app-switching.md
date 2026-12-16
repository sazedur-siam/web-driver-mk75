# 09: Desktop tray app: per-app switching, tray controls & live auto-resume

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Desktop app | P2 | M | Verify only |

Branch: `feat/desktop-tray-upgrades`

## Goal

Upgrade the Electron tray wrapper (`desktop/`) with the capabilities a browser tab cannot provide:
1. **Per-app automatic Profile & Game mode switching** based on the currently focused desktop window.
2. **Rich tray menu & live battery tooltip** (quick Game mode toggle, profile switcher, live effect stop/start, battery % on hover).
3. **Auto-resume the last live effect** after login or keyboard reconnect (depends on feature `02`).
4. **Smarter HID device selection** when both the USB cable and 2.4 GHz receiver are connected.

## Why

`desktop/main.cjs` currently wraps `../dist` in a minimal tray window with auto-HID permission and Windows loopback audio. Adding lightweight IPC between Electron's main process and the web app unlocks the two most requested driver features that are impossible in a standalone browser:
- Automatic Game mode / per-app profiles (e.g. switch to "Shooter" Game mode when Valorant launches, "Coding" profile in VS Code, and restore when switching back).
- Controlling the keyboard from the system tray without opening the full window, and keeping a live effect alive across reboots/replugs.

## What exists today

| Where | What |
|---|---|
| [desktop/main.cjs](../desktop/main.cjs) | Serves `../dist` on `app://mk75`, grants HID/capture permissions, `select-hid-device` picks `details.deviceList[0]`, minimal tray menu (Open, Start at login, Quit). |
| [desktop/README.md](../desktop/README.md#L22-L27) | Explicitly notes auto-resume after login/unplug and cable-vs-receiver selection as current limits. |
| [src/ui/gameModeStore.ts](../src/ui/gameModeStore.ts) | Already has exact-undo `turnGameModeOn` / `turnGameModeOff` for named setups. |
| [src/ui/applyProfile.ts](../src/ui/applyProfile.ts) | Already skips unchanged flash blocks on profile apply. |

## Design

### 1. Narrow, opt-in preload bridge (`desktop/preload.cjs`)
Expose a small `window.mk75Desktop` API via `contextBridge` (keeping `contextIsolation: true`, `nodeIntegration: false`; the web app continues to work identically when `window.mk75Desktop` is undefined):
- `onActiveApp(cb: (app: { process: string; title: string }) => void)` — polled in main process (e.g. every 1.5 s when rules are configured; Windows PowerShell/Win32 `GetForegroundWindow` or lightweight native helper, macOS `osascript`/NSWorkspace, Linux `xdotool`/`wmctrl`).
- `updateTray(state: { battery?: string; connected: boolean; gameMode?: { active: boolean; name: string }; profiles: { id: string; name: string; active: boolean }[]; live?: { running: boolean; label: string } })` — updates tray tooltip and rebuilds the tray context menu dynamically.
- `onTrayAction(cb: (action) => void)` — forwards clicks from tray menu items (**Toggle Game mode**, **Apply profile**, **Stop/Resume live effect**) to the renderer.

### 2. Per-app rules (Desktop-only UI card in `ProfilesTab` / `GameModeTab`)
- Rendered **only** when `window.mk75Desktop` is present (so browser users never see unusable controls).
- Users map a process name (e.g. `valorant-win64-shipping.exe`, `code.exe`) to either a **Game mode setup** or a **Profile**, plus a "Restore previous state when unfocused" toggle.
- Debounce focus switches (~2 s) and skip rapid alt-tab flicker so the keyboard's flash isn't written unnecessarily; remember that every LED write blinks the lighting on Layout B boards, so avoid writing unchanged blocks (already handled by `applyProfile` / `gameModeStore`).

### 3. Auto-resume live effect (builds on `02-persistent-live-effects`)
- Persist the last running live effect config + an opt-in **"Resume live effect on startup / reconnect"** toggle in `liveStore` (shown only in Desktop mode, since browsers require a user gesture for audio/screen streams anyway; restrict auto-resume to modes that need no browser prompt: Real-time effects, Signals, Custom, and Windows loopback Music).
- When the keyboard connects/reconnects in Desktop mode, wait briefly for initial reads to finish, then restart the saved live effect automatically.

### 4. Smarter `select-hid-device` (`desktop/main.cjs`)
- Instead of `details.deviceList[0]`, score candidates:
  1. Wired vendor interface (`vendorId === 0x258a && productId === 0x010c`) first (preferring usagePage `0xFF00`).
  2. 2.4 GHz receiver (`0x3554:0xFA09`) second.
  3. Bluetooth (`0x3554:0xFA07`) third.
- Allow overriding preferred connection mode from the tray menu if both cable and dongle are plugged in.

## Steps

1. Add `desktop/preload.cjs` (`contextIsolation: true`) and wire `window.mk75Desktop` types in `src/env.d.ts`.
2. Improve `select-hid-device` prioritization in `desktop/main.cjs`.
3. Implement dynamic tray menu & battery tooltip (`updateTray` / `onTrayAction`) and connect it in `App.tsx`.
4. Implement opt-in live-effect auto-resume on connect/startup (using `liveStore` from feature `02`).
5. Implement active-window watcher + debounced per-app rules store (`mk75.apprules`, included in backups) + desktop-only UI section.
6. Update `desktop/README.md` and verify `cd desktop && npm run smoke` passes.

## Tests

**Unit (vitest):**
- Pure rule-matching and debounce/restore state machine (`src/protocol/appRules.ts` + `appRules.test.ts`): matches process name case-insensitively, ignores brief alt-tab (< 2 s), restores previous state on exit, respects manual override.
- HID device scoring helper prefers wired `258A:010C` > `3554:FA09` > `3554:FA07`.

**Desktop smoke & manual (`desktop/`):**
- `cd desktop && npm run smoke` exits 0 with `window.mk75Desktop` present and `contextIsolation` enabled.
- Tray tooltip updates with battery %, tray menu toggles Game mode and switches profiles while window is hidden.
- Launching a mapped app triggers Game mode; closing it restores the previous keymap/lighting.

## Risks

| Risk | Mitigation |
|---|---|
| Flash wear from frequent alt-tabbing between mapped apps | Require a 2-second dwell before switching, skip no-op writes (`applyProfile` already diffs blocks), and offer a "Switch on launch, restore only when app exits" option. |
| Active-window detection adds heavy native build dependencies to `desktop/` | Keep zero native C++ addons on Windows/macOS/Linux (or use a pure optional OS query with graceful fallback if unavailable). |

## Done when

- Desktop tray shows battery % and quick controls, HID selection prefers cable cleanly, live effects auto-resume on opt-in, and per-app rules switch profiles/Game mode safely.
- `npm test`, `npm run build`, and `cd desktop && npm run smoke` all pass.
- This file and its row in `features/README.md` are deleted when shipped.
