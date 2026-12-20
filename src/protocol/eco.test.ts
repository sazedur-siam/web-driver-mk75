import { describe, expect, it } from 'vitest';
import { P_SLEEP } from './byteRecord';
import {
  defaultEcoSettings,
  describeEcoSettings,
  ecoDecision,
  parseEcoRecord,
  parseEcoSettings,
  planEcoOff,
  planEcoProfileOn,
  planEcoSideLightsOn,
  type EcoRecord,
  type EcoSettings,
  type EcoState,
} from './eco';
import { GAME_TEMPLATES, planGameModeOff, planGameModeOn, setupFromTemplate } from './gameMode';
import { CUSTOM_MODE_INDEX, LED_MODES, parseProfile, patchProfile } from './lighting';
import { PROFILE_LEN } from './mk75';
import { WirelessLink } from './wireless/link';
import { Mk75Wireless } from './wireless/mk75Wireless';
import { MockWirelessIO } from './wireless/mockWireless';

const enabled = (patch: Partial<EcoSettings> = {}): EcoSettings => ({ ...defaultEcoSettings(), enabled: true, ...patch });
const idle: EcoState = { active: null, snoozedUntilCharge: false };
const sampleRecord = (deferred = false): EcoRecord => ({
  since: '2026-12-09T00:00:00Z',
  level: 19,
  profile: [{ at: P_SLEEP, before: 0xff, after: 4 }],
  sideLights: [{ field: 'mode', before: 3, after: 0 }],
  deferred,
});

function makeProfile(activeIndex = 0, brightness = 4, sleep = 0xff) {
  const st = parseProfile(new Uint8Array(PROFILE_LEN));
  st.perMode[activeIndex] = { speed: 2, brightness, colorful: false, colorIndex: 0 };
  const p = patchProfile(new Uint8Array(PROFILE_LEN), { ...st, activeIndex });
  p[P_SLEEP] = sleep;
  return p;
}

