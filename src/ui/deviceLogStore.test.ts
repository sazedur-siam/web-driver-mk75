import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceLogStore } from './useDevice';

describe('deviceLogStore', () => {
  beforeEach(() => {
    deviceLogStore.clear();
  });

  afterEach(() => {
    deviceLogStore.clear();
    vi.restoreAllMocks();
  });

  it('appends entries with timestamp t and notifies subscribers', () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(2000);
    const onChange = vi.fn();
    const unsub = deviceLogStore.subscribe(onChange);

    deviceLogStore.push({ dir: 'info', text: 'first' });
    deviceLogStore.push({ dir: 'out', text: 'second', hex: '0601' });

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(deviceLogStore.get()).toEqual([
      { dir: 'info', text: 'first', t: 1000 },
      { dir: 'out', text: 'second', hex: '0601', t: 2000 },
    ]);

    unsub();
  });

  it('caps length at 401 entries, keeping the newest entries', () => {
    for (let i = 0; i < 410; i++) {
      deviceLogStore.push({ dir: 'in', text: `msg-${i}` });
    }

    const entries = deviceLogStore.get();
    expect(entries).toHaveLength(401);
    expect(entries[0].text).toBe('msg-9');
    expect(entries[entries.length - 1].text).toBe('msg-409');
  });

  it('clears entries and notifies only when non-empty', () => {
    const onChange = vi.fn();
    const unsub = deviceLogStore.subscribe(onChange);

    // Clearing an already-empty store is a no-op with no notification.
    deviceLogStore.clear();
    expect(onChange).not.toHaveBeenCalled();
    expect(deviceLogStore.get()).toEqual([]);

    deviceLogStore.push({ dir: 'info', text: 'hello' });
    expect(onChange).toHaveBeenCalledTimes(1);

    deviceLogStore.clear();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(deviceLogStore.get()).toEqual([]);

    // Clearing again after emptying does not notify.
    deviceLogStore.clear();
    expect(onChange).toHaveBeenCalledTimes(2);

    unsub();
  });

  it('stops notifying after unsubscribe', () => {
    const onChange = vi.fn();
    const unsub = deviceLogStore.subscribe(onChange);

    deviceLogStore.push({ dir: 'info', text: 'before' });
    expect(onChange).toHaveBeenCalledTimes(1);

    unsub();
    deviceLogStore.push({ dir: 'info', text: 'after' });
    deviceLogStore.clear();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
