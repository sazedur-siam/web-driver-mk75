/**
 * Game mode: a set of changes on top of whatever is on the keyboard, recorded so that turning it off puts back
 * exactly what it changed and nothing else.
 *
 * The user keeps several named setups ("Shooter", "MOBA"…). A setup says which keys to disable or remap, whether
 * the keyboard should stay awake, and what the lighting does (keep it, light chosen keys in colour groups, or switch
 * to a built-in effect).
 *
 * It only uses writes the app already makes (key matrix, lighting profile, per-key colours). Keys go through the
 * redirect-aware setKeyCode; effect switches go through patchProfile like the Lighting tab. The firmware's own Win
 * lock (Fn + LWin) is separate and keeps working.
 */
import { MK75_KEYS } from '../device/mk75Layout';
import { decodeAction, describeAction, getKeyCode, setKeyCode } from './keycodes';
import { CUSTOM_MODE_INDEX, LED_MODES, LEVELS, PALETTE_SIZE, parseProfile, patchProfile, PER_MODE_SLOTS, type RGB } from './lighting';

/** One key rule: `code` is the wired key code to put on the key while gaming; 0 disables it. */
export interface GameKeyRule {
  index: number;
  code: number;
}

/** Keys lit in one colour while gaming. */
export interface LightZone {
  color: RGB;
  keys: number[];
}

export type GameLighting =
  | { kind: 'keep' }
  /** Self-define with these colour groups; every other key takes `rest`. Later groups win on overlap. */
  | { kind: 'zones'; rest: RGB; zones: LightZone[] }
  /** A built-in effect (LED_MODES index) with its settings. */
  | { kind: 'effect'; mode: number; brightness: number; speed: number; colorful: boolean; colorIndex: number };

export interface GameSetup {
  id: string;
  name: string;
  keys: GameKeyRule[];
  /** Sleep timer off while gaming (matters most on 2.4 GHz / Bluetooth). */
  neverSleep: boolean;
  lighting: GameLighting;
}

/** Every setup the user keeps, and the one the header toggle uses. */
export interface GameModeSettings {
  setups: GameSetup[];
  selected: string;
}

export interface KeyChange {
  index: number;
  before: number;
  after: number;
}
export interface ByteChange {
  at: number;
  before: number;
  after: number;
}

/** What game mode changed, with both values, so undo can tell whether the user changed something since. */
export interface GameModeRecord {
  since: string;
  keys: KeyChange[];
  profile: ByteChange[];
  /** Game mode colours were written to the per-key memory (it can't be read back). */
  perKeyWritten: boolean;
}

/** Profile sleep byte: 0xFF = never (lighting.ts header). */
export const P_SLEEP = 0x11;
const SLEEP_NEVER = 0xff;
const DISABLED = 0;
/** The Fn key's code: the firmware handles it, never write it (CLAUDE.md rule 3). */
const FN_CODE = 0x00000020;
/** Most setups and rules a stored value may hold (a damaged or hostile value can't make the page crawl). */
export const MAX_SETUPS = 20;
const MAX_NAME = 40;

const keyIndex = (label: string) => MK75_KEYS.find((k) => k.label === label)?.index;
const byLabel = (labels: string[]) => labels.map(keyIndex).filter((i): i is number => i !== undefined);
export const GAME_KEYS = { win: keyIndex('LWin'), caps: keyIndex('CapsLock') };
const FN_INDEX = MK75_KEYS.find((k) => k.vk === 0xfa)?.index;

/** Keys game mode may change: every key on the board except Fn (the knob isn't a key). */
export function isGameKey(index: number) {
  return index !== FN_INDEX && MK75_KEYS.some((k) => k.index === index);
}

/**
 * Codes game mode may put on a key: disabled, a keyboard key (with or without modifiers), a modifier, or a media
 * key. Mouse buttons and macros are left to the Key mapping tab: mouse cells are type 07, which layout-B boards
 * treat as device functions and refuse to change back, and macros need the macro storage rewritten.
 */
export function isGameCode(code: number) {
  if (!Number.isInteger(code) || code < 0 || code > 0xffffffff) return false;
  const a = decodeAction(code);
  return a.kind === 'disabled' || (a.kind === 'key' && a.usage > 0) || a.kind === 'modifier' || a.kind === 'consumer';
}

