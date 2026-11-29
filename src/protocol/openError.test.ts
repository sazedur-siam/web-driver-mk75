import { describe, expect, it } from 'vitest';
import { openErrorMessage, openHidDevice } from './transport';

const RAW = 'Failed to open the device.';

describe('opening the keyboard fails (issue #51)', () => {
  it('names programs that may hold the keyboard on every platform', () => {
    for (const p of ['Windows', 'Win32', 'macOS', 'Linux', '']) {
      const m = openErrorMessage(RAW, p);
      expect(m).toContain('Could not open the keyboard (Failed to open the device).');
      expect(m).toContain('official LINGBAO driver');
    }
  });

  it('adds the platform-specific fix', () => {
    expect(openErrorMessage(RAW, 'macOS')).toContain('Input Monitoring');
    expect(openErrorMessage(RAW, 'MacIntel')).toContain('Input Monitoring');
    expect(openErrorMessage(RAW, 'Linux x86_64')).toContain('udev');
    const win = openErrorMessage(RAW, 'Windows');
    expect(win).not.toContain('Input Monitoring');
    expect(win).not.toContain('udev');
  });

  it('wraps the open() failure and skips devices that are already open', async () => {
    let calls = 0;
    const failing = { opened: false, open: async () => { calls++; throw new DOMException(RAW, 'NotAllowedError'); } } as unknown as HIDDevice;
    await expect(openHidDevice(failing)).rejects.toThrow(/Could not open the keyboard \(Failed to open the device\)/);
    const open = { opened: true, open: async () => { calls++; } } as unknown as HIDDevice;
    await openHidDevice(open);
    expect(calls).toBe(1);
  });
});
