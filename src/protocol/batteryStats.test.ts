import { describe, expect, it } from 'vitest';
import type { BatteryState, Connection } from './device';
import {
  appendSample,
  calendarHoursLeft,
  chargeSecondsLeft,
  chargeSessions,
  currentCycle,
  drainFor,
  drainTable,
  emptyLog,
  formatAgo,
  formatDuration,
  FULL_IDLE,
  HEARTBEAT_S,
  hoursLeft,
  KEEP_DAYS,
  MAX_SAMPLES,
  mergeLogs,
  nextFull,
  parseBatteryLog,
  runs,
  serializeLog,
  summary,
  toCsv,
  type BatteryLog,
  type FullState,
  type Lights,
  type Sample,
} from './batteryStats';

const H = 3600;
const T0 = 1_700_000_000;
const s = (t: number, level: number, state: BatteryState = 'battery', connection: Connection = 'receiver', lights: Lights = 'on'): Sample => ({ t, level, state, connection, lights });

/** Samples every `stepMin` minutes while draining `perHour` percent per hour, from `from` (level) for `hrs` hours. */
function drain(t: number, from: number, perHour: number, hrs: number, connection: Connection = 'receiver', lights: Lights = 'on', stepMin = 10): Sample[] {
  const out: Sample[] = [];
  for (let m = 0; m <= hrs * 60; m += stepMin) out.push(s(t + m * 60, Math.round(from - (perHour * m) / 60), 'battery', connection, lights));
  return out;
}

const build = (samples: Sample[]): BatteryLog => samples.reduce(appendSample, emptyLog());

describe('appendSample', () => {
  it('stores changes and heartbeats, not repeats', () => {
    let log = appendSample(emptyLog(), s(T0, 80));
    expect(log.samples).toHaveLength(1);
    expect(log.lifetime.firstSeen).toBe(T0);
    log = appendSample(log, s(T0 + 300, 80)); // same reading five minutes later
    expect(log.samples).toHaveLength(1);
    log = appendSample(log, s(T0 + 600, 79)); // level changed
    expect(log.samples).toHaveLength(2);
    log = appendSample(log, s(T0 + 600 + HEARTBEAT_S, 79)); // heartbeat due
    expect(log.samples).toHaveLength(3);
    log = appendSample(log, s(T0 + 700 + HEARTBEAT_S, 79, 'battery', 'receiver', 'off')); // lights changed
    expect(log.samples).toHaveLength(4);
    log = appendSample(log, s(T0 + 800 + HEARTBEAT_S, 79, 'battery', 'bluetooth', 'off')); // connection changed
    expect(log.samples).toHaveLength(5);
  });

  it('ignores a sample that is not newer than the last one', () => {
    const log = appendSample(emptyLog(), s(T0, 80));
    expect(appendSample(log, s(T0, 70))).toBe(log);
    expect(appendSample(log, s(T0 - 5, 70))).toBe(log);
  });

  it('counts charge put in and full charges', () => {
    const log = build([s(T0, 50, 'charging'), s(T0 + 600, 60, 'charging'), s(T0 + 1200, 70, 'charging'), s(T0 + 1800, 100, 'charged'), s(T0 + 2400, 100, 'charged', 'receiver', 'on'), s(T0 + 9000, 99, 'battery')]);
    expect(log.lifetime.chargedPercent).toBe(50);
    expect(log.lifetime.fullCharges).toBe(1);
    const again = appendSample(log, s(T0 + 9600, 100, 'charged'));
    expect(again.lifetime.fullCharges).toBe(2);
  });

  it('prunes old samples and caps the length, keeping lifetime totals', () => {
    const old = s(T0, 90);
    const now = T0 + (KEEP_DAYS + 1) * 86400;
    const log = appendSample({ ...emptyLog(), samples: [old], lifetime: { firstSeen: T0, chargedPercent: 400, fullCharges: 4 } }, s(now, 80));
    expect(log.samples.map((x) => x.t)).toEqual([now]);
    expect(log.lifetime).toMatchObject({ firstSeen: T0, chargedPercent: 400, fullCharges: 4 });
    const many: Sample[] = Array.from({ length: MAX_SAMPLES }, (_, i) => s(T0 + i * 60, i % 2 ? 50 : 51));
    const capped = appendSample({ ...emptyLog(), samples: many }, s(T0 + MAX_SAMPLES * 60, 40));
    expect(capped.samples).toHaveLength(MAX_SAMPLES);
    expect(capped.samples[capped.samples.length - 1].level).toBe(40);
  });
});

