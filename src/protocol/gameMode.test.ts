import { describe, expect, it } from 'vitest';
import { MK75_KEYS } from '../device/mk75Layout';
import {
  GAME_EFFECTS,
  GAME_KEYS,
  GAME_TEMPLATES,
  P_SLEEP,
  WASD_LIGHTING,
  defaultSettings,
  describeSetup,
  gameModeStatus,
  isGameCode,
  parseRecord,
  parseSettings,
  parseSetup,
  planGameModeOff,
  planGameModeOn,
  setupFromTemplate,
  zoneColours,
  type GameSetup,
} from './gameMode';
import { encodeAction, getKeyCode, setKeyCode } from './keycodes';
import { CUSTOM_MODE_INDEX, LED_MODES, parseProfile } from './lighting';
import { Mk75 } from './mk75';
import { MockMk75 } from './mock';
import { WirelessLink } from './wireless/link';
import { MockWirelessIO } from './wireless/mockWireless';
import { Mk75Wireless } from './wireless/mk75Wireless';

const WIN = GAME_KEYS.win!;
const CAPS = GAME_KEYS.caps!;
const idx = (label: string) => MK75_KEYS.find((k) => k.label === label)!.index;
const FN = MK75_KEYS.find((k) => k.vk === 0xfa)!.index;
const LCTRL = encodeAction({ kind: 'modifier', usage: 0xe0 });
const MUTE = encodeAction({ kind: 'consumer', usage: 0xe2 });

const setup = (p: Partial<GameSetup> = {}): GameSetup => ({
  id: 't',
  name: 'Test',
  keys: [
    { index: WIN, code: 0 },
    { index: CAPS, code: 0 },
  ],
  neverSleep: false,
  lighting: { kind: 'keep' },
  ...p,
});
const BASIC = setup();
const ALL = setup({ neverSleep: true, lighting: structuredClone(WASD_LIGHTING) });
const RESPIRE = LED_MODES.findIndex((m) => m.name === 'Respire');

const fresh = () => {
  const mock = new MockMk75(0);
  return { mock, matrix: new Uint8Array(mock.matrix), profile: new Uint8Array(mock.profile) };
};
const differing = (a: Uint8Array, b: Uint8Array) => [...a].flatMap((v, i) => (v !== b[i] ? [i] : []));

