export type Battery = { level: number; charging: boolean };

export const ALERT_LEVELS = [20, 10];

/** Lowest alert level already notified after this read (null = none). Each level fires once; charging re-arms. */
export function nextAlerted(level: number, charging: boolean, alerted: number | null): number | null {
  if (charging) return null;
  const crossed = ALERT_LEVELS.filter((t) => level < t);
  const t = crossed.length ? Math.min(...crossed) : null;
  return t !== null && (alerted === null || t < alerted) ? t : alerted;
}

// The poller (useBattery) and the history live in batteryStore.ts.
