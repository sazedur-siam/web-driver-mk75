import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BatteryReading, Mk75Device } from '../protocol/device';
import { decodeBattery } from '../protocol/device';
import { createBatteryStore, MIN_REFRESH_MS, POLL_BATTERY_MS, POLL_CHARGING_MS } from './batteryStore';

class FakeStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

interface Fake extends Mk75Device {
  reads: number;
  next: (BatteryReading | Error | null)[];
  last: BatteryReading | null;
}

/** A device that answers readBattery from a script; the last scripted reading repeats. */
function fakeDev(opts: { connection?: Mk75Device['connection']; kind?: Mk75Device['kind']; simulated?: boolean; battery?: boolean } = {}): Fake {
  const d = {
    kind: opts.kind ?? 'wireless',
    connection: opts.connection ?? 'receiver',
    simulated: opts.simulated ?? false,
    caps: { macros: false, paletteIndex: false, battery: opts.battery ?? true },
    reads: 0,
    next: [] as (BatteryReading | Error | null)[],
    last: decodeBattery(80, 0x01),
    async readBattery() {
      d.reads++;
      const n = d.next.length ? d.next.shift()! : d.last;
      if (n instanceof Error) throw n;
      if (n) d.last = n;
      return n;
    },
  };
  return d as unknown as Fake;
}

const r = (level: number, flags: number) => decodeBattery(level, flags)!;

let clock = 1_700_000_000_000;
let sent: [string, string][] = [];
let storage: FakeStorage;
const make = () => createBatteryStore({ storage, now: () => clock, notifier: (t, b) => sent.push([t, b]) });
const tick = async (ms: number) => {
  clock += ms;
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_700_000_000_000;
  sent = [];
  storage = new FakeStorage();
});
afterEach(() => vi.useRealTimers());

describe('battery store: polling', () => {
  it('reads at once, then every 5 minutes on battery and every minute while charging', async () => {
    const store = make();
    const dev = fakeDev();
    const stop = store.start(dev);
    await tick(0);
    expect(dev.reads).toBe(1);
    expect(store.get().current).toMatchObject({ level: 80, state: 'battery' });
    expect(store.get().connection).toBe('receiver');
    await tick(POLL_BATTERY_MS - 1);
    expect(dev.reads).toBe(1);
    await tick(1);
    expect(dev.reads).toBe(2);
    dev.last = r(60, 0x10);
    await tick(POLL_BATTERY_MS); // read #3 sees charging
    expect(dev.reads).toBe(3);
    await tick(POLL_CHARGING_MS);
    expect(dev.reads).toBe(4);
    await tick(POLL_CHARGING_MS);
    expect(dev.reads).toBe(5);
    stop();
    await tick(POLL_BATTERY_MS * 2);
    expect(dev.reads).toBe(5);
    expect(store.get().current).toBeNull();
  });

  it('does nothing for a device that cannot read a battery', async () => {
    const store = make();
    const dev = fakeDev({ battery: false });
    store.start(dev);
    await tick(POLL_BATTERY_MS);
    expect(dev.reads).toBe(0);
    expect(store.get().current).toBeNull();
    expect(await store.refresh(dev)).toBeNull();
  });

  it('keeps the last value when a read fails, saying why', async () => {
    const store = make();
    const dev = fakeDev();
    store.start(dev);
    await tick(0);
    dev.next = [new Error('timeout')];
    await tick(POLL_BATTERY_MS);
    expect(store.get().current?.level).toBe(80);
    expect(store.get().error).toBe('asleep');
    dev.next = [null];
    await tick(POLL_BATTERY_MS);
    expect(store.get().error).toBe('failed'); // an unknown reply
    await tick(POLL_BATTERY_MS); // answers again
    expect(store.get().error).toBeNull();
    const wired = fakeDev({ kind: 'wired', connection: 'usb' });
    wired.next = [new Error('x')];
    store.start(wired);
    await tick(0);
    expect(store.get().error).toBe('failed');
  });

  it('drops a late read from a keyboard that was replaced', async () => {
    const store = make();
    const slow = fakeDev();
    let release!: () => void;
    slow.readBattery = () => new Promise<BatteryReading | null>((res) => (release = () => res(r(11, 0x01))));
    store.start(slow);
    await tick(0);
    const fast = fakeDev({ connection: 'bluetooth' });
    store.start(fast);
    await tick(0);
    release();
    await tick(0);
    expect(store.get().current).toMatchObject({ level: 80 });
    expect(store.get().connection).toBe('bluetooth');
  });
});

