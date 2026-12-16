# 02: Keep live effects running across tabs

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Live effects | P0 | M | Verify only |

Branch: `feat/persistent-live-effects`

## Goal

Keep live lighting (real-time effects, music visualizer, screen sync, signals/timer, custom effects, and GIF playback) streaming while the user switches to any other tab, with a global **Live** status pill and quick **Stop** button in the top header.

## Why

Today `<LiveTab>` is conditionally mounted inside `App.tsx` (`{tab === 'Live effects' && <LiveTab api={api} />}`). Leaving the tab unmounts the component, stops the Web Worker ticker, closes the audio/screen `MediaStream`, and rewrites the saved profile. That makes it impossible to:
- Run a Pomodoro timer, clock, music visualizer, or screen sync while checking **Battery**, **Device**, **Key tester**, or **Backup & log**.
- Keep a live effect running while viewing the **Guide**.
- Seamlessly hand off live streaming state to the Electron desktop tray app (needed by feature `09`).

## What exists today

| Where | What |
|---|---|
| [src/App.tsx](../src/App.tsx#L406-L421) | Mounts only the active tab; switching tabs unmounts `LiveTab` and `PerKeyTab` (`ImageToKeys`). |
| [src/ui/LiveTab.tsx](../src/ui/LiveTab.tsx#L110-L232) | Owns the `startTicker` loop, `AudioContext`/`MediaStream`, screen capture video/canvas, preview map, `fps`/`sentFps`, Eco pause/throttle reaction, and unmount profile restore. |
| [src/ui/ImageToKeys.tsx](../src/ui/ImageToKeys.tsx#L76-L119) | Has its own separate `startTicker` loop and unmount profile restore for GIF streaming. |
| [src/ui/batteryStore.ts](../src/ui/batteryStore.ts#L204-L206) | Already exposes `batteryStore.setLive(running)` so battery drain tracks live streaming separately. |
| [src/ui/ecoStore.ts](../src/ui/ecoStore.ts) | Eco mode exposes `settings.live` (`'keep' | 'throttle' | 'pause'`). |

## Design

### 1. External `liveStore` (`src/ui/liveStore.ts`)
Move the live engine state and worker loop out of React component state into a module-level store subscribed via `useSyncExternalStore` (matching `batteryStore`, `ecoStore`, and `gameModeStore`):
- Holds configuration (`kind`, `rtMode`, `musicMode`, `screenMode`, `signal`, `timerMin`, `customId`, `source`, `color`, `speed`, `brightness`, audio/screen settings) so switching tabs never resets user settings either.
- Owns the active `startTicker` handle, `AudioContext`, `MediaStream`s (audio & screen), `RtEffect`, `MusicVisualizer`, `ScreenSync`, and current `preview` frame + `fps` / `sentFps` / `timerLeft`.
- Coordinates with `ImageToKeys` GIF streaming (starting one stops the other cleanly so two tickers can never fight over `sendLiveFrame`).
- Automatically stops (without throwing) when `dev` disconnects, and pauses/throttles when `ecoStore` activates — even while the user is on another tab.
- Always restores `snap.profile` on explicit Stop and on `beforeunload` / disconnect cleanup where possible.

### 2. Header status pill (`App.tsx`)
When `live.running` is true, display a compact pill in the top header next to `Eco` and `Game mode`:
- Shows the active mode name (or remaining timer, e.g. `Live · 14:20`), clicking opens the **Live effects** tab.
- Includes a small `■` Stop button right on the pill so the user can stop streaming from any tab without navigating back.

### 3. Safe interaction with config writes
- If the user saves new lighting, per-key colours, or applies a profile while a live effect is running, stop the live stream first (or pause and let the new config take effect) so the live ticker doesn't immediately overwrite what they just saved.
- Keep `Follow` and `key reactive` custom layers listening to window `keydown` while `running` (ignoring inputs/dialogs) so typing in the Key tester or elsewhere in the app still animates smoothly.

## Steps

1. Create `src/ui/liveStore.ts` + `src/ui/liveStore.test.ts` encapsulating the ticker loop, media lifecycle, Eco integration, and mutual exclusion with GIF playback.
2. Refactor `LiveTab.tsx` to be a thin view/controls component bound to `useLive()`.
3. Hook `ImageToKeys.tsx` GIF keyboard playback into `liveStore` so it stops any active live effect before streaming (and vice versa).
4. Add the header **Live** pill + Stop control in `App.tsx` and wire disconnect/profile-save stop hooks.
5. Update `README.md` / `MANUAL.md` to note that live effects continue across tabs until stopped.

## Tests

**Unit (vitest):**
- `liveStore.test.ts` (with `MockMk75` / `MockWirelessIO`): starting streams frames, switching subscribers doesn't interrupt streaming, Eco `'pause'` stops and restores `snap.profile`, Eco `'throttle'` switches to `ECO_FRAME_MS`, disconnect cleans up ticker and sets `batteryStore.setLive(false)`.
- Starting GIF playback while a live effect is running stops the live effect cleanly first.

**Browser (simulators, `npm run dev`):**
- Start **Rainbow wave** on Live effects, switch to **Battery** and **Device** — header shows the Live pill and `window.__mk75.dev.liveFrames` keeps incrementing.
- Click Stop on the header pill from **Device** — streaming stops and the saved profile is written back.
- Start a **Timer**, switch to **Guide**, verify timer notification still fires when time is up.

## Risks

| Risk | Mitigation |
|---|---|
| User saves a new built-in effect on Lighting tab while Live is streaming, and Live immediately paints over it | Automatically stop `liveStore` (without rewriting the old profile on top of the new one) when Lighting, Per-key, Profile apply, or Game mode lighting writes run. |
| High-frequency preview re-renders re-rendering the entire `App` shell | Separate low-frequency state (`running`, `label`, `timerLeft`) subscribed by `App.tsx` from 16 fps `preview` frames subscribed only by `LiveTab.tsx`. |

## Done when

- Live effects keep running across all tabs and the Guide; header shows status and Stop.
- All unit tests and build pass, and simulator checks confirm zero unwanted App re-renders.
- This file and its row in `features/README.md` are deleted when shipped.
