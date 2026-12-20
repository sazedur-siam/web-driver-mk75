/**
 * Keyboard battery in the browser: polls the keyboard while connected, keeps the history (localStorage `mk75.battery`),
 * and sends the "low" and "fully charged" notifications. Everything that depends on the outside world (storage, clock,
 * notifications) is injected, so batteryStore.test.ts drives it with the simulators and a fake clock.
 *
 * Polling: every minute while charging (the estimates need data), every 5 minutes on battery. Reads are one at a time,
 * and a manual Refresh is limited to one per 3 seconds.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { appendSample, emptyLog, FULL_IDLE, mergeLogs, nextFull, parseBatteryLog, sampleOf, serializeLog, type BatteryLog, type FullState } from '../protocol/batteryStats';
import type { BatteryReading, Connection, Mk75Device } from '../protocol/device';
import { lightsOf } from '../protocol/lightsState';
import { nextAlerted } from './battery';

const LOG_KEY = 'mk75.battery';
const NOTIFY_KEY = 'mk75.battery.notify';
export const POLL_BATTERY_MS = 5 * 60_000;
export const POLL_CHARGING_MS = 60_000;
export const MIN_REFRESH_MS = 3_000;

export interface NotifySettings {
  /** Below 20 % and 10 %. */
  low: boolean;
  /** When the battery is full and the cable can come out. */
  full: boolean;
}

export interface BatteryState {
  current: BatteryReading | null;
  /** When `current` was read (ms). */
  readAt: number | null;
  /** Why the last read gave nothing: 'asleep' = a wireless keyboard that didn't answer, 'failed' = anything else. */
  error: 'asleep' | 'failed' | null;
  reading: boolean;
  connection: Connection | null;
  log: BatteryLog;
  notify: NotifySettings;
  /** A live effect is streaming (set by the Live effects tab); it changes the lights bucket of new samples. */
  live: boolean;
}

export interface BatteryDeps {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** Unix milliseconds. */
  now: () => number;
  /** Show a notification (no-op when not allowed). */
  notifier: (title: string, body: string) => void;
}

const browserDeps = (): BatteryDeps => ({
  storage: (() => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  })(),
  now: () => Date.now(),
  notifier: (title, body) => {
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(title, { body, icon: 'icon-192.png' });
    } catch {
      /* notifications unavailable */
    }
  },
});

const DEFAULT_NOTIFY: NotifySettings = { low: true, full: true };