describe('storage format', () => {
  it('round-trips through the compact form', () => {
    const log = build([s(T0, 80), s(T0 + 600, 79, 'charging', 'bluetooth', 'live'), s(T0 + 1200, 100, 'charged', 'usb', 'off')]);
    expect(parseBatteryLog(JSON.parse(JSON.stringify(serializeLog(log))))).toEqual(log);
  });

  it('rejects damaged or hostile values', () => {
    const good = serializeLog(build([s(T0, 80), s(T0 + 600, 79)]));
    expect(parseBatteryLog(good)).not.toBeNull();
    for (const bad of [
      null,
      'x',
      { ...good, v: 2 },
      { ...good, samples: 'no' },
      { ...good, samples: [[T0, 101, 0, 0, 0]] },
      { ...good, samples: [[T0, 50, 9, 0, 0]] },
      { ...good, samples: [[T0, 50, 0, 0]] },
      { ...good, samples: [[T0, 50.5, 0, 0, 0]] },
      { ...good, samples: [[T0 + 10, 50, 0, 0, 0], [T0, 50, 0, 0, 0]] }, // not sorted
      { ...good, samples: new Array(MAX_SAMPLES + 1).fill([T0, 50, 0, 0, 0]) },
      { ...good, lifetime: { firstSeen: -1, chargedPercent: 0, fullCharges: 0 } },
      { ...good, lifetime: undefined },
    ])
      expect(parseBatteryLog(bad)).toBeNull();
  });

  it('merging is idempotent and keeps time order', () => {
    const a = build([s(T0, 80), s(T0 + 600, 79)]);
    const b = build([s(T0 + 600, 79), s(T0 + 1200, 78)]);
    const m = mergeLogs(a, b);
    expect(m.samples.map((x) => x.t)).toEqual([T0, T0 + 600, T0 + 1200]);
    expect(mergeLogs(m, b)).toEqual(m);
    expect(mergeLogs(m, m)).toEqual(m);
  });
});

describe('runs', () => {
  it('splits on gaps, cable state, connection and lights', () => {
    const r = runs([s(T0, 80), s(T0 + 600, 79), s(T0 + 600 + 3 * H, 70), s(T0 + 700 + 3 * H, 69, 'charging'), s(T0 + 800 + 3 * H, 70, 'charging', 'usb'), s(T0 + 900 + 3 * H, 70, 'charging', 'usb', 'off')]);
    expect(r.map((x) => [x.kind, x.connection, x.lights, x.samples.length])).toEqual([
      ['discharge', 'receiver', 'on', 2],
      ['discharge', 'receiver', 'on', 1], // after the 3 h gap
      ['charge', 'receiver', 'on', 1],
      ['charge', 'usb', 'on', 1],
      ['charge', 'usb', 'off', 1],
    ]);
  });
});

