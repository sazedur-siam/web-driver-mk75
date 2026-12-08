# 02 · Eco mode: automatic power saving on low battery

**Group:** Keyboard · **Priority:** P2 · **Effort:** M (≈ 3 days) · **Needs hardware?** Verify only
**Depends on:** 01 step 1 (battery store, `link`, `BatteryReading`). The rest of 01 is not needed.

## Goal

When the keyboard runs low on battery, the app can save power for the user and put everything back afterwards:

- lower or turn off the **backlight** and the **side lights**;
- **shorten the sleep timer**;
- **pause or slow down live effects**;
- **restore exactly what it changed** when the cable goes in or the level climbs back above a threshold, leaving
  anything the user changed in the meantime alone.

It's the same idea as Game mode (a record of what changed, undone safely), triggered by the battery instead of a
button.

## Ground rules

- **Off by default.** Writing to the keyboard on its own is opt-in, with a clear summary of what it will do.
- Only acts while the app is open and connected (a browser page can't do anything else). The record survives in
  `localStorage`, so restore happens at the next connection if needed.
- Read-modify-write only, through `Mk75Device`, using writes the app already makes (`patchProfile` profile
  writes, `writeSideLights`). No new protocol.
- Never lengthens anything: if the sleep timer is already shorter than the eco value, it's left alone; a
  brightness already below the eco level stays.
- Wireless only: on the cable (`link === 'usb'`) the keyboard is charging anyway.

---

## Design

### Settings (`localStorage['mk75.eco']`, versioned, in backups)

```ts
interface EcoSettings {
  v: 1;
  enabled: boolean;                  // default false
  threshold: number;                 // 10..50, default 20 (%)
  restoreAbove: number;              // default threshold + 10: hysteresis so it doesn't flap at 19/20 %
  backlight: { kind: 'keep' } | { kind: 'dim'; level: number } | { kind: 'off' };   // default dim to level 1
  sideLights: { kind: 'keep' } | { kind: 'dim'; level: number } | { kind: 'off' };  // default off
  sleepCode: number | null;          // profile[0x11] code, e.g. 2 = 1 min, 4 = 2 min; null = keep. Default 4
  live: 'keep' | 'throttle' | 'pause';                                              // default throttle
}
```

Validated by `parseEcoSettings(unknown)` like `parseSettings` in `protocol/gameMode.ts`.

### State and record

```ts
interface EcoRecord {
  since: string;
  level: number;                     // battery level that triggered it
  profile: ByteChange[];             // same shape as GameModeRecord.profile
  sideLights: { field: keyof SideLights; before: number; after: number }[];
  deferred: boolean;                 // profile part waiting for game mode to go off (see below)
}
interface EcoState { active: EcoRecord | null; snoozedUntilCharge: boolean; }
```

Stored with the settings in `mk75.eco`. `snoozedUntilCharge` is set by "Not now" and cleared when charging
starts.

### Decision (pure, `protocol/eco.ts`)

```ts
type EcoAction = 'turn-on' | 'turn-off' | 'apply-deferred' | 'none';
export function ecoDecision(s: EcoSettings, st: EcoState, r: BatteryReading, ctx: { link: Link; gameModeOn: boolean }): EcoAction
```

| Situation | Action |
|---|---|
| disabled, or `link === 'usb'`, or reading unknown | `none` (but `turn-off` if a record is active and charging) |
| not active, not snoozed, not charging, `level <= threshold` | `turn-on` |
| active and (`charging` or `level >= restoreAbove`) | `turn-off` |
| active with `deferred`, game mode now off, still low | `apply-deferred` |
| otherwise | `none` |

Runs after every battery reading from the store (01 step 1c). If the app is busy (`api.busy`), it waits for the
next reading instead of queuing a write.

### Planning (pure, `protocol/eco.ts`)

`planEcoOn(profile, settings) → { profile, changes }` and `planEcoOff(profile, record) → { profile, leftAsIs }`.

- **Backlight dim:** lower the active mode's brightness nibble (`profile[0x17 + 2i]`, `LEVELS = 5`) to
  `min(current, level)` through `parseProfile` / `patchProfile`. Self-define (index 18) and modes without a
  brightness control (`LedMode.brightness === false`) fall back to "keep" with a note, unless the user chose
  "off".
- **Backlight off:** switch to the Off effect (`LED_MODES` entry with `hw === 0`), exactly as the "Lights off"
  game mode template does. The per-key memory isn't touched, so returning to Self-define shows the old colours
  (hardware check E3).
- **Sleep:** set `profile[0x11]` to `sleepCode` only when the current value is `0xFF` (never) or a longer code.
- **Undo:** reuse Game mode's rule: a group (sleep / lighting) is restored only if **all** its bytes still hold
  eco's values; otherwise it's left as is with a note. Refactor `diffBytes` and the grouped restore out of
  `planGameModeOff` into a shared `protocol/byteRecord.ts`, and use it from both (Game mode tests must stay
  green, unchanged).
- **Side lights:** `off` → `{ mode: 0 }`; `dim` → `{ brightness: min(current, level) }`. Record before/after per
  field; restore a field only if the keyboard still reads eco's value. Skipped (with a note) when the device has
  no `writeSideLights`. Each side-light write makes the keyboard blink once (firmware); write only changed
  fields, in one call.

### Game mode interplay (keep the undo records stacked LIFO)

Both features change the sleep byte and lighting bytes. They stay correct as long as the one turned on last is
turned off first:

- **Eco on, then Game mode on:** Game mode records eco's values as its "before" and puts them back when it goes
  off; eco's own restore still matches later. Nothing special needed.
- **Game mode on, then battery gets low:** eco **does not** touch profile bytes (they're Game mode's). It applies
  only side lights and live effects now, sets `deferred: true`, and applies the profile part when Game mode turns
  off (`apply-deferred`), if still low. The Eco card says "Waiting for game mode to go off".
- The user changing lighting or sleep manually while eco is on: those bytes no longer match, so eco leaves them
  alone on restore (same rule as Game mode), and says so.

### Write sequence (`ui/ecoStore.ts`, like `turnGameModeOn` / `Off`)

Turn on:

1. `api.run('Battery low: turning eco mode on', …)`.
2. `readProfile()` (fresh, never the snapshot) → `planEcoOn`.
3. `writeProfile` if anything changed; then `writeSideLights` if needed (after the profile, like
   `restoreBackup`).
4. **`api.setSnap({ …snap, profile })`.** Important: `LiveTab`'s Stop and unmount cleanup re-write
   `snap.profile`; a stale snapshot would undo eco's changes the moment live streaming stops.
5. Save the record, push a log line, show a notification "MK75 battery 19 %: eco mode on (lights dimmed, sleeps
   after 2 min)" if notifications are allowed.