export function createBatteryStore(deps: BatteryDeps = browserDeps()) {
  const { storage } = deps;

  function loadLog(): BatteryLog {
    try {
      return parseBatteryLog(JSON.parse(storage?.getItem(LOG_KEY) || 'null')) ?? emptyLog();
    } catch {
      return emptyLog();
    }
  }
  function loadNotify(): NotifySettings {
    try {
      const v = JSON.parse(storage?.getItem(NOTIFY_KEY) || 'null');
      return { low: typeof v?.low === 'boolean' ? v.low : true, full: typeof v?.full === 'boolean' ? v.full : true };
    } catch {
      return { ...DEFAULT_NOTIFY };
    }
  }
  function saveLog(log: BatteryLog) {
    try {
      storage?.setItem(LOG_KEY, JSON.stringify(serializeLog(log)));
    } catch {
      /* storage full or blocked: the history still works for this page */
    }
  }

  let state: BatteryState = { current: null, readAt: null, error: null, reading: false, connection: null, log: loadLog(), notify: loadNotify(), live: false };
  const subs = new Set<() => void>();
  const set = (patch: Partial<BatteryState>) => {
    state = { ...state, ...patch };
    subs.forEach((f) => f());
  };

  // One keyboard at a time: `session` changes on every start/stop so a late read from the old one is dropped.
  let session = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<BatteryReading | null> | null = null;
  let lastRefresh = 0;
  let alerted: number | null = null;
  let full: FullState = FULL_IDLE;
  let profileOf: () => Uint8Array | undefined = () => undefined;
  let active: Mk75Device | null = null;

  function record(b: BatteryReading, dev: Mk75Device) {
    const nowMs = deps.now();
    const patch: Partial<BatteryState> = { current: b, readAt: nowMs, error: null, reading: false, connection: dev.connection };
    // The simulators would fill the history with made-up readings.
    if (!dev.simulated) {
      const log = appendSample(state.log, sampleOf(b, nowMs / 1000, dev.connection, lightsOf(profileOf(), state.live)));
      if (log !== state.log) {
        saveLog(log);
        patch.log = log;
      }
    }
    set(patch);
    const next = nextAlerted(b.level, b.charging, alerted);
    if (state.notify.low && next !== null && next !== alerted) deps.notifier('MK75 battery low', `Keyboard battery is at ${b.level}%. Plug in the cable to charge.`);
    alerted = next;
    const f = nextFull(full, b);
    full = f.next;
    if (f.fire && state.notify.full) deps.notifier('MK75 is fully charged', 'You can unplug the cable.');
  }

  function read(dev: Mk75Device, id: number): Promise<BatteryReading | null> {
    if (inFlight) return inFlight;
    set({ reading: true });
    const run = (async () => {
      try {
        const b = await dev.readBattery!();
        if (id !== session) return null;
        if (!b) {
          set({ reading: false, error: 'failed' });
          return null;
        }
        record(b, dev);
        return b;
      } catch {
        // A wireless keyboard that sleeps doesn't answer; keep the last value.
        if (id === session) set({ reading: false, error: dev.kind === 'wireless' ? 'asleep' : 'failed' });
        return null;
      } finally {
        inFlight = null;
      }
    })();
    inFlight = run;
    return run;
  }

  function stop() {
    session++;
    clearTimeout(timer);
    inFlight = null;
    active = null;
    profileOf = () => undefined;
    set({ current: null, readAt: null, error: null, reading: false, connection: null, live: false });
  }

  return {
    get: () => state,
    subscribe(f: () => void) {
      subs.add(f);
      return () => subs.delete(f);
    },

    /** Start polling `dev` (when it can read a battery). `getProfile` gives the lighting profile as last read. Returns the stop function. */
    start(dev: Mk75Device | null, getProfile: () => Uint8Array | undefined = () => undefined): () => void {
      stop();
      alerted = null;
      full = FULL_IDLE;
      if (!dev?.caps.battery || !dev.readBattery) return () => undefined;
      const id = session;
      active = dev;
      profileOf = getProfile;
      const loop = async () => {
        if (id !== session) return;
        await read(dev, id);
        if (id !== session) return;
        timer = setTimeout(loop, state.current?.charging ? POLL_CHARGING_MS : POLL_BATTERY_MS);
      };
      void loop();
      return () => {
        if (id === session) stop();
      };
    },

    /** Read now (the Refresh button). Too soon after the last one, it returns the last result instead. */
    async refresh(dev: Mk75Device | null): Promise<BatteryReading | null> {
      if (!dev || dev !== active || !dev.readBattery) return null;
      const nowMs = deps.now();
      if (!inFlight && nowMs - lastRefresh < MIN_REFRESH_MS) return state.current;
      lastRefresh = nowMs;
      return read(dev, session);
    },

    setLive(live: boolean) {
      if (live !== state.live) set({ live });
    },
    setNotify(patch: Partial<NotifySettings>) {
      const notify = { ...state.notify, ...patch };
      try {
        storage?.setItem(NOTIFY_KEY, JSON.stringify(notify));
      } catch {
        /* storage unavailable */
      }
      set({ notify });
    },
    clearHistory() {
      try {
        storage?.removeItem(LOG_KEY);
      } catch {
        /* storage unavailable */
      }
      set({ log: emptyLog() });
    },
    /** Backup restore: keep what is here, add what the backup has. */
    mergeHistory(log: BatteryLog) {
      const merged = mergeLogs(state.log, log);
      saveLog(merged);
      set({ log: merged });
    },
  };
}

export const batteryStore = createBatteryStore();

export function useBatteryState(): BatteryState {
  return useSyncExternalStore(batteryStore.subscribe, batteryStore.get);
}

export function useBatteryReading(): BatteryReading | null {
  return useSyncExternalStore(batteryStore.subscribe, () => batteryStore.get().current);
}

/** Polls the keyboard battery while `dev` is connected; returns the latest reading. `profile` = the lighting profile as last read. */
export function useBattery(dev: Mk75Device | null, profile?: Uint8Array): BatteryReading | null {
  const profileRef = useRef(profile);
  profileRef.current = profile;
  useEffect(() => batteryStore.start(dev, () => profileRef.current), [dev]);
  return useBatteryReading();
}
