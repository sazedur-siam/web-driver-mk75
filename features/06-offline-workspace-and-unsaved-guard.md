# 06: Offline workspace & unsaved-changes guard

| Group | Priority | Effort | Needs hardware? |
|---|---|---|---|
| App / UX | P1 | S | No |

Branch: `feat/offline-workspace-unsaved-guard`

## Goal

1. Let users open and use browser-stored sections (**Battery history**, **Macros**, **Profiles**, **Game mode setups**, **Custom live effects**, **Key tester**) without a keyboard plugged in, with hardware-write buttons disabled until connected.
2. Prevent accidental loss of unsaved edits when switching tabs or closing the page while **Lighting**, **Key mapping**, **Macros**, or **Device** has pending changes.

## Why

The app is an offline-capable PWA, and a huge part of its value lives in browser storage (`localStorage`):
- Checking **Battery history & drain charts** while the keyboard is off or charging elsewhere.
- Recording/editing **Macros**, tweaking **Game mode setups**, browsing/exporting **Profiles**, or designing **Custom live effects** on a laptop away from the desk.

Today `App.tsx` gates the entire `<SideNav>` shell behind `api.dev`, so disconnected visitors can only reach the **Guide** and **Key tester**. Meanwhile, when connected, clicking another sidebar tab silently discards unsaved remaps, lighting edits, or macro edits with zero warning.

## What exists today

| Where | What |
|---|---|
| [src/App.tsx](../src/App.tsx#L335-L425) | Disconnected state shows only welcome screen, `GuideView`, or `testerOnly` mode; `SideNav` renders only when `api.dev` is truthy. |
| [src/ui/BatteryTab.tsx](../src/ui/BatteryTab.tsx#L59) | Returns `null` if `!dev`, even though the history chart, drain table, charging summary, CSV export, and Eco settings all read from `batteryStore` / `ecoStore`. |
| [src/ui/MacrosTab.tsx](../src/ui/MacrosTab.tsx) | Already works without `api.dev` (only **Write macros to keyboard** needs `api.snap && api.dev?.caps.macros`). |
| [src/ui/GameModeTab.tsx](../src/ui/GameModeTab.tsx) | Editing setups only uses `gameModeStore`; only turning Game mode on/off and built-in effect palette swatches need `api.snap`. |
| [src/ui/ProfilesTab.tsx](../src/ui/ProfilesTab.tsx#L33) | Returns `null` if `!snap || !dev`, even though viewing, renaming, duplicating, sharing, importing, and exporting saved profiles only needs `profileStore`. |
| [src/ui/LightingTab.tsx](../src/ui/LightingTab.tsx), [KeymapTab.tsx](../src/ui/KeymapTab.tsx), [DeviceTab.tsx](../src/ui/DeviceTab.tsx) | Local draft state (`dirty`, `changed`, `settingsChanged`) is lost immediately on tab switch. |

## Design

### 1. Offline-capable shell
- Add an **"Explore offline / saved data"** entry on the welcome card (or show the sidebar with a subtle "Connect keyboard to apply changes" banner on offline tabs).
- Mark tabs as offline-capable (`Profiles`, `Game mode`, `Macros`, `Key tester`, `Battery`, plus the Custom designer view in `Live effects`) vs hardware-only (`Lighting`, `Per-key RGB` still works for editing/sharing `localStorage` colours!, `Side lights`, `Device`, `Backup & log` can still inspect/validate backup files).
- In offline-capable tabs, relax `if (!dev) return null;` so browser-stored data renders normally, while hardware actions (**Apply**, **Save to keyboard**, **Refresh**, **Turn on**) stay disabled with a clear tooltip (`Connect your MK75 to save`).

### 2. Unsaved-changes guard
- Add a lightweight dirty-state registry (e.g. a small ref/callback passed from `App.tsx`, or a tiny `dirtyStore`) where active tabs register whether they have unsaved edits (`LightingTab`: `dirty`, `KeymapTab`: `changed.size > 0`, `MacrosTab`: `dirty`, `DeviceTab`: `sleep !== current || settingsChanged`).
- When `openTab(next)` is called while the current tab is dirty, show a clean inline confirmation bar or dialog (`You have unsaved changes on Key mapping. Discard and switch?`) instead of silently dropping work.
- Also attach a `beforeunload` handler while dirty so accidental browser refresh/close warns the user.

## Steps

1. Make `BatteryTab`, `ProfilesTab`, `PerKeyTab`, `GameModeTab`, and `MacrosTab` render cleanly when `api.dev` is `null` (disabling only device I/O buttons).
2. Add offline navigation from the welcome screen in `App.tsx` (with clear indicator on hardware-only tabs).
3. Add the unsaved-changes guard across `LightingTab`, `KeymapTab`, `MacrosTab`, and `DeviceTab`, plus `beforeunload`.
4. Add unit/component checks and verify all tabs in disconnected + connected states.
5. Update `README.md` / `MANUAL.md`.

## Tests

**Unit (vitest):**
- Dirty-guard logic: navigating when clean switches immediately; navigating when dirty prompts; discarding clears dirty state.

**Browser (`npm run dev`, disconnected & simulators):**
- Open app without connecting → inspect Battery history chart, edit a Macro, edit a Game mode setup, paint Per-key colours and copy a share link, view/export Profiles — zero runtime errors.
- Connect simulator → make an unsaved edit on Key mapping → click Lighting → confirm prompt appears; cancel keeps edits, discard switches cleanly.

## Risks

| Risk | Mitigation |
|---|---|
| An offline tab dereferences `api.snap!` or `api.dev!` when disconnected | Audit every tab opened offline with strict TypeScript null checks (no `!` assertions on `dev`/`snap` in render paths). |
| `beforeunload` prompt fires during intentional PWA reload ("Reload" update button) | Clear/bypass the guard inside `pwa.applyUpdate()`. |

## Done when

- Browser-stored tabs are usable offline without a keyboard attached.
- Switching tabs or closing the window with unsaved edits warns the user first.
- All tests and build pass.
- This file and its row in `features/README.md` are deleted when shipped.
