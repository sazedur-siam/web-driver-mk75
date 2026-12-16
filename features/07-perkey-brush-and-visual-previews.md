# 07: Per-key brush mode, side-light preview, knob click & keymap diff

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| Lighting / UX | P2 | S | No |

Branch: `feat/visual-editing-ux`

## Goal

Polish the everyday visual editors so painting per-key RGB, configuring side lights, and reviewing keymap changes feel immediate and self-explanatory:
1. **Direct-paint brush mode** (click or drag to paint immediately) and mirror/shift transforms on **Per-key RGB**.
2. **Live animated side-light bar preview** on **Side lights** (matching `EffectPreview` on the Lighting tab).
3. **Clickable knob** on the SVG keyboard (`Keyboard.tsx` already has `onKnob`) and a **pending-changes summary list** before saving in **Key mapping**.

## Why

- On **Per-key RGB**, painting several different colours currently requires selecting key(s), moving to the toolbar to click **Paint selected**, picking a new colour, selecting the next key(s), and clicking **Paint selected** again. A single **Brush mode** toggle lets users paint directly by clicking or sweeping across keys, while keeping Select mode for gradients and bulk actions.
- **Side lights** is the only lighting tab with no visual preview — users can't see Flow / Neon / Steady / Breathe or their chosen colour/speed/brightness without blinking the physical keyboard.
- **Keyboard.tsx** already defines `onKnob` and `knobSelected` props, but no tab wires them up. Clicking the knob in Key mapping (or Device) should surface the knob's firmware mode (Volume vs Lighting) or jump straight to it.
- In **Key mapping**, the header shows `"3 unsaved changes"` and highlights keys on the board, but doesn't list `Caps Lock: Caps Lock → Left Ctrl` in a readable diff before clicking **Save to keyboard**.

## What exists today

| Where | What |
|---|---|
| [src/ui/PerKeyTab.tsx](../src/ui/PerKeyTab.tsx) | Select-then-paint workflow with Eyedropper, presets, regions, gradients, colourway fills, undo/redo. |
| [src/protocol/perKeyTools.ts](../src/protocol/perKeyTools.ts) | Pure helpers for gradients, regions, and colourway fills. |
| [src/ui/SideLightsTab.tsx](../src/ui/SideLightsTab.tsx) | Mode/colour/brightness/speed controls + shortcut table; no visual preview. |
| [src/ui/EffectPreview.tsx](../src/ui/EffectPreview.tsx) | Existing animated SVG preview pattern on the Lighting tab (`requestAnimationFrame`). |
| [src/ui/Keyboard.tsx](../src/ui/Keyboard.tsx#L11-L14) & [L94-L105](../src/ui/Keyboard.tsx#L94-L105) | Already renders a clickable `.knob` with `onKnob` / `knobSelected` props, unused by callers. |
| [src/ui/KeymapTab.tsx](../src/ui/KeymapTab.tsx#L68-L71) | Computes `changed: Set<number>`, used only for badge count and key highlight. |

## Design

### 1. Per-key Brush mode & transforms (`PerKeyTab.tsx`, `perKeyTools.ts`)
- Add a mode toggle (`Select` / `Brush` / `Eraser`) next to Eyedropper:
  - In `Brush` mode, pointer-down and pointer-move across keys paints each touched key directly with `brush` (recording one undo snapshot per stroke, not per pointermove pixel!).
  - In `Eraser` mode, pointer-down/move clears touched keys in one undoable stroke.
- Add pure transforms in `perKeyTools.ts`: **Mirror horizontally** (left ↔ right by key X coordinates within each row) and **Shift left/right** (for quick layout adjustments).

### 2. Side-light visual preview (`SideLightsTab.tsx`)
- Add a compact top-down keyboard silhouette with glowing left and right LED strips above the controls.
- Animate Flow (flowing rainbow along the bar), Neon (full-bar colour cycle), Steady (solid chosen colour), Breathe (pulsing chosen colour), and Off, scaled by `draft.brightness ?? cur.brightness` and `draft.speed ?? cur.speed` so dragging a slider previews immediately *before* the 450 ms debounced hardware write fires.

### 3. Clickable knob & Keymap change summary (`KeymapTab.tsx`)
- Wire `onKnob` in `KeymapTab.tsx`: clicking the knob opens an inline card explaining the knob's two firmware modes (Volume vs Lighting) with a direct button to toggle/save it (on Layout B boards where `dev.readSettings`/`writeSettings` exist) or noting the `Hold knob 3 s` shortcut on older boards.
- Render a compact collapsible/inline diff list whenever `changed.size > 0` (`Caps Lock: Caps Lock → Left Ctrl`, with a per-row `×` undo button) so users can verify every change before writing to flash.

## Steps

1. Add `mirrorHorizontal` (and tests) in `src/protocol/perKeyTools.ts`, plus stroke-level Brush/Eraser mode in `Keyboard.tsx` / `PerKeyTab.tsx`.
2. Add the animated side-light preview component to `SideLightsTab.tsx` (respecting `prefers-reduced-motion`).
3. Wire `onKnob` and the pending-changes diff list in `KeymapTab.tsx`.
4. Update `MANUAL.md` screenshots and descriptions if needed.

## Tests

**Unit (vitest):**
- `perKeyTools.test.ts`: `mirrorHorizontal` swaps symmetric keys cleanly and preserves valid indices.
- Side-light preview pure frame helper produces valid RGBs for all 5 modes × 7 colours × 5 levels.

**Browser (simulators, `npm run dev`):**
- Per-key RGB: switch to Brush, sweep across WASD in one drag, press Ctrl+Z once — entire stroke undoes cleanly.
- Side lights: preview updates smoothly while dragging Brightness/Speed sliders before the single debounced write fires.
- Key mapping: click the knob, change 3 keys, verify diff list shows old → new and individual undo works.

## Risks

| Risk | Mitigation |
|---|---|
| Dragging in Brush mode pushes dozens of undo entries onto the stack | Capture a single `beforeStroke` snapshot on `pointerdown` and commit one undo entry on `pointerup`. |
| Preview animation wastes CPU in hidden tabs | Use `requestAnimationFrame` (automatically paused by browsers when hidden) and honour `prefers-reduced-motion`. |

## Done when

- Brush/Eraser mode, side-light preview, clickable knob, and keymap diff list work smoothly with tests and clean build.
- This file and its row in `features/README.md` are deleted when shipped.