describe('battery store: refresh', () => {
  it('reads on demand, at most once per 3 seconds', async () => {
    const store = make();
    const dev = fakeDev();
    store.start(dev);
    await tick(0);
    expect(dev.reads).toBe(1);
    dev.last = r(70, 0x01);
    await tick(MIN_REFRESH_MS);
    expect((await store.refresh(dev))?.level).toBe(70);
    expect(dev.reads).toBe(2);
    dev.last = r(69, 0x01);
    expect((await store.refresh(dev))?.level).toBe(70); // too soon: the last result
    expect(dev.reads).toBe(2);
    await tick(MIN_REFRESH_MS);
    expect((await store.refresh(dev))?.level).toBe(69);
  });

  it('shares a read that is already running', async () => {
    const store = make();
    const dev = fakeDev();
    store.start(dev);
    await tick(MIN_REFRESH_MS);
    const [a, b] = await Promise.all([store.refresh(dev), store.refresh(dev)]);
    expect(a).toEqual(b);
    expect(dev.reads).toBe(2);
  });

  it('ignores a device that is not the connected one', async () => {
    const store = make();
    store.start(fakeDev());
    await tick(0);
    expect(await store.refresh(fakeDev())).toBeNull();
    expect(await store.refresh(null)).toBeNull();
  });
});

describe('battery store: history', () => {
  it('records readings tagged with connection and lights, and saves them', async () => {
    const store = make();
    const dev = fakeDev({ connection: 'bluetooth' });
    store.start(dev);
    await tick(0);
    store.setLive(true);
    dev.last = r(79, 0x01);
    await tick(POLL_BATTERY_MS);
    const samples = store.get().log.samples;
    expect(samples.map((s) => [s.level, s.connection, s.lights])).toEqual([
      [80, 'bluetooth', 'on'],
      [79, 'bluetooth', 'live'],
    ]);
    expect(JSON.parse(storage.getItem('mk75.battery')!).samples).toHaveLength(2);
    // a new store reads it back
    expect(make().get().log.samples).toHaveLength(2);
  });

  it('does not log the simulator', async () => {
    const store = make();
    store.start(fakeDev({ simulated: true }));
    await tick(0);
    expect(store.get().current).not.toBeNull();
    expect(store.get().log.samples).toHaveLength(0);
    expect(storage.getItem('mk75.battery')).toBeNull();
  });

  it('survives damaged storage, clears and merges', async () => {
    storage.setItem('mk75.battery', '{"v":1,"samples":"nope"}');
    storage.setItem('mk75.battery.notify', 'garbage');
    const store = make();
    expect(store.get().log.samples).toHaveLength(0);
    expect(store.get().notify).toEqual({ low: true, full: true });
    const dev = fakeDev();
    store.start(dev);
    await tick(0);
    const older = Math.floor(clock / 1000) - 10 * 86400;
    store.mergeHistory({ v: 1, samples: [{ t: older, level: 50, state: 'battery', connection: 'receiver', lights: 'on' }], lifetime: { firstSeen: older, chargedPercent: 0, fullCharges: 0 } });
    expect(store.get().log.samples.map((s) => s.t)).toEqual([older, Math.floor(clock / 1000)]);
    store.clearHistory();
    expect(store.get().log.samples).toHaveLength(0);
    expect(storage.getItem('mk75.battery')).toBeNull();
  });
});

describe('battery store: notifications', () => {
  it('warns once at 20 % and once at 10 %, and re-arms after charging', async () => {
    const store = make();
    const dev = fakeDev();
    dev.next = [r(25, 1), r(19, 1), r(18, 1), r(9, 1), r(8, 1), r(30, 0x10), r(19, 1)];
    store.start(dev);
    for (let i = 0; i < 7; i++) await tick(i === 5 ? POLL_BATTERY_MS : i === 6 ? POLL_CHARGING_MS : POLL_BATTERY_MS);
    expect(sent.map(([t, b]) => `${t}: ${b}`)).toEqual([
      'MK75 battery low: Keyboard battery is at 19%. Plug in the cable to charge.',
      'MK75 battery low: Keyboard battery is at 9%. Plug in the cable to charge.',
      'MK75 battery low: Keyboard battery is at 19%. Plug in the cable to charge.',
    ]);
  });

  it('says once when the battery is full, and not when that alert is turned off', async () => {
    const store = make();
    const dev = fakeDev({ kind: 'wired', connection: 'usb' });
    dev.next = [r(95, 0x10), r(100, 0x10), r(100, 0x10), r(100, 0x10)];
    store.start(dev);
    await tick(0);
    for (let i = 0; i < 3; i++) await tick(POLL_CHARGING_MS);
    expect(sent).toEqual([['MK75 is fully charged', 'You can unplug the cable.']]);

    sent = [];
    const quiet = make();
    quiet.setNotify({ full: false, low: false });
    expect(JSON.parse(storage.getItem('mk75.battery.notify')!)).toEqual({ low: false, full: false });
    const d2 = fakeDev({ kind: 'wired', connection: 'usb' });
    d2.next = [r(100, 0x11), r(15, 0x01)];
    quiet.start(d2);
    await tick(0);
    await tick(POLL_CHARGING_MS);
    expect(sent).toEqual([]);
  });
});
