import { afterEach, describe, expect, it, vi } from 'vitest';
import { P_SLEEP } from '../protocol/byteRecord';
import { decodeBattery } from '../protocol/device';
import { defaultSettings } from '../protocol/gameMode';
import { parseProfile } from '../protocol/lighting';
import { WirelessLink } from '../protocol/wireless/link';
import { Mk75Wireless } from '../protocol/wireless/mk75Wireless';
import { MockWirelessIO } from '../protocol/wireless/mockWireless';
import { createEcoStore, ECO_BLOCKED_MSG } from './ecoStore';
import { deviceGameModeStatus, gameModeStore, selectedSetup, turnGameModeOff, turnGameModeOn } from './gameModeStore';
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
  afterEach(() => {
    gameModeStore.restoreSettings(defaultSettings());
    vi.restoreAllMocks();
  });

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

  it('restores sleep cleanly across Eco + interrupted Game mode retry + Turn Off + Eco off', async () => {
    const store = createEcoStore({ storage: new FakeStorage(), nowIso: () => 'now', notifier: () => undefined });
    store.updateSettings({ enabled: true, sleepCode: 2 });
    const { io, dev, api } = await fakeApi();
    io.led[0x18] = 10; // initial 5-minute sleep
    api.setSnap({ ...api.snap!, profile: await dev.readProfile() });
    const origLed = new Uint8Array(io.led);

    // 1. Eco turns on: sleep 10 -> 2, backlight dimmed, side lights off
    await store.react(api, decodeBattery(18, 0x01), deviceGameModeStatus(api.dev, api.snap).status !== 'off');
    expect(io.led[0x18]).toBe(2);

    // 2. Game mode (neverSleep: true) is interrupted after writing the profile (lost ack), then retried
    gameModeStore.update({ ...selectedSetup(), neverSleep: true });
    const writeProfile = dev.writeProfile.bind(dev);
    vi.spyOn(dev, 'writeProfile').mockImplementationOnce(async (p) => {
      await writeProfile(p);
      throw new Error('interrupted');
    });
    await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');
    expect(gameModeStore.get().pending).toBe(true);
    expect(io.led[0x18]).toBe(0); // Never on layout B
    expect(deviceGameModeStatus(api.dev, api.snap).status).toBe('partial');

    // Retry completes cleanly and keeps original pre-game-mode sleep (Eco's 2)
    await turnGameModeOn(api);
    expect(gameModeStore.get().pending).toBe(false);
    expect(io.led[0x18]).toBe(0);

    // 3. Game mode turns off -> restores Eco's sleep (2)
    await turnGameModeOff(api);
    expect(io.led[0x18]).toBe(2);

    // 4. Charging turns Eco off -> restores the original LED block and 5-minute sleep (10)
    await store.react(api, decodeBattery(25, 0x10), deviceGameModeStatus(api.dev, api.snap).status !== 'off');
    expect(store.get().active).toBeNull();
    expect(io.led).toEqual(origLed);
  });

  it('defers Eco during a verified pending Game mode write, blocks other attachments, and resumes once cleared', async () => {
    const store = createEcoStore({ storage: new FakeStorage(), nowIso: () => 'now', notifier: () => undefined });
    store.updateSettings({ enabled: true, sleepCode: 4 });
    const { io, dev, api } = await fakeApi();
    gameModeStore.update({ ...selectedSetup(), neverSleep: true });

    // Interrupted Game mode write on this attachment -> pending & verified -> Eco defers profile writes
    vi.spyOn(dev, 'writeKeyMatrix').mockRejectedValueOnce(new Error('interrupted'));
    await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');
    expect(deviceGameModeStatus(api.dev, api.snap)).toEqual({ status: 'partial', blocked: false });
    await store.react(api, decodeBattery(18, 0x01), deviceGameModeStatus(api.dev, api.snap).status !== 'off');
    expect(store.get().active?.deferred).toBe(true);
    expect(io.led[0x18]).toBe(0); // sleep untouched while Game mode is pending

    // On a second attachment, Eco's active record is blocked and cannot transfer onto the second keyboard.
    const second = await fakeApi();
    const beforeSecondLed = new Uint8Array(second.io.led);
    expect(deviceGameModeStatus(second.api.dev, second.api.snap)).toEqual({ status: 'off', blocked: true });
    expect(store.recoveryBlocked(second.dev)).toBe(true);
    await store.react(second.api, decodeBattery(25, 0x01), deviceGameModeStatus(second.api.dev, second.api.snap).status !== 'off');
    await store.react(second.api, decodeBattery(18, 0x01), deviceGameModeStatus(second.api.dev, second.api.snap).status !== 'off');
    expect(store.get().active?.deferred).toBe(true);
    expect(second.io.led).toEqual(beforeSecondLed);

    // Once the user forgets the saved Eco record, the blocked Game mode record does not keep Eco deferred.
    store.clearRecord();
    await store.react(second.api, decodeBattery(18, 0x01), deviceGameModeStatus(second.api.dev, second.api.snap).status !== 'off');
    expect(store.get().active?.deferred).toBe(false);
    expect(second.io.led[0x18]).toBe(4);
  });

  it('does not apply deferred settings or restore side lights onto a second keyboard; original keyboard still recovers', async () => {
    const store = createEcoStore({ storage: new FakeStorage(), nowIso: () => 'now', notifier: () => undefined });
    store.updateSettings({ enabled: true, threshold: 20, restoreAbove: 30, sleepCode: 4 });
    const first = await fakeApi();
    first.io.led[0x12] = 3;
    first.io.led[0x18] = 10;
    first.api.setSnap({ ...first.api.snap!, profile: await first.dev.readProfile() });

    // Board A defers profile writes while Game mode is on and turns side lights off immediately (3 -> 0).
    await store.react(first.api, decodeBattery(18, 0x01), true);
    expect(store.get().active?.deferred).toBe(true);
    expect(first.io.led[0x12]).toBe(0);

    // Board B has sleep 10 and side lights already off (0). Neither above-threshold react nor charging touches B.
    const second = await fakeApi();
    second.io.led[0x12] = 0;
    second.io.led[0x18] = 10;
    second.api.setSnap({ ...second.api.snap!, profile: await second.dev.readProfile() });
    await store.react(second.api, decodeBattery(25, 0x01), false);
    await store.react(second.api, decodeBattery(40, 0x10), false);
    expect(second.io.led[0x18]).toBe(10);
    expect(second.io.led[0x12]).toBe(0);
    expect(store.get().active?.deferred).toBe(true);

    // Unconfirmed manual calls on Board B are rejected.
    await expect(store.turnOff(second.api)).rejects.toThrow(ECO_BLOCKED_MSG);
    await expect(store.turnOn(second.api, 15, { manual: true })).rejects.toThrow(ECO_BLOCKED_MSG);
    expect(second.io.led[0x18]).toBe(10);
    expect(second.io.led[0x12]).toBe(0);

    // Returning to Board A in the same session restores A cleanly.
    await store.react(first.api, decodeBattery(40, 0x10), false);
    expect(store.get().active).toBeNull();
    expect(first.io.led[0x12]).toBe(3);
    expect(first.io.led[0x18]).toBe(10);
  });

  it('requires explicit confirmation to restore an Eco record after reload', async () => {
    const storage = new FakeStorage();
    const store = createEcoStore({ storage, nowIso: () => 'now', notifier: () => undefined });
    store.updateSettings({ enabled: true, sleepCode: 4 });
    const { io, dev, api } = await fakeApi();
    const origLed = new Uint8Array(io.led);

    await store.react(api, decodeBattery(18, 0x01), false);
    expect(io.led[0x18]).toBe(4);
    expect(io.led[0x12]).toBe(0);

    // Recreate store from storage (simulating page reload) and attach a new device instance for the same keyboard.
    const reloaded = createEcoStore({ storage, nowIso: () => 'now', notifier: () => undefined });
    const devAfterReload = new Mk75Wireless(new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), '3632');
    devAfterReload.connection = 'receiver';
    const apiAfterReload = {
      ...api,
      dev: devAfterReload,
      snap: { profile: await devAfterReload.readProfile(), matrix: await devAfterReload.readKeyMatrix(), rgbTable: await devAfterReload.readRgbTable() },
    } as unknown as DeviceApi;
    expect(reloaded.recoveryBlocked(devAfterReload)).toBe(true);
    await expect(reloaded.turnOff(apiAfterReload)).rejects.toThrow(ECO_BLOCKED_MSG);
    expect(io.led[0x18]).toBe(4);
    expect(dev).not.toBe(devAfterReload);

    await reloaded.turnOff(apiAfterReload, { allowUnverified: true });
    expect(reloaded.get().active).toBeNull();
    expect(io.led).toEqual(origLed);
  });
});
