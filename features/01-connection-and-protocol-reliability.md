# 01: Connection & protocol reliability hardening

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Protocol / Reliability | P0 | S | Verify only |

Branch: `fix/connection-protocol-reliability`

## Goal

Fix the connection, packet-validation, and concurrency edge cases so normal desktop use (unplugging unrelated peripherals, noisy Bluetooth/2.4 GHz links, rapid UI clicks) never drops the session, corrupts a read block, or shows misleading device state.

## Why

Several concrete reliability bugs exist in the current shell and transport layers:

1. **Unplugging any HID device disconnects the MK75:** `navigator.hid`'s `disconnect` listener in `src/App.tsx` calls `api.disconnect(true)` unconditionally without checking `e.device`. Unplugging a mouse, headset, or game controller drops the keyboard session.
2. **Incoming wireless/Bluetooth packets skip checksum verification:** `WirelessLink` (`src/protocol/wireless/link.ts`) parses every `inputreport` without verifying `body[18]` against `checksum(reportId, body)`. Because Bluetooth already drops ~50% of packets and merges replies across attempts, a corrupted frame could be merged into a config block and later written back to flash.
3. **Overlapping `api.run()` calls can race:** `useDevice.ts` guards buttons with React `busy` state, which updates asynchronously. An automated trigger (e.g. `ecoStore.react` or a tab mount read) firing in the same tick as a user click can overlap two `run()` calls; when the first finishes, `finally { setBusy(null); }` clears the busy banner while the second write is still in flight. Also `disconnect()` forgets to clear `modelId`.
4. **Small UI correctness bugs:**
   - `DeviceTab.tsx` hides the **Model check** row unless `dev.kind === 'wired'`, even though `Mk75Wireless.checkModel()` already reads the model ID from palette byte 483 and `useDevice.ts` stores it.
   - `ProfilesTab.tsx` tells all wireless users macros are skipped, even on `0x13` receivers (`dev.caps.macros === 'store'`) where macros work.
   - `BackupTab.tsx` doesn't clear `file.current.value = ''`, so re-selecting the same backup file after cancelling does not trigger `onChange`.
   - `PerKeyTab.tsx`'s undo/redo `useEffect` has no dependency array and rebinds the `window` `keydown` listener on every render.

## What exists today

