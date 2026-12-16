# Feature backlog: Lingbao MK75 web driver

Planning notes for the remaining features (not built yet). When a feature ships, its file is removed.
Reverse-engineering specs and emulation scripts that these plans rely on are in `reverse-engineering/`.

Live app: https://lingbao-mk75-web.vercel.app/ · Repo: https://github.com/sazedur-siam/web-driver-mk75

## Index

New plans go here as `NN-short-name.md` with a row in the table below, ordered by priority and dependencies. The hardware
checks still open are in `TESTING.md`.

Table columns: # · Feature · Group · Priority · Effort · Needs hardware?. Effort: S ≈ 1 day or less, M ≈ 2–4 days. "Verify only" = buildable now, but confirm on a real MK75.

| # | Feature | Group | Priority | Effort | Needs hardware? |
|---|---|---|---|---|---|
| [01](01-connection-and-protocol-reliability.md) | Connection & protocol reliability hardening: device-scoped HID disconnect, wireless checksum validation, safe `run()` lock, UI fixes | Protocol / Reliability | P0 | S | Verify only |
| [02](02-persistent-live-effects.md) | Keep live effects running across tabs with a global `liveStore` and header Stop pill | Live effects | P0 | M | Verify only |
| [03](03-complete-backups-and-profiles.md) | Complete backups & profiles: include Fn layer, debounce/knob settings, and per-key colours | Keyboard / Profiles | P1 | M | Verify only |
| [04](04-readback-perkey-and-macros.md) | Read back per-key colours (`0x86`/`0x42`) and macro store (`0x85`/`0x43`) on Layout B boards | Protocol / Layout B | P1 | M | Yes |
| [05](05-macro-editor-and-store-limits.md) | Macro editor upgrades (insert, reorder, bulk delays, duplicate, import/export), accurate Layout B store limits, draft keymap assignments | Keys / Macros | P1 | M | Verify only |
| [06](06-offline-workspace-and-unsaved-guard.md) | Offline workspace for browser-stored tabs and unsaved-changes guard across tabs | App / UX | P1 | S | No |
| [07](07-perkey-brush-and-visual-previews.md) | Per-key direct-paint brush mode, animated side-light preview, clickable knob, keymap diff summary | Lighting / UX | P2 | S | No |
| [08](08-tap-hold-and-mouse-extras.md) | Layout B Tap/Hold layer (layer 3) + threshold (`0x16`) and extra mouse actions (scroll, double/triple click) | Protocol / Keys | P2 | M | Yes |
| [09](09-desktop-tray-and-app-switching.md) | Desktop tray app: per-app profile/Game mode switching, rich tray menu + battery tooltip, live auto-resume (needs 02), smarter HID selection | Desktop app | P2 | M | Verify only |

## Not possible in a browser (don't plan these)

- Per-app profiles: a web page can't see which application is focused.
- System audio without user sharing: music sync always needs a shared tab/system audio.
- Running when the tab is closed: live effects stop with the page.
- Firmware version: only in the USB descriptor, which WebHID doesn't expose.
- Firmware updates: possible in principle, too risky from a browser.

## Shared conventions

- Device I/O goes through `Mk75Device` (`src/protocol/device.ts`); never talk to WebHID from UI code.
- Read-modify-write only; never write bytes we don't understand.
- New protocol code gets unit tests against the simulators (`src/protocol/mock.ts`, `wireless/mockWireless.ts`).
- Browser-only state (profiles, macros, presets) is versioned JSON in `localStorage` and included in backups.