Turn off: read the profile and side lights, `planEcoOff`, write what can be restored, update the snapshot, clear
the record, report the notes.

### Live effects

`LiveTab` subscribes to the eco store:

- `throttle`: the frame loop uses 100 ms (≈ 10 fps) instead of `FRAME_MS = 30` while eco is active (restart
  the ticker with the new interval; `liveGate` already skips unchanged frames). Header text:
  "streaming · 10 fps (eco)".
- `pause`: stop streaming exactly like the Stop button (restores the saved effect from the up-to-date
  snapshot), and show "Paused by eco mode (battery 18 %)" with **Resume anyway**, which overrides until the next
  eco transition.
- Leaving the Live effects tab already stops streaming, so nothing runs in the background to manage.

### UI

- **Battery tab** (from 01) gets an **Eco mode** card; until 01 step 5 ships, the card lives in the Device tab.
  - Enable switch, threshold and restore sliders, one control per action, and a plain-language summary:
    "Below 20 %: dim the backlight to level 1, turn off the side lights, sleep after 2 minutes, slow live
    effects. Back to normal when charging or above 30 %."
  - **Try it now** / **Turn off now** buttons (manual on/off, same code path, so it can be checked without
    waiting for a low battery).
  - Status: off / on since 14:20 at 19 % (with what changed) / waiting for game mode / snoozed until charged.
- **Header:** a small "Eco" pill next to the battery when active; click opens the card.
- **Banner** when it turns on automatically: "Battery 19 %: eco mode is on. [Turn off] [Not now]". "Not now"
  restores and snoozes until the next charge.

---

## Files

| File | Change |
|---|---|
| `src/protocol/byteRecord.ts` (+ test) | new: `diffBytes`, grouped restore (moved from `gameMode.ts`) |
| `src/protocol/gameMode.ts` | use `byteRecord.ts`; behaviour unchanged |
| `src/protocol/eco.ts` (+ `eco.test.ts`) | new: settings parse, `ecoDecision`, `planEcoOn` / `planEcoOff`, side-light plan |
| `src/ui/ecoStore.ts` | new: settings/state store, write sequences, reacts to battery store and game mode store |
| `src/ui/EcoCard.tsx` | new: settings and status card |
| `src/ui/LiveTab.tsx` | throttle / pause / resume-anyway |
| `src/ui/App.tsx` | Eco pill, banner, mount the eco reaction (needs `api`) |
| `src/ui/backup.ts`, `backup.test.ts` | optional `eco?: EcoSettings` (settings only; the record is dropped on restore, like Game mode) |
| `README.md`, `MANUAL.md`, `TESTING.md` | docs and checks |

## Tests (vitest)

- `ecoDecision`: threshold, hysteresis (no flapping between 19 and 21 %), charging turns it off, snooze until
  charge, `usb` never triggers, deferred while game mode is on.
- `planEcoOn`: dim lowers only the active mode's brightness; never raises; Self-define / no-brightness modes
  noted; off switches to the Off effect; sleep only shortened.
- `planEcoOff`: full restore; user-changed lighting left as is with a note; sleep and lighting restored
  independently.
- Stacking: eco on → game mode on → game mode off → eco off ends on the original profile (simulator,
  wired and wireless).
- Store with the simulators (`__mk75.setBattery`): dropping below the threshold writes once; a second reading
  doesn't write again; charging restores; the snapshot holds eco's profile.
- LiveTab: Stop while eco is active writes eco's profile, not the pre-eco one.
- Backup round trip with `eco`, and hostile settings rejected.

## Hardware checks (add to `TESTING.md`, section "Eco mode")

- **E1** (P0) Enable eco with threshold 100 % on 2.4 GHz (forces it on): the backlight dims, side lights go off
  (one blink), sleep becomes 2 min. Plug the cable in: everything comes back.
- **E2** (P0) While eco is on, change the effect on the Lighting tab, then plug in: the new effect stays, the
  sleep timer comes back.
- **E3** (P1) Self-define with custom colours, eco set to "off", then restore: the same per-key colours come back.
- **E4** (P1) Game mode on, then force eco: only side lights change and the card says "waiting for game mode";
  turn game mode off: the backlight dims.
- **E5** (P1) Live Rainbow wave with eco throttle: about 10 fps, keyboard keeps animating; with pause: the saved
  effect comes back within 1 s.
- **E6** (P2) Rough benefit: drain with eco vs without on the same connection (Battery tab table, 01). ______

## Open questions

- Is "dim to level 1" a meaningful saving, or is "off" the only setting worth offering? E6 will tell; keep both
  until then.
- Should eco also apply on Bluetooth only, or let the user pick links? Start with all wireless links.