| Where | What |
|---|---|
| [src/App.tsx](../src/App.tsx#L199-L221) | `navigator.hid` `disconnect` handler calls `api.disconnect(true)` for any HID device. |
| [src/protocol/device.ts](../src/protocol/device.ts#L90-L109) | `Mk75Device.transport` exposes `{ name, close() }` only; no way to check if a `HIDDevice` belongs to it. |
| [src/protocol/wireless/link.ts](../src/protocol/wireless/link.ts#L60-L64) | `io.onInput((_id, body) => ...)` ignores `_id` and never validates `checksum(_id, body)`. |
| [src/ui/useDevice.ts](../src/ui/useDevice.ts#L78-L94) | `run()` uses React state `busy` with no ref-based queue/counter; `disconnect()` leaves `modelId` populated. |
| [src/ui/DeviceTab.tsx](../src/ui/DeviceTab.tsx#L113-L118) | Model check guarded by `dev.kind === 'wired'`. |
| [src/ui/ProfilesTab.tsx](../src/ui/ProfilesTab.tsx#L223) | Hint checks `dev.kind === 'wireless'` instead of `!dev.caps.macros`. |
| [src/ui/BackupTab.tsx](../src/ui/BackupTab.tsx#L35-L42) & [L69](../src/ui/BackupTab.tsx#L69) | File input never clears `e.target.value`. |
| [src/ui/PerKeyTab.tsx](../src/ui/PerKeyTab.tsx#L43-L52) | `useEffect` missing dependency array (or ref-backed handler). |

## Design

### 1. Device-scoped HID disconnect handling
- Add an optional `owns?(device: HIDDevice): boolean` method on `Mk75Device['transport']` (implemented by `WebHidTransport` checking `this.devices.includes(device)` and `WebHidReportIO` checking `this.dev === device`).
- In `App.tsx`, `onDisconnect(e: HIDConnectionEvent)` only disconnects when `!api.dev.transport.owns || api.dev.transport.owns(e.device)`.

### 2. Incoming wireless/Bluetooth checksum check
- In `WirelessLink`, verify `body.length >= PKT_LEN && checksum(reportId, body) === body[18]` before parsing and dispatching to waiters.
- First confirm against the real captures in `wirelessIssue31.test.ts` and `wirelessIssue35.test.ts` that all valid hardware replies pass `checksum(id, body) === body[18]` (if any real firmware omits or zeroes the reply checksum on a specific report ID, document and handle that explicitly instead of silently breaking real hardware).
- Log dropped bad-checksum packets as `'error'` or annotated `'in'` lines so troubleshooting captures still show them.

### 3. Safe `useDevice.run()` serialization & clean `disconnect()`
- Track active `run()` operations with a ref counter or serial promise chain in `useDevice.ts` so `busy` stays non-null until all queued operations settle and concurrent UI + background reads/writes cannot clobber `busy`.
- Clear `setModelId(null)` inside `disconnect()`.

### 4. Targeted UI fixes
- `DeviceTab.tsx`: show Model check whenever `modelId !== null || dev.kind === 'wired'`.
- `ProfilesTab.tsx`: change the wireless macro hint condition from `dev.kind === 'wireless'` to `!dev.caps.macros`.
- `BackupTab.tsx`: reset `e.target.value = ''` in `onChange` / `finally`.
- `PerKeyTab.tsx`: store `step` in a ref (or `useCallback`) and bind the `keydown` listener once with `[]`.

## Steps

1. Verify reply checksums in `src/protocol/fixtures/issue31-*.json` and `issue35-bluetooth.json`, then add checksum validation to `WirelessLink` + unit tests.
2. Add `owns?(device: HIDDevice): boolean` to `FeatureTransport` / `ReportIO` / `Mk75Device['transport']` and filter `onDisconnect` in `App.tsx`.
3. Add concurrency-safe `busy` tracking and `setModelId(null)` in `useDevice.ts`.
4. Apply the four UI fixes in `DeviceTab.tsx`, `ProfilesTab.tsx`, `BackupTab.tsx`, and `PerKeyTab.tsx`.
5. Update `README.md` connection table row for Profiles (macros work on `0x13` receivers; skipped only on `0x15`).

## Tests

**Unit (vitest):**
- `WirelessLink`: packet with corrupted checksum byte is ignored; subsequent valid packet completes the read.
- Existing replay tests (`wirelessIssue31.test.ts`, `wirelessIssue35.test.ts`) continue to pass byte-for-byte.
- `WebHidTransport.owns` / `WebHidReportIO.owns` return true only for their own `HIDDevice` handle(s).
- Overlapping `run()` calls keep `busy` set until the final call settles.

**Browser (simulators, `npm run dev`):**
- Connect USB and 2.4 GHz simulators; verify Model check appears in Device tab on both, Profiles tab shows the right macro hint, and re-selecting the same backup file works twice in a row.

**Hardware (verify on MK75):**
- Unplug another USB mouse/dongle while MK75 is connected — MK75 stays connected.
- Connect over 2.4 GHz and Bluetooth — all reads succeed with zero spurious checksum drops.

## Risks

| Risk | Mitigation |
|---|---|
| Real firmware on a specific receiver variant uses a different reply report ID or omits checksum on status packets (`0x07`/`0x4A`) | Check every packet in the captured issue #31 and #35 fixtures before enforcing; test against all real fixtures. |

## Done when

- All 4 areas fixed with unit tests and passing `npm test` + `npm run build`.
- Real fixture replays pass without checksum regressions.
- This file and its row in `features/README.md` are deleted when shipped.
