import { useEffect, useState } from 'react';

/** The current time in ms, refreshed every `ms` (for "updated 2 min ago" and chart ranges). */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
