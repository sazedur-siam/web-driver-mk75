/** Geometry for the battery history chart: pure, so it is tested without a DOM (batteryChart.test.ts). */
import { MAX_GAP_S, onCable, type Sample } from '../protocol/batteryStats';
import type { Connection } from '../protocol/device';

export interface ChartGeom {
  w: number;
  h: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
}

export interface ChartLine {
  d: string;
  connection: Connection;
  /** Backlight was off: drawn dotted. */
  dashed: boolean;
}

export interface Chart {
  lines: ChartLine[];
  /** Spans on the cable, as x ranges. */
  bands: { x1: number; x2: number }[];
  /** Every plotted sample, for hover and keyboard access. */
  points: { x: number; y: number; sample: Sample }[];
  x: (t: number) => number;
  y: (level: number) => number;
}

export const RANGES = [
  { id: '24h', label: '24 hours', seconds: 24 * 3600 },
  { id: '7d', label: '7 days', seconds: 7 * 86400 },
  { id: '30d', label: '30 days', seconds: 30 * 86400 },
] as const;
export type RangeId = (typeof RANGES)[number]['id'];

const r1 = (v: number) => Math.round(v * 10) / 10;

export function buildChart(samples: Sample[], from: number, to: number, g: ChartGeom): Chart {
  const span = Math.max(1, to - from);
  const iw = g.w - g.padL - g.padR;
  const ih = g.h - g.padT - g.padB;
  const x = (t: number) => r1(g.padL + (Math.min(to, Math.max(from, t)) - from) * (iw / span));
  const y = (level: number) => r1(g.padT + (100 - Math.min(100, Math.max(0, level))) * (ih / 100));

  // One sample before the range so the line enters from the left edge.
  const firstIn = samples.findIndex((s) => s.t >= from);
  const start = firstIn === -1 ? samples.length : Math.max(0, firstIn - 1);
  const inRange = samples.slice(start).filter((s) => s.t <= to);

  const groups: { pts: Sample[]; connection: Connection; dashed: boolean }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let prev: Sample | undefined;
  for (const s of inRange) {
    const dashed = s.lights === 'off';
    const gap = prev && s.t - prev.t > MAX_GAP_S;
    if (!cur || gap || cur.connection !== s.connection || cur.dashed !== dashed) {
      // Keep the line continuous across a change of colour or style (not across a gap).
      cur = { pts: prev && !gap ? [prev, s] : [s], connection: s.connection, dashed };
      groups.push(cur);
    } else cur.pts.push(s);
    prev = s;
  }
  const out: ChartLine[] = groups.map((gr) => {
    const pts = gr.pts;
    // A single isolated sample is drawn as a short tick so it can be seen.
    const path = pts.length === 1 ? `M${x(pts[0].t)} ${y(pts[0].level)}h0.01` : pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t)} ${y(p.level)}`).join('');
    return { d: path, connection: gr.connection, dashed: gr.dashed };
  });

  const bands: Chart['bands'] = [];
  let band: { a: number; b: number } | null = null;
  inRange.forEach((s, i) => {
    const gapBefore = i > 0 && s.t - inRange[i - 1].t > MAX_GAP_S;
    if (onCable(s)) {
      if (band && !gapBefore) band.b = s.t;
      else {
        if (band) bands.push({ x1: x(band.a), x2: x(band.b) });
        band = { a: s.t, b: s.t };
      }
    } else if (band) {
      band.b = Math.min(band.b, s.t);
      bands.push({ x1: x(band.a), x2: x(band.b) });
      band = null;
    }
  });
  if (band) bands.push({ x1: x((band as { a: number; b: number }).a), x2: x((band as { a: number; b: number }).b) });

  return {
    lines: out,
    bands: bands.filter((b) => b.x2 > b.x1),
    points: inRange.filter((s) => s.t >= from).map((s) => ({ x: x(s.t), y: y(s.level), sample: s })),
    x,
    y,
  };
}