describe('game mode planning', () => {
  it('disables Win and Caps Lock and records both values', () => {
    const { matrix, profile } = fresh();
    const plan = planGameModeOn(matrix, profile, BASIC);
    expect(getKeyCode(plan.matrix, WIN)).toBe(0);
    expect(getKeyCode(plan.matrix, CAPS)).toBe(0);
    expect(plan.record.keys).toEqual([
      { index: WIN, before: getKeyCode(matrix, WIN), after: 0 },
      { index: CAPS, before: getKeyCode(matrix, CAPS), after: 0 },
    ]);
    expect(plan.record.profile).toEqual([]);
    expect([...plan.profile]).toEqual([...profile]); // keys only: no lighting write
  });

  it('writes Caps Lock through its Fn redirect and never changes the redirect word', () => {
    const { matrix, profile } = fresh();
    const redirectWord = new DataView(matrix.buffer).getUint32(CAPS * 4, true);
    expect(redirectWord & 0xff).toBe(0x02); // the simulator models CapsLock as a redirect slot
    const plan = planGameModeOn(matrix, profile, BASIC);
    expect(new DataView(plan.matrix.buffer).getUint32(CAPS * 4, true)).toBe(redirectWord);
    expect(new DataView(plan.matrix.buffer).getUint32(0x84 * 4, true)).toBe(0);
    // Only the two target slots changed anywhere in the 1024-byte matrix.
    const slots = new Set(differing(matrix, plan.matrix).map((i) => i >> 2));
    expect([...slots].sort((a, b) => a - b)).toEqual([WIN, 0x84].sort((a, b) => a - b));
  });

  it('disables or remaps any key the user picks', () => {
    const { matrix, profile } = fresh();
    const s = setup({ keys: [{ index: CAPS, code: LCTRL }, { index: idx('LAlt'), code: 0 }, { index: idx('F1'), code: MUTE }] });
    const plan = planGameModeOn(matrix, profile, s);
    expect(getKeyCode(plan.matrix, CAPS)).toBe(LCTRL);
    expect(getKeyCode(plan.matrix, idx('LAlt'))).toBe(0);
    expect(getKeyCode(plan.matrix, idx('F1'))).toBe(MUTE);
    expect(plan.record.keys.map((k) => k.after)).toEqual([LCTRL, 0, MUTE]);
    const off = planGameModeOff(plan.matrix, plan.profile, plan.record);
    expect([...off.matrix]).toEqual([...matrix]);
  });

  it('skips the Fn key, mouse and macro rules, and keys already set that way', () => {
    const { matrix, profile } = fresh();
    const mouse = encodeAction({ kind: 'mouse', button: 0 });
    const macro = encodeAction({ kind: 'macro', slot: 0, mode: 1 });
    const already = setKeyCode(matrix, CAPS, LCTRL);
    const plan = planGameModeOn(already, profile, setup({ keys: [{ index: FN, code: 0 }, { index: WIN, code: mouse }, { index: idx('Q'), code: macro }, { index: CAPS, code: LCTRL }] }));
    expect(plan.record.keys).toEqual([]);
    expect(plan.skipped).toEqual([
      "Fn can't be changed by game mode",
      "Win has a rule game mode can't apply",
      "Q has a rule game mode can't apply",
      'Caps Lock was already Left Ctrl',
    ]);
    expect(isGameCode(mouse)).toBe(false);
    expect(isGameCode(LCTRL)).toBe(true);
  });

  it('never sleep changes only the sleep byte', () => {
    const { matrix, profile } = fresh();
    const plan = planGameModeOn(matrix, profile, setup({ keys: [], neverSleep: true }));
    expect(differing(profile, plan.profile)).toEqual([P_SLEEP]);
    expect(plan.profile[P_SLEEP]).toBe(0xff);
    expect(plan.record.profile).toEqual([{ at: P_SLEEP, before: profile[P_SLEEP], after: 0xff }]);
  });

  it('colour groups switch to Self-define through patchProfile and record every byte changed', () => {
    const { matrix, profile } = fresh();
    const plan = planGameModeOn(matrix, profile, setup({ lighting: structuredClone(WASD_LIGHTING) }));
    expect(parseProfile(plan.profile).activeIndex).toBe(CUSTOM_MODE_INDEX);
    expect(plan.record.perKeyWritten).toBe(true);
    expect(plan.record.profile.map((b) => b.at)).toEqual(differing(profile, plan.profile));
  });

  it('colour groups: later groups win, every other key takes the rest colour', () => {
    const c = zoneColours({ kind: 'zones', rest: [1, 2, 3], zones: [{ color: [9, 9, 9], keys: [idx('W'), idx('A')] }, { color: [7, 7, 7], keys: [idx('A')] }] });
    expect(c.get(idx('W'))).toEqual([9, 9, 9]);
    expect(c.get(idx('A'))).toEqual([7, 7, 7]);
    expect(c.get(idx('Z'))).toEqual([1, 2, 3]);
    expect(c.size).toBe(MK75_KEYS.length);
  });

  it('switches to a built-in effect with its settings, and undo restores the old effect', () => {
    const { matrix, profile } = fresh();
    const plan = planGameModeOn(matrix, profile, setup({ keys: [], lighting: { kind: 'effect', mode: RESPIRE, brightness: 2, speed: 3, colorful: false, colorIndex: 4 } }));
    const st = parseProfile(plan.profile);
    expect(st.activeIndex).toBe(RESPIRE);
    expect(st.perMode[RESPIRE]).toEqual({ brightness: 2, speed: 3, colorful: false, colorIndex: 4 });
    expect(plan.record.perKeyWritten).toBe(false);
    const off = planGameModeOff(plan.matrix, plan.profile, plan.record);
    expect([...off.profile]).toEqual([...profile]);
  });

  it('the Lights off template switches to the Off effect', () => {
    const { matrix, profile } = fresh();
    const s = setupFromTemplate(GAME_TEMPLATES.find((t) => t.name === 'Lights off')!);
    const plan = planGameModeOn(matrix, profile, s);
    expect(LED_MODES[parseProfile(plan.profile).activeIndex].hw).toBe(0);
    expect(describeSetup(s)).toBe('Win off · lights off');
  });

  it('skips keys holding firmware functions or already disabled, and says why', () => {
    const { profile } = fresh();
    let matrix = setKeyCode(fresh().matrix, WIN, 0x01000007); // device function (Win lock)
    matrix = setKeyCode(matrix, CAPS, 0);
    const plan = planGameModeOn(matrix, profile, BASIC);
    expect(plan.record.keys).toEqual([]);
    expect(plan.skipped).toEqual(['Win holds a keyboard function and was left alone', 'Caps Lock was already disabled']);
    expect([...plan.matrix]).toEqual([...matrix]);
  });

  it('on then off gives back the exact matrix and profile', () => {
    const { matrix, profile } = fresh();
    const on = planGameModeOn(matrix, profile, ALL);
    const off = planGameModeOff(on.matrix, on.profile, on.record);
    expect([...off.matrix]).toEqual([...matrix]);
    expect([...off.profile]).toEqual([...profile]);
    expect(off.leftAsIs).toEqual([]);
  });

  it('leaves a key the user changed since, and still restores the rest', () => {
    const { matrix, profile } = fresh();
    const on = planGameModeOn(matrix, profile, BASIC);
    const userCode = 0x00e00000 >>> 0; // something else on Caps Lock
    const edited = setKeyCode(on.matrix, CAPS, userCode);
    const off = planGameModeOff(edited, on.profile, on.record);
    expect(getKeyCode(off.matrix, WIN)).toBe(getKeyCode(matrix, WIN));
    expect(getKeyCode(off.matrix, CAPS)).toBe(userCode);
    expect(off.leftAsIs).toEqual(['Caps Lock was changed after game mode started, so it was left as it is']);
  });

  it('restores the sleep timer even if the lighting was changed since, and leaves that lighting alone', () => {
    const { matrix, profile } = fresh();
    const on = planGameModeOn(matrix, profile, ALL);
    const changed = new Uint8Array(on.profile);
    changed[0x05] = 3; // the user picked another effect with Fn + \
    const off = planGameModeOff(on.matrix, changed, on.record);
    expect(off.profile[P_SLEEP]).toBe(profile[P_SLEEP]);
    expect(off.profile[0x05]).toBe(3);
    expect(off.leftAsIs).toEqual(['The lighting was changed after game mode started, so it was left as it is']);
  });

  it('refuses records that name the Fn key, the knob slot, a mouse code or an unrelated profile byte', () => {
    const { matrix, profile } = fresh();
    const base = { since: 'x', profile: [], perKeyWritten: false };
    expect(() => planGameModeOff(matrix, profile, { ...base, keys: [{ index: FN, before: 0x20, after: 0 }] })).toThrow();
    expect(() => planGameModeOff(matrix, profile, { ...base, keys: [{ index: 90, before: 0x14000007, after: 0 }] })).toThrow();
    expect(() => planGameModeOff(matrix, profile, { ...base, keys: [{ index: WIN, before: 0xe3000006, after: 0xf0000007 }] })).toThrow();
    expect(() => planGameModeOff(matrix, profile, { ...base, keys: [], profile: [{ at: 0x60, before: 1, after: 2 }] })).toThrow();
    expect(parseRecord({ ...base, keys: [{ index: 90, before: 1, after: 0 }] })).toBeNull();
  });

  it('status: on, partial or off against the keyboard', () => {
    const { matrix, profile } = fresh();
    const on = planGameModeOn(matrix, profile, BASIC);
    expect(gameModeStatus(on.record, on.matrix, on.profile)).toBe('on');
    expect(gameModeStatus(on.record, setKeyCode(on.matrix, WIN, 5), on.profile)).toBe('partial');
    expect(gameModeStatus(on.record, matrix, profile)).toBe('off');
    expect(gameModeStatus(null, on.matrix, on.profile)).toBe('off');
  });

  it('keeps an undo record for write-only zones when readable settings are unchanged or restored', () => {
    const { matrix, profile } = fresh();
    const { record } = planGameModeOn(matrix, profile, setup({ lighting: WASD_LIGHTING }));
    expect(gameModeStatus({ ...record, keys: [], profile: [] }, matrix, profile)).toBe('on');
    expect(gameModeStatus(record, matrix, profile)).toBe('partial');
  });
});

