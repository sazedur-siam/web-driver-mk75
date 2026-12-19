import { describe, expect, it } from 'vitest';
import issue31 from '../protocol/fixtures/issue31-wireless.json';
import { MK75_KEYS } from '../device/mk75Layout';
import { encodeAction, getKeyCode, setKeyCode } from '../protocol/keycodes';
import { parseProfile, patchProfile } from '../protocol/lighting';
import { MockMk75 } from '../protocol/mock';
import { Mk75 } from '../protocol/mk75';
import { WirelessLink } from '../protocol/wireless/link';
import { MockWirelessIO } from '../protocol/wireless/mockWireless';
import { Mk75Wireless } from '../protocol/wireless/mk75Wireless';
import { applyProfile, captureProfile, readSideLightsFor } from './applyProfile';
import { macroStore } from './macroStore';
import { loadPerKey, savePerKey } from './perKeyStore';
import { validateProfile } from './profileStore';
import { withMacroCodes } from './saveKeys';
import type { DeviceSnapshot } from './useDevice';

const read = async (d: { readProfile(): Promise<Uint8Array>; readKeyMatrix(): Promise<Uint8Array>; readRgbTable(): Promise<Uint8Array> }): Promise<DeviceSnapshot> => ({
  profile: await d.readProfile(),
  matrix: await d.readKeyMatrix(),
  rgbTable: await d.readRgbTable(),
});

