import { describe, expect, it } from 'vitest';
import { lightsOf } from './lightsState';
import { CUSTOM_MODE_INDEX, LED_MODES, parseProfile, patchProfile } from './lighting';
import { PROFILE_LEN } from './mk75';

const profile = (index: number, brightness: number) => {
  const st = parseProfile(new Uint8Array(PROFILE_LEN));
  st.perMode[index] = { speed: 2, brightness, colorful: false, colorIndex: 0 };
  return patchProfile(new Uint8Array(PROFILE_LEN), { ...st, activeIndex: index });
};

describe('lightsOf', () => {
  it('is off for the Off effect and for brightness 0, on otherwise', () => {
    const offIndex = LED_MODES.findIndex((m) => m.hw === 0);
    expect(lightsOf(profile(offIndex, 4), false)).toBe('off');
    expect(lightsOf(profile(0, 0), false)).toBe('off');
    expect(lightsOf(profile(0, 3), false)).toBe('on');
    expect(lightsOf(profile(CUSTOM_MODE_INDEX, 0), false)).toBe('on'); // Self-define has its own per-key colours
  });

  it('is live while streaming, and on when the profile is not known yet', () => {
    expect(lightsOf(profile(0, 0), true)).toBe('live');
    expect(lightsOf(undefined, false)).toBe('on');
    expect(lightsOf(undefined, true)).toBe('live');
  });
});