describe('drain rates', () => {
  it('keeps 2.4 GHz and Bluetooth apart', () => {
    const samples = [...drain(T0, 100, 2, 8, 'receiver'), ...drain(T0 + 20 * H, 100, 4, 8, 'bluetooth')];
    const t = drainTable(samples);
    const rx = drainFor(t, 'receiver', 'on')!;
    const bt = drainFor(t, 'bluetooth', 'on')!;
    expect(rx.perHour).toBeCloseTo(2, 0);
    expect(bt.perHour).toBeCloseTo(4, 0);
    expect(rx.fullHours).toBeCloseTo(50, -1);
    expect(hoursLeft(50, rx)).toBeCloseTo(25, 0);
    expect(rx.hours).toBeCloseTo(8, 1);
  });

  it('separates lights settings, falling back to the connection', () => {
    const samples = [...drain(T0, 100, 3, 6, 'receiver', 'on'), ...drain(T0 + 10 * H, 100, 1.5, 6, 'receiver', 'off')];
    const t = drainTable(samples);
    expect(drainFor(t, 'receiver', 'on')!.perHour).toBeCloseTo(3, 0);
    expect(drainFor(t, 'receiver', 'off')!.perHour).toBeCloseTo(1.5, 0);
    expect(drainFor(t, 'receiver', 'live')!.perHour).toBeCloseTo(2.25, 0); // no live data: both lights settings together
    expect(drainFor(t, 'bluetooth', 'on')).toBeNull();
  });

  it('says nothing until there is enough to go on', () => {
    expect(drainFor(drainTable(drain(T0, 100, 2, 1.5)), 'receiver', 'on')).toBeNull(); // 1.5 h
    expect(drainFor(drainTable(drain(T0, 100, 0.5, 6)), 'receiver', 'on')).toBeNull(); // only 3 % used
    expect(drainFor(drainTable([]), 'receiver', 'on')).toBeNull();
  });

  it('does not count time nobody watched, or time on the cable', () => {
    const a = drain(T0, 100, 2, 4);
    const b = drain(T0 + 40 * H, 52, 2, 4); // 36 h gap with only 8 % lost: must not dilute the rate
    const cable = [s(T0 + 50 * H, 40, 'charging', 'usb'), s(T0 + 51 * H, 60, 'charging', 'usb')];
    const t = drainTable([...a, ...b, ...cable]);
    expect(drainFor(t, 'receiver', 'on')!.perHour).toBeCloseTo(2, 0);
    expect(t.cells.some((c) => c.connection === 'usb')).toBe(false);
  });
});

describe('discharge cycle', () => {
  it('starts when the cable came out and estimates calendar time left', () => {
    const samples = [s(T0, 90, 'charging'), s(T0 + 600, 100, 'charged'), ...drain(T0 + 1200, 100, 1, 24, 'receiver', 'on', 30)];
    const c = currentCycle(samples)!;
    expect(c.start).toBe(T0 + 1200);
    expect(c.startLevel).toBe(100);
    expect(c.observedHours).toBeCloseTo(24, 0);
    const now = T0 + 1200 + 24 * H;
    expect(calendarHoursLeft(c, 76, now)).toBeCloseTo(76, -1);
    expect(calendarHoursLeft(c, 99, T0 + 1200 + 2 * H)).toBeNull(); // too early
    expect(currentCycle([s(T0, 50, 'charging')])).toBeNull();
    expect(currentCycle([])).toBeNull();
  });
});

describe('charging', () => {
  const charge = (t: number, from: number, perHour: number, mins: number, stepMin = 5) => Array.from({ length: mins / stepMin + 1 }, (_, i) => s(t + i * stepMin * 60, Math.min(100, Math.round(from + (perHour * i * stepMin) / 60)), 'charging', 'usb'));

  it('waits for enough charge, then estimates: straight line to 80 %, slower after', () => {
    expect(chargeSecondsLeft(charge(T0, 20, 30, 5))).toBeNull(); // 5 min
    expect(chargeSecondsLeft(charge(T0, 20, 1, 30))).toBeNull(); // under 3 %
    const est = chargeSecondsLeft(charge(T0, 20, 30, 20))!; // 30 %/h, now at 30 %
    // 30 % to 80 % at 30 %/h = 1 h 40 min, then the last 20 % at 1.6x the straight-line pace = 1 h 4 min
    expect(est / H).toBeCloseTo(50 / 30 + (20 / 30) * 1.6, 1);
    expect(chargeSecondsLeft([s(T0, 50, 'battery')])).toBeNull();
    expect(chargeSecondsLeft([...charge(T0, 90, 30, 20).slice(0, 1), s(T0 + 3000, 100, 'charged', 'usb')])).toBeNull();
  });

  it('uses the typical 80 to 100 % time from earlier charges above 80 %', () => {
    const past = [...charge(T0, 70, 30, 60), s(T0 + 3600 + 600, 85, 'charging', 'usb'), s(T0 + 3600 + 1800, 100, 'charged', 'usb')]; // reaches 80 at 20 min .. full later
    const sessions = chargeSessions(past);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].reachedFull).toBe(true);
    expect(sessions[0].tailSeconds).not.toBeNull();
    const tail = sessions[0].tailSeconds!;
    const now = T0 + 5 * H;
    const current = [s(now, 84, 'charging', 'usb'), s(now + 600, 88, 'charging', 'usb'), s(now + 1200, 92, 'charging', 'usb')];
    const left = chargeSecondsLeft([...past, ...current])!;
    expect(left).toBeCloseTo(tail * (8 / 20), 0);
  });

  it('summarises charges and cycles', () => {
    const samples = [
      ...charge(T0, 60, 40, 60),
      s(T0 + 4000, 100, 'charged', 'usb'),
      ...drain(T0 + 6000, 100, 2, 10, 'receiver', 'on', 30),
      s(T0 + 6000 + 11.5 * H, 78, 'charging', 'usb'),
      s(T0 + 6000 + 12 * H, 100, 'charged', 'usb'),
    ];
    const sum = summary(build(samples));
    expect(sum.lastFull).toBe(T0 + 6000 + 12 * H);
    expect(sum.lastCharge?.reachedFull).toBe(true);
    expect(sum.lastCycleHours).toBeCloseTo(10, 0);
    expect(sum.equivalentCycles).toBeGreaterThan(0.5);
    expect(summary(emptyLog())).toMatchObject({ lastFull: null, lastCharge: null, typicalTail: null, lastCycleHours: null });
  });
});

