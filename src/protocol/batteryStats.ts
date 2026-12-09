/**
 * Battery history and what can be worked out from it. Pure: no storage, no React, no clock (callers pass `now`),
 * so it is tested with synthetic logs (batteryStats.test.ts). ui/batteryStore.ts keeps the log in localStorage.
 *
 * The log only knows about time the app was open and connected. A sample is added when something changes and at
 * least every HEARTBEAT_S while connected, so a gap longer than MAX_GAP_S between two samples means "nobody was
 * watching": runs never span such a gap, and drain rates only use observed time.
 */
import type { BatteryReading, BatteryState, Connection } from './device';

export type Lights = 'off' | 'on' | 'live';

export interface Sample {
  /** Unix seconds. */
  t: number;
  level: number;
  state: BatteryState;
  connection: Connection;
  /** Backlight off / on / a live effect is streaming. */
  lights: Lights;
}

export interface BatteryLog {
  v: 1;
  /** Oldest first. */
  samples: Sample[];
  /** Totals that survive pruning. */
  lifetime: { firstSeen: number; chargedPercent: number; fullCharges: number };
}

export const HEARTBEAT_S = 30 * 60;
/** Longest gap between two samples that still counts as continuous observation. */
export const MAX_GAP_S = 45 * 60;
export const KEEP_DAYS = 120;
export const MAX_SAMPLES = 6000;

const STATES: BatteryState[] = ['battery', 'charging', 'charged', 'unknown'];
const CONNECTIONS: Connection[] = ['usb', 'receiver', 'bluetooth', 'wireless'];
const LIGHTS: Lights[] = ['off', 'on', 'live'];

export const emptyLog = (): BatteryLog => ({ v: 1, samples: [], lifetime: { firstSeen: 0, chargedPercent: 0, fullCharges: 0 } });

export const sampleOf = (r: BatteryReading, t: number, connection: Connection, lights: Lights): Sample => ({
  t: Math.floor(t),
  level: r.level,
  state: r.state,
  connection,
  lights,
});

/** Charging or reported charged: the cable is in. */
export const onCable = (s: { state: BatteryState }) => s.state === 'charging' || s.state === 'charged';
/** Counts as a full battery: reported charged, or 100 % while still charging. */
export const isFull = (s: { state: BatteryState; level: number }) => s.state === 'charged' || (s.state === 'charging' && s.level === 100);

// ---------------------------------------------------------------------------------------------------------------
// Writing

function prune(log: BatteryLog, now: number): BatteryLog {
  const cutoff = now - KEEP_DAYS * 86400;
  let samples = log.samples.filter((s) => s.t >= cutoff);
  if (samples.length > MAX_SAMPLES) samples = samples.slice(samples.length - MAX_SAMPLES);
  return samples.length === log.samples.length ? log : { ...log, samples };
}

/**
 * Add a sample when level, state, connection or lights changed, or the heartbeat is due. Returns the same object when
 * nothing needs to be stored. A sample not newer than the last one is ignored (clock changes).
 */
export function appendSample(log: BatteryLog, s: Sample): BatteryLog {
  const last = log.samples[log.samples.length - 1];
  if (last && s.t <= last.t) return log;
  const changed = !last || s.level !== last.level || s.state !== last.state || s.connection !== last.connection || s.lights !== last.lights;
  if (!changed && s.t - last.t < HEARTBEAT_S) return log;
  const lifetime = { ...log.lifetime };
  if (!lifetime.firstSeen) lifetime.firstSeen = s.t;
  if (last && onCable(last) && onCable(s) && s.t - last.t <= MAX_GAP_S && s.level > last.level) lifetime.chargedPercent += s.level - last.level;
  if (isFull(s) && !(last && isFull(last))) lifetime.fullCharges++;
  return prune({ v: 1, samples: [...log.samples, s], lifetime }, s.t);
}

/** Union of two logs (a backup restore): duplicates by time collapse, the larger lifetime totals win, so merging twice changes nothing. */
export function mergeLogs(a: BatteryLog, b: BatteryLog): BatteryLog {
  const byTime = new Map<number, Sample>();
  for (const s of [...a.samples, ...b.samples]) if (!byTime.has(s.t)) byTime.set(s.t, s);
  const samples = [...byTime.values()].sort((x, y) => x.t - y.t);
  const firstSeen = [a.lifetime.firstSeen, b.lifetime.firstSeen].filter(Boolean);
  const merged: BatteryLog = {
    v: 1,
    samples,
    lifetime: {
      firstSeen: firstSeen.length ? Math.min(...firstSeen) : 0,
      chargedPercent: Math.max(a.lifetime.chargedPercent, b.lifetime.chargedPercent),
      fullCharges: Math.max(a.lifetime.fullCharges, b.lifetime.fullCharges),
    },
  };
  return prune(merged, samples.length ? samples[samples.length - 1].t : 0);
}

