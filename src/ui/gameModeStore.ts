/**
 * Game mode in the browser: the user's setups, which one is selected, the active undo record (localStorage
 * `mk75.gamemode`), and the write sequence. Planning is pure and tested in protocol/gameMode.ts.
 */
import { useSyncExternalStore } from 'react';
import {
  defaultSettings,
  gameModeStatus,
  MAX_SETUPS,
  newId,
  parseRecord,
  parseSettings,
  planGameModeOff,
  planGameModeOn,
  setupFromTemplate,
  zoneColours,
  type GameModeRecord,
  type GameModeSettings,
  type GameSetup,
  type GameTemplate,
} from '../protocol/gameMode';
import type { Mk75Device } from '../protocol/device';
import { buildLedMatrix, CUSTOM_MODE_INDEX, parseProfile } from '../protocol/lighting';
import { loadPerKey, perKeyMap } from './perKeyStore';
import type { DeviceApi, DeviceSnapshot } from './useDevice';

const KEY = 'mk75.gamemode';

interface State extends GameModeSettings {
  v: 2;
  active: GameModeRecord | null;
  /** A write may have reached the keyboard even if its acknowledgement or readback failed. */
  pending?: boolean;
  /** Name of the setup that is on (for the header and the status line). */
  activeName?: string;
  /** What the last toggle did, for the Game mode page (not stored). */
  lastResult?: string[];
}

function load(): State {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    // v1 stored the fixed options under `options`; parseSettings turns them into one setup.
    const settings = parseSettings(v?.v === 2 ? { setups: v.setups, selected: v.selected } : v?.options) ?? defaultSettings();
    const active = parseRecord(v?.active);
    return { v: 2, ...settings, active, pending: !!active && v?.pending === true, activeName: active && typeof v?.activeName === 'string' ? v.activeName : undefined };
  } catch {
    return { v: 2, ...defaultSettings(), active: null };
  }
}

let state = load();
// WebHID does not expose a per-unit serial. Only the attachment that made the record can use it.
// A reload preserves the undo data in storage but cannot reestablish this binding.
type Recovery = { dev: Mk75Device; setup: GameSetup };
let recovery: Recovery | undefined;
const subs = new Set<() => void>();
function set(next: State) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: 2, setups: next.setups, selected: next.selected, active: next.active, pending: next.pending, activeName: next.activeName }));
  } catch {
    /* storage unavailable: game mode still works for this page */
  }
  subs.forEach((f) => f());
}

export const selectedSetup = (s: GameModeSettings = state) => s.setups.find((x) => x.id === s.selected) ?? s.setups[0];

