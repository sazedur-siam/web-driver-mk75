/**
 * Eco mode: automatic power saving when the keyboard battery runs low, using the same "record what changed, undo it
 * safely" model as Game mode. Pure: no React, no storage, no WebHID.
 */
import { onCable } from './batteryStats';
import { ALLOWED_PROFILE_BYTES, diffBytes, isByte, P_SLEEP, profileUndoGroups, restoreByteGroups, type ByteChange } from './byteRecord';
import { SIDE_LIGHT_FIELDS, type BatteryReading, type Connection, type SideLights } from './device';
import { CUSTOM_MODE_INDEX, LED_MODES, LEVELS, parseProfile, patchProfile, PER_MODE_SLOTS } from './lighting';

export type EcoLights = { kind: 'keep' } | { kind: 'dim'; level: number } | { kind: 'off' };
export type EcoLive = 'keep' | 'throttle' | 'pause';

/** Sleep codes Eco mode offers (units of 30 s, matching DeviceTab.tsx). */
export const ECO_SLEEP_OPTIONS: { label: string; code: number }[] = [
  { label: '30 seconds', code: 1 },
  { label: '1 minute', code: 2 },
  { label: '2 minutes', code: 4 },
  { label: '3 minutes', code: 6 },
  { label: '5 minutes', code: 10 },
];
const VALID_SLEEP_CODES = new Set([1, 2, 3, 4, 6, 8, 10, 20, 30, 40]);
const SLEEP_NEVER = 0xff;
const OFF_MODE_INDEX = LED_MODES.findIndex((m) => m.hw === 0);

export interface EcoSettings {
  v: 1;
  enabled: boolean;
  /** Turn on at or below this battery percentage (10..50). */
  threshold: number;
  /** Turn off when charging or at/above this percentage (> threshold, <= 100). */
  restoreAbove: number;
  backlight: EcoLights;
  sideLights: EcoLights;
  /** Target sleep code (seconds / 30), or null to leave the sleep timer alone. */
  sleepCode: number | null;
  live: EcoLive;
}

export interface SideLightChange {
  field: keyof SideLights;
  before: number;
  after: number;
}

export interface EcoRecord {
  since: string;
  /** Battery level (%) that triggered eco mode. */
  level: number;
  profile: ByteChange[];
  sideLights: SideLightChange[];
  /** True when Game mode was active, so profile changes wait until Game mode turns off. */
  deferred: boolean;
}

export interface EcoState {
  active: EcoRecord | null;
  snoozedUntilCharge: boolean;
}

