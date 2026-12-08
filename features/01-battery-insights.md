# 01 · Battery insights: history, drain and charge estimates, refresh

**Group:** Keyboard · **Priority:** P1 · **Effort:** M (≈ 3–4 days) · **Needs hardware?** Verify only
**Depends on:** nothing. **Feature 02 (Eco mode)** builds on the store from step 1.

## Goal

Turn the single battery number in the header into something useful:

1. a **history** of readings, tagged with the connection (2.4 GHz / Bluetooth / USB cable) and whether the
   backlight was on, so drain is measured **per connection type**;
2. a **time-left estimate** while on battery and a **time-to-full estimate** while charging, plus a
   **"fully charged" notification**;
3. a **charge-cycle summary** ("last full charge 3 days ago", "last charge lasted 41 h with the app open");
4. a **Refresh** button next to the battery readout.

## What exists today

| Piece | Where | Notes |
|---|---|---|
| `readBattery()` → `{ level, charging }` | `wireless/mk75Wireless.ts:466` | `'3632'` (report 0x13: 2.4 GHz receivers **and** Bluetooth) and `'g5wired'` (cable). `'combo'` (0x15) receivers return `null`, `caps.battery = false`. |
| Raw flags | same | `[percent, flags]`: `0x01` on battery, `0x10` charging, `0x11` charged (hw-re-docs). The `0x11` state is decoded as `charging: false` and otherwise dropped. |
| Poller | `ui/battery.ts` `useBattery` | One poll on connect, then every 5 min. Keeps the last value on a failed read. Notifies once at < 20 % and < 10 %. |
| UI | `App.tsx` header pill, `DeviceTab.tsx` | `BatteryIcon`, "Notify me when low" permission button. |
| Connection type | — | **Not known.** The UI only has `dev.kind` (`wired` / `wireless`); the pill says "2.4G / BT". The PID tells them apart: receiver `3554:FA09`, Bluetooth `3554:FA07` (issue #35). |
| Simulator | `mockWireless.ts:92` | Fixed reply `80 %, 0x01`. |

Evidence from the replays: issue #29 (cable) reads `100 %, charging`; issue #31 (2.4 GHz) reads `100 %, on battery`.
So on the cable a full battery may still say "charging" (`0x10`), not `0x11`. **Full detection must not rely on
`0x11` alone** (see step 4).

---

## Design

### Step 1 · Groundwork (S)

**1a. Connection type on the device.** Add to `Mk75Device` (`protocol/device.ts`):

```ts
/** How the browser reaches the keyboard. 'wireless' = a wireless interface whose PID we don't recognise. */
readonly link: 'usb' | 'receiver' | 'bluetooth' | 'wireless';
```

- `openMk75` (`connect.ts`) decides it: wired path → `'usb'`; wireless path → from `wl.dev.productId`
  (`0xFA09` → `'receiver'`, `0xFA07` → `'bluetooth'`, else `'wireless'`). Pass it to the `Mk75Wireless`
  constructor; `Mk75` / `Mk75G5Wired` hard-code `'usb'`. Simulators: `'usb'` / `'receiver'`.
- Side benefit: the header pill, Device tab, report dialog and "Connected:" log line can say
  "2.4 GHz" or "Bluetooth" instead of "2.4G / BT". Do this in the same change.

**1b. Richer battery reading.** Keep `{ level, charging }` for compatibility and add the raw state:

```ts
export interface BatteryReading {
  level: number;            // 0..100
  charging: boolean;        // unchanged meaning
  state: 'battery' | 'charging' | 'charged' | 'unknown'; // flags 0x01 / 0x10 / 0x11 / other
  flags: number;            // raw byte, kept for diagnostics and device-data contributions
}
```

`readBattery()` fills `state` and `flags`. Existing tests keep passing; add cases for `0x11` and unknown flags.

**1c. One battery store instead of a hook-local state.** New `ui/batteryStore.ts` (same pattern as
`gameModeStore.ts`: module state + `subscribe` + `useSyncExternalStore`):

- `current: BatteryReading | null`, `readAt: number | null`, `error: 'asleep' | 'failed' | null`.
- `poll(dev)` with **adaptive interval**: 60 s while charging (the cable powers it, and the ETA needs data),
  5 min on battery. It keeps polling when the page is hidden (it's one tiny read, and the history needs it).
  A poll is skipped if the previous one is still running. Use the worker clock (`ui/ticker.ts`) or a plain
  timeout; Chrome's background throttling is fine at these intervals.
- `refresh(dev)`: manual read, rate-limited to one per 3 s, returns the result for the button.
- `useBattery(dev)` stays as a thin wrapper so `App.tsx` and `DeviceTab` change minimally. The low-battery
  notification logic (`nextAlerted`) moves into the store unchanged.
- Feature 02 and `LiveTab` read the same store, so nothing polls twice.

**1d. Refresh button and freshness.** In `DeviceTab`'s Battery row: a small **↻ Refresh** button (disabled while
`api.busy` or a read is running) and "updated 2 min ago". When the last read failed: "Keyboard asleep: press a
key, then Refresh" (wireless reads fail while it sleeps; see `readLedRaw`).

### Step 2 · History log (S)

**Storage:** `localStorage['mk75.battery']`, versioned JSON (shared convention):

```ts
interface BatteryLog {
  v: 1;
  /** Compact samples, oldest first: [unix seconds, level, state code, link code, lights code]. */
  samples: [number, number, number, number, number][];
  /** Session markers (connect / disconnect), so a gap isn't mistaken for continuous observation. */
  sessions: [start: number, end: number | null, link: number][];
  /** Running totals that survive pruning. */
  lifetime: { firstSeen: number; chargedPercent: number; fullCharges: number };
}
```

- `lights` code: `0` backlight off (effect Off or brightness 0), `1` on, `2` live effect streaming
  (from a tiny flag LiveTab sets while running). Derived from `api.snap.profile` at sample time. Side-light
  state is left out of v1 (it needs an extra read); add it later if drain data shows it matters.
- **Write rule:** append a sample when level, state, link or lights change, plus a heartbeat every 30 min
  so long flat stretches still count as observed time. That's a few dozen samples per day, not 288.
- **Pruning:** keep 120 days or 6 000 samples, whichever is smaller. `lifetime` keeps the totals.
- **Validation:** `parseBatteryLog(unknown)` rejects damaged or hostile values (bounded lengths, integer
  ranges, sorted timestamps), like `parseSettings` in `gameMode.ts`. A damaged log is dropped, never crashes.
- **Backups:** add optional `battery?: BatteryLog` to `BackupFile` (`ui/backup.ts`). Restore **merges** by
  timestamp instead of replacing, so restoring an old backup doesn't erase recent history.
- **Limitation (document it):** there is no serial number, so two MK75s used in the same browser share one
  log. The Battery tab gets a **Clear history** button.

### Step 3 · Analysis (pure, tested) (M)

New `protocol/batteryStats.ts`, no React, no storage, so it's fully unit-testable with synthetic logs.

**Segmentation**

- **Run**: consecutive samples in one session, same link, same charging state, with no gap > 2 × poll interval
  (+ slack). Runs are the only place we *observed* drain.
- **Discharge cycle**: from the end of one charge to the start of the next, across sessions and gaps.
- **Charge session**: from `charging` start to end; records start/end level, duration, whether it reached full.

**Drain rate per connection** (`%/h`)

- For each link (`receiver`, `bluetooth`) and lights bucket (`on`, `off`, `live`): least-squares slope over
  each run, combined weighted by run duration. Ignore runs shorter than 20 min or with < 2 % change: 1 %
  steps make short runs mostly noise.
- Report `null` ("not enough data yet") until there are ≥ 2 h of observed time *and* ≥ 5 % total drop for that
  bucket. Show the sample size: "from 6.5 h of use".

**Time left on battery** (two numbers, because they answer different questions)

- *While in use:* `level / rate(currentLink, currentLights)` → "about 18 h of use on 2.4 GHz with lights on".
  Fall back to the same link with any lights, then to "not enough data".
- *Calendar:* `(cycleStartLevel − level) / (now − cycleStart)` → "at this pace, about 4 days". This includes
  sleep and time the app was closed, which is what "will it last until Friday?" needs. Shown only after
  ≥ 12 h and ≥ 5 % into the cycle.

**Time to full while charging**

- Slope over the current charge session (≥ 10 min and ≥ 3 % gained). Li-ion charging slows near the top, so
  split at 80 %: below it, linear on the current slope; above it, use the median 80 → 100 duration from past
  charge sessions, or slope × 1.6 when there's no history. Display rounded ("about 1 h 10 min") and say
  "estimating…" until the thresholds are met.

**Wear trend** (shown only with ≥ 5 completed cycles): compare the median drain rate of the oldest third of
cycles with the newest third, per link and lights bucket. Wording stays cautious: "Drain on 2.4 GHz is about
15 % higher than in your first cycles (usage may differ)". Never claim battery health as a percentage.

### Step 4 · Full-charge notification (S)

Pure function, tested like `nextAlerted`:

```ts
/** True once per charge session, when it first counts as full. */
export function isFullNow(prev: SessionState, r: BatteryReading): boolean
```

Counts as full when `state === 'charged'` **or** `charging && level === 100` on two consecutive reads (one read
of 100 % can still be topping up). Fires one notification per charge session: "MK75 is fully charged. You can
unplug the cable." Re-arms when charging stops. The DeviceTab permission button becomes **"Battery
notifications"** (low battery + fully charged), with a per-type toggle in the Battery tab.

Also mention the existing firmware behaviour in the UI: while charging, the keys stay dark until the cable is
unplugged.

### Step 5 · Battery tab (M)

A new lazy-loaded section **Battery** in the *Keyboard* sidebar group (`SideNav.tsx` `NAV_GROUPS`,
`lazyParts.tsx`, an icon), next to Device. When the connection can't read battery (`combo` receivers) it shows
why and suggests Fn + B, like the Side lights tab does on unsupported boards.

Cards:

1. **Now:** big `BatteryIcon`, state, connection, "updated …", Refresh, and the right estimate
   (time left in use + calendar estimate, or time to full).
2. **History chart:** hand-drawn SVG (no chart dependency; the app ships only React and marked).
   - Range: 24 h / 7 days / 30 days. Y = 0–100 %.
   - Line colour per link (2.4 GHz / Bluetooth / cable), shaded bands while charging, gaps where the app wasn't
     connected, dotted line for the lights-off parts.
   - Hover/focus shows the sample. The plotted points also go in a visually hidden table for screen readers.
3. **Drain by connection:** a small table, rows = 2.4 GHz / Bluetooth, columns = lights on / off / live,
   cells = `%/h` and "≈ X h per full charge", with observed hours. "Not enough data yet" where null.
4. **Charging & cycles:** last full charge (date, "3 days ago"), last charge (from → to %, duration), typical
   time to full, equivalent full cycles (`lifetime.chargedPercent / 100`), the wear trend line when available.
5. **Settings:** notification toggles, Clear history, "Export CSV" (handy for issues and for people who
   like graphs).

The Device tab keeps the compact row (icon, Refresh, "Details →" link to the Battery tab).

---

## Files

| File | Change |
|---|---|
| `src/protocol/device.ts` | `link` field; `BatteryReading` type |
| `src/protocol/connect.ts`, `mk75.ts`, `g5Wired.ts`, `wireless/mk75Wireless.ts`, `wireless/webhid.ts` | detect and pass `link`; `readBattery` fills `state`/`flags` |
| `src/protocol/wireless/mockWireless.ts`, `mock.ts` | settable battery (`level`, `flags`); dev hook `__mk75.setBattery(level, flags)` |
| `src/protocol/batteryStats.ts` (+ `.test.ts`) | new: log parse/append/prune, segmentation, rates, ETAs, full detection, wear |
| `src/ui/batteryStore.ts` | new: poller, adaptive interval, refresh, history writes, notifications |
| `src/ui/battery.ts`, `battery.test.ts` | thin `useBattery` wrapper; alert logic moves to the store |
| `src/ui/BatteryTab.tsx`, `BatteryChart.tsx` | new UI |
| `src/ui/SideNav.tsx`, `lazyParts.tsx`, `App.tsx` | new section; pill shows the real connection |
| `src/ui/DeviceTab.tsx` | Refresh, freshness, "Details →" |
| `src/ui/LiveTab.tsx` | set the "live running" flag for the lights tag |
| `src/ui/backup.ts`, `backup.test.ts` | optional `battery` field, merge on restore |
| `README.md`, `MANUAL.md` (+ screenshot), `TESTING.md` | docs and hardware checks |

## Tests (vitest)

- `readBattery`: flags `0x01`, `0x10`, `0x11`, unknown, `> 100 %` → `null` (existing rule).
- `link` detection: FA09 → receiver, FA07 → bluetooth (reuse the issue #31 / #35 fixtures), wired → usb.
- Log: append only on change + heartbeat; pruning keeps `lifetime`; hostile JSON rejected; backup merge is
  idempotent and keeps order.
- Stats with synthetic logs: steady 2 %/h on 2.4 GHz and 4 %/h on Bluetooth come out separately; gaps don't
  count as observed time; short/noisy runs ignored; `null` below the thresholds.
- Charge ETA: linear below 80 %, taper above; uses history when present.
- Full detection fires once per session; `0x11` and "100 % twice while charging" both count; re-arms on unplug.
- Store with the simulators: refresh rate limit, failed read keeps the last value and sets `error`.

## Hardware checks (add to `TESTING.md`, new section "Battery")

- **B1** (P0) Polling doesn't keep the keyboard awake: sleep timer 30 s on 2.4 GHz with the app open, it still
  sleeps (repeat D1 with the Battery tab open).
- **B2** (P1) Note the raw flags at 100 % on the cable, and on 2.4 GHz with the cable plugged in: ______
  (settles whether `0x11` ever appears).
- **B3** (P1) Level granularity: over an hour on battery, does it move in 1 % steps or bigger ones? ______
- **B4** (P1) Battery reads over Bluetooth (issue #35 board) and the pill says "Bluetooth".
- **B5** (P2) Refresh while the keyboard sleeps shows the "asleep" hint, and works after a key press.
- **B6** (P1) Charge from ~50 %: the time-to-full estimate is within ±25 % of the real time; the full
  notification fires once.

## Open questions

- Does a battery read reset the firmware's sleep timer? (B1 decides whether 5 min is safe or should grow.)
- Should the desktop app (`desktop/`) show the level in the tray tooltip? Cheap once the store exists; out of
  scope here, worth a follow-up.
