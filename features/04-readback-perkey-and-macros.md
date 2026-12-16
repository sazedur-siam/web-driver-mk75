# 04: Read back per-key colours & macros from Layout B boards

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Protocol / Layout B | P1 | M | Yes (confirm read opcodes & macro block boundaries on real MK75) |

Branch: `feat/layout-b-readback`

## Goal

Wire up the Layout B read-back commands for **per-key colours** (`0x86` USB / `0x42` wireless) and the **macro store** (`0x85` USB / `0x43` wireless) so users on IC2481 cable, 2.4 GHz, and Bluetooth can load what is actually stored on their keyboard instead of treating browser `localStorage` as the only source of truth.

## Why

On older `CDev916KB` boards, per-key colours and macros are genuinely write-only. However, current MK75 boards (Layout B / `CDevG5KB`) expose read opcodes for both:
- `GetColors`: USB `0x86` sub `group` len `0x17A` (`g5Wired.ts`), wireless `0x42` (`WCmd.GetColors`, already stubbed in `MockWirelessIO`).
- `GetMacro`: USB `0x85` (`g5Wired.ts`), wireless `0x43` (`WCmd.GetMacro`, `spec_wireless.md` §2).

Supporting read-back unlocks:
- Moving to another browser or computer without losing your Self-define per-key lighting or macros.
- Importing macros created in the official Windows LINGBAO driver (and resolving the "Macro (set elsewhere)" warning in `KeymapTab.tsx`).
- Accurate backups of on-board per-key colours even if the user never edited them in this browser.

## What exists today

| Where | What |
|---|---|
| [src/protocol/device.ts](../src/protocol/device.ts) | `Mk75Device` has `writeLedMatrix` and `writeMacroPages`, but no `readLedMatrix?` or `readMacros?`. |
| [src/protocol/g5Wired.ts](../src/protocol/g5Wired.ts#L14-L15) | Documents USB opcodes `86/06` (per-key, len `0x17A`) and `85/05` (macros), not wired into `G5_OPS`. |
| [src/protocol/wireless/packet.ts](../src/protocol/wireless/packet.ts#L65-L67) | Already defines `WCmd.GetColors = 0x42` and `WCmd.GetMacro = 0x43`. |
| [src/protocol/wireless/mockWireless.ts](../src/protocol/wireless/mockWireless.ts#L92) | Already answers `WCmd.GetColors`; needs `WCmd.GetMacro` support. |
| [src/protocol/lighting.ts](../src/protocol/lighting.ts#L174-L187) | Has `buildLedMatrix(map)` (R/G/B planes of 126 bytes); needs inverse `parseLedMatrix(buf)`. |
| [src/protocol/macro.ts](../src/protocol/macro.ts#L102-L132) | Has `encodeMacroStore(macros)`; needs inverse `decodeMacroStore(buf)` that parses the directory + UTF-16LE names + 4-byte events. |

## Design

### 1. Pure decoders
- `parseLedMatrix(buf: Uint8Array): Record<number, RGB>` in `src/protocol/lighting.ts`: reads R[126], G[126], B[126] planes from `0x17A` bytes, skipping `[0, 0, 0]` (or unmapped indices) and mapping every `MK75_KEYS` LED index.
- `decodeMacroStore(buf: Uint8Array, count: number): Macro[]` in `src/protocol/macro.ts`:
  - Reads the directory `[N × (offset u16 LE, length u16 LE)]` where `N` is inferred safely from valid monotonically ordered entries within `buf.length` (or bounded by the highest referenced macro ID in the keymap + 1, capped at `MAX_MACROS`).
  - Decodes `[nameBytes][UTF-16LE name][4-byte events]` back into `MacroEvent[]` (handling key type 0, modifier type 1, mouse mask type 2 → `0xF0/0xF1/0xF2`, and 20-bit delay).
  - Returns `null` / empty safely on erased flash (`0xFF` or `0x00`) without throwing.

### 2. Device interface & adapter
- Add optional methods to `Mk75Device`:
  - `readLedMatrix?(): Promise<Uint8Array>`
  - `readMacroStore?(): Promise<Uint8Array>` (returns raw store blocks, up to 8 × 512 B; stops early once an entry's end is covered or a block is empty/0xFF).
- Add `getColors` (`0x86` / `0x42`) to `LayoutBOps` and implement `readLedMatrix()` and `readMacroStore()` in `Mk75Wireless` (and therefore `Mk75G5Wired`).
- Check on real hardware whether `0x86`/`0x42` returns full `0x17A` (378 B) or a short wireless reply like palette/matrix, and set `min` accordingly.

### 3. UI integration (non-destructive)
- **Per-key RGB tab:** when `dev.readLedMatrix` exists, add a **Read from keyboard** button (and optionally populate the editor automatically on first visit when browser `localStorage` is empty). Keep the browser-storage fallback for CDev916KB boards.
- **Macros tab:** when `dev.readMacroStore` exists, add an **Import from keyboard** button that reads the store, decodes named macros, matches them to base-layer `03 mode count id` keymap cells, and offers to merge/replace the browser library.
- **Backup export:** if `dev.readLedMatrix` exists, read live per-key colours into the backup (falling back to `localStorage` if unsupported or read fails).

## Steps

1. Add `parseLedMatrix` in `lighting.ts` and `decodeMacroStore` in `macro.ts`, with round-trip unit tests (`encode → decode`).
2. Add `getColors` / `getMacro` support to `LayoutBOps`, `G5_OPS`, `Mk75Wireless`, and `MockWirelessIO`.
3. Add **Read from keyboard** to `PerKeyTab.tsx` and **Import from keyboard** to `MacrosTab.tsx`.
4. Verify packet lengths and erased-flash replies on real IC2481 cable + 2.4 GHz hardware (via Contribute device data or direct test), and add hardware checks to `TESTING.md`.
5. Update `PROTOCOL.md`, `README.md`, and `MANUAL.md`.

## Tests

**Unit (vitest):**
- `parseLedMatrix(buildLedMatrix(map))` round-trips all 82 MK75 keys.
- `decodeMacroStore(encodeMacroStore(macros))` round-trips names, keyboard keys, modifiers, mouse buttons (left/middle/right), and delays > 65,535 ms.
- `decodeMacroStore` gracefully handles all-`0x00`, all-`0xFF`, and truncated/corrupted directory entries.
- `Mk75Wireless` + `Mk75G5Wired` read-back tests against `MockWirelessIO` and `MockG5`.

**Hardware (`TESTING.md`):**
- Save distinctive per-key colours, clear browser storage, click **Read from keyboard** — exact colours appear on cable and 2.4 GHz.
- Save 2 macros with mouse clicks and delays, clear browser storage, click **Import from keyboard** — macros and key assignments come back intact.

## Risks

| Risk | Mitigation |
|---|---|
| `GetMacro` (`0x85` / `0x43`) block addressing or max length differs between USB and 2.4 GHz (e.g. single multi-block transfer vs per-block `sub`) | Never read past block 7 (`sub < 8`); verify against a real MK75 capture before enabling `readMacroStore` in production UI. |
| Corrupted or OEM-specific macro event types (e.g. mouse scroll/move) in `decodeMacroStore` | Skip unknown event types with a warning note instead of crashing or corrupting valid macros. |

## Done when

- Per-key colours and macros read back cleanly on IC2481 cable and 2.4 GHz receivers.
- Unit tests and hardware checks pass.
- This file and its row in `features/README.md` are deleted when shipped.