/** Effects a setup may switch to: the visible ones except Self-define (that's the colour-groups option). */
export const GAME_EFFECTS = LED_MODES.filter((m) => !m.hidden && m.index !== CUSTOM_MODE_INDEX);

/** Profile bytes game mode may touch: the sleep byte and what patchProfile writes for a mode switch. */
const ALLOWED_BYTES = new Set<number>([P_SLEEP, 0x04, 0x05, 0x06, 0x14, 0x15]);
for (let i = 0; i < PER_MODE_SLOTS * 2; i++) ALLOWED_BYTES.add(0x16 + i);

const label = (index: number) => MK75_KEYS.find((k) => k.index === index)?.label ?? `key ${index}`;
const NICE: Record<string, string> = {
  LWin: 'Win', CapsLock: 'Caps Lock', FN: 'Fn', LAlt: 'Left Alt', RAlt: 'Right Alt', LCtrl: 'Left Ctrl', RCtrl: 'Right Ctrl',
  LShift: 'Left Shift', RShift: 'Right Shift', PgUp: 'Page Up', PgDn: 'Page Down',
};
export const keyName = (index: number) => NICE[label(index)] ?? label(index);

/** What a rule does, for lists: "off" or the new key. */
export const describeCode = (code: number) => (code === DISABLED ? 'off' : describeAction(decodeAction(code)));

/** A key game mode must not touch: the Fn key, device functions (07) and the Fn type (0D) are firmware's. */
function untouchable(code: number) {
  return code === FN_CODE || [0x07, 0x0d].includes(code & 0xff);
}

function diffBytes(before: Uint8Array, after: Uint8Array): ByteChange[] {
  const out: ByteChange[] = [];
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) out.push({ at: i, before: before[i], after: after[i] });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Templates

/** The colour groups of the "WASD gamer" gallery preset. */
export const WASD_LIGHTING: GameLighting = {
  kind: 'zones',
  rest: [0, 20, 60],
  zones: [
    { color: [255, 0, 0], keys: byLabel(['W', 'A', 'S', 'D', 'Up', 'Down', 'Left', 'Right']) },
    { color: [255, 140, 0], keys: byLabel(['Q', 'E', 'R', 'F', 'LShift', 'Space', 'LCtrl']) },
    { color: [255, 255, 255], keys: byLabel(['1', '2', '3', '4', '5']) },
  ],
};

const off = (labels: string[]): GameKeyRule[] => byLabel(labels).map((index) => ({ index, code: DISABLED }));

export interface GameTemplate {
  name: string;
  hint: string;
  make: () => Omit<GameSetup, 'id'>;
}

export const GAME_TEMPLATES: GameTemplate[] = [
  {
    name: 'Basic',
    hint: 'Win and Caps Lock off, nothing else',
    make: () => ({ name: 'Basic', keys: off(['LWin', 'CapsLock']), neverSleep: false, lighting: { kind: 'keep' } }),
  },
  {
    name: 'Shooter',
    hint: 'Win and Caps Lock off, WASD lit, never sleeps',
    make: () => ({ name: 'Shooter', keys: off(['LWin', 'CapsLock']), neverSleep: true, lighting: structuredClone(WASD_LIGHTING) }),
  },
  {
    name: 'MOBA / RTS',
    hint: 'Win off, ability and item keys lit, never sleeps',
    make: () => ({
      name: 'MOBA / RTS',
      keys: off(['LWin']),
      neverSleep: true,
      lighting: {
        kind: 'zones',
        rest: [10, 10, 30],
        zones: [
          { color: [0, 200, 255], keys: byLabel(['Q', 'W', 'E', 'R']) },
          { color: [255, 160, 0], keys: byLabel(['D', 'F']) },
          { color: [255, 255, 255], keys: byLabel(['1', '2', '3', '4', '5', '6']) },
        ],
      },
    }),
  },
  {
    name: 'Lights off',
    hint: 'Win off and all lighting off, for dark rooms',
    make: () => ({
      name: 'Lights off',
      keys: off(['LWin']),
      neverSleep: false,
      lighting: { kind: 'effect', mode: LED_MODES.findIndex((m) => m.hw === 0), brightness: 0, speed: 0, colorful: false, colorIndex: 0 },
    }),
  },
  {
    name: 'Blank',
    hint: 'Changes nothing until you add rules',
    make: () => ({ name: 'My setup', keys: [], neverSleep: false, lighting: { kind: 'keep' } }),
  },
];

