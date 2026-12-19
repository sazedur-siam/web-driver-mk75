import { describe, expect, it } from 'vitest';
import issue31 from '../protocol/fixtures/issue31-wireless.json';
import { MockMk75 } from '../protocol/mock';
import { Mk75 } from '../protocol/mk75';
import { WirelessLink } from '../protocol/wireless/link';
import { MockWirelessIO } from '../protocol/wireless/mockWireless';
import { Mk75Wireless } from '../protocol/wireless/mk75Wireless';
import { defaultSettings, GAME_KEYS, GAME_TEMPLATES, planGameModeOn } from '../protocol/gameMode';
import { buildBackup, parseBackup, restoreBackup, type BackupFile } from './backup';
import { batteryStore } from './batteryStore';
import { ecoStore } from './ecoStore';
import { defaultEcoSettings } from '../protocol/eco';
import { gameModeStore, selectedSetup } from './gameModeStore';
import { macroStore } from './macroStore';
import type { DeviceSnapshot } from './useDevice';

const read = async (d: { readProfile(): Promise<Uint8Array>; readKeyMatrix(): Promise<Uint8Array>; readRgbTable(): Promise<Uint8Array> }): Promise<DeviceSnapshot> => ({
  profile: await d.readProfile(),
  matrix: await d.readKeyMatrix(),
  rgbTable: await d.readRgbTable(),
});
const wireless = () => {
  const io = new MockWirelessIO();
  return { io, dev: new Mk75Wireless(new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), '3632') };
};

