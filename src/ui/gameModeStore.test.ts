import { afterEach, describe, expect, it, vi } from 'vitest';
import { P_SLEEP } from '../protocol/byteRecord';
import { defaultSettings, gameModeStatus, planGameModeOn, WASD_LIGHTING } from '../protocol/gameMode';
import { Mk75 } from '../protocol/mk75';
import { MockMk75 } from '../protocol/mock';
import { BLOCKED_MSG, canRecover, gameModeStore, recoveryBlocked, selectedSetup, turnGameModeOff, turnGameModeOn } from './gameModeStore';

afterEach(() => {
  gameModeStore.restoreSettings(defaultSettings());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Api = Parameters<typeof turnGameModeOn>[0];
const apiFor = async (dev: InstanceType<typeof Mk75>): Promise<Api> => {
  const snap = { matrix: await dev.readKeyMatrix(), profile: await dev.readProfile(), rgbTable: await dev.readRgbTable() };
  return { dev, snap, setSnap: vi.fn(), push: vi.fn(), run: async (_label, f) => f() };
};

const memStorage = () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { setItem: (k: string, v: string) => storage.set(k, v), getItem: (k: string) => storage.get(k) ?? null, removeItem: (k: string) => storage.delete(k) });
  return storage;
};

it.each(['matrix acknowledgement', 'LED page', 'readback'] as const)('retains undo across a failed %s, retry and Turn Off', async (failure) => {
  const storage = memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const snap = { matrix: await dev.readKeyMatrix(), profile: await dev.readProfile(), rgbTable: await dev.readRgbTable() };
  const api: Api = { dev, snap, setSnap: vi.fn(), push: vi.fn(), run: async (_label, f) => f() };
  const zones = failure === 'LED page';
  gameModeStore.update({ ...selectedSetup(), neverSleep: true, lighting: zones ? WASD_LIGHTING : { kind: 'keep' } });
  if (failure === 'matrix acknowledgement') {
    const write = dev.writeKeyMatrix.bind(dev);
    vi.spyOn(dev, 'writeKeyMatrix').mockImplementationOnce(async (matrix) => {
      await write(matrix);
      throw new Error('interrupted');
    });
  } else if (zones) {
    vi.spyOn(dev, 'writeLedMatrix').mockRejectedValueOnce(new Error('interrupted'));
  } else {
    vi.spyOn(dev, 'readKeyMatrix').mockResolvedValueOnce(snap.matrix).mockRejectedValueOnce(new Error('interrupted'));
  }
  await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');
  const saved = JSON.parse(storage.get('mk75.gamemode')!);
  expect(saved.pending).toBe(true);
  expect(saved.active.keys.length).toBeGreaterThan(0);
  expect(canRecover(dev)).toBe(true);
  expect(io.matrix).not.toEqual(snap.matrix);
  await turnGameModeOn(api);
  expect(gameModeStore.get().active).toEqual(saved.active);
  expect(gameModeStore.get().pending).toBe(false);
  await turnGameModeOff(api);
  expect(io.matrix).toEqual(snap.matrix);
  expect(io.profile).toEqual(snap.profile);
  expect(gameModeStore.get().active).toBeNull();
});

it('a second device cannot recover, undo or auto-clear a record; the record is preserved', async () => {
  memStorage();
  const io1 = new MockMk75();
  const dev1 = new Mk75(io1, { readDelayMs: 0, writeDelayMs: 0 });
  const api1 = await apiFor(dev1);
  const io2 = new MockMk75();
  const dev2 = new Mk75(io2, { readDelayMs: 0, writeDelayMs: 0 });
  const api2 = await apiFor(dev2);
  const before2 = { matrix: new Uint8Array(io2.matrix), profile: new Uint8Array(io2.profile) };

  await turnGameModeOn(api1);
  const record = gameModeStore.get().active;
  expect(record).not.toBeNull();
  expect(canRecover(dev1)).toBe(true);
  expect(canRecover(dev2)).toBe(false);
  expect(recoveryBlocked(dev2)).toBe(true);
  // Same model, same transport class, matching snapshot kinds: still unverified (exact object required).
  expect(dev2.kind).toBe(dev1.kind);
  expect(dev2.transport.name).toBe(dev1.transport.name);

  await expect(turnGameModeOff(api2)).rejects.toThrow(BLOCKED_MSG);
  await expect(turnGameModeOn(api2)).rejects.toThrow(BLOCKED_MSG);
  expect(canRecover(dev1)).toBe(true);
  expect(gameModeStore.get().active).toEqual(record);
  expect(io2.matrix).toEqual(before2.matrix);
  expect(io2.profile).toEqual(before2.profile);

  // The original device still recovers normally.
  await turnGameModeOff(api1);
  expect(gameModeStore.get().active).toBeNull();
  expect(io1.matrix).toEqual(api1.snap!.matrix);
});