describe('profiles', () => {
  it('apply restores a changed keyboard, and re-applying writes nothing', async () => {
    macroStore.replaceAll({ macros: [], assignments: {} });
    const mock = new MockMk75();
    const dev = new Mk75(mock, { readDelayMs: 0, writeDelayMs: 0 });
    let snap = await read(dev);
    const work = captureProfile('Work', snap);

    // Change the keyboard: Respire + remap Caps Lock.
    const st = parseProfile(snap.profile);
    st.activeIndex = 1;
    await dev.writeProfile(patchProfile(snap.profile, st));
    await dev.writeKeyMatrix(setKeyCode(snap.matrix, 3, encodeAction({ kind: 'key', usage: 0x29, mods: 0 })));
    snap = await read(dev);
    expect(parseProfile(snap.profile).activeIndex).toBe(1);

    const res = await applyProfile(dev, snap, work);
    expect(res.wrote).toEqual(['key mapping', 'lighting']);
    expect(parseProfile(res.snap.profile).activeIndex).toBe(0);
    expect(getKeyCode(res.snap.matrix, 3)).toBe(0x39000000); // Caps Lock back

    const before = mock.writes.length;
    const again = await applyProfile(dev, res.snap, work);
    expect(again.wrote).toEqual([]);
    expect(mock.writes.length).toBe(before);
  });

  it('skips macros over wireless but applies the rest', async () => {
    const io = new MockWirelessIO();
    const dev = new Mk75Wireless(new WirelessLink(io, 0x15, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), 'combo');
    dev.setLiveLeds(MK75_KEYS.map((k) => k.index));
    const snap = await read(dev);
    const p = captureProfile('Wireless', snap);
    p.macros = { macros: [{ id: 'm', name: 'M', events: [{ usage: 4, down: true, delay: 5 }] }], assignments: { 46: { macroId: 'm', mode: 1 } } };
    const st = parseProfile(snap.profile);
    st.activeIndex = 2;
    p.profile = [...patchProfile(snap.profile, st)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const res = await applyProfile(dev, snap, p);
    expect(res.skipped[0]).toMatch(/macros/);
    expect(res.wrote).toContain('lighting');
    expect(io.led[0x0a]).toBe(3); // Rainbow hw id
  });

  it('a cable profile with macro keys still applies over wireless', async () => {
    const io = new MockWirelessIO();
    const dev = new Mk75Wireless(new WirelessLink(io, 0x15, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), 'combo');
    const snap = await read(dev);
    const p = captureProfile('Cable', snap);
    p.keyMatrix = [...setKeyCode(snap.matrix, 46, 0x00010010)].map((b) => b.toString(16).padStart(2, '0')).join(''); // macro ref on M (index 46)
    p.macros = { macros: [{ id: 'm', name: 'M', events: [] }], assignments: { 46: { macroId: 'm', mode: 1 } } };
    const res = await applyProfile(dev, snap, p);
    expect(res.skipped[0]).toMatch(/macros/);
    expect(new DataView(io.layers[0].buffer).getUint32(46 * 4, true)).toBe(0x10000000); // M keeps its normal key code
  });

  it('saves and restores the side lights; re-applying or an older profile leaves them alone', async () => {
    macroStore.replaceAll({ macros: [], assignments: {} });
    const io = new MockWirelessIO();
    const dev = new Mk75Wireless(new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), '3632');
    const snap = await read(dev);
    const p = captureProfile('Side', snap, undefined, undefined, await readSideLightsFor(dev));
    expect(p.sideLights).toEqual({ mode: 3, colour: 0, brightness: 4, speed: 4 });

    await dev.writeSideLights({ mode: 1, colour: 5, brightness: 0 }); // changed later, e.g. with the shortcuts
    const res = await applyProfile(dev, snap, p);
    expect(res.wrote).toEqual(['side lights']);
    expect([...io.led.subarray(0x12, 0x16)]).toEqual([3, 0, 4, 4]);

    // A profile saved before brightness and speed existed restores only mode and colour.
    await dev.writeSideLights({ mode: 2, brightness: 1 });
    await applyProfile(dev, res.snap, { ...p, sideLights: { mode: 3, colour: 0 } });
    expect([...io.led.subarray(0x12, 0x16)]).toEqual([3, 0, 1, 4]);
    await dev.writeSideLights({ brightness: 4 });
    expect((await applyProfile(dev, res.snap, p)).wrote).toEqual([]);

    await dev.writeSideLights({ mode: 4 });
    const old = { ...p, sideLights: undefined };
    expect((await applyProfile(dev, res.snap, old)).wrote).toEqual([]);
    expect(io.led[0x12]).toBe(4);
  });

  it('a profile with side lights skips them on a board without them', async () => {
    const dev = new Mk75(new MockMk75(), { readDelayMs: 0, writeDelayMs: 0 });
    const snap = await read(dev);
    const p = captureProfile('Old board', snap, undefined, undefined, { mode: 3, colour: 2 });
    const res = await applyProfile(dev, snap, p);
    expect(res.skipped).toEqual(['side lights (not supported on this connection)']);
    expect(await readSideLightsFor(dev)).toBeUndefined();
  });

  it('validates imported profiles', () => {
    expect(() => validateProfile({ name: 'x', profile: '00', rgbTable: '', keyMatrix: '' })).toThrow(/lighting/);
    const ok = validateProfile({ name: ' Gaming ', profile: '00'.repeat(254), rgbTable: '00'.repeat(1024), keyMatrix: '00'.repeat(1024) });
    expect(ok.name).toBe('Gaming');
    expect(ok.macros.macros).toEqual([]);
    // Macros without an assignments map would crash the Macros/Key mapping tabs on every reload.
    const bad = validateProfile({ name: 'x', profile: '00'.repeat(254), rgbTable: '00'.repeat(1024), keyMatrix: '00'.repeat(1024), macros: { macros: [] } as never });
    expect(bad.macros).toEqual({ macros: [], assignments: {} });
    const blocks = { profile: '00'.repeat(254), rgbTable: '00'.repeat(1024), keyMatrix: '00'.repeat(1024) };
    expect(validateProfile({ name: 'x', ...blocks, sideLights: { mode: 4, colour: 6, brightness: 0, speed: 4 } }).sideLights).toEqual({ mode: 4, colour: 6, brightness: 0, speed: 4 });
    expect(validateProfile({ name: 'x', ...blocks, sideLights: { mode: 4, colour: 6 } }).sideLights).toEqual({ mode: 4, colour: 6 }); // older profile
    // Out-of-range or malformed side lights are dropped rather than written to the keyboard later.
    expect(validateProfile({ name: 'x', ...blocks, sideLights: { mode: 5, colour: 0, brightness: 9 } as never }).sideLights).toEqual({ colour: 0 });
    expect('sideLights' in validateProfile({ name: 'x', ...blocks, sideLights: { mode: 5 } as never })).toBe(false);
    expect('sideLights' in validateProfile({ name: 'x', ...blocks, sideLights: 'steady' as never })).toBe(false);
  });

  it('a 0x15 receiver saves key maps without touching macros', async () => {
    const io = new MockWirelessIO();
    const dev = new Mk75Wireless(new WirelessLink(io, 0x15, undefined, { pace: 0, livePace: 0, ackMs: 200, readMs: 200 }), 'combo');
    macroStore.replaceAll({ macros: [{ id: 'm', name: 'M', events: [{ usage: 4, down: true, delay: 5 }] }], assignments: { 9: { macroId: 'm', mode: 1 } } });
    const snap = await read(dev);
    const { matrix, plan } = withMacroCodes(setKeyCode(snap.matrix, 3, encodeAction({ kind: 'key', usage: 5, mods: 0 })), dev.caps.macros, snap.matrix);
    expect(plan.pages).toEqual([]);
    expect(getKeyCode(matrix, 9)).toBe(getKeyCode(snap.matrix, 9)); // macro key keeps the keyboard's code
    await dev.writeKeyMatrix(matrix);
    macroStore.replaceAll({ macros: [], assignments: {} });
  });

  it('rejects cross-family profiles before any device writes or browser store changes', async () => {
    const mock = new MockMk75();
    const classicDev = new Mk75(mock, { readDelayMs: 0, writeDelayMs: 0 });
    const classicSnap = await read(classicDev);
    const io = new MockWirelessIO();
    const wlDev = new Mk75Wireless(new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 300, readMs: 300 }), '3632');
    const wlSnap = await read(wlDev);
    const beforePalette = new Uint8Array(io.palette);
    const beforeLed = new Uint8Array(io.led);
    const beforeLayer = new Uint8Array(io.layers[0]);

    macroStore.replaceAll({ macros: [{ id: 'keep', name: 'Keep', events: [] }], assignments: {} });
    savePerKey({ 0: [1, 2, 3] });
    const savedMacros = structuredClone(macroStore.get());
    const savedPerKey = structuredClone(loadPerKey());

    const layoutBProfile = {
      ...captureProfile('Layout B', classicSnap),
      profile: issue31.snapshot.profile,
      keyMatrix: issue31.snapshot.keyMatrix,
      rgbTable: issue31.snapshot.rgbTable,
      perKey: { 1: [9, 9, 9] as [number, number, number] },
      macros: { macros: [], assignments: {} },
    };
    await expect(applyProfile(classicDev, classicSnap, layoutBProfile)).rejects.toThrow(/slot 59/);
    expect(mock.writes).toEqual([]);
    expect(macroStore.get()).toEqual(savedMacros);
    expect(loadPerKey()).toEqual(savedPerKey);

    const classicProfile = {
      ...captureProfile('Classic', classicSnap),
      perKey: { 2: [8, 8, 8] as [number, number, number] },
      macros: { macros: [], assignments: {} },
    };
    await expect(applyProfile(wlDev, wlSnap, classicProfile)).rejects.toThrow();
    expect(io.palette).toEqual(beforePalette);
    expect(io.led).toEqual(beforeLed);
    expect(io.layers[0]).toEqual(beforeLayer);
    expect(macroStore.get()).toEqual(savedMacros);
    expect(loadPerKey()).toEqual(savedPerKey);
    macroStore.replaceAll({ macros: [], assignments: {} });
    savePerKey({});
  });
});