describe('game mode settings', () => {
  it('records and setups survive a JSON round trip', () => {
    const { matrix, profile } = fresh();
    const r = planGameModeOn(matrix, profile, ALL).record;
    expect(parseRecord(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(parseRecord({ ...r, keys: 'x' })).toBeNull();
    for (const t of GAME_TEMPLATES) {
      const s = setupFromTemplate(t);
      expect(parseSetup(JSON.parse(JSON.stringify(s)))).toEqual(s);
    }
  });

  it('refuses damaged setups', () => {
    expect(parseSetup({ ...BASIC, keys: [{ index: FN, code: 0 }] })).toBeNull();
    expect(parseSetup({ ...BASIC, keys: [{ index: WIN, code: 0xf0000007 }] })).toBeNull();
    expect(parseSetup({ ...BASIC, lighting: { kind: 'disco' } })).toBeNull();
    expect(parseSetup({ ...BASIC, lighting: { kind: 'effect', mode: CUSTOM_MODE_INDEX, brightness: 0, speed: 0, colorful: false, colorIndex: 0 } })).toBeNull();
    expect(parseSetup({ ...BASIC, lighting: { kind: 'effect', mode: RESPIRE, brightness: 9, speed: 0, colorful: false, colorIndex: 0 } })).toBeNull();
    expect(parseSetup({ ...BASIC, lighting: { kind: 'zones', rest: [0, 0], zones: [] } })).toBeNull();
    expect(parseSettings({ setups: [BASIC, BASIC], selected: 't' })).toBeNull(); // duplicate ids
    expect(parseSettings({ setups: [], selected: 't' })).toBeNull();
  });

  it('falls back to the first setup when the selected one is missing', () => {
    expect(parseSettings({ setups: [BASIC], selected: 'gone' })?.selected).toBe('t');
  });

  it('turns the old fixed options into one setup', () => {
    const g = parseSettings({ disableWin: true, disableCaps: true, neverSleep: true, lighting: 'wasd' })!;
    expect(g.setups).toHaveLength(1);
    expect(g.setups[0]).toMatchObject({ keys: [{ index: WIN, code: 0 }, { index: CAPS, code: 0 }], neverSleep: true, lighting: WASD_LIGHTING });
    expect(parseSettings({ disableWin: true, disableCaps: true, neverSleep: true, lighting: 'disco' })).toBeNull();
  });

  it('the first-run setup is the old default: Win and Caps Lock off', () => {
    const d = defaultSettings();
    expect(describeSetup(d.setups[0])).toBe('Win and Caps Lock off');
  });

  it('descriptions name what a setup does', () => {
    expect(describeSetup(ALL)).toBe('Win and Caps Lock off · never sleeps · key colours');
    expect(describeSetup(setup({ keys: [{ index: CAPS, code: LCTRL }] }))).toBe('Caps Lock → Left Ctrl');
    expect(describeSetup(setup({ keys: [], lighting: { kind: 'effect', mode: RESPIRE, brightness: 0, speed: 0, colorful: false, colorIndex: 0 } }))).toBe('Respire lighting');
    expect(describeSetup(setup({ keys: [] }))).toBe('changes nothing');
    expect(GAME_EFFECTS.some((e) => e.index === CUSTOM_MODE_INDEX)).toBe(false);
  });
});

describe('game mode round trip on the simulators', () => {
  it('USB: on then off leaves the keyboard byte-identical', async () => {
    const mock = new MockMk75(0);
    const dev = new Mk75(mock, { readDelayMs: 0, writeDelayMs: 0 });
    const startMatrix = new Uint8Array(mock.matrix);
    const startProfile = new Uint8Array(mock.profile);
    const s = { ...ALL, keys: [...ALL.keys, { index: idx('LAlt'), code: LCTRL }] };
    const on = planGameModeOn(await dev.readKeyMatrix(), await dev.readProfile(), s);
    await dev.writeKeyMatrix(on.matrix);
    await dev.writeProfile(on.profile);
    expect(mock.matrix[WIN * 4 + 3]).toBe(0);
    const off = planGameModeOff(await dev.readKeyMatrix(), await dev.readProfile(), on.record);
    await dev.writeKeyMatrix(off.matrix);
    await dev.writeProfile(off.profile);
    expect([...mock.matrix]).toEqual([...startMatrix]);
    expect([...mock.profile]).toEqual([...startProfile]);
  });

  it('2.4 GHz: on then off leaves the key layer and LED block as they were', async () => {
    const io = new MockWirelessIO(0);
    const dev = new Mk75Wireless(
      new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 30, readMs: 30, gapMs: 10, retryMs: 0 }),
      '3632',
      undefined,
      0,
    );
    const matrix = await dev.readKeyMatrix();
    const profile = await dev.readProfile();
    const startLayer = new Uint8Array(io.layers[0]);
    const startLed = new Uint8Array(io.led);
    const s = setup({ neverSleep: true, keys: [...BASIC.keys, { index: idx('F1'), code: MUTE }, { index: idx('LAlt'), code: LCTRL }] });
    const on = planGameModeOn(matrix, profile, s);
    await dev.writeKeyMatrix(on.matrix);
    await dev.writeProfile(on.profile);
    expect(io.led[0x18]).toBe(0); // layout B: sleep 0 = never
    const back = await dev.readKeyMatrix();
    expect(getKeyCode(back, idx('F1'))).toBe(MUTE);
    expect(getKeyCode(back, idx('LAlt'))).toBe(LCTRL);
    expect(gameModeStatus(on.record, back, await dev.readProfile())).toBe('on');
    const off = planGameModeOff(back, await dev.readProfile(), on.record);
    await dev.writeKeyMatrix(off.matrix);
    await dev.writeProfile(off.profile);
    expect([...io.layers[0]]).toEqual([...startLayer]);
    expect([...io.led]).toEqual([...startLed]);
  });

  it('2.4 GHz: switching to a built-in effect and back restores the LED block', async () => {
    const io = new MockWirelessIO(0);
    const dev = new Mk75Wireless(
      new WirelessLink(io, 0x13, undefined, { pace: 0, livePace: 0, ackMs: 30, readMs: 30, gapMs: 10, retryMs: 0 }),
      '3632',
      undefined,
      0,
    );
    const startLed = new Uint8Array(io.led);
    const on = planGameModeOn(await dev.readKeyMatrix(), await dev.readProfile(), setup({ keys: [], lighting: { kind: 'effect', mode: RESPIRE, brightness: 1, speed: 2, colorful: false, colorIndex: 0 } }));
    await dev.writeProfile(on.profile);
    expect(parseProfile(await dev.readProfile()).activeIndex).toBe(RESPIRE);
    const off = planGameModeOff(await dev.readKeyMatrix(), await dev.readProfile(), on.record);
    await dev.writeProfile(off.profile);
    expect([...io.led]).toEqual([...startLed]);
  });
});