it('an unverified attachment after reload cannot write the record; forgetting clears the block with no writes', async () => {
  const storage = memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  await turnGameModeOn(api);
  const matrixAfterOn = new Uint8Array(io.matrix);
  const profileAfterOn = new Uint8Array(io.profile);
  const record = gameModeStore.get().active;
  expect(record).not.toBeNull();

  // Reload the store from storage and attach to the same simulated keyboard again.
  vi.resetModules();
  const reloaded = await import('./gameModeStore');
  const devAfterReload = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const apiAfterReload = await apiFor(devAfterReload);
  expect(reloaded.canRecover(dev)).toBe(false);
  expect(reloaded.recoveryBlocked(devAfterReload)).toBe(true);
  await expect(reloaded.turnGameModeOff(apiAfterReload)).rejects.toThrow(BLOCKED_MSG);
  await expect(reloaded.turnGameModeOn(apiAfterReload)).rejects.toThrow(BLOCKED_MSG);
  expect(reloaded.gameModeStore.get().active).toEqual(record);
  expect(JSON.parse(storage.get('mk75.gamemode')!).active).toEqual(JSON.parse(JSON.stringify(record)));

  reloaded.gameModeStore.clearRecord();
  expect(reloaded.gameModeStore.get().active).toBeNull();
  expect(io.matrix).toEqual(matrixAfterOn);
  expect(io.profile).toEqual(profileAfterOn);
  // Turn off the still-applied changes directly on the simulator, then a fresh turn-on works on the new attachment.
  io.matrix.set(api.snap!.matrix);
  io.profile.set(api.snap!.profile);
  await reloaded.turnGameModeOn(apiAfterReload);
  expect(reloaded.gameModeStore.get().active).not.toBeNull();
});

it('a legacy record without an attachment is preserved and cannot be used for writes', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  const record = planGameModeOn(api.snap!.matrix, api.snap!.profile, selectedSetup()).record;
  gameModeStore.setActive(record, [], 'Basic');
  const before = { matrix: new Uint8Array(io.matrix), profile: new Uint8Array(io.profile) };
  expect(canRecover(dev)).toBe(false);
  expect(recoveryBlocked(dev)).toBe(true);
  // Pure status against the untouched snapshot is off (nothing applied); blocked status (below) is what stops writes.
  expect(gameModeStatus(record, api.snap!.matrix, api.snap!.profile)).toBe('off');
  await expect(turnGameModeOff(api)).rejects.toThrow(BLOCKED_MSG);
  await expect(turnGameModeOn(api)).rejects.toThrow(BLOCKED_MSG);
  expect(gameModeStore.get().active).toEqual(record);
  expect(io.matrix).toEqual(before.matrix);
  expect(io.profile).toEqual(before.profile);
});

it('retry keeps the frozen interrupted setup and original before-values across a setup change', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  const original = selectedSetup();
  gameModeStore.update({ ...original, name: 'FrozenSetup', neverSleep: true });
  let finishRead!: (matrix: Uint8Array) => void;
  vi.spyOn(dev, 'readKeyMatrix').mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
  const write = dev.writeKeyMatrix.bind(dev);
  vi.spyOn(dev, 'writeKeyMatrix').mockImplementationOnce(async (matrix) => {
    await write(matrix);
    throw new Error('interrupted');
  });
  const attempt = turnGameModeOn(api);
  gameModeStore.add(selectedSetup());
  gameModeStore.update({ ...selectedSetup(), name: 'OtherSetup', keys: [], neverSleep: false });
  finishRead(api.snap!.matrix);
  await expect(attempt).rejects.toThrow('interrupted');
  const saved = gameModeStore.get().active;
  expect(saved).not.toBeNull();
  expect(gameModeStore.get().pending).toBe(true);
  expect(gameModeStore.get().activeName).toBe('FrozenSetup');

  // Starting and retrying keep the original setup despite switching during the first read.
  await turnGameModeOn(api);
  expect(gameModeStore.get().active).toEqual(saved);
  expect(gameModeStore.get().activeName).toBe('FrozenSetup');
  expect(gameModeStore.get().pending).toBe(false);

  await turnGameModeOff(api);
  expect(io.matrix).toEqual(api.snap!.matrix);
  expect(io.profile).toEqual(api.snap!.profile);
});