describe('full-charge notification', () => {
  const feed = (reads: [BatteryState, number][]) => {
    let st: FullState = FULL_IDLE;
    return reads.map(([state, level]) => {
      const r = nextFull(st, { state, level });
      st = r.next;
      return r.fire;
    });
  };

  it('fires once when the keyboard reports charged', () => {
    expect(feed([['charging', 90], ['charging', 99], ['charged', 100], ['charged', 100]])).toEqual([false, false, true, false]);
  });

  it('fires on 100 % while charging only when it repeats, because one read can still be topping up', () => {
    expect(feed([['charging', 99], ['charging', 100], ['charging', 99], ['charging', 100]])).toEqual([false, false, false, false]);
    expect(feed([['charging', 100], ['charging', 100], ['charging', 100]])).toEqual([false, true, false]);
  });

  it('re-arms when the cable comes out', () => {
    expect(feed([['charged', 100], ['battery', 99], ['charging', 95], ['charged', 100]])).toEqual([true, false, false, true]);
    expect(feed([['charged', 100], ['unknown', 99], ['charged', 100]])).toEqual([true, false, true]);
  });
});

describe('wording', () => {
  it('exports the history as CSV', () => {
    expect(toCsv([s(T0, 80), s(T0 + 600, 100, 'charged', 'usb', 'off')])).toBe(
      ['time,unix,level,state,connection,lights', `${new Date(T0 * 1000).toISOString()},${T0},80,battery,receiver,on`, `${new Date((T0 + 600) * 1000).toISOString()},${T0 + 600},100,charged,usb,off`, ''].join('\n'),
    );
    expect(toCsv([])).toBe('time,unix,level,state,connection,lights\n');
  });

  it('formats durations', () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(-1)).toBeNull();
    expect(formatDuration(0.05)).toBe('a few minutes');
    expect(formatDuration(0.5)).toBe('about 30 min');
    expect(formatDuration(1.17)).toBe('about 1 h 10 min');
    expect(formatDuration(2)).toBe('about 2 h');
    expect(formatDuration(2.99)).toBe('about 3 h');
    expect(formatDuration(18.4)).toBe('about 18 h');
    expect(formatDuration(96)).toBe('about 4 days');
    expect(formatDuration(60)).toBe('about 2.5 days');
    expect(formatDuration(24 * 14)).toBe('about 14 days');
  });

  it('formats ages', () => {
    expect(formatAgo(30)).toBe('just now');
    expect(formatAgo(10 * 60)).toBe('10 min ago');
    expect(formatAgo(5 * H)).toBe('5 h ago');
    expect(formatAgo(3 * 86400)).toBe('3 days ago');
  });
});