describe('ecoDecision', () => {
  it('triggers at or below threshold on wireless, with hysteresis before restoring', () => {
    const s = enabled({ threshold: 20, restoreAbove: 30 });
    expect(ecoDecision(s, idle, { level: 21, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, idle, { level: 20, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('turn-on');
    expect(ecoDecision(s, idle, { level: 15, state: 'battery' }, { connection: 'bluetooth', gameModeOn: false })).toBe('turn-on');

    const on: EcoState = { active: sampleRecord(), snoozedUntilCharge: false };
    expect(ecoDecision(s, on, { level: 21, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, on, { level: 29, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, on, { level: 30, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('turn-off');
  });

  it('never turns on when disabled, snoozed, charging, on USB, or unknown; charging or disabling turns an active record off', () => {
    const s = enabled();
    expect(ecoDecision({ ...s, enabled: false }, idle, { level: 10, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, { active: null, snoozedUntilCharge: true }, { level: 10, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, idle, { level: 10, state: 'charging' }, { connection: 'receiver', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, idle, { level: 10, state: 'battery' }, { connection: 'usb', gameModeOn: false })).toBe('none');
    expect(ecoDecision(s, idle, { level: 10, state: 'unknown' }, { connection: 'receiver', gameModeOn: false })).toBe('none');

    const on: EcoState = { active: sampleRecord(), snoozedUntilCharge: false };
    expect(ecoDecision(s, on, { level: 15, state: 'charging' }, { connection: 'receiver', gameModeOn: false })).toBe('turn-off');
    expect(ecoDecision(s, on, { level: 100, state: 'charged' }, { connection: 'receiver', gameModeOn: false })).toBe('turn-off');
    expect(ecoDecision({ ...s, enabled: false }, on, { level: 15, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('turn-off');
  });

  it('applies deferred profile changes once Game mode turns off', () => {
    const s = enabled();
    const def: EcoState = { active: sampleRecord(true), snoozedUntilCharge: false };
    expect(ecoDecision(s, def, { level: 18, state: 'battery' }, { connection: 'receiver', gameModeOn: true })).toBe('none');
    expect(ecoDecision(s, def, { level: 18, state: 'battery' }, { connection: 'receiver', gameModeOn: false })).toBe('apply-deferred');
  });
});

describe('planEcoProfileOn & planEcoSideLightsOn', () => {
  it('dims only the active mode brightness and shortens sleep, never raising brightness or lengthening sleep', () => {
    const p = makeProfile(1, 4, 20); // Respire brightness 4, sleep 10 min
    const plan = planEcoProfileOn(p, enabled({ backlight: { kind: 'dim', level: 1 }, sleepCode: 4 }));
    expect(parseProfile(plan.profile).perMode[1].brightness).toBe(1);
    expect(plan.profile[P_SLEEP]).toBe(4);
    expect(plan.notes).toEqual([]);

    // Already dim and shorter sleep: nothing changes
    const already = makeProfile(1, 1, 2); // brightness 1, sleep 1 min
    const noop = planEcoProfileOn(already, enabled({ backlight: { kind: 'dim', level: 2 }, sleepCode: 4 }));
    expect(noop.changes).toEqual([]);
    expect(noop.notes).toHaveLength(2);
  });

  it('leaves Self-define alone when dimming (with a note), and switches to Off when set to off', () => {
    const self = makeProfile(CUSTOM_MODE_INDEX, 4, 0xff);
    const dimmed = planEcoProfileOn(self, enabled({ backlight: { kind: 'dim', level: 1 }, sleepCode: null }));
    expect(dimmed.changes).toEqual([]);
    expect(dimmed.notes[0]).toMatch(/Self-define/);

    const off = planEcoProfileOn(self, enabled({ backlight: { kind: 'off' }, sleepCode: 4 }));
    const offIdx = LED_MODES.findIndex((m) => m.hw === 0);
    expect(parseProfile(off.profile).activeIndex).toBe(offIdx);
    expect(off.profile[P_SLEEP]).toBe(4);
  });

  it('turns off or dims side lights in one field change', () => {
    const cur = { mode: 3, colour: 2, brightness: 4, speed: 4 };
    expect(planEcoSideLightsOn(cur, enabled({ sideLights: { kind: 'off' } }))).toEqual({
      patch: { mode: 0 },
      changes: [{ field: 'mode', before: 3, after: 0 }],
      notes: [],
    });
    expect(planEcoSideLightsOn(cur, enabled({ sideLights: { kind: 'dim', level: 1 } }))).toEqual({
      patch: { brightness: 1 },
      changes: [{ field: 'brightness', before: 4, after: 1 }],
      notes: [],
    });
    expect(planEcoSideLightsOn({ ...cur, mode: 0 }, enabled({ sideLights: { kind: 'dim', level: 1 } })).changes).toEqual([]);
  });
});

describe('planEcoOff & LIFO stacking with Game mode', () => {
  it('restores untouched groups and leaves user-modified ones alone', () => {
    const before = makeProfile(1, 4, 20);
    const sideBefore = { mode: 3, colour: 2, brightness: 4, speed: 4 };
    const s = enabled({ backlight: { kind: 'off' }, sideLights: { kind: 'off' }, sleepCode: 4 });
    const pOn = planEcoProfileOn(before, s);
    const sOn = planEcoSideLightsOn(sideBefore, s);
    const rec: EcoRecord = { since: 'now', level: 18, profile: pOn.changes, sideLights: sOn.changes, deferred: false };

    // Clean undo puts everything back
    const clean = planEcoOff(pOn.profile, { ...sideBefore, mode: 0 }, rec);
    expect(clean.profile).toEqual(before);
    expect(clean.sideLights).toEqual({ mode: 3 });
    expect(clean.leftAsIs).toEqual([]);

    // User changed the lighting effect and turned side lights to steady while eco was on; sleep still restores
    const userProfile = patchProfile(pOn.profile, { ...parseProfile(pOn.profile), activeIndex: 2 });
    const partial = planEcoOff(userProfile, { ...sideBefore, mode: 2 }, rec);
    expect(partial.profile[P_SLEEP]).toBe(20);
    expect(parseProfile(partial.profile).activeIndex).toBe(2);
    expect(partial.sideLights).toEqual({});
    expect(partial.leftAsIs).toEqual([
      'The lighting was changed after eco mode started, so it was left as it is',
      'The side-light mode was changed after eco mode started, so it was left as it is',
    ]);
  });

  it('stacks cleanly with Game mode on the 2.4 GHz simulator: eco on -> game on -> game off -> eco off', async () => {
    const io = new MockWirelessIO(0);
    const dev = new Mk75Wireless(
      new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 30, readMs: 30, gapMs: 10, retryMs: 0 }),
      '3632',
      undefined,
      0,
    );
    const origLed = new Uint8Array(io.led);
    const s = enabled({ backlight: { kind: 'dim', level: 1 }, sideLights: { kind: 'off' }, sleepCode: 2 });

    // 1. Eco turns on
    const p0 = await dev.readProfile();
    const s0 = await dev.readSideLights();
    const ecoP = planEcoProfileOn(p0, s);
    const ecoS = planEcoSideLightsOn(s0, s);
    await dev.writeProfile(ecoP.profile);
    await dev.writeSideLights(ecoS.patch);
    const ecoRec: EcoRecord = { since: 't1', level: 19, profile: ecoP.changes, sideLights: ecoS.changes, deferred: false };

    // 2. Game mode turns on (Lights off + neverSleep)
    const shooter = setupFromTemplate({
      name: 'Dark',
      hint: '',
      make: () => ({ ...GAME_TEMPLATES[3].make(), neverSleep: true }),
    });
    const gmOn = planGameModeOn(await dev.readKeyMatrix(), await dev.readProfile(), shooter);
    await dev.writeKeyMatrix(gmOn.matrix);
    await dev.writeProfile(gmOn.profile);

    // 3. Game mode turns off -> puts eco's profile back
    const gmOff = planGameModeOff(await dev.readKeyMatrix(), await dev.readProfile(), gmOn.record);
    await dev.writeKeyMatrix(gmOff.matrix);
    await dev.writeProfile(gmOff.profile);
    expect(gmOff.leftAsIs).toEqual([]);

    // 4. Eco turns off -> puts the original LED block back byte-for-byte
    const ecoOff = planEcoOff(await dev.readProfile(), await dev.readSideLights(), ecoRec);
    expect(ecoOff.leftAsIs).toEqual([]);
    await dev.writeProfile(ecoOff.profile);
    await dev.writeSideLights(ecoOff.sideLights);
    expect(io.led).toEqual(origLed);
  });
});

describe('validation and summary', () => {
  it('accepts valid settings and records, rejects hostile ones', () => {
    const good = enabled();
    expect(parseEcoSettings(good)).toEqual(good);
    expect(describeEcoSettings(good)).toBe(
      'At or below 20%: dim the backlight to level 1, turn off the side lights, sleep after 2 minutes, slow live effects. Back to normal when charging or at 30%.',
    );
    expect(parseEcoSettings({ ...good, threshold: 30, restoreAbove: 30 })).toBeNull(); // no hysteresis
    expect(parseEcoSettings({ ...good, threshold: 5 })).toBeNull();
    expect(parseEcoSettings({ ...good, backlight: { kind: 'dim', level: 9 } })).toBeNull();
    expect(parseEcoSettings({ ...good, sleepCode: 99 })).toBeNull();
    expect(parseEcoSettings({ ...good, live: 'turbo' })).toBeNull();

    const rec = sampleRecord();
    expect(parseEcoRecord(rec)).toEqual(rec);
    expect(parseEcoRecord({ ...rec, profile: [{ at: 0x00, before: 0, after: 1 }] })).toBeNull(); // disallowed byte
    expect(parseEcoRecord({ ...rec, sideLights: [{ field: 'mode', before: 0, after: 99 }] })).toBeNull();
  });
});
