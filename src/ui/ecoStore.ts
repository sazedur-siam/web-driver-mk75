/**
 * Eco mode in the browser: user settings, active undo record (localStorage `mk75.eco`), automatic reaction to battery
 * readings and Game mode transitions, and manual on/off. Pure planning lives in protocol/eco.ts.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { onCable } from '../protocol/batteryStats';
import type { BatteryReading, Mk75Device } from '../protocol/device';
import {
  defaultEcoSettings,
  ecoDecision,
  parseEcoRecord,
  parseEcoSettings,
  planEcoOff,
  planEcoProfileOn,
  planEcoSideLightsOn,
  type EcoRecord,
  type EcoSettings,
} from '../protocol/eco';
import { useBatteryState } from './batteryStore';
import { useGameModeStatus } from './gameModeStore';
import type { DeviceApi } from './useDevice';

const KEY = 'mk75.eco';

export const ECO_BLOCKED_MSG = 'The saved Eco mode undo record cannot be verified for this connection. Review it on the Battery page.';

export interface EcoStoreState {
  settings: EcoSettings;
  active: EcoRecord | null;
  snoozedUntilCharge: boolean;
  /** Shown as a dismissible banner when eco mode turns on automatically. */
  banner: boolean;
  /** Notes from the most recent turn-on / turn-off (not persisted). */
  lastNotes?: string[];
}

export interface EcoDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  nowIso: () => string;
  notifier: (title: string, body: string) => void;
}

const browserDeps = (): EcoDeps => ({
  storage: (() => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  })(),
  nowIso: () => new Date().toISOString(),
  notifier: (title, body) => {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body, icon: 'icon-192.png' });
    } catch {
      /* notifications unavailable */
    }
  },
});

