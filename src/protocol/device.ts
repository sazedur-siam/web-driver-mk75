import type { MacroFormat } from './macro';

/**
 * What the UI talks to. Both the wired protocol (Mk75) and the 2.4 GHz / Bluetooth protocol
 * (Mk75Wireless) expose the *wired* data formats (254-byte profile, 1024-byte key matrix,
 * RGB table, per-key planes); the wireless class translates to and from its own layouts.
 */
export interface DeviceCaps {
  /** Macro storage format: 'slots' = CDev916KB 128-byte slots, 'store' = layout B store, false = none. */
  macros: false | MacroFormat;
  /** Effects can use any of the 7 palette colours (wireless always uses colour 1 or colourful). */
  paletteIndex: boolean;
  /** Battery level can be read. */
  battery: boolean;
}

/**
 * How the browser reaches the keyboard. 'receiver' = the 2.4 GHz dongle (3554:FA09), 'bluetooth' = 3554:FA07,
 * 'wireless' = a wireless interface whose product id isn't recognised.
 */
export type Connection = 'usb' | 'receiver' | 'bluetooth' | 'wireless';

/** Names for the UI: `short` for the header pill, `long` for sentences. */
export function connectionLabel(c: Connection): { short: string; long: string } {
  switch (c) {
    case 'usb':
      return { short: 'USB', long: 'USB cable' };
    case 'receiver':
      return { short: '2.4G', long: '2.4 GHz receiver' };
    case 'bluetooth':
      return { short: 'BT', long: 'Bluetooth' };
    default:
      return { short: '2.4G / BT', long: '2.4 GHz / Bluetooth' };
  }
}

/** Battery state from the flags byte of the battery reply: 0x01 on battery, 0x10 charging, 0x11 charged. */
export type BatteryState = 'battery' | 'charging' | 'charged' | 'unknown';

export interface BatteryReading {
  /** 0..100. */
  level: number;
  /** On the cable and not yet reported as charged (keys stay dark meanwhile). */
  charging: boolean;
  state: BatteryState;
  /** The raw flags byte, kept for diagnostics. */
  flags: number;
}

/** Decode the [percent, flags] battery reply; null when the percent isn't a percentage (unknown reply). */
export function decodeBattery(percent: number, flags: number): BatteryReading | null {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return null;
  const hi = flags & 0xf0;
  const lo = flags & 0x0f;
  const state: BatteryState = hi === 0 && lo === 1 ? 'battery' : hi !== 0 && lo === 0 ? 'charging' : hi !== 0 && lo === 1 ? 'charged' : 'unknown';
  return { level: percent, charging: hi !== 0 && lo === 0, state, flags };
}

/** Config-block settings the wired 254-byte profile has no field for (layout B boards only). */
export interface KeyboardSettings {
  /** Debounce level 0..4 (layout B byte 0x03; the official app shows level + 1). */
  debounce: number;
  /** Knob mode (byte 0x1A): 0 = media (volume), 1 = lighting (brightness / effect). */
  knob: number;
}

/**
 * The side light bars (layout B config block; found with the side-light probe on a real IC2481 MK75, 2026-11-28).
 * The keyboard stores a brightness or speed change from its shortcuts only at the next mode or colour change.
 */
export interface SideLights {
  /** Byte 0x12: 0 off, 1 flow, 2 neon, 3 steady, 4 breathe (the Fn + Right Shift cycle). */
  mode: number;
  /** Byte 0x13: 0 red, 1 green, 2 blue, 3 yellow, 4 purple, 5 cyan, 6 white (Fn + /); shows in steady and breathe. */
  colour: number;
  /** Byte 0x14: brightness level 0..4 (Fn + Right Alt). */
  brightness: number;
  /** Byte 0x15: speed level 0..4 (Fn + Right Ctrl). */
  speed: number;
}

/** Where each side-light field lives in the layout B LED block, and how many values it has. */
export const SIDE_LIGHT_FIELDS: Record<keyof SideLights, { at: number; count: number }> = {
  mode: { at: 0x12, count: 5 },
  colour: { at: 0x13, count: 7 },
  brightness: { at: 0x14, count: 5 },
  speed: { at: 0x15, count: 5 },
};

export interface Mk75Device {
  readonly kind: 'wired' | 'wireless';
  /** USB cable, 2.4 GHz receiver or Bluetooth (kind alone can't tell the last two apart). */
  readonly connection: Connection;
  readonly transport: { readonly name: string; close(): Promise<void> };
  readonly caps: DeviceCaps;
  readonly simulated?: boolean;
  readProfile(): Promise<Uint8Array>;
  writeProfile(p: Uint8Array): Promise<void>;
  readKeyMatrix(): Promise<Uint8Array>;
  writeKeyMatrix(m: Uint8Array): Promise<void>;
  /** Throws if writeKeyMatrix(m) would; call it before writing macro pages (layout B boards only). */
  checkKeyMatrix?(m: Uint8Array): Promise<void>;
  readRgbTable(): Promise<Uint8Array>;
  writeRgbTable(t: Uint8Array): Promise<void>;
  writeLedMatrix(buf: Uint8Array): Promise<void>;
  writeMacroPages(pages: { sub: number; data: Uint8Array }[]): Promise<void>;
  /** Wired model id (6 bytes) or null. */
  checkModel(): Promise<Uint8Array | null>;
  readonly canStream: boolean;
  /** Send a live frame. Resolves false when it was skipped because the keyboard already shows it (liveGate.ts). */
  sendLiveFrame(rgb: Uint8Array): Promise<boolean>;
  readBattery?(): Promise<BatteryReading | null>;
  readSettings?(): Promise<KeyboardSettings>;
  /** Keymap layer 1 (Fn held), wired view like readKeyMatrix. Layout B boards only. */
  readFnLayer?(): Promise<Uint8Array>;
  writeFnLayer?(m: Uint8Array): Promise<void>;
  writeSettings?(s: Partial<KeyboardSettings>): Promise<void>;
  /** Side light bars (layout B boards only). Writes change only the given fields' bytes. */
  readSideLights?(): Promise<SideLights>;
  writeSideLights?(s: Partial<SideLights>): Promise<void>;
  /**
   * Every readable layout B block, raw, as the keyboard holds it: `led` (128-byte config: LED profile, debounce,
   * knob ...), `palette`, `keymap 0`..`keymap 3`. Read-only, for diagnostics such as the side-light probe.
   */
  readRawBlocks?(): Promise<Record<string, Uint8Array>>;
  /** Read only the raw 128-byte layout-B `led` block without touching adapter caches. */
  readLedBlock?(): Promise<Uint8Array>;
  /**
   * Input reports the keyboard sends unasked on its vendor interface (diagnostics). Returns the unsubscribe
   * function, or null where the connection can't tell them apart from protocol replies (2.4 GHz, Bluetooth).
   */
  onRawInput?(cb: (reportId: number, data: Uint8Array) => void): (() => void) | null;
}
