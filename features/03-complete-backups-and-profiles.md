# 03: Complete backups & profiles (Fn layer, keyboard settings, per-key colours)

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Keyboard / Profiles | P1 | M | Verify only |

Branch: `feat/complete-backups-profiles`

## Goal

Make **Backup & restore** and **Profiles** truly complete by including the **Fn layer (layer 1)**, **keyboard settings (debounce & knob mode)**, and **per-key colours** (in backups), while staying 100% backward-compatible with existing JSON files.

## Why

Right now, a full backup (`src/ui/backup.ts`) saves lighting, base keymap, palette, side lights, macros, profiles, custom effects, Game mode setups, battery history, and Eco settings — but silently omits:
- **Fn layer (layer 1)** on Layout B boards (`IC2481` cable, 2.4 GHz, Bluetooth). Restoring a backup or switching profiles leaves customized Fn bindings behind.
- **Keyboard settings (debounce level & knob mode)** on Layout B boards.
- **Per-key Self-define colours** (`mk75.perkey` in `localStorage`) — even though profiles already store them, moving to a new browser via a Backup file loses the user's Per-key RGB editor layout.

## What exists today

| Where | What |
|---|---|
| [src/ui/backup.ts](../src/ui/backup.ts) | `BackupFile` stores `profile`, `keyMatrix`, `rgbTable`, optional `sideLights`, `macros`, `profiles`, `effects`, `gameMode`, `battery`, `eco`. |
| [src/ui/BackupTab.tsx](../src/ui/BackupTab.tsx#L15-L33) | Reads `dev.readSideLights?.()` on export, then calls `buildBackup(snap, side)`. |
| [src/ui/profileStore.ts](../src/ui/profileStore.ts) | `Profile` stores `profile`, `rgbTable`, `keyMatrix`, `perKey`, `macros`, optional `sideLights`. |
| [src/ui/applyProfile.ts](../src/ui/applyProfile.ts) | Applies palette → macros → keyMatrix → perKey → profile → sideLights, skipping unchanged blocks. |
| [src/protocol/device.ts](../src/protocol/device.ts#L113-L117) | Already exposes `readFnLayer`, `writeFnLayer`, `readSettings`, `writeSettings`. |

## Design

### 1. Extend `BackupFile` (optional fields, still `version: 1`)
Add three optional fields to `BackupFile`:
- `fnLayer?: string` — 1024-byte hex of keymap layer 1 (read via `dev.readFnLayer?.()` on export; validated to `PAGE_LEN` bytes in `parseBackup`).
- `settings?: Partial<KeyboardSettings>` — `{ debounce?: number; knob?: number }` (read via `dev.readSettings?.()`; validated to `debounce` 0..4 and `knob` 0..1).
- `perKey?: Record<number, RGB>` — browser's Per-key RGB layout (`loadPerKey()`), restored via `savePerKey()` and written to flash when the restored profile's active mode is `Self-define`.

On restore:
- Write blocks in vendor order: palette → macros → base keymap → Fn layer (if present and supported) → per-key (if active mode is Self-define and `perKey` present) → profile → side lights (if changed) → settings (if changed).
- If the target connection doesn't support `writeFnLayer` or `writeSettings`, append clear notes in `res.notes` (matching how `sideLights` is handled today).
- Update `BackupTab.tsx` confirmation text to list exactly what the loaded backup contains (e.g. `Fn layer`, `debounce/knob`, `per-key colours`, `side lights`).

### 2. Extend `Profile` (`profileStore.ts` & `applyProfile.ts`)
- Add optional `fnLayer?: string` to `Profile` (captured via `dev.readFnLayer?.()` in `captureProfile` / `Save` / `Update`).
- In `applyProfile`: if `p.fnLayer` is present and `dev.readFnLayer && dev.writeFnLayer` exist, compare with the current Fn layer and write only if changed (respecting the adapter's `07`/`0D` safety locks). Report skipped when unsupported.
- Update `ProfilesTab.tsx` `changes(p)` summary and `BackupTab.tsx` description text.

### 3. Avoid redundant LED-block blinks
On Layout B boards, `writeProfile`, `writeSideLights`, and `writeSettings` each touch the same 128-byte LED block and cause one lighting blink per write. Only call `writeSettings` when `debounce` or `knob` actually differs from `await dev.readSettings()`.

## Steps

1. Extend `BackupFile`, `buildBackup`, `parseBackup`, and `restoreBackup` in `src/ui/backup.ts` + `BackupTab.tsx`.
2. Extend `Profile`, `validateProfile`, `captureProfile`, and `applyProfile` in `src/ui/profileStore.ts`, `src/ui/applyProfile.ts`, and `src/ui/ProfilesTab.tsx`.
3. Add unit tests in `src/ui/backup.test.ts` and `src/ui/profiles.test.ts` covering round-trip, unchanged-skip, older files without the new fields, and unsupported-connection notes.
4. Update `README.md`, `MANUAL.md`, and `TESTING.md` (C5/D3).

## Tests

**Unit (vitest):**
- Backup export + restore on `MockWirelessIO` (`3632`): `fnLayer`, `settings` (`debounce`, `knob`), and `perKey` round-trip accurately and leave protected Fn cells (`07`/`0D`) untouched.
- Restoring a v1 backup without `fnLayer`/`settings`/`perKey` leaves existing values intact.
- Restoring onto `MockMk75` (CDev916KB, no Fn layer / settings) succeeds and emits skip notes.
- Profile capture + apply skips writing `fnLayer` when unchanged, and writes it when changed.

## Risks

| Risk | Mitigation |
|---|---|
| Reading `fnLayer` or `settings` fails during backup export (e.g. flaky BT) | Wrap optional reads in `try/catch` (just like `readSideLights` in `BackupTab.tsx`) and log a warning instead of aborting the backup. |
| Restoring a corrupted or foreign Fn layer touches mode/pairing keys | `Mk75Wireless.writeFnLayer` already enforces `PROTECTED_TYPES` (`07`, `0D`) and refuses to overwrite them. |

## Done when

- Backups capture and restore Fn layer, debounce/knob settings, and per-key colours; profiles capture and apply Fn layer.
- All unit tests and build pass, and old backups/profiles import cleanly.
- This file and its row in `features/README.md` are deleted when shipped.