export function createEcoStore(deps: EcoDeps = browserDeps()) {
  const { storage } = deps;

  function load(): EcoStoreState {
    try {
      const raw = JSON.parse(storage?.getItem(KEY) || 'null');
      const settings = parseEcoSettings(raw?.settings) ?? defaultEcoSettings();
      const active = parseEcoRecord(raw?.active);
      const snoozedUntilCharge = typeof raw?.snoozedUntilCharge === 'boolean' ? raw.snoozedUntilCharge : false;
      return { settings, active, snoozedUntilCharge, banner: false };
    } catch {
      return { settings: defaultEcoSettings(), active: null, snoozedUntilCharge: false, banner: false };
    }
  }

  let state = load();
  /** In-memory attachment that wrote `state.active` (WebHID exposes no per-unit serial). */
  let recoveryDev: Mk75Device | undefined;
  const subs = new Set<() => void>();

  const canRecover = (dev: Mk75Device | null | undefined): boolean => !!dev && !!state.active && recoveryDev === dev;
  const recoveryBlocked = (dev: Mk75Device | null | undefined): boolean => !!state.active && !canRecover(dev);

  function persist(next: EcoStoreState) {
    state = next;
    try {
      storage?.setItem(
        KEY,
        JSON.stringify({ v: 1, settings: next.settings, active: next.active, snoozedUntilCharge: next.snoozedUntilCharge }),
      );
    } catch {
      /* storage unavailable */
    }
    subs.forEach((f) => f());
  }

  async function turnOn(
    api: DeviceApi,
    level: number,
    opts: { manual?: boolean; gameModeOn?: boolean } = {},
  ): Promise<void> {
    const { dev, snap } = api;
    if (!dev || !snap) return;
    const s = state.settings;
    const deferProfile = !!opts.gameModeOn && (s.backlight.kind !== 'keep' || s.sleepCode !== null);
    const label = opts.manual ? 'Turning eco mode on' : 'Battery low: turning eco mode on';
    await api.run(label, async () => {
      if (recoveryBlocked(dev)) throw new Error(ECO_BLOCKED_MSG);
      const notes: string[] = [];
      let nextProfile = snap.profile;
      let profileChanges: EcoRecord['profile'] = [];

      if (deferProfile) {
        notes.push('Backlight and sleep timer are waiting for Game mode to turn off');
      } else if (s.backlight.kind !== 'keep' || s.sleepCode !== null) {
        const currentProfile = await dev.readProfile();
        const plan = planEcoProfileOn(currentProfile, s);
        notes.push(...plan.notes);
        if (plan.changes.length) {
          await dev.writeProfile(plan.profile);
          nextProfile = plan.profile;
          profileChanges = plan.changes;
        } else {
          nextProfile = currentProfile;
        }
      }

      let sideChanges: EcoRecord['sideLights'] = [];
      if (s.sideLights.kind !== 'keep') {
        if (dev.readSideLights && dev.writeSideLights) {
          const curSide = await dev.readSideLights();
          const sidePlan = planEcoSideLightsOn(curSide, s);
          notes.push(...sidePlan.notes);
          if (sidePlan.changes.length) {
            await dev.writeSideLights(sidePlan.patch);
            sideChanges = sidePlan.changes;
          }
        } else {
          notes.push('This connection has no side-light control');
        }
      }

      // Always keep api.snap up to date so stopping a live effect restores eco's profile, not the pre-eco one.
      if (nextProfile !== snap.profile) api.setSnap({ ...snap, profile: nextProfile });

      const record: EcoRecord = {
        since: deps.nowIso(),
        level,
        profile: profileChanges,
        sideLights: sideChanges,
        deferred: deferProfile,
      };
      recoveryDev = dev;
      persist({ ...state, active: record, banner: !opts.manual, lastNotes: notes });
      api.push({ dir: 'info', text: `Eco mode on (battery ${level}%)` });
      if (!opts.manual) deps.notifier(`MK75 battery ${level}%: eco mode on`, 'Power-saving settings applied until charged.');
    });
  }

  async function applyDeferred(api: DeviceApi): Promise<void> {
    const { dev, snap } = api;
    const record = state.active;
    if (!dev || !snap || !record || !record.deferred || !canRecover(dev)) return;
    await api.run('Applying deferred eco mode settings', async () => {
      const currentProfile = await dev.readProfile();
      const plan = planEcoProfileOn(currentProfile, state.settings);
      if (plan.changes.length) {
        await dev.writeProfile(plan.profile);
        api.setSnap({ ...snap, profile: plan.profile });
      }
      persist({
        ...state,
        active: { ...record, profile: plan.changes, deferred: false },
        lastNotes: plan.notes,
      });
      api.push({ dir: 'info', text: 'Eco mode applied lighting and sleep changes after Game mode turned off' });
    });
  }

  async function turnOff(api: DeviceApi, opts: { snooze?: boolean; allowUnverified?: boolean } = {}): Promise<void> {
    const { dev, snap } = api;
    const record = state.active;
    if (!dev || !snap || !record) return;
    await api.run('Turning eco mode off', async () => {
      if (!canRecover(dev) && !opts.allowUnverified) throw new Error(ECO_BLOCKED_MSG);
      const currentProfile = record.profile.length ? await dev.readProfile() : snap.profile;
      const curSide = record.sideLights.length && dev.readSideLights ? await dev.readSideLights() : null;
      const plan = planEcoOff(currentProfile, curSide, record);
      const profileChanged = plan.profile.some((b, i) => b !== currentProfile[i]);
      if (profileChanged) await dev.writeProfile(plan.profile);
      if (Object.keys(plan.sideLights).length && dev.writeSideLights) await dev.writeSideLights(plan.sideLights);
      api.setSnap({ ...snap, profile: profileChanged ? plan.profile : currentProfile });
      recoveryDev = undefined;
      persist({
        ...state,
        active: null,
        snoozedUntilCharge: opts.snooze ? true : state.snoozedUntilCharge,
        banner: false,
        lastNotes: plan.leftAsIs,
      });
      api.push({
        dir: 'info',
        text: `Eco mode off${plan.leftAsIs.length ? ` (${plan.leftAsIs.length} note${plan.leftAsIs.length > 1 ? 's' : ''})` : ''}`,
      });
    });
  }

  return {
    get: () => state,
    subscribe(f: () => void) {
      subs.add(f);
      return () => subs.delete(f);
    },
    settings: (): EcoSettings => structuredClone(state.settings),
    updateSettings(patch: Partial<Omit<EcoSettings, 'v'>>) {
      const candidate: EcoSettings = { ...state.settings, ...patch, v: 1 };
      // Keep hysteresis valid when threshold moves up.
      if (candidate.restoreAbove <= candidate.threshold) candidate.restoreAbove = Math.min(100, candidate.threshold + 10);
      const valid = parseEcoSettings(candidate);
      if (valid) persist({ ...state, settings: valid, lastNotes: undefined });
    },
    dismissBanner() {
      if (state.banner) {
        state = { ...state, banner: false };
        subs.forEach((f) => f());
      }
    },
    /** Backup restore replaces the keyboard blocks: adopt the backup's settings (if any) and drop any active record. */
    restoreSettings(settings: EcoSettings | undefined) {
      recoveryDev = undefined;
      persist({
        settings: settings ?? state.settings,
        active: null,
        snoozedUntilCharge: false,
        banner: false,
      });
    },
    canRecover,
    recoveryBlocked,
    clearRecord() {
      recoveryDev = undefined;
      persist({ ...state, active: null, banner: false, lastNotes: undefined });
    },
    turnOn,
    turnOff,
    applyDeferred,
    /** Check the latest battery reading and Game mode state; performs at most one transition when idle. */
    async react(api: DeviceApi, reading: BatteryReading | null, gameModeOn: boolean): Promise<void> {
      if (recoveryBlocked(api.dev)) return;
      if (!api.dev || !api.snap || api.busy || !reading) return;
      if (onCable(reading) && state.snoozedUntilCharge) {
        persist({ ...state, snoozedUntilCharge: false });
      }
      const action = ecoDecision(
        state.settings,
        { active: state.active, snoozedUntilCharge: state.snoozedUntilCharge },
        reading,
        { connection: api.dev.connection, gameModeOn },
      );
      if (action === 'turn-on') await turnOn(api, reading.level, { gameModeOn });
      else if (action === 'turn-off') await turnOff(api);
      else if (action === 'apply-deferred') await applyDeferred(api);
    },
  };
}

export const ecoStore = createEcoStore();

export function useEco(): EcoStoreState {
  return useSyncExternalStore(ecoStore.subscribe, ecoStore.get);
}

/** Mounted once in App: watches battery readings and Game mode so Eco mode turns on and off automatically. */
export function useEcoReaction(api: DeviceApi) {
  const battery = useBatteryState().current;
  const gmActive = useGameModeStatus(api).status !== 'off';
  const eco = useEco();
  useEffect(() => {
    void ecoStore.react(api, battery, gmActive);
  }, [api, battery, gmActive, eco.settings, eco.active, eco.snoozedUntilCharge]);
}
