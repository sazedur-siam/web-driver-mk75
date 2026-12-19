import { afterEach, expect, it, vi } from 'vitest';
import { P_SLEEP } from '../protocol/byteRecord';
import { defaultSettings, GAME_KEYS, gameModeStatus, planGameModeOn, WASD_LIGHTING } from '../protocol/gameMode';
import { setKeyCode } from '../protocol/keycodes';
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
  if (failure === 'readback') expect(saved.active.profile.length).toBeGreaterThan(0);
  else expect(saved.active.profile).toEqual([]);
  expect(canRecover(dev)).toBe(true);
  expect(io.matrix).not.toEqual(snap.matrix);
  await turnGameModeOn(api);
  if (failure === 'readback') {
    expect(gameModeStore.get().active).toEqual(saved.active);
  } else {
    expect(gameModeStore.get().active?.keys).toEqual(saved.active.keys);
    expect(gameModeStore.get().active?.profile.length).toBeGreaterThan(0);
  }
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
  expect(saved!.profile).toEqual([]);
  expect(gameModeStore.get().pending).toBe(true);
  expect(gameModeStore.get().activeName).toBe('FrozenSetup');

  // Starting and retrying keep the original setup despite switching during the first read.
  await turnGameModeOn(api);
  expect(gameModeStore.get().active?.keys).toEqual(saved!.keys);
  expect(gameModeStore.get().active?.profile.length).toBeGreaterThan(0);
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

it('does not overwrite a manual sleep change after an interrupted keymap write', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  gameModeStore.update({ ...selectedSetup(), neverSleep: true });
  const write = dev.writeKeyMatrix.bind(dev);
  vi.spyOn(dev, 'writeKeyMatrix').mockImplementationOnce(async (matrix) => {
    await write(matrix);
    throw new Error('interrupted');
  });
  await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');
  expect(gameModeStore.get().active?.profile).toEqual([]);

  io.profile[P_SLEEP] = 0xff;
  await turnGameModeOff(api);
  expect(io.matrix).toEqual(api.snap!.matrix);
  expect(io.profile[P_SLEEP]).toBe(0xff);
});

it('records the current sleep value when retrying after an interrupted keymap write', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  gameModeStore.update({ ...selectedSetup(), neverSleep: true });
  const write = dev.writeKeyMatrix.bind(dev);
  vi.spyOn(dev, 'writeKeyMatrix').mockImplementationOnce(async (matrix) => {
    await write(matrix);
    throw new Error('interrupted');
  });
  await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');

  io.profile[P_SLEEP] = 2;
  await turnGameModeOn(api);
  expect(io.profile[P_SLEEP]).toBe(0xff);
  await turnGameModeOff(api);
  expect(io.matrix).toEqual(api.snap!.matrix);
  expect(io.profile[P_SLEEP]).toBe(2);
});

it('rejects retry when a targeted key changed after an interrupted keymap write', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  const write = dev.writeKeyMatrix.bind(dev);
  vi.spyOn(dev, 'writeKeyMatrix').mockImplementationOnce(async (matrix) => {
    await write(matrix);
    throw new Error('interrupted');
  });
  await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');
  const saved = gameModeStore.get().active;

  io.matrix.set(setKeyCode(io.matrix, GAME_KEYS.caps!, 0x29000000));
  const writesBefore = io.writes.length;
  await expect(turnGameModeOn(api)).rejects.toThrow(/keyboard changed since the interrupted write/);
  expect(io.writes.length).toBe(writesBefore);
  expect(gameModeStore.get().active).toEqual(saved);
});

it('rejects retry when sleep changed after an interrupted profile write', async () => {
  memStorage();
  const io = new MockMk75();
  const dev = new Mk75(io, { readDelayMs: 0, writeDelayMs: 0 });
  const api = await apiFor(dev);
  gameModeStore.update({ ...selectedSetup(), neverSleep: true });
  const write = dev.writeProfile.bind(dev);
  vi.spyOn(dev, 'writeProfile').mockImplementationOnce(async (profile) => {
    await write(profile);
    throw new Error('interrupted');
  });
  await expect(turnGameModeOn(api)).rejects.toThrow('interrupted');
  const saved = gameModeStore.get().active;
  expect(saved?.profile.length).toBeGreaterThan(0);

  io.profile[P_SLEEP] = 2;
  const writesBefore = io.writes.length;
  await expect(turnGameModeOn(api)).rejects.toThrow(/keyboard changed since the interrupted write/);
  expect(io.writes.length).toBe(writesBefore);
  expect(gameModeStore.get().active).toEqual(saved);
});