it('backup restore (restoreSettings) is the intentional boundary: record, pending and binding are dropped, setups kept', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  await turnGameModeOn(api);
  expect(gameModeStore.get().active).not.toBeNull();
  expect(canRecover(dev)).toBe(true);

  const settings = gameModeStore.settings();
  gameModeStore.restoreSettings(settings);
  expect(gameModeStore.get().active).toBeNull();
  expect(gameModeStore.get().pending).toBe(false);
  expect(canRecover(dev)).toBe(false);
  expect(gameModeStore.settings()).toEqual(settings);
  // Keyboard restored by the backup logic (simulated directly): a fresh turn-on works on the same attachment.
  io.matrix.set(api.snap!.matrix);
  io.profile.set(api.snap!.profile);
  await turnGameModeOn(api);
  expect(gameModeStore.get().active).not.toBeNull();
});

describe('confirmed recovery after reconnect or reload', () => {
  it('allows explicitly confirmed undo on the same keyboard after reload while keeping unconfirmed calls blocked', async () => {
    memStorage();
    const io = new MockMk75();
    const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
    const api = await apiFor(dev);
    gameModeStore.update({ ...selectedSetup(), neverSleep: true });
    await turnGameModeOn(api);

    vi.resetModules();
    const reloaded = await import('./gameModeStore');
    const devAfterReload = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
    const apiAfterReload = await apiFor(devAfterReload);
    expect(reloaded.recoveryBlocked(devAfterReload)).toBe(true);
    await expect(reloaded.turnGameModeOff(apiAfterReload)).rejects.toThrow(BLOCKED_MSG);
    await expect(reloaded.turnGameModeOn(apiAfterReload)).rejects.toThrow(BLOCKED_MSG);

    await reloaded.turnGameModeOff(apiAfterReload, { allowUnverified: true });
    expect(io.matrix).toEqual(api.snap!.matrix);
    expect(io.profile).toEqual(api.snap!.profile);
    expect(reloaded.gameModeStore.get().active).toBeNull();
    expect(reloaded.gameModeStore.get().pending).toBe(false);
  });

  it('restores only matching bytes when confirming undo for a legacy unbound record', async () => {
    memStorage();
    const io = new MockMk75();
    const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
    const api = await apiFor(dev);
    gameModeStore.update({ ...selectedSetup(), neverSleep: true });
    const plan = planGameModeOn(api.snap!.matrix, api.snap!.profile, selectedSetup());
    io.matrix.set(plan.matrix);
    // Simulate a manual sleep change after Game Mode was applied: confirmed undo must keep it.
    io.profile[P_SLEEP] = 2;
    gameModeStore.setActive(plan.record, [], 'Basic');

    await expect(turnGameModeOff(api)).rejects.toThrow(BLOCKED_MSG);
    await turnGameModeOff(api, { allowUnverified: true });
    expect(io.matrix).toEqual(api.snap!.matrix);
    expect(io.profile[P_SLEEP]).toBe(2);
    expect(gameModeStore.get().active).toBeNull();
  });

  it('keeps unconfirmed calls blocked on a foreign device', async () => {
    memStorage();
    const dev1 = new Mk75(new MockMk75(), { readDelayMs: 0, writeDelayMs: 0 });
    const api1 = await apiFor(dev1);
    const io2 = new MockMk75();
    const dev2 = new Mk75(io2, { readDelayMs: 0, writeDelayMs: 0 });
    const api2 = await apiFor(dev2);
    const before2 = { matrix: new Uint8Array(io2.matrix), profile: new Uint8Array(io2.profile) };

    await turnGameModeOn(api1);
    await expect(turnGameModeOff(api2)).rejects.toThrow(BLOCKED_MSG);
    await expect(turnGameModeOn(api2)).rejects.toThrow(BLOCKED_MSG);
    expect(io2.matrix).toEqual(before2.matrix);
    expect(io2.profile).toEqual(before2.profile);
    await turnGameModeOff(api1);
  });
});
