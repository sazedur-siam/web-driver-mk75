/** What the backlight is doing, in the three buckets battery drain is tracked by. Pure, from the lighting profile. */
import type { Lights } from './batteryStats';
import { LED_MODES, parseProfile, PER_MODE_SLOTS } from './lighting';

/**
 * 'live' while a live effect is streaming (it keeps the board busy whatever the saved effect is); otherwise 'off' for
 * the Off effect or an effect whose brightness is 0, else 'on'. Side lights are not part of this (they need a separate read).
 */
export function lightsOf(profile: Uint8Array | undefined, live: boolean): Lights {
  if (live) return 'live';
  if (!profile) return 'on';
  const st = parseProfile(profile);
  const mode = LED_MODES[st.activeIndex];
  if (!mode || mode.hw === 0) return 'off';
  if (mode.brightness && st.activeIndex < PER_MODE_SLOTS && st.perMode[st.activeIndex].brightness === 0) return 'off';
  return 'on';
}