export function defaultEcoSettings(): EcoSettings {
  return {
    v: 1,
    enabled: false,
    threshold: 20,
    restoreAbove: 30,
    backlight: { kind: 'dim', level: 1 },
    sideLights: { kind: 'off' },
    sleepCode: 4,
    live: 'throttle',
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Decision

export type EcoAction = 'turn-on' | 'turn-off' | 'apply-deferred' | 'none';

export function ecoDecision(
  s: EcoSettings,
  st: EcoState,
  r: Pick<BatteryReading, 'level' | 'state'>,
  ctx: { connection: Connection; gameModeOn: boolean },
): EcoAction {
  if (r.state === 'unknown') return 'none';
  const cable = onCable(r);
  if (st.active) {
    if (!s.enabled || cable || ctx.connection === 'usb' || r.level >= s.restoreAbove) return 'turn-off';
    if (st.active.deferred && !ctx.gameModeOn) return 'apply-deferred';
    return 'none';
  }
  if (!s.enabled || cable || ctx.connection === 'usb' || st.snoozedUntilCharge) return 'none';
  return r.level <= s.threshold ? 'turn-on' : 'none';
}

// ---------------------------------------------------------------------------------------------------------------
// Planning

export interface PlanEcoProfileOn {
  profile: Uint8Array;
  changes: ByteChange[];
  notes: string[];
}

/** Plan profile changes (backlight + sleep timer). Never brightens lights or lengthens sleep. */
export function planEcoProfileOn(profile: Uint8Array, s: EcoSettings): PlanEcoProfileOn {
  let p: Uint8Array = new Uint8Array(profile);
  const notes: string[] = [];

  if (s.backlight.kind === 'off' && OFF_MODE_INDEX >= 0) {
    const st = parseProfile(p);
    if (st.activeIndex === OFF_MODE_INDEX) notes.push('The backlight was already off');
    else p = patchProfile(p, { ...st, activeIndex: OFF_MODE_INDEX });
  } else if (s.backlight.kind === 'dim') {
    const st = parseProfile(p);
    const mode = LED_MODES[st.activeIndex];
    if (!mode || st.activeIndex === CUSTOM_MODE_INDEX || !mode.brightness || st.activeIndex >= PER_MODE_SLOTS) {
      notes.push(`${mode?.name ?? 'The current effect'} has no brightness level to dim, so it was left as it is`);
    } else if (st.perMode[st.activeIndex].brightness <= s.backlight.level) {
      notes.push(`The backlight was already at or below level ${s.backlight.level}`);
    } else {
      st.perMode[st.activeIndex] = { ...st.perMode[st.activeIndex], brightness: s.backlight.level };
      p = patchProfile(p, st);
    }
  }

  if (s.sleepCode !== null) {
    const cur = p[P_SLEEP];
    // 0xFF = Never (longest); otherwise code = seconds / 30, so larger codes mean longer sleep.
    if (cur === SLEEP_NEVER || cur > s.sleepCode) p[P_SLEEP] = s.sleepCode;
    else notes.push('The sleep timer was already as short or shorter');
  }

  return { profile: p, changes: diffBytes(profile, p), notes };
}

export interface PlanEcoSideLightsOn {
  patch: Partial<SideLights>;
  changes: SideLightChange[];
  notes: string[];
}

/** Plan side-light changes. Writes at most one field so the keyboard blinks at most once. */
export function planEcoSideLightsOn(cur: SideLights, s: EcoSettings): PlanEcoSideLightsOn {
  if (s.sideLights.kind === 'off') {
    if (cur.mode === 0) return { patch: {}, changes: [], notes: ['The side lights were already off'] };
    return { patch: { mode: 0 }, changes: [{ field: 'mode', before: cur.mode, after: 0 }], notes: [] };
  }
  if (s.sideLights.kind === 'dim') {
    if (cur.mode === 0) return { patch: {}, changes: [], notes: ['The side lights were already off'] };
    if (cur.brightness <= s.sideLights.level) return { patch: {}, changes: [], notes: [`The side lights were already at or below level ${s.sideLights.level + 1}`] };
    return {
      patch: { brightness: s.sideLights.level },
      changes: [{ field: 'brightness', before: cur.brightness, after: s.sideLights.level }],
      notes: [],
    };
  }
  return { patch: {}, changes: [], notes: [] };
}

export interface PlanEcoOff {
  profile: Uint8Array;
  sideLights: Partial<SideLights>;
  restored: number;
  leftAsIs: string[];
}

function assertEcoRecord(r: EcoRecord) {
  for (const b of r.profile) if (!ALLOWED_PROFILE_BYTES.has(b.at)) throw new Error(`Eco record names a profile byte it never changes (0x${b.at.toString(16)})`);
  for (const s of r.sideLights) {
    const spec = SIDE_LIGHT_FIELDS[s.field];
    if (!spec || s.before < 0 || s.before >= spec.count || s.after < 0 || s.after >= spec.count) {
      throw new Error(`Eco record names an invalid side-light change (${String(s.field)})`);
    }
  }
}

/** Undo an EcoRecord. Restores sleep, lighting and side-light fields independently, only where eco's values still hold. */
export function planEcoOff(profile: Uint8Array, curSide: SideLights | null, r: EcoRecord): PlanEcoOff {
  assertEcoRecord(r);
  const prof = restoreByteGroups(profile, profileUndoGroups(r.profile), 'eco mode');
  let restored = prof.restored;
  const leftAsIs = [...prof.leftAsIs];
  const sideLights: Partial<SideLights> = {};
  if (r.sideLights.length) {
    if (!curSide) {
      leftAsIs.push("This connection can't control the side lights, so they couldn't be restored");
    } else {
      for (const c of r.sideLights) {
        if (curSide[c.field] === c.after) {
          sideLights[c.field] = c.before;
          restored++;
        } else {
          leftAsIs.push(`The side-light ${c.field} was changed after eco mode started, so it was left as it is`);
        }
      }
    }
  }
  return { profile: prof.bytes, sideLights, restored, leftAsIs };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation & summary

const isLevel = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < LEVELS;

function parseLights(v: unknown): EcoLights | null {
  const l = v as EcoLights;
  if (!l || typeof l !== 'object') return null;
  if (l.kind === 'keep') return { kind: 'keep' };
  if (l.kind === 'off') return { kind: 'off' };
  if (l.kind === 'dim' && isLevel(l.level)) return { kind: 'dim', level: l.level };
  return null;
}

export function parseEcoSettings(v: unknown): EcoSettings | null {
  const s = v as EcoSettings;
  if (!s || typeof s !== 'object' || s.v !== 1 || typeof s.enabled !== 'boolean') return null;
  if (!Number.isInteger(s.threshold) || s.threshold < 10 || s.threshold > 50) return null;
  if (!Number.isInteger(s.restoreAbove) || s.restoreAbove <= s.threshold || s.restoreAbove > 100) return null;
  const backlight = parseLights(s.backlight);
  const sideLights = parseLights(s.sideLights);
  if (!backlight || !sideLights) return null;
  if (s.sleepCode !== null && (!Number.isInteger(s.sleepCode) || !VALID_SLEEP_CODES.has(s.sleepCode))) return null;
  if (s.live !== 'keep' && s.live !== 'throttle' && s.live !== 'pause') return null;
  return {
    v: 1,
    enabled: s.enabled,
    threshold: s.threshold,
    restoreAbove: s.restoreAbove,
    backlight,
    sideLights,
    sleepCode: s.sleepCode,
    live: s.live,
  };
}

export function parseEcoRecord(v: unknown): EcoRecord | null {
  const r = v as EcoRecord;
  if (!r || typeof r !== 'object' || typeof r.since !== 'string' || typeof r.deferred !== 'boolean') return null;
  if (!Number.isInteger(r.level) || r.level < 0 || r.level > 100) return null;
  if (!Array.isArray(r.profile) || !Array.isArray(r.sideLights)) return null;
  if (!r.profile.every((b) => b && Number.isInteger(b.at) && isByte(b.before) && isByte(b.after))) return null;
  if (
    !r.sideLights.every(
      (c) => c && typeof c.field === 'string' && c.field in SIDE_LIGHT_FIELDS && Number.isInteger(c.before) && Number.isInteger(c.after),
    )
  )
    return null;
  try {
    assertEcoRecord(r);
  } catch {
    return null;
  }
  return {
    since: r.since,
    level: r.level,
    profile: r.profile.map((b) => ({ ...b })),
    sideLights: r.sideLights.map((c) => ({ ...c })),
    deferred: r.deferred,
  };
}

/** Human-readable one-line summary of what eco mode will do. */
export function describeEcoSettings(s: EcoSettings): string {
  const sleepLabel = s.sleepCode === null ? null : (ECO_SLEEP_OPTIONS.find((o) => o.code === s.sleepCode)?.label ?? `${(s.sleepCode * 30) / 60} min`);
  const parts = [
    s.backlight.kind === 'off' ? 'turn off the backlight' : s.backlight.kind === 'dim' ? `dim the backlight to level ${s.backlight.level}` : null,
    s.sideLights.kind === 'off' ? 'turn off the side lights' : s.sideLights.kind === 'dim' ? `dim the side lights to ${s.sideLights.level + 1} of 5` : null,
    sleepLabel ? `sleep after ${sleepLabel}` : null,
    s.live === 'pause' ? 'pause live effects' : s.live === 'throttle' ? 'slow live effects' : null,
  ].filter(Boolean);
  if (!parts.length) return 'No power-saving actions selected yet.';
  return `At or below ${s.threshold}%: ${parts.join(', ')}. Back to normal when charging or at ${s.restoreAbove}%.`;
}