export const newId = () => Math.random().toString(36).slice(2, 10);

export function setupFromTemplate(t: GameTemplate, id = newId()): GameSetup {
  return { id, ...t.make() };
}

/** First run: the old fixed game mode (Win and Caps Lock off), as one setup. */
export function defaultSettings(): GameModeSettings {
  const s = setupFromTemplate(GAME_TEMPLATES[0], 'default');
  return { setups: [s], selected: s.id };
}

/** Per-key colours for a colour-groups lighting, keyed by LED (= key) index. */
export function zoneColours(l: Extract<GameLighting, { kind: 'zones' }>): Map<number, RGB> {
  const m = new Map<number, RGB>(MK75_KEYS.map((k) => [k.index, l.rest]));
  for (const z of l.zones) for (const k of z.keys) if (m.has(k)) m.set(k, z.color);
  return m;
}

// ---------------------------------------------------------------------------------------------------------------
// Planning

export interface PlanOn {
  matrix: Uint8Array;
  profile: Uint8Array;
  record: GameModeRecord;
  /** Human-readable reasons for rules that changed nothing. */
  skipped: string[];
}

export function planGameModeOn(matrix: Uint8Array, profile: Uint8Array, s: GameSetup, now = new Date()): PlanOn {
  let m = matrix;
  const keys: KeyChange[] = [];
  const skipped: string[] = [];
  const seen = new Set<number>();
  for (const rule of s.keys) {
    if (seen.has(rule.index)) continue;
    seen.add(rule.index);
    const name = keyName(rule.index);
    if (!isGameKey(rule.index)) {
      skipped.push(`${name} can't be changed by game mode`);
      continue;
    }
    if (!isGameCode(rule.code)) {
      skipped.push(`${name} has a rule game mode can't apply`);
      continue;
    }
    const before = getKeyCode(m, rule.index);
    if (untouchable(before)) skipped.push(`${name} holds a keyboard function and was left alone`);
    else if (before === rule.code) skipped.push(rule.code === DISABLED ? `${name} was already disabled` : `${name} was already ${describeCode(rule.code)}`);
    else {
      m = setKeyCode(m, rule.index, rule.code);
      keys.push({ index: rule.index, before, after: rule.code });
    }
  }
  let p: Uint8Array = new Uint8Array(profile);
  if (s.neverSleep) {
    if (p[P_SLEEP] === SLEEP_NEVER) skipped.push('The sleep timer was already off');
    else p[P_SLEEP] = SLEEP_NEVER;
  }
  let perKeyWritten = false;
  const l = s.lighting;
  if (l.kind === 'zones') {
    p = patchProfile(p, { ...parseProfile(p), activeIndex: CUSTOM_MODE_INDEX });
    perKeyWritten = true;
  } else if (l.kind === 'effect' && GAME_EFFECTS.some((e) => e.index === l.mode)) {
    const state = parseProfile(p);
    const mode = LED_MODES[l.mode];
    if (l.mode < PER_MODE_SLOTS)
      state.perMode[l.mode] = {
        speed: mode.speed ? l.speed : state.perMode[l.mode].speed,
        brightness: mode.brightness ? l.brightness : state.perMode[l.mode].brightness,
        colorful: mode.random && l.colorful,
        colorIndex: mode.color ? l.colorIndex : state.perMode[l.mode].colorIndex,
      };
    p = patchProfile(p, { ...state, activeIndex: l.mode });
  }
  return { matrix: m, profile: p, record: { since: now.toISOString(), keys, profile: diffBytes(profile, p), perKeyWritten }, skipped };
}

export interface PlanOff {
  matrix: Uint8Array;
  profile: Uint8Array;
  restored: number;
  /** Human-readable notes for changes left as they are because something changed them since. */
  leftAsIs: string[];
}