// ---------------------------------------------------------------------------------------------------------------
// Storage format and validation

type Row = [number, number, number, number, number];

export function serializeLog(log: BatteryLog) {
  return {
    v: 1,
    samples: log.samples.map((s): Row => [s.t, s.level, STATES.indexOf(s.state), CONNECTIONS.indexOf(s.connection), LIGHTS.indexOf(s.lights)]),
    lifetime: log.lifetime,
  };
}

const isInt = (v: unknown, lo: number, hi: number): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

/** A stored or backed-up log, checked. Returns null for anything damaged or hostile (wrong shape, out of range, unsorted). */
export function parseBatteryLog(v: unknown): BatteryLog | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as { v?: unknown; samples?: unknown; lifetime?: unknown };
  if (o.v !== 1 || !Array.isArray(o.samples) || o.samples.length > MAX_SAMPLES) return null;
  const samples: Sample[] = [];
  let prev = 0;
  for (const row of o.samples) {
    if (!Array.isArray(row) || row.length !== 5) return null;
    const [t, level, st, cn, li] = row as unknown[];
    if (!isInt(t, 1, 4_102_444_800) || !isInt(level, 0, 100) || !isInt(st, 0, STATES.length - 1) || !isInt(cn, 0, CONNECTIONS.length - 1) || !isInt(li, 0, LIGHTS.length - 1)) return null;
    if (t <= prev) return null;
    prev = t;
    samples.push({ t, level, state: STATES[st], connection: CONNECTIONS[cn], lights: LIGHTS[li] });
  }
  const l = o.lifetime as { firstSeen?: unknown; chargedPercent?: unknown; fullCharges?: unknown } | undefined;
  if (!l || !isInt(l.firstSeen, 0, 4_102_444_800) || !isInt(l.chargedPercent, 0, 1e9) || !isInt(l.fullCharges, 0, 1e6)) return null;
  return { v: 1, samples, lifetime: { firstSeen: l.firstSeen, chargedPercent: l.chargedPercent, fullCharges: l.fullCharges } };
}

// ---------------------------------------------------------------------------------------------------------------
// Runs

export interface Run {
  kind: 'discharge' | 'charge';
  connection: Connection;
  lights: Lights;
  samples: Sample[];
}

const hours = (a: Sample, b: Sample) => (b.t - a.t) / 3600;

/** Continuous observation of one thing: same cable state, connection and lights, no gap longer than MAX_GAP_S. */
export function runs(samples: Sample[]): Run[] {
  const out: Run[] = [];
  let cur: Run | null = null;
  for (const s of samples) {
    const kind = onCable(s) ? 'charge' : 'discharge';
    const prev: Sample | undefined = cur?.samples[cur.samples.length - 1];
    if (cur && prev && cur.kind === kind && cur.connection === s.connection && cur.lights === s.lights && s.t - prev.t <= MAX_GAP_S) cur.samples.push(s);
    else {
      // Unknown readings are neither: they end the current run without starting one.
      if (s.state === 'unknown') {
        cur = null;
        continue;
      }
      cur = { kind, connection: s.connection, lights: s.lights, samples: [s] };
      out.push(cur);
    }
  }
  return out;
}

/** Least-squares slope of level against time, in percent per hour (negative while draining). */
export function slopePerHour(samples: Sample[]): number | null {
  if (samples.length < 2) return null;
  const t0 = samples[0].t;
  const xs = samples.map((s) => (s.t - t0) / 3600);
  const n = samples.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = samples.reduce((a, s) => a + s.level, 0) / n;
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (samples[i].level - my);
    den += (x - mx) ** 2;
  });
  return den === 0 ? null : num / den;
}

// ---------------------------------------------------------------------------------------------------------------
// Drain

export interface Drain {
  /** Percent lost per hour of observed use (positive). */
  perHour: number;
  /** Observed hours behind it. */
  hours: number;
  /** Percent lost in those hours. */
  drop: number;
  /** About how many hours a full battery lasts at this rate. */
  fullHours: number;
}

const MIN_RUN_H = 20 / 60;
/** A rate needs this much observed time and this much battery used, or 1 % steps make it noise. */
export const MIN_DRAIN_HOURS = 2;
export const MIN_DRAIN_DROP = 5;

function drainOf(rs: Run[]): Drain | null {
  let h = 0;
  let drop = 0;
  for (const r of rs) {
    if (r.kind !== 'discharge' || r.samples.length < 2) continue;
    const first = r.samples[0];
    const last = r.samples[r.samples.length - 1];
    const dur = hours(first, last);
    if (dur < MIN_RUN_H) continue;
    const slope = slopePerHour(r.samples);
    if (slope === null) continue;
    h += dur;
    drop += Math.max(0, -slope) * dur;
  }
  if (h < MIN_DRAIN_HOURS || drop < MIN_DRAIN_DROP) return null;
  const perHour = drop / h;
  return { perHour, hours: h, drop, fullHours: 100 / perHour };
}