/** A name not used by another setup: "Shooter", "Shooter 2"… */
function freeName(base: string, setups: GameSetup[]) {
  const names = new Set(setups.map((s) => s.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

export const gameModeStore = {
  get: () => state,
  subscribe(f: () => void) {
    subs.add(f);
    return () => subs.delete(f);
  },
  settings: (): GameModeSettings => ({ setups: state.setups.map((s) => structuredClone(s)), selected: state.selected }),
  select(id: string) {
    if (state.setups.some((s) => s.id === id)) set({ ...state, selected: id, lastResult: undefined });
  },
  /** Replace one setup (matched by id). */
  update(setup: GameSetup) {
    set({ ...state, setups: state.setups.map((s) => (s.id === setup.id ? setup : s)), lastResult: undefined });
  },
  /** Add a setup from a template (or a copy of an existing one) and select it. Returns false at the limit. */
  add(from: GameTemplate | GameSetup): boolean {
    if (state.setups.length >= MAX_SETUPS) return false;
    const s = 'make' in from ? setupFromTemplate(from) : { ...structuredClone(from), id: newId(), name: `${from.name} copy` };
    s.name = freeName(s.name, state.setups);
    set({ ...state, setups: [...state.setups, s], selected: s.id, lastResult: undefined });
    return true;
  },
  /** Delete a setup; the last one can't be deleted. */
  remove(id: string) {
    if (state.setups.length <= 1) return;
    const setups = state.setups.filter((s) => s.id !== id);
    set({ ...state, setups, selected: state.selected === id ? setups[0].id : state.selected, lastResult: undefined });
  },
  /** A backup restore replaces the keyboard state the record describes and imports setups only. */
  restoreSettings(settings: GameModeSettings | undefined) {
    recovery = undefined;
    set({ v: 2, ...(settings ?? { setups: state.setups, selected: state.selected }), active: null, pending: false });
  },
  /** Record what game mode just changed on the keyboard (null: it's off), with notes for the page. */
  setActive(active: GameModeRecord | null, lastResult?: string[], activeName?: string, pending = false, binding?: Recovery) {
    recovery = active ? binding : undefined;
    set({ ...state, active, pending, activeName: active ? activeName : undefined, lastResult });
  },
  clearRecord() {
    recovery = undefined;
    set({ ...state, active: null, pending: false, activeName: undefined });
  },
};

/** True only while the attachment that created the record is still in use. */
export function canRecover(dev: Mk75Device | null | undefined): boolean {
  return !!dev && !!state.active && recovery?.dev === dev;
}

/** True when a record exists but this attachment cannot prove it belongs to the connected keyboard. */
export function recoveryBlocked(dev: Mk75Device | null | undefined): boolean {
  return !!state.active && !canRecover(dev);
}

export const BLOCKED_MSG = 'The saved Game Mode undo record cannot be verified for this connection. Forget it on the Game mode page to start a new session.';

export function useGameMode() {
  return useSyncExternalStore(gameModeStore.subscribe, gameModeStore.get);
}

/** Game mode status against the keyboard as last read. An unverifiable record is never reported as on, so the header cannot offer a foreign undo. */
export function deviceGameModeStatus(
  dev: Mk75Device | null | undefined,
  snap: Pick<DeviceSnapshot, 'matrix' | 'profile'> | null | undefined,
  s: Pick<State, 'active' | 'pending'> = state,
) {
  const blocked = recoveryBlocked(dev);
  const status = blocked ? ('off' as const) : s.pending && s.active ? ('partial' as const) : gameModeStatus(s.active, snap?.matrix, snap?.profile);
  return { status, blocked };
}

export function useGameModeStatus(api: DeviceApi) {
  const s = useGameMode();
  return { ...s, setup: selectedSetup(s), ...deviceGameModeStatus(api.dev, api.snap, s) };
}

type ToggleApi = Pick<DeviceApi, 'dev' | 'snap' | 'run' | 'setSnap' | 'push'>;

/**
 * Turn game mode on with the selected setup. Reads the keyboard first, so nothing it changed meanwhile is
 * overwritten. The effective setup is frozen synchronously here: retries after a failure keep using that
 * setup (its id, rules, lighting and name) even if the user selects or edits another one meanwhile, and the
 * original before-values persist, so a lost acknowledgement still undoes to the pre-write keyboard state.
 * Recovery (a pending record) additionally requires the exact device object that wrote it.
 */
export function turnGameModeOn(api: ToggleApi) {
  const { dev, snap } = api;
  if (!dev || !snap) return Promise.resolve(undefined);
  const retry = state.pending ? state.active : null;
  const binding = (retry && recovery?.dev === dev ? recovery : undefined) ?? { dev, setup: structuredClone(selectedSetup()) };
  const { setup: frozen } = binding;
  return api.run(`Turning game mode on (${frozen.name})`, async () => {
    if (recoveryBlocked(dev)) throw new Error(BLOCKED_MSG);
    const matrix = await dev.readKeyMatrix();
    const profile = await dev.readProfile();
    const plan = planGameModeOn(matrix, profile, frozen);
    const keysChanged = plan.record.keys.length > 0;
    const profileChanged = plan.record.profile.length > 0;
    // During recovery the setup is locked. Its original before-values also cover writes with a lost acknowledgement,
    // while unattempted groups stay empty until right before their own write.
    let record = retry ?? { since: plan.record.since, keys: [], profile: [], perKeyWritten: false };
    if (retry && (
      (record.keys.length > 0 && plan.record.keys.some((k) => !record.keys.some((saved) => saved.index === k.index && saved.before === k.before && saved.after === k.after))) ||
      (record.profile.length > 0 && plan.record.profile.some((b) => !record.profile.some((saved) => saved.at === b.at && saved.before === b.before && saved.after === b.after)))
    )) throw new Error('The keyboard changed since the interrupted write. Turn game mode off before retrying.');
    if (!retry && !keysChanged && !profileChanged && !plan.record.perKeyWritten) {
      set({ ...state, lastResult: plan.skipped.length ? plan.skipped : [`Nothing to change: "${frozen.name}" has no rules yet.`] });
      return;
    }
    // Vendor order: key matrix → per-key pages → profile. Persist each group right before its write
    // so a lost ack still has undo data, while an unattempted group is never recorded.
    if (keysChanged) {
      if (!record.keys.length) record = { ...record, keys: plan.record.keys };
      gameModeStore.setActive(record, plan.skipped, frozen.name, true, binding);
      await dev.writeKeyMatrix(plan.matrix);
    }
    if (frozen.lighting.kind === 'zones') {
      record = { ...record, perKeyWritten: true };
      gameModeStore.setActive(record, plan.skipped, frozen.name, true, binding);
      await dev.writeLedMatrix(buildLedMatrix(zoneColours(frozen.lighting)));
    }
    if (profileChanged) {
      if (!record.profile.length) record = { ...record, profile: plan.record.profile };
      gameModeStore.setActive(record, plan.skipped, frozen.name, true, binding);
      await dev.writeProfile(plan.profile);
    }
    const back = keysChanged ? await dev.readKeyMatrix() : matrix;
    api.setSnap({ ...snap, matrix: back, profile: profileChanged ? plan.profile : profile });
    gameModeStore.setActive(record, plan.skipped, frozen.name, false, binding);
    const n = record.keys.length;
    api.push({ dir: 'info', text: `Game mode on: ${frozen.name} (${n} key${n === 1 ? '' : 's'} changed)` });
  });
}

/** Turn game mode off: put back what this attachment changed, unless it was changed again since. */
export function turnGameModeOff(api: ToggleApi) {
  const { dev, snap } = api;
  const record = state.active;
  if (!dev || !snap || !record) return Promise.resolve(undefined);
  return api.run('Turning game mode off', async () => {
    if (!canRecover(dev)) throw new Error(BLOCKED_MSG);
    const matrix = await dev.readKeyMatrix();
    const profile = await dev.readProfile();
    const plan = planGameModeOff(matrix, profile, record);
    const notes = [...plan.leftAsIs];
    const keysChanged = plan.matrix.some((b, i) => b !== matrix[i]);
    const profileChanged = plan.profile.some((b, i) => b !== profile[i]);
    if (keysChanged) await dev.writeKeyMatrix(plan.matrix);
    // Game mode colours overwrote the per-key memory, which can't be read back: if the effect goes back to
    // Self-define, rewrite the colours this browser's Per-key RGB editor holds.
    if (record.perKeyWritten && parseProfile(plan.profile).activeIndex === CUSTOM_MODE_INDEX) {
      const saved = loadPerKey();
      if (Object.keys(saved).length) await dev.writeLedMatrix(buildLedMatrix(perKeyMap(saved)));
      else notes.push("No Self-define colours are saved in this browser's Per-key RGB editor, so the game mode colours stay.");
    }
    if (profileChanged) await dev.writeProfile(plan.profile);
    const back = keysChanged ? await dev.readKeyMatrix() : matrix;
    api.setSnap({ ...snap, matrix: back, profile: profileChanged ? plan.profile : profile });
    gameModeStore.setActive(null, notes);
    api.push({ dir: 'info', text: `Game mode off${notes.length ? ` (${notes.length} note${notes.length > 1 ? 's' : ''})` : ''}` });
  });
}