/** Undo a record. Throws on a record that names anything game mode never touches (a damaged saved value). */
export function planGameModeOff(matrix: Uint8Array, profile: Uint8Array, r: GameModeRecord): PlanOff {
  assertRecord(r);
  let m = matrix;
  const p = new Uint8Array(profile);
  let restored = 0;
  const leftAsIs: string[] = [];
  for (const k of r.keys) {
    if (getKeyCode(m, k.index) === k.after) {
      m = setKeyCode(m, k.index, k.before);
      restored++;
    } else leftAsIs.push(`${keyName(k.index)} was changed after game mode started, so it was left as it is`);
  }
  // The sleep timer and the lighting bytes are restored independently, each only if all its bytes are still
  // game mode's: restoring half of a lighting change would leave a mixed effect.
  const groups: [string, ByteChange[]][] = [
    ['sleep timer', r.profile.filter((b) => b.at === P_SLEEP)],
    ['lighting', r.profile.filter((b) => b.at !== P_SLEEP)],
  ];
  for (const [name, bytes] of groups) {
    if (!bytes.length) continue;
    if (bytes.some((b) => p[b.at] !== b.after)) {
      leftAsIs.push(`The ${name} was changed after game mode started, so it was left as it is`);
      continue;
    }
    for (const b of bytes) p[b.at] = b.before;
    restored++;
  }
  return { matrix: m, profile: p, restored, leftAsIs };
}

export type GameModeStatus = 'on' | 'partial' | 'off';

/** Compare a record with the keyboard: all of its changes still there, some, or none. */
export function gameModeStatus(r: GameModeRecord | null, matrix: Uint8Array | undefined, profile: Uint8Array | undefined): GameModeStatus {
  if (!r || !matrix || !profile) return 'off';
  const checks = [...r.keys.map((k) => getKeyCode(matrix, k.index) === k.after), ...r.profile.map((b) => profile[b.at] === b.after)];
  if (!checks.length) return r.perKeyWritten ? 'on' : 'off';
  const hits = checks.filter(Boolean).length;
  // Per-key pages cannot be read back. Known changes going away do not prove the zones were restored.
  return hits === checks.length ? 'on' : hits || r.perKeyWritten ? 'partial' : 'off';
}

// ---------------------------------------------------------------------------------------------------------------
// Validation of stored values

const isByte = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xff;
const isU32 = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff;
const isLevel = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < LEVELS;
const isRgb = (v: unknown): v is RGB => Array.isArray(v) && v.length === 3 && v.every(isByte);

function assertRecord(r: GameModeRecord) {
  for (const k of r.keys)
    if (!isGameKey(k.index) || untouchable(k.before) || !isGameCode(k.after)) throw new Error(`Game mode record names a key change it never makes (${k.index})`);
  for (const b of r.profile) if (!ALLOWED_BYTES.has(b.at)) throw new Error(`Game mode record names a lighting byte it never changes (0x${b.at.toString(16)})`);
}

/** Validate a stored record; null if it's damaged or names anything game mode never touches. */
export function parseRecord(v: unknown): GameModeRecord | null {
  const r = v as GameModeRecord;
  if (!r || typeof r !== 'object' || typeof r.since !== 'string' || !Array.isArray(r.keys) || !Array.isArray(r.profile) || typeof r.perKeyWritten !== 'boolean') return null;
  if (!r.keys.every((k) => k && Number.isInteger(k.index) && isU32(k.before) && isU32(k.after))) return null;
  if (!r.profile.every((b) => b && Number.isInteger(b.at) && isByte(b.before) && isByte(b.after))) return null;
  try {
    assertRecord(r);
  } catch {
    return null;
  }
  return { since: r.since, keys: r.keys.map((k) => ({ ...k })), profile: r.profile.map((b) => ({ ...b })), perKeyWritten: r.perKeyWritten };
}

function parseLighting(v: unknown): GameLighting | null {
  const l = v as GameLighting;
  if (!l || typeof l !== 'object') return null;
  if (l.kind === 'keep') return { kind: 'keep' };
  if (l.kind === 'zones') {
    if (!isRgb(l.rest) || !Array.isArray(l.zones) || l.zones.length > 16) return null;
    const zones: LightZone[] = [];
    for (const z of l.zones) {
      if (!z || !isRgb(z.color) || !Array.isArray(z.keys) || !z.keys.every((k) => MK75_KEYS.some((d) => d.index === k))) return null;
      zones.push({ color: [...z.color] as RGB, keys: [...new Set(z.keys)] });
    }
    return { kind: 'zones', rest: [...l.rest] as RGB, zones };
  }
  if (l.kind === 'effect') {
    if (!GAME_EFFECTS.some((e) => e.index === l.mode) || !isLevel(l.brightness) || !isLevel(l.speed) || typeof l.colorful !== 'boolean') return null;
    if (!Number.isInteger(l.colorIndex) || l.colorIndex < 0 || l.colorIndex >= PALETTE_SIZE) return null;
    return { kind: 'effect', mode: l.mode, brightness: l.brightness, speed: l.speed, colorful: l.colorful, colorIndex: l.colorIndex };
  }
  return null;
}

