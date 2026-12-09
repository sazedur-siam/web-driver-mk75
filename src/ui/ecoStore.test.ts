import { describe, expect, it } from 'vitest';
import { P_SLEEP } from '../protocol/byteRecord';
import { decodeBattery } from '../protocol/device';
import { parseProfile } from '../protocol/lighting';
import { WirelessLink } from '../protocol/wireless/link';
import { Mk75Wireless } from '../protocol/wireless/mk75Wireless';
import { MockWirelessIO } from '../protocol/wireless/mockWireless';
import { createEcoStore } from './ecoStore';
import type { DeviceApi, DeviceSnapshot } from './useDevice';

class FakeStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

async function fakeApi() {
  const io = new MockWirelessIO();
  io.led[0x18] = 0; // sleep Never (0xFF in profile view)
  const dev = new Mk75Wireless(new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), '3632');
  dev.connection = 'receiver';
  let snap: DeviceSnapshot = {
    profile: await dev.readProfile(),
    matrix: await dev.readKeyMatrix(),
    rgbTable: await dev.readRgbTable(),
  };
  let writes = 0;
  const origWriteProfile = dev.writeProfile.bind(dev);
  dev.writeProfile = async (p) => {
    writes++;
    return origWriteProfile(p);
  };
  const api = {
    get dev() {
      return dev;
    },
    get snap() {
      return snap;
    },
    setSnap(s: DeviceSnapshot) {
      snap = s;
    },
    busy: null as string | null,
    push: () => undefined,
    async run<T>(_label: string, fn: () => Promise<T>) {
      return fn();
    },
  } as unknown as DeviceApi;
  return { io, dev, api, getSnap: () => snap, getWrites: () => writes };
}

describe('ecoStore', () => {
  it('writes once below threshold, updates snap.profile for LiveTab Stop, and restores on charge', async () => {
    const storage = new FakeStorage();
    const notices: string[] = [];
    const store = createEcoStore({ storage, nowIso: () => '2026-12-09T00:00:00Z', notifier: (t) => notices.push(t) });
    store.updateSettings({ enabled: true, threshold: 20, restoreAbove: 30 });
    const { io, dev, api, getSnap, getWrites } = await fakeApi();
    const origLed = new Uint8Array(io.led);

    // 19 % on battery -> turns eco on
    await store.react(api, decodeBattery(19, 0x01), false);
    expect(store.get().active).not.toBeNull();
    expect(store.get().banner).toBe(true);
    expect(notices).toEqual(['MK75 battery 19%: eco mode on']);
    expect(getWrites()).toBe(1);
    expect(io.led[0x12]).toBe(0); // side lights off

    // snap.profile holds eco's dimmed/short-sleep profile, so LiveTab Stop rewrites eco's profile instead of undoing eco
    expect(getSnap().profile[P_SLEEP]).toBe(4);
    expect(parseProfile(getSnap().profile).perMode[0].brightness).toBe(1);

    // A second low reading does not write again
    await store.react(api, decodeBattery(18, 0x01), false);
    expect(getWrites()).toBe(1);

    // Simulate LiveTab Stop writing snap.profile back to the device
    await dev.writeProfile(getSnap().profile);

    // Plugging in the cable restores the exact original LED block
    await store.react(api, decodeBattery(22, 0x10), false);
    expect(store.get().active).toBeNull();
    expect(store.get().banner).toBe(false);
    expect(io.led).toEqual(origLed);
    expect(getSnap().profile[P_SLEEP]).toBe(0xff);
  });

  it('snoozes until the next charge when dismissed with Not now', async () => {
    const store = createEcoStore({ storage: new FakeStorage(), nowIso: () => 'now', notifier: () => undefined });
    store.updateSettings({ enabled: true });
    const { api } = await fakeApi();

    await store.react(api, decodeBattery(18, 0x01), false);
    expect(store.get().active).not.toBeNull();

    // User clicks "Not now" -> restores and snoozes
    await store.turnOff(api, { snooze: true });
    expect(store.get().active).toBeNull();
    expect(store.get().snoozedUntilCharge).toBe(true);

    // Stays off on subsequent low readings
    await store.react(api, decodeBattery(15, 0x01), false);
    expect(store.get().active).toBeNull();

    // Charging clears snooze, so unplugging still low can trigger again
    await store.react(api, decodeBattery(25, 0x10), false);
    expect(store.get().snoozedUntilCharge).toBe(false);
    await store.react(api, decodeBattery(19, 0x01), false);
    expect(store.get().active).not.toBeNull();
  });

  it('defers profile writes while Game mode is on, then applies them once Game mode turns off', async () => {
    const store = createEcoStore({ storage: new FakeStorage(), nowIso: () => 'now', notifier: () => undefined });
    store.updateSettings({ enabled: true });
    const { io, api, getWrites } = await fakeApi();

    // Game mode is on when battery drops to 18 %: side lights turn off now, profile waits
    await store.react(api, decodeBattery(18, 0x01), true);
    expect(store.get().active?.deferred).toBe(true);
    expect(getWrites()).toBe(0);
    expect(io.led[0x12]).toBe(0);

    // Game mode turns off while battery is still 18 %: deferred profile write now runs
    await store.react(api, decodeBattery(18, 0x01), false);
    expect(store.get().active?.deferred).toBe(false);
    expect(getWrites()).toBe(1);
    expect(io.led[0x18]).toBe(4);
  });
});