export interface DrainTable {
  /** One entry per connection and lights setting; null = not enough data yet. */
  cells: { connection: Connection; lights: Lights; drain: Drain | null }[];
  /** Per connection, all lights settings together (the fallback for a lights setting with no data of its own). */
  byConnection: Partial<Record<Connection, Drain | null>>;
}

/** Drain rates from observed discharge runs, per connection and lights setting. Cable time never counts. */
export function drainTable(samples: Sample[]): DrainTable {
  const all = runs(samples).filter((r) => r.kind === 'discharge' && r.connection !== 'usb');
  const conns = [...new Set(all.map((r) => r.connection))];
  const cells: DrainTable['cells'] = [];
  const byConnection: DrainTable['byConnection'] = {};
  for (const c of conns) {
    const mine = all.filter((r) => r.connection === c);
    byConnection[c] = drainOf(mine);
    for (const l of LIGHTS) {
      const sub = mine.filter((r) => r.lights === l);
      if (sub.length) cells.push({ connection: c, lights: l, drain: drainOf(sub) });
    }
  }
  return { cells, byConnection };
}

/** The best rate for what the keyboard is doing now: this connection and lights, else this connection with any lights. */
export function drainFor(t: DrainTable, connection: Connection, lights: Lights): Drain | null {
  return t.cells.find((c) => c.connection === connection && c.lights === lights)?.drain ?? t.byConnection[connection] ?? null;
}

/** Hours of use left at this drain rate. */
export const hoursLeft = (level: number, d: Drain | null): number | null => (d ? level / d.perHour : null);

// ---------------------------------------------------------------------------------------------------------------
// Discharge cycle (calendar view)

export interface Cycle {
  /** When the cable came out (first battery sample after the last charge), unix seconds. */
  start: number;
  startLevel: number;
  /** Observed hours of use since then (gaps excluded). */
  observedHours: number;
}

/** The current discharge cycle: since the last time the battery was on the cable. Null while on the cable or with no data. */
export function currentCycle(samples: Sample[]): Cycle | null {
  const last = samples[samples.length - 1];
  if (!last || last.state !== 'battery') return null;
  let i = samples.length - 1;
  while (i > 0 && samples[i - 1].state === 'battery') i--;
  const run = samples.slice(i);
  let observed = 0;
  for (let k = 1; k < run.length; k++) if (run[k].t - run[k - 1].t <= MAX_GAP_S) observed += hours(run[k - 1], run[k]);
  return { start: run[0].t, startLevel: run[0].level, observedHours: observed };
}

const MIN_CYCLE_H = 12;
const MIN_CYCLE_DROP = 5;

/** Days until empty at the pace since the cable came out, including sleep and time the app was closed. Null until it means something. */
export function calendarHoursLeft(c: Cycle | null, level: number, now: number): number | null {
  if (!c) return null;
  const elapsed = (now - c.start) / 3600;
  const drop = c.startLevel - level;
  if (elapsed < MIN_CYCLE_H || drop < MIN_CYCLE_DROP) return null;
  return level / (drop / elapsed);
}

// ---------------------------------------------------------------------------------------------------------------
// Charging

export interface ChargeSession {
  start: number;
  end: number;
  startLevel: number;
  endLevel: number;
  reachedFull: boolean;
  /** Seconds from the first sample at 80 % or more until full (null if it didn't both reach 80 and full). */
  tailSeconds: number | null;
}

