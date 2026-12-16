# 08: Tap / Hold layer (Layer 3) & Layout B extra mouse actions

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Protocol / Keys | P2 | M | Yes (verify Layer 3 semantics, `0x16` threshold units, and scroll/multi-click codes on real MK75) |

Branch: `feat/tap-hold-and-mouse-extras`

## Goal

1. Expose Layout B's **Tap / Hold layer (keymap layer 3)** and its **threshold setting (LED-block byte `0x16`)** alongside the Base and Fn layers on **Key mapping**.
2. Add the extra Layout B mouse functions already documented in reverse engineering (**double click**, **triple click**, **scroll up**, **scroll down**) to `codes.ts` and the keymap picker.

## Why

Layout B boards (`IC2481` cable, 2.4 GHz, Bluetooth) have four keymap layers (`0` Base, `1` Fn, `2` unused, `3` Tap/Hold) and a tap/hold timing byte at LED-block offset `0x16` (`PROTOCOL.md`, `mk75Wireless.ts` lines 6 & 9, `spec_wireless.md` §4.4).
- Many mechanical keyboard users rely on dual-role keys (e.g. tap Caps Lock for Esc, hold for Ctrl; tap Space for Space, hold for Shift/Fn).
- `spec_wireless.md` §4.4 also documents emulated G5KB mouse codes for double/triple click (`32020101`, `32030101`) and scroll wheel up/down (`00000801`, `00000901`), which the official driver supports but the web driver does not expose yet.

## What exists today

| Where | What |
|---|---|
| [src/protocol/wireless/mk75Wireless.ts](../src/protocol/wireless/mk75Wireless.ts#L6-L9) & [L279-L343](../src/protocol/wireless/mk75Wireless.ts#L279-L343) | Already has generic `readLayer(layer)` / `writeLayer(layer, m)` with `PROTECTED_TYPES` (`07`, `0D`) enforcement, currently exposed only for layer 0 (`readKeyMatrix`) and layer 1 (`readFnLayer`). |
| [src/protocol/wireless/mk75Wireless.ts](../src/protocol/wireless/mk75Wireless.ts#L395-L401) | Already reads layer 3 during `writeMacroPages` to check for OEM macros. |
| [src/protocol/wireless/codes.ts](../src/protocol/wireless/codes.ts) | Translates mouse buttons `1..5` (`b2 === 1`), returning `null` for multi-click (`b2 === 2/3`) or scroll (`b1 === 8/9`). |
| [src/protocol/keycodes.ts](../src/protocol/keycodes.ts#L180) | Defines only the 5 standard mouse buttons (`0xF0..0xF4`). |
| [features/reverse-engineering/spec_wireless.md](../features/reverse-engineering/spec_wireless.md#L157-L160) | Lists emulated G5KB codes: double left click `32020101`, triple left click `32030101`, scroll up `00000801`, scroll down `00000901`. |

## Design

### 1. Hardware verification first (before writing to flash)
Confirm on a real IC2481 MK75 (via `Contribute device data` raw blocks or a focused test):
- How the firmware interprets a non-zero cell in layer 3 (whether layer 3 is the **hold** action and layer 0 is the **tap** action, or vice versa, and whether any bit in layer 0 / LED block must be set to enable tap/hold per key).
- Valid range and units of LED-block byte `0x16` (tap/hold threshold — e.g. milliseconds / 10 ms / levels).
- That writing `00000801` / `00000901` / `32020101` / `32030101` to layer 0 triggers scroll and multi-click on real MK75 firmware.

### 2. Protocol & adapter (`device.ts`, `mk75Wireless.ts`, `codes.ts`, `keycodes.ts`)
- Add optional `readTapLayer?()`, `writeTapLayer?(m)` and `tapThreshold` (in `KeyboardSettings`) on `Mk75Device`, backed by `readLayer(3)` / `writeLayer(3)` and LED-block byte `0x16` in `Mk75Wireless`.
- Keep the existing `PROTECTED_TYPES` (`07`, `0D`) lock on layer 3, and save `mk75.taplayer.first` in `localStorage` for a one-click **Restore Tap layer** button (matching `Fn layer`).
- Extend `KeyAction` / `codes.ts` cleanly for Layout B mouse extras (e.g. `scrollUp`, `scrollDown`, `doubleClick`, `tripleClick`) gated by a capability flag so CDev916KB boards never offer unsupported mouse codes.

### 3. UI (`KeymapTab.tsx`)
- Add a third layer button (`Base` / `Fn layer` / `Tap / Hold` `experimental`) when `dev.readTapLayer` is available, plus the threshold slider when editing layer 3.
- Show extra mouse chips (**Scroll up**, **Scroll down**, **Double click**, **Triple click**) when the connected board supports them.
- Include optional `tapLayer` in backups (`backup.ts`) once confirmed on hardware.

## Steps

1. Run a read-only + single-key hardware verification on a real MK75 to confirm Layer 3 tap-vs-hold direction, byte `0x16` range, and extra mouse codes.
2. Extend `codes.ts` + `keycodes.ts` with extra mouse actions and unit tests.
3. Expose `readTapLayer` / `writeTapLayer` and `tapThreshold` (`0x16`) in `device.ts` and `mk75Wireless.ts` + simulator tests.
4. Add the `Tap / Hold` layer tab, threshold control, Restore button, and extra mouse chips to `KeymapTab.tsx`.
5. Add hardware checks to `TESTING.md` and document confirmed behaviour in `PROTOCOL.md`, `README.md`, and `MANUAL.md`.

## Tests

**Unit (vitest):**
- `codes.ts`: round-trip encode/decode for scroll up, scroll down, double click, triple click.
- `wireless.test.ts` & `g5Wired.test.ts`: layer 3 read/write preserves `A55A0000` trailer and refuses protected `07`/`0D` cells; byte `0x16` round-trips without touching neighbouring bytes (`0x12..0x15`, `0x18`, `0x1A`).

**Hardware (`TESTING.md`):**
- Assign Caps Lock tap = Esc, hold = Left Ctrl (per confirmed direction), test short tap vs long hold across threshold values, then restore.
- Assign Scroll up / Scroll down / Double click to a key and verify in a browser test page.

## Risks

| Risk | Mitigation |
|---|---|
| Firmware requires an extra enable bit in layer 0 or LED block before layer 3 fires | Verify with an OEM-configured `Contribute device data` dump (`readRawBlocks`) before shipping UI writes. |
| Misconfigured tap/hold threshold makes keys sluggish or stuck | Validate `0x16` strictly against the vendor's min/max range and always offer one-click **Restore Tap layer**. |

## Done when

- Layer 3 tap/hold and extra mouse codes are verified on real MK75 hardware, unit-tested on simulators, and documented.
- This file and its row in `features/README.md` are deleted when shipped.
