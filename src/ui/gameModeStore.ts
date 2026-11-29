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
import { buildLedMatrix, CUSTOM_MODE_INDEX, parseProfile } from '../protocol/lighting';
import { loadPerKey, perKeyMap } from './perKeyStore';
import type { DeviceApi } from './useDevice';

const KEY = 'mk75.gamemode';

interface State extends GameModeSettings {
  v: 2;
  active: GameModeRecord | null;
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
    return { v: 2, ...settings, active, activeName: active && typeof v?.activeName === 'string' ? v.activeName : undefined };
  } catch {
    return { v: 2, ...defaultSettings(), active: null };
  }
}

let state = load();
const subs = new Set<() => void>();
function set(next: State) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: 2, setups: next.setups, selected: next.selected, active: next.active, activeName: next.activeName }));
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
  /** A backup restore replaces the key map the record describes: keep (or take) the settings, forget the record. */
  restoreSettings(settings: GameModeSettings | undefined) {
    set({ v: 2, ...(settings ?? { setups: state.setups, selected: state.selected }), active: null });
  },
  /** Record what game mode just changed on the keyboard (null: it's off), with notes for the page. */
  setActive(active: GameModeRecord | null, lastResult?: string[], activeName?: string) {
    set({ ...state, active, activeName: active ? activeName : undefined, lastResult });
  },
  clearRecord() {
    set({ ...state, active: null, activeName: undefined });
  },
};

export function useGameMode() {
  return useSyncExternalStore(gameModeStore.subscribe, gameModeStore.get);
}

/** Game mode status against the keyboard as last read. */
export function useGameModeStatus(api: DeviceApi) {
  const s = useGameMode();
  return { ...s, setup: selectedSetup(s), status: gameModeStatus(s.active, api.snap?.matrix, api.snap?.profile) };
}

/** Turn game mode on with the selected setup. Reads the keyboard first, so nothing it changed meanwhile is overwritten. */
export function turnGameModeOn(api: DeviceApi) {
  const { dev, snap } = api;
  if (!dev || !snap) return Promise.resolve(undefined);
  const setup = selectedSetup();
  return api.run(`Turning game mode on (${setup.name})`, async () => {
    const matrix = await dev.readKeyMatrix();
    const profile = await dev.readProfile();
    const plan = planGameModeOn(matrix, profile, setup);
    const keysChanged = plan.record.keys.length > 0;
    const profileChanged = plan.record.profile.length > 0;
    if (!keysChanged && !profileChanged && !plan.record.perKeyWritten) {
      set({ ...state, lastResult: plan.skipped.length ? plan.skipped : [`Nothing to change: "${setup.name}" has no rules yet.`] });
      return;
    }
    // Vendor order: key matrix → per-key pages → profile.
    if (keysChanged) await dev.writeKeyMatrix(plan.matrix);
    if (plan.record.perKeyWritten && setup.lighting.kind === 'zones') await dev.writeLedMatrix(buildLedMatrix(zoneColours(setup.lighting)));
    if (profileChanged) await dev.writeProfile(plan.profile);
    const back = keysChanged ? await dev.readKeyMatrix() : matrix;
    api.setSnap({ ...snap, matrix: back, profile: profileChanged ? plan.profile : profile });
    gameModeStore.setActive(plan.record, plan.skipped, setup.name);
    const n = plan.record.keys.length;
    api.push({ dir: 'info', text: `Game mode on: ${setup.name} (${n} key${n === 1 ? '' : 's'} changed)` });
  });
}

/** Turn game mode off: put back what it changed, unless something changed it since. */
export function turnGameModeOff(api: DeviceApi) {
  const { dev, snap } = api;
  const record = state.active;
  if (!dev || !snap || !record) return Promise.resolve(undefined);
  return api.run('Turning game mode off', async () => {
    const matrix = await dev.readKeyMatrix();
    const profile = await dev.readProfile();
    const plan = planGameModeOff(matrix, profile, record);
    const notes = [...plan.leftAsIs];
    const keysChanged = plan.matrix.some((b, i) => b !== matrix[i]);
    const profileChanged = plan.profile.some((b, i) => b !== profile[i]);
    if (keysChanged) await dev.writeKeyMatrix(plan.matrix);
    // Game mode colours overwrote the per-key memory, which can't be read back: if the effect goes back to
    // Self-define, rewrite the colours this browser's Per-key RGB editor holds.
    if (record.perKeyWritten && profileChanged && parseProfile(plan.profile).activeIndex === CUSTOM_MODE_INDEX) {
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
