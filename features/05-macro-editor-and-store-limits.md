# 05: Macro editor upgrades & accurate Layout B store limits

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Keys / Macros | P1 | M | Verify only |

Branch: `feat/macro-editor-and-limits`

## Goal

Fix the macro capacity limits for Layout B boards, fix premature macro-assignment mutations in Key mapping, and upgrade the Macro editor so users can actually edit, reorder, normalize, duplicate, and share macros without re-recording from scratch.

## Why

Three friction points currently make macros frustrating on real MK75s:

1. **Wrong capacity meter on current MK75 boards:** `MacrosTab.tsx` always displays `macroBytes(events) / 128 bytes` (the older `CDev916KB` slot size) and `TextMacroPanel` splits text at 128 bytes — even when connected to an IC2481 cable or `0x13` wireless board (`caps.macros === 'store'`), which has a shared **4,096-byte** store (4 bytes per event, no 128-byte per-macro ceiling). Users get unnecessary splits and misleading red "over capacity" warnings.
2. **Unsaved keymap macro edits leak into `localStorage`:** In `KeymapTab.tsx`, clicking **Assign macro** (or overwriting a macro key) mutates `macroStore` immediately before the user clicks **Save to keyboard**. Clicking **Undo this key** resets only the matrix bytes, leaving `macroStore.assignments` stale, and leaving the tab without saving leaves orphaned assignments in `localStorage`.
3. **Minimal event editing:** Today you can only record from scratch, tweak one delay, or delete an event. Fixing a single mistyped key in a 40-event macro requires re-recording the whole sequence, and you can't normalize delays, reorder steps, duplicate a macro, or import/export macros individually.

## What exists today

| Where | What |
|---|---|
| [src/ui/MacrosTab.tsx](../src/ui/MacrosTab.tsx#L99) & [L205-L210](../src/ui/MacrosTab.tsx#L205-L210) | Hardcodes `macroBytes()` and `MACRO_SLOT` (128 B) for the editor capacity bar and `TextMacroPanel`. |
| [src/protocol/macro.ts](../src/protocol/macro.ts#L98-L99) | Already exports `macroStoreBytes(macros)` and `STORE_BYTES` (4096), plus `encodeMacroSlot` / `encodeMacroStore`. |
| [src/protocol/textMacro.ts](../src/protocol/textMacro.ts) | `textToEvents` and `splitText` currently calculate byte limits only for the 128-byte slot format. |
| [src/ui/KeymapTab.tsx](../src/ui/KeymapTab.tsx#L58-L59), [L110-L123](../src/ui/KeymapTab.tsx#L110-L123), [L373](../src/ui/KeymapTab.tsx#L373) | Mutates `macroStore` immediately on assign/clear; "Undo this key" ignores `macroStore`. |

## Design

### 1. Format-aware capacity & text macro splitting
- Pass `format: MacroFormat` (`api.dev?.caps.macros || 'slots'`) into the capacity bar and `TextMacroPanel`:
  - `'slots'` (`CDev916KB`): keep `bytes / 128` per macro and split text macros at 128 bytes.
  - `'store'` (Layout B): show this macro's store size (`5 + 2*name + 4*events` bytes) alongside total assigned store usage (`used / 4096 bytes`), and let `splitText` take a `format` parameter so long text macros don't needlessly fragment at 128 bytes.
- Update the bottom hint in `MacrosTab.tsx` to describe the connected board's actual capacity.

### 2. Draft-only macro assignments in `KeymapTab.tsx`
- Keep a local `draftAssignments: Record<number, MacroAssignment>` initialized from `macroStore.get().assignments` instead of mutating `macroStore` directly during editing.
- Pass `draftAssignments` into `withMacroCodes(...)` (add an optional `assignments` parameter to `withMacroCodes` / `saveKeysAndMacros`).
- Only commit `draftAssignments` to `macroStore` when **Save to keyboard** succeeds.
- **Undo this key**, **Revert all**, and leaving the tab without saving now stay 100% consistent.

### 3. Macro editor upgrades (`MacrosTab.tsx` + pure helpers)
- **Insert event:** "+ Add event" row (pick a key/modifier/mouse button, Down/Up or "Press & release" pair, delay) + insert before/after any step.
- **Reorder events:** ↑ / ↓ buttons on each event row.
- **Bulk timing tools:** "Set all delays to X ms" and "Scale delays (0.5× / 2×)" buttons, respecting the 3 ms firmware minimum.
- **Duplicate macro** button and **Export / Import** JSON for individual macros or the macro library (reusing `isMacroState` validation).

## Steps

1. Update `textMacro.ts` (`textToEvents` / `splitText`) to support `'slots' | 'store'` sizing + unit tests in `textMacro.test.ts`.
2. Refactor `saveKeys.ts` and `KeymapTab.tsx` so macro assignments stay in local draft state until Save commits them.
3. Update `MacrosTab.tsx` capacity bar, `TextMacroPanel`, and hints to be format-aware.
4. Add insert event (single or press+release pair), move up/down, bulk delay tools, duplicate, and JSON import/export to `MacrosTab.tsx`.
5. Update `MANUAL.md` / `README.md` macro section.

## Tests

**Unit (vitest):**
- `textMacro.test.ts`: long string splits under `'slots'` (128 B) and stays one macro under `'store'` (up to `STORE_BYTES`).
- `macro.test.ts` / helper tests: bulk delay clamp (≥ 3 ms), insert/reorder helpers, JSON import validation rejects malformed payloads.
- Keymap draft test: assigning a macro and calling Undo or unmounting without Save leaves `macroStore.get().assignments` untouched.

**Browser (both USB and 2.4 GHz simulators, `npm run dev`):**
- On 2.4 GHz simulator (`store`), create a 40-character text macro — stays 1 macro, capacity bar reflects store bytes.
- Add, reorder, normalize delays, duplicate, export, and re-import a macro; assign in Key mapping, verify Undo restores both key and macro state.

## Risks

| Risk | Mitigation |
|---|---|
| User builds a large macro while connected on Layout B (`store`), then later connects an older `CDev916KB` board (`slots`) | `planMacros(..., 'slots')` already truncates cleanly and reports `plan.truncated` in the log; keep that warning visible. |
| User creates unbalanced Down without Up events via manual insertion | Highlight unmatched down/up keys gently in the event list and provide a "Press + Release" quick-add default. |

## Done when

- Layout B capacity meter and text splitting match the 4,096-byte store.
- Keymap macro assignments never leak before Save.
- Manual event editing, reordering, bulk delays, duplicate, and import/export work cleanly and pass all tests.
- This file and its row in `features/README.md` are deleted when shipped.