export function chargeSessions(samples: Sample[]): ChargeSession[] {
  const out: ChargeSession[] = [];
  for (const r of runs(samples)) {
    if (r.kind !== 'charge') continue;
    const first = r.samples[0];
    const last = r.samples[r.samples.length - 1];
    const at80 = r.samples.find((s) => s.level >= 80);
    const full = r.samples.find(isFull);
    out.push({
      start: first.t,
      end: last.t,
      startLevel: first.level,
      endLevel: last.level,
      reachedFull: !!full,
      tailSeconds: at80 && full && at80.level < 100 ? full.t - at80.t : null,
    });
  }
  return out;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

const MIN_CHARGE_GAIN = 3;
const MIN_CHARGE_MIN = 10;
/** Without history, the last 20 % takes about this many times longer than the straight-line rate says. */
const TAIL_SLOWDOWN = 1.6;

/**
 * Seconds until full while charging. Straight line up to 80 %; above it Li-ion charging slows, so use the median
 * 80 → 100 % time of earlier charges when there is one. Null until the current charge shows ≥ 3 % gained over ≥ 10 min.
 */
export function chargeSecondsLeft(samples: Sample[]): number | null {
  const last = samples[samples.length - 1];
  if (!last || last.state !== 'charging' || last.level >= 100) return null;
  const sessions = runs(samples);
  const cur = sessions[sessions.length - 1];
  if (!cur || cur.kind !== 'charge') return null;
  const first = cur.samples[0];
  const gain = last.level - first.level;
  const mins = (last.t - first.t) / 60;
  if (gain < MIN_CHARGE_GAIN || mins < MIN_CHARGE_MIN) return null;
  const perSec = gain / (last.t - first.t);
  const history = median(chargeSessions(samples.slice(0, samples.length - cur.samples.length)).flatMap((c) => (c.tailSeconds !== null ? [c.tailSeconds] : [])));
  const tail = history ?? (20 / perSec) * TAIL_SLOWDOWN;
  if (last.level < 80) return (80 - last.level) / perSec + tail;
  return tail * ((100 - last.level) / 20);
}

export interface Summary {
  lastFull: number | null;
  lastCharge: ChargeSession | null;
  /** Median seconds for a charge from 80 % to full. */
  typicalTail: number | null;
  /** Full cycles' worth of charge put in (percent / 100). */
  equivalentCycles: number;
  /** Observed hours of use between the last two full charges. */
  lastCycleHours: number | null;
}

export function summary(log: BatteryLog): Summary {
  const sessions = chargeSessions(log.samples);
  const fullAt = [...log.samples].reverse().find(isFull)?.t ?? null;
  // Observed hours of use between the last two full charges.
  const fulls = log.samples.filter((s, i) => isFull(s) && !(i > 0 && isFull(log.samples[i - 1])));
  let lastCycleHours: number | null = null;
  if (fulls.length >= 2) {
    const a = fulls[fulls.length - 2].t;
    const b = fulls[fulls.length - 1].t;
    lastCycleHours = 0;
    for (const r of runs(log.samples.filter((s) => s.t > a && s.t < b))) if (r.kind === 'discharge' && r.samples.length > 1) lastCycleHours += hours(r.samples[0], r.samples[r.samples.length - 1]);
  }
  return {
    lastFull: fullAt,
    lastCharge: sessions[sessions.length - 1] ?? null,
    typicalTail: median(sessions.flatMap((c) => (c.tailSeconds !== null ? [c.tailSeconds] : []))),
    equivalentCycles: log.lifetime.chargedPercent / 100,
    lastCycleHours,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// "Fully charged" notification

export interface FullState {
  /** A notification went out for this charge. */
  notified: boolean;
  /** The previous reading was 100 % while charging (one such read can still be topping up). */
  candidate: boolean;
}
export const FULL_IDLE: FullState = { notified: false, candidate: false };

/**
 * Feed every reading. `fire` is true once per charge, when the keyboard reports charged or reads 100 % while charging
 * twice in a row. Coming off the cable (or an unreadable state) re-arms it.
 */
export function nextFull(prev: FullState, r: Pick<BatteryReading, 'state' | 'level'>): { next: FullState; fire: boolean } {
  if (!onCable(r)) return { next: FULL_IDLE, fire: false };
  if (r.state === 'charged' || (r.level === 100 && prev.candidate)) return { next: { notified: true, candidate: true }, fire: !prev.notified };
  return { next: { notified: prev.notified, candidate: r.level === 100 }, fire: false };
}

// ---------------------------------------------------------------------------------------------------------------
// Wording

/** The history as CSV (for an issue or a spreadsheet): time in ISO form, then the sample's fields. */
export function toCsv(samples: Sample[]): string {
  const rows = samples.map((s) => [new Date(s.t * 1000).toISOString(), s.t, s.level, s.state, s.connection, s.lights].join(','));
  return ['time,unix,level,state,connection,lights', ...rows].join('\n') + '\n';
}

/** "about 1 h 10 min", "about 3 days"; null stays null. */
export function formatDuration(totalHours: number | null): string | null {
  if (totalHours === null || !Number.isFinite(totalHours) || totalHours < 0) return null;
  if (totalHours < 1 / 6) return 'a few minutes';
  if (totalHours < 1) return `about ${Math.round(totalHours * 60 / 5) * 5} min`;
  if (totalHours < 10) {
    const h = Math.floor(totalHours);
    const m = Math.round((totalHours - h) * 60 / 5) * 5;
    return m === 60 ? `about ${h + 1} h` : m === 0 ? `about ${h} h` : `about ${h} h ${m} min`;
  }
  if (totalHours < 48) return `about ${Math.round(totalHours)} h`;
  const d = totalHours / 24;
  return `about ${d < 10 ? Math.round(d * 2) / 2 : Math.round(d)} days`;
}

/** "3 days ago", "2 h ago", "just now". */
export function formatAgo(seconds: number): string {
  if (seconds < 90) return 'just now';
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}