/** Validate one stored setup; null if damaged. */
export function parseSetup(v: unknown): GameSetup | null {
  const s = v as GameSetup;
  if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !s.id || typeof s.name !== 'string' || typeof s.neverSleep !== 'boolean') return null;
  if (!Array.isArray(s.keys) || s.keys.length > MK75_KEYS.length) return null;
  if (!s.keys.every((k) => k && isGameKey(k.index) && isGameCode(k.code))) return null;
  const lighting = parseLighting(s.lighting);
  if (!lighting) return null;
  const keys = [...new Map(s.keys.map((k) => [k.index, { index: k.index, code: k.code >>> 0 }])).values()];
  return { id: s.id.slice(0, 32), name: s.name.slice(0, MAX_NAME), keys, neverSleep: s.neverSleep, lighting };
}

/** The fixed options of the first game mode (before setups), still found in old browsers and backups. */
interface LegacyOptions {
  disableWin: boolean;
  disableCaps: boolean;
  neverSleep: boolean;
  lighting: 'keep' | 'wasd';
}

function fromLegacy(o: LegacyOptions): GameModeSettings | null {
  if (typeof o.disableWin !== 'boolean' || typeof o.disableCaps !== 'boolean' || typeof o.neverSleep !== 'boolean') return null;
  if (o.lighting !== 'keep' && o.lighting !== 'wasd') return null;
  const s: GameSetup = {
    id: 'default',
    name: 'My setup',
    keys: off([...(o.disableWin ? ['LWin'] : []), ...(o.disableCaps ? ['CapsLock'] : [])]),
    neverSleep: o.neverSleep,
    lighting: o.lighting === 'wasd' ? structuredClone(WASD_LIGHTING) : { kind: 'keep' },
  };
  return { setups: [s], selected: s.id };
}

/** Validate stored settings (current or the old fixed options); null if damaged. */
export function parseSettings(v: unknown): GameModeSettings | null {
  if (!v || typeof v !== 'object') return null;
  if ('disableWin' in v) return fromLegacy(v as LegacyOptions);
  const g = v as GameModeSettings;
  if (!Array.isArray(g.setups) || !g.setups.length || g.setups.length > MAX_SETUPS || typeof g.selected !== 'string') return null;
  const setups: GameSetup[] = [];
  for (const raw of g.setups) {
    const s = parseSetup(raw);
    if (!s || setups.some((o) => o.id === s.id)) return null;
    setups.push(s);
  }
  return { setups, selected: setups.some((s) => s.id === g.selected) ? g.selected : setups[0].id };
}

// ---------------------------------------------------------------------------------------------------------------
// Descriptions

const list = (names: string[]) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** One line for the header tooltip and the setup list, e.g. "Win and Caps Lock off · never sleeps · key colours". */
export function describeSetup(s: GameSetup): string {
  const disabled = s.keys.filter((k) => k.code === DISABLED).map((k) => keyName(k.index));
  const remapped = s.keys.filter((k) => k.code !== DISABLED);
  const parts = [
    disabled.length && (disabled.length <= 3 ? `${list(disabled)} off` : `${disabled.length} keys off`),
    remapped.length && (remapped.length === 1 ? `${keyName(remapped[0].index)} → ${describeCode(remapped[0].code)}` : `${remapped.length} keys remapped`),
    s.neverSleep && 'never sleeps',
    s.lighting.kind === 'zones' && 'key colours',
    s.lighting.kind === 'effect' && (LED_MODES[s.lighting.mode]?.hw === 0 ? 'lights off' : `${LED_MODES[s.lighting.mode]?.name ?? 'effect'} lighting`),
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'changes nothing';
}