describe('backup', () => {
  it('saves the side lights and restores them, changing only those bytes of the config block', async () => {
    macroStore.replaceAll({ macros: [], assignments: {} });
    const { io, dev } = wireless();
    const snap = await read(dev);
    const file = parseBackup(JSON.stringify(buildBackup(snap, await dev.readSideLights())));
    expect(file.sideLights).toEqual({ mode: 3, colour: 0, brightness: 4, speed: 4 });

    await dev.writeSideLights({ mode: 1, colour: 5, brightness: 0, speed: 2 }); // changed after the backup
    const before = new Uint8Array(io.led);
    const res = await restoreBackup(dev, snap, file);
    expect(res.notes).toEqual([]);
    expect([...io.led.subarray(0x12, 0x16)]).toEqual([3, 0, 4, 4]);
    const moved = [...io.led].flatMap((v, i) => (v === before[i] ? [] : [i]));
    expect(moved).toEqual([0x12, 0x13, 0x14, 0x15]);
  });

  it('an older backup without side lights leaves them as they are', async () => {
    const { io, dev } = wireless();
    const snap = await read(dev);
    const file = parseBackup(JSON.stringify({ ...buildBackup(snap), sideLights: undefined }));
    expect(file.sideLights).toBeUndefined();
    await dev.writeSideLights({ mode: 4, colour: 6 });
    await restoreBackup(dev, snap, file);
    expect([...io.led.subarray(0x12, 0x14)]).toEqual([4, 6]);
  });

  it('skips the side lights on a board without them, and says so', async () => {
    const dev = new Mk75(new MockMk75(), { readDelayMs: 0, writeDelayMs: 0 });
    const snap = await read(dev);
    const file = parseBackup(JSON.stringify(buildBackup(snap, { mode: 3, colour: 2, brightness: 4, speed: 4 })));
    const res = await restoreBackup(dev, snap, file);
    expect(res.notes).toHaveLength(1);
    expect(res.notes[0]).toMatch(/side lights/);
  });

  it('rejects damaged files before anything is written', async () => {
    const { dev } = wireless();
    const good = buildBackup(await read(dev), await dev.readSideLights());
    expect(() => parseBackup(JSON.stringify({ ...good, format: 'other' }))).toThrow(/Not a Lingbao/);
    expect(() => parseBackup(JSON.stringify({ ...good, keyMatrix: '00' }))).toThrow(/truncated/);
    expect(() => parseBackup(JSON.stringify({ ...good, profile: undefined }))).toThrow(/truncated/);
    expect(() => parseBackup(JSON.stringify({ ...good, sideLights: { mode: 9 } }))).toThrow(/side lights/);
    expect(() => parseBackup(JSON.stringify({ ...good, sideLights: 'steady' }))).toThrow(/side lights/);
    // Out-of-range fields are dropped, like in profiles; the valid ones are kept.
    expect(parseBackup(JSON.stringify({ ...good, sideLights: { mode: 2, colour: 99 } })).sideLights).toEqual({ mode: 2 });
  });

  it('carries the game mode setups; restoring keeps them and forgets an active game mode', async () => {
    macroStore.replaceAll({ macros: [], assignments: {} });
    const mock = new MockMk75();
    const dev = new Mk75(mock, { readDelayMs: 0, writeDelayMs: 0 });
    gameModeStore.restoreSettings(defaultSettings());
    gameModeStore.add(GAME_TEMPLATES.find((t) => t.name === 'Shooter')!);
    const settings = gameModeStore.settings();
    expect(settings.setups.map((s) => s.name)).toEqual(['Basic', 'Shooter']);
    const snap = await read(dev);
    const file = parseBackup(JSON.stringify(buildBackup(snap)));
    expect(file.gameMode).toEqual(settings);

    // Game mode turned on (with another setup) after the backup was taken, then the backup is restored:
    // the restored key map replaces game mode's changes, so the record is dropped and the backup's setups return.
    gameModeStore.remove(settings.selected);
    gameModeStore.setActive(planGameModeOn(snap.matrix, snap.profile, selectedSetup()).record, [], 'Basic');
    await restoreBackup(dev, snap, file);
    expect(gameModeStore.settings()).toEqual(settings);
    expect(gameModeStore.get().active).toBeNull();

    // Backups from before setups hold the fixed options: they come back as one setup.
    const legacy = parseBackup(JSON.stringify({ ...buildBackup(snap), gameMode: { disableWin: true, disableCaps: false, neverSleep: true, lighting: 'keep' } }));
    expect(legacy.gameMode?.setups).toHaveLength(1);
    expect(legacy.gameMode?.setups[0]).toMatchObject({ keys: [{ index: GAME_KEYS.win, code: 0 }], neverSleep: true, lighting: { kind: 'keep' } });

    // Older backups have no game mode field; damaged ones are refused.
    const old: Partial<BackupFile> = buildBackup(snap);
    delete old.gameMode;
    expect(parseBackup(JSON.stringify(old)).gameMode).toBeUndefined();
    expect(() => parseBackup(JSON.stringify({ ...buildBackup(snap), gameMode: { lighting: 'disco' } }))).toThrow(/game mode/);
    expect(() => parseBackup(JSON.stringify({ ...buildBackup(snap), gameMode: { setups: [], selected: 'x' } }))).toThrow(/game mode/);
  });

  it('merges battery history on restore instead of erasing newer readings, and rejects damaged history', async () => {
    macroStore.replaceAll({ macros: [], assignments: {} });
    batteryStore.clearHistory();
    const dev = new Mk75(new MockMk75(), { readDelayMs: 0, writeDelayMs: 0 });
    const snap = await read(dev);
    const now = Math.floor(Date.now() / 1000);
    const t1 = now - 3600;
    const t2 = now - 1800;
    batteryStore.mergeHistory({
      v: 1,
      samples: [{ t: t1, level: 75, state: 'battery', connection: 'receiver', lights: 'on' }],
      lifetime: { firstSeen: t1, chargedPercent: 20, fullCharges: 1 },
    });
    const file = parseBackup(JSON.stringify(buildBackup(snap)));
    expect(file.battery?.samples).toHaveLength(1);

    // A newer reading arrives after the backup was taken; restoring keeps both.
    batteryStore.mergeHistory({
      v: 1,
      samples: [{ t: t2, level: 70, state: 'battery', connection: 'receiver', lights: 'on' }],
      lifetime: { firstSeen: t1, chargedPercent: 40, fullCharges: 1 },
    });
    await restoreBackup(dev, snap, file);
    expect(batteryStore.get().log.samples.map((s) => s.t)).toEqual([t1, t2]);
    expect(batteryStore.get().log.lifetime.chargedPercent).toBe(40);

    expect(() => parseBackup(JSON.stringify({ ...buildBackup(snap), battery: { v: 99 } }))).toThrow(/battery/);
    batteryStore.clearHistory();
  });

  it('carries eco mode settings in backups and rejects damaged eco settings', async () => {
    macroStore.replaceAll({ macros: [], assignments: {} });
    ecoStore.restoreSettings(defaultEcoSettings());
    ecoStore.updateSettings({ enabled: true, threshold: 25, restoreAbove: 40, live: 'pause' });
    const expected = ecoStore.settings();
    const dev = new Mk75(new MockMk75(), { readDelayMs: 0, writeDelayMs: 0 });
    const snap = await read(dev);
    const file = parseBackup(JSON.stringify(buildBackup(snap)));
    expect(file.eco).toEqual(expected);

    ecoStore.updateSettings({ enabled: false, threshold: 15 });
    await restoreBackup(dev, snap, file);
    expect(ecoStore.settings()).toEqual(expected);
    expect(ecoStore.get().active).toBeNull();

    expect(() => parseBackup(JSON.stringify({ ...buildBackup(snap), eco: { v: 1, enabled: 'yes' } }))).toThrow(/eco mode/);
    ecoStore.restoreSettings(defaultEcoSettings());
  });

  it('rejects a layout-B backup on classic Mk75 before any writes or store changes', async () => {
    const mock = new MockMk75();
    const dev = new Mk75(mock, { readDelayMs: 0, writeDelayMs: 0 });
    const snap = await read(dev);
    macroStore.replaceAll({ macros: [{ id: 'keep', name: 'Keep', events: [] }], assignments: {} });
    gameModeStore.restoreSettings(defaultSettings());
    gameModeStore.add(GAME_TEMPLATES.find((t) => t.name === 'Shooter')!);
    ecoStore.restoreSettings(defaultEcoSettings());
    ecoStore.updateSettings({ enabled: true, threshold: 35, restoreAbove: 45 });
    const savedMacros = structuredClone(macroStore.get());
    const savedGameMode = gameModeStore.settings();
    const savedEco = ecoStore.settings();

    const backup = parseBackup(
      JSON.stringify({
        ...buildBackup(snap),
        profile: issue31.snapshot.profile,
        keyMatrix: issue31.snapshot.keyMatrix,
        rgbTable: issue31.snapshot.rgbTable,
        macros: { macros: [], assignments: {} },
        gameMode: defaultSettings(),
        eco: defaultEcoSettings(),
      }),
    );

    await expect(restoreBackup(dev, snap, backup)).rejects.toThrow(/slot 59/);
    expect(mock.writes).toEqual([]);
    expect(macroStore.get()).toEqual(savedMacros);
    expect(gameModeStore.settings()).toEqual(savedGameMode);
    expect(ecoStore.settings()).toEqual(savedEco);
    expect(await dev.readKeyMatrix()).toEqual(snap.matrix);
    macroStore.replaceAll({ macros: [], assignments: {} });
    gameModeStore.restoreSettings(defaultSettings());
    ecoStore.restoreSettings(defaultEcoSettings());
  });

  it('rejects a classic backup on Mk75Wireless before palette writes or store changes', async () => {
    const classicDev = new Mk75(new MockMk75(), { readDelayMs: 0, writeDelayMs: 0 });
    const classicSnap = await read(classicDev);
    const { io, dev } = wireless();
    const wlSnap = await read(dev);
    const beforePalette = new Uint8Array(io.palette);
    const beforeLed = new Uint8Array(io.led);
    const beforeLayer = new Uint8Array(io.layers[0]);

    macroStore.replaceAll({ macros: [{ id: 'keep', name: 'Keep', events: [] }], assignments: {} });
    ecoStore.restoreSettings(defaultEcoSettings());
    ecoStore.updateSettings({ enabled: true, threshold: 35, restoreAbove: 45 });
    const savedMacros = structuredClone(macroStore.get());
    const savedEco = ecoStore.settings();

    const backup = parseBackup(
      JSON.stringify({
        ...buildBackup(classicSnap),
        macros: { macros: [], assignments: {} },
        eco: defaultEcoSettings(),
      }),
    );

    await expect(restoreBackup(dev, wlSnap, backup)).rejects.toThrow();
    expect(io.palette).toEqual(beforePalette);
    expect(io.led).toEqual(beforeLed);
    expect(io.layers[0]).toEqual(beforeLayer);
    expect(macroStore.get()).toEqual(savedMacros);
    expect(ecoStore.settings()).toEqual(savedEco);
    macroStore.replaceAll({ macros: [], assignments: {} });
    ecoStore.restoreSettings(defaultEcoSettings());
  });
});
