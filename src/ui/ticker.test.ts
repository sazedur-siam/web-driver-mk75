import { describe, expect, it, vi } from 'vitest';
import { startTicker } from './ticker';

describe('ticker', () => {
  it('ticks repeatedly and stops cleanly', () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const t = startTicker(5, () => n++);
      vi.advanceTimersByTime(60);
      t.stop();
      const after = n;
      expect(after).toBeGreaterThan(3);
      vi.advanceTimersByTime(40);
      expect(n).toBe(after); // no ticks after stop
      expect(['worker', 'interval']).toContain(t.kind);
    } finally {
      vi.useRealTimers();
    }
  });
});
